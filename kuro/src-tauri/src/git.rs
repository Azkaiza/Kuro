//! Git a través del `git` instalado. Nada se ejecuta en un repositorio cuya
//! configuración local pueda lanzar programas hasta que el usuario confíe en él.

use crate::files::{atomic_write, Access};
use serde::Serialize;
use std::io::Write;
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use tauri::State;

const CREATE_NO_WINDOW: u32 = 0x0800_0000;
const MAX_OUTPUT: usize = 2 * 1024 * 1024;

/// Claves de `.git/config` con las que un repositorio ajeno puede ejecutar código.
const RISKY_KEYS: [&str; 12] = [
    "fsmonitor",
    "hookspath",
    "sshcommand",
    "askpass",
    "pager",
    "editor",
    "[filter",
    "[include",
    "[diff ",
    "[credential",
    "[gpg",
    // `protocol.ext.allow` permite remotos `ext::` que ejecutan comandos.
    "[protocol",
];

type Result<T> = std::result::Result<T, String>;

fn text_error(error: impl std::fmt::Display) -> String {
    error.to_string()
}

fn run_raw(dir: &Path, args: &[&str], input: Option<&str>) -> Result<(bool, Vec<u8>, String)> {
    let mut child = Command::new("git")
        .current_dir(dir)
        .args(["-c", "core.fsmonitor=false", "-c", "core.quotepath=false"])
        .args(args)
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_OPTIONAL_LOCKS", "0")
        .stdin(if input.is_some() { Stdio::piped() } else { Stdio::null() })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .creation_flags(CREATE_NO_WINDOW)
        .spawn()
        .map_err(|error| format!("No se pudo ejecutar git: {error}"))?;
    if let (Some(text), Some(mut stdin)) = (input, child.stdin.take()) {
        stdin.write_all(text.as_bytes()).map_err(text_error)?;
    }
    let output = child.wait_with_output().map_err(text_error)?;
    let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
    Ok((output.status.success(), output.stdout, stderr))
}

fn run(dir: &Path, args: &[&str], input: Option<&str>) -> Result<String> {
    let (ok, mut stdout, stderr) = run_raw(dir, args, input)?;
    stdout.truncate(MAX_OUTPUT);
    let text = String::from_utf8_lossy(&stdout).into_owned();
    if ok {
        // push/pull informan por stderr aunque salgan bien.
        Ok(if text.trim().is_empty() { stderr } else { text })
    } else if stderr.is_empty() {
        Err(text.trim().to_string())
    } else {
        Err(stderr)
    }
}

/// Carpeta `.git` del repositorio que contiene `dir`, sin ejecutar git.
fn git_dir(dir: &Path) -> Option<PathBuf> {
    dir.ancestors().find_map(|folder| {
        let dot_git = folder.join(".git");
        if dot_git.is_dir() {
            return Some(dot_git);
        }
        // Worktrees y submódulos: `.git` es un archivo con la ruta real.
        let pointer = std::fs::read_to_string(&dot_git).ok()?;
        let target = pointer.trim().strip_prefix("gitdir:")?.trim();
        Some(folder.join(target))
    })
}

fn config_is_risky(git_dir: &Path) -> bool {
    let common = std::fs::read_to_string(git_dir.join("commondir"))
        .map(|relative| git_dir.join(relative.trim()))
        .unwrap_or_else(|_| git_dir.to_path_buf());
    let risky_cfg = [common.join("config"), git_dir.join("config.worktree")]
        .iter()
        .filter_map(|path| std::fs::read_to_string(path).ok())
        .any(|text| {
            let lower = text.to_lowercase();
            RISKY_KEYS.iter().any(|key| lower.contains(key))
        });
    if risky_cfg {
        return true;
    }
    let has_active_hooks = std::fs::read_dir(common.join("hooks"))
        .ok()
        .into_iter()
        .flatten()
        .filter_map(|e| e.ok())
        .any(|e| {
            let is_file = e.path().is_file();
            let name = e.file_name().to_string_lossy().into_owned();
            is_file && !name.ends_with(".sample")
        });
    has_active_hooks
}

fn trusted_list(access: &Access) -> Vec<String> {
    std::fs::read_to_string(access.data_dir().join("trusted.json"))
        .ok()
        .and_then(|json| serde_json::from_str(&json).ok())
        .unwrap_or_default()
}

