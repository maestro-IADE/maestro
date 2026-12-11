//! 작업 (docs/features/agents/tasks.md): an agent answers an instruction with a task bundle — a main task, with a sub
//! task per thing the message asked for — as it answers a question with text. Kept with the agent's own records
//! (`agents/<agent>.tasks.json` beside its `.json`), never in the repo; the 작업 board gathers every agent's. Agents
//! change theirs with `maestro task …` (control.rs), the user from the board (main.rs `agent_task_act`): the same
//! actions either way. A main can be shared as a GitHub issue (its subs become the To do checkboxes), and a sub done
//! ticks its line in the linked issue.

use crate::durable;
use crate::github::{GhErr, Tools};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

/// The format this build writes and the newest it reads.
const VERSION: u64 = 1;
/// A sub is one `-` line: no line breaks, and short.
const SUB_MAX: usize = 200;
const TITLE_MAX: usize = 120;

/// One agent's tasks.
#[derive(Serialize, Deserialize, Clone, Default, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TaskFile {
    /// the agent's key (its worktree path, or `<folder>|<slug>` for a same-folder agent)
    #[serde(default)]
    pub agent: String,
    #[serde(default)]
    pub mains: Vec<Main>,
    /// only in `list`: a file that could not be read (corrupt, or written by a newer Maestro); its agent is unknown,
    /// so the app keeps its last copy and doesn't take a missing task as removed
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub unreadable: bool,
}

/// todo: answered but not started (a second main of one message); open: the agent's current one (at most one);
/// done; cancelled (shown under 완료 with a mark).
#[derive(Serialize, Deserialize, Clone, Default, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Main {
    pub id: u32,
    pub title: String,
    pub status: String,
    #[serde(default)]
    pub subs: Vec<Sub>,
    /// why, and where it stands (an issue's Now)
    #[serde(default)]
    pub now: String,
    /// when it is done (an issue's Done when)
    #[serde(default)]
    pub done_when: String,
    /// the GitHub issue it is shared as or came from (its URL)
    #[serde(default)]
    pub issue: String,
    /// what it left: commits, PRs (URLs or hashes)
    #[serde(default)]
    pub results: Vec<String>,
    /// proposed: a todo one the user hasn't kept yet (the chat's block asks 등록 / 아니요)
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub ask: bool,
    /// the chat turn the safety net opened it in (the chat draws its block there); empty when the agent opened it
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub turn: String,
    /// moved: started on another agent (`<agent key>#<its id there>`); its chat keeps a line, the board shows it there
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub moved: String,
    /// auto closed it when the agent's turn ended with its subs done (`auto_next`): the user hasn't looked at it yet,
    /// so it waits in 확인 필요 as 결과 확인 until they open it (`seen`)
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub check: bool,
    pub created: u64,
    pub updated: u64,
}

#[derive(Serialize, Deserialize, Clone, Default, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Sub {
    pub id: u32,
    pub line: String,
    #[serde(default)]
    pub done: bool,
    #[serde(default)]
    pub result: String,
}

/// The project's tasks no agent has yet (the user's 새 작업 left for later): its agent key and its file.
pub const INBOX: &str = "_inbox";
pub fn inbox_path(pdir: &Path) -> PathBuf {
    pdir.join("agents").join("_inbox.tasks.json")
}

/// An agent's tasks file: beside its meta (`agents/x.json` → `agents/x.tasks.json`).
pub fn path_of(meta: &Path) -> PathBuf {
    meta.with_extension("tasks.json")
}

static LOCK: Mutex<()> = Mutex::new(());

pub fn read(path: &Path) -> TaskFile {
    durable::read_or_default(path, VERSION)
}

/// Reads, changes and writes one agent's file under one lock; returns what `f` returned.
pub fn update<R>(path: &Path, agent: &str, f: impl FnOnce(&mut TaskFile) -> Result<R, String>) -> Result<R, String> {
    let _g = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut file: TaskFile = durable::read_for_write(path, VERSION)?;
    if file.agent.is_empty() {
        file.agent = agent.to_string();
    }
    let out = f(&mut file)?;
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    durable::write_json(path, &file, VERSION)?;
    Ok(out)
}

/// Every agent's tasks in a project's `agents/` folder (agents closed long ago included).
pub fn list(pdir: &Path) -> Vec<TaskFile> {
    let Ok(rd) = std::fs::read_dir(pdir.join("agents")) else { return vec![] };
    let mut out: Vec<TaskFile> = rd
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.to_string_lossy().ends_with(".tasks.json"))
        .map(|p| match durable::read_json::<TaskFile>(&p, VERSION) {
            Ok(v) => v.unwrap_or_default(),
            Err(e) => {
                durable::notice(&p, e.advice());
                TaskFile { unreadable: true, ..TaskFile::default() }
            }
        })
        .filter(|f| f.unreadable || (!f.mains.is_empty() && !f.agent.is_empty()))
        .collect();
    out.sort_by(|a, b| a.agent.cmp(&b.agent));
    out
}

