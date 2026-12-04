//! Codex (OpenAI's CLI) as an agent (docs/features/agents/codex.md): where it keeps a conversation, its rollout
//! file read into the common events, Maestro's permission modes as its approval policy and sandbox, and its model
//! list. The chat view runs it through `codex app-server` (codex_runtime.rs); the CLI view runs its TUI in a PTY
//! (`launch`), told everything on its command line (`-c` overrides): nothing is written to `~/.codex`.
//!
//! The rollout (`~/.codex/sessions/YYYY/MM/DD/rollout-<time>-<thread id>.jsonl`) is the durable record, as Claude's
//! transcript is under its chat runtime: what the chat, `maestro read`, worker notes and summaries read. Only its
//! `event_msg` lines are read; `response_item` lines are the model's raw input and output (developer instructions,
//! the environment block, the JavaScript `exec` wrappers around commands) and say the same things less plainly.

use crate::agent::{AgentMeta, Files};
use crate::catalog::AgentDef;
use crate::events::{RuntimeEvent, TurnOutcome, UserKind};
use crate::runtime::{Launch, LaunchCtx, PtyAgent};
use crate::transcript::{Normalize, TurnTracker};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, SystemTime};

pub const ID: &str = "codex";

/// Where Codex keeps its state: `CODEX_HOME`, else `~/.codex`.
pub fn home_dir(home: &Path) -> PathBuf {
    std::env::var_os("CODEX_HOME").filter(|v| !v.is_empty()).map(PathBuf::from).unwrap_or_else(|| home.join(".codex"))
}

/// Thread `id`'s rollout file: found under `sessions/` by the id at the end of its name (newest day first). None
/// when there is none yet (Codex writes it with the first turn).
pub fn find_rollout(codex_home: &Path, id: &str) -> Option<PathBuf> {
    let suffix = format!("-{id}.jsonl");
    let sorted_dirs = |p: &Path| -> Vec<PathBuf> {
        let mut v: Vec<PathBuf> = std::fs::read_dir(p).into_iter().flatten().flatten().map(|e| e.path()).filter(|p| p.is_dir()).collect();
        v.sort();
        v.reverse();
        v
    };
    for y in sorted_dirs(&codex_home.join("sessions")) {
        for m in sorted_dirs(&y) {
            for d in sorted_dirs(&m) {
                let hit = std::fs::read_dir(&d).into_iter().flatten().flatten().map(|e| e.path()).find(|p| p.file_name().is_some_and(|n| n.to_string_lossy().ends_with(&suffix)));
                if hit.is_some() {
                    return hit;
                }
            }
        }
    }
    None
}

/// How a Maestro permission mode runs under Codex: (approval policy, sandbox mode, who reviews approvals).
/// 매번 묻기 = asks before every command but the few read-only ones Codex trusts (`untrusted`; under `read-only`
/// with `on-request` the model just says it can't, without asking); 수정 자동 = writes in the folder without asking,
/// asks for the rest; auto = the same with Codex's own reviewer deciding; 전체 허용 = never asks, no sandbox. Plan
/// mode has no Codex counterpart.
pub fn policy(mode: &str) -> (&'static str, &'static str, &'static str) {
    match mode {
        "acceptEdits" => ("on-request", "workspace-write", "user"),
        "auto" => ("on-request", "workspace-write", "auto_review"),
        "bypassPermissions" => ("never", "danger-full-access", "user"),
        _ => ("untrusted", "workspace-write", "user"),
    }
}

/// The sandbox mode as a turn's `sandboxPolicy` (a mode changed while it runs goes with the next turn).
pub fn sandbox_policy(sandbox: &str) -> Value {
    match sandbox {
        "danger-full-access" => json!({ "type": "dangerFullAccess" }),
        "workspace-write" => json!({ "type": "workspaceWrite" }),
        _ => json!({ "type": "readOnly" }),
    }
}

/// `codex app-server`'s `initialize` params: who is asking.
pub fn initialize_params() -> Value {
    json!({ "clientInfo": { "name": "maestro", "title": "Maestro", "version": env!("CARGO_PKG_VERSION") }, "capabilities": { "experimentalApi": true } })
}

/// The models `model/list` answered: (id, name, the default one). Hidden ones left out.
pub fn parse_models(resp: &Value) -> Vec<(String, String, bool)> {
    resp["data"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|m| m["hidden"] != true)
        .filter_map(|m| {
            let id = m["model"].as_str().or(m["id"].as_str())?.to_string();
            let name = m["displayName"].as_str().filter(|s| !s.is_empty()).map(String::from).unwrap_or_else(|| id.clone());
            Some((id, name, m["isDefault"] == true))
        })
        .collect()
}

/// The reasoning effort each model of `parse_models` runs at when given none, in the same order: the user's
/// `model_reasoning_effort` (`config`, Codex's config.toml) for every model, else the model's own default.
pub fn efforts_in(resp: &Value, config: &str) -> Vec<Option<String>> {
    let own = configured_effort(config);
    resp["data"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|m| m["hidden"] != true)
        .filter(|m| m["model"].is_string() || m["id"].is_string())
        .map(|m| own.clone().or_else(|| m["defaultReasoningEffort"].as_str().filter(|e| !e.is_empty()).map(String::from)))
        .collect()
}

/// `model_reasoning_effort` at the top of a config.toml (before any table).
fn configured_effort(config: &str) -> Option<String> {
    config
        .lines()
        .map(str::trim)
        .take_while(|l| !l.starts_with('['))
        .find_map(|l| l.strip_prefix("model_reasoning_effort")?.trim_start().strip_prefix('=').map(|v| v.split('#').next().unwrap_or("").trim().trim_matches('"').to_string()))
        .filter(|e| !e.is_empty())
}

