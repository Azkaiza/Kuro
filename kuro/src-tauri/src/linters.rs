//! ESLint, Prettier y Ruff ya instalados. El texto entra por `stdin` y sale por `stdout`:
//! ningún subproceso escribe archivos. Sus configuraciones pueden ser código
//! (`eslint.config.js`, `.prettierrc.js`, plugins), así que en una carpeta sin confiar no se
//! ejecuta nada, ni siquiera las versiones globales.

use crate::files::Access;
use serde::Serialize;
use serde_json::Value;
use std::collections::HashMap;
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::Duration;
use tauri::State;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::process::Command;
use tokio::sync::oneshot;

const TIMEOUT: Duration = Duration::from_secs(5);
const MAX_INPUT: usize = 5 * 1024 * 1024;
const MAX_OUTPUT: u64 = 20 * 1024 * 1024;
const MAX_DIAGNOSTICS: usize = 500;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(crate) enum Tool {
    Eslint,
    Prettier,
    Ruff,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug, Hash)]
pub(crate) enum Operation {
    Lint,
    Format,
}

impl Tool {
    const ALL: [Tool; 3] = [Tool::Eslint, Tool::Prettier, Tool::Ruff];

    fn name(self) -> &'static str {
        match self {
            Tool::Eslint => "eslint",
            Tool::Prettier => "prettier",
            Tool::Ruff => "ruff",
        }
    }

    /// Instalación manual: Kuro nunca la ejecuta.
    fn install(self) -> &'static [&'static str] {
        match self {
            Tool::Eslint | Tool::Prettier => &["npm i -D eslint prettier"],
            Tool::Ruff => &["pipx install ruff", "winget install astral-sh.ruff"],
        }
    }

    fn for_file(path: &Path, operation: Operation) -> Option<Tool> {
        let extension = path.extension()?.to_str()?.to_ascii_lowercase();
        match (extension.as_str(), operation) {
            ("py" | "pyi", _) => Some(Tool::Ruff),
            ("js" | "jsx" | "mjs" | "cjs" | "ts" | "tsx" | "mts" | "cts", Operation::Lint) => Some(Tool::Eslint),
            (
                "js" | "jsx" | "mjs" | "cjs" | "ts" | "tsx" | "mts" | "cts" | "json" | "jsonc" | "css" | "scss" | "less" | "html" | "htm"
                | "md" | "markdown" | "yaml" | "yml" | "vue",
                Operation::Format,
            ) => Some(Tool::Prettier),
            _ => None,
        }
    }

    /// Ejecutables del propio proyecto, en orden de preferencia.
    fn local(self) -> &'static [&'static str] {
        match self {
            Tool::Eslint => &["node_modules/.bin/eslint.cmd"],
            Tool::Prettier => &["node_modules/.bin/prettier.cmd"],
            Tool::Ruff => &[".venv/Scripts/ruff.exe", "venv/Scripts/ruff.exe"],
        }
    }
}

/// Primero el proyecto y después el PATH. Quien llama ya ha comprobado la confianza.
pub(crate) fn locate(tool: Tool, root: &Path, global: impl Fn(&str) -> Option<PathBuf>) -> Option<(PathBuf, &'static str)> {
    tool.local()
        .iter()
        .map(|relative| relative.split('/').fold(root.to_path_buf(), |path, part| path.join(part)))
        .find(|file| file.is_file())
        .map(|file| (file, "project"))
        .or_else(|| global(tool.name()).map(|file| (file, "path")))
}

