//! Adaptadores de depuración ya instalados (DAP por stdin/stdout o socket local).
//! La interfaz elige un tipo, nunca un ejecutable, y solo se arrancan en
//! carpetas de confianza: depurar es ejecutar el programa del proyecto.

use crate::files::Access;
use crate::lsp::{find_program, is_trusted, read_message};
use serde::Serialize;
use serde_json::Value;
use std::collections::HashMap;
use std::io::{BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::ipc::Channel;
use tauri::{AppHandle, Manager, State};

const CREATE_NO_WINDOW: u32 = 0x0800_0000;
const STDERR_TAIL: usize = 2000;
const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);

type Result<T> = std::result::Result<T, String>;

fn text_error(error: impl std::fmt::Display) -> String {
    error.to_string()
}

struct Adapter {
    child: Child,
    input: Arc<Mutex<Box<dyn Write + Send>>>,
}

#[derive(Default)]
pub struct Dap {
    next: AtomicU32,
    adapters: Arc<Mutex<HashMap<u32, Adapter>>>,
}

impl Dap {
    pub fn stop_all(&self) {
        if let Ok(mut adapters) = self.adapters.lock() {
            for (_, adapter) in adapters.drain() {
                kill_tree(adapter.child);
            }
        }
    }
}

/// El programa depurado es hijo del adaptador: hay que cerrar el árbol entero.
fn kill_tree(mut child: Child) {
    if let (Some(root), Ok(None)) = (std::env::var_os("SystemRoot"), child.try_wait()) {
        let _ = Command::new(PathBuf::from(root).join(r"System32\taskkill.exe"))
            .args(["/T", "/F", "/PID", &child.id().to_string()])
            .creation_flags(CREATE_NO_WINDOW)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }
    let _ = child.kill();
    let _ = child.wait();
}

/// Carpetas de extensiones de editores instalados: de ahí se reutilizan adaptadores.
fn extension_dirs(prefix: &str) -> Vec<PathBuf> {
    let Some(home) = std::env::var_os("USERPROFILE").map(PathBuf::from) else {
        return Vec::new();
    };
    let mut found = Vec::new();
    for editor in [".vscode", ".cursor", ".antigravity", ".antigravity-ide"] {
        let Ok(entries) = std::fs::read_dir(home.join(editor).join("extensions")) else {
            continue;
        };
        let mut versions: Vec<PathBuf> = entries
            .filter_map(|entry| entry.ok())
            .filter(|entry| entry.file_name().to_string_lossy().starts_with(prefix))
            .map(|entry| entry.path())
            .collect();
        // La más reciente primero.
        versions.sort_by_key(|path| std::cmp::Reverse(version_of(path)));
        found.extend(versions);
    }
    found
}

fn version_of(path: &Path) -> Vec<u64> {
    let name = path.file_name().unwrap_or_default().to_string_lossy();
    name.split('-')
        .find(|part| part.contains('.') && part.starts_with(|c: char| c.is_ascii_digit()))
        .map(|version| version.split('.').filter_map(|n| n.parse().ok()).collect())
        .unwrap_or_default()
}

struct Launcher {
    name: &'static str,
    program: PathBuf,
    args: Vec<PathBuf>,
    /// codelldb mezcla la salida del programa con el protocolo si usa stdout,
    /// así que se le hace conectar a un puerto local.
    socket: bool,
}

fn lldb() -> Result<Launcher> {
    if let Some(program) = find_program("lldb-dap") {
        return Ok(Launcher { name: "lldb-dap", program, args: Vec::new(), socket: false });
    }
    let codelldb = find_program("codelldb").or_else(|| {
        extension_dirs("vadimcn.vscode-lldb-")
            .into_iter()
            .map(|dir| dir.join(r"adapter\codelldb.exe"))
            .find(|exe| exe.is_file())
    });
    codelldb
        .map(|program| {
            let settings = r#"{"consoleMode":"evaluate"}"#;
            let args = ["--settings", settings].map(PathBuf::from).to_vec();
            Launcher { name: "codelldb", program, args, socket: true }
        })
        .ok_or_else(|| "MISSING:codelldb|code --install-extension vadimcn.vscode-lldb".into())
}

