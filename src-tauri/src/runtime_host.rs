//! A chat runtime run outside the app, in a process the daemon keeps (#72 step 4b, `docs/architecture/daemon.md`):
//! the app's own executable started as `maestro --runtime-host`. Closing the app leaves it working; the reopened
//! app takes it over. Paseo's way: the daemon's side owns the agent, the app is a client of it.
//! - The host runs the runtime as the app would (`make_runtime`: ACP, Codex or pi), with an emitter whose every call is told to
//!   the app (`Emitter::tap`) and made again on the app's own emitter (`Emitter::apply`): the app numbers, keeps,
//!   sends and observes the stream exactly as for a runtime it runs itself.
//! - The app's side, `HostedRuntime`, is a `Runtime`: each call goes to the host and waits for its reply.
//! - Permission prompts, the command list, the trust wait, the queue and a failed boot come to the app as messages.
//!   A prompt asked while no app is there waits in the host for the next one.
//! - An app taking a host over says `hello`: the host answers with its record (`Emitter::told_history`, so nothing
//!   is missing or twice), then what waits (the trust question, the queue, open prompts); the app's emitter starts
//!   over seeded with that record.
//! - The host ends with its runtime, or when its input closes (the app let go of it): the runtime is killed then.
//! One JSON object per line each way, on the host's stdin and stdout.

use crate::acp_runtime::{AcpCtx, AcpRuntime, Ask};
use crate::acp_setup::{AcpPlan, FallbackReason};
use crate::agent::Files;
use crate::approval::{ApprovalReq, Choice};
use crate::catalog;
use crate::events::{ResetReason, RuntimeEvent};
use crate::runtime::{LaunchFailure, LiveChange, Prompt, QueuedPrompt, Readiness, Runtime, Sent, ToolMatch};
use crate::stream::{Emitter, EmitterCall};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::sync::{Arc, Mutex, OnceLock, Weak};
use std::thread;
use std::time::Duration;

/// The argument that makes the app's executable a runtime host (`main`, before anything of the app starts).
pub const ARG: &str = "--runtime-host";

/// Chat runtimes run in hosts the daemon keeps: opt-in for now (`MAESTRO_HOSTED_RUNTIMES=1`), else in the app as
/// before.
pub fn enabled() -> bool {
    std::env::var("MAESTRO_HOSTED_RUNTIMES").as_deref() == Ok("1")
}

/// What the daemon calls the host of a worktree's chat runtime.
pub fn name_of(worktree: &str) -> String {
    format!("host:{worktree}")
}

/// What the host needs to start the runtime: the app's context for it (`AcpCtx`, `CodexCtx`, `PiCtx`) without its
/// callbacks.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct HostStart {
    /// the worktree's path: its event stream
    pub worktree: String,
    pub home: PathBuf,
    pub cwd: String,
    pub meta: PathBuf,
    pub reason: ResetReason,
    /// the system brief (pi has none)
    pub brief: String,
    pub runtime: HostRuntime,
}

/// Which chat runtime a host runs, and what only it needs.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum HostRuntime {
    /// an ACP adapter: (vars removed, vars set) for it
    Acp { plan: AcpPlan, env: (Vec<String>, Vec<(String, String)>), agent_id: String },
    /// `codex app-server`
    Codex { exe: Vec<String>, env: Vec<(String, String)> },
    /// `pi --mode rpc`
    Pi { exe: Vec<String>, env: Vec<(String, String)> },
}

/// A permission prompt on the wire (`ApprovalReq`).
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AskReq {
    pub tool_name: String,
    pub tool_input: Value,
    pub can_always: bool,
    pub turn_id: Option<String>,
    pub tool_call_id: Option<String>,
    pub cli_answer: bool,
    pub wait_max_ms: Option<u64>,
}

impl AskReq {
    fn of(r: &ApprovalReq) -> AskReq {
        AskReq { tool_name: r.tool_name.clone(), tool_input: r.tool_input.clone(), can_always: r.can_always, turn_id: r.turn_id.clone(), tool_call_id: r.tool_call_id.clone(), cli_answer: r.cli_answer, wait_max_ms: r.wait_max.map(|d| d.as_millis() as u64) }
    }

    fn req(self) -> ApprovalReq {
        ApprovalReq { tool_name: self.tool_name, tool_input: self.tool_input, can_always: self.can_always, turn_id: self.turn_id, tool_call_id: self.tool_call_id, cli_answer: self.cli_answer, wait_max: self.wait_max_ms.map(Duration::from_millis) }
    }
}

/// Host → app.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(tag = "t", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum Up {
    /// a call made on the host's emitter
    Emit { call: EmitterCall },
    /// a permission prompt: `Answer` with the same id
    Ask { id: u64, req: AskReq },
    /// the prompt went (the agent stopped waiting)
    AskGone { id: u64 },
    Commands,
    Trust { wait: bool },
    Queue { items: Vec<QueuedPrompt> },
    /// the runtime didn't come up: the app falls back (to its terminal), `FellBack` says how that went
    BootFailed { id: u64, reason: FallbackReason },
    Reply { id: u64, value: Value },
    /// the answer to `Hello`: the durable events so far
    Synced { events: Vec<RuntimeEvent> },
    /// the runtime ended (or never started: `error`)
    Exited { error: Option<String> },
}

/// App → host.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(tag = "t", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum Down {
    Start { start: HostStart },
    /// an app taking the host over
    Hello,
    Call { id: u64, call: Call },
    Answer { id: u64, choice: Choice },
    FellBack { id: u64, error: Option<String> },
}

/// A `Runtime` call.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(tag = "m", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum Call {
    Ready,
    AcceptTrust,
    Prompt { text: String, files: Vec<String>, kept: Vec<(String, String)>, steer: bool },
    Cancel,
    Kill,
    Shutdown,
    Alive,
    ProcessAlive,
    Settled,
    ApplyLive { mode: Option<String>, model: Option<String>, effort: Option<String> },
    Queued,
    Unqueue { n: u64 },
    Steer { n: u64 },
    Commands,
    QuietFor,
    Pid,
    Started,
    TreeGone,
    Sync,
    LocateTool { name: String, input: Value, tool_call_id: Option<String> },
}

fn line(m: &impl Serialize) -> Vec<u8> {
    let mut l = serde_json::to_vec(m).unwrap_or_default();
    l.push(b'\n');
    l
}

fn outcome(r: Result<Value, String>) -> Value {
    match r {
        Ok(v) => json!({ "ok": v }),
        Err(e) => json!({ "err": e }),
    }
}

