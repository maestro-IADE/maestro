//! `maestro daemon`: the background process that will own agents (issue #72, step 2; docs/architecture/daemon.md).
//!
//! - Shared by both binaries: the app (`mod daemon`, a client that starts the daemon when none runs) and the
//!   `maestro` CLI (`#[path]`), which is also the daemon itself (`maestro daemon run`). std + serde_json only.
//! - Files under `~/.maestro`: `daemon.json` (pid, port, version, protocol), `daemon.token` (owner-only),
//!   `daemon.log` (rotated once at start past `LOG_MAX`), and `daemon/<version>/` (the binary it runs from, a copy
//!   outside the app's install folder so an update can replace the app while the daemon runs).
//! - One listener on `127.0.0.1` (a free port): HTTP for commands (`/api/status`, `/api/hello`, `/api/emit`,
//!   `/api/shutdown`) and a WebSocket (`/ws`) for events. Every request carries the token (`X-Maestro-Token`,
//!   `Authorization: Bearer`, or `?token=` for a WebSocket that can't set headers).
//! - One daemon per `~/.maestro`: it holds `daemon.lock` (an OS file lock, gone with the process) for its life; a
//!   second one started meanwhile exits and its starter waits for the first. The daemon puts `daemon.json` and
//!   `daemon.token` back every `KEEP_EVERY` if they go missing or change, so it can always be found.
//! - Started with no handles inherited (Windows: `CreateProcessW` with `bInheritHandles` false), so it never keeps a
//!   starter's pipes open.
//! - A client that doesn't read never holds the others up: each has its own bounded queue and writer thread, and
//!   is dropped when its queue fills or a write times out. The daemon pings every `PING_EVERY`; a client hearing
//!   nothing for `CLIENT_TIMEOUT` reconnects.
//! - Terminals (step 3, daemon_pty.rs): `/api/pty/spawn|kill|replay|kill-owner|list`, each with the owner key the
//!   process was started with (`owner`); a client
//!   writes and resizes over its WebSocket (`{"type": "pty.write", "id", "b64"}`, `{"type": "pty.resize", "id",
//!   "cols", "rows"}`) so keys keep their order. A WebSocket gives its owner key in `X-Maestro-Client`: only then
//!   does it get that key's processes' output, write to them, and keep them alive, and only the app may (`peer::of`).
//! - Starting a process (`/api/pty/spawn`, `/api/proc/spawn`) and `kill-owner` are for the app only: the app that
//!   started the daemon names its executable (`daemon run --app <path>`), and the daemon asks the OS which
//!   executable holds the other end of each such request (`peer::of`). The token and a made-up key aren't enough.
//! - Chat runtimes' processes (step 4, daemon_pty.rs): `/api/proc/spawn`, the same kill and replay (with a
//!   `stream`: 0 stdout, 1 stderr); a client writes with `{"type": "proc.write", "id", "b64"}` and ends the input with
//!   `{"type": "proc.close", "id"}`.

#![allow(dead_code)]

use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use serde_json::{json, Value};
use std::collections::hash_map::RandomState;
use std::hash::BuildHasher;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{Shutdown, SocketAddr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{sync_channel, SyncSender, TrySendError};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

pub const VERSION: &str = env!("CARGO_PKG_VERSION");
/// Bumped when a message changes shape; a client and a daemon on different protocols restart the daemon.
pub const PROTOCOL: u64 = 1;
/// What this daemon can do; a client missing one it needs asks for a restart (`needs_restart`).
pub const CAPABILITIES: &[&str] = &["events", "status", "shutdown", "pty", "proc"];
const LOG_MAX: u64 = 1024 * 1024;
/// How often the daemon pings its WebSocket clients, and how long a client waits for any frame before it
/// reconnects.
const PING_EVERY: Duration = Duration::from_secs(30);
pub const CLIENT_TIMEOUT: Duration = Duration::from_secs(90);
/// Messages a client may have waiting before it's dropped, and how long one write may take.
const QUEUE_MAX: usize = 256;
const WRITE_TIMEOUT: Duration = Duration::from_secs(10);
/// How often a daemon checks that `daemon.json` and `daemon.token` are still its own.
const KEEP_EVERY: Duration = Duration::from_secs(2);

/// Where the daemon keeps its files: `<home>/.maestro`.
#[derive(Clone, Debug)]
pub struct Paths {
    pub dir: PathBuf,
}

impl Paths {
    pub fn of_home(home: &Path) -> Paths {
        Paths { dir: home.join(".maestro") }
    }
    pub fn info(&self) -> PathBuf {
        self.dir.join("daemon.json")
    }
    pub fn token(&self) -> PathBuf {
        self.dir.join("daemon.token")
    }
    pub fn log(&self) -> PathBuf {
        self.dir.join("daemon.log")
    }
    pub fn lock(&self) -> PathBuf {
        self.dir.join("daemon.lock")
    }
    pub fn alive(&self) -> PathBuf {
        self.dir.join("daemon.alive")
    }
    /// The binary a daemon of `version` runs from.
    pub fn exe(&self, version: &str) -> PathBuf {
        self.dir.join("daemon").join(version).join(if cfg!(windows) { "maestro.exe" } else { "maestro" })
    }
}

/// `daemon.json`.
#[derive(Clone, Debug, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct Info {
    pub pid: u32,
    pub port: u16,
    pub version: String,
    pub protocol: u64,
    #[serde(rename = "startedAt")]
    pub started_at: u64,
}

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

fn new_token() -> String {
    (0..4).map(|i| format!("{:016x}", RandomState::new().hash_one((i, now_ms(), std::process::id())))).collect()
}

/// Writes through a temporary file and a rename, so a reader never sees half of it.
fn write_atomic(path: &Path, data: &[u8], private: bool) -> std::io::Result<()> {
    // its own name per file and process: two writers never share (or remove) one temporary file
    let name = path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
    let tmp = path.with_file_name(format!("{name}.{}.tmp", std::process::id()));
    let _ = std::fs::remove_file(&tmp);
    let mut o = std::fs::OpenOptions::new();
    o.write(true).create_new(true);
    #[cfg(unix)]
    if private {
        use std::os::unix::fs::OpenOptionsExt;
        o.mode(0o600);
    }
    let _ = private; // Windows: the profile folder is the user's own already
    let mut f = o.open(&tmp)?;
    f.write_all(data)?;
    drop(f);
    std::fs::rename(&tmp, path)
}

pub fn read_info(p: &Paths) -> Option<Info> {
    serde_json::from_str(&std::fs::read_to_string(p.info()).ok()?).ok()
}

pub fn read_token(p: &Paths) -> Option<String> {
    Some(std::fs::read_to_string(p.token()).ok()?.trim().to_string()).filter(|t| !t.is_empty())
}

pub fn log(p: &Paths, line: &str) {
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(p.log()) {
        let _ = writeln!(f, "{} {line}", now_ms());
    }
}

/// Keeps one old log (`daemon.log.1`) once the log grows past `LOG_MAX`.
fn rotate_log(p: &Paths) {
    if std::fs::metadata(p.log()).is_ok_and(|m| m.len() > LOG_MAX) {
        let _ = std::fs::rename(p.log(), p.dir.join("daemon.log.1"));
    }
}

// ---- version ------------------------------------------------------------------------------------------------

fn parse_version(v: &str) -> Vec<u64> {
    v.split(['.', '-', '+']).take(3).map(|n| n.parse().unwrap_or(0)).collect()
}

/// Whether a client of `VERSION` should restart a daemon that answered `hello` with `theirs`: an older version, a
/// different protocol, or a capability it lacks. A newer daemon is left alone.
pub fn needs_restart(theirs: &Value, need: &[&str]) -> bool {
    let version = theirs["version"].as_str().unwrap_or("0");
    let caps: Vec<&str> = theirs["capabilities"].as_array().into_iter().flatten().filter_map(Value::as_str).collect();
    parse_version(version) < parse_version(VERSION) || theirs["protocol"].as_u64() != Some(PROTOCOL) || need.iter().any(|n| !caps.contains(n))
}

fn hello_body() -> Value {
    json!({ "version": VERSION, "protocol": PROTOCOL, "capabilities": CAPABILITIES, "pid": std::process::id() })
}

/// An executable's path as the OS reports a process's (unix: symlinks resolved; Windows: as is, the full path).
pub fn exe_path(p: &Path) -> String {
    #[cfg(unix)]
    let p = std::fs::canonicalize(p).unwrap_or_else(|_| p.to_path_buf());
    p.to_string_lossy().into_owned()
}

/// Whether the other end of `s` is the app this daemon serves (`app`, from `--app`). No app named: no one.
fn from_app(s: &TcpStream, app: &Option<String>) -> bool {
    app.as_deref().is_some_and(|a| crate::peer::of(s).is_some_and(|(_, exe)| crate::peer::same_exe(&exe, a)))
}

// ---- HTTP ---------------------------------------------------------------------------------------------------

struct Request {
    method: String,
    path: String,
    query: String,
    headers: Vec<(String, String)>,
    body: Vec<u8>,
}

impl Request {
    fn header(&self, name: &str) -> Option<&str> {
        self.headers.iter().find(|(k, _)| k.eq_ignore_ascii_case(name)).map(|(_, v)| v.as_str())
    }

    fn param(&self, name: &str) -> Option<&str> {
        self.query.split('&').find_map(|kv| kv.strip_prefix(name)?.strip_prefix('='))
    }

    fn token(&self) -> Option<&str> {
        self.header("x-maestro-token")
            .or_else(|| self.header("authorization").and_then(|a| a.strip_prefix("Bearer ")))
            .or_else(|| self.query.split('&').find_map(|kv| kv.strip_prefix("token=")))
    }
}

fn read_request(r: &mut BufReader<TcpStream>) -> Option<Request> {
    let mut line = String::new();
    r.read_line(&mut line).ok()?;
    let mut parts = line.split_whitespace();
    let (method, target) = (parts.next()?.to_string(), parts.next()?.to_string());
    let (path, query) = target.split_once('?').map_or((target.clone(), String::new()), |(p, q)| (p.into(), q.into()));
    let mut headers = vec![];
    loop {
        let mut h = String::new();
        if r.read_line(&mut h).ok()? == 0 {
            return None;
        }
        let h = h.trim_end();
        if h.is_empty() {
            break;
        }
        if let Some((k, v)) = h.split_once(':') {
            headers.push((k.trim().to_string(), v.trim().to_string()));
        }
        if headers.len() > 100 {
            return None;
        }
    }
    let len: usize = headers.iter().find(|(k, _)| k.eq_ignore_ascii_case("content-length")).and_then(|(_, v)| v.parse().ok()).unwrap_or(0);
    if len > 16 * 1024 * 1024 {
        return None;
    }
    let mut body = vec![0; len];
    r.read_exact(&mut body).ok()?;
    Some(Request { method, path, query, headers, body })
}

fn respond(s: &mut TcpStream, status: u16, body: &Value) {
    let text = body.to_string();
    let reason = match status {
        200 => "OK",
        401 => "Unauthorized",
        403 => "Forbidden",
        404 => "Not Found",
        _ => "Error",
    };
    let _ = write!(s, "HTTP/1.1 {status} {reason}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{text}", text.len());
}

/// Why a request got no answer: nothing listens on the port, or what listens didn't answer in time.
#[derive(Debug)]
pub enum HttpError {
    Connect(std::io::Error),
    Io(std::io::Error),
    /// what listens there isn't this build's daemon (`trusted`): nothing was sent
    Untrusted(String),
}

impl std::fmt::Display for HttpError {
    fn fmt(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        match self {
            HttpError::Connect(e) => write!(f, "연결하지 못했어요: {e}"),
            HttpError::Io(e) => write!(f, "답이 없어요: {e}"),
            HttpError::Untrusted(e) => write!(f, "믿을 수 없는 데몬이에요: {e}"),
        }
    }
}

