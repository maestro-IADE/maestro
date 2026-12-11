//! A daemon of another version (issue #72, step 7; docs/architecture/daemon-update.md).
//!
//! Shared by both binaries like daemon.rs (std + serde_json only).
//!
//! - **Client side** (`ensure`, the app's link): a new app that meets an older daemon decides with `plan`:
//!   - `Keep`: same or newer daemon, same protocol, every needed capability: used as it is.
//!   - `Later`: an older daemon with the same protocol and every needed capability: restarted at once when it's idle,
//!     else used as it is and asked to restart itself when idle (`POST /api/restart-when-idle`).
//!   - `Now`: another protocol or a needed capability missing: restarted at once when idle; else the app runs
//!     without it (its own terminals and approvals, as with `MAESTRO_NO_DAEMON=1`) and asks it to restart when idle.
//!   - Working things are never stopped without the user: idle means no terminal (`ptys.live()`) and no prompt
//!     waiting (`daemon_approval`). "지금 다시 시작" in Settings → 정보 is the user's own way.
//! - **Daemon side** (`route`, from daemon.rs `handle`):
//!   - `GET /api/update`: its version, how busy it is, whether a restart waits.
//!   - `POST /api/restart-when-idle` / `DELETE`: arms (or disarms) the restart. Every `check_every` it looks; once
//!     idle it stops taking new work (`refuses`: 503 for `NEW_WORK`), looks again, tells its WebSocket clients
//!     `{"type": "restarting"}` and shuts down. The app's link then reconnects, which starts the new version.
//!   - Armed stays armed while it runs (an app closed and opened again needn't ask again).
//! - **CLI** (`cli`): `maestro daemon restart` refuses a busy daemon (exit 4, `{"busy": N}`) unless `--force`;
//!   `--when-idle` arms the restart instead.

// shared by two binaries, each using its half (the app the client side, the CLI the daemon side and `cli`)
#![allow(dead_code)]

use crate::daemon::{self, Info, Paths, PROTOCOL, VERSION};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::thread;
use std::time::{Duration, Instant};

/// How often an armed daemon looks whether it's idle (`MAESTRO_DAEMON_CHECK_MS` overrides it, for tests).
const CHECK_EVERY: Duration = Duration::from_secs(5);
/// Between refusing new work and looking again: what was already on its way lands first.
const SETTLE: Duration = Duration::from_millis(200);
/// What a daemon about to restart refuses: what would start new work in it.
pub const NEW_WORK: &[&str] = &["/api/pty/spawn", "/api/proc/spawn", "/api/approval/ask"];
pub const DRAINING: &str = "데몬을 업데이트하는 중이에요";
/// The exit code of `maestro daemon restart` on a busy daemon.
pub const EXIT_BUSY: u8 = 4;

fn check_every() -> Duration {
    std::env::var("MAESTRO_DAEMON_CHECK_MS").ok().and_then(|v| v.parse().ok()).map(Duration::from_millis).unwrap_or(CHECK_EVERY)
}

fn parse_version(v: &str) -> Vec<u64> {
    v.split(['.', '-', '+']).take(3).map(|n| n.parse().unwrap_or(0)).collect()
}

// ---- client side ----------------------------------------------------------------------------------------------

/// What a client of `VERSION` does with a daemon that answered `hello` with `theirs`.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Plan {
    Keep,
    /// older but able: swap it when it's idle, use it meanwhile
    Later,
    /// unable (another protocol, a needed capability missing): swap it when it's idle, don't use it meanwhile
    Now,
}

pub fn plan(theirs: &Value, need: &[&str]) -> Plan {
    let caps: Vec<&str> = theirs["capabilities"].as_array().into_iter().flatten().filter_map(Value::as_str).collect();
    if theirs["protocol"].as_u64() != Some(PROTOCOL) || need.iter().any(|n| !caps.contains(n)) {
        Plan::Now
    } else if parse_version(theirs["version"].as_str().unwrap_or("0")) < parse_version(VERSION) {
        Plan::Later
    } else {
        Plan::Keep
    }
}

