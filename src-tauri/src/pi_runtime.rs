//! The pi chat runtime: `pi --mode rpc` (pi's own JSON-lines protocol, `acp::Wire::Pi`) for the chat view
//! (docs/features/agents/pi-chat.md).
//! - pi's session file stays the durable record (pi.rs reads it), as Codex's rollout does under its app-server: the
//!   chat, `maestro read`, worker notes and summaries see the same entries however they were made, and the CLI view
//!   (pi's TUI) opens the same session
//! - rpc adds what the file can't: live text (`message_update` deltas → `Delta`, retired once the message lands in
//!   the file), a running tool's output (`tool_execution_update`), the run's end (`agent_end`), stop (`abort`),
//!   steering (`steer`), and the model and thinking level changed while it runs (`set_model`, `set_thinking_level`)
//! - pi never asks before a tool runs; an extension's dialog (`select`, `confirm`, …) is answered "cancelled"
//! - prompts queue here, one run at a time

use crate::acp::{Client, Incoming, Wire};
use crate::acp_runtime::{AcpHook, LiveText};
use crate::agent::Files;
use crate::catalog;
use crate::events::{DeltaChannel, NoticeKind, ResetReason, RuntimeEvent, TurnOutcome};
use crate::pi;
use crate::runtime::{LaunchFailure, LiveChange, Prompt, QueuedPrompt, Readiness, Runtime, Sent, ToolMatch};
use crate::stream::Emitter;
use crate::transcript::LiveTail;
use serde_json::{json, Value};
use std::collections::{HashMap, VecDeque};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError, Sender};
use std::sync::{Arc, Condvar, Mutex, OnceLock, Weak};
use std::thread;
use std::time::{Duration, Instant};

const INIT_LIMIT: Duration = Duration::from_secs(60);
const CALL_LIMIT: Duration = Duration::from_secs(30);
/// A prompt is answered once pi's preflight (the model and its key) passed.
const PROMPT_LIMIT: Duration = Duration::from_secs(120);
/// How often the session file is read without a wake-up.
const TICK: Duration = Duration::from_millis(250);
/// The file is read again at these points after a run's end, until it shows it.
const SETTLE_TICKS: [u64; 4] = [0, 300, 700, 1000];
const STOPPED_UNSENT: &str = "멈춰서 보내지 않았어요";
/// How often a running tool's output is shown, and how much of its end.
const OUTPUT_EVERY: Duration = Duration::from_millis(300);
const OUTPUT_MAX: usize = 8 * 1024;

fn tail_of(s: &str, max: usize) -> String {
    if s.len() <= max {
        return s.to_string();
    }
    let mut i = s.len() - max;
    while !s.is_char_boundary(i) {
        i += 1;
    }
    s[i..].to_string()
}

pub struct PiCtx {
    pub home: PathBuf,
    /// the worktree's path (the agent's key: its brief and session file are named after it)
    pub worktree: String,
    /// the folder it works in (a same-folder worker's is its folder's)
    pub cwd: String,
    pub files: Files,
    /// the argv that starts `pi` (`cli::command`)
    pub exe: Vec<String>,
    pub reason: ResetReason,
    /// the `maestro` CLI's environment (`agent::maestro_env`)
    pub env: Vec<(String, String)>,
    pub on_queue: Box<dyn Fn(Vec<QueuedPrompt>) + Send + Sync>,
}

#[derive(Debug, Clone, PartialEq)]
enum Phase {
    Booting,
    Ready,
    Failed(LaunchFailure),
    Closed,
}

struct Queued {
    n: u64,
    text: String,
    kept: Vec<(String, String)>,
    raw: String,
    files: Vec<String>,
    /// attached pictures as pi's `ImageContent` (base64)
    images: Vec<Value>,
}

impl Queued {
    fn params(&self) -> Value {
        let mut p = json!({ "message": self.text });
        if !self.images.is_empty() {
            p["images"] = json!(self.images);
        }
        p
    }

    fn shown(&self) -> QueuedPrompt {
        QueuedPrompt { n: self.n, text: self.raw.clone(), files: self.files.clone(), steer: true }
    }
}

#[derive(Default)]
struct SendState {
    queue: VecDeque<Queued>,
    inflight: Option<u64>,
}

pub struct PiRuntime {
    ctx: PiCtx,
    me: Weak<PiRuntime>,
    client: OnceLock<Arc<Client>>,
    phase: Mutex<Phase>,
    phase_cv: Condvar,
    killed: AtomicBool,
    was_ready: AtomicBool,
    exit_done: AtomicBool,
    /// pi is running a prompt (`agent_start` … `agent_end`): a prompt sent now steers
    running: AtomicBool,
    /// `agent_end`s seen so far: a run is over once this passes the count from before its prompt
    ends: Mutex<u64>,
    ends_cv: Condvar,
    /// the run's failure as pi reported it (an assistant message ending in `error`, retries given up)
    error: Mutex<Option<String>>,
    emitter: Arc<Emitter>,
    tail: Arc<Mutex<Option<LiveTail>>>,
    wake: Mutex<Option<Sender<()>>>,
    live: Arc<Mutex<LiveText>>,
    /// a running tool's output so far, and when it was last shown
    outputs: Mutex<HashMap<String, Instant>>,
    send: Mutex<SendState>,
    send_cv: Condvar,
    n: AtomicU64,
    cancelling: AtomicBool,
    stop_upto: AtomicU64,
    on_exit: Box<dyn Fn() + Send + Sync>,
}