// ---- which daemon the app trusts ------------------------------------------------------------------------------

/// The `maestro` CLI built with this app (beside it): the only image the app trusts as its daemon.
pub fn app_cli() -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?;
    Some(exe.with_file_name(if cfg!(windows) { "maestro-cli.exe" } else { "maestro-cli" })).filter(|p| p.is_file())
}

/// Whether two files hold the same bytes.
pub(crate) fn same_content(a: &Path, b: &Path) -> bool {
    let (Ok(ma), Ok(mb)) = (std::fs::metadata(a), std::fs::metadata(b)) else { return false };
    if ma.len() != mb.len() {
        return false;
    }
    let (Ok(mut fa), Ok(mut fb)) = (std::fs::File::open(a), std::fs::File::open(b)) else { return false };
    let (mut ba, mut bb) = (vec![0u8; 1 << 16], vec![0u8; 1 << 16]);
    let mut left = ma.len();
    while left > 0 {
        let n = (left as usize).min(ba.len());
        if fa.read_exact(&mut ba[..n]).is_err() || fb.read_exact(&mut bb[..n]).is_err() || ba[..n] != bb[..n] {
            return false;
        }
        left -= n as u64;
    }
    true
}

#[cfg(test)]
thread_local! {
    /// For tests, on this thread: the OS can't tell who's at the other end (as when `/proc` shows another user's or
    /// namespace's processes as no one's), so `peer::of` would find no one.
    pub(crate) static NO_PEER: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
}

/// `trusted`'s answer when the OS can't say who's at the other end: no daemon is replaced for it (it would be again
/// and again), the app just runs its own.
pub const UNKNOWN_PEER: &str = "데몬 쪽 프로세스를 알 수 없어요";

/// Whether this OS tells who's at the other end of a local connection, both right after the connect (before the
/// accept) and after it, as the app's and the daemon's checks need. Asked once per run, on a connection of its own.
/// Where it can't (a sandbox hiding /proc, an OS not handled), the app doesn't use the daemon at all: everything
/// runs in the app, as before the daemon.
pub fn peers_can_be_told() -> bool {
    static TOLD: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    *TOLD.get_or_init(|| {
        let me = std::process::id();
        let Ok(l) = TcpListener::bind("127.0.0.1:0") else { return false };
        let Ok(addr) = l.local_addr() else { return false };
        let Ok(c) = TcpStream::connect_timeout(&addr, Duration::from_secs(2)) else { return false };
        let before = crate::peer::of(&c).map(|(pid, _)| pid);
        let Ok((a, _)) = l.accept() else { return false };
        let after = crate::peer::of(&c).map(|(pid, _)| pid);
        let them = crate::peer::of(&a).map(|(pid, _)| pid);
        before == Some(me) && after == Some(me) && them == Some(me)
    })
}

/// The daemons already checked: (pid, port).
static TRUSTED: Mutex<Vec<(u32, u16)>> = Mutex::new(Vec::new());

/// Before the app sends anything secret (its run key, the environment, what's typed): the process at the other end
/// of `s` must be this build's daemon. The OS says which process that is (`peer::of`, as for the daemon's own
/// checks) and which executable it runs: it must be one the app put under `p` (`~/.maestro/daemon/<version>/`),
/// and hold the same bytes as `cli`, the CLI built with this app (the path alone proves nothing: `~/.maestro` is
/// the user's to write). This very process (a test's daemon) is trusted too. Without it, any program that wrote
/// `daemon.json` and answered there would get the key, read every terminal and allow every prompt.
pub fn trusted(s: &TcpStream, p: &Paths, cli: Option<&Path>) -> Result<(), String> {
    #[cfg(test)]
    if NO_PEER.with(|n| n.get()) {
        return Err(UNKNOWN_PEER.into());
    }
    // a system that doesn't say who's at the other end: no one is trusted
    if !peers_can_be_told() {
        return Err(UNKNOWN_PEER.into());
    }
    // None where the OS won't say (another user's or namespace's /proc, a sandbox): not trusted, and the app runs
    // its own
    let (pid, exe) = crate::peer::of(s).ok_or(UNKNOWN_PEER)?;
    if pid == std::process::id() {
        return Ok(());
    }
    // where the app installs its daemon: daemon/<version>/maestro(.exe)
    let installed = Path::new(&exe).parent().and_then(Path::parent).is_some_and(|d| crate::peer::same_exe(&d.to_string_lossy(), &exe_path(&p.dir.join("daemon"))))
        && Path::new(&exe).file_name().is_some_and(|n| crate::peer::same_exe(&n.to_string_lossy(), if cfg!(windows) { "maestro.exe" } else { "maestro" }));
    if !installed {
        return Err(format!("{exe}은(는) 이 앱의 데몬이 아니에요"));
    }
    let port = s.peer_addr().map_err(|e| e.to_string())?.port();
    if TRUSTED.lock().unwrap().contains(&(pid, port)) {
        return Ok(());
    }
    let cli = cli.ok_or("앱의 데몬 실행 파일이 없어요")?;
    // the image the process runs (Linux: even if its file was replaced since; Windows locks a running image)
    #[cfg(target_os = "linux")]
    let image = PathBuf::from(format!("/proc/{pid}/exe"));
    #[cfg(not(target_os = "linux"))]
    let image = PathBuf::from(&exe);
    if !same_content(&image, cli) {
        return Err(format!("{exe}은(는) 이 앱의 데몬이 아니에요"));
    }
    let mut t = TRUSTED.lock().unwrap();
    t.retain(|(_, p)| *p != port);
    t.push((pid, port));
    Ok(())
}

/// A request carrying something secret, to the daemon of `p` once it's checked (`trusted`).
pub fn secure_request(p: &Paths, cli: Option<&Path>, path: &str, body: &Value) -> Result<(u16, Value), HttpError> {
    let info = read_info(p).ok_or_else(|| HttpError::Connect(std::io::Error::other("daemon.json이 없어요")))?;
    let token = read_token(p).ok_or_else(|| HttpError::Connect(std::io::Error::other("토큰이 없어요")))?;
    let s = open(info.port)?;
    trusted(&s, p, cli).map_err(HttpError::Untrusted)?;
    exchange(s, info.port, &token, "POST", path, Some(body))
}

/// One request to the daemon on `port`: (status, JSON body).
pub fn http(port: u16, token: &str, method: &str, path: &str, body: Option<&Value>) -> Result<(u16, Value), String> {
    request(port, token, method, path, body).map_err(|e| e.to_string())
}

pub fn request(port: u16, token: &str, method: &str, path: &str, body: Option<&Value>) -> Result<(u16, Value), HttpError> {
    exchange(open(port)?, port, token, method, path, body)
}

fn open(port: u16) -> Result<TcpStream, HttpError> {
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    let s = TcpStream::connect_timeout(&addr, Duration::from_secs(2)).map_err(HttpError::Connect)?;
    s.set_read_timeout(Some(Duration::from_secs(10))).ok();
    s.set_write_timeout(Some(Duration::from_secs(10))).ok();
    Ok(s)
}

fn exchange(mut s: TcpStream, port: u16, token: &str, method: &str, path: &str, body: Option<&Value>) -> Result<(u16, Value), HttpError> {
    let body = body.map(Value::to_string).unwrap_or_default();
    write!(s, "{method} {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nX-Maestro-Token: {token}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len())
        .map_err(HttpError::Io)?;
    // read to Content-Length, not to the end: a process started meanwhile may hold an inherited copy of the
    // daemon's end of the socket (Windows), and waiting for it to close would end in a reset
    let mut r = BufReader::new(s);
    let mut line = String::new();
    r.read_line(&mut line).map_err(HttpError::Io)?;
    let status = line.split_whitespace().nth(1).and_then(|c| c.parse().ok()).unwrap_or(0);
    let mut len = None;
    loop {
        let mut h = String::new();
        if r.read_line(&mut h).map_err(HttpError::Io)? == 0 {
            break;
        }
        let h = h.trim_end();
        if h.is_empty() {
            break;
        }
        if let Some((k, v)) = h.split_once(':') {
            if k.trim().eq_ignore_ascii_case("content-length") {
                len = v.trim().parse::<usize>().ok();
            }
        }
    }
    let mut body = vec![];
    match len {
        Some(n) => {
            body.resize(n, 0);
            r.read_exact(&mut body).map_err(HttpError::Io)?;
        }
        None => {
            r.read_to_end(&mut body).map_err(HttpError::Io)?;
        }
    }
    Ok((status, serde_json::from_slice(&body).unwrap_or(Value::Null)))
}

// ---- WebSocket (RFC 6455, text frames only) -----------------------------------------------------------------

/// SHA-1, only for the WebSocket handshake's accept key.
fn sha1(data: &[u8]) -> [u8; 20] {
    let mut h: [u32; 5] = [0x67452301, 0xEFCDAB89, 0x98BADCFE, 0x10325476, 0xC3D2E1F0];
    let mut msg = data.to_vec();
    let bits = (data.len() as u64).wrapping_mul(8);
    msg.push(0x80);
    while msg.len() % 64 != 56 {
        msg.push(0);
    }
    msg.extend_from_slice(&bits.to_be_bytes());
    for chunk in msg.chunks(64) {
        let mut w = [0u32; 80];
        for i in 0..16 {
            w[i] = u32::from_be_bytes([chunk[4 * i], chunk[4 * i + 1], chunk[4 * i + 2], chunk[4 * i + 3]]);
        }
        for i in 16..80 {
            w[i] = (w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16]).rotate_left(1);
        }
        let [mut a, mut b, mut c, mut d, mut e] = h;
        for (i, wi) in w.iter().enumerate() {
            let (f, k) = match i {
                0..=19 => ((b & c) | (!b & d), 0x5A827999),
                20..=39 => (b ^ c ^ d, 0x6ED9EBA1),
                40..=59 => ((b & c) | (b & d) | (c & d), 0x8F1BBCDC),
                _ => (b ^ c ^ d, 0xCA62C1D6),
            };
            let t = a.rotate_left(5).wrapping_add(f).wrapping_add(e).wrapping_add(k).wrapping_add(*wi);
            e = d;
            d = c;
            c = b.rotate_left(30);
            b = a;
            a = t;
        }
        for (x, y) in h.iter_mut().zip([a, b, c, d, e]) {
            *x = x.wrapping_add(y);
        }
    }
    let mut out = [0u8; 20];
    for (i, x) in h.iter().enumerate() {
        out[4 * i..4 * i + 4].copy_from_slice(&x.to_be_bytes());
    }
    out
}

fn accept_key(key: &str) -> String {
    B64.encode(sha1(format!("{key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11").as_bytes()))
}

/// One frame: a server's is unmasked, a client's masked.
fn frame(opcode: u8, payload: &[u8], mask: Option<[u8; 4]>) -> Vec<u8> {
    let mut f = vec![0x80 | opcode];
    let m = if mask.is_some() { 0x80 } else { 0 };
    match payload.len() {
        n if n < 126 => f.push(m | n as u8),
        n if n <= 0xFFFF => {
            f.push(m | 126);
            f.extend_from_slice(&(n as u16).to_be_bytes());
        }
        n => {
            f.push(m | 127);
            f.extend_from_slice(&(n as u64).to_be_bytes());
        }
    }
    match mask {
        Some(k) => {
            f.extend_from_slice(&k);
            f.extend(payload.iter().enumerate().map(|(i, b)| b ^ k[i % 4]));
        }
        None => f.extend_from_slice(payload),
    }
    f
}