/// The host's answer to `call` on its runtime.
fn answer(rt: &dyn Runtime, call: Call) -> Value {
    match call {
        Call::Ready => match rt.ready() {
            Ok(r) => json!({ "ok": if r == Readiness::NeedsTrust { "needsTrust" } else { "ready" } }),
            Err(f) => json!({ "err": f }),
        },
        Call::AcceptTrust => outcome(rt.accept_trust().map(|_| Value::Null)),
        Call::Prompt { text, files, kept, steer } => outcome(rt.prompt(&Prompt { text, files, kept, steer }).map(|s| json!(s == Sent::Handled))),
        Call::Cancel => outcome(rt.cancel().map(|_| Value::Null)),
        Call::Kill => {
            rt.kill();
            Value::Null
        }
        Call::Shutdown => {
            rt.shutdown();
            Value::Null
        }
        Call::Alive => json!(rt.alive()),
        Call::ProcessAlive => json!(rt.process_alive()),
        Call::Settled => json!(rt.settled()),
        Call::ApplyLive { mode, model, effort } => outcome(rt.apply_live(&LiveChange { mode, model, effort }).map(|_| Value::Null)),
        Call::Queued => json!(rt.queued()),
        Call::Unqueue { n } => json!(rt.unqueue(n)),
        Call::Steer { n } => outcome(rt.steer(n).map(|_| Value::Null)),
        Call::Commands => json!(rt.commands()),
        Call::QuietFor => json!(rt.quiet_for().as_millis() as u64),
        Call::Pid => json!(rt.pid()),
        Call::Started => json!(rt.started()),
        Call::TreeGone => json!(rt.tree_gone()),
        Call::Sync => {
            rt.sync();
            Value::Null
        }
        Call::LocateTool { name, input, tool_call_id } => {
            let m = rt.locate_tool(&name, &input, tool_call_id.as_deref());
            json!({ "turnId": m.turn_id, "toolCallId": m.tool_call_id, "exact": m.exact })
        }
    }
}

/// What a host's runtime is given in place of the app's callbacks.
pub struct Hooks {
    pub emitter: Arc<Emitter>,
    pub ask: Ask,
    pub on_commands: Box<dyn Fn() + Send + Sync>,
    pub on_trust: Box<dyn Fn(bool) + Send + Sync>,
    pub on_queue: Box<dyn Fn(Vec<QueuedPrompt>) + Send + Sync>,
    /// the app's fallback: Some(error) when that failed too
    pub on_boot_failed: Box<dyn Fn(FallbackReason) -> Option<String> + Send + Sync>,
    pub on_exit: Box<dyn Fn() + Send + Sync>,
}

/// Starts the runtime a host runs (begun: it boots on its own).
pub type Make = Box<dyn FnOnce(HostStart, Hooks) -> Result<Arc<dyn Runtime>, String> + Send>;

/// The chat runtime `start` names, as the app's facade starts it (agent.rs), begun.
pub fn make_runtime() -> Make {
    Box::new(|s: HostStart, h: Hooks| {
        let files = Files { meta: s.meta };
        match s.runtime {
            HostRuntime::Acp { plan, env, agent_id } => {
                let agent_id = catalog::get(&agent_id).ok_or_else(|| format!("모르는 에이전트예요: {agent_id}"))?.id;
                let ctx = AcpCtx { home: s.home, cwd: s.cwd, files, plan, reason: s.reason, env, brief: s.brief, agent_id, ask: h.ask, on_commands: h.on_commands, on_trust: h.on_trust, on_queue: h.on_queue };
                let fail = h.on_boot_failed;
                let rt = AcpRuntime::new(ctx, h.emitter, Box::new(move |_, why| fail(why)), h.on_exit);
                rt.begin();
                Ok(rt as Arc<dyn Runtime>)
            }
            HostRuntime::Codex { exe, env } => {
                let ctx = crate::codex_runtime::CodexCtx { home: s.home, cwd: s.cwd, files, exe, reason: s.reason, env, brief: s.brief, ask: h.ask, on_queue: h.on_queue };
                let rt = crate::codex_runtime::CodexRuntime::new(ctx, h.emitter, h.on_exit);
                rt.begin();
                Ok(rt as Arc<dyn Runtime>)
            }
            HostRuntime::Pi { exe, env } => {
                let ctx = crate::pi_runtime::PiCtx { home: s.home, worktree: s.worktree, cwd: s.cwd, files, exe, reason: s.reason, env, on_queue: h.on_queue };
                let rt = crate::pi_runtime::PiRuntime::new(ctx, h.emitter, h.on_exit);
                rt.begin();
                Ok(rt as Arc<dyn Runtime>)
            }
        }
    })
}

type Out = Arc<Mutex<Box<dyn Write + Send>>>;

fn send_on(out: &Out, m: &Up) {
    let mut w = out.lock().unwrap();
    let _ = w.write_all(&line(m));
    let _ = w.flush();
}

struct Host {
    out: Out,
    rt: OnceLock<Arc<dyn Runtime>>,
    emitter: OnceLock<Arc<Emitter>>,
    next: AtomicU64,
    /// prompts waiting for an answer: kept for an app that takes over (`hello`)
    asks: Mutex<HashMap<u64, (AskReq, mpsc::Sender<Choice>)>>,
    fell: Mutex<HashMap<u64, mpsc::Sender<Option<String>>>>,
    trust: AtomicBool,
    queue: Mutex<Vec<QueuedPrompt>>,
    done: Mutex<Option<mpsc::Sender<()>>>,
}

/// Runs a host on `input` and `output` until its runtime has exited, or its input ends (the app let go of it: the
/// runtime is killed then).
pub fn serve(input: impl Read + Send + 'static, output: impl Write + Send + 'static, make: Make) {
    let (done_tx, done_rx) = mpsc::channel();
    let host = Arc::new(Host {
        out: Arc::new(Mutex::new(Box::new(output))),
        rt: OnceLock::new(),
        emitter: OnceLock::new(),
        next: AtomicU64::new(1),
        asks: Mutex::default(),
        fell: Mutex::default(),
        trust: AtomicBool::new(false),
        queue: Mutex::default(),
        done: Mutex::new(Some(done_tx.clone())),
    });
    let h = host.clone();
    thread::spawn(move || {
        let mut make = Some(make);
        for l in BufReader::new(input).lines() {
            let Ok(l) = l else { break };
            match serde_json::from_str::<Down>(&l) {
                Ok(m) => h.on(m, &mut make),
                Err(e) => eprintln!("[runtime-host] not understood: {e}"),
            }
        }
        if let Some(rt) = h.rt.get() {
            rt.kill();
        }
        let _ = done_tx.send(());
    });
    let _ = done_rx.recv();
}

impl Host {
    fn send(&self, m: &Up) {
        send_on(&self.out, m);
    }

    fn on(self: &Arc<Self>, m: Down, make: &mut Option<Make>) {
        match m {
            Down::Start { start } => {
                if let Some(make) = make.take() {
                    self.start(start, make);
                }
            }
            Down::Hello => self.hello(),
            Down::Call { id, call } => {
                let h = self.clone();
                // a call may block (ready, accept_trust): never the reader
                thread::spawn(move || {
                    let value = match h.rt.get() {
                        Some(rt) => answer(rt.as_ref(), call),
                        None => json!({ "err": "아직 시작하지 않았어요" }),
                    };
                    h.send(&Up::Reply { id, value });
                });
            }
            Down::Answer { id, choice } => {
                if let Some((_, tx)) = self.asks.lock().unwrap().remove(&id) {
                    let _ = tx.send(choice);
                }
            }
            Down::FellBack { id, error } => {
                if let Some(tx) = self.fell.lock().unwrap().remove(&id) {
                    let _ = tx.send(error);
                }
            }
        }
    }

