//! Acceso a archivos. La interfaz solo puede leer o escribir dentro de lo que
//! el usuario abrió con un diálogo nativo (o reabrió desde "recientes").

use crate::encoding;
use serde::Serialize;
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::UNIX_EPOCH;
use tauri::{AppHandle, State};
use tauri_plugin_dialog::DialogExt;

const MAX_FILE_BYTES: u64 = 20 * 1024 * 1024;
const MAX_RECENT: usize = 20;
const CONFIG_NAMES: [&str; 2] = ["settings.json", "keymap.json"];

type Result<T> = std::result::Result<T, String>;

pub struct Access {
    data_dir: PathBuf,
    roots: Mutex<HashSet<PathBuf>>,
    files: Mutex<HashSet<PathBuf>>,
    /// Solo lectura: destinos que devolvió un servidor de lenguaje.
    readable: Mutex<HashSet<PathBuf>>,
    /// Solo para vigilar cambios: recursos que usa la vista previa de HTML.
    watchable: Mutex<HashSet<PathBuf>>,
}

impl Access {
    pub fn new(data_dir: PathBuf) -> Self {
        Self {
            data_dir,
            roots: Mutex::default(),
            files: Mutex::default(),
            readable: Mutex::default(),
            watchable: Mutex::default(),
        }
    }

    pub fn data_dir(&self) -> &Path {
        &self.data_dir
    }

    /// Devuelve la ruta real si está permitida.
    pub fn check(&self, path: &str) -> Result<PathBuf> {
        let real = resolve(Path::new(path))?;
        let in_files = lock(&self.files)?.contains(&real);
        let in_roots = lock(&self.roots)?.iter().any(|root| real.starts_with(root));
        if in_files || in_roots {
            Ok(real)
        } else {
            Err(format!("Ruta fuera de lo que has abierto: {path}"))
        }
    }

    /// Carpeta de proyecto que contiene una ruta ya resuelta.
    pub fn root_of(&self, real: &Path) -> Option<PathBuf> {
        lock(&self.roots).ok()?.iter().find(|root| real.starts_with(root)).cloned()
    }

    pub fn allow_watch(&self, path: &Path) {
        if let Ok(mut set) = self.watchable.lock() {
            set.insert(path.to_path_buf());
        }
    }

    /// Como `check`, pero admite además los recursos de la vista previa.
    pub fn check_watch(&self, path: &str) -> Result<PathBuf> {
        match self.check(path) {
            Ok(real) => Ok(real),
            Err(error) => {
                let real = resolve(Path::new(path))?;
                if lock(&self.watchable)?.contains(&real) {
                    Ok(real)
                } else {
                    Err(error)
                }
            }
        }
    }

    pub fn allow_read(&self, path: &Path) {
        if let (Ok(real), Ok(mut set)) = (resolve(path), self.readable.lock()) {
            set.insert(real);
        }
    }

    /// Para leer: devuelve la ruta y si es de solo lectura.
    fn check_read(&self, path: &str) -> Result<(PathBuf, bool)> {
        match self.check(path) {
            Ok(real) => Ok((real, false)),
            Err(error) => {
                let real = resolve(Path::new(path))?;
                if lock(&self.readable)?.contains(&real) {
                    Ok((real, true))
                } else {
                    Err(error)
                }
            }
        }
    }

    /// Como `check`, pero nunca sobre la propia carpeta del proyecto.
    fn check_child(&self, path: &str) -> Result<PathBuf> {
        let real = self.check(path)?;
        if lock(&self.roots)?.contains(&real) {
            return Err("No se puede modificar la carpeta raíz del proyecto".into());
        }
        Ok(real)
    }

    pub(crate) fn allow(&self, path: &Path, is_dir: bool) -> Result<String> {
        let real = resolve(path)?;
        let set = if is_dir { &self.roots } else { &self.files };
        lock(set)?.insert(real.clone());
        let text = display(&real);
        self.remember(&text)?;
        Ok(text)
    }