// ---------- the actions (pure: on a TaskFile) ----------

fn clean_line(s: &str, max: usize, what: &str) -> Result<String, String> {
    let s = s.trim();
    if s.is_empty() {
        return Err(format!("{what}이 비어 있어요"));
    }
    if s.contains('\n') || s.contains('\r') {
        return Err(format!("{what}은 한 줄이어야 해요 (여러 줄이면 세부 작업으로 나누세요)"));
    }
    if s.chars().count() > max {
        return Err(format!("{what}이 너무 길어요 ({max}자까지)"));
    }
    Ok(s.to_string())
}

/// `3` → (3, None), `3.2` → (3, Some(2)).
pub fn parse_ref(s: &str) -> Result<(u32, Option<u32>), String> {
    let bad = || format!("--id 는 작업 번호(3)나 세부 작업 번호(3.2)예요: {s}");
    let s = s.trim().trim_start_matches('#');
    match s.split_once('.') {
        Some((m, n)) => Ok((m.parse().map_err(|_| bad())?, Some(n.parse().map_err(|_| bad())?))),
        None => Ok((s.parse().map_err(|_| bad())?, None)),
    }
}

fn main_mut(f: &mut TaskFile, id: u32) -> Result<&mut Main, String> {
    f.mains.iter_mut().find(|m| m.id == id).ok_or_else(|| format!("작업 {id}이 없어요 (maestro task list)"))
}

/// The open main, if any, made done: a new instruction to the same agent means the last one was taken.
fn close_open(f: &mut TaskFile, now: u64, except: u32) {
    for m in f.mains.iter_mut().filter(|m| m.status == "open" && m.id != except) {
        m.status = "done".into();
        m.updated = now;
    }
}

/// A new main (its subs one line each). Not `later`: it is the agent's current one, and the one before is done.
pub fn open(f: &mut TaskFile, title: &str, subs: &[String], later: bool, issue: &str, now: u64) -> Result<u32, String> {
    let title = clean_line(title, TITLE_MAX, "제목")?;
    let subs = subs.iter().map(|s| clean_line(s, SUB_MAX, "세부 작업")).collect::<Result<Vec<_>, _>>()?;
    let id = f.mains.iter().map(|m| m.id).max().unwrap_or(0) + 1;
    if !later {
        close_open(f, now, id);
    }
    f.mains.push(Main {
        id,
        title,
        status: if later { "todo" } else { "open" }.into(),
        subs: subs.into_iter().enumerate().map(|(i, line)| Sub { id: i as u32 + 1, line, ..Default::default() }).collect(),
        issue: issue.trim().to_string(),
        created: now,
        updated: now,
        ..Default::default()
    });
    Ok(id)
}

/// A task proposed, not started: when the agent can't tell whether the talk is over (or an instruction from a question),
/// it lays the task out and waits; the user's 시작 (`make_current`) or yes starts it, 아니요 cancels it.
pub fn propose(f: &mut TaskFile, title: &str, subs: &[String], issue: &str, now: u64) -> Result<u32, String> {
    let id = open(f, title, subs, true, issue, now)?;
    main_mut(f, id)?.ask = true;
    Ok(id)
}

pub fn add_sub(f: &mut TaskFile, id: u32, line: &str, now: u64) -> Result<u32, String> {
    let line = clean_line(line, SUB_MAX, "세부 작업")?;
    let m = main_mut(f, id)?;
    if m.status == "done" || m.status == "cancelled" {
        return Err(format!("작업 {id}은 끝났어요. 고치는 일이면 maestro task reopen --id {id}, 새 일이면 새 작업을 여세요"));
    }
    let n = m.subs.iter().map(|s| s.id).max().unwrap_or(0) + 1;
    m.subs.push(Sub { id: n, line, ..Default::default() });
    m.updated = now;
    Ok(n)
}

/// A sub's line rewritten (the talk changed it).
pub fn edit_sub(f: &mut TaskFile, id: u32, n: u32, line: &str, now: u64) -> Result<(), String> {
    let line = clean_line(line, SUB_MAX, "세부 작업")?;
    let m = main_mut(f, id)?;
    let s = m.subs.iter_mut().find(|s| s.id == n).ok_or_else(|| format!("세부 작업 {id}.{n}이 없어요"))?;
    s.line = line;
    m.updated = now;
    Ok(())
}

/// A sub taken off (the talk dropped it); the others keep their numbers.
pub fn remove_sub(f: &mut TaskFile, id: u32, n: u32, now: u64) -> Result<(), String> {
    let m = main_mut(f, id)?;
    let before = m.subs.len();
    m.subs.retain(|s| s.id != n);
    if m.subs.len() == before {
        return Err(format!("세부 작업 {id}.{n}이 없어요"));
    }
    m.updated = now;
    Ok(())
}

