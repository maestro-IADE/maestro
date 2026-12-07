//! 터미널 탭 (docs/features/ui/terminal-tab.md): the user's own shell in a project's or an agent's folder, a tab of
//! that project's group. It runs like a setup terminal: a PTY in the agents map under `term:<id>`, so the pty_*
//! commands and the CLI view's XTerm work on it unchanged. No agent environment (`MAESTRO_*`) is given to it.

use std::collections::HashMap;
#[cfg(windows)]
use std::path::PathBuf;

/// What an agent's process is given to reach Maestro (agent.rs `maestro_env`): never a terminal's.
pub const AGENT_ENV: [&str; 4] = ["MAESTRO_URL", "MAESTRO_TOKEN", "MAESTRO_WORKTREE", "MAESTRO_AGENT"];

/// `path` without the agents' `maestro` command folder (`~/.maestro/bin`), when an agent's environment was inherited
/// (`MAESTRO_TOKEN` set); None when there is nothing to change.
pub fn path_without_cli(path: Option<std::ffi::OsString>) -> Option<std::ffi::OsString> {
    std::env::var_os("MAESTRO_TOKEN")?;
    let path = path?;
    let kept: Vec<_> = std::env::split_paths(&path).filter(|d| !is_cli_dir(d)).collect();
    std::env::join_paths(kept).ok()
}

fn is_cli_dir(d: &std::path::Path) -> bool {
    let s = d.to_string_lossy().replace('\\', "/").trim_end_matches('/').to_lowercase();
    s.ends_with("/.maestro/bin")
}

/// The agents-map key of terminal `id`.
pub fn key(id: &str) -> String {
    format!("term:{}", id.to_lowercase())
}

/// A terminal id as the tabs make them (`newGroupId`): letters, digits and `-`, at most 32.
pub fn check_id(id: &str) -> Result<(), String> {
    if id.is_empty() || id.len() > 32 || !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
        return Err(format!("터미널 id가 이상해요: {id}"));
    }
    Ok(())
}

/// The shell a terminal runs: on Windows PowerShell 7 (`pwsh`) when it's installed, else Windows PowerShell, else
/// `%COMSPEC%`; elsewhere the user's login shell (`$SHELL -l`).
pub fn shell_argv() -> Vec<String> {
    #[cfg(windows)]
    {
        let path = std::env::var_os("PATH").unwrap_or_default();
        let dirs: Vec<PathBuf> = std::env::split_paths(&path).filter(|d| !d.as_os_str().is_empty()).collect();
        for bin in ["pwsh", "powershell"] {
            if let Some(p) = crate::cli::find_in(bin, dirs.clone(), true) {
                return vec![p.to_string_lossy().into_owned(), "-NoLogo".into()];
            }
        }
        vec![std::env::var("COMSPEC").unwrap_or_else(|_| "cmd.exe".into())]
    }
    #[cfg(not(windows))]
    {
        let fallback = if cfg!(target_os = "macos") { "/bin/zsh" } else { "/bin/sh" };
        let sh = std::env::var("SHELL").ok().filter(|s| !s.is_empty()).unwrap_or_else(|| fallback.into());
        vec![sh, "-l".into()]
    }
}

/// The terminals (keys) running in `folder` or under it: they hold the folder open, so they stop before it goes.
pub fn under(terms: &HashMap<String, String>, folder: &str) -> Vec<String> {
    let norm = |p: &str| p.replace('\\', "/").trim_end_matches('/').to_lowercase();
    let f = norm(folder);
    terms.iter().filter(|(_, cwd)| { let c = norm(cwd); c == f || c.starts_with(&format!("{f}/")) }).map(|(k, _)| k.clone()).collect()
}

/// A process as the terminals' cards read it (one look at the process list).
pub struct Proc {
    pub pid: u32,
    pub ppid: u32,
    /// the executable's name
    pub name: String,
    /// its command line, the executable first
    pub cmd: Vec<String>,
    /// when it started, in ms since the Unix epoch (0: unknown)
    pub started: u64,
}

/// What a terminal runs, for its card (TermDash.tsx): its shell, and the newest program started from it.
#[derive(serde::Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Running {
    /// the shell's name without ".exe", in lower case: "pwsh", "powershell", "cmd", "zsh" …
    pub shell: String,
    /// what runs in it, by the same kind of name ("node", "npm", "python" …); None at the prompt
    pub program: Option<String>,
    /// that program's command line, short ("npm run dev")
    pub command: Option<String>,
}

const SHELLS: [&str; 8] = ["cmd", "pwsh", "powershell", "bash", "sh", "zsh", "fish", "nu"];

fn stem(name: &str) -> String {
    let base = name.rsplit(['/', '\\']).next().unwrap_or(name).to_lowercase();
    base.strip_suffix(".exe").map(str::to_string).unwrap_or(base)
}

/// The newest process right below `pid` started since `since` (the console host Windows starts for it aside).
fn newest_child(procs: &[Proc], pid: u32, since: u64) -> Option<&Proc> {
    procs
        .iter()
        .filter(|p| p.ppid == pid && p.pid != pid && (p.started == 0 || p.started + 1000 >= since))
        .filter(|p| !matches!(stem(&p.name).as_str(), "conhost" | "openconsole"))
        .max_by_key(|p| (p.started, p.pid))
}

