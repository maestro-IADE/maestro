//! Maestro's own record of an ACP session, for an agent whose transcript Maestro can't read (OpenCode keeps its
//! sessions in a database): the ACP runtime writes what the session said as JSON lines (`AcpLog`), and the tail reads
//! them back as common events (`AcpLogNormalizer`), the way it reads Claude's or agy's transcript. Docs:
//! docs/features/agents/agent-adapters.md "자기 기록".
//!
//! One line each, `t` saying what it is:
//! - `{"t":"user","text"}`: a prompt (written as it is sent; from a replay, the session's own)
//! - `{"t":"text","text"}` / `{"t":"thinking","text"}`: a block of the agent's reply, whole (the streamed chunks
//!   are collected and written when the block ends: a tool call, the other channel, the turn's end)
//! - `{"t":"tool","id","name","input"}` and `{"t":"tool_end","id","output","error"}`
//! - `{"t":"end","stop"}` (`end_turn`, `cancelled`, …) or `{"t":"end","error"}`
//!
//! `session/load` replays the whole conversation, turns made in the agent's own TUI included: the log is written
//! again from that replay (`restart`), so it never misses what the terminal did.

use crate::events::{result_text, DeltaChannel, RuntimeEvent, TurnOutcome, UserKind};
use crate::transcript::{Normalize, TurnTracker};
use serde_json::{json, Value};
use std::io::Write;
use std::path::{Path, PathBuf};

/// Where the log of agent `agent_id`'s session `session` lives: `~/.maestro/acp-log/<agent>/<session>.jsonl`.
pub fn path(home: &Path, agent_id: &str, session: &str) -> PathBuf {
    let safe: String = session.chars().map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '_' }).collect();
    home.join(".maestro").join("acp-log").join(agent_id).join(format!("{safe}.jsonl"))
}

/// The brief at the head of a session's first prompt, for an agent with no other way to take it (`Dialect::Generic`):
/// the agent reads it with the prompt, the chat shows the prompt without it (`without_brief`).
pub fn with_brief(brief: &str, text: &str) -> String {
    if brief.trim().is_empty() {
        return text.to_string();
    }
    format!("{BRIEF_OPEN}\n{brief}\n{BRIEF_CLOSE}\n\n{text}")
}

const BRIEF_OPEN: &str = "<maestro-brief>";
const BRIEF_CLOSE: &str = "</maestro-brief>";

/// A prompt as the user wrote it: a brief at its head (`with_brief`, met again in a replay) taken off.
pub fn without_brief(text: &str) -> &str {
    match text.trim_start().strip_prefix(BRIEF_OPEN).and_then(|r| r.split_once(BRIEF_CLOSE)) {
        Some((_, rest)) => rest.trim_start_matches(['\r', '\n']),
        None => text,
    }
}

/// The block being collected: a replayed prompt (its chunks), or a block of the reply on its channel.
enum Block {
    User(String),
    Agent(DeltaChannel, String),
}

/// The writer: appends one line per finished piece, holding the streamed text of the open block.
pub struct AcpLog {
    path: PathBuf,
    open: Option<Block>,
    /// tool calls announced but not written yet: (id, name, input). Their input fills in later updates (OpenCode
    /// gives the command only after the call), so a call is written once it runs or ends.
    pending: Vec<(String, String, Value)>,
    /// a turn was opened by a prompt and not ended yet (a replay's turns end at the next prompt and at the replay's end)
    in_turn: bool,
}

impl AcpLog {
    pub fn new(path: PathBuf) -> AcpLog {
        AcpLog { path, open: None, in_turn: false, pending: vec![] }
    }

    fn write(&self, v: Value) {
        if let Some(dir) = self.path.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(&self.path) {
            let _ = writeln!(f, "{v}");
        }
    }

    /// The log starts over (a `session/load` replays everything).
    pub fn restart(&mut self) {
        self.open = None;
        self.pending.clear();
        self.in_turn = false;
        if let Some(dir) = self.path.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        let _ = std::fs::write(&self.path, "");
    }

