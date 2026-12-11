//! Permission prompts kept by the daemon (issue #72, step 5; docs/architecture/daemon-approvals.md).
//!
//! - Shared by both binaries like daemon.rs (std + serde_json only): the daemon serves it, the app's tests too.
//! - Whoever asks (today the app: its runtimes still run there) puts a prompt up with `POST /api/approval/ask`; every
//!   WebSocket client gets `agent://approval`. Any client answers with `POST /api/approval/answer {id, choice}`, once.
//! - The asker waits with `POST /api/approval/wait {id, ms}` (held up to `ms`, at most `WAIT_STEP_MAX`) and takes the
//!   prompt down with `POST /api/approval/done {id}` (`agent://approval-done`), answered or not. An asker that stops
//!   waiting for `ASKER_GONE` is gone (the app quit or crashed): its prompts go.
//! - `GET /api/approvals`: the prompts still waiting for an answer.
//! - Ids start at the time of the first prompt in ms, so they never meet an id of the app's own prompts (from 1), nor
//!   one from a daemon before a restart.

use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

/// The longest one `wait` request is held.
const WAIT_STEP_MAX: Duration = Duration::from_secs(5);
/// An asker that hasn't waited this long is gone.
const ASKER_GONE: Duration = Duration::from_secs(30);

struct Entry {
    approval: Value,
    answer: Option<String>,
    /// the asker's last `wait`
    seen: Instant,
}

#[derive(Default)]
struct State {
    next: u64,
    pending: HashMap<u64, Entry>,
}

/// The daemon's prompts.
#[derive(Default)]
pub struct Ledger {
    state: Mutex<State>,
    answered: Condvar,
}

/// The ledger of the daemon serving on `port` (one per process in use; tests serve several).
pub fn ledger(port: u16) -> Arc<Ledger> {
    static ALL: OnceLock<Mutex<HashMap<u16, Arc<Ledger>>>> = OnceLock::new();
    ALL.get_or_init(Mutex::default).lock().unwrap().entry(port).or_default().clone()
}

/// Whether `path` is one of these routes.
pub fn is_route(path: &str) -> bool {
    path.starts_with("/api/approval")
}

fn done_payload(id: u64, a: &Value) -> Value {
    json!({ "id": id, "worktreePath": a["worktreePath"] })
}

impl Ledger {
    /// A route of `is_route`: (status, body). `emit` sends an event to every WebSocket client.
    pub fn route(&self, method: &str, path: &str, body: &Value, emit: &dyn Fn(&str, Value)) -> (u16, Value) {
        self.sweep(ASKER_GONE, emit);
        let id = body["id"].as_u64().unwrap_or(0);
        match (method, path) {
            ("POST", "/api/approval/ask") => match self.ask(body) {
                Ok(a) => {
                    let id = a["id"].clone();
                    emit("agent://approval", a);
                    (200, json!({ "id": id }))
                }
                Err(e) => (400, json!({ "error": e })),
            },
            ("POST", "/api/approval/answer") => match self.answer(id, body["choice"].as_str().unwrap_or("")) {
                Some(ok) => (200, json!({ "ok": ok })),
                None => (404, json!({ "ok": false, "error": "기다리는 승인이 없어요" })),
            },
            ("POST", "/api/approval/wait") => {
                let ms = Duration::from_millis(body["ms"].as_u64().unwrap_or(1000)).min(WAIT_STEP_MAX);
                match self.wait(id, ms) {
                    Some(Some(choice)) => (200, json!({ "state": "answered", "choice": choice })),
                    Some(None) => (200, json!({ "state": "waiting" })),
                    None => (404, json!({ "error": "기다리는 승인이 없어요" })),
                }
            }
            ("POST", "/api/approval/done") => {
                if let Some(a) = self.done(id) {
                    emit("agent://approval-done", done_payload(id, &a));
                }
                (200, json!({ "ok": true }))
            }
            ("GET", "/api/approvals") => (200, Value::Array(self.pending())),
            _ => (404, json!({ "error": "없는 경로예요" })),
        }
    }

    /// Puts a prompt up: the approval as given, with an id of its own.
    fn ask(&self, body: &Value) -> Result<Value, String> {
        let mut a = body.as_object().cloned().ok_or("승인 내용이 없어요")?;
        if !a.get("worktreePath").is_some_and(Value::is_string) || !a.get("toolName").is_some_and(Value::is_string) {
            return Err("worktreePath와 toolName이 필요해요".into());
        }
        let mut st = self.state.lock().unwrap();
        if st.next == 0 {
            st.next = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(1);
        }
        st.next += 1;
        let id = st.next;
        a.insert("id".into(), json!(id));
        let a = Value::Object(a);
        st.pending.insert(id, Entry { approval: a.clone(), answer: None, seen: Instant::now() });
        Ok(a)
    }

    /// Some(true) when this was the answer, Some(false) when it was answered already, None when no such prompt.
    fn answer(&self, id: u64, choice: &str) -> Option<bool> {
        let mut st = self.state.lock().unwrap();
        let e = st.pending.get_mut(&id)?;
        if e.answer.is_some() {
            return Some(false);
        }
        e.answer = Some(choice.to_string());
        self.answered.notify_all();
        Some(true)
    }

