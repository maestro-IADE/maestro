//! 그리기 도우미 (`maestro draw-helper --brief …`): a hidden, cheaper Claude that draws on an agent's canvas for it,
//! so the agent keeps working while the picture is made. The agent directs and checks; the helper reads the agent's
//! recent conversation and its canvas, draws under the agent's name (its `maestro` calls carry a helper token that
//! `Approvals` lets through only for the canvas routes, `control::helper_may`), fixes what the lint finds, and
//! reports back as a `[maestro]` note (`control::tell`: at once when the agent can take it, else kept until it can).
//! One helper per agent at a time; read-only otherwise (no edits, no shell but `maestro`). docs/features/canvas/draw-helper.md

use crate::agent::{host_session_env, maestro_env};
use crate::catalog;
use serde_json::Value;
use std::io::Write;
use std::process::{Command, Stdio};
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Manager};

/// The model the helper runs on: drawing from a brief needs no top model.
pub const MODEL: &str = "sonnet";
/// The longest a helper may draw before it is stopped.
const LIMIT: Duration = Duration::from_secs(600);
/// How much of the agent's recent conversation the helper is given.
const CONTEXT_CHARS: usize = 6000;
/// The longest brief taken.
pub const BRIEF_MAX: usize = 2000;

/// What the helper is told it is, before the agent's brief and conversation.
pub const HELPER_PROMPT: &str = "You are a drawing helper inside Maestro. Another coding agent (\"the agent\") asked you to draw on ITS canvas \
while it keeps working. You draw with the `maestro` CLI (run it with the Bash tool); your `maestro` calls act on the agent's canvas, under its name. \
Steps: 1) Read the brief and the agent's recent conversation below; read files in this folder (Read, Grep, Glob) only when the brief needs facts from them. \
2) Run `maestro canvas` to see what is already there, and `maestro help` for the commands. 3) Draw with `maestro draw --json '<the drawing JSON>'` \
(the JSON inline in single quotes; you never write or change files: your only shell command is `maestro`), \
then `maestro tidy` once at the end if you drew in several parts. 4) Read the `lint` in each answer and fix what it finds (redraw with the same names). \
You may use draw, erase, show, say, focus, tidy, step, state and relation commands; you cannot ask the user, message other agents or change code. \
Keep the drawing to what the brief asks; reuse and update what is on the canvas instead of drawing it twice. Do not pass `--play` unless the brief explicitly asks to record a walk-through play (static drawings stay out of the playlist). \
Your final answer is a short report for the agent, in the language of the brief: what you drew (names of the areas and main blocks), \
anything you couldn't draw or left out and why, and the lint left (or that it is clean). No preamble, at most 8 lines.";

/// The agents (path keys) whose helper is drawing now.
static RUNNING: Mutex<Vec<String>> = Mutex::new(Vec::new());

/// The helper's first message: the brief, then the agent's recent conversation.
pub fn helper_input(brief: &str, conversation: &str) -> String {
    let conversation = if conversation.trim().is_empty() { "(아직 대화가 없어요)" } else { conversation.trim() };
    format!("## Brief from the agent\n{}\n\n## The agent's recent conversation (latest last)\n{}", brief.trim(), conversation)
}

/// The note the agent gets when its helper is done.
pub fn done_note(report: Result<String, String>) -> String {
    match report {
        Ok(r) if !r.trim().is_empty() => format!("[maestro] 그리기 도우미가 끝났어요. 캔버스를 maestro canvas로 확인하고, 고칠 것은 직접 고치거나 다시 맡기세요.\n{}", r.trim()),
        Ok(_) => "[maestro] 그리기 도우미가 끝났지만 보고가 비어 있어요. maestro canvas로 그린 것을 확인하세요.".into(),
        Err(e) => format!("[maestro] 그리기 도우미가 그리지 못했어요: {e}"),
    }
}

/// The brief as given, checked: not empty, not too long.
pub fn check_brief(brief: &str) -> Result<String, String> {
    let b = brief.trim();
    if b.is_empty() {
        return Err("--brief 로 무엇을 그릴지 주세요 (`maestro draw-helper --brief \"…\"`)".into());
    }
    if b.chars().count() > BRIEF_MAX {
        return Err(format!("--brief 는 {BRIEF_MAX}자 안으로 주세요 (자세한 것은 도우미가 대화와 파일에서 읽어요)"));
    }
    Ok(b.to_string())
}

/// Starts the helper for the agent in `agent_path` (of the project `root`): answered at once, its report comes as a
/// note later. Refused while that agent's helper is still drawing.
pub fn start(app: &AppHandle, root: &str, agent_path: &str, brief: &str) -> Result<(), String> {
    let brief = check_brief(brief)?;
    let key = crate::util::path_key(agent_path);
    {
        let mut running = RUNNING.lock().unwrap_or_else(|e| e.into_inner());
        if running.contains(&key) {
            return Err("그리기 도우미가 아직 그리고 있어요. 끝나면 [maestro] 메모로 알려요".into());
        }
        running.push(key.clone());
    }
    let (app, root, path) = (app.clone(), root.to_string(), agent_path.to_string());
    std::thread::spawn(move || {
        let report = run(&app, &root, &path, &brief);
        RUNNING.lock().unwrap_or_else(|e| e.into_inner()).retain(|k| k != &key);
        let _ = crate::control::tell(&app, &root, &path, "draw-helper", &done_note(report));
    });
    Ok(())
}