/// A main taken out of its agent's file to start on another (`put`): a stub stays where a chat drew it
/// (`stub`: the new place), else it is gone.
pub fn take(f: &mut TaskFile, id: u32, stub: Option<&str>, now: u64) -> Result<Main, String> {
    let m = main_mut(f, id)?;
    if m.status == "moved" {
        return Err(format!("작업 {id}은 이미 다른 에이전트로 넘어갔어요"));
    }
    let out = m.clone();
    match stub {
        Some(to) => {
            m.status = "moved".into();
            m.moved = to.to_string();
            m.ask = false;
            m.updated = now;
        }
        None => f.mains.retain(|m| m.id != id),
    }
    Ok(out)
}

/// A main brought in from another agent (`take`): a new number here; `start`: the current one (the one before done),
/// else 할 일.
pub fn put(f: &mut TaskFile, m: Main, start: bool, now: u64) -> u32 {
    let id = f.mains.iter().map(|m| m.id).max().unwrap_or(0) + 1;
    if start {
        close_open(f, now, id);
    }
    f.mains.push(Main { id, status: if start { "open" } else { "todo" }.into(), ask: false, turn: String::new(), moved: String::new(), updated: now, ..m });
    id
}

/// What `done` changed: a sub (its line, to tick in a linked issue) or a main.
#[derive(Debug, PartialEq)]
pub enum Done {
    Sub { line: String, issue: String },
    Main,
}

pub fn done(f: &mut TaskFile, r: (u32, Option<u32>), result: &str, now: u64) -> Result<Done, String> {
    let m = main_mut(f, r.0)?;
    m.updated = now;
    let result = result.trim();
    match r.1 {
        Some(n) => {
            let issue = m.issue.clone();
            let s = m.subs.iter_mut().find(|s| s.id == n).ok_or_else(|| format!("세부 작업 {}.{n}이 없어요", r.0))?;
            s.done = true;
            if !result.is_empty() {
                s.result = result.to_string();
            }
            Ok(Done::Sub { line: s.line.clone(), issue })
        }
        None => {
            m.status = "done".into();
            if !result.is_empty() && !m.results.iter().any(|x| x == result) {
                m.results.push(result.to_string());
            }
            Ok(Done::Main)
        }
    }
}

pub fn cancel(f: &mut TaskFile, id: u32, now: u64) -> Result<(), String> {
    let m = main_mut(f, id)?;
    m.status = "cancelled".into();
    m.ask = false;
    m.updated = now;
    Ok(())
}

/// Taken off the list (the user's 등록 취소): registered by the agent, the safety net or the user, it shouldn't have
/// been a task; gone from the board and the chat, not kept as 취소.
pub fn remove(f: &mut TaskFile, id: u32) -> Result<(), String> {
    main_mut(f, id)?;
    f.mains.retain(|m| m.id != id);
    Ok(())
}

/// A proposed task kept on the list (the user's 등록): it stays 할 일, no longer asking; started later like any other.
pub fn keep(f: &mut TaskFile, id: u32, now: u64) -> Result<(), String> {
    let m = main_mut(f, id)?;
    m.ask = false;
    m.updated = now;
    Ok(())
}

/// A main becomes the current one again (`start` a todo one, `reopen` a done one for a fix); the open one before is done.
pub fn make_current(f: &mut TaskFile, id: u32, now: u64) -> Result<(), String> {
    main_mut(f, id)?;
    close_open(f, now, id);
    let m = main_mut(f, id)?;
    m.status = "open".into();
    m.ask = false;
    m.check = false;
    m.updated = now;
    Ok(())
}

/// The 시작 button's message (and auto's): its first line is what the chat draws as a quiet line, the rest what the
/// task is, so the agent doesn't take it for another it talked about (tasksModel.ts `startPrompt`).
pub fn start_prompt(m: &Main) -> String {
    let mut out = format!("작업 {} 시작해 주세요.\n\n{}", m.id, m.title);
    let left: Vec<&Sub> = m.subs.iter().filter(|s| !s.done).collect();
    if !left.is_empty() {
        out.push_str("\n세부:");
        for s in left {
            out.push_str(&format!("\n- {}", s.line));
        }
    }
    out
}

/// The user looked at what auto closed (opened its view): it leaves 확인 필요.
pub fn seen(f: &mut TaskFile, id: u32) -> Result<(), String> {
    main_mut(f, id)?.check = false;
    Ok(())
}