/// Codex's models for this account, asked from a short-lived `codex app-server` (a second or two): (id, name, the
/// default one, the effort it runs at when given none).
pub fn models(exe: &[String]) -> Result<Vec<(String, String, bool, Option<String>)>, String> {
    let mut cmd = std::process::Command::new(&exe[0]);
    cmd.args(&exe[1..]).args(["-c", "approval_policy=\"never\"", "-s", "read-only", "app-server"]);
    let client = crate::acp::Client::spawn(cmd, |_, _| {}, |_| {}).map_err(|e| format!("codex를 실행하지 못했어요: {e}"))?;
    let out = (|| {
        client.request("initialize", initialize_params(), Some(Duration::from_secs(20))).map_err(|e| e.message)?;
        let _ = client.notify("initialized", json!({}));
        let r = client.request("model/list", json!({ "limit": 50, "includeHidden": false }), Some(Duration::from_secs(20))).map_err(|e| e.message)?;
        let home = std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).map(PathBuf::from).unwrap_or_default();
        let config = std::fs::read_to_string(home_dir(&home).join("config.toml")).unwrap_or_default();
        let efforts = efforts_in(&r, &config);
        Ok(parse_models(&r).into_iter().enumerate().map(|(i, (id, name, d))| (id, name, d, efforts.get(i).cloned().flatten())).collect())
    })();
    client.kill();
    out
}

/// When each folder's TUI was last started on a new thread (`launch`), by `same_folder`: the thread it starts is
/// the first rollout written for that folder after it (Codex can't be told an id for a new one).
static LAUNCHED: Mutex<Option<HashMap<String, SystemTime>>> = Mutex::new(None);

/// A folder as compared with a rollout's `cwd`: one separator, no trailing one, case-insensitive on Windows.
fn same_folder(p: &str) -> String {
    let s = p.replace('\\', "/").trim_end_matches('/').to_string();
    if cfg!(windows) {
        s.to_lowercase()
    } else {
        s
    }
}

/// The newest rollout under `codex_home` whose `session_meta` names `folder` and that was written to since `since`
/// (a second of slack for clocks): its thread id. Only the last two days' folders are looked at.
pub fn newest_for(codex_home: &Path, folder: &str, since: SystemTime) -> Option<String> {
    let want = same_folder(folder);
    let since = since - Duration::from_secs(1);
    let sorted_dirs = |p: &Path| -> Vec<PathBuf> {
        let mut v: Vec<PathBuf> = std::fs::read_dir(p).into_iter().flatten().flatten().map(|e| e.path()).filter(|p| p.is_dir()).collect();
        v.sort();
        v.reverse();
        v
    };
    let mut days = vec![];
    'all: for y in sorted_dirs(&codex_home.join("sessions")) {
        for m in sorted_dirs(&y) {
            for d in sorted_dirs(&m) {
                days.push(d);
                if days.len() == 2 {
                    break 'all;
                }
            }
        }
    }
    let mut best: Option<(SystemTime, String)> = None;
    for d in days {
        for f in std::fs::read_dir(&d).into_iter().flatten().flatten().map(|e| e.path()) {
            let name = f.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
            if !name.starts_with("rollout-") || !name.ends_with(".jsonl") {
                continue;
            }
            let Some(at) = std::fs::metadata(&f).and_then(|m| m.modified()).ok().filter(|t| *t >= since) else { continue };
            if best.as_ref().is_some_and(|b| b.0 >= at) {
                continue;
            }
            let Some(first) = std::fs::read_to_string(&f).ok().and_then(|s| s.lines().next().map(String::from)) else { continue };
            let Ok(v) = serde_json::from_str::<Value>(&first) else { continue };
            if v["type"] != "session_meta" || v["payload"]["cwd"].as_str().map(same_folder).as_deref() != Some(want.as_str()) {
                continue;
            }
            if let Some(id) = v["payload"]["id"].as_str() {
                best = Some((at, id.to_string()));
            }
        }
    }
    best.map(|b| b.1)
}

/// `s` as a TOML basic string for a `-c key=value` override. Besides TOML's own escapes, the characters `cmd.exe`
/// would act on (`"` `%` `&` `|` `<` `>` `^`) go as `\uXXXX`, so the value passes a `cmd.exe /c` launcher (an npm
/// shim) unchanged; Codex decodes them.
pub fn toml_str(s: &str) -> String {
    let mut o = String::with_capacity(s.len() + 2);
    o.push('"');
    for c in s.chars() {
        match c {
            '\\' => o.push_str("\\\\"),
            '\n' => o.push_str("\\n"),
            '\r' => o.push_str("\\r"),
            '\t' => o.push_str("\\t"),
            '"' | '%' | '&' | '|' | '<' | '>' | '^' => o.push_str(&format!("\\u{:04X}", c as u32)),
            c if (c as u32) < 0x20 || c as u32 == 0x7f => o.push_str(&format!("\\u{:04X}", c as u32)),
            c => o.push(c),
        }
    }
    o.push('"');
    o
}

/// The folders whose trust lets Codex start without asking: the folder itself and, for a git worktree, its
/// repository's main folder (Codex keys trust by the repository root).
fn trust_roots(folder: &str) -> Vec<String> {
    let mut v = vec![folder.to_string()];
    let mut cmd = std::process::Command::new("git");
    cmd.args(["-C", folder, "rev-parse", "--path-format=absolute", "--git-common-dir"]);
    let common = crate::cli::quiet(&mut cmd).output().ok().filter(|o| o.status.success()).map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string());
    if let Some(root) = common.as_deref().and_then(|d| Path::new(d).parent()).map(|p| p.to_string_lossy().into_owned()) {
        if same_folder(&root) != same_folder(folder) {
            v.push(root);
        }
    }
    v
}