impl PiRuntime {
    pub fn new(ctx: PiCtx, emitter: Arc<Emitter>, on_exit: Box<dyn Fn() + Send + Sync>) -> Arc<PiRuntime> {
        let push_to = emitter.clone();
        Arc::new_cyclic(|me| PiRuntime {
            ctx,
            me: me.clone(),
            client: OnceLock::new(),
            phase: Mutex::new(Phase::Booting),
            phase_cv: Condvar::new(),
            killed: AtomicBool::new(false),
            was_ready: AtomicBool::new(false),
            exit_done: AtomicBool::new(false),
            running: AtomicBool::new(false),
            ends: Mutex::new(0),
            ends_cv: Condvar::new(),
            error: Mutex::new(None),
            emitter,
            tail: Arc::default(),
            wake: Mutex::new(None),
            live: Arc::new(Mutex::new(LiveText::new(Box::new(move |ev| {
                push_to.push(ev);
            })))),
            outputs: Mutex::default(),
            send: Mutex::default(),
            send_cv: Condvar::new(),
            n: AtomicU64::new(0),
            cancelling: AtomicBool::new(false),
            stop_upto: AtomicU64::new(0),
            on_exit,
        })
    }

    /// Starts pi on its own thread; `ready()` waits for it.
    pub fn begin(&self) {
        let Some(me) = self.me.upgrade() else { return };
        thread::spawn(move || {
            if let Err(message) = me.boot() {
                me.fail(message);
            }
        });
    }

    fn set_phase(&self, p: Phase) {
        *self.phase.lock().unwrap() = p;
        self.phase_cv.notify_all();
        self.send_cv.notify_all();
        self.ends_cv.notify_all();
    }

    fn phase(&self) -> Phase {
        self.phase.lock().unwrap().clone()
    }

    fn client(&self) -> Option<Arc<Client>> {
        self.client.get().cloned()
    }

    fn wake(&self) {
        if let Some(w) = &*self.wake.lock().unwrap() {
            let _ = w.send(());
        }
    }

    fn tick(&self) {
        if let Some(t) = self.tail.lock().unwrap().as_mut() {
            t.tick();
        }
    }

    /// Didn't come up: the agent is off, with why. Stopped meanwhile (None): just off.
    fn fail(self: &Arc<Self>, message: Option<String>) {
        match message.filter(|_| !self.killed.load(Ordering::SeqCst)) {
            Some(message) => self.set_phase(Phase::Failed(LaunchFailure::Exited { message })),
            None => self.set_phase(Phase::Closed),
        }
        if let Some(c) = self.client() {
            c.kill();
        }
        if !self.exit_done.swap(true, Ordering::SeqCst) {
            (self.on_exit)();
        }
    }

    /// The brief and session file (pi.rs `prepare`) → `pi --mode rpc` → `get_state` answered → the file's tail.
    /// Err(None): stopped meanwhile.
    fn boot(self: &Arc<Self>) -> Result<(), Option<String>> {
        let ctx = &self.ctx;
        let mut meta = ctx.files.read_meta().unwrap_or_default();
        let (brief, file, _resumed) = pi::prepare(&ctx.home, &ctx.worktree, &mut meta, &ctx.files).map_err(Some)?;
        let argv = pi::rpc_argv(ctx.exe.clone(), &brief, &file, meta.model.as_deref(), meta.effort.as_deref());
        let mut cmd = std::process::Command::new(&argv[0]);
        cmd.args(&argv[1..]).current_dir(&ctx.cwd);
        for (k, v) in &ctx.env {
            cmd.env(k, v);
        }
        let (w1, w2) = (self.me.clone(), self.me.clone());
        let client = Client::spawn_wire(
            cmd,
            Wire::Pi,
            move |c, inc| {
                if let Some(rt) = w1.upgrade() {
                    rt.incoming(c, inc);
                }
            },
            move |_| {
                if let Some(rt) = w2.upgrade() {
                    rt.exited();
                }
            },
        )
        .map_err(|e| Some(format!("pi를 실행하지 못했어요: {e}")))?;
        let _ = self.client.set(client.clone());
        let stopped = || self.killed.load(Ordering::SeqCst);
        if stopped() {
            client.kill();
            return Err(None);
        }
        client.request("get_state", json!({}), Some(INIT_LIMIT)).map_err(|e| if stopped() { None } else { Some(start_error(&e.message, &client.stderr_tail())) })?;
        if stopped() {
            return Err(None);
        }

        // the session file: what it holds is the new epoch's record, then each new line live
        let pa: &'static dyn crate::runtime::PtyAgent = &pi::PI;
        let mut tail = LiveTail::start_seeded(pa, &ctx.home, &ctx.worktree, ctx.files.meta.clone(), meta.cli_session_id.clone(), file, self.emitter.clone(), ctx.reason);
        tail.set_hook(Box::new(AcpHook::new(self.live.clone())));
        *self.tail.lock().unwrap() = Some(tail);
        let (tx, rx) = mpsc::channel::<()>();
        *self.wake.lock().unwrap() = Some(tx);
        let weak = self.me.clone();
        thread::spawn(move || loop {
            let r = rx.recv_timeout(TICK);
            let Some(rt) = weak.upgrade() else { break };
            rt.tick();
            let gone = rt.client().is_none_or(|c| !c.alive());
            if gone || matches!(r, Err(RecvTimeoutError::Disconnected)) {
                break;
            }
        });

        self.was_ready.store(true, Ordering::SeqCst);
        self.set_phase(Phase::Ready);
        if stopped() || !client.alive() {
            self.exited();
            return Ok(());
        }
        let me = self.clone();
        thread::spawn(move || me.sender());
        Ok(())
    }

