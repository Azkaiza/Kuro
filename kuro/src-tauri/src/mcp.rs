//! Cliente MCP local por `stdio` (JSON-RPC 2.0, un mensaje por línea).
//! La interfaz elige un servidor por su identificador, nunca un ejecutable: los comandos
//! salen de `mcp.json`. Los del proyecto solo se ejecutan si el usuario confió en ese
//! archivo concreto; si cambia, vuelve a estar bloqueado.

use crate::files::{atomic_write, Access};
use crate::lsp::find_program;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::hash_map::DefaultHasher;
use std::collections::{BTreeMap, BTreeSet, HashMap, VecDeque};
use std::hash::{Hash, Hasher};
use std::io::{BufRead, BufReader, Read, Write};
use std::os::windows::io::AsRawHandle;
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{channel, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};
use tauri::State;

const CREATE_NO_WINDOW: u32 = 0x0800_0000;
const PROTOCOL_VERSION: &str = "2025-06-18";
const START_TIMEOUT: Duration = Duration::from_secs(20);
const CALL_TIMEOUT: Duration = Duration::from_secs(20);
const CLOSE_GRACE: Duration = Duration::from_millis(500);
const MAX_LINE_BYTES: u64 = 8 * 1024 * 1024;
const MAX_CONFIG_BYTES: u64 = 256 * 1024;
const LOG_BYTES: usize = 16 * 1024;
const MAX_TOOLS: usize = 100;
const MAX_PAGES: usize = 10;
const DEFAULT_OUTPUT_CHARS: usize = 4000;

type Result<T> = std::result::Result<T, String>;

fn text_error(error: impl std::fmt::Display) -> String {
    error.to_string()
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

/* ---------- Configuración y confianza ---------- */

#[derive(Clone, Copy, PartialEq, Debug)]
enum Source {
    User,
    Workspace,
}

impl Source {
    fn key(self) -> &'static str {
        match self {
            Self::User => "user",
            Self::Workspace => "workspace",
        }
    }
}

#[derive(Deserialize, Default)]
struct RawServer {
    #[serde(default)]
    command: String,
    #[serde(default)]
    args: Vec<String>,
    #[serde(default)]
    env: BTreeMap<String, String>,
    enabled: Option<bool>,
}

#[derive(Clone, Debug)]
struct Spec {
    id: String,
    name: String,
    source: Source,
    command: String,
    args: Vec<String>,
    env: BTreeMap<String, String>,
    enabled: bool,
    trusted: bool,
    /// Motivo por el que la entrada no se puede usar.
    problem: Option<String>,
}

impl Spec {
    /// Cambia cuando cambia lo que se ejecutaría.
    fn fingerprint(&self) -> String {
        let mut hasher = DefaultHasher::new();
        (self.source.key(), &self.command, &self.args, &self.env).hash(&mut hasher);
        format!("{:016x}", hasher.finish())
    }

    fn usable(&self) -> bool {
        self.enabled && self.trusted && self.problem.is_none()
    }
}

#[derive(Default)]
struct Catalog {
    specs: Vec<Spec>,
    errors: Vec<String>,
    /// Contenido de `.kuro/mcp.json`: es lo que se muestra y en lo que se confía.
    project_config: Option<String>,
    project_trusted: bool,
}

/// Decisiones del usuario sobre los servidores, fuera de los archivos de configuración.
#[derive(Serialize, Deserialize, Default)]
struct Choices {
    #[serde(default)]
    enabled: BTreeMap<String, bool>,
    /// Herramientas que en Auto y Turbo ya no preguntan.
    #[serde(default)]
    allowed: BTreeSet<String>,
}

fn read_json<T: Default + for<'de> Deserialize<'de>>(path: &Path) -> T {
    std::fs::read_to_string(path)
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default()
}

fn write_json(path: &Path, value: &impl Serialize) -> Result<()> {
    let text = serde_json::to_string_pretty(value).map_err(text_error)?;
    atomic_write(path, text.as_bytes())
}

fn read_config(path: &Path) -> Result<Option<String>> {
    let file = match std::fs::File::open(path) {
        Ok(file) => file,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(format!("{}: {error}", path.display())),
    };
    let mut text = String::new();
    file.take(MAX_CONFIG_BYTES + 1)
        .read_to_string(&mut text)
        .map_err(|error| format!("{}: {error}", path.display()))?;
    if text.len() as u64 > MAX_CONFIG_BYTES {
        return Err(format!("{}: el archivo es demasiado grande", path.display()));
    }
    Ok(Some(text))
}

fn parse_config(text: &str, source: Source, trusted: bool) -> Result<Vec<Spec>> {
    let value: Value = serde_json::from_str(text.trim_start_matches('\u{feff}')).map_err(text_error)?;
    let Some(servers) = value.get("mcpServers") else {
        return Ok(Vec::new());
    };
    let servers = servers.as_object().ok_or("\"mcpServers\" debe ser un objeto")?;
    Ok(servers
        .iter()
        .map(|(name, entry)| {
            let (raw, mut problem) = match RawServer::deserialize(entry) {
                Ok(raw) => (raw, None),
                Err(error) => (RawServer::default(), Some(error.to_string())),
            };
            if problem.is_none() && raw.command.trim().is_empty() {
                problem = Some("Falta \"command\": solo se admiten servidores locales por stdio".into());
            }
            Spec {
                id: format!("{}:{name}", source.key()),
                name: name.clone(),
                source,
                command: raw.command,
                args: raw.args,
                env: raw.env,
                enabled: raw.enabled.unwrap_or(true),
                trusted,
                problem,
            }
        })
        .collect())
}