/// The TUI's command line: `exe [resume <id>]` and the `-c` overrides that tell it what the chat runtime's
/// `thread/start` says: the mode (approval policy, sandbox, reviewer), the model and reasoning, the `maestro`
/// environment for its sandboxed commands (`shell_environment_policy.set`, past the default filter that drops
/// `*TOKEN*`), `trusted` for `roots` (no trust question: the project's trust is Maestro's), and last the brief as
/// developer instructions. In-process (`--no-daemon`): the TUI runs in this PTY's environment.
pub fn tui_argv(exe: Vec<String>, meta: &AgentMeta, resume: Option<&str>, brief: &str, env: &[(String, String)], roots: &[String]) -> Vec<String> {
    let mut a = exe;
    if let Some(id) = resume {
        a.extend(["resume".into(), id.into()]);
    }
    let (approval, sandbox, reviewer) = policy(&meta.permission_mode);
    // no "update available" screen: Enter there (the first prompt's) picks "update now" (as Orca)
    a.extend(["--no-daemon".into(), "-c".into(), "check_for_update_on_startup=false".into()]);
    a.extend(["-c".into(), format!("approval_policy={}", toml_str(approval)), "-s".into(), sandbox.into()]);
    if reviewer != "user" {
        a.extend(["-c".into(), format!("approvals_reviewer={}", toml_str(reviewer))]);
    }
    if let Some(m) = meta.model.as_deref().filter(|m| !m.is_empty()) {
        a.extend(["-m".into(), m.into()]);
    }
    if let Some(e) = meta.effort.as_deref().filter(|e| !e.is_empty()) {
        a.extend(["-c".into(), format!("model_reasoning_effort={}", toml_str(e))]);
    }
    for (k, v) in env {
        a.extend(["-c".into(), format!("shell_environment_policy.set.{k}={}", toml_str(v))]);
    }
    if !roots.is_empty() {
        let mut keys: Vec<String> = vec![];
        for r in roots {
            for k in [r.clone(), r.replace('/', "\\"), r.replace('/', "\\").to_lowercase()] {
                if !keys.contains(&k) {
                    keys.push(k);
                }
            }
        }
        let table: Vec<String> = keys.iter().map(|r| format!("{} = {{ trust_level = {} }}", toml_str(r), toml_str("trusted"))).collect();
        a.extend(["-c".into(), format!("projects={{ {} }}", table.join(", "))]);
    }
    a.extend(["-c".into(), format!("developer_instructions={}", toml_str(brief))]);
    a
}

/// An npm shim (`cmd.exe /c call …\codex.cmd`) as the native `codex.exe` it ends up running, when the package has
/// one: no `cmd.exe` between Maestro and the TUI (its 8191-character line would cut the brief).
pub fn native_exe(exe: Vec<String>) -> Vec<String> {
    if !exe.first().is_some_and(|a| a.eq_ignore_ascii_case("cmd.exe")) {
        return exe;
    }
    let Some(dir) = exe.last().and_then(|s| Path::new(s).parent()).map(|d| d.join("node_modules").join("@openai")) else { return exe };
    fn find(p: &Path, depth: u32) -> Option<PathBuf> {
        for e in std::fs::read_dir(p).ok()?.flatten() {
            let path = e.path();
            if path.is_dir() {
                if depth > 0 {
                    if let Some(hit) = find(&path, depth - 1) {
                        return Some(hit);
                    }
                }
            } else if path.file_name().is_some_and(|n| n.eq_ignore_ascii_case("codex.exe")) {
                return Some(path);
            }
        }
        None
    }
    find(&dir, 7).map(|p| vec![p.to_string_lossy().into_owned()]).unwrap_or(exe)
}

/// An attachment that is a picture Codex can look at (sent as a `localImage` input, not a path in the text).
pub fn is_image(path: &str) -> bool {
    let ext = Path::new(path).extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default();
    matches!(ext.as_str(), "png" | "jpg" | "jpeg" | "gif" | "webp")
}

/// `path` as an absolute path: an attachment named from the worktree (the file tree) is under `cwd`.
pub fn absolute(cwd: &str, path: &str) -> String {
    let p = Path::new(path);
    if p.is_absolute() {
        path.to_string()
    } else {
        Path::new(cwd).join(p).to_string_lossy().into_owned()
    }
}

/// What a running command item (`item/started`) runs: the model's own commands (`commandActions`), not the shell
/// line around them, as the rollout's `parsed_cmd` shows it once it ended.
pub fn live_command(item: &Value) -> String {
    let actions: Vec<&str> = item["commandActions"].as_array().into_iter().flatten().filter_map(|a| a["command"].as_str()).collect();
    if !actions.is_empty() {
        return actions.join(" && ");
    }
    match &item["command"] {
        Value::Array(a) => a.last().and_then(Value::as_str).unwrap_or("").to_string(),
        v => v.as_str().unwrap_or("").to_string(),
    }
}

/// The account's default model (`model/list`'s), asked at most once every ten minutes; None when it can't be asked.
pub fn default_model(exe: &[String]) -> Option<String> {
    static KEPT: Mutex<Option<(std::time::Instant, Option<String>)>> = Mutex::new(None);
    let mut kept = KEPT.lock().unwrap_or_else(|e| e.into_inner());
    if let Some((at, m)) = kept.as_ref() {
        if at.elapsed() < Duration::from_secs(600) {
            return m.clone();
        }
    }
    let m = models(exe).ok()?.into_iter().find(|m| m.2).map(|m| m.0);
    *kept = Some((std::time::Instant::now(), m.clone()));
    m
}

pub struct CodexAgent;
pub static CODEX: CodexAgent = CodexAgent;

