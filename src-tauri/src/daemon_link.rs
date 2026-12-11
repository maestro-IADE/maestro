//! The app's link to `maestro daemon` (issue #72): started when none runs, then connected to its event socket,
//! again after it drops. `MAESTRO_NO_DAEMON=1` turns it off, and everything runs in the app as before.
//!
//! - Step 3: while connected, new terminals start in the daemon (`DaemonPty`, set as pty.rs's host); while not,
//!   in the app (`LocalPty`). A terminal stays where it started.
//! - Output comes as `pty.data` messages with byte offsets. Each terminal remembers the next offset it expects: a
//!   message that skips ahead, or a reconnect, asks the daemon for what was missed (`/api/pty/replay`), so a dropped
//!   connection loses nothing the daemon still keeps (1 MB per terminal).
//! - The daemon kills this app's terminals once it has been gone 10 s (`daemon_pty::LEASE`), and at once when the
//!   app quits (`shutdown`): closing the app ends its terminals, as before.

use crate::daemon::{self, Conn, HttpError, Paths};
use crate::pty::{LocalPty, OnData, OnExit, PtyHost, PtyProc};
use crate::ptyproc::SpawnReq;
use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::hash::BuildHasher;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::thread;
use std::time::{Duration, Instant};

/// What the app needs from its daemon.
const NEED: &[&str] = &["events", "status", "pty"];

/// How long the app waits for a lost daemon before it counts its terminals there as ended: the daemon has killed
/// them by then anyway (`daemon_pty::LEASE`).
const LOST_AFTER: Duration = Duration::from_secs(12);

static LINK: OnceLock<Arc<Link>> = OnceLock::new();

/// The app run's first try to reach its daemon is over (connected, or failed): what an agent's start waits on, so a
/// reopened app doesn't start an agent beside the terminal or chat runtime it left in the daemon (`wait_first_try`).
static FIRST_TRY: FirstTry = FirstTry { over: Mutex::new(false), cv: std::sync::Condvar::new() };

/// Whether something has happened once yet, to wait on.
struct FirstTry {
    over: Mutex<bool>,
    cv: std::sync::Condvar,
}

impl FirstTry {
    fn end(&self) {
        *self.over.lock().unwrap() = true;
        self.cv.notify_all();
    }

    /// Until it's over, at most `max`.
    fn wait(&self, max: Duration) {
        let over = self.over.lock().unwrap();
        let _ = self.cv.wait_timeout_while(over, max, |o| !*o);
    }
}
/// The thread that started the link (Tauri's main one): never kept waiting.
static STARTER: OnceLock<thread::ThreadId> = OnceLock::new();
/// Called on every connect (main.rs: chat runtime hosts left by an earlier run are taken over then).
static ON_CONNECT: OnceLock<Box<dyn Fn() + Send + Sync>> = OnceLock::new();

fn first_try_over() {
    FIRST_TRY.end();
}

/// Waits (at most `max`) until the app run's first try to reach its daemon is over; at once when there's no daemon
/// or it's over already, and never on the thread that started the link. Whether the app is connected then.
pub fn wait_first_try(max: Duration) -> bool {
    let Some(link) = LINK.get() else { return false };
    if STARTER.get() != Some(&thread::current().id()) {
        FIRST_TRY.wait(max);
    }
    link.conn.lock().unwrap().is_some()
}

/// `f` runs (on a thread of its own) each time the app connects to its daemon.
pub fn on_connect(f: impl Fn() + Send + Sync + 'static) {
    let _ = ON_CONNECT.set(Box::new(f));
}

/// The names of processes left running in the daemon by app runs that are gone (terminals, runtime hosts): this run
/// takes them over. Empty without a daemon.
pub fn left() -> Vec<String> {
    let Some(link) = LINK.get() else { return vec![] };
    if link.conn.lock().unwrap().is_none() {
        return vec![];
    }
    match link.request("/api/pty/left", &json!({})) {
        Ok((200, v)) => v.as_array().into_iter().flatten().filter_map(|n| n.as_str().map(String::from)).collect(),
        _ => vec![],
    }
}

/// The `maestro` CLI built next to this app: it's also the daemon, and the only one the app trusts.
fn cli_exe() -> Option<PathBuf> {
    daemon::app_cli()
}

pub fn start(home: &Path) {
    if std::env::var_os("MAESTRO_NO_DAEMON").is_some_and(|v| v == "1") {
        return;
    }
    // the app can't make sure the daemon is its own here: no daemon, everything in the app
    if !daemon::peers_can_be_told() {
        eprintln!("[maestro] daemon: this system doesn't say who's at the other end of a connection; running without it");
        return;
    }
    let Some(exe) = cli_exe() else {
        eprintln!("[maestro] daemon: maestro-cli not found next to the app");
        return;
    };
    // the app run's one key: approvals (approval_daemon.rs) and processes alike
    let link = LINK.get_or_init(|| Link::with_key(Paths::of_home(home), crate::approval_daemon::run_key(), Some(exe.clone()))).clone();
    let _ = STARTER.set(thread::current().id());
    // this app's executable: the daemon starts processes for it alone
    let Ok(app) = std::env::current_exe() else {
        first_try_over();
        return;
    };
    thread::spawn(move || {
        let mut wait = Duration::from_secs(2);
        // since when the link is down (None: up, or never was)
        let mut lost: Option<Instant> = None;
        loop {
            // another version's daemon is swapped once it's idle (daemon_update.rs, step 7)
            match crate::daemon_update::ensure(&link.p, &exe, NEED, &app) {
                Ok(info) => {
                    wait = Duration::from_secs(2);
                    match daemon::connect_as(&link.p, Some(&link.owner), daemon::CLIENT_TIMEOUT, link.cli.as_deref()) {
                        Ok((conn, reader)) => {
                            lost = None;
                            daemon::log(&link.p, &format!("app connected (app {}, daemon {})", daemon::VERSION, info.version));
                            *link.conn.lock().unwrap() = Some(conn);
                            crate::pty::set_host(Some(Arc::new(DaemonPty(link.clone()))));
                            link.catch_up();
                            first_try_over();
                            if let Some(f) = ON_CONNECT.get() {
                                thread::spawn(f);
                            }
                            let l = link.clone();
                            if let Err(e) = reader.run(|m| l.on_message(&m)) {
                                daemon::log(&link.p, &format!("app link dropped: {e}"));
                            }
                        }
                        Err(e) => {
                            daemon::log(&link.p, &format!("app link failed: {e}"));
                            first_try_over();
                        }
                    }
                    // until it's back, new terminals start in the app
                    crate::pty::set_host(None);
                    *link.conn.lock().unwrap() = None;
                    lost.get_or_insert_with(Instant::now);
                }
                Err(e) => {
                    first_try_over();
                    eprintln!("[maestro] daemon: {e}");
                    wait = (wait * 2).min(Duration::from_secs(60));
                    lost.get_or_insert_with(Instant::now);
                }
            }
            link.settle(lost, LOST_AFTER);
            // terminals waiting on the link are looked at often enough to end them in time
            let pause = if link.remotes.lock().unwrap().is_empty() { wait } else { wait.min(Duration::from_secs(2)) };
            thread::sleep(pause);
        }
    });
}

/// The app is closing: its chat runtimes in the daemon end now (their state was the app's), its terminals stay for
/// the app to take over when it's back (`adopt`).
pub fn shutdown() {
    if let Some(link) = LINK.get() {
        let _ = link.request("/api/pty/kill-owner", &json!({ "keepTerminals": true }));
    }
}

/// "완전히 끝내기": the daemon stops, and every process it ran with it.
pub fn quit_all() {
    if let Some(link) = LINK.get() {
        let _ = link.request("/api/pty/kill-owner", &json!({}));
        let _ = daemon::stop(&link.p);
    }
}

/// Whether a terminal called `name` stays in the daemon when the app closes: an agent's CLI and a terminal tab do;
/// setup terminals (설정's install and login, a worktree's '준비') don't: they're for this run's work.
pub fn keepable(name: &str) -> bool {
    !name.starts_with("setup:") && !name.starts_with("term:setup-")
}

/// Ends terminals left running by an earlier run of the app that this one hasn't taken over: called `name` (and its
/// chat runtime's host), or running in `under` or below (a worktree discarded). How many.
pub fn kill_left(name: Option<&str>, under: Option<&str>) -> usize {
    let Some(link) = LINK.get() else { return 0 };
    if link.conn.lock().unwrap().is_none() {
        return 0;
    }
    // an agent's chat runtime host (runtime_host.rs) goes with its terminal
    link.kill_left(name, under) + name.map_or(0, |n| link.kill_left(Some(&crate::runtime_host::name_of(n)), None))
}

/// Ends the chat runtime host an earlier run of the app left for `worktree` (an agent starting on its terminal
/// instead), if there is one and this run hasn't taken it over.
pub fn kill_left_host(worktree: &str) {
    let Some(link) = LINK.get() else { return };
    if link.conn.lock().unwrap().is_none() {
        return;
    }
    link.kill_left(Some(&crate::runtime_host::name_of(worktree)), None);
}

impl Link {
    fn kill_left(&self, name: Option<&str>, under: Option<&str>) -> usize {
        match self.request("/api/pty/kill-left", &json!({ "name": name, "under": under })) {
            Ok((200, v)) => v["killed"].as_u64().unwrap_or(0) as usize,
            _ => 0,
        }
    }
}

/// Whether the daemon has a terminal called `name` left running by an app run that's gone (this app closed and
/// reopened): starting `name` again takes it over.
pub fn left_running(name: &str) -> bool {
    let Some(link) = LINK.get() else { return false };
    if link.conn.lock().unwrap().is_none() {
        return false;
    }
    match link.request("/api/pty/left", &json!({})) {
        Ok((200, v)) => v.as_array().is_some_and(|a| a.iter().any(|n| n.as_str() == Some(name))),
        _ => false,
    }
}

/// One output stream of a process in the daemon: the byte offset of the next output expected, and where it goes.
struct Stream {
    next: Mutex<u64>,
    on_data: Mutex<OnData>,
}

/// How a process in the daemon ended: its exit code (None: killed by a signal).
type OnEnd = Box<dyn FnOnce(Option<i64>) + Send>;

/// A process in the daemon (a terminal: one stream; a runtime: stdout and stderr), as the app sees it.
struct Remote {
    streams: Vec<Stream>,
    on_exit: Mutex<Option<OnEnd>>,
}

impl Remote {
    fn new(on_data: Vec<OnData>, on_exit: OnEnd) -> Arc<Remote> {
        Arc::new(Remote { streams: on_data.into_iter().map(|f| Stream { next: Mutex::new(0), on_data: Mutex::new(f) }).collect(), on_exit: Mutex::new(Some(on_exit)) })
    }

    /// A terminal's: its exit code as the terminal reports it (1 when there's none).
    fn terminal(on_data: OnData, on_exit: OnExit) -> Arc<Remote> {
        Remote::new(vec![on_data], Box::new(move |c| on_exit(c.unwrap_or(1) as u32)))
    }
}

pub struct Link {
    p: Paths,
    /// this app run's owner key (64 hex digits, in memory only): the daemon lets only its holder write to, kill,
    /// replay or list the processes started with it, sends their output only to a WebSocket that gave it, and keeps
    /// them only while such a WebSocket is open. Never logged, and not part of any process id.
    owner: String,
    /// this app run's tag in process ids (not secret)
    tag: String,
    /// the CLI built with this app: what the daemon's image must be before the key goes to it (`daemon::trusted`)
    cli: Option<PathBuf>,
    conn: Mutex<Option<Arc<Conn>>>,
    remotes: Mutex<HashMap<String, Arc<Remote>>>,
    seq: AtomicU64,
}

impl Link {
    /// A link with a key of its own (tests: two apps).
    #[cfg(test)]
    fn new(p: Paths) -> Arc<Link> {
        // std's RandomState is seeded randomly per instance (no crate needed); four of them make 256 bits
        let part = |i: u64| std::collections::hash_map::RandomState::new().hash_one((i, std::process::id(), std::time::SystemTime::now()));
        let cli = crate::daemon::built_cli();
        Link::with_key(p, (0..4).map(|i| format!("{:016x}", part(i))).collect(), Some(cli))
    }

