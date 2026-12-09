//! pi (`pi`, @mariozechner/pi-coding-agent): its TUI is the CLI view (the PTY runtime), its rpc mode the chat view
//! (`pi --mode rpc`, pi_runtime.rs). Both write the same session file, which is the record the chat reads.
//! Docs: docs/features/agents/agent-adapters.md, docs/features/agents/pi-chat.md.
//! - session files: `<agent dir>/sessions/--<cwd with / \ : as ->--/<name>.jsonl` (`PI_CODING_AGENT_DIR`, else
//!   `~/.pi/agent`), pi's own tree of entries (docs/session-format.md in the package)
//! - a new agent gets a file of Maestro's naming (`maestro_<id>.jsonl`), given with `--session <path>`: pi writes a
//!   new session there, so Maestro knows the file before pi has written a line. One of pi's own (`<time>_<id>`) is
//!   found by its id.
//! - Maestro's brief: `--append-system-prompt <file>` (a file outside the worktree)
//! - pi never asks before a tool runs; it has no permission modes
//! - the model is `provider/id` (`--model`), the reasoning level pi's thinking level (`--thinking`)

use crate::agent::{system_brief, AgentMeta, Files};
use crate::catalog::AgentDef;
use crate::events::{result_text, RuntimeEvent, TurnOutcome, UserKind};
use crate::runtime::{Launch, LaunchCtx, PtyAgent};
use crate::transcript::{Normalize, TurnTracker};
use serde_json::Value;
use std::path::{Path, PathBuf};

pub const ID: &str = "pi";

pub struct PiAgent;
pub static PI: PiAgent = PiAgent;

fn agent_dir(home: &Path) -> PathBuf {
    std::env::var_os("PI_CODING_AGENT_DIR").filter(|v| !v.is_empty()).map(PathBuf::from).unwrap_or_else(|| home.join(".pi").join("agent"))
}

/// The folder pi keeps `cwd`'s sessions in (its session-manager's `--<path>--`).
pub fn session_dir(home: &Path, cwd: &str) -> PathBuf {
    let trimmed = cwd.strip_prefix(['/', '\\']).unwrap_or(cwd);
    let safe: String = trimmed.chars().map(|c| if matches!(c, '/' | '\\' | ':') { '-' } else { c }).collect();
    agent_dir(home).join("sessions").join(format!("--{safe}--"))
}

/// Session `id`'s file: Maestro's `maestro_<id>.jsonl`, or pi's own `<time>_<id>.jsonl`; the former when neither is
/// there yet (where pi will write it).
pub fn session_file(home: &Path, cwd: &str, id: &str) -> PathBuf {
    let dir = session_dir(home, cwd);
    let ours = dir.join(format!("maestro_{id}.jsonl"));
    if ours.is_file() {
        return ours;
    }
    let tail = format!("_{id}.jsonl");
    std::fs::read_dir(&dir)
        .ok()
        .and_then(|rd| rd.flatten().map(|e| e.path()).find(|p| p.file_name().and_then(|n| n.to_str()).is_some_and(|n| n.ends_with(&tail))))
        .unwrap_or(ours)
}

/// A new session's id: the time in ms and the process, hex (unique enough per machine; pi's own id is in the file).
fn new_id() -> String {
    let ms = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
    format!("{ms:x}{:x}", std::process::id())
}

pub fn argv(exe: Vec<String>, brief: Option<&Path>, session: Option<&Path>, model: Option<&str>, thinking: Option<&str>) -> Vec<String> {
    let mut a = exe;
    if let Some(b) = brief {
        a.extend(["--append-system-prompt".into(), b.to_string_lossy().into()]);
    }
    if let Some(s) = session {
        a.extend(["--session".into(), s.to_string_lossy().into()]);
    }
    if let Some(m) = model.filter(|m| !m.is_empty()) {
        a.extend(["--model".into(), m.into()]);
    }
    if let Some(t) = thinking.filter(|t| !t.is_empty()) {
        a.extend(["--thinking".into(), t.into()]);
    }
    a
}

/// The chat runtime's argv: `argv` in rpc mode.
pub fn rpc_argv(exe: Vec<String>, brief: &Path, session: &Path, model: Option<&str>, thinking: Option<&str>) -> Vec<String> {
    let mut a = argv(exe, Some(brief), Some(session), model, thinking);
    a.extend(["--mode".into(), "rpc".into()]);
    a
}