    /// Autoriza lo que el usuario ha arrastrado a la ventana.
    pub fn allow_dropped(&self, path: &Path) -> Option<Dropped> {
        let is_dir = fs::metadata(path).ok()?.is_dir();
        let path = self.allow(path, is_dir).ok()?;
        Some(Dropped { path, is_dir })
    }

    /// Deja solo las raíces que siguen en el proyecto; nunca añade ninguna. Los
    /// archivos abiertos que colgaban de las quitadas se siguen pudiendo guardar.
    fn retain_roots(&self, keep: &[String], open: &[String]) -> Result<()> {
        let keep: HashSet<PathBuf> = keep.iter().filter_map(|p| resolve(Path::new(p)).ok()).collect();
        let still_open: Vec<PathBuf> = open.iter().filter_map(|p| self.check(p).ok()).collect();
        lock(&self.files)?.extend(still_open);
        lock(&self.roots)?.retain(|root| keep.contains(root));
        Ok(())
    }

    fn recent_list(&self) -> Vec<String> {
        fs::read_to_string(self.data_dir.join("recent.json"))
            .ok()
            .and_then(|json| serde_json::from_str(&json).ok())
            .unwrap_or_default()
    }

    fn remember(&self, path: &str) -> Result<()> {
        let mut list = self.recent_list();
        list.retain(|item| item != path);
        list.insert(0, path.to_string());
        // Las carpetas se guardan aparte para que abrir muchos archivos no las expulse.
        let (mut folders, mut files): (Vec<_>, Vec<_>) =
            list.into_iter().partition(|item| Path::new(item).is_dir());
        folders.truncate(MAX_RECENT);
        files.truncate(MAX_RECENT * 3);
        folders.append(&mut files);
        let json = serde_json::to_string(&folders).map_err(text_error)?;
        atomic_write(&self.data_dir.join("recent.json"), json.as_bytes())
    }
}

fn lock<T>(mutex: &Mutex<T>) -> Result<std::sync::MutexGuard<'_, T>> {
    mutex.lock().map_err(|_| "Estado interno dañado".to_string())
}

fn text_error(error: impl std::fmt::Display) -> String {
    error.to_string()
}

/// Ruta canónica, aunque el archivo todavía no exista (su carpeta sí debe existir).
fn resolve(path: &Path) -> Result<PathBuf> {
    if let Ok(real) = dunce::canonicalize(path) {
        return Ok(real);
    }
    let name = path.file_name().ok_or("Ruta no válida")?;
    let parent = path.parent().ok_or("Ruta no válida")?;
    let real_parent = dunce::canonicalize(parent).map_err(text_error)?;
    Ok(real_parent.join(name))
}

fn display(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}

fn mtime(path: &Path) -> u64 {
    fs::metadata(path)
        .and_then(|meta| meta.modified())
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|elapsed| elapsed.as_millis() as u64)
        .unwrap_or(0)
}

/// Escribe en un temporal y lo renombra, para no dejar archivos a medias.
pub fn atomic_write(path: &Path, bytes: &[u8]) -> Result<()> {
    use std::io::Write;
    use std::sync::atomic::{AtomicU64, Ordering};
    static TEMP_SEQ: AtomicU64 = AtomicU64::new(1);

    let parent = path.parent().ok_or("Ruta no válida")?;
    fs::create_dir_all(parent).map_err(text_error)?;
    let name = path.file_name().ok_or("Ruta no válida")?.to_string_lossy();
    let seq = TEMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let temp = parent.join(format!(".{name}.kuro-{}-{seq}", std::process::id()));
    if let Ok(meta) = fs::metadata(path) {
        if meta.permissions().readonly() {
            return Err("El archivo es de solo lectura".into());
        }
    }
    let mut file = fs::File::create(&temp).map_err(text_error)?;
    file.write_all(bytes).map_err(text_error)?;
    file.flush().map_err(text_error)?;
    let _ = file.sync_all();
    drop(file);
    fs::rename(&temp, path).map_err(|error| {
        let _ = fs::remove_file(&temp);
        error.to_string()
    })
}

