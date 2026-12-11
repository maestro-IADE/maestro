//! Permission prompts as a request event and an answer (issue #72, preparing step 5: approvals into the daemon;
//! docs/architecture/daemon-approvals.md).
//!
//! The broker keeps the prompts waiting for an answer. Asking (`ask`) sends `agent://approval` through a `Sink` and
//! gives a `Ticket`; whoever shows it answers by id (`answer`), from any thread, process or connection; the one who
//! asked waits on the ticket (`Ticket::wait`), which ends with `agent://approval-done`. Nothing here knows the Tauri
//! app: the sink is the app and the answer comes from its `answer_approval` command.
//!
//! Step 5: a prompt can also be kept by the daemon (`Remote`, approval_daemon.rs → daemon_approval.rs), so a client
//! holding the asker's key can answer it. The broker still holds it here too (the asker, the card, a TUI
//! `settle`), and when the daemon can't be reached (`MAESTRO_NO_DAEMON=1`, gone, restarted) the prompt goes on
//! here as before.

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
#[derive(serde::Serialize, serde::Deserialize, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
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

/// Where a prompt is also kept: the daemon (approval_daemon.rs), answered there with the asker's key.
pub trait Remote: Send + Sync {
    /// Puts the prompt up there: its id there (used here too), or None to keep it in the app alone.
    fn ask(&self, approval: &Approval) -> Option<u64>;
    /// An answer given there, held up to `max` for it: Some(choice), or None not yet.
    fn wait(&self, id: u64, max: Duration) -> Result<Option<String>, Lost>;
    /// Ok(true) when this was the answer, Ok(false) when it was answered already. Err: not answered there (can't
    /// be reached, or doesn't know it), so it's answered here.
    fn answer(&self, id: u64, choice: &str) -> Result<bool, ()>;
    /// Takes it down there: the answer given there meanwhile, if any.
    fn done(&self, id: u64) -> Option<String>;
}

/// Why a wait on the daemon heard nothing.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Lost {
    /// it no longer knows the prompt (restarted): the prompt goes on in the app alone at once
    Gone,
    /// no reply this time (busy, a moment away): asked again, up to `NO_REPLY_MAX` times in a row
    NoReply,
}

/// Waits on the daemon that get no reply, in a row, before the prompt goes on in the app alone.
const NO_REPLY_MAX: u32 = 3;

struct Pending {
    approval: Approval,
    reply: Sender<Choice>,
    /// kept in the daemon too: answers go there
    remote: Option<Arc<dyn Remote>>,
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
    remote: Option<Arc<dyn Remote>>,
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
    #[allow(dead_code)] // in the app alone; the app asks `ask_via` (tests)
    pub fn ask(&self, sink: Arc<dyn EventSink>, worktree_path: &str, req: ApprovalReq) -> Ticket {
        self.ask_via(sink, worktree_path, req, None)
    }

