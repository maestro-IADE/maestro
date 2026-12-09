//! 작업 (docs/features/ui/tasks-board.md): a project's GitHub issues and pull requests through the user's own `gh`,
//! listed on the 작업 board and started as agents. It writes to GitHub only when the user submits the 새 이슈 window
//! (`create`). The project's repo comes from PR mode's readiness check (github.rs), so the same remote, host and login
//! rules hold.

use crate::exec;
use crate::github::{self, GhErr, PrReadiness, Tools};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::path::Path;
use std::sync::Mutex;

/// How many rows one list asks for (GitHub's newest-updated first).
const LIMIT: &str = "100";
const ISSUE_FIELDS: &str = "number,title,url,state,author,labels,assignees,updatedAt";
const PR_FIELDS: &str = "number,title,url,state,author,labels,assignees,updatedAt,isDraft,headRefName,headRefOid,statusCheckRollup";
/// The PRs an issue list also reads, to tell what came of a started issue (its `issue-N` branch's PR and CI).
const LINK_FIELDS: &str = "number,url,state,isDraft,headRefName,headRefOid,statusCheckRollup";

/// One row of the board.
#[derive(Serialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TaskRow {
    pub number: u64,
    pub title: String,
    pub url: String,
    /// "OPEN" | "CLOSED" | "MERGED"
    pub state: String,
    pub author: String,
    pub labels: Vec<Label>,
    pub assignees: Vec<String>,
    /// ISO 8601, as GitHub gives it
    pub updated_at: String,
    pub is_draft: bool,
    /// a PR's branch ("" for an issue)
    pub head_ref_name: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(default)]
pub struct Label {
    pub name: String,
    /// hex without '#'
    pub color: String,
}

/// A PR as the board shows what came of a task: its state and its CI.
#[derive(Serialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TaskPr {
    pub number: u64,
    pub url: String,
    /// "OPEN" | "CLOSED" | "MERGED"
    pub state: String,
    pub is_draft: bool,
    pub head_ref_name: String,
    /// "none" | "pending" | "success" | "failure"
    pub ci: String,
    /// the failed checks' names
    pub failed: Vec<String>,
}

/// A project's rows, with the repo they came from ("owner/repo"), and its recent PRs (an issue list's: what its
/// started issues came to; a PR list's: the rows themselves). The PRs are left empty when they couldn't be read.
#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct TaskList {
    pub slug: String,
    pub rows: Vec<TaskRow>,
    pub prs: Vec<TaskPr>,
}

/// What 시작 needs of one issue or PR.
#[derive(Serialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TaskDetail {
    pub number: u64,
    pub title: String,
    pub body: String,
    pub url: String,
    /// a PR's branch, fetched from the remote so a worktree can check it out ("" for an issue)
    pub head_ref_name: String,
    /// a PR from a fork: its branch isn't on this repo's remote
    pub cross: bool,
}

/// What the board's side view reads of a row (the rest it has from the list): its body and its comments.
#[derive(Serialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TaskView {
    pub number: u64,
    pub body: String,
    /// ISO 8601
    pub created_at: String,
    pub comments: Vec<TaskComment>,
}

#[derive(Serialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TaskComment {
    pub author: String,
    pub body: String,
    /// ISO 8601
    pub created_at: String,
}

/// What the board asks for.
#[derive(Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct TaskQuery {
    /// "issue" | "pr"
    pub kind: String,
    /// "open" | "closed" | "all"
    pub state: String,
    /// GitHub's search syntax, passed as is
    pub search: String,
    /// by whom ("@me" is the logged-in user); empty: anyone
    #[serde(default)]
    pub author: String,
    /// assigned to whom ("@me"); empty: anyone
    #[serde(default)]
    pub assignee: String,
    /// with every one of these labels
    #[serde(default)]
    pub labels: Vec<String>,
}

/// What the 새 이슈 window submits.
#[derive(Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct NewIssue {
    pub title: String,
    /// markdown; may be empty
    pub body: String,
    pub labels: Vec<String>,
    /// "@me" or a login; empty: nobody
    pub assignee: String,
}

/// A repo's label, for the board's 라벨 filter.
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct TaskLabel {
    pub name: String,
    pub color: String,
}

fn is_pr(kind: &str) -> bool {
    kind == "pr"
}