pub(crate) fn arguments(tool: Tool, operation: Operation, file: &Path) -> Vec<OsString> {
    let options: &[&str] = match (tool, operation) {
        (Tool::Eslint, _) => &["--format", "json", "--stdin", "--stdin-filename"],
        (Tool::Prettier, _) => &["--stdin-filepath"],
        // `--no-fix`: con `fix = true` en la configuración, la salida sería código.
        (Tool::Ruff, Operation::Lint) => &["check", "--output-format", "json", "--no-fix", "--no-cache", "--force-exclude", "--stdin-filename"],
        (Tool::Ruff, Operation::Format) => &["format", "--no-cache", "--force-exclude", "--stdin-filename"],
    };
    let mut args: Vec<OsString> = options.iter().map(OsString::from).collect();
    args.push(file.into());
    if tool == Tool::Ruff {
        args.push("-".into());
    }
    args
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Diagnostic {
    /// Líneas y columnas empiezan en 1, tal como las da la herramienta.
    line: u64,
    column: u64,
    end_line: u64,
    end_column: u64,
    /// 1 error, 2 aviso (como en LSP).
    severity: u8,
    code: String,
    message: String,
}

pub(crate) fn parse_eslint(output: &str) -> Result<Vec<Diagnostic>, String> {
    let files: Vec<Value> = serde_json::from_str(output).map_err(|error| format!("Salida de ESLint no válida: {error}"))?;
    Ok(files
        .iter()
        .flat_map(|file| file["messages"].as_array().into_iter().flatten())
        // El aviso de «archivo ignorado» no habla del código.
        .filter(|item| !item["message"].as_str().is_some_and(|text| text.starts_with("File ignored")))
        .take(MAX_DIAGNOSTICS)
        .map(|item| {
            let line = item["line"].as_u64().unwrap_or(1).max(1);
            let column = item["column"].as_u64().unwrap_or(1).max(1);
            Diagnostic {
                line,
                column,
                end_line: item["endLine"].as_u64().unwrap_or(line),
                end_column: item["endColumn"].as_u64().unwrap_or(column),
                severity: if item["severity"].as_u64() == Some(2) || item["fatal"].as_bool() == Some(true) { 1 } else { 2 },
                code: item["ruleId"].as_str().unwrap_or_default().into(),
                message: item["message"].as_str().unwrap_or_default().into(),
            }
        })
        .collect())
}

pub(crate) fn parse_ruff(output: &str) -> Result<Vec<Diagnostic>, String> {
    let items: Vec<Value> = serde_json::from_str(output).map_err(|error| format!("Salida de Ruff no válida: {error}"))?;
    Ok(items
        .iter()
        .take(MAX_DIAGNOSTICS)
        .map(|item| {
            let at = |key: &str, field: &str| item[key][field].as_u64().unwrap_or(1).max(1);
            let code = item["code"].as_str().unwrap_or_default();
            // Ruff no da gravedad: solo un error de sintaxis impide ejecutar.
            let syntax = code.is_empty() || code == "E999" || code == "invalid-syntax";
            Diagnostic {
                line: at("location", "row"),
                column: at("location", "column"),
                end_line: at("end_location", "row"),
                end_column: at("end_location", "column"),
                severity: if syntax { 1 } else { 2 },
                code: code.into(),
                message: item["message"].as_str().unwrap_or_default().into(),
            }
        })
        .collect())
}

struct Output {
    code: Option<i32>,
    stdout: Vec<u8>,
    stderr: String,
}

#[derive(Debug)]
enum Failure {
    Cancelled,
    Timeout,
    Io(String),
}

/// Lanza el proceso, le da el texto y recoge la salida. Al soltar el Job (fin, plazo o
/// cancelación) muere todo su árbol: un `.cmd` de npm deja a `node` como nieto.
async fn execute(mut command: Command, input: Vec<u8>, timeout: Duration, cancel: oneshot::Receiver<()>) -> Result<Output, Failure> {
    let io = |error: std::io::Error| Failure::Io(error.to_string());
    command.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true);
    // cmd.exe buscaría `node` en la carpeta del proyecto antes que en el PATH.
    command.env("NoDefaultCurrentDirectoryInExePath", "1");
    #[cfg(windows)]
    command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    let mut child = command.spawn().map_err(io)?;
    #[cfg(windows)]
    let _job = child.raw_handle().map(crate::mcp::Job::holding_handle).transpose().map_err(io)?;

    let missing = || Failure::Io("El proceso no tiene tuberías".into());
    let mut stdin = child.stdin.take().ok_or_else(missing)?;
    let mut stdout = child.stdout.take().ok_or_else(missing)?.take(MAX_OUTPUT);
    let mut stderr = child.stderr.take().ok_or_else(missing)?.take(64 * 1024);
    let (mut out, mut err) = (Vec::new(), Vec::new());
    let work = async {
        // A la vez que se lee: con archivos grandes, escribir primero se bloquearía.
        let feed = async move {
            let _ = stdin.write_all(&input).await;
            let _ = stdin.shutdown().await;
        };
        let (_, a, b) = tokio::join!(feed, stdout.read_to_end(&mut out), stderr.read_to_end(&mut err));
        a.and(b)?;
        child.wait().await
    };
    let status = tokio::select! {
        status = tokio::time::timeout(timeout, work) => status.map_err(|_| Failure::Timeout)?.map_err(io)?,
        Ok(()) = cancel => return Err(Failure::Cancelled),
    };
    Ok(Output { code: status.code(), stdout: out, stderr: String::from_utf8_lossy(&err).into_owned() })
}

