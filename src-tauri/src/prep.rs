//! 워크트리 준비 (worker folder prep). A new worktree holds only what git tracks, so a worker would start without the
//! project's `.env` and without its dependencies installed. Right after `worktree::create` (main.rs `create_worktree`):
//! - `copy_local`: the project folder's files matching the project's `copyFiles` patterns, and the files and folders
//!   its `.worktreeinclude` lists (the convention Orca and Claude Code share), that git doesn't track are copied to
//!   the same place in the new worktree when git ignores them there, never over a file already there;
//! - the setup (`choose_setup`): the project's `setupCommand`, else the repository's `orca.yaml` `scripts.setup` (as
//!   Orca reads it), runs there in a terminal tab the user sees ('준비', main.rs `start_setup`), through a runner file
//!   written Orca's way (`runner_text`). While it runs the agent's brief says so (`brief`), so it doesn't install the
//!   same things meanwhile; when it ends (`watch_setup`) what it showed goes to
//!   `<project_dir>/setup-logs/<worktree folder>.log` and a `[maestro]` note tells the agent how it went (control.rs
//!   `tell`).
//!
//! The settings live in `project.json` (project.rs); a copy or setup failure never fails the creation.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use base64::{engine::general_purpose::STANDARD as B64, Engine};
use tauri::AppHandle;

/// `copyFiles` when `project.json` has none: the env files a checkout never has.
pub const DEFAULT_COPY: &str = ".env*";
/// A setup still running after this is stopped, its whole process tree with it.
const SETUP_TIMEOUT: Duration = Duration::from_secs(30 * 60);
/// Lines of the log a failure note carries.
const TAIL_LINES: usize = 15;
/// Files one creation copies at most (a `*` in a big folder, a folder in `.worktreeinclude`).
const MAX_FILES: usize = 500;
/// The list of local files and folders a new worktree gets (Orca, Claude Code): one path from the project folder per
/// line, `#` for a comment.
pub const INCLUDE_FILE: &str = ".worktreeinclude";
/// The repository's Orca settings, whose `scripts.setup` a new worktree runs when the project has no setup command.
pub const ORCA_YAML: &str = "orca.yaml";
/// `.worktreeinclude` and `orca.yaml` bigger than this aren't read.
const MAX_CONFIG_BYTES: u64 = 256 * 1024;

// ---------- patterns ----------

/// A `copyFiles` pattern as its path segments: relative to the project folder, `/` or `\` between folders, `*`
/// within one segment. Err (Korean, for the settings row and the brief): empty, absolute, `..`, or into `.git`.
pub fn segments(pattern: &str) -> Result<Vec<String>, String> {
    let p = pattern.trim();
    if p.is_empty() {
        return Err("빈 패턴이에요".into());
    }
    let unified = p.replace('\\', "/");
    // a root, a UNC path (`\\server`), a drive (`C:`) or an NTFS stream (`a:b`)
    if unified.starts_with('/') || unified.contains(':') {
        return Err(format!("프로젝트 폴더 안의 상대 경로만 쓸 수 있어요: {p}"));
    }
    let segs: Vec<String> = unified.split('/').filter(|s| !s.is_empty() && *s != ".").map(String::from).collect();
    if segs.iter().any(|s| s == "..") {
        return Err(format!("..은 쓸 수 없어요: {p}"));
    }
    if segs.iter().any(|s| s.eq_ignore_ascii_case(".git")) {
        return Err(format!(".git 안은 복사하지 않아요: {p}"));
    }
    if segs.is_empty() {
        return Err(format!("파일을 가리키지 않아요: {p}"));
    }
    Ok(segs)
}

/// The patterns as saved: trimmed, `/` between folders, empty ones dropped, each once. Err: the first unsafe one.
pub fn clean_patterns(list: &[String]) -> Result<Vec<String>, String> {
    let mut out: Vec<String> = vec![];
    for p in list.iter().filter(|p| !p.trim().is_empty()) {
        let p = segments(p)?.join("/");
        if !out.contains(&p) {
            out.push(p);
        }
    }
    Ok(out)
}

/// Whether `name` (one path segment) matches `pat`, where `*` stands for any run of characters, none included.
/// `fold`: ignoring case, as the file systems of Windows and macOS do.
pub fn matches(pat: &str, name: &str, fold: bool) -> bool {
    let chars = |s: &str| -> Vec<char> { if fold { s.to_lowercase().chars().collect() } else { s.chars().collect() } };
    let (p, n) = (chars(pat), chars(name));
    // the last `*` seen and where in `name` it started: on a mismatch it takes one more character
    let (mut pi, mut ni, mut star, mut from) = (0, 0, None, 0);
    while ni < n.len() {
        if pi < p.len() && p[pi] == '*' {
            star = Some(pi);
            from = ni;
            pi += 1;
        } else if pi < p.len() && p[pi] == n[ni] {
            pi += 1;
            ni += 1;
        } else if let Some(s) = star {
            pi = s + 1;
            from += 1;
            ni = from;
        } else {
            return false;
        }
    }
    p[pi..].iter().all(|c| *c == '*')
}

/// Whether two relative paths are the same file (`fold`: case ignored).
fn same(a: &str, b: &str, fold: bool) -> bool {
    if fold { a.to_lowercase() == b.to_lowercase() } else { a == b }
}

/// The files under `root` matching pattern `segs`, as relative paths with `/`: the folders on the way taken as named
/// or matched, never `.git`, never a folder or file that resolves outside `root` (a link out of the project).
fn find(root: &Path, segs: &[String], fold: bool) -> Vec<String> {
    let Ok(base) = root.canonicalize() else { return vec![] };
    let mut level: Vec<(PathBuf, String)> = vec![(root.to_path_buf(), String::new())];
    for (i, seg) in segs.iter().enumerate() {
        let last = i + 1 == segs.len();
        let mut next = vec![];
        for (dir, rel) in &level {
            let names: Vec<String> = if seg.contains('*') {
                let mut v: Vec<String> = std::fs::read_dir(dir)
                    .map(|rd| rd.flatten().filter_map(|e| e.file_name().into_string().ok()).filter(|n| matches(seg, n, fold)).collect())
                    .unwrap_or_default();
                v.sort();
                v
            } else {
                vec![seg.clone()]
            };
            for name in names.into_iter().filter(|n| !n.eq_ignore_ascii_case(".git")) {
                let p = dir.join(&name);
                let Ok(real) = p.canonicalize() else { continue };
                if !real.starts_with(&base) || (if last { !real.is_file() } else { !real.is_dir() }) {
                    continue;
                }
                let r = if rel.is_empty() { name } else { format!("{rel}/{name}") };
                next.push((p, r));
            }
        }
        level = next;
    }
    level.into_iter().map(|(_, r)| r).collect()
}

// ---------- copying ----------

/// What `copy_local` did: the files copied (relative paths) and what wasn't copied, with why.
#[derive(Default, Debug, PartialEq)]
pub struct Copied {
    pub copied: Vec<String>,
    pub failed: Vec<String>,
}

