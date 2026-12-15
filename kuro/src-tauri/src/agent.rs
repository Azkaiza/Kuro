//! Conexión con los modelos. Las direcciones son fijas: la interfaz elige un
//! proveedor, nunca una URL, y las claves no vuelven a salir de Rust.

use crate::files::{atomic_write, Access};
use crate::fim;
use crate::git::is_trusted;
use serde::Serialize;
use serde_json::Value;
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::ipc::Channel;
use tauri::{AppHandle, Manager, State};

const KEY_SERVICE: &str = "Kuro IDE";
const MAX_ERROR_BYTES: u64 = 4096;
const MAX_LINE_BYTES: u64 = 4 * 1024 * 1024;

type Result<T> = std::result::Result<T, String>;

#[derive(Clone, Copy, PartialEq)]
enum Provider {
    LmStudio,
    Ollama,
    OpenAi,
    Anthropic,
    Google,
    Custom,
}

impl Provider {
    fn parse(name: &str) -> Result<Self> {
        match name {
            "lmstudio" => Ok(Self::LmStudio),
            "ollama" => Ok(Self::Ollama),
            "openai" => Ok(Self::OpenAi),
            "anthropic" => Ok(Self::Anthropic),
            "google" => Ok(Self::Google),
            "custom" => Ok(Self::Custom),
            _ => Err("Proveedor desconocido".into()),
        }
    }

    fn is_cloud(self) -> bool {
        matches!(self, Self::OpenAi | Self::Anthropic | Self::Google | Self::Custom)
    }

    fn base(self) -> &'static str {
        match self {
            Self::LmStudio => "http://127.0.0.1:1234/v1",
            Self::Ollama => "http://127.0.0.1:11434/v1",
            Self::OpenAi => "https://api.openai.com/v1",
            Self::Anthropic => "https://api.anthropic.com/v1",
            Self::Google => "https://generativelanguage.googleapis.com/v1beta/openai",
            Self::Custom => "",
        }
    }
}

#[derive(Default)]
pub struct Chats {
    cancelled: Mutex<HashMap<u32, Arc<AtomicBool>>>,
}

fn text_error(error: impl std::fmt::Display) -> String {
    error.to_string()
}

fn client(provider: Provider) -> ureq::Agent {
    let timeout = if provider.is_cloud() {
        Duration::from_secs(15)
    } else {
        Duration::from_millis(800)
    };
    let config = ureq::Agent::config_builder()
        .timeout_connect(Some(timeout))
        .http_status_as_error(false)
        // Sin redirecciones: la clave no debe viajar a otro servidor.
        .max_redirects(0);
    // Lo local nunca pasa por un proxy.
    let config = if provider.is_cloud() {
        config
    } else {
        config.proxy(None)
    };
    config.build().into()
}

fn key_entry(provider: Provider, name: &str) -> Result<keyring::Entry> {
    if !provider.is_cloud() {
        return Err("Los modelos locales no usan clave".into());
    }
    keyring::Entry::new(KEY_SERVICE, name).map_err(text_error)
}

fn cloud_enabled(access: &Access) -> bool {
    std::fs::read_to_string(access.data_dir().join("cloud.json"))
        .ok()
        .and_then(|json| serde_json::from_str::<bool>(&json).ok())
        .unwrap_or(false)
}

fn read_setting_str(access: &Access, key: &str) -> String {
    std::fs::read_to_string(access.data_dir().join("settings.json"))
        .ok()
        .and_then(|json| serde_json::from_str::<Value>(&json).ok())
        .and_then(|v| v[key].as_str().map(str::trim).map(str::to_string))
        .unwrap_or_default()
}

fn lmstudio_base(access: &Access) -> String {
    let url = read_setting_str(access, "lmstudioUrl");
    if url.starts_with("http://localhost:") || url.starts_with("http://127.0.0.1:") {
        url.trim_end_matches('/').to_string()
    } else {
        Provider::LmStudio.base().to_string()
    }
}

fn provider_base(access: &Access, provider: Provider) -> Result<String> {
    match provider {
        Provider::LmStudio => Ok(lmstudio_base(access)),
        Provider::Custom => {
            let url = read_setting_str(access, "customUrl");
            if url.starts_with("http://") || url.starts_with("https://") {
                Ok(url.trim_end_matches('/').to_string())
            } else {
                Err("Configura una URL válida (http:// o https://) para la API externa".into())
            }
        }
        _ => Ok(provider.base().to_string()),
    }
}