impl PtyAgent for CodexAgent {
    fn id(&self) -> &'static str {
        ID
    }

    /// Its TUI on the saved thread (`codex resume <id>`), else a new one, found once Codex writes its rollout
    /// (`current_conversation`). The brief, the mode, the model, the `maestro` environment for its sandboxed commands
    /// and the folder's trust go on the command line (`tui_argv`).
    fn launch(&self, ctx: &LaunchCtx, meta: &mut AgentMeta, _files: &Files, exe: Vec<String>) -> Result<Launch, String> {
        let codex = home_dir(ctx.home);
        let folder = crate::util::folder_of(ctx.worktree);
        // a saved thread with no rollout (never got a turn, or deleted): a new one
        let id = meta.cli_session_id.clone().filter(|id| find_rollout(&codex, id).is_some());
        if id.is_none() {
            LAUNCHED.lock().unwrap().get_or_insert_with(HashMap::new).insert(same_folder(folder), SystemTime::now());
        }
        let brief = crate::agent::system_brief(ctx.home, meta, ctx.worktree);
        let env = crate::agent::maestro_env(ctx.home, ctx.worktree, ctx.approvals);
        let exe = native_exe(exe);
        // no model named: the account's default, as the chat runtime does (the user's config may name one this
        // account can't use); the agent's own meta stays as it is
        let mut run = meta.clone();
        if run.model.as_deref().is_none_or(str::is_empty) {
            run.model = default_model(&exe);
        }
        let argv = tui_argv(exe, &run, id.as_deref(), &brief, &env, &trust_roots(folder));
        Ok(Launch { transcript: id.as_ref().and_then(|id| find_rollout(&codex, id)), argv, resumed: id.is_some(), env: vec![] })
    }

    /// The thread the folder's TUI started (`launch`): the newest rollout written for this folder since then.
    fn current_conversation(&self, home: &Path, cwd: &str) -> Option<String> {
        let folder = crate::util::folder_of(cwd);
        let since = *LAUNCHED.lock().unwrap().as_ref()?.get(&same_folder(folder))?;
        newest_for(&home_dir(home), folder, since)
    }

    fn transcript(&self, home: &Path, _cwd: &str, id: &str) -> PathBuf {
        let codex = home_dir(home);
        // not written yet: a path that never matches anything (`find_rollout` finds it once it is there)
        find_rollout(&codex, id).unwrap_or_else(|| codex.join("sessions").join(format!("rollout-pending-{id}.jsonl")))
    }

    fn normalizer(&self) -> Box<dyn Normalize> {
        Box::new(CodexNormalizer::default())
    }

    fn preview(&self, def: &AgentDef, permission_mode: &str, model: Option<&str>) -> Vec<String> {
        let (approval, sandbox, _) = policy(permission_mode);
        let mut a = vec![def.bin.to_string(), "app-server".into(), "-a".into(), approval.into(), "-s".into(), sandbox.into()];
        if let Some(m) = model.filter(|m| !m.is_empty()) {
            a.extend(["-m".into(), m.into()]);
        }
        a
    }

    fn summarize(&self, _exe: Vec<String>, _system: &str, _input: &str, _model: &str) -> Result<String, String> {
        Err("Codex로는 요약하지 않아요".into())
    }
}

/// Which way a rollout writes the user's and the agent's words: as `item_completed` items (newer Codex) or as
/// `user_message` / `agent_message` events (older). A file uses one; the other is ignored so nothing shows twice.
#[derive(Clone, Copy, PartialEq)]
enum Style {
    Items,
    Events,
}

/// A rollout's `event_msg` lines → common events. Turn ids are Codex's own; items keep their ids (a command's
/// `exec-…`, a message's `msg_…`, which the live text's deltas carry too).
#[derive(Default)]
pub struct CodexNormalizer {
    t: TurnTracker,
    style: Option<Style>,
}

/// The text parts of an item's `content` (`[{type: text|Text, text}]`), joined.
fn content_text(v: &Value) -> String {
    v.as_array().into_iter().flatten().filter_map(|c| c["text"].as_str()).collect::<Vec<_>>().join("\n")
}

/// What a command item ran: the parsed command when there is one (not the shell wrapper around it).
fn command_line(item: &Value) -> String {
    let parsed: Vec<&str> = item["parsed_cmd"].as_array().into_iter().flatten().filter_map(|p| p["cmd"].as_str()).collect();
    if !parsed.is_empty() {
        return parsed.join(" && ");
    }
    match &item["command"] {
        Value::Array(a) => a.last().and_then(Value::as_str).unwrap_or("").to_string(),
        v => v.as_str().unwrap_or("").to_string(),
    }
}

impl CodexNormalizer {
    /// Whether words written `style`'s way count in this file (the first way seen wins).
    fn takes(&mut self, style: Style) -> bool {
        *self.style.get_or_insert(style) == style
    }

    fn turn_of(&mut self, p: &Value, line_no: u64, out: &mut Vec<RuntimeEvent>) -> String {
        match p["turn_id"].as_str() {
            Some(id) if self.t.current() == Some(id) => id.to_string(),
            Some(id) if self.t.current().is_none() => self.t.open_user(id.to_string(), out),
            _ => self.t.ensure(None, || format!("codex-l{line_no}"), out),
        }
    }

    fn user(&mut self, turn: Option<&str>, item_id: String, text: &str, line_no: u64, out: &mut Vec<RuntimeEvent>) {
        if text.trim().is_empty() {
            return;
        }
        let key = turn.map(String::from).unwrap_or_else(|| format!("codex-u{line_no}"));
        let turn_id = self.t.open_user(key, out);
        out.push(RuntimeEvent::UserMessage { turn_id, item_id, kind: UserKind::Prompt, text: text.into(), files: vec![] });
    }

    fn tool(&mut self, turn: String, id: &str, name: &str, input: Value, output: String, is_error: bool, out: &mut Vec<RuntimeEvent>) {
        // already shown while it ran (the chat runtime's `item/started`, `LiveTail::live_tool`): only its end now
        if self.t.owner(id).is_none() {
            self.t.tool_started(&turn, id, name, &input);
            out.push(RuntimeEvent::ToolStarted { turn_id: turn, tool_call_id: id.into(), message_id: None, name: name.into(), input });
        }
        let turn_id = self.t.tool_finished(id);
        out.push(RuntimeEvent::ToolFinished { turn_id, tool_call_id: id.into(), output, is_error });
    }