/// Copies the files of the project folder `root` matching `patterns` that git doesn't track into `worktree`, at the
/// same relative path. A file already there is left as it is (checked out, or put there by someone else). Only files
/// git ignores in `worktree` are copied: one it doesn't would show as a change there, and `git add -A` or a discard's
/// snapshot (worktree.rs `snapshot`) would commit it, a secret included.
pub fn copy_local(root: &str, worktree: &str, patterns: &[String]) -> Copied {
    let fold = cfg!(any(windows, target_os = "macos"));
    let (src, dst) = (Path::new(root), Path::new(worktree));
    let mut out = Copied::default();
    let mut found: Vec<String> = vec![];
    for p in patterns {
        match segments(p) {
            Ok(segs) => {
                for r in find(src, &segs, fold) {
                    if !found.iter().any(|f| same(f, &r, fold)) {
                        found.push(r);
                    }
                }
            }
            Err(e) => out.failed.push(e),
        }
    }
    for r in include_files(src, &mut out.failed) {
        if !found.iter().any(|f| same(f, &r, fold)) {
            found.push(r);
        }
    }
    if found.len() > MAX_FILES {
        out.failed.push(format!("복사할 파일이 {MAX_FILES}개가 넘어 앞의 {MAX_FILES}개만 복사했어요"));
        found.truncate(MAX_FILES);
    }
    if found.is_empty() {
        return out;
    }
    // tracked files are in the checkout already (at the worktree's own commit, which may differ: never replaced)
    let tracked = match crate::worktree::tracked_among(src, &found) {
        Ok(t) => t,
        Err(e) => {
            out.failed.push(format!("git이 추적하는 파일인지 확인하지 못해 복사하지 않았어요: {e}"));
            return out;
        }
    };
    // what the worktree has already (checked out at its own commit) is left alone, quietly
    let todo: Vec<String> = found
        .into_iter()
        .filter(|r| !tracked.iter().any(|t| same(t, r, fold)) && dst.join(r).symlink_metadata().is_err())
        .collect();
    if todo.is_empty() {
        return out;
    }
    // the worktree's own .gitignore (at its commit), not the project folder's
    let ignored = match crate::worktree::ignored_among(dst, &todo) {
        Ok(i) => i,
        Err(e) => {
            out.failed.push(format!("이 워크트리에서 git이 무시하는 파일인지 확인하지 못해 복사하지 않았어요: {e}"));
            return out;
        }
    };
    for rel in todo {
        if !ignored.iter().any(|i| same(i, &rel, fold)) {
            out.failed.push(format!("{rel}: 이 워크트리의 .gitignore에 없어 복사하지 않았어요(커밋될 수 있어요)"));
            continue;
        }
        match copy_new(dst, &src.join(&rel), &dst.join(&rel)) {
            Ok(true) => out.copied.push(rel),
            Ok(false) => {}
            Err(e) => out.failed.push(format!("{rel}: {e}")),
        }
    }
    out
}

/// The files `.worktreeinclude` in the project folder `root` names, as relative paths with `/`: a file as it is, a
/// folder as the files under it. As Orca reads it: literal paths only (an entry with `*`, `?` or a leading `!` is
/// skipped and reported in `failed`), one that isn't there is skipped quietly, nothing outside `root` or in `.git`.
fn include_files(root: &Path, failed: &mut Vec<String>) -> Vec<String> {
    let f = root.join(INCLUDE_FILE);
    let readable = f.symlink_metadata().is_ok_and(|m| m.is_file() && m.len() <= MAX_CONFIG_BYTES);
    let (Some(text), Ok(base)) = (readable.then(|| std::fs::read_to_string(&f).ok()).flatten(), root.canonicalize()) else { return vec![] };
    let mut out = vec![];
    for line in text.lines().map(str::trim).filter(|l| !l.is_empty() && !l.starts_with('#')) {
        if line.starts_with('!') || line.contains(['*', '?']) {
            failed.push(format!("{INCLUDE_FILE}의 {line}: 패턴은 읽지 않아요. 파일이나 폴더 경로를 쓰세요"));
            continue;
        }
        let segs = match segments(line) {
            Ok(s) => s,
            Err(e) => {
                failed.push(format!("{INCLUDE_FILE}: {e}"));
                continue;
            }
        };
        let rel = segs.join("/");
        let Ok(real) = root.join(&rel).canonicalize() else { continue };
        if !real.starts_with(&base) {
            continue;
        }
        if real.is_file() {
            out.push(rel);
        } else if real.is_dir() {
            walk(&root.join(&rel), &rel, &mut out);
        }
        if out.len() > MAX_FILES {
            break;
        }
    }
    out
}

/// The files under folder `dir` (`rel` from the project folder), in name order, never `.git` and never through a link
/// (it could lead out of the project). Stops once there are more than `MAX_FILES`: `copy_local` says so.
fn walk(dir: &Path, rel: &str, out: &mut Vec<String>) {
    let Ok(rd) = std::fs::read_dir(dir) else { return };
    let mut entries: Vec<_> = rd.flatten().collect();
    entries.sort_by_key(|e| e.file_name());
    for e in entries {
        if out.len() > MAX_FILES {
            return;
        }
        let (Ok(name), Ok(kind)) = (e.file_name().into_string(), e.file_type()) else { continue };
        if name.eq_ignore_ascii_case(".git") {
            continue;
        }
        let r = format!("{rel}/{name}");
        if kind.is_dir() {
            walk(&e.path(), &r, out);
        } else if kind.is_file() {
            out.push(r);
        }
    }
}

/// Whether `to`'s folder, as far as it exists, resolves inside `root`: a folder the worktree checked out as a link
/// (its commit may differ from the project folder's) could point anywhere, and the folders made below it would be
/// there too.
fn inside(root: &Path, to: &Path) -> bool {
    let Ok(base) = root.canonicalize() else { return false };
    let mut dir = to.parent();
    while let Some(d) = dir {
        if d.symlink_metadata().is_ok() {
            return d.canonicalize().is_ok_and(|real| real.starts_with(&base));
        }
        dir = d.parent();
    }
    false
}

/// Copies `from` to `to` only when nothing is at `to` (`create_new`: no race with a writer) and `to`'s folder stays
/// inside the worktree `root`. Ok(false): something was there.
fn copy_new(root: &Path, from: &Path, to: &Path) -> std::io::Result<bool> {
    if to.symlink_metadata().is_ok() {
        return Ok(false);
    }
    if !inside(root, to) {
        return Err(std::io::Error::other("워크트리 밖을 가리키는 링크를 지나요"));
    }
    if let Some(dir) = to.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let mut src = std::fs::File::open(from)?;
    let mut opts = std::fs::OpenOptions::new();
    opts.write(true).create_new(true);
    // made with the source's mode (a `.env` kept at 0600), not readable by others while it is written
    #[cfg(unix)]
    {
        use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
        if let Ok(m) = src.metadata() {
            opts.mode(m.permissions().mode() & 0o777);
        }
    }
    let mut dst = match opts.open(to) {
        Ok(f) => f,
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => return Ok(false),
        Err(e) => return Err(e),
    };
    if let Err(e) = std::io::copy(&mut src, &mut dst) {
        drop(dst);
        let _ = std::fs::remove_file(to);
        return Err(e);
    }
    // an executable script stays executable
    if let Ok(m) = src.metadata() {
        let _ = dst.set_permissions(m.permissions());
    }
    Ok(true)
}

