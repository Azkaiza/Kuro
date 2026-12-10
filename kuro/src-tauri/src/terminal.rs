//! Terminales reales sobre ConPTY. La interfaz no elige un ejecutable: solo una
//! de las opciones instaladas en el equipo (PowerShell 7, Windows PowerShell o cmd).

use crate::files::Access;
use portable_pty::{native_pty_system, ChildKiller, CommandBuilder, MasterPty, PtySize};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::State;

const MAX_TERMINALS: usize = 12;

type Result<T> = std::result::Result<T, String>;

struct Session {
    master: Box<dyn MasterPty + Send>,
    writer: Box<dyn Write + Send>,
    killer: Box<dyn ChildKiller + Send + Sync>,
}

#[derive(Default)]
pub struct Terminals {
    next: AtomicU32,
    sessions: Arc<Mutex<HashMap<u32, Session>>>,
}

fn text_error(error: impl std::fmt::Display) -> String {
    error.to_string()
}

fn system_root() -> PathBuf {
    std::env::var_os("SystemRoot").unwrap_or_else(|| "C:\\Windows".into()).into()
}

/// `auto`: PowerShell 7 si está en el PATH; si no, el de Windows. Siempre con ruta completa.
fn shell(choice: &str) -> PathBuf {
    let windows_powershell = || system_root().join("System32\\WindowsPowerShell\\v1.0\\powershell.exe");
    match choice {
        "cmd" => return system_root().join("System32\\cmd.exe"),
        "powershell" => return windows_powershell(),
        _ => {}
    }
    let pwsh = std::env::var_os("PATH").and_then(|path| {
        std::env::split_paths(&path)
            .filter(|dir| dir.is_absolute())
            .map(|dir| dir.join("pwsh.exe"))
            .find(|exe| exe.is_file())
    });
    pwsh.unwrap_or_else(windows_powershell)
}

fn size(cols: u16, rows: u16) -> PtySize {
    PtySize {
        cols: cols.clamp(2, 500),
        rows: rows.clamp(2, 300),
        pixel_width: 0,
        pixel_height: 0,
    }
}

#[derive(serde::Serialize)]
pub struct Opened {
    id: u32,
    shell: String,
}

#[tauri::command]
pub async fn term_open(
    access: State<'_, Access>,
    terminals: State<'_, Terminals>,
    cwd: Option<String>,
    cols: u16,
    rows: u16,
    on_data: Channel<InvokeResponseBody>,
    on_exit: Channel<u32>,
    choice: Option<String>,
    profile: Option<bool>,
) -> Result<Opened> {
    if terminals.sessions.lock().map_err(text_error)?.len() >= MAX_TERMINALS {
        return Err("Demasiadas terminales abiertas".into());
    }
    let dir = match cwd {
        Some(path) => access.check(&path)?,
        None => std::env::var_os("USERPROFILE")
            .map(PathBuf::from)
            .ok_or("Sin carpeta de usuario")?,
    };
    let choice = choice.unwrap_or_default();
    let program = shell(&choice);
    let pair = native_pty_system()
        .openpty(size(cols, rows))
        .map_err(text_error)?;
    let mut command = CommandBuilder::new(&program);
    if choice != "cmd" {
        command.arg("-NoLogo");
        if profile == Some(false) {
            command.arg("-NoProfile");
        }
    }
    command.cwd(dir);
    command.env("TERM", "xterm-256color");
    let mut child = pair.slave.spawn_command(command).map_err(text_error)?;
    drop(pair.slave);

    let mut reader = pair.master.try_clone_reader().map_err(text_error)?;
    let session = Session {
        writer: pair.master.take_writer().map_err(text_error)?,
        killer: child.clone_killer(),
        master: pair.master,
    };
    let id = terminals.next.fetch_add(1, Ordering::Relaxed) + 1;
    terminals
        .sessions
        .lock()
        .map_err(text_error)?
        .insert(id, session);

    std::thread::spawn(move || {
        let mut buffer = [0u8; 16 * 1024];
        while let Ok(read) = reader.read(&mut buffer) {
            if read == 0 || on_data.send(InvokeResponseBody::Raw(buffer[..read].to_vec())).is_err() {
                break;
            }
        }
    });

    // En ConPTY la lectura no termina sola: al salir el proceso hay que soltar la sesión.
    let sessions = Arc::clone(&terminals.sessions);
    std::thread::spawn(move || {
        let code = child.wait().map(|status| status.exit_code()).unwrap_or(1);
        if let Ok(mut open) = sessions.lock() {
            open.remove(&id);
        }
        let _ = on_exit.send(code);
    });

    let name = program
        .file_stem()
        .map(|stem| stem.to_string_lossy().into_owned())
        .unwrap_or_else(|| "shell".into());
    Ok(Opened { id, shell: name })
}

#[tauri::command]
pub fn term_write(terminals: State<'_, Terminals>, id: u32, data: String) -> Result<()> {
    let mut sessions = terminals.sessions.lock().map_err(text_error)?;
    let session = sessions.get_mut(&id).ok_or("La terminal ya se cerró")?;
    session.writer.write_all(data.as_bytes()).map_err(text_error)?;
    session.writer.flush().map_err(text_error)
}

#[tauri::command]
pub fn term_resize(terminals: State<'_, Terminals>, id: u32, cols: u16, rows: u16) -> Result<()> {
    let sessions = terminals.sessions.lock().map_err(text_error)?;
    if let Some(session) = sessions.get(&id) {
        session.master.resize(size(cols, rows)).map_err(text_error)?;
    }
    Ok(())
}

#[tauri::command]
pub fn term_close(terminals: State<'_, Terminals>, id: u32) -> Result<()> {
    let mut sessions = terminals.sessions.lock().map_err(text_error)?;
    if let Some(session) = sessions.get_mut(&id) {
        session.killer.kill().map_err(text_error)?;
    }
    Ok(())
}
