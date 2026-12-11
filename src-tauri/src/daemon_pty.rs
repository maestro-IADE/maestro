//! The daemon's processes for a client (the app): terminals (step 3, PTY) and the chat runtimes' processes (step 4,
//! piped stdin/stdout/stderr). Their recent output is kept by byte offset per stream, so a client that reconnects
//! gets what it missed (`replay`).
//!
//! - A terminal's output goes to every WebSocket client as `{"type": "pty.data", "id", "at", "b64"}` (`at`: the
//!   byte offset of its first byte), its end as `{"type": "pty.exit", "id", "code"}`. A piped process's as
//!   `{"type": "proc.data", "id", "stream", "at", "b64"}` (stream 0 stdout, 1 stderr) and `{"type": "proc.exit",
//!   "id", "code"}` (code null: killed by a signal), sent once both streams are read to the end.
//! - Owned by a key: the app makes one per run, in memory only, and gives it when it starts a process. Only that
//!   key writes to it, resizes, kills, replays or lists it, and only a WebSocket that gave it gets its output and
//!   keeps it alive (the token alone, readable from `~/.maestro`, isn't enough). While no WebSocket with the key is
//!   open for `LEASE`, its processes are killed (closing the app ends them, as before the daemon; step 6 drops the
//!   lease). The key is never logged, listed or sent in an event; it's compared in constant time.
//! - Shared with the app crate only to compile; only the daemon (the `maestro` CLI) runs it.

#![allow(dead_code)]

use crate::pipeproc::{self, Pipe, PipeReq};
use crate::ptyproc::{self, Proc, SpawnReq};
use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

/// Output kept per terminal for a client that missed some (the app keeps 1 MB of scrollback too).
pub const KEEP: usize = 1024 * 1024;
/// Output kept per runtime stream: a runtime's JSON lines are its whole state, so more is kept.
pub const PIPE_KEEP: usize = 8 * 1024 * 1024;
/// How long a client may be gone before its processes are killed.
pub const LEASE: Duration = Duration::from_secs(10);
/// How long an ended process is kept for a client that reconnects to learn it ended.
const KEEP_ENDED: Duration = Duration::from_secs(60);
/// The shortest owner key taken (the app's is 64 hex digits).
pub const KEY_MIN: usize = 32;

/// Constant-time comparison (keys and tokens).
pub fn same(a: &str, b: &str) -> bool {
    a.len() == b.len() && a.bytes().zip(b.bytes()).fold(0, |acc, (x, y)| acc | (x ^ y)) == 0
}

/// Why a request about a process was refused.
#[derive(Debug, PartialEq)]
pub enum Refused {
    /// no such process (the daemon restarted, or it ended long ago)
    Missing,
    /// not the key it was started with
    NotOwner,
    /// a key too short to be one
    BadKey,
}

impl std::fmt::Display for Refused {
    fn fmt(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        f.write_str(match self {
            Refused::Missing => "없는 프로세스예요",
            Refused::NotOwner => "이 프로세스를 띄운 앱이 아니에요",
            Refused::BadKey => "주인 키가 필요해요",
        })
    }
}

/// One output stream: the bytes kept and the offset of the first.
#[derive(Default)]
struct Out {
    start: u64,
    data: Vec<u8>,
}

/// How it ended: its exit code (None: no code, killed by a signal) and when.
#[derive(Default)]
struct Ended {
    at: Option<Instant>,
    code: Option<i64>,
}

/// What the daemon runs for a client: a terminal or a piped process.
enum Child {
    Pty(Arc<Proc>),
    Pipe(Arc<Pipe>),
}

impl Child {
    fn write(&self, data: &[u8]) -> Result<(), String> {
        match self {
            Child::Pty(p) => p.write(data),
            Child::Pipe(p) => p.write(data),
        }
    }

    fn kill(&self) {
        match self {
            Child::Pty(p) => p.kill(),
            Child::Pipe(p) => p.kill(),
        }
    }

    fn pid(&self) -> Option<u32> {
        match self {
            Child::Pty(p) => p.pid(),
            Child::Pipe(p) => p.pid(),
        }
    }
}

struct Term {
    /// the key of the app run it belongs to: changes when a reopened app takes over a terminal (`adopt`)
    owner: Arc<Mutex<String>>,
    /// what the app calls it (a worktree's path, `term:<id>`): how a reopened app finds its terminal again
    name: String,
    /// where it runs: a folder's terminals left running go when the folder does (`kill_left`)
    cwd: String,
    /// stays when its app is gone, for the app to take over (an agent's CLI, a terminal tab); setup terminals don't
    keep: bool,
    child: Child,
    outs: Vec<Arc<Mutex<Out>>>,
    ended: Arc<Mutex<Ended>>,
    /// since when its owner has had no WebSocket open
    orphan_since: Mutex<Option<Instant>>,
}