    /// The open block, written whole.
    pub fn flush(&mut self) {
        match self.open.take() {
            Some(Block::User(text)) => {
                // a prompt while a turn is open (a replay carries no stop reasons): that turn ended
                if self.in_turn {
                    self.write(json!({ "t": "end", "stop": "end_turn" }));
                }
                self.write(json!({ "t": "user", "text": without_brief(&text) }));
                self.in_turn = true;
            }
            Some(Block::Agent(channel, text)) if !text.trim().is_empty() => {
                let t = if channel == DeltaChannel::Thinking { "thinking" } else { "text" };
                self.write(json!({ "t": t, "text": text }));
            }
            _ => {}
        }
    }

    /// A prompt as it is sent.
    pub fn user(&mut self, text: &str) {
        self.flush();
        self.open = Some(Block::User(text.to_string()));
        self.flush();
    }

    /// A replayed prompt, which comes in chunks too: they join until something else comes.
    pub fn user_chunk(&mut self, text: &str) {
        match &mut self.open {
            Some(Block::User(t)) => t.push_str(text),
            _ => {
                self.flush();
                self.open = Some(Block::User(text.to_string()));
            }
        }
    }

    pub fn chunk(&mut self, channel: DeltaChannel, text: &str) {
        match &mut self.open {
            Some(Block::Agent(c, t)) if *c == channel => t.push_str(text),
            _ => {
                self.flush();
                self.open = Some(Block::Agent(channel, text.to_string()));
            }
        }
    }

    /// A tool call announced: held until it runs (`tool_started`) or ends.
    pub fn tool(&mut self, id: &str, name: &str, input: &Value) {
        self.flush();
        self.pending.push((id.into(), name.into(), input.clone()));
    }

    /// More of a held call's input (its keys over the earlier ones).
    pub fn tool_input(&mut self, id: &str, input: &Value) {
        if let (Some(p), Some(more)) = (self.pending.iter_mut().find(|p| p.0 == id), input.as_object()) {
            if !p.2.is_object() {
                p.2 = json!({});
            }
            for (k, v) in more {
                p.2[k] = v.clone();
            }
        }
    }

    /// A held call runs: written now.
    pub fn tool_started(&mut self, id: &str) {
        self.flush();
        if let Some(i) = self.pending.iter().position(|p| p.0 == id) {
            let (id, name, input) = self.pending.remove(i);
            self.write(json!({ "t": "tool", "id": id, "name": name, "input": input }));
        }
    }

    pub fn tool_end(&mut self, id: &str, output: &str, error: bool) {
        self.tool_started(id);
        self.write(json!({ "t": "tool_end", "id": id, "output": output, "error": error }));
    }

    /// Calls still held when the turn ends: written as they were announced.
    fn flush_tools(&mut self) {
        for (id, name, input) in std::mem::take(&mut self.pending) {
            self.write(json!({ "t": "tool", "id": id, "name": name, "input": input }));
        }
    }

    /// The prompt's response: its stop reason, or the error it failed with.
    pub fn end(&mut self, result: Result<&str, &str>) {
        self.flush();
        self.flush_tools();
        match result {
            Ok(stop) => self.write(json!({ "t": "end", "stop": stop })),
            Err(e) => self.write(json!({ "t": "end", "error": e })),
        }
        self.in_turn = false;
    }

    /// A replay is over: the last replayed turn ended.
    pub fn replay_done(&mut self) {
        self.flush();
        self.flush_tools();
        if self.in_turn {
            self.write(json!({ "t": "end", "stop": "end_turn" }));
            self.in_turn = false;
        }
    }
}

/// The text a `tool_call_update` carries: its content blocks' text, else its raw output.
pub fn tool_output(u: &Value) -> String {
    let parts: Vec<String> = u["content"]
        .as_array()
        .map(|a| {
            a.iter()
                .filter_map(|c| match c["type"].as_str() {
                    Some("content") => Some(result_text(&json!([c["content"].clone()]))),
                    Some("diff") => Some(format!("{} 수정", c["path"].as_str().unwrap_or("파일"))),
                    _ => None,
                })
                .filter(|t| !t.is_empty())
                .collect()
        })
        .unwrap_or_default();
    if !parts.is_empty() {
        return parts.join("\n");
    }
    match &u["rawOutput"] {
        Value::String(s) => s.clone(),
        Value::Null => String::new(),
        v => v["output"].as_str().map(String::from).unwrap_or_else(|| v.to_string()),
    }
}