/// The argv of `gh issue list` / `gh pr list` for `q` on `slug`.
pub fn list_args(slug: &str, q: &TaskQuery) -> Vec<String> {
    let pr = is_pr(&q.kind);
    let state = match q.state.as_str() {
        "closed" | "all" => q.state.as_str(),
        // "merged" is a PR's own; everything else is open
        "merged" if pr => "merged",
        _ => "open",
    };
    let mut a: Vec<String> = [if pr { "pr" } else { "issue" }, "list", "-R", slug, "--state", state, "--limit", LIMIT, "--json", if pr { PR_FIELDS } else { ISSUE_FIELDS }].iter().map(|s| s.to_string()).collect();
    for (flag, v) in [("--author", &q.author), ("--assignee", &q.assignee)] {
        if !v.trim().is_empty() {
            a.extend([flag.into(), v.trim().into()]);
        }
    }
    for l in q.labels.iter().map(|l| l.trim()).filter(|l| !l.is_empty()) {
        a.extend(["--label".into(), l.into()]);
    }
    let search = q.search.trim();
    if !search.is_empty() {
        a.extend(["--search".into(), search.into()]);
    }
    a
}

/// `{login}` or `{name}` from gh's user objects.
fn login(v: &Value) -> String {
    v.get("login").or_else(|| v.get("name")).and_then(Value::as_str).unwrap_or_default().to_string()
}

/// gh's list JSON as rows (missing fields left empty).
pub fn parse_rows(stdout: &str) -> Result<Vec<TaskRow>, String> {
    let items: Vec<Value> = serde_json::from_str(stdout.trim()).map_err(|_| "gh의 답을 읽지 못했어요".to_string())?;
    let s = |v: &Value, k: &str| v.get(k).and_then(Value::as_str).unwrap_or_default().to_string();
    Ok(items
        .iter()
        .map(|v| TaskRow {
            number: v.get("number").and_then(Value::as_u64).unwrap_or_default(),
            title: s(v, "title"),
            url: s(v, "url"),
            state: s(v, "state"),
            author: v.get("author").map(login).unwrap_or_default(),
            labels: v.get("labels").and_then(|l| serde_json::from_value(l.clone()).ok()).unwrap_or_default(),
            assignees: v.get("assignees").and_then(Value::as_array).map(|a| a.iter().map(login).filter(|l| !l.is_empty()).collect()).unwrap_or_default(),
            updated_at: s(v, "updatedAt"),
            is_draft: v.get("isDraft").and_then(Value::as_bool).unwrap_or(false),
            head_ref_name: s(v, "headRefName"),
        })
        .collect())
}

/// gh's PR list JSON (with `statusCheckRollup`) as TaskPrs.
pub fn parse_prs(stdout: &str) -> Vec<TaskPr> {
    let items: Vec<Value> = serde_json::from_str(stdout.trim()).unwrap_or_default();
    items
        .iter()
        .map(|v| {
            let live = github::live_from_view(v);
            TaskPr {
                number: live.number,
                url: live.url,
                state: live.state,
                is_draft: live.is_draft,
                head_ref_name: live.head_ref_name,
                failed: live.checks.failed_jobs.iter().map(|j| j.name.clone()).collect(),
                ci: live.checks.state,
            }
        })
        .collect()
}

/// `gh … view --json` as a TaskDetail.
pub fn parse_detail(stdout: &str) -> Result<TaskDetail, String> {
    let v: Value = serde_json::from_str(stdout.trim()).map_err(|_| "gh의 답을 읽지 못했어요".to_string())?;
    let s = |k: &str| v.get(k).and_then(Value::as_str).unwrap_or_default().to_string();
    Ok(TaskDetail {
        number: v.get("number").and_then(Value::as_u64).unwrap_or_default(),
        title: s("title"),
        body: s("body"),
        url: s("url"),
        head_ref_name: s("headRefName"),
        cross: v.get("isCrossRepository").and_then(Value::as_bool).unwrap_or(false),
    })
}