/// An HTTP request to the running daemon.
fn call(p: &Paths, method: &str, path: &str, body: Option<&Value>) -> Result<(u16, Value), String> {
    let info = daemon::read_info(p).ok_or("데몬이 없어요")?;
    let token = daemon::read_token(p).ok_or("토큰이 없어요")?;
    daemon::http(info.port, &token, method, path, body)
}

/// The running daemon's update state (`GET /api/update`); None from a daemon without it (before step 7).
pub fn state(p: &Paths) -> Option<Value> {
    match call(p, "GET", "/api/update", None) {
        Ok((200, v)) => Some(v),
        _ => None,
    }
}

/// Whether the daemon on `info`'s port is this build's (`daemon::trusted`, against `exe`): before the app uses it.
fn trusted(p: &Paths, exe: &Path, info: &Info) -> Result<(), String> {
    let s = std::net::TcpStream::connect_timeout(&std::net::SocketAddr::from(([127, 0, 0, 1], info.port)), Duration::from_secs(2)).map_err(|e| e.to_string())?;
    daemon::trusted(&s, p, Some(exe))
}

/// For the app: the daemon to use, started when none runs. One of another version, or serving another app, is
/// swapped when it's idle (`plan`); a busy one is asked to restart itself once idle, and meanwhile used (`Later`) or
/// not (`Now`: Err, and the app works without it until its link tries again). What the app sends it in secret (its
/// key, the environment, what's typed) waits for `daemon::trusted`: an untrusted daemon gets only requests without
/// a secret (`/api/update`, `/api/restart-when-idle`: the token in `~/.maestro` is anyone's of this user).
/// Everything else is `daemon::ensure`'s (step 4): starting one, restarting one that won't say hello, keeping one
/// another app uses, replacing another build of this version.
pub fn ensure(p: &Paths, exe: &Path, need: &[&str], app: &Path) -> Result<Info, String> {
    if daemon::status(p).is_none() {
        return daemon::ensure(p, exe, need, app);
    }
    let Ok(theirs) = daemon::hello(p, "app") else { return daemon::ensure(p, exe, need, app) };
    // a daemon serving another app (or none: started from the CLI) starts nothing for this one: as if it couldn't
    let ours = theirs["app"].as_str().is_some_and(|a| crate::peer::same_exe(a, &daemon::exe_path(app)));
    let plan = if ours { plan(&theirs, need) } else { Plan::Now };
    if plan == Plan::Keep {
        return daemon::ensure(p, exe, need, app);
    }
    let Some((_, status)) = daemon::status(p) else { return daemon::ensure(p, exe, need, app) };
    // another app is on it: it stays theirs (asking it to restart would have the two take it from each other)
    if !ours && status["apps"].as_u64().unwrap_or(0) > 0 {
        return daemon::ensure(p, exe, need, app);
    }
    let version = theirs["version"].as_str().unwrap_or("?").to_string();
    // a daemon from before step 7 can't wait: as step 4 does (restart unless terminals run)
    let Some(st) = state(p) else { return daemon::ensure(p, exe, need, app) };
    let busy = st["busy"]["total"].as_u64().unwrap_or(0);
    // idle: `daemon::ensure` restarts it (older, unable or another app's: all `needs_restart` or not ours there)
    if busy == 0 {
        return daemon::ensure(p, exe, need, app);
    }
    if st["restartWhenIdle"] != true {
        daemon::log(p, &format!("restart when idle asked: daemon {version} {plan:?}, busy {busy} (client {VERSION})"));
        let _ = call(p, "POST", "/api/restart-when-idle", Some(&json!({ "by": VERSION })));
    }
    match plan {
        Plan::Later => {
            let info = daemon::read_info(p).ok_or("daemon.json이 없어요")?;
            trusted(p, exe, &info)?;
            Ok(info)
        }
        _ => Err(format!("데몬 {version}을 다시 시작해야 해요. 일이 끝나면 바뀌어요 ({busy}개 진행 중)")),
    }
}

// ---- daemon side ----------------------------------------------------------------------------------------------