#[tauri::command]
pub async fn pick_folder(app: AppHandle, access: State<'_, Access>) -> Result<Option<String>> {
    match app.dialog().file().blocking_pick_folder() {
        Some(choice) => {
            let path = choice.into_path().map_err(text_error)?;
            access.allow(&path, true).map(Some)
        }
        None => Ok(None),
    }
}

#[tauri::command]
pub async fn pick_files(app: AppHandle, access: State<'_, Access>) -> Result<Vec<String>> {
    let choices = app.dialog().file().blocking_pick_files().unwrap_or_default();
    choices
        .into_iter()
        .map(|choice| {
            let path = choice.into_path().map_err(text_error)?;
            access.allow(&path, false)
        })
        .collect()
}

#[tauri::command]
pub async fn pick_save_path(
    app: AppHandle,
    access: State<'_, Access>,
    suggested: String,
) -> Result<Option<String>> {
    let mut dialog = app.dialog().file().set_file_name(&suggested);
    if let Some(parent) = Path::new(&suggested).parent().filter(|p| p.is_dir()) {
        let name = Path::new(&suggested)
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default();
        dialog = dialog.set_directory(parent).set_file_name(name);
    }
    match dialog.blocking_save_file() {
        Some(choice) => {
            let path = choice.into_path().map_err(text_error)?;
            access.allow(&path, false).map(Some)
        }
        None => Ok(None),
    }
}

#[derive(Serialize, Clone)]
pub struct Dropped {
    path: String,
    is_dir: bool,
}

#[tauri::command]
pub fn set_workspace_roots(access: State<'_, Access>, roots: Vec<String>, open_files: Vec<String>) -> Result<()> {
    access.retain_roots(&roots, &open_files)
}

#[derive(Serialize)]
pub struct Entry {
    name: String,
    path: String,
    is_dir: bool,
}

#[tauri::command]
pub fn recent(access: State<'_, Access>) -> Vec<Entry> {
    access
        .recent_list()
        .into_iter()
        .filter_map(|path| {
            let meta = fs::metadata(&path).ok()?;
            let name = Path::new(&path).file_name()?.to_string_lossy().into_owned();
            Some(Entry {
                name,
                is_dir: meta.is_dir(),
                path,
            })
        })
        .collect()
}

/// Vuelve a autorizar algo que el usuario ya había elegido antes.
#[tauri::command]
pub fn reopen(access: State<'_, Access>, path: String) -> Result<Entry> {
    if !access.recent_list().contains(&path) {
        // También vale si cuelga de una carpeta que ya está abierta.
        access.check(&path)?;
    }
    let target = Path::new(&path);
    let is_dir = fs::metadata(target).map_err(text_error)?.is_dir();
    let real = access.allow(target, is_dir)?;
    let name = target
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| real.clone());
    Ok(Entry {
        name,
        path: real,
        is_dir,
    })
}

#[derive(Serialize)]
pub struct FileData {
    text: String,
    crlf: bool,
    /// Había CRLF y LF sueltos: al guardar se unifican.
    mixed: bool,
    bom: bool,
    mtime: u64,
    readonly: bool,
    /// `utf-8`, `utf-16le`, `utf-16be` o `windows-1252`.
    encoding: &'static str,
    /// No se podrían escribir los mismos bytes: se abre solo para leer.
    lossy: bool,
}

#[tauri::command]
pub async fn read_file(access: State<'_, Access>, path: String) -> Result<FileData> {
    let (real, readonly) = access.check_read(&path)?;
    let meta = fs::metadata(&real).map_err(text_error)?;
    if meta.len() > MAX_FILE_BYTES {
        return Err("El archivo supera 20 MB".into());
    }
    let modified = mtime(&real);
    let bytes = fs::read(&real).map_err(text_error)?;
    let mut file = open_bytes(bytes)?;
    file.mtime = modified;
    file.readonly |= readonly;
    Ok(file)
}

