//! Permission prompts kept by the daemon (issue #72, step 5; docs/architecture/daemon-approvals.md).
//!
//! - Shared by both binaries like daemon.rs (std + serde_json only): the daemon serves it, the app's tests too.
//! - Whoever asks (today the app: its runtimes still run there) puts a prompt up with `POST /api/approval/ask`, with
//!   a `key` of its own; every WebSocket client gets `agent://approval` (without the key). Answered with
//!   `POST /api/approval/answer {id, choice, key}`, once.
//! - The asker waits with `POST /api/approval/wait {id, ms, key}` (held up to `ms`, at most `WAIT_STEP_MAX`) and takes
//!   the prompt down with `POST /api/approval/done {id, key}` (`agent://approval-done`; it says the answer given, if
//!   any), answered or not. An asker
//!   that stops waiting for `ASKER_GONE` is gone (the app quit or crashed): its prompts go.
//! - `POST /api/approval/list {key}`: that key's prompts still waiting for an answer.
//! - **The key, not the daemon's token, lets one answer.** The token is in a file every process of the user can read,
//!   agents included: with it alone an agent could allow another agent's prompt. The key lives only in the asking
//!   app's memory (approval_daemon.rs); a request without it gets 403.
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
    /// who may answer, wait on and take it down: the asker's key
    key: String,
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

/// The shortest key an asker may give.
const KEY_MIN: usize = 16;

/// Equal, in time that doesn't tell how much of it matched.
fn same(a: &str, b: &str) -> bool {
    a.len() == b.len() && a.bytes().zip(b.bytes()).fold(0, |acc, (x, y)| acc | (x ^ y)) == 0
}

/// Why a request about a prompt was turned down.
enum No {
    /// no such prompt
    Unknown,
    /// not its asker's key
    Key,
}

fn refused(no: No) -> (u16, Value) {
    match no {
        No::Unknown => (404, json!({ "ok": false, "error": "기다리는 승인이 없어요" })),
        No::Key => (403, json!({ "ok": false, "error": "이 승인에 답할 수 없어요" })),
    }
}

impl Ledger {
    /// A route of `is_route`: (status, body). `emit` sends an event to every WebSocket client.
    pub fn route(&self, method: &str, path: &str, body: &Value, emit: &dyn Fn(&str, Value)) -> (u16, Value) {
        self.sweep(ASKER_GONE, emit);
        let id = body["id"].as_u64().unwrap_or(0);
        let key = body["key"].as_str().unwrap_or("");
        match (method, path) {
            ("POST", "/api/approval/ask") => match self.ask(body) {
                Ok(a) => {
                    let id = a["id"].clone();
                    emit("agent://approval", a);
                    (200, json!({ "id": id }))
                }
                Err(e) => (400, json!({ "error": e })),
            },
            ("POST", "/api/approval/answer") => match self.answer(id, key, body["choice"].as_str().unwrap_or("")) {
                Ok(ok) => (200, json!({ "ok": ok })),
                Err(no) => refused(no),
            },
            ("POST", "/api/approval/wait") => {
                let ms = Duration::from_millis(body["ms"].as_u64().unwrap_or(1000)).min(WAIT_STEP_MAX);
                match self.wait(id, key, ms) {
                    Ok(Some(choice)) => (200, json!({ "state": "answered", "choice": choice })),
                    Ok(None) => (200, json!({ "state": "waiting" })),
                    Err(no) => refused(no),
                }
            }
            ("POST", "/api/approval/done") => match self.done(id, key) {
                Ok(e) => {
                    emit("agent://approval-done", done_payload(id, &e.approval));
                    (200, json!({ "ok": true, "answer": e.answer }))
                }
                Err(no) => refused(no),
            },
            ("POST", "/api/approval/list") => (200, Value::Array(self.pending(key))),
            _ => (404, json!({ "error": "없는 경로예요" })),
        }
    }

