//! Claude Code as a PTY agent: argv, where its transcript lives, and its transcript lines as common events.
//! The transcript is `<config dir>/projects/<cwd slug>/<session id>.jsonl`, one JSON object per line; the config
//! dir is `CLAUDE_CONFIG_DIR`, else `~/.claude`.

use crate::agent::{host_session_env, system_brief, AgentMeta, Files};
use crate::catalog::AgentDef;
use crate::events::{result_text, NoticeKind, RuntimeEvent, TurnOutcome, UserKind};
use crate::runtime::{Launch, LaunchCtx, PtyAgent};
use crate::transcript::{Normalize, TurnTracker};
use serde_json::Value;
use std::ffi::OsStr;
use std::io::Write;
use std::path::{Path, PathBuf};

pub struct ClaudeAgent;
pub static CLAUDE: ClaudeAgent = ClaudeAgent;

/// Claude shortens longer project folder names with a hash, which isn't computed here (`slug_hashed`).
pub const SLUG_MAX: usize = 200;

/// Claude Code's config folder: `env` (`CLAUDE_CONFIG_DIR`) when set and not empty, else `~/.claude`.
pub fn config_dir_from(home: &Path, env: Option<&OsStr>) -> PathBuf {
    env.filter(|v| !v.is_empty()).map(PathBuf::from).unwrap_or_else(|| home.join(".claude"))
}

/// Claude Code's config folder now. Read on every call: the CLI started now reads the same environment.
pub fn config_dir(home: &Path) -> PathBuf {
    config_dir_from(home, std::env::var_os("CLAUDE_CONFIG_DIR").as_deref())
}

/// The project folder name Claude gives `cwd`: every UTF-16 unit that isn't an ASCII letter or digit becomes '-'
/// (JS `replace(/[^a-zA-Z0-9]/g, '-')`: a character outside the BMP, like an emoji, becomes "--").
pub fn project_slug(cwd: &str) -> String {
    cwd.encode_utf16().map(|u| if u < 0x80 && (u as u8).is_ascii_alphanumeric() { u as u8 as char } else { '-' }).collect()
}

/// Claude hashes this folder's name (too long): where its transcripts go can't be computed, only reported (hooks).
pub fn slug_hashed(cwd: &str) -> bool {
    project_slug(cwd).len() > SLUG_MAX
}

/// The transcript of a session started in `cwd`, under the config folder `config`.
pub fn session_file_in(config: &Path, cwd: &str, session_id: &str) -> PathBuf {
    config.join("projects").join(project_slug(cwd)).join(format!("{session_id}.jsonl"))
}

/// Where Claude Code keeps the transcript of a session started in `cwd` (computed; the path Claude reported through
/// its hooks, `AgentMeta::cli_transcript`, goes first: `runtime::transcript_path`). A relative `CLAUDE_CONFIG_DIR`
/// is the CLI's: it runs in the worktree. A hashed slug (`slug_hashed`) isn't handled: that path never exists.
pub fn session_file(home: &Path, cwd: &str, session_id: &str) -> PathBuf {
    // a same-folder worker's key: its folder is where Claude runs
    let cwd = crate::util::folder_of(cwd);
    let dir = config_dir(home);
    let dir = if dir.is_relative() { Path::new(cwd).join(dir) } else { dir };
    session_file_in(&dir, cwd, session_id)
}

/// Fork (docs/features/agents/fork.md): the conversation in `src` copied as a new session of `cwd`, so Claude started
/// there with `--resume <new id>` goes on from it while `src` goes on apart. The id inside its lines is the new one.
pub fn fork_session(src: &Path, home: &Path, cwd: &str) -> Result<String, String> {
    let old = src.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
    let text = std::fs::read_to_string(src).map_err(|e| format!("대화를 읽지 못했어요: {e}"))?;
    let id = new_session_id();
    let dst = session_file(home, cwd, &id);
    if let Some(dir) = dst.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    std::fs::write(&dst, fork_text(&text, &old, &id)).map_err(|e| e.to_string())?;
    Ok(id)
}

/// `text` with session `old`'s id in its lines turned into `new`.
fn fork_text(text: &str, old: &str, new: &str) -> String {
    if old.is_empty() {
        return text.to_string();
    }
    text.replace(&format!("\"sessionId\":\"{old}\""), &format!("\"sessionId\":\"{new}\""))
}

/// Random v4 UUID without a crate: std's RandomState is seeded randomly per instance.
fn new_session_id() -> String {
    use std::collections::hash_map::RandomState;
    use std::hash::BuildHasher;
    let a = RandomState::new().hash_one(std::time::SystemTime::now());
    let b = RandomState::new().hash_one(std::process::id());
    let mut x = ((a as u128) << 64) | b as u128;
    x = (x & !(0xF << 76)) | (0x4 << 76); // version 4
    x = (x & !(0x3 << 62)) | (0x2 << 62); // RFC 4122 variant
    let h = format!("{x:032x}");
    format!("{}-{}-{}-{}-{}", &h[..8], &h[8..12], &h[12..16], &h[16..20], &h[20..])
}

/// Claude Code's arguments after `exe` (what `cli::command` resolved to start it).
fn argv(exe: Vec<String>, meta: &AgentMeta, session_id: &str, resume: bool, settings: &Path, brief_file: &Path) -> Vec<String> {
    let mut a = exe;
    a.extend([if resume { "--resume" } else { "--session-id" }.into(), session_id.into()]);
    a.extend(["--permission-mode".into(), meta.permission_mode.clone()]);
    a.extend(["--settings".into(), settings.to_string_lossy().into()]);
    a.extend(["--append-system-prompt-file".into(), brief_file.to_string_lossy().into()]);
    if let Some(m) = &meta.model {
        a.extend(["--model".into(), m.clone()]);
    }
    if let Some(e) = &meta.effort {
        a.extend(["--effort".into(), e.clone()]);
    }
    a
}

/// The longest one assistant call may take (a summary takes a few seconds).
const ASSIST_LIMIT: std::time::Duration = std::time::Duration::from_secs(30);

