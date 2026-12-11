//! The app's prompts kept by the daemon too (issue #72, step 5; docs/architecture/daemon-approvals.md): the
//! broker's `Remote` over the daemon's HTTP routes (daemon_approval.rs).
//!
//! The runtimes that ask still run in the app, so the app asks the daemon (`/api/approval/ask`), shows the card
//! itself and waits on the daemon for the answer (`/api/approval/wait`), which any client of the daemon can give.
//! No daemon (`MAESTRO_NO_DAEMON=1`, not started, an older one without these routes): None, and the prompt stays
//! in the app as before.

use crate::approval_broker::{Approval, Remote};
use crate::daemon::{self, Paths};
use serde_json::{json, Value};
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

pub struct DaemonApprovals {
    p: Paths,
}

/// The daemon of `home` (`~/.maestro`), unless it's turned off.
pub fn of_home(home: &Path) -> Option<Arc<dyn Remote>> {
    if std::env::var_os("MAESTRO_NO_DAEMON").is_some_and(|v| v == "1") {
        return None;
    }
    Some(Arc::new(DaemonApprovals { p: Paths::of_home(home) }))
}

impl DaemonApprovals {
    fn post(&self, path: &str, body: &Value) -> Result<(u16, Value), String> {
        let info = daemon::read_info(&self.p).ok_or("데몬이 없어요")?;
        let token = daemon::read_token(&self.p).ok_or("토큰이 없어요")?;
        daemon::http(info.port, &token, "POST", path, Some(body))
    }
}

impl Remote for DaemonApprovals {
    fn ask(&self, approval: &Approval) -> Option<u64> {
        let mut body = serde_json::to_value(approval).ok()?;
        body.as_object_mut()?.remove("id");
        match self.post("/api/approval/ask", &body) {
            Ok((200, v)) => v["id"].as_u64(),
            _ => None,
        }
    }

    fn wait(&self, id: u64, max: Duration) -> Result<Option<String>, ()> {
        match self.post("/api/approval/wait", &json!({ "id": id, "ms": max.as_millis() as u64 })) {
            Ok((200, v)) if v["state"] == "answered" => Ok(Some(v["choice"].as_str().unwrap_or("").to_string())),
            Ok((200, _)) => Ok(None),
            _ => Err(()),
        }
    }

    fn answer(&self, id: u64, choice: &str) -> Result<bool, ()> {
        match self.post("/api/approval/answer", &json!({ "id": id, "choice": choice })) {
            Ok((200, v)) => Ok(v["ok"] == true),
            _ => Err(()),
        }
    }

    fn done(&self, id: u64) {
        let _ = self.post("/api/approval/done", &json!({ "id": id }));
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
        Arc::new(DaemonApprovals { p: p.clone() })
    }

    /// The daemon's own view of `wt`'s prompts, as another client sees it (the ledger is one per process: other
    /// tests' prompts are there too).
    fn listed(d: &daemon::Daemon, wt: &str) -> Vec<Value> {
        let all = daemon::http(d.info.port, &d.token, "GET", "/api/approvals", None).unwrap().1;
        all.as_array().cloned().unwrap_or_default().into_iter().filter(|a| a["worktreePath"] == wt).collect()
    }

    #[test]
    fn a_prompt_kept_by_the_daemon_is_answered_by_another_client_of_it() {
        let (home, p) = temp("other");
        let wt = "C:/w-other";
        let d = daemon::serve(&p).unwrap();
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
            daemon::http(port, &token, "POST", "/api/approval/answer", Some(&json!({ "id": id, "choice": "deny" }))).unwrap().1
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