/// Texto para el editor a partir de los bytes del archivo (sin fecha ni permisos).
fn open_bytes(bytes: Vec<u8>) -> Result<FileData> {
    let original = bytes.clone();
    let encoding::Decoded { mut text, bom, encoding } = encoding::decode(bytes).ok_or("Es un archivo binario")?;
    let crlf = text.contains("\r\n");
    let mixed = crlf && text.matches('\n').count() != text.matches("\r\n").count();
    if crlf {
        text = text.replace("\r\n", "\n");
    }
    // Fuera de UTF-8 se comprueba que guardar sin cambios devuelve el archivo tal cual
    // (finales de línea mezclados o `\r` sueltos lo impiden).
    let lossy = encoding != encoding::UTF8 && (text.contains('\r') || encode_text(&text, crlf, bom, encoding)? != original);
    Ok(FileData {
        text,
        crlf,
        mixed,
        bom,
        mtime: 0,
        readonly: lossy,
        encoding,
        lossy,
    })
}

fn encode_text(text: &str, crlf: bool, bom: bool, encoding: &str) -> Result<Vec<u8>> {
    if crlf {
        encoding::encode(&text.replace('\n', "\r\n"), bom, encoding)
    } else {
        encoding::encode(text, bom, encoding)
    }
}

/// `expected_mtime` evita pisar cambios hechos por otro programa.
#[tauri::command]
pub async fn write_file(
    access: State<'_, Access>,
    path: String,
    text: String,
    crlf: bool,
    bom: bool,
    expected_mtime: Option<u64>,
    encoding: Option<String>,
) -> Result<u64> {
    let real = access.check(&path)?;
    if let Some(expected) = expected_mtime {
        if real.exists() && mtime(&real) != expected {
            return Err("CONFLICT".into());
        }
    }
    let out = encode_text(&text, crlf, bom, encoding.as_deref().unwrap_or(encoding::UTF8))?;
    atomic_write(&real, &out)?;
    Ok(mtime(&real))
}

/// Fecha de modificación de cada ruta; 0 si ya no existe.
#[tauri::command]
pub fn stat_files(access: State<'_, Access>, paths: Vec<String>) -> Vec<u64> {
    paths
        .iter()
        .map(|path| access.check_read(path).map(|(real, _)| mtime(&real)).unwrap_or(0))
        .collect()
}

/// Hijos de `dir` que no excluyen `.gitignore` ni las carpetas que la búsqueda omite.
fn not_ignored(dir: &Path) -> HashSet<PathBuf> {
    ignore::WalkBuilder::new(dir)
        .max_depth(Some(1))
        .hidden(false)
        .require_git(false)
        .filter_entry(|entry| !matches!(entry.file_name().to_str(), Some("node_modules" | "target")))
        .build()
        .filter_map(|item| item.ok())
        .map(|item| item.into_path())
        .collect()
}

#[tauri::command]
pub async fn list_dir(access: State<'_, Access>, path: String, hide_ignored: Option<bool>) -> Result<Vec<Entry>> {
    let real = access.check(&path)?;
    let shown = hide_ignored.unwrap_or(false).then(|| not_ignored(&real));
    let mut entries: Vec<Entry> = fs::read_dir(&real)
        .map_err(text_error)?
        .filter_map(|item| item.ok())
        .filter(|item| {
            let name = item.file_name();
            let n = name.to_string_lossy();
            n != ".git" && !(n.starts_with('.') && n.contains(".kuro-"))
        })
        .filter(|item| shown.as_ref().is_none_or(|set| set.contains(&item.path())))
        .map(|item| {
            let item_path = item.path();
            Entry {
                name: item.file_name().to_string_lossy().into_owned(),
                is_dir: item_path.is_dir(),
                path: display(&item_path),
            }
        })
        .collect();
    entries.sort_by_cached_key(|entry| (!entry.is_dir, entry.name.to_lowercase()));
    Ok(entries)
}

#[tauri::command]
pub fn create_entry(access: State<'_, Access>, path: String, is_dir: bool) -> Result<String> {
    let real = access.check(&path)?;
    if real.exists() {
        return Err("Ya existe".into());
    }
    if is_dir {
        fs::create_dir(&real).map_err(text_error)?;
    } else {
        fs::File::create_new(&real).map_err(text_error)?;
    }
    Ok(display(&real))
}

