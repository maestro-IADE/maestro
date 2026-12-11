#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod acp;
mod app_routes;
mod app_settings;
mod acp_agent;
mod acp_log;
mod acp_runtime;
mod acp_setup;
mod provider_key;
mod agent;
mod antigravity;
mod approval;
mod approval_broker;
mod approval_daemon;
mod daemon_approval;
mod daemon_update;
mod daemon_info;
mod peer;
mod webview;
mod webagent;
mod canvas;
mod catalog;
mod claude;
mod codex;
mod codex_runtime;
mod cli;
mod commands;
mod daemon;
mod daemon_pty;
mod daemon_link;
mod control;
mod dev;
mod durable;
mod events;
mod exec;
mod fileops;
mod filefind;
mod fork;
mod github;
mod helper;
mod library;
mod memory;
mod merge;
mod newproject;
mod openin;
mod opencode;
mod pi;
mod pi_runtime;
mod pr;
mod project_icon;
mod prep;
mod proc;
mod pipeproc;
mod proctree;
mod ptyproc;
mod project;
mod pty;
mod relations;
mod runtime;
mod runtime_host;
mod screen;
mod sink;
mod stream;
mod term;
mod termio;
mod transcript;
mod tasks;
mod agent_tasks;
mod macmenu;
mod star;
mod tui_wait;
mod usage;
mod util;
mod voice;
mod workspace;
mod worktree;

use agent::{Agent, AgentMeta, AgentState, Files, LaunchFailure};
use approval::{Approval, Approvals};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter as _, Manager, State};

/// Running agents keyed by lowercased worktree path (Windows paths are case-insensitive).
#[derive(Default)]
pub(crate) struct AppState {
    pub(crate) agents: Mutex<HashMap<String, Arc<Agent>>>,
    /// lowercased worktree path → held while an agent for it starts (`start_lock`)
    starting: Mutex<HashMap<String, Arc<Mutex<()>>>>,
    /// lowercased worktree path → lowercased project root, for agents (setup terminals have none)
    roots: Mutex<HashMap<String, String>>,
    /// terminal tabs' shells: `term:<id>` → the folder it runs in (term.rs)
    terms: Mutex<HashMap<String, String>>,
    away: Mutex<Away>,
    /// lowercased worktree path → the blocks the user selected on that agent's canvas (`maestro selection`)
    pub(crate) selection: Mutex<HashMap<String, serde_json::Value>>,
    /// lowercased worktree path → structure an agent drew with `maestro draw`, waiting for its canvas to take it
    pub(crate) drawings: Mutex<HashMap<String, Vec<serde_json::Value>>>,
    /// the number the last queued thing got (`control::enqueue` gives each one, as `seq`): the chat names what it
    /// throws away by it
    pub(crate) draw_seq: std::sync::atomic::AtomicU64,
    /// lowercased worktree path → the choices an agent put in its chat (`maestro ask --in chat`) that still wait for
    /// the user. Memory only: they are gone when the app closes
    pub(crate) chat_asks: Mutex<HashMap<String, Vec<serde_json::Value>>>,
    /// the app's 에이전트 보기 (Settings → 일반, `set_view_default`): what a start nobody asked a view of runs on.
    /// Memory only; chat until the main window says otherwise
    view_default: Mutex<agent::View>,
    /// closing the main window while agents work asks first (`app://quit-ask`): when it asked, None once answered
    quit_asked: Mutex<Option<std::time::Instant>>,
    /// the user said quit anyway (`quit_app`): the next close goes through
    quit_ok: std::sync::atomic::AtomicBool,
    /// "완전히 끝내기": on the way out the daemon stops too, with the terminals it kept (#72 step 6)
    quit_all: std::sync::atomic::AtomicBool,
}

/// Which projects are on screen (per window: splits can show several, pop-out windows more), when each other
/// one was left, and after how long its idle agents stop.
#[derive(Default)]
struct Away {
    on_screen: HashMap<String, HashSet<String>>,
    minutes: u64,
    left: HashMap<String, std::time::Instant>,
}

impl Away {
    fn visible(&self) -> HashSet<String> {
        self.on_screen.values().flatten().cloned().collect()
    }

    /// Window `label` now shows `roots` (empty: the window is gone). Projects nobody shows any more start their
    /// away clock; ones shown again stop it.
    fn show(&mut self, label: &str, roots: HashSet<String>) {
        let before = self.visible();
        if roots.is_empty() {
            self.on_screen.remove(label);
        } else {
            self.on_screen.insert(label.to_string(), roots);
        }
        let after = self.visible();
        for r in before.difference(&after) {
            self.left.insert(r.clone(), std::time::Instant::now());
        }
        for r in &after {
            self.left.remove(r);
        }
    }
}

impl AppState {
    pub(crate) fn get(&self, path: &str) -> Option<Arc<Agent>> {
        self.agents.lock().unwrap().get(&path.to_lowercase()).cloned()
    }

    /// One start per worktree at a time, from the alive check to `agents.insert`. Two commands (chat view, CLI view,
    /// `maestro send`) racing would otherwise both spawn: an orphan process, and the stream's epoch taken by the
    /// second `Emitter`, so the registered agent's events would go nowhere. Other worktrees start in parallel.
    fn start_lock(&self, path: &str) -> Arc<Mutex<()>> {
        self.starting.lock().unwrap().entry(path.to_lowercase()).or_default().clone()
    }
}

pub(crate) fn home(app: &AppHandle) -> Result<PathBuf, String> {
    app.path().home_dir().map_err(|e| e.to_string())
}

pub(crate) fn files(app: &AppHandle, project_root: &str, worktree_path: &str) -> Result<Files, String> {
    // a same-folder worker: its folder's agent's files with `~<slug>` (`<folder's>~<slug>.json`)
    if let Some(slug) = util::here_slug(worktree_path) {
        let of = files(app, project_root, util::folder_of(worktree_path))?.meta;
        let stem = of.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
        return Ok(Files { meta: of.with_file_name(format!("{stem}~{slug}.json")) });
    }
    let pdir = worktree::project_dir(&home(app)?, project_root);
    if is_root(project_root, worktree_path) {
        // the Maestro agent works on the project folder itself
        return Ok(Files { meta: pdir.join("agents").join("maestro.json") });
    }
    if !worktree::is_managed(worktree_path, &pdir) {
        // a worktree made outside Maestro: its folder name may clash with ours, so key it by path
        return Ok(Files { meta: pdir.join("agents").join(format!("ext-{}.json", worktree::path_id(worktree_path))) });
    }
    Ok(Files::new(&pdir, worktree_path))
}

/// The project folder itself, i.e. where the Maestro agent runs (not a worktree).
pub(crate) fn is_root(project_root: &str, path: &str) -> bool {
    project_root.replace('\\', "/").eq_ignore_ascii_case(&path.replace('\\', "/"))
}

/// The running agent for a worktree, starting (or resuming) it first if needed: on the runtime of the app's
/// 에이전트 보기 (`set_view_default`; the chat's is ACP when it can). No per-agent memory: a look at one agent's
/// terminal doesn't make its next start (a delegation, a resume after away) a terminal one.
pub(crate) fn ensure(app: &AppHandle, state: &AppState, project_root: &str, worktree_path: &str) -> Result<(Arc<Agent>, bool), String> {
    ensure_with(app, state, project_root, worktree_path, None)
}

/// `ensure`, with the runtime asked for (`want`) instead of the app's default view's.
pub(crate) fn ensure_with(app: &AppHandle, state: &AppState, project_root: &str, worktree_path: &str, want: Option<acp_setup::Want>) -> Result<(Arc<Agent>, bool), String> {
    if let Some(a) = state.get(worktree_path).filter(|a| a.alive()) {
        return Ok((a, false));
    }
    let lock = state.start_lock(worktree_path);
    let _one = lock.lock().unwrap_or_else(|e| e.into_inner());
    // started by whoever held the lock before us
    if let Some(a) = state.get(worktree_path).filter(|a| a.alive()) {
        return Ok((a, false));
    }
    let f = files(app, project_root, worktree_path)?;
    let mut meta = f.read_meta().ok_or("이 워크트리에는 에이전트 설정이 없습니다")?;
    if meta.closed {
        // a same-folder worker that reported and closed opens again (`control::close_here`)
        meta.closed = false;
        let _ = f.update_meta(|m| {
            m.closed = false;
            Ok(())
        });
        let _ = app.emit("maestro://worktrees", project_root);
    }
    let want = start_want(want, *state.view_default.lock().unwrap());
    // the ACP runtime starts in the background: this returns at once either way
    let a = Agent::spawn(app.clone(), &home(app)?, worktree_path, &f, meta, want)?;
    state.agents.lock().unwrap().insert(worktree_path.to_lowercase(), a.clone());
    state.roots.lock().unwrap().insert(worktree_path.to_lowercase(), project_root.to_lowercase());
    a.clone().deliver_kept_notes(); // worker notes that came while it was off
    Ok((a, true))
}

/// Chat runtimes an earlier run of the app left working in the daemon (`runtime_host`, hosting on) are taken over as
/// soon as the app is connected, not when their agent is next opened: their permission prompts and state show at
/// once. The agent's project is the one that has its settings.
fn take_over_hosts(app: &AppHandle) {
    if !runtime_host::enabled() {
        return;
    }
    let state = app.state::<AppState>();
    let Ok(repos) = read_repos(app) else { return };
    for name in daemon_link::left() {
        let Some(wt) = name.strip_prefix("host:") else { continue };
        if state.get(wt).is_some_and(|a| a.alive()) {
            continue;
        }
        let Some(root) = repos.iter().find(|r| files(app, r, wt).is_ok_and(|f| f.meta.is_file())) else { continue };
        match ensure_with(app, &state, root, wt, Some(acp_setup::Want::Auto)) {
            Ok(_) => {
                daemon_link::log(&format!("{name}: taken over at start"));
                let _ = app.emit("maestro://worktrees", root);
            }
            Err(e) => daemon_link::log(&format!("{name}: not taken over ({e})")),
        }
    }
}

/// The runtime a start runs on: the one asked for, else the app's default view's (the chat: ACP when it can).
/// `AgentMeta::last_view` is never looked at.
pub(crate) fn start_want(explicit: Option<acp_setup::Want>, default: agent::View) -> acp_setup::Want {
    explicit.unwrap_or(match default {
        agent::View::Chat => acp_setup::Want::Auto,
        agent::View::Cli => acp_setup::Want::Cli,
    })
}

/// The app's 에이전트 보기 ("chat" | "cli"), from the main window at launch and on every change: starts that
/// no view asked for (`ensure`) run on it.
#[tauri::command]
fn set_view_default(state: State<AppState>, view: String) -> Result<(), String> {
    *state.view_default.lock().unwrap() = agent::View::parse(&view)?;
    Ok(())
}

/// The agents (no setup terminals) whose process runs, by key.
fn agents_on(state: &AppState) -> Vec<(String, Arc<Agent>)> {
    state.agents.lock().unwrap().iter()
        .filter(|(k, a)| !k.starts_with("setup:") && !k.starts_with("term:") && a.alive())
        .map(|(k, a)| (k.clone(), a.clone()))
        .collect()
}

/// The worktrees with an approval waiting, as `agents` keys.
fn approvals_waiting(app: &AppHandle) -> HashSet<String> {
    app.state::<Approvals>().pending().iter().map(|p| p.worktree_path.to_lowercase()).collect()
}

/// Resting: idle, no approval waiting (`waiting`), not in a chat ↔ CLI switch. Turning it off loses no work (a
/// shell below it is checked apart: that needs the process list).
fn resting(key: &str, a: &Agent, waiting: &HashSet<String>) -> bool {
    *a.state.lock().unwrap() == AgentState::Idle && !waiting.contains(key) && !a.switching_now()
}

/// Of `agents`, the ones 쉬는 에이전트 슬립 turns off: resting, and no shell (a background Bash) runs below them.
fn idle_now(agents: &[(String, Arc<Agent>)], waiting: &HashSet<String>, procs: &[agent::Proc]) -> Vec<Arc<Agent>> {
    agents.iter().filter(|(k, a)| resting(k, a, waiting) && !a.runs_shell(procs)).map(|(_, a)| a.clone()).collect()
}

/// Stops the idle agents of projects left at least `minutes` ago. Running ones, ones waiting on an approval
/// and ones with a shell still going (a background Bash) stay. They resume (`--resume`) when next needed.
fn reap_away(app: &AppHandle) {
    let state = app.state::<AppState>();
    let (active, limit, left) = {
        let a = state.away.lock().unwrap();
        if a.minutes == 0 {
            return;
        }
        (a.visible(), Duration::from_secs(a.minutes * 60), a.left.clone())
    };
    let waiting = approvals_waiting(app);
    let roots = state.roots.lock().unwrap().clone();
    let due: Vec<Arc<Agent>> = state.agents.lock().unwrap().iter()
        .filter(|(k, a)| {
            let Some(root) = roots.get(*k) else { return false };
            // a project never opened this run counts as left at launch
            !active.contains(root)
                && left.get(root).is_none_or(|t| t.elapsed() >= limit)
                && resting(k, a, &waiting)
                && a.quiet_for() >= limit
        })
        .map(|(_, a)| a.clone())
        .collect();
    if due.is_empty() {
        return;
    }
    // can't see the process tree → can't rule out a background shell, so keep them all
    let Some(procs) = agent::processes() else { return };
    for a in due.iter().filter(|a| !a.runs_shell(&procs)) {
        a.kill();
    }
}

/// The last memory look (`memory_tick`), for a window that opens after it.
#[derive(Default)]
struct MemoryNow(Mutex<memory::Report>);

/// One memory look (every 10 s): the report, told to the windows when it changed (sizes in 100 MB steps, so a few
/// MB up or down doesn't wake them).
fn memory_tick(app: &AppHandle, watch: &mut memory::Watch) {
    let Some(look) = watch.look() else { return };
    let state = app.state::<AppState>();
    let agents = agents_on(&state);
    let waiting = approvals_waiting(app);
    let agents_mb = agents.iter()
        .filter_map(|(_, a)| {
            let rt = a.shared_runtime();
            rt.pid().map(|pid| memory::tree_bytes(&look.procs, &look.mem, pid, rt.started()))
        })
        .sum::<u64>() >> 20;
    let now = app.state::<MemoryNow>();
    let mut last = now.0.lock().unwrap();
    let r = memory::Report {
        low: memory::low_now(last.low, look.total, look.available),
        total_mb: look.total >> 20,
        available_mb: look.available >> 20,
        agents_mb,
        agents_on: agents.len(),
        idle: idle_now(&agents, &waiting, &look.procs).len(),
    };
    let step = |mb: u64| mb / 100;
    let changed = r.low != last.low
        || r.agents_on != last.agents_on
        || r.idle != last.idle
        || step(r.agents_mb) != step(last.agents_mb)
        || step(r.available_mb) != step(last.available_mb);
    *last = r.clone();
    drop(last);
    if changed {
        let _ = app.emit("maestro://memory", &r);
    }
}

/// The last memory report (`maestro://memory` carries the later ones).
#[tauri::command]
fn memory_report(now: State<MemoryNow>) -> memory::Report {
    now.0.lock().unwrap().clone()
}

/// The user turned agent `worktree_path` off (its menu's 슬립): its process tree goes, whatever it was doing (the
/// menu asks first when it works). Like the away stop it isn't retired: a message or its view starts it again on
/// the same conversation.
#[tauri::command]
fn turn_off_agent(state: State<AppState>, worktree_path: String) {
    if let Some(a) = state.get(&worktree_path) {
        a.kill();
    }
}

