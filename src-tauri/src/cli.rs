//! Finding the agent CLIs of the catalog: the executable's path, its version, whether it's logged in, and the
//! status that adds up to. Plus the command that installs + first-runs one in a setup terminal.
//! Cheap on purpose: one `--version` run per CLI, login read from files (no network, nothing written).

use crate::catalog::{self, AgentDef, Install, Login, LoginCheck, Models};
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

/// Generous: the first run after boot can be slow (a virus scan of a fresh exe); usually under a second.
const VERSION_TIMEOUT: Duration = Duration::from_secs(8);

#[derive(Serialize, Debug, PartialEq, Clone, Copy)]
#[serde(rename_all = "camelCase")]
pub enum Status {
    /// 미설치
    Missing,
    /// 버전 낮음
    TooOld,
    /// 로그인 필요
    LoginRequired,
    /// 준비됨
    Ready,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentCli {
    id: &'static str,
    status: Status,
    installed: bool,
    /// the executable that runs (after skipping an npm shim), None when missing
    path: Option<String>,
    /// None also when `--version` failed or said nothing parseable; that doesn't block
    version: Option<String>,
    min_version: Option<&'static str>,
    /// None = couldn't tell from files (macOS keychain, a keyring store)
    logged_in: Option<bool>,
    install_cmd: String,
    /// why it isn't ready, in Korean; "" when ready
    message: String,
    /// the chat runtime (ACP adapter) for an agent that has one; None for the others
    acp: Option<crate::acp_setup::AcpStatus>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CliStatus {
    agents: Vec<AgentCli>,
    /// npm (Node.js) present, so the install button can work
    npm: bool,
    /// the Node.js version the chat runtime would run on; None = no node.exe found
    node: Option<String>,
}

pub fn quiet(cmd: &mut Command) -> &mut Command {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    cmd
}

fn home() -> Option<PathBuf> {
    std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).map(PathBuf::from)
}

/// `bin` in `dirs`, in order. Windows: `.exe` first, then npm's `.cmd`/`.bat` shims; never the extensionless
/// sh shim npm drops beside them (not a PE file) or `.ps1` (Nimbalyst claudeExecutableResolver.ts does the same).
pub(crate) fn find_in(bin: &str, dirs: impl IntoIterator<Item = PathBuf>, windows: bool) -> Option<PathBuf> {
    let exts: &[&str] = if windows { &[".exe", ".cmd", ".bat"] } else { &[""] };
    dirs.into_iter().find_map(|d| exts.iter().map(|e| d.join(format!("{bin}{e}"))).find(|p| p.is_file()))
}

/// Where `def`'s CLI is: PATH first (what a terminal would run), then its usual install folders, since an app
/// started before an install (or from Finder) can have a PATH without them.
pub fn find(def: &AgentDef) -> Option<PathBuf> {
    let path = std::env::var_os("PATH").unwrap_or_default();
    let extra = home().map(|h| def.dirs.iter().flat_map(|d| expand(&h, d)).collect::<Vec<_>>()).unwrap_or_default();
    let dirs = std::env::split_paths(&path).filter(|d| !d.as_os_str().is_empty()).chain(extra);
    find_in(def.bin, dirs, cfg!(windows))
}

/// An install folder under `home`; one ending in `/*` is each folder in it, the newest first (an app that keeps a
/// folder per build).
fn expand(home: &Path, dir: &str) -> Vec<PathBuf> {
    let Some(parent) = dir.strip_suffix("/*") else { return vec![home.join(dir)] };
    let mut subs: Vec<(std::time::SystemTime, PathBuf)> = std::fs::read_dir(home.join(parent))
        .into_iter()
        .flatten()
        .flatten()
        .filter(|e| e.path().is_dir())
        .map(|e| (e.metadata().and_then(|m| m.modified()).unwrap_or(std::time::UNIX_EPOCH), e.path()))
        .collect();
    subs.sort_by(|a, b| b.0.cmp(&a.0));
    subs.into_iter().map(|(_, p)| p).collect()
}

/// The argv prefix that starts `exe`. An npm `.cmd` shim only runs the package's own exe next to it, so that is
/// started directly when present (T3 Code ClaudeExecutable.ts); anything else goes through `cmd.exe /c`, since
/// CreateProcess can't start a `.cmd`. `call` first: a line after `/c` that starts with a quote (a shim path
/// with a space) loses its first and last quote once a later argument is quoted too.
/// shortcut: `call` doubles any `^` in the arguments; none of ours have one.
fn launcher(exe: &Path, bin: &str, npm_package: Option<&str>) -> Vec<String> {
    let ext = exe.extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default();
    if ext != "cmd" && ext != "bat" {
        return vec![exe.to_string_lossy().into()];
    }
    if let (Some(dir), Some(pkg)) = (exe.parent(), npm_package) {
        let inner = pkg.split('/').fold(dir.join("node_modules"), |p, s| p.join(s)).join("bin").join(format!("{bin}.exe"));
        if inner.is_file() {
            return vec![inner.to_string_lossy().into()];
        }
    }
    vec!["cmd.exe".into(), "/c".into(), "call".into(), exe.to_string_lossy().into()]
}

/// What starts `def`'s CLI, or why it can't: the classified "executable missing" launch failure.
pub fn command(def: &AgentDef) -> Result<Vec<String>, String> {
    let exe = find(def).ok_or_else(|| format!("{} 실행 파일({})을 찾지 못했어요. 설정 → 에이전트에서 설치하거나 다시 확인해 주세요.", def.name, def.bin))?;
    Ok(launcher(&exe, def.bin, def.npm_package()))
}

/// The first `x.y.z` in the output.
pub(crate) fn parse_version(s: &str) -> Option<String> {
    s.split(|c: char| !(c.is_ascii_digit() || c == '.'))
        .map(|t| t.trim_matches('.'))
        .find(|t| t.split('.').count() >= 3 && t.split('.').take(3).all(|p| !p.is_empty()))
        .map(|t| t.split('.').take(3).collect::<Vec<_>>().join("."))
}

fn numbers(v: &str) -> Vec<u64> {
    v.split('.').map(|p| p.parse().unwrap_or(0)).collect()
}

pub(crate) fn older(found: &str, min: &str) -> bool {
    numbers(found) < numbers(min)
}

/// `<cli> --version`, killed after `VERSION_TIMEOUT`. Prints and exits; doesn't touch the network or config.
pub(crate) fn probe_version(argv: &[String], args: &[&str]) -> Option<String> {
    let mut cmd = Command::new(&argv[0]);
    cmd.args(&argv[1..]).args(args).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    let mut child = quiet(&mut cmd).spawn().ok()?;
    let deadline = Instant::now() + VERSION_TIMEOUT;
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(50)),
            _ => {
                let _ = child.kill();
                return None;
            }
        }
    }
    let out = child.wait_with_output().ok()?;
    parse_version(&String::from_utf8_lossy(&out.stdout)).or_else(|| parse_version(&String::from_utf8_lossy(&out.stderr)))
}

