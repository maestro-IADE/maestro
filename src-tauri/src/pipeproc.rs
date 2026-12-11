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
use std::process::{Command, Stdio};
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
    stdin: Mutex<Option<Box<dyn Write + Send>>>,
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

/// A process just started: its stdio, its tree, and what waits for its exit code.
struct Started {
    pid: u32,
    stdin: Box<dyn Write + Send>,
    stdout: Box<dyn Read + Send>,
    stderr: Box<dyn Read + Send>,
    tree: Option<Tree>,
    wait: Box<dyn FnOnce() -> Option<i32> + Send>,
}

/// Through std: unix (its descriptors are close-on-exec, so a child holds nothing else of ours), and on Windows a
/// batch file, which only std knows how to run safely.
fn start_std(req: &PipeReq) -> Result<Started, String> {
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
    // at once: node takes far longer to start claude than this
    let tree = Tree::adopt(&child);
    let (stdin, stdout, stderr) = (child.stdin.take().ok_or("stdin")?, child.stdout.take().ok_or("stdout")?, child.stderr.take().ok_or("stderr")?);
    Ok(Started { pid: child.id(), stdin: Box::new(stdin), stdout: Box::new(stdout), stderr: Box::new(stderr), tree, wait: Box::new(move || child.wait().ok().and_then(|s| s.code())) })
}

/// Starts `req` with piped stdio and no console window. `on_out(stream, bytes)` gets what it prints; `on_exit` its
/// exit code once the process has ended and both streams are read to the end (at most a second after the exit: a
/// grandchild may hold them open).
pub fn spawn(req: &PipeReq, on_out: OnOut, on_exit: impl FnOnce(Option<i32>) + Send + 'static) -> Result<Arc<Pipe>, String> {
    #[cfg(windows)]
    let started = if win::is_batch(req.argv.first().map(String::as_str).unwrap_or("")) { start_std(req)? } else { win::start(req)? };
    #[cfg(not(windows))]
    let started = start_std(req)?;
    let Started { pid, stdin, stdout, stderr, tree, wait } = started;
    let (drained, all_read) = mpsc::channel::<()>();
    let readers: [(usize, Box<dyn Read + Send>); 2] = [(STDOUT, stdout), (STDERR, stderr)];
    for (stream, mut r) in readers {
        let (on_out, drained) = (on_out.clone(), drained.clone());
        thread::spawn(move || {
            let mut buf = [0u8; 16 * 1024];
            while let Ok(n) = r.read(&mut buf) {
                if n == 0 {
                    break;
                }
                on_out(stream, buf[..n].to_vec());
            }
            let _ = drained.send(());
        });
    }
    drop(drained);
    let done = Arc::new(AtomicBool::new(false));
    let d = done.clone();
    thread::spawn(move || {
        let code = wait();
        d.store(true, Ordering::SeqCst);
        for _ in 0..2 {
            if all_read.recv_timeout(Duration::from_secs(1)).is_err() {
                break;
            }
        }
        on_exit(code);
    });
    Ok(Arc::new(Pipe { stdin: Mutex::new(Some(stdin)), pid, tree, done }))
}

/// Windows: the process gets its three pipe ends and nothing else (`PROC_THREAD_ATTRIBUTE_HANDLE_LIST`). std's
/// `Command` hands a child every inheritable handle the daemon has, a client's socket among them (std makes an
/// accepted socket non-inheritable only after `accept`): the runtime would hold that connection open for its whole
/// life, and its end would reset it.
#[cfg(windows)]
mod win {
    use super::{PipeReq, Started};
    use crate::ptyproc::EnvOp;
    use std::ffi::c_void;
    use std::os::windows::ffi::OsStrExt;
    use std::os::windows::io::FromRawHandle;
    use windows_sys::Win32::Foundation::{CloseHandle, SetHandleInformation, HANDLE, HANDLE_FLAG_INHERIT, WAIT_OBJECT_0};
    use windows_sys::Win32::Security::SECURITY_ATTRIBUTES;
    use windows_sys::Win32::System::Threading::{
        CreateProcessW, DeleteProcThreadAttributeList, GetExitCodeProcess, InitializeProcThreadAttributeList, UpdateProcThreadAttribute, WaitForSingleObject, CREATE_NO_WINDOW, CREATE_UNICODE_ENVIRONMENT,
        EXTENDED_STARTUPINFO_PRESENT, INFINITE, PROCESS_INFORMATION, PROC_THREAD_ATTRIBUTE_HANDLE_LIST, STARTF_USESTDHANDLES, STARTUPINFOEXW,
    };