// ---------- what the agent is told ----------

/// A worktree's prep the brief tells its agent about, while the app runs.
#[derive(Default)]
struct Prep {
    /// what `copy_local` didn't copy
    failed: Vec<String>,
    /// the setup while it runs
    setup: Option<Running>,
    /// why the repository's setup didn't run (`choose_setup`)
    skipped: Option<String>,
}

impl Prep {
    /// Nothing left to say once the setup is over.
    fn quiet(&self) -> bool {
        self.failed.is_empty() && self.setup.is_none() && self.skipped.is_none()
    }
}

struct Running {
    /// which run (a worktree made again under the same path starts another)
    id: u64,
    /// what the brief and the note call it (`Setup::label`)
    label: String,
    /// its terminal, once started (`watch_setup`)
    term: Option<Arc<crate::agent::Agent>>,
}

static PREPS: Mutex<Option<HashMap<String, Prep>>> = Mutex::new(None);
static NEXT: AtomicU64 = AtomicU64::new(1);

fn with<T>(f: impl FnOnce(&mut HashMap<String, Prep>) -> T) -> T {
    let mut g = PREPS.lock().unwrap_or_else(|e| e.into_inner());
    f(g.get_or_insert_with(HashMap::new))
}

/// Records a new worktree's prep before its agent starts, so its first brief has it: what `copy_local` reported, the
/// setup about to run (its `Setup::label`), and why the repository's setup didn't (`choose_setup`). Returns the run's
/// id for `watch_setup`.
pub fn begin(worktree: &str, copied: Copied, setup: Option<String>, skipped: Option<String>) -> u64 {
    let id = NEXT.fetch_add(1, Ordering::Relaxed);
    let setup = setup.map(|label| Running { id, label, term: None });
    let p = Prep { failed: copied.failed, setup, skipped };
    let key = crate::util::path_key(worktree);
    with(|m| if p.quiet() { m.remove(&key); } else { m.insert(key, p); });
    id
}

/// The worktree is going away (its creation failed, or it's discarded): its setup is stopped, and nothing more is
/// said about it. Whether a setup was running.
pub fn forget(worktree: &str) -> bool {
    let gone = with(|m| m.remove(&crate::util::path_key(worktree))).and_then(|p| p.setup);
    let Some(run) = gone else { return false };
    if let Some(t) = run.term {
        t.kill();
    }
    true
}

/// What the agent in `worktree` is told up front about its folder's prep (agent.rs `system_brief`): the setup while
/// it runs, the repository's setup that didn't run, and the files that weren't copied. None: nothing to say.
pub fn brief(worktree: &str) -> Option<String> {
    with(|m| {
        let p = m.get(&crate::util::path_key(worktree))?;
        let mut out = String::from("## 워크트리 준비");
        if let Some(r) = &p.setup {
            out.push_str(&format!(
                "\n\n이 워크트리를 만들 때 Maestro가 준비 명령 `{}`을(를) 돌리기 시작했어요(사용자에게는 '준비' 터미널 탭으로 보여요). 끝나면 [maestro] 준비 명령 메모가 와요. 그 전에는 같은 설치를 직접 하지 말고, 설치가 있어야 하는 일(빌드, 테스트)은 메모를 받은 뒤에 하세요. 메모가 이미 왔으면 그 결과를 따르세요.",
                r.label
            ));
        }
        if let Some(s) = &p.skipped {
            out.push_str(&format!("\n\n{s}"));
        }
        if !p.failed.is_empty() {
            let list = p.failed.iter().map(|f| format!("- {f}")).collect::<Vec<_>>().join("\n");
            out.push_str(&format!("\n\n프로젝트 폴더에서 이 워크트리로 복사하지 못한 로컬 파일이 있어요(설정 → 프로젝트 → 워크트리 준비):\n{list}"));
        }
        Some(out)
    })
}

/// How a setup run ended.
#[derive(Debug, PartialEq)]
pub enum End {
    Code(i32),
    /// ended without a code (a signal)
    NoCode,
    TimedOut,
    NotStarted(String),
}

/// The `[maestro]` note for a setup that ended: how, the log, and on failure its last lines.
pub fn done_note(command: &str, end: &End, log: &str, tail: &str) -> String {
    let tail = if tail.trim().is_empty() { String::new() } else { format!("\n마지막 줄:\n{}", tail.trim_end()) };
    match end {
        End::Code(0) => format!("[maestro] 준비 명령이 끝났어요: {command} (종료 코드 0). 로그: {log}"),
        End::Code(c) => format!("[maestro] 준비 명령이 실패했어요: {command} (종료 코드 {c}). 로그: {log}{tail}\n필요한 설치는 이제 직접 하세요."),
        End::NoCode => format!("[maestro] 준비 명령이 종료 코드 없이 멈췄어요: {command}. 로그: {log}{tail}\n필요한 설치는 이제 직접 하세요."),
        End::TimedOut => format!(
            "[maestro] 준비 명령이 {}분 안에 끝나지 않아 멈췄어요: {command}. 로그: {log}{tail}\n필요한 설치는 이제 직접 하세요.",
            SETUP_TIMEOUT.as_secs() / 60
        ),
        End::NotStarted(e) => format!("[maestro] 준비 명령을 실행하지 못했어요: {command} ({e}). 필요한 설치는 직접 하세요."),
    }
}

/// The last `n` non-empty lines of `text`, each cut to 300 characters. Control characters go: the note is pasted
/// into the agent's terminal, where an `ESC[201~` from an install script would end the paste and the rest would be
/// read as keys (`\r` submits, `ESC[Z` changes the permission mode).
pub fn tail_lines(text: &str, n: usize) -> String {
    let lines: Vec<String> = text
        .lines()
        .map(|l| l.chars().filter(|c| !c.is_control() || *c == '\t').collect::<String>().trim_end().to_string())
        .filter(|l| !l.is_empty())
        .collect();
    let cut = |l: &str| l.char_indices().nth(300).map_or(l.to_string(), |(i, _)| format!("{}…", &l[..i]));
    lines[lines.len().saturating_sub(n)..].iter().map(|l| cut(l)).collect::<Vec<_>>().join("\n")
}

/// The kept-note key of a worktree's setup result (control.rs `pass_notes`), apart from worker names.
fn note_key(worktree: &str) -> String {
    format!("setup:{}", crate::util::path_key(worktree))
}

// ---------- the setup ----------