/// `gh … view --json number,body,createdAt,comments` as a TaskView.
pub fn parse_view(stdout: &str) -> Result<TaskView, String> {
    let v: Value = serde_json::from_str(stdout.trim()).map_err(|_| "gh의 답을 읽지 못했어요".to_string())?;
    let s = |v: &Value, k: &str| v.get(k).and_then(Value::as_str).unwrap_or_default().to_string();
    Ok(TaskView {
        number: v.get("number").and_then(Value::as_u64).unwrap_or_default(),
        body: s(&v, "body"),
        created_at: s(&v, "createdAt"),
        comments: v
            .get("comments")
            .and_then(Value::as_array)
            .map(|a| a.iter().map(|c| TaskComment { author: c.get("author").map(login).unwrap_or_default(), body: s(c, "body"), created_at: s(c, "createdAt") }).collect())
            .unwrap_or_default(),
    })
}

/// A failed gh call in Korean.
pub(crate) fn gh_message(kind: GhErr, tail: &str) -> String {
    match kind {
        GhErr::SpawnFailed => "gh(GitHub CLI)를 실행하지 못했어요".into(),
        GhErr::Auth => "gh 로그인이 필요해요. 터미널에서 gh auth login 해 주세요".into(),
        GhErr::RateLimited => "GitHub 요청 한도에 걸렸어요. 잠시 뒤 다시 읽어 주세요".into(),
        GhErr::NotFound => "GitHub에서 찾지 못했어요".into(),
        _ => format!("GitHub에서 읽지 못했어요\n{tail}"),
    }
}

/// A project's repo, kept this long (ms) once found.
const READY_TTL: u64 = 5 * 60 * 1000;
static READY: Mutex<Option<HashMap<String, (u64, PrReadiness)>>> = Mutex::new(None);

/// The project's repo for gh, or why there is none (no GitHub remote, gh missing, logged out). PR mode's check up to
/// gh's login only: reading needs neither push rights nor the base branch on the remote. Kept 5 minutes once found.
fn ready(tools: &Tools, root: &str, base: &str) -> Result<PrReadiness, String> {
    let key = crate::util::path_key(root);
    let now = crate::merge::now_ms();
    if let Some((at, r)) = READY.lock().unwrap_or_else(|e| e.into_inner()).get_or_insert_with(HashMap::new).get(&key) {
        if now.saturating_sub(*at) < READY_TTL {
            return Ok(r.clone());
        }
    }
    let r = github::check(tools, root, base, false);
    if !r.ok {
        return Err(r.message);
    }
    READY.lock().unwrap_or_else(|e| e.into_inner()).get_or_insert_with(HashMap::new).insert(key, (now, r.clone()));
    Ok(r)
}

/// The board's rows for one project.
pub fn list(tools: &Tools, root: &str, base: &str, q: &TaskQuery) -> Result<TaskList, String> {
    let r = ready(tools, root, base)?;
    let args = list_args(&r.slug, q);
    let argv: Vec<&str> = args.iter().map(String::as_str).collect();
    let out = tools.gh_read(&argv, tools.t.gh_read);
    if !out.ok() {
        return Err(gh_message(github::classify(&out), &out.tail()));
    }
    let rows = parse_rows(out.text())?;
    let prs = if is_pr(&q.kind) {
        parse_prs(out.text())
    } else {
        // the newest PRs of any state: a started issue's PR is among them while it matters
        let p = tools.gh_read(&["pr", "list", "-R", &r.slug, "--state", "all", "--limit", LIMIT, "--json", LINK_FIELDS], tools.t.gh_read);
        if p.ok() {
            parse_prs(p.text())
        } else {
            vec![]
        }
    };
    Ok(TaskList { slug: r.slug.clone(), rows, prs })
}

/// One issue or PR with its body. A PR's branch (not a fork's) is fetched first, so the new worktree can check it out.
/// gh's `label list --json name,color` as TaskLabels, by name.
pub fn parse_labels(stdout: &str) -> Vec<TaskLabel> {
    let items: Vec<Value> = serde_json::from_str(stdout.trim()).unwrap_or_default();
    let mut out: Vec<TaskLabel> = items
        .iter()
        .filter_map(|v| {
            let name = v.get("name")?.as_str()?.to_string();
            Some(TaskLabel { name, color: v.get("color").and_then(Value::as_str).unwrap_or_default().to_string() })
        })
        .collect();
    out.sort_by_key(|l| l.name.to_lowercase());
    out
}

