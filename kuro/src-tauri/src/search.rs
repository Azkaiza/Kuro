//! Listado de archivos y búsqueda en el proyecto. Respeta `.gitignore`.

use crate::files::{atomic_write, Access};
use ignore::WalkBuilder;
use regex::RegexBuilder;
use serde::Serialize;
use std::path::{Path, PathBuf};
use tauri::State;

const MAX_FILES: usize = 20_000;
const MAX_MATCHES: usize = 1_000;
const MAX_SEARCH_BYTES: u64 = 2 * 1024 * 1024;
const MAX_PREVIEW_CHARS: usize = 200;
const SKIP_DIRS: [&str; 3] = [".git", "node_modules", "target"];

pub(crate) fn walk(root: &Path) -> impl Iterator<Item = PathBuf> {
    WalkBuilder::new(root)
        .hidden(false)
        .require_git(false)
        .filter_entry(|entry| {
            !entry
                .file_name()
                .to_str()
                .is_some_and(|name| SKIP_DIRS.contains(&name))
        })
        .build()
        .filter_map(|item| item.ok())
        .filter(|item| item.file_type().is_some_and(|kind| kind.is_file()))
        .map(|item| item.into_path())
}

#[tauri::command]
pub async fn list_files(access: State<'_, Access>, roots: Vec<String>) -> Result<Vec<String>, String> {
    let mut found = Vec::new();
    for root in roots {
        let real = access.check(&root)?;
        let remaining = MAX_FILES.saturating_sub(found.len());
        found.extend(
            walk(&real)
                .take(remaining)
                .map(|path| path.to_string_lossy().into_owned()),
        );
    }
    Ok(found)
}

#[derive(Serialize)]
pub struct Match {
    path: String,
    line: usize,
    column: usize,
    text: String,
}

#[derive(Serialize)]
pub struct SearchResult {
    matches: Vec<Match>,
    truncated: bool,
}

fn matcher(query: String, case_sensitive: bool, use_regex: bool) -> Result<regex::Regex, String> {
    let pattern = if use_regex { query } else { regex::escape(&query) };
    RegexBuilder::new(&pattern)
        .case_insensitive(!case_sensitive)
        .build()
        .map_err(|error| error.to_string())
}

/// Reemplaza línea a línea (como la búsqueda) y conserva los finales de línea.
fn replace_text(text: &str, pattern: &regex::Regex, replacement: &str, use_regex: bool) -> (String, usize) {
    let mut out = String::with_capacity(text.len());
    let mut count = 0;
    for piece in text.split_inclusive('\n') {
        let line = piece.trim_end_matches(['\r', '\n']);
        let ending = &piece[line.len()..];
        count += pattern.find_iter(line).count();
        let replaced = if use_regex {
            pattern.replace_all(line, replacement)
        } else {
            pattern.replace_all(line, regex::NoExpand(replacement))
        };
        out.push_str(&replaced);
        out.push_str(ending);
    }
    (out, count)
}

#[derive(Serialize)]
pub struct Replaced {
    files: usize,
    matches: usize,
    skipped: usize,
}

const MAX_PREVIEW_FILES: usize = 100;
const MAX_PREVIEW_BYTES: usize = 4 * 1024 * 1024;

#[derive(Serialize)]
pub struct Change {
    path: String,
    before: String,
    after: String,
}

#[derive(Serialize)]
pub struct Preview {
    files: Vec<Change>,
    total: usize,
    matches: usize,
    skipped: usize,
}