    // ---------- from pi (reader thread: never waits on a response) ----------

    fn incoming(&self, c: &Arc<Client>, inc: Incoming) {
        match inc {
            Incoming::Notification { method, params } => self.event(&method, &params),
            // an extension's dialog: nothing in the chat answers it yet
            Incoming::Request { id, .. } => c.respond_error(&id, 0, "cancelled"),
        }
    }

    fn event(&self, kind: &str, p: &Value) {
        match kind {
            "agent_start" => self.running.store(true, Ordering::SeqCst),
            "agent_end" => {
                self.running.store(false, Ordering::SeqCst);
                *self.ends.lock().unwrap() += 1;
                self.ends_cv.notify_all();
                self.wake();
            }
            "message_start" => {
                if p["message"]["role"] == "assistant" {
                    self.live.lock().unwrap().boundary();
                }
            }
            "message_update" => {
                let e = &p["assistantMessageEvent"];
                match e["type"].as_str() {
                    Some("text_delta") => self.live.lock().unwrap().chunk(DeltaChannel::Text, None, e["delta"].as_str().unwrap_or("")),
                    Some("thinking_delta") => self.live.lock().unwrap().chunk(DeltaChannel::Thinking, None, e["delta"].as_str().unwrap_or("")),
                    Some("text_start" | "thinking_start" | "toolcall_start") => self.live.lock().unwrap().boundary(),
                    _ => {}
                }
            }
            "message_end" => {
                let m = &p["message"];
                if m["role"] == "assistant" && m["stopReason"] == "error" {
                    *self.error.lock().unwrap() = m["errorMessage"].as_str().map(String::from);
                }
                self.wake();
            }
            "tool_execution_start" => {
                self.live.lock().unwrap().boundary();
                self.wake();
            }
            "tool_execution_update" => {
                let Some(id) = p["toolCallId"].as_str() else { return };
                let due = {
                    let mut o = self.outputs.lock().unwrap();
                    let at = o.entry(id.into()).or_insert_with(|| Instant::now() - OUTPUT_EVERY);
                    // at most a few times a second: a chatty command doesn't flood the chat
                    (at.elapsed() >= OUTPUT_EVERY).then(|| *at = Instant::now()).is_some()
                };
                if due {
                    let text = crate::events::result_text(&p["partialResult"]["content"]);
                    if let Some(t) = self.tail.lock().unwrap().as_mut() {
                        // the call itself is in the file by now (its message ended before it ran)
                        t.tick();
                        t.live_tool_output(id, tail_of(&text, OUTPUT_MAX));
                    }
                }
            }
            "tool_execution_end" => {
                if let Some(id) = p["toolCallId"].as_str() {
                    self.outputs.lock().unwrap().remove(id);
                }
                self.wake();
            }
            "auto_retry_end" => {
                if p["success"] == false {
                    *self.error.lock().unwrap() = p["finalError"].as_str().map(String::from);
                }
            }
            _ => {}
        }
    }

    // ---------- prompts ----------

    /// One run at a time, in order; each waits for the previous run's end.
    fn sender(self: Arc<Self>) {
        loop {
            let q = {
                let mut s = self.send.lock().unwrap();
                loop {
                    if !matches!(self.phase(), Phase::Ready) {
                        return;
                    }
                    if s.inflight.is_none() {
                        if let Some(q) = s.queue.pop_front() {
                            s.inflight = Some(q.n);
                            (self.ctx.on_queue)(Self::listed(&s));
                            drop(s);
                            break q;
                        }
                    }
                    s = self.send_cv.wait_timeout(s, Duration::from_millis(500)).unwrap().0;
                }
            };
            self.live.lock().unwrap().begin_prompt(q.n);
            *self.error.lock().unwrap() = None;
            let result = self.run(&q);
            let (user_seen, cancelled) = self.settle(&q, result);
            if cancelled {
                self.drop_queued();
            }
            if !user_seen && !q.kept.is_empty() && !self.client().is_some_and(|c| c.alive()) {
                crate::control::keep_notes(&self.ctx.files.notes(), &q.kept);
            }
            self.send.lock().unwrap().inflight = None;
            self.send_cv.notify_all();
        }
    }

    /// `prompt`, then its run's `agent_end`: Ok once it ended, Err(why it never ran).
    fn run(&self, q: &Queued) -> Result<(), String> {
        let Some(c) = self.client() else { return Err("세션이 없어요".into()) };
        let before = *self.ends.lock().unwrap();
        c.request("prompt", q.params(), Some(PROMPT_LIMIT)).map_err(|e| e.message)?;
        self.wake();
        let mut ends = self.ends.lock().unwrap();
        loop {
            if *ends > before {
                return Ok(());
            }
            if !c.alive() || self.killed.load(Ordering::SeqCst) {
                return Err("에이전트 프로세스가 끝났어요".into());
            }
            ends = self.ends_cv.wait_timeout(ends, Duration::from_millis(500)).unwrap().0;
        }
    }