impl Term {
    fn running(&self) -> bool {
        self.ended.lock().unwrap().at.is_none()
    }

    fn owned_by(&self, key: &str) -> bool {
        same(&self.owner.lock().unwrap(), key)
    }

    fn is_pty(&self) -> bool {
        matches!(self.child, Child::Pty(_))
    }

    /// Running, kept for its app, and its app gone (no WebSocket of its key among `connected`).
    fn left(&self, connected: &[String]) -> bool {
        self.keep && self.running() && !connected.iter().any(|k| self.owned_by(k))
    }
}

/// Sends a process's message to the clients of its owner (the hub's `send_to`): (owner key, message).
pub type Broadcast = Arc<dyn Fn(&str, &Value) + Send + Sync>;

/// `send` with the owner as it is now (a reopened app may have taken the process over).
fn to_owner(send: &Broadcast, owner: &Mutex<String>, m: &Value) {
    let o = owner.lock().unwrap().clone();
    send(&o, m);
}

/// Keeps `batch` in `out` (at most `keep` bytes) and sends it on; under the lock, so offsets go out in order.
fn keep_and_send(out: &Mutex<Out>, keep: usize, batch: &[u8], send: impl FnOnce(u64)) {
    let mut o = out.lock().unwrap();
    let at = o.start + o.data.len() as u64;
    o.data.extend_from_slice(batch);
    if o.data.len() > keep {
        let cut = o.data.len() - keep;
        o.data.drain(..cut);
        o.start += cut as u64;
    }
    send(at);
}

fn mark_ended(ended: &Mutex<Ended>, code: Option<i64>) {
    let mut e = ended.lock().unwrap();
    e.at = Some(Instant::now());
    e.code = code;
}

#[derive(Default)]
pub struct Ptys {
    terms: Mutex<HashMap<String, Arc<Term>>>,
}

impl Ptys {
    fn check_key(key: &str) -> Result<(), String> {
        if key.len() < KEY_MIN {
            return Err(Refused::BadKey.to_string());
        }
        Ok(())
    }

    fn taken(&self, id: &str) -> Result<(), String> {
        if self.terms.lock().unwrap().contains_key(id) {
            return Err(format!("프로세스 {id}이(가) 이미 있어요"));
        }
        Ok(())
    }

    /// Starts `req` as terminal `id` (called `name` by the app) for `owner`, kept when its app is gone if `keep`: its
    /// pid.
    pub fn spawn(&self, id: &str, owner: &str, name: &str, keep: bool, req: &SpawnReq, send: Broadcast) -> Result<Option<u32>, String> {
        Ptys::check_key(owner)?;
        self.taken(id)?;
        let out: Arc<Mutex<Out>> = Arc::default();
        let ended: Arc<Mutex<Ended>> = Arc::default();
        let owner_cell = Arc::new(Mutex::new(owner.to_string()));
        let (o, s, key, w) = (out.clone(), send.clone(), id.to_string(), owner_cell.clone());
        let on_data = move |batch: Vec<u8>| keep_and_send(&o, KEEP, &batch, |at| to_owner(&s, &w, &json!({ "type": "pty.data", "id": key, "at": at, "b64": B64.encode(&batch) })));
        let (e, s, key, w) = (ended.clone(), send, id.to_string(), owner_cell.clone());
        let on_exit = move |code: u32| {
            mark_ended(&e, Some(code as i64));
            to_owner(&s, &w, &json!({ "type": "pty.exit", "id": key, "code": code }));
        };
        let proc = ptyproc::spawn(req, on_data, on_exit)?;
        let pid = proc.pid();
        self.terms.lock().unwrap().insert(id.into(), Arc::new(Term { owner: owner_cell, name: name.into(), cwd: req.cwd.clone(), keep, child: Child::Pty(proc), outs: vec![out], ended, orphan_since: Mutex::new(None) }));
        Ok(pid)
    }