/// What the update routes need of the daemon serving them.
#[derive(Clone)]
pub struct Here {
    pub paths: Paths,
    pub port: u16,
    pub token: String,
    /// its live terminals (and, from step 4, processes)
    pub terminals: Arc<dyn Fn() -> usize + Send + Sync>,
    /// a message to every WebSocket client
    pub announce: Arc<dyn Fn(&Value) + Send + Sync>,
}

impl Here {
    fn busy(&self) -> Value {
        let (terminals, approvals) = ((self.terminals)(), crate::daemon_approval::ledger(self.port).waiting());
        json!({ "terminals": terminals, "approvals": approvals, "total": terminals + approvals })
    }

    fn idle(&self) -> bool {
        self.busy()["total"] == 0
    }
}

/// A daemon's restart, armed or not.
#[derive(Default)]
pub struct Swap {
    /// since when, and which client version asked
    armed: Mutex<Option<(Instant, String)>>,
    draining: AtomicBool,
}

/// The swap state of the daemon serving on `port` (one per process in use; tests serve several).
pub fn swap(port: u16) -> Arc<Swap> {
    static ALL: OnceLock<Mutex<HashMap<u16, Arc<Swap>>>> = OnceLock::new();
    ALL.get_or_init(Mutex::default).lock().unwrap().entry(port).or_default().clone()
}

/// Whether `path` is one of these routes.
pub fn is_route(path: &str) -> bool {
    path == "/api/update" || path == "/api/restart-when-idle"
}

/// Whether the daemon on `port` refuses `path` now: it's about to restart and `path` starts new work.
pub fn refuses(port: u16, path: &str) -> bool {
    NEW_WORK.contains(&path) && swap(port).draining.load(Ordering::SeqCst)
}

/// For tests elsewhere: the daemon on `port` as it is about to restart (refusing new work).
#[cfg(test)]
pub(crate) fn drain(port: u16, on: bool) {
    swap(port).draining.store(on, Ordering::SeqCst);
}

/// A route of `is_route`: (status, body).
pub fn route(method: &str, path: &str, body: &Value, here: Here) -> (u16, Value) {
    let s = swap(here.port);
    match (method, path) {
        ("GET", "/api/update") => {
            let armed = s.armed.lock().unwrap().clone();
            (200, json!({
                "version": VERSION,
                "protocol": PROTOCOL,
                "busy": here.busy(),
                "restartWhenIdle": armed.is_some(),
                "waitingMs": armed.as_ref().map(|(t, _)| t.elapsed().as_millis() as u64),
                "askedBy": armed.map(|(_, v)| v),
                "draining": s.draining.load(Ordering::SeqCst),
            }))
        }
        ("POST", "/api/restart-when-idle") => {
            let by = body["by"].as_str().unwrap_or("?").to_string();
            let fresh = {
                let mut armed = s.armed.lock().unwrap();
                let fresh = armed.is_none();
                if fresh {
                    *armed = Some((Instant::now(), by.clone()));
                }
                fresh
            };
            if fresh {
                daemon::log(&here.paths, &format!("restart when idle: armed by {by} (busy {})", here.busy()["total"]));
                let (s, here) = (s.clone(), here.clone());
                thread::spawn(move || watch(&s, &here, check_every()));
            }
            (200, json!({ "armed": true, "busy": here.busy() }))
        }
        ("DELETE", "/api/restart-when-idle") => {
            if s.armed.lock().unwrap().take().is_some() {
                daemon::log(&here.paths, "restart when idle: called off");
            }
            (200, json!({ "armed": false }))
        }
        _ => (404, json!({ "error": "없는 경로예요" })),
    }
}

/// Until the restart is called off or done: once idle, stop taking new work, look again, and go.
fn watch(s: &Swap, here: &Here, every: Duration) {
    loop {
        thread::sleep(every);
        let Some((since, by)) = s.armed.lock().unwrap().clone() else { return };
        if !here.idle() {
            continue;
        }
        s.draining.store(true, Ordering::SeqCst);
        thread::sleep(SETTLE);
        if !here.idle() || s.armed.lock().unwrap().is_none() {
            // work came in at that very moment (or it was called off): back to waiting
            s.draining.store(false, Ordering::SeqCst);
            continue;
        }
        daemon::log(&here.paths, &format!("restart when idle: idle after {}s, restarting (daemon {VERSION}, asked by {by})", since.elapsed().as_secs()));
        (here.announce)(&json!({ "type": "restarting", "version": VERSION }));
        let _ = daemon::http(here.port, &here.token, "POST", "/api/shutdown", None);
        return;
    }
}