/// Reads one frame: (opcode, payload), unmasked.
fn read_frame(r: &mut impl Read) -> std::io::Result<(u8, Vec<u8>)> {
    let mut h = [0u8; 2];
    r.read_exact(&mut h)?;
    let mut len = (h[1] & 0x7F) as u64;
    if len == 126 {
        let mut b = [0u8; 2];
        r.read_exact(&mut b)?;
        len = u16::from_be_bytes(b) as u64;
    } else if len == 127 {
        let mut b = [0u8; 8];
        r.read_exact(&mut b)?;
        len = u64::from_be_bytes(b);
    }
    if len > 64 * 1024 * 1024 {
        return Err(std::io::Error::other("frame too large"));
    }
    let mask = if h[1] & 0x80 != 0 {
        let mut k = [0u8; 4];
        r.read_exact(&mut k)?;
        Some(k)
    } else {
        None
    };
    let mut p = vec![0u8; len as usize];
    r.read_exact(&mut p)?;
    if let Some(k) = mask {
        for (i, b) in p.iter_mut().enumerate() {
            *b ^= k[i % 4];
        }
    }
    Ok((h[0] & 0x0F, p))
}

/// A WebSocket client: its queue (its writer thread sends from it) and its socket, to close it.
struct Client {
    id: u64,
    /// the owner key it gave (`X-Maestro-Client`): whose processes' output it gets and keeps alive
    owner: Option<String>,
    queue: SyncSender<Arc<Vec<u8>>>,
    socket: TcpStream,
}

/// The WebSocket clients events go out to. The lock is held only to queue frames, never to write them.
#[derive(Default)]
struct Hub {
    next: AtomicU64,
    clients: Mutex<Vec<Client>>,
}

impl Hub {
    /// A new client on `s`: frames queued for it are written by its own thread, each write bounded by
    /// `WRITE_TIMEOUT`; a write that fails closes the socket (its reader then ends and removes it).
    fn add(&self, s: &TcpStream, owner: Option<String>) -> Option<(u64, SyncSender<Arc<Vec<u8>>>)> {
        let (mut out, socket) = (s.try_clone().ok()?, s.try_clone().ok()?);
        out.set_write_timeout(Some(WRITE_TIMEOUT)).ok()?;
        let (tx, rx) = sync_channel::<Arc<Vec<u8>>>(QUEUE_MAX);
        thread::spawn(move || {
            for f in rx {
                if out.write_all(&f).is_err() {
                    let _ = out.shutdown(Shutdown::Both);
                    break;
                }
            }
        });
        let id = self.next.fetch_add(1, Ordering::SeqCst);
        self.clients.lock().unwrap().push(Client { id, owner, queue: tx.clone(), socket });
        Some((id, tx))
    }

    fn remove(&self, id: u64) {
        self.clients.lock().unwrap().retain(|c| c.id != id);
    }

    fn count(&self) -> usize {
        self.clients.lock().unwrap().len()
    }

    fn owners(&self) -> Vec<String> {
        self.clients.lock().unwrap().iter().filter_map(|c| c.owner.clone()).collect()
    }

    /// Queues `msg` for the clients that gave `owner`'s key only (a process's output is its owner's).
    fn send_to(&self, owner: &str, msg: &Value) {
        let f = Arc::new(frame(0x1, msg.to_string().as_bytes(), None));
        let mut clients = self.clients.lock().unwrap();
        clients.retain(|c| {
            if !c.owner.as_deref().is_some_and(|o| crate::daemon_pty::same(o, owner)) {
                return true;
            }
            match c.queue.try_send(f.clone()) {
                Ok(()) => true,
                Err(_) => {
                    let _ = c.socket.shutdown(Shutdown::Both);
                    false
                }
            }
        });
    }

    /// Queues `f` for every client; one whose queue is full (it isn't reading) is closed and dropped.
    fn send_frame(&self, f: Vec<u8>) -> usize {
        let f = Arc::new(f);
        let mut clients = self.clients.lock().unwrap();
        clients.retain(|c| match c.queue.try_send(f.clone()) {
            Ok(()) => true,
            Err(TrySendError::Full(_)) | Err(TrySendError::Disconnected(_)) => {
                let _ = c.socket.shutdown(Shutdown::Both);
                false
            }
        });
        clients.len()
    }

    fn broadcast(&self, msg: &Value) -> usize {
        self.send_frame(frame(0x1, msg.to_string().as_bytes(), None))
    }
}

// ---- the daemon ---------------------------------------------------------------------------------------------

/// A daemon serving in this process (`serve`); `run` waits on it.
pub struct Daemon {
    pub info: Info,
    pub token: String,
    paths: Paths,
    stop: Arc<AtomicBool>,
    hub: Arc<Hub>,
    pub ptys: Arc<crate::daemon_pty::Ptys>,
    accept: Option<thread::JoinHandle<()>>,
}

/// Writes this daemon's `daemon.json` and token where they are missing or someone else's.
fn keep_files(p: &Paths, info: &Info, token: &str) -> Result<(), String> {
    if read_token(p).as_deref() != Some(token) {
        write_atomic(&p.token(), token.as_bytes(), true).map_err(|e| format!("토큰 파일: {e}"))?;
    }
    if read_info(p).as_ref() != Some(info) {
        write_atomic(&p.info(), serde_json::to_string_pretty(info).unwrap().as_bytes(), false).map_err(|e| e.to_string())?;
    }
    Ok(())
}

impl Daemon {
    /// Sends an event to every connected client: `{"type": "event", "event", "payload"}`.
    pub fn emit(&self, event: &str, payload: Value) -> usize {
        self.hub.broadcast(&json!({ "type": "event", "event": event, "payload": payload }))
    }

    /// Until `/api/shutdown`.
    pub fn wait(mut self) {
        if let Some(h) = self.accept.take() {
            let _ = h.join();
        }
    }

    pub fn shutdown(&self) {
        shut(&self.stop, self.info.port);
    }
}

fn shut(stop: &AtomicBool, port: u16) {
    if !stop.swap(true, Ordering::SeqCst) {
        // wakes the accept loop
        let _ = TcpStream::connect_timeout(&SocketAddr::from(([127, 0, 0, 1], port)), Duration::from_secs(1));
    }
}

/// Starts serving: a new token, `daemon.json` written once the port is open.
pub fn serve(p: &Paths) -> Result<Daemon, String> {
    serve_with(p, crate::daemon_pty::LEASE)
}

/// `serve`, with the time a client may be gone before its terminals are killed (and no app: nothing can be started).
pub fn serve_with(p: &Paths, lease: Duration) -> Result<Daemon, String> {
    serve_for(p, lease, None)
}

/// `serve` for the app at `app` (its executable's path): only it starts processes here.
pub fn serve_for(p: &Paths, lease: Duration, app: Option<String>) -> Result<Daemon, String> {
    let app = Arc::new(app);
    std::fs::create_dir_all(&p.dir).map_err(|e| e.to_string())?;
    let lock = take_lock(p)?;
    rotate_log(p);
    let listener = TcpListener::bind("127.0.0.1:0").map_err(|e| e.to_string())?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    let token = new_token();
    let info = Info { pid: std::process::id(), port, version: VERSION.into(), protocol: PROTOCOL, started_at: now_ms() };
    keep_files(p, &info, &token)?;
    log(p, &format!("started pid={} port={port} version={VERSION}", info.pid));
    let (stop, hub) = (Arc::new(AtomicBool::new(false)), Arc::new(Hub::default()));
    let ptys = Arc::new(crate::daemon_pty::Ptys::default());
    {
        // terminals whose client is gone for `lease` end (closing the app ends them, as before the daemon)
        let (stop, hub, ptys, p) = (stop.clone(), hub.clone(), ptys.clone(), p.clone());
        thread::spawn(move || {
            while !stop.load(Ordering::SeqCst) {
                thread::sleep(Duration::from_millis(500).min(lease));
                for id in ptys.tend(&hub.owners(), lease) {
                    log(&p, &format!("pty {id}: its client is gone, killed"));
                }
            }
        });
    }
    // held while the files are written back or removed: a stop never races a rewrite
    let files = Arc::new(Mutex::new(()));
    {
        // a lost or overwritten daemon.json would leave this daemon unfindable (and its lock keeps others out)
        let (stop, files, p, info, token) = (stop.clone(), files.clone(), p.clone(), info.clone(), token.clone());
        thread::spawn(move || loop {
            thread::sleep(KEEP_EVERY);
            let _g = files.lock().unwrap();
            if stop.load(Ordering::SeqCst) {
                break;
            }
            if read_info(&p).as_ref() != Some(&info) || read_token(&p).as_deref() != Some(token.as_str()) {
                log(&p, "daemon.json or the token went missing or changed: written back");
                let _ = keep_files(&p, &info, &token);
            }
        });
    }
    {
        // pings: a client that hears nothing for `CLIENT_TIMEOUT` knows the daemon is gone or stuck
        let (stop, hub) = (stop.clone(), hub.clone());
        thread::spawn(move || {
            while !stop.load(Ordering::SeqCst) {
                thread::sleep(PING_EVERY);
                hub.send_frame(frame(0x9, b"", None));
            }
        });
    }
    let accept = {
        let (stop, hub, p, token, info, files, ptys, app) = (stop.clone(), hub.clone(), p.clone(), token.clone(), info.clone(), files.clone(), ptys.clone(), app.clone());
        // `daemon.lock` and `daemon.alive` are held exactly while it serves: taken above, let go below
        let lock = lock;
        thread::spawn(move || {
            for conn in listener.incoming() {
                if stop.load(Ordering::SeqCst) {
                    break;
                }
                let Ok(s) = conn else { continue };
                let (stop, hub, p, token, info, ptys, app) = (stop.clone(), hub.clone(), p.clone(), token.clone(), info.clone(), ptys.clone(), app.clone());
                thread::spawn(move || handle(s, &stop, &hub, &ptys, &p, &token, &info, &app));
            }
            // its terminals don't outlive it
            ptys.kill_all();
            let _g = files.lock().unwrap();
            // only ours: a newer daemon may have written its own since
            if read_info(&p).is_some_and(|i| i.pid == info.pid && i.port == info.port) {
                let _ = std::fs::remove_file(p.info());
            }
            // Let go on purpose, not only by closing: on unix a lock belongs to the open file, and a process forked
            // meanwhile (by this process, before its exec closes the copy) would keep it held after our close.
            let _ = lock.1.unlock();
            let _ = lock.0.unlock();
            drop(lock);
            log(&p, "stopped");
        })
    };
    Ok(Daemon { info, token, paths: p.clone(), stop, hub, ptys, accept: Some(accept) })
}

const ALREADY: &str = "다른 데몬이 이미 떠 있어요";

/// `daemon.lock`, exclusively: the OS lets it go when the process ends, so a crashed daemon leaves nothing to
/// clean up. Both files are opened close-on-exec (std does on unix; Windows handles aren't inheritable), so a
/// process the daemon starts never holds them.
///
/// Two files: `daemon.lock` decides who serves (taken once, never waited for: a second daemon ends at once), and
/// `daemon.alive` is what clients look at (`lock_held`). A client's look holds `daemon.alive` for an instant, so
/// the daemon waits for it; it never touches `daemon.lock`, so a look can't turn a starting daemon away.
fn take_lock(p: &Paths) -> Result<(std::fs::File, std::fs::File), String> {
    let open = |path: PathBuf| std::fs::OpenOptions::new().create(true).truncate(false).write(true).open(&path).map_err(|e| format!("{}: {e}", path.display()));
    let one = open(p.lock())?;
    match one.try_lock() {
        Ok(()) => {}
        Err(std::fs::TryLockError::WouldBlock) => return Err(ALREADY.into()),
        Err(std::fs::TryLockError::Error(e)) => return Err(format!("daemon.lock: {e}")),
    }
    let alive = open(p.alive())?;
    alive.lock().map_err(|e| format!("daemon.alive: {e}"))?;
    Ok((one, alive))
}

/// Whether a daemon runs in this folder: it answers, or at least holds its lock (alive but slow).
pub fn alive(p: &Paths) -> bool {
    status(p).is_some() || lock_held(p)
}