/// The argv of an agent's login check: its own CLI (`agent`, as `launcher` runs it) or another program on PATH
/// (`gh`, found like an agent's executable).
fn login_check_argv(check: &LoginCheck, agent: &[String]) -> Option<Vec<String>> {
    match check.bin {
        None => Some(agent.to_vec()),
        Some(bin) => {
            let path = std::env::var_os("PATH").unwrap_or_default();
            let dirs = std::env::split_paths(&path).filter(|d| !d.as_os_str().is_empty()).collect::<Vec<_>>();
            Some(launcher(&find_in(bin, dirs, cfg!(windows))?, bin, None))
        }
    }
}

/// An agent's login check (`codex login status`), when the files can't tell: exit 0 = logged in, another code =
/// not (only when the check `says_out`), no answer in time = unknown. Its output isn't read (it may name the
/// account).
fn login_check(argv: &[String], check: &LoginCheck) -> Option<bool> {
    let args = check.args;
    let mut cmd = Command::new(&argv[0]);
    cmd.args(&argv[1..]).args(args).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    let mut child = quiet(&mut cmd).spawn().ok()?;
    let deadline = Instant::now() + VERSION_TIMEOUT;
    loop {
        match child.try_wait() {
            Ok(Some(s)) => return login_from_exit(s.code(), check.says_out),
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(50)),
            _ => {
                let _ = child.kill();
                return None;
            }
        }
    }
}

fn login_from_exit(code: Option<i32>, says_out: bool) -> Option<bool> {
    match code? {
        0 => Some(true),
        _ if says_out => Some(false),
        _ => None,
    }
}

fn env_set(k: &str) -> bool {
    std::env::var_os(k).is_some_and(|v| !v.is_empty())
}

fn read_json(p: &Path) -> Option<serde_json::Value> {
    serde_json::from_str(&std::fs::read_to_string(p).ok()?).ok()
}

/// Claude Code: an API key / token / cloud provider in the env, OAuth tokens in `.credentials.json` (Windows,
/// Linux), or the account `~/.claude.json` keeps once logged in (macOS keeps the tokens in the keychain).
/// `dir`: Claude's config folder (`claude::config_dir`).
fn claude_logged_in(home: &Path, dir: &Path, env: &dyn Fn(&str) -> bool) -> Option<bool> {
    let keys = ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN", "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX"];
    if keys.iter().any(|k| env(k)) {
        return Some(true);
    }
    if read_json(&dir.join(".credentials.json")).is_some_and(|c| c["claudeAiOauth"].is_object()) {
        return Some(true);
    }
    // with CLAUDE_CONFIG_DIR the config file moves into it. Either file with an account counts: a stale one left in the
    // config folder (no account in it) must not hide the real `~/.claude.json` (a Mac had one from months before)
    let account = |p: PathBuf| read_json(&p).is_some_and(|c| c["oauthAccount"].is_object() || c["primaryApiKey"].is_string());
    if account(dir.join(".claude.json")) || account(home.join(".claude.json")) {
        return Some(true);
    }
    Some(false)
}

/// Codex: `OPENAI_API_KEY`, or `auth.json` in `CODEX_HOME` (`~/.codex`). Unknown when it keeps them in the keyring.
fn codex_logged_in(home: &Path, env: &dyn Fn(&str) -> bool) -> Option<bool> {
    if env("OPENAI_API_KEY") {
        return Some(true);
    }
    let dir = std::env::var_os("CODEX_HOME").map(PathBuf::from).unwrap_or_else(|| home.join(".codex"));
    if read_json(&dir.join("auth.json")).is_some_and(|a| a["tokens"].is_object() || a["OPENAI_API_KEY"].is_string()) {
        return Some(true);
    }
    let keyring = std::fs::read_to_string(dir.join("config.toml")).is_ok_and(|c| c.contains("keyring"));
    if keyring { None } else { Some(false) }
}

/// The environment variables pi takes a provider's key from (its docs/providers.md table).
const PI_KEYS: &[&str] = &[
    "ANTHROPIC_API_KEY",
    "OPENAI_API_KEY",
    "AZURE_OPENAI_API_KEY",
    "DEEPSEEK_API_KEY",
    "GEMINI_API_KEY",
    "MISTRAL_API_KEY",
    "GROQ_API_KEY",
    "CEREBRAS_API_KEY",
    "XAI_API_KEY",
    "OPENROUTER_API_KEY",
    "AI_GATEWAY_API_KEY",
    "ZAI_API_KEY",
    "OPENCODE_API_KEY",
    "FIREWORKS_API_KEY",
    "KIMI_API_KEY",
    "MINIMAX_API_KEY",
];

/// pi: a provider's key in the environment, or a provider stored by `/login` in `~/.pi/agent/auth.json` (an object
/// keyed by provider). Only whether there is one is read, never a value.
fn pi_logged_in(home: &Path, env: &dyn Fn(&str) -> bool) -> Option<bool> {
    if PI_KEYS.iter().any(|k| env(k)) {
        return Some(true);
    }
    let dir = std::env::var_os("PI_CODING_AGENT_DIR").map(PathBuf::from).unwrap_or_else(|| home.join(".pi").join("agent"));
    Some(read_json(&dir.join("auth.json")).is_some_and(|a| a.as_object().is_some_and(|o| !o.is_empty())))
}