/// `<project_dir>/setup-logs/<worktree folder>.log`
pub fn log_path(project_dir: &Path, worktree: &str) -> PathBuf {
    let folder = Path::new(worktree).file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| "worktree".into());
    project_dir.join("setup-logs").join(format!("{folder}.log"))
}

/// The runner file next to the log: `<worktree folder>.setup.cmd` on Windows, `.setup.sh` elsewhere.
pub fn runner_path(log: &Path) -> PathBuf {
    log.with_extension(if cfg!(windows) { "setup.cmd" } else { "setup.sh" })
}

/// What a new worktree's setup runs.
#[derive(Debug, PartialEq)]
pub struct Setup {
    /// what the brief and the note call it: the command, or where the script is
    pub label: String,
    pub script: String,
}

/// `Setup::label` of the repository's script.
const ORCA_LABEL: &str = "orca.yaml scripts.setup";

/// The setup a new worktree gets, as Orca chooses it: the project's own 준비 명령 (설정 → 프로젝트) when it has one,
/// else the repository's `orca.yaml` `scripts.setup`, read from the new worktree (the branch's own file). The
/// repository's script runs only once the project is trusted in Maestro (project.rs `trusted_in`), the way Orca asks
/// before it runs one; otherwise the second value says it was skipped, for the agent's brief.
pub fn choose_setup(command: &str, worktree: &str, trusted: bool) -> (Option<Setup>, Option<String>) {
    let command = command.trim();
    if !command.is_empty() {
        return (Some(Setup { label: command.into(), script: command.into() }), None);
    }
    let Some(script) = orca_setup(Path::new(worktree)) else { return (None, None) };
    if !trusted {
        let why = format!("저장소의 {ORCA_YAML}에 준비 스크립트(scripts.setup)가 있지만, 이 프로젝트를 Maestro에서 신뢰하기 전이라 돌리지 않았어요. 필요한 설치는 직접 하세요.");
        return (None, Some(why));
    }
    (Some(Setup { label: ORCA_LABEL.into(), script }), None)
}

/// `scripts.setup` of the `orca.yaml` in `dir`; None when there's none or the file can't be read.
fn orca_setup(dir: &Path) -> Option<String> {
    let f = dir.join(ORCA_YAML);
    let meta = f.symlink_metadata().ok()?;
    if !meta.is_file() || meta.len() > MAX_CONFIG_BYTES {
        return None;
    }
    let text = std::fs::read_to_string(f).ok()?;
    yaml_string(&text, &["scripts", "setup"]).map(|s| s.trim().to_string()).filter(|s| !s.is_empty())
}

/// The string at `keys` (mappings inside mappings) of block-style YAML: a plain, quoted or block (`|`, `>`) scalar.
/// Enough for `orca.yaml`'s scripts; flow mappings, anchors and tags aren't read (None).
pub fn yaml_string(text: &str, keys: &[&str]) -> Option<String> {
    let lines: Vec<&str> = text.trim_start_matches('\u{feff}').lines().collect();
    let (mut i, mut parent): (usize, Option<usize>) = (0, None);
    for (depth, key) in keys.iter().enumerate() {
        // the first key line inside the parent's block sets this level's indent
        let mut level = None;
        let found = loop {
            let l = *lines.get(i)?;
            i += 1;
            let t = l.trim_start_matches(' ');
            if t.is_empty() || t.starts_with('#') {
                continue;
            }
            let ind = l.len() - t.len();
            if parent.is_some_and(|p| ind <= p) {
                return None;
            }
            if ind == *level.get_or_insert(ind) {
                if let Some(rest) = key_rest(t, key) {
                    break (ind, rest);
                }
            }
        };
        let (ind, rest) = found;
        if depth + 1 == keys.len() {
            return scalar(rest, &lines[i..], ind);
        }
        // a mapping goes on below its key
        let rest = rest.trim();
        if !(rest.is_empty() || rest.starts_with('#')) {
            return None;
        }
        parent = Some(ind);
    }
    None
}

/// What follows `key:` on a line starting with that key (bare or quoted); None when it's another key.
fn key_rest<'a>(line: &'a str, key: &str) -> Option<&'a str> {
    [key.to_string(), format!("\"{key}\""), format!("'{key}'")].iter().find_map(|k| {
        let r = line.strip_prefix(k.as_str())?.trim_start_matches(' ').strip_prefix(':')?;
        (r.is_empty() || r.starts_with([' ', '\t'])).then_some(r)
    })
}

/// A key's value: `rest` after its colon, and for a block scalar the lines below it (`key_indent`: the key's).
fn scalar(rest: &str, below: &[&str], key_indent: usize) -> Option<String> {
    let v = rest.trim();
    if v.starts_with('|') || v.starts_with('>') {
        let head = v.split('#').next().unwrap_or("").trim();
        let folded = head.starts_with('>');
        let explicit = head.chars().find_map(|c| c.to_digit(10)).map(|d| key_indent + d as usize);
        let mut indent = explicit;
        let mut body: Vec<&str> = vec![];
        for l in below {
            let t = l.trim_start_matches(' ');
            if t.trim().is_empty() {
                body.push("");
                continue;
            }
            let ind = l.len() - t.len();
            let at = *indent.get_or_insert(ind);
            if ind <= key_indent || ind < at {
                break;
            }
            body.push(&l[at..]);
        }
        while body.last() == Some(&"") {
            body.pop();
        }
        if !folded {
            return Some(body.join("\n"));
        }
        let mut out = String::new();
        for (n, l) in body.iter().enumerate() {
            if l.is_empty() {
                out.push('\n');
            } else {
                if n > 0 && !body[n - 1].is_empty() {
                    out.push(' ');
                }
                out.push_str(l);
            }
        }
        return Some(out);
    }
    if let Some(q) = v.strip_prefix('"') {
        let mut out = String::new();
        let mut it = q.chars();
        while let Some(c) = it.next() {
            match c {
                '"' => return Some(out),
                '\\' => match it.next()? {
                    'n' => out.push('\n'),
                    't' => out.push('\t'),
                    c => out.push(c),
                },
                c => out.push(c),
            }
        }
        return None;
    }
    if let Some(q) = v.strip_prefix('\'') {
        let mut out = String::new();
        let mut it = q.chars().peekable();
        while let Some(c) = it.next() {
            if c == '\'' {
                if it.next_if_eq(&'\'').is_none() {
                    return Some(out);
                }
            }
            out.push(c);
        }
        return None;
    }
    // a plain scalar ends at a comment; nothing (a mapping or a list below) or `~`/`null` is no string
    let plain = v.find(" #").map_or(v, |i| &v[..i]).trim();
    (!plain.is_empty() && plain != "~" && plain != "null").then(|| plain.to_string())
}

