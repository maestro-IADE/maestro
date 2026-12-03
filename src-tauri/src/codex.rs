//! Codex (OpenAI's CLI) as an agent (docs/features/agents/codex.md): where it keeps a conversation, its rollout
//! file read into the common events, Maestro's permission modes as its approval policy and sandbox, and its model
//! list. The chat view runs it through `codex app-server` (codex_runtime.rs); there is no terminal view yet.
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
use std::path::{Path, PathBuf};
use std::time::Duration;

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

/// Codex's models for this account, asked from a short-lived `codex app-server` (a second or two).
pub fn models(exe: &[String]) -> Result<Vec<(String, String, bool)>, String> {
    let mut cmd = std::process::Command::new(&exe[0]);
    cmd.args(&exe[1..]).args(["-c", "approval_policy=\"never\"", "-s", "read-only", "app-server"]);
    let client = crate::acp::Client::spawn(cmd, |_, _| {}, |_| {}).map_err(|e| format!("codex를 실행하지 못했어요: {e}"))?;
    let out = (|| {
        client.request("initialize", initialize_params(), Some(Duration::from_secs(20))).map_err(|e| e.message)?;
        let _ = client.notify("initialized", json!({}));
        let r = client.request("model/list", json!({ "limit": 50, "includeHidden": false }), Some(Duration::from_secs(20))).map_err(|e| e.message)?;
        Ok(parse_models(&r))
    })();
    client.kill();
    out
}

pub struct CodexAgent;
pub static CODEX: CodexAgent = CodexAgent;

impl PtyAgent for CodexAgent {
    fn id(&self) -> &'static str {
        ID
    }

    fn launch(&self, _ctx: &LaunchCtx, _meta: &mut AgentMeta, _files: &Files, _exe: Vec<String>) -> Result<Launch, String> {
        Err("Codex는 아직 채팅 보기로만 열려요".into())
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
        self.t.tool_started(&turn, id, name, &input);
        out.push(RuntimeEvent::ToolStarted { turn_id: turn, tool_call_id: id.into(), message_id: None, name: name.into(), input });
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
            "task_complete" | "turn_complete" => self.t.end(TurnOutcome::Done { stop_reason: "end_turn".into() }, None, out),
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
}