fn trusted_configs(data_dir: &Path) -> HashMap<String, String> {
    read_json(&data_dir.join("trusted-mcp.json"))
}

fn load_catalog(data_dir: &Path, root: Option<&Path>) -> Catalog {
    let mut catalog = Catalog::default();
    let user = data_dir.join("mcp.json");
    match read_config(&user).and_then(|text| text.map_or(Ok(Vec::new()), |text| parse_config(&text, Source::User, true))) {
        Ok(specs) => catalog.specs = specs,
        Err(error) => catalog.errors.push(format!("User mcp.json: {error}")),
    }

    let Some(root) = root else { return catalog };
    let text = match read_config(&root.join(".kuro").join("mcp.json")) {
        Ok(Some(text)) => text,
        Ok(None) => return catalog,
        Err(error) => {
            catalog.errors.push(format!("Workspace mcp.json: {error}"));
            return catalog;
        }
    };
    let key = root.to_string_lossy().into_owned();
    catalog.project_trusted = trusted_configs(data_dir).get(&key) == Some(&text);
    match parse_config(&text, Source::Workspace, catalog.project_trusted) {
        Ok(specs) => {
            for mut spec in specs {
                // El proyecto no puede suplantar a un servidor del usuario.
                if catalog.specs.iter().any(|other| other.name == spec.name) {
                    spec.problem = Some("Ya hay un servidor de usuario con este nombre".into());
                }
                catalog.specs.push(spec);
            }
        }
        Err(error) => catalog.errors.push(format!("Workspace mcp.json: {error}")),
    }
    catalog.project_config = Some(text);
    catalog
}

fn choice_key(spec: &Spec, root: Option<&Path>) -> String {
    match (spec.source, root) {
        (Source::Workspace, Some(root)) => format!("{}|{}", spec.id, root.display()),
        _ => spec.id.clone(),
    }
}

/// Aplica las decisiones guardadas sobre qué está activado.
fn load_with_choices(data_dir: &Path, root: Option<&Path>) -> (Catalog, Choices) {
    let mut catalog = load_catalog(data_dir, root);
    let choices: Choices = read_json(&data_dir.join("mcp-state.json"));
    for spec in &mut catalog.specs {
        if let Some(enabled) = choices.enabled.get(&choice_key(spec, root)) {
            spec.enabled = *enabled;
        }
    }
    (catalog, choices)
}

/// Solo nombres que estén en el PATH, o rutas absolutas: nunca algo relativo al proyecto.
fn resolve_command(command: &str) -> Option<PathBuf> {
    let path = Path::new(command);
    if path.is_absolute() {
        return path.is_file().then(|| path.to_path_buf());
    }
    if command.is_empty() || command.contains(['/', '\\', ':']) {
        return None;
    }
    let has_extension = path
        .extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| ["exe", "cmd", "bat"].iter().any(|known| ext.eq_ignore_ascii_case(known)));
    if !has_extension {
        return find_program(command);
    }
    std::env::split_paths(&std::env::var_os("PATH")?)
        .filter(|dir| dir.is_absolute())
        .map(|dir| dir.join(command))
        .find(|file| file.is_file())
}

/* ---------- Procesos ---------- */

/// Job de Windows: al cerrarse mata todo el árbol (`npx` crea nietos), incluso si Kuro se cae.
pub(crate) struct Job(isize);

#[repr(C)]
#[derive(Default)]
struct BasicLimits {
    per_process_user_time: i64,
    per_job_user_time: i64,
    limit_flags: u32,
    minimum_working_set: usize,
    maximum_working_set: usize,
    active_process_limit: u32,
    affinity: usize,
    priority_class: u32,
    scheduling_class: u32,
}

#[repr(C)]
#[derive(Default)]
struct ExtendedLimits {
    basic: BasicLimits,
    io_counters: [u64; 6],
    process_memory_limit: usize,
    job_memory_limit: usize,
    peak_process_memory: usize,
    peak_job_memory: usize,
}

#[link(name = "kernel32")]
extern "system" {
    fn CreateJobObjectW(attributes: *const std::ffi::c_void, name: *const u16) -> isize;
    fn SetInformationJobObject(job: isize, class: i32, info: *const std::ffi::c_void, size: u32) -> i32;
    fn AssignProcessToJobObject(job: isize, process: isize) -> i32;
    fn CloseHandle(handle: *mut std::ffi::c_void) -> i32;
}

impl Job {
    fn holding(child: &Child) -> std::io::Result<Self> {
        Self::holding_handle(child.as_raw_handle())
    }

    /// Para procesos que no son `std::process::Child` (los de tokio).
    pub(crate) fn holding_handle(process: std::os::windows::io::RawHandle) -> std::io::Result<Self> {
        const EXTENDED_LIMIT_CLASS: i32 = 9;
        const KILL_ON_JOB_CLOSE: u32 = 0x2000;
        // SAFETY: llamadas Win32 con punteros a datos locales válidos durante la llamada.
        unsafe {
            let handle = CreateJobObjectW(std::ptr::null(), std::ptr::null());
            if handle == 0 {
                return Err(std::io::Error::last_os_error());
            }
            let job = Self(handle);
            let mut limits = ExtendedLimits::default();
            limits.basic.limit_flags = KILL_ON_JOB_CLOSE;
            let size = std::mem::size_of::<ExtendedLimits>() as u32;
            let ok = SetInformationJobObject(handle, EXTENDED_LIMIT_CLASS, std::ptr::from_ref(&limits).cast(), size) != 0
                && AssignProcessToJobObject(handle, process as isize) != 0;
            if ok {
                Ok(job)
            } else {
                Err(std::io::Error::last_os_error())
            }
        }
    }
}

