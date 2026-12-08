//! The workspace every window shows: which windows there are, each one's split layout and focused group, the
//! tab groups and the projects' remembered tabs. One copy, here; windows are views of it.
//!
//! The frontend owns the rules (store.ts / layout.ts): a window computes the next state and commits it against
//! the version it started from. A commit on an older version is refused with the current state, and the window
//! redoes its change on that (optimistic concurrency), so two windows never overwrite each other. Every accepted
//! state goes to all windows (`workspace://state`), which is how a tab dragged from one window to another leaves
//! the first and shows up in the second: one change, no hand-over.
//!
//! Also here: unsaved editor text per file (so a file tab keeps its edits in whatever window it moves to), and a
//! pool of hidden, already-loaded windows, so popping a tab out shows a window at once instead of booting a webview.
//!
//! The state is kept in `~/.maestro/workspace.json` (a moment after each change, and once more as the app closes),
//! so splits, tabs and pop-out windows come back when the app starts again (`restore`, `reopen_windows`).

use serde::Serialize;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, State};

#[derive(Default)]
pub struct Workspace {
    state: Mutex<(Value, u64)>,
    drafts: Mutex<HashMap<String, String>>,
    /// hidden windows that finished loading, ready to show
    pool: Mutex<Vec<String>>,
    next_window: AtomicU64,
    /// `~/.maestro/workspace.json`, once `restore` has run (nothing is written before)
    file: Mutex<Option<PathBuf>>,
    /// a change not written to the file yet (the saver writes it a moment later)
    dirty: AtomicBool,
    /// the app is closing: windows going away now are not the user closing them, so nothing is written any more
    closing: AtomicBool,
    /// pop-out windows brought back at start, each shown once its page has loaded
    reopening: Mutex<Vec<String>>,
}

/// The format of `workspace.json` this build writes and reads.
const FILE_VERSION: u64 = 1;
/// How long after a change the file is written (a burst of changes, like a divider dragged, writes once).
const SAVE_AFTER: Duration = Duration::from_millis(800);

/// The pop-out window labels (`ws-N`) a state has, and the highest N among them.
fn popouts(state: &Value) -> (Vec<String>, u64) {
    let labels: Vec<String> = state.get("windows").and_then(Value::as_object).map(|w| w.keys().filter(|l| l.starts_with("ws-")).cloned().collect()).unwrap_or_default();
    let top = labels.iter().filter_map(|l| l.strip_prefix("ws-")?.parse::<u64>().ok()).max().unwrap_or(0);
    (labels, top)
}

/// A saved state as it can be used again: an object with `windows`, `groups` and `parked` (else nothing), without
/// the windows whose layout names a group it doesn't have (a file cut short or edited by hand), and without the
/// groups no window shows.
fn usable(mut state: Value) -> Option<Value> {
    let ok = |k: &str| state.get(k).is_some_and(Value::is_object);
    if !(ok("windows") && ok("groups") && ok("parked")) {
        return None;
    }
    let groups: HashSet<String> = state["groups"].as_object().unwrap().keys().cloned().collect();
    state["windows"].as_object_mut().unwrap().retain(|_, w| {
        let mut ids = HashSet::new();
        if let Some(l) = w.get("layout") {
            layout_groups(l, &mut ids);
        }
        !ids.is_empty() && ids.is_subset(&groups) && w.get("focus").and_then(Value::as_str).is_some_and(|f| ids.contains(f))
    });
    let mut shown = HashSet::new();
    for w in state["windows"].as_object().unwrap().values() {
        layout_groups(&w["layout"], &mut shown);
    }
    state["groups"].as_object_mut().unwrap().retain(|id, _| shown.contains(id));
    Some(state)
}

fn workspace_file(home: &Path) -> PathBuf {
    home.join(".maestro").join("workspace.json")
}

#[derive(Serialize, Clone)]
pub struct Snapshot {
    state: Value,
    version: u64,
}

#[derive(Serialize)]
pub struct Commit {
    ok: bool,
    version: u64,
    /// the current state, when refused
    state: Option<Value>,
}