/// Lo que haría `replace_files`, sin escribir nada. Muestra los primeros archivos y cuenta todos.
#[tauri::command]
pub async fn preview_replace(
    access: State<'_, Access>,
    roots: Vec<String>,
    query: String,
    replacement: String,
    case_sensitive: bool,
    use_regex: bool,
    skip: Vec<String>,
) -> Result<Preview, String> {
    let mut result = Preview { files: Vec::new(), total: 0, matches: 0, skipped: 0 };
    if query.is_empty() {
        return Ok(result);
    }
    let pattern = matcher(query, case_sensitive, use_regex)?;
    let skip: std::collections::HashSet<String> = skip.iter().map(|p| p.to_lowercase()).collect();
    let mut shown = 0;
    for root in roots {
        let real = access.check(&root)?;
        for path in walk(&real) {
            let Some((text, next, count)) = replacement_for(&path, &pattern, &replacement, use_regex) else {
                continue;
            };
            let name = path.to_string_lossy().into_owned();
            if skip.contains(&name.to_lowercase()) {
                result.skipped += 1;
                continue;
            }
            result.total += 1;
            result.matches += count;
            if result.files.len() < MAX_PREVIEW_FILES && shown + text.len() + next.len() <= MAX_PREVIEW_BYTES {
                shown += text.len() + next.len();
                result.files.push(Change { path: name, before: text.replace("\r\n", "\n"), after: next.replace("\r\n", "\n") });
            }
        }
    }
    Ok(result)
}

/// Texto actual, texto resultante y número de coincidencias; None si no cambia.
fn replacement_for(path: &Path, pattern: &regex::Regex, replacement: &str, use_regex: bool) -> Option<(String, String, usize)> {
    if std::fs::metadata(path).is_ok_and(|m| m.len() > MAX_SEARCH_BYTES) {
        return None;
    }
    let text = std::fs::read_to_string(path).ok()?;
    if text.as_bytes().iter().take(8192).any(|byte| *byte == 0) {
        return None;
    }
    let (next, count) = replace_text(&text, pattern, replacement, use_regex);
    (count > 0 && next != text).then_some((text, next, count))
}

/// `skip` son los archivos con cambios sin guardar: no se tocan.
#[tauri::command]
pub async fn replace_files(
    access: State<'_, Access>,
    roots: Vec<String>,
    query: String,
    replacement: String,
    case_sensitive: bool,
    use_regex: bool,
    skip: Vec<String>,
) -> Result<Replaced, String> {
    let mut result = Replaced { files: 0, matches: 0, skipped: 0 };
    if query.is_empty() {
        return Ok(result);
    }
    let pattern = matcher(query, case_sensitive, use_regex)?;
    let skip: std::collections::HashSet<String> = skip.iter().map(|p| p.to_lowercase()).collect();
    for root in roots {
        let real = access.check(&root)?;
        for path in walk(&real) {
            let Some((_, next, count)) = replacement_for(&path, &pattern, &replacement, use_regex) else {
                continue;
            };
            if skip.contains(&path.to_string_lossy().to_lowercase()) {
                result.skipped += 1;
                continue;
            }
            atomic_write(&path, next.as_bytes())?;
            result.files += 1;
            result.matches += count;
        }
    }
    Ok(result)
}

#[tauri::command]
pub async fn search_files(
    access: State<'_, Access>,
    roots: Vec<String>,
    query: String,
    case_sensitive: bool,
    use_regex: bool,
) -> Result<SearchResult, String> {
    let mut result = SearchResult {
        matches: Vec::new(),
        truncated: false,
    };
    if query.is_empty() {
        return Ok(result);
    }
    let matcher = matcher(query, case_sensitive, use_regex)?;

    for root in roots {
        let real = access.check(&root)?;
        for path in walk(&real) {
            let too_big = std::fs::metadata(&path).is_ok_and(|m| m.len() > MAX_SEARCH_BYTES);
            if too_big {
                continue;
            }
            // Los binarios y archivos no UTF-8 se omiten aquí.
            let Ok(text) = std::fs::read_to_string(&path) else {
                continue;
            };
            if text.as_bytes().iter().take(8192).any(|byte| *byte == 0) {
                continue;
            }
            for (index, line) in text.trim_start_matches('\u{feff}').lines().enumerate() {
                for hit in matcher.find_iter(line) {
                    if result.matches.len() >= MAX_MATCHES {
                        result.truncated = true;
                        return Ok(result);
                    }
                    // La columna se cuenta en unidades UTF-16, como en el editor.
                    let column = line[..hit.start()].encode_utf16().count();
                    result.matches.push(Match {
                        path: path.to_string_lossy().into_owned(),
                        line: index + 1,
                        column,
                        text: line.chars().take(MAX_PREVIEW_CHARS).collect(),
                    });
                }
            }
        }
    }
    Ok(result)
}