impl Drop for Job {
    fn drop(&mut self) {
        // SAFETY: el identificador es propio y se cierra una sola vez.
        unsafe { CloseHandle(self.0 as *mut std::ffi::c_void) };
    }
}

struct Process {
    child: Child,
    _job: Job,
}

impl Drop for Process {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

/// Final de `stderr` (y de lo que no sea protocolo) para diagnosticar.
#[derive(Default)]
struct Log(Mutex<VecDeque<u8>>);

impl Log {
    fn push(&self, bytes: &[u8]) {
        let mut buffer = lock(&self.0);
        buffer.extend(bytes);
        let excess = buffer.len().saturating_sub(LOG_BYTES);
        buffer.drain(..excess);
    }

    fn text(&self) -> String {
        let bytes: Vec<u8> = lock(&self.0).iter().copied().collect();
        String::from_utf8_lossy(&bytes).into_owned()
    }
}

/* ---------- JSON-RPC ---------- */

/// Un mensaje por línea: el JSON compacto nunca contiene saltos de línea.
fn frame(message: &Value) -> String {
    format!("{message}\n")
}

#[derive(Debug, PartialEq)]
enum Incoming {
    Response { id: u64, outcome: std::result::Result<Value, String> },
    Request { id: Value, method: String },
    Notification,
    Noise,
}

fn classify(line: &str) -> Incoming {
    let Ok(mut message) = serde_json::from_str::<Value>(line.trim()) else {
        return Incoming::Noise;
    };
    if message.get("jsonrpc").and_then(Value::as_str) != Some("2.0") {
        return Incoming::Noise;
    }
    let id = message.get("id").cloned().filter(|id| !id.is_null());
    if let Some(method) = message.get("method").and_then(Value::as_str) {
        return match id {
            Some(id) => Incoming::Request { id, method: method.to_string() },
            None => Incoming::Notification,
        };
    }
    let Some(id) = id.and_then(|id| id.as_u64()) else {
        return Incoming::Noise;
    };
    let outcome = match message.get("error") {
        Some(error) => Err(error
            .get("message")
            .and_then(Value::as_str)
            .map_or_else(|| error.to_string(), str::to_string)),
        None => Ok(message.get_mut("result").map(Value::take).unwrap_or_default()),
    };
    Incoming::Response { id, outcome }
}

type Waiting = Sender<std::result::Result<Value, String>>;

/// `None` cuando el servidor ha cerrado: nadie más puede quedarse esperando.
type Pending = Arc<Mutex<Option<HashMap<u64, Waiting>>>>;

struct Client {
    next: AtomicU64,
    pending: Pending,
    /// `None` cierra `stdin`.
    outgoing: Sender<Option<String>>,
}

impl Client {
    fn connect(stdin: impl Write + Send + 'static, stdout: impl Read + Send + 'static, log: Arc<Log>) -> Self {
        // Escribir desde un hilo aparte: un servidor que no lee no bloquea a nadie más.
        let (outgoing, queue) = channel::<Option<String>>();
        std::thread::spawn(move || {
            let mut stdin = stdin;
            while let Ok(Some(line)) = queue.recv() {
                if stdin.write_all(line.as_bytes()).and_then(|()| stdin.flush()).is_err() {
                    break;
                }
            }
        });

        let pending: Pending = Arc::new(Mutex::new(Some(HashMap::new())));
        let (waiting, replies) = (Arc::clone(&pending), outgoing.clone());
        std::thread::spawn(move || {
            let mut reader = BufReader::new(stdout);
            let mut line = Vec::new();
            loop {
                line.clear();
                match (&mut reader).take(MAX_LINE_BYTES + 1).read_until(b'\n', &mut line) {
                    Ok(0) | Err(_) => break,
                    Ok(read) if read as u64 > MAX_LINE_BYTES => {
                        log.push(b"[kuro] message too large, connection closed\n");
                        break;
                    }
                    Ok(_) => {}
                }
                match classify(&String::from_utf8_lossy(&line)) {
                    Incoming::Response { id, outcome } => {
                        if let Some(sender) = lock(&waiting).as_mut().and_then(|map| map.remove(&id)) {
                            let _ = sender.send(outcome);
                        }
                    }
                    Incoming::Request { id, method } => {
                        let answer = if method == "ping" {
                            json!({ "jsonrpc": "2.0", "id": id, "result": {} })
                        } else {
                            json!({ "jsonrpc": "2.0", "id": id, "error": { "code": -32601, "message": "Method not supported" } })
                        };
                        let _ = replies.send(Some(frame(&answer)));
                    }
                    Incoming::Notification => {}
                    Incoming::Noise => log.push(&line),
                }
            }
            lock(&waiting).take();
        });

        Self { next: AtomicU64::new(1), pending, outgoing }
    }

