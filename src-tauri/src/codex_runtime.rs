//! The Codex chat runtime: `codex app-server` (JSON-RPC over stdio) for the chat view (docs/features/agents/codex.md).
//! - the rollout file stays the durable record (codex.rs reads it), as Claude's transcript is under the ACP runtime:
//!   the chat, `maestro read`, worker notes and summaries see the same items however they were made
//! - the app-server adds what the file can't: live text (`item/agentMessage/delta` → `Delta`, retired once its
//!   block lands in the file), the turn's end (`turn/completed`), interrupt, steering, approval requests (to the
//!   approval cards; no answer is a decline)
//! - Maestro's brief goes as the thread's developer instructions; the `maestro` CLI's environment goes to the
//!   process and, through `shell_environment_policy.set`, to the commands Codex runs in its sandbox
//! - prompts queue here, one turn at a time

use crate::acp::{Client, Incoming};
use crate::acp_runtime::{AcpHook, Ask, LiveText};
use crate::agent::Files;
use crate::approval::{ApprovalReq, Choice};
use crate::catalog;
use crate::codex;
use crate::events::{DeltaChannel, NoticeKind, ResetReason, RuntimeEvent, TurnOutcome};
use crate::runtime::{self, LaunchFailure, LiveChange, Prompt, QueuedPrompt, Readiness, Runtime, Sent, ToolMatch};
use crate::stream::Emitter;
use crate::transcript::LiveTail;
use serde_json::{json, Map, Value};
use std::collections::{HashMap, VecDeque};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError, Sender};
use std::sync::{Arc, Condvar, Mutex, OnceLock, Weak};
use std::thread;
use std::time::{Duration, Instant};

const INIT_LIMIT: Duration = Duration::from_secs(30);
const THREAD_LIMIT: Duration = Duration::from_secs(120);
const CALL_LIMIT: Duration = Duration::from_secs(30);
/// How often the rollout is read without a wake-up.
const TICK: Duration = Duration::from_millis(250);
/// The rollout is read again at these points after a turn's end, until the file shows it.
const SETTLE_TICKS: [u64; 4] = [0, 300, 700, 1000];
/// What a queued prompt dropped by the stop button says under its bubble.
const STOPPED_UNSENT: &str = "멈춰서 보내지 않았어요";
/// The thread is open somewhere else (the Codex app, a terminal running `codex resume`): Codex lets one writer at a
/// time.
const ACTIVE_WRITER: &str = "이 대화를 다른 곳(Codex 앱이나 다른 터미널)에서 열고 있어요. 그쪽을 닫고 다시 시도해 주세요";
/// How often a running command's output is shown, and how much of its end.
const OUTPUT_EVERY: Duration = Duration::from_millis(300);
const OUTPUT_MAX: usize = 8 * 1024;

/// The last `max` bytes of `s`, cut at a character boundary.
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

pub struct CodexCtx {
    pub home: PathBuf,
    /// the folder it works in (a same-folder worker's is its folder's)
    pub cwd: String,
    pub files: Files,
    /// the argv that starts `codex` (`cli::command`)
    pub exe: Vec<String>,
    /// what the stream's new epoch says
    pub reason: ResetReason,
    /// the `maestro` CLI's environment (`agent::maestro_env`)
    pub env: Vec<(String, String)>,
    /// the thread's developer instructions (`agent::system_brief`)
    pub brief: String,
    pub ask: Ask,
    /// the user's queued prompts changed: what waits now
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
    /// attached images, as absolute paths: sent as `localImage` inputs, so Codex sees the picture itself
    images: Vec<String>,
}

impl Queued {
    /// The turn's input: the text, then each image.
    fn input(&self) -> Value {
        let mut v = vec![json!({ "type": "text", "text": self.text })];
        v.extend(self.images.iter().map(|p| json!({ "type": "localImage", "path": p })));
        Value::Array(v)
    }
}

impl Queued {
    fn shown(&self) -> QueuedPrompt {
        // Codex steers any running turn (`turn/steer`)
        QueuedPrompt { n: self.n, text: self.raw.clone(), files: self.files.clone(), steer: true }
    }
}

#[derive(Default)]
struct SendState {
    queue: VecDeque<Queued>,
    inflight: Option<u64>,
}