/// Carpeta en la que el usuario ya dijo que confía.
pub(crate) fn is_trusted(access: &Access, dir: &Path) -> bool {
    trusted_list(access).contains(&dir.to_string_lossy().into_owned())
}

fn needs_trust(access: &Access, dir: &Path) -> bool {
    let Some(git) = git_dir(dir) else { return false };
    config_is_risky(&git) && !is_trusted(access, dir)
}

/// Ruta autorizada y repositorio de confianza.
fn repo(access: &Access, root: &str) -> Result<PathBuf> {
    let dir = access.check(root)?;
    if needs_trust(access, &dir) {
        return Err("UNTRUSTED".into());
    }
    Ok(dir)
}

#[tauri::command]
pub fn git_trust(access: State<'_, Access>, root: String) -> Result<()> {
    let dir = access.check(&root)?;
    let mut list = trusted_list(&access);
    list.push(dir.to_string_lossy().into_owned());
    let json = serde_json::to_string(&list).map_err(text_error)?;
    atomic_write(&access.data_dir().join("trusted.json"), json.as_bytes())
}

#[derive(Serialize)]
pub struct Change {
    /// Relativa a la raíz del repositorio, con `/`.
    path: String,
    orig: Option<String>,
    staged: String,
    unstaged: String,
    conflict: bool,
}

#[derive(Serialize, Default)]
pub struct Status {
    repo: bool,
    untrusted: bool,
    top: String,
    branch: String,
    upstream: Option<String>,
    ahead: u32,
    behind: u32,
    changes: Vec<Change>,
}

fn parse_status(output: &str, status: &mut Status) {
    let mut records = output.split('\0');
    while let Some(record) = records.next() {
        if let Some(head) = record.strip_prefix("# branch.head ") {
            status.branch = head.to_string();
        } else if let Some(upstream) = record.strip_prefix("# branch.upstream ") {
            status.upstream = Some(upstream.to_string());
        } else if let Some(counts) = record.strip_prefix("# branch.ab ") {
            let mut parts = counts.split(' ');
            status.ahead = parts.next().and_then(|p| p[1..].parse().ok()).unwrap_or(0);
            status.behind = parts.next().and_then(|p| p[1..].parse().ok()).unwrap_or(0);
        } else if let Some(path) = record.strip_prefix("? ") {
            status.changes.push(Change {
                path: path.to_string(),
                orig: None,
                staged: String::new(),
                unstaged: "U".into(),
                conflict: false,
            });
        } else {
            // 1 = cambio normal, 2 = renombrado, u = conflicto.
            let fields = match record.chars().next() {
                Some('1') => 9,
                Some('2') => 10,
                Some('u') => 11,
                _ => continue,
            };
            let parts: Vec<&str> = record.splitn(fields, ' ').collect();
            if parts.len() < fields {
                continue;
            }
            let mut codes = parts[1].chars();
            let letter = |c: Option<char>| match c {
                Some('.') | None => String::new(),
                Some(other) => other.to_string(),
            };
            let staged = letter(codes.next());
            let unstaged = letter(codes.next());
            let orig = (fields == 10).then(|| records.next().unwrap_or("").to_string());
            status.changes.push(Change {
                path: parts[fields - 1].to_string(),
                orig,
                staged,
                unstaged,
                conflict: fields == 11,
            });
        }
    }
}

#[tauri::command]
pub async fn git_status(access: State<'_, Access>, root: String) -> Result<Status> {
    let dir = access.check(&root)?;
    let mut status = Status::default();
    if git_dir(&dir).is_none() {
        return Ok(status);
    }
    status.repo = true;
    if needs_trust(&access, &dir) {
        status.untrusted = true;
        return Ok(status);
    }
    status.top = run(&dir, &["rev-parse", "--show-toplevel"], None)?
        .trim()
        .replace('/', "\\");
    let output = run(
        &dir,
        &["status", "--porcelain=v2", "--branch", "-z", "--untracked-files=all"],
        None,
    )?;
    parse_status(&output, &mut status);
    Ok(status)
}

