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

/// A shell a terminal can run (`shells`): its id ("pwsh", "cmd", "gitbash", "wsl", "zsh" …), what the picker says,
/// and how it starts.
#[derive(serde::Serialize, Clone, Debug, PartialEq)]
pub struct Shell {
    pub id: String,
    pub name: String,
    #[serde(skip)]
    pub argv: Vec<String>,
}

/// The shells found on this computer, the default (`shell_argv`) first: the new terminal and 예약 실행 pickers.
pub fn shells() -> Vec<Shell> {
    let sh = |id: &str, name: &str, argv: Vec<String>| Shell { id: id.into(), name: name.into(), argv };
    let path = std::env::var_os("PATH").unwrap_or_default();
    let dirs: Vec<PathBuf> = std::env::split_paths(&path).filter(|d| !d.as_os_str().is_empty()).collect();
    let mut out = Vec::new();
    #[cfg(windows)]
    {
        if let Some(p) = crate::cli::find_in("pwsh", dirs.clone(), true) {
            out.push(sh("pwsh", "PowerShell 7", vec![p.to_string_lossy().into_owned(), "-NoLogo".into()]));
        }
        if let Some(p) = crate::cli::find_in("powershell", dirs.clone(), true) {
            out.push(sh("powershell", "Windows PowerShell", vec![p.to_string_lossy().into_owned(), "-NoLogo".into()]));
        }
        out.push(sh("cmd", "명령 프롬프트", vec![std::env::var("COMSPEC").unwrap_or_else(|_| "cmd.exe".into())]));
        // Git Bash: git's own bash (git.exe sits in <Git>/cmd), else where Git installs
        let from_git = crate::cli::find_in("git", dirs.clone(), true).and_then(|g| Some(g.parent()?.parent()?.join("bin").join("bash.exe")));
        let installed = ["ProgramFiles", "ProgramW6432", "LOCALAPPDATA"].iter().filter_map(|v| std::env::var_os(v)).flat_map(|d| {
            let d = PathBuf::from(d);
            [d.join("Git").join("bin").join("bash.exe"), d.join("Programs").join("Git").join("bin").join("bash.exe")]
        });
        if let Some(b) = from_git.into_iter().chain(installed).find(|p| p.is_file()) {
            out.push(sh("gitbash", "Git Bash", vec![b.to_string_lossy().into_owned(), "-l".into()]));
        }
        let wsl = std::env::var_os("SystemRoot").map(|r| PathBuf::from(r).join("System32").join("wsl.exe"));
        if let Some(w) = wsl.filter(|w| w.is_file()) {
            out.push(sh("wsl", "WSL", vec![w.to_string_lossy().into_owned()]));
        }
    }
    #[cfg(not(windows))]
    {
        for (id, name) in [("zsh", "zsh"), ("bash", "bash"), ("fish", "fish"), ("sh", "sh")] {
            let found = crate::cli::find_in(id, dirs.clone(), false).or_else(|| Some(PathBuf::from(format!("/bin/{id}"))).filter(|p| p.is_file()));
            if let Some(p) = found {
                out.push(sh(id, name, vec![p.to_string_lossy().into_owned(), "-l".into()]));
            }
        }
    }
    // the default first (as it is, even when it is none of the above: $SHELL)
    let default = shell_argv();
    match out.iter().position(|s| stem(&s.argv[0]) == stem(&default[0])) {
        Some(i) => {
            let d = out.remove(i);
            out.insert(0, d);
        }
        None => {
            let id = stem(&default[0]);
            out.insert(0, sh(&id, &id, default));
        }
    }
    out
}

/// How shell `id` starts (`shells`); the default for none, or one this computer doesn't have.
pub fn shell_argv_of(id: Option<&str>) -> Vec<String> {
    id.filter(|i| !i.is_empty()).and_then(|i| shells().into_iter().find(|s| s.id == i)).map_or_else(shell_argv, |s| s.argv)
}

/// The variable that names a terminal's result file (`done_file`) in its shell.
pub const DONE_ENV: &str = "MAESTRO_TERM_DONE";