pub struct CodexRuntime {
    ctx: CodexCtx,
    me: Weak<CodexRuntime>,
    client: OnceLock<Arc<Client>>,
    phase: Mutex<Phase>,
    phase_cv: Condvar,
    killed: AtomicBool,
    was_ready: AtomicBool,
    exit_done: AtomicBool,
    thread: Mutex<Option<String>>,
    /// the model a turn runs when the agent names none: the account's default (`model/list`)
    default_model: Mutex<Option<String>>,
    /// the turn the app-server runs now
    turn: Mutex<Option<String>>,
    /// `turn/completed` turns (their `turn`) not taken yet by the sender
    done: Mutex<HashMap<String, Value>>,
    done_cv: Condvar,
    /// the last non-retried `error` notification per turn
    errors: Mutex<HashMap<String, String>>,
    emitter: Arc<Emitter>,
    tail: Arc<Mutex<Option<LiveTail>>>,
    wake: Mutex<Option<Sender<()>>>,
    live: Arc<Mutex<LiveText>>,
    /// itemId → (tool name, input), from `item/started`, for the approval cards
    items: Mutex<HashMap<String, (String, Value)>>,
    /// a running command's output so far (`item/commandExecution/outputDelta`), and when it was last shown
    outputs: Mutex<HashMap<String, (String, Instant)>>,
    send: Mutex<SendState>,
    send_cv: Condvar,
    n: AtomicU64,
    /// open approval requests: withdrawn on cancel
    perms: Mutex<Vec<Arc<AtomicBool>>>,
    cancelling: AtomicBool,
    stop_upto: AtomicU64,
    on_exit: Box<dyn Fn() + Send + Sync>,
}

impl CodexRuntime {
    pub fn new(ctx: CodexCtx, emitter: Arc<Emitter>, on_exit: Box<dyn Fn() + Send + Sync>) -> Arc<CodexRuntime> {
        let push_to = emitter.clone();
        Arc::new_cyclic(|me| CodexRuntime {
            ctx,
            me: me.clone(),
            client: OnceLock::new(),
            phase: Mutex::new(Phase::Booting),
            phase_cv: Condvar::new(),
            killed: AtomicBool::new(false),
            was_ready: AtomicBool::new(false),
            exit_done: AtomicBool::new(false),
            thread: Mutex::new(None),
            default_model: Mutex::new(None),
            turn: Mutex::new(None),
            done: Mutex::default(),
            done_cv: Condvar::new(),
            errors: Mutex::default(),
            emitter,
            tail: Arc::default(),
            wake: Mutex::new(None),
            live: Arc::new(Mutex::new(LiveText::new(Box::new(move |ev| {
                push_to.push(ev);
            })))),
            items: Mutex::default(),
            outputs: Mutex::default(),
            send: Mutex::default(),
            send_cv: Condvar::new(),
            n: AtomicU64::new(0),
            perms: Mutex::default(),
            cancelling: AtomicBool::new(false),
            stop_upto: AtomicU64::new(0),
            on_exit,
        })
    }