/// auto (docs/features/agents/auto-toggle.md): what a person would click once the agent's turn ended well. An open
/// main with a sub not done waits for the person (the agent stopped short of it, so something is up). Otherwise the
/// open main is done, marked `check` (결과 확인, for the user to look at later), and the oldest 할 일 that isn't a
/// proposal becomes current: its id comes back, for Maestro to send its 시작.
pub fn auto_next(f: &mut TaskFile, now: u64) -> Option<u32> {
    if f.mains.iter().any(|m| m.status == "open" && m.subs.iter().any(|s| !s.done)) {
        return None;
    }
    for m in f.mains.iter_mut().filter(|m| m.status == "open") {
        m.status = "done".into();
        m.check = true;
        m.updated = now;
    }
    let n = f.mains.iter().filter(|m| m.status == "todo" && !m.ask).map(|m| m.id).min()?;
    make_current(f, n, now).ok()?;
    Some(n)
}

pub fn note(f: &mut TaskFile, id: u32, title: &str, now_text: &str, done_when: &str, issue: &str, result: &str, now: u64) -> Result<(), String> {
    let title = if title.trim().is_empty() { None } else { Some(clean_line(title, TITLE_MAX, "제목")?) };
    let m = main_mut(f, id)?;
    if let Some(t) = title {
        m.title = t;
    }
    if !now_text.trim().is_empty() {
        m.now = now_text.trim().to_string();
    }
    if !done_when.trim().is_empty() {
        m.done_when = done_when.trim().to_string();
    }
    if !issue.trim().is_empty() {
        m.issue = issue.trim().to_string();
    }
    let result = result.trim();
    if !result.is_empty() && !m.results.iter().any(|x| x == result) {
        m.results.push(result.to_string());
    }
    m.updated = now;
    Ok(())
}

// ---------- the safety net ----------

/// Whether a tool call writes files: Claude's Edit / Write / MultiEdit / NotebookEdit, Codex's apply_patch, the
/// edit / write / patch tools of the ACP agents (a title like "Edit src/a.ts" counts by its first word).
pub fn edits_files(tool: &str) -> bool {
    let first = tool.trim().split(|c: char| c.is_whitespace() || c == '(' || c == ':').next().unwrap_or("").to_ascii_lowercase();
    matches!(first.as_str(), "edit" | "write" | "multiedit" | "notebookedit" | "apply_patch" | "applypatch" | "patch" | "str_replace" | "str_replace_editor" | "str_replace_based_edit_tool" | "create_file" | "write_file" | "edit_file" | "replace")
}

/// A task's title from the message that asked for it: its first line that says something, at most TITLE_MAX.
pub fn title_from(message: &str) -> String {
    let line = message.lines().map(str::trim).find(|l| !l.is_empty()).unwrap_or("");
    let line = if line.is_empty() { "이름 없는 작업" } else { line };
    // a long ask's head: up to its first ":" or sentence end ("README를 다시 써줘: 무엇인지, …" → "README를 다시 써줘")
    let line = match line.char_indices().find(|&(i, c)| i >= 8 && (c == ':' || ((c == '.' || c == '?' || c == '!') && line[i + c.len_utf8()..].starts_with(' ')))) {
        Some((i, c)) if line.chars().count() > 40 => if c == ':' { &line[..i] } else { &line[..i + c.len_utf8()] },
        _ => line,
    }
    .trim_end();
    if line.chars().count() <= TITLE_MAX {
        return line.to_string();
    }
    let cut: String = line.chars().take(TITLE_MAX - 1).collect();
    format!("{}…", cut.trim_end())
}

/// What the safety net remembers of an agent's turn: the person's message that started it, when it started, and
/// whether it already acted; and the person's last message across turns (a turn Maestro started — a `[maestro]`
/// note such as a question's answer — takes its title from that, never from the note).
#[derive(Default)]
pub struct Net {
    turn: String,
    since: u64,
    message: String,
    acted: bool,
    last: String,
}

/// A message Maestro wrote into the chat (a question's answer, a worker's report), not the person's words.
fn maestro_note(text: &str) -> bool {
    text.trim_start().starts_with("[maestro]")
}

impl Net {
    fn turn(&mut self, turn: &str, now: u64) {
        if self.turn != turn {
            let last = std::mem::take(&mut self.last);
            *self = Net { turn: turn.into(), since: now, last, ..Default::default() };
        }
    }
    pub fn message(&mut self, turn: &str, text: &str, now: u64) {
        self.turn(turn, now);
        if self.message.is_empty() && !maestro_note(text) && !text.trim().is_empty() {
            self.message = text.to_string();
            self.last = text.to_string();
        }
    }
    /// A file-writing tool started in `turn`: the title to open a task with, and when the turn started, when this is
    /// the turn's first such tool (the caller opens it only when no task is open or was touched since).
    pub fn edit(&mut self, turn: &str, now: u64) -> Option<(String, u64)> {
        self.turn(turn, now);
        if self.acted {
            return None;
        }
        self.acted = true;
        let from = if self.message.is_empty() { &self.last } else { &self.message };
        Some((title_from(from), self.since))
    }
}