#[tauri::command]
pub fn rename_entry(access: State<'_, Access>, from: String, to: String) -> Result<String> {
    let source = access.check_child(&from)?;
    let target = access.check(&to)?;
    let only_case = display(&source).to_lowercase() == display(Path::new(&to)).to_lowercase();
    if target.exists() && !only_case {
        return Err("Ya existe un elemento con ese nombre".into());
    }
    let target = if only_case { PathBuf::from(&to) } else { target };
    fs::rename(&source, &target).map_err(text_error)?;
    Ok(display(&target))
}

/// Envía a la papelera de reciclaje; nunca borra de forma permanente.
#[tauri::command]
pub async fn trash_entry(access: State<'_, Access>, path: String) -> Result<()> {
    let real = access.check_child(&path)?;
    trash::delete(real).map_err(text_error)
}

#[tauri::command]
pub fn load_state(access: State<'_, Access>) -> Option<String> {
    fs::read_to_string(access.data_dir.join("session.json")).ok()
}

#[tauri::command]
pub fn save_state(access: State<'_, Access>, json: String) -> Result<()> {
    atomic_write(&access.data_dir.join("session.json"), json.as_bytes())
}

fn config_path(access: &Access, name: &str) -> Result<PathBuf> {
    if CONFIG_NAMES.contains(&name) {
        Ok(access.data_dir.join(name))
    } else {
        Err("Archivo de configuración desconocido".into())
    }
}

#[tauri::command]
pub fn read_config(access: State<'_, Access>, name: String) -> Result<Option<String>> {
    Ok(fs::read_to_string(config_path(&access, &name)?).ok())
}

#[tauri::command]
pub fn write_config(access: State<'_, Access>, name: String, text: String) -> Result<()> {
    atomic_write(&config_path(&access, &name)?, text.as_bytes())
}

#[tauri::command]
pub fn clipboard_read() -> String {
    arboard::Clipboard::new()
        .and_then(|mut board| board.get_text())
        .unwrap_or_default()
}

#[tauri::command]
pub fn clipboard_write(text: String) -> Result<()> {
    arboard::Clipboard::new()
        .and_then(|mut board| board.set_text(text))
        .map_err(text_error)
}

/// Una ventana nueva empieza vacía, sin restaurar la sesión.
#[tauri::command]
pub fn is_new_window() -> bool {
    std::env::args().any(|arg| arg == "--new-window")
}

#[tauri::command]
pub fn new_window() -> Result<()> {
    let exe = std::env::current_exe().map_err(text_error)?;
    std::process::Command::new(exe)
        .arg("--new-window")
        .spawn()
        .map(|_| ())
        .map_err(text_error)
}

#[cfg(target_os = "windows")]
mod win_focus {
    use std::ffi::c_void;
    use std::os::windows::ffi::OsStringExt;
    use std::path::Path;

    type HWND = isize;
    type BOOL = i32;
    type DWORD = u32;
    type HANDLE = *mut c_void;
    type LPARAM = isize;

    const GW_OWNER: u32 = 4;
    const GWL_EXSTYLE: i32 = -20;
    const WS_EX_TOOLWINDOW: i32 = 0x0000_0080;
    const PROCESS_QUERY_LIMITED_INFORMATION: DWORD = 0x1000;
    const SW_RESTORE: i32 = 9;

    #[link(name = "user32")]
    extern "system" {
        fn EnumWindows(lpEnumFunc: unsafe extern "system" fn(HWND, LPARAM) -> BOOL, lParam: LPARAM) -> BOOL;
        fn IsWindowVisible(hWnd: HWND) -> BOOL;
        fn GetWindow(hWnd: HWND, uCmd: u32) -> HWND;
        fn GetWindowLongW(hWnd: HWND, nIndex: i32) -> i32;
        fn GetWindowTextLengthW(hWnd: HWND) -> i32;
        fn GetWindowThreadProcessId(hWnd: HWND, lpdwProcessId: *mut DWORD) -> DWORD;
        fn IsIconic(hWnd: HWND) -> BOOL;
        fn ShowWindow(hWnd: HWND, nCmdShow: i32) -> BOOL;
        fn SetForegroundWindow(hWnd: HWND) -> BOOL;
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn OpenProcess(dwDesiredAccess: DWORD, bInheritHandle: BOOL, dwProcessId: DWORD) -> HANDLE;
        fn QueryFullProcessImageNameW(hProcess: HANDLE, dwFlags: DWORD, lpExeName: *mut u16, lpdwSize: *mut DWORD) -> BOOL;
        fn CloseHandle(hObject: HANDLE) -> BOOL;
    }

