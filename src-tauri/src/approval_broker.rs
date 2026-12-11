//! Permission prompts as a request event and an answer (issue #72, preparing step 5: approvals into the daemon;
//! docs/architecture/daemon-approvals.md).
//!
//! The broker keeps the prompts waiting for an answer. Asking (`ask`) sends `agent://approval` through a `Sink` and
//! gives a `Ticket`; whoever shows it answers by id (`answer`), from any thread, process or connection; the one who
//! asked waits on the ticket (`Ticket::wait`), which ends with `agent://approval-done`. Nothing here knows the Tauri
//! app: today the sink is the app and the answer comes from its `answer_approval` command; in the daemon the sink
//! is its WebSocket clients and the answer an HTTP command, with the same broker.

use crate::events::{Resolution, RuntimeEvent};
use crate::sink::{EmitExt, EventSink};
use serde::Serialize;
use serde_json::Value;
use std::collections::HashMap;
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

/// How often a wait looks whether the asker still waits (`still_waiting`) and whether it timed out.
const POLL: Duration = Duration::from_secs(1);

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Approval {
    pub id: u64,
    pub worktree_path: String,
    pub tool_name: String,
    pub tool_input: Value,
    /// Claude offered an "always allow" rule for this call
    pub can_always: bool,
    /// the turn it was asked in, and the tool call it is about (best effort: Claude's hook doesn't say)
    pub turn_id: Option<String>,
    pub tool_call_id: Option<String>,
    /// "CLI에서 답하기" can be offered: the CLI asks again in its own terminal (PTY hook). An ACP prompt has no
    /// terminal to hand it to.
    pub cli_answer: bool,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct Done {
    id: u64,
    worktree_path: String,
}

/// The user's answer to a permission prompt.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Choice {
    Allow,
    /// allow, and add the rule the agent suggested
    Always,
    Deny,
    /// hand the question back to the CLI's own prompt
    Cli,
}

impl Choice {
    /// "allow" | "always" | "deny"; anything else hands it back to the CLI
    pub fn parse(s: &str) -> Choice {
        match s {
            "allow" => Choice::Allow,
            "always" => Choice::Always,
            "deny" => Choice::Deny,
            _ => Choice::Cli,
        }
    }

    pub fn resolution(self) -> Resolution {
        match self {
            Choice::Allow => Resolution::Allow,
            Choice::Always => Resolution::Always,
            Choice::Deny => Resolution::Deny,
            Choice::Cli => Resolution::Cli,
        }
    }
}

/// A permission prompt, from whichever runtime asks (the PTY runtime's hook, ACP `session/request_permission`).
pub struct ApprovalReq {
    pub tool_name: String,
    pub tool_input: Value,
    pub can_always: bool,
    pub turn_id: Option<String>,
    pub tool_call_id: Option<String>,
    /// see `Approval::cli_answer`
    pub cli_answer: bool,
    /// give up after this long (the hook's own timeout); None = as long as `still_waiting` says (ACP: the agent
    /// waits, and no answer must never become one)
    pub wait_max: Option<Duration>,
}

struct Pending {
    approval: Approval,
    reply: Sender<Choice>,
}

#[derive(Default)]
struct Inner {
    next_id: u64,
    pending: HashMap<u64, Pending>,
}

/// The prompts waiting for an answer. Cheap to clone: clones share them.
#[derive(Clone, Default)]
pub struct Broker {
    inner: Arc<Mutex<Inner>>,
}

/// One prompt asked (`Broker::ask`): wait on it for the answer.
pub struct Ticket {
    broker: Broker,
    sink: Arc<dyn EventSink>,
    approval: Approval,
    wait_max: Option<Duration>,
    rx: Receiver<Choice>,
}

impl Broker {
    pub fn new() -> Broker {
        Broker::default()
    }