/// A program's name and short command line: Node's package managers by their script (`node npm-cli.js run dev` is
/// "npm run dev"), a path as the first argument cut to its last part, at most 80 characters.
fn describe(p: &Proc) -> (String, String) {
    let exe = stem(&p.name);
    let args: Vec<&str> = p.cmd.iter().skip(1).map(String::as_str).collect();
    let last = |a: &str| a.rsplit(['/', '\\']).next().unwrap_or(a).to_string();
    let pm = match (exe.as_str(), args.first()) {
        ("node", Some(script)) => match last(script).to_lowercase().as_str() {
            "npm-cli.js" => Some("npm"),
            "npx-cli.js" => Some("npx"),
            "pnpm.cjs" | "pnpm.js" => Some("pnpm"),
            "yarn.js" | "yarn.cjs" => Some("yarn"),
            _ => None,
        },
        _ => None,
    };
    let (program, rest) = match pm {
        Some(pm) => (pm.to_string(), &args[1..]),
        None => (exe, &args[..]),
    };
    let mut command = program.clone();
    for (i, a) in rest.iter().enumerate() {
        command.push(' ');
        command.push_str(&if i == 0 && (a.contains('/') || a.contains('\\')) { last(a) } else { a.to_string() });
    }
    if command.chars().count() > 80 {
        command = command.chars().take(79).collect::<String>() + "…";
    }
    (program, command)
}

/// What the terminal whose shell is `root` (started at `since`) runs: the shell's newest child, or, when that is a
/// shell itself (`cmd /c …`), the newest child under it. None when the shell isn't listed.
pub fn running(procs: &[Proc], root: u32, since: u64) -> Option<Running> {
    let shell = stem(&procs.iter().find(|p| p.pid == root)?.name);
    let mut child = newest_child(procs, root, since);
    for _ in 0..3 {
        let Some(c) = child else { break };
        if !SHELLS.contains(&stem(&c.name).as_str()) {
            break;
        }
        match newest_child(procs, c.pid, since) {
            Some(n) => child = Some(n),
            None => break,
        }
    }
    let (program, command) = child.map(describe).unzip();
    Some(Running { shell, program, command })
}

/// The process list with command lines (`running`). Kept between looks: sysinfo reads a list it already has faster.
pub fn look() -> Vec<Proc> {
    use sysinfo::{ProcessRefreshKind, ProcessesToUpdate, System, UpdateKind};
    use std::sync::{Mutex, OnceLock};
    static SYS: OnceLock<Option<Mutex<System>>> = OnceLock::new();
    let Some(sys) = SYS.get_or_init(|| System::new().ok().map(Mutex::new)) else { return Vec::new() };
    let mut sys = sys.lock().unwrap_or_else(|e| e.into_inner());
    sys.refresh_processes_specifics(ProcessesToUpdate::All, true, ProcessRefreshKind::nothing().with_cmd(UpdateKind::OnlyIfNotSet));
    sys.processes()
        .iter()
        .map(|(pid, p)| Proc {
            pid: pid.as_u32(),
            ppid: p.parent().map_or(0, |x| x.as_u32()),
            name: p.name().to_string_lossy().into_owned(),
            cmd: p.cmd().iter().map(|a| a.to_string_lossy().into_owned()).collect(),
            started: p.start_time() * 1000,
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn p(pid: u32, ppid: u32, cmd: &str, started: u64) -> Proc {
        let cmd: Vec<String> = cmd.split(' ').map(String::from).collect();
        Proc { pid, ppid, name: cmd[0].rsplit('\\').next().unwrap().to_string(), cmd, started }
    }

    #[test]
    fn what_a_terminal_runs() {
        let at_prompt = [p(10, 1, "C:\\pwsh\\pwsh.exe -NoLogo", 5_000), p(11, 10, "C:\\Windows\\conhost.exe", 5_000)];
        assert_eq!(running(&at_prompt, 10, 5_000), Some(Running { shell: "pwsh".into(), program: None, command: None }));
        let procs = [
            p(10, 1, "C:\\pwsh\\pwsh.exe -NoLogo", 5_000),
            p(12, 10, "C:\\node\\node.exe C:\\node\\node_modules\\npm\\bin\\npm-cli.js run dev", 9_000),
            p(13, 12, "C:\\Windows\\cmd.exe /d /s /c vite", 9_100),
            p(14, 10, "C:\\py\\python.exe C:\\work\\app.py --port 8000", 3_000),
        ];
        let r = running(&procs, 10, 5_000).unwrap();
        assert_eq!((r.program.as_deref(), r.command.as_deref()), (Some("npm"), Some("npm run dev")), "an older process under a reused pid isn't it");
        let procs = [p(20, 1, "C:\\Windows\\cmd.exe", 1_000), p(21, 20, "C:\\Windows\\cmd.exe /c x.bat", 2_000), p(22, 21, "C:\\py\\python.exe C:\\work\\app.py", 2_500)];
        let r = running(&procs, 20, 1_000).unwrap();
        assert_eq!((r.shell.as_str(), r.command.as_deref()), ("cmd", Some("python app.py")), "under a shell it started");
        assert_eq!(running(&procs, 99, 0), None);
    }

    #[test]
    fn terminal_ids_keys_and_folders() {
        assert_eq!(key("AbC1"), "term:abc1");
        assert!(check_id("k3j9x0q2").is_ok());
        assert!(check_id("").is_err());
        assert!(check_id("../x").is_err());
        assert!(check_id(&"a".repeat(33)).is_err());
        let terms = HashMap::from([
            ("term:a".to_string(), "C:\\work\\wt-1".to_string()),
            ("term:b".to_string(), "c:/work/wt-1/src".to_string()),
            ("term:c".to_string(), "C:/work/wt-10".to_string()),
        ]);
        let mut hit = under(&terms, "C:/Work/WT-1/");
        hit.sort();
        assert_eq!(hit, ["term:a", "term:b"]);
        assert!(!shell_argv().is_empty());
        assert!(is_cli_dir(std::path::Path::new("C:\\Users\\a\\.maestro\\bin\\")));
        assert!(!is_cli_dir(std::path::Path::new("/usr/bin")));
    }
}