/// Cabeceras de autenticación; para la nube exige que esté activada.
fn headers(access: &Access, name: &str) -> Result<(Provider, Vec<(&'static str, String)>)> {
    let provider = Provider::parse(name)?;
    if !provider.is_cloud() {
        return Ok((provider, Vec::new()));
    }
    if !cloud_enabled(access) {
        return Err("Los modelos externos/nube están desactivados".into());
    }
    if provider == Provider::Custom {
        let key = key_entry(provider, name)?.get_password().ok().unwrap_or_default();
        let list = if key.is_empty() {
            Vec::new()
        } else {
            vec![("authorization", format!("Bearer {key}"))]
        };
        return Ok((provider, list));
    }
    let key = key_entry(provider, name)?
        .get_password()
        .map_err(|_| "Falta la clave de API".to_string())?;
    let list = if provider == Provider::Anthropic {
        vec![("x-api-key", key), ("anthropic-version", "2023-06-01".into())]
    } else {
        vec![("authorization", format!("Bearer {key}"))]
    };
    Ok((provider, list))
}

fn failure(status: u16, body: impl Read) -> String {
    let mut text = String::new();
    let _ = body.take(MAX_ERROR_BYTES).read_to_string(&mut text);
    format!("HTTP {status}: {}", text.trim())
}

#[derive(Serialize)]
pub struct AiSettings {
    cloud: bool,
    openai_key: bool,
    anthropic_key: bool,
    google_key: bool,
    custom_key: bool,
}

fn has_key(provider: Provider, name: &str) -> bool {
    key_entry(provider, name).is_ok_and(|entry| entry.get_password().is_ok())
}

#[tauri::command]
pub fn ai_settings(access: State<'_, Access>) -> AiSettings {
    AiSettings {
        cloud: cloud_enabled(&access),
        openai_key: has_key(Provider::OpenAi, "openai"),
        anthropic_key: has_key(Provider::Anthropic, "anthropic"),
        google_key: has_key(Provider::Google, "google"),
        custom_key: has_key(Provider::Custom, "custom"),
    }
}

#[tauri::command]
pub fn ai_set_cloud(access: State<'_, Access>, enabled: bool) -> Result<()> {
    atomic_write(&access.data_dir().join("cloud.json"), enabled.to_string().as_bytes())
}

/// Guarda (o borra, si viene vacía) la clave en el Administrador de credenciales.
#[tauri::command]
pub fn ai_set_key(provider: String, key: String) -> Result<()> {
    let entry = key_entry(Provider::parse(&provider)?, &provider)?;
    let key = key.trim();
    if key.is_empty() {
        return match entry.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(error) => Err(error.to_string()),
        };
    }
    if key.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return Err("La clave no puede contener espacios".into());
    }
    entry.set_password(key).map_err(text_error)
}

#[tauri::command]
pub async fn ai_models(access: State<'_, Access>, provider: String) -> Result<Vec<String>> {
    let (provider, headers) = headers(&access, &provider)?;
    let base = provider_base(&access, provider)?;
    tauri::async_runtime::spawn_blocking(move || {
        // En LM Studio, /api/v0/models permite filtrar embeddings y priorizar modelos cargados.
        if provider == Provider::LmStudio {
            let root = base.strip_suffix("/v1").unwrap_or(&base);
            if let Ok(mut resp) = client(provider).get(format!("{root}/api/v0/models")).call() {
                if resp.status().as_u16() == 200 {
                    if let Ok(text) = resp.body_mut().read_to_string() {
                        if let Ok(value) = serde_json::from_str::<Value>(&text) {
                            if let Some(list) = value["data"].as_array() {
                                let mut items: Vec<(bool, String)> = list
                                    .iter()
                                    .filter(|item| item["type"].as_str() != Some("embeddings"))
                                    .filter_map(|item| {
                                        let id = item["id"].as_str()?.to_string();
                                        let loaded = item["state"].as_str() == Some("loaded");
                                        Some((loaded, id))
                                    })
                                    .collect();
                                items.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(&b.1)));
                                return Ok(items.into_iter().map(|(_, id)| id).collect());
                            }
                        }
                    }
                }
            }
        }

        let mut request = client(provider).get(format!("{base}/models"));
        for (name, value) in headers {
            request = request.header(name, value);
        }
        let mut response = request.call().map_err(text_error)?;
        let status = response.status().as_u16();
        if status != 200 {
            return Err(failure(status, response.body_mut().as_reader()));
        }
        let text = response.body_mut().read_to_string().map_err(text_error)?;
        let value: Value = serde_json::from_str(&text).map_err(text_error)?;
        let mut models: Vec<String> = value["data"]
            .as_array()
            .map(|list| {
                list.iter()
                    .filter_map(|item| item["id"].as_str())
                    .map(|id| id.strip_prefix("models/").unwrap_or(id).to_string())
                    .filter(|id| !id.to_ascii_lowercase().contains("embed"))
                    .collect()
            })
            .unwrap_or_default();
        models.sort();
        Ok(models)
    })
    .await
    .map_err(text_error)?
}