    fn item(&mut self, p: &Value, line_no: u64, out: &mut Vec<RuntimeEvent>) {
        let item = &p["item"];
        let id = item["id"].as_str().map(String::from).unwrap_or_else(|| format!("l{line_no}"));
        match item["type"].as_str().unwrap_or("") {
            "UserMessage" => {
                if self.takes(Style::Items) {
                    self.user(p["turn_id"].as_str(), id, &content_text(&item["content"]), line_no, out);
                }
            }
            "AgentMessage" => {
                if !self.takes(Style::Items) {
                    return;
                }
                let text = content_text(&item["content"]);
                if text.trim().is_empty() {
                    return;
                }
                let turn_id = self.turn_of(p, line_no, out);
                out.push(RuntimeEvent::AgentText { turn_id, item_id: id.clone(), message_id: Some(id), text });
            }
            "Reasoning" => {
                let text = item["summary_text"].as_array().into_iter().flatten().filter_map(Value::as_str).collect::<Vec<_>>().join("\n");
                if !text.trim().is_empty() {
                    let turn_id = self.turn_of(p, line_no, out);
                    out.push(RuntimeEvent::Thinking { turn_id, item_id: id.clone(), message_id: Some(id), text });
                }
            }
            "CommandExecution" => {
                let turn = self.turn_of(p, line_no, out);
                let failed = item["status"] == "failed" || item["exit_code"].as_i64().is_some_and(|c| c != 0);
                let output = item["aggregated_output"].as_str().unwrap_or("").to_string();
                self.tool(turn, &id, "Bash", json!({ "command": command_line(item) }), output, failed, out);
            }
            "FileChange" => {
                let turn = self.turn_of(p, line_no, out);
                let changes = item["changes"].clone();
                let file = changes.as_array().and_then(|a| a.first()).and_then(|c| c["path"].as_str()).unwrap_or("").to_string();
                self.tool(turn, &id, "Edit", json!({ "file_path": file, "changes": changes }), String::new(), item["status"] == "failed", out);
            }
            // reasoning-free bookkeeping items, and anything newer: kept raw so nothing is silently lost
            "" | "ContextCompaction" => {}
            other => {
                let turn = self.turn_of(p, line_no, out);
                self.tool(turn, &id, other, item.clone(), String::new(), item["status"] == "failed", out);
            }
        }
    }
}

impl Normalize for CodexNormalizer {
    fn line(&mut self, v: &Value, line_no: u64, out: &mut Vec<RuntimeEvent>) {
        if v["type"] != "event_msg" {
            return;
        }
        let p = &v["payload"];
        match p["type"].as_str().unwrap_or("") {
            "task_started" | "turn_started" => {
                if let Some(id) = p["turn_id"].as_str() {
                    self.t.open_user(id.to_string(), out);
                }
            }
            "item_completed" => self.item(p, line_no, out),
            "user_message" => {
                if self.takes(Style::Events) {
                    let turn = self.t.current().map(String::from);
                    self.user(turn.as_deref(), format!("l{line_no}"), p["message"].as_str().unwrap_or(""), line_no, out);
                }
            }
            "agent_message" => {
                let text = p["message"].as_str().unwrap_or("");
                if self.takes(Style::Events) && !text.trim().is_empty() {
                    let turn_id = self.t.ensure(None, || format!("codex-l{line_no}"), out);
                    out.push(RuntimeEvent::AgentText { turn_id, item_id: format!("l{line_no}"), message_id: None, text: text.into() });
                }
            }
            // a turn that failed (a model the account can't use, a lost connection) ends with its error
            "task_complete" | "turn_complete" => match p["error"]["message"].as_str().filter(|m| !m.is_empty()) {
                Some(m) => self.t.close_with_notice(TurnOutcome::Failed { error: "codex".into(), message: m.into() }, None, out),
                None => self.t.end(TurnOutcome::Done { stop_reason: "end_turn".into() }, None, out),
            },
            "turn_aborted" => self.t.end(TurnOutcome::Cancelled, None, out),
            _ => {}
        }
    }

    fn tracker(&self) -> &TurnTracker {
        &self.t
    }