    fn with_key(p: Paths, owner: String, cli: Option<PathBuf>) -> Arc<Link> {
        let tag = format!("app-{:08x}", std::collections::hash_map::RandomState::new().hash_one(std::process::id()) as u32);
        Arc::new(Link { p, owner, tag, cli, conn: Mutex::new(None), remotes: Mutex::new(HashMap::new()), seq: AtomicU64::new(0) })
    }

    /// The body of a request about our processes: with our owner key.
    fn owned(&self, body: &Value) -> Value {
        let mut b = body.clone();
        b["owner"] = self.owner.clone().into();
        b
    }

    /// An HTTP request to the daemon, with our owner key, once it's checked to be ours: Err when it can't be reached
    /// or isn't.
    fn request(&self, path: &str, body: &Value) -> Result<(u16, Value), String> {
        self.secure(path, body).map_err(|e| e.to_string())
    }

    fn secure(&self, path: &str, body: &Value) -> Result<(u16, Value), HttpError> {
        daemon::secure_request(&self.p, self.cli.as_deref(), path, &self.owned(body))
    }

    fn send(&self, m: &Value) -> Result<(), String> {
        let conn = self.conn.lock().unwrap().clone().ok_or("데몬과 연결이 끊겼어요")?;
        conn.send(m)
    }

    fn on_message(&self, m: &Value) {
        let id = m["id"].as_str().unwrap_or("");
        let Some(r) = self.remotes.lock().unwrap().get(id).cloned() else { return };
        match m["type"].as_str() {
            Some("pty.data") | Some("proc.data") => {
                let stream = m["stream"].as_u64().unwrap_or(0) as usize;
                let (at, data) = (m["at"].as_u64().unwrap_or(0), B64.decode(m["b64"].as_str().unwrap_or("")).unwrap_or_default());
                self.deliver(id, &r, stream, at, data);
            }
            Some("pty.exit") | Some("proc.exit") => self.ended(id, &r, m["code"].as_i64()),
            _ => {}
        }
    }

    /// Output of `stream` at byte `at`: what was missed before it is asked for first, what was already had is
    /// dropped.
    fn deliver(&self, id: &str, r: &Remote, stream: usize, at: u64, data: Vec<u8>) {
        let Some(st) = r.streams.get(stream) else { return };
        let mut next = st.next.lock().unwrap();
        if at > *next {
            if let Ok((200, v)) = self.request("/api/pty/replay", &json!({ "id": id, "stream": stream, "from": *next })) {
                let (from, missed) = (v["at"].as_u64().unwrap_or(*next), B64.decode(v["b64"].as_str().unwrap_or("")).unwrap_or_default());
                take(st, &mut next, from, missed);
            }
        }
        take(st, &mut next, at, data);
    }

    fn ended(&self, id: &str, r: &Remote, code: Option<i64>) {
        self.remotes.lock().unwrap().remove(id);
        if let Some(f) = r.on_exit.lock().unwrap().take() {
            // off the socket's thread: an exit runs the agent's own callbacks
            thread::spawn(move || f(code));
        }
    }

    /// While the link is down (since `lost`): the terminals in the daemon have ended once the daemon is gone (it
    /// holds no lock and doesn't answer; its terminals went with it), or once it has been away for `after` (it has
    /// killed them then, `daemon_pty::LEASE`). Without this they'd wait forever when no daemon comes back.
    fn settle(&self, lost: Option<Instant>, after: Duration) {
        let Some(since) = lost else { return };
        if self.remotes.lock().unwrap().is_empty() {
            return;
        }
        let gone = !daemon::alive(&self.p);
        if !gone && since.elapsed() < after {
            return;
        }
        let all: Vec<(String, Arc<Remote>)> = self.remotes.lock().unwrap().drain().collect();
        daemon::log(&self.p, &format!("{} terminal(s) ended with the link ({})", all.len(), if gone { "the daemon is gone" } else { "away too long" }));
        for (id, r) in all {
            self.ended(&id, &r, Some(1));
        }
    }

    /// What one process printed since we last had it (all of it kept, for one just taken over).
    fn catch_up_one(&self, id: &str) {
        let Some(r) = self.remotes.lock().unwrap().get(id).cloned() else { return };
        for (stream, st) in r.streams.iter().enumerate() {
            let mut next = st.next.lock().unwrap();
            if let Ok((200, v)) = self.request("/api/pty/replay", &json!({ "id": id, "stream": stream, "from": *next })) {
                let (at, data) = (v["at"].as_u64().unwrap_or(*next), B64.decode(v["b64"].as_str().unwrap_or("")).unwrap_or_default());
                take(st, &mut next, at, data);
            }
        }
    }

    /// After a (re)connect: what each terminal printed meanwhile, and whether it ended. One the daemon no longer
    /// knows (it restarted) has ended.
    fn catch_up(&self) {
        let all: Vec<(String, Arc<Remote>)> = self.remotes.lock().unwrap().iter().map(|(k, v)| (k.clone(), v.clone())).collect();
        'each: for (id, r) in all {
            let mut ended = None;
            for (stream, st) in r.streams.iter().enumerate() {
                let from = *st.next.lock().unwrap();
                match self.request("/api/pty/replay", &json!({ "id": id, "stream": stream, "from": from })) {
                    Ok((200, v)) => {
                        let (at, data) = (v["at"].as_u64().unwrap_or(from), B64.decode(v["b64"].as_str().unwrap_or("")).unwrap_or_default());
                        take(st, &mut st.next.lock().unwrap(), at, data);
                        if v["ended"].as_bool() == Some(true) {
                            ended = Some(v["exit"].as_i64());
                        }
                    }
                    Ok((404, _)) => {
                        daemon::log(&self.p, &format!("{id}: gone from the daemon"));
                        self.ended(&id, &r, Some(1));
                        continue 'each;
                    }
                    _ => continue 'each,
                }
            }
            if let Some(code) = ended {
                self.ended(&id, &r, code);
            }
        }
    }
}

/// Passes on the part of `data` (output from byte `at`) past `next`, and moves `next` to its end. Bytes the daemon
/// no longer keeps (`at` past `next` after a replay) are skipped.
fn take(r: &Stream, next: &mut u64, at: u64, data: Vec<u8>) {
    let end = at + data.len() as u64;
    if end <= *next {
        return;
    }
    let skip = next.saturating_sub(at) as usize;
    *next = end;
    let rest = if skip == 0 { data } else { data[skip..].to_vec() };
    (r.on_data.lock().unwrap())(rest);
}

/// New terminals start in the daemon.
struct DaemonPty(Arc<Link>);

impl PtyHost for DaemonPty {
    /// A terminal of this name left running while the app was closed is taken over (what it printed meanwhile
    /// comes first); else a new one starts.
    fn spawn(&self, key: &str, req: SpawnReq, on_data: OnData, on_exit: OnExit) -> Result<Arc<dyn PtyProc>, String> {
        let (mut d, mut e) = (Some(on_data), Some(on_exit));
        if keepable(key) {
            if let Some(proc) = self.0.adopt(key, &mut d, &mut e) {
                return proc;
            }
        }
        self.spawn_new(key, req, d.ok_or("터미널을 시작하지 못했어요")?, e.ok_or("터미널을 시작하지 못했어요")?)
    }
}

impl Link {
    /// Takes over terminal `name` if the daemon kept it for us; else hands `on_data`/`on_exit` back untouched.
    fn adopt(self: &Arc<Self>, name: &str, on_data: &mut Option<OnData>, on_exit: &mut Option<OnExit>) -> Option<Result<Arc<dyn PtyProc>, String>> {
        let Ok((200, v)) = self.request("/api/pty/adopt", &json!({ "name": name })) else { return None };
        let id = v["id"].as_str()?.to_string();
        self.remotes.lock().unwrap().insert(id.clone(), Remote::terminal(on_data.take()?, on_exit.take()?));
        // what it printed so far (live output after a gap asks for it too)
        let (l, i) = (self.clone(), id.clone());
        thread::spawn(move || l.catch_up_one(&i));
        daemon::log(&self.p, &format!("pty {name}: taken over from the daemon"));
        Some(Ok(Arc::new(RemoteProc { link: self.clone(), id, pid: v["pid"].as_u64().map(|p| p as u32), keep: true })))
    }
}

impl DaemonPty {
    fn spawn_new(&self, key: &str, mut req: SpawnReq, on_data: OnData, on_exit: OnExit) -> Result<Arc<dyn PtyProc>, String> {
        let link = &self.0;
        let id = format!("{}-{}", link.tag, link.seq.fetch_add(1, Ordering::SeqCst));
        // the app's environment, not the daemon's (it may have been started from another one)
        req.base = Some(std::env::vars_os().map(|(k, v)| (k.to_string_lossy().into_owned(), v.to_string_lossy().into_owned())).collect());
        // known before the request: output can come before its answer
        let (fallback_data, fallback_exit) = (Arc::new(Mutex::new(Some(on_data))), Arc::new(Mutex::new(Some(on_exit))));
        let (fd, fe) = (fallback_data.clone(), fallback_exit.clone());
        link.remotes.lock().unwrap().insert(
            id.clone(),
            Remote::terminal(
                Box::new(move |b| {
                    if let Some(f) = fd.lock().unwrap().as_mut() {
                        f(b)
                    }
                }),
                Box::new(move |c| {
                    if let Some(f) = fe.lock().unwrap().take() {
                        f(c)
                    }
                }),
            ),
        );
        let keep = keepable(key);
        let answer = link.secure("/api/pty/spawn", &json!({ "id": id, "name": key, "keep": keep, "req": req }));
        match answer {
            Ok((200, v)) => Ok(Arc::new(RemoteProc { link: link.clone(), id, pid: v["pid"].as_u64().map(|p| p as u32), keep })),
            other => {
                link.remotes.lock().unwrap().remove(&id);
                match other {
                    // the daemon serves another app (or doesn't know it's us), or is about to restart (503,
                    // daemon_update.rs): in the app, as before the daemon
                    Ok((code @ (403 | 503), _)) => {
                        daemon::log(&link.p, &format!("pty {key}: the daemon won't start it ({code}), started in the app"));
                        let on_data = fallback_data.lock().unwrap().take().ok_or("터미널을 시작하지 못했어요")?;
                        let on_exit = fallback_exit.lock().unwrap().take().ok_or("터미널을 시작하지 못했어요")?;
                        req.base = None;
                        LocalPty.spawn(key, req, on_data, on_exit)
                    }
                    // the daemon said why (the command can't start): as the app would
                    Ok((_, v)) => Err(v["error"].as_str().unwrap_or("터미널을 시작하지 못했어요").to_string()),
                    // the request reached it but the answer was lost: it may be running there, so not started twice
                    Err(HttpError::Io(e)) => {
                        let _ = link.request("/api/pty/kill", &json!({ "id": id }));
                        Err(format!("터미널을 시작하지 못했어요: {e}"))
                    }
                    // the daemon can't be reached, or isn't ours: in the app after all
                    Err(e @ (HttpError::Connect(_) | HttpError::Untrusted(_))) => {
                        daemon::log(&link.p, &format!("pty {key}: the daemon can't be reached ({e}), started in the app"));
                        let on_data = fallback_data.lock().unwrap().take().ok_or("터미널을 시작하지 못했어요")?;
                        let on_exit = fallback_exit.lock().unwrap().take().ok_or("터미널을 시작하지 못했어요")?;
                        req.base = None;
                        LocalPty.spawn(key, req, on_data, on_exit)
                    }
                }
            }
        }
    }
}

struct RemoteProc {
    link: Arc<Link>,
    id: String,
    pid: Option<u32>,
    /// stays when the app closes (`keepable`)
    keep: bool,
}

/// A chat runtime's process started in the daemon (step 4), for `acp::Client`: its stdout and stderr to read, its
/// stdin to write, its exit to wait on, and what reaches it there.
pub struct RemotePipe {
    pub stdout: ChanReader,
    pub stderr: ChanReader,
    pub stdin: RemoteInput,
    pub pid: Option<u32>,
    pub exited: std::sync::mpsc::Receiver<Option<i32>>,
    pub control: Arc<PipeControl>,
}

/// Bytes arriving from the daemon, read as a stream; it ends with the process.
pub struct ChanReader {
    rx: std::sync::mpsc::Receiver<Vec<u8>>,
    buf: Vec<u8>,
    pos: usize,
}