    /// Every prompt still waiting (a window that opens shows them).
    pub fn pending(&self) -> Vec<Approval> {
        let mut v: Vec<Approval> = self.inner.lock().unwrap().pending.values().map(|p| p.approval.clone()).collect();
        v.sort_by_key(|a| a.id);
        v
    }

    /// Puts the prompt up: `agent://approval` to `sink`, and `ApprovalRequested` into the agent's chat stream.
    pub fn ask(&self, sink: Arc<dyn EventSink>, worktree_path: &str, req: ApprovalReq) -> Ticket {
        let (tx, rx) = mpsc::channel();
        let approval = {
            let mut inner = self.inner.lock().unwrap();
            inner.next_id += 1;
            let approval = Approval {
                id: inner.next_id,
                worktree_path: worktree_path.into(),
                tool_name: req.tool_name,
                tool_input: req.tool_input,
                can_always: req.can_always,
                turn_id: req.turn_id,
                tool_call_id: req.tool_call_id,
                cli_answer: req.cli_answer,
            };
            inner.pending.insert(approval.id, Pending { approval: approval.clone(), reply: tx });
            approval
        };
        sink.emit("agent://approval", &approval);
        if let Some(e) = crate::stream::emitter(worktree_path) {
            e.push(RuntimeEvent::ApprovalRequested {
                turn_id: approval.turn_id.clone(),
                tool_call_id: approval.tool_call_id.clone(),
                approval_id: approval.id,
                tool_name: approval.tool_name.clone(),
                tool_input: approval.tool_input.clone(),
                can_always: approval.can_always,
            });
        }
        Ticket { broker: self.clone(), sink, approval, wait_max: req.wait_max, rx }
    }

    /// The answer to prompt `id`: "allow" | "always" | "deny" | "cli" (hand it back to the terminal prompt). False
    /// when it isn't waiting (answered already, withdrawn, timed out, an id from before a restart).
    pub fn answer(&self, id: u64, choice: &str) -> bool {
        let Some(p) = self.inner.lock().unwrap().pending.remove(&id) else { return false };
        p.reply.send(Choice::parse(choice)).is_ok()
    }

    /// The prompt was answered somewhere else, in the TUI: the tool call it asked about finished, or (when the
    /// prompt couldn't be matched to a call) its turn ended. Dropping the entry ends its wait as Withdrawn.
    pub fn settle(&self, worktree_path: &str, turn_id: &str, tool_call_id: Option<&str>) {
        let same = |w: &str| w.replace('\\', "/").eq_ignore_ascii_case(&worktree_path.replace('\\', "/"));
        self.inner.lock().unwrap().pending.retain(|_, p| {
            let a = &p.approval;
            let answered = match tool_call_id {
                Some(id) => a.tool_call_id.as_deref() == Some(id),
                None => a.turn_id.as_deref() == Some(turn_id),
            };
            !(answered && same(&a.worktree_path))
        });
    }

    /// `ask`, then `Ticket::wait`: what every runtime's prompt goes through today.
    pub fn request(&self, sink: Arc<dyn EventSink>, worktree_path: &str, req: ApprovalReq, still_waiting: impl Fn() -> bool) -> (Resolution, Option<Choice>) {
        self.ask(sink, worktree_path, req).wait(still_waiting)
    }
}

impl Ticket {
    #[allow(dead_code)] // the daemon answers by it (step 5); tests
    pub fn id(&self) -> u64 {
        self.approval.id
    }