/// The safety net: an agent changing files with no task open gets one, titled from the message that asked. Not when
/// a task was opened, started or closed since the turn began (`since`): the agent has its task, or the person closed
/// it on purpose. Returns its id when it opened one.
pub fn open_if_none(path: &Path, agent: &str, title: &str, turn: &str, since: u64, now: u64) -> Result<Option<u32>, String> {
    update(path, agent, |f| {
        if f.mains.iter().any(|m| m.status == "open" || m.updated >= since) {
            return Ok(None);
        }
        let id = open(f, title, &[], false, "", now)?;
        if let Some(m) = f.mains.iter_mut().find(|m| m.id == id) {
            m.turn = turn.to_string();
        }
        Ok(Some(id))
    })
}

// ---------- GitHub ----------

/// A main as an issue body, in the repo's issue form: Now, To do (a checkbox per sub, its result at the end), Done when.
pub fn issue_body(m: &Main) -> String {
    let mut out = String::new();
    out.push_str("## Now\n\n");
    out.push_str(if m.now.trim().is_empty() { "-" } else { m.now.trim() });
    out.push_str("\n\n## To do\n\n");
    if m.subs.is_empty() {
        out.push_str(&format!("- [{}] {}\n", if m.status == "done" { "x" } else { " " }, m.title));
    }
    for s in &m.subs {
        let tail = if s.result.is_empty() { String::new() } else { format!(" ({})", s.result) };
        out.push_str(&format!("- [{}] {}{}\n", if s.done { "x" } else { " " }, s.line, tail));
    }
    out.push_str("\n## Done when\n\n");
    out.push_str(if m.done_when.trim().is_empty() { "-" } else { m.done_when.trim() });
    if !m.results.is_empty() {
        out.push_str("\n\n");
        out.push_str(&m.results.iter().map(|r| format!("- {r}")).collect::<Vec<_>>().join("\n"));
    }
    out.push('\n');
    out
}

/// The issue body with `line`'s checkbox ticked (`- [ ] line` → `- [x] line`); None when there is no such open box.
pub fn tick_body(body: &str, line: &str) -> Option<String> {
    let want = line.trim();
    let mut hit = false;
    let lines: Vec<String> = body
        .split('\n')
        .map(|l| {
            let t = l.trim_start();
            let indent = &l[..l.len() - t.len()];
            if !hit {
                for open in ["- [ ] ", "* [ ] "] {
                    if let Some(rest) = t.strip_prefix(open) {
                        let text = rest.trim_end_matches('\r').trim();
                        if text == want || text.starts_with(&format!("{want} (")) {
                            hit = true;
                            return format!("{indent}{}[x] {rest}", &open[..2]);
                        }
                    }
                }
            }
            l.to_string()
        })
        .collect();
    hit.then(|| lines.join("\n"))
}

fn gh_err(out: &crate::exec::Out, what: &str) -> String {
    match crate::github::classify(out) {
        k @ (GhErr::SpawnFailed | GhErr::Auth | GhErr::RateLimited) => crate::tasks::gh_message(k, ""),
        _ => format!("{what}\n{}", out.tail()),
    }
}

/// Ticks a sub's line in its main's linked issue (best effort: a body without that box is left alone).
pub fn tick_issue(tools: &Tools, issue: &str, line: &str) -> Result<bool, String> {
    let v = tools.gh_read(&["issue", "view", issue, "--json", "body"], tools.t.gh_read);
    if !v.ok() {
        return Err(gh_err(&v, "이슈를 읽지 못했어요"));
    }
    let body = serde_json::from_str::<serde_json::Value>(v.text()).ok().and_then(|j| j["body"].as_str().map(String::from)).unwrap_or_default();
    let Some(next) = tick_body(&body, line) else { return Ok(false) };
    let dir = crate::util::unique_temp_dir("maestro-tick");
    let file = dir.join("body.md");
    std::fs::create_dir_all(&dir).and_then(|_| std::fs::write(&file, &next)).map_err(|e| e.to_string())?;
    let out = tools.gh_write(&["issue", "edit", issue, "--body-file", &file.to_string_lossy()], tools.t.create);
    let _ = std::fs::remove_dir_all(&dir);
    if !out.ok() {
        return Err(gh_err(&out, "이슈 체크박스를 고치지 못했어요"));
    }
    Ok(true)
}