/// Group ids a layout node refers to (`{ group }` or `{ dir, children }`).
fn layout_groups(node: &Value, out: &mut HashSet<String>) {
    if let Some(id) = node.get("group").and_then(Value::as_str) {
        out.insert(id.to_string());
    }
    for c in node.get("children").and_then(Value::as_array).into_iter().flatten() {
        layout_groups(c, out);
    }
}

/// `state` without window `label`, and without the groups no window shows any more.
fn drop_window(state: &mut Value, label: &str) -> bool {
    let Some(windows) = state.get_mut("windows").and_then(Value::as_object_mut) else { return false };
    if windows.remove(label).is_none() {
        return false;
    }
    let mut shown = HashSet::new();
    for w in windows.values() {
        if let Some(l) = w.get("layout") {
            layout_groups(l, &mut shown);
        }
    }
    if let Some(groups) = state.get_mut("groups").and_then(Value::as_object_mut) {
        groups.retain(|id, _| shown.contains(id));
    }
    true
}

impl Workspace {
    fn publish(app: &AppHandle, state: &Value, version: u64) {
        let _ = app.emit("workspace://state", Snapshot { state: state.clone(), version });
    }

    /// A window closed: it and the groups only it showed are gone. The main window going closes the app (and the
    /// pop-outs with it), so the state is written first, with every window still in it, and not after.
    pub fn window_closed(&self, app: &AppHandle, label: &str) {
        if label == "main" {
            self.app_closing();
        }
        self.pool.lock().unwrap().retain(|l| l != label);
        self.reopening.lock().unwrap().retain(|l| l != label);
        let mut s = self.state.lock().unwrap();
        if drop_window(&mut s.0, label) {
            s.1 += 1;
            Self::publish(app, &s.0, s.1);
            self.dirty.store(true, Ordering::SeqCst);
        }
    }

    /// The app is about to close: what is on screen now is written, and nothing after.
    pub fn app_closing(&self) {
        if !self.closing.swap(true, Ordering::SeqCst) {
            self.write();
        }
    }

    /// Reads `~/.maestro/workspace.json` (before any window asks for the state). A file that can't be used is left
    /// as it is and the app starts with a fresh workspace (the next change writes over it).
    pub fn restore(&self, home: &Path) {
        let path = workspace_file(home);
        if let Ok(Some(v)) = crate::durable::read_json::<Value>(&path, FILE_VERSION) {
            if let Some(v) = usable(v) {
                let (_, top) = popouts(&v);
                self.next_window.store(top, Ordering::Relaxed);
                *self.state.lock().unwrap() = (v, 0);
            }
        }
        *self.file.lock().unwrap() = Some(path);
    }

    /// Writes the state if it changed since the last write, unless the app is closing (`app_closing` wrote it).
    fn save_now(&self) {
        if !self.closing.load(Ordering::SeqCst) {
            self.write();
        }
    }

    fn write(&self) {
        if !self.dirty.swap(false, Ordering::SeqCst) {
            return;
        }
        let Some(path) = self.file.lock().unwrap().clone() else { return };
        let state = self.state.lock().unwrap().0.clone();
        if !state.is_null() {
            let _ = crate::durable::write_json(&path, &state, FILE_VERSION);
        }
    }

    /// Writes changes a moment after they're made, until the app closes.
    pub fn start_saver(app: AppHandle) {
        std::thread::spawn(move || loop {
            std::thread::sleep(SAVE_AFTER);
            let ws = app.state::<Workspace>();
            if ws.closing.load(Ordering::SeqCst) {
                return;
            }
            ws.save_now();
        });
    }

    /// The pop-out windows of a restored state, built again under their own labels; each shows once its page has
    /// loaded (`ws_window_ready`). In a thread: building a window off the main thread hands the work to the loop.
    pub fn reopen_windows(app: AppHandle) {
        let ws = app.state::<Workspace>();
        let (labels, _) = popouts(&ws.state.lock().unwrap().0);
        if labels.is_empty() {
            return;
        }
        *ws.reopening.lock().unwrap() = labels.clone();
        std::thread::spawn(move || {
            for label in labels {
                let _ = Workspace::build(&app, &label);
            }
        });
    }