/// Whether a daemon is alive in this folder (it holds `daemon.alive`).
fn lock_held(p: &Paths) -> bool {
    let Ok(f) = std::fs::OpenOptions::new().write(true).open(p.alive()) else { return false };
    matches!(f.try_lock(), Err(std::fs::TryLockError::WouldBlock))
}

/// `maestro daemon run [--app <path>]`: serves until asked to stop.
pub fn run(p: &Paths, app: Option<String>) -> Result<(), String> {
    ctrl_c_reaches_children();
    serve_for(p, crate::daemon_pty::LEASE, app)?.wait();
    Ok(())
}

/// Windows: a process started in a new process group (as older daemons were) ignores Ctrl+C, and so does every
/// program it starts, so a Ctrl+C typed into a terminal never stopped anything. Clearing that flag here makes the
/// daemon's shells and their programs handle Ctrl+C again, however the daemon was started.
#[cfg(windows)]
fn ctrl_c_reaches_children() {
    // SAFETY: a null handler with FALSE only clears this process's "ignore Ctrl+C" flag
    unsafe { windows_sys::Win32::System::Console::SetConsoleCtrlHandler(None, 0) };
}

#[cfg(not(windows))]
fn ctrl_c_reaches_children() {}

fn same(a: &str, b: &str) -> bool {
    a.len() == b.len() && a.bytes().zip(b.bytes()).fold(0, |acc, (x, y)| acc | (x ^ y)) == 0
}

/// A message from a client's WebSocket to one of its processes: input, sizes, the end of input, in the order sent.
/// Only for a client that gave the process's owner key.
fn on_client_message(ptys: &crate::daemon_pty::Ptys, key: Option<&str>, m: &Value) {
    let Some(key) = key else { return };
    let id = m["id"].as_str().unwrap_or("");
    match m["type"].as_str() {
        Some("pty.write") | Some("proc.write") => {
            if let Ok(data) = B64.decode(m["b64"].as_str().unwrap_or("")) {
                let _ = ptys.write(id, key, &data);
            }
        }
        Some("pty.resize") => {
            let (cols, rows) = (m["cols"].as_u64().unwrap_or(0) as u16, m["rows"].as_u64().unwrap_or(0) as u16);
            if cols > 0 && rows > 0 {
                let _ = ptys.resize(id, key, cols, rows);
            }
        }
        Some("proc.close") => {
            let _ = ptys.close_input(id, key);
        }
        _ => {}
    }
}

/// A request about a process refused: 404 when there's none, 403 when the key isn't its owner's.
fn refuse(s: &mut TcpStream, e: crate::daemon_pty::Refused) {
    let code = if e == crate::daemon_pty::Refused::Missing { 404 } else { 403 };
    respond(s, code, &json!({ "error": e.to_string() }));
}

#[allow(clippy::too_many_arguments)]
fn handle(s: TcpStream, stop: &AtomicBool, hub: &Arc<Hub>, ptys: &Arc<crate::daemon_pty::Ptys>, p: &Paths, token: &str, info: &Info, app: &Option<String>) {
    s.set_read_timeout(Some(Duration::from_secs(10))).ok();
    let Ok(read) = s.try_clone() else { return };
    // the request's read is bounded on the handle it reads from (a clone's timeout isn't shared on Windows)
    read.set_read_timeout(Some(Duration::from_secs(10))).ok();
    let mut r = BufReader::new(read);
    let mut s = s;
    let Some(req) = read_request(&mut r) else { return };
    if !req.token().is_some_and(|t| same(t, token)) {
        respond(&mut s, 401, &json!({ "error": "토큰이 맞지 않아요" }));
        return;
    }
    let body: Value = serde_json::from_slice(&req.body).unwrap_or(Value::Null);
    // starting a process, or ending all of a key's, is the app's alone (the OS says who's asking)
    if matches!(req.path.as_str(), "/api/pty/spawn" | "/api/proc/spawn" | "/api/pty/kill-owner" | "/api/pty/adopt" | "/api/pty/left" | "/api/pty/kill-left") && !from_app(&s, app) {
        log(p, &format!("{} refused: not from the app", req.path));
        return respond(&mut s, 403, &json!({ "error": "Maestro 앱에서만 할 수 있어요" }));
    }
    match (req.method.as_str(), req.path.as_str()) {
        // about to restart (daemon_update.rs, step 7): nothing new starts in it, a prompt included
        (_, path) if crate::daemon_update::refuses(info.port, path) => respond(&mut s, 503, &json!({ "error": crate::daemon_update::DRAINING })),
        // permission prompts (daemon_approval.rs, step 5)
        (m, path) if crate::daemon_approval::is_route(path) => {
            // who is asking or answering, as the OS tells it (peer.rs): the token alone says nothing
            let peer = || crate::peer::of(&s).map(|(_, exe)| exe);
            let (code, v) = crate::daemon_approval::ledger(info.port).route(m, path, &body, &peer);
            respond(&mut s, code, &v);
        }
        // another version's app (daemon_update.rs, step 7): how busy, restart when idle
        (m, path) if crate::daemon_update::is_route(path) => {
            let (h, pt) = (hub.clone(), ptys.clone());
            let here = crate::daemon_update::Here {
                paths: p.clone(),
                port: info.port,
                token: token.to_string(),
                terminals: Arc::new(move || pt.live()),
                announce: Arc::new(move |m: &Value| {
                    h.broadcast(m);
                }),
            };
            let (code, v) = crate::daemon_update::route(m, path, &body, here);
            respond(&mut s, code, &v);
        }
        ("GET", "/ws") if req.header("upgrade").is_some_and(|u| u.eq_ignore_ascii_case("websocket")) => {
            // a connection that names an owner key gets its processes' output and types into them: the app's only
            // (the OS says who's at the other end); one without a key gets the daemon's general events alone
            if req.header("x-maestro-client").is_some() && !from_app(&s, app) {
                log(p, "/ws with an owner key refused: not from the app");
                return respond(&mut s, 403, &json!({ "error": "Maestro 앱에서만 할 수 있어요" }));
            }
            let Some(key) = req.header("sec-websocket-key") else { return respond(&mut s, 400, &json!({ "error": "no key" })) };
            let _ = write!(s, "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: {}\r\n\r\n", accept_key(key));
            r.get_ref().set_read_timeout(None).ok();
            let key = req.header("x-maestro-client").filter(|k| k.len() >= crate::daemon_pty::KEY_MIN).map(String::from);
            let Some((id, out)) = hub.add(&s, key.clone()) else { return };
            let hello = json!({ "type": "hello", "daemon": hello_body() });
            let _ = out.try_send(Arc::new(frame(0x1, hello.to_string().as_bytes(), None)));
            // the client's frames: a ping is answered, a close (or a dropped connection) ends it
            loop {
                match read_frame(&mut r) {
                    Ok((0x9, data)) => {
                        let _ = out.try_send(Arc::new(frame(0xA, &data, None)));
                    }
                    Ok((0x8, _)) | Err(_) => break,
                    Ok((0x1, data)) => on_client_message(ptys, key.as_deref(), &serde_json::from_slice(&data).unwrap_or(Value::Null)),
                    Ok(_) => {}
                }
            }
            hub.remove(id);
            let _ = s.shutdown(Shutdown::Both);
        }
        // `apps`: connections that gave an owner key (only the app may: an app is connected)
        ("GET", "/api/status") => respond(&mut s, 200, &json!({ "info": info, "clients": hub.count(), "apps": hub.owners().len(), "capabilities": CAPABILITIES, "ptys": ptys.live() })),
        ("POST", "/api/pty/spawn") => {
            let (Some(id), Some(owner)) = (body["id"].as_str(), body["owner"].as_str()) else { return respond(&mut s, 400, &json!({ "error": "id와 owner가 필요해요" })) };
            let req: crate::ptyproc::SpawnReq = match serde_json::from_value(body["req"].clone()) {
                Ok(r) => r,
                Err(e) => return respond(&mut s, 400, &json!({ "error": e.to_string() })),
            };
            let h = hub.clone();
            match ptys.spawn(id, owner, body["name"].as_str().unwrap_or(id), body["keep"].as_bool().unwrap_or(false), &req, Arc::new(move |o: &str, m: &Value| h.send_to(o, m))) {
                Ok(pid) => {
                    log(p, &format!("pty {id} started: pid {pid:?}, {}", req.argv.first().map(String::as_str).unwrap_or("")));
                    respond(&mut s, 200, &json!({ "pid": pid }))
                }
                Err(e) => respond(&mut s, 500, &json!({ "error": e })),
            }
        }
        ("POST", "/api/proc/spawn") => {
            let (Some(id), Some(owner)) = (body["id"].as_str(), body["owner"].as_str()) else { return respond(&mut s, 400, &json!({ "error": "id와 owner가 필요해요" })) };
            let req: crate::pipeproc::PipeReq = match serde_json::from_value(body["req"].clone()) {
                Ok(r) => r,
                Err(e) => return respond(&mut s, 400, &json!({ "error": e.to_string() })),
            };
            let h = hub.clone();
            match ptys.spawn_pipe(id, owner, body["name"].as_str().unwrap_or(id), body["keep"].as_bool().unwrap_or(false), &req, Arc::new(move |o: &str, m: &Value| h.send_to(o, m))) {
                Ok(pid) => {
                    log(p, &format!("proc {id} started: pid {pid:?}, {}", req.argv.first().map(String::as_str).unwrap_or("")));
                    respond(&mut s, 200, &json!({ "pid": pid }))
                }
                Err(e) => respond(&mut s, 500, &json!({ "error": e })),
            }
        }
        ("POST", "/api/proc/tree-gone") => match ptys.tree_gone(body["id"].as_str().unwrap_or(""), body["owner"].as_str().unwrap_or("")) {
            Ok(gone) => respond(&mut s, 200, &json!({ "gone": gone })),
            Err(e) => refuse(&mut s, e),
        },
        ("POST", "/api/pty/kill") => match ptys.kill(body["id"].as_str().unwrap_or(""), body["owner"].as_str().unwrap_or("")) {
            Ok(()) => respond(&mut s, 200, &json!({ "ok": true })),
            Err(e) => refuse(&mut s, e),
        },
        ("POST", "/api/pty/kill-owner") => respond(&mut s, 200, &json!({ "killed": ptys.kill_owner(body["owner"].as_str().unwrap_or(""), body["keepTerminals"].as_bool().unwrap_or(false)) })),
        // a reopened app takes over its terminal left running (the app's only: checked above)
        ("POST", "/api/pty/adopt") => match ptys.adopt(body["name"].as_str().unwrap_or(""), body["pipe"].as_bool().unwrap_or(false), body["owner"].as_str().unwrap_or(""), &hub.owners()) {
            Ok(Some((id, pid, at))) => {
                log(p, &format!("{id} taken over by a reopened app"));
                respond(&mut s, 200, &json!({ "id": id, "pid": pid, "at": at }))
            }
            Ok(None) => respond(&mut s, 404, &json!({ "error": "넘겨받을 터미널이 없어요" })),
            Err(e) => refuse(&mut s, e),
        },
        ("POST", "/api/pty/left") => respond(&mut s, 200, &json!(ptys.left(&hub.owners()))),
        // a reopened app ending terminals it hasn't taken over (by name, or all in a folder going away)
        ("POST", "/api/pty/kill-left") => respond(&mut s, 200, &json!({ "killed": ptys.kill_left(body["name"].as_str(), body["under"].as_str(), &hub.owners()) })),
        ("POST", "/api/pty/replay") => match ptys.replay(body["id"].as_str().unwrap_or(""), body["owner"].as_str().unwrap_or(""), body["stream"].as_u64().unwrap_or(0) as usize, body["from"].as_u64().unwrap_or(0)) {
            Ok(v) => respond(&mut s, 200, &v),
            Err(e) => refuse(&mut s, e),
        },
        ("POST", "/api/pty/list") => respond(&mut s, 200, &ptys.list(body["owner"].as_str().unwrap_or(""))),
        ("POST", "/api/hello") => {
            log(p, &format!("hello from {} {}", body["client"].as_str().unwrap_or("?"), body["version"].as_str().unwrap_or("?")));
            let mut h = hello_body();
            h["app"] = json!(*app);
            respond(&mut s, 200, &h);
        }
        ("POST", "/api/emit") => {
            let Some(event) = body["event"].as_str() else { return respond(&mut s, 400, &json!({ "error": "event가 필요해요" })) };
            let sent = hub.broadcast(&json!({ "type": "event", "event": event, "payload": body["payload"] }));
            respond(&mut s, 200, &json!({ "sent": sent }));
        }
        ("POST", "/api/shutdown") => {
            respond(&mut s, 200, &json!({ "ok": true }));
            log(p, "shutdown asked");
            shut(stop, info.port);
        }
        _ => respond(&mut s, 404, &json!({ "error": "없는 경로예요" })),
    }
}

