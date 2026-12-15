//! Perfiles de terminal: intérpretes que ya están en el equipo, más los que el usuario
//! defina en settings.json. La interfaz envía solo un identificador; la ruta se resuelve aquí.

use crate::files::Access;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use tauri::State;

const MAX_CUSTOM: usize = 20;
const MAX_ARGS: usize = 32;
const MAX_TEXT: usize = 2000;

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Profile {
    pub id: String,
    pub name: String,
    pub path: String,
    pub args: Vec<String>,
    /// `system`, `user` o `project`.
    pub source: &'static str,
    /// Falso solo en perfiles de proyecto de una carpeta sin confiar.
    pub trusted: bool,
}

#[derive(Deserialize)]
struct Custom {
    id: String,
    name: Option<String>,
    path: String,
    #[serde(default)]
    args: Vec<String>,
}

/// Lo que la detección necesita saber del equipo; separado para poder probarla.
pub(crate) struct Machine {
    pub path: Vec<PathBuf>,
    pub system_root: PathBuf,
    pub program_files: Vec<PathBuf>,
    pub local_app_data: Option<PathBuf>,
    pub has_wsl_distro: fn(&Path) -> bool,
}

impl Machine {
    pub fn current() -> Self {
        let var = |name: &str| std::env::var_os(name).map(PathBuf::from);
        Self {
            path: std::env::var_os("PATH")
                .map(|path| std::env::split_paths(&path).filter(|dir| dir.is_absolute()).collect())
                .unwrap_or_default(),
            system_root: var("SystemRoot").unwrap_or_else(|| "C:\\Windows".into()),
            program_files: ["ProgramFiles", "ProgramFiles(x86)"].iter().filter_map(|name| var(name)).collect(),
            local_app_data: var("LOCALAPPDATA"),
            has_wsl_distro,
        }
    }

    fn in_path(&self, exe: &str) -> Option<PathBuf> {
        self.path.iter().map(|dir| dir.join(exe)).find(|file| file.is_file())
    }

    fn git_bash(&self) -> Option<PathBuf> {
        // No sirve el `bash.exe` del PATH: el de System32 es WSL.
        let from_git = self
            .in_path("git.exe")
            .and_then(|git| git.parent().and_then(Path::parent).map(Path::to_path_buf))
            .into_iter();
        let standard = self
            .program_files
            .iter()
            .map(|dir| dir.join("Git"))
            .chain(self.local_app_data.iter().map(|dir| dir.join("Programs").join("Git")));
        from_git
            .chain(standard)
            .map(|root| root.join("bin").join("bash.exe"))
            .find(|exe| exe.is_file())
    }
}

/// `wsl.exe` existe aunque no haya nada instalado: se exige una distribución registrada.
fn has_wsl_distro(system32: &Path) -> bool {
    let mut command = std::process::Command::new(system32.join("reg.exe"));
    command.args(["query", r"HKCU\Software\Microsoft\Windows\CurrentVersion\Lxss", "/s", "/v", "DistributionName"]);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    command
        .output()
        .is_ok_and(|out| out.status.success() && String::from_utf8_lossy(&out.stdout).contains("DistributionName"))
}

pub(crate) fn detect(machine: &Machine) -> Vec<Profile> {
    let system32 = machine.system_root.join("System32");
    let system = |id: &str, name: &str, path: PathBuf, args: &[&str]| Profile {
        id: id.into(),
        name: name.into(),
        path: path.to_string_lossy().into_owned(),
        args: args.iter().map(|arg| arg.to_string()).collect(),
        source: "system",
        trusted: true,
    };
    let existing = |path: PathBuf| Some(path).filter(|file| file.is_file());
    let pwsh = machine.in_path("pwsh.exe").or_else(|| {
        machine
            .program_files
            .iter()
            .map(|dir| dir.join("PowerShell").join("7").join("pwsh.exe"))
            .find(|exe| exe.is_file())
    });
    let wsl = existing(system32.join("wsl.exe")).filter(|_| (machine.has_wsl_distro)(&system32));
    [
        pwsh.map(|path| system("pwsh", "PowerShell 7", path, &["-NoLogo"])),
        existing(system32.join("WindowsPowerShell").join("v1.0").join("powershell.exe"))
            .map(|path| system("powershell", "Windows PowerShell", path, &["-NoLogo"])),
        existing(system32.join("cmd.exe")).map(|path| system("cmd", "Command Prompt", path, &[])),
        machine.git_bash().map(|path| system("git-bash", "Git Bash", path, &["--login", "-i"])),
        wsl.map(|path| system("wsl", "WSL", path, &[])),
    ]
    .into_iter()
    .flatten()
    .collect()
}