    #[link(name = "kernel32")]
    extern "system" {
        fn CreatePipe(read: *mut HANDLE, write: *mut HANDLE, attrs: *const SECURITY_ATTRIBUTES, size: u32) -> i32;
    }

    pub fn is_batch(program: &str) -> bool {
        let p = program.to_ascii_lowercase();
        p.ends_with(".bat") || p.ends_with(".cmd")
    }

    /// One argument as the MSVC runtime reads a command line back.
    pub fn quote(a: &str) -> String {
        if !a.is_empty() && !a.contains([' ', '\t', '\n', '\u{b}', '"']) {
            return a.into();
        }
        let mut out = String::from('"');
        let mut slashes = 0;
        for c in a.chars() {
            match c {
                '\\' => slashes += 1,
                '"' => {
                    out.push_str(&"\\".repeat(slashes * 2 + 1));
                    out.push('"');
                    slashes = 0;
                }
                _ => {
                    out.push_str(&"\\".repeat(slashes));
                    out.push(c);
                    slashes = 0;
                }
            }
        }
        out.push_str(&"\\".repeat(slashes * 2));
        out.push('"');
        out
    }

    /// The child's environment: `base` (or the daemon's own), with `ops` applied; names compared without case.
    pub fn environment(req: &PipeReq) -> Vec<(String, String)> {
        let mut env: Vec<(String, String)> = match &req.base {
            Some(b) => b.clone(),
            None => std::env::vars_os().map(|(k, v)| (k.to_string_lossy().into_owned(), v.to_string_lossy().into_owned())).collect(),
        };
        for op in &req.ops {
            let key = match op {
                EnvOp::Set(k, _) | EnvOp::Remove(k) => k,
            };
            env.retain(|(k, _)| !k.eq_ignore_ascii_case(key));
            if let EnvOp::Set(k, v) = op {
                env.push((k.clone(), v.clone()));
            }
        }
        env.sort_by_key(|(k, _)| k.to_ascii_uppercase());
        env
    }

    /// `program` as a full path: one with a directory as it is, else looked up on the child's `PATH` (`.exe` added
    /// when it has no extension), as std does for a changed environment.
    pub fn resolve(program: &str, env: &[(String, String)], cwd: Option<&str>) -> Option<std::path::PathBuf> {
        let p = std::path::Path::new(program);
        let names: Vec<String> = if p.extension().is_some() { vec![program.into()] } else { vec![format!("{program}.exe"), program.into()] };
        if p.components().count() > 1 || p.is_absolute() {
            let p = match cwd {
                Some(c) if p.is_relative() => std::path::Path::new(c).join(p),
                _ => p.to_path_buf(),
            };
            return names.iter().map(|n| p.with_file_name(std::path::Path::new(n).file_name().unwrap_or_default())).find(|c| c.is_file()).or(Some(p));
        }
        let path = env.iter().find(|(k, _)| k.eq_ignore_ascii_case("PATH")).map(|(_, v)| v.clone()).unwrap_or_default();
        std::env::split_paths(&path).flat_map(|d| names.iter().map(move |n| d.join(n))).find(|c| c.is_file())
    }

    fn wide(s: &std::ffi::OsStr) -> Vec<u16> {
        s.encode_wide().chain([0]).collect()
    }