/// One cheap Claude call: no tools, MCP, slash commands or settings hooks, a tiny system prompt,
/// nothing saved to disk (≈700 tokens with Haiku, well under a cent).
fn summarize_with_claude(exe: Vec<String>, system: &str, conversation: &str, model: &str) -> Result<String, String> {
    use std::process::{Command, Stdio};
    let mut a = exe;
    a.extend(["-p", "--model", model, "--no-session-persistence", "--setting-sources", "local", "--strict-mcp-config", "--disable-slash-commands", "--tools", "", "--output-format", "json", "--system-prompt", system].map(String::from));
    let mut cmd = Command::new(&a[0]);
    cmd.args(&a[1..]).current_dir(std::env::temp_dir()).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null());
    for k in host_session_env(std::env::vars().map(|(k, _)| k)) {
        cmd.env_remove(k);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    let mut child = cmd.spawn().map_err(|e| format!("요약 실행 실패: {e}"))?;
    child.stdin.take().unwrap().write_all(conversation.as_bytes()).map_err(|e| e.to_string())?; // dropped → EOF
    // (a CLI that hangs is stopped, so calls that gave up waiting, as 음성's AI 정리 does, don't pile up processes)
    let mut stdout = child.stdout.take().unwrap();
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let mut buf = Vec::new();
        let _ = std::io::Read::read_to_end(&mut stdout, &mut buf);
        let _ = tx.send(buf);
    });
    let out = match rx.recv_timeout(ASSIST_LIMIT) {
        Ok(b) => b,
        Err(_) => {
            // the whole tree: started through `cmd.exe /c call claude.cmd`, the real CLI is a grandchild that a
            // plain kill would leave running (and holding the pipe the reader waits on)
            crate::proc::kill_tree(child.id());
            let _ = child.kill();
            let _ = child.wait();
            return Err("보조 모델이 답하지 않아 그만뒀어요".into());
        }
    };
    let _ = child.wait();
    let v: Value = serde_json::from_slice(&out).map_err(|_| "요약 응답을 읽지 못했어요".to_string())?;
    match v["result"].as_str() {
        Some(s) if v["is_error"] != true => Ok(s.trim().to_string()),
        _ => Err("요약 실패".into()),
    }
}

/// What Claude Code is asked for its models: the first message of its stream-json control channel. It answers before
/// any prompt is sent (nothing is asked of a model), then leaves when its input ends.
const MODELS_ASK: &str = "{\"type\":\"control_request\",\"request_id\":\"maestro_models\",\"request\":{\"subtype\":\"initialize\"}}\n";
/// (a start of the CLI takes about two seconds; a CLI that doesn't answer is given up on)
const MODELS_WAIT: std::time::Duration = std::time::Duration::from_secs(12);

/// The models in Claude Code's answer to `MODELS_ASK`: `(value, displayName)` of each, in its order. The `default`
/// entry (what runs when no model is given) is named by the model it stands for: `chosen` (the user's own setting,
/// `configured_model`) when there is one, else the entry with the same `resolvedModel`, else the first part of its
/// description ("Opus 5.5 · Best for …"), else its own name ("Default (recommended)").
fn models_in(stdout: &str, chosen: Option<&str>) -> Vec<(String, String)> {
    let Some(v) = stdout.lines().filter_map(|l| serde_json::from_str::<Value>(l).ok()).find(|v| v["type"] == "control_response") else {
        return vec![];
    };
    let r = &v["response"];
    let raw = if r["response"]["models"].is_array() { &r["response"]["models"] } else { &r["models"] };
    let text = |m: &Value, k: &str| m[k].as_str().map(str::trim).unwrap_or("").to_string();
    // (value, name, resolvedModel, description)
    let all: Vec<(String, String, String, String)> = raw
        .as_array()
        .into_iter()
        .flatten()
        .map(|m| (text(m, "value"), text(m, "displayName"), text(m, "resolvedModel"), text(m, "description")))
        .filter(|(v, n, ..)| !v.is_empty() && !n.is_empty())
        .collect();
    let named = |id: &str| all.iter().find(|(v, _, r, _)| v != "default" && (v == id || r == id)).map(|(_, n, ..)| n.clone());
    all.iter()
        .map(|(v, n, r, d)| {
            if v != "default" {
                return (v.clone(), n.clone());
            }
            let first = d.split(" \u{b7} ").next().unwrap_or("").trim();
            let name = match chosen {
                Some(c) => named(c).unwrap_or_else(|| c.to_string()),
                None => named(r).filter(|_| !r.is_empty()).or_else(|| (!first.is_empty()).then(|| first.to_string())).unwrap_or_else(|| n.clone()),
            };
            (v.clone(), name)
        })
        .collect()
}

/// The reasoning effort each model of `models_in` runs at when it is given none, in the same order: the user's own
/// setting for it (`modelSettings.<model>.effortLevel` in `settings`, by its resolved id or its value), else their
/// `effortLevel`. None when they set nothing: the CLI's own default, which it doesn't say. `chosen`: as in
/// `models_in`, the model "default" stands for.
fn efforts_in(stdout: &str, settings: &Value, chosen: Option<&str>) -> Vec<Option<String>> {
    let Some(v) = stdout.lines().filter_map(|l| serde_json::from_str::<Value>(l).ok()).find(|v| v["type"] == "control_response") else {
        return vec![];
    };
    let r = &v["response"];
    let raw = if r["response"]["models"].is_array() { &r["response"]["models"] } else { &r["models"] };
    let text = |m: &Value, k: &str| m[k].as_str().map(str::trim).unwrap_or("").to_string();
    let all: Vec<(String, String)> = raw
        .as_array()
        .into_iter()
        .flatten()
        .filter(|m| !text(m, "value").is_empty() && !text(m, "displayName").is_empty())
        .map(|m| (text(m, "value"), text(m, "resolvedModel")))
        .collect();
    let level = |key: &str| settings["modelSettings"][key]["effortLevel"].as_str().map(str::trim).filter(|e| !e.is_empty()).map(String::from);
    let own = settings["effortLevel"].as_str().map(str::trim).filter(|e| !e.is_empty()).map(String::from);
    all.iter()
        .map(|(value, resolved)| {
            // "default" runs the user's chosen model when there is one: its resolved id is that entry's
            let (value, resolved) = match chosen.filter(|_| value == "default") {
                Some(c) => all.iter().find(|(v, r)| v != "default" && (v == c || r == c)).map(|(v, r)| (v.as_str(), r.as_str())).unwrap_or((c, c)),
                None => (value.as_str(), resolved.as_str()),
            };
            (!resolved.is_empty()).then(|| level(resolved)).flatten().or_else(|| level(value)).or_else(|| own.clone())
        })
        .collect()
}

