//! A process talked to over its stdin and stdout, the way the chat runtimes (ACP, Codex app-server, pi rpc) run
//! (issue #72, step 4): started contained (`proctree`), its stdout and stderr read as bytes, its exit noticed once
//! both are drained.
//!
//! - Shared by the daemon (daemon_pty.rs) and the app's tests; the app's own runtimes keep starting theirs in
//!   acp.rs when there's no daemon. std, serde and the shared `proctree`/`ptyproc` only.
//! - What the bytes mean (JSON-RPC lines) stays with `acp::Client` in the app.

#![allow(dead_code)]

use crate::proctree::{contain, Tree};
use crate::ptyproc::EnvOp;
use std::io::{Read, Write};
use std::process::{ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc;
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

/// What to start. `base`: the whole environment to start from (the app's); None: the starter's own.
#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
pub struct PipeReq {
    pub argv: Vec<String>,
    #[serde(default)]
    pub cwd: Option<String>,
    #[serde(default)]
    pub ops: Vec<EnvOp>,
    #[serde(default)]
    pub base: Option<Vec<(String, String)>>,
}

impl PipeReq {
    /// What `cmd` would start: its program, arguments, directory and environment changes.
    pub fn of(cmd: &Command) -> PipeReq {
        let mut argv = vec![cmd.get_program().to_string_lossy().into_owned()];
        argv.extend(cmd.get_args().map(|a| a.to_string_lossy().into_owned()));
        let ops = cmd
            .get_envs()
            .map(|(k, v)| match v {
                Some(v) => EnvOp::Set(k.to_string_lossy().into_owned(), v.to_string_lossy().into_owned()),
                None => EnvOp::Remove(k.to_string_lossy().into_owned()),
            })
            .collect();
        PipeReq { argv, cwd: cmd.get_current_dir().map(|d| d.to_string_lossy().into_owned()), ops, base: None }
    }
}

/// stdout is stream 0, stderr stream 1.
pub const STDOUT: usize = 0;
pub const STDERR: usize = 1;

pub type OnOut = Arc<dyn Fn(usize, Vec<u8>) + Send + Sync>;

pub struct Pipe {
    stdin: Mutex<Option<ChildStdin>>,
    pid: u32,
    tree: Option<Tree>,
    done: Arc<AtomicBool>,
}

impl Pipe {
    pub fn write(&self, data: &[u8]) -> Result<(), String> {
        let mut w = self.stdin.lock().unwrap();
        let w = w.as_mut().ok_or("에이전트 프로세스가 끝났어요")?;
        w.write_all(data).and_then(|_| w.flush()).map_err(|e| format!("에이전트에 전송 실패: {e}"))
    }

    /// Its stdin ends (EOF to the process).
    pub fn close_input(&self) {
        self.stdin.lock().unwrap().take();
    }

    /// The whole tree: walked down from the root while it's there, then its job (`proctree::Tree`).
    pub fn kill(&self) {
        if !self.done.load(Ordering::SeqCst) {
            crate::ptyproc::kill_tree(self.pid);
        }
        if let Some(t) = &self.tree {
            t.kill();
        }
    }

    pub fn pid(&self) -> Option<u32> {
        Some(self.pid)
    }

    /// No process of its tree is left; None without a job.
    pub fn tree_gone(&self) -> Option<bool> {
        self.tree.as_ref().and_then(|t| t.empty())
    }
}

/// Starts `req` with piped stdio and no console window. `on_out(stream, bytes)` gets what it prints; `on_exit` its
/// exit code once the process has ended and both streams are read to the end (at most a second after the exit: a
/// grandchild may hold them open).
pub fn spawn(req: &PipeReq, on_out: OnOut, on_exit: impl FnOnce(Option<i32>) + Send + 'static) -> Result<Arc<Pipe>, String> {
    let argv0 = req.argv.first().ok_or("실행할 명령이 없어요")?;
    let mut cmd = Command::new(argv0);
    cmd.args(&req.argv[1..]);
    if let Some(cwd) = &req.cwd {
        cmd.current_dir(cwd);
    }
    if let Some(base) = &req.base {
        cmd.env_clear();
        cmd.envs(base.iter().map(|(k, v)| (k, v)));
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
    cmd.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // CREATE_NO_WINDOW: the daemon has no console, so one would pop up
        cmd.creation_flags(0x0800_0000);
    }
    let mut child = contain(&mut cmd).spawn().map_err(|e| e.to_string())?;
    let pid = child.id();
    // at once: node takes far longer to start claude than this
    let tree = Tree::adopt(&child);
    let (stdin, stdout, stderr) = (child.stdin.take(), child.stdout.take(), child.stderr.take());
    let (drained, all_read) = mpsc::channel::<()>();
    let readers: [(usize, Option<Box<dyn Read + Send>>); 2] = [(STDOUT, stdout.map(|s| Box::new(s) as Box<dyn Read + Send>)), (STDERR, stderr.map(|s| Box::new(s) as Box<dyn Read + Send>))];
    for (stream, r) in readers {
        let (on_out, drained) = (on_out.clone(), drained.clone());
        thread::spawn(move || {
            if let Some(mut r) = r {
                let mut buf = [0u8; 16 * 1024];
                while let Ok(n) = r.read(&mut buf) {
                    if n == 0 {
                        break;
                    }
                    on_out(stream, buf[..n].to_vec());
                }
            }
            let _ = drained.send(());
        });
    }
    drop(drained);
    let done = Arc::new(AtomicBool::new(false));
    let d = done.clone();
    thread::spawn(move || {
        let code = child.wait().ok().and_then(|s| s.code());
        d.store(true, Ordering::SeqCst);
        for _ in 0..2 {
            if all_read.recv_timeout(Duration::from_secs(1)).is_err() {
                break;
            }
        }
        on_exit(code);
    });
    Ok(Arc::new(Pipe { stdin: Mutex::new(stdin), pid, tree, done }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn req(script: &str) -> PipeReq {
        let argv: Vec<String> = if cfg!(windows) { vec!["cmd".into(), "/v:on".into(), "/q".into(), "/c".into(), script.into()] } else { vec!["sh".into(), "-c".into(), script.into()] };
        PipeReq { argv, cwd: None, ops: vec![EnvOp::Set("MAESTRO_PIPE_T".into(), "set-here".into())], base: None }
    }

    #[test]
    fn a_pipe_process_reads_its_input_prints_both_streams_and_exits_after_them() {
        let (tx, rx) = mpsc::channel();
        let out: Arc<Mutex<[Vec<u8>; 2]>> = Arc::default();
        let o = out.clone();
        // reads a line, echoes it with the variable on stdout, a note on stderr, exits 3
        let script = if cfg!(windows) { "set /p L= & echo got !L! %MAESTRO_PIPE_T% & echo note 1>&2 & exit 3" } else { "read L; echo got $L $MAESTRO_PIPE_T; echo note 1>&2; exit 3" };
        let p = spawn(&req(script), Arc::new(move |s, b| o.lock().unwrap()[s].extend(b)), move |c| { let _ = tx.send(c); }).unwrap();
        assert!(p.pid().is_some());
        p.write(b"hello\n").unwrap();
        assert_eq!(rx.recv_timeout(Duration::from_secs(15)).unwrap(), Some(3));
        let out = out.lock().unwrap();
        let stdout = String::from_utf8_lossy(&out[STDOUT]).to_string();
        assert!(stdout.contains("got hello") && stdout.contains("set-here"), "{stdout:?}");
        assert!(String::from_utf8_lossy(&out[STDERR]).contains("note"));
    }

    #[test]
    fn a_command_becomes_a_request_with_its_environment_changes() {
        let mut cmd = Command::new("node");
        cmd.args(["a.js", "--x"]).current_dir("/w").env("A", "1").env_remove("B");
        let r = PipeReq::of(&cmd);
        assert_eq!(r.argv, vec!["node", "a.js", "--x"]);
        assert_eq!(r.cwd.as_deref(), Some("/w"));
        assert!(r.ops.contains(&EnvOp::Set("A".into(), "1".into())));
        assert!(r.ops.contains(&EnvOp::Remove("B".into())));
    }
}