#[tauri::command]
pub async fn ai_model_limits(
    access: State<'_, Access>,
    provider: String,
) -> Result<std::collections::HashMap<String, u32>> {
    let (provider, headers) = headers(&access, &provider)?;
    let base = provider_base(&access, provider)?;
    tauri::async_runtime::spawn_blocking(move || {
        let mut limits = std::collections::HashMap::new();
        if provider == Provider::LmStudio {
            let root = base.strip_suffix("/v1").unwrap_or(&base);
            if let Ok(mut resp) = client(provider).get(format!("{root}/api/v0/models")).call() {
                if resp.status().as_u16() == 200 {
                    if let Ok(text) = resp.body_mut().read_to_string() {
                        if let Ok(value) = serde_json::from_str::<Value>(&text) {
                            if let Some(list) = value["data"].as_array() {
                                for item in list {
                                    if let Some(id) = item["id"].as_str() {
                                        let ctx = item["loaded_context_length"]
                                            .as_u64()
                                            .or_else(|| item["max_context_length"].as_u64());
                                        if let Some(c) = ctx.filter(|&n| n > 0) {
                                            limits.insert(id.to_string(), c as u32);
                                        }
                                    }
                                }
                                return Ok(limits);
                            }
                        }
                    }
                }
            }
        }
        let mut request = client(provider).get(format!("{base}/models"));
        for (name, value) in headers {
            request = request.header(name, value);
        }
        if let Ok(mut response) = request.call() {
            if response.status().as_u16() == 200 {
                if let Ok(text) = response.body_mut().read_to_string() {
                    if let Ok(value) = serde_json::from_str::<Value>(&text) {
                        if let Some(list) = value["data"].as_array() {
                            for item in list {
                                if let Some(id) = item["id"].as_str() {
                                    let clean_id = id.strip_prefix("models/").unwrap_or(id);
                                    let ctx = item["context_length"]
                                        .as_u64()
                                        .or_else(|| item["max_context_length"].as_u64());
                                    if let Some(c) = ctx.filter(|&n| n > 0) {
                                        limits.insert(clean_id.to_string(), c as u32);
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
        Ok(limits)
    })
    .await
    .map_err(text_error)?
}

/// Ventana de contexto que declara el proveedor para `model`, si la publica.
fn model_limit(listing: &Value, model: &str) -> Option<u64> {
    let item = listing["data"].as_array()?.iter().find(|item| item["id"].as_str() == Some(model))?;
    ["loaded_context_length", "max_context_length", "context_length"]
        .iter()
        .find_map(|key| item[*key].as_u64())
        .filter(|limit| *limit > 0)
}

#[tauri::command]
pub async fn ai_model_context(access: State<'_, Access>, provider: String, model: String) -> Result<Option<u64>> {
    if !matches!(provider.as_str(), "lmstudio" | "custom") {
        return Ok(None);
    }
    let (provider, headers) = headers(&access, &provider)?;
    let base = provider_base(&access, provider)?;
    tauri::async_runtime::spawn_blocking(move || {
        let url = if provider == Provider::LmStudio {
            format!("{}/api/v0/models", base.strip_suffix("/v1").unwrap_or(&base))
        } else {
            format!("{base}/models")
        };
        let mut request = client(provider).get(url);
        for (name, value) in headers {
            request = request.header(name, value);
        }
        let mut response = request.call().map_err(text_error)?;
        if response.status().as_u16() != 200 {
            return Ok(None);
        }
        let text = response.body_mut().read_to_string().map_err(text_error)?;
        Ok(serde_json::from_str::<Value>(&text).ok().and_then(|value| model_limit(&value, &model)))
    })
    .await
    .map_err(text_error)?
}

fn stream(
    provider: Provider,
    chat_url: String,
    headers: Vec<(&'static str, String)>,
    body: String,
    cancelled: &AtomicBool,
    on_data: &Channel<String>,
) -> Result<()> {
    let mut request = client(provider)
        .post(chat_url)
        .header("content-type", "application/json");
    for (name, value) in headers {
        request = request.header(name, value);
    }
    let mut response = request.send(body).map_err(text_error)?;
    let status = response.status().as_u16();
    if status != 200 {
        return Err(failure(status, response.body_mut().as_reader()));
    }
    let mut reader = BufReader::new(response.body_mut().as_reader());
    let mut line = Vec::new();
    while !cancelled.load(Ordering::Relaxed) {
        line.clear();
        let read = reader
            .by_ref()
            .take(MAX_LINE_BYTES)
            .read_until(b'\n', &mut line)
            .map_err(text_error)?;
        if read == 0 {
            break;
        }
        let text = String::from_utf8_lossy(&line);
        let Some(data) = text.trim_end().strip_prefix("data:").map(str::trim_start) else {
            continue;
        };
        if data == "[DONE]" {
            break;
        }
        on_data.send(data.to_string()).map_err(text_error)?;
    }
    // Los eventos pueden llegar después de la respuesta del comando: marca de fin.
    on_data.send("[END]".to_string()).map_err(text_error)?;
    Ok(())
}

/// Envía la conversación y reenvía cada evento del flujo a la interfaz.
#[tauri::command]
pub async fn ai_chat(
    access: State<'_, Access>,
    chats: State<'_, Chats>,
    id: u32,
    provider: String,
    body: Value,
    on_data: Channel<String>,
) -> Result<()> {
    let (provider, headers) = headers(&access, &provider)?;
    let base = provider_base(&access, provider)?;
    let chat_url = if provider == Provider::Anthropic {
        format!("{base}/messages")
    } else {
        format!("{base}/chat/completions")
    };
    let cancelled = Arc::new(AtomicBool::new(false));
    chats
        .cancelled
        .lock()
        .map_err(text_error)?
        .insert(id, Arc::clone(&cancelled));
    let result = tauri::async_runtime::spawn_blocking(move || {
        stream(provider, chat_url, headers, body.to_string(), &cancelled, &on_data)
    })
    .await
    .map_err(text_error);
    chats.cancelled.lock().map_err(text_error)?.remove(&id);
    result?
}

#[tauri::command]
pub fn ai_cancel(chats: State<'_, Chats>, id: u32) -> Result<()> {
    if let Some(flag) = chats.cancelled.lock().map_err(text_error)?.get(&id) {
        flag.store(true, Ordering::Relaxed);
    }
    Ok(())
}

/// La casilla de nube del autocompletado se lee del disco: no se fía de la interfaz.
fn inline_cloud_allowed(access: &Access) -> bool {
    std::fs::read_to_string(access.data_dir().join("settings.json"))
        .ok()
        .and_then(|json| serde_json::from_str::<Value>(&json).ok())
        .is_some_and(|v| v["aiInlineCompletion"]["allowCloud"] == true)
}

/// Completado FIM: independiente de `ai_chat`, sin streaming y con plazo de 1,5 s.
#[tauri::command]
pub async fn ai_complete(
    access: State<'_, Access>,
    fim_state: State<'_, fim::Fim>,
    provider: String,
    mut body: Value,
) -> Result<String> {
    let kind = Provider::parse(&provider)?;
    if matches!(kind, Provider::Anthropic | Provider::Google) {
        return Err("Este proveedor no ofrece FIM".into());
    }
    if kind.is_cloud() && !inline_cloud_allowed(&access) {
        return Err("El autocompletado en la nube está desactivado".into());
    }
    let (kind, headers) = headers(&access, &provider)?;
    let base = provider_base(&access, kind)?;
    let ollama = kind == Provider::Ollama;
    fim::clamp_body(&mut body, ollama)?;
    let url = if ollama {
        format!("{}/api/generate", base.strip_suffix("/v1").unwrap_or(&base))
    } else {
        format!("{base}/completions")
    };
    // Se cancela la anterior antes de encolar la nueva.
    let cancelled = fim_state.begin();
    let loading = fim_state.loading();
    tauri::async_runtime::spawn_blocking(move || {
        if !kind.is_cloud() {
            return fim::complete_local(&url, &body, ollama, &cancelled, &loading, fim::TIMEOUT);
        }
        let body = body.to_string();
        // En la nube (TLS) no se puede abortar la lectura: el plazo la acota y el resultado se descarta.
        let mut request = client(kind)
            .post(url)
            .config()
            .timeout_global(Some(fim::TIMEOUT))
            .build()
            .header("content-type", "application/json");
        for (name, value) in headers {
            request = request.header(name, value);
        }
        let mut response = request.send(body).map_err(text_error)?;
        let status = response.status().as_u16();
        if status != 200 {
            return Err(failure(status, response.body_mut().as_reader()));
        }
        let text = response.body_mut().read_to_string().map_err(text_error)?;
        if cancelled.load(Ordering::Relaxed) {
            return Err(fim::CANCELLED.into());
        }
        fim::completion_text(&text)
    })
    .await
    .map_err(text_error)?
}

#[tauri::command]
pub fn ai_complete_cancel(fim_state: State<'_, fim::Fim>, load: Option<bool>) {
    fim_state.cancel();
    if load == Some(true) {
        fim_state.abort_loading();
    }
}

#[derive(Serialize)]
pub struct CommandOutput {
    code: i32,
    stdout: String,
    stderr: String,
}

const CMD_TIMEOUT_SECS: u64 = 120;
const CMD_MAX_OUTPUT_BYTES: usize = 64 * 1024;

fn is_destructive_command(command: &str) -> bool {
    let low = command.trim().to_lowercase();
    if low.is_empty() {
        return false;
    }
    let verbs: &[&str] = &[
        "rm", "rmdir", "del", "erase", "rd", "remove-item", "move-item", "mv",
        "format", "format-volume", "diskpart", "taskkill", "stop-process", "kill",
        "reg", "shutdown", "restart-computer", "set-content", "out-file",
        "iex", "invoke-expression", "ri", "mi",
    ];
    for segment in low.split(|c| c == ';' || c == '|' || c == '&' || c == '\n') {
        let trimmed = segment.trim();
        let mut parts = trimmed.split_whitespace();
        let first = parts.next().unwrap_or("");
        if verbs.contains(&first) {
            return true;
        }
        if first == "copy-item" || first == "cp" || first == "cpi" {
            if trimmed.contains("-force") {
                return true;
            }
        }
        // Shell anidado: `cmd /c del x`, `powershell -c "rm x"`.
        let program = first.rsplit(['\\', '/']).next().unwrap_or(first).trim_end_matches(".exe");
        let nested = matches!(program, "cmd" | "powershell" | "pwsh" | "bash" | "sh");
        for tok in parts {
            if tok == "-encodedcommand" || tok == "-enc" {
                return true;
            }
            let bare = tok.trim_matches(|c| matches!(c, '"' | '\'' | '(' | ')' | '{' | '}'));
            if nested && verbs.contains(&bare) {
                return true;
            }
        }
    }
    if low.contains("git reset")
        || low.contains("git clean")
        || low.contains("git push")
        || low.contains("git rm")
        || low.contains("git checkout --")
        || low.contains("[io.file]::delete")
        || low.contains("[io.directory]::delete")
        || low.contains("system.io.file]::delete")
    {
        return true;
    }
    // Redirección simple o doble hacia archivo (`>` / `>>`), ignorando `|>`
    let bytes = low.as_bytes();
    for (i, &b) in bytes.iter().enumerate() {
        if b == b'>' && (i == 0 || bytes[i - 1] != b'|') {
            return true;
        }
    }
    false
}

fn read_capped_shared<R: Read>(mut reader: R, limit: usize, out: Arc<Mutex<(Vec<u8>, bool)>>) {
    let mut chunk = [0u8; 4096];
    loop {
        match reader.read(&mut chunk) {
            Ok(0) => break,
            Ok(n) => {
                if let Ok(mut guard) = out.lock() {
                    if guard.0.len() < limit {
                        let take = (limit - guard.0.len()).min(n);
                        guard.0.extend_from_slice(&chunk[..take]);
                        if take < n {
                            guard.1 = true;
                        }
                    } else {
                        guard.1 = true;
                    }
                }
            }
            Err(_) => break,
        }
    }
}

fn format_capped(buf: &Arc<Mutex<(Vec<u8>, bool)>>) -> String {
    let guard = match buf.lock() {
        Ok(g) => g,
        Err(p) => p.into_inner(),
    };
    let mut text = String::from_utf8_lossy(&guard.0).into_owned();
    if guard.1 {
        text.push_str("\n...[output truncated at 64 KB]");
    }
    text
}

/// Pregunta con un cuadro nativo de Windows. La interfaz no puede pulsarlo y el
/// botón preseleccionado es «Cancelar» (Esc y cerrar también cancelan).
#[cfg(target_os = "windows")]
fn native_confirm(owner: isize, title: &str, text: &str) -> bool {
    #[link(name = "user32")]
    extern "system" {
        fn MessageBoxW(hwnd: isize, text: *const u16, caption: *const u16, flags: u32) -> i32;
    }
    const MB_OKCANCEL: u32 = 0x0001;
    const MB_ICONWARNING: u32 = 0x0030;
    const MB_DEFBUTTON2: u32 = 0x0100;
    const MB_SETFOREGROUND: u32 = 0x0001_0000;
    const IDOK: i32 = 1;
    let wide = |value: &str| value.encode_utf16().chain(Some(0)).collect::<Vec<u16>>();
    let (text, title) = (wide(text), wide(title));
    let flags = MB_OKCANCEL | MB_ICONWARNING | MB_DEFBUTTON2 | MB_SETFOREGROUND;
    // SAFETY: ambas cadenas terminan en cero y viven hasta que vuelve la llamada.
    unsafe { MessageBoxW(owner, text.as_ptr(), title.as_ptr(), flags) == IDOK }
}

#[cfg(not(target_os = "windows"))]
fn native_confirm(_owner: isize, _title: &str, _text: &str) -> bool {
    false
}

fn main_window(app: &AppHandle) -> isize {
    #[cfg(target_os = "windows")]
    {
        app.get_webview_window("main")
            .and_then(|window| window.hwnd().ok())
            .map(|hwnd| hwnd.0 as isize)
            .unwrap_or(0)
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = app;
        0
    }
}

async fn ask_user(app: &AppHandle, title: &'static str, text: String) -> Result<bool> {
    let owner = main_window(app);
    tauri::async_runtime::spawn_blocking(move || native_confirm(owner, title, &text))
        .await
        .map_err(text_error)
}

/// Turbo solo lo activa el usuario: se confirma en un cuadro nativo y se guarda
/// en un archivo que la interfaz no puede escribir por otra vía.
fn turbo_enabled(access: &Access) -> bool {
    access.data_dir().join("turbo.flag").is_file()
}

#[tauri::command]
pub async fn agent_set_turbo(app: AppHandle, access: State<'_, Access>, enabled: bool) -> Result<bool> {
    let flag = access.data_dir().join("turbo.flag");
    if !enabled {
        let _ = std::fs::remove_file(flag);
        return Ok(false);
    }
    if turbo_enabled(&access) {
        return Ok(true);
    }
    let accepted = ask_user(
        &app,
        "Kuro · Turbo",
        "En modo Turbo el agente edita archivos y ejecuta comandos, incluidos los destructivos, sin preguntar.\n\n¿Activar Turbo?".into(),
    )
    .await?;
    if accepted {
        atomic_write(&flag, b"1")?;
    }
    Ok(accepted)
}

#[tauri::command]
pub fn agent_command_risk(command: String) -> bool {
    is_destructive_command(&command)
}

/// Modelo de confianza: la interfaz no puede autorizar un comando destructivo.
/// Fuera de Turbo (ver `agent_set_turbo`) lo aprueba el usuario en un cuadro
/// nativo que abre este proceso.
#[tauri::command]
pub async fn agent_run_command(
    app: AppHandle,
    access: State<'_, Access>,
    cwd: String,
    command: String,
) -> Result<CommandOutput> {
    if command.trim().is_empty() {
        return Err("El comando está vacío".into());
    }
    let dir = access.check(&cwd)?;
    if !dir.is_dir() {
        return Err("La carpeta del proyecto no existe".into());
    }
    if is_destructive_command(&command) && !turbo_enabled(&access) {
        let shown: String = command.chars().take(1500).collect();
        let text = format!("El agente quiere ejecutar un comando que puede borrar o sobrescribir:\n\n{shown}\n\nCarpeta: {}", dir.display());
        if !ask_user(&app, "Kuro · Comando destructivo", text).await? {
            return Err("Command rejected by the user.".into());
        }
    }

    tauri::async_runtime::spawn_blocking(move || {
        use std::process::Stdio;
        let mut cmd = {
            #[cfg(target_os = "windows")]
            {
                use std::os::windows::process::CommandExt;
                const CREATE_NO_WINDOW: u32 = 0x0800_0000;
                let mut c = std::process::Command::new("powershell.exe");
                c.args(["-NoProfile", "-NonInteractive", "-Command", &command])
                    .creation_flags(CREATE_NO_WINDOW);
                c
            }
            #[cfg(not(target_os = "windows"))]
            {
                let mut c = std::process::Command::new("sh");
                c.args(["-c", &command]);
                c
            }
        };

        let mut child = cmd
            .current_dir(&dir)
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(text_error)?;

        let out_buf = Arc::new(Mutex::new((Vec::new(), false)));
        let err_buf = Arc::new(Mutex::new((Vec::new(), false)));
        let (done_tx, done_rx) = std::sync::mpsc::channel();
        let stdout_pipe = child.stdout.take();
        let stderr_pipe = child.stderr.take();
        let out_clone = Arc::clone(&out_buf);
        let err_clone = Arc::clone(&err_buf);
        let done_tx2 = done_tx.clone();
        std::thread::spawn(move || {
            if let Some(p) = stdout_pipe {
                read_capped_shared(p, CMD_MAX_OUTPUT_BYTES, out_clone);
            }
            let _ = done_tx.send(());
        });
        std::thread::spawn(move || {
            if let Some(p) = stderr_pipe {
                read_capped_shared(p, CMD_MAX_OUTPUT_BYTES, err_clone);
            }
            let _ = done_tx2.send(());
        });

        let pid = child.id();
        let start = std::time::Instant::now();
        let timeout = Duration::from_secs(CMD_TIMEOUT_SECS);
        let mut timed_out = false;
        let status = loop {
            match child.try_wait().map_err(text_error)? {
                Some(st) => break Some(st),
                None => {
                    if start.elapsed() >= timeout {
                        #[cfg(target_os = "windows")]
                        {
                            use std::os::windows::process::CommandExt;
                            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
                            let _ = std::process::Command::new("taskkill")
                                .args(["/PID", &pid.to_string(), "/T", "/F"])
                                .creation_flags(CREATE_NO_WINDOW)
                                .output();
                        }
                        let _ = child.kill();
                        let _ = child.wait();
                        timed_out = true;
                        break None;
                    }
                    std::thread::sleep(Duration::from_millis(50));
                }
            }
        };

        let _ = done_rx.recv_timeout(Duration::from_millis(250));
        let _ = done_rx.recv_timeout(Duration::from_millis(250));
        let stdout = format_capped(&out_buf);
        let mut stderr = format_capped(&err_buf);
        if timed_out {
            if !stderr.is_empty() {
                stderr.push('\n');
            }
            stderr.push_str("[Timeout: el comando excedió los 120 segundos y fue terminado]");
        }

        Ok(CommandOutput {
            code: status.and_then(|s| s.code()).unwrap_or(-1),
            stdout,
            stderr,
        })
    })
    .await
    .map_err(text_error)?
}

#[derive(Serialize)]
pub struct SkillInfo {
    id: String,
    name: String,
    description: String,
    instructions: String,
    source: String,
    path: String,
    /// Falso si viene de un proyecto en el que aún no se ha confiado.
    trusted: bool,
}

fn parse_skill_md(fallback_name: &str, raw: &str, source: &str, path: &std::path::Path) -> SkillInfo {
    let trimmed = raw.trim();
    let mut name = fallback_name.to_string();
    let mut description = String::new();
    let mut body = trimmed;

    if let Some(rest) = trimmed.strip_prefix("---") {
        if let Some(end) = rest.find("\n---") {
            let front = &rest[..end];
            body = rest[end + 4..].trim();
            for line in front.lines() {
                if let Some((k, v)) = line.split_once(':') {
                    let key = k.trim().to_ascii_lowercase();
                    let val = v.trim().trim_matches('"').trim_matches('\'');
                    if key == "name" && !val.is_empty() {
                        name = val.to_string();
                    } else if key == "description" && !val.is_empty() {
                        description = val.to_string();
                    }
                }
            }
        }
    }

    if description.is_empty() {
        description = body
            .lines()
            .map(str::trim)
            .find(|l| !l.is_empty() && !l.starts_with('#'))
            .unwrap_or("Local skill")
            .chars()
            .take(120)
            .collect();
    }

    SkillInfo {
        id: name.to_lowercase().replace(' ', "-"),
        name,
        description,
        instructions: body.chars().take(8000).collect(),
        source: source.to_string(),
        path: path.to_string_lossy().into_owned(),
        trusted: true,
    }
}

fn collect_skills_dir(dir: &std::path::Path, source: &str, out: &mut Vec<SkillInfo>) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            let skill_md = path.join("SKILL.md");
            if skill_md.is_file() {
                if let Ok(raw) = std::fs::read_to_string(&skill_md) {
                    let fallback = path
                        .file_name()
                        .and_then(|n| n.to_str())
                        .unwrap_or("skill");
                    out.push(parse_skill_md(fallback, &raw, source, &skill_md));
                }
            }
        } else if path.extension().and_then(|e| e.to_str()).is_some_and(|e| e.eq_ignore_ascii_case("md")) {
            if let Ok(raw) = std::fs::read_to_string(&path) {
                let fallback = path
                    .file_stem()
                    .and_then(|n| n.to_str())
                    .unwrap_or("skill");
                out.push(parse_skill_md(fallback, &raw, source, &path));
            }
        }
    }
}

#[tauri::command]
pub fn agent_list_skills(access: State<'_, Access>, roots: Vec<String>) -> Vec<SkillInfo> {
    let mut list = Vec::new();
    for root in &roots {
        let Ok(base) = access.check(root) else { continue };
        let from = list.len();
        collect_skills_dir(&base.join(".kuro").join("skills"), ".kuro/skills", &mut list);
        collect_skills_dir(&base.join("skills"), "skills", &mut list);
        let trusted = is_trusted(&access, &base);
        list[from..].iter_mut().for_each(|skill| skill.trusted = trusted);
    }
    collect_skills_dir(&access.data_dir().join("skills"), "user", &mut list);
    let mut seen = std::collections::HashSet::new();
    list.retain(|s| seen.insert(s.id.clone()));
    list.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    list
}

fn slugify(name: &str) -> String {
    let s: String = name
        .trim()
        .to_lowercase()
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
        .collect();
    let trimmed = s.trim_matches('-').to_string();
    if trimmed.is_empty() { "skill".into() } else { trimmed }
}

/// Únicas carpetas donde se crean, editan o borran skills.
fn skill_dirs(access: &Access, roots: &[String]) -> Vec<PathBuf> {
    let mut dirs = vec![access.data_dir().join("skills")];
    for base in roots.iter().filter_map(|root| access.check(root).ok()) {
        dirs.push(base.join(".kuro").join("skills"));
        dirs.push(base.join("skills"));
    }
    dirs
}

/// Ruta real del skill, solo si es un `.md` dentro de una carpeta de skills.
fn skill_target(path: &Path, dirs: &[PathBuf]) -> Result<PathBuf> {
    let denied = || "El archivo no es un skill de este proyecto ni del usuario".to_string();
    if !path.extension().is_some_and(|e| e.eq_ignore_ascii_case("md")) {
        return Err(denied());
    }
    // Se canonicaliza el archivo, no solo su carpeta: así no vale un enlace.
    let real = match dunce::canonicalize(path) {
        Ok(real) => real,
        Err(_) => {
            let name = path.file_name().ok_or_else(denied)?;
            let parent = path.parent().ok_or_else(denied)?;
            dunce::canonicalize(parent).map_err(|_| denied())?.join(name)
        }
    };
    let inside = dirs
        .iter()
        .filter_map(|dir| dunce::canonicalize(dir).ok())
        .any(|dir| real.starts_with(&dir) && real != dir);
    if inside {
        Ok(real)
    } else {
        Err(denied())
    }
}

#[tauri::command]
pub fn agent_save_skill(
    access: State<'_, Access>,
    roots: Vec<String>,
    existing_path: Option<String>,
    name: String,
    description: String,
    instructions: String,
) -> Result<String> {
    let name = name.trim();
    if name.is_empty() {
        return Err("El nombre del skill no puede estar vacío".into());
    }
    let path = if let Some(p) = existing_path.filter(|s| !s.trim().is_empty()) {
        skill_target(Path::new(&p), &skill_dirs(&access, &roots))?
    } else {
        let dir = match roots.first() {
            Some(root) => access.check(root)?.join(".kuro").join("skills"),
            None => access.data_dir().join("skills"),
        };
        std::fs::create_dir_all(&dir).map_err(text_error)?;
        skill_target(&dir.join(format!("{}.md", slugify(name))), &skill_dirs(&access, &roots))?
    };
    let clean_desc = description.trim().replace('\n', " ");
    let content = format!(
        "---\nname: {}\ndescription: {}\n---\n\n{}\n",
        name,
        clean_desc,
        instructions.trim()
    );
    atomic_write(&path, content.as_bytes())?;
    Ok(path.to_string_lossy().into_owned())
}

#[tauri::command]
pub fn agent_delete_skill(access: State<'_, Access>, roots: Vec<String>, path: String) -> Result<()> {
    let p = skill_target(Path::new(&path), &skill_dirs(&access, &roots))?;
    if !p.is_file() {
        return Err("El archivo del skill no existe".into());
    }
    std::fs::remove_file(&p).map_err(text_error)
}

#[derive(Serialize)]
pub struct RulesPayload {
    has_project: bool,
    /// Las reglas del proyecto solo se envían al modelo si es verdadero.
    project_trusted: bool,
    project_rules: String,
    global_rules: String,
}

#[tauri::command]
pub fn agent_read_rules(access: State<'_, Access>, roots: Vec<String>) -> RulesPayload {
    let project = roots.first().and_then(|root| access.check(root).ok());
    let (has_project, project_trusted, project_rules) = match project {
        Some(base) => {
            let content = std::fs::read_to_string(base.join("AGENTS.md")).unwrap_or_default();
            (true, is_trusted(&access, &base), content)
        }
        None => (false, false, String::new()),
    };
    let global_rules = std::fs::read_to_string(access.data_dir().join("rules.md")).unwrap_or_default();
    RulesPayload {
        has_project,
        project_trusted,
        project_rules,
        global_rules,
    }
}

#[tauri::command]
pub fn agent_write_rules(
    access: State<'_, Access>,
    roots: Vec<String>,
    project_rules: Option<String>,
    global_rules: Option<String>,
) -> Result<()> {
    if let (Some(root), Some(text)) = (roots.first(), project_rules) {
        atomic_write(&access.check(root)?.join("AGENTS.md"), text.as_bytes())?;
    }
    if let Some(text) = global_rules {
        atomic_write(&access.data_dir().join("rules.md"), text.as_bytes())?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    #[test]
    fn destructive_commands_are_detected() {
        assert!(is_destructive_command("rm -rf ./dist"));
        assert!(is_destructive_command("del /f foo.txt"));
        assert!(is_destructive_command("git reset --hard HEAD~1"));
        assert!(is_destructive_command("git push origin main"));
        assert!(is_destructive_command("git rm secret.txt"));
        assert!(is_destructive_command("Set-Content a.txt 'x'"));
        assert!(is_destructive_command("Copy-Item a b -Force"));
        assert!(is_destructive_command("iex (irm http://x)"));
        assert!(is_destructive_command("powershell -EncodedCommand ZQBjAGgAbwA="));
        assert!(is_destructive_command("echo secret > out.txt"));
        assert!(is_destructive_command("cmd /c del x.txt"));
        assert!(is_destructive_command("powershell -c \"Remove-Item x\""));

        assert!(!is_destructive_command("echo rm"));
        assert!(!is_destructive_command("git log --grep=rm"));
        assert!(!is_destructive_command("cargo test"));
        assert!(!is_destructive_command("cargo test -- --format terse"));
        assert!(!is_destructive_command("npm run build"));
        assert!(!is_destructive_command("git status"));
        assert!(!is_destructive_command("git diff"));
    }

    #[test]
    fn skill_target_stays_inside_skill_folders() {
        let base = std::env::temp_dir().join(format!("kuro_skill_test_{}", std::process::id()));
        let skills = base.join("ws").join("skills");
        std::fs::create_dir_all(&skills).unwrap();
        std::fs::write(base.join("ws").join("README.md"), "x").unwrap();
        let dirs = vec![skills.clone()];

        assert!(skill_target(&skills.join("a.md"), &dirs).is_ok());
        assert!(skill_target(&skills.join("a.txt"), &dirs).is_err());
        assert!(skill_target(&base.join("ws").join("README.md"), &dirs).is_err());
        assert!(skill_target(&skills.join("..").join("README.md"), &dirs).is_err());

        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn model_limit_reads_known_fields() {
        let listing = serde_json::json!({"data": [{"id": "a", "max_context_length": 8192}, {"id": "b"}]});
        assert_eq!(model_limit(&listing, "a"), Some(8192));
        assert_eq!(model_limit(&listing, "b"), None);
        assert_eq!(model_limit(&listing, "zz"), None);
    }

    #[test]
    fn read_capped_truncates_large_output() {
        let data = vec![b'a'; 100];
        let buf = Arc::new(Mutex::new((Vec::new(), false)));
        read_capped_shared(Cursor::new(data), 32, Arc::clone(&buf));
        let text = format_capped(&buf);
        assert!(text.starts_with(&"a".repeat(32)));
        assert!(text.contains("truncated"));

        let small = b"hello world".to_vec();
        let buf2 = Arc::new(Mutex::new((Vec::new(), false)));
        read_capped_shared(Cursor::new(small), 32, Arc::clone(&buf2));
        assert_eq!(format_capped(&buf2), "hello world");
    }
}