/// Un perfil válido tiene un id sencillo y apunta a un `.exe` existente con ruta completa.
fn validate(custom: Custom, source: &'static str, trusted: bool) -> Option<Profile> {
    let id_ok = !custom.id.is_empty()
        && custom.id.len() <= 40
        && custom.id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
        && custom.id != "auto";
    let path = Path::new(&custom.path);
    // Las rutas de red podrían traer el ejecutable de otro equipo.
    let path_ok = path.is_absolute()
        && !custom.path.starts_with(r"\\")
        && !custom.path.starts_with("//")
        && path.extension().is_some_and(|ext| ext.eq_ignore_ascii_case("exe"))
        && path.is_file();
    let args_ok = custom.args.len() <= MAX_ARGS && custom.args.iter().all(|arg| arg.len() <= MAX_TEXT && !arg.contains('\0'));
    if !(id_ok && path_ok && args_ok) {
        return None;
    }
    let name = custom.name.map(|name| name.trim().chars().take(60).collect::<String>()).filter(|name| !name.is_empty());
    Some(Profile {
        name: name.unwrap_or_else(|| custom.id.clone()),
        id: custom.id,
        path: custom.path,
        args: custom.args,
        source,
        trusted,
    })
}

/// `terminal.profiles` de un settings.json. Lo que no sea válido se omite.
pub(crate) fn parse_custom(text: &str, source: &'static str, trusted: bool) -> Vec<Profile> {
    let value: serde_json::Value = serde_json::from_str(text.trim_start_matches('\u{feff}')).unwrap_or_default();
    value
        .get("terminal.profiles")
        .and_then(|list| list.as_array())
        .into_iter()
        .flatten()
        .take(MAX_CUSTOM)
        .filter_map(|item| serde_json::from_value::<Custom>(item.clone()).ok())
        .filter_map(|custom| validate(custom, source, trusted))
        .collect()
}

/// Sistema, después usuario y después proyecto: nadie puede suplantar un id anterior.
pub(crate) fn merge(lists: impl IntoIterator<Item = Vec<Profile>>) -> Vec<Profile> {
    let mut all: Vec<Profile> = Vec::new();
    for profile in lists.into_iter().flatten() {
        if !all.iter().any(|known| known.id.eq_ignore_ascii_case(&profile.id)) {
            all.push(profile);
        }
    }
    all
}

pub(crate) fn available(access: &Access, root: Option<&str>) -> Vec<Profile> {
    let read = |path: PathBuf| std::fs::read_to_string(path).unwrap_or_default();
    let user = parse_custom(&read(access.data_dir().join("settings.json")), "user", true);
    let project = root
        .and_then(|root| access.check(root).ok())
        .map(|dir| {
            let trusted = crate::lsp::is_trusted(access, &dir);
            parse_custom(&read(dir.join(".kuro").join("settings.json")), "project", trusted)
        })
        .unwrap_or_default();
    merge([detect(&Machine::current()), user, project])
}

/// `auto` (o vacío) es PowerShell 7 si está; si no, el de Windows.
pub(crate) fn resolve(list: &[Profile], choice: &str) -> Result<Profile, String> {
    let wanted: &[&str] = match choice {
        "" | "auto" => &["pwsh", "powershell"],
        _ => std::slice::from_ref(&choice),
    };
    let found = wanted
        .iter()
        .find_map(|id| list.iter().find(|profile| profile.id == *id))
        .ok_or_else(|| format!("No existe el perfil de terminal «{choice}»"))?;
    if !found.trusted {
        return Err("UNTRUSTED".into());
    }
    Ok(found.clone())
}