/// The log's lines as common events.
#[derive(Default)]
pub struct AcpLogNormalizer {
    t: TurnTracker,
}

impl Normalize for AcpLogNormalizer {
    fn line(&mut self, e: &Value, line_no: u64, out: &mut Vec<RuntimeEvent>) {
        let item = format!("acp-{line_no}");
        let text = || e["text"].as_str().unwrap_or("").to_string();
        match e["t"].as_str() {
            Some("user") => {
                let turn_id = self.t.open_user(format!("acp-t{line_no}"), out);
                out.push(RuntimeEvent::UserMessage { turn_id, item_id: item, kind: UserKind::Prompt, text: text(), files: vec![] });
            }
            Some(kind @ ("text" | "thinking")) => {
                let turn_id = self.t.ensure(None, || format!("acp-a{line_no}"), out);
                if kind == "text" {
                    out.push(RuntimeEvent::AgentText { turn_id, item_id: item.clone(), message_id: Some(item), text: text() });
                } else {
                    out.push(RuntimeEvent::Thinking { turn_id, item_id: item.clone(), message_id: Some(item), text: text() });
                }
            }
            Some("tool") => {
                let turn_id = self.t.ensure(None, || format!("acp-a{line_no}"), out);
                let id = e["id"].as_str().unwrap_or(&item).to_string();
                let name = e["name"].as_str().unwrap_or("?");
                self.t.tool_started(&turn_id, &id, name, &e["input"]);
                out.push(RuntimeEvent::ToolStarted { turn_id, tool_call_id: id, message_id: None, name: name.into(), input: e["input"].clone() });
            }
            Some("tool_end") => {
                let tool_call_id = e["id"].as_str().unwrap_or("").to_string();
                let turn_id = self.t.tool_finished(&tool_call_id);
                out.push(RuntimeEvent::ToolFinished { turn_id, tool_call_id, output: e["output"].as_str().unwrap_or("").into(), is_error: e["error"] == true });
            }
            Some("end") => {
                let outcome = match (e["stop"].as_str(), e["error"].as_str()) {
                    (_, Some(err)) => TurnOutcome::Failed { error: "acp".into(), message: err.into() },
                    (Some("cancelled"), _) => TurnOutcome::Cancelled,
                    (Some(stop), _) => TurnOutcome::Done { stop_reason: stop.into() },
                    _ => TurnOutcome::Done { stop_reason: "end_turn".into() },
                };
                self.t.end(outcome, None, out);
            }
            _ => out.push(RuntimeEvent::unknown(self.t.current().map(String::from), "acp-log", e)),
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

    fn lines(path: &Path) -> Vec<Value> {
        std::fs::read_to_string(path).unwrap().lines().map(|l| serde_json::from_str(l).unwrap()).collect()
    }

    fn events(path: &Path) -> Vec<RuntimeEvent> {
        let mut n = AcpLogNormalizer::default();
        let mut out = vec![];
        for (i, l) in lines(path).iter().enumerate() {
            n.line(l, i as u64 + 1, &mut out);
        }
        out
    }

    #[test]
    fn a_session_is_written_whole_and_read_back_as_a_turn() {
        let dir = crate::util::unique_temp_dir("maestro-acp-log");
        let p = path(&dir, "opencode", "ses_a/b");
        assert!(p.ends_with("acp-log/opencode/ses_a_b.jsonl"));
        let mut log = AcpLog::new(p.clone());
        log.restart();
        log.user("고쳐 줘");
        // streamed in pieces, written as one block when the channel turns
        log.chunk(DeltaChannel::Thinking, "생각");
        log.chunk(DeltaChannel::Thinking, " 중");
        log.chunk(DeltaChannel::Text, "봐요");
        log.tool("call_1", "bash", &json!({ "cwd": "/r" }));
        // the command comes after the call, as OpenCode sends it
        log.tool_input("call_1", &json!({ "command": "ls" }));
        log.tool_end("call_1", "a.txt", false);
        log.chunk(DeltaChannel::Text, "끝났어요");
        log.end(Ok("end_turn"));
        let l = lines(&p);
        assert_eq!(l.iter().map(|v| v["t"].as_str().unwrap()).collect::<Vec<_>>(), ["user", "thinking", "text", "tool", "tool_end", "text", "end"]);
        assert_eq!(l[1]["text"], "생각 중");
        assert_eq!(l[3]["input"], json!({ "cwd": "/r", "command": "ls" }));

        let ev = events(&p);
        assert!(matches!(&ev[0], RuntimeEvent::TurnStarted { initiator: Initiator::User, .. }));
        assert!(matches!(&ev[1], RuntimeEvent::UserMessage { text, .. } if text == "고쳐 줘"));
        assert!(matches!(&ev[2], RuntimeEvent::Thinking { text, .. } if text == "생각 중"));
        assert!(matches!(&ev[4], RuntimeEvent::ToolStarted { tool_call_id, name, .. } if tool_call_id == "call_1" && name == "bash"));
        assert!(matches!(&ev[5], RuntimeEvent::ToolFinished { output, is_error: false, .. } if output == "a.txt"));
        assert!(matches!(ev.last(), Some(RuntimeEvent::TurnEnded { outcome: TurnOutcome::Done { .. }, .. })));

        // a replay starts the log over; its turns end at the next prompt and at the replay's end
        log.restart();
        log.user_chunk("하");
        log.user_chunk("나");
        log.chunk(DeltaChannel::Text, "답 하나");
        log.user_chunk("둘");
        log.chunk(DeltaChannel::Text, "답 둘");
        log.replay_done();
        let replayed = events(&p);
        assert_eq!(replayed.iter().filter(|e| matches!(e, RuntimeEvent::TurnEnded { .. })).count(), 2);
        assert!(matches!(&replayed[1], RuntimeEvent::UserMessage { text, .. } if text == "하나"));
        // a failed and a cancelled prompt
        log.user("셋");
        log.end(Err("rate limit"));
        log.user("넷");
        log.end(Ok("cancelled"));
        let ev = events(&p);
        assert!(ev.iter().any(|e| matches!(e, RuntimeEvent::TurnEnded { outcome: TurnOutcome::Failed { message, .. }, .. } if message == "rate limit")));
        assert!(matches!(ev.last(), Some(RuntimeEvent::TurnEnded { outcome: TurnOutcome::Cancelled, .. })));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_brief_rides_the_first_prompt_and_never_shows() {
        let p = with_brief("규칙", "고쳐 줘");
        assert!(p.starts_with("<maestro-brief>\n규칙\n</maestro-brief>"));
        assert_eq!(without_brief(&p), "고쳐 줘");
        assert_eq!(without_brief("그냥"), "그냥");
        assert_eq!(with_brief(" ", "a"), "a");
        // a replayed first prompt is written without it
        let dir = crate::util::unique_temp_dir("maestro-acp-brief");
        let f = path(&dir, "kimi", "s1");
        let mut log = AcpLog::new(f.clone());
        log.restart();
        log.user_chunk(&p[..10]);
        log.user_chunk(&p[10..]);
        log.replay_done();
        assert_eq!(lines(&f)[0]["text"], "고쳐 줘");
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_tool_update_gives_its_text() {
        let u = json!({ "content": [{ "type": "content", "content": { "type": "text", "text": "out" } }, { "type": "diff", "path": "a.rs" }] });
        assert_eq!(tool_output(&u), "out\na.rs 수정");
        assert_eq!(tool_output(&json!({ "rawOutput": { "output": "raw" } })), "raw");
        assert_eq!(tool_output(&json!({ "rawOutput": "s" })), "s");
        assert_eq!(tool_output(&json!({})), "");
    }
}