    fn start(self: &Arc<Self>, start: HostStart, make: Make) {
        let emitter = Emitter::with_record(&start.worktree, |_| {}, |_| {});
        let out = self.out.clone();
        emitter.tap(move |call| send_on(&out, &Up::Emit { call: call.clone() }));
        let _ = self.emitter.set(emitter.clone());
        let w = Arc::downgrade(self);
        let up = move || w.upgrade();
        let (u1, u2, u3, u4, u5, u6) = (up.clone(), up.clone(), up.clone(), up.clone(), up.clone(), up);
        let hooks = Hooks {
            emitter,
            ask: Arc::new(move |req, still| u1().and_then(|h| h.ask(&req, still))),
            on_commands: Box::new(move || {
                if let Some(h) = u2() {
                    h.send(&Up::Commands);
                }
            }),
            on_trust: Box::new(move |wait| {
                if let Some(h) = u3() {
                    h.trust.store(wait, Ordering::SeqCst);
                    h.send(&Up::Trust { wait });
                }
            }),
            on_queue: Box::new(move |items| {
                if let Some(h) = u4() {
                    *h.queue.lock().unwrap() = items.clone();
                    h.send(&Up::Queue { items });
                }
            }),
            on_boot_failed: Box::new(move |reason| u5().and_then(|h| h.boot_failed(reason))),
            on_exit: Box::new(move || {
                if let Some(h) = u6() {
                    h.exited(None);
                }
            }),
        };
        match make(start, hooks) {
            Ok(rt) => {
                let _ = self.rt.set(rt);
            }
            Err(e) => self.exited(Some(e)),
        }
    }

    /// An app takes over: the record, then what waits.
    fn hello(&self) {
        match self.emitter.get() {
            Some(e) => e.told_history(|h| self.send(&Up::Synced { events: h.map(|(_, ev)| ev).unwrap_or_default() })),
            None => self.send(&Up::Synced { events: vec![] }),
        }
        self.send(&Up::Trust { wait: self.trust.load(Ordering::SeqCst) });
        self.send(&Up::Queue { items: self.queue.lock().unwrap().clone() });
        self.send(&Up::Commands);
        let open: Vec<(u64, AskReq)> = self.asks.lock().unwrap().iter().map(|(id, (r, _))| (*id, r.clone())).collect();
        for (id, req) in open {
            self.send(&Up::Ask { id, req });
        }
    }

    /// Asks the app; waits (for the next app, if none is there) while the agent still does.
    fn ask(&self, req: &ApprovalReq, still: &dyn Fn() -> bool) -> Option<Choice> {
        let id = self.next.fetch_add(1, Ordering::SeqCst);
        let wire = AskReq::of(req);
        let (tx, rx) = mpsc::channel();
        self.asks.lock().unwrap().insert(id, (wire.clone(), tx));
        self.send(&Up::Ask { id, req: wire });
        loop {
            match rx.recv_timeout(Duration::from_millis(200)) {
                Ok(c) => return Some(c),
                Err(RecvTimeoutError::Timeout) if still() => {}
                _ => {
                    self.asks.lock().unwrap().remove(&id);
                    self.send(&Up::AskGone { id });
                    return None;
                }
            }
        }
    }

    fn boot_failed(&self, reason: FallbackReason) -> Option<String> {
        let id = self.next.fetch_add(1, Ordering::SeqCst);
        let (tx, rx) = mpsc::channel();
        self.fell.lock().unwrap().insert(id, tx);
        self.send(&Up::BootFailed { id, reason });
        rx.recv_timeout(Duration::from_secs(60)).ok().flatten()
    }

    fn exited(&self, error: Option<String>) {
        self.send(&Up::Exited { error });
        if let Some(d) = self.done.lock().unwrap().take() {
            let _ = d.send(());
        }
    }
}

/// `maestro --runtime-host`: a host on stdin and stdout, then the process ends.
pub fn host_main() -> ! {
    serve(std::io::stdin(), std::io::stdout(), make_runtime());
    // replies still on their way
    thread::sleep(Duration::from_millis(200));
    std::process::exit(0)
}

/// How the app reaches a host: its pipes, and its process (the daemon's).
pub struct HostLink {
    pub input: Box<dyn Write + Send>,
    pub output: Box<dyn Read + Send>,
    pub kill: Box<dyn Fn() + Send + Sync>,
    pub tree_gone: Box<dyn Fn() -> Option<bool> + Send + Sync>,
    /// it stays when the app closes (the daemon keeps it)
    pub kept: bool,
}

/// A host in the daemon for `worktree`: the one an earlier run of the app left there (taken over: true), or a new
/// one. None: hosting is off, no daemon connected, or the host's executable couldn't be put in place (the runtime
/// runs in the app, as before).
///
/// A host an earlier run left is taken over even with hosting off: `MAESTRO_HOSTED_RUNTIMES` only decides whether a
/// new start runs in a host. Else an app reopened without it would run the agent's runtime in the app beside the
/// host still working on the same conversation.
pub fn connect(worktree: &str) -> Option<std::io::Result<(HostLink, bool)>> {
    connect_with(enabled(), worktree, crate::daemon_link::connected_dir(), |name| crate::daemon_link::adopt_pipe(name).map(host_link), spawn_host)
}

/// The pipes of a host in the daemon, as the app reaches it.
pub(crate) fn host_link(rp: crate::daemon_link::RemotePipe) -> HostLink {
    let (c1, c2) = (rp.control.clone(), rp.control);
    // stderr is the host's log: drained so it never blocks
    let mut err = rp.stderr;
    thread::spawn(move || {
        let _ = std::io::copy(&mut err, &mut std::io::sink());
    });
    HostLink { input: Box::new(rp.stdin), output: Box::new(rp.stdout), kill: Box::new(move || c1.kill()), tree_gone: Box::new(move || c2.tree_gone()), kept: true }
}

/// `connect`, with hosting on or off (`on`), the daemon's folder while connected (`dir`), how a left host is taken
/// over (`adopt`) and how a new one starts (`spawn`).
pub(crate) fn connect_with(on: bool, worktree: &str, dir: Option<PathBuf>, adopt: impl FnOnce(&str) -> Option<HostLink>, spawn: impl FnOnce(&Path, &str, &str) -> Option<std::io::Result<HostLink>>) -> Option<std::io::Result<(HostLink, bool)>> {
    // no daemon: in the app, before anything is copied
    let dir = dir?;
    let name = name_of(worktree);
    if let Some(mut link) = adopt(&name) {
        // hosting off: taken over so it isn't run twice, but it ends with the app this time, as an app-run runtime
        // does (closing asks about it while it works; the exit ends it)
        link.kept = on;
        return Some(Ok((link, true)));
    }
    if !on {
        return None;
    }
    Some(spawn(&dir, &name, worktree)?.map(|link| (link, false)))
}