/// Antigravity keeps its Google token in the Windows Credential Manager (`gemini:antigravity`), elsewhere in
/// the keyring or `antigravity-oauth-token` (where Orca's antigravity-host-acp.ts looks).
fn antigravity_logged_in(home: &Path) -> Option<bool> {
    #[cfg(windows)]
    {
        let _ = home;
        Some(windows_credential_exists("gemini:antigravity"))
    }
    #[cfg(not(windows))]
    {
        // a keyring entry can't be checked without asking for keychain access
        home.join(".gemini").join("antigravity-cli").join("antigravity-oauth-token").is_file().then_some(true)
    }
}

/// Whether a generic credential exists. Reads it only to free it again; the secret is never looked at.
#[cfg(windows)]
fn windows_credential_exists(target: &str) -> bool {
    use std::ffi::c_void;
    #[link(name = "advapi32")]
    extern "system" {
        fn CredReadW(target: *const u16, kind: u32, flags: u32, credential: *mut *mut c_void) -> i32;
        fn CredFree(buffer: *mut c_void);
    }
    const CRED_TYPE_GENERIC: u32 = 1;
    let wide: Vec<u16> = target.encode_utf16().chain([0]).collect();
    let mut cred = std::ptr::null_mut();
    // SAFETY: a NUL-terminated target, an out pointer CredReadW fills only on success, freed once
    unsafe {
        if CredReadW(wide.as_ptr(), CRED_TYPE_GENERIC, 0, &mut cred) == 0 {
            return false;
        }
        CredFree(cred);
    }
    true
}

pub fn logged_in(login: Login) -> Option<bool> {
    let home = home()?;
    match login {
        Login::Claude => claude_logged_in(&home, &crate::claude::config_dir(&home), &env_set),
        Login::Codex => codex_logged_in(&home, &env_set),
        Login::Antigravity => antigravity_logged_in(&home),
        Login::None => Some(true),
        Login::Pi => pi_logged_in(&home, &env_set),
        Login::Files { files, env } => files_logged_in(&home, files, env, &env_set),
    }
}

/// An agent whose login is a file under home or a key in the environment (`Login::Files`): whether one is there,
/// never what it holds. A file may be a folder too (a token store). None found is unknown, not logged out: these
/// agents also keep logins where Maestro doesn't read (a keyring, a key in their config), and their chat says so
/// itself when it needs one (ACP `authRequired`).
fn files_logged_in(home: &Path, files: &[&str], env: &[&str], env_set: &dyn Fn(&str) -> bool) -> Option<bool> {
    let there = |f: &&str| {
        let p = home.join(f);
        std::fs::metadata(&p).is_ok_and(|m| if m.is_dir() { std::fs::read_dir(&p).is_ok_and(|mut d| d.next().is_some()) } else { m.len() > 0 })
    };
    (env.iter().any(|k| env_set(k)) || files.iter().any(there)).then_some(true)
}

/// The status decision. An unknown version or login state doesn't block: only what is known to be wrong does.
pub fn decide(found: bool, version: Option<&str>, min: Option<&str>, logged_in: Option<bool>) -> Status {
    if !found {
        return Status::Missing;
    }
    if let (Some(v), Some(m)) = (version, min) {
        if older(v, m) {
            return Status::TooOld;
        }
    }
    if logged_in == Some(false) {
        return Status::LoginRequired;
    }
    Status::Ready
}

/// Whether `exe` is the `agy` the Antigravity app carries (`AGY_APP_DIR`), which only the app updates.
fn agy_app_copy(exe: &Path) -> bool {
    let p = exe.to_string_lossy().replace('\\', "/").to_lowercase();
    p.contains(&format!("/{}/", catalog::AGY_APP_DIR.to_lowercase()))
}

fn message(def: &AgentDef, status: Status, version: Option<&str>, exe: Option<&Path>) -> String {
    match status {
        Status::Missing => format!("{} 실행 파일({})이 없어요.", def.name, def.bin),
        Status::TooOld if def.id == crate::antigravity::ID && exe.is_some_and(agy_app_copy) => {
            format!("{} {} 이상이 필요해요. 지금은 앱에 딸린 {}이에요. Antigravity 앱을 업데이트해 주세요.", def.name, def.min_version.unwrap_or("?"), version.unwrap_or("?"))
        }
        Status::TooOld => format!("{} {} 이상이 필요해요. 지금은 {}이에요.", def.name, def.min_version.unwrap_or("?"), version.unwrap_or("?")),
        Status::LoginRequired => format!("{}에 로그인돼 있지 않아요. 터미널에서 로그인해 주세요.", def.name),
        Status::Ready => String::new(),
    }
}

fn check(def: &'static AgentDef) -> AgentCli {
    let exe = find(def);
    let version = exe.as_ref().and_then(|e| probe_version(&launcher(e, def.bin, def.npm_package()), def.version_args));
    let logged_in = exe.as_ref().and_then(|e| {
        logged_in(def.login).or_else(|| {
            let check = def.login_check.as_ref()?;
            login_check(&login_check_argv(check, &launcher(e, def.bin, def.npm_package()))?, check)
        })
    });
    let status = decide(exe.is_some(), version.as_deref(), def.min_version, logged_in);
    let message = message(def, status, version.as_deref(), exe.as_deref());
    AgentCli {
        id: def.id,
        status,
        installed: exe.is_some(),
        path: exe.map(|e| launcher(&e, def.bin, def.npm_package()).pop().unwrap_or_default()),
        message,
        version,
        min_version: def.min_version,
        logged_in,
        install_cmd: def.install_line(cfg!(windows)).unwrap_or_default(),
        acp: crate::acp_setup::status(def),
    }
}

