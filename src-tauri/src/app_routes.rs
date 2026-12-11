//! `maestro` commands about the app, not a project (docs/features/ui/util-chat.md): they need no worktree behind
//! the caller, so the 유틸 채팅's assistant, which runs in a Maestro-owned folder outside every project
//! (`assistant_dir`), can use them, and so can any agent.

use crate::app_settings;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Emitter, Manager};

/// The assistant's folder: no project, no worktree, no git. Its brief is the CLAUDE.md / AGENTS.md written there.
pub fn assistant_dir(home: &Path) -> PathBuf {
    home.join(".maestro").join("assistant")
}

pub fn is_assistant(app: &AppHandle, caller: &str) -> bool {
    crate::home(app).is_ok_and(|h| crate::util::path_key(&assistant_dir(&h).to_string_lossy()) == crate::util::path_key(caller))
}

/// The rows `maestro --help` adds for these commands (`maestro settings --help` lists every key).
pub fn help_rows() -> Vec<Value> {
    let mut rows = vec![
        json!({ "command": "settings get", "usage": "[키]  사용자 설정의 지금 값 (키가 없으면 전부)" }),
        json!({ "command": "settings set", "usage": "<키> <값> | <키> --value \"값\"  사용자 설정을 바꿔요. 앱에 바로 보여요. 띄어쓰기가 있는 값은 --value. 키와 값은 아래 줄들" }),
    ];
    rows.extend(app_settings::all().map(|s| json!({ "command": format!("settings {}", s.key), "usage": app_settings::usage(s) })));
    rows.push(json!({ "command": "project list", "usage": "등록된 프로젝트 (이름, 폴더)" }));
    rows.push(json!({ "command": "project open", "usage": "<이름|폴더>  그 프로젝트를 화면에 열어요" }));
    rows.push(json!({ "command": "agent list", "usage": "[--project 이름]  프로젝트들의 에이전트 (이름, 브랜치, 폴더)" }));
    rows.push(json!({ "command": "agent open", "usage": "<이름|브랜치> [--project 이름]  그 에이전트를 화면에 열어요" }));
    rows
}

/// The words after the command (`settings set theme light` → ["theme", "light"]), then the flags as fallbacks.
fn words<'a>(route: &'a str, head: &str) -> Vec<&'a str> {
    route.strip_prefix(head).map(|r| r.split('/').filter(|w| !w.is_empty()).collect()).unwrap_or_default()
}

/// Some(result) when `route` is an app command; None: a project command, for control.rs.
pub fn handle(app: &AppHandle, route: &str, caller: &str, input: &Value) -> Option<Result<Value, String>> {
    let arg = |k: &str| input[k].as_str().unwrap_or("").trim().to_string();
    let first = route.split('/').next().unwrap_or("");
    let out = match first {
        "settings" => settings(app, route, &arg),
        "project" => project(app, route, &arg),
        "agent" if matches!(route.split('/').nth(1), Some("list" | "open")) => agent(app, route, &arg),
        _ if is_assistant(app, caller) => Err(format!("이 채팅에서는 앱 명령만 써요: settings, project, agent (`maestro --help`). '{}'는 프로젝트 안의 에이전트가 써요", route.replace('/', " "))),
        _ => return None,
    };
    Some(out)
}

fn settings(app: &AppHandle, route: &str, arg: &dyn Fn(&str) -> String) -> Result<Value, String> {
    let sub = route.split('/').nth(1).unwrap_or("get");
    match sub {
        "get" => {
            let w = words(route, "settings/get");
            let key = w.first().map(|s| s.to_string()).unwrap_or(arg("key"));
            app_settings::get(Some(key.as_str()).filter(|k| !k.is_empty()))
        }
        "set" => {
            let w = words(route, "settings/set");
            let key = w.first().map(|s| s.to_string()).unwrap_or(arg("key"));
            // --value first: a value with spaces or `?`/`#` can't ride in the route; one with `/` (a URL) is taken whole
            let value = Some(arg("value")).filter(|v| !v.is_empty()).or_else(|| route.strip_prefix("settings/set/").and_then(|r| r.split_once('/')).map(|(_, v)| v.to_string())).unwrap_or_default();
            if key.is_empty() || value.is_empty() {
                return Err("maestro settings set <키> <값> (`maestro settings --help`)".into());
            }
            let (key, value) = app_settings::check(&key, &value)?;
            app.emit("maestro://settings-set", json!({ "key": key, "value": value })).map_err(|e| e.to_string())?;
            Ok(json!({ "set": { key: value } }))
        }
        other => Err(format!("settings {other}: get 또는 set 이에요 (`maestro settings --help`)")),
    }
}