/// The model the user gave Claude Code themselves, which it runs when Maestro gives none: `ANTHROPIC_MODEL`, else
/// `model` in its user settings (`<config dir>/settings.json`). (A project's own settings may still name another.)
fn configured_model(settings: &Path, env: Option<String>) -> Option<String> {
    let from_env = env.map(|e| e.trim().to_string()).filter(|e| !e.is_empty());
    from_env.or_else(|| {
        let v: Value = serde_json::from_slice(&std::fs::read(settings).ok()?).ok()?;
        v["model"].as_str().map(str::trim).filter(|m| !m.is_empty()).map(String::from)
    })
}

/// Claude Code's own model list with the names it gives them (which version an alias means depends on the installed
/// CLI and the account): `exe` run headless with no settings, hooks, MCP or slash commands, asked once, nothing
/// saved. Each with the effort it runs at when given none, when the user set one (`efforts_in`).
pub fn models(exe: Vec<String>) -> Result<Vec<(String, String, Option<String>)>, String> {
    use std::io::Read;
    use std::process::{Command, Stdio};
    let mut cmd = Command::new(&exe[0]);
    cmd.args(&exe[1..])
        .args(["-p", "--output-format", "stream-json", "--input-format", "stream-json", "--verbose", "--no-session-persistence", "--setting-sources", "local", "--strict-mcp-config", "--disable-slash-commands"])
        .current_dir(std::env::temp_dir())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    for k in host_session_env(std::env::vars().map(|(k, _)| k)) {
        cmd.env_remove(k);
    }
    let mut child = crate::cli::quiet(&mut cmd).spawn().map_err(|e| format!("모델 목록을 묻지 못했어요: {e}"))?;
    let asked = child.stdin.take().unwrap().write_all(MODELS_ASK.as_bytes()); // dropped → its input ends
    let mut out = child.stdout.take().unwrap();
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let mut s = String::new();
        let _ = out.read_to_string(&mut s);
        let _ = tx.send(s);
    });
    let answer = rx.recv_timeout(MODELS_WAIT);
    let _ = child.kill();
    let _ = child.wait();
    asked.map_err(|e| e.to_string())?;
    let home = std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).map(PathBuf::from).unwrap_or_default();
    let file = config_dir(&home).join("settings.json");
    let chosen = configured_model(&file, std::env::var("ANTHROPIC_MODEL").ok());
    let answer = answer.map_err(|_| "모델 목록을 기다리다 그만뒀어요".to_string())?;
    let settings: Value = std::fs::read(&file).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or(Value::Null);
    let efforts = efforts_in(&answer, &settings, chosen.as_deref());
    Ok(models_in(&answer, chosen.as_deref()).into_iter().enumerate().map(|(i, (v, n))| (v, n, efforts.get(i).cloned().flatten())).collect())
}

impl PtyAgent for ClaudeAgent {
    fn id(&self) -> &'static str {
        "claude-code"
    }

    fn launch(&self, ctx: &LaunchCtx, meta: &mut AgentMeta, files: &Files, exe: Vec<String>) -> Result<Launch, String> {
        let session_id = match &meta.cli_session_id {
            Some(id) => id.clone(),
            None => {
                let id = new_session_id();
                meta.cli_session_id = Some(id.clone());
                crate::agent::remember_conversation(files, meta)?;
                id
            }
        };
        // the path Claude reported last time (hooks) before the computed one
        let session = crate::runtime::transcript_path(self, meta, ctx.home, ctx.worktree, &session_id);
        let settings = files.meta.with_extension("settings.json");
        if ctx.def.features.approval_hook {
            // permission prompts go to the chat view (approval.rs); rewritten each start since the port changes per run
            ctx.approvals.write_settings(&settings, &session_id)?;
            ctx.approvals.register(&session_id, ctx.worktree);
        } else {
            std::fs::write(&settings, "{}").map_err(|e| e.to_string())?;
        }
        // Claude writes the file on the first message; before that the id is still free to claim
        let brief = files.meta.with_extension("brief.md");
        std::fs::write(&brief, system_brief(ctx.home, meta, ctx.worktree)).map_err(|e| e.to_string())?;
        let resumed = session.is_file();
        Ok(Launch { argv: argv(exe, meta, &session_id, resumed, &settings, &brief), transcript: Some(session), resumed, env: vec![] })
    }

    fn transcript(&self, home: &Path, cwd: &str, id: &str) -> PathBuf {
        session_file(home, cwd, id)
    }

    fn normalizer(&self) -> Box<dyn Normalize> {
        Box::new(ClaudeNormalizer::default())
    }

    /// The real argv without the per-worktree parts (session, hook settings, brief).
    fn preview(&self, def: &AgentDef, permission_mode: &str, model: Option<&str>) -> Vec<String> {
        let meta = AgentMeta { permission_mode: permission_mode.into(), model: model.map(String::from), ..Default::default() };
        let mut a = argv(vec![def.bin.into()], &meta, "", false, Path::new(""), Path::new(""));
        a.drain(1..3); // --session-id <id>
        a.retain(|x| !x.is_empty() && x != "--settings" && x != "--append-system-prompt-file");
        a
    }

    fn summarize(&self, exe: Vec<String>, system: &str, input: &str, model: &str) -> Result<String, String> {
        summarize_with_claude(exe, system, input, model)
    }
}

fn between<'a>(s: &'a str, open: &str, close: &str) -> Option<&'a str> {
    let start = s.find(open)? + open.len();
    Some(&s[start..start + s[start..].find(close)?])
}

/// A command's output: stdout and stderr parts, trimmed, the empty ones dropped.
fn output(s: &str, out: &str, err: &str) -> String {
    let parts = [between(s, &format!("<{out}>"), &format!("</{out}>")), between(s, &format!("<{err}>"), &format!("</{err}>"))];
    parts.iter().flatten().map(|t| t.trim()).filter(|t| !t.is_empty()).collect::<Vec<_>>().join("\n")
}