/// The runner file for `script`, written Orca's way so an `orca.yaml` setup runs as it does there. Windows: a batch
/// file that `call`s each line (so an `npm` shim comes back) and stops at the first that fails, with its exit code;
/// comment lines (`#`, `::`, `rem`) left out; written in the console's code page (`runner_bytes`). A script starting
/// with `#!` needs a POSIX shell and is refused there. Elsewhere: the script under bash with `set -e`, a `#!` line's
/// options kept.
pub fn runner_text(script: &str, windows: bool) -> String {
    let lines: Vec<&str> = script.split('\n').map(|l| l.strip_suffix('\r').unwrap_or(l)).collect();
    let shebang = lines.first().is_some_and(|l| l.trim_start().starts_with("#!"));
    if !windows {
        let (opts, body) = match shebang {
            true => {
                let flags: Vec<&str> = lines[0].split_whitespace().skip(1).filter(|t| t.starts_with('-')).collect();
                (if flags.is_empty() { String::new() } else { format!("set {}\n", flags.join(" ")) }, &lines[1..])
            }
            false => (String::new(), &lines[..]),
        };
        return format!("#!/usr/bin/env bash\nset -e\n{opts}{}\n", body.join("\n"));
    }
    let mut out = String::from("@echo off\r\nsetlocal EnableExtensions DisableDelayedExpansion\r\n");
    if shebang {
        out.push_str("echo 이 준비 스크립트는 #!로 시작해 POSIX 셸이 있어야 해요. Windows에서는 cmd.exe로 돌아서 실행하지 않았어요. 1>&2\r\nexit /b 1\r\n");
        return out;
    }
    for l in lines.iter().map(|l| l.trim()) {
        let lower = l.to_lowercase();
        if l.is_empty() || l.starts_with('#') || l.starts_with("::") || lower == "rem" || lower.starts_with("rem ") {
            continue;
        }
        out.push_str(&format!("call {l}\r\nif errorlevel 1 exit /b %errorlevel%\r\n"));
    }
    out
}

/// The runner file's bytes. cmd.exe reads a batch file in the console's code page (the OEM one: CP949 on Korean
/// Windows), so there the text is written in it: a line with Korean in it runs as written. `chcp 65001` instead would
/// change how every program the setup starts writes to the terminal. Elsewhere UTF-8.
pub fn runner_bytes(text: &str) -> Vec<u8> {
    oem_bytes(text).unwrap_or_else(|| text.as_bytes().to_vec())
}

#[cfg(windows)]
fn oem_bytes(text: &str) -> Option<Vec<u8>> {
    #[link(name = "kernel32")]
    extern "system" {
        fn WideCharToMultiByte(cp: u32, flags: u32, wide: *const u16, wide_len: i32, out: *mut u8, out_len: i32, default: *const u8, used: *mut i32) -> i32;
    }
    /// CP_OEMCP
    const OEM: u32 = 1;
    let wide: Vec<u16> = text.encode_utf16().collect();
    let len = i32::try_from(wide.len()).ok().filter(|n| *n > 0)?;
    // SAFETY: both calls get the buffers' own lengths; the second writes at most `need` bytes into `out`
    unsafe {
        let need = WideCharToMultiByte(OEM, 0, wide.as_ptr(), len, std::ptr::null_mut(), 0, std::ptr::null(), std::ptr::null_mut());
        if need <= 0 {
            return None;
        }
        let mut out = vec![0u8; need as usize];
        let got = WideCharToMultiByte(OEM, 0, wide.as_ptr(), len, out.as_mut_ptr(), need, std::ptr::null(), std::ptr::null_mut());
        (got > 0).then(|| {
            out.truncate(got as usize);
            out
        })
    }
}

#[cfg(not(windows))]
fn oem_bytes(_: &str) -> Option<Vec<u8>> {
    None
}

/// What runs `runner` in the 준비 터미널: cmd.exe on Windows, bash elsewhere.
pub fn runner_argv(runner: &Path) -> Vec<String> {
    let p = runner.to_string_lossy().into_owned();
    if cfg!(windows) {
        let cmd = std::env::var("ComSpec").ok().filter(|c| !c.is_empty()).unwrap_or_else(|| "cmd.exe".into());
        vec![cmd, "/d".into(), "/c".into(), p.replace('/', "\\")]
    } else {
        vec!["bash".into(), p]
    }
}

/// The environment Orca gives its setup, so an `orca.yaml` script written for it finds the same.
pub fn runner_env(root: &str, worktree: &str) -> Vec<(String, String)> {
    let native = |p: &str| if cfg!(windows) { p.replace('/', "\\") } else { p.to_string() };
    let name = Path::new(worktree).file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    vec![("ORCA_ROOT_PATH".into(), native(root)), ("ORCA_WORKTREE_PATH".into(), native(worktree)), ("ORCA_WORKSPACE_NAME".into(), name)]
}

/// Takes run `id` of `worktree` off the record when it's still the current one: its label. None: `forget` came
/// first (the worktree went) or another run replaced it.
fn finish(worktree: &str, id: u64) -> Option<String> {
    let key = crate::util::path_key(worktree);
    with(|m| {
        let p = m.get_mut(&key)?;
        let label = p.setup.take_if(|r| r.id == id)?.label;
        if p.quiet() {
            m.remove(&key);
        }
        Some(label)
    })
}

fn tell(app: &AppHandle, root: &str, worktree: &str, note: &str) {
    if let Err(e) = crate::control::tell(app, root, worktree, &note_key(worktree), note) {
        eprintln!("[maestro] setup note not delivered: {e}");
    }
}

/// The 준비 터미널 couldn't start (run `id` as `begin` recorded it): the agent is told, as of a run that ended.
pub fn start_failed(app: &AppHandle, root: &str, worktree: &str, id: u64, error: &str) {
    if let Some(label) = finish(worktree, id) {
        tell(app, root, worktree, &done_note(&label, &End::NotStarted(error.into()), "", ""));
    }
}

/// Watches a new worktree's 준비 터미널 `term` (run `id` as `begin` recorded it) to its end, or stops it after
/// `SETUP_TIMEOUT`. Then what it showed goes to `log`, and its agent gets the `[maestro]` note, or keeps it for its
/// next start. Nothing is said once `forget` stopped it (the worktree went).
pub fn watch_setup(app: AppHandle, root: String, worktree: String, term: Arc<crate::agent::Agent>, log: PathBuf, id: u64) {
    let key = crate::util::path_key(&worktree);
    let held = with(|m| match m.get_mut(&key).and_then(|p| p.setup.as_mut()).filter(|r| r.id == id) {
        Some(r) => {
            r.term = Some(term.clone());
            true
        }
        None => false,
    });
    // discarded while it started: nobody could stop it later
    if !held {
        term.kill();
        return;
    }
    std::thread::spawn(move || {
        let t = Instant::now();
        let mut timed_out = false;
        // after a kill, a little while for the process to go (then it's left as it is)
        while term.alive() && t.elapsed() < SETUP_TIMEOUT + Duration::from_secs(10) {
            if !timed_out && t.elapsed() >= SETUP_TIMEOUT {
                timed_out = true;
                term.kill();
            }
            std::thread::sleep(Duration::from_millis(500));
        }
        let end = match (timed_out, term.exit_code()) {
            (true, _) => End::TimedOut,
            (false, Some(c)) => End::Code(c as i32),
            (false, None) => End::NoCode,
        };
        // stopped by `forget` (the worktree went): nobody to tell
        let Some(label) = finish(&worktree, id) else { return };
        let text = B64.decode(term.snapshot().data_b64).map(|b| crate::pty::plain_rows(&b)).unwrap_or_default();
        let body = format!("$ {label}\n\n{}\n\n[maestro] {}\n", text.trim_end(), end_text(&end));
        if let Err(e) = log.parent().map_or(Ok(()), std::fs::create_dir_all).and_then(|_| std::fs::write(&log, body)) {
            eprintln!("[maestro] setup log not written: {e}");
        }
        let tail = if end == End::Code(0) { String::new() } else { tail_lines(&text, TAIL_LINES) };
        tell(&app, &root, &worktree, &done_note(&label, &end, &log.to_string_lossy().replace('\\', "/"), &tail));
    });
}

