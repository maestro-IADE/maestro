//! The daemon's terminals (issue #72, step 3): PTY processes it owns for a client (the app), their recent output
//! kept by byte offset so a client that reconnects gets what it missed (`replay`).
//!
//! - Each output batch goes to every WebSocket client as `{"type": "pty.data", "id", "at", "b64"}` (`at`: the byte
//!   offset of its first byte); the end as `{"type": "pty.exit", "id", "code"}`.
//! - Owned by a client id: while that client has no WebSocket open for `LEASE`, its terminals are killed (step 3
//!   keeps today's "closing the app ends them"; step 6 drops the lease).
//! - Shared with the app crate only to compile; only the daemon (the `maestro` CLI) runs it.

#![allow(dead_code)]

use crate::ptyproc::{self, Proc, SpawnReq};
use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

/// Output kept per terminal for a client that missed some (the app keeps 1 MB of scrollback too).
pub const KEEP: usize = 1024 * 1024;
/// How long a client may be gone before its terminals are killed.
pub const LEASE: Duration = Duration::from_secs(10);
/// How long an ended terminal is kept for a client that reconnects to learn it ended.
const KEEP_ENDED: Duration = Duration::from_secs(60);

struct Out {
    /// byte offset of `data[0]`
    start: u64,
    data: Vec<u8>,
    exit: Option<u32>,
    ended_at: Option<Instant>,
}

struct Term {
    owner: String,
    proc: Arc<Proc>,
    out: Arc<Mutex<Out>>,
    /// since when its owner has had no WebSocket open
    orphan_since: Mutex<Option<Instant>>,
}

/// Sends a message to every client (the hub's broadcast).
pub type Broadcast = Arc<dyn Fn(&Value) + Send + Sync>;

#[derive(Default)]
pub struct Ptys {
    terms: Mutex<HashMap<String, Arc<Term>>>,
}

impl Ptys {
    /// Starts `req` as terminal `id` for `owner`: its pid.
    pub fn spawn(&self, id: &str, owner: &str, req: &SpawnReq, send: Broadcast) -> Result<Option<u32>, String> {
        if self.terms.lock().unwrap().contains_key(id) {
            return Err(format!("터미널 {id}이(가) 이미 있어요"));
        }
        let out = Arc::new(Mutex::new(Out { start: 0, data: vec![], exit: None, ended_at: None }));
        let (o, s, key) = (out.clone(), send.clone(), id.to_string());
        let on_data = move |batch: Vec<u8>| {
            // under the lock: offsets go out in the order they're kept
            let mut o = o.lock().unwrap();
            let at = o.start + o.data.len() as u64;
            o.data.extend_from_slice(&batch);
            if o.data.len() > KEEP {
                let cut = o.data.len() - KEEP;
                o.data.drain(..cut);
                o.start += cut as u64;
            }
            s(&json!({ "type": "pty.data", "id": key, "at": at, "b64": B64.encode(&batch) }));
        };
        let (o, s, key) = (out.clone(), send, id.to_string());
        let on_exit = move |code: u32| {
            {
                let mut o = o.lock().unwrap();
                o.exit = Some(code);
                o.ended_at = Some(Instant::now());
            }
            s(&json!({ "type": "pty.exit", "id": key, "code": code }));
        };
        let proc = ptyproc::spawn(req, on_data, on_exit)?;
        let pid = proc.pid();
        self.terms.lock().unwrap().insert(id.into(), Arc::new(Term { owner: owner.into(), proc, out, orphan_since: Mutex::new(None) }));
        Ok(pid)
    }

    fn get(&self, id: &str) -> Result<Arc<Term>, String> {
        self.terms.lock().unwrap().get(id).cloned().ok_or(format!("터미널 {id}이(가) 없어요"))
    }

    pub fn write(&self, id: &str, data: &[u8]) -> Result<(), String> {
        self.get(id)?.proc.write(data)
    }

    pub fn resize(&self, id: &str, cols: u16, rows: u16) -> Result<(), String> {
        self.get(id)?.proc.resize(cols, rows)
    }

    pub fn kill(&self, id: &str) -> Result<(), String> {
        self.get(id)?.proc.kill();
        Ok(())
    }

    /// Kills every terminal of `owner` (the app quitting): how many.
    pub fn kill_owner(&self, owner: &str) -> usize {
        let mine: Vec<Arc<Term>> = self.terms.lock().unwrap().values().filter(|t| t.owner == owner && t.out.lock().unwrap().exit.is_none()).cloned().collect();
        std::thread::scope(|s| {
            for t in &mine {
                s.spawn(move || t.proc.kill());
            }
        });
        mine.len()
    }

    pub fn kill_all(&self) {
        let all: Vec<Arc<Term>> = self.terms.lock().unwrap().values().cloned().collect();
        std::thread::scope(|s| {
            for t in &all {
                s.spawn(move || t.proc.kill());
            }
        });
    }

    /// What terminal `id` printed from byte `from` on (or from the oldest byte kept, `at`), and its exit code if it
    /// ended. None: no such terminal (the daemon restarted, or it ended long ago).
    pub fn replay(&self, id: &str, from: u64) -> Option<Value> {
        let t = self.terms.lock().unwrap().get(id).cloned()?;
        let o = t.out.lock().unwrap();
        let at = from.max(o.start);
        let skip = ((at - o.start) as usize).min(o.data.len());
        Some(json!({ "at": at, "b64": B64.encode(&o.data[skip..]), "exit": o.exit }))
    }

    /// Terminals still running.
    pub fn live(&self) -> usize {
        self.terms.lock().unwrap().values().filter(|t| t.out.lock().unwrap().exit.is_none()).count()
    }

    pub fn list(&self) -> Value {
        let terms = self.terms.lock().unwrap();
        Value::Array(terms.iter().map(|(id, t)| json!({ "id": id, "owner": t.owner, "pid": t.proc.pid(), "exit": t.out.lock().unwrap().exit })).collect())
    }

    /// Once a second: kills the terminals of owners gone for `lease`, forgets those ended for `KEEP_ENDED`.
    pub fn tend(&self, connected: &HashSet<String>, lease: Duration) -> Vec<String> {
        let now = Instant::now();
        let mut killed = vec![];
        let mut terms = self.terms.lock().unwrap();
        terms.retain(|_, t| t.out.lock().unwrap().ended_at.is_none_or(|e| now - e < KEEP_ENDED));
        for (id, t) in terms.iter() {
            if t.out.lock().unwrap().exit.is_some() {
                continue;
            }
            let mut since = t.orphan_since.lock().unwrap();
            if connected.contains(&t.owner) {
                *since = None;
            } else if since.get_or_insert(now).elapsed() >= lease {
                *since = None;
                let p = t.proc.clone();
                std::thread::spawn(move || p.kill());
                killed.push(id.clone());
            }
        }
        killed
    }
}