    fn listed(s: &SendState) -> Vec<QueuedPrompt> {
        s.queue.iter().filter(|q| q.kept.is_empty()).map(Queued::shown).collect()
    }

    /// Stop pressed: the user's prompts still waiting go too, each shown as not sent. Worker notes stay queued.
    fn drop_queued(&self) {
        let dropped: Vec<Queued> = {
            let mut s = self.send.lock().unwrap();
            let upto = self.stop_upto.load(Ordering::SeqCst);
            let (gone, stay): (Vec<Queued>, Vec<Queued>) = s.queue.drain(..).partition(|q| q.kept.is_empty() && q.n <= upto);
            s.queue.extend(stay);
            if !gone.is_empty() {
                (self.ctx.on_queue)(Self::listed(&s));
            }
            gone
        };
        if dropped.is_empty() {
            return;
        }
        if let Some(tail) = self.tail.lock().unwrap().as_mut() {
            for q in &dropped {
                tail.synth_prompt(&format!("p:{}", q.n), &q.text);
                tail.close_turn(TurnOutcome::Cancelled, Some((NoticeKind::Interrupted, STOPPED_UNSENT)));
            }
        }
    }

    /// The run is over: read the file until it shows the end, else end it here (and show the prompt, if the file
    /// never got it: a refused prompt). Returns whether the file had the prompt, and whether the run was cancelled.
    fn settle(&self, q: &Queued, result: Result<(), String>) -> (bool, bool) {
        let mut open = true;
        let mut user_seen = false;
        for wait in SETTLE_TICKS {
            thread::sleep(Duration::from_millis(wait));
            let mut t = self.tail.lock().unwrap();
            let Some(tail) = t.as_mut() else { break };
            tail.tick();
            open = tail.open_turn().is_some();
            user_seen = self.live.lock().unwrap().user_seen;
            if user_seen && !open {
                break;
            }
        }
        let cancelled = self.cancelling.load(Ordering::SeqCst);
        let (outcome, notice) = run_end(&result, cancelled, self.error.lock().unwrap().take());
        if !(user_seen && !open) {
            if let Some(tail) = self.tail.lock().unwrap().as_mut() {
                if !user_seen {
                    tail.synth_prompt(&format!("p:{}", q.n), &q.text);
                }
                tail.close_turn(outcome, notice.as_ref().map(|(k, t)| (*k, t.as_str())));
            }
        }
        self.live.lock().unwrap().finish_prompt(!cancelled);
        self.cancelling.store(false, Ordering::SeqCst);
        (user_seen, cancelled)
    }

    /// pi is gone: prompts still queued are shown as not delivered, worker notes among them kept.
    fn exited(&self) {
        if !self.was_ready.load(Ordering::SeqCst) {
            self.phase_cv.notify_all();
            return;
        }
        if self.exit_done.swap(true, Ordering::SeqCst) {
            return;
        }
        if !matches!(self.phase(), Phase::Failed(_)) {
            self.set_phase(Phase::Closed);
        }
        self.ends_cv.notify_all();
        let queued: Vec<Queued> = self.send.lock().unwrap().queue.drain(..).collect();
        if queued.iter().any(|q| q.kept.is_empty()) {
            (self.ctx.on_queue)(vec![]);
        }
        if let Some(tail) = self.tail.lock().unwrap().as_mut() {
            tail.tick();
            tail.exited();
            for q in queued.iter().filter(|q| q.kept.is_empty()) {
                tail.synth_prompt(&format!("p:{}", q.n), &q.text);
                tail.close_turn(TurnOutcome::Failed { error: "exited".into(), message: "에이전트가 꺼져 전달되지 않았어요".into() }, None);
            }
        }
        let kept: Vec<(String, String)> = queued.into_iter().flat_map(|q| q.kept).collect();
        if !kept.is_empty() {
            crate::control::keep_notes(&self.ctx.files.notes(), &kept);
        }
        (self.on_exit)();
    }

    /// `q` into the running prompt (`steer`: after the current tool calls, before the next model call); nothing
    /// runs after all: back to the front of the queue.
    fn steer_now(&self, q: Queued) -> Result<(), String> {
        let back = |q: Queued| {
            let mut s = self.send.lock().unwrap();
            s.queue.push_front(q);
            (self.ctx.on_queue)(Self::listed(&s));
            drop(s);
            self.send_cv.notify_all();
        };
        let Some(c) = self.client().filter(|_| self.running.load(Ordering::SeqCst)) else {
            back(q);
            return Ok(());
        };
        match c.request("steer", q.params(), Some(CALL_LIMIT)) {
            Ok(_) => {
                self.wake();
                Ok(())
            }
            Err(e) => {
                back(q);
                Err(format!("끼워 넣지 못했어요: {}", e.message))
            }
        }
    }
}

/// An attachment as pi's `ImageContent`, when it is a picture it can read.
fn image_of(cwd: &str, rel: &str) -> Option<Value> {
    use base64::Engine;
    if !crate::codex::is_image(rel) {
        return None;
    }
    let ext = rel.rsplit('.').next().unwrap_or("").to_lowercase();
    let mime = match ext.as_str() {
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        _ => "image/png",
    };
    let bytes = std::fs::read(crate::codex::absolute(cwd, rel)).ok()?;
    Some(json!({ "type": "image", "data": base64::engine::general_purpose::STANDARD.encode(bytes), "mimeType": mime }))
}