    /// A hidden window, loading in the background (its page reports in with `ws_window_ready`).
    fn warm(app: &AppHandle, ws: &Workspace) -> Result<String, String> {
        let label = format!("ws-{}", ws.next_window.fetch_add(1, Ordering::Relaxed) + 1);
        Self::build(app, &label)?;
        Ok(label)
    }

    fn build(app: &AppHandle, label: &str) -> Result<(), String> {
        let b = tauri::WebviewWindowBuilder::new(app, label, tauri::WebviewUrl::App("index.html?ws=1".into()))
            .title("Maestro")
            .inner_size(1100.0, 760.0)
            .min_inner_size(480.0, 320.0)
            .visible(false)
            .disable_drag_drop_handler(); // HTML5 drag and drop (tabs, file attachments), as in the main window
        // the window's frame as the main window's (tauri.conf.json, on macOS tauri.macos.conf.json): our own top bar
        // and buttons, except macOS's own three buttons over the bar's left end (docs/features/ui/window-frame.md)
        #[cfg(target_os = "macos")]
        let b = b
            .decorations(true)
            .title_bar_style(tauri::TitleBarStyle::Overlay)
            .hidden_title(true)
            .traffic_light_position(tauri::LogicalPosition::new(14.0, 20.0));
        #[cfg(not(target_os = "macos"))]
        let b = b.decorations(false);
        b.build()
            .map_err(|e| e.to_string())
            .map(|w| crate::webview::own_page(&w))?;
        Ok(())
    }
}

#[tauri::command]
pub fn ws_get(ws: State<Workspace>) -> Snapshot {
    let s = ws.state.lock().unwrap();
    Snapshot { state: if s.0.is_null() { json!({ "windows": {}, "groups": {}, "parked": {} }) } else { s.0.clone() }, version: s.1 }
}

#[tauri::command]
pub fn ws_commit(app: AppHandle, ws: State<Workspace>, state: Value, base: u64) -> Commit {
    let mut s = ws.state.lock().unwrap();
    if s.1 != base {
        return Commit { ok: false, version: s.1, state: Some(s.0.clone()) };
    }
    *s = (state, base + 1);
    Workspace::publish(&app, &s.0, s.1);
    ws.dirty.store(true, Ordering::SeqCst);
    Commit { ok: true, version: s.1, state: None }
}

#[tauri::command]
pub fn ws_draft_set(ws: State<Workspace>, key: String, text: Option<String>) {
    let mut d = ws.drafts.lock().unwrap();
    match text {
        Some(t) => d.insert(key, t),
        None => d.remove(&key),
    };
}

#[tauri::command]
pub fn ws_draft_get(ws: State<Workspace>, key: String) -> Option<String> {
    ws.drafts.lock().unwrap().get(&key).cloned()
}

/// A hidden window's page has loaded: it can be handed a group and shown at once. A pop-out brought back at start
/// shows now instead.
#[tauri::command]
pub fn ws_window_ready(window: tauri::Window, ws: State<Workspace>) {
    let back = {
        let mut r = ws.reopening.lock().unwrap();
        let had = r.iter().any(|l| l == window.label());
        r.retain(|l| l != window.label());
        had
    };
    if back {
        let _ = window.show();
        return;
    }
    let mut pool = ws.pool.lock().unwrap();
    if !pool.iter().any(|l| l == window.label()) {
        pool.push(window.label().to_string());
    }
}

/// A window for a new pop-out: a warm one from the pool if there is one (a fresh one starts warming to replace
/// it), else a new one that shows once it has loaded. Async: creating windows from a sync command deadlocks on
/// Windows.
#[tauri::command]
pub async fn ws_take_window(app: AppHandle) -> Result<String, String> {
    let ws = app.state::<Workspace>();
    let taken = ws.pool.lock().unwrap().pop();
    let label = match taken {
        Some(l) => l,
        None => Workspace::warm(&app, &ws)?,
    };
    Workspace::warm(&app, &ws)?;
    Ok(label)
}