    /// `ask`, kept by `remote` too when it takes it (with the id it gives).
    pub fn ask_via(&self, sink: Arc<dyn EventSink>, worktree_path: &str, req: ApprovalReq, remote: Option<Arc<dyn Remote>>) -> Ticket {
        let (tx, rx) = mpsc::channel();
        let mut approval = Approval {
            id: 0,
            worktree_path: worktree_path.into(),
            tool_name: req.tool_name,
            tool_input: req.tool_input,
            can_always: req.can_always,
            turn_id: req.turn_id,
            tool_call_id: req.tool_call_id,
            cli_answer: req.cli_answer,
        };
        // asked there first (not under the lock): its id is the prompt's id everywhere
        let remote = remote.and_then(|r| r.ask(&approval).map(|id| (id, r)));
        let remote = {
            let mut inner = self.inner.lock().unwrap();
            approval.id = match &remote {
                Some((id, _)) => *id,
                None => {
                    inner.next_id += 1;
                    inner.next_id
                }
            };
            let remote = remote.map(|(_, r)| r);
            inner.pending.insert(approval.id, Pending { approval: approval.clone(), reply: tx, remote: remote.clone() });
            remote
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
        Ticket { broker: self.clone(), sink, approval, wait_max: req.wait_max, rx, remote }
    }

    /// The answer to prompt `id`: "allow" | "always" | "deny" | "cli" (hand it back to the terminal prompt). False
    /// when it isn't waiting (answered already, withdrawn, timed out, an id from before a restart). A prompt the
    /// daemon keeps is answered there (its asker hears it from there); here only when the daemon can't be reached.
    pub fn answer(&self, id: u64, choice: &str) -> bool {
        let remote = match self.inner.lock().unwrap().pending.get(&id) {
            None => return false,
            Some(p) => p.remote.clone(),
        };
        if let Some(Ok(answered)) = remote.map(|r| r.answer(id, choice)) {
            return answered;
        }
        let Some(p) = self.inner.lock().unwrap().pending.remove(&id) else { return false };
        p.reply.send(Choice::parse(choice)).is_ok()
    }

    /// The daemon lost prompt `id`: from now on it's answered here.
    fn keep_here(&self, id: u64) {
        if let Some(p) = self.inner.lock().unwrap().pending.get_mut(&id) {
            p.remote = None;
        }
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

    /// `ask`, then `Ticket::wait`.
    #[allow(dead_code)] // in the app alone; the app asks `request_via` (tests)
    pub fn request(&self, sink: Arc<dyn EventSink>, worktree_path: &str, req: ApprovalReq, still_waiting: impl Fn() -> bool) -> (Resolution, Option<Choice>) {
        self.request_via(sink, worktree_path, req, None, still_waiting)
    }

    /// `request`, kept by `remote` too (`ask_via`).
    pub fn request_via(&self, sink: Arc<dyn EventSink>, worktree_path: &str, req: ApprovalReq, remote: Option<Arc<dyn Remote>>, still_waiting: impl Fn() -> bool) -> (Resolution, Option<Choice>) {
        self.ask_via(sink, worktree_path, req, remote).wait(still_waiting)
    }
}

impl Ticket {
    #[allow(dead_code)] // the daemon answers by it (step 5); tests
    pub fn id(&self) -> u64 {
        self.approval.id
    }

    /// Waits for the answer (`wait_max`, or until `still_waiting` says the agent stopped asking), then takes the
    /// prompt down (`agent://approval-done`, `ApprovalResolved`, and in the daemon). The choice is None when nobody
    /// chose.
    pub fn wait(self, still_waiting: impl Fn() -> bool) -> (Resolution, Option<Choice>) {
        let start = Instant::now();
        let timed_out = || self.wait_max.is_some_and(|m| start.elapsed() >= m);
        let step = POLL.min(self.wait_max.unwrap_or(POLL));
        let id = self.approval.id;
        let mut remote = self.remote.clone();
        let mut no_reply = 0;
        let (resolution, choice) = loop {
            // kept in the daemon: the answer is waited for there; here a settle, or an answer given while the
            // daemon didn't reply (Broker::answer), or everything once the daemon is lost
            let mut here = step;
            if let Some(r) = remote.clone() {
                match r.wait(id, step) {
                    Ok(Some(c)) => {
                        self.broker.inner.lock().unwrap().pending.remove(&id);
                        let c = Choice::parse(&c);
                        break (c.resolution(), Some(c));
                    }
                    Ok(None) => {
                        no_reply = 0;
                        here = Duration::ZERO;
                    }
                    Err(lost) => {
                        no_reply += 1;
                        if lost == Lost::Gone || no_reply >= NO_REPLY_MAX {
                            // from now on here alone; taken down there if it still has it (its card in other
                            // clients goes), and an answer it took meanwhile still counts
                            remote = None;
                            self.broker.keep_here(id);
                            if let Some(c) = r.done(id) {
                                self.broker.inner.lock().unwrap().pending.remove(&id);
                                let c = Choice::parse(&c);
                                break (c.resolution(), Some(c));
                            }
                        }
                    }
                }
            }
            match self.rx.recv_timeout(here) {
                Ok(c) => break (c.resolution(), Some(c)),
                Err(RecvTimeoutError::Disconnected) => break (Resolution::Withdrawn, None),
                Err(RecvTimeoutError::Timeout) if timed_out() || !still_waiting() => {
                    self.broker.inner.lock().unwrap().pending.remove(&self.approval.id);
                    break (if timed_out() { Resolution::Timeout } else { Resolution::Withdrawn }, None);
                }
                Err(RecvTimeoutError::Timeout) => {}
            }
        };
        if let Some(r) = &remote {
            r.done(id);
        }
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

    /// A daemon that answers what's set in `said`, or is unreachable once `gone`.
    #[derive(Default)]
    struct FakeDaemon {
        said: Mutex<Option<String>>,
        gone: std::sync::atomic::AtomicBool,
        /// waits left that get no reply
        silent: std::sync::atomic::AtomicU32,
        done: Mutex<Vec<u64>>,
    }

    impl Remote for FakeDaemon {
        fn ask(&self, _: &Approval) -> Option<u64> {
            (!self.gone.load(std::sync::atomic::Ordering::SeqCst)).then_some(7_000_000_000_000)
        }
        fn wait(&self, _: u64, max: Duration) -> Result<Option<String>, Lost> {
            if self.gone.load(std::sync::atomic::Ordering::SeqCst) {
                return Err(Lost::Gone);
            }
            if self.silent.load(std::sync::atomic::Ordering::SeqCst) > 0 {
                self.silent.fetch_sub(1, std::sync::atomic::Ordering::SeqCst);
                return Err(Lost::NoReply);
            }
            std::thread::sleep(max.min(Duration::from_millis(20)));
            Ok(self.said.lock().unwrap().clone())
        }
        fn answer(&self, _: u64, choice: &str) -> Result<bool, ()> {
            if self.gone.load(std::sync::atomic::Ordering::SeqCst) {
                return Err(());
            }
            let mut said = self.said.lock().unwrap();
            Ok(said.is_none() && {
                *said = Some(choice.into());
                true
            })
        }
        fn done(&self, id: u64) -> Option<String> {
            self.done.lock().unwrap().push(id);
            self.said.lock().unwrap().clone()
        }
    }

    #[test]
    fn a_prompt_the_daemon_keeps_is_answered_there_and_settled_here() {
        let (b, d) = (Broker::new(), Arc::new(FakeDaemon::default()));
        let ticket = b.ask_via(Recorder::new(), "C:/p/wt", req(None), Some(d.clone()));
        assert_eq!(ticket.id(), 7_000_000_000_000);
        assert!(b.answer(ticket.id(), "deny"));
        assert!(!b.answer(ticket.id(), "allow"));
        assert_eq!(ticket.wait(|| true), (Resolution::Deny, Some(Choice::Deny)));
        assert_eq!(*d.done.lock().unwrap(), vec![7_000_000_000_000]);
        assert!(b.pending().is_empty());
        // answered in the TUI: withdrawn here, taken down there
        let d = Arc::new(FakeDaemon::default());
        let ticket = b.ask_via(Recorder::new(), "C:/p/wt", req(None), Some(d.clone()));
        b.settle("C:/p/wt", "t1", Some("c1"));
        assert_eq!(ticket.wait(|| true), (Resolution::Withdrawn, None));
        assert_eq!(d.done.lock().unwrap().len(), 1);
    }

    #[test]
    fn a_daemon_that_misses_a_reply_or_two_keeps_the_prompt() {
        let (b, d) = (Broker::new(), Arc::new(FakeDaemon::default()));
        let ticket = b.ask_via(Recorder::new(), "C:/p/wt", req(None), Some(d.clone()));
        // two waits without a reply: still the daemon's, so an answer from another of its clients counts
        d.silent.store(NO_REPLY_MAX - 1, std::sync::atomic::Ordering::SeqCst);
        *d.said.lock().unwrap() = Some("allow".into());
        assert_eq!(ticket.wait(|| true), (Resolution::Allow, Some(Choice::Allow)));
        // taken down there once, when it ended
        assert_eq!(d.done.lock().unwrap().len(), 1);
        // no reply again and again: an answer it took meanwhile still counts when it's taken down there
        let d = Arc::new(FakeDaemon::default());
        let ticket = b.ask_via(Recorder::new(), "C:/p/wt", req(None), Some(d.clone()));
        d.silent.store(100, std::sync::atomic::Ordering::SeqCst);
        assert!(b.answer(ticket.id(), "deny"));
        assert_eq!(ticket.wait(|| true), (Resolution::Deny, Some(Choice::Deny)));
        assert_eq!(d.done.lock().unwrap().len(), 1);
        // none taken: here alone, answered here
        let d = Arc::new(FakeDaemon::default());
        let ticket = b.ask_via(Recorder::new(), "C:/p/wt", req(None), Some(d.clone()));
        d.silent.store(100, std::sync::atomic::Ordering::SeqCst);
        let (other, id) = (b.clone(), ticket.id());
        let t = std::thread::spawn(move || {
            // after it has given the daemon up (three waits, a second apart here)
            std::thread::sleep(Duration::from_millis(3500));
            other.answer(id, "allow")
        });
        assert_eq!(ticket.wait(|| true), (Resolution::Allow, Some(Choice::Allow)));
        assert!(t.join().unwrap());
        assert_eq!(d.done.lock().unwrap().len(), 1);
    }

    #[test]
    fn a_daemon_lost_meanwhile_leaves_the_prompt_to_the_app() {
        let (b, d) = (Broker::new(), Arc::new(FakeDaemon::default()));
        let ticket = b.ask_via(Recorder::new(), "C:/p/wt", req(None), Some(d.clone()));
        d.gone.store(true, std::sync::atomic::Ordering::SeqCst);
        let (other, id) = (b.clone(), ticket.id());
        let t = std::thread::spawn(move || other.answer(id, "allow"));
        assert_eq!(ticket.wait(|| true), (Resolution::Allow, Some(Choice::Allow)));
        assert!(t.join().unwrap());
        // never asked there: an app id
        let ticket = b.ask_via(Recorder::new(), "C:/p/wt", req(Some(Duration::from_millis(50))), Some(d));
        assert!(ticket.id() < 100);
        assert_eq!(ticket.wait(|| true), (Resolution::Timeout, None));
    }

    #[test]
    fn unknown_words_hand_it_back_to_the_cli() {
        assert_eq!(Choice::parse("allow"), Choice::Allow);
        assert_eq!(Choice::parse("whatever"), Choice::Cli);
        assert_eq!(Choice::Deny.resolution(), Resolution::Deny);
    }
}