/// Every catalog agent, checked in parallel (each `--version` is a process start). The chat runtime's cached checks
/// are dropped first; `recheck` ("다시 확인") also lifts a blocked start (a crash loop, a failed start), which a
/// plain look (Settings opening, the app starting) leaves as it is.
pub fn status(recheck: bool) -> CliStatus {
    if recheck {
        crate::acp_setup::invalidate();
    } else {
        crate::acp_setup::invalidate_probe();
    }
    let agents = std::thread::scope(|s| {
        let jobs: Vec<_> = catalog::AGENTS.iter().map(|d| s.spawn(move || check(d))).collect();
        jobs.into_iter().map(|j| j.join().unwrap()).collect()
    });
    let npm = find_in("npm", std::env::split_paths(&std::env::var_os("PATH").unwrap_or_default()), cfg!(windows)).is_some();
    CliStatus { agents, npm, node: crate::acp_setup::find_node().map(|(_, v)| v) }
}

#[derive(Serialize, Debug, PartialEq, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ModelChoice {
    /// what `--model` / `/model` takes
    id: String,
    /// its name, for the pickers (the name only: nothing about what it is good for)
    label: String,
    /// offered in the pickers. One that isn't (an older version, a second name for the same model) is still named,
    /// so an agent that was given it shows its name
    listed: bool,
    /// what the CLI runs when it is given no model: the pickers show it picked then. At most one; none when the CLI
    /// doesn't say. Not offered (`listed` false) when it isn't one of the offered models
    default: bool,
    /// the reasoning effort it runs at when given none, when known (the user's setting, Codex's model default)
    effort: Option<String>,
}

/// Claude Code's models as it names them, `(value, name)` in its own order, made into the pickers' list: every one
/// keeps its name, and offered are the newest of each family ("Opus 5.5", not "Opus 5"; of two entries for the same
/// version the first, which is the alias). What isn't "<family> <version>" ("Default (recommended)", a "(1M
/// context)" variant, a plan mode) is not offered. The default is the offered model the CLI's "default" is named
/// by (`claude::models_in`), else that "default" entry itself; none when it is only "Default (recommended)".
pub fn offered(list: &[(String, String)]) -> Vec<ModelChoice> {
    // "Opus 5.5" → ("Opus", (5, 5)); "Fable 5" → ("Fable", (5, 0))
    let parsed = |name: &str| -> Option<(String, (u32, u32))> {
        let (family, version) = name.trim().rsplit_once(' ')?;
        let mut parts = version.split('.');
        let major = parts.next()?.parse().ok()?;
        let minor = match parts.next() {
            Some(m) => m.parse().ok()?,
            None => 0,
        };
        (parts.next().is_none() && !family.is_empty()).then(|| (family.to_string(), (major, minor)))
    };
    let mut best: Vec<(String, (u32, u32), usize)> = vec![];
    for (i, (id, name)) in list.iter().enumerate() {
        // (the CLI's "default" is named by the model it runs, `claude::models_in`; it is 기본 in the pickers, not a model)
        if id == "default" {
            continue;
        }
        let Some((family, v)) = parsed(name) else { continue };
        match best.iter_mut().find(|b| b.0 == family) {
            Some(b) if v > b.1 => (b.1, b.2) = (v, i),
            Some(_) => {}
            None => best.push((family, v, i)),
        }
    }
    let mut out: Vec<ModelChoice> = list.iter().enumerate().map(|(i, (id, name))| ModelChoice { id: id.clone(), label: name.clone(), listed: best.iter().any(|b| b.2 == i), default: false, effort: None }).collect();
    let named = out.iter().position(|m| m.id == "default" && !m.label.to_lowercase().starts_with("default"));
    if let Some(d) = named {
        let same = out.iter().position(|m| m.listed && m.label == out[d].label).unwrap_or(d);
        out[same].default = true;
    }
    out
}

/// How long Claude Code's own list is kept before it is asked again, and how long a failure is.
const MODELS_FRESH: Duration = Duration::from_secs(600);
const MODELS_RETRY: Duration = Duration::from_secs(60);

/// Claude Code's own list, asked at most once every ten minutes (a start of the CLI: about two seconds); None when
/// it can't answer (not installed, not logged in, too old to know the question), asked again a minute later.
fn claude_models(def: &AgentDef) -> Option<Vec<(String, String, Option<String>)>> {
    static KEPT: std::sync::Mutex<Option<(Instant, Option<Vec<(String, String, Option<String>)>>)>> = std::sync::Mutex::new(None);
    // (held while asking: a second caller waits for the first one's answer instead of starting the CLI again)
    let mut kept = KEPT.lock().unwrap_or_else(|e| e.into_inner());
    if let Some((at, list)) = kept.as_ref() {
        if at.elapsed() < if list.is_some() { MODELS_FRESH } else { MODELS_RETRY } {
            return list.clone();
        }
    }
    let list = command(def).and_then(crate::claude::models).ok().filter(|l| !l.is_empty());
    *kept = Some((Instant::now(), list.clone()));
    list
}

/// `offered` of Claude Code's list, each with its effort (`claude::models`).
fn with_efforts(list: &[(String, String, Option<String>)]) -> Vec<ModelChoice> {
    let pairs: Vec<(String, String)> = list.iter().map(|(v, n, _)| (v.clone(), n.clone())).collect();
    offered(&pairs).into_iter().zip(list).map(|(m, (.., e))| ModelChoice { effort: e.clone(), ..m }).collect()
}

/// Models `def` offers, asked from its CLI (so they follow whatever the CLI and the account have).
pub fn models(def: &AgentDef) -> Result<Vec<ModelChoice>, String> {
    let fixed = |list: &[(&str, &str)]| list.iter().map(|&(id, d)| ModelChoice { id: id.into(), label: d.into(), listed: true, default: false, effort: None }).collect();
    match &def.models {
        None => Ok(vec![]),
        Some(Models::Claude(fallback)) => Ok(claude_models(def).map(|l| with_efforts(&l)).unwrap_or_else(|| fixed(fallback))),
        Some(Models::Codex) => codex_models(def),
        Some(Models::Pi) => {
            let exe = command(def)?;
            let mut cmd = Command::new(&exe[0]);
            cmd.args(&exe[1..]).arg("--list-models").stdin(Stdio::null());
            let out = quiet(&mut cmd).output().map_err(|e| format!("{} 실행 실패: {e}", def.bin))?;
            // (the table goes to stdout; "No models available" to either)
            let list = crate::pi::parse_models(&String::from_utf8_lossy(&out.stdout));
            Ok(list.into_iter().map(|(id, label)| ModelChoice { id, label, listed: true, default: false, effort: None }).collect())
        }
        Some(Models::Command(args)) => {
            let exe = command(def)?;
            let mut cmd = Command::new(&exe[0]);
            cmd.args(&exe[1..]).args(*args).stdin(Stdio::null());
            let out = quiet(&mut cmd).output().map_err(|e| format!("{} 실행 실패: {e}", def.bin))?;
            let list = parse_models(&String::from_utf8_lossy(&out.stdout));
            // (agy runs the model of its own settings)
            Ok(match (def.id == crate::antigravity::ID).then(home).flatten().and_then(|h| crate::antigravity::configured_model(&h)) {
                Some(m) => with_default(list, &m),
                None => list,
            })
        }
    }
}