    /// Starts `req` as piped process `id` (called `name`) for `owner` (a chat runtime), kept when its app is gone if
    /// `keep` (a runtime host, runtime_host.rs): its pid.
    pub fn spawn_pipe(&self, id: &str, owner: &str, name: &str, keep: bool, req: &PipeReq, send: Broadcast) -> Result<Option<u32>, String> {
        Ptys::check_key(owner)?;
        self.taken(id)?;
        let outs: Vec<Arc<Mutex<Out>>> = vec![Arc::default(), Arc::default()];
        let ended: Arc<Mutex<Ended>> = Arc::default();
        let owner_cell = Arc::new(Mutex::new(owner.to_string()));
        let (os, s, key, w) = (outs.clone(), send.clone(), id.to_string(), owner_cell.clone());
        let on_out: pipeproc::OnOut = Arc::new(move |stream: usize, batch: Vec<u8>| {
            keep_and_send(&os[stream], PIPE_KEEP, &batch, |at| to_owner(&s, &w, &json!({ "type": "proc.data", "id": key, "stream": stream, "at": at, "b64": B64.encode(&batch) })))
        });
        let (e, s, key, w) = (ended.clone(), send, id.to_string(), owner_cell.clone());
        let on_exit = move |code: Option<i32>| {
            mark_ended(&e, code.map(i64::from));
            to_owner(&s, &w, &json!({ "type": "proc.exit", "id": key, "code": code }));
        };
        let pipe = pipeproc::spawn(req, on_out, on_exit)?;
        let pid = pipe.pid();
        self.terms.lock().unwrap().insert(id.into(), Arc::new(Term { owner: owner_cell, name: name.into(), cwd: req.cwd.clone().unwrap_or_default(), keep, child: Child::Pipe(pipe), outs, ended, orphan_since: Mutex::new(None) }));
        Ok(pid)
    }

    /// Process `id`, for the holder of `key` only.
    fn get(&self, id: &str, key: &str) -> Result<Arc<Term>, Refused> {
        let t = self.terms.lock().unwrap().get(id).cloned().ok_or(Refused::Missing)?;
        if !t.owned_by(key) {
            return Err(Refused::NotOwner);
        }
        Ok(t)
    }

    /// A reopened app (its new key `key`) takes over its terminal (or, `pipe`, its runtime host) called `name`, left
    /// running by an app run that's gone (no WebSocket of its key among `connected`): (id, pid, the offset each of its
    /// streams is at). None: no such process, or another app that's still here has it. Only for the app (the daemon
    /// checks who asks).
    pub fn adopt(&self, name: &str, pipe: bool, key: &str, connected: &[String]) -> Result<Option<(String, Option<u32>, Vec<u64>)>, Refused> {
        if key.len() < KEY_MIN {
            return Err(Refused::BadKey);
        }
        let terms = self.terms.lock().unwrap();
        // only one left by an app run that's gone: not another app's that's still here, nor one of this very run
        // (a second start of a name in one run starts a new terminal, as without the daemon)
        let Some((id, t)) = terms.iter().find(|(_, t)| t.is_pty() != pipe && t.name == name && t.left(connected) && !t.owned_by(key)) else { return Ok(None) };
        // under each stream's lock: nothing sent to the old owner after the offset read, none to the new before it
        let outs: Vec<_> = t.outs.iter().map(|o| o.lock().unwrap()).collect();
        *t.owner.lock().unwrap() = key.to_string();
        let at = outs.iter().map(|o| o.start + o.data.len() as u64).collect();
        Ok(Some((id.clone(), t.child.pid(), at)))
    }

    /// The names of terminals (and runtime hosts) left running by app runs that are gone: a reopened app takes them
    /// over.
    pub fn left(&self, connected: &[String]) -> Vec<String> {
        let terms = self.terms.lock().unwrap();
        terms.values().filter(|t| t.left(connected)).map(|t| t.name.clone()).collect()
    }

    /// Ends the terminals left running by app runs that are gone, named `name` or running in `under` or below (a
    /// reopened app ending a terminal it hasn't taken over, a worktree discarded): how many.
    pub fn kill_left(&self, name: Option<&str>, under: Option<&str>, connected: &[String]) -> usize {
        let norm = |p: &str| {
            let p = p.replace('\\', "/");
            let p = p.trim_end_matches('/').to_string();
            if cfg!(windows) { p.to_lowercase() } else { p }
        };
        let (name, under) = (name.map(norm), under.map(norm));
        let doomed: Vec<Arc<Term>> = self
            .terms
            .lock()
            .unwrap()
            .values()
            .filter(|t| t.left(connected))
            .filter(|t| {
                let by_name = name.as_ref().is_some_and(|n| norm(&t.name) == *n);
                let cwd = norm(&t.cwd);
                let by_place = under.as_ref().is_some_and(|u| !u.is_empty() && (cwd == *u || cwd.starts_with(&format!("{u}/"))));
                by_name || by_place
            })
            .cloned()
            .collect();
        std::thread::scope(|s| {
            for t in &doomed {
                s.spawn(move || t.child.kill());
            }
        });
        doomed.len()
    }

    pub fn write(&self, id: &str, key: &str, data: &[u8]) -> Result<(), String> {
        self.get(id, key).map_err(|e| e.to_string())?.child.write(data)
    }