    /// Waits for the answer (`wait_max`, or until `still_waiting` says the agent stopped asking), then takes the
    /// prompt down (`agent://approval-done`, `ApprovalResolved`). The choice is None when nobody chose.
    pub fn wait(self, still_waiting: impl Fn() -> bool) -> (Resolution, Option<Choice>) {
        let start = Instant::now();
        let timed_out = || self.wait_max.is_some_and(|m| start.elapsed() >= m);
        let (resolution, choice) = loop {
            match self.rx.recv_timeout(POLL.min(self.wait_max.unwrap_or(POLL))) {
                Ok(c) => break (c.resolution(), Some(c)),
                Err(RecvTimeoutError::Disconnected) => break (Resolution::Withdrawn, None),
                Err(RecvTimeoutError::Timeout) if timed_out() || !still_waiting() => {
                    self.broker.inner.lock().unwrap().pending.remove(&self.approval.id);
                    break (if timed_out() { Resolution::Timeout } else { Resolution::Withdrawn }, None);
                }
                Err(RecvTimeoutError::Timeout) => {}
            }
        };
        let a = self.approval;
        self.sink.emit("agent://approval-done", Done { id: a.id, worktree_path: a.worktree_path.clone() });
        if let Some(e) = crate::stream::emitter(&a.worktree_path) {
            e.push(RuntimeEvent::ApprovalResolved { turn_id: a.turn_id, tool_call_id: a.tool_call_id, approval_id: a.id, resolution });
        }
        (resolution, choice)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sink::Recorder;
    use serde_json::json;

    fn req(wait_max: Option<Duration>) -> ApprovalReq {
        ApprovalReq { tool_name: "Bash".into(), tool_input: json!({ "command": "ls" }), can_always: true, turn_id: Some("t1".into()), tool_call_id: Some("c1".into()), cli_answer: true, wait_max }
    }

    #[test]
    fn an_answer_from_another_thread_ends_the_wait() {
        let (b, r) = (Broker::new(), Recorder::new());
        let ticket = b.ask(r.clone(), "C:/p/wt", req(None));
        let id = ticket.id();
        assert_eq!(b.pending().len(), 1);
        let other = b.clone();
        let t = std::thread::spawn(move || assert!(other.answer(id, "always")));
        assert_eq!(ticket.wait(|| true), (Resolution::Always, Some(Choice::Always)));
        t.join().unwrap();
        assert!(b.pending().is_empty());
        // asked, then taken down, through the sink only
        let asked = r.named("agent://approval");
        assert_eq!(asked.len(), 1);
        assert_eq!(asked[0]["id"], json!(id));
        assert_eq!(asked[0]["toolCallId"], json!("c1"));
        assert_eq!(r.named("agent://approval-done"), vec![json!({ "id": id, "worktreePath": "C:/p/wt" })]);
        // answered once: a second answer finds nothing
        assert!(!b.answer(id, "allow"));
    }

    #[test]
    fn an_asker_that_stops_waiting_withdraws_it() {
        let (b, r) = (Broker::new(), Recorder::new());
        assert_eq!(b.request(r.clone(), "C:/p/wt", req(None), || false), (Resolution::Withdrawn, None));
        assert!(b.pending().is_empty());
        assert_eq!(r.named("agent://approval-done").len(), 1);
    }

    #[test]
    fn no_answer_in_time_is_a_timeout_never_a_yes() {
        let b = Broker::new();
        assert_eq!(b.request(Recorder::new(), "C:/p/wt", req(Some(Duration::from_millis(50))), || true), (Resolution::Timeout, None));
        assert!(b.pending().is_empty());
    }

    #[test]
    fn answered_in_the_terminal_settles_it() {
        let b = Broker::new();
        let ticket = b.ask(Recorder::new(), "C:\\p\\WT", req(None));
        // another agent's call, or another call: stays
        b.settle("C:/p/other", "t1", Some("c1"));
        b.settle("C:/p/wt", "t1", Some("c2"));
        assert_eq!(b.pending().len(), 1);
        b.settle("c:/p/wt", "t1", Some("c1"));
        assert!(b.pending().is_empty());
        assert_eq!(ticket.wait(|| true), (Resolution::Withdrawn, None));
    }

    #[test]
    fn unknown_words_hand_it_back_to_the_cli() {
        assert_eq!(Choice::parse("allow"), Choice::Allow);
        assert_eq!(Choice::parse("whatever"), Choice::Cli);
        assert_eq!(Choice::Deny.resolution(), Resolution::Deny);
    }
}