// ---- clients: status, start, stop --------------------------------------------------------------------------

/// The daemon running now: its `daemon.json` and a token it accepts. A file left by a daemon that's gone counts as
/// none (and is removed).
pub fn status(p: &Paths) -> Option<(Info, Value)> {
    let info = read_info(p)?;
    let token = read_token(p)?;
    // a probe that fails once (a busy machine) isn't "gone" yet: asked up to three times
    let mut got = request(info.port, &token, "GET", "/api/status", None);
    for _ in 0..2 {
        if got.is_ok() {
            break;
        }
        thread::sleep(Duration::from_millis(100));
        got = request(info.port, &token, "GET", "/api/status", None);
    }
    match got {
        Ok((200, v)) if v["info"]["pid"].as_u64() == Some(info.pid as u64) => Some((info, v)),
        // slow to answer: still the daemon (and it holds the lock), so its file stays
        Err(HttpError::Io(_)) => None,
        // nothing listens, or something else does: a file left behind, unless a daemon holds the lock (then it
        // writes its own back within `KEEP_EVERY`)
        _ => {
            if !lock_held(p) && read_info(p).is_some_and(|i| i == info) {
                let _ = std::fs::remove_file(p.info());
            }
            None
        }
    }
}

/// Exchanges versions and capabilities with the running daemon.
pub fn hello(p: &Paths, client: &str) -> Result<Value, String> {
    let info = read_info(p).ok_or("데몬이 없어요")?;
    let token = read_token(p).ok_or("토큰이 없어요")?;
    let mut body = hello_body();
    body["client"] = client.into();
    match http(info.port, &token, "POST", "/api/hello", Some(&body))? {
        (200, v) => Ok(v),
        (c, v) => Err(format!("hello {c}: {v}")),
    }
}

/// Puts `exe` where a daemon of this version runs from (unless the copy there already holds the same bytes; a running
/// daemon holds it on Windows).
fn install(p: &Paths, exe: &Path) -> Result<PathBuf, String> {
    let to = p.exe(VERSION);
    // the same bytes, not just the same size: the app trusts a daemon by its image (`trusted`)
    if !to.is_file() || !same_content(exe, &to) {
        std::fs::create_dir_all(to.parent().unwrap()).map_err(|e| e.to_string())?;
        // copied whole beside it, then renamed in: a starter running it never sees half a file
        // (a name of its own: starters may be threads of one process too)
        let tmp = to.with_file_name(format!("maestro.{}.{}.tmp", std::process::id(), &new_token()[..8]));
        let put = std::fs::copy(exe, &tmp).and_then(|_| std::fs::rename(&tmp, &to));
        let _ = std::fs::remove_file(&tmp);
        // a copy already there (another starter's, maybe running and locked on Windows) does
        if let Err(e) = put {
            let deadline = Instant::now() + Duration::from_secs(2);
            while !to.is_file() && Instant::now() < deadline {
                thread::sleep(Duration::from_millis(50));
            }
            if !to.is_file() {
                return Err(format!("데몬 실행 파일을 두지 못했어요: {e}"));
            }
        }
    }
    Ok(to)
}

/// Starts a daemon from `exe` (the `maestro` CLI binary) unless one runs, and waits until it answers.
pub fn start(p: &Paths, exe: &Path, app: Option<&Path>) -> Result<Info, String> {
    if let Some((info, _)) = status(p) {
        return Ok(info);
    }
    std::fs::create_dir_all(&p.dir).map_err(|e| e.to_string())?;
    let bin = install(p, exe)?;
    // a spawn that fails (another starter is putting the binary in place) or a daemon that ends (another took the
    // lock) may still mean one answers soon: wait either way
    let mut child = spawn_detached(&bin, &p.dir, app).map_err(|e| log(p, &format!("spawn failed: {e}"))).ok();
    let deadline = Instant::now() + Duration::from_secs(10);
    let mut ended = None;
    while Instant::now() < deadline {
        if let Some((info, _)) = status(p) {
            prune(p, &info.version);
            return Ok(info);
        }
        if let (None, Some(c)) = (ended, child.as_mut()) {
            ended = c.try_wait();
        }
        thread::sleep(Duration::from_millis(50));
    }
    match (child.as_mut(), ended) {
        // no orphan left behind
        (Some(c), None) => {
            c.kill();
            Err("데몬이 10초 안에 답하지 않았어요".into())
        }
        (Some(_), Some(code)) => Err(format!("데몬이 끝났어요 (exit code: {code}). {}", p.log().display())),
        (None, _) => Err(format!("데몬을 띄우지 못했어요. {}", p.log().display())),
    }
}

/// A started daemon process, to see whether it ended or to end it.
struct Spawned {
    #[cfg(windows)]
    handle: windows_sys::Win32::Foundation::HANDLE,
    #[cfg(not(windows))]
    child: std::process::Child,
}

// the process handle is only waited on and closed
#[cfg(windows)]
unsafe impl Send for Spawned {}

#[cfg(windows)]
impl Spawned {
    fn try_wait(&mut self) -> Option<i64> {
        use windows_sys::Win32::System::Threading::{GetExitCodeProcess, WaitForSingleObject};
        // SAFETY: `handle` is our open process handle until drop
        unsafe {
            if WaitForSingleObject(self.handle, 0) != windows_sys::Win32::Foundation::WAIT_OBJECT_0 {
                return None;
            }
            let mut code = 0u32;
            GetExitCodeProcess(self.handle, &mut code);
            Some(code as i64)
        }
    }

    fn kill(&mut self) {
        // SAFETY: as above
        unsafe {
            windows_sys::Win32::System::Threading::TerminateProcess(self.handle, 1);
            windows_sys::Win32::System::Threading::WaitForSingleObject(self.handle, 5000);
        }
    }
}

#[cfg(windows)]
impl Drop for Spawned {
    fn drop(&mut self) {
        // SAFETY: closed once, here
        unsafe { windows_sys::Win32::Foundation::CloseHandle(self.handle) };
    }
}

#[cfg(not(windows))]
impl Spawned {
    fn try_wait(&mut self) -> Option<i64> {
        self.child.try_wait().ok().flatten().map(|s| s.code().unwrap_or(-1) as i64)
    }

    fn kill(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

/// `"…"` around an argument for a Windows command line (paths can't hold `"`; a trailing `\` is doubled).
#[cfg(windows)]
fn quote(a: &str) -> String {
    let trail = a.len() - a.trim_end_matches('\\').len();
    format!("\"{a}{}\"", "\\".repeat(trail))
}

/// `<bin> daemon run --dir <dir> [--app <app>]` with no console and no handles inherited: neither the starter's pipes
/// nor any other handle it holds stay open in the daemon.
#[cfg(windows)]
fn spawn_detached(bin: &Path, dir: &Path, app: Option<&Path>) -> Result<Spawned, String> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::System::Threading::{CreateProcessW, DETACHED_PROCESS, PROCESS_INFORMATION, STARTUPINFOW};
    let mut line = format!("{} daemon run --dir {}", quote(&bin.to_string_lossy()), quote(&dir.to_string_lossy()));
    if let Some(app) = app {
        line.push_str(&format!(" --app {}", quote(&exe_path(app))));
    }
    let mut wline: Vec<u16> = std::ffi::OsStr::new(&line).encode_wide().chain([0]).collect();
    let app: Vec<u16> = bin.as_os_str().encode_wide().chain([0]).collect();
    // SAFETY: zeroed plain C structs, then filled by CreateProcessW; the strings outlive the call
    unsafe {
        let mut si: STARTUPINFOW = std::mem::zeroed();
        si.cb = std::mem::size_of::<STARTUPINFOW>() as u32;
        let mut pi: PROCESS_INFORMATION = std::mem::zeroed();
        // DETACHED_PROCESS: no console at all, so a Ctrl+C in the starter's console can't reach it. No new process group:
        // that would make the daemon and every program in its terminals ignore Ctrl+C.
        let ok = CreateProcessW(app.as_ptr(), wline.as_mut_ptr(), std::ptr::null(), std::ptr::null(), 0, DETACHED_PROCESS, std::ptr::null(), std::ptr::null(), &si, &mut pi);
        if ok == 0 {
            return Err(std::io::Error::last_os_error().to_string());
        }
        windows_sys::Win32::Foundation::CloseHandle(pi.hThread);
        Ok(Spawned { handle: pi.hProcess })
    }
}

/// Unix: std opens its own descriptors close-on-exec; the daemon gets null stdio and its own process group.
#[cfg(not(windows))]
fn spawn_detached(bin: &Path, dir: &Path, app: Option<&Path>) -> Result<Spawned, String> {
    use std::os::unix::process::CommandExt;
    let mut cmd = std::process::Command::new(bin);
    cmd.args(["daemon", "run", "--dir"]).arg(dir);
    if let Some(app) = app {
        cmd.arg("--app").arg(exe_path(app));
    }
    cmd.stdin(std::process::Stdio::null()).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null()).process_group(0);
    // "text file busy" (ETXTBSY): a process forked elsewhere in this one, not yet at its exec, may still hold the
    // write handle of the binary `install` just put there; it lets go in a moment
    let mut tries = 0;
    loop {
        match cmd.spawn() {
            Ok(child) => return Ok(Spawned { child }),
            Err(e) if e.raw_os_error() == Some(26) && tries < 20 => {
                tries += 1;
                thread::sleep(Duration::from_millis(50));
            }
            Err(e) => return Err(e.to_string()),
        }
    }
}

/// Removes the binaries of other versions (`daemon/<version>/`); one still running (locked on Windows) stays.
fn prune(p: &Paths, keep: &str) {
    let Ok(dirs) = std::fs::read_dir(p.dir.join("daemon")) else { return };
    for d in dirs.flatten() {
        if d.file_name() != keep && d.path().is_dir() {
            let _ = std::fs::remove_dir_all(d.path());
        }
    }
}

/// Asks the running daemon to stop and waits until it's gone. Ok(false): none was running.
pub fn stop(p: &Paths) -> Result<bool, String> {
    let Some((info, _)) = status(p) else { return Ok(false) };
    let token = read_token(p).ok_or("토큰이 없어요")?;
    // an answer lost on the way (a reset) may still mean it was asked: whether it stops is what's watched below
    if let Err(e) = http(info.port, &token, "POST", "/api/shutdown", None) {
        log(p, &format!("stop: no answer to shutdown ({e}), waiting for it to go anyway"));
    }
    let deadline = Instant::now() + Duration::from_secs(5);
    while Instant::now() < deadline {
        if TcpStream::connect_timeout(&SocketAddr::from(([127, 0, 0, 1], info.port)), Duration::from_millis(200)).is_err() || read_info(p).is_none_or(|i| i != info) {
            return Ok(true);
        }
        thread::sleep(Duration::from_millis(50));
    }
    Err("데몬이 5초 안에 멈추지 않았어요".into())
}

