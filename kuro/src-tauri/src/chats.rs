//! Conversaciones del agente guardadas en `.kuro/chats/` del proyecto (o en la
//! carpeta de datos si no hay proyecto). La interfaz da un identificador, nunca una ruta.

use crate::files::{atomic_write, Access};
use serde::Serialize;
use serde_json::Value;
use std::path::PathBuf;
use std::time::UNIX_EPOCH;
use tauri::State;

const MAX_CHAT_BYTES: usize = 4 * 1024 * 1024;
const MAX_LISTED: usize = 60;

type Result<T> = std::result::Result<T, String>;

#[derive(Serialize)]
pub struct ChatInfo {
    id: String,
    title: String,
    updated: u64,
}

fn folder(access: &Access, root: Option<&str>) -> Result<PathBuf> {
    Ok(match root {
        Some(root) => access.check(root)?.join(".kuro").join("chats"),
        None => access.data_dir().join("chats"),
    })
}

fn file_name(id: &str) -> Result<String> {
    let valid = !id.is_empty() && id.len() <= 40 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-');
    if valid {
        Ok(format!("{id}.json"))
    } else {
        Err("Identificador de conversación no válido".into())
    }
}

#[tauri::command]
pub fn chat_save(access: State<'_, Access>, root: Option<String>, id: String, json: String) -> Result<()> {
    if json.len() > MAX_CHAT_BYTES {
        return Err("La conversación es demasiado grande para guardarla".into());
    }
    let dir = folder(&access, root.as_deref())?;
    let path = dir.join(file_name(&id)?);
    // Las conversaciones pueden contener código: que no se suban a git sin querer.
    let ignore = dir.join(".gitignore");
    if !ignore.exists() {
        atomic_write(&ignore, b"*\n")?;
    }
    atomic_write(&path, json.as_bytes())
}

#[tauri::command]
pub fn chat_list(access: State<'_, Access>, root: Option<String>) -> Result<Vec<ChatInfo>> {
    let dir = folder(&access, root.as_deref())?;
    let Ok(entries) = std::fs::read_dir(dir) else {
        return Ok(Vec::new());
    };
    let mut found: Vec<(u64, PathBuf)> = entries
        .flatten()
        .filter(|entry| entry.path().extension().is_some_and(|e| e == "json"))
        .map(|entry| {
            let updated = entry
                .metadata()
                .and_then(|m| m.modified())
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map_or(0, |d| d.as_millis() as u64);
            (updated, entry.path())
        })
        .collect();
    found.sort_by(|a, b| b.0.cmp(&a.0));
    Ok(found
        .into_iter()
        .take(MAX_LISTED)
        .filter_map(|(updated, path)| {
            let value: Value = serde_json::from_str(&std::fs::read_to_string(&path).ok()?).ok()?;
            Some(ChatInfo {
                id: path.file_stem()?.to_str()?.to_string(),
                title: value["title"].as_str().unwrap_or("Untitled").chars().take(80).collect(),
                updated,
            })
        })
        .collect())
}

#[tauri::command]
pub fn chat_load(access: State<'_, Access>, root: Option<String>, id: String) -> Result<String> {
    let path = folder(&access, root.as_deref())?.join(file_name(&id)?);
    std::fs::read_to_string(path).map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn chat_ids_cannot_leave_the_folder() {
        assert!(file_name("2026-12-10-abc").is_ok());
        for bad in ["", "..", "a/b", "a\\b", "a.json"] {
            assert!(file_name(bad).is_err(), "{bad}");
        }
    }
}