/// Claude Code's own session bookkeeping line types (seen in real transcripts): no conversation, nothing to keep.
/// Any other line type, one a newer Claude adds included, is kept as `unknown` (PRD R3-2).
const BOOKKEEPING: &[&str] = &[
    "attachment",
    "queue-operation",
    "file-history-snapshot",
    "file-history-delta",
    "summary",
    "custom-title",
    "ai-title",
    "agent-name",
    "last-prompt",
    "progress",
    "mode",
    "permission-mode",
    "cost-state",
    "tools-used",
    "session-owner",
    "frame-link",
    "bridge-session",
    "api-request",
    "api-request-blob",
    "api-request-shape",
    "atis-latch",
    "isolation-latch",
    "artifact-autoreact-ledger",
    "artifact-comment-monitor",
];

/// Claude's transcript lines → common events. `user`, `assistant` and `system` lines are conversation; the
/// `BOOKKEEPING` types and meta user lines give nothing; any other line is kept as `unknown`.
/// Ids: turn = the opening line's `promptId` (else its uuid); items = line uuid (`#block` for content blocks);
/// tool calls = `tool_use.id`; a turn the agent opened itself = `a:<uuid>`.
#[derive(Default)]
pub struct ClaudeNormalizer {
    t: TurnTracker,
    /// the time last sent as a `Stamp` (a line of the same second sends none again)
    stamp: Option<i64>,
}

impl Normalize for ClaudeNormalizer {
    fn line(&mut self, e: &Value, line_no: u64, out: &mut Vec<RuntimeEvent>) {
        let uid = e["uuid"].as_str().map(String::from).unwrap_or_else(|| format!("l{line_no}"));
        let before = out.len();
        match e["type"].as_str() {
            Some("assistant") => self.assistant(e, &uid, out),
            Some("user") if e["isMeta"] != true => self.user(e, uid, out),
            // meta user lines: caveats and reminders Claude adds itself
            Some("user") => {}
            Some("system") => self.system(e, uid, out),
            Some(t) if BOOKKEEPING.contains(&t) => {}
            _ => out.push(RuntimeEvent::unknown(self.t.current().map(String::from), "claude", e)),
        }
        // the line's own time, ahead of what it said (the chat shows it under each message)
        let said = out[before..].iter().any(|ev| matches!(ev, RuntimeEvent::UserMessage { .. } | RuntimeEvent::AgentText { .. }));
        if let Some(at) = e["timestamp"].as_str().and_then(crate::usage::parse_rfc3339).filter(|at| said && self.stamp != Some(*at)) {
            self.stamp = Some(at);
            out.insert(before, RuntimeEvent::Stamp { at: at * 1000 });
        }
    }

    fn tracker(&self) -> &TurnTracker {
        &self.t
    }

    fn tracker_mut(&mut self) -> &mut TurnTracker {
        &mut self.t
    }
}

impl ClaudeNormalizer {
    fn prompt(&mut self, e: &Value, uid: String, kind: UserKind, text: String, out: &mut Vec<RuntimeEvent>) {
        let key = e["promptId"].as_str().map(String::from).unwrap_or_else(|| uid.clone());
        let turn_id = self.t.open_user(key, out);
        out.push(RuntimeEvent::UserMessage { turn_id, item_id: uid, kind, text, files: vec![] });
    }

    /// A muted note that ends its turn; one with no turn open gets a turn of its own.
    fn notice(&mut self, uid: String, kind: NoticeKind, text: String, outcome: TurnOutcome, out: &mut Vec<RuntimeEvent>) {
        let turn_id = self.t.ensure(None, || format!("a:{uid}"), out);
        out.push(RuntimeEvent::Notice { turn_id, item_id: uid, kind, text });
        self.t.end(outcome, None, out);
    }

    fn user(&mut self, e: &Value, uid: String, out: &mut Vec<RuntimeEvent>) {
        let c = &e["message"]["content"];
        if let Some(s) = c.as_str() {
            // a slash command typed in the TUI is stored as tagged text
            if let Some(name) = between(s, "<command-name>", "</command-name>") {
                let args = between(s, "<command-args>", "</command-args>").unwrap_or("");
                return self.prompt(e, uid, UserKind::Command, format!("{name} {args}").trim().into(), out);
            }
            // a slash command's output arrives as a user entry, not a system one
            if s.contains("<local-command-stdout>") || s.contains("<local-command-stderr>") {
                let text = output(s, "local-command-stdout", "local-command-stderr");
                if !text.is_empty() {
                    self.notice(uid, NoticeKind::LocalCommand, text, TurnOutcome::Command, out);
                }
                return;
            }
            // `!` bash mode: the command and its output are stored as tagged text too
            if let Some(cmd) = between(s, "<bash-input>", "</bash-input>") {
                return self.prompt(e, uid, UserKind::Shell, format!("!{cmd}"), out);
            }
            if s.contains("<bash-stdout>") || s.contains("<bash-stderr>") {
                let text = output(s, "bash-stdout", "bash-stderr");
                let text = if text.is_empty() { "(출력 없음)".into() } else { text };
                return self.notice(uid, NoticeKind::LocalCommand, text, TurnOutcome::Command, out);
            }
            // "[Request interrupted…" as plain text is what the user typed: still a prompt
            return self.prompt(e, uid, UserKind::Prompt, s.into(), out);
        }
        let blocks: &[Value] = c.as_array().map_or(&[], |a| a.as_slice());
        if blocks.iter().any(|b| b["type"] == "tool_result") {
            for b in blocks {
                if b["type"] != "tool_result" {
                    // a part next to the results (text, image): kept, not shown
                    out.push(RuntimeEvent::unknown(self.t.current().map(String::from), "claude", b));
                    continue;
                }
                let tool_call_id = b["tool_use_id"].as_str().unwrap_or("").to_string();
                let turn_id = self.t.tool_finished(&tool_call_id);
                out.push(RuntimeEvent::ToolFinished { turn_id, tool_call_id, output: result_text(&b["content"]), is_error: b["is_error"] == true });
            }
            return;
        }
        let text = blocks.iter().filter_map(|b| b["text"].as_str()).collect::<Vec<_>>().join("\n");
        if text.starts_with("[Request interrupted") {
            return self.notice(uid, NoticeKind::Interrupted, "중단됨".into(), TurnOutcome::Cancelled, out);
        }
        if !text.trim().is_empty() {
            self.prompt(e, uid, UserKind::Prompt, text, out);
        }
        // an image or other part, next to the text or alone (an image-only prompt): kept, not shown
        for b in blocks.iter().filter(|b| b["text"].as_str().is_none()) {
            out.push(RuntimeEvent::unknown(self.t.current().map(String::from), "claude", b));
        }
    }