/// Ejecución en curso de cada operación y archivo.
#[derive(Default)]
pub struct Linters {
    next: AtomicU64,
    running: Mutex<HashMap<(Operation, String), (u64, oneshot::Sender<()>)>>,
}

impl Linters {
    /// Registra una ejecución y cancela la anterior del mismo archivo.
    fn begin(&self, key: (Operation, String)) -> (u64, oneshot::Receiver<()>) {
        let (sender, receiver) = oneshot::channel();
        let id = self.next.fetch_add(1, Ordering::Relaxed);
        if let Ok(mut running) = self.running.lock() {
            if let Some((_, previous)) = running.insert(key, (id, sender)) {
                let _ = previous.send(());
            }
        }
        (id, receiver)
    }

    fn finish(&self, key: &(Operation, String), id: u64) {
        if let Ok(mut running) = self.running.lock() {
            if running.get(key).is_some_and(|(current, _)| *current == id) {
                running.remove(key);
            }
        }
    }
}

#[derive(Serialize, Default, Debug)]
pub struct Report {
    /// `ok`, `untrusted`, `not-found`, `unsupported`, `cancelled` o `error`.
    status: &'static str,
    tool: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    root: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    install: Option<&'static [&'static str]>,
    #[serde(skip_serializing_if = "Option::is_none")]
    message: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    diagnostics: Option<Vec<Diagnostic>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    text: Option<String>,
}

fn report(status: &'static str, tool: Tool) -> Report {
    Report { status, tool: tool.name(), ..Report::default() }
}

/// El final de stderr basta para saber qué falla.
fn tail(text: &str) -> String {
    let lines: Vec<&str> = text.lines().map(str::trim).filter(|line| !line.is_empty()).collect();
    lines[lines.len().saturating_sub(4)..].join(" ").chars().take(400).collect()
}

fn interpret(tool: Tool, operation: Operation, output: Output) -> Report {
    // En las comprobaciones, 1 significa «hay problemas», no que la herramienta fallara.
    let allowed = if operation == Operation::Lint { 1 } else { 0 };
    let failed = |message: String| Report { message: Some(message), ..report("error", tool) };
    if !output.code.is_some_and(|code| (0..=allowed).contains(&code)) {
        return failed(match tail(&output.stderr) {
            detail if detail.is_empty() => format!("{} terminó con código {:?}", tool.name(), output.code),
            detail => detail,
        });
    }
    if operation == Operation::Format {
        return match String::from_utf8(output.stdout) {
            // El editor trabaja con `\n`; el final de línea lo decide el guardado.
            Ok(formatted) => Report { text: Some(formatted.replace("\r\n", "\n")), ..report("ok", tool) },
            Err(_) => failed("La salida no es UTF-8".into()),
        };
    }
    let text = String::from_utf8_lossy(&output.stdout);
    let parsed = if tool == Tool::Eslint { parse_eslint(&text) } else { parse_ruff(&text) };
    parsed.map_or_else(failed, |found| Report { diagnostics: Some(found), ..report("ok", tool) })
}

async fn run(access: &Access, linters: &Linters, operation: Operation, path: &str, content: String) -> Result<Report, String> {
    let file = access.check(path)?;
    let Some(tool) = Tool::for_file(&file, operation) else {
        return Ok(Report { status: "unsupported", ..Report::default() });
    };
    // Sin carpeta de proyecto no hay dónde apoyar la confianza.
    let Some(root) = access.root_of(&file) else {
        return Ok(report("unsupported", tool));
    };
    if !crate::lsp::is_trusted(access, &root) {
        return Ok(Report { root: Some(root.to_string_lossy().into_owned()), ..report("untrusted", tool) });
    }
    let Some((program, _)) = locate(tool, &root, crate::lsp::find_program) else {
        return Ok(Report { install: Some(tool.install()), ..report("not-found", tool) });
    };
    if content.len() > MAX_INPUT {
        return Ok(Report { message: Some("Archivo demasiado grande".into()), ..report("error", tool) });
    }
    let mut command = Command::new(program);
    command.args(arguments(tool, operation, &file)).current_dir(&root);
    let key = (operation, file.to_string_lossy().to_lowercase());
    let (id, cancel) = linters.begin(key.clone());
    let result = execute(command, content.into_bytes(), TIMEOUT, cancel).await;
    linters.finish(&key, id);
    Ok(match result {
        Ok(output) => interpret(tool, operation, output),
        Err(Failure::Cancelled) => report("cancelled", tool),
        Err(Failure::Timeout) => Report { message: Some(format!("{} tardó más de {} s", tool.name(), TIMEOUT.as_secs())), ..report("error", tool) },
        Err(Failure::Io(error)) => Report { message: Some(error), ..report("error", tool) },
    })
}