    fn tracker_mut(&mut self) -> &mut TurnTracker {
        &mut self.t
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::events::Initiator;

    fn run(lines: &[Value]) -> Vec<RuntimeEvent> {
        let mut n = CodexNormalizer::default();
        let mut out = vec![];
        for (i, l) in lines.iter().enumerate() {
            n.line(l, i as u64 + 1, &mut out);
        }
        out
    }

    fn ev(payload: Value) -> Value {
        json!({ "type": "event_msg", "payload": payload })
    }

    #[test]
    fn reads_a_turn_with_a_command() {
        let evs = run(&[
            json!({ "type": "session_meta", "payload": { "id": "th" } }),
            ev(json!({ "type": "task_started", "turn_id": "t1" })),
            json!({ "type": "response_item", "payload": { "type": "message", "role": "developer" } }),
            ev(json!({ "type": "item_completed", "turn_id": "t1", "item": { "type": "UserMessage", "id": "u1", "content": [{ "type": "text", "text": "핑 해 줘" }] } })),
            ev(json!({ "type": "item_completed", "turn_id": "t1", "item": { "type": "CommandExecution", "id": "exec-1", "command": ["powershell.exe", "-Command", "curl.exe x"], "parsed_cmd": [{ "type": "unknown", "cmd": "curl.exe x" }], "status": "completed", "aggregated_output": "pong", "exit_code": 0 } })),
            ev(json!({ "type": "item_completed", "turn_id": "t1", "item": { "type": "AgentMessage", "id": "msg_1", "content": [{ "type": "Text", "text": "pong이에요" }], "phase": "final_answer" } })),
            ev(json!({ "type": "task_complete", "turn_id": "t1" })),
        ]);
        assert_eq!(evs[0], RuntimeEvent::TurnStarted { turn_id: "t1".into(), initiator: Initiator::User });
        assert!(matches!(&evs[1], RuntimeEvent::UserMessage { turn_id, text, .. } if turn_id == "t1" && text == "핑 해 줘"));
        assert!(matches!(&evs[2], RuntimeEvent::ToolStarted { name, input, .. } if name == "Bash" && input["command"] == "curl.exe x"));
        assert!(matches!(&evs[3], RuntimeEvent::ToolFinished { output, is_error: false, .. } if output == "pong"));
        assert!(matches!(&evs[4], RuntimeEvent::AgentText { item_id, text, .. } if item_id == "msg_1" && text == "pong이에요"));
        assert_eq!(evs[5], RuntimeEvent::TurnEnded { turn_id: "t1".into(), outcome: TurnOutcome::Done { stop_reason: "end_turn".into() } });
        assert_eq!(evs.len(), 6);
    }

    #[test]
    fn older_rollouts_and_interrupts() {
        // the older way: user_message / agent_message events; an item of the other way in the same file is ignored
        let evs = run(&[
            ev(json!({ "type": "task_started", "turn_id": "t1" })),
            ev(json!({ "type": "user_message", "message": "안녕" })),
            ev(json!({ "type": "agent_message", "message": "네" })),
            ev(json!({ "type": "item_completed", "turn_id": "t1", "item": { "type": "AgentMessage", "id": "m", "content": [{ "type": "Text", "text": "네" }] } })),
            ev(json!({ "type": "turn_aborted", "turn_id": "t1" })),
        ]);
        let texts = evs.iter().filter(|e| matches!(e, RuntimeEvent::AgentText { .. })).count();
        assert_eq!(texts, 1);
        assert!(matches!(&evs[1], RuntimeEvent::UserMessage { turn_id, text, .. } if turn_id == "t1" && text == "안녕"));
        assert_eq!(evs.last(), Some(&RuntimeEvent::TurnEnded { turn_id: "t1".into(), outcome: TurnOutcome::Cancelled }));
        // a failed command is an error; an item of an unknown type is still shown as a tool
        let evs = run(&[
            ev(json!({ "type": "task_started", "turn_id": "t2" })),
            ev(json!({ "type": "item_completed", "turn_id": "t2", "item": { "type": "CommandExecution", "id": "e", "command": "ls", "status": "failed", "exit_code": 1 } })),
            ev(json!({ "type": "item_completed", "turn_id": "t2", "item": { "type": "WebSearch", "id": "w", "query": "x" } })),
        ]);
        assert!(matches!(&evs[2], RuntimeEvent::ToolFinished { is_error: true, .. }));
        assert!(matches!(&evs[3], RuntimeEvent::ToolStarted { name, .. } if name == "WebSearch"));
    }

    #[test]
    fn maps_permission_modes() {
        assert_eq!(policy("default"), ("untrusted", "workspace-write", "user"));
        assert_eq!(policy("acceptEdits"), ("on-request", "workspace-write", "user"));
        assert_eq!(policy("auto"), ("on-request", "workspace-write", "auto_review"));
        assert_eq!(policy("bypassPermissions"), ("never", "danger-full-access", "user"));
        assert_eq!(sandbox_policy("workspace-write"), json!({ "type": "workspaceWrite" }));
    }

    #[test]
    fn finds_a_rollout_by_thread_id() {
        let home = std::env::temp_dir().join(format!("maestro-codex-{}", std::process::id()));
        let day = home.join("sessions").join("2026").join("12").join("02");
        std::fs::create_dir_all(&day).unwrap();
        let f = day.join("rollout-2026-12-02T16-37-34-01a2-abcd.jsonl");
        std::fs::write(&f, "").unwrap();
        assert_eq!(find_rollout(&home, "01a2-abcd"), Some(f));
        assert_eq!(find_rollout(&home, "other"), None);
        let _ = std::fs::remove_dir_all(home);
    }

    #[test]
    fn reads_the_model_list() {
        let r = json!({ "data": [{ "id": "gpt-6-luna", "model": "gpt-6-luna", "displayName": "GPT-6 Luna", "isDefault": true }, { "id": "h", "model": "h", "hidden": true }, { "model": "gpt-5.6-terra" }] });
        assert_eq!(parse_models(&r), vec![("gpt-6-luna".into(), "GPT-6 Luna".into(), true), ("gpt-5.6-terra".into(), "gpt-5.6-terra".into(), false)]);
    }

    #[test]
    fn each_model_runs_at_its_default_effort_or_the_users() {
        let r = json!({ "data": [{ "model": "a", "defaultReasoningEffort": "medium" }, { "model": "h", "hidden": true }, { "model": "b" }] });
        assert_eq!(efforts_in(&r, ""), [Some("medium".to_string()), None]);
        let config = "model = \"x\"\nmodel_reasoning_effort = \"high\" # mine\n[profiles.p]\nmodel_reasoning_effort = \"low\"\n";
        assert_eq!(efforts_in(&r, config), [Some("high".to_string()), Some("high".into())]);
        assert_eq!(configured_effort("[t]\nmodel_reasoning_effort = \"low\"\n"), None);
    }

    #[test]
    fn the_tui_is_told_everything_on_its_command_line() {
        // TOML strings: escapes, and what cmd.exe would act on as \u escapes
        assert_eq!(toml_str("a\"b\\c\nd%e&f|g<h>i^j 한"), "\"a\\u0022b\\\\c\\nd\\u0025e\\u0026f\\u007Cg\\u003Ch\\u003Ei\\u005Ej 한\"");
        let meta = AgentMeta { adapter_id: ID.into(), permission_mode: "auto".into(), model: Some("gpt-6-luna".into()), effort: Some("low".into()), ..Default::default() };
        let env = vec![("MAESTRO_TOKEN".to_string(), "t1".to_string())];
        let a = tui_argv(vec!["codex.exe".into()], &meta, Some("th-1"), "brief \"x\"", &env, &["C:/p/wt".into(), "C:/p".into()]);
        let line = a.join(" ");
        assert!(line.starts_with("codex.exe resume th-1 --no-daemon -c check_for_update_on_startup=false"), "{line}");
        assert!(line.contains("-c approval_policy=\"on-request\" -s workspace-write -c approvals_reviewer=\"auto_review\""), "{line}");
        assert!(line.contains("-m gpt-6-luna -c model_reasoning_effort=\"low\""), "{line}");
        assert!(line.contains("-c shell_environment_policy.set.MAESTRO_TOKEN=\"t1\""), "{line}");
        // each folder as given, with backslashes, and lowercased with backslashes (the spelling Codex looks up on Windows)
        let t = |k: &str| format!("{} = {{ trust_level = \"trusted\" }}", toml_str(k));
        let want = ["C:/p/wt", "C:\\p\\wt", "c:\\p\\wt", "C:/p", "C:\\p", "c:\\p"].map(t).join(", ");
        assert!(line.contains(&format!("-c projects={{ {want} }}")), "{line}");
        assert_eq!(a.last().unwrap(), "developer_instructions=\"brief \\u0022x\\u0022\"");
        // 전체 허용: never asks, no sandbox; a new thread has no `resume`
        let meta = AgentMeta { adapter_id: ID.into(), permission_mode: "bypassPermissions".into(), ..Default::default() };
        let line = tui_argv(vec!["codex.exe".into()], &meta, None, "b", &[], &[]).join(" ");
        assert!(line.starts_with("codex.exe --no-daemon") && line.contains("approval_policy=\"never\" -s danger-full-access") && !line.contains("reviewer"), "{line}");
    }

    #[test]
    fn finds_the_thread_a_new_tui_started() {
        let home = std::env::temp_dir().join(format!("maestro-codex-newest-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&home);
        let day = home.join("sessions").join("2026").join("12").join("03");
        std::fs::create_dir_all(&day).unwrap();
        let before = SystemTime::now() - Duration::from_secs(5);
        let meta = |id: &str, cwd: &str| format!("{}\n", json!({ "type": "session_meta", "payload": { "id": id, "cwd": cwd } }));
        std::fs::write(day.join("rollout-2026-12-03T01-00-00-other.jsonl"), meta("other", "C:\\elsewhere")).unwrap();
        std::fs::write(day.join("rollout-2026-12-03T01-00-01-mine.jsonl"), meta("mine", "C:\\Proj\\WT")).unwrap();
        // slashes and a trailing slash don't matter (nor case on Windows, whose folders ignore it); another folder's
        // thread is never it
        assert_eq!(newest_for(&home, "C:/Proj/WT/", before).as_deref(), Some("mine"));
        assert_eq!(newest_for(&home, "c:/proj/wt", before).as_deref(), if cfg!(windows) { Some("mine") } else { None });
        assert_eq!(newest_for(&home, "C:/proj/other", before), None);
        // nothing written since the launch: none yet
        assert_eq!(newest_for(&home, "C:/Proj/WT", SystemTime::now() + Duration::from_secs(60)), None);
        let _ = std::fs::remove_dir_all(&home);
    }

    #[test]
    fn a_command_shown_while_it_ran_is_only_finished_by_the_rollout() {
        let mut n = CodexNormalizer::default();
        let mut out = vec![];
        n.line(&ev(json!({ "type": "task_started", "turn_id": "t1" })), 1, &mut out);
        // what `LiveTail::live_tool` does when the chat runtime sees it start
        n.tracker_mut().tool_started("t1", "exec-1", "Bash", &json!({ "command": "ls" }));
        out.clear();
        n.line(&ev(json!({ "type": "item_completed", "turn_id": "t1", "item": { "type": "CommandExecution", "id": "exec-1", "command": "ls", "status": "completed", "aggregated_output": "a.txt", "exit_code": 0 } })), 2, &mut out);
        assert_eq!(out, vec![RuntimeEvent::ToolFinished { turn_id: "t1".into(), tool_call_id: "exec-1".into(), output: "a.txt".into(), is_error: false }]);
        assert!(is_image("C:/t/paste.PNG") && !is_image("notes.md"));
        assert_eq!(live_command(&json!({ "command": "pwsh -c ls", "commandActions": [{ "command": "ls" }] })), "ls");
    }

    /// The real TUI in a PTY, as the CLI view runs it: its first instruction on the command line, a second one pasted
    /// and sent with Enter as `PtyRuntime::prompt` does, the brief, the `maestro` environment in its sandboxed commands,
    /// no trust question in a folder Codex never saw, and the thread found from its rollout (`newest_for`).
    /// `cargo test codex_tui_live -- --ignored --nocapture`. Leaves no thread behind.
    #[test]
    #[ignore]
    fn codex_tui_live() {
        use portable_pty::{native_pty_system, CommandBuilder, PtySize};
        use std::io::{Read, Write};
        let def = crate::catalog::get(ID).unwrap();
        let exe = native_exe(crate::cli::command(def).expect("codex executable"));
        let home = PathBuf::from(std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME")).unwrap());
        let codex = home_dir(&home);
        let folder = std::env::temp_dir().join(format!("maestro-codex-tui-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&folder);
        std::fs::create_dir_all(&folder).unwrap();
        let _ = std::process::Command::new("git").args(["init", "-q"]).current_dir(&folder).status();
        let cwd = crate::worktree::norm(&folder);
        // as `launch` runs it: the account's default model when the agent names none
        let meta = AgentMeta { adapter_id: ID.into(), permission_mode: "acceptEdits".into(), effort: Some("low".into()), model: default_model(&exe), ..Default::default() };
        println!("model {:?}", meta.model);
        let env = vec![("MAESTRO_AGENT".to_string(), "tui-live-key".to_string())];
        let mut argv = tui_argv(exe, &meta, None, "Always end your answer with the word BANANA.", &env, &trust_roots(&cwd));
        argv.push("Run this PowerShell command once: echo $env:MAESTRO_AGENT . Reply with exactly what it printed.".into());
        let since = SystemTime::now();
        let pair = native_pty_system().openpty(PtySize { rows: 32, cols: 110, pixel_width: 0, pixel_height: 0 }).unwrap();
        let mut cmd = CommandBuilder::new(&argv[0]);
        cmd.args(&argv[1..]);
        cmd.cwd(&folder);
        cmd.env("TERM", "xterm-256color");
        for (k, v) in &env {
            cmd.env(k, v);
        }
        let mut child = pair.slave.spawn_command(cmd).unwrap();
        drop(pair.slave);
        let mut reader = pair.master.try_clone_reader().unwrap();
        let writer = std::sync::Arc::new(std::sync::Mutex::new(pair.master.take_writer().unwrap()));
        let screen = std::sync::Arc::new(std::sync::Mutex::new(Vec::<u8>::new()));
        let (sc, w) = (screen.clone(), writer.clone());
        std::thread::spawn(move || {
            let mut buf = [0u8; 8192];
            while let Ok(n) = reader.read(&mut buf) {
                if n == 0 {
                    break;
                }
                if buf[..n].windows(4).any(|x| x == b"\x1b[6n") {
                    let _ = w.lock().unwrap().write_all(b"\x1b[1;1R");
                }
                sc.lock().unwrap().extend_from_slice(&buf[..n]);
            }
        });
        let tail = |n: usize| {
            let s = screen.lock().unwrap();
            crate::pty::plain(&s[s.len().saturating_sub(n)..])
        };
        // the thread, once its rollout is written
        let start = std::time::Instant::now();
        let id = loop {
            if let Some(id) = newest_for(&codex, &cwd, since) {
                break id;
            }
            assert!(start.elapsed() < Duration::from_secs(90), "no rollout; screen:\n{}", tail(4000));
            let flat: String = tail(6000).chars().filter(|c| !c.is_whitespace()).collect::<String>().to_lowercase();
            assert!(!flat.contains("trustthisfolder"), "asked about trust:\n{}", tail(1500));
            // the user's own hooks waiting for review (a plugin's): what the CLI view leaves to the user; here
            // "continue without trusting" (nothing runs, nothing is saved)
            if flat.ends_with("enterconfirm·escskip") && flat.contains("hooks") {
                println!("hooks to review: continuing without trusting them");
                writer.lock().unwrap().write_all(b"3").unwrap();
                std::thread::sleep(Duration::from_millis(300));
                writer.lock().unwrap().write_all(b"\r").unwrap();
                std::thread::sleep(Duration::from_millis(1500));
            }
            std::thread::sleep(Duration::from_millis(500));
        };
        println!("thread {id}");
        let read = |id: &str| -> Vec<RuntimeEvent> {
            let f = find_rollout(&codex, id).unwrap();
            let mut n = CodexNormalizer::default();
            let mut out = vec![];
            for (i, l) in std::fs::read_to_string(&f).unwrap().lines().enumerate() {
                if let Ok(v) = serde_json::from_str::<Value>(l) {
                    n.line(&v, i as u64 + 1, &mut out);
                }
            }
            out
        };
        let ended = |evs: &[RuntimeEvent]| evs.iter().filter(|e| matches!(e, RuntimeEvent::TurnEnded { .. })).count();
        let wait_turns = |k: usize| {
            let start = std::time::Instant::now();
            loop {
                let evs = read(&id);
                if ended(&evs) >= k {
                    return evs;
                }
                assert!(start.elapsed() < Duration::from_secs(240), "turn {k} never ended; screen:\n{}", tail(4000));
                std::thread::sleep(Duration::from_millis(700));
            }
        };
        let evs = wait_turns(1);
        let said = |evs: &[RuntimeEvent]| evs.iter().filter_map(|e| if let RuntimeEvent::AgentText { text, .. } = e { Some(text.clone()) } else { None }).collect::<Vec<_>>().join(" | ");
        println!("turn 1: {}", said(&evs));
        let shown = tail(200_000);
        let flat: String = shown.chars().filter(|c| !c.is_whitespace()).collect::<String>().to_lowercase();
        assert!(!flat.contains("doyoutrust"), "asked about trust:\n{shown}");
        assert!(said(&evs).contains("tui-live-key"), "the sandboxed command didn't see MAESTRO_AGENT");
        assert!(said(&evs).to_uppercase().contains("BANANA"), "the brief didn't reach it");
        // a second instruction pasted into the composer, then Enter, as the CLI view's prompt does
        std::thread::sleep(Duration::from_millis(1500));
        {
            let mut w = writer.lock().unwrap();
            w.write_all(b"\x1b[200~Reply with the single word PONG.\x1b[201~").unwrap();
            w.flush().unwrap();
        }
        // as `PtyRuntime::prompt` does for Codex: Enter after a pause, and again when it isn't working by then
        std::thread::sleep(Duration::from_millis(400));
        let sent_at = screen.lock().unwrap().len();
        writer.lock().unwrap().write_all(b"\r").unwrap();
        std::thread::sleep(Duration::from_millis(1500));
        let working = {
            let s = screen.lock().unwrap();
            crate::pty::plain(&s[sent_at..]).chars().filter(|c| !c.is_whitespace()).collect::<String>().to_lowercase().contains("esctointerrupt")
        };
        println!("working after the first Enter: {working}");
        if !working {
            writer.lock().unwrap().write_all(b"\r").unwrap();
        }
        let evs = wait_turns(2);
        println!("turn 2: {}", said(&evs));
        assert!(said(&evs).to_uppercase().contains("PONG"), "the pasted prompt wasn't sent:\n{}", tail(3000));
        println!("--- screen tail ---\n{}", tail(1500));
        let _ = child.kill();
        // leave nothing behind: the thread's rollout and the folder
        if let Some(f) = find_rollout(&codex, &id) {
            let _ = std::fs::remove_file(f);
        }
        let _ = std::fs::remove_dir_all(&folder);
    }
}