/// Codex's list for this account, asked at most once every ten minutes (a start of its app-server: a second or two).
fn codex_models(def: &AgentDef) -> Result<Vec<ModelChoice>, String> {
    static KEPT: std::sync::Mutex<Option<(Instant, Vec<ModelChoice>)>> = std::sync::Mutex::new(None);
    let mut kept = KEPT.lock().unwrap_or_else(|e| e.into_inner());
    if let Some((at, list)) = kept.as_ref() {
        if at.elapsed() < MODELS_FRESH {
            return Ok(list.clone());
        }
    }
    let list: Vec<ModelChoice> = crate::codex::models(&command(def)?)?.into_iter().map(|(id, label, default, effort)| ModelChoice { id, label, listed: true, default, effort }).collect();
    *kept = Some((Instant::now(), list.clone()));
    Ok(list)
}

/// One tab-separated `id<TAB>label` per line (`agy models`); other lines are progress text.
fn parse_models(s: &str) -> Vec<ModelChoice> {
    // `id<TAB>label` (agy), or just the id (`opencode models`: `provider/model`); a line of words without a tab is
    // a status line ("Fetching available models...")
    s.lines()
        .filter_map(|l| l.split_once('\t').or_else(|| Some((l.trim(), l.trim())).filter(|(id, _)| !id.is_empty() && !id.contains(char::is_whitespace))))
        .map(|(id, label)| ModelChoice { id: id.trim().into(), label: label.trim().into(), listed: true, default: false, effort: None })
        .collect()
}

/// `list` with `model` (an id or a name, as a CLI's settings give it) as its default; one it doesn't have is added,
/// not offered.
fn with_default(mut list: Vec<ModelChoice>, model: &str) -> Vec<ModelChoice> {
    match list.iter_mut().find(|m| m.id == model || m.label == model) {
        Some(m) => m.default = true,
        None => list.insert(0, ModelChoice { id: "default".into(), label: model.into(), listed: false, default: true, effort: None }),
    }
    list
}

/// The command the settings' setup terminal runs: install (if missing or too old), then the CLI itself so its
/// first-run screens — theme, login, trust — happen right there.
pub fn setup_argv(id: &str) -> Result<Vec<String>, String> {
    let def = catalog::require(id)?;
    let usable = find(def).is_some_and(|e| {
        let version = probe_version(&launcher(&e, def.bin, def.npm_package()), def.version_args);
        decide(true, version.as_deref(), def.min_version, None) != Status::TooOld
    });
    setup_line(def, usable, cfg!(windows), home().as_deref())
}