#[tauri::command]
pub async fn terminal_list_profiles(access: State<'_, Access>, root: Option<String>) -> Result<Vec<Profile>, String> {
    Ok(available(&access, root.as_deref()))
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Temp(PathBuf);
    impl Temp {
        fn new(name: &str) -> Self {
            let dir = std::env::temp_dir().join(format!("kuro-profiles-{}-{name}", std::process::id()));
            std::fs::create_dir_all(&dir).unwrap();
            Self(dir)
        }
        fn file(&self, relative: &str) -> PathBuf {
            let path = self.0.join(relative);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(&path, b"x").unwrap();
            path
        }
    }
    impl Drop for Temp {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn machine(root: &Path, distro: fn(&Path) -> bool) -> Machine {
        Machine {
            path: vec![root.join("tools"), root.join("Git").join("cmd")],
            system_root: root.join("Windows"),
            program_files: vec![root.join("Program Files")],
            local_app_data: None,
            has_wsl_distro: distro,
        }
    }

    fn ids(list: &[Profile]) -> Vec<&str> {
        list.iter().map(|profile| profile.id.as_str()).collect()
    }

    #[test]
    fn only_installed_shells_are_listed() {
        let temp = Temp::new("detect");
        assert!(detect(&machine(&temp.0, |_| true)).is_empty());

        temp.file("Windows/System32/cmd.exe");
        temp.file("Windows/System32/wsl.exe");
        temp.file("Git/cmd/git.exe");
        temp.file("Git/bin/bash.exe");
        assert_eq!(ids(&detect(&machine(&temp.0, |_| false))), ["cmd", "git-bash"]);

        temp.file("Program Files/PowerShell/7/pwsh.exe");
        temp.file("Windows/System32/WindowsPowerShell/v1.0/powershell.exe");
        assert_eq!(ids(&detect(&machine(&temp.0, |_| true))), ["pwsh", "powershell", "cmd", "git-bash", "wsl"]);
    }

    #[test]
    fn custom_profiles_are_validated() {
        let temp = Temp::new("custom");
        let exe = temp.file("tools/sh.exe").to_string_lossy().replace('\\', "/");
        let script = temp.file("tools/run.bat").to_string_lossy().replace('\\', "/");
        let json = format!(
            r#"{{"terminal.profiles":[
                {{"id":"ok","path":"{exe}","args":["-i"]}},
                {{"id":"bad id","path":"{exe}"}},
                {{"id":"auto","path":"{exe}"}},
                {{"id":"relative","path":"sh.exe"}},
                {{"id":"missing","path":"{exe}.no.exe"}},
                {{"id":"script","path":"{script}"}},
                {{"id":"unc","path":"//server/share/sh.exe"}},
                {{"id":"args","path":"{exe}","args":[1]}}
            ]}}"#
        );
        let list = parse_custom(&json, "user", true);
        assert_eq!(ids(&list), ["ok"]);
        assert_eq!(list[0].name, "ok");
        assert!(parse_custom("{not json", "user", true).is_empty());
    }

    fn profile(id: &str, source: &'static str, trusted: bool) -> Profile {
        Profile { id: id.into(), name: id.into(), path: format!("C:\\{id}.exe"), args: vec![], source, trusted }
    }

    #[test]
    fn a_project_cannot_replace_an_existing_profile() {
        let merged = merge([
            vec![profile("cmd", "system", true)],
            vec![profile("mine", "user", true)],
            vec![profile("CMD", "project", true), profile("mine", "project", true), profile("repo", "project", false)],
        ]);
        assert_eq!(ids(&merged), ["cmd", "mine", "repo"]);
        assert!(merged.iter().take(2).all(|p| p.source != "project"));
    }

    #[test]
    fn auto_prefers_pwsh_and_untrusted_profiles_do_not_run() {
        let list = vec![profile("powershell", "system", true), profile("pwsh", "system", true), profile("repo", "project", false)];
        assert_eq!(resolve(&list, "auto").unwrap().id, "pwsh");
        assert_eq!(resolve(&list[..1], "").unwrap().id, "powershell");
        assert_eq!(resolve(&list, "repo").unwrap_err(), "UNTRUSTED");
        assert!(resolve(&list, "zsh").is_err());
    }
}
