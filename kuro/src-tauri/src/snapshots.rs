//! Puntos de restauración del agente: antes de tocar un archivo se guarda una copia exacta en
//! `.kuro/snapshots/<tarea>/`, con un manifiesto. «Deshacer tarea» la devuelve byte a byte.

use crate::files::{atomic_write, Access};
use serde::{Deserialize, Serialize};
use std::collections::hash_map::DefaultHasher;
use std::fs;
use std::hash::{Hash, Hasher};
use std::path::{Component, Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::State;

const MAX_FILE: u64 = 20 * 1024 * 1024;
const MAX_LISTED: usize = 30;

type Result<T> = std::result::Result<T, String>;

#[derive(Serialize, Deserialize, Clone)]
pub struct Entry {
    /// Relativa a la raíz, con `/`.
    path: String,
    existed: bool,
    stored: String,
    /// Huella de cómo lo dejó el agente, para avisar si alguien lo cambió después.
    after: Option<u64>,
}

#[derive(Serialize, Deserialize)]
pub struct Manifest {
    id: String,
    title: String,
    created: u64,
    entries: Vec<Entry>,
}

fn text_error(error: impl std::fmt::Display) -> String {
    error.to_string()
}

fn base(root: &Path) -> PathBuf {
    root.join(".kuro").join("snapshots")
}

fn task_dir(root: &Path, task: &str) -> Result<PathBuf> {
    if task.is_empty() || !task.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
        return Err("Identificador de tarea no válido".into());
    }
    Ok(base(root).join(task))
}

/// Ruta del proyecto a la que se puede escribir: relativa, dentro de la raíz (aunque haya
/// enlaces) y fuera de `.git` y `.kuro`. El manifiesto viene del disco: no se confía en él.
fn inside(root: &Path, relative: &str) -> Result<PathBuf> {
    let path = Path::new(relative);
    let plain = path.components().all(|part| matches!(part, Component::Normal(_)));
    let reserved = path.components().any(|part| {
        let name = part.as_os_str().to_string_lossy().trim_end_matches(['.', ' ']).to_ascii_lowercase();
        name == ".git" || name == ".kuro"
    });
    if relative.is_empty() || !plain || reserved || relative.contains(':') {
        return Err(format!("Ruta no permitida: {relative}"));
    }
    let full = root.join(path);
    let existing = full.ancestors().find(|p| p.exists()).ok_or("Ruta no válida")?;
    let real = dunce::canonicalize(existing).map_err(text_error)?;
    let real_root = dunce::canonicalize(root).map_err(text_error)?;
    if !real.starts_with(&real_root) {
        return Err(format!("Ruta fuera del proyecto: {relative}"));
    }
    Ok(full)
}

fn fingerprint(path: &Path) -> Option<u64> {
    let bytes = fs::read(path).ok()?;
    let mut hasher = DefaultHasher::new();
    bytes.hash(&mut hasher);
    Some(hasher.finish())
}

fn read_manifest(dir: &Path) -> Result<Manifest> {
    let json = fs::read_to_string(dir.join("manifest.json")).map_err(text_error)?;
    serde_json::from_str(&json).map_err(text_error)
}

fn write_manifest(dir: &Path, manifest: &Manifest) -> Result<()> {
    let json = serde_json::to_string_pretty(manifest).map_err(text_error)?;
    atomic_write(&dir.join("manifest.json"), json.as_bytes())
}

fn stored_file(dir: &Path, entry: &Entry) -> Result<PathBuf> {
    if entry.stored.is_empty() || !entry.stored.chars().all(|c| c.is_ascii_digit()) {
        return Err("Manifiesto dañado".into());
    }
    Ok(dir.join("files").join(&entry.stored))
}