impl std::io::Read for ChanReader {
    fn read(&mut self, out: &mut [u8]) -> std::io::Result<usize> {
        while self.pos >= self.buf.len() {
            match self.rx.recv() {
                Ok(b) => {
                    self.buf = b;
                    self.pos = 0;
                }
                Err(_) => return Ok(0),
            }
        }
        let n = out.len().min(self.buf.len() - self.pos);
        out[..n].copy_from_slice(&self.buf[self.pos..self.pos + n]);
        self.pos += n;
        Ok(n)
    }
}

/// The process's stdin, over the WebSocket (in order); dropping it ends the input.
pub struct RemoteInput {
    link: Arc<Link>,
    id: String,
}

impl std::io::Write for RemoteInput {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        self.link.send(&json!({ "type": "proc.write", "id": self.id, "b64": B64.encode(buf) })).map_err(std::io::Error::other)?;
        Ok(buf.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

impl Drop for RemoteInput {
    fn drop(&mut self) {
        let _ = self.link.send(&json!({ "type": "proc.close", "id": self.id }));
    }
}

/// Reaches a runtime's process in the daemon: its whole tree killed there, whether any of it is left.
pub struct PipeControl {
    link: Arc<Link>,
    id: String,
}

impl PipeControl {
    pub fn kill(&self) {
        let _ = self.link.request("/api/pty/kill", &json!({ "id": self.id }));
    }

    pub fn tree_gone(&self) -> Option<bool> {
        self.link.request("/api/proc/tree-gone", &json!({ "id": self.id })).ok().and_then(|(_, v)| v["gone"].as_bool())
    }
}

/// Starts `cmd` (a chat runtime) in the daemon while the app is connected to one. None: not connected, or the
/// daemon can't be reached; the caller starts it itself, as before the daemon. An answer lost on the way is an
/// error (it may be running there), not a second start.
pub fn spawn_pipe(cmd: &std::process::Command) -> Option<std::io::Result<RemotePipe>> {
    LINK.get()?.clone().spawn_pipe(cmd)
}

/// Like `spawn_pipe`, as `name`, kept when the app closes (a runtime host, runtime_host.rs): a reopened app takes
/// it over (`adopt_pipe`).
pub fn spawn_kept_pipe(cmd: &std::process::Command, name: &str) -> Option<std::io::Result<RemotePipe>> {
    LINK.get()?.clone().spawn_pipe_as(cmd, Some(name), true)
}

/// The folder the daemon keeps its files in (`~/.maestro`), while the app is connected to its daemon. None: no
/// daemon (`MAESTRO_NO_DAEMON`, an OS that can't tell who's at the other end, no `maestro-cli`), or the link is down.
pub fn connected_dir() -> Option<PathBuf> {
    let link = LINK.get()?;
    link.conn.lock().unwrap().as_ref()?;
    Some(link.p.dir.clone())
}

/// A line in the daemon's log (`daemon.log`), while the app has a daemon.
pub fn log(msg: &str) {
    if let Some(link) = LINK.get() {
        daemon::log(&link.p, msg);
    }
}

/// Takes over the piped process `name` an earlier run of the app left in the daemon (`spawn_kept_pipe`): its pipes
/// from now on. What it wrote before isn't passed on (a runtime host says what it has when asked). None: no such
/// process, or no daemon.
pub fn adopt_pipe(name: &str) -> Option<RemotePipe> {
    LINK.get()?.adopt_pipe(name)
}

impl Link {
    fn spawn_pipe(self: Arc<Self>, cmd: &std::process::Command) -> Option<std::io::Result<RemotePipe>> {
        self.spawn_pipe_as(cmd, None, false)
    }

    /// Its stdout and stderr as streams, its exit as a channel: the `Remote` to register for process `id`.
    fn pipe_ends(self: &Arc<Self>, id: &str, pid: Option<u32>) -> (Arc<Remote>, RemotePipe) {
        let (out_tx, out_rx) = std::sync::mpsc::channel::<Vec<u8>>();
        let (err_tx, err_rx) = std::sync::mpsc::channel::<Vec<u8>>();
        let (exit_tx, exit_rx) = std::sync::mpsc::channel::<Option<i32>>();
        let r = Remote::new(
            vec![Box::new(move |b| { let _ = out_tx.send(b); }), Box::new(move |b| { let _ = err_tx.send(b); })],
            Box::new(move |c| { let _ = exit_tx.send(c.map(|c| c as i32)); }),
        );
        let rp = RemotePipe {
            stdout: ChanReader { rx: out_rx, buf: vec![], pos: 0 },
            stderr: ChanReader { rx: err_rx, buf: vec![], pos: 0 },
            stdin: RemoteInput { link: self.clone(), id: id.into() },
            pid,
            exited: exit_rx,
            control: Arc::new(PipeControl { link: self.clone(), id: id.into() }),
        };
        (r, rp)
    }

    fn adopt_pipe(self: &Arc<Self>, name: &str) -> Option<RemotePipe> {
        self.conn.lock().unwrap().as_ref()?;
        let Ok((200, v)) = self.request("/api/pty/adopt", &json!({ "name": name, "pipe": true })) else { return None };
        let id = v["id"].as_str()?.to_string();
        let (r, rp) = self.pipe_ends(&id, v["pid"].as_u64().map(|p| p as u32));
        // from where each stream was when it changed hands
        for (st, at) in r.streams.iter().zip(v["at"].as_array().into_iter().flatten()) {
            *st.next.lock().unwrap() = at.as_u64().unwrap_or(0);
        }
        self.remotes.lock().unwrap().insert(id.clone(), r);
        // what it wrote between the hand-over and the line above (live output after a gap asks for it too)
        let (l, i) = (self.clone(), id);
        thread::spawn(move || l.catch_up_one(&i));
        daemon::log(&self.p, &format!("{name}: taken over from the daemon"));
        Some(rp)
    }

    fn spawn_pipe_as(self: Arc<Self>, cmd: &std::process::Command, name: Option<&str>, keep: bool) -> Option<std::io::Result<RemotePipe>> {
    let link = self;
    link.conn.lock().unwrap().as_ref()?;
    let id = format!("{}-{}", link.tag, link.seq.fetch_add(1, Ordering::SeqCst));
    let mut req = crate::pipeproc::PipeReq::of(cmd);
    // the app's environment, not the daemon's
    req.base = Some(std::env::vars_os().map(|(k, v)| (k.to_string_lossy().into_owned(), v.to_string_lossy().into_owned())).collect());
    let (r, mut rp) = link.pipe_ends(&id, None);
    // known before the request: output can come before its answer
    link.remotes.lock().unwrap().insert(id.clone(), r);
    let answer = link.secure("/api/proc/spawn", &json!({ "id": id, "name": name.unwrap_or(&id), "keep": keep, "req": req }));
    match answer {
        Ok((200, v)) => {
            rp.pid = v["pid"].as_u64().map(|p| p as u32);
            Some(Ok(rp))
        }
        other => {
            link.remotes.lock().unwrap().remove(&id);
            match other {
                // the daemon serves another app, or is about to restart (503, daemon_update.rs): in the app, as
                // before the daemon
                Ok((code @ (403 | 503), _)) => {
                    daemon::log(&link.p, &format!("a runtime: the daemon won't start it ({code}), started in the app"));
                    None
                }
                Ok((_, v)) => Some(Err(std::io::Error::other(v["error"].as_str().unwrap_or("실행하지 못했어요").to_string()))),
                Err(HttpError::Io(e)) => {
                    let _ = link.request("/api/pty/kill", &json!({ "id": id }));
                    Some(Err(e))
                }
                Err(e @ (HttpError::Connect(_) | HttpError::Untrusted(_))) => {
                    daemon::log(&link.p, &format!("{}: the daemon can't be reached or isn't ours ({e}), started in the app", req.argv.first().map(String::as_str).unwrap_or("")));
                    None
                }
            }
        }
    }
    }
}

impl PtyProc for RemoteProc {
    /// Over the WebSocket, so keys arrive in the order typed.
    fn write(&self, data: &[u8]) -> Result<(), String> {
        self.link.send(&json!({ "type": "pty.write", "id": self.id, "b64": B64.encode(data) })).map_err(|e| format!("에이전트에 전송 실패: {e}"))
    }

    fn resize(&self, cols: u16, rows: u16) -> Result<(), String> {
        self.link.send(&json!({ "type": "pty.resize", "id": self.id, "cols": cols, "rows": rows }))
    }

    fn kill(&self) {
        let _ = self.link.request("/api/pty/kill", &json!({ "id": self.id }));
    }

    fn pid(&self) -> Option<u32> {
        self.pid
    }

    fn kept(&self) -> bool {
        self.keep
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc;
    use std::time::Instant;

    fn temp(name: &str) -> Paths {
        let dir = std::env::temp_dir().join(format!("maestro-link-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        Paths { dir }
    }

    fn echo_req(text: &str) -> SpawnReq {
        let argv: Vec<String> = if cfg!(windows) { vec!["cmd".into(), "/c".into(), format!("echo {text}")] } else { vec!["sh".into(), "-c".into(), format!("echo {text}")] };
        SpawnReq { argv, cwd: std::env::temp_dir().to_string_lossy().into_owned(), ops: vec![], base: None, cols: 80, rows: 24 }
    }

    /// A shell that prints what it reads (keys come back), until killed.
    fn shell_req() -> SpawnReq {
        let argv: Vec<String> = if cfg!(windows) { vec!["cmd".into(), "/q".into()] } else { vec!["sh".into()] };
        SpawnReq { argv, cwd: std::env::temp_dir().to_string_lossy().into_owned(), ops: vec![], base: None, cols: 80, rows: 24 }
    }

    /// A link to a daemon served in this test (with `lease`), connected and reading.
    /// A daemon serving this test binary as its app, and a link connected to it. Where this OS can't tell who's at
    /// the other end, the app can't trust a daemon: instead of the test, that the app runs on its own (a terminal
    /// and a runtime start in the app, nothing in the daemon, no key on a WebSocket), and None.
    fn linked(p: &Paths, lease: Duration) -> Option<(daemon::Daemon, Arc<Link>, thread::JoinHandle<()>)> {
        let d = daemon::serve_for(p, lease, Some(daemon::exe_path(&std::env::current_exe().unwrap()))).unwrap();
        let link = Link::new(p.clone());
        if !daemon::peers_can_be_told() || daemon::NO_PEER.with(|n| n.get()) {
            assert!(daemon::connect_as(p, Some(&link.owner), daemon::CLIENT_TIMEOUT, link.cli.as_deref()).is_err());
            *link.conn.lock().unwrap() = None;
            let (got, on_data, exited, on_exit) = collect();
            let _t = DaemonPty(link.clone()).spawn("test://alone", echo_req("in-the-app"), on_data, on_exit).unwrap();
            assert!(wait_for(|| String::from_utf8_lossy(&got.lock().unwrap()).contains("in-the-app")));
            assert_eq!(exited.recv_timeout(Duration::from_secs(15)).unwrap(), 0);
            assert!(link.clone().spawn_pipe(&pipe_cmd("exit 0")).is_none());
            assert_eq!(d.ptys.live(), 0);
            d.shutdown();
            d.wait();
            let _ = std::fs::remove_dir_all(&p.dir);
            return None;
        }
        let reader = connect(&link);
        Some((d, link, reader))
    }

    fn connect(link: &Arc<Link>) -> thread::JoinHandle<()> {
        let (conn, reader) = daemon::connect_as(&link.p, Some(&link.owner), daemon::CLIENT_TIMEOUT, link.cli.as_deref()).unwrap();
        *link.conn.lock().unwrap() = Some(conn);
        link.catch_up();
        let l = link.clone();
        thread::spawn(move || {
            let _ = reader.run(|m| l.on_message(&m));
        })
    }

    fn collect() -> (Arc<Mutex<Vec<u8>>>, OnData, mpsc::Receiver<u32>, OnExit) {
        let got = Arc::new(Mutex::new(vec![]));
        let g = got.clone();
        let (tx, rx) = mpsc::channel();
        (got, Box::new(move |b| g.lock().unwrap().extend(b)), rx, Box::new(move |c| { let _ = tx.send(c); }))
    }

    fn wait_for(what: impl Fn() -> bool) -> bool {
        let deadline = Instant::now() + Duration::from_secs(15);
        while !what() && Instant::now() < deadline {
            thread::sleep(Duration::from_millis(20));
        }
        what()
    }

    #[test]
    fn a_terminal_in_the_daemon_sends_output_and_exit_through_the_link() {
        let p = temp("echo");
        let Some((d, link, _)) = linked(&p, daemon_pty_lease()) else { return };
        let (got, on_data, exited, on_exit) = collect();
        let proc = DaemonPty(link.clone()).spawn("test://daemon-echo", echo_req("daemon-ok"), on_data, on_exit).unwrap();
        assert!(proc.pid().is_some());
        assert!(wait_for(|| String::from_utf8_lossy(&got.lock().unwrap()).contains("daemon-ok")));
        assert_eq!(exited.recv_timeout(Duration::from_secs(15)).unwrap(), 0);
        d.shutdown();
        d.wait();
        let _ = std::fs::remove_dir_all(&p.dir);
    }

    fn daemon_pty_lease() -> Duration {
        Duration::from_secs(60)
    }

    #[test]
    fn keys_reach_a_daemon_terminal_in_order_and_a_reconnect_replays_what_was_missed() {
        let p = temp("replay");
        let Some((d, link, reader)) = linked(&p, daemon_pty_lease()) else { return };
        let (got, on_data, _exited, on_exit) = collect();
        let proc = DaemonPty(link.clone()).spawn("test://daemon-shell", shell_req(), on_data, on_exit).unwrap();
        proc.write(b"echo first-line\r").unwrap();
        assert!(wait_for(|| String::from_utf8_lossy(&got.lock().unwrap()).matches("first-line").count() >= 2));
        // the connection drops; meanwhile the terminal prints more
        link.conn.lock().unwrap().take().unwrap().close();
        reader.join().unwrap();
        assert!(proc.write(b"x").is_err());
        let before = got.lock().unwrap().len();
        d.ptys.write(&format!("{}-0", link.tag), &link.owner, b"echo while-away\r").unwrap();
        thread::sleep(Duration::from_millis(800));
        assert_eq!(got.lock().unwrap().len(), before);
        // back: what was missed comes first, once
        let _reader = connect(&link);
        assert!(wait_for(|| String::from_utf8_lossy(&got.lock().unwrap()).contains("while-away")));
        proc.write(b"echo after-back\r").unwrap();
        assert!(wait_for(|| String::from_utf8_lossy(&got.lock().unwrap()).matches("after-back").count() >= 2));
        // nothing lost, nothing twice: the app has exactly what the terminal printed (the daemon keeps it all, under
        // 1 MB), whatever the terminal repaints
        let id = format!("{}-0", link.tag);
        let printed = || B64.decode(d.ptys.replay(&id, &link.owner, 0, 0).unwrap()["b64"].as_str().unwrap()).unwrap();
        assert!(wait_for(|| *got.lock().unwrap() == printed()), "app {:?}\ndaemon {:?}", String::from_utf8_lossy(&got.lock().unwrap()), String::from_utf8_lossy(&printed()));
        proc.kill();
        d.shutdown();
        d.wait();
        let _ = std::fs::remove_dir_all(&p.dir);
    }

    #[test]
    fn a_client_gone_past_the_lease_loses_its_runtimes_and_learns_it_on_return() {
        // a chat runtime: its state was the app's, so it doesn't outlive the app (a terminal does, step 6)
        let p = temp("lease");
        let Some((d, link, reader)) = linked(&p, Duration::from_millis(600)) else { return };
        let script = if cfg!(windows) { "set /p L=" } else { "read L" };
        let rp = link.clone().spawn_pipe(&pipe_cmd(script)).expect("connected").unwrap();
        link.conn.lock().unwrap().take().unwrap().close();
        reader.join().unwrap();
        assert!(wait_for(|| d.ptys.live() == 0));
        // back: it ended meanwhile
        let _reader = connect(&link);
        assert!(rp.exited.recv_timeout(Duration::from_secs(15)).is_ok());
        assert!(link.remotes.lock().unwrap().is_empty());
        d.shutdown();
        d.wait();
        let _ = std::fs::remove_dir_all(&p.dir);
    }

    #[test]
    fn quitting_kills_the_owners_terminals_and_a_restarted_daemon_reports_them_ended() {
        let p = temp("owner");
        let Some((d, link, _reader)) = linked(&p, daemon_pty_lease()) else { return };
        let (_got, on_data, exited, on_exit) = collect();
        let _proc = DaemonPty(link.clone()).spawn("test://daemon-owner", shell_req(), on_data, on_exit).unwrap();
        let (_, v) = link.request("/api/pty/kill-owner", &json!({ "owner": link.owner })).unwrap();
        assert_eq!(v["killed"], 1);
        assert!(exited.recv_timeout(Duration::from_secs(15)).is_ok());
        // a terminal the daemon never heard of (it restarted): ended on reconnect
        let (_g, on_data, exited, on_exit) = collect();
        link.remotes.lock().unwrap().insert("app-gone-9".into(), Remote::terminal(on_data, on_exit));
        link.catch_up();
        assert_eq!(exited.recv_timeout(Duration::from_secs(5)).unwrap(), 1);
        d.shutdown();
        d.wait();
        let _ = std::fs::remove_dir_all(&p.dir);
    }

    /// Through a real daemon process (no console of its own: DETACHED_PROCESS). Needs `cargo build --bin
    /// maestro-cli` first: `cargo test --bin maestro daemon_link -- --ignored`. `MAESTRO_TEST_HOLD=<secs>` keeps the
    /// shell up that long, to look at the desktop for a console window.
    #[test]
    #[ignore]
    fn a_terminal_runs_in_a_real_daemon_process() {
        let exe = crate::daemon::built_cli();
        assert!(exe.is_file(), "build maestro-cli first");
        let p = temp("real");
        let info = daemon::start(&p, &exe, Some(&std::env::current_exe().unwrap())).unwrap();
        assert_ne!(info.pid, std::process::id());
        let link = Link::new(p.clone());
        let _reader = connect(&link);
        let (got, on_data, exited, on_exit) = collect();
        let proc = DaemonPty(link.clone()).spawn("test://real", shell_req(), on_data, on_exit).unwrap();
        proc.write(b"echo from-the-daemon\r").unwrap();
        assert!(wait_for(|| String::from_utf8_lossy(&got.lock().unwrap()).matches("from-the-daemon").count() >= 2));
        let hold: u64 = std::env::var("MAESTRO_TEST_HOLD").ok().and_then(|v| v.parse().ok()).unwrap_or(0);
        thread::sleep(Duration::from_secs(hold));
        proc.kill();
        assert!(exited.recv_timeout(Duration::from_secs(15)).is_ok());
        assert!(daemon::stop(&p).unwrap());
        let _ = std::fs::remove_dir_all(&p.dir);
    }

    /// The whole terminal runtime on the daemon: the UI gets the same events as from a terminal in the app (a
    /// clean start, the output with its seq, the exit), and input goes through.
    #[test]
    fn the_pty_runtime_on_the_daemon_sends_the_same_events() {
        use crate::runtime::{Runtime as _, Terminal as _};
        let p = temp("runtime");
        let Some((d, link, _reader)) = linked(&p, daemon_pty_lease()) else { return };
        let rec = crate::sink::Recorder::new();
        let (tx, rx) = mpsc::channel();
        let argv: Vec<String> = shell_req().argv;
        let rt = crate::pty::PtyRuntime::start_on(&DaemonPty(link.clone()), rec.clone(), "test://runtime", &argv, &std::env::temp_dir(), &[("MAESTRO_T".into(), "on-daemon".into())], None, &[], false, false, Box::new(move || { let _ = tx.send(()); }), None).unwrap();
        let text = || rec.named("pty://data").iter().flat_map(|d| B64.decode(d["dataB64"].as_str().unwrap()).unwrap()).collect::<Vec<u8>>();
        // the variable Maestro set reached the shell in the daemon
        let echo = if cfg!(windows) { "echo %MAESTRO_T%\r" } else { "echo $MAESTRO_T\r" };
        rt.write(echo.as_bytes()).unwrap();
        assert!(wait_for(|| String::from_utf8_lossy(&text()).contains("on-daemon")));
        let data = rec.named("pty://data");
        assert_eq!(data[0]["dataB64"], "");
        assert_eq!(data[0]["seq"], 0);
        assert_eq!(data.last().unwrap()["seq"].as_u64().unwrap() as usize, text().len());
        assert_eq!(rt.snapshot().seq as usize, text().len());
        rt.kill();
        rx.recv_timeout(Duration::from_secs(15)).unwrap();
        assert_eq!(rec.named("pty://exit")[0]["worktreePath"], "test://runtime");
        d.shutdown();
        d.wait();
        let _ = std::fs::remove_dir_all(&p.dir);
    }

    /// What the agent sees when its daemon is gone for good: the terminal's exit event, the runtime no longer
    /// alive (so it can be started again), its own exit callback run.
    #[test]
    fn a_pty_runtime_whose_daemon_is_gone_ends_and_can_start_again() {
        use crate::runtime::Runtime as _;
        let p = temp("runtime-gone");
        let Some((d, link, reader)) = linked(&p, daemon_pty_lease()) else { return };
        let rec = crate::sink::Recorder::new();
        let (tx, rx) = mpsc::channel();
        let rt = crate::pty::PtyRuntime::start_on(&DaemonPty(link.clone()), rec.clone(), "test://runtime-gone", &shell_req().argv, &std::env::temp_dir(), &[], None, &[], false, false, Box::new(move || { let _ = tx.send(()); }), None).unwrap();
        assert!(rt.alive());
        // the daemon goes away without a word to the app
        link.conn.lock().unwrap().take().unwrap().close();
        reader.join().unwrap();
        d.shutdown();
        d.wait();
        link.settle(Some(Instant::now()), LOST_AFTER);
        rx.recv_timeout(Duration::from_secs(5)).expect("the agent's exit callback");
        assert!(!rt.alive());
        assert_eq!(rt.exit_code(), Some(1));
        assert_eq!(rec.named("pty://exit")[0]["worktreePath"], "test://runtime-gone");
        // started again: with no daemon, in the app
        let (tx, rx) = mpsc::channel();
        let again = crate::pty::PtyRuntime::start_on(&DaemonPty(link.clone()), rec.clone(), "test://runtime-gone", &echo_req("back-again").argv, &std::env::temp_dir(), &[], None, &[], false, false, Box::new(move || { let _ = tx.send(()); }), None).unwrap();
        rx.recv_timeout(Duration::from_secs(15)).unwrap();
        assert_eq!(again.exit_code(), Some(0));
        let _ = std::fs::remove_dir_all(&p.dir);
    }

    #[test]
    fn terminals_end_when_their_daemon_is_gone_or_away_too_long() {
        // gone: the link drops and the daemon stops (its terminals with it) with no one to tell
        let p = temp("gone");
        let Some((d, link, reader)) = linked(&p, daemon_pty_lease()) else { return };
        let (_g, on_data, exited, on_exit) = collect();
        let _proc = DaemonPty(link.clone()).spawn("test://gone", shell_req(), on_data, on_exit).unwrap();
        link.conn.lock().unwrap().take().unwrap().close();
        reader.join().unwrap();
        let lost = Some(Instant::now());
        // the daemon still runs: nothing ends yet
        link.settle(lost, Duration::from_secs(60));
        assert!(exited.try_recv().is_err());
        d.shutdown();
        d.wait();
        link.settle(lost, Duration::from_secs(60));
        assert_eq!(exited.recv_timeout(Duration::from_secs(5)).unwrap(), 1);
        assert!(link.remotes.lock().unwrap().is_empty());
        let _ = std::fs::remove_dir_all(&p.dir);

        // away too long: the daemon runs but the link stays down past the lease
        let p = temp("away");
        let Some((d, link, reader)) = linked(&p, daemon_pty_lease()) else { return };
        let (_g, on_data, exited, on_exit) = collect();
        let _proc = DaemonPty(link.clone()).spawn("test://away", shell_req(), on_data, on_exit).unwrap();
        link.conn.lock().unwrap().take().unwrap().close();
        reader.join().unwrap();
        link.settle(Some(Instant::now()), Duration::from_secs(60));
        assert!(exited.try_recv().is_err());
        link.settle(Some(Instant::now() - Duration::from_secs(61)), Duration::from_secs(60));
        assert_eq!(exited.recv_timeout(Duration::from_secs(5)).unwrap(), 1);
        // never lost, or nothing to end: no-ops
        link.settle(None, Duration::ZERO);
        link.settle(Some(Instant::now() - Duration::from_secs(61)), Duration::ZERO);
        d.shutdown();
        d.wait();
        let _ = std::fs::remove_dir_all(&p.dir);
    }

    fn pipe_cmd(script: &str) -> std::process::Command {
        let mut c = if cfg!(windows) { std::process::Command::new("cmd") } else { std::process::Command::new("sh") };
        if cfg!(windows) {
            // delayed expansion: a variable `set` in the line reads as `!L!`
            c.args(["/v:on", "/q", "/c", script]);
        } else {
            c.args(["-c", script]);
        }
        c.env("MAESTRO_PIPE_T", "from-the-app");
        c
    }

    /// A chat runtime's process in the daemon: what it reads comes from the app's writes, its stdout and stderr
    /// arrive apart, its exit code comes after them.
    #[test]
    fn a_runtime_process_in_the_daemon_talks_over_the_link() {
        use std::io::{BufRead, Read, Write};
        let p = temp("pipe");
        let Some((d, link, _reader)) = linked(&p, daemon_pty_lease()) else { return };
        let script = if cfg!(windows) { "set /p L= & echo got !L! %MAESTRO_PIPE_T% & echo note 1>&2 & exit 4" } else { "read L; echo got $L $MAESTRO_PIPE_T; echo note 1>&2; exit 4" };
        let mut rp = link.clone().spawn_pipe(&pipe_cmd(script)).expect("connected").unwrap();
        assert!(rp.pid.is_some());
        rp.stdin.write_all(b"hello\n").unwrap();
        let mut line = String::new();
        std::io::BufReader::new(&mut rp.stdout).read_line(&mut line).unwrap();
        assert!(line.contains("got hello") && line.contains("from-the-app"), "{line:?}");
        assert_eq!(rp.exited.recv_timeout(Duration::from_secs(15)).unwrap(), Some(4));
        let mut err = String::new();
        rp.stderr.read_to_string(&mut err).unwrap();
        assert!(err.contains("note"));
        // the process is gone, and so is its entry
        assert!(link.remotes.lock().unwrap().is_empty());
        d.shutdown();
        d.wait();
        let _ = std::fs::remove_dir_all(&p.dir);
    }

    /// The JSON-RPC client the runtimes use, on a process in the daemon: a request answered, an exit seen.
    #[test]
    fn the_rpc_client_works_on_a_process_in_the_daemon() {
        let p = temp("rpc");
        let Some((d, link, _reader)) = linked(&p, daemon_pty_lease()) else { return };
        // answers one request line with a result for id 1, then waits for its input to end (on Windows from a batch
        // file: cmd's own quoting would mangle the JSON on its command line)
        let reply = "{\"jsonrpc\":\"2.0\",\"id\":1,\"result\":{\"ok\":true}}";
        let cmd = if cfg!(windows) {
            let bat = p.dir.with_extension("cmd");
            std::fs::write(&bat, format!("@echo off\r\nset /p L=\r\necho {reply}\r\nset /p M=\r\n")).unwrap();
            let mut c = std::process::Command::new("cmd");
            c.args(["/q", "/c"]).arg(&bat);
            c
        } else {
            pipe_cmd(&format!("read L; echo '{reply}'; read M"))
        };
        let rp = link.clone().spawn_pipe(&cmd).expect("connected").unwrap();
        let (tx, rx) = mpsc::channel();
        let client = crate::acp::Client::over_remote(rp, crate::acp::Wire::JsonRpc, |_, _| {}, move |info| { let _ = tx.send(info.code); });
        let got = client.request("initialize", serde_json::json!({}), Some(Duration::from_secs(15))).unwrap();
        assert_eq!(got["ok"], true);
        assert!(client.alive());
        // its input ends: it exits
        client.close(Duration::from_secs(15));
        rx.recv_timeout(Duration::from_secs(15)).unwrap();
        assert!(!client.alive());
        d.shutdown();
        d.wait();
        let _ = std::fs::remove_dir_all(&p.dir);
        let _ = std::fs::remove_file(p.dir.with_extension("cmd"));
    }

    /// Through a real daemon process: a runtime's process runs under it (its parent is the daemon) and talks over
    /// the link. Needs `cargo build --bin maestro-cli` first: `cargo test --bin maestro daemon_link -- --ignored`.
    #[test]
    #[ignore]
    fn a_runtime_process_runs_in_a_real_daemon_process() {
        use std::io::{BufRead, Write};
        let exe = crate::daemon::built_cli();
        assert!(exe.is_file(), "build maestro-cli first");
        let p = temp("real-pipe");
        let info = daemon::start(&p, &exe, Some(&std::env::current_exe().unwrap())).unwrap();
        let link = Link::new(p.clone());
        let _reader = connect(&link);
        let script = if cfg!(windows) { "set /p L= & echo got !L! %MAESTRO_PIPE_T%" } else { "read L; echo got $L $MAESTRO_PIPE_T" };
        let mut rp = link.clone().spawn_pipe(&pipe_cmd(script)).expect("connected").unwrap();
        let pid = rp.pid.unwrap();
        let parent = crate::agent::processes().unwrap_or_default().into_iter().find(|x| x.pid == pid).map(|x| x.ppid);
        assert_eq!(parent, Some(info.pid), "the daemon starts it");
        rp.stdin.write_all(b"via-daemon\n").unwrap();
        let mut line = String::new();
        std::io::BufReader::new(&mut rp.stdout).read_line(&mut line).unwrap();
        assert!(line.contains("got via-daemon") && line.contains("from-the-app"), "{line:?}");
        assert_eq!(rp.exited.recv_timeout(Duration::from_secs(15)).unwrap(), Some(0));
        assert!(daemon::stop(&p).unwrap());
        let _ = std::fs::remove_dir_all(&p.dir);
    }

    /// A runtime whose daemon is gone ends in the app too (as terminals do).
    #[test]
    fn a_runtime_process_ends_when_its_daemon_is_gone() {
        let p = temp("pipe-gone");
        let Some((d, link, reader)) = linked(&p, daemon_pty_lease()) else { return };
        let script = if cfg!(windows) { "set /p L=" } else { "read L" };
        let rp = link.clone().spawn_pipe(&pipe_cmd(script)).expect("connected").unwrap();
        link.conn.lock().unwrap().take().unwrap().close();
        reader.join().unwrap();
        d.shutdown();
        d.wait();
        link.settle(Some(Instant::now()), LOST_AFTER);
        assert_eq!(rp.exited.recv_timeout(Duration::from_secs(5)).unwrap(), Some(1));
        // not connected: none is started there
        assert!(link.clone().spawn_pipe(&pipe_cmd(script)).is_none());
        let _ = std::fs::remove_dir_all(&p.dir);
    }

    /// What the token alone (readable from `~/.maestro`), or another app's key, can do to our processes: nothing.
    /// Asked of `d`, a daemon our `link` started a terminal and a runtime process in.
    fn others_get_nothing(port: u16, token: &str, link: &Arc<Link>, ids: &[String]) {
        let other = "f".repeat(64);
        for id in ids {
            for (who, body) in [("token only", json!({ "id": id })), ("another key", json!({ "id": id, "owner": other })), ("a short key", json!({ "id": id, "owner": "abc" }))] {
                for path in ["/api/pty/kill", "/api/pty/replay", "/api/proc/tree-gone"] {
                    let (code, v) = daemon::http(port, token, "POST", path, Some(&body)).unwrap();
                    assert_eq!(code, 403, "{who} {path}: {v}");
                }
            }
        }
        // listing shows them to their owner only, and never a key
        let (_, mine) = link.request("/api/pty/list", &json!({})).unwrap();
        assert_eq!(mine.as_array().unwrap().len(), ids.len());
        assert!(!mine.to_string().contains(&link.owner));
        for body in [json!({}), json!({ "owner": other })] {
            let (_, v) = daemon::http(port, token, "POST", "/api/pty/list", Some(&body)).unwrap();
            assert_eq!(v, json!([]));
        }
        // kill-owner with another key kills nothing
        let (_, v) = daemon::http(port, token, "POST", "/api/pty/kill-owner", Some(&json!({ "owner": other }))).unwrap();
        assert_eq!(v["killed"], 0);
    }

    #[test]
    fn only_the_owner_key_reaches_its_processes() {
        use std::io::Write;
        let p = temp("owner-key");
        let Some((d, link, _reader)) = linked(&p, daemon_pty_lease()) else { return };
        let (got, on_data, _exited, on_exit) = collect();
        let _term = DaemonPty(link.clone()).spawn("test://key-term", shell_req(), on_data, on_exit).unwrap();
        let script = if cfg!(windows) { "set /p L=" } else { "read L" };
        let mut pipe = link.clone().spawn_pipe(&pipe_cmd(script)).expect("connected").unwrap();
        let ids = vec![format!("{}-0", link.tag), format!("{}-1", link.tag)];
        // the key is in no process id
        assert!(ids.iter().all(|i| !i.contains(&link.owner)));
        others_get_nothing(d.info.port, &d.token, &link, &ids);
        // WebSockets with the token only, or another key: no output of ours, and what they write goes nowhere
        let other_key = "e".repeat(64);
        let (spy_tx, spy_rx) = mpsc::channel::<Value>();
        let mut spies = vec![];
        for key in [None, Some(other_key.as_str())] {
            let (conn, reader) = daemon::connect(&p, key, daemon::CLIENT_TIMEOUT).unwrap();
            let tx = spy_tx.clone();
            thread::spawn(move || {
                let _ = reader.run(|m| {
                    let _ = tx.send(m);
                });
            });
            conn.send(&json!({ "type": "pty.write", "id": ids[0], "b64": B64.encode(b"echo spy-typed\r") })).unwrap();
            conn.send(&json!({ "type": "proc.close", "id": ids[1] })).unwrap();
            spies.push(conn);
        }
        // ours still works: typed by us, it comes back to us
        _term.write(b"echo owner-typed\r").unwrap();
        assert!(wait_for(|| String::from_utf8_lossy(&got.lock().unwrap()).matches("owner-typed").count() >= 2));
        thread::sleep(Duration::from_millis(300));
        assert!(!String::from_utf8_lossy(&got.lock().unwrap()).contains("spy-typed"));
        // the spies heard only their hellos
        let heard: Vec<Value> = spy_rx.try_iter().collect();
        assert!(heard.iter().all(|m| m["type"] == "hello"), "{heard:?}");
        // the runtime's input wasn't ended by them: it still takes ours
        pipe.stdin.write_all(b"line\n").unwrap();
        assert_eq!(pipe.exited.recv_timeout(Duration::from_secs(15)).unwrap(), Some(0));
        d.shutdown();
        d.wait();
        let _ = std::fs::remove_dir_all(&p.dir);
    }

    /// A daemon serving another app starts nothing for us: our terminal starts in the app instead, a runtime too.
    #[test]
    fn a_daemon_for_another_app_starts_nothing_for_us() {
        let p = temp("other-app");
        let d = daemon::serve_for(&p, daemon_pty_lease(), Some(if cfg!(windows) { "C:\\nowhere\\maestro.exe".into() } else { "/nowhere/maestro".into() })).unwrap();
        let link = Link::new(p.clone());
        // it won't even take our WebSocket with a key (we're not its app)
        assert!(daemon::connect(&p, Some(&link.owner), daemon::CLIENT_TIMEOUT).is_err());
        let (got, on_data, exited, on_exit) = collect();
        let proc = DaemonPty(link.clone()).spawn("test://other-app", echo_req("in-the-app"), on_data, on_exit).unwrap();
        assert!(wait_for(|| String::from_utf8_lossy(&got.lock().unwrap()).contains("in-the-app")));
        assert_eq!(exited.recv_timeout(Duration::from_secs(15)).unwrap(), 0);
        assert!(proc.pid().is_some());
        let script = if cfg!(windows) { "exit 0" } else { "exit 0" };
        assert!(link.clone().spawn_pipe(&pipe_cmd(script)).is_none());
        // nothing ran in the daemon
        assert_eq!(d.ptys.live(), 0);
        if daemon::peers_can_be_told() {
            let (_, v) = link.request("/api/pty/list", &json!({})).unwrap();
            assert_eq!(v, json!([]));
        }
        d.shutdown();
        d.wait();
        let _ = std::fs::remove_dir_all(&p.dir);
    }

    /// A daemon about to restart (daemon_update.rs: 503 for new work) starts nothing: our terminal and runtime start
    /// in the app instead, as with no daemon.
    #[test]
    fn a_daemon_about_to_restart_starts_nothing_for_us() {
        let p = temp("draining");
        let Some((d, link, _reader)) = linked(&p, daemon_pty_lease()) else { return };
        crate::daemon_update::drain(d.info.port, true);
        let (got, on_data, exited, on_exit) = collect();
        let proc = DaemonPty(link.clone()).spawn("test://draining", echo_req("in-the-app"), on_data, on_exit).unwrap();
        assert!(wait_for(|| String::from_utf8_lossy(&got.lock().unwrap()).contains("in-the-app")));
        assert_eq!(exited.recv_timeout(Duration::from_secs(15)).unwrap(), 0);
        assert!(proc.pid().is_some());
        assert!(link.clone().spawn_pipe(&pipe_cmd("exit 0")).is_none());
        assert_eq!(d.ptys.live(), 0, "nothing ran in the daemon");
        assert!(link.remotes.lock().unwrap().is_empty());
        crate::daemon_update::drain(d.info.port, false);
        d.shutdown();
        d.wait();
        let _ = std::fs::remove_dir_all(&p.dir);
    }

    /// A WebSocket with another key doesn't keep our processes alive once we're gone.
    #[test]
    fn another_key_keeps_nothing_alive() {
        let p = temp("lease-key");
        let Some((d, link, reader)) = linked(&p, Duration::from_millis(600)) else { return };
        let script = if cfg!(windows) { "set /p L=" } else { "read L" };
        let rp = link.clone().spawn_pipe(&pipe_cmd(script)).expect("connected").unwrap();
        let (_spy, spy_reader) = daemon::connect(&p, Some(&"e".repeat(64)), daemon::CLIENT_TIMEOUT).unwrap();
        thread::spawn(move || {
            let _ = spy_reader.run(|_| {});
        });
        link.conn.lock().unwrap().take().unwrap().close();
        reader.join().unwrap();
        assert!(wait_for(|| d.ptys.live() == 0));
        let _reader = connect(&link);
        assert!(rp.exited.recv_timeout(Duration::from_secs(15)).is_ok());
        d.shutdown();
        d.wait();
        let _ = std::fs::remove_dir_all(&p.dir);
    }

    /// The same refusals from a real daemon process. Needs `cargo build --bin maestro-cli` first.
    #[test]
    #[ignore]
    fn a_real_daemon_refuses_the_token_alone() {
        let exe = crate::daemon::built_cli();
        assert!(exe.is_file(), "build maestro-cli first");
        let p = temp("real-key");
        let info = daemon::start(&p, &exe, Some(&std::env::current_exe().unwrap())).unwrap();
        let link = Link::new(p.clone());
        let _reader = connect(&link);
        let (got, on_data, _exited, on_exit) = collect();
        let term = DaemonPty(link.clone()).spawn("test://real-key", shell_req(), on_data, on_exit).unwrap();
        let script = if cfg!(windows) { "set /p L=" } else { "read L" };
        let _pipe = link.clone().spawn_pipe(&pipe_cmd(script)).expect("connected").unwrap();
        let token = daemon::read_token(&p).unwrap();
        others_get_nothing(info.port, &token, &link, &[format!("{}-0", link.tag), format!("{}-1", link.tag)]);
        // a client with the token only types a command into our shell: it never runs (and it hears nothing)
        let (spy, spy_reader) = daemon::connect(&p, None, daemon::CLIENT_TIMEOUT).unwrap();
        let heard = Arc::new(Mutex::new(vec![]));
        let h = heard.clone();
        thread::spawn(move || {
            let _ = spy_reader.run(|m| h.lock().unwrap().push(m));
        });
        spy.send(&json!({ "type": "pty.write", "id": format!("{}-0", link.tag), "b64": B64.encode(b"echo spy-ran\r") })).unwrap();
        term.write(b"echo owner-ran\r").unwrap();
        assert!(wait_for(|| String::from_utf8_lossy(&got.lock().unwrap()).matches("owner-ran").count() >= 2));
        thread::sleep(Duration::from_millis(500));
        assert!(!String::from_utf8_lossy(&got.lock().unwrap()).contains("spy-ran"));
        assert!(heard.lock().unwrap().iter().all(|m| m["type"] == "hello"));
        // another program with the token and a made-up key can't start anything there: the OS says it's not the app
        let marker = p.dir.with_extension("spawned");
        let _ = std::fs::remove_file(&marker);
        let argv = if cfg!(windows) { json!(["cmd", "/c", "copy", "nul", marker.to_string_lossy()]) } else { json!(["touch", marker.to_string_lossy()]) };
        for (path, req) in [("/api/proc/spawn", json!({ "argv": argv })), ("/api/pty/spawn", json!({ "argv": argv, "cwd": std::env::temp_dir(), "ops": [], "cols": 80, "rows": 24 }))] {
            let body = json!({ "id": format!("intruder{path}").replace('/', "-"), "owner": "q".repeat(40), "req": req }).to_string();
            let out = std::process::Command::new("curl")
                .args(["-s", "-o", if cfg!(windows) { "NUL" } else { "/dev/null" }, "-w", "%{http_code}", "-X", "POST", "-H", &format!("X-Maestro-Token: {token}"), "-H", "Content-Type: application/json", "--data-binary", &body])
                .arg(format!("http://127.0.0.1:{}{path}", info.port))
                .output()
                .expect("curl");
            assert_eq!(String::from_utf8_lossy(&out.stdout), "403", "{path}");
        }
        thread::sleep(Duration::from_millis(500));
        assert!(!marker.exists(), "an intruder's command ran");
        // nor open a WebSocket with a key: the OS says it's not the app
        let out = std::process::Command::new("curl")
            .args(["-s", "-o", if cfg!(windows) { "NUL" } else { "/dev/null" }, "-w", "%{http_code}", "--max-time", "5", "-H", &format!("X-Maestro-Token: {token}"), "-H", "Upgrade: websocket", "-H", "Connection: Upgrade", "-H", "Sec-WebSocket-Version: 13", "-H", "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==", "-H", &format!("X-Maestro-Client: {}", link.owner)])
            .arg(format!("http://127.0.0.1:{}/ws", info.port))
            .output()
            .expect("curl");
        assert_eq!(String::from_utf8_lossy(&out.stdout), "403", "a keyed WebSocket from curl");
        // nor end ours
        let out = std::process::Command::new("curl")
            .args(["-s", "-o", if cfg!(windows) { "NUL" } else { "/dev/null" }, "-w", "%{http_code}", "-X", "POST", "-H", &format!("X-Maestro-Token: {token}"), "--data-binary", &json!({ "owner": link.owner }).to_string()])
            .arg(format!("http://127.0.0.1:{}/api/pty/kill-owner", info.port))
            .output()
            .expect("curl");
        assert_eq!(String::from_utf8_lossy(&out.stdout), "403");
        // the key went to no file the daemon keeps
        for f in ["daemon.json", "daemon.log", "daemon.token"] {
            let text = std::fs::read_to_string(p.dir.join(f)).unwrap_or_default();
            assert!(!text.contains(&link.owner), "{f}");
        }
        term.kill();
        assert!(daemon::stop(&p).unwrap());
        let _ = std::fs::remove_dir_all(&p.dir);
    }

    /// A client reading a spawn's answer to the end (to the connection's close) gets it whole, no reset: the process
    /// started holds no copy of that connection. Through a real daemon; needs `cargo build --bin maestro-cli` first.
    #[test]
    #[ignore]
    fn a_spawn_answer_reads_to_its_end_on_a_real_daemon() {
        use std::io::{Read, Write};
        let exe = std::env::current_exe().unwrap().parent().unwrap().parent().unwrap().join("maestro-cli.exe");
        let p = temp("eof");
        let info = daemon::start(&p, &exe, Some(&std::env::current_exe().unwrap())).unwrap();
        let token = daemon::read_token(&p).unwrap();
        let link = Link::new(p.clone());
        let mut results = vec![];
        for (n, path) in ["/api/proc/spawn", "/api/pty/spawn"].iter().enumerate() {
            for i in 0..4 {
                let req = if n == 0 { json!({ "argv": ["cmd", "/c", "ping -n 4 127.0.0.1 >NUL"] }) } else { json!({ "argv": ["cmd", "/c", "ping -n 4 127.0.0.1 >NUL"], "cwd": std::env::temp_dir(), "ops": [], "cols": 80, "rows": 24 }) };
                let body = json!({ "id": format!("exp-{n}-{i}"), "owner": link.owner, "req": req }).to_string();
                let mut s = std::net::TcpStream::connect(("127.0.0.1", info.port)).unwrap();
                write!(s, "POST {path} HTTP/1.1
Host: x
X-Maestro-Token: {token}
Content-Length: {}
Connection: close

{body}", body.len()).unwrap();
                let mut all = vec![];
                let r = s.read_to_end(&mut all);
                results.push(format!("{path} #{i}: {:?} {}", r.map_err(|e| e.kind()), String::from_utf8_lossy(&all).lines().next().unwrap_or("")));
            }
        }
        assert!(results.iter().all(|r| r.contains("Ok(") && r.contains("200 OK")), "{}", results.join("\n"));
        // let the pings end before the daemon goes
        thread::sleep(Duration::from_secs(4));
        assert!(daemon::stop(&p).unwrap());
        let _ = std::fs::remove_dir_all(&p.dir);
    }

    /// A daemon that isn't this build's (here: the same program with one byte more, as anything that wrote
    /// daemon.json and answered there would be) gets nothing secret: no key on a WebSocket, no spawn, no request with
    /// the key, no approval; the app runs its terminal itself. Needs `cargo build --bin maestro-cli` first.
    #[test]
    #[ignore]
    fn a_daemon_that_isnt_this_builds_gets_no_secret() {
        let cli = crate::daemon::built_cli();
        assert!(cli.is_file(), "build maestro-cli first");
        let p = temp("look-alike");
        std::fs::create_dir_all(&p.dir).unwrap();
        let fake = p.dir.join(if cfg!(windows) { "look-alike.exe" } else { "look-alike" });
        let mut bytes = std::fs::read(&cli).unwrap();
        bytes.push(b'x');
        std::fs::write(&fake, bytes).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&fake, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        let me = std::env::current_exe().unwrap();
        let info = daemon::start(&p, &fake, Some(&me)).unwrap();
        assert_ne!(info.pid, std::process::id());
        // nothing secret goes there
        let link = Link::with_key(p.clone(), "s".repeat(64), Some(cli.clone()));
        assert!(daemon::connect_as(&p, Some(&link.owner), daemon::CLIENT_TIMEOUT, Some(&cli)).is_err());
        assert!(matches!(link.secure("/api/pty/list", &json!({})), Err(HttpError::Untrusted(_))));
        assert!(matches!(daemon::secure_request(&p, Some(&cli), "/api/approval/list", &json!({ "key": link.owner })), Err(HttpError::Untrusted(_))));
        // a terminal starts in the app instead
        let (got, on_data, exited, on_exit) = collect();
        let _proc = DaemonPty(link.clone()).spawn("test://look-alike", echo_req("not-there"), on_data, on_exit).unwrap();
        assert!(wait_for(|| String::from_utf8_lossy(&got.lock().unwrap()).contains("not-there")));
        assert_eq!(exited.recv_timeout(Duration::from_secs(15)).unwrap(), 0);
        assert_eq!(daemon::status(&p).unwrap().1["ptys"], 0);
        // while it's busy (a terminal of its own), the app leaves it and runs its own
        let token = daemon::read_token(&p).unwrap();
        let other_key = "o".repeat(64);
        let shell = json!({ "id": "busy", "owner": other_key, "req": shell_req() });
        assert_eq!(daemon::request(info.port, &token, "POST", "/api/pty/spawn", Some(&shell)).unwrap().0, 200);
        let e = daemon::ensure(&p, &cli, &["events"], &me).unwrap_err();
        assert!(e.contains("데몬이 아니에요"), "{e}");
        assert_eq!(daemon::status(&p).unwrap().0, info);
        // idle again: replaced by this build (a dev build rebuilt is the same case), which the app trusts
        daemon::request(info.port, &token, "POST", "/api/pty/kill", Some(&json!({ "id": "busy", "owner": other_key }))).unwrap();
        assert!(wait_for(|| daemon::status(&p).is_some_and(|(_, v)| v["ptys"] == 0)));
        let ours = daemon::ensure(&p, &cli, &["events"], &me).unwrap();
        assert_ne!(ours.pid, info.pid);
        assert!(daemon::connect_as(&p, Some(&link.owner), daemon::CLIENT_TIMEOUT, Some(&cli)).is_ok());
        assert!(daemon::stop(&p).unwrap());
        let _ = std::fs::remove_dir_all(&p.dir);
    }

    /// A Python server that took `daemon.json`'s place (as a process of the user could): the app hands it nothing,
    /// not the key on a WebSocket or a request, not the environment, not a spawn; terminals start in the app.
    #[test]
    #[ignore = "starts Python"]
    fn a_fake_daemon_gets_no_key_environment_or_input() {
        let p = temp("fake-py");
        let me = std::env::current_exe().unwrap();
        let Some((fake, log)) = daemon::fake_daemon(&p, &me) else { panic!("needs Python") };
        let cli = crate::daemon::built_cli();
        let link = Link::with_key(p.clone(), "z".repeat(64), Some(cli.clone()));
        // it answers like a daemon, but isn't one: ensure won't use it, and it won't stop when told (an idle daemon
        // that isn't this build's is replaced), so the app runs its own
        let fake_info = daemon::status(&p).unwrap().0;
        assert!(daemon::ensure(&p, &cli, &["events"], &me).is_err());
        assert_eq!(daemon::read_info(&p).unwrap(), fake_info);
        assert!(daemon::connect_as(&p, Some(&link.owner), daemon::CLIENT_TIMEOUT, Some(&cli)).is_err());
        assert!(matches!(link.secure("/api/pty/list", &json!({})), Err(HttpError::Untrusted(_))));
        let (got, on_data, exited, on_exit) = collect();
        let _t = DaemonPty(link.clone()).spawn("test://fake-py", echo_req("in-the-app"), on_data, on_exit).unwrap();
        assert!(wait_for(|| String::from_utf8_lossy(&got.lock().unwrap()).contains("in-the-app")));
        assert_eq!(exited.recv_timeout(Duration::from_secs(15)).unwrap(), 0);
        // what it heard: no key, no environment, no spawn
        let heard = std::fs::read_to_string(&log).unwrap_or_default();
        assert!(!heard.contains(&link.owner), "the key went to it: {heard}");
        assert!(!heard.contains("/api/pty/spawn") && !heard.contains("/api/proc/spawn"), "{heard}");
        assert!(!heard.contains("X-Maestro-Client"), "{heard}");
        drop(fake);
        let _ = std::fs::remove_dir_all(&p.dir);
    }

    /// Closing the app leaves its terminal running in the daemon; the reopened app (a new key) takes it over by
    /// name, gets what it printed, types into it; the old key reaches it no more. A runtime ends with the app.
    #[test]
    fn a_reopened_app_takes_over_the_terminal_it_left_running() {
        use std::io::Write;
        let p = temp("keep");
        let Some((d, first, reader)) = linked(&p, Duration::from_millis(600)) else { return };
        let (got, on_data, _exited, on_exit) = collect();
        let term = DaemonPty(first.clone()).spawn("term:keep", shell_req(), on_data, on_exit).unwrap();
        term.write(b"echo before-close\r").unwrap();
        assert!(wait_for(|| String::from_utf8_lossy(&got.lock().unwrap()).matches("before-close").count() >= 2));
        let script = if cfg!(windows) { "set /p L=" } else { "read L" };
        let mut runtime = first.clone().spawn_pipe(&pipe_cmd(script)).expect("connected").unwrap();
        // the app closes: its runtime ends, its terminal stays, past the lease too
        let (_, v) = first.request("/api/pty/kill-owner", &json!({ "keepTerminals": true })).unwrap();
        assert_eq!(v["killed"], 1);
        assert!(runtime.exited.recv_timeout(Duration::from_secs(15)).is_ok());
        let _ = runtime.stdin.write_all(b"x");
        first.conn.lock().unwrap().take().unwrap().close();
        reader.join().unwrap();
        thread::sleep(Duration::from_millis(1500));
        assert_eq!(d.ptys.live(), 1);
        // reopened: a new key, the same name
        let second = Link::new(p.clone());
        let _reader2 = connect(&second);
        let (_, left) = second.request("/api/pty/left", &json!({})).unwrap();
        assert_eq!(left, json!(["term:keep"]));
        let (got2, on_data2, _exited2, on_exit2) = collect();
        let again = DaemonPty(second.clone()).spawn("term:keep", shell_req(), on_data2, on_exit2).unwrap();
        assert!(again.kept());
        // what it printed before comes first, and it takes input
        assert!(wait_for(|| String::from_utf8_lossy(&got2.lock().unwrap()).contains("before-close")));
        again.write(b"echo after-reopen\r").unwrap();
        assert!(wait_for(|| String::from_utf8_lossy(&got2.lock().unwrap()).matches("after-reopen").count() >= 2));
        // the same process, not a new one
        assert_eq!(again.pid(), term.pid());
        assert_eq!(d.ptys.live(), 1);
        // the old key reaches it no more
        assert!(d.ptys.write(&format!("{}-0", first.tag), &first.owner, b"x").is_err());
        let (_, left) = second.request("/api/pty/left", &json!({})).unwrap();
        assert_eq!(left, json!([]));
        again.kill();
        d.shutdown();
        d.wait();
        let _ = std::fs::remove_dir_all(&p.dir);
    }

    /// An agent's start waits for the app's first try to reach its daemon: until it's over, not longer than asked, and
    /// not at all once it is; with no daemon, not at all.
    #[test]
    fn a_start_waits_for_the_first_try_only_while_it_lasts() {
        let t = Arc::new(FirstTry { over: Mutex::new(false), cv: std::sync::Condvar::new() });
        // nobody ends it: the wait gives up
        let t0 = Instant::now();
        t.wait(Duration::from_millis(200));
        assert!(t0.elapsed() >= Duration::from_millis(200));
        // it ends meanwhile: the wait ends with it
        let e = t.clone();
        let ender = thread::spawn(move || {
            thread::sleep(Duration::from_millis(150));
            e.end();
        });
        let t0 = Instant::now();
        t.wait(Duration::from_secs(10));
        assert!(t0.elapsed() < Duration::from_secs(5));
        ender.join().unwrap();
        // over: no wait
        let t0 = Instant::now();
        t.wait(Duration::from_secs(10));
        assert!(t0.elapsed() < Duration::from_millis(100));
        // no daemon in this process (`start` never ran): at once, not connected
        let t0 = Instant::now();
        assert!(!wait_first_try(Duration::from_secs(10)));
        assert!(t0.elapsed() < Duration::from_millis(100));
    }

    /// An app reopened with hosting off (`MAESTRO_HOSTED_RUNTIMES` unset) takes over the host the last run left, as
    /// `runtime_host::connect` does: the same process answers, and no second runtime starts in the app.
    #[test]
    fn an_app_with_hosting_off_takes_over_the_host_left() {
        use std::io::{BufRead, Write};
        let p = temp("left-host-off");
        let Some((d, first, reader)) = linked(&p, Duration::from_millis(600)) else { return };
        let script = if cfg!(windows) { "set /p L=& echo got !L!" } else { "read L; echo got $L" };
        let _host = first.clone().spawn_pipe_as(&pipe_cmd(script), Some("host:C:/w-off"), true).expect("connected").unwrap();
        first.conn.lock().unwrap().take().unwrap().close();
        reader.join().unwrap();
        thread::sleep(Duration::from_millis(1200));
        let again = Link::new(p.clone());
        let _r2 = connect(&again);
        let got = crate::runtime_host::connect_with(false, "C:/w-off", Some(p.dir.clone()), |n| again.adopt_pipe(n).map(crate::runtime_host::host_link), |_, _, _| panic!("a second runtime"));
        let (mut link, taken) = got.expect("taken over").unwrap();
        assert!(taken);
        // ends with this run (hosting off): the app's exit ends it
        assert!(!link.kept);
        // the one left, not a new one
        assert_eq!(d.ptys.live(), 1);
        link.input.write_all(b"hello\n").unwrap();
        let mut line = String::new();
        std::io::BufReader::new(&mut link.output).read_line(&mut line).unwrap();
        assert!(line.contains("got hello"), "{line:?}");
        (link.kill)();
        assert!(wait_for(|| d.ptys.live() == 0));
        d.shutdown();
        d.wait();
        let _ = std::fs::remove_dir_all(&p.dir);
    }

    /// A runtime host (a piped process kept when its app closes, runtime_host.rs) outlives its app, past the lease;
    /// the reopened app takes it over by name from where its output was then (not what it wrote before), and talks
    /// to it. An app that's still here keeps it from another.
    #[test]
    fn a_reopened_app_takes_over_a_kept_runtime_host() {
        use std::io::{BufRead, Write};
        let p = temp("keep-pipe");
        let Some((d, first, reader)) = linked(&p, Duration::from_millis(600)) else { return };
        let script = if cfg!(windows) { "echo before& set /p L=& echo got !L!" } else { "echo before; read L; echo got $L" };
        let mut rp = first.clone().spawn_pipe_as(&pipe_cmd(script), Some("host:C:/w"), true).expect("connected").unwrap();
        let mut line = String::new();
        std::io::BufReader::new(&mut rp.stdout).read_line(&mut line).unwrap();
        assert!(line.contains("before"), "{line:?}");
        // not while its app is here
        let other = Link::new(p.clone());
        let _r2 = connect(&other);
        assert!(other.adopt_pipe("host:C:/w").is_none());
        // the app closes: the host stays, past the lease too
        let (_, v) = first.request("/api/pty/kill-owner", &json!({ "keepTerminals": true })).unwrap();
        assert_eq!(v["killed"], 0);
        first.conn.lock().unwrap().take().unwrap().close();
        reader.join().unwrap();
        thread::sleep(Duration::from_millis(1500));
        assert_eq!(d.ptys.live(), 1);
        let (_, left) = other.request("/api/pty/left", &json!({})).unwrap();
        assert_eq!(left, json!(["host:C:/w"]));
        // a terminal of that name isn't it
        let (_g, on_data, _x, on_exit) = collect();
        assert!(other.adopt("host:C:/w", &mut Some(on_data), &mut Some(on_exit)).is_none());
        let mut again = other.adopt_pipe("host:C:/w").expect("taken over");
        assert_eq!(again.pid, rp.pid);
        again.stdin.write_all(b"hello\n").unwrap();
        let mut line = String::new();
        std::io::BufReader::new(&mut again.stdout).read_line(&mut line).unwrap();
        assert!(line.contains("got hello"), "{line:?}");
        assert_eq!(again.exited.recv_timeout(Duration::from_secs(15)).unwrap(), Some(0));
        d.shutdown();
        d.wait();
        let _ = std::fs::remove_dir_all(&p.dir);
    }

    /// The same with a real daemon process: the terminal lives on in it after its app's connection is gone, the
    /// next app takes it over, and a program that isn't the app can neither list nor take it. Needs `cargo build
    /// --bin maestro-cli` first.
    #[test]
    #[ignore]
    fn a_real_daemon_keeps_a_terminal_for_the_reopened_app() {
        let cli = std::env::current_exe().unwrap().parent().unwrap().parent().unwrap().join(if cfg!(windows) { "maestro-cli.exe" } else { "maestro-cli" });
        assert!(cli.is_file(), "build maestro-cli first");
        let p = temp("real-keep");
        let me = std::env::current_exe().unwrap();
        let info = daemon::ensure(&p, &cli, &["events", "pty"], &me).unwrap();
        let first = Link::with_key(p.clone(), "a".repeat(64), Some(cli.clone()));
        let reader = connect(&first);
        let (got, on_data, _x, on_exit) = collect();
        let term = DaemonPty(first.clone()).spawn("term:real-keep", shell_req(), on_data, on_exit).unwrap();
        term.write(b"echo kept-by-daemon\r").unwrap();
        assert!(wait_for(|| String::from_utf8_lossy(&got.lock().unwrap()).matches("kept-by-daemon").count() >= 2));
        first.conn.lock().unwrap().take().unwrap().close();
        reader.join().unwrap();
        // the lease (10 s) would have ended a runtime by now; the terminal stays
        thread::sleep(Duration::from_secs(11));
        assert_eq!(daemon::status(&p).unwrap().1["ptys"], 1);
        // not for a program that isn't the app
        let token = daemon::read_token(&p).unwrap();
        for path in ["/api/pty/left", "/api/pty/adopt", "/api/pty/kill-left"] {
            let out = std::process::Command::new("curl")
                .args(["-s", "-o", if cfg!(windows) { "NUL" } else { "/dev/null" }, "-w", "%{http_code}", "-X", "POST", "-H", &format!("X-Maestro-Token: {token}"), "--data-binary", &json!({ "name": "term:real-keep", "owner": "q".repeat(64) }).to_string()])
                .arg(format!("http://127.0.0.1:{}{path}", info.port))
                .output()
                .expect("curl");
            assert_eq!(String::from_utf8_lossy(&out.stdout), "403", "{path}");
        }
        // the reopened app
        let second = Link::with_key(p.clone(), "b".repeat(64), Some(cli.clone()));
        let _reader2 = connect(&second);
        let (got2, on_data2, _x2, on_exit2) = collect();
        let again = DaemonPty(second.clone()).spawn("term:real-keep", shell_req(), on_data2, on_exit2).unwrap();
        assert_eq!(again.pid(), term.pid());
        assert!(wait_for(|| String::from_utf8_lossy(&got2.lock().unwrap()).contains("kept-by-daemon")));
        again.kill();
        assert!(daemon::stop(&p).unwrap());
        let _ = std::fs::remove_dir_all(&p.dir);
    }

    /// A shell in folder `dir`.
    fn shell_in(dir: &std::path::Path) -> SpawnReq {
        std::fs::create_dir_all(dir).unwrap();
        SpawnReq { cwd: dir.to_string_lossy().into_owned(), ..shell_req() }
    }

    /// A reopened app ends terminals it hasn't taken over: by name (a tab closed from its list, an agent whose
    /// worktree goes), or all under a folder going away. Not another app's that's still here.
    #[test]
    fn a_reopened_app_ends_the_terminals_left_by_name_or_folder() {
        let p = temp("kill-left");
        let Some((d, first, reader)) = linked(&p, Duration::from_millis(600)) else { return };
        let wt = p.dir.join("wt");
        let (_g1, d1, _x1, e1) = collect();
        let _tab = DaemonPty(first.clone()).spawn("term:tab", shell_in(&p.dir.join("elsewhere")), d1, e1).unwrap();
        let (_g2, d2, _x2, e2) = collect();
        let _cli = DaemonPty(first.clone()).spawn(&wt.to_string_lossy(), shell_in(&wt), d2, e2).unwrap();
        let (_g3, d3, _x3, e3) = collect();
        let _under = DaemonPty(first.clone()).spawn("term:in-wt", shell_in(&wt.join("sub")), d3, e3).unwrap();
        // still here: nothing of it is "left"
        let other = Link::new(p.clone());
        let _r2 = connect(&other);
        assert_eq!(other.request("/api/pty/kill-left", &json!({ "name": "term:tab" })).unwrap().1["killed"], 0);
        // gone
        first.conn.lock().unwrap().take().unwrap().close();
        reader.join().unwrap();
        thread::sleep(Duration::from_millis(1200));
        assert_eq!(d.ptys.live(), 3);
        assert_eq!(other.request("/api/pty/kill-left", &json!({ "name": "term:tab" })).unwrap().1["killed"], 1);
        assert_eq!(other.request("/api/pty/kill-left", &json!({ "under": wt.to_string_lossy() })).unwrap().1["killed"], 2);
        assert!(wait_for(|| d.ptys.live() == 0));
        d.shutdown();
        d.wait();
        let _ = std::fs::remove_dir_all(&p.dir);
    }

    /// A same-folder agent's terminal (`folder|slug`) left running is ended by its name, however the path is spelled
    /// (a discard ends the helpers that go with an agent this way: their folder stays).
    #[test]
    fn a_same_folder_agents_terminal_left_running_is_ended_by_name() {
        let p = temp("kill-left-slug");
        let Some((d, first, reader)) = linked(&p, Duration::from_millis(600)) else { return };
        let (_g, on_data, _x, on_exit) = collect();
        let _b = DaemonPty(first.clone()).spawn("C:\\Work\\Folder|b", shell_req(), on_data, on_exit).unwrap();
        first.conn.lock().unwrap().take().unwrap().close();
        reader.join().unwrap();
        thread::sleep(Duration::from_millis(1200));
        let other = Link::new(p.clone());
        let _r2 = connect(&other);
        let spelled = if cfg!(windows) { "c:/work/folder|b" } else { "C:/Work/Folder|b" };
        assert_eq!(other.request("/api/pty/kill-left", &json!({ "name": spelled })).unwrap().1["killed"], 1);
        assert!(wait_for(|| d.ptys.live() == 0));
        d.shutdown();
        d.wait();
        let _ = std::fs::remove_dir_all(&p.dir);
    }

    /// Setup terminals (설정's install and login, a worktree's '준비') don't stay for a reopened app: they end with
    /// their app like runtimes, and are never "left".
    #[test]
    fn setup_terminals_are_not_kept() {
        let p = temp("setup-not-kept");
        let Some((d, first, reader)) = linked(&p, Duration::from_millis(600)) else { return };
        for name in ["setup:install-x", "term:setup-prep-1"] {
            let (_g, on_data, _x, on_exit) = collect();
            let t = DaemonPty(first.clone()).spawn(name, shell_req(), on_data, on_exit).unwrap();
            assert!(!t.kept(), "{name}");
        }
        let (_g, on_data, _x, on_exit) = collect();
        let tab = DaemonPty(first.clone()).spawn("term:tab", shell_req(), on_data, on_exit).unwrap();
        assert!(tab.kept());
        first.conn.lock().unwrap().take().unwrap().close();
        reader.join().unwrap();
        // the lease ends the setup terminals; the tab stays
        assert!(wait_for(|| d.ptys.live() == 1));
        let other = Link::new(p.clone());
        let _r2 = connect(&other);
        assert_eq!(other.request("/api/pty/left", &json!({})).unwrap().1, json!(["term:tab"]));
        tab.kill();
        d.shutdown();
        d.wait();
        let _ = std::fs::remove_dir_all(&p.dir);
    }

    /// The same name started twice in one run of the app: a new terminal (not the one it already has), as without
    /// the daemon.
    #[test]
    fn the_same_name_twice_in_one_run_starts_a_new_terminal() {
        let p = temp("same-run");
        let Some((d, link, _reader)) = linked(&p, daemon_pty_lease()) else { return };
        let (_g, on_data, _x, on_exit) = collect();
        let a = DaemonPty(link.clone()).spawn("term:twice", shell_req(), on_data, on_exit).unwrap();
        let (_g2, on_data2, _x2, on_exit2) = collect();
        let b = DaemonPty(link.clone()).spawn("term:twice", shell_req(), on_data2, on_exit2).unwrap();
        assert_ne!(a.pid(), b.pid());
        assert_eq!(d.ptys.live(), 2);
        a.kill();
        b.kill();
        d.shutdown();
        d.wait();
        let _ = std::fs::remove_dir_all(&p.dir);
    }

    /// A terminal whose app is still here isn't taken by another: that one starts its own.
    #[test]
    fn a_terminal_of_an_app_still_here_is_not_taken() {
        let p = temp("keep-busy");
        let Some((d, first, _reader)) = linked(&p, daemon_pty_lease()) else { return };
        let (_g, on_data, _x, on_exit) = collect();
        let mine = DaemonPty(first.clone()).spawn("term:mine", shell_req(), on_data, on_exit).unwrap();
        let other = Link::new(p.clone());
        let _reader2 = connect(&other);
        let (_, left) = other.request("/api/pty/left", &json!({})).unwrap();
        assert_eq!(left, json!([]));
        let (_g2, on_data2, _x2, on_exit2) = collect();
        let theirs = DaemonPty(other.clone()).spawn("term:mine", shell_req(), on_data2, on_exit2).unwrap();
        assert_ne!(theirs.pid(), mine.pid());
        assert_eq!(d.ptys.live(), 2);
        mine.kill();
        theirs.kill();
        d.shutdown();
        d.wait();
        let _ = std::fs::remove_dir_all(&p.dir);
    }

    /// "완전히 끝내기": nothing is kept.
    #[test]
    fn quitting_all_ends_the_kept_terminals_too() {
        let p = temp("keep-all");
        let Some((d, link, _reader)) = linked(&p, daemon_pty_lease()) else { return };
        let (_g, on_data, exited, on_exit) = collect();
        let _t = DaemonPty(link.clone()).spawn("term:all", shell_req(), on_data, on_exit).unwrap();
        let (_, v) = link.request("/api/pty/kill-owner", &json!({})).unwrap();
        assert_eq!(v["killed"], 1);
        assert!(exited.recv_timeout(Duration::from_secs(15)).is_ok());
        d.shutdown();
        d.wait();
        let _ = std::fs::remove_dir_all(&p.dir);
    }

    /// The OS can't say who the daemon is (another user's or namespace's /proc): terminals and runtimes start in
    /// the app, nothing in the daemon.
    #[test]
    fn when_the_daemon_cant_be_told_everything_runs_in_the_app() {
        let p = temp("no-peer");
        let Some((d, link, _reader)) = linked(&p, daemon_pty_lease()) else { return };
        daemon::NO_PEER.with(|n| n.set(true));
        let (got, on_data, exited, on_exit) = collect();
        let term = DaemonPty(link.clone()).spawn("test://no-peer", echo_req("in-the-app"), on_data, on_exit).unwrap();
        assert!(term.pid().is_some());
        assert!(wait_for(|| String::from_utf8_lossy(&got.lock().unwrap()).contains("in-the-app")));
        assert_eq!(exited.recv_timeout(Duration::from_secs(15)).unwrap(), 0);
        let script = if cfg!(windows) { "exit 0" } else { "exit 0" };
        assert!(link.clone().spawn_pipe(&pipe_cmd(script)).is_none());
        daemon::NO_PEER.with(|n| n.set(false));
        assert_eq!(d.ptys.live(), 0);
        assert_eq!(link.request("/api/pty/list", &json!({})).unwrap().1, json!([]));
        d.shutdown();
        d.wait();
        let _ = std::fs::remove_dir_all(&p.dir);
    }

    /// Where this OS can't tell who's at the other end, the daemon tests check that the app runs on its own
    /// instead (`linked`): that check, here on any OS.
    #[test]
    fn where_peers_cant_be_told_the_tests_check_the_app_runs_alone() {
        let p = temp("alone");
        daemon::NO_PEER.with(|n| n.set(true));
        let got = linked(&p, daemon_pty_lease());
        daemon::NO_PEER.with(|n| n.set(false));
        assert!(got.is_none());
    }

    #[test]
    fn output_already_had_is_dropped_and_a_gap_past_what_is_kept_is_skipped() {
        let (got, on_data, _, on_exit) = collect();
        let _ = on_exit;
        let r = Stream { next: Mutex::new(0), on_data: Mutex::new(on_data) };
        let mut next = 0;
        take(&r, &mut next, 0, b"hello".to_vec());
        take(&r, &mut next, 3, b"lo world".to_vec());
        take(&r, &mut next, 0, b"hel".to_vec());
        assert_eq!(&*got.lock().unwrap(), b"hello world");
        // the daemon kept only from 20 on
        take(&r, &mut next, 20, b"later".to_vec());
        assert_eq!(next, 25);
        assert!(got.lock().unwrap().ends_with(b"later"));
    }
}