/// A new host for `worktree`, called `name`, run from the app's copy under `dir`. None: in the app after all.
fn spawn_host(dir: &Path, name: &str, worktree: &str) -> Option<std::io::Result<HostLink>> {
    let exe = match std::env::current_exe().map_err(|e| e.to_string()).and_then(|app| host_exe(&dir, &app)) {
        Ok(e) => e,
        // the copy couldn't be made (disk, an antivirus holding it): in the app
        Err(e) => {
            crate::daemon_link::log(&format!("{name}: no runtime host ({e}), the runtime runs in the app"));
            return None;
        }
    };
    let mut cmd = std::process::Command::new(exe);
    cmd.arg(ARG).current_dir(crate::util::folder_of(worktree));
    Some(crate::daemon_link::spawn_kept_pipe(&cmd, name)?.map(host_link))
}

/// The host's executable: a copy of the app's `app` under `<dir>/daemon/<version>/`, named `maestro-host(.exe)`. A
/// host the daemon keeps never runs the installed app's own file: an update can replace that file (Windows locks a
/// running image), and the installer's running-app check (Restart Manager, by that file) doesn't end a host mid-turn.
/// Reused while its bytes are the app's; another build of the same version whose copy is running (locked) gets one of its own beside
/// it.
pub fn host_exe(dir: &Path, app: &Path) -> Result<PathBuf, String> {
    let folder = dir.join("daemon").join(crate::daemon::VERSION);
    let ext = if cfg!(windows) { ".exe" } else { "" };
    let to = folder.join(format!("maestro-host{ext}"));
    if to.is_file() && crate::daemon::same_content(app, &to) {
        return Ok(to);
    }
    std::fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
    let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
    // copied whole beside it, then renamed in: a starter running it never sees half a file
    let tmp = folder.join(format!("maestro-host.{}.{stamp:x}.tmp", std::process::id()));
    std::fs::copy(app, &tmp).map_err(|e| format!("런타임 호스트를 두지 못했어요: {e}"))?;
    if std::fs::rename(&tmp, &to).is_ok() {
        return Ok(to);
    }
    // put there meanwhile by another start of this build (and running, so it couldn't be replaced): that one
    if to.is_file() && crate::daemon::same_content(app, &to) {
        let _ = std::fs::remove_file(&tmp);
        return Ok(to);
    }
    // the copy there runs (another build of this version): this build's own, named by its size and time
    let id = std::fs::metadata(app).map(|m| {
        use std::hash::{BuildHasher, BuildHasherDefault, DefaultHasher};
        BuildHasherDefault::<DefaultHasher>::default().hash_one((m.len(), m.modified().ok()))
    });
    let own = folder.join(format!("maestro-host-{:08x}{ext}", id.unwrap_or(0) as u32));
    if own.is_file() && crate::daemon::same_content(app, &own) {
        let _ = std::fs::remove_file(&tmp);
        return Ok(own);
    }
    let put = std::fs::rename(&tmp, &own);
    let _ = std::fs::remove_file(&tmp);
    put.map(|_| own).map_err(|e| format!("런타임 호스트를 두지 못했어요: {e}"))
}

/// The app's callbacks for a hosted runtime (as `AcpCtx`'s).
pub struct AppHooks {
    pub ask: Ask,
    pub on_commands: Box<dyn Fn() + Send + Sync>,
    pub on_trust: Box<dyn Fn(bool) + Send + Sync>,
    pub on_queue: Box<dyn Fn(Vec<QueuedPrompt>) + Send + Sync>,
    pub on_boot_failed: Box<dyn Fn(&Arc<HostedRuntime>, FallbackReason) -> Option<String> + Send + Sync>,
    pub on_exit: Box<dyn Fn() + Send + Sync>,
}

/// A runtime in a host, as the app sees it.
pub struct HostedRuntime {
    me: Weak<HostedRuntime>,
    input: Mutex<Box<dyn Write + Send>>,
    output: Mutex<Option<Box<dyn Read + Send>>>,
    kill_host: Box<dyn Fn() + Send + Sync>,
    host_tree_gone: Box<dyn Fn() -> Option<bool> + Send + Sync>,
    kept: bool,
    agent_id: &'static str,
    /// the app's: every call made on the host's is made on it
    emitter: Arc<Emitter>,
    hooks: AppHooks,
    next: AtomicU64,
    pending: Mutex<HashMap<u64, mpsc::Sender<Value>>>,
    /// prompts the agent no longer waits for
    gone: Mutex<HashSet<u64>>,
    trust: AtomicBool,
    /// emitter calls are made here (false while taking over, until `Synced`)
    synced: AtomicBool,
    exited: AtomicBool,
    exit_done: AtomicBool,
}

const CALL_WAIT: Duration = Duration::from_secs(30);
const QUICK: Duration = Duration::from_secs(5);
const GONE: &str = "에이전트와 연결이 끊겼어요";

impl HostedRuntime {
    pub fn new(link: HostLink, agent_id: &'static str, emitter: Arc<Emitter>, hooks: AppHooks) -> Arc<HostedRuntime> {
        Arc::new_cyclic(|me| HostedRuntime {
            me: me.clone(),
            input: Mutex::new(link.input),
            output: Mutex::new(Some(link.output)),
            kill_host: link.kill,
            host_tree_gone: link.tree_gone,
            kept: link.kept,
            agent_id,
            emitter,
            hooks,
            next: AtomicU64::new(1),
            pending: Mutex::default(),
            gone: Mutex::default(),
            trust: AtomicBool::new(false),
            synced: AtomicBool::new(false),
            exited: AtomicBool::new(false),
            exit_done: AtomicBool::new(false),
        })
    }