/// PowerShell's part of a terminal's command results (docs/features/ui/terminal-tab.md "명령 결과"): its prompt,
/// wrapped, writes the last command's result to the file `$env:MAESTRO_TERM_DONE` names, as "<code>\t<command line>"
/// (0 when it succeeded; else its exit code, or 1). Only once per command: an empty Enter writes nothing. This script
/// itself (run by `-EncodedCommand`) is the history's first entry: skipped, and taken out of the history. The user's
/// own prompt (a profile's, oh-my-posh) still draws it. Windows PowerShell 5.1 and PowerShell 7 both read it.
const PWSH_RESULTS: &str = r#"if ($env:MAESTRO_TERM_DONE) {
  $global:__maestroPrompt = $function:prompt
  $global:__maestroLast = $null
  function global:prompt {
    $ok = $global:?
    $code = $global:LASTEXITCODE
    $h = Get-History -Count 1
    if ($h -and $h.Id -ne $global:__maestroLast) {
      $global:__maestroLast = $h.Id
      if ($h.CommandLine -like '*__maestroPrompt*') {
        Clear-History -Id $h.Id -ErrorAction SilentlyContinue
      } else {
        $c = if ($ok) { 0 } elseif ($code) { $code } else { 1 }
        try { [IO.File]::WriteAllText($env:MAESTRO_TERM_DONE, "$c`t" + $h.CommandLine) } catch {}
      }
    }
    & $global:__maestroPrompt
  }
}"#;

/// bash's part (its `--rcfile`): first what bash itself would read (a login shell's profile files, else `~/.bashrc`),
/// then a `PROMPT_COMMAND` that writes the last command's result, once per history entry.
const BASH_RESULTS: &str = r#"if [ -n "$MAESTRO_BASH_LOGIN" ]; then
  unset MAESTRO_BASH_LOGIN
  [ -f /etc/profile ] && . /etc/profile
  for __maestro_f in ~/.bash_profile ~/.bash_login ~/.profile; do
    [ -f "$__maestro_f" ] && { . "$__maestro_f"; break; }
  done
  unset __maestro_f
elif [ -f ~/.bashrc ]; then
  . ~/.bashrc
fi
__maestro_last=""
__maestro_done() {
  local c=$? h
  h=$(HISTTIMEFORMAT= builtin history 1)
  if [ -n "$h" ] && [ "$h" != "$__maestro_last" ]; then
    __maestro_last=$h
    printf '%s\t%s' "$c" "$(printf '%s' "$h" | sed 's/^ *[0-9]*[* ] *//')" > "$MAESTRO_TERM_DONE" 2>/dev/null
  fi
  return $c
}
PROMPT_COMMAND="__maestro_done${PROMPT_COMMAND:+;$PROMPT_COMMAND}"
"#;

/// zsh's part: zsh reads its startup files from `ZDOTDIR`, set to a folder of these. Each reads the user's own file of
/// that name (from their `ZDOTDIR`, else home) with `ZDOTDIR` theirs while it runs; `.zshrc` then adds a `precmd`
/// hook that writes the last command's result. The user's `ZDOTDIR` is back once the last file has run.
fn zsh_files() -> [(&'static str, String); 4] {
    let pass = |name: &str| {
        format!(
            "__maestro_z=$ZDOTDIR\nZDOTDIR=$MAESTRO_USER_ZDOTDIR\n[[ -f $ZDOTDIR/{name} ]] && source $ZDOTDIR/{name}\nMAESTRO_USER_ZDOTDIR=$ZDOTDIR\nZDOTDIR=$__maestro_z\n"
        )
    };
    let hook = r#"autoload -Uz add-zsh-hook
__maestro_last=""
__maestro_done() {
  local c=$? h
  h=$(fc -l -1 2>/dev/null)
  if [[ -n $h && $h != $__maestro_last ]]; then
    __maestro_last=$h
    print -rn -- "$c"$'\t'"${h#*[0-9]  }" >| $MAESTRO_TERM_DONE 2>/dev/null
  fi
  return $c
}
add-zsh-hook precmd __maestro_done
[[ -o login ]] || ZDOTDIR=$MAESTRO_USER_ZDOTDIR
"#;
    [
        (".zshenv", pass(".zshenv")),
        (".zprofile", pass(".zprofile")),
        (".zshrc", pass(".zshrc") + hook),
        (".zlogin", pass(".zlogin") + "ZDOTDIR=$MAESTRO_USER_ZDOTDIR\n"),
    ]
}

/// fish's part (`--init-command`): after each command, its status and command line.
const FISH_RESULTS: &str = "function __maestro_done --on-event fish_postexec; set -l c $status; test -n \"$argv\"; and printf '%s\\t%s' $c \"$argv\" > $MAESTRO_TERM_DONE; end";

/// `argv` (a terminal's shell, `shell_argv`) set up to tell each command's result (docs/features/ui/terminal-tab.md
/// "명령 결과"), and the variables it needs besides `DONE_ENV`. PowerShell gets `PWSH_RESULTS` (after its profile, so
/// it wraps the profile's prompt), bash its `--rcfile`, zsh a `ZDOTDIR` and fish an `--init-command`; `dir` holds
/// the files bash and zsh read. Other shells as they are (cmd can't say an exit code from its prompt).
pub fn with_results(mut argv: Vec<String>, dir: &std::path::Path) -> (Vec<String>, Vec<(String, String)>) {
    let exe = argv.first().map(|a| stem(a)).unwrap_or_default();
    let mut env = Vec::new();
    let login = argv.iter().skip(1).any(|a| a == "-l" || a == "--login");
    match exe.as_str() {
        "pwsh" | "powershell" => {
            let utf16: Vec<u8> = PWSH_RESULTS.encode_utf16().flat_map(u16::to_le_bytes).collect();
            use base64::Engine;
            argv.extend(["-NoExit".into(), "-EncodedCommand".into(), base64::engine::general_purpose::STANDARD.encode(utf16)]);
        }
        "bash" => {
            let rc = dir.join("bashrc");
            if std::fs::create_dir_all(dir).and_then(|_| std::fs::write(&rc, BASH_RESULTS)).is_ok() {
                // --rcfile is read by an interactive shell that isn't a login one: the login part is in the file
                argv.retain(|a| a != "-l" && a != "--login");
                argv.splice(1..1, ["--rcfile".to_string(), rc.to_string_lossy().into_owned(), "-i".to_string()]);
                if login {
                    env.push(("MAESTRO_BASH_LOGIN".into(), "1".into()));
                }
            }
        }
        "zsh" => {
            let z = dir.join("zsh");
            let wrote = std::fs::create_dir_all(&z).is_ok() && zsh_files().iter().all(|(n, t)| std::fs::write(z.join(n), t).is_ok());
            if wrote {
                let theirs = std::env::var("ZDOTDIR").ok().filter(|d| !d.is_empty()).or_else(|| std::env::var("HOME").ok()).unwrap_or_default();
                env.push(("MAESTRO_USER_ZDOTDIR".into(), theirs));
                env.push(("ZDOTDIR".into(), z.to_string_lossy().into_owned()));
            }
        }
        "fish" => argv.extend(["--init-command".into(), FISH_RESULTS.into()]),
        _ => {}
    }
    (argv, env)
}

/// Where terminal `id`'s shell writes its last command's result (`PWSH_RESULTS`).
pub fn done_file(id: &str) -> std::path::PathBuf {
    std::env::temp_dir().join("maestro-terms").join(id.to_lowercase())
}

/// The last command a terminal's shell finished, as its result file says.
#[derive(serde::Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Done {
    /// 0: it succeeded
    pub code: i64,
    pub command: String,
}

