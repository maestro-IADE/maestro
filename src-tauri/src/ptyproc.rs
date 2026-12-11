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
    run_quiet(&format!("taskkill /PID {pid} /T /F"), Duration::from_secs(10));
    #[cfg(not(windows))]
    {
        let _ = std::process::Command::new("pkill").args(["-KILL", "-P", &pid.to_string()]).output();
        let _ = std::process::Command::new("kill").args(["-KILL", &pid.to_string()]).output();
    }
}

/// Runs `cmdline` with no window and no handle inherited, and waits for it (up to `limit`). std's `Command` starts a
/// child with every inheritable handle, and in the daemon one may be a socket it is just accepting (std makes an
/// accepted socket non-inheritable right after `accept`, not atomically): killing that child would reset a client's
/// connection. Agents in a PTY inherit nothing either (ConPTY's `CreateProcessW` passes no handles).
#[cfg(windows)]
pub fn run_quiet(cmdline: &str, limit: Duration) -> Option<u32> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Foundation::{CloseHandle, WAIT_OBJECT_0};
    use windows_sys::Win32::System::Threading::{CreateProcessW, GetExitCodeProcess, WaitForSingleObject, CREATE_NO_WINDOW, PROCESS_INFORMATION, STARTUPINFOW};
    let mut line: Vec<u16> = std::ffi::OsStr::new(cmdline).encode_wide().chain([0]).collect();
    // SAFETY: zeroed plain C structs filled by CreateProcessW; `line` outlives the call; both handles closed here
    unsafe {
        let mut si: STARTUPINFOW = std::mem::zeroed();
        si.cb = std::mem::size_of::<STARTUPINFOW>() as u32;
        let mut pi: PROCESS_INFORMATION = std::mem::zeroed();
        if CreateProcessW(std::ptr::null(), line.as_mut_ptr(), std::ptr::null(), std::ptr::null(), 0, CREATE_NO_WINDOW, std::ptr::null(), std::ptr::null(), &si, &mut pi) == 0 {
            return None;
        }
        CloseHandle(pi.hThread);
        let done = WaitForSingleObject(pi.hProcess, limit.as_millis().min(u32::MAX as u128) as u32) == WAIT_OBJECT_0;
        let mut code = 0u32;
        let code = (done && GetExitCodeProcess(pi.hProcess, &mut code) != 0).then_some(code);
        CloseHandle(pi.hProcess);
        code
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

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(windows)]
    #[test]
    fn a_quiet_run_waits_and_gives_the_exit_code() {
        assert_eq!(run_quiet("cmd /c exit 3", Duration::from_secs(10)), Some(3));
        assert_eq!(run_quiet("no-such-program-maestro", Duration::from_secs(10)), None);
    }

    /// The whole tree goes: the shell and what it started.
    #[test]
    fn kill_tree_ends_a_process_and_its_children() {
        let (tx, rx) = std::sync::mpsc::channel();
        let req = SpawnReq {
            argv: if cfg!(windows) { vec!["cmd".into(), "/q".into()] } else { vec!["sh".into()] },
            cwd: std::env::temp_dir().to_string_lossy().into_owned(),
            ops: vec![],
            base: None,
            cols: 80,
            rows: 24,
        };
        let p = spawn(&req, |_| {}, move |c| { let _ = tx.send(c); }).unwrap();
        p.write(if cfg!(windows) { b"ping -n 30 127.0.0.1\r" } else { b"sleep 30\n" }).unwrap();
        std::thread::sleep(Duration::from_millis(500));
        p.kill();
        assert!(rx.recv_timeout(Duration::from_secs(15)).is_ok());
    }
}