/// How a run ended when the file didn't say: why it never ran (pi's own login words → how to log in), a stop, the
/// failure pi reported, else done. A failure carries no notice: `close_turn` shows its message.
pub fn run_end(result: &Result<(), String>, cancelled: bool, error: Option<String>) -> (TurnOutcome, Option<(NoticeKind, String)>) {
    let failed = |m: &str| TurnOutcome::Failed { error: "pi".into(), message: if pi::needs_login(m) { pi::LOGIN_NEEDED.into() } else { m.trim().to_string() } };
    match (result, cancelled, error) {
        (Err(e), _, _) => (failed(e), None),
        (Ok(()), true, _) => (TurnOutcome::Cancelled, Some((NoticeKind::Interrupted, "중단됨".to_string()))),
        (Ok(()), false, Some(e)) => (failed(&e), None),
        (Ok(()), false, None) => (TurnOutcome::Done { stop_reason: "stop".into() }, None),
    }
}

/// Why pi didn't come up, in the user's words: its message, or its last stderr line (pi runs on node: a crash ends
/// with a stack and node's version, not the reason).
fn start_error(message: &str, stderr: &str) -> String {
    let last = stderr.lines().map(str::trim).filter(|l| !l.is_empty() && !l.starts_with("at ") && !l.starts_with("Node.js v")).last();
    let m = if message.trim().is_empty() { last.unwrap_or("알 수 없는 오류") } else { message };
    format!("pi를 시작하지 못했어요: {m}")
}

impl Runtime for PiRuntime {
    fn kind(&self) -> catalog::Runtime {
        catalog::Runtime::Acp
    }

    fn ready(&self) -> Result<Readiness, LaunchFailure> {
        let p = self.phase.lock().unwrap();
        let p = self.phase_cv.wait_while(p, |p| matches!(p, Phase::Booting)).unwrap();
        match &*p {
            Phase::Ready => Ok(Readiness::Ready),
            Phase::Failed(f) => Err(f.clone()),
            _ => Err(LaunchFailure::Exited { message: "에이전트가 꺼졌어요".into() }),
        }
    }

    /// pi asks nothing about the folder.
    fn accept_trust(&self) -> Result<(), String> {
        Ok(())
    }

    fn prompt(&self, p: &Prompt) -> Result<Sent, String> {
        match self.phase() {
            Phase::Ready => {}
            Phase::Failed(_) | Phase::Closed => return Err("에이전트가 꺼져 있어요".into()),
            Phase::Booting => return Err("에이전트가 아직 준비 중이에요".into()),
        }
        if p.text.trim_start().starts_with('!') {
            return Err("셸 명령(!)은 채팅에서 실행할 수 없어요".into());
        }
        // pictures as pictures, the other attachments as paths after the text: pi reads them itself
        let mut text = p.text.clone();
        let mut images = vec![];
        for f in &p.files {
            match image_of(&self.ctx.cwd, f) {
                Some(img) => images.push(img),
                None => text.push_str(&format!(" @{f}")),
            }
        }
        let mut s = self.send.lock().unwrap();
        if !matches!(self.phase(), Phase::Ready) {
            return Err("에이전트가 꺼져 있어요".into());
        }
        let n = self.n.fetch_add(1, Ordering::SeqCst) + 1;
        let q = Queued { n, text, kept: p.kept.clone(), raw: p.text.clone(), files: p.files.clone(), images };
        if p.steer && p.kept.is_empty() && s.inflight.is_some() && s.queue.is_empty() {
            drop(s);
            return self.steer_now(q).map(|_| Sent::Turn);
        }
        s.queue.push_back(q);
        if p.kept.is_empty() {
            (self.ctx.on_queue)(Self::listed(&s));
        }
        drop(s);
        self.send_cv.notify_all();
        Ok(Sent::Turn)
    }

    /// `abort` for the running prompt. Once it ends, the user's queued prompts are dropped; worker notes stay.
    fn cancel(&self) -> Result<(), String> {
        let Some(c) = self.client() else { return Ok(()) };
        if self.send.lock().unwrap().inflight.is_none() {
            return Ok(());
        }
        self.cancelling.store(true, Ordering::SeqCst);
        self.stop_upto.store(self.n.load(Ordering::SeqCst), Ordering::SeqCst);
        c.request("abort", json!({}), Some(CALL_LIMIT)).map(|_| ()).map_err(|e| e.message)
    }

    fn kill(&self) {
        self.killed.store(true, Ordering::SeqCst);
        if let Some(c) = self.client() {
            c.kill();
        }
        if !matches!(self.phase(), Phase::Failed(_)) {
            self.set_phase(Phase::Closed);
        }
    }

    fn shutdown(&self) {
        self.killed.store(true, Ordering::SeqCst);
        if let Some(c) = self.client() {
            c.close(Duration::from_millis(500));
        }
        if !matches!(self.phase(), Phase::Failed(_)) {
            self.set_phase(Phase::Closed);
        }
    }

    fn alive(&self) -> bool {
        self.client().is_some_and(|c| c.alive()) && !matches!(self.phase(), Phase::Failed(_) | Phase::Closed)
    }

    fn process_alive(&self) -> bool {
        self.client().is_some_and(|c| c.alive())
    }