    /// A pipe whose end for the child is inheritable and whose end for us isn't: (child's, ours).
    unsafe fn pipe(child_reads: bool) -> Result<(HANDLE, HANDLE), String> {
        let sa = SECURITY_ATTRIBUTES { nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32, lpSecurityDescriptor: std::ptr::null_mut(), bInheritHandle: 1 };
        let (mut r, mut w): (HANDLE, HANDLE) = (std::ptr::null_mut(), std::ptr::null_mut());
        if CreatePipe(&mut r, &mut w, &sa, 0) == 0 {
            return Err(std::io::Error::last_os_error().to_string());
        }
        let (child, ours) = if child_reads { (r, w) } else { (w, r) };
        SetHandleInformation(ours, HANDLE_FLAG_INHERIT, 0);
        Ok((child, ours))
    }

    pub fn start(req: &PipeReq) -> Result<Started, String> {
        let program = req.argv.first().ok_or("실행할 명령이 없어요")?;
        let env = environment(req);
        let exe = resolve(program, &env, req.cwd.as_deref()).ok_or_else(|| format!("{program}을(를) 찾지 못했어요"))?;
        let line: Vec<String> = std::iter::once(quote(&exe.to_string_lossy())).chain(req.argv[1..].iter().map(|a| quote(a))).collect();
        let mut line = wide(std::ffi::OsStr::new(&line.join(" ")));
        let app = wide(exe.as_os_str());
        let mut block: Vec<u16> = vec![];
        for (k, v) in &env {
            block.extend(std::ffi::OsStr::new(&format!("{k}={v}")).encode_wide());
            block.push(0);
        }
        block.push(0);
        if env.is_empty() {
            block.push(0);
        }
        let cwd = req.cwd.as_ref().map(|c| wide(std::ffi::OsStr::new(c)));
        // SAFETY: plain Win32 calls; every handle made here is closed here or handed to a File/the Started it returns
        unsafe {
            let (in_child, in_ours) = pipe(true)?;
            let (out_child, out_ours) = pipe(false)?;
            let (err_child, err_ours) = pipe(false)?;
            let close_all = |hs: &[HANDLE]| hs.iter().for_each(|h| {
                CloseHandle(*h);
            });
            let mut size = 0usize;
            InitializeProcThreadAttributeList(std::ptr::null_mut(), 1, 0, &mut size);
            let mut list = vec![0u8; size];
            let attrs = list.as_mut_ptr() as *mut c_void;
            let inherit = [in_child, out_child, err_child];
            if InitializeProcThreadAttributeList(attrs, 1, 0, &mut size) == 0
                || UpdateProcThreadAttribute(attrs, 0, PROC_THREAD_ATTRIBUTE_HANDLE_LIST as usize, inherit.as_ptr() as *const c_void, std::mem::size_of_val(&inherit), std::ptr::null_mut(), std::ptr::null())
                    == 0
            {
                let e = std::io::Error::last_os_error().to_string();
                close_all(&[in_child, in_ours, out_child, out_ours, err_child, err_ours]);
                return Err(e);
            }
            let mut si: STARTUPINFOEXW = std::mem::zeroed();
            si.StartupInfo.cb = std::mem::size_of::<STARTUPINFOEXW>() as u32;
            si.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
            si.StartupInfo.hStdInput = in_child;
            si.StartupInfo.hStdOutput = out_child;
            si.StartupInfo.hStdError = err_child;
            si.lpAttributeList = attrs;
            let mut pi: PROCESS_INFORMATION = std::mem::zeroed();
            let ok = CreateProcessW(
                app.as_ptr(),
                line.as_mut_ptr(),
                std::ptr::null(),
                std::ptr::null(),
                1,
                EXTENDED_STARTUPINFO_PRESENT | CREATE_NO_WINDOW | CREATE_UNICODE_ENVIRONMENT,
                block.as_ptr() as *const c_void,
                cwd.as_ref().map_or(std::ptr::null(), |c| c.as_ptr()),
                &si.StartupInfo,
                &mut pi,
            );
            let err = std::io::Error::last_os_error();
            DeleteProcThreadAttributeList(attrs);
            // the child's ends are its own now (or no one's)
            close_all(&[in_child, out_child, err_child]);
            if ok == 0 {
                close_all(&[in_ours, out_ours, err_ours]);
                return Err(err.to_string());
            }
            CloseHandle(pi.hThread);
            // at once: node takes far longer to start claude than this
            let tree = crate::proctree::Tree::adopt_handle(pi.hProcess as usize);
            let process = pi.hProcess as usize;
            let wait = Box::new(move || {
                let h = process as HANDLE;
                let mut code = 0u32;
                let got = WaitForSingleObject(h, INFINITE) == WAIT_OBJECT_0 && GetExitCodeProcess(h, &mut code) != 0;
                CloseHandle(h);
                got.then_some(code as i32)
            });
            Ok(Started {
                pid: pi.dwProcessId,
                stdin: Box::new(std::fs::File::from_raw_handle(in_ours as _)),
                stdout: Box::new(std::fs::File::from_raw_handle(out_ours as _)),
                stderr: Box::new(std::fs::File::from_raw_handle(err_ours as _)),
                tree,
                wait,
            })
        }
    }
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