/// How a run ended, for the log's last line.
fn end_text(end: &End) -> String {
    match end {
        End::Code(c) => format!("종료 코드 {c}"),
        End::NoCode => "종료 코드 없이 멈췄어요".into(),
        End::TimedOut => "시간이 다 돼 멈췄어요".into(),
        End::NotStarted(e) => e.clone(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;

    #[test]
    fn patterns_stay_inside_the_project() {
        assert_eq!(segments(".env*").unwrap(), [".env*"]);
        assert_eq!(segments(" config/local.json ").unwrap(), ["config", "local.json"]);
        assert_eq!(segments("config\\local.json").unwrap(), ["config", "local.json"], "either slash");
        assert_eq!(segments("./a//b/").unwrap(), ["a", "b"], "./ and doubled slashes are nothing");
        for bad in ["", "  ", "/etc/passwd", "\\\\server\\share\\x", "C:/x", "C:x", "a:b", "../x", "a/../../b", "..", ".git/config", "a/.GIT/x", "."] {
            assert!(segments(bad).is_err(), "{bad:?} must be refused");
        }
        assert!(segments("../x").unwrap_err().contains(".."));
    }

    #[test]
    fn patterns_are_saved_clean() {
        let list = |v: &[&str]| v.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        assert_eq!(clean_patterns(&list(&[" .env* ", "", ".env*", "config\\local.json", "  "])).unwrap(), [".env*", "config/local.json"]);
        assert!(clean_patterns(&list(&[".env", "/abs"])).unwrap_err().contains("/abs"));
        assert!(clean_patterns(&[]).unwrap().is_empty());
    }

    #[test]
    fn star_matches_within_a_segment() {
        assert!(matches(".env*", ".env", false));
        assert!(matches(".env*", ".env.local", false));
        assert!(!matches(".env*", "env", false));
        assert!(!matches(".env*", "x.env", false));
        assert!(matches("*.json", "a.json", false));
        assert!(!matches("*.json", "a.json.bak", false));
        assert!(matches("a*b*c", "abc", false));
        assert!(matches("a*b*c", "aXbYbc", false), "backtracks to a later b");
        assert!(!matches("a*b*c", "acb", false));
        assert!(matches("*", ".hidden", false));
        assert!(matches("**", "x", false));
        assert!(matches("local.json", "local.json", false));
        assert!(!matches("local.json", "local.jsonx", false));
        assert!(matches(".env*", ".ENV.Local", true), "case folded");
        assert!(!matches(".env*", ".ENV", false));
        assert!(matches("설정*", "설정.json", false), "not only ASCII");
    }

    fn git(dir: &Path, args: &[&str]) {
        let ok = Command::new("git").arg("-C").arg(dir).args(["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false"]).args(args).output().unwrap().status.success();
        assert!(ok, "git {args:?}");
    }

    fn put(dir: &Path, rel: &str, text: &str) {
        let p = dir.join(rel);
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        std::fs::write(p, text).unwrap();
    }

    #[test]
    fn copies_only_what_the_worktree_ignores_and_never_over_a_file() {
        let base = crate::util::unique_temp_dir("maestro-prep");
        let (src, dst) = (base.join("repo"), base.join("wt"));
        std::fs::create_dir_all(&src).unwrap();
        git(&src, &["init", "-q"]);
        put(&src, ".gitignore", ".env\n.env.local\nconfig/local.json\nsecrets/\n");
        put(&src, ".env.example", "tracked");
        git(&src, &["add", "-A"]);
        git(&src, &["commit", "-q", "-m", "init"]);
        let (s, d) = (src.to_string_lossy().to_string(), dst.to_string_lossy().to_string());
        git(&src, &["worktree", "add", "-q", "-b", "w", &d]);
        put(&src, ".env", "SECRET=1"); // ignored
        put(&src, ".env.local", "LOCAL=src"); // ignored, but the worktree has one already
        put(&src, ".env.untracked", "U=1"); // neither tracked nor ignored: a `git add -A` there would commit it
        put(&src, ".env.example", "changed here"); // tracked: the worktree has its own
        put(&src, "config/local.json", "{}");
        put(&src, "secrets/key.txt", "k"); // in an ignored folder the worktree doesn't have yet
        std::fs::create_dir_all(src.join(".envdir")).unwrap(); // a folder: never copied
        put(&src, ".envdir/inner", "x");
        put(&dst, ".env.local", "LOCAL=wt");
        let pats: Vec<String> = [".env*", "config/local.json", "config/*.json", "secrets/*.txt", "missing/x", "../x"].iter().map(|s| s.to_string()).collect();
        let r = copy_local(&s, &d, &pats);
        assert_eq!(r.copied, [".env", "config/local.json", "secrets/key.txt"], "{r:?}");
        assert_eq!(r.failed.len(), 2, "the unsafe pattern and the unignored file: {r:?}");
        assert!(r.failed[0].contains(".."));
        assert!(r.failed[1].starts_with(".env.untracked: ") && r.failed[1].contains(".gitignore"), "{r:?}");
        assert!(!dst.join(".env.untracked").exists());
        assert_eq!(std::fs::read_to_string(dst.join(".env")).unwrap(), "SECRET=1");
        assert_eq!(std::fs::read_to_string(dst.join(".env.local")).unwrap(), "LOCAL=wt", "never overwritten");
        assert_eq!(std::fs::read_to_string(dst.join(".env.example")).unwrap(), "tracked", "tracked: the checkout's own");
        assert!(!dst.join(".envdir").exists());
        assert!(crate::worktree::status(&d).unwrap().is_empty(), "git sees nothing new there");
        // again: everything is there now
        assert_eq!(copy_local(&s, &d, &pats).copied, Vec::<String>::new());
        // a worktree nobody touched still goes the clean way (create_worktree's failed start, a plain discard)
        let main = crate::worktree::current_branch(&s);
        crate::worktree::discard(&s, &d, "w", &main, false, crate::worktree::DiscardChoice::Clean, &[]).unwrap();
        assert!(!dst.exists());
        let _ = std::fs::remove_dir_all(base);
    }

    #[test]
    fn ignored_is_asked_of_paths_not_there() {
        let dir = crate::util::unique_temp_dir("maestro-prep-ignored");
        std::fs::create_dir_all(&dir).unwrap();
        git(&dir, &["init", "-q"]);
        put(&dir, ".gitignore", "secrets/\n:odd\n설정.local\n");
        let paths: Vec<String> = ["secrets/deep/x", ":odd", "설정.local", "plain.txt"].iter().map(|s| s.to_string()).collect();
        assert_eq!(crate::worktree::ignored_among(&dir, &paths).unwrap(), ["secrets/deep/x", ":odd", "설정.local"]);
        assert_eq!(crate::worktree::ignored_among(&dir, &["plain.txt".to_string()]).unwrap(), Vec::<String>::new(), "none: no error");
        let _ = std::fs::remove_dir_all(dir);
    }

    /// A folder link: a symlink on Unix, a junction on Windows (no admin needed).
    fn link_dir(target: &Path, link: &Path) {
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(target, link).unwrap();
        }
        #[cfg(windows)]
        {
            let ok = Command::new("cmd").args(["/C", "mklink", "/J"]).arg(link).arg(target).output().unwrap().status.success();
            assert!(ok, "mklink /J {link:?}");
        }
    }

    #[test]
    fn a_link_out_of_the_project_is_not_followed() {
        let base = crate::util::unique_temp_dir("maestro-prep-link");
        let (src, dst) = (base.join("repo"), base.join("wt"));
        std::fs::create_dir_all(&src).unwrap();
        std::fs::create_dir_all(&dst).unwrap();
        git(&src, &["init", "-q"]);
        put(&base, "outside.txt", "secret");
        link_dir(&base, &src.join("up"));
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(base.join("outside.txt"), src.join(".env")).unwrap();
        }
        let r = copy_local(&src.to_string_lossy(), &dst.to_string_lossy(), &[".env*".to_string(), "up/outside.txt".to_string()]);
        assert!(r.copied.is_empty(), "{r:?}");
        assert!(!dst.join("up").exists());
        let _ = std::fs::remove_dir_all(base);
    }

    #[test]
    fn a_link_in_the_worktree_is_not_written_through() {
        let base = crate::util::unique_temp_dir("maestro-prep-dst-link");
        let (src, dst, out) = (base.join("repo"), base.join("wt"), base.join("elsewhere"));
        for d in [&src, &dst, &out] {
            std::fs::create_dir_all(d).unwrap();
        }
        put(&src, "config/local.json", "secret");
        let from = src.join("config").join("local.json");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&from, std::fs::Permissions::from_mode(0o600)).unwrap();
        }
        // the worktree's commit has `config` as a link out of it
        link_dir(&out, &dst.join("config"));
        let e = copy_new(&dst, &from, &dst.join("config").join("local.json")).unwrap_err();
        assert!(e.to_string().contains("링크"), "{e}");
        assert!(copy_new(&dst, &from, &dst.join("config").join("sub").join("local.json")).is_err(), "nor a folder made below it");
        assert!(std::fs::read_dir(&out).unwrap().next().is_none(), "nothing written out there");
        assert!(copy_new(&dst, &from, &dst.join("real").join("local.json")).unwrap());
        assert_eq!(std::fs::read_to_string(dst.join("real").join("local.json")).unwrap(), "secret");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(dst.join("real").join("local.json")).unwrap().permissions().mode();
            assert_eq!(mode & 0o777, 0o600, "the source's mode");
        }
        let _ = std::fs::remove_dir_all(base);
    }

    #[test]
    fn notes_say_how_it_ended() {
        assert_eq!(done_note("npm install", &End::Code(0), "C:/l.log", "ignored"), "[maestro] 준비 명령이 끝났어요: npm install (종료 코드 0). 로그: C:/l.log");
        let n = done_note("npm install", &End::Code(1), "C:/l.log", "npm ERR! x\n");
        assert!(n.starts_with("[maestro] 준비 명령이 실패했어요: npm install (종료 코드 1). 로그: C:/l.log\n마지막 줄:\nnpm ERR! x\n"), "{n}");
        assert!(done_note("x", &End::TimedOut, "l", "").contains("30분"));
        assert!(!done_note("x", &End::Code(2), "l", " ").contains("마지막 줄"), "no tail, no heading");
        assert!(done_note("x", &End::NotStarted("없음".into()), "l", "").contains("실행하지 못했어요: x (없음)"));
        assert_eq!(tail_lines("a\n\nb\r\nc\n", 2), "b\nc");
        assert_eq!(tail_lines("", 3), "");
        assert_eq!(tail_lines(&"가".repeat(301), 1), format!("{}…", "가".repeat(300)));
        // an install script can't end the paste or type keys into the agent's terminal
        assert_eq!(tail_lines("ok\nbad\x1b[201~\r\x1b[Zrest\t1\n\x07\n", 5), "ok\nbad[201~[Zrest\t1");
    }

    #[test]
    fn the_brief_tells_while_it_runs() {
        let wt = "C:/p/prep-brief/worktrees/a";
        assert_eq!(brief(wt), None);
        let copied = Copied { copied: vec![".env".into()], failed: vec![".env.y: 접근 거부".into()] };
        let id = begin(wt, copied, Some("npm install".into()), None);
        let b = brief("c:\\P\\prep-brief\\worktrees\\a\\").unwrap();
        assert!(b.contains("`npm install`") && b.contains("'준비' 터미널 탭"), "{b}");
        assert!(b.contains("- .env.y: 접근 거부") && !b.contains("- .env\n"), "only what wasn't copied: {b}");
        let home = crate::util::unique_temp_dir("maestro-prep-home");
        let full = crate::agent::system_brief(&home, &crate::agent::AgentMeta::default(), wt);
        assert!(full.ends_with(&b), "the agent's brief carries it");
        assert!(id > 0);
        assert!(forget(wt), "a setup was on record");
        assert_eq!(brief(wt), None);
        assert!(!forget(wt));
        // nothing to say: nothing kept
        begin(wt, Copied { copied: vec![".env".into()], ..Default::default() }, None, None);
        assert_eq!(brief(wt), None);
        // the repository's setup that didn't run is said too
        begin(wt, Copied::default(), None, Some("안 돌렸어요".into()));
        assert!(brief(wt).unwrap().ends_with("\n\n안 돌렸어요"));
        assert!(!forget(wt), "nothing ran");
        assert_eq!(note_key("C:\\P\\a\\"), "setup:c:/p/a", "one key per worktree, whatever the spelling");
    }

    #[test]
    fn worktreeinclude_copies_files_and_folders_git_ignores() {
        let base = crate::util::unique_temp_dir("maestro-prep-include");
        let (src, dst) = (base.join("repo"), base.join("wt"));
        std::fs::create_dir_all(&src).unwrap();
        git(&src, &["init", "-q"]);
        put(&src, ".gitignore", ".env.local\nsecrets/\nbuild/\n");
        put(&src, "README.md", "tracked");
        git(&src, &["add", "-A"]);
        git(&src, &["commit", "-q", "-m", "init"]);
        let (s, d) = (src.to_string_lossy().to_string(), dst.to_string_lossy().to_string());
        git(&src, &["worktree", "add", "-q", "-b", "w", &d]);
        put(&src, ".env.local", "L=1");
        put(&src, "secrets/a.txt", "a");
        put(&src, "secrets/deep/b.txt", "b");
        put(&src, ".worktreeinclude", "# local files\n.env.local\r\n./secrets/\n*.log\n!x\nmissing/file\n../out\n.env.local\n");
        let r = copy_local(&s, &d, &[]);
        assert_eq!(r.copied, [".env.local", "secrets/a.txt", "secrets/deep/b.txt"], "{r:?}");
        assert_eq!(r.failed.len(), 3, "the two patterns and the path out: {r:?}");
        assert!(r.failed[0].contains("*.log") && r.failed[1].contains("!x") && r.failed[2].contains(".."), "{r:?}");
        assert_eq!(std::fs::read_to_string(dst.join("secrets/deep/b.txt")).unwrap(), "b");
        assert!(crate::worktree::status(&d).unwrap().is_empty(), "git sees nothing new there");
        // no file: nothing to add
        std::fs::remove_file(src.join(".worktreeinclude")).unwrap();
        let mut failed = vec![];
        assert!(include_files(&src, &mut failed).is_empty() && failed.is_empty());
        let _ = std::fs::remove_dir_all(base);
    }

    #[test]
    fn orca_yaml_strings_are_read() {
        let block = "# repo\nscripts:\n  # setup runs once\n  setup: |\n    npm ci\n\n    npm run build   # keep\n  archive: echo bye\nissueCommand: x\n";
        assert_eq!(yaml_string(block, &["scripts", "setup"]).unwrap(), "npm ci\n\nnpm run build   # keep");
        assert_eq!(yaml_string(block, &["scripts", "archive"]).unwrap(), "echo bye");
        assert_eq!(yaml_string(block, &["issueCommand"]).unwrap(), "x");
        assert_eq!(yaml_string(block, &["scripts", "missing"]), None);
        assert_eq!(yaml_string(block, &["setup"]), None, "only at the top level");
        // the next top-level key ends `scripts`: its own `setup` isn't scripts'
        assert_eq!(yaml_string("scripts:\n  archive: a\nother:\n  setup: no\n", &["scripts", "setup"]), None);
        assert_eq!(yaml_string("scripts:\r\n    setup: \"npm ci && echo \\\"done\\\"\" # c\r\n", &["scripts", "setup"]).unwrap(), "npm ci && echo \"done\"");
        assert_eq!(yaml_string("scripts:\n  'setup': 'it''s'\n", &["scripts", "setup"]).unwrap(), "it's");
        assert_eq!(yaml_string("scripts:\n  setup: pnpm i # deps\n", &["scripts", "setup"]).unwrap(), "pnpm i");
        assert_eq!(yaml_string("scripts:\n  setup: >-\n    a\n    b\n\n    c\n", &["scripts", "setup"]).unwrap(), "a b\nc");
        assert_eq!(yaml_string("\u{feff}scripts:\n  setup: |-\n     x\n  archive: y\n", &["scripts", "setup"]).unwrap(), "x");
        assert_eq!(yaml_string("scripts:\n  setup: ~\n", &["scripts", "setup"]), None);
        assert_eq!(yaml_string("scripts: {setup: x}\n", &["scripts", "setup"]), None, "flow mappings aren't read");
    }

    #[test]
    fn the_project_command_wins_and_the_repository_script_waits_for_trust() {
        let dir = crate::util::unique_temp_dir("maestro-prep-orca");
        std::fs::create_dir_all(&dir).unwrap();
        let d = dir.to_string_lossy().to_string();
        assert_eq!(choose_setup("", &d, true), (None, None), "neither");
        put(&dir, "orca.yaml", "scripts:\n  setup: |\n    npm ci\n    npm run build\n");
        let (s, why) = choose_setup("  ", &d, true);
        assert_eq!(s, Some(Setup { label: "orca.yaml scripts.setup".into(), script: "npm ci\nnpm run build".into() }));
        assert_eq!(why, None);
        let (s, why) = choose_setup("", &d, false);
        assert!(s.is_none() && why.unwrap().contains("신뢰하기 전"));
        let (s, why) = choose_setup(" pnpm i ", &d, false);
        assert_eq!((s.unwrap().script, why), ("pnpm i".to_string(), None), "the project's own command, as Orca's local one");
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn the_runner_stops_at_the_first_failure() {
        let w = runner_text("#!/bin/bash -eu\necho a", false);
        assert_eq!(w, "#!/usr/bin/env bash\nset -e\nset -eu\necho a\n");
        let win = runner_text("npm ci\r\n# note\n\nrem x\nnpm test", true);
        assert!(win.ends_with("call npm ci\r\nif errorlevel 1 exit /b %errorlevel%\r\ncall npm test\r\nif errorlevel 1 exit /b %errorlevel%\r\n"), "{win}");
        assert!(runner_text("#!/bin/sh\necho a", true).contains("exit /b 1\r\n") && !runner_text("#!/bin/sh\necho a", true).contains("call"));
        assert_eq!(runner_env("C:/r", "C:/r/wt/agent-1")[2], ("ORCA_WORKSPACE_NAME".into(), "agent-1".into()));
        assert_eq!(runner_path(Path::new("/p/setup-logs/agent-1.log")).file_name().unwrap().to_string_lossy(), if cfg!(windows) { "agent-1.setup.cmd" } else { "agent-1.setup.sh" });
        // run for real, as the 준비 터미널 does (without its terminal)
        let dir = crate::util::unique_temp_dir("maestro-prep-runner");
        std::fs::create_dir_all(&dir).unwrap();
        let script = if cfg!(windows) { "echo one\ncmd /c exit 3\necho never" } else { "echo one\n(exit 3)\necho never" };
        let runner = runner_path(&dir.join("a.log"));
        std::fs::write(&runner, runner_bytes(&runner_text(script, cfg!(windows)))).unwrap();
        let argv = runner_argv(&runner);
        let out = Command::new(&argv[0]).args(&argv[1..]).current_dir(&dir).output().unwrap();
        let text = String::from_utf8_lossy(&out.stdout);
        assert_eq!(out.status.code(), Some(3), "{text}");
        assert!(text.contains("one") && !text.contains("never"), "{text}");
        let _ = std::fs::remove_dir_all(dir);
    }


    #[test]
    fn logs_sit_by_worktree_folder() {
        assert_eq!(log_path(Path::new("/h/.maestro/projects/app_1"), "C:/h/.maestro/projects/app_1/worktrees/agent-2"), Path::new("/h/.maestro/projects/app_1/setup-logs/agent-2.log"));
    }
}