/// 쉬는 에이전트 슬립 (the memory warning): every agent `idle_now` finds, on screen or not. Returns how many.
#[tauri::command]
async fn turn_off_idle(app: AppHandle) -> Result<usize, String> {
    // reading the process list takes a moment (seconds on Windows): off the main thread
    tauri::async_runtime::spawn_blocking(move || {
        let agents = agents_on(&app.state::<AppState>());
        let Some(procs) = agent::processes() else { return Err("프로세스 목록을 읽지 못했어요".into()) };
        let off = idle_now(&agents, &approvals_waiting(&app), &procs);
        for a in &off {
            a.kill();
        }
        Ok(off.len())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Structure the agent `owner` drew (`maestro draw`) since its canvas last looked; taking it empties the queue.
#[tauri::command]
fn take_canvas_drawings(state: State<AppState>, owner: String) -> Vec<serde_json::Value> {
    state.drawings.lock().unwrap().remove(&owner.to_lowercase()).unwrap_or_default()
}

/// What waits for agent `owner`'s canvas, left where it is: the chat shows it while that canvas is closed
/// (docs/features/agents/chat-visuals.md).
#[tauri::command]
fn peek_canvas_drawings(state: State<AppState>, owner: String) -> Vec<serde_json::Value> {
    state.drawings.lock().unwrap().get(&owner.to_lowercase()).cloned().unwrap_or_default()
}

/// The user threw away something agent `owner` put up for its canvas (the chat's 버리기). What of it still waits
/// (`seqs`: the numbers `control::enqueue` gave) leaves the queue, and the agent is told: whatever it does next
/// would otherwise count on it being there. `what`: the thing in a few words (its line, or the names of what it
/// brought).
#[tauri::command]
async fn discard_canvas_drawing(app: AppHandle, owner: String, seqs: Vec<u64>, what: String) -> Result<(), String> {
    // waiting for the agent's prompt can take a moment: off the main thread
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let dropped = control::drop_queued(&mut state.drawings.lock().unwrap(), &owner, &seqs);
        if dropped > 0 {
            let _ = app.emit("maestro://draw", &owner);
        }
        control::discarded(&app, &owner, seqs.first().copied().unwrap_or(0), &what)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// The chat choices not answered yet, kept across a restart (the agent is still waiting for them):
/// `~/.maestro/chat-asks.json`, the whole map, written on every change.
fn chat_asks_file(app: &AppHandle) -> Option<PathBuf> {
    home(app).ok().map(|h| h.join(".maestro").join("chat-asks.json"))
}

pub(crate) fn save_chat_asks(app: &AppHandle) {
    let map = app.state::<AppState>().chat_asks.lock().unwrap().clone();
    if let (Some(p), Ok(text)) = (chat_asks_file(app), serde_json::to_string(&map)) {
        let _ = durable::atomic_write(&p, &text);
    }
}

fn load_chat_asks(app: &AppHandle) {
    let Some(text) = chat_asks_file(app).and_then(|p| std::fs::read_to_string(p).ok()) else { return };
    if let Ok(map) = serde_json::from_str::<HashMap<String, Vec<serde_json::Value>>>(&text) {
        *app.state::<AppState>().chat_asks.lock().unwrap() = map;
    }
}

/// The choices agent `owner` put in its chat (`maestro ask --in chat`) that the user hasn't answered yet.
#[tauri::command]
fn chat_asks(state: State<AppState>, owner: String) -> Vec<serde_json::Value> {
    state.chat_asks.lock().unwrap().get(&owner.to_lowercase()).cloned().unwrap_or_default()
}

/// The user answered choice `id` in agent `owner`'s chat (picked from it, or typed their own): the answer goes to
/// that agent as a note, as a canvas question's does, and the choice leaves the chat. With no answer (`picked` and
/// `text` both empty) it is only taken away: the user would rather just write.
#[tauri::command]
async fn answer_chat_ask(app: AppHandle, owner: String, id: String, picked: Vec<String>, text: String) -> Result<(), String> {
    // waiting for the agent's prompt can take a moment: off the main thread
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let key = owner.to_lowercase();
        let asked = state.chat_asks.lock().unwrap().get(&key).and_then(|l| l.iter().find(|q| q["id"] == id.as_str()).cloned());
        let Some(q) = asked else {
            return Err("그 선택지는 이미 없어요".to_string());
        };
        if !picked.is_empty() || !text.trim().is_empty() {
            control::answer_question(&app, &owner, &id, q["title"].as_str().unwrap_or(""), None, &picked, &text)?;
        }
        if let Some(l) = state.chat_asks.lock().unwrap().get_mut(&key) {
            l.retain(|x| x["id"] != id.as_str());
        }
        save_chat_asks(&app);
        let _ = app.emit("maestro://asks", &owner);
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// The user answered question `id` (`maestro ask`) on agent `owner`'s canvas: the answer goes to that agent.
#[tauri::command]
/// `edited`: the user changed the question before answering (the note then carries its notes `body` and its `choices`).
async fn answer_question(app: AppHandle, owner: String, id: String, title: String, edited: bool, body: String, choices: Vec<String>, picked: Vec<String>, text: String) -> Result<(), String> {
    // waiting for the agent's prompt can take a moment: off the main thread
    tauri::async_runtime::spawn_blocking(move || {
        let edited = edited.then(|| control::Edited { body: &body, choices: &choices });
        control::answer_question(&app, &owner, &id, &title, edited, &picked, &text)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// One answer of a question set, as the canvas sends it (`answer_questions`).
#[derive(serde::Deserialize)]
struct SetAnswerIn {
    title: String,
    #[serde(default)]
    edited: bool,
    #[serde(default)]
    body: String,
    #[serde(default)]
    choices: Vec<String>,
    #[serde(default)]
    picked: Vec<String>,
    #[serde(default)]
    text: String,
}

/// The user sent the answers of question set `set` (`maestro ask --file`) on agent `owner`'s canvas: they go to that
/// agent together, in one note.
#[tauri::command]
async fn answer_questions(app: AppHandle, owner: String, set: String, answers: Vec<SetAnswerIn>) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let items: Vec<control::SetAnswer> = answers.into_iter().map(|a| control::SetAnswer { title: a.title, edited: a.edited, body: a.body, choices: a.choices, picked: a.picked, text: a.text }).collect();
        control::answer_set(&app, &owner, &set, &items)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// What the user selected on agent `owner`'s canvas, for `maestro selection`; an empty list clears it.
#[tauri::command]
fn set_canvas_selection(state: State<AppState>, owner: String, items: serde_json::Value) {
    let mut s = state.selection.lock().unwrap();
    if items.as_array().map_or(true, |a| a.is_empty()) {
        s.remove(&owner.to_lowercase());
    } else {
        s.insert(owner.to_lowercase(), items);
    }
}

/// The projects on screen in the calling window (each window reports its own; a closed one is dropped).
#[tauri::command]
fn set_away(window: tauri::Window, state: State<AppState>, active_roots: Vec<String>, minutes: u64) {
    let mut a = state.away.lock().unwrap();
    a.show(window.label(), active_roots.iter().map(|r| r.to_lowercase()).collect());
    a.minutes = minutes;
}

// ---------- repos (~/.maestro/repos.json) ----------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RepoInfo {
    root: String,
    name: String,
    default_branch: String,
    /// the group (its folder, as `groups.json` spells it) the repo sits in: the deepest group folder holding it
    group: Option<String>,
}

/// A folder's last name, or the whole path when it has none.
fn folder_name(root: &str) -> String {
    Path::new(root).file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_else(|| root.into())
}

fn repo_info(root: &str, groups: &[String]) -> RepoInfo {
    RepoInfo {
        root: root.to_string(),
        name: folder_name(root),
        default_branch: worktree::default_branch(root),
        group: project::group_of(root, groups).map(str::to_string),
    }
}

fn repos_file(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(home(app)?.join(".maestro").join("repos.json"))
}

/// The format of `repos.json` this build writes (and the newest it reads; durable.rs).
pub(crate) const REPOS_VERSION: u64 = 1;

/// Add and remove read, change and write the whole list: one at a time, or a click could undo another's.
static REPOS: Mutex<()> = Mutex::new(());

pub(crate) fn read_repos(app: &AppHandle) -> Result<Vec<String>, String> {
    match durable::read_json(&repos_file(app)?, REPOS_VERSION) {
        Ok(v) => Ok(v.unwrap_or_default()),
        Err(e @ durable::StateError::Corrupt { .. }) => Err(format!("{e}. 프로젝트를 다시 추가하면 손상된 파일은 옆에 옮겨 두고 새로 만들어요")),
        Err(e) => Err(e.to_string()),
    }
}

#[tauri::command]
async fn list_repos(app: AppHandle) -> Result<Vec<RepoInfo>, String> {
    let groups = read_groups(&app)?;
    Ok(read_repos(&app)?.iter().map(|r| repo_info(r, &groups)).collect())
}

/// "ready", "empty" (no commit yet) or "none" (not a git repo): the sidebar asks before `init_repo`.
#[tauri::command]
async fn repo_state(path: String) -> &'static str {
    worktree::repo_state(&path)
}

/// `git init` and/or a first commit, so the folder can be added as a project.
#[tauri::command]
async fn init_repo(path: String) -> Result<(), String> {
    worktree::init_repo(&path)
}

/// 프로젝트 추가 → 저장소 클론: `git clone` into new folder `name` (empty: the URL's) in `parent`, no prompt, 10 minutes
/// at most; a half-made folder is taken away. Returns the folder, which the sidebar then adds like a picked one.
#[tauri::command]
async fn clone_repo(app: AppHandle, url: String, parent: String, name: String) -> Result<String, String> {
    let home = home(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let dir = newproject::clone(&url, &parent, &name)?;
        // new content at a path whose data folder may remember another repository's trust: asked again
        if let Err(e) = worktree::toplevel(&dir).and_then(|root| project::untrust(&home, &root)) {
            eprintln!("[maestro] clone's old trust not cleared: {e}");
        }
        Ok(dir)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// 프로젝트 추가 → 새 프로젝트: new folder `name` in `parent`, its own repo with a first commit. Returns the folder.
/// Its agents aren't asked to trust it: Maestro made all there is in it (a clone or an opened folder still asks once).
#[tauri::command]
async fn create_project(app: AppHandle, parent: String, name: String) -> Result<String, String> {
    let home = home(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let dir = newproject::create(&parent, &name)?;
        if let Err(e) = project::trust_new(&home, &dir) {
            eprintln!("[maestro] new project not marked trusted: {e}");
        }
        Ok(dir)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn add_repo(app: AppHandle, path: String) -> Result<RepoInfo, String> {
    let root = worktree::toplevel(&path)?;
    let _one = REPOS.lock().unwrap_or_else(|e| e.into_inner());
    let file = repos_file(&app)?;
    // a corrupt list starts over (the write moves it aside); a newer Maestro's is left alone
    let mut roots: Vec<String> = durable::read_for_write(&file, REPOS_VERSION)?;
    // the same repo spelled differently (c: vs C:, \ vs /) keeps its first spelling: the project folder is named by it
    let root = match roots.iter().find(|r| same_root(r, &root)) {
        Some(known) => known.clone(),
        None => {
            roots.push(root.clone());
            durable::write_json(&file, &roots, REPOS_VERSION)?;
            root
        }
    };
    Ok(repo_info(&root, &read_groups(&app)?))
}

/// Two spellings of one repo root: slashes either way, and case ignored where the file system ignores it.
fn same_root(a: &str, b: &str) -> bool {
    let (a, b) = (a.replace('\\', "/"), b.replace('\\', "/"));
    let (a, b) = (a.trim_end_matches('/'), b.trim_end_matches('/'));
    if cfg!(any(windows, target_os = "macos")) { a.eq_ignore_ascii_case(b) } else { a == b }
}

/// Forgets the repo in the sidebar; worktrees on disk are left alone.
#[tauri::command]
fn remove_repo(app: AppHandle, root: String) -> Result<(), String> {
    let _one = REPOS.lock().unwrap_or_else(|e| e.into_inner());
    let roots: Vec<String> = read_repos(&app)?.into_iter().filter(|r| *r != root).collect();
    durable::write_json(&repos_file(&app)?, &roots, REPOS_VERSION)?;
    // taken off the list: added again later (maybe another repository at the same path), it is asked again
    if let Err(e) = project::untrust(&home(&app)?, &root) {
        eprintln!("[maestro] removed project's trust not cleared: {e}");
    }
    Ok(())
}

// ---------- project groups (~/.maestro/groups.json) ----------
// A group is a folder that isn't a repo itself but holds some (docs/features/ui/side-panels.md "그룹"). The file
// keeps only the folders; which projects sit in which group follows from their paths (`project::group_of`).

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct GroupInfo {
    root: String,
    name: String,
}

fn groups_file(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(home(app)?.join(".maestro").join("groups.json"))
}

/// The format of `groups.json` this build writes (and the newest it reads).
const GROUPS_VERSION: u64 = 1;

fn read_groups(app: &AppHandle) -> Result<Vec<String>, String> {
    durable::read_json(&groups_file(app)?, GROUPS_VERSION).map(Option::unwrap_or_default).map_err(|e| e.to_string())
}

#[tauri::command]
fn list_groups(app: AppHandle) -> Result<Vec<GroupInfo>, String> {
    Ok(read_groups(&app)?.into_iter().map(|root| GroupInfo { name: folder_name(&root), root }).collect())
}

/// A repo right inside a folder (`scan_folder`): "ready", or "empty" when it has no commit yet (it is left out).
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct FolderRepo {
    root: String,
    name: String,
    state: &'static str,
}

/// The git repos right inside `path` (not deeper; worktrees and submodules, whose `.git` is a file, left out).
#[tauri::command]
async fn scan_folder(path: String) -> Vec<FolderRepo> {
    tauri::async_runtime::spawn_blocking(move || {
        project::git_children(Path::new(&path))
            .into_iter()
            .map(|dir| {
                let p = dir.to_string_lossy().to_string();
                let state = worktree::repo_state(&p);
                FolderRepo { root: worktree::toplevel(&p).unwrap_or_else(|_| p.clone()), name: folder_name(&p), state }
            })
            .collect()
    })
    .await
    .unwrap_or_default()
}

/// Folder `path` becomes a group (once) and the repos picked of the ones right inside it (`picks`, roots; only ones
/// with a commit count) projects. Ones already listed stay as they are and sit in the group by their path. 새 저장소
/// 찾기 calls it again with the new ones picked. Returns the group and all its projects.
#[derive(Serialize)]
struct GroupAdded {
    group: GroupInfo,
    repos: Vec<RepoInfo>,
}

#[tauri::command]
async fn add_group(app: AppHandle, path: String, picks: Vec<String>) -> Result<GroupAdded, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let ready: Vec<String> = project::git_children(Path::new(&path))
            .into_iter()
            .map(|d| d.to_string_lossy().to_string())
            .filter(|d| worktree::repo_state(d) == "ready")
            .filter_map(|d| worktree::toplevel(&d).ok())
            .collect();
        let found: Vec<String> = ready.iter().filter(|r| picks.iter().any(|p| same_root(p, r))).cloned().collect();
        let _one = REPOS.lock().unwrap_or_else(|e| e.into_inner());
        let gfile = groups_file(&app)?;
        let mut groups: Vec<String> = durable::read_for_write(&gfile, GROUPS_VERSION)?;
        let root = match groups.iter().find(|g| same_root(g, &path)) {
            Some(known) => known.clone(),
            None => {
                if ready.is_empty() {
                    return Err("이 폴더 안에 커밋이 있는 Git 저장소가 없어요".into());
                }
                groups.push(path.clone());
                durable::write_json(&gfile, &groups, GROUPS_VERSION)?;
                path.clone()
            }
        };
        let rfile = repos_file(&app)?;
        let mut roots: Vec<String> = durable::read_for_write(&rfile, REPOS_VERSION)?;
        let before = roots.len();
        for f in found {
            if !roots.iter().any(|r| same_root(r, &f)) {
                roots.push(f);
            }
        }
        if roots.len() != before {
            durable::write_json(&rfile, &roots, REPOS_VERSION)?;
        }
        let repos = roots.iter().filter(|r| project::group_of(r, &groups) == Some(root.as_str())).map(|r| repo_info(r, &groups)).collect();
        Ok(GroupAdded { group: GroupInfo { name: folder_name(&root), root }, repos })
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Forgets group `root` (그룹 풀기): its projects stay on the list, outside any group. Taking them off the list
/// too is the sidebar's: it removes each one (`remove_repo`) first.
#[tauri::command]
fn remove_group(app: AppHandle, root: String) -> Result<(), String> {
    let _one = REPOS.lock().unwrap_or_else(|e| e.into_inner());
    let file = groups_file(&app)?;
    let groups: Vec<String> = durable::read_for_write::<Vec<String>>(&file, GROUPS_VERSION)?.into_iter().filter(|g| !same_root(g, &root)).collect();
    durable::write_json(&file, &groups, GROUPS_VERSION)
}

// ---------- worktrees & agents ----------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WorktreeInfo {
    pub(crate) path: String,
    pub(crate) branch: String,
    pub(crate) adapter_id: Option<String>,
    permission_mode: Option<String>,
    pub(crate) name: Option<String>,
    description: Option<String>,
    /// passed as `--model` on every start; None = the CLI's own default
    model: Option<String>,
    /// the reasoning level it starts with; None = the CLI's own default
    effort: Option<String>,
    /// auto: "auto" = on; None = off (an "off" or "eager" saved before auto reads as off)
    suggest: Option<String>,
    /// 정보량 it works with (`agent::INFO_LEVELS`, never empty: `agent::info_of`)
    info_level: String,
    pub(crate) state: AgentState,
    /// the project's Maestro (coordinator) on the project folder, not a worktree
    pub(crate) is_maestro: bool,
    /// child worktree paths (its workers in the project hierarchy)
    pub(crate) workers: Vec<String>,
    /// Markdown files it refers to
    pub(crate) refs: Vec<String>,
    /// a worktree made outside Maestro (found in the repo); discarding it only detaches the agent
    pub(crate) external: bool,
    /// titles of the personas linked to it
    pub(crate) personas: Vec<String>,
    /// Maestro only: where workers branch off and merge back
    base_branch: Option<String>,
    /// Maestro only: the project's merge mode ("local" | "pr")
    merge_mode: Option<project::MergeMode>,
    /// titles of the other (non-persona) documents it refers to
    docs: Vec<String>,
    /// "acp" | "pty" while the agent runs; None when it's off
    runtime: Option<catalog::Runtime>,
    /// why the chat runs on the terminal (`FallbackReason::view`: kind, message, ...)
    runtime_note: Option<serde_json::Value>,
    /// the folder it works in: `path` itself, or a same-folder worker's folder (`path` is then `<folder>|<slug>`)
    pub(crate) folder: String,
    /// a same-folder worker (`maestro worktree create --here`): no branch or merge of its own
    pub(crate) here: bool,
    /// a same-folder worker that reported and was closed: not shown in the sidebar
    pub(crate) closed: bool,
    /// an agent a person added to a folder that already had one: `here` is true too, but it is nobody's worker and never closes
    pub(crate) peer: bool,
    /// why its 대화 포크 is disabled, shown beside it (`fork::blocked`); None = it may fork
    fork_off: Option<String>,
}

/// The name the project's coordinating agent (role "maestro") is shown and addressed by. It is fixed (the agent
/// settings dialog hides it), so it is always this one, whatever an older meta file saved ("Maestro" before the
/// rename: docs/features/ui/terms.md).
/// The name the project folder's agent once had to carry: kept in its meta from then, it reads as no name.
const OLD_LEAD_NAME: &str = "Lead";

/// The project folder's agent goes by its own name, or by the folder's when it has none (or the old fixed one).
pub(crate) fn project_agent_name(name: Option<String>, path: &str) -> Option<String> {
    name.filter(|n| !n.is_empty() && n != OLD_LEAD_NAME).or_else(|| std::path::Path::new(path).file_name().map(|n| n.to_string_lossy().into_owned()))
}

pub(crate) fn info(state: &AppState, f: &Files, path: String, branch: String) -> WorktreeInfo {
    let meta = f.read_meta().unwrap_or_default();
    let is_lead = meta.role.as_deref() == Some("maestro");
    let info_level = agent::info_of(&meta).to_string();
    let some = |s: String| Some(s).filter(|s| !s.is_empty());
    let owner = state.get(&path).filter(|a| a.alive()).map(|a| a.owner());
    let fork_off = fork::blocked(&meta).map(String::from);
    WorktreeInfo {
        runtime: owner.as_ref().map(|o| o.kind),
        runtime_note: owner.and_then(|o| o.note).map(|n| n.view()),
        state: state.get(&path).map(|a| a.state.lock().unwrap().clone()).unwrap_or(AgentState::Idle),
        adapter_id: some(meta.adapter_id),
        permission_mode: some(meta.permission_mode),
        name: if is_lead { project_agent_name(meta.name, &path) } else { meta.name },
        description: meta.description,
        model: meta.model.filter(|m| !m.is_empty()),
        effort: meta.effort.filter(|e| !e.is_empty()),
        info_level,
        suggest: meta.suggest.filter(|s| s == "auto"),
        is_maestro: is_lead,
        workers: meta.workers,
        refs: meta.refs,
        external: false,
        personas: vec![],
        base_branch: meta.base_branch,
        merge_mode: None,
        docs: vec![],
        folder: util::folder_of(&path).to_string(),
        here: util::here_slug(&path).is_some(),
        closed: meta.closed,
        // only a `<folder>|<slug>` agent is one: the folder's own agent is never "added to" its folder
        peer: meta.peer && util::here_slug(&path).is_some(),
        fork_off,
        path,
        branch,
    }
}

/// The slugs of the `<stem>~<slug>.json` metas among `names` (the file names of a project's agents dir): the other
/// agents of the folder whose own meta is `<stem>.json` (helpers and peers). Sorted case-insensitively.
fn here_slugs(stem: &str, names: &[String]) -> Vec<String> {
    let mut out: Vec<String> = names
        .iter()
        .filter_map(|n| n.strip_suffix(".json")?.split_once('~'))
        // what else sits beside a meta has a `.` left in it (`~x.notes.json`, `~x.json.bak`, a temp file), and a
        // slug never has `.` or `~` (`util::here_key`)
        .filter(|(head, slug)| head.eq_ignore_ascii_case(stem) && !slug.is_empty() && !slug.contains(['.', '~']))
        .map(|(_, slug)| slug.to_string())
        .collect();
    out.sort_by_key(|s| s.to_lowercase());
    out.dedup();
    out
}

/// The file names in a project's agents dir, read once per listing (empty when it isn't there).
fn agent_file_names(pdir: &Path) -> Vec<String> {
    let Ok(dir) = std::fs::read_dir(pdir.join("agents")) else { return vec![] };
    dir.flatten().map(|e| e.file_name().to_string_lossy().to_string()).collect()
}

/// The `<folder>|<slug>` agents of `folder` with their files, from `names`.
fn here_agents(app: &AppHandle, project_root: &str, folder: &str, names: &[String]) -> Result<Vec<(String, Files)>, String> {
    let of = files(app, project_root, folder)?.meta;
    let stem = of.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
    let mut out = vec![];
    for slug in here_slugs(&stem, names) {
        let key = util::here_key(folder, &slug);
        let f = files(app, project_root, &key)?;
        out.push((key, f));
    }
    Ok(out)
}

/// The project's worktrees, plus its Maestro (first) when one was created: the folder agents (the Lead, then the
/// order of `git worktree list`), then each folder's other agents by slug. The order those were made in can't be
/// told: a meta is written whole over the previous one, so its file times say nothing about its making.
pub(crate) fn worktree_infos(app: &AppHandle, state: &AppState, project_root: &str) -> Result<Vec<WorktreeInfo>, String> {
    let pdir = worktree::project_dir(&home(app)?, project_root);
    let mut out = vec![];
    let mf = files(app, project_root, project_root)?;
    if mf.read_meta().is_some() {
        let mut m = info(state, &mf, project_root.replace('\\', "/"), worktree::current_branch(project_root));
        m.merge_mode = Some(project::merge_mode(&home(app)?, project_root));
        out.push(m);
    }
    for (path, branch) in worktree::list(project_root)? {
        let mut w = info(state, &files(app, project_root, &path)?, path, branch);
        w.external = !worktree::is_managed(&w.path, &pdir);
        out.push(w);
    }
    // the other agents of each folder (`<folder>|<slug>`: `--here` helpers and the agents a person added), by their
    // meta files next to the folder agent's; on the folder's branch
    let names = agent_file_names(&pdir);
    let folders = out.len(); // only folder agents so far
    for i in 0..folders {
        // a folder with no agent of its own has none beside it
        if out[i].adapter_id.is_none() {
            continue;
        }
        let (folder, branch) = (out[i].folder.clone(), out[i].branch.clone());
        for (key, f) in here_agents(app, project_root, &folder, &names)? {
            if f.read_meta().is_some() {
                out.push(info(state, &f, key, branch.clone()));
            }
        }
    }
    let home = home(app)?;
    for w in &mut out {
        let (personas, docs): (Vec<&String>, Vec<&String>) = w.refs.iter().partition(|r| library::is_persona(&home, r));
        let titles = |v: Vec<&String>| v.into_iter().map(|r| library::title_of(Path::new(r))).collect();
        (w.personas, w.docs) = (titles(personas), titles(docs));
    }
    Ok(out)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreateMaestroReq {
    project_root: String,
    adapter_id: String,
    permission_mode: String,
    model: String,
    /// where its workers branch off ("" = the repo's default branch)
    #[serde(default)]
    base_branch: String,
    /// auto ("auto" = on, "" = off)
    #[serde(default)]
    suggest: String,
    /// 정보량 ("" = never picked: `agent::info_of`)
    #[serde(default)]
    info_level: String,
}

/// What a new agent the user picked must be before anything is made: a known agent Maestro can run, with a mode it
/// takes.
fn check_new_agent(adapter_id: &str, permission_mode: &str, model: &str) -> Result<(), String> {
    let def = catalog::require(adapter_id)?;
    if !def.launchable() {
        return Err(format!("{}은(는) 아직 에이전트로 실행할 수 없어요", def.name));
    }
    catalog::validate_permission(adapter_id, permission_mode)?;
    agent::check_model(model.trim())
}

/// The Maestro's project: a Git repo with a commit (it merges into a branch), and its base branch a local one.
fn check_maestro_project(project_root: &str, base_branch: &str) -> Result<(), String> {
    match worktree::repo_state(project_root) {
        "none" => return Err("Git 저장소가 아니에요".into()),
        "empty" => return Err("아직 커밋이 없는 저장소예요. 첫 커밋을 만든 뒤 다시 해 주세요".into()),
        _ => {}
    }
    check_base_branch(project_root, base_branch)
}

/// A base branch ("" = the repo's default) is a local branch of the project: merges go into it there.
fn check_base_branch(project_root: &str, base_branch: &str) -> Result<(), String> {
    if !base_branch.is_empty() && !worktree::has_local_branch(project_root, base_branch) {
        return Err(format!("이 프로젝트에 없는 브랜치예요: {base_branch}"));
    }
    Ok(())
}

/// Writes an agent's meta (`write`) and starts it (`start`); a start that fails takes the meta away again, so no
/// half-made agent stays and the same one can be made again (`Files::check_free` passes). A failed write leaves the
/// file as it was. `create_worktree` does the same with its worktree.
fn create_with_rollback<T>(meta: &Path, write: impl FnOnce() -> Result<(), String>, start: impl FnOnce() -> Result<T, String>) -> Result<T, String> {
    write()?;
    start().inspect_err(|_| {
        let _ = std::fs::remove_file(meta);
    })
}

/// The project's Maestro: a coordinator agent on the project folder itself (main branch), started right away.
/// Everything is checked before its meta is written.
#[tauri::command]
async fn create_maestro(app: AppHandle, state: State<'_, AppState>, req: CreateMaestroReq) -> Result<WorktreeInfo, String> {
    let f = files(&app, &req.project_root, &req.project_root)?;
    f.check_free("이 프로젝트 폴더에는 이미 에이전트가 있어요")?;
    let base = req.base_branch.trim().to_string();
    check_new_agent(&req.adapter_id, &req.permission_mode, &req.model)?;
    check_maestro_project(&req.project_root, &base)?;
    let meta = AgentMeta {
        adapter_id: req.adapter_id,
        permission_mode: req.permission_mode,
        model: Some(req.model.trim().to_string()).filter(|m| !m.is_empty()),
        suggest: agent::suggest_level(&req.suggest)?,
        info_level: agent::info_level(&req.info_level)?,
        role: Some("maestro".into()),
        base_branch: Some(base).filter(|b| !b.is_empty()),
        ..Default::default()
    };
    create_with_rollback(&f.meta, || f.write_meta(&meta), || ensure(&app, &state, &req.project_root, &req.project_root))?;
    worktree_infos(&app, &state, &req.project_root)?.into_iter().find(|w| w.is_maestro).ok_or("프로젝트 폴더의 에이전트를 만들지 못했어요".into())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct AttachReq {
    project_root: String,
    worktree_path: String,
    adapter_id: String,
    permission_mode: String,
    model: String,
    /// auto ("auto" = on, "" = off)
    #[serde(default)]
    suggest: String,
    /// 정보량 ("" = never picked: `agent::info_of`)
    #[serde(default)]
    info_level: String,
}

/// Puts an agent on a worktree that has none yet (one made outside Maestro), started right away.
#[tauri::command]
async fn attach_agent(app: AppHandle, state: State<'_, AppState>, req: AttachReq) -> Result<(), String> {
    let f = files(&app, &req.project_root, &req.worktree_path)?;
    f.check_free("이미 에이전트가 있는 워크트리예요")?;
    check_new_agent(&req.adapter_id, &req.permission_mode, &req.model)?;
    let meta = AgentMeta {
        adapter_id: req.adapter_id,
        permission_mode: req.permission_mode,
        model: Some(req.model.trim().to_string()).filter(|m| !m.is_empty()),
        suggest: agent::suggest_level(&req.suggest)?,
        info_level: agent::info_level(&req.info_level)?,
        ..Default::default()
    };
    create_with_rollback(&f.meta, || f.write_meta(&meta), || ensure(&app, &state, &req.project_root, &req.worktree_path).map(|_| ()))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct AddAgentReq {
    project_root: String,
    /// the worktree it joins: a folder of this project that already has an agent
    folder: String,
    adapter_id: String,
    permission_mode: String,
    #[serde(default)]
    model: String,
    /// "" = its kind's name ("Codex"), numbered when taken
    #[serde(default)]
    name: String,
    #[serde(default)]
    description: String,
    #[serde(default)]
    suggest: String,
    #[serde(default)]
    info_level: String,
}

/// The name an added agent gets: the one typed, else its kind's name, then "<kind> 2", "<kind> 3"… while the folder
/// has it.
fn peer_name(typed: &str, kind: &str, taken: &dyn Fn(&str) -> bool) -> Result<String, String> {
    let typed = typed.trim();
    if !typed.is_empty() {
        if typed.chars().count() > agent::NAME_MAX {
            return Err(format!("이름은 {}자까지 쓸 수 있어요", agent::NAME_MAX));
        }
        if taken(typed) {
            return Err(format!("이 워크트리에 '{typed}' 에이전트가 이미 있어요"));
        }
        return Ok(typed.to_string());
    }
    std::iter::once(kind.to_string()).chain((2..=99).map(|n| format!("{kind} {n}"))).find(|n| !taken(n)).ok_or_else(|| "쓸 수 있는 이름이 없어요".to_string())
}

/// One more agent in a worktree that has one ("+ 에이전트"): a peer of the agents there, nobody's worker.
#[tauri::command]
async fn add_agent(app: AppHandle, state: State<'_, AppState>, req: AddAgentReq) -> Result<WorktreeInfo, String> {
    check_new_agent(&req.adapter_id, &req.permission_mode, &req.model)?;
    let all = worktree_infos(&app, &state, &req.project_root)?;
    let folder = util::path_key(&req.folder);
    let host = all.iter().find(|w| !w.here && util::path_key(&w.path) == folder).ok_or("이 프로젝트에 없는 워크트리예요")?;
    // every `<folder>|<slug>` agent has a folder agent: listing and discard find it through that one's meta
    if host.adapter_id.is_none() {
        return Err("이 워크트리에는 아직 에이전트가 없어요".into());
    }
    // a name is taken by an agent of the folder showing it, and by a meta file its slug already names (a helper
    // that closed; another name with the same slug, "a b" and "a_b")
    let taken = |n: &str| {
        let named = all.iter().any(|w| util::path_key(&w.folder) == folder && w.name.as_deref().is_some_and(|x| x.to_lowercase() == n.to_lowercase()));
        named || files(&app, &req.project_root, &util::here_key(&host.folder, n)).is_ok_and(|f| f.meta.exists())
    };
    let name = peer_name(&req.name, catalog::require(&req.adapter_id)?.name, &taken)?;
    let made = CreateAgentReq {
        project_root: req.project_root.clone(),
        adapter_id: req.adapter_id,
        permission_mode: req.permission_mode,
        name,
        description: req.description,
        model: req.model,
        suggest: req.suggest,
        info_level: req.info_level,
        ..Default::default()
    };
    let info = create_here(&app, &state, made, &host.folder, host.branch.clone(), HereKind::Peer)?;
    // every window reloads this project's worktrees (a popped-out one too)
    let _ = app.emit("maestro://worktrees", &req.project_root);
    Ok(info)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpdateAgentReq {
    project_root: String,
    worktree_path: String,
    #[serde(flatten)]
    patch: agent::AgentPatch,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct UpdateAgentResult {
    info: WorktreeInfo,
    applied: agent::Applied,
}

/// The agent settings dialog: name, description, permission mode, model and (the Maestro's) base branch of an
/// agent made before. Saved at once. A running chat runtime takes a new mode, model or reasoning level as it runs
/// (`Agent::apply_live`); otherwise a running agent keeps what it started with until it restarts (`applied:
/// "restart"`, `restart_agent`). Under the start lock, so no start reads the meta half-way, and as one
/// `update_meta`, so a turn writing its conversation id meanwhile neither undoes the change nor is undone by it.
#[tauri::command]
async fn update_agent(app: AppHandle, state: State<'_, AppState>, req: UpdateAgentReq) -> Result<UpdateAgentResult, String> {
    let lock = state.start_lock(&req.worktree_path);
    let (applied, live) = {
        let _one = lock.lock().unwrap_or_else(|e| e.into_inner());
        let f = files(&app, &req.project_root, &req.worktree_path)?;
        let alive = state.get(&req.worktree_path).is_some_and(|a| a.alive());
        f.update_meta(|m| {
            let before = m.clone();
            let is_maestro = before.role.as_deref() == Some("maestro");
            let after = before.patched(&req.patch, is_maestro)?;
            // only what changes is checked: an agent made before a rule keeps working
            if after.permission_mode != before.permission_mode {
                catalog::validate_permission(&after.adapter_id, &after.permission_mode)?;
            }
            if after.base_branch != before.base_branch {
                check_base_branch(&req.project_root, after.base_branch.as_deref().unwrap_or(""))?;
            }
            *m = after;
            Ok((agent::applied(alive, &before, m), agent::live_change(&before, m)))
        })?
        .ok_or("이 워크트리에는 에이전트가 없어요")?
    };
    // the chat runtime takes a mode, model or reasoning level as it runs (as Orca's chat): no restart then
    let applied = match (applied, live, state.get(&req.worktree_path)) {
        (agent::Applied::Restart, Some(ch), Some(a)) => {
            let took = tauri::async_runtime::spawn_blocking(move || a.apply_live(&ch)).await.map_err(|e| e.to_string())?;
            if let Err(e) = &took {
                eprintln!("[maestro] live settings not taken, restart instead: {e}");
            }
            if took.is_ok() { agent::Applied::Saved } else { agent::Applied::Restart }
        }
        (applied, _, _) => applied,
    };
    let key = util::path_key(&req.worktree_path);
    let info = worktree_infos(&app, &state, &req.project_root)?.into_iter().find(|w| util::path_key(&w.path) == key).ok_or("저장했지만 에이전트 목록에서 찾지 못했어요")?;
    Ok(UpdateAgentResult { info, applied })
}

/// Restarts an idle agent on the same conversation and view (`Agent::restart`), so a changed mode or model takes
/// effect. Refused while it's off, works, waits on the user or switches views (`agent::can_restart`).
#[tauri::command]
async fn restart_agent(app: AppHandle, project_root: String, worktree_path: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        // its meta first: an agent discarded meanwhile has nothing to restart
        files(&app, &project_root, &worktree_path)?.read_meta().ok_or("이 워크트리에는 에이전트가 없어요")?;
        let a = state.get(&worktree_path).filter(|a| a.alive());
        let key = util::path_key(&worktree_path);
        let approval = app.state::<Approvals>().pending().iter().any(|p| util::path_key(&p.worktree_path) == key);
        let st = a.as_ref().map_or(AgentState::Terminated, |a| a.state.lock().unwrap().clone());
        let waiting = approval || a.as_ref().is_some_and(|a| a.tui_wait().is_some());
        agent::can_restart(a.is_some(), &st, waiting, a.as_ref().is_some_and(|a| a.switching_now()))?;
        let a = a.ok_or(agent::RESTART_OFF)?;
        a.restart()?;
        a.deliver_kept_notes();
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

// ---------- hierarchy (parent → child worktrees) and references (Markdown → worktree) ----------

/// Every agent of the project with its files: the folder agents (Maestro first, then worktrees), then each folder's
/// other agents (`--here` helpers and the agents a person added), found by their meta files.
fn agent_files(app: &AppHandle, project_root: &str) -> Result<Vec<(String, Files)>, String> {
    let mut out = vec![(project_root.replace('\\', "/"), files(app, project_root, project_root)?)];
    for (p, _) in worktree::list(project_root)? {
        let f = files(app, project_root, &p)?;
        out.push((p, f));
    }
    let mut out: Vec<(String, Files)> = out.into_iter().filter(|(_, f)| f.meta.exists()).collect();
    // the `<folder>|<slug>` agents, by the meta files beside each folder agent's
    let names = agent_file_names(&worktree::project_dir(&home(app)?, project_root));
    for i in 0..out.len() {
        let folder = out[i].0.clone();
        out.extend(here_agents(app, project_root, &folder, &names)?);
    }
    Ok(out)
}

/// Makes `child` a worker of `parent`: a tree, so the child leaves any previous parent, and a link
/// that would loop back (child is an ancestor of parent) is refused. The Maestro is never a child, and neither is an
/// agent a person added to a worktree (a peer: nobody's worker, so it has no half state that reports to someone).
pub(crate) fn link(app: &AppHandle, project_root: &str, parent: &str, child: &str) -> Result<(), String> {
    if is_root(project_root, child) {
        return Err("프로젝트 폴더의 에이전트는 다른 에이전트 아래에 둘 수 없어요".into());
    }
    if util::here_slug(child).is_some() && files(app, project_root, child)?.read_meta().is_some_and(|m| m.peer) {
        return Err("워크트리에 더한 에이전트는 에이전트가 될 수 없어요".into());
    }
    let agents = agent_files(app, project_root)?;
    let metas: Vec<(String, &Files, AgentMeta)> = agents.iter().filter_map(|(p, f)| f.read_meta().map(|m| (p.clone(), f, m))).collect();
    let tree: Vec<(String, Vec<String>)> = metas.iter().map(|(p, _, m)| (p.clone(), m.workers.clone())).collect();
    for ((_, f, m), workers) in metas.iter().zip(relink(&tree, parent, child)?) {
        if workers != m.workers {
            // only the workers: whatever else changed since the read above stays
            f.update_meta(|cur| {
                cur.workers = workers;
                Ok(())
            })?;
        }
    }
    Ok(())
}

/// The hierarchy after making `child` a worker of `parent`: (agent path, its workers) in, new workers per
/// agent out. A tree, so the child leaves its previous parent; a link that would loop back is refused, between
/// agents and between folders (two worktrees never lead each other, whichever of their agents the lines start from).
fn relink(tree: &[(String, Vec<String>)], parent: &str, child: &str) -> Result<Vec<Vec<String>>, String> {
    let same = |a: &str, b: &str| a.replace('\\', "/").eq_ignore_ascii_case(&b.replace('\\', "/"));
    if same(parent, child) {
        return Err("자기 자신과는 연결할 수 없어요".into());
    }
    if !tree.iter().any(|(p, _)| same(p, parent)) {
        return Err("상위 블록에 에이전트 설정이 없어요".into());
    }
    let parent_of = |x: &str| tree.iter().find(|(_, ws)| ws.iter().any(|w| same(w, x))).map(|(p, _)| p.clone());
    let mut up = Some(parent.to_string());
    while let Some(p) = up {
        if same(&p, child) {
            return Err("연결하면 고리가 생겨요 (하위 블록을 상위로 둘 수 없어요)".into());
        }
        up = parent_of(&p);
    }
    // the same question between folders: an agent added to worktree A may lead worktree B, and the walk above
    // never reaches A from there (it goes up from the added agent, which has no parent)
    let fk = |p: &str| util::path_key(util::folder_of(p));
    if fk(parent) != fk(child) {
        // the folders above the parent's: whoever leads an agent of a folder from another folder, and theirs
        let mut above = vec![fk(parent)];
        let mut i = 0;
        while i < above.len() {
            for (p, ws) in tree {
                if fk(p) != above[i] && !above.contains(&fk(p)) && ws.iter().any(|w| fk(w) == above[i]) {
                    above.push(fk(p));
                }
            }
            i += 1;
        }
        if above[1..].contains(&fk(child)) {
            return Err("연결하면 고리가 생겨요 (하위 블록을 상위로 둘 수 없어요)".into());
        }
    }
    Ok(tree
        .iter()
        .map(|(p, ws)| {
            let mut ws: Vec<String> = ws.iter().filter(|w| !same(w, child)).cloned().collect();
            if same(p, parent) {
                ws.push(child.replace('\\', "/"));
            }
            ws
        })
        .collect())
}

#[cfg(test)]
mod tests {
    #[test]
    fn the_project_folder_agent_goes_by_its_own_name() {
        assert_eq!(super::project_agent_name(Some("지휘".into()), "C:/work/shop").as_deref(), Some("지휘"));
        // no name, or the one it was once made to carry: the folder's
        assert_eq!(super::project_agent_name(None, "C:/work/shop").as_deref(), Some("shop"));
        assert_eq!(super::project_agent_name(Some("Lead".into()), "C:/work/shop").as_deref(), Some("shop"));
        assert_eq!(super::project_agent_name(Some(String::new()), "C:/work/shop").as_deref(), Some("shop"));
    }

    #[test]
    fn an_old_agent_canvas_is_folded_onto_its_worktrees() {
        use serde_json::json;
        let base = json!({ "version": "1.0.0", "nodes": [
            { "id": "term_C:/p/wt", "type": "pty_terminal_node", "position": { "x": 0, "y": 0 }, "width": 336 },
            { "id": "a", "type": "struct_block", "position": { "x": 400, "y": 0 }, "width": 200 }
        ], "edges": [] });
        let side = json!({ "nodes": [
            { "id": "term_C:/p/wt|Codex", "type": "pty_terminal_node", "position": { "x": 0, "y": 0 } },
            { "id": "z", "type": "zone", "position": { "x": 0, "y": 0 }, "width": 300 },
            { "id": "b", "type": "struct_block", "parentId": "z", "position": { "x": 10, "y": 10 } },
            { "id": "a", "type": "struct_block", "position": { "x": 0, "y": 0 } }
        ], "edges": [
            { "id": "e1", "source": "b", "target": "a" },
            { "id": "e2", "source": "b", "target": "term_C:/p/wt|Codex" }
        ] });
        let all = super::folded(Some(base.clone()), &[side.clone()]).expect("something added");
        let ids: Vec<&str> = all["nodes"].as_array().unwrap().iter().map(|n| n["id"].as_str().unwrap()).collect();
        // its drawings come over, not its own agent block and not an id the worktree's canvas has already
        assert_eq!(ids, ["term_C:/p/wt", "a", "z", "b"]);
        // put to the right of what was there (600 + 240), a block inside an area keeps its place in it
        let at = |id: &str| all["nodes"].as_array().unwrap().iter().find(|n| n["id"] == id).unwrap()["position"]["x"].as_f64().unwrap();
        assert_eq!(at("z"), 840.0);
        assert_eq!(at("b"), 10.0);
        // a line comes along when both its ends are there; one to the old agent block does not
        let edges: Vec<&str> = all["edges"].as_array().unwrap().iter().map(|e| e["id"].as_str().unwrap()).collect();
        assert_eq!(edges, ["e1"]);
        // nothing of its own drawn: nothing to write; no worktree canvas yet: it is started from the old one
        assert!(super::folded(Some(base), &[json!({ "nodes": [{ "id": "term_x", "type": "pty_terminal_node" }] })]).is_none());
        assert_eq!(super::folded(None, &[side]).unwrap()["nodes"].as_array().unwrap().len(), 3);
    }

    #[test]
    fn same_folder_workers_get_canvases_of_their_own() {
        let (a, b) = (super::canvas_file_key("agent-1|리뷰"), super::canvas_file_key("agent-1|검토"));
        assert_ne!(a, b);
        assert!(a.starts_with("agent-1~7c") && a.chars().all(|c| c.is_ascii_alphanumeric() || "-_~".contains(c)));
        // the old keys stay as they were saved
        assert_eq!(super::canvas_file_key("agent-1"), "agent-1");
        assert_eq!(super::canvas_file_key("a.b"), "a_b");
        // an agent the user added keeps a canvas of its own too, apart from its folder's first agent's: the Lead's
        // canvas draws both in one card, the canvases themselves stay per agent
        assert_ne!(super::canvas_file_key("agent-1|Codex"), super::canvas_file_key("agent-1"));
        assert_ne!(super::canvas_file_key("agent-1|Codex"), super::canvas_file_key("agent-1|Codex 2"));
    }

    use super::*;

    #[test]
    fn closing_asks_only_while_agents_work_and_a_stuck_ask_lets_it_go() {
        use std::time::{Duration, Instant};
        assert!(may_close(false, false, None));
        assert!(!may_close(false, true, None));
        assert!(may_close(true, true, None));
        // the question is up: a second close right away doesn't skip it
        assert!(!may_close(false, true, Some(Instant::now())));
        // never answered: the next close goes
        assert!(may_close(false, true, Instant::now().checked_sub(Duration::from_secs(6))));
    }

    #[test]
    fn a_start_follows_the_app_view_not_the_agent() {
        use acp_setup::Want;
        // asked for: that one wins
        assert_eq!(start_want(Some(Want::Cli), agent::View::Chat), Want::Cli);
        assert_eq!(start_want(Some(Want::Auto), agent::View::Cli), Want::Auto);
        // nobody asked: the app's default view
        assert_eq!(start_want(None, agent::View::Chat), Want::Auto);
        assert_eq!(start_want(None, agent::View::Cli), Want::Cli);
        // an old meta that remembered the terminal still reads, and changes nothing
        let old: agent::AgentMeta = serde_json::from_str(r#"{"adapterId":"claude-code","permissionMode":"default","lastView":"cli"}"#).unwrap();
        assert_eq!(old.last_view.as_deref(), Some("cli"));
        assert_eq!(start_want(None, agent::View::Chat), Want::Auto);
        // the default before the main window says anything
        assert_eq!(*AppState::default().view_default.lock().unwrap(), agent::View::Chat);
    }

    #[test]
    fn marked_path_reads_between_markers() {
        assert_eq!(marked_path("hi\n__MAESTRO_PATH__/a:/b__MAESTRO_PATH__bye"), Some("/a:/b"));
        assert_eq!(marked_path("no markers"), None);
        assert_eq!(marked_path("__MAESTRO_PATH____MAESTRO_PATH__"), None);
        assert_eq!(marked_path("__MAESTRO_PATH__/cut"), None);
    }

    #[test]
    fn probe_shells_skip_foreign_syntax_and_end_with_the_default() {
        assert_eq!(probe_shells(Some("/opt/homebrew/bin/fish"), true), ["/opt/homebrew/bin/fish", "/bin/zsh"]);
        assert_eq!(probe_shells(Some("/bin/zsh"), true), ["/bin/zsh"]);
        assert_eq!(probe_shells(Some("/usr/local/bin/nu"), true), ["/bin/zsh"]);
        assert_eq!(probe_shells(Some("/bin/tcsh"), false), ["/bin/bash"]);
        assert_eq!(probe_shells(None, true), ["/bin/zsh"]);
        assert_eq!(probe_shells(Some("  "), false), ["/bin/bash"]);
    }

    #[test]
    fn known_dirs_are_added_after_the_users_path() {
        let home = std::path::Path::new("/Users/me");
        let there = |p: &std::path::Path| {
            let p = p.to_string_lossy().replace('\\', "/");
            p == "/opt/homebrew/bin" || p == "/usr/local/bin" || p == "/Users/me/.local/bin"
        };
        let out = with_known_dirs("/usr/bin:/bin:/usr/local/bin/", Some(home), there).replace('\\', "/");
        assert_eq!(out, "/usr/bin:/bin:/usr/local/bin/:/opt/homebrew/bin:/Users/me/.local/bin");
        // no home: only the absolute ones
        assert_eq!(with_known_dirs("", None, there), "/opt/homebrew/bin:/usr/local/bin");
        // nothing exists: the PATH as it was
        assert_eq!(with_known_dirs("/a::/b", Some(home), |_| false), "/a:/b");
    }

    #[cfg(unix)]
    #[test]
    fn login_shell_probe_is_bounded() {
        use std::os::unix::fs::PermissionsExt;
        let dir = std::env::temp_dir().join(format!("maestro-shellprobe-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let script = |name: &str, body: &str| {
            let p = dir.join(name);
            std::fs::write(&p, format!("#!/bin/sh\n{body}\n")).unwrap();
            std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o755)).unwrap();
            p.to_string_lossy().to_string()
        };
        // an rc that never finishes: startup goes on with the inherited PATH
        let slow = script("slow", "sleep 30");
        let t = std::time::Instant::now();
        assert_eq!(login_shell_path(&slow, 1.0), None);
        assert!(t.elapsed() < std::time::Duration::from_secs(10), "{:?}", t.elapsed());
        // a greeting around the markers, and the probe marker reaches the rc. A script just written may not run at
        // once ("text file busy": another test's fork may still hold its write handle until its exec): asked again
        let ok = script("ok", "printf 'motd\\n__MAESTRO_PATH__/x:%s__MAESTRO_PATH__' \"$MAESTRO_SHELL_PROBE\"");
        let mut got = None;
        for _ in 0..20 {
            got = login_shell_path(&ok, 5.0);
            if got.is_some() {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(100));
        }
        assert_eq!(got.as_deref(), Some("/x:1"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn away_clock_counts_projects_no_window_shows() {
        let set = |v: &[&str]| v.iter().map(|s| s.to_string()).collect::<HashSet<_>>();
        let mut a = Away::default();
        a.show("main", set(&["a", "b"]));
        a.show("ws-1", set(&["b", "c"]));
        assert!(a.left.is_empty());
        a.show("main", set(&["a"])); // b still in the pop-out
        assert!(!a.left.contains_key("b"));
        a.show("ws-1", HashSet::new()); // pop-out closed: b and c are away now
        assert!(a.left.contains_key("b") && a.left.contains_key("c") && !a.left.contains_key("a"));
        a.show("main", set(&["a", "c"])); // c back on screen
        assert!(!a.left.contains_key("c"));
    }

    #[test]
    fn repo_root_spellings_match() {
        assert!(same_root("C:/dev/app", "C:/dev/app/"));
        assert!(same_root("C:\\dev\\app", "C:/dev/app"));
        assert!(!same_root("C:/dev/app", "C:/dev/app2"));
        #[cfg(windows)]
        assert!(same_root("c:/Dev/App", "C:/dev/app"));
    }

    #[test]
    fn editor_paths_stay_inside_the_worktree() {
        let base = std::env::temp_dir().join(format!("maestro-inside-{}", std::process::id()));
        std::fs::create_dir_all(base.join("src")).unwrap();
        std::fs::write(base.join("src/a.ts"), "x").unwrap();
        let b = base.to_string_lossy();
        assert!(inside(&b, "src/a.ts").is_ok());
        assert!(inside(&b, "src/new.ts").is_ok()); // not created yet
        assert!(inside(&b, "../outside.txt").is_err());
        assert!(inside(&b, "src/../../outside.txt").is_err());
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn relink_keeps_a_tree() {
        let t = |v: &[(&str, &[&str])]| v.iter().map(|(p, ws)| (p.to_string(), ws.iter().map(|w| w.to_string()).collect())).collect::<Vec<(String, Vec<String>)>>();
        let tree = t(&[("M", &["A"]), ("A", &["B"]), ("B", &[]), ("C", &[])]);
        // C moves under A
        assert_eq!(relink(&tree, "A", "C").unwrap(), [vec!["A"], vec!["B", "C"], vec![], vec![]]);
        // B moves from A to M: one parent only
        assert_eq!(relink(&tree, "M", "B").unwrap(), [vec!["A", "B"], vec![], vec![], vec![]]);
        // A under its own descendant B would loop
        assert!(relink(&tree, "B", "A").is_err());
        assert!(relink(&tree, "A", "a").is_err()); // self, case-insensitive
        assert!(relink(&tree, "X", "C").is_err()); // unknown parent
        // between folders too: worktree a's added agent leads b, so b never leads a
        let tree = t(&[("C:/p", &["C:/p/a"]), ("C:/p/a", &[]), ("C:/p/a|Codex", &["C:/p/b"]), ("C:/p/b", &[])]);
        assert!(relink(&tree, "C:/p/b", "C:/p/a").is_err());
        // a helper in its maker's folder is never asked that
        assert!(relink(&tree, "C:/p/a", "C:/p/a|리뷰").is_ok());
        // and a folder nobody leads from can go under an added agent
        let tree = t(&[("C:/p", &["C:/p/a"]), ("C:/p/a", &[]), ("C:/p/a|Codex", &["C:/p/b"]), ("C:/p/b", &[]), ("C:/p/c", &[])]);
        assert_eq!(relink(&tree, "C:/p/a|Codex", "C:/p/c").unwrap()[2], ["C:/p/b", "C:/p/c"]);
    }

    #[test]
    fn here_agents_are_found_by_their_meta_files() {
        let names = |v: &[&str]| v.iter().map(|n| n.to_string()).collect::<Vec<String>>();
        let dir = names(&[
            "agent-1.json",
            "agent-1~리뷰.json",
            "agent-1~리뷰.notes.json",
            "agent-1~리뷰.settings.json",
            "agent-1~리뷰.stop.json",
            "agent-1~리뷰.json.bak",
            "agent-1~리뷰.json.corrupt-1",
            "agent-1~리뷰.brief.md",
            "agent-1~Codex.json",
            "AGENT-1~big.json",
            "agent-10~x.json",
            "agent-1~.json",
            "agent-1~a~b.json",
            ".agent-1~t.json.1.2.tmp",
        ]);
        assert_eq!(here_slugs("agent-1", &dir), ["big", "Codex", "리뷰"]);
        // the Lead's folder and a worktree made outside Maestro have them the same way
        assert_eq!(here_slugs("maestro", &names(&["maestro.json", "maestro~Codex.json"])), ["Codex"]);
        assert_eq!(here_slugs("ext-0a1b2c3d", &names(&["ext-0a1b2c3d~검토.json"])), ["검토"]);
        assert!(agent_file_names(Path::new("Z:/no/such/project")).is_empty());
    }

    #[test]
    fn info_tells_a_peer_from_a_helper() {
        let dir = util::unique_temp_dir("maestro-peer-info");
        let f = Files { meta: dir.join("agents").join("wt~Codex.json") };
        let meta = AgentMeta { adapter_id: "codex".into(), permission_mode: "default".into(), name: Some("Codex".into()), peer: true, ..Default::default() };
        f.write_meta(&meta).unwrap();
        let w = info(&AppState::default(), &f, "C:/p/wt|Codex".into(), "feat".into());
        assert!(w.here && w.peer && w.folder == "C:/p/wt" && w.branch == "feat");
        // every meta written before `peer` is a helper's
        f.write_meta(&AgentMeta { peer: false, ..meta.clone() }).unwrap();
        let w = info(&AppState::default(), &f, "C:/p/wt|Codex".into(), "feat".into());
        assert!(w.here && !w.peer);
        // a folder's own agent is never one, whatever its file says
        f.write_meta(&meta).unwrap();
        let w = info(&AppState::default(), &f, "C:/p/wt".into(), "feat".into());
        assert!(!w.here && !w.peer);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn an_added_agent_is_named_after_its_kind_and_numbered_when_taken() {
        let none = |_: &str| false;
        assert_eq!(peer_name("", "Codex", &none), Ok("Codex".into()));
        let one = |n: &str| n.eq_ignore_ascii_case("codex");
        assert_eq!(peer_name("", "Codex", &one), Ok("Codex 2".into()));
        let two = |n: &str| n.eq_ignore_ascii_case("codex") || n == "Codex 2";
        assert_eq!(peer_name("  ", "Codex", &two), Ok("Codex 3".into()));
        assert_eq!(peer_name(" 리뷰어 ", "Codex", &none), Ok("리뷰어".into()));
        // a name the user typed is never changed for them
        assert!(peer_name("Codex", "Codex", &one).unwrap_err().contains("이미 있어요"));
        assert!(peer_name(&"가".repeat(agent::NAME_MAX), "Codex", &none).is_ok());
        assert!(peer_name(&"가".repeat(agent::NAME_MAX + 1), "Codex", &none).is_err());
        assert!(peer_name("", "Codex", &|_: &str| true).is_err());
    }

    #[test]
    fn a_taken_here_name_says_whose_it_is() {
        let helper = HereKind::Helper { keep_open: false };
        assert!(here_taken(&helper, false, "리뷰").contains("maestro send --to 리뷰"));
        // the user's agent of that name never reports: the maker is not sent to it
        let t = here_taken(&helper, true, "Codex");
        assert!(t.contains("사용자가 더한") && !t.contains("maestro send"));
        assert!(here_taken(&HereKind::Peer, false, "Codex").contains("이미 있어요") && here_taken(&HereKind::Peer, true, "Codex").contains("이미 있어요"));
    }

    #[test]
    fn discarding_a_folder_takes_all_its_agents_and_a_peer_only_its_helpers() {
        let t = |v: &[(&str, &[&str])]| v.iter().map(|(p, ws)| (p.to_string(), ws.iter().map(|w| w.to_string()).collect())).collect::<Vec<(String, Vec<String>)>>();
        let agents = t(&[
            ("C:/p/wt", &["C:/p/wt|리뷰", "C:/p/wt2"]),
            ("C:/p/wt|리뷰", &[]),
            ("C:/p/wt|Codex", &["C:/p/wt|검토", "C:/p/wt3"]),
            ("C:/p/wt|검토", &[]),
            ("C:/p/wt2", &[]),
            ("C:/p/wt3", &[]),
        ]);
        // the folder's agent: every other agent of the folder, whoever made it
        assert_eq!(goes_with("C:/p/wt", &agents), ["C:/p/wt|리뷰", "C:/p/wt|Codex", "C:/p/wt|검토"]);
        assert_eq!(goes_with(r"C:\P\wt", &agents).len(), 3);
        // an added agent: the helpers it made, not the worktree it leads
        assert_eq!(goes_with("C:/p/wt|Codex", &agents), ["C:/p/wt|검토"]);
        assert!(goes_with("C:/p/wt|리뷰", &agents).is_empty());
        // a worktree with nobody beside it, and never a worktree key
        assert!(goes_with("C:/p/wt2", &agents).is_empty());
        for target in ["C:/p/wt", "C:/p/wt|Codex", "C:/p/wt|리뷰", "C:/p/wt2"] {
            assert!(goes_with(target, &agents).iter().all(|k| util::here_slug(k).is_some()), "{target}");
        }
        // a helper's helper goes with the one above it
        let deep = t(&[("C:/p/wt", &[]), ("C:/p/wt|Codex", &["C:/p/wt|a"]), ("C:/p/wt|a", &["C:/p/wt|b"]), ("C:/p/wt|b", &["C:/p/wt|Codex"])]);
        assert_eq!(goes_with("C:/p/wt|Codex", &deep), ["C:/p/wt|a", "C:/p/wt|b"]);
    }

    #[test]
    fn the_project_folder_is_never_merged_whichever_agent_asks() {
        assert!(merge_folder("C:/p", "C:/p").is_err());
        assert!(merge_folder("C:/p", "C:\\p|Codex").is_err());
        assert_eq!(merge_folder("C:/p", "C:/p/wt|Codex"), Ok("C:/p/wt"));
        assert_eq!(merge_folder("C:/p", "C:/p/wt"), Ok("C:/p/wt"));
    }

    #[test]
    fn a_failed_start_takes_the_meta_away() {
        let dir = util::unique_temp_dir("maestro-rollback");
        let f = Files { meta: dir.join("agents").join("maestro.json") };
        let meta = AgentMeta { adapter_id: "claude-code".into(), permission_mode: "default".into(), role: Some("maestro".into()), ..Default::default() };
        let r: Result<(), String> = create_with_rollback(&f.meta, || f.write_meta(&meta), || Err("시작 실패".into()));
        assert_eq!(r, Err("시작 실패".into()));
        assert!(!f.meta.exists());
        // nothing half-made: the same one can be made again
        assert!(f.check_free("이미 있어요").is_ok());
        assert_eq!(create_with_rollback(&f.meta, || f.write_meta(&meta), || Ok(7)), Ok(7));
        assert_eq!(f.read_meta().map(|m| m.permission_mode), Some("default".into()));
        assert!(f.check_free("이미 있어요").is_err());
        // a write that fails starts nothing
        let mut started = false;
        let r: Result<(), String> = create_with_rollback(&f.meta, || Err("못 씀".into()), || {
            started = true;
            Ok(())
        });
        assert!(r.is_err() && !started && f.meta.exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_maestro_needs_a_repo_with_a_commit_and_a_real_base_branch() {
        let dir = util::unique_temp_dir("maestro-check");
        let (plain, empty, repo) = (dir.join("plain"), dir.join("empty"), dir.join("repo"));
        for d in [&plain, &empty, &repo] {
            std::fs::create_dir_all(d).unwrap();
        }
        let s = |p: &PathBuf| p.to_string_lossy().replace('\\', "/");
        std::fs::write(repo.join("a.txt"), "a").unwrap();
        worktree::init_repo(&s(&repo)).unwrap(); // branch main, one commit
        assert!(std::process::Command::new("git").arg("-C").arg(&empty).args(["init", "-b", "main"]).output().unwrap().status.success());
        assert!(check_maestro_project(&s(&plain), "").is_err());
        assert!(check_maestro_project(&s(&empty), "").is_err());
        assert!(check_maestro_project(&s(&repo), "").is_ok());
        assert!(check_maestro_project(&s(&repo), "main").is_ok());
        assert_eq!(check_maestro_project(&s(&repo), "nope"), Err("이 프로젝트에 없는 브랜치예요: nope".into()));
        // the agent and its mode are checked too, before anything is written
        assert!(check_new_agent("claude-code", "default", "").is_ok());
        assert!(check_new_agent("claude-code", "default", " opus[1m] ").is_ok());
        assert!(check_new_agent("antigravity", "default", "").is_err());
        assert!(check_new_agent("codex", "default", "").is_ok());
        assert!(check_new_agent("codex", "plan", "").is_err()); // no plan mode in Codex
        assert!(check_new_agent("nope", "default", "").is_err());
        // a model that would run as a command under `cmd.exe /c call <cli>.cmd`
        assert!(check_new_agent("claude-code", "default", "opus&calc").is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }
}

#[tauri::command]
fn link_worktrees(app: AppHandle, project_root: String, parent: String, child: String) -> Result<(), String> {
    link(&app, &project_root, &parent, &child)
}

#[tauri::command]
fn unlink_worktrees(app: AppHandle, project_root: String, parent: String, child: String) -> Result<(), String> {
    // a same-folder worker reports to its parent and closes after: unlinked it would stay listed (it is found by
    // its meta file) but never report or close
    if util::here_slug(&child).is_some() {
        return Err("같은 폴더 에이전트는 연결을 끊을 수 없어요 (지우려면 그 에이전트를 버려요)".into());
    }
    let f = files(&app, &project_root, &parent)?;
    f.update_meta(|m| {
        m.workers.retain(|w| !w.eq_ignore_ascii_case(&child));
        Ok(())
    })
    .map(|_| ())
}

/// Adds or removes a Markdown reference on one agent; with `worktree` empty, removes `md` from every agent
/// (its last block was deleted from the canvas).
#[tauri::command]
fn set_ref(app: AppHandle, state: State<AppState>, project_root: String, worktree: String, md: String, on: bool) -> Result<(), String> {
    set_reference(&app, &state, &project_root, &worktree, &md, on)
}

/// Shared by the canvases and `maestro ref add/remove`.
pub(crate) fn set_reference(app: &AppHandle, state: &AppState, project_root: &str, worktree: &str, md: &str, on: bool) -> Result<(), String> {
    let (app, worktree, md) = (app.clone(), worktree.to_string(), md.to_string());
    set_ref_meta(&app, project_root, &worktree, &md, on)?;
    // a persona takes effect at the agent's next start (system brief); a running agent hears it now
    let home = home(&app)?;
    if !worktree.is_empty() && library::is_persona(&home, &md) {
        if let Some(agent) = state.get(&worktree).filter(|a| a.alive()) {
            let title = library::title_of(Path::new(&md));
            let text = if on {
                format!("[Maestro] 이 워크트리의 페르소나가 '{title}'(으)로 정해졌어요. 지금부터 아래 지침을 따르세요.\n\n{}", std::fs::read_to_string(&md).unwrap_or_default().trim())
            } else {
                format!("[Maestro] 페르소나 '{title}'이(가) 해제됐어요. 그 지침은 더 이상 따르지 않아도 돼요.")
            };
            std::thread::spawn(move || {
                if agent.wait_ready() == Ok(false) {
                    let _ = agent.send(&text, &[], false);
                }
            });
        }
    }
    Ok(())
}

fn set_ref_meta(app: &AppHandle, project_root: &str, worktree: &str, md: &str, on: bool) -> Result<(), String> {
    let targets = if worktree.is_empty() { agent_files(app, project_root)?.into_iter().map(|(_, f)| f).collect() } else { vec![files(app, project_root, worktree)?] };
    for f in targets {
        // an unreadable meta is skipped (the user is told), as before
        if f.read_meta().is_none() {
            continue;
        }
        f.update_meta(|m| {
            let had = m.refs.iter().any(|r| r.eq_ignore_ascii_case(md));
            if on && !had {
                m.refs.push(md.replace('\\', "/"));
            } else if !on && had {
                m.refs.retain(|r| !r.eq_ignore_ascii_case(md));
            }
            Ok(())
        })?;
    }
    Ok(())
}

/// Where new worktrees branch off by default: the Maestro's base branch, else the repo's default branch.
pub(crate) fn base_branch(app: &AppHandle, project_root: &str) -> String {
    files(app, project_root, project_root).ok().and_then(|f| f.read_meta()).and_then(|m| m.base_branch).unwrap_or_else(|| worktree::default_branch(project_root))
}

#[tauri::command]
async fn list_branches(project_root: String) -> Result<Vec<worktree::Branch>, String> {
    worktree::branches(&project_root)
}

#[tauri::command]
async fn list_worktrees(app: AppHandle, state: State<'_, AppState>, project_root: String) -> Result<Vec<WorktreeInfo>, String> {
    worktree_infos(&app, &state, &project_root)
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CreateAgentReq {
    pub(crate) project_root: String,
    pub(crate) adapter_id: String,
    pub(crate) permission_mode: String,
    pub(crate) branch_name: String,
    pub(crate) base_branch: String,
    /// check out `branch_name` as it is (an existing branch) instead of making it new from `base_branch`
    #[serde(default)]
    pub(crate) existing_branch: bool,
    pub(crate) name: String,
    pub(crate) description: String,
    /// "" = the CLI's own default
    pub(crate) model: String,
    /// a fork's reasoning level (the new-worktree dialog leaves it to the CLI)
    #[serde(skip)]
    pub(crate) effort: Option<String>,
    /// auto ("auto" = on, "" = off; a worker gets its maker's)
    #[serde(default)]
    pub(crate) suggest: String,
    /// 정보량 ("" = never picked; a worker gets the one its maker works with)
    #[serde(default)]
    pub(crate) info_level: String,
    /// `maestro worktree create --prompt`: (its caller's path, the instruction), kept for the new agent before it
    /// starts (`control::keep_prompt`), so Claude in a terminal takes it on its command line
    #[serde(skip)]
    pub(crate) first_prompt: Option<(String, String)>,
    /// a fork: the conversation the new agent's is copied from (`fork_agent`, fork.rs)
    #[serde(skip)]
    pub(crate) fork_from: Option<fork::Source>,
}

/// New worktree + its agent, started right away.
#[tauri::command]
async fn create_agent(app: AppHandle, state: State<'_, AppState>, req: CreateAgentReq) -> Result<WorktreeInfo, String> {
    create_worktree(&app, &state, req)
}

/// Shared by the new-worktree dialog and `maestro worktree create`. The agent, its mode and its model are checked
/// before the worktree is made: a mode the agent doesn't take would otherwise run as another (agy runs any mode it
/// doesn't know as accept-edits). It starts on the runtime of the app's 에이전트 보기 (`start_want`), like `ensure`.
/// The project's 워크트리 준비 comes first (prep.rs): local files copied in, then its setup in a '준비' terminal tab
/// once the agent is up (`start_setup`); neither fails the creation.
pub(crate) fn create_worktree(app: &AppHandle, state: &AppState, req: CreateAgentReq) -> Result<WorktreeInfo, String> {
    check_new_agent(&req.adapter_id, &req.permission_mode, &req.model)?;
    let suggest = agent::suggest_level(&req.suggest)?;
    let info_level = agent::info_level(&req.info_level)?;
    let app = app.clone();
    let pdir = worktree::project_dir(&home(&app)?, &req.project_root);
    let keep_branch = req.existing_branch;
    let (path, branch) = worktree::create(&req.project_root, &pdir, &req.branch_name, &req.base_branch, keep_branch)?;
    let path = worktree::norm(&path);
    // before the agent starts, so its first brief says what wasn't copied and that the setup runs. Only files git
    // ignores there are copied, so the worktree stays clean and the clean discard below still works
    let prep_settings = project::prep(&home(&app)?, &req.project_root);
    let copied = prep::copy_local(&req.project_root, &path, &prep_settings.copy_files);
    let (setup, skipped) = prep::choose_setup(&prep_settings.setup_command, &path, project::trusted_in(&pdir));
    let prep_id = prep::begin(&path, copied, setup.as_ref().map(|s| s.label.clone()), skipped);
    let f = Files::new(&pdir, &path);
    let some = |s: String| Some(s.trim().to_string()).filter(|s| !s.is_empty());
    let mut meta = AgentMeta {
        adapter_id: req.adapter_id,
        permission_mode: req.permission_mode,
        name: some(req.name),
        description: some(req.description),
        model: some(req.model),
        suggest,
        info_level,
        keep_branch,
        effort: req.effort,
        ..Default::default()
    };
    // a `maestro send` to the new path can't start a second agent while this one starts
    let lock = state.start_lock(&path);
    let _one = lock.lock().unwrap_or_else(|e| e.into_inner());
    let want = start_want(None, *state.view_default.lock().unwrap());
    if let Some((caller, prompt)) = &req.first_prompt {
        control::keep_prompt(&f.notes(), caller, prompt);
    }
    // a fork resumes its copy of the conversation, made in the new folder the agent's own way (fork.rs)
    let forked = match &req.fork_from {
        Some(src) => home(&app)
            .and_then(|h| {
                let approvals = app.state::<Approvals>();
                fork::copy(&h, src, &path, &meta, &f, &agent::maestro_env(&h, &path, &approvals))
            })
            .map(|id| meta.cli_session_id = Some(id)),
        None => Ok(()),
    };
    let started = forked.and_then(|_| f.write_meta(&meta)).and_then(|_| Agent::spawn(app.clone(), &home(&app)?, &path, &f, meta, want));
    match started {
        Ok(a) => {
            state.agents.lock().unwrap().insert(path.to_lowercase(), a);
            if let Some(s) = setup {
                start_setup(&app, state, &req.project_root, &path, &pdir, s, prep_id);
            }
            Ok(info(state, &f, path, branch))
        }
        Err(e) => {
            prep::forget(&path);
            // don't leave an orphan worktree behind a failed start
            let _ = worktree::discard(&req.project_root, &path, &branch, &req.base_branch, keep_branch, worktree::DiscardChoice::Clean, &[]);
            let _ = std::fs::remove_file(&f.meta);
            Err(e)
        }
    }
}

/// 대화 포크 (docs/features/agents/fork.md): agent `path`'s conversation copied into a new worktree on branch
/// `branch_name`, made from the branch `path` is on, with the same agent, mode, model and levels. Each agent copies
/// its own conversation (fork.rs); an ACP agent only when it advertises `session/fork`. Off the async runtime: the
/// copy may start the agent's own process for seconds.
#[tauri::command]
async fn fork_agent(app: AppHandle, project_root: String, path: String, branch_name: String) -> Result<WorktreeInfo, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        fork_worktree(&app, &state, project_root, &path, branch_name)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// `fork_agent` and `maestro fork`: an empty `branch_name` takes the first free `<its branch>-fork-N`, as the menu does.
pub(crate) fn fork_worktree(app: &AppHandle, state: &AppState, project_root: String, path: &str, branch_name: String) -> Result<WorktreeInfo, String> {
    let (app, path) = (app.clone(), path.to_string());
    let src_files = files(&app, &project_root, &path)?;
    let src = src_files.read_meta().ok_or("에이전트를 찾지 못했어요")?;
    let def = catalog::require(&src.adapter_id)?;
    if fork::way(def).is_none() || fork::blocked(&src).is_some() {
        return Err(fork::unsupported(def.name));
    }
    let id = src.cli_session_id.clone().ok_or("포크할 대화가 아직 없어요")?;
    let h = home(&app)?;
    let record = runtime::transcript_path(runtime::pty_agent(def.id), &src, &h, &path, &id);
    if !fork::has_record(def, &record) {
        return Err("포크할 대화가 아직 없어요".into());
    }
    let fork_from = fork::Source { adapter_id: src.adapter_id.clone(), session_id: id, record };
    let base = worktree::current_branch(util::folder_of(&path));
    let branch_name = if branch_name.trim().is_empty() {
        let taken: Vec<String> = worktree::branches(&project_root).unwrap_or_default().into_iter().map(|b| b.name).collect();
        worktree::next_branch(&taken, &format!("{}-fork", if base.is_empty() { "agent" } else { &base }))
    } else {
        branch_name.trim().to_string()
    };
    let name = src.name.clone().map(|n| format!("{n} 포크")).unwrap_or_default();
    let root = project_root.clone();
    let req = CreateAgentReq {
        project_root,
        adapter_id: src.adapter_id,
        permission_mode: src.permission_mode,
        branch_name,
        base_branch: if base.is_empty() { "HEAD".into() } else { base },
        name,
        // not its description: the tasks board finds the worktree that took an issue by it (tasksModel.ts
        // `taskWorktree`), and a fork would take that row too
        description: String::new(),
        model: src.model.unwrap_or_default(),
        effort: src.effort,
        suggest: src.suggest.unwrap_or_default(),
        info_level: src.info_level.unwrap_or_default(),
        fork_from: Some(fork_from),
        ..Default::default()
    };
    let made = create_worktree(&app, state, req);
    // an ACP agent that turned out not to copy: its menu item says so from now on (`fork::blocked`)
    if made.as_ref().is_err_and(|e| *e == fork::unsupported(def.name)) {
        let _ = src_files.update_meta(|m| {
            m.acp_fork = Some(false);
            Ok(())
        });
        let _ = app.emit("maestro://worktrees", &root);
    }
    made
}

/// How a `<folder>|<slug>` agent comes to be.
pub(crate) enum HereKind {
    /// made by an agent in its own folder (`maestro worktree create --here`): it reports to its maker and then
    /// closes, unless `keep_open`
    Helper { keep_open: bool },
    /// added by a person to a worktree that has an agent ("+ 에이전트"): nobody's worker, it never closes
    Peer,
}

/// What `create_here` answers when `<folder>|<slug of name>` exists already (`peer`: the one there is a person's).
/// A helper's maker is not sent to a person's agent of that name: that one never reports back.
fn here_taken(kind: &HereKind, peer: bool, name: &str) -> String {
    match (kind, peer) {
        (HereKind::Peer, _) => format!("이 워크트리에 '{name}' 에이전트가 이미 있어요"),
        (HereKind::Helper { .. }, false) => format!("이 폴더에 '{name}' 에이전트가 이미 있어요. 다시 맡기려면 maestro send --to {name} 를 쓰세요"),
        (HereKind::Helper { .. }, true) => format!("이 폴더에 사용자가 더한 '{name}' 에이전트가 있어요. 다른 --name 을 쓰세요"),
    }
}

/// One more agent in a folder that has one, keyed `<folder>|<slug>` (docs/features/orchestration/same-folder-workers.md):
/// a same-folder worker (`maestro worktree create --here`, `folder` its maker's) or an agent a person added
/// (`add_agent`), as `kind` says. No worktree, branch or setup of its own. `branch` is the folder's, shown on its
/// row. Its first prompt goes as with `create_worktree`.
pub(crate) fn create_here(app: &AppHandle, state: &AppState, req: CreateAgentReq, folder: &str, branch: String, kind: HereKind) -> Result<WorktreeInfo, String> {
    check_new_agent(&req.adapter_id, &req.permission_mode, &req.model)?;
    let suggest = agent::suggest_level(&req.suggest)?;
    let info_level = agent::info_level(&req.info_level)?;
    let name = req.name.trim().to_string();
    let key = util::here_key(folder, &name);
    let f = files(app, &req.project_root, &key)?;
    // the name is checked and its meta written under the key's start lock: two creations of one name at once (a
    // double click on 추가, two agents asking for the same helper) can't both pass the check and both spawn
    let lock = state.start_lock(&key);
    let _one = lock.lock().unwrap_or_else(|e| e.into_inner());
    if f.meta.exists() {
        return Err(here_taken(&kind, f.read_meta().is_some_and(|m| m.peer), &name));
    }
    let some = |s: String| Some(s.trim().to_string()).filter(|s| !s.is_empty());
    let meta = AgentMeta {
        adapter_id: req.adapter_id,
        permission_mode: req.permission_mode,
        name: Some(name),
        description: some(req.description),
        model: some(req.model),
        suggest,
        info_level,
        keep_open: matches!(kind, HereKind::Helper { keep_open: true }),
        peer: matches!(kind, HereKind::Peer),
        ..Default::default()
    };
    let want = start_want(None, *state.view_default.lock().unwrap());
    if let Some((caller, prompt)) = &req.first_prompt {
        control::keep_prompt(&f.notes(), caller, prompt);
    }
    match f.write_meta(&meta).and_then(|_| Agent::spawn(app.clone(), &home(app)?, &key, &f, meta, want)) {
        Ok(a) => {
            state.agents.lock().unwrap().insert(key.to_lowercase(), a);
            state.roots.lock().unwrap().insert(key.to_lowercase(), req.project_root.to_lowercase());
            Ok(info(state, &f, key, branch))
        }
        Err(e) => {
            let _ = std::fs::remove_file(f.notes());
            let _ = std::fs::remove_file(&f.meta);
            Err(e)
        }
    }
}

/// Chat input: pasted into the agent's terminal, starting (or resuming) it first if needed. `steer` (Ctrl+Enter):
/// into the running turn when the chat runtime can (`Prompt::steer`), else an ordinary send.
#[tauri::command]
async fn send_message(app: AppHandle, state: State<'_, AppState>, project_root: String, worktree_path: String, text: String, files_attached: Vec<String>, steer: Option<bool>) -> Result<(), String> {
    let (agent, _) = ensure(&app, &state, &project_root, &worktree_path)?;
    tauri::async_runtime::spawn_blocking(move || {
        // a TUI that is still starting would drop the paste; one showing the trust dialog would answer it
        match agent.wait_ready() {
            Ok(false) => agent.send(&text, &files_attached, steer.unwrap_or(false)),
            Ok(true) => Err("프로젝트 신뢰 확인이 먼저 필요해요".to_string()),
            Err(f) => Err(f.message().to_string()),
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

/// The user's prompts waiting in the chat runtime's queue (the cards above the composer); none when nothing runs.
#[tauri::command]
fn queued_prompts(state: State<AppState>, worktree_path: String) -> Vec<runtime::QueuedPrompt> {
    state.get(&worktree_path).map(|a| a.queued()).unwrap_or_default()
}

/// A queued prompt taken back out (its card's 수정 or 삭제): what it said, to put back in the composer. None: it
/// already went.
#[tauri::command]
fn unqueue_prompt(state: State<AppState>, worktree_path: String, n: u64) -> Option<runtime::QueuedPrompt> {
    state.get(&worktree_path).and_then(|a| a.unqueue(n))
}

/// A queued prompt put into the running turn now (its card's 끼워 넣기).
#[tauri::command]
async fn steer_prompt(state: State<'_, AppState>, worktree_path: String, n: u64) -> Result<(), String> {
    let agent = state.get(&worktree_path).ok_or("에이전트가 꺼져 있어요")?;
    tauri::async_runtime::spawn_blocking(move || agent.steer(n)).await.map_err(|e| e.to_string())?
}

/// The CLI view mounts a terminal: make sure there is one to show.
#[tauri::command]
async fn ensure_agent(app: AppHandle, state: State<'_, AppState>, project_root: String, worktree_path: String) -> Result<(), String> {
    ensure(&app, &state, &project_root, &worktree_path).map(|_| ())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Readiness {
    trust_prompt: bool,
    /// why the agent didn't come up (login needed, exited, timed out); None once it's up
    failure: Option<LaunchFailure>,
    /// "acp" | "pty": what runs it now (after a fallback: the terminal)
    runtime: catalog::Runtime,
    /// why the chat runs on the terminal (`FallbackReason::view`)
    runtime_note: Option<serde_json::Value>,
}

/// The chat view waits on this (showing a loader) until the agent takes prompts.
#[tauri::command]
async fn agent_ready(app: AppHandle, state: State<'_, AppState>, project_root: String, worktree_path: String) -> Result<Readiness, String> {
    let (agent, _) = ensure(&app, &state, &project_root, &worktree_path)?;
    tauri::async_runtime::spawn_blocking(move || {
        let (trust_prompt, failure) = match agent.wait_ready() {
            Ok(t) => (t, None),
            Err(f) => (false, Some(f)),
        };
        // up now after a start that wasn't (a retry after a login, a slow start): notes kept meanwhile go now
        if !trust_prompt && failure.is_none() {
            agent.clone().deliver_kept_notes();
        }
        let o = agent.owner();
        Readiness { trust_prompt, failure, runtime: o.kind, runtime_note: o.note.map(|n| n.view()) }
    })
    .await
    .map_err(|e| e.to_string())
}

/// No agent running: it starts on `view`'s runtime (the CLI's terminal, else the chat's). Nothing is remembered:
/// the next start nobody asks a view of follows the app's default (`start_want`).
fn start_on_view(app: &AppHandle, state: &AppState, project_root: &str, worktree_path: &str, view: agent::View) -> Result<agent::SwitchResult, String> {
    let want = if view == agent::View::Cli { acp_setup::Want::Cli } else { acp_setup::Want::Auto };
    let (a, _) = ensure_with(app, state, project_root, worktree_path, Some(want))?;
    Ok(a.switch_done())
}

/// The chat ↔ CLI switch (`Agent::switch`): `view` "chat" | "cli", `when` "ifIdle" | "afterTurn" | "interrupt".
/// No agent running: it starts on the view's runtime.
#[tauri::command]
async fn switch_runtime(app: AppHandle, project_root: String, worktree_path: String, view: String, when: String) -> Result<agent::SwitchResult, String> {
    let (view, when) = (agent::View::parse(&view)?, agent::When::parse(&when)?);
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        // "off": it went off while the switch waited (a crash mid-turn): started anew, like no agent at all
        if let Some(r) = state.get(&worktree_path).filter(|a| a.alive()).map(|a| a.switch(view, when)) {
            if !matches!(&r, Ok(r) if r.status == "off") {
                return r;
            }
        }
        start_on_view(&app, &state, &project_root, &worktree_path, view)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// A view mounts (the chat's boot, the CLI's terminal): no agent running → it starts on the view's runtime, as
/// `switch_runtime` would; a running one is left as it is, whichever runtime holds the conversation (only the
/// toggle and the CLI view's "CLI로 전환" move it: two places may show the same worktree in different views, and a
/// mount or a zoom must not take the conversation from the other one). Answers what runs it now ("done").
#[tauri::command]
async fn start_view(app: AppHandle, project_root: String, worktree_path: String, view: String) -> Result<agent::SwitchResult, String> {
    let view = agent::View::parse(&view)?;
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        if let Some(a) = state.get(&worktree_path).filter(|a| a.alive()) {
            return Ok(a.switch_done());
        }
        start_on_view(&app, &state, &project_root, &worktree_path, view)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// After a "stuck" switch, with the user's yes: the conversation copied (`session/fork`) and opened in `view`.
/// "off": the old process went off while the copy was made; the agent starts once, on the copy, like
/// `switch_runtime` starts one.
#[tauri::command]
async fn fork_session(app: AppHandle, project_root: String, worktree_path: String, view: String) -> Result<agent::SwitchResult, String> {
    let view = agent::View::parse(&view)?;
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let a = state.get(&worktree_path).filter(|a| a.alive()).ok_or("에이전트가 실행 중이 아니에요")?;
        let r = a.fork(view)?;
        if r.status != "off" {
            return Ok(r);
        }
        start_on_view(&app, &state, &project_root, &worktree_path, view)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Settings: installs the chat runtime's adapter (`acp_setup::install`). Progress comes as "acp://install"
/// `{ id, kind: "line" | "done" | "failed", text }`.
#[tauri::command]
fn acp_install(app: AppHandle, id: String) -> Result<(), String> {
    let def = catalog::require(&id)?;
    let data = acp_setup::app_data().ok_or("앱 데이터 폴더를 찾지 못했어요")?.to_path_buf();
    let a = app.clone();
    acp_setup::start_install(def, data, move |kind, text| {
        let _ = a.emit("acp://install", serde_json::json!({ "id": def.id, "kind": kind, "text": text }));
    })
}

#[tauri::command]
fn acp_install_cancel(id: String) {
    acp_setup::cancel_install(&id);
}

/// Settings: the chat runtime for an agent, "auto" | "pty". Running agents keep theirs until their next start.
#[tauri::command]
fn set_chat_runtime(app: AppHandle, id: String, mode: String) -> Result<(), String> {
    let pref = match mode.as_str() {
        "auto" => acp_setup::Pref::Auto,
        "pty" => acp_setup::Pref::Pty,
        _ => return Err(format!("알 수 없는 방식: {mode}")),
    };
    acp_setup::set_pref(&home(&app)?, &id, pref)?;
    acp_setup::invalidate();
    Ok(())
}

/// The user trusts the agent's project (the agent's own question answered yes, kept for the project). The project's
/// other agents waiting on Maestro's question (chat runtime) go on too, with what was kept for them (a Lead's first
/// instruction). A TUI's own dialog elsewhere is left for the user: answering Claude's dialog writes Claude's config.
/// Off the main thread: a TUI's keys go 150 ms apart, and the project's file is written.
#[tauri::command]
async fn accept_trust(app: AppHandle, worktree_path: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let agent = state.get(&worktree_path).filter(|a| a.alive()).ok_or("에이전트가 실행 중이 아니에요")?;
        agent.accept_trust()?;
        agent.clone().deliver_kept_notes(); // worker notes held back while the trust dialog was up
        let Some(pdir) = agent.project_dir() else { return Ok(()) };
        // (a chat agent still on its way to the question finds the project trusted by itself: acp_runtime.rs)
        let waiting: Vec<Arc<Agent>> = state
            .agents
            .lock()
            .unwrap()
            .values()
            .filter(|a| !Arc::ptr_eq(a, &agent) && a.project_dir().as_deref() == Some(pdir.as_path()))
            .filter(|a| a.owner().kind == catalog::Runtime::Acp && a.alive() && a.waits_trust())
            .cloned()
            .collect();
        for a in waiting {
            match a.accept_trust() {
                Ok(()) => a.deliver_kept_notes(),
                Err(e) => eprintln!("[maestro] {}: trust not passed on: {e}", a.worktree_path),
            }
        }
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// The agents whose trust question waits now ("agent://trust-wait" tells changes; this is for windows that mount later).
#[tauri::command]
fn list_trust_waits(state: State<AppState>) -> Vec<String> {
    state.agents.lock().unwrap().values().filter(|a| a.alive() && a.waits_trust()).map(|a| a.worktree_path.clone()).collect()
}

/// Interrupts the current turn (Esc in the TUI); the agent keeps running.
#[tauri::command]
fn stop_agent(state: State<AppState>, worktree_path: String) -> Result<(), String> {
    state.get(&worktree_path).map_or(Ok(()), |a| a.interrupt())
}

/// Short summary of the latest answer for the project canvas, made by the assistant model from settings
/// (Haiku by default) and cached in the agent's meta until the answer or the model changes.
/// None when there is nothing to summarize yet.
#[tauri::command]
async fn summarize_agent(app: AppHandle, project_root: String, worktree_path: String, assistant_agent: String, assistant_model: String) -> Result<Option<String>, String> {
    let f = files(&app, &project_root, &worktree_path)?;
    let home = home(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        // one at a time: a second caller (StrictMode's double effect, two cards) then finds the fresh cache
        // instead of starting its own model call and overwriting the first summary with a different wording
        static SUMMARIZING: Mutex<()> = Mutex::new(());
        let _one = SUMMARIZING.lock().unwrap_or_else(|e| e.into_inner());
        let Some(meta) = f.read_meta() else { return Ok(None) };
        // every agent's answers are summarized by Haiku (needs Claude Code installed; otherwise the card shows the raw text)
        let live = app.state::<AppState>().get(&worktree_path).map(|a| a.shared_runtime());
        let text = events::recent_turn_text(&runtime::history(live.as_deref(), &home, &meta, &worktree_path), 4000);
        if text.is_empty() {
            return Ok(None);
        }
        let key = {
            use std::hash::{DefaultHasher, Hash, Hasher};
            let mut h = DefaultHasher::new();
            // a different assistant model or prompt makes a fresh summary
            (agent::SUMMARY_PROMPT, &assistant_agent, &assistant_model, &text).hash(&mut h);
            format!("{:x}", h.finish())
        };
        if meta.summary_key.as_deref() == Some(&key) {
            return Ok(meta.summary);
        }
        let summary = agent::summarize(&text, &assistant_agent, &assistant_model)?;
        // re-read: the model call takes seconds, and meanwhile the live tail may have followed a /clear or a
        // newer agy conversation (cli_session_id). Writing the copy read above would put the old id back.
        f.update_meta(|fresh| {
            fresh.summary = Some(summary.clone());
            fresh.summary_key = Some(key);
            Ok(())
        })?;
        Ok(Some(summary))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// A play's name from its lines (canvas-flows.md "제목"), by the assistant model; None when it is off.
#[tauri::command]
async fn title_play(lines: Vec<String>, assistant_agent: String, assistant_model: String) -> Result<Option<String>, String> {
    if assistant_agent == "off" || lines.iter().all(|l| l.trim().is_empty()) {
        return Ok(None);
    }
    tauri::async_runtime::spawn_blocking(move || agent::play_title(&lines, &assistant_agent, &assistant_model).map(|t| (!t.is_empty()).then_some(t)))
        .await
        .map_err(|e| e.to_string())?
}

/// Every agent Maestro knows (catalog.rs): names, logos, install, runtimes, features. Static; no detection.
#[tauri::command]
fn agent_catalog() -> &'static [catalog::AgentDef] {
    &catalog::AGENTS
}

/// Models an agent offers: Claude's aliases, or what `agy models` lists for the account.
#[tauri::command]
async fn agent_models(id: String) -> Result<Vec<cli::ModelChoice>, String> {
    let def = catalog::require(&id)?;
    tauri::async_runtime::spawn_blocking(move || cli::models(def)).await.map_err(|e| e.to_string())?
}

/// The command a new worktree with this agent would run, for the settings tile.
#[tauri::command]
fn launch_preview(id: String, permission_mode: String, model: String) -> String {
    agent::launch_preview(&id, &permission_mode, &model)
}

/// Settings' setup terminal for an agent CLI: install if needed, then run it to log in. Lives in the
/// agents map under `setup:<id>`, so the pty_* commands and the CLI view's XTerm work on it unchanged.
#[tauri::command]
async fn setup_start(app: AppHandle, state: State<'_, AppState>, id: String) -> Result<String, String> {
    let key = format!("setup:{id}");
    if state.get(&key).is_some_and(|a| a.alive()) {
        return Ok(key);
    }
    let argv = cli::setup_argv(&id)?;
    let a = Agent::run(app.clone(), &key, &argv, &home(&app)?, &[])?;
    state.agents.lock().unwrap().insert(key.clone(), Arc::new(a));
    Ok(key)
}

#[tauri::command]
fn setup_stop(state: State<AppState>, id: String) {
    if let Some(a) = state.agents.lock().unwrap().remove(&format!("setup:{id}")) {
        a.kill();
    }
}

/// A terminal tab's shell (term.rs): started in `cwd`, or the one already running for that tab. Its key is what the
/// tab's XTerm reads and writes through the pty_* commands.
#[tauri::command]
async fn term_start(app: AppHandle, state: State<'_, AppState>, id: String, cwd: String, command: Option<String>, shell: Option<String>) -> Result<String, String> {
    term::check_id(&id)?;
    let key = term::key(&id);
    // one start at a time per terminal (two views of one tab, a dev build's double effect): the second sees the first
    let lock = state.start_lock(&key);
    let _held = lock.lock().unwrap_or_else(|e| e.into_inner());
    if state.get(&key).is_some_and(|a| a.alive()) {
        return Ok(key);
    }
    if !Path::new(&cwd).is_dir() {
        return Err(format!("폴더가 없어요: {cwd}"));
    }
    // a new shell has finished no command yet: the last one's result goes
    let done = term::done_file(&id);
    let _ = std::fs::create_dir_all(done.parent().unwrap_or(Path::new(".")));
    let _ = std::fs::remove_file(&done);
    let (argv, mut env) = term::with_results(term::shell_argv_of(shell.as_deref()), &std::env::temp_dir().join("maestro-terms").join("shell"));
    env.push((term::DONE_ENV.to_string(), done.to_string_lossy().into_owned()));
    let a = Agent::run(app.clone(), &key, &argv, Path::new(&cwd), &env)?;
    // a 예약 실행's (or `maestro run start`'s) terminal: its command typed in, once, into the new shell (it reads it at
    // its first prompt; a running shell is never typed into again)
    if let Some(c) = command.map(|c| c.trim().to_string()).filter(|c| !c.is_empty() && !c.contains(['\n', '\r'])) {
        let _ = a.write(format!("{c}\r").as_bytes());
    }
    state.agents.lock().unwrap().insert(key.clone(), Arc::new(a));
    state.terms.lock().unwrap().insert(key.clone(), cwd);
    Ok(key)
}

/// Event "prep://setup" (main window): a new worktree's setup started in terminal `id`; the window adds its '준비' tab.
#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct SetupTab {
    project_root: String,
    worktree_path: String,
    id: String,
}

/// A new worktree's setup (prep.rs `choose_setup`) in a terminal the user sees, the '준비' tab: a PTY under
/// `term:<id>` like a terminal tab's shell (so the tab's XTerm, `term_stop` and a discard's `stop_terms_under` work on
/// it), running the runner file written next to its log. prep.rs watches it to its end and tells the agent.
fn start_setup(app: &AppHandle, state: &AppState, root: &str, worktree: &str, pdir: &Path, setup: prep::Setup, prep_id: u64) {
    let log = prep::log_path(pdir, worktree);
    let runner = prep::runner_path(&log);
    let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis());
    let id = format!("setup-{prep_id}-{stamp:x}");
    let key = term::key(&id);
    let started = log
        .parent()
        .map_or(Ok(()), std::fs::create_dir_all)
        .and_then(|_| std::fs::write(&runner, prep::runner_bytes(&prep::runner_text(&setup.script, cfg!(windows)))))
        .map_err(|e| format!("준비 파일을 쓰지 못했어요: {e}"))
        .and_then(|_| Agent::run(app.clone(), &key, &prep::runner_argv(&runner), Path::new(worktree), &prep::runner_env(root, worktree)));
    match started {
        Ok(a) => {
            let a = Arc::new(a);
            state.agents.lock().unwrap().insert(key.clone(), a.clone());
            state.terms.lock().unwrap().insert(key, worktree.to_string());
            let _ = app.emit_to("main", "prep://setup", SetupTab { project_root: root.into(), worktree_path: worktree.into(), id });
            prep::watch_setup(app.clone(), root.into(), worktree.into(), a, log, prep_id);
        }
        Err(e) => prep::start_failed(app, root, worktree, prep_id, &e),
    }
}

/// What a '준비' tab shows (`prep_term`): its terminal's key, whether it ended, and how.
#[derive(Serialize)]
struct PrepTerm {
    key: String,
    ended: bool,
    code: Option<u32>,
}

/// The terminal of a '준비' tab (`start_setup`). Err when it's gone: the app restarted (it isn't kept), or it was
/// stopped.
#[tauri::command]
fn prep_term(state: State<AppState>, id: String) -> Result<PrepTerm, String> {
    term::check_id(&id)?;
    let key = term::key(&id);
    let a = state.get(&key).ok_or("준비 터미널이 없어요")?;
    let ended = !a.alive();
    Ok(PrepTerm { key, ended, code: if ended { a.exit_code() } else { None } })
}

/// A terminal tab is gone (closed, its window closed, its agent discarded): its shell stops. Off the main thread,
/// and the agents map is not held while the shell's process tree is killed.
#[tauri::command]
async fn term_stop(state: State<'_, AppState>, id: String) -> Result<(), String> {
    let key = term::key(&id);
    state.terms.lock().unwrap().remove(&key);
    let gone = state.agents.lock().unwrap().remove(&key);
    match gone {
        Some(a) => a.kill(),
        // not taken over yet: one an earlier run of the app left running in the daemon (#72 step 6)
        None => {
            daemon_link::kill_left(Some(&key), None);
        }
    }
    let _ = std::fs::remove_file(term::done_file(&id));
    Ok(())
}

/// What terminals `ids` run (their cards, TermDash.tsx): by id, the shell, the newest program in it and the last command
/// it finished (its result file, `term::with_results`). A terminal
/// whose shell isn't running is left out.
#[tauri::command]
async fn term_running(state: State<'_, AppState>, ids: Vec<String>) -> Result<HashMap<String, term::Running>, String> {
    let roots: Vec<(String, u32, u64)> = ids
        .into_iter()
        .filter_map(|id| {
            let a = state.get(&term::key(&id)).filter(|a| a.alive())?;
            let rt = a.shared_runtime();
            Some((id, rt.pid()?, rt.started()))
        })
        .collect();
    if roots.is_empty() {
        return Ok(HashMap::new());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let procs = term::look();
        roots
            .into_iter()
            .filter_map(|(id, pid, since)| {
                let mut r = term::running(&procs, pid, since)?;
                r.last = std::fs::read_to_string(term::done_file(&id)).ok().and_then(|t| term::parse_done(&t));
                Some((id, r))
            })
            .collect()
    })
    .await
    .map_err(|e| e.to_string())
}

/// How long an agent's command has run before its card shows: a quick `git status` comes and goes unseen.
const AGENT_COMMAND_AGE_MS: u64 = 5_000;

/// The agents' processes, by worktree path (`paths`): (path, pid, started) for those alive with a process.
fn agent_roots(state: &AppState, paths: Vec<String>) -> Vec<(String, u32, u64)> {
    paths
        .into_iter()
        .filter_map(|path| {
            let a = state.get(&path).filter(|a| a.alive())?;
            let rt = a.shared_runtime();
            Some((path, rt.pid()?, rt.started()))
        })
        .collect()
}

fn now_ms() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64)
}

/// What the agents of `paths` run through their shells now (dev servers, watchers, long builds), by path: the
/// 유틸 panel's cards of them (docs/features/ui/util-panel.md "에이전트가 실행한 명령").
#[tauri::command]
async fn agent_commands(state: State<'_, AppState>, paths: Vec<String>) -> Result<HashMap<String, Vec<term::AgentCommand>>, String> {
    let roots = agent_roots(&state, paths);
    if roots.is_empty() {
        return Ok(HashMap::new());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let procs = term::look();
        let now = now_ms();
        roots
            .into_iter()
            .map(|(path, pid, since)| {
                let got = term::agent_commands(&procs, pid, since, now, AGENT_COMMAND_AGE_MS);
                (path, got)
            })
            .filter(|(_, got)| !got.is_empty())
            .collect()
    })
    .await
    .map_err(|e| e.to_string())
}

/// Ends a command the agent of `path` runs (`agent_commands`), and everything under it; only one it does run.
#[tauri::command]
async fn stop_agent_command(state: State<'_, AppState>, path: String, pid: u32) -> Result<(), String> {
    let Some((_, root, since)) = agent_roots(&state, vec![path]).pop() else { return Err("에이전트가 실행 중이 아니에요".into()) };
    tauri::async_runtime::spawn_blocking(move || {
        if !term::agent_commands(&term::look(), root, since, u64::MAX, 0).iter().any(|c| c.pid == pid) {
            return Err("이미 끝났어요".to_string());
        }
        proc::kill_tree(pid);
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// The shells a terminal can run, the default first (the new terminal and 예약 실행 pickers).
#[tauri::command]
async fn term_shells() -> Vec<term::Shell> {
    tauri::async_runtime::spawn_blocking(term::shells).await.unwrap_or_default()
}

/// The shell a new terminal runs (`shell`, else the default), by its name ("pwsh", "cmd", "zsh" …): a new terminal's name.
#[tauri::command]
fn term_shell(shell: Option<String>) -> String {
    let argv = term::shell_argv_of(shell.as_deref());
    let first = argv.first().map(String::as_str).unwrap_or("sh");
    let base = first.rsplit(['/', '\\']).next().unwrap_or(first).to_lowercase();
    base.strip_suffix(".exe").map(str::to_string).unwrap_or(base)
}

/// Stops the terminals running in `folder` or under it (before the folder is deleted); whether there were any.
fn stop_terms_under(state: &AppState, folder: &str) -> bool {
    let keys = term::under(&state.terms.lock().unwrap(), folder);
    for k in &keys {
        state.terms.lock().unwrap().remove(k);
        let gone = state.agents.lock().unwrap().remove(k);
        if let Some(a) = gone {
            a.kill();
        }
    }
    // and those an earlier run of the app left running in the daemon there, not taken over yet (#72 step 6)
    let left = daemon_link::kill_left(None, Some(folder));
    !keys.is_empty() || left > 0
}

#[tauri::command]
async fn cli_status(recheck: Option<bool>) -> Result<cli::CliStatus, String> {
    let recheck = recheck.unwrap_or(false);
    tauri::async_runtime::spawn_blocking(move || cli::status(recheck)).await.map_err(|e| e.to_string())
}

/// OpenCode's and pi's providers with a key saved or logged in by the agent (ids only), for Settings.
#[tauri::command]
fn provider_keys(agent: String) -> Result<provider_key::Saved, String> {
    Ok(provider_key::saved(&provider_key::file_for(&agent)?))
}

/// Saves one provider's API key into OpenCode's or pi's own auth.json ("" removes it).
#[tauri::command]
fn set_provider_key(agent: String, provider: String, key: String) -> Result<(), String> {
    provider_key::save(&agent, &provider_key::file_for(&agent)?, &provider, &key)?;
    acp_setup::invalidate_probe();
    Ok(())
}

/// 사용량: the Claude and Codex rate-limit windows (usage.rs), read when the sidebar's usage button opens.
#[tauri::command]
async fn usage_report(app: AppHandle) -> Result<usage::Report, String> {
    let home = home(&app)?;
    tauri::async_runtime::spawn_blocking(move || usage::report(&home)).await.map_err(|e| e.to_string())
}

/// Permission prompts waiting for an answer (for blocks mounted after the event fired).
#[tauri::command]
fn list_approvals(approvals: State<Approvals>) -> Vec<Approval> {
    approvals.pending()
}

/// Agents whose terminal waits for an answer only the CLI view can give (for blocks mounted after the event fired).
#[tauri::command]
fn list_tui_waits(state: State<AppState>) -> Vec<tui_wait::TuiWait> {
    state.agents.lock().unwrap().values().filter_map(|a| a.tui_wait()).collect()
}

/// choice: "allow" | "always" | "deny" | "cli"
#[tauri::command]
fn answer_approval(approvals: State<Approvals>, id: u64, choice: String) {
    approvals.answer(id, &choice);
}

/// Merge requests waiting for the user (for cards mounted after the event fired, and after a restart).
#[tauri::command]
fn list_merges(merges: State<merge::Merges>) -> Vec<merge::MergeRequest> {
    merges.list()
}

/// The merge card's answer: approve (the app merges with `--no-ff`, or in PR mode pushes and opens the PR with
/// `pr`'s title and body) or reject (with an optional reason). Err: it can't go ahead now (the project folder isn't
/// clean, the remote moved, gh isn't logged in …) or was answered already; the card stays.
#[tauri::command]
async fn answer_merge(app: AppHandle, id: u64, approve: bool, reason: Option<String>, pr: Option<pr::PrOptions>) -> Result<merge::MergeResult, String> {
    tauri::async_runtime::spawn_blocking(move || merge::answer(&app, id, approve, reason, pr)).await.map_err(|e| e.to_string())?
}

// ---------- PR mode (R6): the project's merge mode, pull requests, CI ----------

#[tauri::command]
fn project_merge_mode(app: AppHandle, root: String) -> Result<project::MergeMode, String> {
    Ok(project::merge_mode(&home(&app)?, &root))
}

/// The 프로젝트 setting: "local" | "pr". Err: why PR mode can't be used (the mode stays) or a PR action runs.
#[tauri::command]
async fn set_merge_mode(app: AppHandle, root: String, mode: String) -> Result<(), String> {
    let mode = project::MergeMode::parse(&mode)?;
    tauri::async_runtime::spawn_blocking(move || {
        let host = pr::AppHost::new(&app)?;
        pr::set_merge_mode(&host, &app.state::<merge::Merges>(), &root, mode)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// 워크트리 준비 (설정 → 프로젝트, prep.rs): the local files copied into each new worktree and the setup command
/// run there.
#[tauri::command]
fn project_prep(app: AppHandle, root: String) -> Result<project::Prep, String> {
    Ok(project::prep(&home(&app)?, &root))
}

/// 예약 실행 (util-panel.md): the project's saved commands, in their order.
#[tauri::command]
fn project_runs(app: AppHandle, root: String) -> Result<Vec<project::Run>, String> {
    Ok(project::runs(&home(&app)?, &root))
}

/// Saves a 예약 실행 (a new one, or the command of the one of that name); answers the project's list. Every window
/// reads it again ("maestro://runs"). Err: an empty name or command, more than one line, a newer Maestro's file.
#[tauri::command]
fn put_project_run(app: AppHandle, root: String, name: String, command: String, shell: Option<String>, dir: Option<String>, was: Option<String>) -> Result<Vec<project::Run>, String> {
    let mut run = project::check_run(&name, &command)?;
    run.shell = shell.filter(|s| !s.is_empty());
    run.dir = project::check_dir(dir.as_deref().unwrap_or(""))?;
    let runs = project::update_runs(&home(&app)?, &root, |l| project::put_run(l, run, was.as_deref()))?;
    let _ = app.emit("maestro://runs", &root);
    Ok(runs)
}

/// Takes the 예약 실행 of that name out of the project's list (none of that name: nothing changes).
#[tauri::command]
fn remove_project_run(app: AppHandle, root: String, name: String) -> Result<Vec<project::Run>, String> {
    let runs = project::update_runs(&home(&app)?, &root, |l| Ok(l.retain(|r| r.name != name)))?;
    let _ = app.emit("maestro://runs", &root);
    Ok(runs)
}

/// Changes either 워크트리 준비 setting (None: kept); answers what is saved. Err: a pattern outside the project
/// (absolute, `..`, `.git`), a command of more than one line, or a newer Maestro's file.
#[tauri::command]
fn set_project_prep(app: AppHandle, root: String, copy_files: Option<Vec<String>>, setup_command: Option<String>) -> Result<project::Prep, String> {
    project::write_prep(&home(&app)?, &root, copy_files, setup_command)
}

/// Whether PR mode can be used for the project and why not (cached 5 minutes; `recheck` asks again).
#[tauri::command]
async fn pr_readiness(app: AppHandle, root: String, recheck: Option<bool>) -> Result<github::PrReadiness, String> {
    let base = base_branch(&app, &root);
    tauri::async_runtime::spawn_blocking(move || github::readiness(&github::Tools::system(), &root, &base, recheck.unwrap_or(false), merge::now_ms())).await.map_err(|e| e.to_string())
}

/// 작업 board (tasks.rs): one project's GitHub issues or PRs for `query`.
#[tauri::command]
async fn task_list(app: AppHandle, root: String, query: tasks::TaskQuery) -> Result<tasks::TaskList, String> {
    let base = base_branch(&app, &root);
    tauri::async_runtime::spawn_blocking(move || tasks::list(&github::Tools::system(), &root, &base, &query)).await.map_err(|e| e.to_string())?
}

/// 작업's 라벨 filter: the project's repo's labels.
#[tauri::command]
async fn task_labels(app: AppHandle, root: String) -> Result<Vec<tasks::TaskLabel>, String> {
    let base = base_branch(&app, &root);
    tauri::async_runtime::spawn_blocking(move || tasks::labels(&github::Tools::system(), &root, &base)).await.map_err(|e| e.to_string())?
}

/// 작업's 새 이슈: makes the issue (`gh issue create`) and returns it as a row.
#[tauri::command]
async fn task_create(app: AppHandle, root: String, issue: tasks::NewIssue) -> Result<tasks::TaskList, String> {
    let base = base_branch(&app, &root);
    let id = merge::now_ms();
    tauri::async_runtime::spawn_blocking(move || tasks::create(&github::Tools::system(), &root, &base, &issue, id)).await.map_err(|e| e.to_string())?
}

/// 작업's side view: one issue or PR's body and comments.
#[tauri::command]
async fn task_view(app: AppHandle, root: String, kind: String, number: u64) -> Result<tasks::TaskView, String> {
    let base = base_branch(&app, &root);
    tauri::async_runtime::spawn_blocking(move || tasks::view(&github::Tools::system(), &root, &base, &kind, number)).await.map_err(|e| e.to_string())?
}

/// 작업 board: every agent's tasks in a project (agent_tasks.rs; closed agents' too).
#[tauri::command]
fn agent_tasks(app: AppHandle, root: String) -> Result<Vec<agent_tasks::TaskFile>, String> {
    Ok(agent_tasks::list(&worktree::project_dir(&home(&app)?, &root)))
}

/// Any task action with its flags (새 작업, 수정, 넘기기 …): `maestro task <what>` for agent `agent` (its key, or
/// `_inbox` for the project's tasks with no agent).
#[tauri::command]
async fn agent_task_call(app: AppHandle, root: String, agent: String, what: String, input: serde_json::Value) -> Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(move || control::task_route(&app, &root, &agent, &what, &input)).await.map_err(|e| e.to_string())?
}

/// The board's buttons on a task (done, cancel, reopen, share): the same route an agent's `maestro task …` takes.
#[tauri::command]
async fn agent_task_act(app: AppHandle, root: String, agent: String, act: String, id: String) -> Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(move || control::task_route(&app, &root, &agent, &act, &serde_json::json!({ "id": id }))).await.map_err(|e| e.to_string())?
}

/// 작업's 시작: one issue or PR with its body (a PR's branch fetched for its worktree).
#[tauri::command]
async fn task_detail(app: AppHandle, root: String, kind: String, number: u64) -> Result<tasks::TaskDetail, String> {
    let base = base_branch(&app, &root);
    tauri::async_runtime::spawn_blocking(move || tasks::detail(&github::Tools::system(), &root, &base, &kind, number)).await.map_err(|e| e.to_string())?
}

/// Every pull request the app knows (cards mounted after the event fired, and after a restart).
#[tauri::command]
fn list_prs(prs: State<pr::Prs>) -> Vec<pr::PrRecord> {
    prs.list().into_iter().filter(|r| !r.hidden).collect()
}

/// "다시 확인": the project's PRs (every project's with no root) are polled now.
#[tauri::command]
fn refresh_prs(root: Option<String>) {
    pr::refresh(root.as_deref());
}

/// The PrCard's merge: "merge" | "squash", pinned to the head the card showed; `ack`: the red CI state and the change
/// request the user confirmed "그래도 병합" for (anything else found then is refused).
#[tauri::command]
async fn merge_pr(app: AppHandle, worker_path: String, method: String, head_sha: String, ack: Option<pr::MergeAck>) -> Result<pr::PrRecord, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let host = pr::AppHost::new(&app)?;
        pr::merge_pr(&host, &app.state::<merge::Merges>(), &app.state::<pr::Prs>(), &worker_path, &method, &head_sha, &ack.unwrap_or_default())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// "기준 브랜치 받기": fast-forward the project folder to the merged base when it can be.
#[tauri::command]
async fn pr_sync_base(app: AppHandle, worker_path: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let host = pr::AppHost::new(&app)?;
        pr::pr_sync_base(&host, &app.state::<merge::Merges>(), &app.state::<pr::Prs>(), &worker_path)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// A failed CI job's log, trimmed, as text for the log dialog (never stored or sent by itself).
#[tauri::command]
async fn pr_failed_log(app: AppHandle, worker_path: String, job_id: Option<u64>) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let host = pr::AppHost::new(&app)?;
        pr::failed_log(&host, &app.state::<pr::Prs>(), &worker_path, job_id)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
fn open_pr(prs: State<pr::Prs>, worker_path: String) -> Result<(), String> {
    pr::open_pr(&prs, &worker_path)
}

/// "닫기" on a merged or closed PR's card.
#[tauri::command]
fn dismiss_pr(app: AppHandle, prs: State<pr::Prs>, worker_path: String) {
    if prs.update(&worker_path, |r| r.hidden = true).is_some() {
        let _ = app.emit("maestro://pr-done", serde_json::json!({ "workerPath": worker_path }));
    }
}

/// One file of a merge request for the diff dialog: at the recorded merge base and at the requested tip.
#[tauri::command]
async fn merge_file(app: AppHandle, id: u64, path: String) -> Result<merge::MergeFileDiff, String> {
    let req = app.state::<merge::Merges>().get(id).ok_or("이미 처리된 요청이에요")?;
    tauri::async_runtime::spawn_blocking(move || merge::file_diff(&req, &path)).await.map_err(|e| e.to_string())?
}

/// The chat composer's `/` menu for this worktree's agent: its built-ins, then its custom commands and skills.
/// Under the ACP runtime, what the adapter doesn't take is marked for the CLI view, and what only it reports is
/// added.
#[tauri::command]
async fn list_slash_commands(app: AppHandle, state: State<'_, AppState>, worktree_path: String, adapter_id: String) -> Result<Vec<commands::SlashCommand>, String> {
    // the project's commands and skills are its folder's `.claude`: an agent beside another one has a key, not a folder
    let list = commands::list(catalog::require(&adapter_id)?, &home(&app)?, Path::new(util::folder_of(&worktree_path)));
    let live = state.get(&worktree_path).filter(|a| a.alive()).and_then(|a| a.commands());
    Ok(commands::with_runtime(list, live))
}

/// The terminal's scrollback, its byte count and PTY epoch (none running: empty, under the current epoch).
#[tauri::command]
fn pty_snapshot(state: State<AppState>, worktree_path: String) -> runtime::PtySnapshot {
    // nothing running: no bar, the CLI view starts its terminal
    state.get(&worktree_path).map(|a| a.snapshot()).unwrap_or_else(|| runtime::PtySnapshot { epoch: stream::pty_epoch(&worktree_path), terminal: true, ..Default::default() })
}

#[tauri::command]
fn pty_write(state: State<AppState>, worktree_path: String, data: String) -> Result<(), String> {
    state.get(&worktree_path).map_or(Ok(()), |a| a.write(data.as_bytes()))
}

/// A pasted or dropped image saved to a temp file; its path is typed into the terminal (`termio::save_image`).
#[tauri::command]
fn save_paste_image(data_b64: String, ext: String) -> Result<String, String> {
    termio::save_image(&data_b64, &ext)
}

/// A link clicked in a terminal, opened in the default browser (http/https only).
/// The empty stage's star button: whether the user's gh account has starred Maestro (signedIn false: no gh account).
#[tauri::command]
async fn star_status() -> Result<star::Star, String> {
    tauri::async_runtime::spawn_blocking(|| star::status(&github::Tools::system())).await.map_err(|e| e.to_string())
}

/// Stars Maestro's repository with the user's gh account (the button pressed); an Err lets the page open instead.
#[tauri::command]
async fn star_repo() -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(|| star::star(&github::Tools::system())).await.map_err(|e| e.to_string())?
}

#[tauri::command]
fn open_link(url: String) -> Result<(), String> {
    termio::open_link(&url)
}

/// The chat's PR card: a PR an agent opened (`gh pr create`), read by its URL with the user's gh.
#[tauri::command]
async fn pr_glance(url: String) -> Result<github::PrGlance, String> {
    tauri::async_runtime::spawn_blocking(move || github::glance(&github::Tools::system(), &url)).await.map_err(|e| e.to_string())?
}

/// The code editors found on PATH, for the "…로 열기" menu items (`openin::editors`).
#[tauri::command]
async fn editors() -> Vec<openin::Editor> {
    tauri::async_runtime::spawn_blocking(openin::editors).await.unwrap_or_default()
}

/// A folder (a project, a worktree) opened in the OS file manager (`app: "files"`) or an editor from `editors`.
#[tauri::command]
fn open_in(path: String, app: String) -> Result<(), String> {
    openin::open_in(&path, &app)
}

/// Agents in the middle of a turn: closing the app would cut them off (`app://quit-ask`). Not those whose terminal
/// runs in the daemon: they go on after the app closes (#72 step 6).
fn working_agents(state: &AppState) -> Vec<String> {
    let all: Vec<Arc<Agent>> = state.agents.lock().unwrap().values().cloned().collect();
    all.into_iter().filter(|a| a.notes.is_some() && a.alive() && !a.kept() && *a.state.lock().unwrap() == AgentState::Running).map(|a| a.worktree_path.clone()).collect()
}

/// "완전히 끝내기" (설정 → 일반): every agent and terminal ends, the daemon's included, and the daemon stops.
#[tauri::command]
fn quit_all(app: AppHandle, state: State<AppState>) {
    state.quit_all.store(true, std::sync::atomic::Ordering::SeqCst);
    state.quit_ok.store(true, std::sync::atomic::Ordering::SeqCst);
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.close();
    }
}

/// Whether the main window may close now. Asked already and not answered for a while (the page never showed the
/// question, or a second Alt+F4 over it): it goes, so a stuck page can't keep the app open.
fn may_close(quit_ok: bool, working: bool, asked: Option<std::time::Instant>) -> bool {
    quit_ok || !working || asked.is_some_and(|t| t.elapsed() >= std::time::Duration::from_secs(5))
}

/// The answer to `app://quit-ask`: quit anyway closes the main window (the app ends with it), cancel keeps it.
#[tauri::command]
fn quit_app(app: AppHandle, state: State<AppState>, quit: bool) {
    *state.quit_asked.lock().unwrap() = None;
    if quit {
        state.quit_ok.store(true, std::sync::atomic::Ordering::SeqCst);
        if let Some(w) = app.get_webview_window("main") {
            let _ = w.close();
        }
    }
}

#[tauri::command]
fn pty_resize(state: State<AppState>, worktree_path: String, cols: u16, rows: u16) -> Result<(), String> {
    state.get(&worktree_path).map_or(Ok(()), |a| a.resize(cols, rows))
}

/// Chat history as common events (the running runtime's own record, else the agent CLI's transcript), with the
/// stream epoch it belongs to.
#[tauri::command]
async fn get_transcript(app: AppHandle, project_root: String, worktree_path: String) -> Result<events::Transcript, String> {
    let f = files(&app, &project_root, &worktree_path)?;
    let home = home(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        // looked up on every try: a restart resets the stream before the new run is registered
        let live = || app.state::<AppState>().get(&worktree_path).map(|a| a.shared_runtime());
        runtime::snapshot(live, &home, &f, &worktree_path)
    })
    .await
    .map_err(|e| e.to_string())
}

/// Made by Maestro, so discarding removes its folder; the Maestro and worktrees made outside are only detached.
fn owns_folder(app: &AppHandle, project_root: &str, worktree_path: &str) -> Result<bool, String> {
    // a same-folder worker never owns the folder it works in
    Ok(!is_root(project_root, worktree_path) && util::here_slug(worktree_path).is_none() && worktree::is_managed(worktree_path, &worktree::project_dir(&home(app)?, project_root)))
}

/// What discarding would lose (uncommitted files, commits the base branch lacks); the trash button asks this
/// first. Nothing for a worktree whose folder Maestro wouldn't remove.
#[tauri::command]
async fn check_discard(app: AppHandle, project_root: String, worktree_path: String, branch: String) -> Result<worktree::DiscardCheck, String> {
    if !owns_folder(&app, &project_root, &worktree_path)? {
        return Ok(worktree::DiscardCheck::default());
    }
    let prs = app.state::<pr::Prs>();
    if prs.get(&worktree_path).is_some_and(|r| r.merge_pending()) {
        return Err(pr::PR_MERGE_PENDING.into());
    }
    let keep_branch = files(&app, &project_root, &worktree_path)?.read_meta().is_some_and(|m| m.keep_branch);
    let mut c = worktree::check_discard(&project_root, &worktree_path, &branch, &base_branch(&app, &project_root), keep_branch, &prs.merged_heads(&worktree_path, &branch))?;
    if let Some(rec) = prs.get(&worktree_path) {
        c.merged_by_pr = match (&rec.merged, rec.state.as_str()) {
            (Some(m), _) => Some(serde_json::json!({ "number": rec.number, "method": m.method })),
            (None, "OPEN") => Some(serde_json::json!({ "number": rec.number, "open": true })),
            _ => None,
        };
    }
    Ok(c)
}

/// Kill the agent, remove the worktree as `choice` says (`worktree::discard`) and delete the agent's files.
/// Returns where the work went (kept branch or backup ref). The Maestro and outside worktrees only lose the agent.
#[tauri::command]
async fn discard_worktree(app: AppHandle, state: State<'_, AppState>, project_root: String, worktree_path: String, branch: String, choice: worktree::DiscardChoice) -> Result<Option<String>, String> {
    // not while the app pushes, commits or opens a PR for it, or a PR it may have opened isn't found yet; for the
    // Maestro, the same for any of its project's requests and while a PR merge click runs (they'd lose their card
    // and their note mid-way)
    let merges = app.state::<merge::Merges>();
    if merges.pr_unresolved(&worktree_path) {
        return Err(pr::PR_UNRESOLVED.into());
    }
    // a PR GitHub will still merge (the user's click, a merge queue, auto-merge): its record must stay to note it
    if !is_root(&project_root, &worktree_path) && app.state::<pr::Prs>().get(&worktree_path).is_some_and(|r| r.merge_pending()) {
        return Err(pr::PR_MERGE_PENDING.into());
    }
    if is_root(&project_root, &worktree_path) {
        let root = merge::key(&project_root);
        let merging = app.state::<pr::Prs>().list().into_iter().any(|r| merge::key(&r.root) == root && (r.merge_attempt.is_some() || merges.pr_busy(&r.worker_path)));
        if merges.pr_active_in(&project_root) || merging {
            return Err(pr::PR_UNRESOLVED.into());
        }
    }
    let gone = state.agents.lock().unwrap().remove(&worktree_path.to_lowercase());
    // its agent's terminal an earlier run of the app left running in the daemon, not taken over yet (#72 step 6)
    let left = daemon_link::kill_left(Some(&worktree_path), None);
    // a setup command still running there (워크트리 준비) is stopped, and its note never sent
    let setup_stopped = prep::forget(&worktree_path);
    if let Some(a) = &gone {
        // for good: no switch or fallback starts it again
        a.retire();
    }
    // who goes with it: every other agent of its folder (the folder's agent is gone, or the folder itself), or the
    // helpers an added agent or a helper made in the folder. Found by the scan of meta files (`agent_files`)
    let agents: Vec<(String, Vec<String>)> = agent_files(&app, &project_root)?.into_iter().map(|(k, f)| (k, f.read_meta().map(|m| m.workers).unwrap_or_default())).collect();
    let with = goes_with(&worktree_path, &agents);
    // stopped now (they hold the folder), forgotten only once the folder is gone (below)
    stop_agents(&state, &with);
    let helpers = with.len();
    if gone.is_some() || setup_stopped || helpers > 0 || left > 0 {
        std::thread::sleep(Duration::from_millis(300)); // let the processes release file handles (Windows)
    }
    let mut saved = None;
    // the Maestro, or a worktree made outside Maestro: never touch the folder or its branch
    if owns_folder(&app, &project_root, &worktree_path)? {
        // terminal tabs open in it (or under it) hold the folder on Windows: they stop before it goes (the tabs go with
        // the agent's, store.ts `remove`). A folder that stays (the Lead's project folder, an outside worktree) keeps them
        if stop_terms_under(&state, &worktree_path) {
            std::thread::sleep(Duration::from_millis(300));
        }
        let keep_branch = files(&app, &project_root, &worktree_path)?.read_meta().is_some_and(|m| m.keep_branch);
        let heads = app.state::<pr::Prs>().merged_heads(&worktree_path, &branch);
        saved = worktree::discard(&project_root, &worktree_path, &branch, &base_branch(&app, &project_root), keep_branch, choice, &heads)?;
        let _ = std::fs::remove_file(prep::log_path(&worktree::project_dir(&home(&app)?, &project_root), &worktree_path));
    }
    // a folder that could not be removed (work still to lose, a file held open) keeps every agent it had, as it
    // keeps its own: an agent the user added is not lost to a discard that did not happen
    for k in &with {
        forget_agent(&app, &project_root, k)?;
    }
    forget_agent(&app, &project_root, &worktree_path)?;
    // its merge request goes with it (no note: nothing was merged or refused), and so do the requests it asked for
    // its own workers (any agent that started workers may ask), since no card could show them and nobody would hear
    // the answer
    merges.withdraw_worker(&app, &worktree_path);
    merges.withdraw_maestro(&app, &worktree_path);
    // the PRs it asked for stay with their workers, no longer with anyone who asked (no note, no card for a later one)
    for r in app.state::<pr::Prs>().orphan_maestro(&worktree_path) {
        let _ = app.emit("maestro://pr", serde_json::json!(r));
    }
    if !is_root(&project_root, &worktree_path) && app.state::<pr::Prs>().remove_worker(&worktree_path).is_some() {
        // its PR record goes (the PR and its remote branch stay on GitHub)
        let _ = app.emit("maestro://pr-done", serde_json::json!({ "workerPath": worktree_path }));
    }
    if helpers > 0 {
        // other agents went with it: every window drops their rows and tabs
        let _ = app.emit("maestro://worktrees", &project_root);
    }
    Ok(saved)
}

/// The other agents that go when `target` is discarded: for a folder agent every `|` agent of its folder (helpers
/// and peers); for a `|` agent the `|` agents of the same folder below it in `workers` (its helpers, and theirs).
/// Never an agent of another folder.
fn goes_with(target: &str, agents: &[(String, Vec<String>)]) -> Vec<String> {
    let folder = util::path_key(util::folder_of(target));
    let same = |a: &str, b: &str| util::path_key(a) == util::path_key(b);
    let beside = |k: &str| util::here_slug(k).is_some() && util::path_key(util::folder_of(k)) == folder;
    if util::here_slug(target).is_none() {
        return agents.iter().map(|(k, _)| k.clone()).filter(|k| beside(k)).collect();
    }
    // left without their maker they would be helpers with no parent: never reporting, never closing
    let mut out: Vec<String> = vec![];
    let mut from = vec![target.to_string()];
    while let Some(p) = from.pop() {
        let Some((_, ws)) = agents.iter().find(|(k, _)| same(k, &p)) else { continue };
        for (k, _) in agents.iter().filter(|(k, _)| beside(k) && ws.iter().any(|w| same(w, k))) {
            if !same(k, target) && !out.iter().any(|o| same(o, k)) {
                out.push(k.clone());
                from.push(k.clone());
            }
        }
    }
    out
}

/// Stops `keys` for good (agents that go with a discarded one). Their files stay: `discard_worktree` forgets them
/// after the folder is removed, so a discard that fails there loses none of them.
fn stop_agents(state: &AppState, keys: &[String]) {
    for k in keys {
        let gone = state.agents.lock().unwrap().remove(&k.to_lowercase());
        match gone {
            Some(a) => a.retire(),
            // not taken over yet: its terminal an earlier run of the app left running in the daemon (#72 step 6).
            // By name: a folder that stays (`folder|slug` agents, the Lead's, an outside worktree) isn't cleared below
            None => {
                daemon_link::kill_left(Some(k), None);
            }
        }
    }
}

/// Drops an agent's link from every worker list and deletes all its files (meta and what spawning writes next to it).
fn forget_agent(app: &AppHandle, project_root: &str, worktree_path: &str) -> Result<(), String> {
    let same = |w: &String| w.replace('\\', "/").eq_ignore_ascii_case(&worktree_path.replace('\\', "/"));
    for (_, f) in agent_files(app, project_root)? {
        let _ = f.update_meta(|m| {
            m.workers.retain(|w| !same(w));
            Ok(())
        });
    }
    let meta = files(app, project_root, worktree_path)?.meta;
    for ext in ["settings.json", "brief.md", "notes.json", "stop.json"] {
        let _ = std::fs::remove_file(meta.with_extension(ext));
    }
    let _ = std::fs::remove_dir_all(meta.with_extension("brief"));
    // its previous copy too (a `.corrupt-…` one moved aside stays for the user to look at)
    let _ = std::fs::remove_file(durable::backup_path(&meta));
    let _ = std::fs::remove_file(meta);
    // a `<folder>|<slug>` agent's canvas goes too: one added again under the same name would open this one's
    // (its canvas key is the last part of its agent key: control.rs `canvas_key`)
    if util::here_slug(worktree_path).is_some() {
        if let Some(key) = Path::new(worktree_path).file_name().map(|n| n.to_string_lossy().to_string()) {
            let canvas = canvas_path(app, project_root, &key)?;
            let _ = std::fs::remove_file(durable::backup_path(&canvas));
            let _ = std::fs::remove_file(canvas);
        }
    }
    Ok(())
}

// ---------- right panel: files & changes ----------

/// A folder's entries for the file tree, each marked whether git ignores it (filefind.rs); the tree sorts and hides.
#[tauri::command]
async fn list_dir(path: String) -> Result<Vec<filefind::DirEntry>, String> {
    tauri::async_runtime::spawn_blocking(move || filefind::list_dir(Path::new(&path))).await.map_err(|e| e.to_string())?
}

/// 파일 찾기 (Ctrl+P): every file under `base` as git sees it (dotfiles and ignored ones as the tree shows them).
#[tauri::command]
async fn list_files(base: String, hidden: bool, ignored: bool) -> Result<filefind::FileList, String> {
    tauri::async_runtime::spawn_blocking(move || filefind::list_files(Path::new(&base), hidden, ignored, 50_000)).await.map_err(|e| e.to_string())
}

/// 검색: the lines `query` matches in the files under `base` (case, whole word, regex, 포함/제외 in `opts`).
#[tauri::command]
async fn search_text(base: String, query: String, opts: filefind::SearchOpts) -> Result<filefind::SearchResult, String> {
    tauri::async_runtime::spawn_blocking(move || filefind::search(Path::new(&base), &query, &opts)).await.map_err(|e| e.to_string())?
}

#[derive(Serialize)]
struct FileChange {
    code: String,
    path: String,
}

#[tauri::command]
async fn git_status(worktree_path: String) -> Result<Vec<FileChange>, String> {
    Ok(worktree::status(&worktree_path)?.into_iter().map(|(code, path)| FileChange { code, path }).collect())
}

// ---------- the 변경 panel's buttons: commit, push, the whole branch's diff, finishing an agent's work ----------

/// Where an agent's branch stands (what a commit or a push would do), against the project's base branch.
#[tauri::command]
async fn git_state(app: AppHandle, project_root: String, path: String) -> Result<worktree::GitState, String> {
    let base = base_branch(&app, &project_root);
    tauri::async_runtime::spawn_blocking(move || worktree::git_state(&path, &base)).await.map_err(|e| e.to_string())?
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct BranchChanges {
    /// where the branch left the base; None on the base itself (then there is no branch to show)
    merge_base: Option<String>,
    files: Vec<FileChange>,
}

/// Every file the agent's branch changes against the base: its commits and what isn't committed yet.
#[tauri::command]
async fn branch_changes(app: AppHandle, project_root: String, path: String) -> Result<BranchChanges, String> {
    let base = base_branch(&app, &project_root);
    tauri::async_runtime::spawn_blocking(move || {
        let Some(mb) = worktree::git_state(&path, &base)?.merge_base else { return Ok(BranchChanges { merge_base: None, files: vec![] }) };
        let files = worktree::branch_changes(&path, &mb)?.into_iter().map(|(code, path)| FileChange { code, path }).collect();
        Ok(BranchChanges { merge_base: Some(mb), files })
    })
    .await
    .map_err(|e| e.to_string())?
}

/// The file at commit `rev` for the diff view; "" when it isn't there (new on the branch).
#[tauri::command]
async fn file_at_rev(base: String, rev: String, rel: String) -> Result<String, String> {
    if Path::new(&rel).is_absolute() || rel.split(['/', '\\']).any(|s| s == "..") {
        return Err(format!("{rel}: 워크트리 밖의 파일이에요"));
    }
    Ok(worktree::show_rev(&base, &rev, &rel).unwrap_or_default())
}

/// Commits everything the agent hasn't (the user's button).
#[tauri::command]
async fn git_commit(app: AppHandle, project_root: String, path: String, message: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let sha = worktree::commit_changes(&path, &message)?;
        let _ = app.emit("maestro://worktrees", &project_root);
        Ok(sha)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Pushes the agent's branch to its remote (the user's button in the 변경 panel); `force` (its menu, after asking):
/// with `--force-with-lease`.
#[tauri::command]
async fn git_push(path: String, force: Option<bool>) -> Result<String, String> {
    let force = force.unwrap_or(false);
    tauri::async_runtime::spawn_blocking(move || worktree::push_branch(&path, force)).await.map_err(|e| e.to_string())?
}

/// The 변경 panel's per-file staging (worktree.rs `stage_files` / `unstage_files` / `discard_files`): `what` is
/// "stage", "unstage" or "discard" (unstaged changes back, untracked files to the trash).
#[tauri::command]
async fn git_files(path: String, what: String, files: Vec<String>) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || match what.as_str() {
        "stage" => worktree::stage_files(&path, &files),
        "unstage" => worktree::unstage_files(&path, &files),
        "discard" => worktree::discard_files(&path, &files),
        _ => Err(format!("모르는 동작이에요: {what}")),
    })
    .await
    .map_err(|e| e.to_string())?
}

/// The 변경 panel's conflict card (worktree.rs `end_operation`): `finish` completes the git operation under way
/// (merge, rebase …) once nothing is unmerged, else abandons it.
#[tauri::command]
async fn git_end_operation(app: AppHandle, project_root: String, path: String, finish: bool) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let said = worktree::end_operation(&path, finish)?;
        let _ = app.emit("maestro://worktrees", &project_root);
        Ok(said)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Takes the upstream's commits into the agent's branch (the 변경 panel's 받기, worktree.rs `pull_branch`).
#[tauri::command]
async fn git_pull(path: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || worktree::pull_branch(&path)).await.map_err(|e| e.to_string())?
}

/// The user finishes an agent's work from its own menu, no Lead needed: a merge request (in PR mode, a PR) for that
/// agent, shown on its own panel and decided there like one a Lead made. The result note goes to the agent.
#[tauri::command]
async fn request_merge(app: AppHandle, state: State<'_, AppState>, project_root: String, path: String) -> Result<u64, String> {
    let w = worker_info(&app, &state, &project_root, &path)?;
    let req = control::new_merge_request(&app, &project_root, &w.path, &w, "")?;
    Ok(app.state::<merge::Merges>().insert(&app, req).0)
}

/// The worktree an agent key stands for when its work is merged or opened as a PR: its folder, never the project's.
fn merge_folder<'a>(project_root: &str, key: &'a str) -> Result<&'a str, String> {
    let folder = util::folder_of(key);
    // an agent added to the Lead's folder (`<root>|Codex`) too
    if is_root(project_root, folder) {
        return Err("프로젝트 폴더는 합칠 대상이 아니에요".into());
    }
    Ok(folder)
}

/// The worktree of the agent at `path` of the project, as its folder's own agent: the one whose work can be merged
/// or opened as a PR (not the project folder). Any agent of a folder stands for that folder: it has one branch.
fn worker_info(app: &AppHandle, state: &AppState, project_root: &str, path: &str) -> Result<WorktreeInfo, String> {
    let key = crate::util::path_key(merge_folder(project_root, path)?);
    worktree_infos(app, state, project_root)?.into_iter().find(|w| crate::util::path_key(&w.path) == key).ok_or_else(|| "이 프로젝트에 없는 에이전트예요".into())
}

/// The title and body the 변경 panel's PR form starts with (pr.rs `draft`, as a PR-mode card would have them).
#[tauri::command]
async fn pr_draft(app: AppHandle, state: State<'_, AppState>, project_root: String, path: String) -> Result<pr::PrDraft, String> {
    let w = worker_info(&app, &state, &project_root, &path)?;
    tauri::async_runtime::spawn_blocking(move || {
        let req = control::new_merge_request_in(&app, &project_root, &w.path, &w, "", Some(project::MergeMode::Pr))?;
        Ok(req.pr_draft.unwrap_or_default())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// The 변경 panel's PR 만들기, Orca's Create PR: a pull request for the agent's branch now, whatever the project's
/// merge mode. It goes the PR card's way without the card: a PR-mode merge request made by the agent itself
/// (`request_merge`), approved at once with the form's title, body and draft. So the push, `gh pr create`, the PR
/// record, its CI and merge notes are the same; a failure after the request is made leaves its card on the agent's
/// panel, to try again there. GitHub not ready (no remote, no gh, not logged in): an error, nothing made.
#[tauri::command]
async fn create_pr(app: AppHandle, state: State<'_, AppState>, project_root: String, path: String, title: String, body: String, draft: bool) -> Result<merge::MergeResult, String> {
    let w = worker_info(&app, &state, &project_root, &path)?;
    let base = base_branch(&app, &project_root);
    tauri::async_runtime::spawn_blocking(move || {
        let ready = github::readiness(&github::Tools::system(), &project_root, &base, false, merge::now_ms());
        if !ready.ok {
            return Err(ready.message);
        }
        let req = control::new_merge_request_in(&app, &project_root, &w.path, &w, "", Some(project::MergeMode::Pr))?;
        let id = app.state::<merge::Merges>().insert(&app, req).0;
        merge::answer(&app, id, true, None, Some(pr::PrOptions { title, body, draft, ..Default::default() }))
    })
    .await
    .map_err(|e| e.to_string())?
}


// ---------- code editor ----------

/// `rel` inside `base`, refusing anything that resolves outside it (`..`, absolute paths, links out).
fn inside(base: &str, rel: &str) -> Result<PathBuf, String> {
    let root = std::fs::canonicalize(base).map_err(|e| e.to_string())?;
    let p = root.join(rel);
    // a new file has no canonical path yet; its folder must still be inside
    let real = std::fs::canonicalize(&p).or_else(|_| p.parent().map_or(Err(()), |d| std::fs::canonicalize(d).map_err(|_| ()))).map_err(|_| format!("{rel}: 경로를 찾을 수 없어요"))?;
    if !real.starts_with(&root) {
        return Err(format!("{rel}: 워크트리 밖의 파일이에요"));
    }
    Ok(p)
}

/// The file tree's 새 파일 / 새 폴더: `name` in folder `dir` of `base` (fileops.rs); its path relative to `base`.
#[tauri::command]
async fn create_entry(base: String, dir: String, name: String, is_dir: bool) -> Result<String, String> {
    fileops::create(&base, &dir, &name, is_dir)
}

/// The file tree's 이름 바꾸기, in the same folder; the new path relative to `base`.
#[tauri::command]
async fn rename_entry(base: String, rel: String, name: String) -> Result<String, String> {
    fileops::rename(&base, &rel, &name)
}

/// The file tree's 휴지통으로 이동: a file or folder to the OS trash (never deleted for good).
#[tauri::command]
async fn trash_entry(base: String, rel: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || fileops::trash(&base, &rel)).await.map_err(|e| e.to_string())?
}

fn mtime(p: &Path) -> u64 {
    std::fs::metadata(p).and_then(|m| m.modified()).ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map_or(0, |d| d.as_millis() as u64)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct TextFile {
    text: String,
    mtime: u64,
}

const EDIT_MAX: u64 = 5 << 20;

/// A text file for the editor; refuses big or binary files (a NUL byte).
#[tauri::command]
async fn read_text_file(base: String, rel: String) -> Result<TextFile, String> {
    let p = inside(&base, &rel)?;
    if std::fs::metadata(&p).map_err(|e| e.to_string())?.len() > EDIT_MAX {
        return Err("5MB가 넘는 파일은 열지 않아요".into());
    }
    let bytes = std::fs::read(&p).map_err(|e| e.to_string())?;
    if bytes.contains(&0) {
        return Err("바이너리 파일이라 열 수 없어요".into());
    }
    Ok(TextFile { text: String::from_utf8_lossy(&bytes).into_owned(), mtime: mtime(&p) })
}

/// What a view block shows (docs/features/canvas/view-block.md): an image as base64 with its media type, or a
/// page's text. Only those kinds of file, and not huge ones.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ViewFile {
    kind: &'static str,
    mime: &'static str,
    data: String,
    mtime: u64,
}

/// The GitHub account owning a project's origin (project_icon.rs `github_owner`), for an organization's profile image.
#[tauri::command]
async fn project_owner(root: String) -> Option<String> {
    tauri::async_runtime::spawn_blocking(move || project_icon::github_owner(Path::new(&root))).await.ok().flatten()
}

/// The image file picked for a project (`path`) as a data URL (project_icon.rs). None: draw the colour tile.
#[tauri::command]
async fn project_icon(path: String) -> Option<String> {
    tauri::async_runtime::spawn_blocking(move || project_icon::data_url(Path::new(&path))).await.ok().flatten()
}

#[tauri::command]
async fn view_file(path: String) -> Result<ViewFile, String> {
    use base64::Engine;
    let kind = canvas::view_kind(&path).ok_or_else(|| format!("보기 블록은 이미지나 HTML 파일만 보여 줘요 ({})", canvas::VIEW_KINDS))?;
    let p = Path::new(&path);
    let meta = std::fs::metadata(p).map_err(|_| "파일이 없어요".to_string())?;
    if meta.len() > canvas::VIEW_MAX {
        return Err("10MB가 넘는 파일은 보여 주지 않아요".into());
    }
    let bytes = std::fs::read(p).map_err(|e| e.to_string())?;
    let data = if kind == "html" { String::from_utf8_lossy(&bytes).into_owned() } else { base64::engine::general_purpose::STANDARD.encode(&bytes) };
    Ok(ViewFile { kind, mime: canvas::view_mime(&path), data, mtime: mtime(p) })
}

/// 0 when missing; a view block polls it to notice the file was written again.
#[tauri::command]
async fn view_mtime(path: String) -> Result<u64, String> {
    Ok(mtime(Path::new(&path)))
}

/// 0 when missing; the editor polls it to notice an agent's edits.
#[tauri::command]
async fn file_mtime(base: String, rel: String) -> Result<u64, String> {
    Ok(mtime(&inside(&base, &rel)?))
}

/// Saves unless the file changed on disk since `expected` (its mtime when read), so an agent's edit isn't overwritten.
#[tauri::command]
async fn write_text_file(base: String, rel: String, text: String, expected: u64, force: bool) -> Result<u64, String> {
    let p = inside(&base, &rel)?;
    if !force && mtime(&p) != expected {
        return Err("CHANGED".into());
    }
    std::fs::write(&p, text).map_err(|e| e.to_string())?;
    Ok(mtime(&p))
}

/// The file as of HEAD for the diff view; "" when it's new.
#[tauri::command]
async fn file_at_head(base: String, rel: String) -> Result<String, String> {
    // a deleted file has no path left to resolve, so check the spelling (git only reads the repo anyway)
    if Path::new(&rel).is_absolute() || rel.split(['/', '\\']).any(|s| s == "..") {
        return Err(format!("{rel}: 워크트리 밖의 파일이에요"));
    }
    Ok(worktree::show_head(&base, &rel).unwrap_or_default())
}

// ---------- canvas ----------

// ---------- documents (the sidebar's 문서 tab): Maestro's own Markdown, shared by every project ----------

#[tauri::command]
async fn library_list(app: AppHandle) -> Result<Vec<library::LibFolder>, String> {
    library_folders(&app)
}

/// The persona folder first, then the document categories (also `maestro library list`).
pub(crate) fn library_folders(app: &AppHandle) -> Result<Vec<library::LibFolder>, String> {
    Ok(library::all(&home(app)?))
}

/// The playbooks (the sidebar's 런북 tab), as one folder.
#[tauri::command]
async fn playbook_list(app: AppHandle) -> Result<Vec<library::LibFolder>, String> {
    Ok(library::playbooks(&home(&app)?))
}

/// A new persona in the shared persona folder; returns its file path.
#[tauri::command]
fn persona_create(app: AppHandle, name: String) -> Result<String, String> {
    library::create_persona(&home(&app)?, &name)
}

#[tauri::command]
fn docs_create(app: AppHandle, folder: String, name: String) -> Result<String, String> {
    library::create_doc(&home(&app)?, &folder, &name)
}

/// Copies Markdown files into a category: adding to Maestro's documents (using one is only a reference).
#[tauri::command]
fn docs_import(app: AppHandle, folder: String, files: Vec<String>) -> Result<(), String> {
    library::import_docs(&home(&app)?, &folder, &files)
}

#[tauri::command]
fn docs_delete(app: AppHandle, path: String) -> Result<(), String> {
    library::delete_doc(&home(&app)?, &path)
}

#[tauri::command]
fn docs_category(app: AppHandle, name: String) -> Result<(), String> {
    library::create_category(&home(&app)?, &name)
}

/// A 문서·런북 file against the text Maestro ships: `none` (one the user added), `same` or `edited`.
#[tauri::command]
fn docs_default_state(app: AppHandle, path: String) -> Result<String, String> {
    Ok(library::default_state(&home(&app)?, &path).into())
}

/// One built-in file back to the text Maestro ships.
#[tauri::command]
fn docs_restore(app: AppHandle, path: String) -> Result<(), String> {
    library::restore_default(&home(&app)?, &path)
}

/// The built-in files of the 런북 (`books`) or 문서 board that differ from what Maestro ships or are gone.
#[tauri::command]
fn docs_defaults_off(app: AppHandle, books: bool) -> Result<Vec<String>, String> {
    Ok(library::defaults_off(&home(&app)?, books))
}

/// Every built-in file of one board back to what Maestro ships (files the user added stay); how many were written.
#[tauri::command]
fn docs_restore_all(app: AppHandle, books: bool) -> Result<usize, String> {
    library::restore_defaults(&home(&app)?, books)
}

/// A Markdown file's block title (its top `#` heading), for files dropped from the file tree.
#[tauri::command]
fn md_title(path: String) -> String {
    library::title_of(Path::new(&path))
}

/// One file per canvas: `overview` (the project's worktree cards) or a worktree's folder name.
pub(crate) fn canvas_path(app: &AppHandle, project_root: &str, key: &str) -> Result<PathBuf, String> {
    Ok(worktree::project_dir(&home(app)?, project_root).join("canvases").join(format!("{}.json", canvas_file_key(key))))
}

/// A canvas key as a file name. A same-folder worker's (`<folder>|<slug>`, the slug often Korean) has every other
/// character spelled out, so two helpers of one folder never share a file; any other key keeps the old `_`.
fn canvas_file_key(key: &str) -> String {
    let plain = |c: char| c.is_ascii_alphanumeric() || c == '-' || c == '_';
    if key.contains(util::HERE_SEP) {
        key.chars().map(|c| if plain(c) { c.to_string() } else { format!("~{:x}", c as u32) }).collect()
    } else {
        key.chars().map(|c| if plain(c) { c } else { '_' }).collect()
    }
}

/// The canvases of the agents added beside a worktree's first one (`<folder>|<slug>`, files `<folder>~7c<slug>.json`
/// next to `main`), from before a worktree had one canvas: their drawings are moved onto `main` (`folded`) and the
/// files removed. Nothing to do when there are none.
fn fold_side_canvases(main: &Path, folder: &str) -> Result<(), String> {
    let Some(dir) = main.parent() else { return Ok(()) };
    let prefix = canvas_file_key(&format!("{folder}{}", util::HERE_SEP));
    let sides: Vec<PathBuf> = std::fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.file_name().is_some_and(|n| {
            let n = n.to_string_lossy();
            n.starts_with(&prefix) && n.ends_with(".json")
        }))
        .collect();
    if sides.is_empty() {
        return Ok(());
    }
    let read = |p: &Path| durable::read_text(p, CANVAS_VERSION).ok().flatten().and_then(|t| serde_json::from_str::<serde_json::Value>(&t).ok());
    let base = read(main);
    let others: Vec<serde_json::Value> = sides.iter().filter_map(|p| read(p)).collect();
    if let Some(all) = folded(base, &others) {
        durable::replace_text(main, &all.to_string(), CANVAS_VERSION)?;
    }
    for p in &sides {
        let _ = std::fs::remove_file(p);
        let _ = std::fs::remove_file(p.with_extension("json.bak"));
    }
    Ok(())
}

/// `base` (a canvas file's JSON, or none yet) with the drawings of `others` put to its right: their blocks, areas and
/// lines, not their agent's own block (`pty_terminal_node`: the worktree's canvas has its first agent's). Ids already
/// on `base` are left out, and so is a line whose end is not there. None: nothing to add.
fn folded(base: Option<serde_json::Value>, others: &[serde_json::Value]) -> Option<serde_json::Value> {
    use serde_json::{json, Value};
    let mut all = base.unwrap_or_else(|| json!({ "version": "1.0.0", "nodes": [], "edges": [] }));
    let mut nodes: Vec<Value> = all["nodes"].as_array().cloned().unwrap_or_default();
    let mut edges: Vec<Value> = all["edges"].as_array().cloned().unwrap_or_default();
    let ids = |ns: &[Value]| ns.iter().filter_map(|n| n["id"].as_str().map(String::from)).collect::<std::collections::HashSet<String>>();
    let mut have = ids(&nodes);
    let mut added = false;
    for o in others {
        let mine: Vec<Value> = o["nodes"].as_array().cloned().unwrap_or_default().into_iter().filter(|n| n["type"] != "pty_terminal_node" && n["id"].as_str().is_some_and(|i| !have.contains(i))).collect();
        if mine.is_empty() {
            continue;
        }
        // to the right of what is there: past the rightmost top-level node, a gap of 240
        let right = nodes.iter().filter(|n| n["parentId"].is_null()).map(|n| n["position"]["x"].as_f64().unwrap_or(0.0) + n["width"].as_f64().unwrap_or(400.0)).fold(0.0_f64, f64::max);
        let left = mine.iter().filter(|n| n["parentId"].is_null()).map(|n| n["position"]["x"].as_f64().unwrap_or(0.0)).fold(f64::INFINITY, f64::min);
        let shift = if nodes.is_empty() || !left.is_finite() { 0.0 } else { right + 240.0 - left };
        let new_ids = ids(&mine);
        for mut n in mine {
            if n["parentId"].is_null() {
                let x = n["position"]["x"].as_f64().unwrap_or(0.0);
                n["position"]["x"] = json!(x + shift);
            }
            nodes.push(n);
        }
        have.extend(new_ids);
        for e in o["edges"].as_array().cloned().unwrap_or_default() {
            let ends = [e["source"].as_str(), e["target"].as_str()];
            let id_free = e["id"].as_str().is_some_and(|i| !edges.iter().any(|x| x["id"] == i));
            if id_free && ends.iter().all(|x| x.is_some_and(|x| have.contains(x))) {
                edges.push(e);
            }
        }
        added = true;
    }
    if !added {
        return None;
    }
    all["nodes"] = Value::Array(nodes);
    all["edges"] = Value::Array(edges);
    Some(all)
}

/// The canvas's own format version ("1.0.0" in the file, written by the frontend): its major is checked here.
const CANVAS_VERSION: u64 = 1;

/// A corrupt canvas reads as its `.bak`, if that one is good; a newer Maestro's is an Err (the canvas then never saves
/// over it).
#[tauri::command]
fn load_canvas_state(app: AppHandle, project_root: String, key: String) -> Result<Option<String>, String> {
    let path = canvas_path(&app, &project_root, &key)?;
    // a worktree has one canvas: what the agents added beside its first one drew on canvases of their own (before
    // canvases were the worktree's) is brought onto it once, and those files go
    if !key.contains(util::HERE_SEP) {
        let folder = if key == "overview" { Path::new(&project_root).file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default() } else { key.clone() };
        if let Err(e) = fold_side_canvases(&path, &folder) {
            eprintln!("[maestro] canvas {key}: {e}");
        }
    }
    match durable::read_text(&path, CANVAS_VERSION) {
        // a corrupt one (and no good .bak) opens as an empty canvas with a notice; its next save moves it aside.
        // A newer Maestro's stays an Err, so this build never saves over it
        Err(e @ durable::StateError::Corrupt { .. }) => {
            durable::notice(&path, e.advice());
            Ok(None)
        }
        r => r.map_err(String::from),
    }
}

/// The project's relations (docs/features/canvas/relations.md): its own and the colour picked for a built-in one.
#[tauri::command]
fn load_relations(app: AppHandle, project_root: String) -> Result<relations::RelFile, String> {
    Ok(relations::load(&home(&app)?, &project_root))
}

/// One change from the app's relation editor, made on the file as it is now (an agent may have declared since the
/// app last read it): a project relation put by id, one removed, or a built-in one's colour. Returns the file after.
#[tauri::command]
fn change_relations(app: AppHandle, project_root: String, op: String, relation: Option<relations::Relation>, id: Option<String>, color: Option<String>) -> Result<relations::RelFile, String> {
    let (_, f) = relations::update(&home(&app)?, &project_root, |f| match (op.as_str(), relation, id) {
        ("upsert", Some(r), _) => relations::upsert(f, r),
        ("remove", _, Some(id)) => relations::remove(f, &id).map(|_| ()),
        ("color", _, Some(id)) => relations::set_builtin_color(f, &id, color),
        _ => Err(format!("모르는 관계 변경이에요: {op}")),
    })?;
    let _ = app.emit("maestro://relations", &project_root); // every open canvas of the project reads them again
    Ok(f)
}

#[tauri::command]
fn save_canvas_state(app: AppHandle, project_root: String, key: String, state_json: String) -> Result<(), String> {
    durable::replace_text(&canvas_path(&app, &project_root, &key)?, &state_json, CANVAS_VERSION)
}

/// An app opened from Finder / Dock (or a desktop launcher) gets a bare PATH, without Homebrew, nvm or npm's
/// global bin, so `claude`, `npm` and friends look missing. Take the PATH the user's login shell sets up.
/// The user's shell is asked first; when it can't answer (no `$SHELL`, a shell the probe can't speak, an rc that
/// fails or hangs), the OS's default shell is asked briefly; and whatever came back, the usual install folders that
/// exist are added at the end, so Homebrew and `~/.local/bin` are found even when every probe failed.
#[cfg(not(windows))]
fn use_shell_path() {
    let shells = probe_shells(std::env::var("SHELL").ok().as_deref(), cfg!(target_os = "macos"));
    let found = shells.iter().enumerate().find_map(|(i, sh)| login_shell_path(sh, if i == 0 { SHELL_PROBE_SECS } else { FALLBACK_PROBE_SECS }));
    let base = found.unwrap_or_else(|| std::env::var("PATH").unwrap_or_default());
    let home = std::env::var_os("HOME").map(std::path::PathBuf::from);
    std::env::set_var("PATH", with_known_dirs(&base, home.as_deref(), |p| p.is_dir()));
}

/// How long the OS's default shell may take, after the user's own failed.
#[cfg_attr(windows, allow(dead_code))]
const FALLBACK_PROBE_SECS: f64 = 3.0;

/// Shells whose syntax the probe (`-ilc` and `printf … "$PATH"`) doesn't work in.
#[cfg_attr(windows, allow(dead_code))]
const FOREIGN_SHELLS: [&str; 6] = ["nu", "csh", "tcsh", "xonsh", "elvish", "pwsh"];

/// The shells to ask for the PATH, in order: `$SHELL` unless its syntax is foreign, then the OS's default
/// (zsh on macOS, else bash), each once.
#[cfg_attr(windows, allow(dead_code))]
fn probe_shells(shell: Option<&str>, mac: bool) -> Vec<String> {
    let mut out = Vec::new();
    if let Some(sh) = shell.map(str::trim).filter(|s| !s.is_empty()) {
        let base = sh.rsplit('/').next().unwrap_or(sh);
        if !FOREIGN_SHELLS.contains(&base) {
            out.push(sh.to_string());
        }
    }
    let default = if mac { "/bin/zsh" } else { "/bin/bash" };
    if !out.iter().any(|s| s == default) {
        out.push(default.to_string());
    }
    out
}

/// Install folders CLIs land in (Homebrew on Apple silicon and Intel, pipx/uv, cargo, bun, volta, deno, npm's
/// user prefix); `~/` is the home folder.
#[cfg_attr(windows, allow(dead_code))]
const KNOWN_DIRS: [&str; 10] = ["/opt/homebrew/bin", "/opt/homebrew/sbin", "/usr/local/bin", "~/.local/bin", "~/.cargo/bin", "~/.bun/bin", "~/.volta/bin", "~/.deno/bin", "~/.npm-global/bin", "~/bin"];

/// `path` with the `KNOWN_DIRS` that exist and aren't in it yet added at the end (the user's order stays first).
#[cfg_attr(windows, allow(dead_code))]
fn with_known_dirs(path: &str, home: Option<&std::path::Path>, exists: impl Fn(&std::path::Path) -> bool) -> String {
    let mut parts: Vec<String> = path.split(':').filter(|p| !p.is_empty()).map(String::from).collect();
    for d in KNOWN_DIRS {
        let full = match d.strip_prefix("~/") {
            Some(rest) => match home {
                Some(h) => h.join(rest).to_string_lossy().into_owned(),
                None => continue,
            },
            None => d.to_string(),
        };
        let same = |p: &String| p.trim_end_matches('/') == full.trim_end_matches('/');
        if !parts.iter().any(same) && exists(std::path::Path::new(&full)) {
            parts.push(full);
        }
    }
    parts.join(":")
}

/// How long the login shell may take to print its PATH before startup goes on with the inherited one.
#[cfg_attr(windows, allow(dead_code))]
const SHELL_PROBE_SECS: f64 = 10.0;

#[cfg_attr(windows, allow(dead_code))]
const PATH_MARK: &str = "__MAESTRO_PATH__";

/// The text between the first two markers (an interactive shell may print a greeting around it); None when it's
/// empty or the closing marker is missing (cut off).
#[cfg_attr(windows, allow(dead_code))]
fn marked_path(stdout: &str) -> Option<&str> {
    let mut it = stdout.split(PATH_MARK);
    it.next();
    let p = it.next()?;
    it.next()?;
    (!p.is_empty()).then_some(p)
}

/// The PATH `shell -ilc` sets up, bounded by `exec::run`: a slow rc, or one that leaves a process holding stdout, can't
/// stall startup. The rc sees `MAESTRO_SHELL_PROBE=1`, so it can skip heavy parts.
#[cfg_attr(windows, allow(dead_code))]
fn login_shell_path(shell: &str, secs: f64) -> Option<String> {
    let mut cmd = exec::Cmd::new(shell, &["-ilc", &format!("printf '{PATH_MARK}%s{PATH_MARK}' \"$PATH\"")]).timeout(secs);
    cmd.env_extra.push(("MAESTRO_SHELL_PROBE".into(), "1".into()));
    marked_path(&exec::run(cmd).stdout).map(String::from)
}

/// A second launch, or a click on an OS notification, brings the running window forward (the pop-out `ws-*` windows,
/// hidden while pre-warmed, are left).
fn focus_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

/// One Maestro at a time: two would both poll PRs, rewrite `~/.maestro`'s lists over each other and copy the CLI.
/// Release builds by default; dev builds (`tauri dev`, often run by an agent inside the installed Maestro, under the
/// same identifier) are exempt, or they would only focus the installed one. MAESTRO_SINGLE_INSTANCE=1/0 turns it on/off.
/// Dev and release still share `~/.maestro`.
fn single_instance() -> bool {
    std::env::var("MAESTRO_SINGLE_INSTANCE").map(|v| v != "0").unwrap_or(!cfg!(debug_assertions))
}

fn main() {
    // a chat runtime's host, started by the daemon (runtime_host.rs): none of the app
    if std::env::args().nth(1).as_deref() == Some(runtime_host::ARG) {
        runtime_host::host_main();
    }
    #[cfg(not(windows))]
    use_shell_path();
    let mut builder = tauri::Builder::default();
    // macOS's menu bar (macmenu.rs): ⌘C / ⌘V / ⌘Q … as on any Mac, its 종료 through the main window's close
    if cfg!(target_os = "macos") {
        builder = builder.menu(macmenu::build).on_menu_event(|app, e| macmenu::on_event(app, e.id().as_ref()));
    }
    // first of all plugins (its docs): a second process exits here, before any setup below runs
    if single_instance() {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| focus_main(app)));
    }
    builder
        .plugin(tauri_plugin_dialog::init())
        // auto update (UpdateNotice.tsx): the updater checks and installs, process relaunches afterwards
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        // OS notifications while the window is in the background (ui/useOsNotify.ts)
        .plugin(tauri_plugin_notification::init())
        .manage(AppState::default())
        .manage(workspace::Workspace::default())
        .setup(|app| {
            // the app's page: no reload (F5, Ctrl+R), keeps the window's size (webview.rs `own_page`)
            if let Some(w) = app.get_webview_window("main") {
                webview::own_page(&w);
            }
            // state files that can't be used (durable.rs) are told in a warning dialog, from the loads below on
            let h = app.handle().clone();
            durable::set_notice_sink(move |msg| {
                use tauri_plugin_dialog::{DialogExt, MessageDialogKind};
                h.dialog().message(msg).title("Maestro 저장 파일").kind(MessageDialogKind::Warning).show(|_| {});
            });
            if let Ok(dir) = app.path().app_local_data_dir() {
                acp_setup::set_app_data(dir);
            }
            let server = Approvals::start(app.handle().clone())?;
            // dev builds only: lets you try the CLI from any terminal (set MAESTRO_URL, MAESTRO_WORKTREE and that
            // worktree's MAESTRO_TOKEN, which an agent started there has in its environment)
            #[cfg(debug_assertions)]
            eprintln!("[maestro] MAESTRO_URL={}", server.addr());
            app.manage(server);
            load_chat_asks(app.handle());
            app.manage(merge::Merges::load(&home(app.handle())?));
            app.manage(pr::Prs::load(&home(app.handle())?));
            // a click on an OS notification (ui/useOsNotify.ts) brings the app forward, and one about an agent opens it.
            // Registered before any toast goes out: the plugin tracks a toast's click only while a handler exists
            {
                use tauri_plugin_notification::NotificationExt;
                let h = app.handle().clone();
                let _ = app.notification().on_action(move |a| {
                    if a.action_id() != "tap" {
                        return;
                    }
                    focus_main(&h);
                    if let Some(path) = a.notification().and_then(|n| n.extra().get("path")).and_then(|v| v.as_str()) {
                        let _ = h.emit_to("main", "maestro://notify-open", path);
                    }
                });
            }
            // splits, tabs and pop-out windows as they were when the app last closed (workspace.json)
            app.state::<workspace::Workspace>().restore(&home(app.handle())?);
            workspace::Workspace::start_saver(app.handle().clone());
            workspace::Workspace::reopen_windows(app.handle().clone());
            // PR mode: requests and merges left mid-way are reconciled (reads only), then CI is polled
            let h = app.handle().clone();
            std::thread::spawn(move || {
                if let Ok(host) = pr::AppHost::new(&h) {
                    pr::resume(&host, &h.state::<merge::Merges>(), &h.state::<pr::Prs>());
                }
                pr::start_poller(h);
            });
            agent::install_cli(&home(app.handle())?);
            // the background daemon (#72): started if none runs, connected; chat runtimes an earlier run left working
            // there are taken over at once (runtime_host.rs)
            let h = app.handle().clone();
            daemon_link::on_connect(move || take_over_hosts(&h));
            daemon_link::start(&home(app.handle())?);
            workspace::warm_later(app.handle().clone());
            library::seed(&home(app.handle())?);
            let h = app.handle().clone();
            std::thread::spawn(move || loop {
                std::thread::sleep(Duration::from_secs(30));
                reap_away(&h);
            });
            app.manage(MemoryNow::default());
            let h = app.handle().clone();
            std::thread::spawn(move || {
                let mut watch = memory::Watch::new();
                loop {
                    memory_tick(&h, &mut watch);
                    std::thread::sleep(Duration::from_secs(10));
                }
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            app_routes::settings_mirror,
            app_routes::assistant_ensure,
            daemon_info::daemon_state,
            daemon_info::daemon_restart_now,
            list_repos,
            project_icon,
            project_owner,
            add_repo,
            repo_state,
            init_repo,
            clone_repo,
            create_project,
            remove_repo,
            list_groups,
            scan_folder,
            add_group,
            remove_group,
            list_worktrees,
            list_branches,
            create_agent,
            fork_agent,
            send_message,
            ensure_agent,
            memory_report,
            turn_off_agent,
            turn_off_idle,
            agent_ready,
            switch_runtime,
            start_view,
            fork_session,
            acp_install,
            acp_install_cancel,
            set_chat_runtime,
            accept_trust,
            list_slash_commands,
            list_approvals,
            list_tui_waits,
            list_trust_waits,
            list_merges,
            answer_merge,
            merge_file,
            project_merge_mode,
            set_merge_mode,
            project_prep,
            set_project_prep,
            project_runs,
            put_project_run,
            remove_project_run,
            pr_readiness,
            task_list,
            task_labels,
            task_view,
            task_detail,
            agent_tasks,
            agent_task_act,
            agent_task_call,
            task_create,
            star_status,
            star_repo,
            list_prs,
            refresh_prs,
            merge_pr,
            pr_sync_base,
            pr_failed_log,
            open_pr,
            dismiss_pr,
            summarize_agent,
            title_play,
            create_maestro,
            update_agent,
            restart_agent,
            library_list,
            playbook_list,
            docs_create,
            docs_import,
            docs_delete,
            docs_category,
            docs_default_state,
            docs_restore,
            docs_defaults_off,
            docs_restore_all,
            persona_create,
            md_title,
            attach_agent,
            add_agent,
            link_worktrees,
            unlink_worktrees,
            set_ref,
            cli_status,
            provider_keys,
            set_provider_key,
            usage_report,
            setup_start,
            setup_stop,
            term_start,
            term_stop,
            term_running,
            term_shells,
            agent_commands,
            stop_agent_command,
            term_shell,
            prep_term,
            agent_catalog,
            agent_models,
            launch_preview,
            answer_approval,
            stop_agent,
            set_away,
            set_view_default,
            set_canvas_selection,
            take_canvas_drawings,
            peek_canvas_drawings,
            discard_canvas_drawing,
            answer_question,
            answer_questions,
            chat_asks,
            answer_chat_ask,
            view_file,
            view_mtime,
            dev::dev_cli_begin,
            dev::dev_cli_run,
            dev::dev_cli_end,
            load_relations,
            change_relations,
            pty_snapshot,
            pty_write,
            pty_resize,
            queued_prompts,
            unqueue_prompt,
            steer_prompt,
            save_paste_image,
            open_link,
            pr_glance,
            editors,
            open_in,
            quit_app,
            quit_all,
            get_transcript,
            check_discard,
            discard_worktree,
            list_dir,
            list_files,
            search_text,
            git_status,
            git_state,
            branch_changes,
            file_at_rev,
            create_entry,
            rename_entry,
            trash_entry,
            git_commit,
            git_push,
            git_pull,
            git_files,
            git_end_operation,
            pr_draft,
            create_pr,
            request_merge,
            workspace::ws_get,
            workspace::ws_commit,
            workspace::ws_draft_set,
            workspace::ws_draft_get,
            workspace::ws_window_ready,
            workspace::ws_take_window,
            workspace::ws_show_window,
            read_text_file,
            write_text_file,
            file_mtime,
            file_at_head,
            load_canvas_state,
            save_canvas_state,
            webview::web_place,
            webview::web_go,
            webview::web_step,
            webview::web_blur,
            webview::web_pick,
            webview::web_close,
            webview::web_hide_all,
            webview::web_snap,
            // 음성 입력 (voice/mod.rs)
            voice::voice_devices,
            voice::voice_models,
            voice::voice_suggested,
            voice::voice_model_download,
            voice::voice_model_cancel,
            voice::voice_model_remove,
            voice::voice_cloud_key_set,
            voice::voice_cloud_key_has,
            voice::voice_start,
            voice::voice_stop,
            voice::voice_cancel,
            voice::voice_test,
            voice::voice_cleanup,
            webagent::dev_web,
        ])
        .build(tauri::generate_context!())
        .expect("failed to build Maestro")
        .run(|app, event| match event {
            // no orphan agents after the window closes
            // the layout is written as it is before the windows close (workspace.json)
            tauri::RunEvent::ExitRequested { .. } => app.state::<workspace::Workspace>().app_closing(),
            tauri::RunEvent::Exit => {
                // closing the app leaves the terminals the daemon runs, for the app to take over when it's back (#72
                // step 6); everything else ends. "완전히 끝내기" ends those too, and the daemon.
                let all_too = app.state::<AppState>().quit_all.load(std::sync::atomic::Ordering::SeqCst);
                let all: Vec<Arc<Agent>> = app.state::<AppState>().agents.lock().unwrap().values().filter(|a| all_too || !a.kept()).cloned().collect();
                // in parallel: each kill waits for taskkill
                std::thread::scope(|s| {
                    for a in &all {
                        s.spawn(move || a.kill());
                    }
                });
                if all_too {
                    daemon_link::quit_all();
                } else {
                    daemon_link::shutdown();
                }
            }
            // closing the main window ends every agent: one in the middle of its work asks first (as Orca does)
            tauri::RunEvent::WindowEvent { label, event: tauri::WindowEvent::CloseRequested { api, .. }, .. } if label == "main" => {
                let state = app.state::<AppState>();
                let working = working_agents(&state);
                let asked = *state.quit_asked.lock().unwrap();
                if !may_close(state.quit_ok.load(std::sync::atomic::Ordering::SeqCst), !working.is_empty(), asked) {
                    api.prevent_close();
                    if asked.is_none() {
                        *state.quit_asked.lock().unwrap() = Some(std::time::Instant::now());
                    }
                    let _ = app.emit_to("main", "app://quit-ask", working);
                }
            }
            tauri::RunEvent::WindowEvent { label, event: tauri::WindowEvent::Destroyed, .. } => {
                // a closed window shows nothing any more; closing the main window ends the app, pop-outs included
                app.state::<AppState>().away.lock().unwrap().show(&label, HashSet::new());
                app.state::<workspace::Workspace>().window_closed(app, &label);
                if label == "main" {
                    app.exit(0);
                }
            }
            _ => {}
        });
}