/// One helper run, to its report.
fn run(app: &AppHandle, root: &str, path: &str, brief: &str) -> Result<String, String> {
    let home = crate::home(app)?;
    let conversation = crate::events::recent_turn_text(&crate::control::history_of(app, root, path).unwrap_or_default(), CONTEXT_CHARS);
    let def = catalog::get("claude-code").ok_or("Claude Code를 찾지 못했어요")?;
    let mut a = crate::cli::command(def)?;
    a.extend(
        [
            "-p", "--model", MODEL, "--output-format", "json", "--no-session-persistence", "--setting-sources", "local", "--strict-mcp-config", "--disable-slash-commands",
            "--append-system-prompt", HELPER_PROMPT,
            "--allowedTools", "Read", "Grep", "Glob", "Bash(maestro:*)",
            "--disallowedTools", "Edit", "Write", "NotebookEdit", "WebFetch", "WebSearch", "Task",
        ]
        .map(String::from),
    );
    let mut cmd = Command::new(&a[0]);
    cmd.args(&a[1..]).current_dir(crate::util::folder_of(path)).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null());
    for k in host_session_env(std::env::vars().map(|(k, _)| k)) {
        cmd.env_remove(k);
    }
    let approvals = app.state::<crate::approval::Approvals>();
    for (k, v) in maestro_env(&home, path, &approvals) {
        cmd.env(k, v);
    }
    // the helper's own token: the canvas routes only
    cmd.env("MAESTRO_TOKEN", approvals.helper_token(path));
    let mut child = crate::cli::quiet(&mut cmd).spawn().map_err(|e| format!("도우미를 띄우지 못했어요: {e}"))?;
    child.stdin.take().unwrap().write_all(helper_input(brief, &conversation).as_bytes()).map_err(|e| e.to_string())?;
    let mut out = child.stdout.take().unwrap();
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let mut s = String::new();
        let _ = std::io::Read::read_to_string(&mut out, &mut s);
        let _ = tx.send(s);
    });
    let answer = rx.recv_timeout(LIMIT);
    let _ = child.kill();
    let _ = child.wait();
    let text = answer.map_err(|_| format!("{}분 안에 끝나지 않아 멈췄어요 (그린 것은 남아 있어요)", LIMIT.as_secs() / 60))?;
    report_in(&text)
}

/// The report in the helper's `--output-format json` answer.
pub fn report_in(stdout: &str) -> Result<String, String> {
    let v: Value = serde_json::from_str(stdout.trim()).map_err(|_| "도우미의 답을 읽지 못했어요".to_string())?;
    match v["result"].as_str() {
        Some(s) if v["is_error"] != true => Ok(s.trim().to_string()),
        Some(s) => Err(s.trim().chars().take(300).collect()),
        None => Err("도우미의 답이 비어 있어요".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_brief_is_checked_and_put_before_the_conversation() {
        assert!(check_brief("  ").is_err());
        assert!(check_brief(&"가".repeat(BRIEF_MAX + 1)).is_err());
        assert_eq!(check_brief(" 로그인 흐름을 그려 줘 ").unwrap(), "로그인 흐름을 그려 줘");
        let input = helper_input("로그인 흐름", "user: 로그인 고쳐\nassistant: auth.ts를 고쳤어요");
        assert!(input.find("로그인 흐름").unwrap() < input.find("auth.ts").unwrap());
        assert!(helper_input("x", " ").contains("아직 대화가 없어요"));
    }

    #[test]
    fn the_report_comes_back_as_a_note() {
        assert_eq!(report_in("{\"type\":\"result\",\"is_error\":false,\"result\":\" 그렸어요 \"}").unwrap(), "그렸어요");
        assert!(report_in("{\"is_error\":true,\"result\":\"limit\"}").unwrap_err().contains("limit"));
        assert!(report_in("not json").is_err());
        assert!(done_note(Ok("영역 '로그인' 그림".into())).starts_with("[maestro] 그리기 도우미가 끝났어요"));
        assert!(done_note(Err("멈췄어요".into())).contains("그리지 못했어요: 멈췄어요"));
    }

    #[test]
    fn the_helper_may_only_draw() {
        assert!(HELPER_PROMPT.contains("cannot ask the user"));
        assert!(HELPER_PROMPT.contains("you never write or change files"));
        assert!(HELPER_PROMPT.contains("Do not pass `--play`"));
        // what it may call: the canvas, nothing that asks, reaches another agent or starts another helper
        for r in ["canvas", "draw", "erase", "tidy", "relation/list"] {
            assert!(crate::control::helper_may(r), "{r}");
        }
        for r in ["ask", "send", "stop", "worktree/create", "merge-request", "draw-helper", "relation/remove", "read"] {
            assert!(!crate::control::helper_may(r), "{r}");
        }
    }
}