    fn settled(&self) -> bool {
        let s = self.send.lock().unwrap();
        s.queue.is_empty() && s.inflight.is_none()
    }

    fn queued(&self) -> Vec<QueuedPrompt> {
        Self::listed(&self.send.lock().unwrap())
    }

    /// A model (`provider/id`) and a thinking level go to the running session. pi's own defaults ("") and a model
    /// with no provider can't: the caller restarts it with the new flags instead. pi has no modes to change.
    fn apply_live(&self, change: &LiveChange) -> Result<(), String> {
        let Some(c) = self.client().filter(|_| matches!(self.phase(), Phase::Ready)) else { return Err("에이전트가 아직 준비 중이에요".into()) };
        let restart = || "다시 시작해야 바뀌어요".to_string();
        if let Some(m) = &change.model {
            let (provider, id) = pi::model_parts(m).ok_or_else(restart)?;
            c.request("set_model", json!({ "provider": provider, "modelId": id }), Some(CALL_LIMIT)).map_err(|e| e.message)?;
        }
        if let Some(e) = &change.effort {
            if e.is_empty() {
                return Err(restart());
            }
            c.request("set_thinking_level", json!({ "level": e }), Some(CALL_LIMIT)).map_err(|e| e.message)?;
        }
        Ok(())
    }

    fn unqueue(&self, n: u64) -> Option<QueuedPrompt> {
        let mut s = self.send.lock().unwrap();
        let i = s.queue.iter().position(|q| q.n == n && q.kept.is_empty())?;
        let q = s.queue.remove(i)?;
        (self.ctx.on_queue)(Self::listed(&s));
        drop(s);
        Some(q.shown())
    }

    fn steer(&self, n: u64) -> Result<(), String> {
        let q = {
            let mut s = self.send.lock().unwrap();
            let Some(i) = s.queue.iter().position(|q| q.n == n && q.kept.is_empty()) else { return Err("이미 보냈어요".into()) };
            let q = s.queue.remove(i).unwrap();
            (self.ctx.on_queue)(Self::listed(&s));
            drop(s);
            q
        };
        self.steer_now(q)
    }

    fn quiet_for(&self) -> Duration {
        self.client().map_or(Duration::ZERO, |c| c.quiet_for())
    }

    fn pid(&self) -> Option<u32> {
        self.client().and_then(|c| c.pid())
    }

    fn started(&self) -> u64 {
        self.client().map_or(0, |c| c.started())
    }

    fn tree_gone(&self) -> Option<bool> {
        self.client().and_then(|c| c.tree_gone())
    }

    fn sync(&self) {
        self.wake();
    }

    fn locate_tool(&self, name: &str, input: &Value, tool_call_id: Option<&str>) -> ToolMatch {
        match self.tail.lock().unwrap().as_mut() {
            Some(t) => {
                t.tick();
                t.locate(name, input, tool_call_id)
            }
            None => ToolMatch { tool_call_id: tool_call_id.map(String::from), ..Default::default() },
        }
    }