/// The project's repo's labels (the 라벨 filter's choices, so they don't shrink to what the filtered rows carry).
pub fn labels(tools: &Tools, root: &str, base: &str) -> Result<Vec<TaskLabel>, String> {
    let r = ready(tools, root, base)?;
    let out = tools.gh_read(&["label", "list", "-R", &r.slug, "--limit", "200", "--json", "name,color"], tools.t.gh_read);
    if !out.ok() {
        return Err(gh_message(github::classify(&out), &out.tail()));
    }
    Ok(parse_labels(out.text()))
}

/// `gh issue create`'s arguments; the body goes through a file (any length, any characters).
pub fn create_args(slug: &str, n: &NewIssue, body_file: &str) -> Vec<String> {
    let mut a: Vec<String> = ["issue", "create", "-R", slug, "--title", n.title.trim(), "--body-file", body_file].iter().map(|s| s.to_string()).collect();
    for l in n.labels.iter().filter(|l| !l.trim().is_empty()) {
        a.extend(["--label".to_string(), l.clone()]);
    }
    if !n.assignee.trim().is_empty() {
        a.extend(["--assignee".to_string(), n.assignee.trim().to_string()]);
    }
    a
}

/// The new issue's number, from the URL `gh issue create` prints last.
pub fn created_number(stdout: &str) -> Option<u64> {
    stdout.lines().rev().find_map(|l| {
        let i = l.rfind("/issues/")?;
        l[i + "/issues/".len()..].trim().parse().ok()
    })
}

/// 새 이슈: makes the issue on the project's repo and returns it as a board row (read back; if that fails, what is known).
pub fn create(tools: &Tools, root: &str, base: &str, n: &NewIssue, id: u64) -> Result<TaskList, String> {
    if n.title.trim().is_empty() {
        return Err("제목을 써 주세요".into());
    }
    let r = ready(tools, root, base)?;
    let dir = crate::util::unique_temp_dir(&format!("maestro-issue-{id}"));
    let file = dir.join("body.md");
    std::fs::create_dir_all(&dir).and_then(|_| std::fs::write(&file, &n.body)).map_err(|e| format!("본문을 쓰지 못했어요: {e}"))?;
    let args = create_args(&r.slug, n, &file.to_string_lossy());
    let out = tools.gh_write(&args.iter().map(String::as_str).collect::<Vec<_>>(), tools.t.create);
    let _ = std::fs::remove_dir_all(&dir);
    if !out.ok() {
        return Err(match github::classify(&out) {
            k @ (GhErr::SpawnFailed | GhErr::Auth | GhErr::RateLimited) => gh_message(k, ""),
            _ => format!("이슈를 만들지 못했어요\n{}", out.tail()),
        });
    }
    let number = created_number(out.text()).ok_or_else(|| "이슈는 만들었지만 번호를 읽지 못했어요. ↻로 다시 읽어 주세요".to_string())?;
    let num = number.to_string();
    let v = tools.gh_read(&["issue", "view", &num, "-R", &r.slug, "--json", ISSUE_FIELDS], tools.t.gh_read);
    let row = if v.ok() { parse_rows(&format!("[{}]", v.text().trim())).ok().and_then(|mut rs| rs.pop()) } else { None };
    let row = row.unwrap_or_else(|| TaskRow { number, title: n.title.trim().to_string(), state: "OPEN".into(), ..Default::default() });
    Ok(TaskList { slug: r.slug.clone(), rows: vec![row], prs: vec![] })
}

/// One issue or PR to read on the board: its body and comments. Only reads (no fetch, unlike `detail`).
pub fn view(tools: &Tools, root: &str, base: &str, kind: &str, number: u64) -> Result<TaskView, String> {
    let r = ready(tools, root, base)?;
    let n = number.to_string();
    let out = tools.gh_read(&[if is_pr(kind) { "pr" } else { "issue" }, "view", &n, "-R", &r.slug, "--json", "number,body,createdAt,comments"], tools.t.gh_read);
    if !out.ok() {
        return Err(gh_message(github::classify(&out), &out.tail()));
    }
    parse_view(out.text())
}