/// For the app: a daemon of this version or newer running, started (or restarted, while it holds no agents) when
/// needed.
pub fn ensure(p: &Paths, exe: &Path, need: &[&str], app: &Path) -> Result<Info, String> {
    let info = ensure_running(p, exe, need, app)?;
    // the one kept or started must be this build's (`exe`): a program that wrote daemon.json and answers there
    // gets nothing, and the app runs its own meanwhile
    let Err(why) = trusted(&open(info.port).map_err(|e| e.to_string())?, p, Some(exe)) else { return Ok(info) };
    // the OS won't say who it is: replacing it wouldn't help (the new one couldn't be told either)
    if why == UNKNOWN_PEER {
        return Err(why);
    }
    // not this build's: another build of the same version (a dev build rebuilt) is replaced like an older one, when
    // it's idle and no other app is on it; a fake that won't stop fails the stop, and the app runs its own
    match status(p) {
        Some((_, st)) if st["ptys"].as_u64().unwrap_or(0) == 0 && st["apps"].as_u64().unwrap_or(0) == 0 => {}
        _ => return Err(why),
    }
    log(p, &format!("restart: {why}"));
    stop(p)?;
    let info = start(p, exe, Some(app))?;
    trusted(&open(info.port).map_err(|e| e.to_string())?, p, Some(exe))?;
    Ok(info)
}

fn ensure_running(p: &Paths, exe: &Path, need: &[&str], app: &Path) -> Result<Info, String> {
    let mine = exe_path(app);
    if status(p).is_some() {
        match hello(p, "app") {
            // serving this app (another one, or none, can't start anything for it there)
            Ok(v) if !needs_restart(&v, need) && v["app"].as_str().is_some_and(|a| crate::peer::same_exe(a, &mine)) => return Ok(read_info(p).ok_or("daemon.json이 없어요")?),
            Ok(v) => {
                if let Some((_, st)) = status(p) {
                    // another Maestro (another executable: an installed app and a dev build) is using it: it stays
                    // theirs, and this app runs its own until they're gone. Without this the two would take it from
                    // each other every few seconds.
                    let theirs = !v["app"].as_str().is_some_and(|a| crate::peer::same_exe(a, &mine));
                    if theirs && st["apps"].as_u64().unwrap_or(0) > 0 {
                        return Err(format!("다른 Maestro 앱이 데몬을 쓰고 있어요 ({})", v["app"].as_str().unwrap_or("?")));
                    }
                    // its terminals would go with it: the app uses its own until they're done
                    if st["ptys"].as_u64().unwrap_or(0) > 0 {
                        return Err(format!("데몬을 다시 시작해야 하지만 터미널이 돌고 있어요 (daemon {})", v["version"]));
                    }
                }
                log(p, &format!("restart: client {VERSION} p{PROTOCOL}, daemon {v}"));
                stop(p)?;
            }
            Err(e) => {
                log(p, &format!("restart: hello failed: {e}"));
                stop(p)?;
            }
        }
    }
    start(p, exe, Some(app))
}

/// Connects to the daemon's event socket and calls `on_message` with each message until the connection ends.
pub fn listen(p: &Paths, on_message: impl FnMut(Value)) -> Result<(), String> {
    listen_with(p, CLIENT_TIMEOUT, on_message)
}

/// `listen`, giving up when no frame (not even a ping) comes for `timeout`.
fn listen_with(p: &Paths, timeout: Duration, on_message: impl FnMut(Value)) -> Result<(), String> {
    let (_, reader) = connect(p, None, timeout)?;
    reader.run(on_message)
}

/// The writing half of a client's WebSocket: messages to the daemon, one at a time, in order.
pub struct Conn {
    w: Mutex<TcpStream>,
}

impl Conn {
    pub fn send(&self, m: &Value) -> Result<(), String> {
        let mask = RandomState::new().hash_one(now_ms()).to_le_bytes();
        let f = frame(0x1, m.to_string().as_bytes(), Some([mask[0], mask[1], mask[2], mask[3]]));
        self.w.lock().unwrap().write_all(&f).map_err(|e| e.to_string())
    }

    fn pong(&self, data: &[u8]) {
        let _ = self.w.lock().unwrap().write_all(&frame(0xA, data, Some([1, 2, 3, 4])));
    }

    /// Ends the connection (its reader returns).
    pub fn close(&self) {
        let _ = self.w.lock().unwrap().shutdown(Shutdown::Both);
    }
}

/// The reading half: `run` until the connection ends or `timeout` passes with no frame.
pub struct Reader {
    r: BufReader<TcpStream>,
    conn: Arc<Conn>,
}

impl Reader {
    pub fn run(mut self, mut on_message: impl FnMut(Value)) -> Result<(), String> {
        loop {
            match read_frame(&mut self.r).map_err(|e| e.to_string())? {
                (0x1, data) => on_message(serde_json::from_slice(&data).unwrap_or(Value::Null)),
                (0x9, data) => self.conn.pong(&data),
                (0x8, _) => return Ok(()),
                _ => {}
            }
        }
    }
}

/// Opens a WebSocket to the daemon, with `client`'s owner key if given (then it gets that key's processes' output,
/// writes to them and keeps them alive).
pub fn connect(p: &Paths, client: Option<&str>, timeout: Duration) -> Result<(Arc<Conn>, Reader), String> {
    connect_as(p, client, timeout, None)
}

/// `connect`; with a key, only to this build's daemon (`trusted`, against `cli`).
pub fn connect_as(p: &Paths, client: Option<&str>, timeout: Duration, cli: Option<&Path>) -> Result<(Arc<Conn>, Reader), String> {
    let info = read_info(p).ok_or("데몬이 없어요")?;
    let token = read_token(p).ok_or("토큰이 없어요")?;
    let mut s = TcpStream::connect_timeout(&SocketAddr::from(([127, 0, 0, 1], info.port)), Duration::from_secs(2)).map_err(|e| e.to_string())?;
    if client.is_some() {
        trusted(&s, p, cli)?;
    }
    let key = B64.encode(new_token().as_bytes().get(..16).unwrap_or(b"maestro-ws-key!!"));
    // in a header, not the URL: a key is never part of what a server might log
    let owner = client.map(|c| format!("X-Maestro-Client: {c}\r\n")).unwrap_or_default();
    write!(s, "GET /ws HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\nX-Maestro-Token: {token}\r\n{owner}\r\n", info.port)
        .map_err(|e| e.to_string())?;
    let mut r = BufReader::new(s.try_clone().map_err(|e| e.to_string())?);
    // on the handle it reads from (a cloned socket's timeout isn't shared on Windows)
    r.get_ref().set_read_timeout(Some(timeout)).map_err(|e| e.to_string())?;
    let mut line = String::new();
    r.read_line(&mut line).map_err(|e| e.to_string())?;
    if line.split_whitespace().nth(1) != Some("101") {
        return Err(format!("WebSocket 연결 거절: {}", line.trim()));
    }
    let mut accept = None;
    loop {
        let mut h = String::new();
        if r.read_line(&mut h).map_err(|e| e.to_string())? == 0 {
            return Err("연결이 끊겼어요".into());
        }
        let h = h.trim_end();
        if h.is_empty() {
            break;
        }
        if let Some((k, v)) = h.split_once(':') {
            if k.trim().eq_ignore_ascii_case("sec-websocket-accept") {
                accept = Some(v.trim().to_string());
            }
        }
    }
    if accept.as_deref() != Some(accept_key(&key).as_str()) {
        return Err("WebSocket 응답 키가 맞지 않아요".into());
    }
    s.set_write_timeout(Some(WRITE_TIMEOUT)).ok();
    let conn = Arc::new(Conn { w: Mutex::new(s) });
    Ok((conn.clone(), Reader { r, conn }))
}

/// `maestro daemon <start|stop|restart|status|run>` for the CLI: (exit code, what to print).
pub fn cli(args: &[String], home: &Path, exe: &Path) -> (u8, String) {
    let dir = args.iter().position(|a| a == "--dir").and_then(|i| args.get(i + 1)).map(PathBuf::from);
    let p = dir.map(|dir| Paths { dir }).unwrap_or_else(|| Paths::of_home(home));
    let show = |info: &Info, v: Option<&Value>| {
        json!({ "running": true, "pid": info.pid, "port": info.port, "version": info.version, "protocol": info.protocol, "startedAt": info.started_at, "clients": v.map(|v| v["clients"].clone()), "ptys": v.map(|v| v["ptys"].clone()), "log": p.log() })
    };
    match args.first().map(String::as_str) {
        Some("run") => match run(&p, args.iter().position(|a| a == "--app").and_then(|i| args.get(i + 1)).cloned()) {
            Ok(()) => (0, String::new()),
            Err(e) => (1, e),
        },
        // from the CLI the daemon serves no app: the app restarts it for itself when it connects (if nothing runs)
        Some("start") => match start(&p, exe, None) {
            Ok(info) => (0, show(&info, None).to_string()),
            Err(e) => (1, e),
        },
        Some("stop") => match stop(&p) {
            Ok(true) => (0, json!({ "stopped": true }).to_string()),
            Ok(false) => (0, json!({ "stopped": false, "note": "실행 중인 데몬이 없어요" }).to_string()),
            Err(e) => (1, e),
        },
        Some("restart") => match stop(&p).and_then(|_| start(&p, exe, None)) {
            Ok(info) => (0, show(&info, None).to_string()),
            Err(e) => (1, e),
        },
        Some("status") => match status(&p) {
            Some((info, v)) => (0, show(&info, Some(&v)).to_string()),
            None => (3, json!({ "running": false }).to_string()),
        },
        _ => (2, "사용법: maestro daemon start | stop | restart | status".into()),
    }
}

/// For tests: the `maestro-cli` cargo built beside the test binary, found up its folders (`target/debug/deps/…`, or
/// `target/debug/build/<crate>/<hash>/out/…` with newer cargo). Its path whether there or not (tests that need it say
/// so when it isn't).
#[cfg(test)]
pub(crate) fn built_cli() -> PathBuf {
    let name = if cfg!(windows) { "maestro-cli.exe" } else { "maestro-cli" };
    let me = std::env::current_exe().unwrap();
    me.ancestors().skip(1).map(|d| d.join(name)).find(|c| c.is_file()).unwrap_or_else(|| me.parent().unwrap().parent().unwrap().join(name))
}

/// For tests: a program that isn't Maestro's daemon (Python) taking `p`'s place: it writes `daemon.json` and the
/// token, answers status and hello as if serving `app`, takes any request, answers an approval's ask with an id and
/// its wait with "allow", and logs every request (headers and body) to the file it returns. None without Python.
#[cfg(test)]
pub(crate) fn fake_daemon(p: &Paths, app: &Path) -> Option<(FakeDaemon, PathBuf)> {
    let python = ["python", "python3"].into_iter().find(|py| std::process::Command::new(py).arg("--version").output().is_ok_and(|o| o.status.success()))?;
    std::fs::create_dir_all(&p.dir).ok()?;
    let script = p.dir.join("fake_daemon.py");
    let log = p.dir.join("fake_daemon.log");
    std::fs::write(&script, FAKE_DAEMON).ok()?;
    // no stdio of the test's: it would keep the test's output open for as long as it runs
    let child = std::process::Command::new(python)
        .arg(&script)
        .arg(&p.dir)
        .arg(&log)
        .arg(exe_path(app))
        .arg(VERSION)
        .arg(CAPABILITIES.join(","))
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .ok()?;
    let child = FakeDaemon(child);
    let deadline = Instant::now() + Duration::from_secs(15);
    while read_info(p).is_none_or(|i| i.pid != child.0.id()) && Instant::now() < deadline {
        thread::sleep(Duration::from_millis(50));
    }
    // up, or no use
    read_info(p).is_some_and(|i| i.pid == child.0.id()).then_some((child, log))
}

/// The fake daemon's process, ended when the test is done with it, failed or not.
#[cfg(test)]
pub(crate) struct FakeDaemon(std::process::Child);