    pub fn agent_id(&self) -> &'static str {
        self.agent_id
    }

    /// Starts the runtime in its host (`start`), or takes over the one running there (None).
    pub fn begin(&self, start: Option<HostStart>) {
        let Some(me) = self.me.upgrade() else { return };
        let Some(output) = self.output.lock().unwrap().take() else { return };
        self.synced.store(start.is_some(), Ordering::SeqCst);
        thread::spawn(move || {
            for l in BufReader::new(output).lines() {
                let Ok(l) = l else { break };
                if let Ok(m) = serde_json::from_str::<Up>(&l) {
                    me.on(m);
                }
            }
            me.ended();
        });
        let _ = self.send(&match start {
            Some(start) => Down::Start { start },
            None => Down::Hello,
        });
    }

    fn send(&self, m: &Down) -> std::io::Result<()> {
        let mut w = self.input.lock().unwrap();
        w.write_all(&line(m))?;
        w.flush()
    }

    fn on(self: &Arc<Self>, m: Up) {
        match m {
            Up::Emit { call } => {
                if self.synced.load(Ordering::SeqCst) {
                    self.emitter.apply(call);
                }
            }
            Up::Synced { events } => {
                self.emitter.reset_seeded(ResetReason::Restart, events);
                self.synced.store(true, Ordering::SeqCst);
            }
            Up::Ask { id, req } => {
                let me = self.clone();
                thread::spawn(move || {
                    let still = || !me.gone.lock().unwrap().contains(&id) && !me.exited.load(Ordering::SeqCst);
                    // no answer (the app going away) isn't one: the host keeps waiting for the next app
                    if let Some(choice) = (me.hooks.ask)(req.req(), &still) {
                        let _ = me.send(&Down::Answer { id, choice });
                    }
                    me.gone.lock().unwrap().remove(&id);
                });
            }
            Up::AskGone { id } => {
                self.gone.lock().unwrap().insert(id);
            }
            Up::Commands => (self.hooks.on_commands)(),
            Up::Trust { wait } => {
                self.trust.store(wait, Ordering::SeqCst);
                (self.hooks.on_trust)(wait);
            }
            Up::Queue { items } => (self.hooks.on_queue)(items),
            Up::BootFailed { id, reason } => {
                let me = self.clone();
                thread::spawn(move || {
                    let error = (me.hooks.on_boot_failed)(&me, reason);
                    let _ = me.send(&Down::FellBack { id, error });
                });
            }
            Up::Reply { id, value } => {
                if let Some(tx) = self.pending.lock().unwrap().remove(&id) {
                    let _ = tx.send(value);
                }
            }
            Up::Exited { .. } => self.ended(),
        }
    }

    /// The runtime ended, or its host did: once.
    fn ended(&self) {
        self.exited.store(true, Ordering::SeqCst);
        // waiting calls get no answer now
        self.pending.lock().unwrap().clear();
        if !self.exit_done.swap(true, Ordering::SeqCst) {
            (self.hooks.on_exit)();
        }
    }

    /// The host's reply; None when it's gone or didn't answer within `wait` (None: as long as it takes).
    fn call(&self, call: Call, wait: Option<Duration>) -> Option<Value> {
        if self.exited.load(Ordering::SeqCst) {
            return None;
        }
        let id = self.next.fetch_add(1, Ordering::SeqCst);
        let (tx, rx) = mpsc::channel();
        self.pending.lock().unwrap().insert(id, tx);
        if self.send(&Down::Call { id, call }).is_err() {
            self.pending.lock().unwrap().remove(&id);
            return None;
        }
        let got = match wait {
            Some(d) => rx.recv_timeout(d).ok(),
            None => rx.recv().ok(),
        };
        self.pending.lock().unwrap().remove(&id);
        got
    }

    /// A call whose reply doesn't matter.
    fn tell(&self, call: Call) {
        let id = self.next.fetch_add(1, Ordering::SeqCst);
        let _ = self.send(&Down::Call { id, call });
    }

    fn result(v: Option<Value>) -> Result<Value, String> {
        let v = v.ok_or(GONE)?;
        match v.get("err") {
            Some(e) => Err(e.as_str().unwrap_or(GONE).to_string()),
            None => Ok(v["ok"].clone()),
        }
    }

    fn get<T: serde::de::DeserializeOwned>(&self, call: Call, or: T) -> T {
        self.call(call, Some(QUICK)).and_then(|v| serde_json::from_value(v).ok()).unwrap_or(or)
    }
}

impl Runtime for HostedRuntime {
    fn kind(&self) -> catalog::Runtime {
        catalog::Runtime::Acp
    }

    fn ready(&self) -> Result<Readiness, LaunchFailure> {
        let Some(v) = self.call(Call::Ready, None) else { return Err(LaunchFailure::Exited { message: GONE.into() }) };
        match v.get("err") {
            Some(e) => Err(serde_json::from_value(e.clone()).unwrap_or(LaunchFailure::Exited { message: GONE.into() })),
            None if v["ok"] == "needsTrust" => Ok(Readiness::NeedsTrust),
            None => Ok(Readiness::Ready),
        }
    }

    fn accept_trust(&self) -> Result<(), String> {
        HostedRuntime::result(self.call(Call::AcceptTrust, None)).map(|_| ())
    }

    fn waits_trust(&self) -> bool {
        self.trust.load(Ordering::SeqCst)
    }

    fn prompt(&self, p: &Prompt) -> Result<Sent, String> {
        let v = HostedRuntime::result(self.call(Call::Prompt { text: p.text.clone(), files: p.files.clone(), kept: p.kept.clone(), steer: p.steer }, Some(CALL_WAIT)))?;
        Ok(if v == json!(true) { Sent::Handled } else { Sent::Turn })
    }

    fn cancel(&self) -> Result<(), String> {
        HostedRuntime::result(self.call(Call::Cancel, Some(CALL_WAIT))).map(|_| ())
    }

    /// The host's whole tree (the agent's with it).
    fn kill(&self) {
        self.tell(Call::Kill);
        (self.kill_host)();
    }

    fn shutdown(&self) {
        self.call(Call::Shutdown, Some(Duration::from_secs(15)));
        (self.kill_host)();
    }

    fn alive(&self) -> bool {
        !self.exited.load(Ordering::SeqCst) && self.get(Call::Alive, false)
    }

    fn process_alive(&self) -> bool {
        !self.exited.load(Ordering::SeqCst) && self.get(Call::ProcessAlive, true)
    }

    fn settled(&self) -> bool {
        self.exited.load(Ordering::SeqCst) || self.get(Call::Settled, true)
    }

    fn apply_live(&self, ch: &LiveChange) -> Result<(), String> {
        HostedRuntime::result(self.call(Call::ApplyLive { mode: ch.mode.clone(), model: ch.model.clone(), effort: ch.effort.clone() }, Some(CALL_WAIT))).map(|_| ())
    }

    fn queued(&self) -> Vec<QueuedPrompt> {
        self.get(Call::Queued, vec![])
    }

    fn unqueue(&self, n: u64) -> Option<QueuedPrompt> {
        self.get(Call::Unqueue { n }, None)
    }

    fn steer(&self, n: u64) -> Result<(), String> {
        HostedRuntime::result(self.call(Call::Steer { n }, Some(CALL_WAIT))).map(|_| ())
    }

    fn commands(&self) -> Option<Vec<(String, String)>> {
        self.get(Call::Commands, None)
    }

    fn quiet_for(&self) -> Duration {
        Duration::from_millis(self.get(Call::QuietFor, 0u64))
    }

    fn pid(&self) -> Option<u32> {
        self.get(Call::Pid, None)
    }

    fn started(&self) -> u64 {
        self.get(Call::Started, 0)
    }

    /// The agent's job; once the host is gone, the host's tree in the daemon.
    fn tree_gone(&self) -> Option<bool> {
        if self.exited.load(Ordering::SeqCst) {
            return (self.host_tree_gone)();
        }
        self.get(Call::TreeGone, None)
    }

    fn kept(&self) -> bool {
        self.kept
    }

    fn sync(&self) {
        self.tell(Call::Sync);
    }

    fn locate_tool(&self, name: &str, input: &Value, tool_call_id: Option<&str>) -> ToolMatch {
        match self.call(Call::LocateTool { name: name.into(), input: input.clone(), tool_call_id: tool_call_id.map(String::from) }, Some(QUICK)) {
            Some(v) => ToolMatch { turn_id: v["turnId"].as_str().map(String::from), tool_call_id: v["toolCallId"].as_str().map(String::from), exact: v["exact"].as_bool().unwrap_or(false) },
            None => ToolMatch { tool_call_id: tool_call_id.map(String::from), ..Default::default() },
        }
    }