/// Shares a main as a new issue on the project's repo; returns its URL.
pub fn share(tools: &Tools, root: &str, base: &str, m: &Main, labels: Vec<String>, id: u64) -> Result<String, String> {
    if !m.issue.is_empty() {
        return Err(format!("이미 이슈와 이어져 있어요: {}", m.issue));
    }
    let n = crate::tasks::NewIssue { title: m.title.clone(), body: issue_body(m), labels, assignee: String::new() };
    let made = crate::tasks::create(tools, root, base, &n, id)?;
    let row = made.rows.first().ok_or("이슈를 만들었지만 읽지 못했어요")?;
    Ok(if row.url.is_empty() { format!("https://github.com/{}/issues/{}", made.slug, row.number) } else { row.url.clone() })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn subs(v: &[&str]) -> Vec<String> {
        v.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn open_makes_the_last_one_done_unless_later() {
        let mut f = TaskFile::default();
        let a = open(&mut f, "빈 화면 다듬기", &subs(&["간격 줄이기", "안내 글자 작게"]), false, "", 1).unwrap();
        let b = open(&mut f, "사이드바 강조 색", &[], true, "", 2).unwrap();
        assert_eq!((a, b), (1, 2));
        assert_eq!(f.mains[0].status, "open");
        assert_eq!(f.mains[1].status, "todo");
        assert_eq!(f.mains[0].subs[1], Sub { id: 2, line: "안내 글자 작게".into(), ..Default::default() });
        make_current(&mut f, 2, 3).unwrap();
        assert_eq!((f.mains[0].status.as_str(), f.mains[1].status.as_str()), ("done", "open"));
        open(&mut f, "새 일", &[], false, "", 4).unwrap();
        assert_eq!(f.mains.iter().filter(|m| m.status == "open").count(), 1);
        assert_eq!(f.mains[2].status, "open");
    }

    #[test]
    fn a_sub_is_one_line() {
        let mut f = TaskFile::default();
        assert!(open(&mut f, "x", &subs(&["a\nb"]), false, "", 1).is_err());
        assert!(open(&mut f, " ", &[], false, "", 1).is_err());
        assert!(f.mains.is_empty());
        open(&mut f, "x", &[], false, "", 1).unwrap();
        assert!(add_sub(&mut f, 1, &"가".repeat(201), 2).is_err());
        assert_eq!(add_sub(&mut f, 1, "하나 더", 2), Ok(1));
    }

    #[test]
    fn done_a_sub_or_a_main() {
        let mut f = TaskFile::default();
        open(&mut f, "x", &subs(&["a", "b"]), false, "https://github.com/o/r/issues/9", 1).unwrap();
        assert_eq!(done(&mut f, parse_ref("1.2").unwrap(), "abc123", 2), Ok(Done::Sub { line: "b".into(), issue: "https://github.com/o/r/issues/9".into() }));
        assert!(f.mains[0].subs[1].done && f.mains[0].subs[1].result == "abc123");
        assert_eq!(f.mains[0].status, "open");
        assert_eq!(done(&mut f, parse_ref("#1").unwrap(), "", 3), Ok(Done::Main));
        assert_eq!(f.mains[0].status, "done");
        assert!(add_sub(&mut f, 1, "c", 4).is_err());
        make_current(&mut f, 1, 5).unwrap();
        assert_eq!(f.mains[0].status, "open");
        cancel(&mut f, 1, 6).unwrap();
        assert_eq!(f.mains[0].status, "cancelled");
        assert!(parse_ref("x").is_err() && parse_ref("1.x").is_err());
    }

    #[test]
    fn an_issue_body_and_its_ticks() {
        let mut f = TaskFile::default();
        open(&mut f, "빈 화면 다듬기", &subs(&["간격 줄이기", "안내 글자 작게"]), false, "", 1).unwrap();
        done(&mut f, (1, Some(2)), "abc123", 2).unwrap();
        note(&mut f, 1, "", "간격이 들쭉날쭉해요", "두 덩어리로 보여요", "", "", 3).unwrap();
        let body = issue_body(&f.mains[0]);
        assert_eq!(body, "## Now\n\n간격이 들쭉날쭉해요\n\n## To do\n\n- [ ] 간격 줄이기\n- [x] 안내 글자 작게 (abc123)\n\n## Done when\n\n두 덩어리로 보여요\n");
        let ticked = tick_body(&body, "간격 줄이기").unwrap();
        assert!(ticked.contains("- [x] 간격 줄이기\n"));
        assert_eq!(tick_body(&ticked, "간격 줄이기"), None);
        assert_eq!(tick_body("- [ ] 간격 줄이기 (abc)\r\n- [ ] b", "간격 줄이기").as_deref(), Some("- [x] 간격 줄이기 (abc)\r\n- [ ] b"));
        assert_eq!(tick_body("  * [ ] b", "b").as_deref(), Some("  * [x] b"));
        assert_eq!(tick_body("- [ ] bc", "b"), None);
    }

    #[test]
    fn subs_are_rewritten_or_dropped_in_talk() {
        let mut f = TaskFile::default();
        let a = open(&mut f, "a", &["x".into(), "y".into(), "z".into()], true, "", 1).unwrap();
        edit_sub(&mut f, a, 2, "y2", 2).unwrap();
        remove_sub(&mut f, a, 1, 3).unwrap();
        assert_eq!(f.mains[0].subs.iter().map(|s| (s.id, s.line.as_str())).collect::<Vec<_>>(), [(2, "y2"), (3, "z")]);
        assert!(remove_sub(&mut f, a, 1, 4).is_err());
        assert_eq!(add_sub(&mut f, a, "w", 5).unwrap(), 4);
    }

    #[test]
    fn a_task_moves_to_another_agent() {
        let mut from = TaskFile::default();
        let mut to = TaskFile::default();
        let a = open(&mut from, "a", &["x".into()], true, "", 1).unwrap();
        let cur = open(&mut to, "b", &[], false, "", 1).unwrap();
        let m = take(&mut from, a, Some("w2#2"), 2).unwrap();
        let n = put(&mut to, m, true, 2);
        assert_eq!(n, cur + 1);
        assert_eq!(to.mains[1].status, "open");
        assert_eq!(to.mains[1].subs.len(), 1);
        assert_eq!(to.mains[0].status, "done");
        // the stub stays for the chat, and can't move twice
        assert_eq!((from.mains[0].status.as_str(), from.mains[0].moved.as_str()), ("moved", "w2#2"));
        assert!(take(&mut from, a, None, 3).is_err());
        // no chat drew it (the inbox): gone
        let mut inbox = TaskFile::default();
        let i = open(&mut inbox, "c", &[], true, "", 1).unwrap();
        take(&mut inbox, i, None, 2).unwrap();
        assert!(inbox.mains.is_empty());
    }

    #[test]
    fn auto_closes_a_finished_task_and_starts_the_next() {
        let mut f = TaskFile::default();
        let a = open(&mut f, "a", &["x".into(), "y".into()], false, "", 1).unwrap();
        let later = open(&mut f, "b", &[], true, "", 2).unwrap();
        let first = open(&mut f, "c", &[], true, "", 3).unwrap();
        let proposed = propose(&mut f, "d", &[], "", 4).unwrap();
        // a sub not done: the agent stopped short, so it waits for the person
        done(&mut f, (a, Some(1)), "", 5).unwrap();
        assert_eq!(auto_next(&mut f, 6), None);
        assert_eq!(f.mains[0].status, "open");
        // all done: closed for 결과 확인, and the oldest 할 일 (not the proposal) is current
        done(&mut f, (a, Some(2)), "", 7).unwrap();
        assert_eq!(auto_next(&mut f, 8), Some(later));
        assert!(f.mains[0].check && f.mains[0].status == "done");
        assert_eq!(f.mains[1].status, "open");
        // a task with no subs ends with its turn; then the next, and nothing after the last
        assert_eq!(auto_next(&mut f, 9), Some(first));
        assert_eq!(auto_next(&mut f, 10), None);
        assert!(f.mains.iter().find(|m| m.id == proposed).is_some_and(|m| m.status == "todo" && m.ask));
        // looked at: out of 확인 필요; started again: no longer waiting to be looked at
        seen(&mut f, a).unwrap();
        assert!(!f.mains[0].check);
        assert!(f.mains[1].check);
        make_current(&mut f, later, 11).unwrap();
        assert!(!f.mains[1].check);
        // the 시작 message carries the task (only the subs left)
        assert_eq!(start_prompt(&f.mains[0]), "작업 1 시작해 주세요.\n\na");
        let mut g = TaskFile::default();
        let x = open(&mut g, "README 다듬기", &["표 정리".into(), "예시 추가".into()], true, "", 1).unwrap();
        done(&mut g, (x, Some(1)), "", 2).unwrap();
        assert_eq!(start_prompt(&g.mains[0]), "작업 1 시작해 주세요.\n\nREADME 다듬기\n세부:\n- 예시 추가");
    }

    #[test]
    fn a_removed_task_is_gone() {
        let mut f = TaskFile::default();
        let a = open(&mut f, "a", &[], false, "", 1).unwrap();
        let b = open(&mut f, "b", &[], true, "", 2).unwrap();
        remove(&mut f, a).unwrap();
        assert_eq!(f.mains.iter().map(|m| m.id).collect::<Vec<_>>(), [b]);
        assert!(remove(&mut f, a).is_err());
        // a new one never takes a removed number back while others remain
        assert_eq!(open(&mut f, "c", &[], true, "", 3).unwrap(), b + 1);
    }

    #[test]
    fn a_proposed_task_waits_as_todo_until_started_or_cancelled() {
        let mut f = TaskFile::default();
        let a = open(&mut f, "열린 것", &[], false, "", 1).unwrap();
        let b = propose(&mut f, "제안", &["하나".into()], "", 2).unwrap();
        assert_eq!((f.mains[0].status.as_str(), f.mains[1].status.as_str(), f.mains[1].ask), ("open", "todo", true));
        make_current(&mut f, b, 3).unwrap();
        assert_eq!((f.mains[0].status.as_str(), f.mains[1].status.as_str(), f.mains[1].ask), ("done", "open", false));
        let c = propose(&mut f, "또 제안", &[], "", 4).unwrap();
        cancel(&mut f, c, 5).unwrap();
        assert!(!f.mains[2].ask && f.mains[2].status == "cancelled");
        // 등록: kept as 할 일, no longer asking, the open one untouched
        let d = propose(&mut f, "나중에", &[], "", 6).unwrap();
        keep(&mut f, d, 7).unwrap();
        assert_eq!((f.mains[1].status.as_str(), f.mains[3].status.as_str(), f.mains[3].ask), ("open", "todo", false));
        let _ = a;
    }

    #[test]
    fn the_safety_net_opens_one_task_a_turn_and_only_with_none_open() {
        assert!(edits_files("Edit") && edits_files("MultiEdit") && edits_files("apply_patch") && edits_files("Edit src/a.ts") && edits_files("write"));
        assert!(!edits_files("Bash") && !edits_files("Read") && !edits_files("WebFetch") && !edits_files("editor_view"));
        assert_eq!(title_from("
  로그인 버튼 고쳐줘
자세히는…"), "로그인 버튼 고쳐줘");
        assert_eq!(title_from(""), "이름 없는 작업");
        assert_eq!(title_from("README.md를 이 저장소 설명으로 다시 써줘: 무엇인지, 파일 구성(src 안의 각 파일이 뭘 하는지), 실행 방법."), "README.md를 이 저장소 설명으로 다시 써줘");
        assert_eq!(title_from("src/util.ts에 clamp를 추가해줘. min이 max보다 크면 에러를 던지게 하고, 실제로 실행해서 확인해줘."), "src/util.ts에 clamp를 추가해줘.");
        assert_eq!(title_from("짧은 것: 그대로"), "짧은 것: 그대로");
        assert_eq!(title_from(&"가".repeat(300)).chars().count(), TITLE_MAX);
        let mut n = Net::default();
        n.message("t1", "버튼 고쳐줘", 10);
        assert_eq!(n.edit("t1", 11), Some(("버튼 고쳐줘".into(), 10)));
        assert_eq!(n.edit("t1", 12), None);
        n.message("t2", "다음 일", 20);
        assert_eq!(n.edit("t2", 21).map(|e| e.0).as_deref(), Some("다음 일"));
        // a turn Maestro started (a question's answer) is titled from the person's last message, never from the note
        n.message("t3", "[maestro] 질문 '폰트?'에 사용자가 답했어요.\n답: noto sans", 30);
        assert_eq!(n.edit("t3", 31), Some(("다음 일".into(), 30)));
        let dir = crate::util::unique_temp_dir("maestro-net-test");
        let p = dir.join("agents").join("w.tasks.json");
        assert_eq!(open_if_none(&p, "C:/w", "버튼 고쳐줘", "t1", 1, 1), Ok(Some(1)));
        assert_eq!(open_if_none(&p, "C:/w", "또", "t2", 2, 2), Ok(None));
        assert_eq!(read(&p).mains[0].turn, "t1");
        // the person closed this turn's task mid-turn: the net doesn't open another
        update(&p, "C:/w", |f| done(f, (1, None), "", 5)).unwrap();
        assert_eq!(open_if_none(&p, "C:/w", "또", "t4", 4, 6), Ok(None));
        assert_eq!(open_if_none(&p, "C:/w", "다음 턴", "t5", 7, 8), Ok(Some(2)));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn files_sit_beside_the_agents_meta_and_list_skips_empty_ones() {
        assert_eq!(path_of(Path::new("/p/agents/maestro.json")), Path::new("/p/agents/maestro.tasks.json"));
        assert_eq!(path_of(Path::new("/p/agents/app~a1.json")), Path::new("/p/agents/app~a1.tasks.json"));
        let dir = crate::util::unique_temp_dir("maestro-tasks-test");
        let p = path_of(&dir.join("agents").join("w.json"));
        update(&p, "C:/w", |f| open(f, "x", &[], false, "", 1)).unwrap();
        std::fs::write(dir.join("agents").join("e.tasks.json"), "{}").unwrap();
        let all = list(&dir);
        assert_eq!(all.len(), 1);
        assert_eq!(all[0].agent, "C:/w");
        // a file another process broke (a hand edit) or wrote newer is listed as unreadable, not dropped
        std::fs::write(dir.join("agents").join("b.tasks.json"), "{\"version\":1,\"agent\":").unwrap();
        std::fs::write(dir.join("agents").join("n.tasks.json"), "{\"version\":99,\"agent\":\"C:/n\",\"mains\":[]}").unwrap();
        let all = list(&dir);
        assert_eq!(all.iter().filter(|f| f.unreadable).count(), 2);
        assert_eq!(all.iter().filter(|f| !f.unreadable).count(), 1);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