fn add(root: &Path, task: &str, title: &str, relative: &str) -> Result<()> {
    let target = inside(root, relative)?;
    let dir = task_dir(root, task)?;
    let mut manifest = read_manifest(&dir).unwrap_or_else(|_| Manifest {
        id: task.to_string(),
        title: title.chars().take(200).collect(),
        created: SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0),
        entries: Vec::new(),
    });
    // La primera copia de la tarea es la que vale.
    if manifest.entries.iter().any(|entry| entry.path.eq_ignore_ascii_case(relative)) {
        return Ok(());
    }
    let existed = target.is_file();
    let entry = Entry { path: relative.to_string(), existed, stored: manifest.entries.len().to_string(), after: None };
    if existed {
        if fs::metadata(&target).map_err(text_error)?.len() > MAX_FILE {
            return Err("El archivo supera 20 MB: no se puede guardar el punto de restauración".into());
        }
        atomic_write(&stored_file(&dir, &entry)?, &fs::read(&target).map_err(text_error)?)?;
    }
    // Las copias pueden contener datos privados: que Git no las recoja.
    let ignore = base(root).join(".gitignore");
    if !ignore.exists() {
        atomic_write(&ignore, b"*\n")?;
    }
    manifest.entries.push(entry);
    write_manifest(&dir, &manifest)
}

fn mark(root: &Path, task: &str, relative: &str) -> Result<()> {
    let dir = task_dir(root, task)?;
    let mut manifest = read_manifest(&dir)?;
    let target = inside(root, relative)?;
    for entry in manifest.entries.iter_mut().filter(|e| e.path.eq_ignore_ascii_case(relative)) {
        entry.after = fingerprint(&target);
    }
    write_manifest(&dir, &manifest)
}

#[derive(Serialize)]
pub struct Restored {
    path: String,
    removed: bool,
}

/// `discard` manda a la papelera: lo que se vaya a perder siempre se puede recuperar.
fn restore(root: &Path, task: &str, only: Option<&str>, discard: impl Fn(&Path) -> Result<()>) -> Result<Vec<Restored>> {
    let dir = task_dir(root, task)?;
    let manifest = read_manifest(&dir)?;
    let chosen: Vec<&Entry> = manifest
        .entries
        .iter()
        .filter(|entry| only.is_none_or(|path| entry.path.eq_ignore_ascii_case(path)))
        .collect();
    // Todo se comprueba antes de tocar nada.
    let mut plan = Vec::new();
    for entry in chosen {
        let target = inside(root, &entry.path)?;
        let bytes = if entry.existed { Some(fs::read(stored_file(&dir, entry)?).map_err(text_error)?) } else { None };
        plan.push((entry, target, bytes));
    }
    let mut done = Vec::new();
    for (entry, target, bytes) in plan {
        let current = fingerprint(&target);
        match bytes {
            Some(bytes) => {
                if current.is_some() && current != entry.after && fs::read(&target).ok().as_ref() != Some(&bytes) {
                    discard(&target)?;
                }
                atomic_write(&target, &bytes)?;
            }
            None if target.is_file() => discard(&target)?,
            None => {}
        }
        done.push(Restored { path: entry.path.clone(), removed: !entry.existed });
    }
    Ok(done)
}

#[tauri::command]
pub async fn snapshot_add(access: State<'_, Access>, root: String, task: String, title: String, path: String) -> Result<()> {
    add(&access.check(&root)?, &task, &title, &path)
}

#[tauri::command]
pub async fn snapshot_mark(access: State<'_, Access>, root: String, task: String, path: String) -> Result<()> {
    mark(&access.check(&root)?, &task, &path)
}

#[tauri::command]
pub async fn snapshot_list(access: State<'_, Access>, root: String) -> Result<Vec<Manifest>> {
    let root = access.check(&root)?;
    let mut found: Vec<Manifest> = fs::read_dir(base(&root))
        .into_iter()
        .flatten()
        .filter_map(|item| read_manifest(&item.ok()?.path()).ok())
        .collect();
    found.sort_by_key(|manifest| std::cmp::Reverse(manifest.created));
    found.truncate(MAX_LISTED);
    Ok(found)
}