    #[cfg(windows)]
    #[test]
    fn windows_command_lines_paths_and_environments() {
        assert_eq!(win::quote("plain"), "plain");
        assert_eq!(win::quote("a b"), "\"a b\"");
        assert_eq!(win::quote("say \"hi\""), "\"say \\\"hi\\\"\"");
        assert_eq!(win::quote("C:\\dir with space\\"), "\"C:\\dir with space\\\\\"");
        assert_eq!(win::quote(""), "\"\"");
        let req = PipeReq { argv: vec!["cmd".into()], cwd: None, ops: vec![EnvOp::Set("path".into(), "C:\\x".into()), EnvOp::Remove("GONE".into())], base: Some(vec![("Path".into(), "old".into()), ("GONE".into(), "1".into()), ("A".into(), "2".into())]) };
        let env = win::environment(&req);
        assert_eq!(env, vec![("A".to_string(), "2".to_string()), ("path".to_string(), "C:\\x".to_string())]);
        let sys = std::env::var("SystemRoot").unwrap_or("C:\\Windows".into());
        let found = win::resolve("cmd", &[("PATH".into(), format!("{sys}\\System32"))], None).unwrap();
        assert!(found.to_string_lossy().to_lowercase().ends_with("cmd.exe"));
        assert!(win::resolve("no-such-program-maestro", &[("PATH".into(), format!("{sys}\\System32"))], None).is_none());
        assert!(win::is_batch("C:\\x\\codex.CMD"));
    }

    /// The child holds nothing of ours but its stdio: a socket we have open stays ours alone. Run alone
    /// (`cargo test --bin maestro a_windows_child_inherits -- --ignored`): it makes a socket inheritable, which any
    /// other test's child started through std meanwhile would take too. `daemon_link`'s
    /// `a_spawn_answer_reads_to_its_end_on_a_real_daemon` checks the same in a daemon of its own.
    #[cfg(windows)]
    #[test]
    #[ignore]
    fn a_windows_child_inherits_only_its_pipes() {
        use std::os::windows::io::AsRawSocket;
        let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        // made inheritable on purpose: what std's Command would hand on
        unsafe { windows_sys::Win32::Foundation::SetHandleInformation(l.as_raw_socket() as _, 1, 1) };
        let (tx, rx) = mpsc::channel();
        let p = spawn(&req("ping -n 3 127.0.0.1 >NUL"), Arc::new(|_, _| {}), move |c| { let _ = tx.send(c); }).unwrap();
        // the child runs: the listening socket closes with us, not with it
        let addr = l.local_addr().unwrap();
        drop(l);
        assert!(std::net::TcpStream::connect_timeout(&addr, Duration::from_millis(500)).is_err(), "the child holds our socket");
        assert_eq!(rx.recv_timeout(Duration::from_secs(15)).unwrap(), Some(0));
        drop(p);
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