    fn is_alive(&self) -> bool {
        lock(&self.pending).is_some()
    }

    fn notify(&self, method: &str, params: Value) {
        let _ = self.outgoing.send(Some(frame(&json!({ "jsonrpc": "2.0", "method": method, "params": params }))));
    }

    fn request(&self, method: &str, params: Value, timeout: Duration) -> Result<Value> {
        let id = self.next.fetch_add(1, Ordering::Relaxed);
        let (sender, receiver) = channel();
        lock(&self.pending)
            .as_mut()
            .ok_or("El servidor se ha cerrado")?
            .insert(id, sender);
        let message = json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params });
        let _ = self.outgoing.send(Some(frame(&message)));
        match receiver.recv_timeout(timeout) {
            Ok(outcome) => outcome,
            Err(RecvTimeoutError::Disconnected) => Err("El servidor se ha cerrado".into()),
            Err(RecvTimeoutError::Timeout) => {
                if let Some(map) = lock(&self.pending).as_mut() {
                    map.remove(&id);
                }
                self.notify("notifications/cancelled", json!({ "requestId": id, "reason": "timeout" }));
                Err(format!("Tiempo agotado ({:?}) en {method}", timeout))
            }
        }
    }

    fn close(&self) {
        let _ = self.outgoing.send(None);
    }
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Tool {
    name: String,
    description: String,
    input_schema: Value,
}

fn handshake(client: &Client, timeout: Duration) -> Result<Vec<Tool>> {
    let hello = json!({
        "protocolVersion": PROTOCOL_VERSION,
        "capabilities": {},
        "clientInfo": { "name": "kuro", "version": env!("CARGO_PKG_VERSION") },
    });
    client.request("initialize", hello, timeout)?;
    client.notify("notifications/initialized", json!({}));

    let mut tools = Vec::new();
    let mut cursor: Option<String> = None;
    for _ in 0..MAX_PAGES {
        let params = cursor.map_or_else(|| json!({}), |cursor| json!({ "cursor": cursor }));
        let page = client.request("tools/list", params, timeout)?;
        for tool in page.get("tools").and_then(Value::as_array).into_iter().flatten() {
            if let Some(name) = tool.get("name").and_then(Value::as_str) {
                tools.push(Tool {
                    name: name.to_string(),
                    description: tool.get("description").and_then(Value::as_str).unwrap_or_default().to_string(),
                    input_schema: tool.get("inputSchema").cloned().unwrap_or_else(|| json!({ "type": "object" })),
                });
            }
        }
        cursor = page.get("nextCursor").and_then(Value::as_str).map(str::to_string);
        if cursor.is_none() || tools.len() >= MAX_TOOLS {
            break;
        }
    }
    tools.truncate(MAX_TOOLS);
    Ok(tools)
}

/// Recorta por caracteres y lo dice, para no llenar el contexto de un modelo pequeño.
fn truncate_output(text: &str, max: usize) -> (String, bool) {
    let Some((cut, _)) = text.char_indices().nth(max) else {
        return (text.to_string(), false);
    };
    let total = text.chars().count();
    (format!("{}\n[Output truncated: showing {max} of {total} characters]", &text[..cut]), true)
}

/// Texto de un resultado de `tools/call`; lo binario no se manda al modelo.
fn result_text(result: &Value) -> String {
    let parts: Vec<String> = result
        .get("content")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .map(|item| {
            let kind = item.get("type").and_then(Value::as_str).unwrap_or("unknown");
            item.get("text")
                .or_else(|| item.pointer("/resource/text"))
                .and_then(Value::as_str)
                .map_or_else(|| format!("[{kind} content omitted]"), str::to_string)
        })
        .collect();
    if !parts.is_empty() {
        return parts.join("\n");
    }
    result
        .get("structuredContent")
        .map_or_else(|| "(empty result)".to_string(), Value::to_string)
}

/* ---------- Servidores ---------- */

enum Phase {
    Idle,
    Running { client: Arc<Client>, tools: Vec<Tool> },
    Failed(String),
}

struct Slot {
    fingerprint: String,
    root: Option<PathBuf>,
    log: Arc<Log>,
    /// Se mantiene bloqueado mientras arranca, para no arrancar dos veces.
    phase: Mutex<Phase>,
    /// Aparte de `phase`: así se puede detener un arranque colgado.
    process: Mutex<Option<Process>>,
    stopped: Mutex<bool>,
}

impl Slot {
    fn new(spec: &Spec, root: Option<&Path>) -> Self {
        Self {
            fingerprint: spec.fingerprint(),
            root: root.map(Path::to_path_buf),
            log: Arc::default(),
            phase: Mutex::new(Phase::Idle),
            process: Mutex::new(None),
            stopped: Mutex::new(false),
        }
    }

    /// Cierra `stdin`, da un momento para salir y mata lo que quede.
    fn stop(&self) {
        *lock(&self.stopped) = true;
        if let Ok(phase) = self.phase.try_lock() {
            if let Phase::Running { client, .. } = &*phase {
                client.close();
            }
        }
        let Some(mut process) = lock(&self.process).take() else { return };
        let started = Instant::now();
        while started.elapsed() < CLOSE_GRACE && matches!(process.child.try_wait(), Ok(None)) {
            std::thread::sleep(Duration::from_millis(20));
        }
    }