/// Shows a window taken from the pool, its top bar under the pointer if a tab was dropped at (x, y).
#[tauri::command]
pub async fn ws_show_window(app: AppHandle, label: String, x: Option<f64>, y: Option<f64>) -> Result<(), String> {
    let w = app.get_webview_window(&label).ok_or("창을 찾을 수 없어요")?;
    match (x, y) {
        (Some(x), Some(y)) => w.set_position(tauri::LogicalPosition::new(x - 120.0, y - 16.0)),
        _ => w.center(),
    }
    .map_err(|e| e.to_string())?;
    w.show().map_err(|e| e.to_string())?;
    w.set_focus().map_err(|e| e.to_string())
}

/// One warm window a moment after start, so the first pop-out is instant too.
/// (Its own thread: building a window off the main thread hands the work to the event loop instead of blocking it.)
pub fn warm_later(app: AppHandle) {
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(3));
        let ws = app.state::<Workspace>();
        let _ = Workspace::warm(&app, &ws);
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn closing_a_window_drops_only_its_groups() {
        let mut s = json!({
            "windows": {
                "main": { "layout": { "dir": "row", "children": [{ "group": "a" }, { "group": "b" }] }, "focus": "a" },
                "ws-1": { "layout": { "group": "c" }, "focus": "c" }
            },
            "groups": { "a": {}, "b": {}, "c": {} },
            "parked": {}
        });
        assert!(drop_window(&mut s, "ws-1"));
        assert_eq!(s["groups"].as_object().unwrap().keys().collect::<Vec<_>>(), ["a", "b"]);
        assert!(!drop_window(&mut s, "ws-1"));
    }

    #[test]
    fn a_saved_workspace_comes_back_without_what_it_cant_show() {
        let s = json!({
            "windows": {
                "main": { "layout": { "dir": "row", "children": [{ "group": "a" }, { "group": "b" }] }, "focus": "b" },
                "ws-3": { "layout": { "group": "c" }, "focus": "c" },
                // names a group the file doesn't have: dropped, and its own group with it
                "ws-7": { "layout": { "dir": "col", "children": [{ "group": "d" }, { "group": "gone" }] }, "focus": "d" }
            },
            "groups": { "a": {}, "b": {}, "c": {}, "d": {}, "lost": {} },
            "parked": { "/p": { "tabs": [] } }
        });
        let v = usable(s).unwrap();
        assert_eq!(v["windows"].as_object().unwrap().keys().collect::<Vec<_>>(), ["main", "ws-3"]);
        assert_eq!(v["groups"].as_object().unwrap().keys().collect::<Vec<_>>(), ["a", "b", "c"]);
        assert_eq!(popouts(&v), (vec!["ws-3".to_string()], 3));
        assert!(usable(json!({ "windows": {} })).is_none());
        assert!(usable(json!([1, 2])).is_none());
    }

    #[test]
    fn the_workspace_is_written_until_the_app_closes_and_read_back() {
        let dir = std::env::temp_dir().join(format!("maestro-ws-{}", std::process::id()));
        std::fs::create_dir_all(dir.join(".maestro")).unwrap();
        let ws = Workspace::default();
        ws.restore(&dir);
        let state = json!({ "windows": { "main": { "layout": { "group": "a" }, "focus": "a" } }, "groups": { "a": { "id": "a", "tabs": [] } }, "parked": {} });
        *ws.state.lock().unwrap() = (state.clone(), 4);
        ws.dirty.store(true, Ordering::SeqCst);
        ws.app_closing();
        // closing: what the windows going away change is not written
        ws.state.lock().unwrap().0["groups"] = json!({});
        ws.dirty.store(true, Ordering::SeqCst);
        ws.save_now();
        let back = Workspace::default();
        back.restore(&dir);
        assert_eq!(back.state.lock().unwrap().0, state);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