    struct EnumState {
        current_pid: u32,
        exe_lower: String,
        windows: Vec<(u32, HWND)>,
    }

    fn process_exe_lower(pid: u32) -> Option<String> {
        unsafe {
            let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
            if handle.is_null() {
                return None;
            }
            let mut buf = vec![0u16; 1024];
            let mut len = buf.len() as DWORD;
            let ok = QueryFullProcessImageNameW(handle, 0, buf.as_mut_ptr(), &mut len);
            CloseHandle(handle);
            if ok == 0 || len == 0 {
                return None;
            }
            let os = std::ffi::OsString::from_wide(&buf[..len as usize]);
            Some(dunce::simplified(Path::new(&os)).to_string_lossy().to_lowercase())
        }
    }

    unsafe extern "system" fn enum_proc(hwnd: HWND, lparam: LPARAM) -> BOOL {
        if IsWindowVisible(hwnd) == 0
            || GetWindow(hwnd, GW_OWNER) != 0
            || (GetWindowLongW(hwnd, GWL_EXSTYLE) & WS_EX_TOOLWINDOW) != 0
            || GetWindowTextLengthW(hwnd) == 0
        {
            return 1;
        }

        let mut pid: DWORD = 0;
        GetWindowThreadProcessId(hwnd, &mut pid);
        if pid == 0 {
            return 1;
        }

        let state = &mut *(lparam as *mut EnumState);
        let matches = pid == state.current_pid
            || process_exe_lower(pid).as_deref() == Some(state.exe_lower.as_str());
        if matches {
            state.windows.push((pid, hwnd));
        }
        1
    }

    fn app_windows() -> super::Result<EnumState> {
        let exe = std::env::current_exe().map_err(super::text_error)?;
        let mut state = EnumState {
            current_pid: std::process::id(),
            exe_lower: dunce::simplified(&exe).to_string_lossy().to_lowercase(),
            windows: Vec::new(),
        };

        unsafe {
            EnumWindows(enum_proc, (&mut state as *mut EnumState) as LPARAM);
        }
        state.windows.sort_unstable();
        Ok(state)
    }

    fn bring_to_front(target: HWND) {
        unsafe {
            if IsIconic(target) != 0 {
                ShowWindow(target, SW_RESTORE);
            }
            SetForegroundWindow(target);
        }
    }

    /// Para el segundo arranque: enfoca una ventana de la instancia que ya corre.
    pub fn focus_other() {
        if let Ok(state) = app_windows() {
            if let Some((_, target)) = state.windows.iter().find(|(pid, _)| *pid != state.current_pid) {
                bring_to_front(*target);
            }
        }
    }

    /// Verdadero si ya hay otra instancia principal con la misma carpeta de datos.
    /// El mutex se libera solo cuando termina el proceso.
    pub fn already_running(key: &str) -> bool {
        #[link(name = "kernel32")]
        extern "system" {
            fn CreateMutexW(attributes: *const c_void, initial_owner: BOOL, name: *const u16) -> HANDLE;
            fn GetLastError() -> DWORD;
        }
        const ERROR_ALREADY_EXISTS: DWORD = 183;
        let name: Vec<u16> = format!("Local\\Kuro-{key}").encode_utf16().chain(Some(0)).collect();
        // SAFETY: `name` termina en cero; el identificador se deja abierto a propósito.
        unsafe {
            let handle = CreateMutexW(std::ptr::null(), 0, name.as_ptr());
            !handle.is_null() && GetLastError() == ERROR_ALREADY_EXISTS
        }
    }