/// A project by its folder's name or path.
fn find_root(app: &AppHandle, key: &str) -> Result<String, String> {
    if key.is_empty() {
        return Err("프로젝트 이름이 필요해요 (`maestro project list`)".into());
    }
    let repos = crate::read_repos(app)?;
    repos
        .iter()
        .find(|r| crate::util::path_key(r) == crate::util::path_key(key))
        .or_else(|| repos.iter().find(|r| name_of(r).eq_ignore_ascii_case(key)))
        .cloned()
        .ok_or_else(|| format!("그런 프로젝트가 없어요: {key} (`maestro project list`)"))
}

fn name_of(root: &str) -> String {
    Path::new(root).file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or(root.into())
}

fn project(app: &AppHandle, route: &str, arg: &dyn Fn(&str) -> String) -> Result<Value, String> {
    match route.split('/').nth(1).unwrap_or("list") {
        "list" => Ok(json!(crate::read_repos(app)?.iter().map(|r| json!({ "name": name_of(r), "root": r })).collect::<Vec<_>>())),
        "open" => {
            let key = Some(words(route, "project/open").join("/")).filter(|k| !k.is_empty()).unwrap_or(arg("name"));
            let root = find_root(app, &key)?;
            app.emit("maestro://open-project", json!({ "root": root })).map_err(|e| e.to_string())?;
            Ok(json!({ "opened": root }))
        }
        other => Err(format!("project {other}: list 또는 open 이에요")),
    }
}

fn agent(app: &AppHandle, route: &str, arg: &dyn Fn(&str) -> String) -> Result<Value, String> {
    let state = app.state::<crate::AppState>();
    let project = arg("project");
    let roots = if project.is_empty() { crate::read_repos(app)? } else { vec![find_root(app, &project)?] };
    let mut all = vec![];
    for root in &roots {
        // a project whose folder moved or went (still listed) is left out, unless it is the one asked for
        match crate::worktree_infos(app, &state, root) {
            Ok(ws) => all.extend(ws.into_iter().map(|w| (root.clone(), w))),
            Err(e) if !project.is_empty() => return Err(e),
            Err(_) => {}
        }
    }
    if route == "agent/list" {
        return Ok(json!(all.iter().map(|(r, w)| json!({ "project": name_of(r), "name": w.name, "branch": w.branch, "path": w.path })).collect::<Vec<_>>()));
    }
    let key = Some(words(route, "agent/open").join("/")).filter(|k| !k.is_empty()).unwrap_or(arg("to"));
    if key.is_empty() {
        return Err("maestro agent open <이름|브랜치> [--project 이름]".into());
    }
    let hits: Vec<_> = all
        .iter()
        .filter(|(_, w)| w.name.as_deref().is_some_and(|n| n.eq_ignore_ascii_case(&key)) || w.branch.eq_ignore_ascii_case(&key) || crate::util::path_key(&w.path) == crate::util::path_key(&key))
        .collect();
    match hits.as_slice() {
        [(root, w)] => {
            app.emit("maestro://open-agent", json!({ "root": root, "path": w.path })).map_err(|e| e.to_string())?;
            Ok(json!({ "opened": { "project": name_of(root), "name": w.name, "branch": w.branch } }))
        }
        [] => Err(format!("그런 에이전트가 없어요: {key} (`maestro agent list`)")),
        _ => Err(format!("'{key}' 에이전트가 여러 프로젝트에 있어요: --project 로 골라 주세요")),
    }
}

/// What the assistant is for: written as CLAUDE.md and AGENTS.md in its folder at each start, so whichever agent
/// CLI runs there reads it as its project instructions.
pub const BRIEF: &str = "# Maestro 도우미\n\n\
너는 Maestro 앱의 유틸 패널 '채팅' 탭에 있는 도우미야. 사용자가 Maestro를 쓰는 걸 도와: 설정 바꾸기, 프로젝트·에이전트 열기, 어디에 뭐가 있는지 설명하기.\n\n\
- 코드나 파일을 고치지 않아. Maestro는 `maestro` 명령으로만 바꿔. 바뀐 것은 앱에 바로 보여.\n\
- 쓸 수 있는 명령 (전체는 `maestro --help`, 설정 키와 값은 `maestro settings --help`):\n\
  - `maestro settings get [키]`, `maestro settings set <키> <값>` 예: \"밝은 테마로\" → `maestro settings set theme light`\n\
  - `maestro project list`, `maestro project open <이름>`\n\
  - `maestro agent list [--project 이름]`, `maestro agent open <이름|브랜치> [--project 이름]`\n\
- 이 폴더는 프로젝트가 아니야(워크트리·git 없음). 워크트리·캔버스·작업 명령은 여기서 안 돼.\n\
- 명령이 없는 일(새 에이전트 만들기 등)은 앱의 어디서 하는지 짧게 알려 줘.\n\
- 답은 짧게, 한국어로. 무엇을 바꿨는지 한 줄로 말해.\n";

