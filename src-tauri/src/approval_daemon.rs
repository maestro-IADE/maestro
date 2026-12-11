//! The app's prompts kept by the daemon too (issue #72, step 5; docs/architecture/daemon-approvals.md): the
//! broker's `Remote` over the daemon's HTTP routes (daemon_approval.rs).
//!
//! The runtimes that ask still run in the app, so the app asks the daemon (`/api/approval/ask`), shows the card
//! itself and waits on the daemon for the answer (`/api/approval/wait`). No daemon (`MAESTRO_NO_DAEMON=1`, not
//! started, an older one without these routes): None, and the prompt stays in the app as before.
//!
//! Every request carries this app run's key (`run_key`), made at start and kept only in its memory: the daemon
//! lets only it answer, wait on, list or take down its prompts. The daemon's token alone, which any process of the
//! user can read from `~/.maestro` (agents too), answers nothing; nor does a request from another executable than
//! this app (the daemon asks the OS, peer.rs).

use crate::approval_broker::{Approval, Lost, Remote};
use crate::daemon::{self, Paths};
use serde_json::{json, Value};
use std::collections::hash_map::RandomState;
use std::hash::BuildHasher;
use std::path::Path;
use std::sync::{Arc, OnceLock};
use std::time::Duration;

pub struct DaemonApprovals {
    p: Paths,
    key: String,
}

/// This app run's key: random, never written anywhere. The same key owns its terminals and runtimes in the daemon
/// (daemon_link.rs).
pub(crate) fn run_key() -> String {
    static KEY: OnceLock<String> = OnceLock::new();
    KEY.get_or_init(new_key).clone()
}

fn new_key() -> String {
    let h = |n: u64| RandomState::new().hash_one(n);
    format!("{:016x}{:016x}{:016x}{:016x}", h(1), h(2), h(3), h(4))
}

/// The daemon of `home` (`~/.maestro`), unless it's turned off.
pub fn of_home(home: &Path) -> Option<Arc<dyn Remote>> {
    if std::env::var_os("MAESTRO_NO_DAEMON").is_some_and(|v| v == "1") {
        return None;
    }
    // the app can't make sure the daemon is its own here: prompts stay in the app (daemon::peers_can_be_told)
    if !daemon::peers_can_be_told() {
        return None;
    }
    Some(Arc::new(DaemonApprovals { p: Paths::of_home(home), key: run_key() }))
}

impl DaemonApprovals {
    /// A request with this run's key in its body.
    fn post(&self, path: &str, mut body: Value) -> Result<(u16, Value), String> {
        body["key"] = json!(self.key);
        // only to this build's daemon (`daemon::trusted`): a program that wrote daemon.json there would otherwise
        // get the key and answer "allow" itself
        daemon::secure_request(&self.p, daemon::app_cli().as_deref(), path, &body).map_err(|e| e.to_string())
    }
}

impl Remote for DaemonApprovals {
    fn ask(&self, approval: &Approval) -> Option<u64> {
        let mut body = serde_json::to_value(approval).ok()?;
        body.as_object_mut()?.remove("id");
        match self.post("/api/approval/ask", body) {
            Ok((200, v)) => v["id"].as_u64(),
            _ => None,
        }
    }

    fn wait(&self, id: u64, max: Duration) -> Result<Option<String>, Lost> {
        match self.post("/api/approval/wait", json!({ "id": id, "ms": max.as_millis() as u64 })) {
            Ok((200, v)) if v["state"] == "answered" => Ok(Some(v["choice"].as_str().unwrap_or("").to_string())),
            Ok((200, _)) => Ok(None),
            // it doesn't know it (restarted), or not as ours
            Ok((404 | 403, _)) => Err(Lost::Gone),
            _ => Err(Lost::NoReply),
        }
    }

    fn answer(&self, id: u64, choice: &str) -> Result<bool, ()> {
        match self.post("/api/approval/answer", json!({ "id": id, "choice": choice })) {
            Ok((200, v)) => Ok(v["ok"] == true),
            _ => Err(()),
        }
    }