fn checked_paths(paths: &[String]) -> Result<Vec<&str>> {
    if paths.is_empty() || paths.iter().any(|p| p.contains("..") || Path::new(p).is_absolute()) {
        return Err("Rutas no válidas".into());
    }
    Ok(paths.iter().map(String::as_str).collect())
}

/// Las rutas de `status` son relativas a la raíz del repositorio.
fn top_of(dir: &Path) -> Result<PathBuf> {
    Ok(PathBuf::from(run(dir, &["rev-parse", "--show-toplevel"], None)?.trim()))
}

fn run_on_paths(dir: &Path, command: &[&str], paths: &[String]) -> Result<String> {
    let mut args = vec!["--literal-pathspecs"];
    args.extend_from_slice(command);
    args.push("--");
    args.extend(checked_paths(paths)?);
    run(&top_of(dir)?, &args, None)
}

#[tauri::command]
pub async fn git_stage(access: State<'_, Access>, root: String, paths: Vec<String>) -> Result<()> {
    run_on_paths(&repo(&access, &root)?, &["add", "-A"], &paths).map(|_| ())
}

#[tauri::command]
pub async fn git_unstage(access: State<'_, Access>, root: String, paths: Vec<String>) -> Result<()> {
    let dir = repo(&access, &root)?;
    // Sin ningún commit todavía no existe HEAD desde el que restaurar.
    let has_head = run_raw(&dir, &["rev-parse", "--verify", "-q", "HEAD"], None)?.0;
    let command: &[&str] = if has_head {
        &["restore", "--staged"]
    } else {
        &["rm", "--cached", "-r", "-q"]
    };
    run_on_paths(&dir, command, &paths).map(|_| ())
}

/// Descartar es recuperable: la versión actual va antes a la papelera.
#[tauri::command]
pub async fn git_discard(
    access: State<'_, Access>,
    root: String,
    path: String,
    untracked: bool,
) -> Result<()> {
    let dir = repo(&access, &root)?;
    let paths = [path];
    checked_paths(&paths)?;
    let file = top_of(&dir)?.join(paths[0].replace('/', "\\"));
    if file.is_file() {
        trash::delete(&file).map_err(text_error)?;
    }
    if untracked {
        return Ok(());
    }
    run_on_paths(&dir, &["restore", "--worktree"], &paths).map(|_| ())
}

#[tauri::command]
pub async fn git_diff(
    access: State<'_, Access>,
    root: String,
    path: String,
    orig: Option<String>,
    staged: bool,
) -> Result<String> {
    let dir = repo(&access, &root)?;
    let mut command = vec!["diff", "--no-ext-diff", "--no-textconv"];
    if staged {
        command.push("--cached");
    }
    let mut paths = vec![path];
    paths.extend(orig);
    run_on_paths(&dir, &command, &paths)
}

#[derive(Serialize)]
pub struct Versions {
    before: String,
    after: String,
}

const MAX_SIDE: usize = 2 * 1024 * 1024;

fn as_text(bytes: Vec<u8>) -> Result<String> {
    if bytes.len() > MAX_SIDE || bytes.iter().take(8192).any(|byte| *byte == 0) {
        return Err("BINARY".into());
    }
    Ok(String::from_utf8_lossy(&bytes).replace("\r\n", "\n"))
}

/// Los dos lados de un cambio para verlo en paralelo: HEAD → índice, o índice → disco.
#[tauri::command]
pub async fn git_file_versions(
    access: State<'_, Access>,
    root: String,
    path: String,
    orig: Option<String>,
    staged: bool,
) -> Result<Versions> {
    let dir = repo(&access, &root)?;
    let top = PathBuf::from(run(&dir, &["rev-parse", "--show-toplevel"], None)?.trim());
    // `cat-file` da el contenido tal cual, sin filtros ni conversores del repositorio.
    let blob = |spec: String| -> Result<String> {
        let (ok, bytes, _) = run_raw(&dir, &["cat-file", "blob", &spec], None)?;
        as_text(if ok { bytes } else { Vec::new() })
    };
    if staged {
        return Ok(Versions {
            before: blob(format!("HEAD:{}", orig.as_deref().unwrap_or(&path)))?,
            after: blob(format!(":{path}"))?,
        });
    }
    let file = top.join(&path);
    let after = match dunce::canonicalize(&file) {
        Ok(real) if real.starts_with(dunce::canonicalize(&top).map_err(text_error)?) => {
            as_text(std::fs::read(real).map_err(text_error)?)?
        }
        Ok(_) => return Err("El archivo apunta fuera del repositorio".into()),
        Err(_) => String::new(),
    };
    Ok(Versions { before: blob(format!(":{path}"))?, after })
}