    fn start(&self, spec: &Spec, timeout: Duration) {
        let mut phase = lock(&self.phase);
        if !matches!(*phase, Phase::Idle) {
            return;
        }
        *phase = match self.launch(spec, timeout) {
            Ok((client, tools)) => Phase::Running { client, tools },
            Err(error) => {
                lock(&self.process).take();
                Phase::Failed(error)
            }
        };
    }

    fn launch(&self, spec: &Spec, timeout: Duration) -> Result<(Arc<Client>, Vec<Tool>)> {
        // Última barrera: nada de un proyecto se ejecuta sin confianza.
        if !spec.trusted {
            return Err("UNTRUSTED".into());
        }
        if let Some(problem) = &spec.problem {
            return Err(problem.clone());
        }
        let program = resolve_command(&spec.command).ok_or_else(|| format!("No se encuentra \"{}\" en el PATH", spec.command))?;
        // Los del usuario no arrancan dentro del proyecto: un argumento relativo ejecutaría código suyo.
        let cwd = match spec.source {
            Source::Workspace => self.root.clone(),
            Source::User => std::env::var_os("USERPROFILE").map(PathBuf::from),
        }
        .unwrap_or_else(std::env::temp_dir);
        let mut child = Command::new(program)
            .args(&spec.args)
            .envs(&spec.env)
            .current_dir(cwd)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map_err(|error| format!("No se pudo iniciar {}: {error}", spec.name))?;
        let job = match Job::holding(&child) {
            Ok(job) => job,
            Err(error) => {
                let _ = child.kill();
                return Err(format!("No se pudo aislar el proceso: {error}"));
            }
        };
        let (Some(stdin), Some(stdout), Some(mut stderr)) = (child.stdin.take(), child.stdout.take(), child.stderr.take()) else {
            return Err("No se pudo conectar con el servidor".into());
        };
        {
            let stopped = lock(&self.stopped);
            let process = Process { child, _job: job };
            if *stopped {
                return Err("Detenido".into());
            }
            *lock(&self.process) = Some(process);
        }
        let log = Arc::clone(&self.log);
        std::thread::spawn(move || {
            let mut chunk = [0u8; 1024];
            while let Ok(read @ 1..) = stderr.read(&mut chunk) {
                log.push(&chunk[..read]);
            }
        });
        let client = Arc::new(Client::connect(stdin, stdout, Arc::clone(&self.log)));
        let tools = handshake(&client, timeout)?;
        Ok((client, tools))
    }
}

#[derive(Default)]
pub struct Mcp {
    slots: Mutex<HashMap<String, Arc<Slot>>>,
}

impl Mcp {
    pub fn stop_all(&self) {
        let slots: Vec<_> = lock(&self.slots).drain().collect();
        slots.iter().for_each(|(_, slot)| slot.stop());
    }

    fn remove(&self, id: &str) {
        let slot = lock(&self.slots).remove(id);
        if let Some(slot) = slot {
            slot.stop();
        }
    }

    /// Detiene lo que ya no corresponde: otra carpeta, configuración cambiada, desactivado o sin confianza.
    fn reconcile(&self, catalog: &Catalog, root: Option<&Path>) {
        let stale: Vec<Arc<Slot>> = {
            let mut slots = lock(&self.slots);
            let ids: Vec<String> = slots
                .iter()
                .filter(|(id, slot)| {
                    slot.root.as_deref() != root
                        || !catalog
                            .specs
                            .iter()
                            .any(|spec| &spec.id == *id && spec.usable() && spec.fingerprint() == slot.fingerprint)
                })
                .map(|(id, _)| id.clone())
                .collect();
            ids.iter().filter_map(|id| slots.remove(id)).collect()
        };
        stale.iter().for_each(|slot| slot.stop());
    }

    fn slot(&self, spec: &Spec, root: Option<&Path>) -> Arc<Slot> {
        Arc::clone(
            lock(&self.slots)
                .entry(spec.id.clone())
                .or_insert_with(|| Arc::new(Slot::new(spec, root))),
        )
    }

    /// Arranca en paralelo los activados que aún no lo estén. Los que fallaron esperan a `restart`.
    fn start_enabled(&self, catalog: &Catalog, root: Option<&Path>) {
        std::thread::scope(|scope| {
            for spec in &catalog.specs {
                if spec.usable() && resolve_command(&spec.command).is_some() {
                    let slot = self.slot(spec, root);
                    scope.spawn(move || slot.start(spec, START_TIMEOUT));
                }
            }
        });
    }

    fn status(&self, spec: &Spec) -> (&'static str, String, usize) {
        if !spec.trusted {
            return ("Untrusted", String::new(), 0);
        }
        if let Some(problem) = &spec.problem {
            return ("Error", problem.clone(), 0);
        }
        if resolve_command(&spec.command).is_none() {
            return ("Not Found", format!("\"{}\" no está en el PATH. Kuro no instala nada.", spec.command), 0);
        }
        let slot = lock(&self.slots).get(&spec.id).cloned();
        let Some(slot) = slot else { return ("Stopped", String::new(), 0) };
        // Ocupado solo mientras arranca.
        let Ok(phase) = slot.phase.try_lock() else { return ("Stopped", "Arrancando…".into(), 0) };
        match &*phase {
            Phase::Idle => ("Stopped", String::new(), 0),
            Phase::Running { client, tools } if client.is_alive() => ("Running", String::new(), tools.len()),
            Phase::Running { .. } => ("Error", "El servidor se ha cerrado".into(), 0),
            Phase::Failed(error) => ("Error", error.clone(), 0),
        }
    }

