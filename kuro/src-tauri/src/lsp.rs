//! Servidores de lenguaje ya instalados (LSP por stdin/stdout).
//! La interfaz elige un lenguaje, nunca un ejecutable, y solo se arrancan en
//! carpetas de confianza: pueden ejecutar código del proyecto al analizarlo.

use crate::files::{atomic_write, Access};
use serde::Serialize;
use serde_json::Value;
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use tauri::ipc::Channel;
use tauri::{AppHandle, Manager, State};

const CREATE_NO_WINDOW: u32 = 0x0800_0000;
const MAX_MESSAGE: usize = 64 * 1024 * 1024;
const STDERR_TAIL: usize = 2000;

type Result<T> = std::result::Result<T, String>;
type Candidate = (&'static str, &'static [&'static str]);

fn text_error(error: impl std::fmt::Display) -> String {
    error.to_string()
}

/// Servidores admitidos por lenguaje y cómo instalarlos si faltan.
fn registry(language: &str) -> Option<(&'static [Candidate], &'static str)> {
    Some(match language {
        "rust" => (&[("rust-analyzer", &[])], "rustup component add rust-analyzer"),
        "cpp" => (&[("clangd", &["--background-index"])], "winget install LLVM.LLVM"),
        "typescript" => (
            &[("typescript-language-server", &["--stdio"])],
            "npm install -g typescript-language-server typescript",
        ),
        "python" => (
            &[
                ("pyright-langserver", &["--stdio"]),
                ("basedpyright-langserver", &["--stdio"]),
                ("pylsp", &[]),
            ],
            "npm install -g pyright",
        ),
        "go" => (&[("gopls", &[])], "go install golang.org/x/tools/gopls@latest"),
        "java" => (&[("jdtls", &[])], "Install Eclipse JDT Language Server and add jdtls to PATH"),
        "csharp" => (&[("csharp-ls", &[])], "dotnet tool install --global csharp-ls"),
        "dart" => (&[("dart", &["language-server"])], "Install the Dart or Flutter SDK"),
        "html" => (
            &[("vscode-html-language-server", &["--stdio"])],
            "npm install -g vscode-langservers-extracted",
        ),
        "css" => (
            &[("vscode-css-language-server", &["--stdio"])],
            "npm install -g vscode-langservers-extracted",
        ),
        "json" => (
            &[("vscode-json-language-server", &["--stdio"])],
            "npm install -g vscode-langservers-extracted",
        ),
        _ => return None,
    })
}

/// Solo carpetas absolutas del PATH: nunca la del proyecto.
pub(crate) fn find_program(name: &str) -> Option<PathBuf> {
    let path = std::env::var_os("PATH")?;
    std::env::split_paths(&path)
        .filter(|dir| dir.is_absolute())
        .flat_map(|dir| ["exe", "cmd", "bat"].map(|ext| dir.join(format!("{name}.{ext}"))))
        .filter(|file| file.is_file())
        .find_map(without_updater)
}

/// El `dart.bat` de Flutter puede descargar actualizaciones al ejecutarse:
/// se usa directamente el `dart.exe` que ya tenga en su caché.
fn without_updater(file: PathBuf) -> Option<PathBuf> {
    let flutter_wrapper = file.file_name().is_some_and(|n| n.eq_ignore_ascii_case("dart.bat"))
        && file.with_file_name("flutter.bat").is_file();
    if !flutter_wrapper {
        return Some(file);
    }
    Some(file.with_file_name(r"cache\dart-sdk\bin\dart.exe")).filter(|exe| exe.is_file())
}

struct Server {
    child: Child,
    stdin: Arc<Mutex<ChildStdin>>,
}

#[derive(Default)]
pub struct Lsp {
    next: AtomicU32,
    servers: Arc<Mutex<HashMap<u32, Server>>>,
}

impl Lsp {
    pub fn stop_all(&self) {
        if let Ok(mut servers) = self.servers.lock() {
            for (_, mut server) in servers.drain() {
                let _ = server.child.kill();
            }
        }
    }
}

fn percent_decode(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        let hex = (bytes[index] == b'%')
            .then(|| text.get(index + 1..index + 3))
            .flatten()
            .and_then(|pair| u8::from_str_radix(pair, 16).ok());
        match hex {
            Some(byte) => {
                out.push(byte);
                index += 3;
            }
            None => {
                out.push(bytes[index]);
                index += 1;
            }
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// Los destinos que el servidor devuelve (p. ej. la biblioteca estándar) se pueden leer.
fn allow_locations(access: &Access, value: &Value) {
    match value {
        Value::Object(map) => {
            for (key, item) in map {
                match item.as_str() {
                    Some(uri) if key == "uri" || key == "targetUri" => {
                        if let Some(path) = uri.strip_prefix("file:///") {
                            access.allow_read(Path::new(&percent_decode(path).replace('/', "\\")));
                        }
                    }
                    _ => allow_locations(access, item),
                }
            }
        }
        Value::Array(items) => items.iter().for_each(|item| allow_locations(access, item)),
        _ => {}
    }
}

pub(crate) fn read_message(reader: &mut impl BufRead) -> Option<Vec<u8>> {
    let mut length = None;
    loop {
        let mut line = String::new();
        if reader.read_line(&mut line).ok()? == 0 {
            return None;
        }
        let line = line.trim_end();
        if line.is_empty() {
            break;
        }
        if let Some(value) = line.strip_prefix("Content-Length:") {
            length = value.trim().parse::<usize>().ok();
        }
    }
    let mut body = vec![0; length.filter(|len| *len <= MAX_MESSAGE)?];
    reader.read_exact(&mut body).ok()?;
    Some(body)
}

fn trusted_list(access: &Access) -> Vec<String> {
    std::fs::read_to_string(access.data_dir().join("trusted-lsp.json"))
        .ok()
        .and_then(|json| serde_json::from_str(&json).ok())
        .unwrap_or_default()
}

pub(crate) fn is_trusted(access: &Access, dir: &Path) -> bool {
    trusted_list(access).iter().any(|item| Path::new(item) == dir)
}

#[tauri::command]
pub fn lsp_trust(access: State<'_, Access>, root: String) -> Result<()> {
    let dir = access.check(&root)?.to_string_lossy().into_owned();
    let mut list = trusted_list(&access);
    list.push(dir);
    let json = serde_json::to_string(&list).map_err(text_error)?;
    atomic_write(&access.data_dir().join("trusted-lsp.json"), json.as_bytes())
}

#[derive(Serialize)]
pub struct Started {
    id: u32,
    name: String,
}

#[tauri::command]
pub async fn lsp_start(
    app: AppHandle,
    access: State<'_, Access>,
    lsp: State<'_, Lsp>,
    root: String,
    language: String,
    on_message: Channel<String>,
    on_exit: Channel<String>,
) -> Result<Started> {
    let dir = access.check(&root)?;
    let (candidates, hint) = registry(&language).ok_or("UNSUPPORTED")?;
    let (name, program, args) = candidates
        .iter()
        .find_map(|(name, args)| find_program(name).map(|program| (*name, program, *args)))
        .ok_or_else(|| format!("MISSING:{}|{hint}", candidates[0].0))?;
    if !trusted_list(&access).contains(&dir.to_string_lossy().into_owned()) {
        return Err(format!("UNTRUSTED:{name}"));
    }

    let mut child = Command::new(program)
        .args(args)
        .current_dir(&dir)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .creation_flags(CREATE_NO_WINDOW)
        .spawn()
        .map_err(|error| format!("No se pudo iniciar {name}: {error}"))?;
    let (Some(stdin), Some(stdout), Some(mut stderr)) =
        (child.stdin.take(), child.stdout.take(), child.stderr.take())
    else {
        return Err("No se pudo conectar con el servidor".into());
    };

    let id = lsp.next.fetch_add(1, Ordering::Relaxed) + 1;
    lsp.servers.lock().map_err(text_error)?.insert(
        id,
        Server {
            child,
            stdin: Arc::new(Mutex::new(stdin)),
        },
    );

    // Se guarda el final de stderr para explicar un fallo de arranque.
    let errors = std::thread::spawn(move || {
        let mut tail = Vec::new();
        let mut chunk = [0u8; 1024];
        while let Ok(read @ 1..) = stderr.read(&mut chunk) {
            tail.extend_from_slice(&chunk[..read]);
            let excess = tail.len().saturating_sub(STDERR_TAIL);
            tail.drain(..excess);
        }
        String::from_utf8_lossy(&tail).trim().to_string()
    });

    let servers = Arc::clone(&lsp.servers);
    std::thread::spawn(move || {
        let mut reader = BufReader::new(stdout);
        while let Some(body) = read_message(&mut reader) {
            if let Ok(value) = serde_json::from_slice::<Value>(&body) {
                if let Some(result) = value.get("result") {
                    allow_locations(&app.state::<Access>(), result);
                }
            }
            if on_message.send(String::from_utf8_lossy(&body).into_owned()).is_err() {
                break;
            }
        }
        let removed = servers.lock().ok().and_then(|mut open| open.remove(&id));
        if let Some(mut server) = removed {
            let _ = server.child.kill();
            let _ = server.child.wait();
        }
        let _ = on_exit.send(errors.join().unwrap_or_default());
    });

    Ok(Started {
        id,
        name: name.to_string(),
    })
}

#[tauri::command]
pub async fn lsp_send(lsp: State<'_, Lsp>, id: u32, message: String) -> Result<()> {
    let stdin = {
        let servers = lsp.servers.lock().map_err(text_error)?;
        Arc::clone(&servers.get(&id).ok_or("El servidor ya se cerró")?.stdin)
    };
    let mut stdin = stdin.lock().map_err(text_error)?;
    write!(stdin, "Content-Length: {}\r\n\r\n{message}", message.len()).map_err(text_error)?;
    stdin.flush().map_err(text_error)
}

#[tauri::command]
pub fn lsp_stop(lsp: State<'_, Lsp>, id: u32) -> Result<()> {
    let removed = lsp.servers.lock().map_err(text_error)?.remove(&id);
    if let Some(mut server) = removed {
        server.child.kill().map_err(text_error)?;
        let _ = server.child.wait();
    }
    Ok(())
}
