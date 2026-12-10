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
2) Run `maestro canvas --brief true` to see what is already there, `maestro guide draw` once for how to draw each kind of content, \
and `maestro help draw erase show focus step state relation` once for the drawing JSON fields (in, as, relations, step lists, colors) \
and the other commands you may use (not the whole `maestro help`). 3) Pick the kind (structure, flow, comparison, steps, situations, parts) and draw it whole \
in ONE `maestro draw --json '<the drawing JSON>'` (the JSON inline in single quotes; you never write or change files: your only shell command is `maestro`); \
don't read the canvas again after drawing (the answer carries the lint), and `maestro tidy` only if you drew in several parts. 4) Read the `lint` in each answer and fix only its `warn` items, redrawing just those blocks or arrows with the same names. \
You may use draw, erase, show, say, focus, tidy, step, state and relation commands; you cannot ask the user, message other agents or change code. \
Keep the drawing to what the brief asks; reuse and update what is on the canvas instead of drawing it twice. Do not pass `--play` unless the brief explicitly asks to record a walk-through play (static drawings stay out of the playlist). \
Your final answer is a short report for the agent, in the language of the brief: what you drew (names of the areas and main blocks), \
anything you couldn't draw or left out and why, and the lint left (or that it is clean). No preamble, at most 8 lines.";

/// `maestro guide draw`: how to draw each kind of content, and how to draw it cheaply. Read once by the helper (instead of
/// all of `maestro help`) and by an agent before a larger drawing. docs/features/canvas/draw-strategies.md
pub const DRAW_GUIDE: &str = "# 무엇을 그리나: 내용의 종류마다 모양 하나

먼저 보여 줄 것이 어떤 종류인지 하나 고르고, 그 모양대로 한 번에 그려요. 섞이면 영역 하나에 종류 하나씩. JSON 칸(in, as, relations, step 목록, color 값)은 maestro help draw 에 있어요.

| 종류 | 언제 | layout | 모양과 규칙 |
|---|---|---|---|
| 구조 | 모듈, 컴포넌트, 시스템의 경계 | tree (안은 grid) | 영역 = 경계, 블록 = 책임 하나, 화살표 = 블록 사이 약속(label 짧은 동사구). 블록 12개 안 |
| 흐름 | 요청이 지나는 길, 파이프라인, 순서 | flow | 블록 = 한 걸음, 화살표가 순서(앞→뒤만, 되돌아가는 선은 하나까지). 갈림은 label로 |
| 비교 | 방법 둘 이상, 선택지, 전후 | grid, 보기마다 stack 영역 | 보기마다 영역 하나(stack: true), 같은 순서의 같은 항목 블록(장점, 단점, 비용). 추천 보기만 color. 화살표 없음 |
| 차례 | 시간이 지나며 바뀌는 그림, 단계별 설명 | 영역에 steps | 같은 그림을 여러 번 그리지 말고 영역 하나에 steps. 블록·화살표에 step 번호. 넘기는 건 maestro step |
| 상황 | 정상/장애처럼 경우마다 다른 그림 | 영역에 states | 영역 하나에 states, 경우마다 다른 것만 state. 바꾸는 건 maestro state |
| 묶음 | 점검표, 한 문서의 장, 목록 | 영역 stack: true | 블록이 준 순서로 세로 한 줄. 화살표 없음 |
| 결과 | 차트, 화면, 만든 페이지 | (그리지 않음) | maestro show --file 로 보기 블록 |

뼈대 (흐름):
{\"layout\":\"flow\",\"blocks\":[{\"title\":\"화면\"},{\"title\":\"API\"},{\"title\":\"DB\"}],\"arrows\":[{\"from\":\"화면\",\"to\":\"API\",\"label\":\"로그인 요청\"},{\"from\":\"API\",\"to\":\"DB\",\"label\":\"사용자 조회\"}]}
뼈대 (비교):
{\"layout\":\"grid\",\"areas\":[{\"title\":\"A안\",\"stack\":true,\"color\":\"green\"},{\"title\":\"B안\",\"stack\":true}],\"blocks\":[{\"title\":\"A 장점\",\"area\":\"A안\"},{\"title\":\"A 단점\",\"area\":\"A안\"},{\"title\":\"B 장점\",\"area\":\"B안\"},{\"title\":\"B 단점\",\"area\":\"B안\"}]}

# 싸게 그리기
- 읽기는 한 번: maestro canvas --brief true (본문 첫 줄만). 그린 뒤 다시 읽지 않아요: draw의 답에 lint가 와요
- 한 그림은 draw 한 번에 다 (--json 으로, 파일을 쓰지 않고). 사용자에게 한 걸음씩 보여 줄 때만 걸음마다 나눠요
- 좌표, 크기, 빈 body는 주지 않아요. body는 제목으로 모자랄 때만 한두 줄
- 고칠 때는 바뀐 블록·화살표만 같은 이름으로 다시 줘요(같은 이름은 고쳐 써져요). 전체를 다시 그리지 않아요
- lint는 warn만 고쳐요. tidy는 여러 번 나눠 그렸을 때만 마지막에 한 번

# 직접 그릴까, 도우미에게 맡길까 (maestro draw-helper)
- 직접: 블록 8개 안의 작은 그림, 한 걸음씩 보여 주는 설명(--play), 질문과 함께 놓는 그림, 이미 있는 그림 고치기
- 도우미: 여러 파일을 읽어야 나오는 큰 구조, 블록 8개 넘는 그림, 하던 일을 멈추지 않고 그려 둘 그림. brief에 종류(구조/흐름/비교…)와 범위를 적어요";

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
    fn the_guide_names_a_shape_for_each_kind() {
        for kind in ["구조", "흐름", "비교", "차례", "상황", "묶음", "결과", "싸게", "draw-helper"] {
            assert!(DRAW_GUIDE.contains(kind), "{kind}");
        }
        assert!(HELPER_PROMPT.contains("maestro guide draw"));
        // the guide gives shapes, not fields: the helper also reads the help of the commands it may use
        assert!(HELPER_PROMPT.contains("maestro help draw erase show focus step state relation"));
        assert!(crate::control::helper_may("guide/draw"));
        // the skeletons are drawings the app takes
        for line in DRAW_GUIDE.lines().filter(|l| l.starts_with('{')) {
            let v: Value = serde_json::from_str(line).expect(line);
            assert!(v["blocks"].as_array().is_some_and(|b| !b.is_empty()));
        }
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