pub fn detail(tools: &Tools, root: &str, base: &str, kind: &str, number: u64) -> Result<TaskDetail, String> {
    let r = ready(tools, root, base)?;
    let n = number.to_string();
    let pr = is_pr(kind);
    let fields = if pr { "number,title,body,url,headRefName,isCrossRepository" } else { "number,title,body,url" };
    let out = tools.gh_read(&[if pr { "pr" } else { "issue" }, "view", &n, "-R", &r.slug, "--json", fields], tools.t.gh_read);
    if !out.ok() {
        return Err(gh_message(github::classify(&out), &out.tail()));
    }
    let d = parse_detail(out.text())?;
    if pr && !d.cross && !d.head_ref_name.is_empty() {
        let remote = r.remote.clone().unwrap_or_else(|| "origin".into());
        let spec = format!("+refs/heads/{0}:refs/remotes/{remote}/{0}", d.head_ref_name);
        let f = exec::run(tools.git(Path::new(root), &["fetch", "--no-tags", &remote, &spec], tools.t.fetch).network());
        if !f.ok() {
            return Err(format!("PR 브랜치를 받아 오지 못했어요\n{}", f.tail()));
        }
    }
    Ok(d)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn q(kind: &str, state: &str, mine: bool, search: &str) -> TaskQuery {
        TaskQuery { kind: kind.into(), state: state.into(), search: search.into(), author: String::new(), assignee: if mine { "@me".into() } else { String::new() }, labels: vec![] }
    }

    #[test]
    fn create_args_and_the_new_number() {
        let n = NewIssue { title: " Fix it ".into(), body: "b".into(), labels: vec!["bug".into(), " ".into()], assignee: "@me".into() };
        assert_eq!(create_args("o/r", &n, "f.md"), ["issue", "create", "-R", "o/r", "--title", "Fix it", "--body-file", "f.md", "--label", "bug", "--assignee", "@me"]);
        let bare = NewIssue { title: "t".into(), ..Default::default() };
        assert_eq!(create_args("o/r", &bare, "f.md").len(), 8, "no labels, nobody assigned");
        assert_eq!(created_number("Creating issue in o/r\n\nhttps://github.com/o/r/issues/91\n"), Some(91));
        assert_eq!(created_number("https://ghe.example.com/o/r/issues/7"), Some(7));
        assert_eq!(created_number("nothing"), None);
    }

    #[test]
    fn list_args_take_author_assignee_and_labels() {
        let mut x = q("issue", "open", false, "");
        x.author = " ann ".into();
        x.labels = vec!["bug".into(), " ".into(), "area: ui".into()];
        let a = list_args("o/r", &x);
        assert!(a.windows(2).any(|w| w == ["--author", "ann"]));
        assert!(a.windows(2).any(|w| w == ["--label", "bug"]) && a.windows(2).any(|w| w == ["--label", "area: ui"]));
        assert_eq!(a.iter().filter(|s| *s == "--label").count(), 2);
        assert!(!a.contains(&"--assignee".to_string()));
        // the old prefs (no author/assignee/labels) still read
        let old: TaskQuery = serde_json::from_str(r#"{"kind":"issue","state":"open","search":""}"#).unwrap();
        assert!(old.labels.is_empty() && old.author.is_empty());
    }

    #[test]
    fn view_with_comments() {
        let v = parse_view(r###"{"number":78,"body":"## Now\nx","createdAt":"2026-12-08T01:00:00Z","comments":[{"author":{"login":"ann"},"body":"ok","createdAt":"2026-12-08T02:00:00Z"},{"author":null,"body":"ghost","createdAt":""}]}"###).unwrap();
        assert_eq!((v.number, v.body.as_str(), v.created_at.as_str()), (78, "## Now\nx", "2026-12-08T01:00:00Z"));
        assert_eq!(v.comments.len(), 2);
        assert_eq!((v.comments[0].author.as_str(), v.comments[0].body.as_str()), ("ann", "ok"));
        assert_eq!(v.comments[1].author, "");
        assert!(parse_view(r#"{"number":1}"#).unwrap().comments.is_empty());
        assert!(parse_view("x").is_err());
    }

    #[test]
    fn labels_by_name() {
        let l = parse_labels(r#"[{"name":"enhancement","color":"a2eeef"},{"name":"Bug","color":"d73a4a"},{"name":"agents"}]"#);
        assert_eq!(l.iter().map(|l| l.name.as_str()).collect::<Vec<_>>(), ["agents", "Bug", "enhancement"]);
        assert_eq!(l[0].color, "");
        assert!(parse_labels("nope").is_empty());
    }

    #[test]
    fn list_args_follow_the_query() {
        let a = list_args("o/r", &q("issue", "", false, ""));
        assert_eq!(a[..6], ["issue", "list", "-R", "o/r", "--state", "open"]);
        assert!(a.contains(&ISSUE_FIELDS.to_string()));
        assert!(!a.contains(&"--assignee".to_string()) && !a.contains(&"--search".to_string()));

        let a = list_args("h/o/r", &q("pr", "all", true, "  label:bug  "));
        assert_eq!(a[..6], ["pr", "list", "-R", "h/o/r", "--state", "all"]);
        assert!(a.contains(&PR_FIELDS.to_string()));
        assert!(a.windows(2).any(|w| w == ["--assignee", "@me"]));
        assert!(a.windows(2).any(|w| w == ["--search", "label:bug"]));

        // merged only for PRs; anything unknown is open
        assert_eq!(list_args("o/r", &q("pr", "merged", false, ""))[5], "merged");
        assert_eq!(list_args("o/r", &q("issue", "merged", false, ""))[5], "open");
        assert_eq!(list_args("o/r", &q("issue", "x; rm", false, ""))[5], "open");
    }

    #[test]
    fn rows_from_gh_json() {
        let json = r#"[{"number":78,"title":"Tasks","url":"https://github.com/o/r/issues/78","state":"OPEN",
            "author":{"login":"ann","name":"Ann"},"labels":[{"id":"x","name":"kind: feat","color":"a2eeef","description":""}],
            "assignees":[{"login":"bo"},{"login":""}],"updatedAt":"2026-12-08T01:02:03Z"},
            {"number":80,"title":"Mac","url":"u","state":"OPEN","author":{"login":"cy"},"labels":[],"assignees":[],
            "updatedAt":"2026-12-07T00:00:00Z","isDraft":true,"headRefName":"feat/mac"}]"#;
        let rows = parse_rows(json).unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].number, 78);
        assert_eq!(rows[0].author, "ann");
        assert_eq!(rows[0].labels, vec![Label { name: "kind: feat".into(), color: "a2eeef".into() }]);
        assert_eq!(rows[0].assignees, vec!["bo".to_string()]);
        assert_eq!(rows[0].head_ref_name, "");
        assert!(rows[1].is_draft);
        assert_eq!(rows[1].head_ref_name, "feat/mac");
        assert!(parse_rows("[]").unwrap().is_empty());
        assert!(parse_rows("not json").is_err());
    }

    #[test]
    fn prs_with_their_ci() {
        let json = r#"[{"number":83,"url":"u83","state":"OPEN","isDraft":false,"headRefName":"issue-79","headRefOid":"abc",
            "statusCheckRollup":[{"__typename":"CheckRun","name":"test (macos)","status":"COMPLETED","conclusion":"FAILURE"},
            {"__typename":"CheckRun","name":"lint","status":"COMPLETED","conclusion":"SUCCESS"}]},
            {"number":84,"url":"u84","state":"OPEN","isDraft":true,"headRefName":"issue-80","headRefOid":"def",
            "statusCheckRollup":[{"__typename":"CheckRun","name":"test","status":"IN_PROGRESS","conclusion":""}]},
            {"number":85,"url":"u85","state":"MERGED","isDraft":false,"headRefName":"issue-81","headRefOid":"x","statusCheckRollup":[]}]"#;
        let prs = parse_prs(json);
        assert_eq!(prs.len(), 3);
        assert_eq!((prs[0].head_ref_name.as_str(), prs[0].ci.as_str()), ("issue-79", "failure"));
        assert_eq!(prs[0].failed, vec!["test (macos)".to_string()]);
        assert_eq!(prs[1].ci, "pending");
        assert!(prs[1].is_draft);
        assert_eq!((prs[2].state.as_str(), prs[2].ci.as_str()), ("MERGED", "none"));
        assert!(parse_prs("oops").is_empty());
    }

    #[test]
    fn detail_from_gh_json() {
        let d = parse_detail(r#"{"number":80,"title":"t","body":"b\nc","url":"u","headRefName":"feat/x","isCrossRepository":true}"#).unwrap();
        assert_eq!(d, TaskDetail { number: 80, title: "t".into(), body: "b\nc".into(), url: "u".into(), head_ref_name: "feat/x".into(), cross: true });
        let i = parse_detail(r#"{"number":1,"title":"t","body":"","url":"u"}"#).unwrap();
        assert!(!i.cross && i.head_ref_name.is_empty());
    }
}