/// Texto guardado de antes de la tarea; `None` si el archivo no existía.
#[tauri::command]
pub async fn snapshot_before(access: State<'_, Access>, root: String, task: String, path: String) -> Result<Option<String>> {
    let dir = task_dir(&access.check(&root)?, &task)?;
    let manifest = read_manifest(&dir)?;
    let entry = manifest.entries.iter().find(|e| e.path.eq_ignore_ascii_case(&path)).ok_or("No está en la tarea")?;
    if !entry.existed {
        return Ok(None);
    }
    let bytes = fs::read(stored_file(&dir, entry)?).map_err(text_error)?;
    Ok(Some(String::from_utf8_lossy(&bytes).trim_start_matches('\u{feff}').replace("\r\n", "\n")))
}

#[tauri::command]
pub async fn snapshot_restore(access: State<'_, Access>, root: String, task: String, only: Option<String>) -> Result<Vec<Restored>> {
    restore(&access.check(&root)?, &task, only.as_deref(), |path| trash::delete(path).map_err(text_error))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn project(name: &str) -> PathBuf {
        let root = std::env::temp_dir().join(format!("kuro-snap-{name}-{}", std::process::id()));
        fs::create_dir_all(root.join("src")).unwrap();
        root
    }

    #[test]
    fn undo_restores_exact_bytes_and_removes_new_files() {
        let root = project("undo");
        let original = b"\xef\xbb\xbfuno\r\ndos\n".to_vec();
        fs::write(root.join("src/a.txt"), &original).unwrap();
        add(&root, "t-1", "tarea", "src/a.txt").unwrap();
        fs::write(root.join("src/a.txt"), "cambiado").unwrap();
        mark(&root, "t-1", "src/a.txt").unwrap();
        add(&root, "t-1", "tarea", "src/nuevo.txt").unwrap();
        fs::write(root.join("src/nuevo.txt"), "x").unwrap();
        // La segunda copia del mismo archivo no pisa la primera.
        add(&root, "t-1", "tarea", "src/a.txt").unwrap();
        let done = restore(&root, "t-1", None, |p| fs::remove_file(p).map_err(text_error)).unwrap();
        assert_eq!(done.len(), 2);
        assert_eq!(fs::read(root.join("src/a.txt")).unwrap(), original);
        assert!(!root.join("src/nuevo.txt").exists());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn later_user_changes_go_to_the_bin_first() {
        let root = project("later");
        fs::write(root.join("a.txt"), "antes").unwrap();
        add(&root, "t", "", "a.txt").unwrap();
        fs::write(root.join("a.txt"), "agente").unwrap();
        mark(&root, "t", "a.txt").unwrap();
        fs::write(root.join("a.txt"), "mío").unwrap();
        let saved = std::cell::RefCell::new(None);
        restore(&root, "t", None, |p| {
            *saved.borrow_mut() = fs::read_to_string(p).ok();
            Ok(())
        })
        .unwrap();
        assert_eq!(saved.into_inner().as_deref(), Some("mío"));
        assert_eq!(fs::read_to_string(root.join("a.txt")).unwrap(), "antes");
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn search_and_replace_never_see_the_copies() {
        let root = project("search");
        fs::write(root.join("a.txt"), "x").unwrap();
        add(&root, "t", "", "a.txt").unwrap();
        let seen: Vec<PathBuf> = crate::search::walk(&root).collect();
        assert_eq!(seen, vec![root.join("a.txt")]);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn paths_cannot_escape_the_project() {
        let root = project("escape");
        for path in ["../x", "C:/x", ".git/config", ".kuro/settings.json", ".git./config", ""] {
            assert!(inside(&root, path).is_err(), "{path}");
        }
        assert!(task_dir(&root, "../x").is_err());
        let _ = fs::remove_dir_all(&root);
    }
}