    /// Starts the app-server on its own thread; `ready()` waits for it.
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
        self.done_cv.notify_all();
    }

    fn phase(&self) -> Phase {
        self.phase.lock().unwrap().clone()
    }

    fn client(&self) -> Option<Arc<Client>> {
        self.client.get().cloned()
    }

    fn thread_id(&self) -> Option<String> {
        self.thread.lock().unwrap().clone()
    }

    fn wake(&self) {
        if let Some(w) = &*self.wake.lock().unwrap() {
            let _ = w.send(());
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

    fn update_meta(&self, f: impl FnOnce(&mut crate::agent::AgentMeta)) {
        let _ = self.ctx.files.update_meta(|m| {
            f(m);
            Ok(())
        });
    }

    /// The `config` overrides a thread opens with: the `maestro` CLI's environment for the commands Codex runs.
    fn thread_config(&self) -> Value {
        let mut c = Map::new();
        for (k, v) in &self.ctx.env {
            c.insert(format!("shell_environment_policy.set.{k}"), json!(v));
        }
        Value::Object(c)
    }

    /// initialize → model/list (the default model) → thread/resume or thread/start → the rollout's tail. Err(None):
    /// stopped meanwhile.
    fn boot(self: &Arc<Self>) -> Result<(), Option<String>> {
        let ctx = &self.ctx;
        let meta = ctx.files.read_meta().unwrap_or_default();
        let mut cmd = std::process::Command::new(&ctx.exe[0]);
        cmd.args(&ctx.exe[1..]).arg("app-server").current_dir(&ctx.cwd);
        for (k, v) in &ctx.env {
            cmd.env(k, v);
        }
        let (w1, w2) = (self.me.clone(), self.me.clone());
        let client = Client::spawn(
            cmd,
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
        .map_err(|e| Some(format!("Codex를 실행하지 못했어요: {e}")))?;
        let _ = self.client.set(client.clone());
        let stopped = || self.killed.load(Ordering::SeqCst);
        if stopped() {
            client.kill();
            return Err(None);
        }
        let err = |e: crate::acp::RpcError| if stopped() { None } else { Some(start_error(&e.message, &client.stderr_tail())) };
        client.request("initialize", codex::initialize_params(), Some(INIT_LIMIT)).map_err(err)?;
        let _ = client.notify("initialized", json!({}));
        // an agent that names no model runs the account's default (the user's config may name one the account can't use)
        if let Ok(r) = client.request("model/list", json!({ "limit": 50, "includeHidden": false }), Some(CALL_LIMIT)) {
            *self.default_model.lock().unwrap() = codex::parse_models(&r).into_iter().find(|m| m.2).map(|m| m.0);
        }
        let model = meta.model.clone().filter(|m| !m.is_empty()).or_else(|| self.default_model.lock().unwrap().clone());
        let (approval, sandbox, reviewer) = codex::policy(&meta.permission_mode);
        let mut params = json!({
            "cwd": ctx.cwd,
            "approvalPolicy": approval,
            "sandbox": sandbox,
            "approvalsReviewer": reviewer,
            "developerInstructions": ctx.brief,
            "config": self.thread_config(),
        });
        if let Some(m) = &model {
            params["model"] = json!(m);
        }
        let saved = meta.cli_session_id.clone();
        let resumed = match &saved {
            Some(id) => {
                let mut p = params.clone();
                p["threadId"] = json!(id);
                match client.request("thread/resume", p, Some(THREAD_LIMIT)) {
                    Ok(r) => Some(r),
                    // a thread whose rollout is gone (never saved, or deleted): a new one
                    Err(e) if e.message.to_lowercase().contains("no rollout") || e.message.to_lowercase().contains("not found") => None,
                    Err(e) => return Err(err(e)),
                }
            }
            None => None,
        };
        let resp = match resumed {
            Some(r) => r,
            None => client.request("thread/start", params, Some(THREAD_LIMIT)).map_err(err)?,
        };
        let th = &resp["thread"];
        let tid = th["id"].as_str().filter(|s| !s.is_empty()).ok_or(Some("Codex가 대화 id를 주지 않았어요".to_string()))?.to_string();
        *self.thread.lock().unwrap() = Some(tid.clone());
        let path = th["path"].as_str().filter(|s| !s.is_empty()).map(PathBuf::from);
        let new = saved.as_deref() != Some(tid.as_str());
        self.update_meta(|m| {
            m.cli_session_id = Some(tid.clone());
            if let Some(p) = &path {
                m.cli_transcript = Some(crate::agent::CliTranscript { session_id: tid.clone(), path: p.to_string_lossy().into() });
            }
        });
        if stopped() {
            return Err(None);
        }

        // the rollout: what it holds is the new epoch's record, then each new line live
        let meta = ctx.files.read_meta().unwrap_or(meta);
        let pa: &'static dyn runtime::PtyAgent = &codex::CODEX;
        let file = runtime::transcript_path(pa, &meta, &ctx.home, &ctx.cwd, &tid);
        let reason = if new && saved.is_some() { ResetReason::Restart } else { ctx.reason };
        let mut tail = LiveTail::start_seeded(pa, &ctx.home, &ctx.cwd, ctx.files.meta.clone(), Some(tid), file, self.emitter.clone(), reason);
        tail.set_hook(Box::new(AcpHook::new(self.live.clone())));
        *self.tail.lock().unwrap() = Some(tail);
        let (tx, rx) = mpsc::channel::<()>();
        *self.wake.lock().unwrap() = Some(tx);
        let weak = self.me.clone();
        thread::spawn(move || loop {
            let r = rx.recv_timeout(TICK);
            let Some(rt) = weak.upgrade() else { break };
            if let Some(t) = rt.tail.lock().unwrap().as_mut() {
                t.tick();
            }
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

    // ---------- from the app-server (reader thread: never waits on a response) ----------

    fn incoming(&self, c: &Arc<Client>, inc: Incoming) {
        match inc {
            Incoming::Notification { method, params } => self.notification(&method, &params),
            Incoming::Request { id, method, params } => match method.as_str() {
                "item/commandExecution/requestApproval" | "item/fileChange/requestApproval" | "execCommandApproval" | "applyPatchApproval" => self.approval(c, id, method, params),
                // nothing Maestro can show yet: refused, so the turn goes on
                "item/permissions/requestApproval" => c.respond(&id, json!({ "permissions": {} })),
                "item/tool/requestUserInput" => c.respond(&id, json!({ "answers": {} })),
                "mcpServer/elicitation/request" => c.respond(&id, json!({ "action": "decline" })),
                _ => c.respond_error(&id, -32601, "unsupported"),
            },
        }
    }

    fn notification(&self, method: &str, p: &Value) {
        let mine = p["threadId"].as_str().is_none() || p["threadId"].as_str() == self.thread_id().as_deref();
        if !mine {
            return;
        }
        match method {
            "item/agentMessage/delta" => self.live.lock().unwrap().chunk(DeltaChannel::Text, p["itemId"].as_str(), p["delta"].as_str().unwrap_or("")),
            "item/reasoning/summaryTextDelta" => self.live.lock().unwrap().chunk(DeltaChannel::Thinking, p["itemId"].as_str(), p["delta"].as_str().unwrap_or("")),
            "item/started" => {
                let item = &p["item"];
                if let Some(id) = item["id"].as_str() {
                    let (name, input) = match item["type"].as_str() {
                        Some("commandExecution") => ("Bash".to_string(), json!({ "command": item["command"], "cwd": item["cwd"] })),
                        Some("fileChange") => ("Edit".to_string(), json!({ "changes": item["changes"] })),
                        Some(t) => (t.to_string(), item.clone()),
                        None => ("?".to_string(), item.clone()),
                    };
                    self.items.lock().unwrap().insert(id.into(), (name, input));
                    // the rollout records a command only once it ended: shown now, as the card it becomes
                    if item["type"] == "commandExecution" {
                        if let Some(t) = self.tail.lock().unwrap().as_mut() {
                            t.tick();
                            t.live_tool(id, "Bash", json!({ "command": codex::live_command(item) }));
                        }
                    }
                }
                if item["type"] != "agentMessage" && item["type"] != "reasoning" && item["type"] != "userMessage" {
                    self.live.lock().unwrap().boundary();
                }
                self.wake();
            }
            "item/commandExecution/outputDelta" => {
                let Some(id) = p["itemId"].as_str() else { return };
                let shown = {
                    let mut o = self.outputs.lock().unwrap();
                    let e = o.entry(id.into()).or_insert_with(|| (String::new(), Instant::now() - OUTPUT_EVERY));
                    e.0.push_str(p["delta"].as_str().unwrap_or(""));
                    // at most a few times a second: a chatty command doesn't flood the chat
                    (e.1.elapsed() >= OUTPUT_EVERY).then(|| {
                        e.1 = Instant::now();
                        tail_of(&e.0, OUTPUT_MAX)
                    })
                };
                if let Some(out) = shown {
                    if let Some(t) = self.tail.lock().unwrap().as_mut() {
                        t.live_tool_output(id, out);
                    }
                }
            }
            "item/completed" => {
                if let Some(id) = p["item"]["id"].as_str() {
                    self.outputs.lock().unwrap().remove(id);
                }
                self.wake()
            }
            "turn/started" => *self.turn.lock().unwrap() = p["turn"]["id"].as_str().map(String::from),
            "turn/completed" => {
                if let Some(id) = p["turn"]["id"].as_str() {
                    let mut t = self.turn.lock().unwrap();
                    if t.as_deref() == Some(id) {
                        *t = None;
                    }
                    drop(t);
                    self.done.lock().unwrap().insert(id.into(), p["turn"].clone());
                    self.done_cv.notify_all();
                }
                self.wake();
            }
            "error" => {
                if p["willRetry"] != true {
                    if let (Some(turn), Some(msg)) = (p["turnId"].as_str(), p["error"]["message"].as_str()) {
                        self.errors.lock().unwrap().insert(turn.into(), msg.into());
                    }
                }
            }
            _ => {}
        }
    }

    /// An approval request → an approval card, answered on its own thread. Whatever happens there, an answer goes
    /// back; silence never allows.
    fn approval(&self, c: &Arc<Client>, id: Value, method: String, params: Value) {
        let Some(me) = self.me.upgrade() else { return c.respond(&id, json!({ "decision": "decline" })) };
        let withdrawn = Arc::new(AtomicBool::new(false));
        self.perms.lock().unwrap().push(withdrawn.clone());
        let client = c.clone();
        thread::spawn(move || {
            let item = params["itemId"].as_str().map(String::from);
            let known = item.as_ref().and_then(|i| me.items.lock().unwrap().get(i).cloned());
            let (tool_name, mut tool_input) = match method.as_str() {
                "item/fileChange/requestApproval" | "applyPatchApproval" => ("Edit".to_string(), known.map(|k| k.1).unwrap_or_else(|| json!({}))),
                // the command as the model wrote it, not the shell line around it
                _ => {
                    let actions: Vec<&str> = params["commandActions"].as_array().into_iter().flatten().filter_map(|a| a["command"].as_str()).collect();
                    let command = if actions.is_empty() { params["command"].clone() } else { json!(actions.join(" && ")) };
                    ("Bash".to_string(), json!({ "command": command, "cwd": params["cwd"] }))
                }
            };
            if let Some(r) = params["reason"].as_str().filter(|r| !r.is_empty()) {
                tool_input["reason"] = json!(r);
            }
            let req = ApprovalReq { tool_name, tool_input, can_always: true, turn_id: params["turnId"].as_str().map(String::from), tool_call_id: item, cli_answer: false, wait_max: None };
            let still = || client.alive() && !withdrawn.load(Ordering::SeqCst) && !me.cancelling.load(Ordering::SeqCst);
            let choice = (me.ctx.ask)(req, &still);
            let cancelled = withdrawn.load(Ordering::SeqCst) || me.cancelling.load(Ordering::SeqCst);
            client.respond(&id, json!({ "decision": decision(choice, cancelled) }));
            me.perms.lock().unwrap().retain(|w| !Arc::ptr_eq(w, &withdrawn));
        });
    }

    // ---------- prompts ----------

    /// One turn at a time, in order; each waits for the previous turn's end.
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
            let result = self.run_turn(&q);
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

    /// The turn's parameters from the agent's settings now: a model, reasoning level or mode changed while it ran
    /// (`apply_live`) goes with the next turn.
    fn turn_params(&self, thread: &str, input: Value) -> Value {
        let meta = self.ctx.files.read_meta().unwrap_or_default();
        let (approval, sandbox, reviewer) = codex::policy(&meta.permission_mode);
        let mut p = json!({
            "threadId": thread,
            "input": input,
            "approvalPolicy": approval,
            "approvalsReviewer": reviewer,
            "sandboxPolicy": codex::sandbox_policy(sandbox),
        });
        if let Some(m) = meta.model.filter(|m| !m.is_empty()).or_else(|| self.default_model.lock().unwrap().clone()) {
            p["model"] = json!(m);
        }
        if let Some(e) = meta.effort.filter(|e| !e.is_empty()) {
            p["effort"] = json!(e);
        }
        p
    }

    /// `turn/start`, then its `turn/completed`: Ok(the turn as it ended), Err(why it never ran).
    fn run_turn(&self, q: &Queued) -> Result<Value, String> {
        let (Some(c), Some(tid)) = (self.client(), self.thread_id()) else { return Err("세션이 없어요".into()) };
        let r = c.request("turn/start", self.turn_params(&tid, q.input()), Some(CALL_LIMIT)).map_err(|e| e.message)?;
        let turn = r["turn"]["id"].as_str().unwrap_or("").to_string();
        *self.turn.lock().unwrap() = Some(turn.clone()).filter(|t| !t.is_empty());
        self.wake();
        let mut done = self.done.lock().unwrap();
        loop {
            if let Some(t) = done.remove(&turn) {
                return Ok(t);
            }
            if !c.alive() || self.killed.load(Ordering::SeqCst) {
                return Err("에이전트 프로세스가 끝났어요".into());
            }
            done = self.done_cv.wait_timeout(done, Duration::from_millis(500)).unwrap().0;
        }
    }

    /// Told (`on_queue`) while `send` is held, every time (acp_runtime.rs `listed`).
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

    /// The turn is over: read the file until it shows the end, else end it here (and show the prompt, if the file
    /// never got it). Returns whether the file had the prompt, and whether the turn was cancelled.
    fn settle(&self, q: &Queued, result: Result<Value, String>) -> (bool, bool) {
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
        let turn_id = result.as_ref().ok().and_then(|t| t["id"].as_str()).map(String::from);
        let error = turn_id.as_ref().and_then(|t| self.errors.lock().unwrap().remove(t));
        let (outcome, notice) = turn_end(&result, error);
        let cancelled = self.cancelling.load(Ordering::SeqCst) || outcome == TurnOutcome::Cancelled;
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

    /// The app-server is gone: prompts still queued are shown as not delivered, worker notes among them kept.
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
        self.done_cv.notify_all();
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

    /// `q` into the running turn (`turn/steer`); no turn runs after all: back to the front of the queue.
    fn steer_now(&self, q: Queued) -> Result<(), String> {
        let back = |q: Queued| {
            let mut s = self.send.lock().unwrap();
            s.queue.push_front(q);
            (self.ctx.on_queue)(Self::listed(&s));
            drop(s);
            self.send_cv.notify_all();
        };
        let (Some(c), Some(tid), Some(turn)) = (self.client(), self.thread_id(), self.turn.lock().unwrap().clone()) else {
            back(q);
            return Ok(());
        };
        match c.request("turn/steer", json!({ "threadId": tid, "expectedTurnId": turn, "input": q.input() }), Some(CALL_LIMIT)) {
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

/// The answer to an approval request: an offered choice, else a decline; `cancel` only after a stop.
pub fn decision(choice: Option<Choice>, cancelled: bool) -> &'static str {
    match choice {
        Some(Choice::Allow) => "accept",
        Some(Choice::Always) => "acceptForSession",
        Some(Choice::Deny) | Some(Choice::Cli) => "decline",
        None if cancelled => "cancel",
        None => "decline",
    }
}

/// How a turn ended, from its `turn/completed` (`status`, `error`), the last error notification for it, or why it
/// never ran. A failure carries no notice: `close_turn` shows its message.
pub fn turn_end(result: &Result<Value, String>, error: Option<String>) -> (TurnOutcome, Option<(NoticeKind, String)>) {
    match result {
        Ok(t) => match t["status"].as_str().unwrap_or("completed") {
            "interrupted" => (TurnOutcome::Cancelled, Some((NoticeKind::Interrupted, "중단됨".to_string()))),
            "failed" => {
                let message = t["error"]["message"].as_str().map(String::from).or(error).unwrap_or_else(|| "Codex 오류".into());
                (TurnOutcome::Failed { error: "codex".into(), message }, None)
            }
            _ => (TurnOutcome::Done { stop_reason: "end_turn".into() }, None),
        },
        Err(e) if e.to_lowercase().contains("active writer") => (TurnOutcome::Failed { error: "codex".into(), message: ACTIVE_WRITER.into() }, None),
        Err(e) => (TurnOutcome::Failed { error: "codex".into(), message: e.clone() }, None),
    }
}

/// Why the app-server didn't come up, in the user's words: the CLI's own message, or its last stderr line.
fn start_error(message: &str, stderr: &str) -> String {
    let low = format!("{message} {stderr}").to_lowercase();
    if low.contains("not logged in") || low.contains("unauthorized") || low.contains("401") {
        return "Codex 로그인이 필요해요. 설정 → 에이전트에서 로그인해 주세요".into();
    }
    if low.contains("active writer") {
        return ACTIVE_WRITER.into();
    }
    if low.contains("unexpected argument 'app-server'") || low.contains("unrecognized subcommand") {
        return "이 Codex는 app-server를 몰라요. Codex를 업데이트해 주세요".into();
    }
    let last = stderr.lines().map(str::trim).filter(|l| !l.is_empty()).last();
    let m = if message.trim().is_empty() { last.unwrap_or("알 수 없는 오류") } else { message };
    format!("Codex를 시작하지 못했어요: {m}")
}

impl Runtime for CodexRuntime {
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

    /// Codex asks nothing about the folder here: its sandbox decides what it may touch.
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
        // images as images (`localImage`), the other attachments as paths after the text: Codex reads them itself
        let mut text = p.text.clone();
        let mut images = vec![];
        for f in &p.files {
            if codex::is_image(f) {
                images.push(codex::absolute(&self.ctx.cwd, f));
            } else {
                text.push_str(&format!(" @{f}"));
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

    /// `turn/interrupt` for the running turn; open approval requests are answered `cancel`. Once it ends, the
    /// user's queued prompts are dropped (`drop_queued`); worker notes stay.
    fn cancel(&self) -> Result<(), String> {
        let (Some(c), Some(tid), Some(turn)) = (self.client(), self.thread_id(), self.turn.lock().unwrap().clone()) else { return Ok(()) };
        self.cancelling.store(true, Ordering::SeqCst);
        self.stop_upto.store(self.n.load(Ordering::SeqCst), Ordering::SeqCst);
        for f in self.perms.lock().unwrap().iter() {
            f.store(true, Ordering::SeqCst);
        }
        c.request("turn/interrupt", json!({ "threadId": tid, "turnId": turn }), Some(CALL_LIMIT)).map(|_| ()).map_err(|e| e.message)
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

    /// The mode, model and reasoning level are read from the agent's settings at every turn: a change goes with the
    /// next one.
    fn apply_live(&self, _change: &LiveChange) -> Result<(), String> {
        if !matches!(self.phase(), Phase::Ready) {
            return Err("에이전트가 아직 준비 중이에요".into());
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
    fn answers_approvals_and_reads_turn_ends() {
        assert_eq!(decision(Some(Choice::Allow), false), "accept");
        assert_eq!(decision(Some(Choice::Always), false), "acceptForSession");
        assert_eq!(decision(Some(Choice::Deny), false), "decline");
        assert_eq!(decision(None, false), "decline");
        assert_eq!(decision(None, true), "cancel");
        assert_eq!(turn_end(&Ok(json!({ "status": "completed" })), None).0, TurnOutcome::Done { stop_reason: "end_turn".into() });
        assert_eq!(turn_end(&Ok(json!({ "status": "interrupted" })), None).0, TurnOutcome::Cancelled);
        let failed = turn_end(&Ok(json!({ "status": "failed", "error": { "message": "model not supported" } })), None).0;
        assert_eq!(failed, TurnOutcome::Failed { error: "codex".into(), message: "model not supported".into() });
        assert!(matches!(turn_end(&Err("x".into()), None).0, TurnOutcome::Failed { .. }));
        assert!(start_error("", "Error: not logged in").contains("로그인"));
        assert!(start_error("boom", "").ends_with("boom"));
    }
}

/// Runs the installed Codex for real (a short turn on the account's default model, at low effort): `cargo test --bin
/// maestro codex_live -- --ignored --nocapture`. Its thread is deleted afterwards.
#[cfg(test)]
mod live {
    use super::*;
    use crate::agent::AgentMeta;
    use crate::events::Envelope;
    use crate::transcript::Tail;

    #[test]
    #[ignore]
    fn codex_live() {
        let def = catalog::get(codex::ID).unwrap();
        let exe = crate::cli::command(def).expect("codex executable");
        let work = std::env::temp_dir().join(format!("maestro-codex-live-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&work);
        std::fs::create_dir_all(&work).unwrap();
        let home = PathBuf::from(std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME")).unwrap());
        let files = Files { meta: work.join("agents").join("m.json") };
        files.write_meta(&AgentMeta { adapter_id: codex::ID.into(), permission_mode: std::env::var("MAESTRO_CODEX_MODE").unwrap_or("acceptEdits".into()), effort: Some("low".into()), ..Default::default() }).unwrap();
        let folder = work.join("repo");
        std::fs::create_dir_all(&folder).unwrap();
        let cwd = crate::worktree::norm(&folder);
        let got = Arc::new(Mutex::new(vec![]));
        let g = got.clone();
        let emitter = Emitter::with_record(&cwd, move |e: &Envelope| g.lock().unwrap().push(e.clone()), |_| {});
        let asked = Arc::new(Mutex::new(vec![]));
        let a = asked.clone();
        let ask: Ask = Arc::new(move |req: ApprovalReq, _: &dyn Fn() -> bool| {
            a.lock().unwrap().push(req.tool_input.clone());
            Some(Choice::Allow)
        });
        let env = vec![("MAESTRO_URL".to_string(), "127.0.0.1:1".to_string()), ("MAESTRO_AGENT".to_string(), "live-key".to_string())];
        let ctx = CodexCtx { home: home.clone(), cwd: cwd.clone(), files: files.clone(), exe, reason: ResetReason::Restart, env, brief: "Answer in one short sentence.".into(), ask, on_queue: Box::new(|_| {}) };
        let rt = CodexRuntime::new(ctx, emitter, Box::new(|| {}));
        rt.begin();
        assert_eq!(rt.ready(), Ok(Readiness::Ready), "stderr: {}", rt.client().map(|c| c.stderr_tail()).unwrap_or_default());
        let tid = files.read_meta().unwrap().cli_session_id.expect("thread id saved");
        println!("thread {tid}, model {:?}", rt.default_model.lock().unwrap());
        let p = Prompt { text: "Run this PowerShell command once: echo $env:MAESTRO_AGENT ; then create a file note.txt containing hello. Reply with what the echo printed.".into(), files: vec![], kept: vec![], steer: false };
        rt.prompt(&p).unwrap();
        let start = std::time::Instant::now();
        while !(rt.settled() && start.elapsed() > Duration::from_secs(2)) && start.elapsed() < Duration::from_secs(180) {
            thread::sleep(Duration::from_millis(300));
        }
        assert!(rt.settled(), "turn did not end");
        let hist = rt.history().unwrap().1;
        for e in &hist {
            println!("{}", serde_json::to_string(e).unwrap().chars().take(700).collect::<String>());
        }
        println!("asked: {:?}", asked.lock().unwrap());
        assert!(hist.iter().any(|e| matches!(e, RuntimeEvent::UserMessage { .. })), "the prompt is in the record");
        assert!(hist.iter().any(|e| matches!(e, RuntimeEvent::ToolFinished { output, .. } if output.contains("live-key"))), "the command saw MAESTRO_AGENT");
        assert!(hist.iter().any(|e| matches!(e, RuntimeEvent::AgentText { .. })));
        assert!(hist.iter().any(|e| matches!(e, RuntimeEvent::TurnEnded { outcome: TurnOutcome::Done { .. }, .. })));
        assert!(folder.join("note.txt").is_file(), "the file was written (acceptEdits, or default after the approval)");
        if std::env::var("MAESTRO_CODEX_MODE").as_deref() == Ok("default") {
            assert!(!asked.lock().unwrap().is_empty(), "read-only asked before writing");
        }
        // each command shown once, while it ran (`item/started`), and finished by the rollout
        let starts: Vec<&str> = hist.iter().filter_map(|e| if let RuntimeEvent::ToolStarted { tool_call_id, .. } = e { Some(tool_call_id.as_str()) } else { None }).collect();
        let mut unique = starts.clone();
        unique.sort();
        unique.dedup();
        assert_eq!(starts.len(), unique.len(), "a command shown twice: {starts:?}");
        let live_start = got.lock().unwrap().iter().position(|e| matches!(&e.event, RuntimeEvent::ToolStarted { name, .. } if name == "Bash"));
        let live_end = got.lock().unwrap().iter().position(|e| matches!(&e.event, RuntimeEvent::ToolFinished { .. }));
        assert!(matches!((live_start, live_end), (Some(s), Some(f)) if s < f), "the command showed before it finished");
        // an attached image goes as a picture (`localImage`), not a path in the text
        let png = folder.join("red.png");
        use base64::Engine;
        std::fs::write(&png, base64::engine::general_purpose::STANDARD.decode("iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAIAAAD8GO2jAAAAJ0lEQVR42u3NsQkAAAjAsP7/tF7hIASyp6lTCQQCgUAgEAgEgi/BAjLD/C5w/SM9AAAAAElFTkSuQmCC").unwrap()).unwrap();
        let p = Prompt { text: "What single colour fills the attached image? Answer with one English word, without running any command.".into(), files: vec![png.to_string_lossy().into()], kept: vec![], steer: false };
        rt.prompt(&p).unwrap();
        let start = std::time::Instant::now();
        thread::sleep(Duration::from_secs(2));
        while !(rt.settled() && start.elapsed() > Duration::from_secs(4)) && start.elapsed() < Duration::from_secs(180) {
            thread::sleep(Duration::from_millis(300));
        }
        let hist = rt.history().unwrap().1;
        let last = hist.iter().rev().find_map(|e| if let RuntimeEvent::AgentText { text, .. } = e { Some(text.clone()) } else { None }).unwrap_or_default();
        println!("image answer: {last}");
        assert!(last.to_lowercase().contains("red"), "it saw the picture: {last}");
        // the same record when nothing runs: the rollout read alone
        let file = runtime::transcript_path(&codex::CODEX, &files.read_meta().unwrap(), &home, &cwd, &tid);
        let cold = Tail::read_all(file.clone(), &codex::CODEX);
        assert!(cold.iter().any(|e| matches!(e, RuntimeEvent::AgentText { .. })), "rollout {}", file.display());
        if let Some(c) = rt.client() {
            let _ = c.request("thread/delete", json!({ "threadId": tid }), Some(CALL_LIMIT));
        }
        rt.kill();
        let _ = std::fs::remove_file(&file);
        let _ = std::fs::remove_dir_all(&work);
    }
}