/// What a start of pi needs, for either runtime: Maestro's brief written to a file outside the worktree, and the
/// session file (a new agent's id chosen and remembered first). Returns (brief, session file, resumed).
pub fn prepare(home: &Path, worktree: &str, meta: &mut AgentMeta, files: &Files) -> Result<(PathBuf, PathBuf, bool), String> {
    let dir = files.meta.with_extension("brief");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let brief = dir.join("AGENTS.md");
    std::fs::write(&brief, system_brief(home, meta, worktree)).map_err(|e| e.to_string())?;
    let resumed = meta.cli_session_id.is_some();
    if !resumed {
        meta.cli_session_id = Some(new_id());
        crate::agent::remember_conversation(files, meta)?;
    }
    let id = meta.cli_session_id.clone().unwrap_or_default();
    let file = session_file(home, worktree, &id);
    let resumed = resumed && file.is_file();
    Ok((brief, file, resumed))
}

/// `provider/id` → (provider, id); a bare id has no provider.
pub fn model_parts(model: &str) -> Option<(&str, &str)> {
    let (p, id) = model.split_once('/')?;
    (!p.is_empty() && !id.is_empty()).then_some((p, id))
}

/// `pi --list-models`: a table (`provider  model  context  max-out  thinking  images`, padded) → (`provider/model`,
/// "model · provider"). The header and anything else (pi's "No models available…") give nothing.
pub fn parse_models(stdout: &str) -> Vec<(String, String)> {
    stdout
        .lines()
        .filter_map(|l| {
            // columns are padded apart (two spaces or more); a sentence's words are one space apart
            let cols: Vec<&str> = l.split("  ").map(str::trim).filter(|c| !c.is_empty()).collect();
            let (provider, model) = (*cols.first()?, *cols.get(1)?);
            // a row has all six columns; the header is the one row that names them
            (cols.len() >= 6 && provider != "provider").then(|| (format!("{provider}/{model}"), format!("{model} · {provider}")))
        })
        .collect()
}

/// pi's own words for "no provider logged in" (a prompt refused, `--list-models` empty).
pub fn needs_login(text: &str) -> bool {
    let t = text.to_lowercase();
    ["no api key found", "no models available", "no model selected", "use /login"].iter().any(|k| t.contains(k))
}

/// What the chat says when pi has no provider to run a prompt with.
pub const LOGIN_NEEDED: &str = "pi에 로그인된 제공자가 없어요. CLI 보기에서 /login 으로 제공자를 연결해 주세요";

impl PtyAgent for PiAgent {
    fn id(&self) -> &'static str {
        ID
    }

    fn launch(&self, ctx: &LaunchCtx, meta: &mut AgentMeta, files: &Files, exe: Vec<String>) -> Result<Launch, String> {
        let (brief, file, resumed) = prepare(ctx.home, ctx.worktree, meta, files)?;
        let argv = argv(exe, Some(&brief), Some(&file), meta.model.as_deref(), meta.effort.as_deref());
        Ok(Launch { argv, transcript: Some(file), resumed, env: vec![] })
    }

    fn transcript(&self, home: &Path, cwd: &str, id: &str) -> PathBuf {
        session_file(home, cwd, id)
    }

    fn normalizer(&self) -> Box<dyn Normalize> {
        Box::new(PiNormalizer::default())
    }

    fn preview(&self, def: &AgentDef, _permission_mode: &str, model: Option<&str>) -> Vec<String> {
        argv(vec![def.bin.into()], None, None, model, None)
    }

    fn summarize(&self, _exe: Vec<String>, _system: &str, _input: &str, _model: &str) -> Result<String, String> {
        Err("pi로는 요약하지 않아요".into())
    }
}

/// A user message's text: a string, or its text parts.
fn user_text(content: &Value) -> String {
    match content {
        Value::String(s) => s.clone(),
        Value::Array(parts) => parts.iter().filter(|p| p["type"] == "text").filter_map(|p| p["text"].as_str()).collect::<Vec<_>>().join("\n"),
        _ => String::new(),
    }
}