    fn assistant(&mut self, e: &Value, uid: &str, out: &mut Vec<RuntimeEvent>) {
        let msg = &e["message"];
        let mid = msg["id"].as_str();
        let turn = self.t.ensure(mid, || format!("a:{uid}"), out);
        let blocks: &[Value] = msg["content"].as_array().map_or(&[], |a| a.as_slice());
        let message_id = || Some(uid.to_string());
        for (i, b) in blocks.iter().enumerate() {
            let item_id = format!("{uid}#{i}");
            let turn_id = turn.clone();
            match b["type"].as_str() {
                Some("text") => out.push(RuntimeEvent::AgentText { turn_id, item_id, message_id: message_id(), text: b["text"].as_str().unwrap_or("").into() }),
                Some("thinking") => out.push(RuntimeEvent::Thinking { turn_id, item_id, message_id: message_id(), text: b["thinking"].as_str().unwrap_or("").into() }),
                Some("tool_use") => {
                    let (id, name) = (b["id"].as_str().unwrap_or(""), b["name"].as_str().unwrap_or("?"));
                    self.t.tool_started(&turn, id, name, &b["input"]);
                    out.push(RuntimeEvent::ToolStarted { turn_id, tool_call_id: id.into(), message_id: message_id(), name: name.into(), input: b["input"].clone() });
                }
                _ => out.push(RuntimeEvent::unknown(Some(turn_id), "claude", b)),
            }
        }
        // a final stop reason ends the turn (end_turn, max_tokens, an API error's stop_sequence, …)
        if let Some(stop) = msg["stop_reason"].as_str().filter(|s| *s != "tool_use") {
            if self.t.current().is_some() {
                let outcome = if e["isApiErrorMessage"] == true {
                    let message = blocks.iter().filter_map(|b| b["text"].as_str()).collect::<Vec<_>>().join("\n");
                    TurnOutcome::Failed { error: e["error"].as_str().unwrap_or("api").into(), message }
                } else {
                    TurnOutcome::Done { stop_reason: stop.into() }
                };
                self.t.end(outcome, mid.map(String::from), out);
            }
        }
    }

