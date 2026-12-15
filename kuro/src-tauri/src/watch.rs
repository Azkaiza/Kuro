//! Vigilancia del disco: avisa solo de los archivos abiertos y las carpetas expandidas.

use crate::files::Access;
use notify::{Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use serde::Serialize;
use std::collections::{BTreeSet, HashSet};
use std::path::{Path, PathBuf};
use std::sync::mpsc::{channel, Receiver};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, State};

const QUIET: Duration = Duration::from_millis(120);
const MAX_WAIT: Duration = Duration::from_millis(600);
const IGNORED: [&str; 4] = [".git", "node_modules", "target", ".kuro"];

#[derive(Default)]
struct Filter {
    roots: Vec<PathBuf>,
    /// Rutas en minúsculas: Windows no distingue.
    dirs: HashSet<String>,
    files: HashSet<String>,
}

#[derive(Serialize, Clone, Default, Debug, PartialEq)]
pub struct Change {
    files: BTreeSet<String>,
    tree: bool,
}

fn key(path: &Path) -> String {
    path.to_string_lossy().to_lowercase()
}

impl Filter {
    fn ignored(&self, path: &Path) -> bool {
        // Solo cuenta lo que hay por debajo del proyecto: la carpeta puede vivir dentro de un `target`.
        self.roots.iter().find_map(|root| path.strip_prefix(root).ok()).is_some_and(|rest| {
            rest.components()
                .any(|part| IGNORED.iter().any(|name| part.as_os_str().eq_ignore_ascii_case(name)))
        })
    }

    fn add(&self, path: &Path, change: &mut Change) {
        if self.ignored(path) {
            return;
        }
        let own = key(path);
        // Si cae o se renombra una carpeta, sus archivos abiertos también cambian.
        let below = format!("{own}\\");
        change.files.extend(self.files.iter().filter(|file| **file == own || file.starts_with(&below)).cloned());
        let parent = path.parent().map(key).unwrap_or_default();
        change.tree |= self.dirs.contains(&parent) || self.dirs.contains(&own);
    }

    fn everything(&self) -> Change {
        Change { files: self.files.iter().cloned().collect(), tree: true }
    }
}

struct Active {
    plan: Vec<(PathBuf, bool)>,
    filter: Arc<Mutex<Filter>>,
    _watcher: RecommendedWatcher,
}

#[derive(Default)]
pub struct Watch(Mutex<Option<Active>>);

/// Junta los avisos hasta que hay un momento de calma. Termina al soltar el watcher.
fn forward(app: AppHandle, events: Receiver<notify::Result<Event>>, filter: Arc<Mutex<Filter>>) {
    while let Ok(first) = events.recv() {
        let mut batch = vec![first];
        let start = Instant::now();
        while start.elapsed() < MAX_WAIT {
            match events.recv_timeout(QUIET) {
                Ok(next) => batch.push(next),
                Err(_) => break,
            }
        }
        let Ok(filter) = filter.lock() else { break };
        let mut change = Change::default();
        for item in batch {
            match item {
                Ok(event) if matches!(event.kind, EventKind::Access(_)) => {}
                Ok(event) if event.need_rescan() => change = filter.everything(),
                Ok(event) => event.paths.iter().for_each(|path| filter.add(path, &mut change)),
                Err(_) => change = filter.everything(),
            }
        }
        if change != Change::default() {
            let _ = app.emit("kuro://fs", change);
        }
    }
}

/// Sustituye lo vigilado. Los proyectos se observan enteros (un solo identificador de Windows
/// por raíz, sin bloquear renombrados de subcarpetas) y el filtro decide qué se avisa.
#[tauri::command]
pub fn watch_set(
    app: AppHandle,
    access: State<'_, Access>,
    watch: State<'_, Watch>,
    roots: Vec<String>,
    dirs: Vec<String>,
    files: Vec<String>,
) -> Result<(), String> {
    let allowed = |list: &[String]| -> Vec<PathBuf> { list.iter().filter_map(|p| access.check_watch(p).ok()).collect() };
    let filter = Filter {
        roots: allowed(&roots),
        dirs: allowed(&dirs).iter().map(|p| key(p)).collect(),
        files: allowed(&files).iter().map(|p| key(p)).collect(),
    };
    let mut plan: Vec<(PathBuf, bool)> = filter.roots.iter().map(|root| (root.clone(), true)).collect();
    // Archivos sueltos: se observa su carpeta, sin bajar más.
    for file in allowed(&files) {
        let Some(parent) = file.parent() else { continue };
        if !filter.roots.iter().any(|root| parent.starts_with(root)) && !plan.iter().any(|(p, _)| p == parent) {
            plan.push((parent.to_path_buf(), false));
        }
    }

    let mut active = watch.0.lock().map_err(|_| "Estado interno dañado".to_string())?;
    if let Some(current) = active.as_ref().filter(|current| current.plan == plan) {
        *current.filter.lock().map_err(|_| "Estado interno dañado".to_string())? = filter;
        return Ok(());
    }
    *active = None;
    if plan.is_empty() {
        return Ok(());
    }
    let (sender, receiver) = channel();
    let mut watcher = notify::recommended_watcher(sender).map_err(|error| error.to_string())?;
    for (path, deep) in &plan {
        let mode = if *deep { RecursiveMode::Recursive } else { RecursiveMode::NonRecursive };
        // Una carpeta que ya no existe no debe dejar sin vigilar a las demás.
        let _ = watcher.watch(path, mode);
    }
    let filter = Arc::new(Mutex::new(filter));
    let shared = Arc::clone(&filter);
    std::thread::spawn(move || forward(app, receiver, shared));
    *active = Some(Active { plan, filter, _watcher: watcher });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn filter() -> Filter {
        Filter {
            roots: vec![PathBuf::from(r"C:\target\app")],
            dirs: [r"c:\target\app", r"c:\target\app\src"].map(String::from).into(),
            files: [r"c:\target\app\src\main.rs", r"c:\target\app\node_modules\x.js"].map(String::from).into(),
        }
    }

    fn seen(path: &str) -> Change {
        let mut change = Change::default();
        filter().add(Path::new(path), &mut change);
        change
    }

    #[test]
    fn only_open_files_and_expanded_folders_are_reported() {
        let open = seen(r"C:\target\app\src\Main.rs");
        assert!(open.tree && open.files.len() == 1);
        assert_eq!(seen(r"C:\target\app\other\deep.txt"), Change::default());
        assert!(seen(r"C:\target\app\src\new.rs").tree);
    }

    #[test]
    fn heavy_folders_are_ignored_but_only_below_the_project() {
        for path in [r"C:\target\app\node_modules\x.js", r"C:\target\app\.git\index", r"C:\target\app\target\debug", r"C:\target\app\.kuro\s"] {
            assert_eq!(seen(path), Change::default(), "{path}");
        }
    }

    #[test]
    fn removing_a_folder_reports_its_open_files() {
        assert_eq!(seen(r"C:\target\app\src").files.len(), 1);
    }
}