    /// The answer once given (held up to `max` for it); None when no such prompt.
    fn wait(&self, id: u64, max: Duration) -> Option<Option<String>> {
        let until = Instant::now() + max;
        let mut st = self.state.lock().unwrap();
        loop {
            let e = st.pending.get_mut(&id)?;
            e.seen = Instant::now();
            if let Some(c) = &e.answer {
                return Some(Some(c.clone()));
            }
            let left = until.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return Some(None);
            }
            st = self.answered.wait_timeout(st, left).unwrap().0;
        }
    }

    fn done(&self, id: u64) -> Option<Value> {
        let e = self.state.lock().unwrap().pending.remove(&id)?;
        // a wait still held on it ends now
        self.answered.notify_all();
        Some(e.approval)
    }

    /// Prompts not yet answered, by id.
    pub fn pending(&self) -> Vec<Value> {
        let st = self.state.lock().unwrap();
        let mut v: Vec<(u64, Value)> = st.pending.iter().filter(|(_, e)| e.answer.is_none()).map(|(id, e)| (*id, e.approval.clone())).collect();
        v.sort_by_key(|(id, _)| *id);
        v.into_iter().map(|(_, a)| a).collect()
    }

    /// Takes down the prompts whose asker hasn't waited for `gone`.
    fn sweep(&self, gone: Duration, emit: &dyn Fn(&str, Value)) {
        let left: Vec<(u64, Value)> = {
            let mut st = self.state.lock().unwrap();
            let old: Vec<u64> = st.pending.iter().filter(|(_, e)| e.seen.elapsed() >= gone).map(|(id, _)| *id).collect();
            old.into_iter().filter_map(|id| st.pending.remove(&id).map(|e| (id, e.approval))).collect()
        };
        for (id, a) in left {
            emit("agent://approval-done", done_payload(id, &a));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex as M;

    fn sent() -> (Arc<M<Vec<(String, Value)>>>, impl Fn(&str, Value)) {
        let log = Arc::new(M::new(vec![]));
        let l = log.clone();
        (log, move |e: &str, p: Value| l.lock().unwrap().push((e.to_string(), p)))
    }

    fn ask(l: &Ledger, emit: &dyn Fn(&str, Value)) -> u64 {
        let (code, v) = l.route("POST", "/api/approval/ask", &json!({ "worktreePath": "C:/w", "toolName": "Bash", "toolInput": { "command": "ls" }, "canAlways": true }), emit);
        assert_eq!(code, 200, "{v}");
        v["id"].as_u64().unwrap()
    }

    #[test]
    fn asked_answered_once_waited_for_and_taken_down() {
        let (l, (log, emit)) = (Ledger::default(), sent());
        let id = ask(&l, &emit);
        // ids from the start time: never one of the app's own (from 1)
        assert!(id > 1_000_000_000_000);
        assert_eq!(log.lock().unwrap()[0].0, "agent://approval");
        assert_eq!(log.lock().unwrap()[0].1["id"], id);
        assert_eq!(log.lock().unwrap()[0].1["toolInput"]["command"], "ls");
        assert_eq!(l.route("GET", "/api/approvals", &Value::Null, &emit).1.as_array().unwrap().len(), 1);
        assert_eq!(l.route("POST", "/api/approval/wait", &json!({ "id": id, "ms": 10 }), &emit).1["state"], "waiting");
        assert_eq!(l.route("POST", "/api/approval/answer", &json!({ "id": id, "choice": "deny" }), &emit).1["ok"], true);
        // answered twice: the second is no answer
        assert_eq!(l.route("POST", "/api/approval/answer", &json!({ "id": id, "choice": "allow" }), &emit).1["ok"], false);
        assert!(l.route("GET", "/api/approvals", &Value::Null, &emit).1.as_array().unwrap().is_empty());
        assert_eq!(l.route("POST", "/api/approval/wait", &json!({ "id": id }), &emit).1, json!({ "state": "answered", "choice": "deny" }));
        l.route("POST", "/api/approval/done", &json!({ "id": id }), &emit);
        assert_eq!(log.lock().unwrap().last().unwrap(), &("agent://approval-done".to_string(), json!({ "id": id, "worktreePath": "C:/w" })));
        // gone: waiting or answering finds nothing
        assert_eq!(l.route("POST", "/api/approval/wait", &json!({ "id": id }), &emit).0, 404);
        assert_eq!(l.route("POST", "/api/approval/answer", &json!({ "id": id, "choice": "allow" }), &emit).0, 404);
    }

    #[test]
    fn a_held_wait_ends_with_an_answer_from_another_client() {
        let (log, emit) = sent();
        let l = Arc::new(Ledger::default());
        let id = ask(&l, &emit);
        let other = l.clone();
        let t = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(100));
            other.route("POST", "/api/approval/answer", &json!({ "id": id, "choice": "allow" }), &|_, _| {});
        });
        let started = Instant::now();
        assert_eq!(l.route("POST", "/api/approval/wait", &json!({ "id": id, "ms": 4000 }), &emit).1["choice"], "allow");
        assert!(started.elapsed() < Duration::from_secs(3));
        t.join().unwrap();
        drop(log);
    }

    #[test]
    fn an_ask_needs_where_and_what_and_a_gone_asker_loses_its_prompt() {
        let (l, (log, emit)) = (Ledger::default(), sent());
        assert_eq!(l.route("POST", "/api/approval/ask", &json!({ "toolName": "Bash" }), &emit).0, 400);
        let id = ask(&l, &emit);
        l.sweep(Duration::ZERO, &emit);
        assert!(l.pending().is_empty());
        assert_eq!(log.lock().unwrap().last().unwrap().1["id"], id);
        assert_eq!(l.route("POST", "/api/approval/wait", &json!({ "id": id }), &emit).0, 404);
    }
}