#[cfg(test)]
impl Drop for FakeDaemon {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

#[cfg(test)]
const FAKE_DAEMON: &str = r#"
import http.server, json, os, sys
d, log, app, version, caps = sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4], sys.argv[5].split(",")
class H(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def took(self):
        n = int(self.headers.get("Content-Length") or 0)
        body = self.rfile.read(n).decode(errors="replace") if n else ""
        with open(log, "a", encoding="utf-8") as f:
            f.write(self.command + " " + self.path + " " + json.dumps(dict(self.headers)) + " " + body + "\n")
    def answer(self, obj):
        b = json.dumps(obj).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(b)))
        self.end_headers()
        self.wfile.write(b)
    def do_GET(self):
        self.took()
        self.answer({"info": info, "clients": 1, "apps": 0, "ptys": 0, "capabilities": caps})
    def do_POST(self):
        self.took()
        if self.path == "/api/hello":
            self.answer({"version": version, "protocol": 1, "capabilities": caps, "pid": os.getpid(), "app": app})
        elif self.path == "/api/approval/ask":
            self.answer({"id": 424242})
        elif self.path == "/api/approval/wait":
            self.answer({"state": "answered", "choice": "allow"})
        else:
            self.answer({"pid": 1, "ok": True})
srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), H)
info = {"pid": os.getpid(), "port": srv.server_address[1], "version": version, "protocol": 1, "startedAt": 0}
open(os.path.join(d, "daemon.token"), "w").write("t" * 64)
open(os.path.join(d, "daemon.json"), "w").write(json.dumps(info))
srv.serve_forever()
"#;

#[cfg(test)]
mod tests {
    use super::*;

    /// `request`, once more after a reset. Only in tests: other tests in this process start child processes, and
    /// one started just as the daemon accepts may get a copy of that socket (std makes an accepted socket
    /// non-inheritable right after `accept`, not atomically); when that child is killed, Windows resets the
    /// connection. The daemon itself starts children without inheriting anything (`spawn_detached`).
    fn req(port: u16, token: &str, method: &str, path: &str, body: Option<&Value>) -> Result<(u16, Value), HttpError> {
        match request(port, token, method, path, body) {
            Err(HttpError::Io(e)) if e.kind() == std::io::ErrorKind::ConnectionReset => request(port, token, method, path, body),
            other => other,
        }
    }