/// The setup terminal's argv: the login command alone when it's usable, else its install line first. npm runs in
/// cmd.exe; an installer's PowerShell line runs in PowerShell, with the agent's install folders put on PATH first so
/// the login command finds what was just installed (PATH of this process predates it).
fn setup_line(def: &AgentDef, usable: bool, windows: bool, home: Option<&Path>) -> Result<Vec<String>, String> {
    let login = def.login_cmd;
    let shell = |line: String| if windows { vec!["cmd.exe".into(), "/c".into(), line] } else { vec!["sh".into(), "-c".into(), line] };
    if usable {
        return Ok(shell(login.to_string()));
    }
    let Some(install) = def.install_line(windows) else {
        return Err("앱에서 설치할 수 없어요. 안내에 따라 설치한 뒤 다시 확인을 눌러 주세요.".into());
    };
    let dirs: Vec<String> = home.map(|h| def.dirs.iter().filter(|d| !d.contains('*')).map(|d| h.join(d).to_string_lossy().into_owned()).collect()).unwrap_or_default();
    Ok(match (&def.install, windows) {
        (Install::Script { .. }, true) => {
            let path = dirs.iter().map(|d| format!("{d};")).collect::<String>().replace('\'', "''");
            let line = format!("{install}; if ($?) {{ $env:Path = '{path}' + $env:Path; {login} }}");
            vec!["powershell.exe".into(), "-NoProfile".into(), "-ExecutionPolicy".into(), "Bypass".into(), "-Command".into(), line]
        }
        (Install::Script { .. }, false) => {
            let path = dirs.iter().map(|d| format!("{d}:")).collect::<String>().replace('\'', "");
            shell(format!("{install} && PATH='{path}'\"$PATH\" {login}"))
        }
        _ => shell(format!("{install} && {login}")),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("maestro-cli-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn a_login_file_or_key_counts_and_none_is_unknown() {
        let home = temp("files-login");
        let none = |_: &str| false;
        assert_eq!(files_logged_in(&home, &[".x/auth.json", ".x/creds"], &["X_KEY"], &none), None);
        assert_eq!(files_logged_in(&home, &[], &["X_KEY"], &|k| k == "X_KEY"), Some(true));
        // an empty file or folder isn't a login
        std::fs::create_dir_all(home.join(".x/creds")).unwrap();
        std::fs::write(home.join(".x/auth.json"), "").unwrap();
        assert_eq!(files_logged_in(&home, &[".x/auth.json", ".x/creds"], &[], &none), None);
        std::fs::write(home.join(".x/creds/a.json"), "{}").unwrap();
        assert_eq!(files_logged_in(&home, &[".x/auth.json", ".x/creds"], &[], &none), Some(true));
        let _ = std::fs::remove_dir_all(home);
    }

    #[test]
    fn status_lists_catalog_agents() {
        let s = status(false);
        assert_eq!(s.agents.iter().map(|a| a.id).collect::<Vec<_>>(), ["claude-code", "antigravity", "codex", "opencode", "pi", "copilot", "grok", "kimi", "mistral-vibe", "droid", "hermes"]);
        assert_eq!(s.agents[0].install_cmd, "npm install -g @anthropic-ai/claude-code");
        assert!(s.agents.iter().all(|a| !a.install_cmd.is_empty() || !cfg!(windows)), "every CLI installs from the app");
        assert!(s.agents.iter().all(|a| (a.status == Status::Missing) != a.installed));
        assert!(setup_argv("nope").is_err());
    }

    #[test]
    fn setup_lines_install_with_npm_or_the_agents_own_installer() {
        let home = Path::new("/h");
        let claude = catalog::get("claude-code").unwrap();
        assert_eq!(setup_line(claude, true, true, Some(home)).unwrap(), ["cmd.exe", "/c", "claude"]);
        assert_eq!(setup_line(claude, false, false, Some(home)).unwrap(), ["sh", "-c", "npm install -g @anthropic-ai/claude-code && claude"]);
        let hermes = catalog::get("hermes").unwrap();
        let w = setup_line(hermes, false, true, Some(home)).unwrap();
        assert_eq!(w[0], "powershell.exe");
        assert!(w[5].starts_with("iex (irm https://raw.githubusercontent.com/NousResearch/hermes-agent/main/scripts/install.ps1); if ($?) { $env:Path = '"), "{}", w[5]);
        assert!(w[5].ends_with("' + $env:Path; hermes setup }"), "{}", w[5]);
        let u = setup_line(hermes, false, false, Some(home)).unwrap();
        assert!(u[2].starts_with("curl -fsSL ") && u[2].ends_with("\"$PATH\" hermes setup"), "{}", u[2]);
        // grok has no installer here outside Windows; Antigravity is an app
        assert!(setup_line(catalog::get("grok").unwrap(), false, false, Some(home)).is_err());
        let agy = setup_line(catalog::get("antigravity").unwrap(), false, true, Some(home)).unwrap();
        assert!(agy[5].starts_with("winget install -e --id Google.AntigravityCLI ") && agy[5].ends_with("+ $env:Path; agy }"), "{}", agy[5]);
        let agy = setup_line(catalog::get("antigravity").unwrap(), false, false, Some(home)).unwrap();
        assert!(agy[2].starts_with("curl -fsSL https://antigravity.google/cli/install.sh | bash && "), "{}", agy[2]);
        assert!(setup_line(catalog::get("mistral-vibe").unwrap(), false, true, Some(home)).unwrap()[5].starts_with("uv tool install"));
    }

    #[test]
    fn a_login_check_exit_code_decides() {
        assert_eq!(login_from_exit(Some(0), true), Some(true));
        assert_eq!(login_from_exit(Some(1), true), Some(false));
        assert_eq!(login_from_exit(None, true), None);
        // a check that covers only one place of the login: 0 counts, anything else says nothing
        assert_eq!(login_from_exit(Some(0), false), Some(true));
        assert_eq!(login_from_exit(Some(1), false), None);
        let check = LoginCheck { bin: None, args: &["status"], says_out: true };
        assert_eq!(login_check(&["maestro-no-such-binary".into()], &check), None);
        // the agent's own CLI, or another program; one that isn't installed asks nothing
        let own = vec!["C:/a/codex.exe".to_string()];
        assert_eq!(login_check_argv(&check, &own), Some(own.clone()));
        assert_eq!(login_check_argv(&LoginCheck { bin: Some("maestro-no-such-binary"), ..check }, &own), None);
    }

    /// What this PC's CLIs come out as: `cargo test -- --ignored cli_status_live --nocapture`
    #[test]
    #[ignore]
    fn cli_status_live() {
        let t = Instant::now();
        println!("{}\n{:?}", serde_json::to_string_pretty(&status(false)).unwrap(), t.elapsed());
    }

    #[test]
    fn lists_models_per_agent() {
        let got = parse_models("Fetching available models...\ngemini-4-argon-high\tGemini 4 Argon (High)\nclaude-opus-5-5-low\tClaude Opus 5.5 (Low)\n");
        assert_eq!(got.iter().map(|m| (m.id.as_str(), m.label.as_str())).collect::<Vec<_>>(), [("gemini-4-argon-high", "Gemini 4 Argon (High)"), ("claude-opus-5-5-low", "Claude Opus 5.5 (Low)")]);
        // `opencode models`: an id a line, its own label
        let ids = parse_models("opencode/big-pickle\nanthropic/claude-sonnet-5-5\n\n");
        assert_eq!(ids.iter().map(|m| (m.id.as_str(), m.label.as_str())).collect::<Vec<_>>(), [("opencode/big-pickle", "opencode/big-pickle"), ("anthropic/claude-sonnet-5-5", "anthropic/claude-sonnet-5-5")]);
        // agy's own setting is its default: by name or id; one it doesn't list is added, not offered
        let by_name = with_default(got.clone(), "Claude Opus 5.5 (Low)");
        assert_eq!(by_name.iter().map(|m| m.default).collect::<Vec<_>>(), [false, true]);
        let other = with_default(got, "Gemini 4 Argon (Medium)");
        assert_eq!((other[0].label.as_str(), other[0].listed, other[0].default, other.len()), ("Gemini 4 Argon (Medium)", false, true, 3));
        // Codex is asked through its app-server (`codex::models`; not here: that starts the CLI)
        assert!(matches!(catalog::get("codex").unwrap().models, Some(Models::Codex)));
        // Claude Code is asked for its own list (not here: that starts the CLI); what it falls back on names no
        // version and has no "default"
        let Some(Models::Claude(fallback)) = &catalog::get("claude-code").unwrap().models else { panic!("Claude Code's models are asked from it") };
        assert_eq!(fallback.to_vec(), [("opus", "Opus"), ("sonnet", "Sonnet"), ("haiku", "Haiku"), ("fable", "Fable")]);
    }

    /// Starts the installed Claude Code and asks it (no model is asked anything, about two seconds):
    /// `cargo test --bin maestro the_installed_claude -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn the_installed_claude_names_its_models() {
        let t = Instant::now();
        let list = crate::claude::models(command(catalog::get("claude-code").unwrap()).unwrap()).unwrap();
        let got = with_efforts(&list);
        println!("{:?}\noffered: {:?}\n{:?}", list, got.iter().filter(|m| m.listed).map(|m| (&m.id, &m.label)).collect::<Vec<_>>(), t.elapsed());
        assert!(got.iter().any(|m| m.listed && m.label.starts_with("Opus ")));
    }

    #[test]
    fn the_newest_of_each_family_is_offered() {
        let list: Vec<(String, String)> = [
            ("default", "Default (recommended)"),
            ("opus", "Opus 5.5"),
            ("claude-fable-5-2", "Fable 5.2"),
            ("sonnet", "Sonnet 5.5"),
            ("haiku", "Haiku 5.5"),
            ("fable", "Fable 5.1"),
            ("claude-opus-5-5", "Opus 5.5"),
            ("claude-haiku-4-5-20251001", "Haiku 4.5"),
            ("claude-opus-5", "Opus 5"),
            ("opus[1m]", "Opus 5.5 (1M context)"),
            ("opusplan", "Opus Plan Mode"),
        ]
        .map(|(a, b)| (a.to_string(), b.to_string()))
        .to_vec();
        let got = offered(&list);
        // every one keeps its name, in the CLI's order
        assert_eq!(got.len(), list.len());
        assert_eq!((got[5].id.as_str(), got[5].label.as_str(), got[5].listed), ("fable", "Fable 5.1", false));
        // offered: the newest of each family, the alias before the full id of the same version; nothing that isn't
        // "<family> <version>"
        let shown: Vec<&str> = got.iter().filter(|m| m.listed).map(|m| m.id.as_str()).collect();
        assert_eq!(shown, ["opus", "claude-fable-5-2", "sonnet", "haiku"]);
        // a newer version later in the list wins; 5.10 is newer than 5.9
        let later = offered(&[("a".into(), "Opus 5.9".into()), ("b".into(), "Opus 5.10".into()), ("c".into(), "Opus 5".into())]);
        assert_eq!(later.iter().filter(|m| m.listed).map(|m| m.id.as_str()).collect::<Vec<_>>(), ["b"]);
        assert!(offered(&[]).is_empty());
        // "default" named by the model it runs keeps that name but is never offered as a model of its own
        let named = offered(&[("default".into(), "Opus 5.5".into()), ("opus".into(), "Opus 5.5".into())]);
        assert_eq!(named.iter().map(|m| (m.id.as_str(), m.label.as_str(), m.listed)).collect::<Vec<_>>(), [("default", "Opus 5.5", false), ("opus", "Opus 5.5", true)]);
        // the default: the offered model of that name; else "default" itself; none for "Default (recommended)"
        assert_eq!(named.iter().map(|m| m.default).collect::<Vec<_>>(), [false, true]);
        let other = offered(&[("default".into(), "Opus 5.5 (1M context)".into()), ("opus".into(), "Opus 5.5".into())]);
        assert_eq!(other.iter().map(|m| m.default).collect::<Vec<_>>(), [true, false]);
        assert!(!got.iter().any(|m| m.default));
    }

    #[test]
    fn an_old_agy_of_the_app_says_to_update_the_app() {
        let agy = catalog::get(crate::antigravity::ID).unwrap();
        let app = Path::new("C:\\Users\\u\\AppData\\Local\\agy\\bin\\agy.exe");
        let winget = Path::new("C:\\Users\\u\\AppData\\Local\\Microsoft\\WinGet\\Links\\agy.exe");
        assert!(agy_app_copy(app) && !agy_app_copy(winget));
        assert!(message(agy, Status::TooOld, Some("1.0.0"), Some(app)).ends_with("Antigravity 앱을 업데이트해 주세요."));
        assert!(!message(agy, Status::TooOld, Some("1.0.0"), Some(winget)).contains("앱을 업데이트"));
        // the CLI installed from Settings comes first, also on the setup terminal's PATH
        assert!(agy.dirs.iter().position(|d| d.contains("WinGet")) < agy.dirs.iter().position(|d| *d == catalog::AGY_APP_DIR));
    }

    #[test]
    fn decides_status() {
        assert_eq!(decide(false, None, Some("2.0.54"), Some(true)), Status::Missing);
        assert_eq!(decide(true, Some("2.0.9"), Some("2.0.54"), Some(true)), Status::TooOld);
        assert_eq!(decide(true, Some("1.9.99"), Some("2.0.0"), Some(false)), Status::TooOld); // too old wins over login
        assert_eq!(decide(true, Some("2.1.302"), Some("2.0.54"), Some(false)), Status::LoginRequired);
        assert_eq!(decide(true, Some("2.1.302"), Some("2.0.54"), Some(true)), Status::Ready);
        // what can't be known doesn't block
        assert_eq!(decide(true, None, Some("2.0.54"), None), Status::Ready);
        assert_eq!(decide(true, Some("0.1.0"), None, Some(true)), Status::Ready);
    }

    #[test]
    fn parses_and_compares_versions() {
        assert_eq!(parse_version("2.1.302 (Claude Code)").as_deref(), Some("2.1.302"));
        assert_eq!(parse_version("1.5.4\n").as_deref(), Some("1.5.4"));
        assert_eq!(parse_version("codex-cli 0.160.0-alpha.3").as_deref(), Some("0.160.0"));
        assert_eq!(parse_version("version 12 of 3.4"), None);
        assert!(older("2.0.9", "2.0.54") && older("1.4.12", "2.0.0") && !older("2.0.54", "2.0.54") && !older("2.10.0", "2.9.9"));
    }

    #[test]
    fn finds_windows_executables_before_shims() {
        let d = temp("find");
        let (a, b) = (d.join("a"), d.join("b"));
        std::fs::create_dir_all(&a).unwrap();
        std::fs::create_dir_all(&b).unwrap();
        std::fs::write(a.join("claude"), "#!/bin/sh").unwrap(); // npm's sh shim: never picked on Windows
        std::fs::write(a.join("claude.ps1"), "").unwrap();
        assert_eq!(find_in("claude", [a.clone(), b.clone()], true), None);
        std::fs::write(a.join("claude.cmd"), "").unwrap();
        std::fs::write(b.join("claude.exe"), "").unwrap();
        // the first folder wins, like PATH; within it .exe beats .cmd
        assert_eq!(find_in("claude", [a.clone(), b.clone()], true), Some(a.join("claude.cmd")));
        std::fs::write(a.join("claude.exe"), "").unwrap();
        assert_eq!(find_in("claude", [a.clone(), b.clone()], true), Some(a.join("claude.exe")));
        assert_eq!(find_in("claude", [a.clone()], false), Some(a.join("claude")));
        let _ = std::fs::remove_dir_all(d);
    }

    #[test]
    fn skips_npm_shim_for_package_exe() {
        let d = temp("shim");
        let shim = d.join("claude.cmd");
        std::fs::write(&shim, "").unwrap();
        let s = |p: &Path| p.to_string_lossy().to_string();
        assert_eq!(launcher(&shim, "claude", Some("@anthropic-ai/claude-code")), ["cmd.exe".to_string(), "/c".into(), "call".into(), s(&shim)]);
        let exe = d.join("node_modules").join("@anthropic-ai").join("claude-code").join("bin").join("claude.exe");
        std::fs::create_dir_all(exe.parent().unwrap()).unwrap();
        std::fs::write(&exe, "").unwrap();
        assert_eq!(launcher(&shim, "claude", Some("@anthropic-ai/claude-code")), [s(&exe)]);
        assert_eq!(launcher(&d.join("agy.exe"), "agy", None), [s(&d.join("agy.exe"))]);
        let _ = std::fs::remove_dir_all(d);
    }

    #[test]
    #[cfg(windows)]
    fn runs_shim_with_spaces_and_quoted_args() {
        // a home folder with a space: both the shim path and a later argument get quoted
        let d = temp("sp ace");
        let shim = d.join("echo.cmd");
        std::fs::write(&shim, "@echo off\r\necho [%~1] [%~2] [%~3]\r\n").unwrap();
        let a = launcher(&shim, "echo", None);
        let out = std::process::Command::new(&a[0]).args(&a[1..]).args(["--settings", r"C:\a b\s.json", ""]).output().unwrap();
        assert_eq!(String::from_utf8_lossy(&out.stdout).trim(), r"[--settings] [C:\a b\s.json] []");
        let _ = std::fs::remove_dir_all(d);
    }

    #[test]
    fn reads_login_state_from_files() {
        let home = temp("login");
        let none = |_: &str| false;
        // CODEX_HOME is assumed unset in the test environment
        let dir = home.join(".claude");
        assert_eq!(claude_logged_in(&home, &dir, &none), Some(false));
        assert_eq!(claude_logged_in(&home, &dir, &|k| k == "ANTHROPIC_API_KEY"), Some(true));
        std::fs::create_dir_all(home.join(".claude")).unwrap();
        std::fs::write(home.join(".claude/.credentials.json"), r#"{"mcpOAuth":{}}"#).unwrap();
        assert_eq!(claude_logged_in(&home, &dir, &none), Some(false));
        std::fs::write(home.join(".claude.json"), r#"{"oauthAccount":{"emailAddress":"x"}}"#).unwrap();
        assert_eq!(claude_logged_in(&home, &dir, &none), Some(true));
        // a stale `.claude.json` in the config folder, without an account, doesn't hide the real one
        std::fs::write(home.join(".claude/.claude.json"), r#"{"numStartups":3}"#).unwrap();
        assert_eq!(claude_logged_in(&home, &dir, &none), Some(true));
        std::fs::remove_file(home.join(".claude/.claude.json")).unwrap();
        std::fs::remove_file(home.join(".claude.json")).unwrap();
        std::fs::write(home.join(".claude/.credentials.json"), r#"{"claudeAiOauth":{"refreshToken":"t"}}"#).unwrap();
        assert_eq!(claude_logged_in(&home, &dir, &none), Some(true));
        // CLAUDE_CONFIG_DIR: the tokens and the config file are in that folder
        let cfg = home.join("cfg");
        std::fs::create_dir_all(&cfg).unwrap();
        assert_eq!(claude_logged_in(&home, &cfg, &none), Some(false));
        std::fs::write(cfg.join(".claude.json"), r#"{"oauthAccount":{"emailAddress":"x"}}"#).unwrap();
        assert_eq!(claude_logged_in(&home, &cfg, &none), Some(true));
        std::fs::remove_file(cfg.join(".claude.json")).unwrap();
        std::fs::write(cfg.join(".credentials.json"), r#"{"claudeAiOauth":{"refreshToken":"t"}}"#).unwrap();
        assert_eq!(claude_logged_in(&home, &cfg, &none), Some(true));

        assert_eq!(codex_logged_in(&home, &none), Some(false));
        std::fs::create_dir_all(home.join(".codex")).unwrap();
        std::fs::write(home.join(".codex/config.toml"), "cli_auth_credentials_store = \"keyring\"").unwrap();
        assert_eq!(codex_logged_in(&home, &none), None);
        std::fs::write(home.join(".codex/auth.json"), r#"{"tokens":{"id_token":"t"}}"#).unwrap();
        assert_eq!(codex_logged_in(&home, &none), Some(true));

        // pi: a stored provider, or a provider's key in the environment
        if std::env::var_os("PI_CODING_AGENT_DIR").is_none() {
            assert_eq!(pi_logged_in(&home, &none), Some(false));
            std::fs::create_dir_all(home.join(".pi/agent")).unwrap();
            std::fs::write(home.join(".pi/agent/auth.json"), "{}").unwrap();
            assert_eq!(pi_logged_in(&home, &none), Some(false));
            std::fs::write(home.join(".pi/agent/auth.json"), r#"{"anthropic":{"type":"api_key","key":"k"}}"#).unwrap();
            assert_eq!(pi_logged_in(&home, &none), Some(true));
        }
        assert_eq!(pi_logged_in(Path::new("Z:/nowhere"), &|k: &str| k == "OPENROUTER_API_KEY"), Some(true));
        let _ = std::fs::remove_dir_all(home);
    }
}