#[derive(Serialize)]
pub struct Detected {
    name: &'static str,
    /// `ready`, `untrusted` o `not-found`.
    status: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    path: Option<String>,
    /// `project` o `path`.
    #[serde(skip_serializing_if = "Option::is_none")]
    source: Option<&'static str>,
    install: &'static [&'static str],
}

#[tauri::command]
pub async fn linter_detect_all(access: State<'_, Access>, root: String) -> Result<Vec<Detected>, String> {
    let dir = access.check(&root)?;
    let trusted = crate::lsp::is_trusted(&access, &dir);
    Ok(Tool::ALL
        .into_iter()
        .map(|tool| {
            let found = trusted.then(|| locate(tool, &dir, crate::lsp::find_program)).flatten();
            Detected {
                name: tool.name(),
                status: match (trusted, &found) {
                    (false, _) => "untrusted",
                    (true, Some(_)) => "ready",
                    (true, None) => "not-found",
                },
                source: found.as_ref().map(|(_, source)| *source),
                path: found.map(|(path, _)| path.to_string_lossy().into_owned()),
                install: tool.install(),
            }
        })
        .collect())
}

#[tauri::command]
pub async fn linter_run(access: State<'_, Access>, linters: State<'_, Linters>, path: String, content: String) -> Result<Report, String> {
    run(&access, &linters, Operation::Lint, &path, content).await
}