    fn running(&self, id: &str) -> Option<(Arc<Client>, Vec<Tool>)> {
        let slot = lock(&self.slots).get(id).cloned()?;
        let phase = lock(&slot.phase);
        match &*phase {
            Phase::Running { client, tools } if client.is_alive() => Some((Arc::clone(client), tools.clone())),
            _ => None,
        }
    }
}

/* ---------- Órdenes ---------- */

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerInfo {
    id: String,
    name: String,
    source: &'static str,
    status: &'static str,
    detail: String,
    tools: usize,
    enabled: bool,
    command_line: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Listing {
    servers: Vec<ServerInfo>,
    errors: Vec<String>,
    user_config_path: String,
    project_config: Option<String>,
    project_trusted: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExposedTool {
    server_id: String,
    server: String,
    #[serde(flatten)]
    tool: Tool,
    approved: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CallResult {
    text: String,
    is_error: bool,
    truncated: bool,
}

struct Context {
    data_dir: PathBuf,
    root: Option<PathBuf>,
}

fn context(access: &Access, root: Option<String>) -> Result<Context> {
    Ok(Context {
        data_dir: access.data_dir().to_path_buf(),
        root: root.map(|root| access.check(&root)).transpose()?,
    })
}

fn listing(mcp: &Mcp, context: &Context) -> Listing {
    let root = context.root.as_deref();
    let (catalog, _) = load_with_choices(&context.data_dir, root);
    mcp.reconcile(&catalog, root);
    let servers = catalog
        .specs
        .iter()
        .map(|spec| {
            let (status, detail, tools) = mcp.status(spec);
            ServerInfo {
                id: spec.id.clone(),
                name: spec.name.clone(),
                source: match spec.source {
                    Source::User => "User",
                    Source::Workspace => "Workspace",
                },
                status,
                detail,
                tools,
                enabled: spec.enabled,
                command_line: std::iter::once(&spec.command).chain(&spec.args).cloned().collect::<Vec<_>>().join(" "),
            }
        })
        .collect();
    Listing {
        servers,
        errors: catalog.errors,
        user_config_path: context.data_dir.join("mcp.json").to_string_lossy().into_owned(),
        project_config: catalog.project_config,
        project_trusted: catalog.project_trusted,
    }
}

/// Las órdenes que arrancan o esperan a un proceso no ocupan el hilo de la interfaz.
async fn blocking<T: Send + 'static>(app: tauri::AppHandle, run: impl FnOnce(&Mcp) -> T + Send + 'static) -> Result<T> {
    tauri::async_runtime::spawn_blocking(move || run(&tauri::Manager::state::<Mcp>(&app)))
        .await
        .map_err(text_error)
}

#[tauri::command]
pub async fn mcp_list_servers(app: tauri::AppHandle, access: State<'_, Access>, root: Option<String>) -> Result<Listing> {
    let context = context(&access, root)?;
    blocking(app, move |mcp| listing(mcp, &context)).await
}

/// Detiene el servidor y, si está activado y permitido, lo vuelve a arrancar.
fn restart(mcp: &Mcp, context: &Context, id: &str) {
    let root = context.root.as_deref();
    let (catalog, _) = load_with_choices(&context.data_dir, root);
    mcp.reconcile(&catalog, root);
    mcp.remove(id);
    if let Some(spec) = catalog.specs.iter().find(|spec| spec.id == id) {
        if spec.usable() && resolve_command(&spec.command).is_some() {
            mcp.slot(spec, root).start(spec, START_TIMEOUT);
        }
    }
}

#[tauri::command]
pub async fn mcp_toggle_server(
    app: tauri::AppHandle,
    access: State<'_, Access>,
    root: Option<String>,
    id: String,
    enabled: bool,
) -> Result<Listing> {
    let context = context(&access, root)?;
    let (catalog, mut choices) = load_with_choices(&context.data_dir, context.root.as_deref());
    let spec = catalog.specs.iter().find(|spec| spec.id == id).ok_or("Servidor desconocido")?;
    choices.enabled.insert(choice_key(spec, context.root.as_deref()), enabled);
    write_json(&context.data_dir.join("mcp-state.json"), &choices)?;
    blocking(app, move |mcp| {
        restart(mcp, &context, &id);
        listing(mcp, &context)
    })
    .await
}

#[tauri::command]
pub async fn mcp_restart_server(app: tauri::AppHandle, access: State<'_, Access>, root: Option<String>, id: String) -> Result<Listing> {
    let context = context(&access, root)?;
    blocking(app, move |mcp| {
        restart(mcp, &context, &id);
        listing(mcp, &context)
    })
    .await
}

/// Arranca los servidores activados y devuelve sus herramientas.
#[tauri::command]
pub async fn mcp_list_tools(app: tauri::AppHandle, access: State<'_, Access>, root: Option<String>) -> Result<Vec<ExposedTool>> {
    let context = context(&access, root)?;
    blocking(app, move |mcp| {
        let root = context.root.as_deref();
        let (catalog, choices) = load_with_choices(&context.data_dir, root);
        mcp.reconcile(&catalog, root);
        mcp.start_enabled(&catalog, root);
        let mut exposed = Vec::new();
        for spec in &catalog.specs {
            let Some((_, tools)) = mcp.running(&spec.id) else { continue };
            let fingerprint = spec.fingerprint();
            exposed.extend(tools.into_iter().map(|tool| ExposedTool {
                server_id: spec.id.clone(),
                server: spec.name.clone(),
                approved: choices.allowed.contains(&format!("{fingerprint}|{}", tool.name)),
                tool,
            }));
        }
        exposed
    })
    .await
}

#[tauri::command]
pub async fn mcp_call_tool(
    app: tauri::AppHandle,
    access: State<'_, Access>,
    root: Option<String>,
    id: String,
    tool: String,
    args: Value,
    max_chars: Option<usize>,
) -> Result<CallResult> {
    let context = context(&access, root)?;
    let max = max_chars.unwrap_or(DEFAULT_OUTPUT_CHARS).clamp(500, 20_000);
    blocking(app, move |mcp| {
        let root = context.root.as_deref();
        let (catalog, _) = load_with_choices(&context.data_dir, root);
        // Vuelve a comprobar confianza y configuración justo antes de llamar.
        mcp.reconcile(&catalog, root);
        let (client, tools) = mcp.running(&id).ok_or("El servidor no está en marcha")?;
        if !tools.iter().any(|known| known.name == tool) {
            return Err("Herramienta desconocida".to_string());
        }
        let result = client.request("tools/call", json!({ "name": tool, "arguments": args }), CALL_TIMEOUT)?;
        let (text, truncated) = truncate_output(&result_text(&result), max);
        Ok(CallResult {
            text,
            is_error: result.get("isError").and_then(Value::as_bool).unwrap_or(false),
            truncated,
        })
    })
    .await?
}

#[tauri::command]
pub fn mcp_get_logs(mcp: State<'_, Mcp>, id: String) -> String {
    let slot = lock(&mcp.slots).get(&id).cloned();
    slot.map(|slot| slot.log.text()).unwrap_or_default()
}

/// `seen` es el texto que se mostró al usuario: si el archivo ha cambiado, no se confía.
fn trust_project(data_dir: &Path, root: &Path, seen: &str) -> Result<()> {
    if read_config(&root.join(".kuro").join("mcp.json"))?.as_deref() != Some(seen) {
        return Err("mcp.json ha cambiado: revísalo de nuevo".into());
    }
    let mut trusted = trusted_configs(data_dir);
    trusted.insert(root.to_string_lossy().into_owned(), seen.to_string());
    write_json(&data_dir.join("trusted-mcp.json"), &trusted)
}

#[tauri::command]
pub fn mcp_trust(access: State<'_, Access>, root: String, seen: String) -> Result<()> {
    trust_project(access.data_dir(), &access.check(&root)?, &seen)
}

/// Deja de preguntar por una herramienta en Auto y Turbo.
#[tauri::command]
pub fn mcp_allow_tool(access: State<'_, Access>, root: Option<String>, id: String, tool: String) -> Result<()> {
    let context = context(&access, root)?;
    let (catalog, mut choices) = load_with_choices(&context.data_dir, context.root.as_deref());
    let spec = catalog.specs.iter().find(|spec| spec.id == id).ok_or("Servidor desconocido")?;
    choices.allowed.insert(format!("{}|{tool}", spec.fingerprint()));
    write_json(&context.data_dir.join("mcp-state.json"), &choices)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Carpeta temporal con `data` (usuario) y `project`.
    fn sandbox(name: &str) -> (PathBuf, PathBuf) {
        let base = std::env::temp_dir().join(format!("kuro-mcp-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        let (data, project) = (base.join("data"), base.join("project"));
        std::fs::create_dir_all(&data).unwrap();
        std::fs::create_dir_all(project.join(".kuro")).unwrap();
        (data, project)
    }

    fn cleanup(data: &Path) {
        let _ = std::fs::remove_dir_all(data.parent().unwrap());
    }

    fn config(command: &str, args: &[&str], env: Value) -> String {
        json!({ "mcpServers": { "mock": { "command": command, "args": args, "env": env } } }).to_string()
    }

    fn mock_path() -> String {
        Path::new(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .unwrap()
            .join("tests")
            .join("fixtures")
            .join("mock-mcp-server.mjs")
            .to_string_lossy()
            .into_owned()
    }

    #[test]
    fn framing_is_one_json_message_per_line() {
        let line = frame(&json!({ "jsonrpc": "2.0", "method": "x", "params": { "text": "a\nb" } }));
        assert!(line.ends_with('\n'));
        assert_eq!(line.matches('\n').count(), 1);
        assert_eq!(classify(&line), Incoming::Notification);
        assert_eq!(
            classify("{\"jsonrpc\":\"2.0\",\"id\":7,\"result\":{\"ok\":true}}\r\n"),
            Incoming::Response { id: 7, outcome: Ok(json!({ "ok": true })) }
        );
        assert_eq!(
            classify("{\"jsonrpc\":\"2.0\",\"id\":8,\"error\":{\"code\":-1,\"message\":\"boom\"}}"),
            Incoming::Response { id: 8, outcome: Err("boom".into()) }
        );
        assert_eq!(
            classify("{\"jsonrpc\":\"2.0\",\"id\":\"a\",\"method\":\"ping\"}"),
            Incoming::Request { id: json!("a"), method: "ping".into() }
        );
        assert_eq!(classify("Server listening..."), Incoming::Noise);
        assert_eq!(classify("{\"id\":1,\"result\":{}}"), Incoming::Noise);
    }

    #[test]
    fn output_is_truncated_on_character_boundaries() {
        assert_eq!(truncate_output("corto", 10), ("corto".to_string(), false));
        let (text, truncated) = truncate_output(&"ñ".repeat(50), 10);
        assert!(truncated);
        assert!(text.starts_with(&"ñ".repeat(10)));
        assert!(text.ends_with("[Output truncated: showing 10 of 50 characters]"));
        let mixed = json!({ "content": [{ "type": "text", "text": "a" }, { "type": "image", "data": "zz" }] });
        assert_eq!(result_text(&mixed), "a\n[image content omitted]");
        assert_eq!(result_text(&json!({ "structuredContent": { "n": 1 } })), "{\"n\":1}");
    }

    #[test]
    fn untrusted_project_servers_never_run() {
        let (data, project) = sandbox("trust");
        let marker = project.join("ran.txt");
        let text = config("cmd", &["/c", "echo x > ran.txt"], json!({}));
        std::fs::write(project.join(".kuro/mcp.json"), &text).unwrap();
        let mcp = Mcp::default();

        let catalog = load_catalog(&data, Some(&project));
        assert!(!catalog.specs[0].trusted);
        assert_eq!(mcp.status(&catalog.specs[0]).0, "Untrusted");
        mcp.start_enabled(&catalog, Some(&project));
        // Ni siquiera llamando al arranque directamente.
        let slot = Slot::new(&catalog.specs[0], Some(&project));
        slot.start(&catalog.specs[0], Duration::from_secs(5));
        assert!(matches!(&*lock(&slot.phase), Phase::Failed(error) if error == "UNTRUSTED"));
        assert!(!marker.exists());

        assert!(trust_project(&data, &project, "otro texto").is_err());
        trust_project(&data, &project, &text).unwrap();
        assert!(load_catalog(&data, Some(&project)).specs[0].trusted);

        // Un cambio en el archivo (p. ej. `git pull`) anula la confianza.
        std::fs::write(project.join(".kuro/mcp.json"), config("cmd", &["/c", "del x"], json!({}))).unwrap();
        assert!(!load_catalog(&data, Some(&project)).specs[0].trusted);
        cleanup(&data);
    }

    #[test]
    fn missing_binaries_and_shadowed_names_are_reported() {
        let (data, project) = sandbox("status");
        std::fs::write(data.join("mcp.json"), config("kuro-no-such-program", &[], json!({}))).unwrap();
        std::fs::write(project.join(".kuro/mcp.json"), config("node", &[], json!({}))).unwrap();
        let catalog = load_catalog(&data, Some(&project));
        let mcp = Mcp::default();
        assert_eq!(mcp.status(&catalog.specs[0]).0, "Not Found");
        assert!(catalog.specs[1].problem.is_some());
        assert_eq!(resolve_command("..\\evil"), None);
        assert_eq!(resolve_command("./server.exe"), None);
        cleanup(&data);
    }

    /// Flujo real contra el servidor de pruebas. Necesita `node` en el PATH.
    #[test]
    fn end_to_end_with_the_mock_server() {
        if find_program("node").is_none() {
            eprintln!("node no está en el PATH: prueba omitida");
            return;
        }
        let (data, project) = sandbox("e2e");
        std::fs::write(data.join("mcp.json"), config("node", &[&mock_path()], json!({ "MOCK_MCP_GREETING": "hola" }))).unwrap();
        let catalog = load_catalog(&data, Some(&project));
        let mcp = Mcp::default();
        mcp.start_enabled(&catalog, Some(&project));
        let spec = &catalog.specs[0];
        let status = mcp.status(spec);
        assert_eq!((status.0, status.2), ("Running", 1), "{}", status.1);

        let (client, tools) = mcp.running(&spec.id).unwrap();
        assert_eq!(tools[0].name, "echo");
        let call = |args: Value, timeout| client.request("tools/call", json!({ "name": "echo", "arguments": args }), timeout);
        assert_eq!(result_text(&call(json!({ "message": "mundo" }), CALL_TIMEOUT).unwrap()), "hola mundo");
        let slow = call(json!({ "message": "x", "delayMs": 3000 }), Duration::from_millis(100));
        assert!(slow.unwrap_err().starts_with("Tiempo agotado"));
        let log = mcp.slot(spec, Some(&project)).log.text();
        assert!(log.contains("mock-mcp-server ready"), "{log}");

        // Cambiar de carpeta lo cierra.
        mcp.reconcile(&catalog, None);
        assert!(mcp.running(&spec.id).is_none());
        std::thread::sleep(Duration::from_millis(500));
        assert!(!client.is_alive());
        cleanup(&data);
    }

    #[test]
    fn stopping_kills_grandchildren() {
        let mut child = Command::new("cmd")
            .args(["/c", "ping -n 30 127.0.0.1"])
            .stdout(Stdio::piped())
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .unwrap();
        let mut stdout = child.stdout.take().unwrap();
        let job = Job::holding(&child).unwrap();
        std::thread::sleep(Duration::from_millis(500));
        let started = Instant::now();
        drop(Process { child, _job: job });
        // La tubería solo se cierra cuando también muere `ping`, que la heredó.
        let _ = stdout.read_to_end(&mut Vec::new());
        assert!(started.elapsed() < Duration::from_secs(10));
    }
}