/// The command typed into the assistant's shell. Only Claude Code's launch line (`preview`, which starts with its
/// executable) is its interactive CLI: Codex's and the ACP agents' are servers for the chat runtime. So another
/// default agent falls back to Claude Code, without that agent's model.
pub fn assistant_line(agent: &str, model: &str, permission_mode: &str) -> Result<String, String> {
    const CLAUDE: &str = "claude-code";
    let claude = crate::catalog::get(CLAUDE).ok_or("Claude Code를 찾지 못했어요")?;
    let model = Some(model).filter(|m| !m.is_empty() && agent == CLAUDE);
    Ok(crate::runtime::pty_agent(claude.id).preview(claude, permission_mode, model).join(" "))
}

/// The settings the window sends on every change (`settings.ts`): what `maestro settings get` reads.
#[tauri::command]
pub fn settings_mirror(prefs: Value) {
    app_settings::mirror(prefs);
}

/// The 유틸 채팅's assistant (UtilChat.tsx): `agent`'s CLI (`model` if given) in a shell in `assistant_dir`, as the
/// terminal `id` the tab's view reads, with the `maestro` CLI on its PATH calling as that folder. The one already
/// running when there is one.
#[tauri::command]
pub async fn assistant_start(app: AppHandle, id: String, agent: String, model: String, permission_mode: String) -> Result<String, String> {
    crate::term::check_id(&id)?;
    let state = app.state::<crate::AppState>();
    let key = crate::term::key(&id);
    let lock = state.start_lock(&key);
    let _held = lock.lock().unwrap_or_else(|e| e.into_inner());
    if state.get(&key).is_some_and(|a| a.alive()) {
        return Ok(key);
    }
    let home = crate::home(&app)?;
    let dir = assistant_dir(&home);
    std::fs::create_dir_all(&dir).map_err(|e| format!("도우미 폴더를 만들지 못했어요: {e}"))?;
    for f in ["CLAUDE.md", "AGENTS.md"] {
        std::fs::write(dir.join(f), BRIEF).map_err(|e| format!("도우미 안내를 쓰지 못했어요: {e}"))?;
    }
    let line = assistant_line(&agent, &model, &permission_mode)?;
    let folder = dir.to_string_lossy().replace('\\', "/");
    let approvals = app.state::<crate::Approvals>();
    let (argv, mut env) = crate::term::with_results(crate::term::shell_argv_of(None), &std::env::temp_dir().join("maestro-terms").join("shell"));
    env.extend(crate::agent::maestro_env(&home, &folder, &approvals));
    let a = crate::Agent::run(app.clone(), &key, &argv, &dir, &env)?;
    let _ = a.write(format!("{line}\r").as_bytes());
    state.agents.lock().unwrap().insert(key.clone(), std::sync::Arc::new(a));
    state.terms.lock().unwrap().insert(key.clone(), folder);
    Ok(key)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn words_after_the_command() {
        assert_eq!(words("settings/set/theme/light", "settings/set"), ["theme", "light"]);
        assert!(words("settings/get", "settings/get").is_empty());
        assert_eq!(name_of("C:/a/maestro"), "maestro");
        assert!(BRIEF.contains("maestro settings set theme light"));
    }

    #[test]
    fn the_assistant_runs_claude_once_and_interactive() {
        let l = assistant_line("claude-code", "opus", "bypassPermissions").unwrap();
        assert!(l.starts_with("claude ") && !l.starts_with("claude claude") && l.contains("--model opus"), "{l}");
        // codex's launch line is its app-server: the assistant uses Claude Code instead, without codex's model
        let l = assistant_line("codex", "gpt-5", "bypassPermissions").unwrap();
        assert!(l.starts_with("claude ") && !l.contains("app-server") && !l.contains("gpt-5"), "{l}");
    }
}