/// `-I`: nunca se importan módulos de la carpeta actual ni de variables de entorno.
fn runs(python: &Path, code: &str) -> bool {
    Command::new(python)
        .args(["-I", "-c", code])
        .creation_flags(CREATE_NO_WINDOW)
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .is_ok_and(|status| status.success())
}

/// Todos los `python.exe` del PATH que arrancan (puede haber instalaciones rotas).
fn pythons() -> impl Iterator<Item = PathBuf> {
    let path = std::env::var_os("PATH").unwrap_or_default();
    std::env::split_paths(&path)
        .filter(|dir| dir.is_absolute())
        .map(|dir| dir.join("python.exe"))
        // El de WindowsApps puede ser el acceso directo a la Tienda.
        .filter(|exe| exe.is_file() && !exe.to_string_lossy().contains("WindowsApps"))
        .collect::<Vec<_>>()
        .into_iter()
        .filter(|exe| runs(exe, "import encodings"))
}

fn debugpy() -> Result<Launcher> {
    let bundled = extension_dirs("ms-python.debugpy-")
        .into_iter()
        .map(|dir| dir.join(r"bundled\libs\debugpy\adapter"))
        .find(|dir| dir.is_dir());
    let mut args = vec![PathBuf::from("-I")];
    let python = match bundled {
        Some(adapter) => {
            args.push(adapter);
            pythons().next()
        }
        None => {
            args.extend(["-m", "debugpy.adapter"].map(PathBuf::from));
            pythons().find(|exe| runs(exe, "import debugpy"))
        }
    };
    let python = python.ok_or("MISSING:debugpy|python -m pip install debugpy")?;
    Ok(Launcher { name: "debugpy", program: python, args, socket: false })
}

/// Los archivos que aparecen en la pila (p. ej. la biblioteca estándar) se pueden leer.
fn allow_sources(access: &Access, value: &Value) {
    match value {
        Value::Object(map) => {
            if let Some(path) = map.get("source").and_then(|source| source.get("path")).and_then(Value::as_str) {
                access.allow_read(Path::new(path));
            }
            map.values().for_each(|item| allow_sources(access, item));
        }
        Value::Array(items) => items.iter().for_each(|item| allow_sources(access, item)),
        _ => {}
    }
}

/// Espera a que el adaptador se conecte, sin colgarse si muere antes.
fn accept(listener: &TcpListener, child: &mut Child) -> Result<TcpStream> {
    listener.set_nonblocking(true).map_err(text_error)?;
    let start = Instant::now();
    loop {
        match listener.accept() {
            Ok((stream, _)) => {
                stream.set_nonblocking(false).map_err(text_error)?;
                return Ok(stream);
            }
            Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {}
            Err(error) => return Err(text_error(error)),
        }
        if start.elapsed() > CONNECT_TIMEOUT || !matches!(child.try_wait(), Ok(None)) {
            return Err("El depurador no se conectó".into());
        }
        std::thread::sleep(Duration::from_millis(20));
    }
}

/// Reenvía lo que imprime el programa como eventos `output`, sin partir caracteres.
fn forward_output(mut source: impl Read + Send + 'static, category: &'static str, channel: Channel<String>) {
    std::thread::spawn(move || {
        let mut pending = Vec::new();
        let mut chunk = [0u8; 4096];
        while let Ok(read @ 1..) = source.read(&mut chunk) {
            pending.extend_from_slice(&chunk[..read]);
            let complete = match std::str::from_utf8(&pending) {
                Err(error) if error.error_len().is_none() => error.valid_up_to(),
                _ => pending.len(),
            };
            let text = String::from_utf8_lossy(&pending[..complete]).into_owned();
            pending.drain(..complete);
            let event = serde_json::json!({
                "type": "event",
                "event": "output",
                "body": { "category": category, "output": text },
            });
            if channel.send(event.to_string()).is_err() {
                break;
            }
        }
    });
}

#[derive(Serialize)]
pub struct Started {
    id: u32,
    name: String,
}