    fn system(&mut self, e: &Value, uid: String, out: &mut Vec<RuntimeEvent>) {
        match e["subtype"].as_str() {
            Some("local_command") => {
                let s = e["content"].as_str().unwrap_or("");
                let text = between(s, "<local-command-stdout>", "</local-command-stdout>").unwrap_or(s).trim();
                if !text.is_empty() {
                    self.notice(uid, NoticeKind::LocalCommand, text.into(), TurnOutcome::Command, out);
                }
            }
            // the API call failed and Claude retries: not the end of the turn
            Some("api_error") => {
                let err = &e["error"];
                let message = e["content"].as_str().or(err["message"].as_str()).map(String::from).unwrap_or_else(|| err.to_string());
                out.push(RuntimeEvent::Error { turn_id: self.t.current().map(String::from), kind: "apiRetry".into(), message });
            }
            // hook bookkeeping and timing
            Some("stop_hook_summary") | Some("turn_duration") => {}
            _ => out.push(RuntimeEvent::unknown(self.t.current().map(String::from), "claude", e)),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::events::Initiator;
    use serde_json::json;

    fn run(lines: &[Value]) -> Vec<RuntimeEvent> {
        let mut n = ClaudeNormalizer::default();
        let mut out = vec![];
        for (i, l) in lines.iter().enumerate() {
            n.line(l, i as u64 + 1, &mut out);
        }
        out
    }

    #[test]
    fn session_file_matches_claude_slug() {
        let cwd = "C:/Users/u/.maestro/projects/demo_1a/worktrees/agent-1";
        let p = session_file_in(&config_dir_from(Path::new("/h"), None), cwd, "abc");
        assert_eq!(p, Path::new("/h/.claude/projects/C--Users-u--maestro-projects-demo-1a-worktrees-agent-1/abc.jsonl"));
        // CLAUDE_CONFIG_DIR moves the whole folder
        let p = session_file_in(&config_dir_from(Path::new("/h"), Some(OsStr::new("D:/cfg"))), cwd, "abc");
        assert_eq!(p, Path::new("D:/cfg/projects/C--Users-u--maestro-projects-demo-1a-worktrees-agent-1/abc.jsonl"));
    }

    #[test]
    fn config_dir_follows_claude_config_dir() {
        let h = Path::new("/h");
        assert_eq!(config_dir_from(h, None), Path::new("/h/.claude"));
        assert_eq!(config_dir_from(h, Some(OsStr::new(""))), Path::new("/h/.claude"));
        assert_eq!(config_dir_from(h, Some(OsStr::new("D:/cfg"))), Path::new("D:/cfg"));
    }

    #[test]
    fn slug_matches_claude_rules() {
        // one '-' per UTF-16 unit: a Korean letter is one, an emoji two
        assert_eq!(project_slug("C:/작업/a_b"), "C-----a-b");
        assert_eq!(project_slug("C:/😀x"), "C----x");
        let at = |n: usize| format!("C:/{}", "a".repeat(n - 3));
        assert!(!slug_hashed(&at(SLUG_MAX)));
        assert!(slug_hashed(&at(SLUG_MAX + 1)));
        assert!(slug_hashed(&format!("C:/{}", "작".repeat(SLUG_MAX - 2))));
    }

    #[test]
    fn fork_text_takes_the_new_id() {
        let t = "{\"sessionId\":\"a\",\"x\":\"a\"}
";
        assert_eq!(fork_text(t, "a", "b"), "{\"sessionId\":\"b\",\"x\":\"a\"}
");
    }

    #[test]
    fn fork_session_copies_into_the_new_folder() {
        let tmp = std::env::temp_dir().join(format!("maestro-fork-{}", new_session_id()));
        let src = tmp.join("old.jsonl");
        std::fs::create_dir_all(&tmp).unwrap();
        std::fs::write(&src, "{\"sessionId\":\"old\"}
").unwrap();
        std::env::remove_var("CLAUDE_CONFIG_DIR");
        let id = fork_session(&src, &tmp, "C:/w/fork").unwrap();
        let dst = session_file(&tmp, "C:/w/fork", &id);
        assert_eq!(std::fs::read_to_string(dst).unwrap(), format!("{{\"sessionId\":\"{id}\"}}
"));
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn session_ids_are_v4_uuids() {
        let (a, b) = (new_session_id(), new_session_id());
        assert_ne!(a, b);
        let parts: Vec<_> = a.split('-').map(str::len).collect();
        assert_eq!(parts, [8, 4, 4, 4, 12]);
        assert_eq!(&a[14..15], "4");
        assert!("89ab".contains(&a[19..20]));
    }

    #[test]
    fn the_cli_names_its_own_models() {
        // as Claude Code 2.1.302 answers: other lines first, the answer nested under response.response
        let out = concat!(
            "{\"type\":\"system\",\"subtype\":\"hook_started\"}\n",
            "not json\n",
            "{\"type\":\"control_response\",\"response\":{\"subtype\":\"success\",\"request_id\":\"maestro_models\",\"response\":{\"models\":[",
            "{\"value\":\"default\",\"resolvedModel\":\"claude-fable-5-2\",\"displayName\":\"Default (recommended)\",\"description\":\"Fable 5.2\"},",
            "{\"value\":\"opus\",\"displayName\":\"Opus 5.5\",\"description\":\"Best for everyday, complex tasks\"},",
            "{\"value\":\"nameless\"},",
            "{\"value\":\"claude-fable-5-2\",\"displayName\":\" Fable 5.2 \"}]}}}\n"
        );
        // "default" is named by the model it stands for (here the entry whose value is its resolvedModel)
        assert_eq!(models_in(out, None), [("default".to_string(), "Fable 5.2".to_string()), ("opus".into(), "Opus 5.5".into()), ("claude-fable-5-2".into(), "Fable 5.2".into())]);
        // the user's own model wins; one the list doesn't know is named as given
        assert_eq!(models_in(out, Some("opus"))[0].1, "Opus 5.5");
        assert_eq!(models_in(out, Some("sonnet[1m]"))[0].1, "sonnet[1m]");
        // an older shape (the list right under response), no answer at all
        assert_eq!(models_in("{\"type\":\"control_response\",\"response\":{\"models\":[{\"value\":\"sonnet\",\"displayName\":\"Sonnet 5.5\"}]}}", None), [("sonnet".to_string(), "Sonnet 5.5".to_string())]);
        assert!(models_in("{\"type\":\"result\"}\n", None).is_empty());
        assert!(MODELS_ASK.ends_with('\n') && serde_json::from_str::<Value>(MODELS_ASK.trim()).unwrap()["request"]["subtype"] == "initialize");
    }

    #[test]
    fn the_default_model_is_named_by_what_it_runs() {
        // as Claude Code answered on 2026-11-24: every entry has a resolvedModel, the default's description names it
        let out = concat!(
            "{\"type\":\"control_response\",\"response\":{\"response\":{\"models\":[",
            "{\"value\":\"default\",\"resolvedModel\":\"claude-opus-5-5\",\"displayName\":\"Default (recommended)\",\"description\":\"Opus 5.5 \u{b7} Best for everyday, complex tasks\"},",
            "{\"value\":\"opus\",\"resolvedModel\":\"claude-opus-5-5\",\"displayName\":\"Opus 5.5\"},",
            "{\"value\":\"claude-opus-4-8\",\"resolvedModel\":\"claude-opus-4-8\",\"displayName\":\"Opus 4.8\"}]}}}\n"
        );
        assert_eq!(models_in(out, None)[0], ("default".to_string(), "Opus 5.5".to_string()));
        // a full id the user set is found by its value
        assert_eq!(models_in(out, Some("claude-opus-4-8"))[0].1, "Opus 4.8");
        // no other entry runs it: the description's first part; no description either: its own name
        let alone = "{\"type\":\"control_response\",\"response\":{\"models\":[{\"value\":\"default\",\"resolvedModel\":\"x\",\"displayName\":\"Default\",\"description\":\"Sonnet 5.5 \u{b7} Efficient\"}]}}";
        assert_eq!(models_in(alone, None)[0].1, "Sonnet 5.5");
        assert_eq!(models_in("{\"type\":\"control_response\",\"response\":{\"models\":[{\"value\":\"default\",\"displayName\":\"Default\"}]}}", None)[0].1, "Default");
    }

    #[test]
    fn each_model_runs_at_the_effort_the_user_set() {
        let out = concat!(
            "{\"type\":\"control_response\",\"response\":{\"response\":{\"models\":[",
            "{\"value\":\"default\",\"resolvedModel\":\"claude-opus-5-5\",\"displayName\":\"Default (recommended)\"},",
            "{\"value\":\"opus\",\"resolvedModel\":\"claude-opus-5-5\",\"displayName\":\"Opus 5.5\"},",
            "{\"value\":\"sonnet\",\"resolvedModel\":\"claude-sonnet-5-5\",\"displayName\":\"Sonnet 5.5\"}]}}}\n"
        );
        let per = serde_json::json!({ "modelSettings": { "claude-opus-5-5": { "effortLevel": "low" } } });
        assert_eq!(efforts_in(out, &per, None), [Some("low".to_string()), Some("low".into()), None]);
        // "default" is the chosen model's
        assert_eq!(efforts_in(out, &per, Some("sonnet"))[0], None);
        // one level for every model, a model's own first
        let both = serde_json::json!({ "effortLevel": "high", "modelSettings": { "claude-opus-5-5": { "effortLevel": "low" } } });
        assert_eq!(efforts_in(out, &both, None), [Some("low".to_string()), Some("low".into()), Some("high".into())]);
        assert!(efforts_in(out, &Value::Null, None).iter().all(Option::is_none));
    }

    #[test]
    fn the_users_own_model_is_read_from_env_then_settings() {
        let dir = std::env::temp_dir().join(format!("maestro-claude-model-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("settings.json");
        assert_eq!(configured_model(&file, None), None);
        std::fs::write(&file, "{\"model\": \" sonnet \"}").unwrap();
        assert_eq!(configured_model(&file, None).as_deref(), Some("sonnet"));
        assert_eq!(configured_model(&file, Some("claude-opus-4-8".into())).as_deref(), Some("claude-opus-4-8"));
        assert_eq!(configured_model(&file, Some("  ".into())).as_deref(), Some("sonnet"));
        std::fs::write(&file, "not json").unwrap();
        assert_eq!(configured_model(&file, None), None);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_line_with_a_time_stamps_what_it_says() {
        let mut n = ClaudeNormalizer::default();
        let mut out = vec![];
        let user = |uuid: &str, at: &str, text: &str| json!({ "type": "user", "uuid": uuid, "promptId": uuid, "timestamp": at, "message": { "role": "user", "content": text } });
        n.line(&user("u1", "2026-11-17T01:15:58.123Z", "안녕"), 1, &mut out);
        // the stamp comes first, in ms; then the turn and the message as before
        assert_eq!(out[0], RuntimeEvent::Stamp { at: 1794878158000 });
        assert!(matches!(out[1], RuntimeEvent::TurnStarted { .. }) && matches!(out[2], RuntimeEvent::UserMessage { .. }));
        // a line of the same second sends none again; a later one does; a line without a time sends none
        let n1 = out.len();
        n.line(&user("u2", "2026-11-17T01:15:58.900Z", "둘"), 2, &mut out);
        assert!(!out[n1..].iter().any(|e| matches!(e, RuntimeEvent::Stamp { .. })));
        let n2 = out.len();
        n.line(&user("u3", "2026-11-17T01:16:10.000Z", "셋"), 3, &mut out);
        assert_eq!(out[n2], RuntimeEvent::Stamp { at: 1794878170000 });
        let n3 = out.len();
        n.line(&json!({ "type": "user", "uuid": "u4", "promptId": "u4", "message": { "role": "user", "content": "넷" } }), 4, &mut out);
        assert!(!out[n3..].iter().any(|e| matches!(e, RuntimeEvent::Stamp { .. })));
    }

    #[test]
    fn argv_resumes_or_claims_session() {
        let m = AgentMeta { adapter_id: "claude-code".into(), permission_mode: "acceptEdits".into(), ..Default::default() };
        let s = Path::new("s.json");
        let exe = || vec!["C:/npm/claude.exe".to_string()];
        let a = argv(exe(), &m, "abc", true, s, s);
        assert_eq!(a[0], "C:/npm/claude.exe");
        assert!(a.windows(2).any(|w| w == ["--resume", "abc"]));
        assert!(a.windows(2).any(|w| w == ["--permission-mode", "acceptEdits"]));
        assert!(a.windows(2).any(|w| w == ["--settings", "s.json"]));
        assert!(argv(exe(), &m, "abc", false, s, s).windows(2).any(|w| w == ["--session-id", "abc"]));
        // the model and the reasoning level only when the agent has them set (else the CLI's own defaults)
        assert!(!a.iter().any(|x| x == "--model" || x == "--effort"));
        let set = AgentMeta { model: Some("opus".into()), effort: Some("high".into()), ..m.clone() };
        let a = argv(exe(), &set, "abc", true, s, s);
        assert!(a.windows(2).any(|w| w == ["--model", "opus"]) && a.windows(2).any(|w| w == ["--effort", "high"]));
    }

    /// Real Haiku call (network, ~$0.0002): `cargo test -- --ignored haiku`
    #[test]
    #[ignore]
    fn haiku_summary_live() {
        let exe = crate::cli::command(crate::catalog::get("claude-code").unwrap()).unwrap();
        let s = summarize_with_claude(exe, crate::agent::SUMMARY_PROMPT, "요청: html 보일러플레이트 알려줘\n결과: ```html\n<!doctype html>\n<html lang=\"ko\">\n<head>\n  <meta charset=\"utf-8\">\n  <meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\n  <title>제목</title>\n</head>\n<body>\n</body>\n</html>\n```", "haiku").unwrap();
        assert!(!s.is_empty(), "{s}");
        println!("summary: {s}");
    }

    #[test]
    fn maps_lines_with_ids() {
        let evs = run(&[
            json!({"type": "user", "uuid": "u1", "promptId": "p1", "message": {"content": [{"type": "text", "text": "안녕"}]}}),
            json!({"type": "assistant", "uuid": "a1", "message": {"id": "m1", "content": [{"type": "thinking", "thinking": "음"}, {"type": "tool_use", "id": "toolu_1", "name": "Read", "input": {"f": 1}}], "stop_reason": "tool_use"}}),
            json!({"type": "user", "uuid": "u2", "promptId": "p1", "message": {"content": [{"type": "tool_result", "tool_use_id": "toolu_1", "content": [{"type": "text", "text": "x"}], "is_error": true}]}}),
            json!({"type": "assistant", "uuid": "a2", "message": {"id": "m2", "content": [{"type": "text", "text": "끝"}], "stop_reason": "end_turn"}}),
        ]);
        assert_eq!(evs, [
            RuntimeEvent::TurnStarted { turn_id: "p1".into(), initiator: Initiator::User },
            RuntimeEvent::UserMessage { turn_id: "p1".into(), item_id: "u1".into(), kind: UserKind::Prompt, text: "안녕".into(), files: vec![] },
            RuntimeEvent::Thinking { turn_id: "p1".into(), item_id: "a1#0".into(), message_id: Some("a1".into()), text: "음".into() },
            RuntimeEvent::ToolStarted { turn_id: "p1".into(), tool_call_id: "toolu_1".into(), message_id: Some("a1".into()), name: "Read".into(), input: json!({"f": 1}) },
            RuntimeEvent::ToolFinished { turn_id: "p1".into(), tool_call_id: "toolu_1".into(), output: "x".into(), is_error: true },
            RuntimeEvent::AgentText { turn_id: "p1".into(), item_id: "a2#0".into(), message_id: Some("a2".into()), text: "끝".into() },
            RuntimeEvent::TurnEnded { turn_id: "p1".into(), outcome: TurnOutcome::Done { stop_reason: "end_turn".into() } },
        ]);
        // every turn-scoped event carries its turn
        assert!(evs.iter().all(|e| e.turn_id() == Some("p1")));
    }

    #[test]
    fn commands_notices_and_errors() {
        assert!(run(&[json!({"type": "user", "isMeta": true, "message": {"content": "x"}})]).is_empty());
        assert!(run(&[json!({"type": "queue-operation"})]).is_empty());
        let cmd = run(&[json!({"type": "user", "uuid": "c", "message": {"content": "<command-name>/model</command-name>\n<command-args>opus</command-args>"}})]);
        assert!(matches!(&cmd[1], RuntimeEvent::UserMessage { kind: UserKind::Command, text, turn_id, .. } if text == "/model opus" && turn_id == "c"));
        let bash = run(&[json!({"type": "user", "uuid": "b", "message": {"content": "<bash-input>ls</bash-input>"}}), json!({"type": "user", "uuid": "o", "message": {"content": "<bash-stdout>a.txt\n</bash-stdout><bash-stderr></bash-stderr>"}})]);
        assert!(matches!(&bash[1], RuntimeEvent::UserMessage { kind: UserKind::Shell, text, .. } if text == "!ls"));
        assert!(matches!(&bash[2], RuntimeEvent::Notice { kind: NoticeKind::LocalCommand, text, turn_id, .. } if text == "a.txt" && turn_id == "b"));
        assert!(matches!(&bash[3], RuntimeEvent::TurnEnded { outcome: TurnOutcome::Command, .. }));
        // output with no turn open gets a turn of its own
        let out = run(&[json!({"type": "system", "subtype": "local_command", "uuid": "s", "content": "<local-command-stdout>hi</local-command-stdout>"})]);
        assert!(matches!(&out[..], [RuntimeEvent::TurnStarted { initiator: Initiator::Agent, turn_id, .. }, RuntimeEvent::Notice { .. }, RuntimeEvent::TurnEnded { .. }] if turn_id == "a:s"));
        // Esc
        let esc = run(&[json!({"type": "user", "uuid": "u", "message": {"content": "go"}}), json!({"type": "user", "uuid": "i", "message": {"content": [{"type": "text", "text": "[Request interrupted by user]"}]}})]);
        assert!(matches!(&esc[2], RuntimeEvent::Notice { kind: NoticeKind::Interrupted, text, .. } if text == "중단됨"));
        assert!(matches!(&esc[3], RuntimeEvent::TurnEnded { outcome: TurnOutcome::Cancelled, .. }));
        // an API error fails the turn; a retry notice doesn't end it
        let api = run(&[
            json!({"type": "user", "uuid": "u", "message": {"content": "go"}}),
            json!({"type": "system", "subtype": "api_error", "uuid": "r", "error": {"message": "Connection error."}}),
            json!({"type": "assistant", "uuid": "a", "isApiErrorMessage": true, "error": "rate_limit", "message": {"id": "m", "content": [{"type": "text", "text": "API Error: 429"}], "stop_reason": "stop_sequence"}}),
        ]);
        assert!(matches!(&api[2], RuntimeEvent::Error { kind, message, turn_id: Some(t) } if kind == "apiRetry" && message == "Connection error." && t == "u"));
        assert_eq!(api[4], RuntimeEvent::TurnEnded { turn_id: "u".into(), outcome: TurnOutcome::Failed { error: "rate_limit".into(), message: "API Error: 429".into() } });
        // unknown lines are kept
        let unk = run(&[json!({"type": "system", "subtype": "compact_boundary", "uuid": "x"})]);
        assert!(matches!(&unk[0], RuntimeEvent::Unknown { source, .. } if source == "claude"));
    }

    #[test]
    fn unknown_content_is_kept_not_dropped() {
        // bookkeeping lines give nothing; a line type Claude adds later is kept whole, in the open turn
        assert!(run(&[json!({"type": "file-history-snapshot"}), json!({"type": "custom-title"}), json!({"type": "attachment"})]).is_empty());
        let later = run(&[json!({"type": "user", "uuid": "u", "message": {"content": "hi"}}), json!({"type": "brand-new-line", "x": 1})]);
        assert_eq!(later[2], RuntimeEvent::Unknown { turn_id: Some("u".into()), source: "claude".into(), raw: json!({"type": "brand-new-line", "x": 1}) });
        // an image-only prompt: no prompt, the image kept
        let img = json!({"type": "image", "source": {"type": "base64", "data": "AA"}});
        let only = run(&[json!({"type": "user", "uuid": "i", "message": {"content": [img.clone()]}})]);
        assert_eq!(only, [RuntimeEvent::Unknown { turn_id: None, source: "claude".into(), raw: img.clone() }]);
        // a part next to tool results, in its place
        let res = run(&[
            json!({"type": "user", "uuid": "u", "promptId": "p", "message": {"content": "go"}}),
            json!({"type": "assistant", "uuid": "a", "message": {"id": "m", "content": [{"type": "tool_use", "id": "t", "name": "Read", "input": {}}], "stop_reason": "tool_use"}}),
            json!({"type": "user", "uuid": "r", "promptId": "p", "message": {"content": [{"type": "tool_result", "tool_use_id": "t", "content": "x"}, img.clone()]}}),
        ]);
        assert!(matches!(&res[3..], [RuntimeEvent::ToolFinished { .. }, RuntimeEvent::Unknown { turn_id: Some(t), raw, .. }] if t == "p" && *raw == img));
    }

    #[test]
    fn a_straggler_block_stays_in_its_closed_turn() {
        let evs = run(&[
            json!({"type": "user", "uuid": "u", "promptId": "p", "message": {"content": "hi"}}),
            json!({"type": "assistant", "uuid": "a1", "message": {"id": "m", "content": [{"type": "thinking", "thinking": "."}], "stop_reason": "end_turn"}}),
            json!({"type": "assistant", "uuid": "a2", "message": {"id": "m", "content": [{"type": "text", "text": "답"}], "stop_reason": "end_turn"}}),
        ]);
        assert_eq!(evs.iter().filter(|e| matches!(e, RuntimeEvent::TurnEnded { .. })).count(), 1);
        assert_eq!(evs.iter().filter(|e| matches!(e, RuntimeEvent::TurnStarted { .. })).count(), 1);
        assert!(matches!(evs.last(), Some(RuntimeEvent::AgentText { turn_id, .. }) if turn_id == "p"));
    }
}