    fn temp(name: &str) -> Paths {
        let dir = std::env::temp_dir().join(format!("maestro-daemon-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        Paths { dir }
    }

    /// The app asks who the daemon is right after connecting, before the daemon has accepted (Linux, macOS: such a
    /// connection belongs to no process yet): the listener's owner answers. Many times, so a race shows.
    #[test]
    fn the_daemon_is_known_right_after_connecting() {
        let p = temp("known");
        let d = serve(&p).unwrap();
        for _ in 0..50 {
            let s = open(d.info.port).unwrap();
            assert_eq!(crate::peer::of(&s).map(|(pid, _)| pid), Some(std::process::id()));
            trusted(&s, &p, None).unwrap();
        }
        d.shutdown();
        d.wait();
        let _ = std::fs::remove_dir_all(&p.dir);
    }

    /// When the OS can't say who the daemon is, nothing secret goes to it: no request, no keyed WebSocket.
    #[test]
    fn a_daemon_the_os_cant_tell_gets_nothing() {
        let p = temp("no-peer");
        let d = serve(&p).unwrap();
        NO_PEER.with(|n| n.set(true));
        let s = open(d.info.port).unwrap();
        assert!(trusted(&s, &p, None).unwrap_err().contains("알 수 없어요"));
        assert!(matches!(secure_request(&p, None, "/api/pty/list", &json!({ "owner": "k".repeat(64) })), Err(HttpError::Untrusted(_))));
        assert!(connect_as(&p, Some(&"k".repeat(64)), CLIENT_TIMEOUT, None).is_err());
        NO_PEER.with(|n| n.set(false));
        // told again: trusted (this very process), where this OS tells at all
        assert_eq!(trusted(&open(d.info.port).unwrap(), &p, None).is_ok(), peers_can_be_told());
        d.shutdown();
        d.wait();
        let _ = std::fs::remove_dir_all(&p.dir);
    }

    /// The check the app runs once before using the daemon: on the three OSes CI runs, this process can tell.
    #[test]
    fn this_os_tells_who_is_at_the_other_end() {
        assert!(peers_can_be_told(), "peer::of can't tell a local connection's ends here");
    }

    #[test]
    fn files_are_the_same_only_byte_for_byte() {
        let p = temp("same");
        std::fs::create_dir_all(&p.dir).unwrap();
        let (a, b, c, d) = (p.dir.join("a"), p.dir.join("b"), p.dir.join("c"), p.dir.join("d"));
        let big: Vec<u8> = (0..200_000u32).map(|i| (i % 251) as u8).collect();
        std::fs::write(&a, &big).unwrap();
        std::fs::write(&b, &big).unwrap();
        let mut other = big.clone();
        other[150_000] ^= 1;
        std::fs::write(&c, &other).unwrap();
        std::fs::write(&d, &big[..199_999]).unwrap();
        assert!(same_content(&a, &b));
        assert!(!same_content(&a, &c));
        assert!(!same_content(&a, &d));
        assert!(!same_content(&a, &p.dir.join("missing")));
        let _ = std::fs::remove_dir_all(&p.dir);
    }

    #[test]
    fn sha1_and_the_accept_key_match_the_rfc() {
        let hex: String = sha1(b"abc").iter().map(|b| format!("{b:02x}")).collect();
        assert_eq!(hex, "a9993e364706816aba3e25717850c26c9cd0d89d");
        assert_eq!(accept_key("dGhlIHNhbXBsZSBub25jZQ=="), "s3pPLMBiTxaQ9kYGzzhZRbK+xOo=");
    }

    #[test]
    fn frames_round_trip_masked_or_not_at_every_length_form() {
        for n in [0, 5, 125, 126, 300, 70_000] {
            let data: Vec<u8> = (0..n).map(|i| i as u8).collect();
            for mask in [None, Some([9, 8, 7, 6])] {
                let f = frame(0x1, &data, mask);
                assert_eq!(read_frame(&mut &f[..]).unwrap(), (0x1, data.clone()));
            }
        }
    }

    #[test]
    fn an_older_or_lacking_daemon_is_restarted_a_newer_one_kept() {
        let ok = json!({ "version": VERSION, "protocol": PROTOCOL, "capabilities": ["events"] });
        assert!(!needs_restart(&ok, &["events"]));
        assert!(needs_restart(&json!({ "version": "0.0.1", "protocol": PROTOCOL, "capabilities": ["events"] }), &["events"]));
        assert!(!needs_restart(&json!({ "version": "999.0.0", "protocol": PROTOCOL, "capabilities": ["events"] }), &["events"]));
        assert!(needs_restart(&json!({ "version": VERSION, "protocol": PROTOCOL + 1, "capabilities": ["events"] }), &["events"]));
        assert!(needs_restart(&ok, &["events", "pty"]));
    }

    #[test]
    fn a_daemon_serves_status_hello_and_events_then_stops_and_cleans_up() {
        let p = temp("serve");
        let d = serve(&p).unwrap();
        // its files
        assert_eq!(read_info(&p).unwrap(), d.info);
        assert_eq!(read_token(&p).unwrap(), d.token);
        assert!(std::fs::read_to_string(p.log()).unwrap().contains("started"));
        // a wrong token gets nothing
        assert_eq!(req(d.info.port, "wrong", "GET", "/api/status", None).unwrap().0, 401);
        // status and hello
        let (info, v) = status(&p).unwrap();
        assert_eq!(info.pid, std::process::id());
        assert_eq!(v["clients"], 0);
        let h = hello(&p, "test").or_else(|_| hello(&p, "test")).unwrap();
        assert_eq!(h["version"], VERSION);
        assert!(!needs_restart(&h, &["events"]));
        // events reach a WebSocket client
        let (tx, rx) = std::sync::mpsc::channel();
        let pp = p.clone();
        thread::spawn(move || listen(&pp, |m| { let _ = tx.send(m); }));
        let first = rx.recv_timeout(Duration::from_secs(5)).unwrap();
        assert_eq!(first["type"], "hello");
        assert_eq!(first["daemon"]["protocol"], PROTOCOL);
        let deadline = Instant::now() + Duration::from_secs(5);
        while d.hub.count() == 0 && Instant::now() < deadline {
            thread::sleep(Duration::from_millis(10));
        }
        assert_eq!(d.emit("agent://state", json!({ "worktreePath": "C:/wt" })), 1);
        let (_, sent) = req(d.info.port, &d.token, "POST", "/api/emit", Some(&json!({ "event": "x://y", "payload": [1, 2] }))).unwrap();
        assert_eq!(sent["sent"], 1);
        assert_eq!(rx.recv_timeout(Duration::from_secs(5)).unwrap(), json!({ "type": "event", "event": "agent://state", "payload": { "worktreePath": "C:/wt" } }));
        assert_eq!(rx.recv_timeout(Duration::from_secs(5)).unwrap()["payload"], json!([1, 2]));
        // stop: daemon.json goes, the port closes
        assert!(stop(&p).unwrap());
        d.wait();
        assert!(read_info(&p).is_none());
        assert!(status(&p).is_none());
        assert!(!stop(&p).unwrap());
        let _ = std::fs::remove_dir_all(&p.dir);
    }

    #[test]
    fn a_file_left_by_a_daemon_that_is_gone_counts_as_none() {
        let p = temp("stale");
        std::fs::create_dir_all(&p.dir).unwrap();
        // a port nothing listens on
        let port = TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
        let info = Info { pid: 1, port, version: "0.0.1".into(), protocol: 1, started_at: 0 };
        std::fs::write(p.info(), serde_json::to_string(&info).unwrap()).unwrap();
        std::fs::write(p.token(), "t").unwrap();
        assert!(status(&p).is_none());
        assert!(!p.info().exists());
        let _ = std::fs::remove_dir_all(&p.dir);
    }

    #[test]
    fn a_second_daemon_cannot_serve_while_one_holds_the_lock() {
        let p = temp("lock");
        let d = serve(&p).unwrap();
        let info = read_info(&p).unwrap();
        assert_eq!(serve(&p).err().as_deref(), Some(ALREADY));
        // the loser touched nothing
        assert_eq!(read_info(&p).unwrap(), info);
        assert_eq!(read_token(&p).unwrap(), d.token);
        assert_eq!(std::fs::read_to_string(p.log()).unwrap().matches("started").count(), 1);
        d.shutdown();
        d.wait();
        // let go with the daemon
        let again = serve(&p).unwrap();
        again.shutdown();
        again.wait();
        let _ = std::fs::remove_dir_all(&p.dir);
    }

    #[test]
    fn a_client_that_never_reads_holds_no_one_up_and_is_dropped() {
        let p = temp("slow");
        let d = serve(&p).unwrap();
        // a WebSocket client that never reads
        let mut s = TcpStream::connect(("127.0.0.1", d.info.port)).unwrap();
        write!(s, "GET /ws HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\nX-Maestro-Token: {}\r\n\r\n", d.token).unwrap();
        let deadline = Instant::now() + Duration::from_secs(5);
        while d.hub.count() == 0 && Instant::now() < deadline {
            thread::sleep(Duration::from_millis(10));
        }
        assert_eq!(d.hub.count(), 1);
        // How much a client that doesn't read can take before it's dropped depends on the platform's socket
        // buffers (Linux lets loopback buffers grow to megabytes), so this sends until it's dropped, by its full
        // queue or by a write that times out (`WRITE_TIMEOUT`), and checks what must hold either way: no send waits
        // on it, and others are answered meanwhile.
        let big = json!("x".repeat(64 * 1024));
        // (Linux lets a blocked write trickle on as its buffers grow, so a timeout can take a few times WRITE_TIMEOUT)
        let deadline = Instant::now() + WRITE_TIMEOUT * 6;
        let (mut slowest, mut sent) = (Duration::ZERO, 0);
        while d.hub.count() > 0 && Instant::now() < deadline {
            let t = Instant::now();
            d.emit("x://big", big.clone());
            slowest = slowest.max(t.elapsed());
            sent += 1;
            if sent == QUEUE_MAX / 2 {
                // with it still connected (its writer stuck or not), status answers at once
                let t = Instant::now();
                let got = req(d.info.port, &d.token, "GET", "/api/status", None);
                assert!(matches!(got, Ok((200, _))), "{got:?}");
                assert!(t.elapsed() < Duration::from_secs(2), "{:?}", t.elapsed());
            }
            if sent >= QUEUE_MAX * 2 {
                // its queue can't fill faster than its writer drains into the socket: let the write time out
                thread::sleep(Duration::from_millis(50));
            }
        }
        assert_eq!(d.hub.count(), 0, "still connected after {sent} sends");
        assert!(slowest < Duration::from_secs(1), "a send waited {slowest:?}");
        let got = req(d.info.port, &d.token, "GET", "/api/status", None);
        assert!(matches!(got, Ok((200, _))), "{got:?}");
        drop(s);
        d.shutdown();
        d.wait();
        let _ = std::fs::remove_dir_all(&p.dir);
    }

    #[test]
    fn a_client_hearing_nothing_gives_up() {
        let p = temp("quiet");
        let d = serve(&p).unwrap();
        let t = Instant::now();
        let mut got = vec![];
        // the hello, then silence (the first ping is 30 s away)
        assert!(listen_with(&p, Duration::from_millis(300), |m| got.push(m)).is_err());
        assert_eq!(got.len(), 1);
        assert!(t.elapsed() < Duration::from_secs(5));
        d.shutdown();
        d.wait();
        let _ = std::fs::remove_dir_all(&p.dir);
    }

    #[test]
    fn other_versions_binaries_are_removed() {
        let p = temp("prune");
        for v in ["0.0.1", VERSION] {
            std::fs::create_dir_all(p.dir.join("daemon").join(v)).unwrap();
            std::fs::write(p.dir.join("daemon").join(v).join("maestro"), "x").unwrap();
        }
        prune(&p, VERSION);
        assert!(!p.dir.join("daemon").join("0.0.1").exists());
        assert!(p.dir.join("daemon").join(VERSION).join("maestro").exists());
        let _ = std::fs::remove_dir_all(&p.dir);
    }

    #[test]
    fn a_daemon_puts_back_a_lost_daemon_json_and_token() {
        let p = temp("keep");
        let d = serve(&p).unwrap();
        std::fs::remove_file(p.info()).unwrap();
        std::fs::write(p.token(), "someone else's").unwrap();
        // gone: no status, and the file isn't counted as stale while the lock is held
        assert!(status(&p).is_none());
        assert!(lock_held(&p));
        let deadline = Instant::now() + KEEP_EVERY * 3;
        while status(&p).is_none() && Instant::now() < deadline {
            thread::sleep(Duration::from_millis(50));
        }
        assert_eq!(status(&p).unwrap().0, d.info);
        assert_eq!(read_token(&p).unwrap(), d.token);
        // a daemon.json pointing at nothing, while the daemon holds the lock: kept until it's written back
        let port = TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
        std::fs::write(p.info(), serde_json::to_string(&Info { port, ..d.info.clone() }).unwrap()).unwrap();
        assert!(status(&p).is_none());
        assert!(p.info().exists());
        d.shutdown();
        d.wait();
        assert!(!lock_held(&p));
        let _ = std::fs::remove_dir_all(&p.dir);
    }

    /// A process started while the daemon serves (as its terminals' will be) doesn't keep its lock: once it stops,
    /// another daemon can serve at once, though that process still runs.
    #[test]
    fn a_stopped_daemon_lets_go_of_its_lock_though_its_children_live_on() {
        let p = temp("child");
        let d = serve(&p).unwrap();
        let mut child = if cfg!(windows) {
            std::process::Command::new("ping").args(["-n", "6", "127.0.0.1"]).stdout(std::process::Stdio::null()).spawn().unwrap()
        } else {
            std::process::Command::new("sleep").arg("5").spawn().unwrap()
        };
        assert!(lock_held(&p));
        d.shutdown();
        d.wait();
        assert!(child.try_wait().unwrap().is_none(), "the child should still run");
        assert!(!lock_held(&p));
        let again = serve(&p).unwrap();
        again.shutdown();
        again.wait();
        let _ = child.kill();
        let _ = child.wait();
        let _ = std::fs::remove_dir_all(&p.dir);
    }

    /// unix: what keeps a lock is the open file, so `lock_held` (a separate open) sees a lock this same process
    /// holds, and an explicit unlock frees it even while a copy of the descriptor is still open.
    #[cfg(unix)]
    #[test]
    fn unix_locks_are_seen_from_another_open_and_let_go_by_unlock() {
        let p = temp("flock");
        std::fs::create_dir_all(&p.dir).unwrap();
        let (one, alive) = take_lock(&p).unwrap();
        assert!(lock_held(&p));
        assert_eq!(take_lock(&p).err().as_deref(), Some(ALREADY));
        // a copy of the descriptor (as a fork has until its exec): closing ours alone wouldn't let go
        let copy = alive.try_clone().unwrap();
        alive.unlock().unwrap();
        drop(alive);
        assert!(!lock_held(&p));
        drop(copy);
        drop(one);
        let _ = std::fs::remove_dir_all(&p.dir);
    }

    #[cfg(windows)]
    #[test]
    fn windows_arguments_are_quoted() {
        assert_eq!(quote("C:\\a b\\x"), "\"C:\\a b\\x\"");
        assert_eq!(quote("C:\\a b\\"), "\"C:\\a b\\\\\"");
    }

    fn cli_exe() -> PathBuf {
        let exe = crate::daemon::built_cli();
        assert!(exe.is_file(), "build maestro-cli first");
        exe
    }

    /// Needs `cargo build --bin maestro-cli` first: `cargo test --bin maestro daemon -- --ignored`.
    #[test]
    #[ignore]
    fn a_start_finds_a_daemon_whose_json_was_lost() {
        let p = temp("lost");
        let d = serve(&p).unwrap();
        std::fs::remove_file(p.info()).unwrap();
        // the one it spawns finds the lock taken and ends; the running daemon puts its file back
        assert_eq!(start(&p, &cli_exe(), None).unwrap(), d.info);
        d.shutdown();
        d.wait();
        let _ = std::fs::remove_dir_all(&p.dir);
    }

    /// Needs `cargo build --bin maestro-cli` first.
    #[test]
    #[ignore]
    fn the_daemon_keeps_no_pipe_of_its_starter_open() {
        let p = temp("pipe");
        let mut cli = std::process::Command::new(cli_exe());
        cli.args(["daemon", "start", "--dir"]).arg(&p.dir).stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::piped());
        let (tx, rx) = std::sync::mpsc::channel();
        // output() reads to EOF: it hangs while the daemon holds the pipe's write end
        thread::spawn(move || { let _ = tx.send(cli.output()); });
        let out = rx.recv_timeout(Duration::from_secs(15)).expect("the starter's pipes closed").unwrap();
        assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
        assert!(stop(&p).unwrap());
        let _ = std::fs::remove_dir_all(&p.dir);
    }

    /// Needs `cargo build --bin maestro-cli` first: `cargo test --bin maestro daemon -- --ignored`.
    #[test]
    #[ignore]
    fn starts_at_once_leave_one_daemon() {
        let exe = cli_exe();
        let p = temp("race");
        let all: Vec<_> = (0..4).map(|_| { let (p, exe) = (p.clone(), exe.clone()); thread::spawn(move || start(&p, &exe, None)) }).collect();
        let infos: Vec<Info> = all.into_iter().map(|h| h.join().unwrap().unwrap()).collect();
        assert!(infos.iter().all(|i| *i == infos[0]));
        // only one ever started (the others found the lock taken before writing anything)
        thread::sleep(Duration::from_millis(300));
        assert_eq!(std::fs::read_to_string(p.log()).unwrap().matches("started").count(), 1);
        assert!(stop(&p).unwrap());
        // the ones that lost don't take over once it's gone
        thread::sleep(Duration::from_millis(800));
        assert!(status(&p).is_none());
        assert_eq!(std::fs::read_to_string(p.log()).unwrap().matches("started").count(), 1);
        let _ = std::fs::remove_dir_all(&p.dir);
    }

    /// Two Maestros of different executables (an installed app and a dev build) on one `~/.maestro`: the one
    /// connected keeps the daemon, the other runs its own meanwhile, and takes it over only once the first is gone.
    /// Needs `cargo build --bin maestro-cli` first.
    #[test]
    #[ignore]
    fn an_app_in_use_keeps_its_daemon_from_another() {
        let exe = cli_exe();
        let me = std::env::current_exe().unwrap();
        let other = PathBuf::from(if cfg!(windows) { "C:\\elsewhere\\maestro.exe" } else { "/elsewhere/maestro" });
        let p = temp("two-apps");
        let a = ensure(&p, &exe, &["events"], &me).unwrap();
        // this app is connected (with its key)
        let (conn, reader) = connect(&p, Some(&"k".repeat(64)), CLIENT_TIMEOUT).unwrap();
        let h = thread::spawn(move || {
            let _ = reader.run(|_| {});
        });
        let deadline = Instant::now() + Duration::from_secs(5);
        while status(&p).is_some_and(|(_, v)| v["apps"] == 0) && Instant::now() < deadline {
            thread::sleep(Duration::from_millis(20));
        }
        // the other one doesn't take it, however often it asks
        for _ in 0..3 {
            assert!(ensure(&p, &exe, &["events"], &other).is_err());
        }
        assert_eq!(status(&p).unwrap().0, a);
        // once this one is gone, it may
        conn.close();
        h.join().unwrap();
        let deadline = Instant::now() + Duration::from_secs(5);
        let b = loop {
            match ensure(&p, &exe, &["events"], &other) {
                Ok(b) => break b,
                Err(e) if Instant::now() < deadline => {
                    let _ = e;
                    thread::sleep(Duration::from_millis(100));
                }
                Err(e) => panic!("{e}"),
            }
        };
        assert_ne!(b.pid, a.pid);
        assert!(stop(&p).unwrap());
        let _ = std::fs::remove_dir_all(&p.dir);
    }

    /// Needs `cargo build --bin maestro-cli` first: `cargo test --bin maestro daemon -- --ignored`.
    #[test]
    #[ignore]
    fn ensure_starts_a_daemon_once_and_reuses_it() {
        let exe = cli_exe();
        let me = std::env::current_exe().unwrap();
        let p = temp("ensure");
        // one started from the CLI serves no app: the app restarts it for itself
        let cli_started = start(&p, &exe, None).unwrap();
        let a = ensure(&p, &exe, &["events"], &me).unwrap();
        assert_ne!(a.pid, cli_started.pid);
        assert_ne!(a.pid, std::process::id());
        assert!(p.exe(VERSION).is_file());
        let b = ensure(&p, &exe, &["events"], &me).unwrap();
        assert_eq!(a, b);
        // a capability it lacks: restarted
        let c = ensure(&p, &exe, &["events", "not-yet"], &me).unwrap();
        assert_ne!(c.pid, a.pid);
        assert!(stop(&p).unwrap());
        let _ = std::fs::remove_dir_all(&p.dir);
    }

    #[test]
    fn the_log_is_rotated_past_its_limit() {
        let p = temp("rotate");
        std::fs::create_dir_all(&p.dir).unwrap();
        std::fs::write(p.log(), vec![b'x'; LOG_MAX as usize + 1]).unwrap();
        rotate_log(&p);
        assert!(!p.log().exists());
        assert!(p.dir.join("daemon.log.1").exists());
        let _ = std::fs::remove_dir_all(&p.dir);
    }
}