#[tauri::command]
pub async fn dap_start(
    app: AppHandle,
    access: State<'_, Access>,
    dap: State<'_, Dap>,
    root: String,
    adapter: String,
    on_message: Channel<String>,
    on_exit: Channel<String>,
) -> Result<Started> {
    let dir = access.check(&root)?;
    // La confianza se comprueba antes de ejecutar nada, ni siquiera para detectar.
    if !is_trusted(&access, &dir) {
        return Err("UNTRUSTED".into());
    }
    let launcher = match adapter.as_str() {
        "lldb" => lldb()?,
        "python" => debugpy()?,
        _ => return Err(format!("Adaptador no admitido: {adapter}")),
    };
    let name = launcher.name;

    // El adaptador no arranca en el proyecto; el programa usa el `cwd` de su configuración.
    std::fs::create_dir_all(access.data_dir()).map_err(text_error)?;
    let listener = launcher
        .socket
        .then(|| TcpListener::bind(("127.0.0.1", 0)))
        .transpose()
        .map_err(text_error)?;
    let mut command = Command::new(launcher.program);
    command.args(launcher.args);
    if let Some(listener) = &listener {
        let port = listener.local_addr().map_err(text_error)?.port();
        command.args(["--connect", &port.to_string()]);
    }
    let mut child = command
        .current_dir(access.data_dir())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .creation_flags(CREATE_NO_WINDOW)
        .spawn()
        .map_err(|error| format!("No se pudo iniciar {name}: {error}"))?;
    let (Some(stdin), Some(stdout), Some(mut stderr)) =
        (child.stdin.take(), child.stdout.take(), child.stderr.take())
    else {
        return Err("No se pudo conectar con el depurador".into());
    };

    // Con socket, stdout y stderr son del programa depurado, no del protocolo.
    type Streams = (Box<dyn Write + Send>, Box<dyn Read + Send>);
    let (input, output, errors): (_, _, Option<std::thread::JoinHandle<String>>) = match listener {
        Some(listener) => {
            forward_output(stdout, "stdout", on_message.clone());
            forward_output(stderr, "stderr", on_message.clone());
            let connected = accept(&listener, &mut child)
                .and_then(|stream| Ok((stream.try_clone().map_err(text_error)?, stream)));
            let (writer, reader) = match connected {
                Ok(streams) => streams,
                Err(error) => {
                    kill_tree(child);
                    return Err(error);
                }
            };
            let (input, output): Streams = (Box::new(writer), Box::new(reader));
            (input, output, None)
        }
        None => {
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
            let (input, output): Streams = (Box::new(stdin), Box::new(stdout));
            (input, output, Some(errors))
        }
    };

    let id = dap.next.fetch_add(1, Ordering::Relaxed) + 1;
    dap.adapters.lock().map_err(text_error)?.insert(
        id,
        Adapter {
            child,
            input: Arc::new(Mutex::new(input)),
        },
    );

    let adapters = Arc::clone(&dap.adapters);
    std::thread::spawn(move || {
        let mut reader = BufReader::new(output);
        while let Some(body) = read_message(&mut reader) {
            if let Ok(value) = serde_json::from_slice::<Value>(&body) {
                allow_sources(&app.state::<Access>(), &value);
            }
            if on_message.send(String::from_utf8_lossy(&body).into_owned()).is_err() {
                break;
            }
        }
        let removed = adapters.lock().ok().and_then(|mut open| open.remove(&id));
        if let Some(adapter) = removed {
            kill_tree(adapter.child);
        }
        let _ = on_exit.send(errors.and_then(|tail| tail.join().ok()).unwrap_or_default());
    });

    Ok(Started {
        id,
        name: name.to_string(),
    })
}

#[tauri::command]
pub async fn dap_send(dap: State<'_, Dap>, id: u32, message: String) -> Result<()> {
    let input = {
        let adapters = dap.adapters.lock().map_err(text_error)?;
        Arc::clone(&adapters.get(&id).ok_or("El depurador ya se cerró")?.input)
    };
    let mut input = input.lock().map_err(text_error)?;
    write!(input, "Content-Length: {}\r\n\r\n{message}", message.len()).map_err(text_error)?;
    input.flush().map_err(text_error)
}

#[tauri::command]
pub async fn dap_stop(dap: State<'_, Dap>, id: u32) -> Result<()> {
    let removed = dap.adapters.lock().map_err(text_error)?.remove(&id);
    if let Some(adapter) = removed {
        kill_tree(adapter.child);
    }
    Ok(())
}