    pub fn resize(&self, id: &str, key: &str, cols: u16, rows: u16) -> Result<(), String> {
        match &self.get(id, key).map_err(|e| e.to_string())?.child {
            Child::Pty(p) => p.resize(cols, rows),
            Child::Pipe(_) => Err("터미널이 아니에요".into()),
        }
    }

    /// A piped process's stdin ends (EOF).
    pub fn close_input(&self, id: &str, key: &str) -> Result<(), String> {
        match &self.get(id, key).map_err(|e| e.to_string())?.child {
            Child::Pipe(p) => {
                p.close_input();
                Ok(())
            }
            Child::Pty(_) => Err("파이프 프로세스가 아니에요".into()),
        }
    }

    pub fn kill(&self, id: &str, key: &str) -> Result<(), Refused> {
        self.get(id, key)?.child.kill();
        Ok(())
    }

    /// No process of a piped process's tree is left; None: it can't be told.
    pub fn tree_gone(&self, id: &str, key: &str) -> Result<Option<bool>, Refused> {
        Ok(match &self.get(id, key)?.child {
            Child::Pipe(p) => p.tree_gone(),
            Child::Pty(_) => None,
        })
    }

    /// Kills every process of `owner` (the app quitting); with `keep_terminals`, its chat runtimes only (its
    /// terminals stay for the app to take over when it's back): how many.
    pub fn kill_owner(&self, owner: &str, keep_terminals: bool) -> usize {
        if owner.len() < KEY_MIN {
            return 0;
        }
        let mine: Vec<Arc<Term>> = self.terms.lock().unwrap().values().filter(|t| t.owned_by(owner) && t.running() && !(keep_terminals && t.keep)).cloned().collect();
        std::thread::scope(|s| {
            for t in &mine {
                s.spawn(move || t.child.kill());
            }
        });
        mine.len()
    }

    pub fn kill_all(&self) {
        let all: Vec<Arc<Term>> = self.terms.lock().unwrap().values().cloned().collect();
        std::thread::scope(|s| {
            for t in &all {
                s.spawn(move || t.child.kill());
            }
        });
    }

    /// What process `id` printed on `stream` from byte `from` on (or from the oldest byte kept, `at`), and its exit
    /// if it ended (`exit`: the code, or null with `ended` true). None: no such process (the daemon restarted, or
    /// it ended long ago), or no such stream.
    pub fn replay(&self, id: &str, key: &str, stream: usize, from: u64) -> Result<Value, Refused> {
        let t = self.get(id, key)?;
        let o = t.outs.get(stream).ok_or(Refused::Missing)?.lock().unwrap();
        let at = from.max(o.start);
        let skip = ((at - o.start) as usize).min(o.data.len());
        let e = t.ended.lock().unwrap();
        Ok(json!({ "at": at, "b64": B64.encode(&o.data[skip..]), "exit": e.code, "ended": e.at.is_some() }))
    }

    /// Processes still running.
    pub fn live(&self) -> usize {
        self.terms.lock().unwrap().values().filter(|t| t.running()).count()
    }

    /// The processes of `key`'s holder (no one else's, and no keys).
    pub fn list(&self, key: &str) -> Value {
        let terms = self.terms.lock().unwrap();
        Value::Array(
            terms
                .iter()
                .filter(|(_, t)| key.len() >= KEY_MIN && t.owned_by(key))
                .map(|(id, t)| {
                    let e = t.ended.lock().unwrap();
                    json!({ "id": id, "name": t.name, "kind": match t.child { Child::Pty(_) => "pty", Child::Pipe(_) => "pipe" }, "pid": t.child.pid(), "ended": e.at.is_some(), "exit": e.code })
                })
                .collect(),
        )
    }

    /// Once a second: kills the chat runtimes of owners gone for `lease` (no one can talk to them again: their
    /// state was the app's), forgets processes ended for `KEEP_ENDED`. Terminals stay: closing the app leaves them
    /// running for the app to take over when it's back (`adopt`).
    pub fn tend(&self, connected: &[String], lease: Duration) -> Vec<String> {
        let now = Instant::now();
        let mut killed = vec![];
        let mut terms = self.terms.lock().unwrap();
        terms.retain(|_, t| t.ended.lock().unwrap().at.is_none_or(|e| now - e < KEEP_ENDED));
        for (id, t) in terms.iter() {
            if !t.running() || t.keep {
                continue;
            }
            let mut since = t.orphan_since.lock().unwrap();
            if connected.iter().any(|k| t.owned_by(k)) {
                *since = None;
            } else if since.get_or_insert(now).elapsed() >= lease {
                *since = None;
                let t = t.clone();
                std::thread::spawn(move || t.child.kill());
                killed.push(id.clone());
            }
        }
        killed
    }
}