    /// Puts a prompt up: the approval as given (its key kept apart, never sent out), with an id of its own.
    fn ask(&self, body: &Value) -> Result<Value, String> {
        let mut a = body.as_object().cloned().ok_or("승인 내용이 없어요")?;
        if !a.get("worktreePath").is_some_and(Value::is_string) || !a.get("toolName").is_some_and(Value::is_string) {
            return Err("worktreePath와 toolName이 필요해요".into());
        }
        let key = match a.remove("key") {
            Some(Value::String(k)) if k.len() >= KEY_MIN => k,
            _ => return Err(format!("key가 필요해요({KEY_MIN}자 이상)")),
        };
        let mut st = self.state.lock().unwrap();
        if st.next == 0 {
            st.next = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(1);
        }
        st.next += 1;
        let id = st.next;
        a.insert("id".into(), json!(id));
        let a = Value::Object(a);
        st.pending.insert(id, Entry { approval: a.clone(), key, answer: None, seen: Instant::now() });
        Ok(a)
    }

    /// Prompt `id`, if `key` is its asker's.
    fn mine<'a>(st: &'a mut State, id: u64, key: &str) -> Result<&'a mut Entry, No> {
        let e = st.pending.get_mut(&id).ok_or(No::Unknown)?;
        if same(&e.key, key) {
            Ok(e)
        } else {
            Err(No::Key)
        }
    }

    /// Ok(true) when this was the answer, Ok(false) when it was answered already.
    fn answer(&self, id: u64, key: &str, choice: &str) -> Result<bool, No> {
        let mut st = self.state.lock().unwrap();
        let e = Self::mine(&mut st, id, key)?;
        if e.answer.is_some() {
            return Ok(false);
        }
        e.answer = Some(choice.to_string());
        self.answered.notify_all();
        Ok(true)
    }

    /// The answer once given (held up to `max` for it).
    fn wait(&self, id: u64, key: &str, max: Duration) -> Result<Option<String>, No> {
        let until = Instant::now() + max;
        let mut st = self.state.lock().unwrap();
        loop {
            let e = Self::mine(&mut st, id, key)?;
            e.seen = Instant::now();
            if let Some(c) = &e.answer {
                return Ok(Some(c.clone()));
            }
            let left = until.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return Ok(None);
            }
            st = self.answered.wait_timeout(st, left).unwrap().0;
        }
    }

    /// Takes it down: with the answer, if one was given.
    fn done(&self, id: u64, key: &str) -> Result<Entry, No> {
        let mut st = self.state.lock().unwrap();
        Self::mine(&mut st, id, key)?;
        let e = st.pending.remove(&id).ok_or(No::Unknown)?;
        // a wait still held on it ends now
        self.answered.notify_all();
        Ok(e)
    }

    /// `key`'s prompts not yet answered, by id.
    fn pending(&self, key: &str) -> Vec<Value> {
        let st = self.state.lock().unwrap();
        let mut v: Vec<(u64, Value)> = st.pending.iter().filter(|(_, e)| e.answer.is_none() && same(&e.key, key)).map(|(id, e)| (*id, e.approval.clone())).collect();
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

    const KEY: &str = "the-asking-apps-key";

    fn sent() -> (Arc<M<Vec<(String, Value)>>>, impl Fn(&str, Value)) {
        let log = Arc::new(M::new(vec![]));
        let l = log.clone();
        (log, move |e: &str, p: Value| l.lock().unwrap().push((e.to_string(), p)))
    }

    fn ask(l: &Ledger, emit: &dyn Fn(&str, Value)) -> u64 {
        let (code, v) = l.route("POST", "/api/approval/ask", &json!({ "worktreePath": "C:/w", "toolName": "Bash", "toolInput": { "command": "ls" }, "canAlways": true, "key": KEY }), emit);
        assert_eq!(code, 200, "{v}");
        v["id"].as_u64().unwrap()
    }

    fn post(l: &Ledger, route: &str, body: Value) -> (u16, Value) {
        l.route("POST", route, &body, &|_, _| {})
    }

    #[test]
    fn asked_answered_once_waited_for_and_taken_down() {
        let (l, (log, emit)) = (Ledger::default(), sent());
        let id = ask(&l, &emit);
        // ids from the start time: never one of the app's own (from 1)
        assert!(id > 1_000_000_000_000);
        let card = log.lock().unwrap()[0].clone();
        assert_eq!(card.0, "agent://approval");
        assert_eq!(card.1["id"], id);
        assert_eq!(card.1["toolInput"]["command"], "ls");
        // the key never goes out
        assert!(card.1.get("key").is_none());
        assert_eq!(post(&l, "/api/approval/list", json!({ "key": KEY })).1.as_array().unwrap().len(), 1);
        assert_eq!(post(&l, "/api/approval/wait", json!({ "id": id, "ms": 10, "key": KEY })).1["state"], "waiting");
        assert_eq!(post(&l, "/api/approval/answer", json!({ "id": id, "choice": "deny", "key": KEY })).1["ok"], true);
        // answered twice: the second is no answer
        assert_eq!(post(&l, "/api/approval/answer", json!({ "id": id, "choice": "allow", "key": KEY })).1["ok"], false);
        assert!(post(&l, "/api/approval/list", json!({ "key": KEY })).1.as_array().unwrap().is_empty());
        assert_eq!(post(&l, "/api/approval/wait", json!({ "id": id, "key": KEY })).1, json!({ "state": "answered", "choice": "deny" }));
        assert_eq!(l.route("POST", "/api/approval/done", &json!({ "id": id, "key": KEY }), &emit).1, json!({ "ok": true, "answer": "deny" }));
        assert_eq!(log.lock().unwrap().last().unwrap(), &("agent://approval-done".to_string(), json!({ "id": id, "worktreePath": "C:/w" })));
        // gone: waiting or answering finds nothing
        assert_eq!(post(&l, "/api/approval/wait", json!({ "id": id, "key": KEY })).0, 404);
        assert_eq!(post(&l, "/api/approval/answer", json!({ "id": id, "choice": "allow", "key": KEY })).0, 404);
    }

    /// The daemon's token is in a file any process of the user can read, agents too: it alone answers nothing.
    #[test]
    fn without_the_askers_key_nothing_is_answered_seen_or_taken_down() {
        let (l, (_, emit)) = (Ledger::default(), sent());
        let id = ask(&l, &emit);
        for key in [json!(null), json!(""), json!("someone-elses-key-123")] {
            let (code, v) = post(&l, "/api/approval/answer", json!({ "id": id, "choice": "allow", "key": key }));
            assert_eq!((code, &v["ok"]), (403, &json!(false)), "{key}");
            assert_eq!(post(&l, "/api/approval/wait", json!({ "id": id, "key": key })).0, 403);
            assert_eq!(post(&l, "/api/approval/done", json!({ "id": id, "key": key })).0, 403);
            assert!(post(&l, "/api/approval/list", json!({ "key": key })).1.as_array().unwrap().is_empty());
        }
        // still waiting, unanswered
        assert_eq!(post(&l, "/api/approval/wait", json!({ "id": id, "ms": 10, "key": KEY })).1["state"], "waiting");
        // and no key, or a short one, asks nothing
        assert_eq!(post(&l, "/api/approval/ask", json!({ "worktreePath": "C:/w", "toolName": "Bash" })).0, 400);
        assert_eq!(post(&l, "/api/approval/ask", json!({ "worktreePath": "C:/w", "toolName": "Bash", "key": "short" })).0, 400);
    }

    #[test]
    fn a_held_wait_ends_with_an_answer() {
        let l = Arc::new(Ledger::default());
        let id = ask(&l, &|_, _| {});
        let other = l.clone();
        let t = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(100));
            post(&other, "/api/approval/answer", json!({ "id": id, "choice": "allow", "key": KEY }));
        });
        let started = Instant::now();
        assert_eq!(post(&l, "/api/approval/wait", json!({ "id": id, "ms": 4000, "key": KEY })).1["choice"], "allow");
        assert!(started.elapsed() < Duration::from_secs(3));
        t.join().unwrap();
    }

    #[test]
    fn an_ask_needs_where_and_what_and_a_gone_asker_loses_its_prompt() {
        let (l, (log, emit)) = (Ledger::default(), sent());
        assert_eq!(post(&l, "/api/approval/ask", json!({ "toolName": "Bash", "key": KEY })).0, 400);
        let id = ask(&l, &emit);
        l.sweep(Duration::ZERO, &emit);
        assert!(l.pending(KEY).is_empty());
        assert_eq!(log.lock().unwrap().last().unwrap().1["id"], id);
        assert_eq!(post(&l, "/api/approval/wait", json!({ "id": id, "key": KEY })).0, 404);
    }
}