#[tauri::command]
pub async fn git_commit(access: State<'_, Access>, root: String, message: String) -> Result<String> {
    if message.trim().is_empty() {
        return Err("Escribe un mensaje de commit".into());
    }
    run(&repo(&access, &root)?, &["commit", "-F", "-"], Some(&message))
}

#[tauri::command]
pub async fn git_branches(access: State<'_, Access>, root: String) -> Result<Vec<String>> {
    let output = run(
        &repo(&access, &root)?,
        &["branch", "--format=%(refname:short)"],
        None,
    )?;
    Ok(output.lines().map(str::to_string).collect())
}

#[tauri::command]
pub async fn git_switch(
    access: State<'_, Access>,
    root: String,
    name: String,
    create: bool,
) -> Result<String> {
    if name.is_empty() || name.starts_with('-') {
        return Err("Nombre de rama no válido".into());
    }
    let mut args = vec!["switch"];
    if create {
        args.push("-c");
    }
    args.push(&name);
    run(&repo(&access, &root)?, &args, None)
}

#[tauri::command]
pub async fn git_log(access: State<'_, Access>, root: String) -> Result<String> {
    let dir = repo(&access, &root)?;
    if !run_raw(&dir, &["rev-parse", "--verify", "-q", "HEAD"], None)?.0 {
        return Ok(String::new());
    }
    run(
        &dir,
        &["log", "-n", "30", "--date=short", "--pretty=format:%h%x09%ad%x09%an%x09%s"],
        None,
    )
}

/// Solo `pull --ff-only` y `push`: nada que reescriba historia.
#[tauri::command]
pub async fn git_sync(access: State<'_, Access>, root: String, push: bool) -> Result<String> {
    let dir = repo(&access, &root)?;
    let args: &[&str] = if push { &["push"] } else { &["pull", "--ff-only"] };
    let owned: Vec<&str> = args.to_vec();
    tauri::async_runtime::spawn_blocking(move || run(&dir, &owned, None))
        .await
        .map_err(text_error)?
}

#[tauri::command]
pub async fn git_blame(access: State<'_, Access>, root: String, path: String) -> Result<String> {
    let dir = repo(&access, &root)?;
    let file = access.check(&path)?;
    let file = file.to_string_lossy();
    run(&dir, &["blame", "--date=short", "--no-textconv", "--", &file], None)
}

#[tauri::command]
pub async fn git_stash(access: State<'_, Access>, root: String, action: String) -> Result<String> {
    let args: &[&str] = match action.as_str() {
        "push" => &["stash", "push", "--include-untracked"],
        "pop" => &["stash", "pop"],
        "list" => &["stash", "list"],
        _ => return Err("Acción de stash desconocida".into()),
    };
    run(&repo(&access, &root)?, args, None)
}

/// Aplica un solo bloque de diferencias al índice; no toca los archivos.
#[tauri::command]
pub async fn git_apply_hunk(access: State<'_, Access>, root: String, patch: String, reverse: bool) -> Result<()> {
    let dir = top_of(&repo(&access, &root)?)?;
    let mut args = vec!["apply", "--cached", "--whitespace=nowarn"];
    if reverse {
        args.push("--reverse");
    }
    args.push("-");
    run(&dir, &args, Some(&patch)).map(|_| ())
}

#[tauri::command]
pub async fn git_init(access: State<'_, Access>, root: String) -> Result<String> {
    run(&access.check(&root)?, &["init"], None)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn protocol_section_is_risky() {
        let dir = std::env::temp_dir().join(format!("kuro_git_test_{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("config"), "[core]\n\tbare = false\n").unwrap();
        assert!(!config_is_risky(&dir));
        std::fs::write(dir.join("config"), "[protocol \"ext\"]\n\tallow = always\n").unwrap();
        assert!(config_is_risky(&dir));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
