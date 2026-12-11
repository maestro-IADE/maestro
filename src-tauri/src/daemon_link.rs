//! The app's link to `maestro daemon` (issue #72, step 2): started when none runs, then connected to its event
//! socket, again after it drops. Agents still run in the app; the link carries nothing yet.
//! `MAESTRO_NO_DAEMON=1` turns it off.

use crate::daemon::{self, Paths};
use std::path::{Path, PathBuf};
use std::thread;
use std::time::Duration;

/// What the app needs from its daemon.
const NEED: &[&str] = &["events", "status"];

/// The `maestro` CLI built next to this app: it's also the daemon.
fn cli_exe() -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?;
    Some(exe.with_file_name(if cfg!(windows) { "maestro-cli.exe" } else { "maestro-cli" })).filter(|p| p.is_file())
}

pub fn start(home: &Path) {
    if std::env::var_os("MAESTRO_NO_DAEMON").is_some_and(|v| v == "1") {
        return;
    }
    let Some(exe) = cli_exe() else {
        eprintln!("[maestro] daemon: maestro-cli not found next to the app");
        return;
    };
    let p = Paths::of_home(home);
    thread::spawn(move || {
        let mut wait = Duration::from_secs(2);
        loop {
            match daemon::ensure(&p, &exe, NEED) {
                Ok(info) => {
                    daemon::log(&p, &format!("app connected (app {}, daemon {})", daemon::VERSION, info.version));
                    wait = Duration::from_secs(2);
                    if let Err(e) = daemon::listen(&p, |_| {}) {
                        daemon::log(&p, &format!("app link dropped: {e}"));
                    }
                }
                Err(e) => {
                    eprintln!("[maestro] daemon: {e}");
                    wait = (wait * 2).min(Duration::from_secs(60));
                }
            }
            thread::sleep(wait);
        }
    });
}
