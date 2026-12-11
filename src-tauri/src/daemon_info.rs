//! Settings → 정보's daemon line (issue #72, step 7; docs/architecture/daemon-update.md "손으로"): which daemon runs,
//! whether it waits to be swapped, and the user's own "지금 다시 시작".

use crate::daemon::{self, Paths, VERSION};
use crate::daemon_update;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use tauri::AppHandle;

fn off() -> bool {
    std::env::var_os("MAESTRO_NO_DAEMON").is_some_and(|v| v == "1")
}

/// The `maestro` CLI next to this app: it's also the daemon (as daemon_link.rs finds it).
fn cli_exe() -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?;
    Some(exe.with_file_name(if cfg!(windows) { "maestro-cli.exe" } else { "maestro-cli" })).filter(|p| p.is_file())
}

/// `{app, off}`, or `{app, running: false}`, or `{app, running, version, busy, restartWhenIdle, waitingMs}`.
fn state_of(home: &Path) -> Value {
    if off() {
        return json!({ "app": VERSION, "off": true });
    }
    let p = Paths::of_home(home);
    let Some((info, _)) = daemon::status(&p) else { return json!({ "app": VERSION, "running": false }) };
    let st = daemon_update::state(&p).unwrap_or(Value::Null);
    json!({
        "app": VERSION,
        "running": true,
        "version": info.version,
        "busy": st["busy"]["total"].as_u64(),
        "terminals": st["busy"]["terminals"].as_u64(),
        "approvals": st["busy"]["approvals"].as_u64(),
        "restartWhenIdle": st["restartWhenIdle"] == true,
        "waitingMs": st["waitingMs"].as_u64(),
    })
}

#[tauri::command]
pub async fn daemon_state(app: AppHandle) -> Result<Value, String> {
    let home = crate::home(&app)?;
    tauri::async_runtime::spawn_blocking(move || state_of(&home)).await.map_err(|e| e.to_string())
}

/// The user's "지금 다시 시작": stops the daemon (and what runs in it) and starts this app's version. The link
/// reconnects to it by itself.
#[tauri::command]
pub async fn daemon_restart_now(app: AppHandle) -> Result<Value, String> {
    let home = crate::home(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let exe = cli_exe().ok_or("maestro-cli가 앱 옆에 없어요")?;
        let p = Paths::of_home(&home);
        daemon::log(&p, &format!("restart now: asked in Settings (app {VERSION})"));
        daemon::stop(&p)?;
        daemon::start(&p, &exe)?;
        Ok(state_of(&home))
    })
    .await
    .map_err(|e| e.to_string())?
}