    /// The app's own emitter keeps the same record as the host's.
    fn history(&self) -> Option<(u64, Vec<RuntimeEvent>)> {
        self.emitter.history()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::events::{Envelope, TurnOutcome, UserKind};
    use std::io::PipeWriter;
    use std::time::Instant;

    /// A runtime that, on a prompt, says it, asks to run a tool, then answers with the choice made.
    struct Fake {
        emitter: Arc<Emitter>,
        ask: Ask,
        on_exit: Box<dyn Fn() + Send + Sync>,
        alive: Arc<AtomicBool>,
    }

    impl Runtime for Fake {
        fn kind(&self) -> catalog::Runtime {
            catalog::Runtime::Acp
        }
        fn ready(&self) -> Result<Readiness, LaunchFailure> {
            Ok(Readiness::Ready)
        }
        fn accept_trust(&self) -> Result<(), String> {
            Ok(())
        }
        fn prompt(&self, p: &Prompt) -> Result<Sent, String> {
            self.emitter.push(RuntimeEvent::UserMessage { turn_id: "t1".into(), item_id: "u1".into(), kind: UserKind::Prompt, text: p.text.clone(), files: vec![] });
            let (e, ask, alive) = (self.emitter.clone(), self.ask.clone(), self.alive.clone());
            thread::spawn(move || {
                let req = ApprovalReq { tool_name: "Bash".into(), tool_input: json!({ "command": "ls" }), can_always: true, turn_id: Some("t1".into()), tool_call_id: Some("c1".into()), cli_answer: false, wait_max: None };
                let choice = ask(req, &|| alive.load(Ordering::SeqCst));
                e.push(RuntimeEvent::AgentText { turn_id: "t1".into(), item_id: "a1".into(), message_id: None, text: format!("{choice:?}") });
                e.push(RuntimeEvent::TurnEnded { turn_id: "t1".into(), outcome: TurnOutcome::Done { stop_reason: "end_turn".into() } });
            });
            Ok(Sent::Turn)
        }
        fn cancel(&self) -> Result<(), String> {
            Ok(())
        }
        fn kill(&self) {
            if self.alive.swap(false, Ordering::SeqCst) {
                (self.on_exit)();
            }
        }
        fn alive(&self) -> bool {
            self.alive.load(Ordering::SeqCst)
        }
        fn quiet_for(&self) -> Duration {
            Duration::ZERO
        }
        fn pid(&self) -> Option<u32> {
            Some(4242)
        }
        fn queued(&self) -> Vec<QueuedPrompt> {
            vec![QueuedPrompt { n: 7, text: "later".into(), files: vec![], steer: false }]
        }
    }

    fn old() -> RuntimeEvent {
        RuntimeEvent::AgentText { turn_id: "t0".into(), item_id: "a0".into(), message_id: None, text: "from before".into() }
    }

    /// The fake, started as the ACP runtime starts (its epoch seeded with the conversation so far); its emitter put
    /// in `slot` for the test to read.
    fn make(slot: Arc<Mutex<Option<Arc<Emitter>>>>) -> Make {
        Box::new(move |s: HostStart, h: Hooks| {
            h.emitter.reset_seeded(s.reason, vec![old()]);
            *slot.lock().unwrap() = Some(h.emitter.clone());
            Ok(Arc::new(Fake { emitter: h.emitter, ask: h.ask, on_exit: h.on_exit, alive: Arc::new(AtomicBool::new(true)) }) as Arc<dyn Runtime>)
        })
    }

    fn start(worktree: &str) -> HostStart {
        let plan = AcpPlan { node: PathBuf::new(), entry: PathBuf::new(), cli_exe: PathBuf::new(), adapter_version: "0".into(), dev: false, native: None };
        HostStart { worktree: worktree.into(), home: PathBuf::new(), cwd: worktree.into(), meta: PathBuf::new(), reason: ResetReason::Restart, brief: String::new(), runtime: HostRuntime::Acp { plan, env: (vec![], vec![]), agent_id: "claude-code".into() } }
    }

    struct App {
        rt: Arc<HostedRuntime>,
        got: Arc<Mutex<Vec<Envelope>>>,
        asked: Arc<Mutex<Vec<String>>>,
        exited: mpsc::Receiver<()>,
    }

    /// An app's side on `path`: permission prompts answered `answer`, or (None) never: they wait while the agent does.
    fn app(path: &str, input: Box<dyn Write + Send>, output: Box<dyn Read + Send>, answer: Option<Choice>) -> App {
        let got: Arc<Mutex<Vec<Envelope>>> = Arc::default();
        let g = got.clone();
        let emitter = Emitter::with_record(path, move |e: &Envelope| g.lock().unwrap().push(e.clone()), |_| {});
        let asked: Arc<Mutex<Vec<String>>> = Arc::default();
        let a = asked.clone();
        let ask: Ask = Arc::new(move |req, still| {
            a.lock().unwrap().push(req.tool_name.clone());
            if answer.is_none() {
                while still() {
                    thread::sleep(Duration::from_millis(20));
                }
            }
            answer
        });
        let (tx, exited) = mpsc::channel();
        let tx = Mutex::new(tx);
        let hooks = AppHooks { ask, on_commands: Box::new(|| {}), on_trust: Box::new(|_| {}), on_queue: Box::new(|_| {}), on_boot_failed: Box::new(|_, _| None), on_exit: Box::new(move || { let _ = tx.lock().unwrap().send(()); }) };
        let link = HostLink { input, output, kill: Box::new(|| {}), tree_gone: Box::new(|| None), kept: true };
        App { rt: HostedRuntime::new(link, "claude-code", emitter, hooks), got, asked, exited }
    }

    fn wait_for(what: impl Fn() -> bool) -> bool {
        let deadline = Instant::now() + Duration::from_secs(10);
        while !what() && Instant::now() < deadline {
            thread::sleep(Duration::from_millis(20));
        }
        what()
    }

    fn ended(got: &Mutex<Vec<Envelope>>) -> bool {
        got.lock().unwrap().iter().any(|e| matches!(e.event, RuntimeEvent::TurnEnded { .. }))
    }

    fn seqs(got: &Mutex<Vec<Envelope>>) -> Vec<u64> {
        got.lock().unwrap().iter().filter_map(|e| e.seq).collect()
    }

    fn hi() -> Prompt {
        Prompt { text: "hi".into(), files: vec![], kept: vec![], steer: false }
    }

    /// A runtime in a host is one in the app: its calls answered there, its events numbered and kept here exactly as
    /// there, its permission prompt answered here.
    #[test]
    fn a_hosted_runtime_runs_as_one_in_the_app() {
        let (down_r, down_w) = std::io::pipe().unwrap();
        let (up_r, up_w) = std::io::pipe().unwrap();
        let slot: Arc<Mutex<Option<Arc<Emitter>>>> = Arc::default();
        let s = slot.clone();
        let host = thread::spawn(move || serve(down_r, up_w, make(s)));
        let a = app("C:/rh-app/one", Box::new(down_w), Box::new(up_r), Some(Choice::Allow));
        a.rt.begin(Some(start("C:/rh-host/one")));
        assert_eq!(a.rt.ready(), Ok(Readiness::Ready));
        assert_eq!(a.rt.pid(), Some(4242));
        assert!(a.rt.alive());
        assert_eq!(a.rt.queued().len(), 1);
        assert_eq!(a.rt.prompt(&hi()), Ok(Sent::Turn));
        assert!(wait_for(|| ended(&a.got)));
        assert_eq!(*a.asked.lock().unwrap(), ["Bash"]);
        let theirs = slot.lock().unwrap().clone().unwrap().history().unwrap().1;
        let ours = a.rt.history().unwrap().1;
        assert_eq!(ours, theirs);
        assert_eq!(ours.len(), 4);
        assert!(matches!(&ours[2], RuntimeEvent::AgentText { text, .. } if text == "Some(Allow)"));
        // after the seeded record, as the ACP runtime's would be
        assert_eq!(seqs(&a.got), [2, 3, 4]);
        a.rt.kill();
        assert!(a.exited.recv_timeout(Duration::from_secs(5)).is_ok());
        assert!(!a.rt.alive());
        host.join().unwrap();
    }

    /// The host runs from a copy under `daemon/<version>/`, not the app's own file: made once, reused while its bytes
    /// are the app's, replaced when they aren't; one that can't be replaced (running) gets a copy of this build beside.
    #[test]
    fn the_host_runs_from_a_copy_of_the_app() {
        let dir = std::env::temp_dir().join(format!("maestro-host-exe-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let app = dir.join("Maestro.exe");
        std::fs::write(&app, b"build one").unwrap();
        let folder = dir.join("daemon").join(crate::daemon::VERSION);
        let canon = folder.join(if cfg!(windows) { "maestro-host.exe" } else { "maestro-host" });
        let first = host_exe(&dir, &app).unwrap();
        assert_eq!(first, canon);
        assert_eq!(std::fs::read(&first).unwrap(), b"build one");
        assert_eq!(host_exe(&dir, &app).unwrap(), canon);
        // a rebuild of the same version replaces it
        std::fs::write(&app, b"build two").unwrap();
        assert_eq!(host_exe(&dir, &app).unwrap(), canon);
        assert_eq!(std::fs::read(&canon).unwrap(), b"build two");
        // one that can't be replaced: this build's own beside it, reused
        std::fs::remove_file(&canon).unwrap();
        std::fs::create_dir_all(canon.join("busy")).unwrap();
        std::fs::write(&app, b"build three").unwrap();
        let own = host_exe(&dir, &app).unwrap();
        assert_ne!(own, canon);
        assert_eq!(own.parent(), Some(folder.as_path()));
        assert_eq!(std::fs::read(&own).unwrap(), b"build three");
        assert_eq!(host_exe(&dir, &app).unwrap(), own);
        // no copy left half-made
        assert!(std::fs::read_dir(&folder).unwrap().all(|e| !e.unwrap().file_name().to_string_lossy().ends_with(".tmp")));
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// Pipes that go nowhere: a host's link for tests that never talk to it.
    fn idle_link() -> HostLink {
        HostLink { input: Box::new(std::io::sink()), output: Box::new(std::io::empty()), kill: Box::new(|| {}), tree_gone: Box::new(|| None), kept: true }
    }

    /// Hosting on, but no daemon connected (`MAESTRO_NO_DAEMON`, an OS that can't tell peers, no `maestro-cli`, the
    /// link down): the runtime runs in the app, and no copy is made.
    #[test]
    fn with_no_daemon_the_runtime_runs_in_the_app() {
        let no_new = |_: &Path, _: &str, _: &str| -> Option<std::io::Result<HostLink>> { panic!("no host starts") };
        let none_left = |_: &str| -> Option<HostLink> { panic!("nothing asked of a daemon that isn't there") };
        assert!(connect_with(true, "C:/some/worktree", None, none_left, no_new).is_none());
        // the host's executable can't be put in place (here: its folder would be under a file): in the app too
        let file = std::env::temp_dir().join(format!("maestro-host-blocked-{}", std::process::id()));
        std::fs::write(&file, b"not a folder").unwrap();
        assert!(host_exe(&file, &std::env::current_exe().unwrap()).is_err());
        assert!(spawn_host(&file, "host:C:/some/worktree", "C:/some/worktree").is_none());
        let _ = std::fs::remove_file(&file);
    }

    /// Hosting off: a host an earlier run left is taken over all the same (the agent's runtime isn't started a second
    /// time in the app beside it); with none left, the runtime runs in the app and no host starts.
    #[test]
    fn with_hosting_off_a_left_host_is_still_taken_over() {
        let no_new = |_: &Path, _: &str, _: &str| -> Option<std::io::Result<HostLink>> { panic!("hosting is off: no new host") };
        let asked = Mutex::new(vec![]);
        let left = |name: &str| {
            asked.lock().unwrap().push(name.to_string());
            Some(idle_link())
        };
        let (link, taken) = connect_with(false, "C:/w/left", Some(std::env::temp_dir()), left, no_new).expect("taken over").unwrap();
        assert!(taken);
        // not kept: it ends with this run of the app, as hosting off says
        assert!(!link.kept);
        let (link, _) = connect_with(true, "C:/w/left", Some(std::env::temp_dir()), |_| Some(idle_link()), no_new).unwrap().unwrap();
        assert!(link.kept);
        assert_eq!(*asked.lock().unwrap(), ["host:C:/w/left"]);
        assert!(connect_with(false, "C:/w/none", Some(std::env::temp_dir()), |_| None, no_new).is_none());
        // on: a new one when none is left
        let started = connect_with(true, "C:/w/new", Some(std::env::temp_dir()), |_| None, |_, name, _| {
            assert_eq!(name, "host:C:/w/new");
            Some(Ok(idle_link()))
        });
        assert!(matches!(started, Some(Ok((_, false)))));
    }

    /// pi in a host, for real (its fake, on node): ready, a run's events in the app's record, then killed.
    #[test]
    fn pi_runs_in_a_host() {
        if std::process::Command::new("node").arg("--version").output().is_err() {
            eprintln!("node not found: skipped");
            return;
        }
        let work = std::env::temp_dir().join(format!("maestro-host-pi-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&work);
        std::fs::create_dir_all(work.join("repo")).unwrap();
        let script = work.join("fake-pi.js");
        std::fs::write(&script, crate::pi_runtime::fake::FAKE_PI).unwrap();
        let files = Files { meta: work.join("agents").join("m.json") };
        files.write_meta(&crate::agent::AgentMeta { adapter_id: crate::pi::ID.into(), permission_mode: "bypassPermissions".into(), ..Default::default() }).unwrap();
        let cwd = crate::worktree::norm(&work.join("repo"));
        let (down_r, down_w) = std::io::pipe().unwrap();
        let (up_r, up_w) = std::io::pipe().unwrap();
        let host = thread::spawn(move || serve(down_r, up_w, make_runtime()));
        let a = app("C:/rh-app/pi", Box::new(down_w), Box::new(up_r), None);
        let runtime = HostRuntime::Pi { exe: vec!["node".into(), script.to_string_lossy().into()], env: vec![] };
        a.rt.begin(Some(HostStart { worktree: cwd.clone(), home: work.join("home"), cwd: cwd.clone(), meta: files.meta.clone(), reason: ResetReason::Restart, brief: String::new(), runtime }));
        assert_eq!(a.rt.ready(), Ok(Readiness::Ready));
        assert_eq!(a.rt.prompt(&Prompt { text: "ls 해 줘".into(), files: vec![], kept: vec![], steer: false }), Ok(Sent::Turn));
        assert!(wait_for(|| ended(&a.got)));
        let ours = a.rt.history().unwrap().1;
        assert!(ours.iter().any(|e| matches!(e, RuntimeEvent::ToolFinished { tool_call_id, output, .. } if tool_call_id == "c1" && output == "a.txt")), "{ours:?}");
        assert!(ours.iter().any(|e| matches!(e, RuntimeEvent::AgentText { text, .. } if text == "a.txt가 있어요")));
        a.rt.kill();
        assert!(a.exited.recv_timeout(Duration::from_secs(10)).is_ok());
        host.join().unwrap();
        let _ = std::fs::remove_dir_all(&work);
    }

    /// Codex in a host: the runtime `start` names is the one started (here one whose program doesn't exist: it ends,
    /// and the app hears it).
    #[test]
    fn codex_starts_in_a_host() {
        let (down_r, down_w) = std::io::pipe().unwrap();
        let (up_r, up_w) = std::io::pipe().unwrap();
        let host = thread::spawn(move || serve(down_r, up_w, make_runtime()));
        let a = app("C:/rh-app/codex", Box::new(down_w), Box::new(up_r), None);
        let work = std::env::temp_dir().join(format!("maestro-host-codex-{}", std::process::id()));
        let runtime = HostRuntime::Codex { exe: vec!["maestro-no-such-codex-xyz".into()], env: vec![] };
        a.rt.begin(Some(HostStart { worktree: "C:/rh-host/codex".into(), home: work.join("home"), cwd: work.to_string_lossy().into(), meta: work.join("m.json"), reason: ResetReason::Restart, brief: String::new(), runtime }));
        assert!(a.rt.ready().is_err());
        assert!(a.exited.recv_timeout(Duration::from_secs(10)).is_ok());
        host.join().unwrap();
    }

    /// Writes into one pipe from several apps in turn (the daemon keeps the host's stdin open across them).
    struct Shared(Arc<Mutex<PipeWriter>>);

    impl Write for Shared {
        fn write(&mut self, b: &[u8]) -> std::io::Result<usize> {
            self.0.lock().unwrap().write(b)
        }
        fn flush(&mut self) -> std::io::Result<()> {
            self.0.lock().unwrap().flush()
        }
    }

    /// The app closes while the agent waits for a permission; the reopened app takes the host over: it gets the
    /// record so far, the prompt still open, and the rest of the turn, numbered after that record.
    #[test]
    fn an_app_taking_a_host_over_gets_its_record_and_its_open_prompt() {
        let (down_r, down_w) = std::io::pipe().unwrap();
        let (up_r, up_w) = std::io::pipe().unwrap();
        let slot: Arc<Mutex<Option<Arc<Emitter>>>> = Arc::default();
        let s = slot.clone();
        let host = thread::spawn(move || serve(down_r, up_w, make(s)));
        // the daemon's part: the host's output goes to whichever app has it now, none while it's closed
        let down_w = Arc::new(Mutex::new(down_w));
        let to_app: Arc<Mutex<Option<PipeWriter>>> = Arc::default();
        let t = to_app.clone();
        thread::spawn(move || {
            for l in BufReader::new(up_r).lines() {
                let Ok(l) = l else { break };
                if let Some(w) = t.lock().unwrap().as_mut() {
                    let _ = writeln!(w, "{l}");
                }
            }
        });
        let (r1, w1) = std::io::pipe().unwrap();
        *to_app.lock().unwrap() = Some(w1);
        let first = app("C:/rh-app/two", Box::new(Shared(down_w.clone())), Box::new(r1), None);
        first.rt.begin(Some(start("C:/rh-host/two")));
        assert_eq!(first.rt.ready(), Ok(Readiness::Ready));
        assert_eq!(first.rt.prompt(&hi()), Ok(Sent::Turn));
        assert!(wait_for(|| first.asked.lock().unwrap().len() == 1));
        // it closes
        *to_app.lock().unwrap() = None;
        assert!(first.exited.recv_timeout(Duration::from_secs(5)).is_ok());
        thread::sleep(Duration::from_millis(400));
        // no answer isn't one: the agent still waits
        let host_e = slot.lock().unwrap().clone().unwrap();
        assert_eq!(host_e.history().unwrap().1.len(), 2);
        // reopened
        let (r2, w2) = std::io::pipe().unwrap();
        *to_app.lock().unwrap() = Some(w2);
        let second = app("C:/rh-app/two", Box::new(Shared(down_w.clone())), Box::new(r2), Some(Choice::Deny));
        second.rt.begin(None);
        assert!(wait_for(|| ended(&second.got)));
        assert_eq!(*second.asked.lock().unwrap(), ["Bash"]);
        let ours = second.rt.history().unwrap().1;
        assert_eq!(ours, host_e.history().unwrap().1);
        assert_eq!(ours.len(), 4);
        assert!(matches!(&ours[1], RuntimeEvent::UserMessage { text, .. } if text == "hi"));
        assert!(matches!(&ours[2], RuntimeEvent::AgentText { text, .. } if text == "Some(Deny)"));
        // the stream starts over (the UI refetches the record), then the rest numbered after it
        assert!(matches!(second.got.lock().unwrap()[0].event, RuntimeEvent::Reset { .. }));
        assert_eq!(seqs(&second.got), [3, 4]);
        second.rt.kill();
        assert!(second.exited.recv_timeout(Duration::from_secs(5)).is_ok());
        host.join().unwrap();
    }

    /// The host's input closing (the app let go of it) ends its runtime and the host.
    #[test]
    fn a_host_whose_app_lets_go_ends() {
        let (down_r, down_w) = std::io::pipe().unwrap();
        let (up_r, up_w) = std::io::pipe().unwrap();
        let slot: Arc<Mutex<Option<Arc<Emitter>>>> = Arc::default();
        let s = slot.clone();
        let host = thread::spawn(move || serve(down_r, up_w, make(s)));
        let mut w = down_w;
        writeln!(w, "{}", serde_json::to_string(&Down::Start { start: start("C:/rh-host/three") }).unwrap()).unwrap();
        let mut lines = BufReader::new(up_r).lines();
        // the seeded reset, told
        let first: Up = serde_json::from_str(&lines.next().unwrap().unwrap()).unwrap();
        assert!(matches!(first, Up::Emit { call: EmitterCall::ResetSeeded { .. } }));
        drop(w);
        host.join().unwrap();
        // the last hold on its output: the emitter's tap
        slot.lock().unwrap().take();
        let last = lines.map_while(Result::ok).last().unwrap();
        assert_eq!(serde_json::from_str::<Up>(&last).unwrap(), Up::Exited { error: None });
    }
}