    pub fn focus_adjacent(forward: bool) -> super::Result<()> {
        let state = app_windows()?;

        let len = state.windows.len();
        if len <= 1 {
            return Ok(());
        }

        let Some(idx) = state.windows.iter().position(|(pid, _)| *pid == state.current_pid) else {
            return Ok(());
        };
        let next_idx = if forward { (idx + 1) % len } else { (idx + len - 1) % len };
        bring_to_front(state.windows[next_idx].1);
        Ok(())
    }
}

/// Evita dos instancias principales escribiendo la misma sesión. Las ventanas
/// abiertas con «New Window» (`--new-window`) no cuentan.
pub fn focus_if_already_running(data_dir: &Path) -> bool {
    #[cfg(target_os = "windows")]
    {
        use std::hash::{Hash, Hasher};
        if is_new_window() {
            return false;
        }
        let mut hasher = std::collections::hash_map::DefaultHasher::new();
        data_dir.to_string_lossy().to_lowercase().hash(&mut hasher);
        if win_focus::already_running(&format!("{:016x}", hasher.finish())) {
            win_focus::focus_other();
            return true;
        }
    }
    let _ = data_dir;
    false
}

#[tauri::command]
pub fn focus_window(forward: bool) -> Result<()> {
    #[cfg(target_os = "windows")]
    {
        win_focus::focus_adjacent(forward)
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = forward;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn non_utf8_files_keep_their_bytes_through_open_and_save() {
        let latin = b"a\xf1o\r\nfin\r\n".to_vec();
        let utf16 = encoding::encode("uno\r\ndos\r\n", true, "utf-16le").unwrap();
        for original in [latin, utf16] {
            let file = open_bytes(original.clone()).unwrap();
            assert!(file.crlf && !file.lossy && !file.readonly);
            assert!(!file.text.contains('\r'));
            assert_eq!(encode_text(&file.text, file.crlf, file.bom, file.encoding).unwrap(), original);
        }
        // Finales mezclados fuera de UTF-8: solo lectura.
        let mixed = open_bytes(b"a\xf1o\r\nb\nc".to_vec()).unwrap();
        assert!(mixed.lossy && mixed.readonly);
        // En UTF-8 se mantiene el comportamiento de antes.
        assert!(!open_bytes(b"a\r\nb\nc".to_vec()).unwrap().readonly);
    }

    #[test]
    fn access_allows_root_and_blocks_outside() {
        let base = std::env::temp_dir().join(format!("kuro_access_test_{}", std::process::id()));
        let inside = base.join("ws");
        let outside = base.join("outside");
        let _ = fs::create_dir_all(&inside);
        let _ = fs::create_dir_all(&outside);
        let inside_file = inside.join("main.rs");
        let outside_file = outside.join("secret.txt");
        let _ = fs::write(&inside_file, "fn main() {}");
        let _ = fs::write(&outside_file, "secret");

        let access = Access::new(base.join("data"));
        let _ = fs::create_dir_all(access.data_dir());
        access.allow(&inside, true).expect("allow inside root");

        assert!(access.check(&inside_file.to_string_lossy()).is_ok());
        assert!(access.check(&outside_file.to_string_lossy()).is_err());

        let traversal = inside.join("..").join("outside").join("secret.txt");
        assert!(access.check(&traversal.to_string_lossy()).is_err());

        // Al quitar la raíz se corta el acceso, salvo a lo que sigue abierto.
        let other = inside.join("other.rs");
        let _ = fs::write(&other, "");
        let open = vec![inside_file.to_string_lossy().into_owned(), outside_file.to_string_lossy().into_owned()];
        access.retain_roots(&[], &open).expect("revoke");
        assert!(access.check(&inside_file.to_string_lossy()).is_ok());
        assert!(access.check(&other.to_string_lossy()).is_err());
        assert!(access.check(&outside_file.to_string_lossy()).is_err());

        let _ = fs::remove_dir_all(&base);
    }
}
