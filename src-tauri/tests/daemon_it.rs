//! The daemon from the outside (issue #72; docs/architecture/daemon.md "확인한 것"): the built `maestro` CLI starts a
//! real daemon in a temporary `--dir`, and this test talks to it as the app and other clients will, over plain
//! TCP, with nothing shared with the daemon's code. It checks the files it leaves, the token, `status`, `hello`,
//! `emit` reaching a WebSocket client, a restart (new pid, new token, the old client cut off and a new one taking
//! events again) and `stop` cleaning up.
//!
//! Later steps add their own checks against the same harness (approvals, step 5: the last test).

use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpStream;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Duration;

const CLI: &str = env!("CARGO_BIN_EXE_maestro-cli");

/// A daemon of its own in a temporary folder, stopped (and the folder removed) when dropped.
struct Harness {
    dir: PathBuf,
}

impl Harness {
    fn new(name: &str) -> Harness {
        let dir = std::env::temp_dir().join(format!("maestro-daemon-it-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        Harness { dir }
    }

    /// `maestro daemon <cmd> --dir <dir>`: (exit code, its JSON output). Read through a pipe: the daemon `start`
    /// leaves running inherits no handles, so the pipe ends when the CLI does.
    fn cli(&self, cmd: &str) -> (i32, Value) {
        self.cli_with(&[cmd], &[])
    }

    /// `maestro daemon <args…> --dir <dir>` with `env` set (a daemon it starts inherits it).
    fn cli_with(&self, args: &[&str], env: &[(&str, &str)]) -> (i32, Value) {
        let out = Command::new(CLI).arg("daemon").args(args).arg("--dir").arg(&self.dir).envs(env.iter().copied()).output().expect("maestro-cli runs");
        let text = String::from_utf8_lossy(&out.stdout);
        (out.status.code().unwrap_or(-1), serde_json::from_str(text.trim()).unwrap_or(Value::Null))
    }

    fn info(&self) -> Value {
        serde_json::from_str(&std::fs::read_to_string(self.dir.join("daemon.json")).expect("daemon.json")).unwrap()
    }

    fn token(&self) -> String {
        std::fs::read_to_string(self.dir.join("daemon.token")).expect("daemon.token").trim().to_string()
    }

    fn port(&self) -> u16 {
        self.info()["port"].as_u64().unwrap() as u16
    }
}

impl Drop for Harness {
    fn drop(&mut self) {
        let _ = self.cli("stop");
        // the copy it ran from may stay locked a moment on Windows
        for _ in 0..20 {
            if std::fs::remove_dir_all(&self.dir).is_ok() || !self.dir.exists() {
                break;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
    }
}

/// One HTTP/1.1 request: (status, body as JSON or Null).
fn http(port: u16, token: &str, method: &str, path: &str, body: Option<&Value>) -> (u16, Value) {
    let mut s = TcpStream::connect(("127.0.0.1", port)).expect("daemon answers");
    s.set_read_timeout(Some(Duration::from_secs(10))).unwrap();
    let body = body.map(|b| b.to_string()).unwrap_or_default();
    write!(s, "{method} {path} HTTP/1.1\r\nHost: 127.0.0.1\r\nX-Maestro-Token: {token}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).unwrap();
    let mut raw = String::new();
    let _ = s.read_to_string(&mut raw);
    let status = raw.split_whitespace().nth(1).and_then(|c| c.parse().ok()).unwrap_or(0);
    let json = raw.split_once("\r\n\r\n").and_then(|(_, b)| serde_json::from_str(b.trim()).ok()).unwrap_or(Value::Null);
    (status, json)
}

/// A WebSocket client of the daemon (`GET /ws?token=`): text frames in, as JSON.
struct Ws {
    s: BufReader<TcpStream>,
}

impl Ws {
    fn connect(port: u16, token: &str) -> Result<Ws, String> {
        let mut s = TcpStream::connect(("127.0.0.1", port)).map_err(|e| e.to_string())?;
        s.set_read_timeout(Some(Duration::from_secs(10))).unwrap();
        write!(s, "GET /ws?token={token} HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n").map_err(|e| e.to_string())?;
        let mut r = BufReader::new(s);
        let mut line = String::new();
        r.read_line(&mut line).map_err(|e| e.to_string())?;
        if !line.contains(" 101 ") {
            return Err(line);
        }
        loop {
            line.clear();
            r.read_line(&mut line).map_err(|e| e.to_string())?;
            if line.trim().is_empty() {
                break;
            }
        }
        Ok(Ws { s: r })
    }

    /// The next text message (pings and other frames skipped); Err when the connection ends.
    fn next(&mut self) -> Result<Value, String> {
        loop {
            let mut head = [0u8; 2];
            self.s.read_exact(&mut head).map_err(|e| e.to_string())?;
            let op = head[0] & 0x0f;
            let mut len = (head[1] & 0x7f) as u64;
            if len == 126 {
                let mut b = [0u8; 2];
                self.s.read_exact(&mut b).map_err(|e| e.to_string())?;
                len = u16::from_be_bytes(b) as u64;
            } else if len == 127 {
                let mut b = [0u8; 8];
                self.s.read_exact(&mut b).map_err(|e| e.to_string())?;
                len = u64::from_be_bytes(b);
            }
            let mut data = vec![0u8; len as usize];
            self.s.read_exact(&mut data).map_err(|e| e.to_string())?;
            match op {
                0x1 => return serde_json::from_slice(&data).map_err(|e| e.to_string()),
                0x8 => return Err("closed".into()),
                _ => {}
            }
        }
    }

    /// The next message of type `event` named `name`.
    fn event(&mut self, name: &str) -> Value {
        loop {
            let m = self.next().expect("an event");
            if m["type"] == "event" && m["event"] == name {
                return m["payload"].clone();
            }
        }
    }
}

/// curl, where there is one.
fn curl() -> Option<PathBuf> {
    ["C:/Windows/System32/curl.exe", "/usr/bin/curl", "/bin/curl", "/usr/local/bin/curl", "/opt/homebrew/bin/curl"].iter().map(PathBuf::from).find(|p| p.is_file())
}

fn alive(port: u16) -> bool {
    TcpStream::connect_timeout(&std::net::SocketAddr::from(([127, 0, 0, 1], port)), Duration::from_millis(500)).is_ok()
}

fn wait_until(what: &str, mut f: impl FnMut() -> bool) {
    for _ in 0..100 {
        if f() {
            return;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    panic!("timed out waiting for {what}");
}

#[test]
fn a_daemon_from_start_to_stop_as_its_clients_see_it() {
    let h = Harness::new("life");
    // none yet: status says so with exit code 3
    let (code, st) = h.cli("status");
    assert_eq!((code, &st["running"]), (3, &json!(false)), "{st}");

    // start: its files, and the copy it runs from (not the CLI that started it)
    let (code, started) = h.cli("start");
    assert_eq!(code, 0, "{started}");
    assert_eq!(started["running"], true);
    let info = h.info();
    assert_eq!(info["pid"], started["pid"]);
    assert_eq!(info["port"], started["port"]);
    assert!(Path::new(&h.dir).join("daemon.lock").exists());
    let version = info["version"].as_str().unwrap();
    assert!(h.dir.join("daemon").join(version).is_dir());
    let (port, token) = (h.port(), h.token());
    assert!(token.len() >= 16);

    // the token is required
    assert_eq!(http(port, "wrong", "GET", "/api/status", None).0, 401);
    assert!(Ws::connect(port, "wrong").is_err());

    // status and hello: versions and capabilities both ways
    let (code, st) = http(port, &token, "GET", "/api/status", None);
    assert_eq!(code, 200);
    assert_eq!(st["info"]["pid"], info["pid"]);
    assert!(st["capabilities"].is_array());
    let (code, hello) = http(port, &token, "POST", "/api/hello", Some(&json!({ "version": version, "protocol": info["protocol"], "capabilities": [], "pid": std::process::id() })));
    assert_eq!(code, 200, "{hello}");
    assert_eq!(hello["version"], info["version"]);
    assert_eq!(hello["protocol"], info["protocol"]);

    // a WebSocket client: hello first, then what anyone emits
    let mut ws = Ws::connect(port, &token).unwrap();
    let first = ws.next().unwrap();
    assert_eq!(first["type"], "hello");
    assert_eq!(first["daemon"]["pid"], info["pid"]);
    let mut other = Ws::connect(port, &token).unwrap();
    other.next().unwrap();
    wait_until("two clients", || http(port, &token, "GET", "/api/status", None).1["clients"] == 2);
    let (code, _) = http(port, &token, "POST", "/api/emit", Some(&json!({ "event": "pty://data", "payload": { "path": "term:a", "data": "aGk=" } })));
    assert_eq!(code, 200);
    assert_eq!(ws.event("pty://data"), json!({ "path": "term:a", "data": "aGk=" }));
    assert_eq!(other.event("pty://data")["path"], "term:a");
    // a client that leaves is no longer counted
    drop(other);
    wait_until("one client", || http(port, &token, "GET", "/api/status", None).1["clients"] == 1);

    // restart: a new daemon (pid, token), the old client cut off, a new one gets events again
    let old_pid = info["pid"].clone();
    let (code, again) = h.cli("restart");
    assert_eq!(code, 0, "{again}");
    assert_ne!(again["pid"], old_pid);
    assert!(ws.next().is_err() || ws.next().is_err(), "the old connection ends");
    let (port2, token2) = (h.port(), h.token());
    assert_ne!(token2, token);
    let mut ws2 = Ws::connect(port2, &token2).unwrap();
    assert_eq!(ws2.next().unwrap()["daemon"]["pid"], again["pid"]);
    http(port2, &token2, "POST", "/api/emit", Some(&json!({ "event": "agent://state", "payload": { "path": "x", "state": "Idle" } })));
    assert_eq!(ws2.event("agent://state")["state"], "Idle");

    // a second start finds it and starts nothing new
    let (code, same) = h.cli("start");
    assert_eq!(code, 0);
    assert_eq!(same["pid"], again["pid"]);

    // stop: its files go and the port closes
    let (code, stopped) = h.cli("stop");
    assert_eq!((code, &stopped["stopped"]), (0, &json!(true)), "{stopped}");
    wait_until("the port to close", || !alive(port2));
    assert!(!h.dir.join("daemon.json").exists());
    assert_eq!(h.cli("status").0, 3);
    assert_eq!(h.cli("stop").1["stopped"], false);
}

/// Step 5: only the asker's executable with the asker's key answers a prompt the daemon keeps (over HTTP, once), not
/// the daemon's token alone (in a file agents can read too), nor another program (curl, or curl named like the
/// asker); the asker gets that answer. Nothing about it goes out on the WebSocket (what an agent asks stays hidden).
#[test]
fn a_prompt_in_the_daemon_is_answered_only_by_its_asker_and_never_broadcast() {
    let h = Harness::new("approval");
    assert_eq!(h.cli("start").0, 0);
    let (port, token) = (h.port(), h.token());
    let mut ws = Ws::connect(port, &token).unwrap();
    assert_eq!(ws.next().unwrap()["type"], "hello");
    let key = "the-asking-apps-own-key";
    let post = |route: &str, body: Value| http(port, &token, "POST", route, Some(&body));

    // the asker (today the app) puts it up
    let ask = json!({ "worktreePath": "C:/w", "toolName": "Bash", "toolInput": { "command": "rm x" }, "canAlways": true, "turnId": "t1", "toolCallId": "c1", "cliAnswer": true, "key": key });
    let (code, asked) = post("/api/approval/ask", ask);
    assert_eq!(code, 200, "{asked}");
    let id = asked["id"].as_u64().unwrap();
    let card = post("/api/approval/list", json!({ "key": key })).1[0].clone();
    assert_eq!(card["id"], id);
    assert_eq!(card["toolInput"]["command"], "rm x");
    assert!(card.get("key").is_none(), "the key never goes out");
    // not answered yet
    assert_eq!(post("/api/approval/wait", json!({ "id": id, "ms": 50, "key": key })).1["state"], "waiting");

    // the daemon's token alone (what an agent can read) answers nothing, sees nothing
    assert_eq!(post("/api/approval/answer", json!({ "id": id, "choice": "allow" })).0, 403);
    assert_eq!(post("/api/approval/answer", json!({ "id": id, "choice": "allow", "key": "guessed-key-0000000" })).0, 403);
    assert_eq!(post("/api/approval/list", json!({})).1, json!([]));
    assert_eq!(post("/api/approval/wait", json!({ "id": id, "ms": 50, "key": key })).1["state"], "waiting");

    // another program, even with the token and the key: curl, and a copy of curl named like the asker (this test's
    // own executable) in another folder. The daemon asks the OS who is at the other end (peer.rs).
    let answer = json!({ "id": id, "choice": "allow", "key": key }).to_string();
    if let Some(curl) = curl() {
        let by = |exe: &Path| {
            let out = Command::new(exe)
                .args(["-s", "-o", "-", "-w", "\n%{http_code}", "-m", "10", "-X", "POST", "-H", &format!("X-Maestro-Token: {token}"), "-H", "Content-Type: application/json", "--data-binary", &answer])
                .arg(format!("http://127.0.0.1:{port}/api/approval/answer"))
                .output();
            // "" when it couldn't run
            let Ok(out) = out else { return String::new() };
            String::from_utf8_lossy(&out.stdout).trim().rsplit('\n').next().unwrap_or("").to_string()
        };
        assert_eq!(by(&curl), "403", "curl answers nothing (an empty code: curl didn't run)");
        let me = std::env::current_exe().unwrap();
        let fake = h.dir.parent().unwrap().join(format!("{}-fake", h.dir.file_name().unwrap().to_string_lossy()));
        std::fs::create_dir_all(&fake).unwrap();
        let named_like_me = fake.join(me.file_name().unwrap());
        std::fs::copy(&curl, &named_like_me).unwrap();
        match by(&named_like_me).as_str() {
            // a copy that can't run here (a noexec temp folder) tells nothing
            "" => eprintln!("the copy of curl didn't run: that check skipped"),
            code => assert_eq!(code, "403", "a program named like the asker answers nothing"),
        }
        let _ = std::fs::remove_dir_all(&fake);
    } else {
        eprintln!("no curl here: the other-program checks skipped");
    }
    assert_eq!(post("/api/approval/wait", json!({ "id": id, "ms": 50, "key": key })).1["state"], "waiting");

    // the asker's own executable (here: this test), with the key, once
    assert_eq!(post("/api/approval/answer", json!({ "id": id, "choice": "deny", "key": key })).1["ok"], true);
    assert_eq!(post("/api/approval/answer", json!({ "id": id, "choice": "allow", "key": key })).1["ok"], false);
    assert_eq!(post("/api/approval/wait", json!({ "id": id, "key": key })).1, json!({ "state": "answered", "choice": "deny" }));

    // taken down: nothing waits any more
    assert_eq!(post("/api/approval/done", json!({ "id": id, "key": key })).1["answer"], "deny");
    assert_eq!(post("/api/approval/list", json!({ "key": key })).1, json!([]));
    // the WebSocket client heard nothing of it: the first event it gets is one sent after
    post("/api/emit", json!({ "event": "test://after", "payload": 1 }));
    let first = loop {
        let m = ws.next().expect("an event");
        if m["type"] == "event" {
            break m;
        }
    };
    assert_eq!(first["event"], "test://after", "{first}");
    assert_eq!(post("/api/approval/answer", json!({ "id": id, "choice": "allow", "key": key })).0, 404);
    // and the token is still required
    assert_eq!(http(port, "wrong", "POST", "/api/approval/answer", Some(&json!({ "id": id, "choice": "allow", "key": key }))).0, 401);
}

/// Step 7: a busy daemon isn't restarted from the CLI without `--force` (exit 4); `--when-idle` arms it, it keeps
/// serving while the work lasts, and once idle it tells its clients and stops (the app's link then starts the new
/// version).
#[test]
fn a_busy_daemon_restarts_only_once_idle() {
    let h = Harness::new("update");
    // looks every 100 ms instead of 5 s
    assert_eq!(h.cli_with(&["start"], &[("MAESTRO_DAEMON_CHECK_MS", "100")]).0, 0);
    let (port, token) = (h.port(), h.token());
    let pid = h.info()["pid"].clone();
    // installed with its hash beside it: an app of a later version trusts it by that while it's busy
    let version = h.info()["version"].as_str().unwrap().to_string();
    let recorded = std::fs::read_to_string(h.dir.join("daemon").join(&version).join("sha256")).expect("the copy's hash is recorded");
    assert_eq!(recorded.trim().len(), 64, "{recorded}");
    let post = |route: &str, body: Value| http(port, &token, "POST", route, Some(&body));
    let mut ws = Ws::connect(port, &token).unwrap();
    assert_eq!(ws.next().unwrap()["type"], "hello");

    // idle: nothing to wait for
    let (code, st) = http(port, &token, "GET", "/api/update", None);
    assert_eq!(code, 200, "{st}");
    assert_eq!(st["busy"]["total"], 0);
    assert_eq!(st["restartWhenIdle"], false);

    // work: a prompt waiting for an answer
    let key = "the-asking-apps-own-key";
    let id = post("/api/approval/ask", json!({ "worktreePath": "C:/w", "toolName": "Bash", "key": key })).1["id"].clone();
    assert_eq!(http(port, &token, "GET", "/api/update", None).1["busy"]["approvals"], 1);
    let (code, busy) = h.cli("restart");
    assert_eq!((code, &busy["busy"]), (4, &json!(1)), "{busy}");
    assert_eq!(h.info()["pid"], pid, "not restarted");

    // restart when idle: armed, and it waits while the work lasts
    let (code, armed) = h.cli_with(&["restart", "--when-idle"], &[]);
    assert_eq!((code, &armed["armed"]), (0, &json!(true)), "{armed}");
    assert_eq!(http(port, &token, "GET", "/api/update", None).1["restartWhenIdle"], true);
    std::thread::sleep(Duration::from_millis(500));
    assert!(alive(port));
    assert_eq!(h.info()["pid"], pid);

    // the work ends: it says so to its clients and stops
    post("/api/approval/done", json!({ "id": id, "key": key }));
    let said = loop {
        let m = ws.next().expect("a message before it stops");
        if m["type"] == "restarting" {
            break m;
        }
    };
    assert!(said["version"].is_string());
    wait_until("the port to close", || !alive(port));
    assert!(!h.dir.join("daemon.json").exists());
    assert_eq!(h.cli("status").0, 3);
    let log = std::fs::read_to_string(h.dir.join("daemon.log")).unwrap_or_default();
    assert!(log.contains("restart when idle: armed") && log.contains("restarting"), "{log}");

    // a start (what the app's link does next) runs the new one
    let (code, again) = h.cli("start");
    assert_eq!(code, 0);
    assert_ne!(again["pid"], pid);
}