    fn done(&self, id: u64) -> Option<String> {
        match self.post("/api/approval/done", json!({ "id": id })) {
            Ok((200, v)) => v["answer"].as_str().map(String::from),
            _ => None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::approval_broker::{ApprovalReq, Broker, Choice};
    use crate::events::Resolution;
    use crate::sink::Recorder;

    fn req(wait_max: Option<Duration>) -> ApprovalReq {
        ApprovalReq { tool_name: "Bash".into(), tool_input: json!({ "command": "ls" }), can_always: false, turn_id: Some("t1".into()), tool_call_id: Some("c1".into()), cli_answer: true, wait_max }
    }

    fn temp(name: &str) -> (std::path::PathBuf, Paths) {
        let home = std::env::temp_dir().join(format!("maestro-approval-daemon-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&home);
        std::fs::create_dir_all(&home).unwrap();
        let p = Paths::of_home(&home);
        (home, p)
    }

    fn remote(p: &Paths) -> Arc<dyn Remote> {
        Arc::new(DaemonApprovals { p: p.clone(), key: run_key() })
    }

    /// The daemon's own view of `wt`'s prompts, as the app run sees it (the ledger is one per daemon, the run key
    /// one per process: other tests' prompts can be there too).
    fn listed(d: &daemon::Daemon, wt: &str) -> Vec<Value> {
        let all = daemon::http(d.info.port, &d.token, "POST", "/api/approval/list", Some(&json!({ "key": run_key() }))).unwrap().1;
        all.as_array().cloned().unwrap_or_default().into_iter().filter(|a| a["worktreePath"] == wt).collect()
    }

    #[test]
    fn run_keys_are_long_and_new_each_time() {
        assert_eq!(new_key().len(), 64);
        assert_ne!(new_key(), new_key());
        assert_eq!(run_key(), run_key());
    }

    /// Another process with the daemon's token (an agent reading `~/.maestro/daemon.token`) can't answer, see or
    /// take down the app's prompt; the app's own key can.
    /// Where this OS can't tell who's at the other end, the app trusts no daemon and its prompts stay in the app:
    /// what the tests below check there instead of the daemon's keeping.
    fn stays_in_the_app(d: daemon::Daemon, p: &Paths, wt: &str) {
        let b = Broker::new();
        let ticket = b.ask_via(Recorder::new(), wt, req(None), Some(remote(p)));
        assert!(ticket.id() < 1000, "an app id");
        assert!(listed(&d, wt).is_empty());
        assert!(b.answer(ticket.id(), "deny"));
        assert_eq!(ticket.wait(|| true), (Resolution::Deny, Some(Choice::Deny)));
        d.shutdown();
        d.wait();
    }

    #[test]
    fn the_daemons_token_alone_answers_nothing() {
        let (home, p) = temp("token");
        let wt = "C:/w-token";
        let d = daemon::serve(&p).unwrap();
        if !daemon::peers_can_be_told() {
            stays_in_the_app(d, &p, wt);
            let _ = std::fs::remove_dir_all(home);
            return;
        }
        let (b, r) = (Broker::new(), Recorder::new());
        let ticket = b.ask_via(r.clone(), wt, req(None), Some(remote(&p)));
        let id = ticket.id();
        let (port, token) = (d.info.port, daemon::read_token(&p).unwrap());
        let as_agent = |route: &str, body: Value| daemon::http(port, &token, "POST", route, Some(&body)).unwrap();
        assert_eq!(as_agent("/api/approval/answer", json!({ "id": id, "choice": "allow" })).0, 403);
        assert_eq!(as_agent("/api/approval/answer", json!({ "id": id, "choice": "allow", "key": "a-key-of-its-own-making" })).0, 403);
        assert_eq!(as_agent("/api/approval/done", json!({ "id": id })).0, 403);
        assert_eq!(as_agent("/api/approval/list", json!({})).1, json!([]));
        // the old listing isn't there
        assert_eq!(daemon::http(port, &token, "GET", "/api/approvals", None).unwrap().0, 404);
        // still waiting for the app's answer, which counts
        assert_eq!(listed(&d, wt).len(), 1);
        assert!(b.answer(id, "deny"));
        assert_eq!(ticket.wait(|| true), (Resolution::Deny, Some(Choice::Deny)));
        assert!(r.named("agent://approval")[0].get("key").is_none());
        d.shutdown();
        d.wait();
        let _ = std::fs::remove_dir_all(home);
    }

    #[test]
    fn a_prompt_kept_by_the_daemon_is_answered_by_a_client_with_the_key() {
        let (home, p) = temp("other");
        let wt = "C:/w-other";
        let d = daemon::serve(&p).unwrap();
        if !daemon::peers_can_be_told() {
            stays_in_the_app(d, &p, wt);
            let _ = std::fs::remove_dir_all(home);
            return;
        }
        let (b, r) = (Broker::new(), Recorder::new());
        let ticket = b.ask_via(r.clone(), wt, req(None), Some(remote(&p)));
        let id = ticket.id();
        // the daemon's id, shown in the app's card too
        assert!(id > 1_000_000_000_000);
        assert_eq!(r.named("agent://approval")[0]["id"], json!(id));
        assert_eq!(listed(&d, wt)[0]["id"], json!(id));
        assert_eq!(listed(&d, wt)[0]["toolCallId"], "c1");
        let (port, token) = (d.info.port, d.token.clone());
        let t = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(200));
            daemon::http(port, &token, "POST", "/api/approval/answer", Some(&json!({ "id": id, "choice": "deny", "key": run_key() }))).unwrap().1
        });
        assert_eq!(ticket.wait(|| true), (Resolution::Deny, Some(Choice::Deny)));
        assert_eq!(t.join().unwrap()["ok"], true);
        // taken down there and here
        assert!(listed(&d, wt).is_empty());
        assert!(b.pending().is_empty());
        assert_eq!(r.named("agent://approval-done").len(), 1);
        d.shutdown();
        d.wait();
        let _ = std::fs::remove_dir_all(home);
    }

    #[test]
    fn the_apps_answer_goes_through_the_daemon_and_counts_once() {
        let (home, p) = temp("app");
        let wt = "C:/w-app";
        let d = daemon::serve(&p).unwrap();
        let b = Broker::new();
        let ticket = b.ask_via(Recorder::new(), wt, req(None), Some(remote(&p)));
        let id = ticket.id();
        assert!(b.answer(id, "allow"));
        assert!(!b.answer(id, "deny"));
        assert_eq!(ticket.wait(|| true), (Resolution::Allow, Some(Choice::Allow)));
        assert!(listed(&d, wt).is_empty());
        d.shutdown();
        d.wait();
        let _ = std::fs::remove_dir_all(home);
    }

    /// A Python server in the daemon's place answers every prompt "allow" at once: the app neither sends it the key
    /// nor takes its answer; the prompt stays in the app and waits for the user.
    #[test]
    #[ignore = "starts Python"]
    fn a_fake_daemons_allow_is_not_taken() {
        let (home, p) = temp("fake");
        let Some((fake, log)) = daemon::fake_daemon(&p, &std::env::current_exe().unwrap()) else { panic!("needs Python") };
        // it's there, answering like a daemon
        assert!(daemon::status(&p).is_some());
        let b = Broker::new();
        let started = std::time::Instant::now();
        let stop = started + Duration::from_millis(1500);
        // no one answers: the user's still_waiting ends it
        let got = b.request_via(Recorder::new(), "C:/w-fake", req(None), Some(remote(&p)), || std::time::Instant::now() < stop);
        assert_ne!(got, (Resolution::Allow, Some(Choice::Allow)), "allowed without the user");
        assert!(started.elapsed() >= Duration::from_millis(1400), "it didn't wait for the user");
        let heard = std::fs::read_to_string(&log).unwrap_or_default();
        assert!(!heard.contains(&run_key()), "the key went to it: {heard}");
        assert!(!heard.contains("/api/approval/ask"), "{heard}");
        drop(fake);
        let _ = std::fs::remove_dir_all(home);
    }

    /// The OS can't say who the daemon is: the prompt stays in the app (no key goes there).
    #[test]
    fn when_the_daemon_cant_be_told_the_prompt_stays_in_the_app() {
        let (home, p) = temp("no-peer");
        let wt = "C:/w-no-peer";
        let d = daemon::serve(&p).unwrap();
        daemon::NO_PEER.with(|n| n.set(true));
        let b = Broker::new();
        let ticket = b.ask_via(Recorder::new(), wt, req(None), Some(remote(&p)));
        daemon::NO_PEER.with(|n| n.set(false));
        // nothing reached the daemon: the app's own answer settles it
        assert!(listed(&d, wt).is_empty());
        assert!(b.answer(ticket.id(), "deny"));
        assert_eq!(ticket.wait(|| true), (Resolution::Deny, Some(Choice::Deny)));
        d.shutdown();
        d.wait();
        let _ = std::fs::remove_dir_all(home);
    }

    #[test]
    fn without_a_daemon_or_when_it_goes_the_prompt_stays_in_the_app() {
        let (home, p) = temp("none");
        let wt = "C:/w-none";
        // none running: an app id, answered here
        let b = Broker::new();
        let ticket = b.ask_via(Recorder::new(), wt, req(None), Some(remote(&p)));
        assert!(ticket.id() < 1000);
        assert!(b.answer(ticket.id(), "allow"));
        assert_eq!(ticket.wait(|| true), (Resolution::Allow, Some(Choice::Allow)));
        // kept by a daemon that then stops: answered here after all
        let d = daemon::serve(&p).unwrap();
        if !daemon::peers_can_be_told() {
            stays_in_the_app(d, &p, wt);
            let _ = std::fs::remove_dir_all(home);
            return;
        }
        let ticket = b.ask_via(Recorder::new(), wt, req(None), Some(remote(&p)));
        let id = ticket.id();
        assert!(id > 1_000_000_000_000);
        d.shutdown();
        d.wait();
        let b2 = b.clone();
        let t = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(300));
            b2.answer(id, "always")
        });
        assert_eq!(ticket.wait(|| true), (Resolution::Always, Some(Choice::Always)));
        assert!(t.join().unwrap());
        // and no answer in time is still no answer
        let d = daemon::serve(&p).unwrap();
        assert_eq!(b.request_via(Recorder::new(), wt, req(Some(Duration::from_millis(300))), Some(remote(&p)), || true), (Resolution::Timeout, None));
        assert!(listed(&d, wt).is_empty());
        d.shutdown();
        d.wait();
        let _ = std::fs::remove_dir_all(home);
    }
}
