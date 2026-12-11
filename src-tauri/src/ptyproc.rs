//! A process in a pseudo terminal, and nothing more: started, read in 16 ms batches, written to, resized, killed,
//! its exit noticed (issue #72, step 3).
//!
//! - Shared by the app (`LocalPty`, pty.rs) and the daemon (daemon_pty.rs), so a terminal behaves the same in both.
//!   std, serde and portable_pty only: the `maestro` CLI binary (the daemon) includes it with `#[path]`.
//! - What the output means (startup screens, pickers, the transcript tail) stays with `PtyRuntime` in the app.

#![allow(dead_code)]

use portable_pty::{native_pty_system, Child, CommandBuilder, MasterPty, PtySize};
use std::io::{Read, Write};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

/// Output is sent at most this often, in batches of at most `BATCH_MAX`.
pub const BATCH_WINDOW: Duration = Duration::from_millis(16);
pub const BATCH_MAX: usize = 64 * 1024;

/// ConPTY asks for the cursor position (`ESC[6n`) at startup and the TUI doesn't start until someone
/// answers. xterm does when the CLI view is open; with only the chat view open nobody would.
pub const CURSOR_QUERY: &[u8] = b"\x1b[6n";
const CURSOR_REPLY: &[u8] = b"\x1b[1;1R";

/// One change to the child's environment, applied in order.
#[derive(Clone, Debug, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum EnvOp {
    Set(String, String),
    Remove(String),
}

/// What to start. `base`: the whole environment to start from (the app's, when the daemon starts it); None: the
/// environment of the process starting it.
#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
pub struct SpawnReq {
    pub argv: Vec<String>,
    pub cwd: String,
    pub ops: Vec<EnvOp>,
    #[serde(default)]
    pub base: Option<Vec<(String, String)>>,
    pub cols: u16,
    pub rows: u16,
}

pub fn contains(hay: &[u8], needle: &[u8]) -> bool {
    hay.windows(needle.len()).any(|w| w == needle)
}

/// Kills `pid` and everything under it (Windows: the CLI's shells and MCP servers hang below it; a plain kill
/// would leave them running). Best effort: a process already gone is no error.
pub fn kill_tree(pid: u32) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let _ = std::process::Command::new("taskkill")
            .args(["/PID", &pid.to_string(), "/T", "/F"])
            .creation_flags(0x0800_0000) // CREATE_NO_WINDOW: the daemon has no console, so one would pop up
            .output();
    }
    #[cfg(not(windows))]
    {
        let _ = std::process::Command::new("pkill").args(["-KILL", "-P", &pid.to_string()]).output();
        let _ = std::process::Command::new("kill").args(["-KILL", &pid.to_string()]).output();
    }
}

/// A running PTY process.
pub struct Proc {
    writer: Arc<Mutex<Box<dyn Write + Send>>>,
    master: Mutex<Box<dyn MasterPty + Send>>,
    child: Arc<Mutex<Box<dyn Child + Send + Sync>>>,
}

impl Proc {
    pub fn write(&self, data: &[u8]) -> Result<(), String> {
        let mut w = self.writer.lock().unwrap();
        w.write_all(data).and_then(|_| w.flush()).map_err(|e| format!("에이전트에 전송 실패: {e}"))
    }

    pub fn resize(&self, cols: u16, rows: u16) -> Result<(), String> {
        self.master.lock().unwrap().resize(PtySize { rows, cols, pixel_width: 0, pixel_height: 0 }).map_err(|e| e.to_string())
    }

    /// Kills the whole process tree (cmd.exe → node → tools on Windows).
    pub fn kill(&self) {
        let mut child = self.child.lock().unwrap();
        #[cfg(windows)]
        if let Some(pid) = child.process_id() {
            kill_tree(pid);
        }
        let _ = child.kill();
    }

    pub fn pid(&self) -> Option<u32> {
        self.child.lock().unwrap().process_id()
    }
}

/// Starts `req`: `on_data` gets each batch (cursor queries answered first), `on_exit` the exit code once.
pub fn spawn(req: &SpawnReq, mut on_data: impl FnMut(Vec<u8>) + Send + 'static, on_exit: impl FnOnce(u32) + Send + 'static) -> Result<Arc<Proc>, String> {
    let argv0 = req.argv.first().ok_or("실행할 명령이 없어요")?;
    let pair = native_pty_system().openpty(PtySize { rows: req.rows, cols: req.cols, pixel_width: 0, pixel_height: 0 }).map_err(|e| e.to_string())?;
    let mut cmd = CommandBuilder::new(argv0);
    cmd.args(&req.argv[1..]);
    cmd.cwd(&req.cwd);
    if let Some(base) = &req.base {
        cmd.env_clear();
        for (k, v) in base {
            cmd.env(k, v);
        }
    }
    for op in &req.ops {
        match op {
            EnvOp::Set(k, v) => {
                cmd.env(k, v);
            }
            EnvOp::Remove(k) => {
                cmd.env_remove(k);
            }
        }
    }
    let child = pair.slave.spawn_command(cmd).map_err(|e| format!("에이전트 실행 실패: {e}"))?;
    drop(pair.slave);
    let mut reader = pair.master.try_clone_reader().map_err(|e| e.to_string())?;
    let writer = Arc::new(Mutex::new(pair.master.take_writer().map_err(|e| e.to_string())?));
    let child = Arc::new(Mutex::new(child));

    // Blocking PTY reads on their own thread; a batcher turns them into one batch per 16 ms.
    let (tx, rx) = mpsc::channel::<Vec<u8>>();
    thread::spawn(move || {
        let mut buf = [0u8; 8192];
        while let Ok(n) = reader.read(&mut buf) {
            if n == 0 || tx.send(buf[..n].to_vec()).is_err() {
                break;
            }
        }
    });
    let w = writer.clone();
    thread::spawn(move || {
        while let Ok(mut batch) = rx.recv() {
            let deadline = Instant::now() + BATCH_WINDOW;
            while batch.len() < BATCH_MAX {
                match rx.recv_timeout(deadline.saturating_duration_since(Instant::now())) {
                    Ok(c) => batch.extend(c),
                    Err(RecvTimeoutError::Timeout) | Err(RecvTimeoutError::Disconnected) => break,
                }
            }
            // the CLI view's xterm answers too; it drops its own reply (XTerm.tsx) so the TUI gets one
            if contains(&batch, CURSOR_QUERY) {
                let mut w = w.lock().unwrap();
                let _ = w.write_all(CURSOR_REPLY).and_then(|_| w.flush());
            }
            on_data(batch);
        }
    });

    // ConPTY may keep the read pipe open after the child exits, so poll the child instead of waiting for EOF.
    let ch = child.clone();
    thread::spawn(move || loop {
        thread::sleep(Duration::from_millis(500));
        let status = ch.lock().unwrap().try_wait();
        match status {
            Ok(None) => continue,
            Ok(Some(st)) => {
                on_exit(st.exit_code());
                break;
            }
            Err(_) => break,
        }
    });

    Ok(Arc::new(Proc { writer, master: Mutex::new(pair.master), child }))
}