// ---- CLI ------------------------------------------------------------------------------------------------------

/// `maestro daemon restart [--force | --when-idle]` on a busy daemon; None to go on as daemon.rs `cli` does.
pub fn cli(args: &[String], home: &Path) -> Option<(u8, String)> {
    if args.first().map(String::as_str) != Some("restart") {
        return None;
    }
    let dir = args.iter().position(|a| a == "--dir").and_then(|i| args.get(i + 1)).map(PathBuf::from);
    let p = dir.map(|dir| Paths { dir }).unwrap_or_else(|| Paths::of_home(home));
    let has = |f: &str| args.iter().any(|a| a == f);
    let busy = state(&p).map(|v| v["busy"]["total"].as_u64().unwrap_or(0)).unwrap_or(0);
    if has("--when-idle") {
        return Some(match call(&p, "POST", "/api/restart-when-idle", Some(&json!({ "by": "cli" }))) {
            Ok((200, v)) => (0, v.to_string()),
            Ok((code, v)) => (1, format!("restart-when-idle {code}: {v}")),
            Err(e) => (1, e),
        });
    }
    if busy > 0 && !has("--force") {
        return Some((EXIT_BUSY, json!({ "busy": busy, "note": "일하는 중이에요. --force로 바로, --when-idle로 쉬면 다시 시작해요" }).to_string()));
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hello(version: &str, protocol: u64, caps: &[&str]) -> Value {
        json!({ "version": version, "protocol": protocol, "capabilities": caps })
    }

    #[test]
    fn an_older_able_daemon_waits_an_unable_one_is_swapped_a_newer_one_kept() {
        let need = ["events", "status"];
        assert_eq!(plan(&hello(VERSION, PROTOCOL, &need), &need), Plan::Keep);
        assert_eq!(plan(&hello("999.0.0", PROTOCOL, &need), &need), Plan::Keep);
        assert_eq!(plan(&hello("0.0.1", PROTOCOL, &need), &need), Plan::Later);
        assert_eq!(plan(&hello("0.0.1", PROTOCOL + 1, &need), &need), Plan::Now);
        assert_eq!(plan(&hello(VERSION, PROTOCOL, &["events"]), &need), Plan::Now);
        // a newer one that lacks what's needed is no use either
        assert_eq!(plan(&hello("999.0.0", PROTOCOL, &["events"]), &need), Plan::Now);
        assert_eq!(plan(&json!({}), &need), Plan::Now);
    }

    fn temp(name: &str) -> Paths {
        let dir = std::env::temp_dir().join(format!("maestro-daemon-update-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        Paths { dir }
    }

    fn here(d: &daemon::Daemon, p: &Paths, terminals: Arc<std::sync::atomic::AtomicUsize>, said: Arc<Mutex<Vec<Value>>>) -> Here {
        Here {
            paths: p.clone(),
            port: d.info.port,
            token: d.token.clone(),
            terminals: Arc::new(move || terminals.load(Ordering::SeqCst)),
            announce: Arc::new(move |m: &Value| said.lock().unwrap().push(m.clone())),
        }
    }

    fn wait_for(what: &str, f: impl Fn() -> bool) {
        let until = Instant::now() + Duration::from_secs(10);
        while Instant::now() < until {
            if f() {
                return;
            }
            thread::sleep(Duration::from_millis(20));
        }
        panic!("timed out: {what}");
    }

    /// Armed while a terminal runs: it waits; called off and armed again, then the terminal ends: new work is
    /// refused, the clients hear "restarting", and it stops.
    #[test]
    fn an_armed_daemon_waits_for_its_work_then_refuses_new_work_and_stops() {
        let p = temp("watch");
        let d = daemon::serve(&p).unwrap();
        let (terminals, said) = (Arc::new(std::sync::atomic::AtomicUsize::new(1)), Arc::new(Mutex::new(vec![])));
        let h = here(&d, &p, terminals.clone(), said.clone());
        let s = swap(d.info.port);
        *s.armed.lock().unwrap() = Some((Instant::now(), "test".into()));
        let (s2, h2) = (s.clone(), h.clone());
        let watcher = thread::spawn(move || watch(&s2, &h2, Duration::from_millis(30)));
        thread::sleep(Duration::from_millis(200));
        // busy: still serving, nothing refused
        assert!(daemon::status(&p).is_some());
        assert!(!refuses(d.info.port, "/api/pty/spawn"));
        assert_eq!(route("GET", "/api/update", &Value::Null, h.clone()).1["busy"]["terminals"], 1);
        // the terminal ends: it goes
        terminals.store(0, Ordering::SeqCst);
        watcher.join().unwrap();
        assert!(refuses(d.info.port, "/api/pty/spawn"));
        assert!(refuses(d.info.port, "/api/approval/ask"));
        assert!(!refuses(d.info.port, "/api/status"));
        assert_eq!(said.lock().unwrap()[0]["type"], "restarting");
        d.wait();
        assert!(daemon::read_info(&p).is_none(), "daemon.json goes with it");
        let _ = std::fs::remove_dir_all(&p.dir);
    }

    #[test]
    fn called_off_it_keeps_serving() {
        let p = temp("off");
        let d = daemon::serve(&p).unwrap();
        let h = here(&d, &p, Arc::new(std::sync::atomic::AtomicUsize::new(1)), Arc::new(Mutex::new(vec![])));
        let s = swap(d.info.port);
        *s.armed.lock().unwrap() = Some((Instant::now(), "test".into()));
        assert_eq!(route("DELETE", "/api/restart-when-idle", &Value::Null, h.clone()).1["armed"], false);
        let (s2, h2) = (s.clone(), h.clone());
        // a watcher finds it called off and ends without stopping anything
        thread::spawn(move || watch(&s2, &h2, Duration::from_millis(10))).join().unwrap();
        assert!(daemon::status(&p).is_some());
        assert_eq!(route("GET", "/api/update", &Value::Null, h).1["restartWhenIdle"], false);
        d.shutdown();
        d.wait();
        let _ = std::fs::remove_dir_all(&p.dir);
    }

    /// A daemon of another version, as far as `ensure` looks: what it's asked is kept.
    struct Fake {
        p: Paths,
        asked: Arc<Mutex<Vec<String>>>,
    }

    /// The app these tests are (a path only: the fakes compare it, nothing runs it).
    fn app() -> PathBuf {
        std::env::temp_dir().join("maestro-update-test-app")
    }

    /// `version` and `caps` in its hello; `busy` from `GET /api/update` (None: a daemon from before step 7, which
    /// has no such route, with `ptys` terminals). It serves `app()`, and no app is on it.
    fn fake(name: &str, version: &str, caps: &[&str], busy: Option<u64>, ptys: u64) -> Fake {
        fake_for(name, version, caps, busy, ptys, Some(daemon::exe_path(&app())), 0)
    }

    /// `fake`, serving `serves` (None: no app, as when started from the CLI), with `apps` apps on it.
    fn fake_for(name: &str, version: &str, caps: &[&str], busy: Option<u64>, ptys: u64, serves: Option<String>, apps: u64) -> Fake {
        use std::io::{BufRead, BufReader, Read, Write};
        let p = temp(name);
        let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = l.local_addr().unwrap().port();
        let info = Info { pid: std::process::id(), port, version: version.into(), protocol: PROTOCOL, started_at: 1 };
        std::fs::write(p.info(), serde_json::to_string(&info).unwrap()).unwrap();
        std::fs::write(p.token(), "fake-token").unwrap();
        let asked = Arc::new(Mutex::new(vec![]));
        let (log, caps, version, dir) = (asked.clone(), caps.iter().map(|c| c.to_string()).collect::<Vec<_>>(), version.to_string(), p.clone());
        thread::spawn(move || {
            for c in l.incoming().flatten() {
                let mut r = BufReader::new(c.try_clone().unwrap());
                let mut line = String::new();
                r.read_line(&mut line).unwrap();
                let mut len = 0;
                loop {
                    let mut h = String::new();
                    r.read_line(&mut h).unwrap();
                    if h.trim().is_empty() {
                        break;
                    }
                    if let Some(v) = h.to_ascii_lowercase().strip_prefix("content-length:") {
                        len = v.trim().parse().unwrap();
                    }
                }
                let mut body = vec![0; len];
                r.read_exact(&mut body).unwrap();
                let route: Vec<&str> = line.split_whitespace().take(2).collect();
                let route = route.join(" ");
                log.lock().unwrap().push(route.clone());
                let armed = log.lock().unwrap().iter().any(|r| r == "POST /api/restart-when-idle");
                let (code, v) = match route.as_str() {
                    "GET /api/status" => (200, json!({ "info": info, "clients": 1, "apps": apps, "capabilities": caps, "ptys": ptys })),
                    "POST /api/hello" => (200, json!({ "version": version, "protocol": PROTOCOL, "capabilities": caps, "app": serves })),
                    "GET /api/update" if busy.is_some() => (200, json!({ "busy": { "total": busy }, "restartWhenIdle": armed })),
                    "POST /api/restart-when-idle" => (200, json!({ "armed": true })),
                    "POST /api/shutdown" => (200, json!({ "ok": true })),
                    _ => (404, json!({})),
                };
                let b = v.to_string();
                let mut c = c;
                let _ = write!(c, "HTTP/1.1 {code} X\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{b}", b.len());
                if route == "POST /api/shutdown" {
                    let _ = std::fs::remove_file(dir.info());
                    return;
                }
            }
        });
        Fake { p, asked }
    }

    impl Fake {
        fn asked(&self, route: &str) -> usize {
            self.asked.lock().unwrap().iter().filter(|r| *r == route).count()
        }
    }

    const NEED: &[&str] = &["events", "status"];

    /// A busy older daemon that can do what's needed: used, and asked once to restart when idle.
    #[test]
    fn a_busy_older_daemon_is_used_and_asked_to_restart_when_idle() {
        let f = fake("later", "0.0.1", NEED, Some(2), 2);
        let info = ensure(&f.p, Path::new("no-such-cli"), NEED, &app()).expect("the old daemon is used meanwhile");
        assert_eq!(info.version, "0.0.1");
        assert_eq!(f.asked("POST /api/restart-when-idle"), 1);
        assert_eq!(f.asked("POST /api/shutdown"), 0, "nothing working is stopped");
        // asked again (the link reconnecting): not armed twice
        ensure(&f.p, Path::new("no-such-cli"), NEED, &app()).unwrap();
        assert_eq!(f.asked("POST /api/restart-when-idle"), 1);
        let _ = std::fs::remove_dir_all(&f.p.dir);
    }

    /// A busy daemon that lacks what's needed: not used (the app runs without it), asked to restart when idle.
    #[test]
    fn a_busy_unable_daemon_is_not_used_and_asked_to_restart_when_idle() {
        let f = fake("now", VERSION, &["events"], Some(1), 1);
        let e = ensure(&f.p, Path::new("no-such-cli"), NEED, &app()).unwrap_err();
        assert!(e.contains("다시 시작"), "{e}");
        assert_eq!(f.asked("POST /api/restart-when-idle"), 1);
        assert_eq!(f.asked("POST /api/shutdown"), 0);
        let _ = std::fs::remove_dir_all(&f.p.dir);
    }

    /// An idle older daemon is restarted at once (here the start then fails: no CLI to start from).
    #[test]
    fn an_idle_older_daemon_is_restarted_at_once() {
        let f = fake("idle", "0.0.1", NEED, Some(0), 0);
        assert!(ensure(&f.p, Path::new("no-such-cli"), NEED, &app()).is_err());
        assert_eq!(f.asked("POST /api/shutdown"), 1);
        assert_eq!(f.asked("POST /api/restart-when-idle"), 0);
        let _ = std::fs::remove_dir_all(&f.p.dir);
    }

    /// A daemon from before step 7 (no `/api/update`): as step 3 did, kept while its terminals run.
    #[test]
    fn a_daemon_from_before_this_keeps_its_terminals() {
        let f = fake("old", "0.0.1", NEED, None, 1);
        let e = ensure(&f.p, Path::new("no-such-cli"), NEED, &app()).unwrap_err();
        assert!(e.contains("터미널"), "{e}");
        assert_eq!(f.asked("POST /api/shutdown"), 0);
        let _ = std::fs::remove_dir_all(&f.p.dir);
    }

    /// A busy daemon serving another app (or none) starts nothing for this one: not used, asked to restart when idle.
    #[test]
    fn a_busy_daemon_for_no_app_is_not_used_and_asked_to_restart_when_idle() {
        let f = fake_for("no-app", VERSION, NEED, Some(1), 1, None, 0);
        let e = ensure(&f.p, Path::new("no-such-cli"), NEED, &app()).unwrap_err();
        assert!(e.contains("다시 시작"), "{e}");
        assert_eq!(f.asked("POST /api/restart-when-idle"), 1);
        assert_eq!(f.asked("POST /api/shutdown"), 0);
        let _ = std::fs::remove_dir_all(&f.p.dir);
    }

    /// One another app is using stays theirs: not asked to restart (the two would take it from each other).
    #[test]
    fn a_daemon_another_app_uses_is_left_to_it() {
        let other = Some(daemon::exe_path(&std::env::temp_dir().join("another-maestro")));
        let f = fake_for("theirs", "0.0.1", NEED, Some(1), 1, other, 1);
        let e = ensure(&f.p, Path::new("no-such-cli"), NEED, &app()).unwrap_err();
        assert!(e.contains("다른 Maestro"), "{e}");
        assert_eq!(f.asked("POST /api/restart-when-idle"), 0);
        assert_eq!(f.asked("POST /api/shutdown"), 0);
        let _ = std::fs::remove_dir_all(&f.p.dir);
    }

    /// An older daemon that isn't this build's (here: the OS won't say who it is) gets the requests with no secret in
    /// them, asking it to restart when idle, but isn't used.
    #[test]
    fn an_untrusted_daemon_is_only_asked_to_restart_when_idle() {
        let f = fake("untrusted", "0.0.1", NEED, Some(1), 1);
        daemon::NO_PEER.with(|n| n.set(true));
        let e = ensure(&f.p, Path::new("no-such-cli"), NEED, &app()).unwrap_err();
        daemon::NO_PEER.with(|n| n.set(false));
        assert_eq!(e, daemon::UNKNOWN_PEER);
        assert_eq!(f.asked("POST /api/restart-when-idle"), 1);
        assert_eq!(f.asked("POST /api/shutdown"), 0);
        let _ = std::fs::remove_dir_all(&f.p.dir);
    }

    #[test]
    fn a_same_version_daemon_is_just_used() {
        let f = fake("same", VERSION, NEED, Some(3), 3);
        assert_eq!(ensure(&f.p, Path::new("no-such-cli"), NEED, &app()).unwrap().version, VERSION);
        assert_eq!(f.asked("GET /api/update"), 0);
        let _ = std::fs::remove_dir_all(&f.p.dir);
    }

    #[test]
    fn a_waiting_prompt_counts_as_work() {
        let p = temp("prompt");
        let d = daemon::serve(&p).unwrap();
        let h = here(&d, &p, Arc::new(std::sync::atomic::AtomicUsize::new(0)), Arc::new(Mutex::new(vec![])));
        assert!(h.idle());
        let me = || Some("me".to_string());
        let ledger = crate::daemon_approval::ledger(d.info.port);
        let (code, asked) = ledger.route("POST", "/api/approval/ask", &json!({ "worktreePath": "C:/w", "toolName": "Bash", "key": "a-key-of-sixteen-or-more" }), &me);
        assert_eq!(code, 200);
        assert_eq!(h.busy()["approvals"], 1);
        assert!(!h.idle());
        ledger.route("POST", "/api/approval/done", &json!({ "id": asked["id"], "key": "a-key-of-sixteen-or-more" }), &me);
        assert!(h.idle());
        d.shutdown();
        d.wait();
        let _ = std::fs::remove_dir_all(&p.dir);
    }
}