/// Reads a result file's text ("<code>\t<command line>").
pub fn parse_done(text: &str) -> Option<Done> {
    let (code, command) = text.split_once('\t')?;
    let command = command.trim().lines().next().unwrap_or("").to_string();
    let command = if command.chars().count() > 80 { command.chars().take(79).collect::<String>() + "…" } else { command };
    Some(Done { code: code.trim().parse().ok()?, command })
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
    /// the last command it finished and how (PowerShell, bash, zsh, fish: `with_results`); None before the first
    pub last: Option<Done>,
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
    Some(Running { shell, program, command, last: None })
}

/// A command an agent started that still runs (`agent_commands`), for its card in the 유틸 panel.
#[derive(serde::Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AgentCommand {
    pub pid: u32,
    pub program: String,
    /// short ("npm run dev"), as a terminal's card says it
    pub command: String,
    /// ms since the Unix epoch
    pub started: u64,
}

/// What the agent whose process is `root` (started at `since`) runs through its shells and has run for `min_age` ms
/// by `now`: a program a shell under the agent started, the programs under it being part of it. A shell `root` wraps
/// the agent (`cmd /c claude`) and its children are the agent; anything whose command line names MCP is a tool
/// server, not a command, and nothing under it counts.
pub fn agent_commands(procs: &[Proc], root: u32, since: u64, now: u64, min_age: u64) -> Vec<AgentCommand> {
    fn kids<'a>(procs: &'a [Proc], pid: u32, since: u64) -> impl Iterator<Item = &'a Proc> {
        procs
            .iter()
            .filter(move |p| p.ppid == pid && p.pid != pid && (p.started == 0 || p.started + 1000 >= since))
            .filter(|p| !matches!(stem(&p.name).as_str(), "conhost" | "openconsole"))
            .filter(|p| !p.cmd.iter().any(|a| a.to_lowercase().contains("mcp")))
    }
    let shell = |p: &Proc| SHELLS.contains(&stem(&p.name).as_str());
    let mut out = Vec::new();
    // (pid, what it is): 0 wraps the agent, 1 is the agent or under it, 2 a shell it started
    let Some(top) = procs.iter().find(|p| p.pid == root) else { return out };
    let mut stack = vec![(root, if shell(top) { 0 } else { 1 }, 0)];
    while let Some((pid, kind, depth)) = stack.pop() {
        if depth > 8 {
            continue;
        }
        for c in kids(procs, pid, since) {
            match (kind, shell(c)) {
                (0, true) => stack.push((c.pid, 0, depth + 1)),
                (0, false) | (1, false) => stack.push((c.pid, 1, depth + 1)),
                (_, true) => stack.push((c.pid, 2, depth + 1)),
                (_, false) => {
                    if c.started > 0 && c.started + min_age <= now {
                        let (program, command) = describe(c);
                        out.push(AgentCommand { pid: c.pid, program, command, started: c.started });
                    }
                }
            }
        }
    }
    out.sort_by_key(|c| (c.started, c.pid));
    out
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
    fn command_results() {
        assert_eq!(parse_done("0\tnpm test"), Some(Done { code: 0, command: "npm test".into() }));
        assert_eq!(parse_done("1\tgit push\r\nmore"), Some(Done { code: 1, command: "git push".into() }), "a command of several lines: its first");
        assert_eq!(parse_done("-1073741510\tnode x.js"), Some(Done { code: -1073741510, command: "node x.js".into() }));
        assert_eq!(parse_done("oops"), None);
        let dir = std::env::temp_dir().join(format!("maestro-term-test-{}", std::process::id()));
        let (argv, _) = with_results(vec!["C:\\pwsh\\pwsh.exe".into(), "-NoLogo".into()], &dir);
        assert_eq!(&argv[2..4], ["-NoExit", "-EncodedCommand"]);
        assert_eq!(with_results(vec!["C:\\Windows\\cmd.exe".into()], &dir).0.len(), 1, "cmd as it is");
        let (argv, env) = with_results(vec!["/bin/bash".into(), "-l".into()], &dir);
        let rc = dir.join("bashrc").to_string_lossy().into_owned();
        assert_eq!(argv, ["/bin/bash", "--rcfile", rc.as_str(), "-i"]);
        assert_eq!(env, [("MAESTRO_BASH_LOGIN".to_string(), "1".to_string())]);
        assert!(dir.join("bashrc").is_file());
        let (argv, env) = with_results(vec!["/bin/zsh".into(), "-l".into()], &dir);
        assert_eq!(argv, ["/bin/zsh", "-l"]);
        assert_eq!(env.last().unwrap().0, "ZDOTDIR");
        assert!(dir.join("zsh").join(".zshrc").is_file());
        assert_eq!(with_results(vec!["/usr/bin/fish".into(), "-l".into()], &dir).0[2], "--init-command");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn what_a_terminal_runs() {
        let at_prompt = [p(10, 1, "C:\\pwsh\\pwsh.exe -NoLogo", 5_000), p(11, 10, "C:\\Windows\\conhost.exe", 5_000)];
        assert_eq!(running(&at_prompt, 10, 5_000), Some(Running { shell: "pwsh".into(), program: None, command: None, last: None }));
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
    fn what_an_agent_runs() {
        let procs = [
            p(1, 0, "C:/Windows/cmd.exe /c claude", 1_000),
            p(2, 1, "C:/node/node.exe C:/npm/claude/cli.js", 1_100),
            p(3, 2, "C:/Windows/cmd.exe /c npx -y @x/mcp-server", 1_200),
            p(4, 3, "C:/node/node.exe C:/npx/mcp-server/index.js", 1_300),
            p(5, 2, "C:/git/bash.exe -c npm run dev", 5_000),
            p(6, 5, "C:/node/node.exe C:/node/node_modules/npm/bin/npm-cli.js run dev", 5_100),
            p(7, 6, "C:/Windows/cmd.exe /d /s /c vite", 5_200),
            p(8, 7, "C:/node/node.exe C:/work/node_modules/vite/bin/vite.js", 5_300),
            p(9, 2, "C:/git/bash.exe -c git status", 19_000),
            p(10, 9, "C:/git/git.exe status", 19_500),
        ];
        let got = agent_commands(&procs, 1, 1_000, 20_000, 5_000);
        assert_eq!(got.len(), 1, "the agent itself, its MCP server and a command just started aren't listed: {got:?}");
        assert_eq!((got[0].pid, got[0].command.as_str()), (6, "npm run dev"), "what runs under it is part of it");
        assert_eq!(agent_commands(&procs, 1, 1_000, 30_000, 5_000).len(), 2);
        assert!(agent_commands(&procs, 2, 1_000, 30_000, 5_000).iter().all(|c| c.pid != 2), "an agent not under a shell");
        assert!(agent_commands(&procs, 99, 0, 30_000, 0).is_empty());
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