    fn history(&self) -> Option<(u64, Vec<RuntimeEvent>)> {
        self.emitter.history()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn says_how_a_run_ended() {
        assert_eq!(run_end(&Ok(()), false, None).0, TurnOutcome::Done { stop_reason: "stop".into() });
        assert_eq!(run_end(&Ok(()), true, None).0, TurnOutcome::Cancelled);
        assert_eq!(run_end(&Ok(()), false, Some("529 overloaded".into())).0, TurnOutcome::Failed { error: "pi".into(), message: "529 overloaded".into() });
        // pi's login words become how to log in
        let refused = run_end(&Err("No API key found for the selected model.\n\nUse /login to log into a provider".into()), false, None).0;
        assert_eq!(refused, TurnOutcome::Failed { error: "pi".into(), message: pi::LOGIN_NEEDED.into() });
        assert!(start_error("", "Error: boom\n").ends_with("boom"));
        assert!(start_error("", "Error: boom\n    at x (y.js:1:2)\n\nNode.js v24.0.0\n").ends_with("Error: boom"));
    }

    #[test]
    fn pictures_go_as_pictures() {
        let dir = std::env::temp_dir().join(format!("maestro-pi-img-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("a.png"), [1u8, 2, 3]).unwrap();
        let cwd = dir.to_string_lossy().to_string();
        assert_eq!(image_of(&cwd, "a.png"), Some(json!({ "type": "image", "data": "AQID", "mimeType": "image/png" })));
        assert_eq!(image_of(&cwd, "a.txt"), None);
        assert_eq!(image_of(&cwd, "gone.png"), None);
        let _ = std::fs::remove_dir_all(&dir);
    }
}

/// A stand-in pi (a node script speaking `--mode rpc` and writing a session file the way pi does): the runtime end to
/// end without a provider. Skipped where node isn't installed.
#[cfg(test)]
pub(crate) mod fake {
    use super::*;
    use crate::agent::AgentMeta;
    use crate::events::Envelope;

    pub(crate) const FAKE_PI: &str = r#"
const fs = require('fs'), path = require('path');
const a = process.argv, file = a[a.indexOf('--session') + 1];
fs.mkdirSync(path.dirname(file), { recursive: true });
const log = (o) => fs.appendFileSync(file + '.log', JSON.stringify(o) + '\n');
const out = (o) => process.stdout.write(JSON.stringify(o) + '\n');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let n = 0;
const entry = (message) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (!fs.existsSync(file)) fs.writeFileSync(file, JSON.stringify({ type: 'session', version: 3, id: 'fake', cwd: process.cwd() }) + '\n');
  fs.appendFileSync(file, JSON.stringify({ type: 'message', id: 'e' + ++n, message }) + '\n');
};
let chain = Promise.resolve(), buf = '';
process.stdin.on('data', (d) => {
  buf += d;
  let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i);
    buf = buf.slice(i + 1);
    if (line.trim()) { const c = JSON.parse(line); log(c); if (c.type === 'prompt') chain = chain.then(() => run(c)); else other(c); }
  }
});
function other(c) {
  const ok = { type: 'response', id: c.id, command: c.type, success: true };
  if (c.type === 'get_state') out({ ...ok, data: { thinkingLevel: 'off', isStreaming: false } });
  else if (['abort', 'steer', 'set_model', 'set_thinking_level'].includes(c.type)) out(ok);
  else if (c.type !== 'extension_ui_response') out({ type: 'response', id: c.id, command: c.type, success: false, error: 'unknown' });
}
async function run(c) {
  if (c.message === 'login') return out({ type: 'response', id: c.id, command: 'prompt', success: false, error: 'No API key found for the selected model.\n\nUse /login to log into a provider' });
  out({ type: 'response', id: c.id, command: 'prompt', success: true });
  out({ type: 'agent_start' });
  entry({ role: 'user', content: [{ type: 'text', text: c.message }] });
  out({ type: 'message_start', message: { role: 'assistant' } });
  out({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: '볼게' } });
  await sleep(150);
  entry({ role: 'assistant', content: [{ type: 'text', text: '볼게요' }, { type: 'toolCall', id: 'c1', name: 'bash', arguments: { command: 'ls' } }], stopReason: 'toolUse' });
  out({ type: 'message_end', message: { role: 'assistant', stopReason: 'toolUse' } });
  out({ type: 'tool_execution_start', toolCallId: 'c1', toolName: 'bash', args: { command: 'ls' } });
  out({ type: 'tool_execution_update', toolCallId: 'c1', partialResult: { content: [{ type: 'text', text: 'a.txt' }] } });
  out({ type: 'extension_ui_request', id: 'd1', method: 'confirm', title: 'ok?' });
  await sleep(200);
  entry({ role: 'toolResult', toolCallId: 'c1', toolName: 'bash', content: [{ type: 'text', text: 'a.txt' }], isError: false });
  out({ type: 'tool_execution_end', toolCallId: 'c1' });
  const last = c.message === 'fail'
    ? { role: 'assistant', content: [], stopReason: 'error', errorMessage: '529 overloaded' }
    : { role: 'assistant', content: [{ type: 'text', text: 'a.txt가 있어요' }], stopReason: 'stop' };
  entry(last);
  out({ type: 'message_end', message: last });
  out({ type: 'agent_end', messages: [] });
}
"#;

    fn wait_settled(rt: &PiRuntime) {
        let start = Instant::now();
        thread::sleep(Duration::from_millis(300));
        while !rt.settled() && start.elapsed() < Duration::from_secs(20) {
            thread::sleep(Duration::from_millis(100));
        }
        assert!(rt.settled(), "the run did not end");
    }

    #[test]
    fn runs_a_fake_pi_end_to_end() {
        if std::process::Command::new("node").arg("--version").output().is_err() {
            eprintln!("node not found: skipped");
            return;
        }
        let work = std::env::temp_dir().join(format!("maestro-pi-fake-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&work);
        std::fs::create_dir_all(work.join("repo")).unwrap();
        let script = work.join("fake-pi.js");
        std::fs::write(&script, FAKE_PI).unwrap();
        let home = work.join("home");
        let files = Files { meta: work.join("agents").join("m.json") };
        files.write_meta(&AgentMeta { adapter_id: pi::ID.into(), permission_mode: "bypassPermissions".into(), ..Default::default() }).unwrap();
        let cwd = crate::worktree::norm(&work.join("repo"));
        let got = Arc::new(Mutex::new(vec![]));
        let g = got.clone();
        let emitter = Emitter::with_record(&cwd, move |e: &Envelope| g.lock().unwrap().push(e.event.clone()), |_| {});
        let ctx = PiCtx { home: home.clone(), worktree: cwd.clone(), cwd: cwd.clone(), files: files.clone(), exe: vec!["node".into(), script.to_string_lossy().into()], reason: ResetReason::Restart, env: vec![], on_queue: Box::new(|_| {}) };
        let rt = PiRuntime::new(ctx, emitter, Box::new(|| {}));
        rt.begin();
        assert_eq!(rt.ready(), Ok(Readiness::Ready));
        let id = files.read_meta().unwrap().cli_session_id.expect("session id saved");
        let file = pi::session_file(&home, &cwd, &id);
        let sent = |text: &str| rt.prompt(&Prompt { text: text.into(), files: vec![], kept: vec![], steer: false }).unwrap();

        // a run: the prompt, the tool and its output, the answer, the end — from the file; live text before it
        sent("ls 해 줘");
        wait_settled(&rt);
        let hist = rt.history().unwrap().1;
        assert!(hist.iter().any(|e| matches!(e, RuntimeEvent::UserMessage { text, .. } if text == "ls 해 줘")));
        assert!(hist.iter().any(|e| matches!(e, RuntimeEvent::ToolFinished { tool_call_id, output, .. } if tool_call_id == "c1" && output == "a.txt")));
        assert!(hist.iter().any(|e| matches!(e, RuntimeEvent::AgentText { text, .. } if text == "a.txt가 있어요")));
        assert!(hist.iter().any(|e| matches!(e, RuntimeEvent::TurnEnded { outcome: TurnOutcome::Done { .. }, .. })));
        let live = got.lock().unwrap().clone();
        assert!(live.iter().any(|e| matches!(e, RuntimeEvent::Delta { channel: DeltaChannel::Text, text, .. } if text.contains("볼게"))), "live text");
        let log = std::fs::read_to_string(file.with_extension("jsonl.log")).unwrap();
        assert!(log.contains(r#""type":"extension_ui_response","id":"d1","cancelled":true"#) || log.contains(r#""cancelled":true"#), "the dialog answered cancelled: {log}");

        // a failed run: pi's error ends it
        sent("fail");
        wait_settled(&rt);
        let hist = rt.history().unwrap().1;
        assert!(hist.iter().any(|e| matches!(e, RuntimeEvent::TurnEnded { outcome: TurnOutcome::Failed { message, .. }, .. } if message.contains("529"))));

        // a refused prompt (no provider): shown, and ended with how to log in
        sent("login");
        wait_settled(&rt);
        let hist = rt.history().unwrap().1;
        assert!(hist.iter().any(|e| matches!(e, RuntimeEvent::UserMessage { text, .. } if text == "login")), "the refused prompt is shown");
        assert!(hist.iter().any(|e| matches!(e, RuntimeEvent::TurnEnded { outcome: TurnOutcome::Failed { message, .. }, .. } if message == pi::LOGIN_NEEDED)));

        // a model and a thinking level go to the running session; pi's own defaults need a restart
        rt.apply_live(&LiveChange { model: Some("openai/gpt-x".into()), effort: Some("high".into()), ..Default::default() }).unwrap();
        assert!(rt.apply_live(&LiveChange { model: Some("".into()), ..Default::default() }).is_err());
        let log = std::fs::read_to_string(file.with_extension("jsonl.log")).unwrap();
        assert!(log.contains(r#""type":"set_model""#) && log.contains(r#""modelId":"gpt-x""#) && log.contains(r#""provider":"openai""#), "{log}");
        assert!(log.contains(r#""type":"set_thinking_level""#) && log.contains(r#""level":"high""#));

        rt.kill();
        let start = Instant::now();
        while rt.process_alive() && start.elapsed() < Duration::from_secs(5) {
            thread::sleep(Duration::from_millis(50));
        }
        assert!(!rt.alive());
        let _ = std::fs::remove_dir_all(&work);
    }
}

/// Runs the installed pi: `cargo test --bin maestro pi_live -- --ignored --nocapture`. Its session file goes to a
/// temporary folder. Logged in to a provider, a short run ends done; not logged in, the prompt is refused with how to
/// log in.
#[cfg(test)]
mod live {
    use super::*;
    use crate::agent::AgentMeta;

    #[test]
    #[ignore]
    fn pi_live() {
        let def = catalog::get(pi::ID).unwrap();
        let exe = crate::cli::command(def).expect("pi executable");
        let work = std::env::temp_dir().join(format!("maestro-pi-live-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&work);
        std::fs::create_dir_all(work.join("repo")).unwrap();
        let files = Files { meta: work.join("agents").join("m.json") };
        files.write_meta(&AgentMeta { adapter_id: pi::ID.into(), permission_mode: "bypassPermissions".into(), ..Default::default() }).unwrap();
        let cwd = crate::worktree::norm(&work.join("repo"));
        let emitter = Emitter::with_record(&cwd, |_: &crate::events::Envelope| {}, |_| {});
        let ctx = PiCtx { home: work.join("home"), worktree: cwd.clone(), cwd, files, exe, reason: ResetReason::Restart, env: vec![], on_queue: Box::new(|_| {}) };
        let rt = PiRuntime::new(ctx, emitter, Box::new(|| {}));
        rt.begin();
        assert_eq!(rt.ready(), Ok(Readiness::Ready), "stderr: {}", rt.client().map(|c| c.stderr_tail()).unwrap_or_default());
        rt.prompt(&Prompt { text: "Reply with the single word: ok".into(), files: vec![], kept: vec![], steer: false }).unwrap();
        let start = Instant::now();
        thread::sleep(Duration::from_millis(500));
        while !rt.settled() && start.elapsed() < Duration::from_secs(120) {
            thread::sleep(Duration::from_millis(200));
        }
        let hist = rt.history().unwrap().1;
        for e in &hist {
            println!("{}", serde_json::to_string(e).unwrap().chars().take(400).collect::<String>());
        }
        let end = hist.iter().rev().find_map(|e| if let RuntimeEvent::TurnEnded { outcome, .. } = e { Some(outcome.clone()) } else { None });
        match end {
            Some(TurnOutcome::Done { .. }) => assert!(hist.iter().any(|e| matches!(e, RuntimeEvent::AgentText { .. }))),
            Some(TurnOutcome::Failed { message, .. }) => assert_eq!(message, pi::LOGIN_NEEDED, "only a missing login may fail it"),
            other => panic!("the run did not end: {other:?}"),
        }
        rt.kill();
        let _ = std::fs::remove_dir_all(&work);
    }
}