/// pi's session entries -> common events. Read in file order: a branch made with `/tree` shows after the one it left
/// (pi keeps both in the file). Ids: a turn = `pi-t<entry id>` of its prompt (`pi-a<entry id>` when pi starts one);
/// a block = `pi-<entry id>#<i>`; a tool call = pi's own call id.
#[derive(Default)]
pub struct PiNormalizer {
    t: TurnTracker,
}

impl Normalize for PiNormalizer {
    fn line(&mut self, e: &Value, line_no: u64, out: &mut Vec<RuntimeEvent>) {
        let eid = e["id"].as_str().map(String::from).unwrap_or_else(|| line_no.to_string());
        if e["type"] != "message" {
            // the header, model and thinking-level changes, compactions, labels, names: nothing to show
            return;
        }
        let m = &e["message"];
        match m["role"].as_str() {
            Some("user") => {
                let text = user_text(&m["content"]);
                if text.trim().is_empty() {
                    return;
                }
                let turn_id = self.t.open_user(format!("pi-t{eid}"), out);
                out.push(RuntimeEvent::UserMessage { turn_id, item_id: format!("pi-{eid}"), kind: UserKind::Prompt, text, files: vec![] });
            }
            Some("assistant") => {
                let msg = format!("pi-{eid}");
                let turn = self.t.ensure(Some(&msg), || format!("pi-a{eid}"), out);
                for (i, b) in m["content"].as_array().map_or(&[][..], |a| a.as_slice()).iter().enumerate() {
                    let item_id = format!("{msg}#{i}");
                    match b["type"].as_str() {
                        Some("text") if !b["text"].as_str().unwrap_or("").trim().is_empty() => {
                            out.push(RuntimeEvent::AgentText { turn_id: turn.clone(), item_id, message_id: Some(msg.clone()), text: b["text"].as_str().unwrap_or("").into() })
                        }
                        Some("thinking") if !b["thinking"].as_str().unwrap_or("").trim().is_empty() => {
                            out.push(RuntimeEvent::Thinking { turn_id: turn.clone(), item_id, message_id: Some(msg.clone()), text: b["thinking"].as_str().unwrap_or("").into() })
                        }
                        Some("toolCall") => {
                            let id = b["id"].as_str().map(String::from).unwrap_or(item_id);
                            let name = b["name"].as_str().unwrap_or("?");
                            self.t.tool_started(&turn, &id, name, &b["arguments"]);
                            out.push(RuntimeEvent::ToolStarted { turn_id: turn.clone(), tool_call_id: id, message_id: Some(msg.clone()), name: name.into(), input: b["arguments"].clone() });
                        }
                        _ => {}
                    }
                }
                let outcome = match m["stopReason"].as_str() {
                    Some("toolUse") | None => None,
                    Some("aborted") => Some(TurnOutcome::Cancelled),
                    Some("error") => Some(TurnOutcome::Failed { error: "error".into(), message: m["errorMessage"].as_str().unwrap_or("").into() }),
                    Some(stop) => Some(TurnOutcome::Done { stop_reason: stop.into() }),
                };
                if let Some(o) = outcome {
                    self.t.end(o, Some(msg), out);
                }
            }
            Some("toolResult") => {
                let tool_call_id = m["toolCallId"].as_str().unwrap_or("").to_string();
                let turn_id = self.t.tool_finished(&tool_call_id);
                out.push(RuntimeEvent::ToolFinished { turn_id, tool_call_id, output: result_text(&m["content"]), is_error: m["isError"] == true });
            }
            // `!command` runs, extension messages, branch and compaction summaries: not part of the chat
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
    use serde_json::json;

    #[test]
    fn the_session_folder_is_pis() {
        let home = Path::new("H:/h");
        if std::env::var_os("PI_CODING_AGENT_DIR").is_none() {
            assert_eq!(session_dir(home, "C:\\Users\\me\\repo"), home.join(".pi/agent/sessions/--C--Users-me-repo--"));
            assert_eq!(session_dir(home, "/home/me/repo"), home.join(".pi/agent/sessions/--home-me-repo--"));
            // not there yet: Maestro's name, where pi will write it
            assert!(session_file(home, "/r", "abc").ends_with("maestro_abc.jsonl"));
        }
        let a = argv(vec!["pi".into()], Some(Path::new("B")), Some(Path::new("S")), Some("anthropic/claude-sonnet-5-5"), Some("high"));
        assert_eq!(a, ["pi", "--append-system-prompt", "B", "--session", "S", "--model", "anthropic/claude-sonnet-5-5", "--thinking", "high"]);
        let r = rpc_argv(vec!["pi".into()], Path::new("B"), Path::new("S"), Some(""), None);
        assert_eq!(r, ["pi", "--append-system-prompt", "B", "--session", "S", "--mode", "rpc"]);
    }

    #[test]
    fn reads_pis_model_list_and_login_words() {
        let out = "provider   model              context  max-out  thinking  images\nanthropic  claude-sonnet-5-5  1M       64K      yes       yes\nopenai     gpt-5.5            400K     128K     yes       yes\n";
        assert_eq!(parse_models(out), [("anthropic/claude-sonnet-5-5".to_string(), "claude-sonnet-5-5 · anthropic".to_string()), ("openai/gpt-5.5".to_string(), "gpt-5.5 · openai".to_string())]);
        assert!(parse_models("No models available. Use /login to log into a provider via OAuth or API key. See:").is_empty());
        assert_eq!(model_parts("anthropic/claude-sonnet-5-5"), Some(("anthropic", "claude-sonnet-5-5")));
        assert_eq!(model_parts("openrouter/meta/llama"), Some(("openrouter", "meta/llama")));
        assert_eq!(model_parts("sonnet"), None);
        assert!(needs_login("No API key found for the selected model.\n\nUse /login to log into a provider"));
        assert!(!needs_login("rate limited"));
    }

    #[test]
    fn reads_pis_session_entries() {
        let lines = [
            json!({"type": "session", "version": 3, "id": "u", "cwd": "/r"}),
            json!({"type": "message", "id": "a1", "message": {"role": "user", "content": "ls 해 줘"}}),
            json!({"type": "message", "id": "a2", "message": {"role": "assistant", "content": [{"type": "thinking", "thinking": "음"}, {"type": "text", "text": "볼게요"}, {"type": "toolCall", "id": "c1", "name": "bash", "arguments": {"command": "ls"}}], "stopReason": "toolUse"}}),
            json!({"type": "message", "id": "a3", "message": {"role": "toolResult", "toolCallId": "c1", "toolName": "bash", "content": [{"type": "text", "text": "a.txt"}], "isError": false}}),
            json!({"type": "model_change", "id": "a4", "provider": "openai", "modelId": "x"}),
            json!({"type": "message", "id": "a5", "message": {"role": "assistant", "content": [{"type": "text", "text": "a.txt가 있어요"}], "stopReason": "stop"}}),
            json!({"type": "message", "id": "a6", "message": {"role": "user", "content": [{"type": "text", "text": "또"}]}}),
            json!({"type": "message", "id": "a7", "message": {"role": "assistant", "content": [], "stopReason": "error", "errorMessage": "No API key"}}),
        ];
        let mut n = PiNormalizer::default();
        let mut out = vec![];
        for (i, l) in lines.iter().enumerate() {
            n.line(l, i as u64 + 1, &mut out);
        }
        assert_eq!(out[0], RuntimeEvent::TurnStarted { turn_id: "pi-ta1".into(), initiator: Initiator::User });
        assert!(matches!(&out[1], RuntimeEvent::UserMessage { text, .. } if text == "ls 해 줘"));
        assert!(matches!(&out[2], RuntimeEvent::Thinking { text, .. } if text == "음"));
        assert!(matches!(&out[3], RuntimeEvent::AgentText { text, .. } if text == "볼게요"));
        assert!(matches!(&out[4], RuntimeEvent::ToolStarted { tool_call_id, name, .. } if tool_call_id == "c1" && name == "bash"));
        assert!(matches!(&out[5], RuntimeEvent::ToolFinished { output, is_error: false, .. } if output == "a.txt"));
        assert!(matches!(&out[6], RuntimeEvent::AgentText { text, .. } if text == "a.txt가 있어요"));
        assert!(matches!(&out[7], RuntimeEvent::TurnEnded { outcome: TurnOutcome::Done { stop_reason }, .. } if stop_reason == "stop"));
        assert!(matches!(&out[9], RuntimeEvent::UserMessage { text, .. } if text == "또"));
        assert!(matches!(out.last(), Some(RuntimeEvent::TurnEnded { outcome: TurnOutcome::Failed { message, .. }, .. }) if message == "No API key"));
    }
}