#[tauri::command]
pub async fn formatter_run(access: State<'_, Access>, linters: State<'_, Linters>, path: String, content: String) -> Result<Report, String> {
    run(&access, &linters, Operation::Format, &path, content).await
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Temp(PathBuf);
    impl Temp {
        fn new(name: &str) -> Self {
            let dir = std::env::temp_dir().join(format!("kuro-linters-{}-{name}", std::process::id()));
            std::fs::create_dir_all(&dir).unwrap();
            Self(dunce::canonicalize(dir).unwrap())
        }
        fn file(&self, relative: &str, text: &str) -> PathBuf {
            let path = relative.split('/').fold(self.0.clone(), |path, part| path.join(part));
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(&path, text).unwrap();
            path
        }
    }
    impl Drop for Temp {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn project_binaries_come_before_the_path() {
        let temp = Temp::new("locate");
        let global = |name: &str| Some(PathBuf::from(format!(r"C:\global\{name}.exe")));
        assert_eq!(locate(Tool::Eslint, &temp.0, global).unwrap().1, "path");
        assert!(locate(Tool::Ruff, &temp.0, |_| None).is_none());

        temp.file("node_modules/.bin/eslint.cmd", "");
        let venv = temp.file("venv/Scripts/ruff.exe", "");
        assert_eq!(locate(Tool::Eslint, &temp.0, global).unwrap().1, "project");
        assert_eq!(locate(Tool::Ruff, &temp.0, global).unwrap().0, venv);
        let dot_venv = temp.file(".venv/Scripts/ruff.exe", "");
        assert_eq!(locate(Tool::Ruff, &temp.0, global).unwrap().0, dot_venv);
    }

    #[test]
    fn each_extension_has_its_tool() {
        let tool = |file: &str, operation| Tool::for_file(Path::new(file), operation);
        assert_eq!(tool("a.TSX", Operation::Lint), Some(Tool::Eslint));
        assert_eq!(tool("a.ts", Operation::Format), Some(Tool::Prettier));
        assert_eq!(tool("a.css", Operation::Format), Some(Tool::Prettier));
        assert_eq!(tool("a.css", Operation::Lint), None);
        assert_eq!(tool("a.py", Operation::Format), Some(Tool::Ruff));
        assert_eq!(tool("a.rs", Operation::Format), None);
    }

    #[test]
    fn missing_tools_suggest_the_manual_command() {
        assert_eq!(Tool::Eslint.install(), ["npm i -D eslint prettier"]);
        assert_eq!(Tool::Prettier.install(), ["npm i -D eslint prettier"]);
        assert_eq!(Tool::Ruff.install(), ["pipx install ruff", "winget install astral-sh.ruff"]);
    }

    #[test]
    fn eslint_json_is_read() {
        let json = r#"[{"filePath":"a.js","messages":[
            {"ruleId":"no-unused-vars","severity":2,"message":"x is unused","line":2,"column":7,"endLine":2,"endColumn":8},
            {"ruleId":"semi","severity":1,"message":"Missing semicolon","line":3,"column":4},
            {"ruleId":null,"fatal":true,"severity":2,"message":"Parsing error","line":1,"column":1},
            {"ruleId":null,"severity":1,"message":"File ignored because of a matching ignore pattern."}
        ]}]"#;
        let found = parse_eslint(json).unwrap();
        assert_eq!(found.len(), 3);
        assert_eq!((found[0].severity, found[0].code.as_str(), found[0].end_column), (1, "no-unused-vars", 8));
        assert_eq!((found[1].severity, found[1].end_line, found[1].end_column), (2, 3, 4));
        assert_eq!((found[2].severity, found[2].code.as_str()), (1, ""));
        assert!(parse_eslint("Oops!").is_err());
    }

    #[test]
    fn ruff_json_is_read() {
        let json = r#"[
            {"code":"F401","message":"`os` imported but unused","location":{"row":1,"column":8},"end_location":{"row":1,"column":10}},
            {"code":"invalid-syntax","message":"Expected an expression","location":{"row":3,"column":1},"end_location":{"row":4,"column":1}}
        ]"#;
        let found = parse_ruff(json).unwrap();
        assert_eq!((found[0].line, found[0].column, found[0].end_column, found[0].severity), (1, 8, 10, 2));
        assert_eq!((found[1].severity, found[1].end_line), (1, 4));
        assert!(parse_ruff("{}").is_err());
    }

    fn cmd(script: &str) -> Command {
        let mut command = Command::new("cmd.exe");
        command.args(["/d", "/c", script]);
        command
    }

    #[tokio::test]
    async fn text_goes_in_through_stdin_and_comes_back() {
        let (_keep, cancel) = oneshot::channel();
        let output = execute(cmd("more"), b"hola\n".to_vec(), TIMEOUT, cancel).await.unwrap();
        assert_eq!(output.code, Some(0));
        assert!(String::from_utf8_lossy(&output.stdout).starts_with("hola"));
    }

    #[tokio::test]
    async fn a_hung_tool_is_stopped_with_its_grandchildren() {
        let started = std::time::Instant::now();
        let (_keep, cancel) = oneshot::channel();
        // `ping` es nieto y hereda las tuberías: sin el Job, la lectura esperaría 20 s.
        let result = execute(cmd("ping -n 20 127.0.0.1"), Vec::new(), Duration::from_millis(500), cancel).await;
        assert!(matches!(result, Err(Failure::Timeout)));
        assert!(started.elapsed() < Duration::from_secs(10));
    }

    #[tokio::test]
    async fn a_newer_run_of_the_same_file_cancels_the_previous_one() {
        let linters = Linters::default();
        let key = (Operation::Lint, "a.js".to_string());
        let (first, cancel) = linters.begin(key.clone());
        let running = execute(cmd("ping -n 20 127.0.0.1"), Vec::new(), TIMEOUT, cancel);
        let (second, _cancel) = linters.begin(key.clone());
        assert!(matches!(running.await, Err(Failure::Cancelled)));
        // La ejecución vieja no borra el registro de la nueva.
        linters.finish(&key, first);
        assert_eq!(linters.running.lock().unwrap().len(), 1);
        linters.finish(&key, second);
        assert!(linters.running.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn untrusted_folders_never_run_project_binaries() {
        let temp = Temp::new("trust");
        let data = temp.file("data/keep", "").parent().unwrap().to_path_buf();
        let project = temp.0.join("project");
        let marker = temp.0.join("ran.txt");
        temp.file("project/node_modules/.bin/eslint.cmd", &format!("@echo x>\"{}\"\r\n@echo []\r\n", marker.display()));
        let file = temp.file("project/a.js", "let x = 1;\n");
        let access = Access::new(data.clone());
        access.allow(&project, true).unwrap();
        let linters = Linters::default();
        let path = file.to_string_lossy().into_owned();

        let blocked = run(&access, &linters, Operation::Lint, &path, "x".into()).await.unwrap();
        assert_eq!(blocked.status, "untrusted");
        assert!(!marker.exists(), "no debe ejecutarse nada");

        let trusted = serde_json::to_string(&[project.to_string_lossy()]).unwrap();
        std::fs::write(data.join("trusted-lsp.json"), trusted).unwrap();
        let ran = run(&access, &linters, Operation::Lint, &path, "x".into()).await.unwrap();
        assert_eq!(ran.status, "ok", "{:?}", ran.message);
        assert!(marker.exists());
    }
}
