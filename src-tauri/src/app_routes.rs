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
    rows.push(json!({ "command": "settings model", "usage": "<에이전트> [모델]  그 에이전트의 새 에이전트 기본 모델 (모델 없이: CLI 기본으로)" }));
    rows.push(json!({ "command": "settings palette", "usage": "list  내 팔레트 (이름과 theme 값). theme 에 팔레트 이름을 줘도 돼요" }));
    rows.push(json!({ "command": "settings project-icon", "usage": "<프로젝트> --color #rrggbb | --image <그림 파일> | --clear true  프로젝트 아이콘" }));
    rows.push(json!({ "command": "project list", "usage": "등록된 프로젝트 (이름, 폴더)" }));
    rows.push(json!({ "command": "project open", "usage": "<이름|폴더>  그 프로젝트를 화면에 열어요" }));
    rows.push(json!({ "command": "agent list", "usage": "[--project 이름]  프로젝트들의 에이전트 (이름, 브랜치, 폴더)" }));
    rows.push(json!({ "command": "agent open", "usage": "<이름|브랜치> [--project 이름]  그 에이전트를 화면에 열어요" }));
    rows.push(json!({ "command": "agent create", "usage": "--project 이름 --name 이름 [--agent 에이전트] [--model 모델] [--description 설명] [--prompt 첫 지시] [--open false]  그 프로젝트에 새 워크트리와 에이전트를 만들고 화면에 열어요 (에이전트·모델·권한은 설정의 기본값)" }));
    rows.push(json!({ "command": "view open", "usage": "<settings[/섹션]|tasks|docs|playbooks> [--project 이름]  화면을 열어요. 섹션: start general keys about agents projects look canvas chat editor. tasks 는 그 프로젝트(없으면 화면의 프로젝트)의 작업 보드" }));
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
        // (`--value ""` given: an empty value, which only a text setting takes, e.g. voice.device back to the default)
        "settings" => settings(app, route, &arg, is_assistant(app, caller), input["value"].is_string()),
        "project" => project(app, route, &arg),
        "agent" if matches!(route.split('/').nth(1), Some("list" | "open")) => agent(app, route, &arg),
        // a project agent has `worktree create` (its own permission at most, its worker): this one makes an agent with
        // the user's defaults, so only the assistant, which the user drives, may
        "agent" if route == "agent/create" && !is_assistant(app, caller) => Err("agent create 는 유틸 채팅의 도우미만 써요. 프로젝트 에이전트는 `maestro worktree create` 를 써요".into()),
        "agent" if route == "agent/create" => create(app, caller, &arg),
        "view" => view(app, route, &arg),
        _ if is_assistant(app, caller) => Err(format!("이 채팅에서는 앱 명령만 써요: settings, project, agent, view (`maestro --help`). '{}'는 프로젝트 안의 에이전트가 써요", route.replace('/', " "))),
        _ => return None,
    };
    Some(out)
}

fn settings(app: &AppHandle, route: &str, arg: &dyn Fn(&str) -> String, assistant: bool, value_given: bool) -> Result<Value, String> {
    let sub = route.split('/').nth(1).unwrap_or("get");
    match sub {
        "get" => {
            let w = words(route, "settings/get");
            let key = w.first().map(|s| s.to_string()).unwrap_or(arg("key"));
            app_settings::get(Some(key.as_str()).filter(|k| !k.is_empty()))
        }
        "set" => {
            let (key, value) = set_args(route, &arg("key"), &arg("value"), value_given)?;
            // a palette of the user's by its name
            let value = if key.eq_ignore_ascii_case("theme") && !value.starts_with("custom:") && app_settings::check(&key, &value).is_err() {
                app_settings::palette_by_name(&app_settings::raw("customThemes")?, &value).unwrap_or(value)
            } else {
                value
            };
            let (key, value) = app_settings::check(&key, &value)?;
            if app_settings::only_assistant(key) && !assistant {
                let why = if key.starts_with("voice.") { "사용자의 말을 이 컴퓨터 밖으로 보내서" } else { "새 에이전트의 권한·종류·auto를 정해서" };
                return Err(format!("{key} 는 {why} 유틸 채팅의 도우미만 바꿔요"));
            }
            app.emit("maestro://settings-set", json!({ "key": key, "value": value })).map_err(|e| e.to_string())?;
            Ok(json!({ "set": { key: value } }))
        }
        "model" => {
            let rest = route.strip_prefix("settings/model").unwrap_or("").trim_start_matches('/');
            let (agent, model) = rest.split_once('/').map(|(a, m)| (a.to_string(), m.to_string())).unwrap_or((rest.to_string(), String::new()));
            let agent = Some(arg("agent")).filter(|a| !a.is_empty()).unwrap_or(agent);
            let model = Some(arg("model")).filter(|m| !m.is_empty()).unwrap_or(model);
            let def = crate::catalog::require(&agent)?;
            let mut models = app_settings::raw("agentModels")?.as_object().cloned().unwrap_or_default();
            match model.trim() {
                "" | "default" => models.remove(def.id),
                m => models.insert(def.id.to_string(), json!(m)),
            };
            app.emit("maestro://settings-set", json!({ "key": "agentModels", "value": models })).map_err(|e| e.to_string())?;
            Ok(json!({ "agentModels": models }))
        }
        "palette" => {
            let list = app_settings::raw("customThemes")?;
            Ok(json!(list.as_array().into_iter().flatten().map(|t| json!({ "name": t["name"], "theme": format!("custom:{}", t["id"].as_str().unwrap_or("")) })).collect::<Vec<_>>()))
        }
        "project-icon" => {
            let key = Some(words(route, "settings/project-icon").join("/")).filter(|k| !k.is_empty()).unwrap_or(arg("project"));
            let root = find_root(app, &key)?;
            let pick = if matches!(arg("clear").as_str(), "true" | "1" | "yes" | "on") {
                None
            } else if !arg("color").is_empty() {
                Some(json!({ "color": app_settings::hex(&arg("color"))? }))
            } else if !arg("image").is_empty() {
                let p = std::path::PathBuf::from(arg("image"));
                if !p.is_file() {
                    return Err(format!("그림 파일이 없어요: {}", p.display()));
                }
                Some(json!({ "image": p.to_string_lossy() }))
            } else {
                return Err("--color #rrggbb, --image <파일>, --clear true 가운데 하나를 줘요".into());
            };
            let mut icons = app_settings::raw("projectIcons")?.as_object().cloned().unwrap_or_default();
            match pick {
                Some(p) => icons.insert(root.clone(), p),
                None => icons.remove(&root),
            };
            app.emit("maestro://settings-set", json!({ "key": "projectIcons", "value": icons })).map_err(|e| e.to_string())?;
            Ok(json!({ "project": name_of(&root), "icon": icons.get(&root) }))
        }
        other => Err(format!("settings {other}: get, set, model, palette, project-icon 이에요 (`maestro settings --help`)")),
    }
}

/// `settings set`'s key and value: from the words (`settings/set/<key>/<value…>`, the value everything after the key,
/// `/` and all: a URL stays whole), the flags first (`--key`, `--value`: a value with spaces is safest there).
/// `value_given`: `--value` was passed, so an empty value is meant (only a text setting takes one: `check`).
pub fn set_args(route: &str, key_flag: &str, value_flag: &str, value_given: bool) -> Result<(String, String), String> {
    let rest = route.strip_prefix("settings/set").unwrap_or("").trim_start_matches('/');
    let (key, value) = match rest.split_once('/') {
        Some((k, v)) => (k.to_string(), v.to_string()),
        None => (rest.to_string(), String::new()),
    };
    let key = Some(key_flag.to_string()).filter(|k| !k.is_empty()).unwrap_or(key);
    let value = Some(value_flag.to_string()).filter(|v| !v.is_empty() || value_given).unwrap_or(value);
    if key.is_empty() || (value.is_empty() && !value_given) {
        return Err("maestro settings set <키> <값> (`maestro settings --help`)".into());
    }
    Ok((key, value))
}

/// The screens `maestro view open` opens (settingsBridge.ts `maestro://open-view`).
const VIEWS: [&str; 4] = ["settings", "tasks", "docs", "playbooks"];

/// `maestro view open …`: a screen of the app, by the window.
fn view(app: &AppHandle, route: &str, arg: &dyn Fn(&str) -> String) -> Result<Value, String> {
    let w = words(route, "view/open");
    if !route.starts_with("view/open") || w.is_empty() {
        return Err("maestro view open <settings[/섹션]|tasks|docs|playbooks> (`maestro view --help`)".into());
    }
    let (what, section) = (w[0], w.get(1).copied().unwrap_or(""));
    if !VIEWS.contains(&what) {
        return Err(format!("모르는 화면이에요: {what} ({})", VIEWS.join(", ")));
    }
    let root = Some(arg("project")).filter(|p| !p.is_empty()).map(|p| find_root(app, &p)).transpose()?;
    app.emit("maestro://open-view", json!({ "view": what, "section": section, "root": root })).map_err(|e| e.to_string())?;
    Ok(json!({ "opened": what, "section": section, "project": root.as_deref().map(name_of) }))
}

/// `maestro agent create`: a new worktree with its agent in a project, as the new agent dialog makes it (the
/// settings' default agent, its model and the default permission unless given), then on screen.
fn create(app: &AppHandle, caller: &str, arg: &dyn Fn(&str) -> String) -> Result<Value, String> {
    let state = app.state::<crate::AppState>();
    let name = arg("name");
    if name.is_empty() {
        return Err("--name 이 필요해요 (maestro agent create --project 이름 --name 이름)".into());
    }
    let root = find_root(app, &arg("project"))?;
    let wanted = Some(arg("agent")).filter(|a| !a.is_empty()).or_else(|| app_settings::raw("defaultAgent").ok().and_then(|v| v.as_str().map(String::from)));
    let def = match wanted.as_deref() {
        Some(id) if id != "auto" => crate::catalog::require(id)?,
        _ => crate::catalog::require(crate::catalog::default_id())?,
    };
    if !def.launchable() {
        return Err(format!("{}은(는) 아직 에이전트로 실행할 수 없어요", def.name));
    }
    let model = Some(arg("model")).filter(|m| !m.is_empty()).or_else(|| app_settings::raw("agentModels").ok().and_then(|m| m[def.id].as_str().map(String::from))).unwrap_or_default();
    let wanted_mode = app_settings::raw("defaultPermission").ok().and_then(|v| v.as_str().map(String::from)).unwrap_or_default();
    let permission_mode = [wanted_mode.as_str(), "acceptEdits"].into_iter().find(|m| def.permission_modes.contains(m)).or(def.permission_modes.first().copied()).unwrap_or("default").to_string();
    let taken: Vec<String> = crate::worktree::branches(&root).unwrap_or_default().into_iter().map(|b| b.name).collect();
    let prompt = arg("prompt");
    let req = crate::CreateAgentReq {
        project_root: root.clone(),
        adapter_id: def.id.into(),
        permission_mode,
        branch_name: crate::worktree::next_branch(&taken, &crate::catalog::branch_prefix(def.id)),
        base_branch: crate::base_branch(app, &root),
        name,
        description: arg("description"),
        model,
        first_prompt: Some((caller.to_string(), prompt.clone())).filter(|_| !prompt.is_empty()),
        ..Default::default()
    };
    let info = crate::create_worktree(app, &state, req)?;
    let _ = app.emit("maestro://worktrees", &root);
    if !prompt.is_empty() && crate::control::flush_kept(app, &state, &root, &info.path).is_err() {
        // a start that comes up late takes the kept prompt then
        if let Some(a) = state.get(&info.path).filter(|a| a.alive()) {
            a.deliver_kept_notes_when_ready();
        }
    }
    if arg("open") != "false" {
        let _ = app.emit("maestro://open-agent", json!({ "root": root, "path": info.path }));
    }
    Ok(json!({ "project": name_of(&root), "name": info.name, "branch": info.branch, "agent": info.adapter_id, "path": info.path }))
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
너는 Maestro 앱의 유틸 패널 '채팅' 탭에 있는 도우미야. 사용자가 Maestro를 쓰는 걸 도와: 설정 바꾸기, 프로젝트·에이전트·화면 열기, 에이전트 만들기, 어디에 뭐가 있는지 설명하기.\n\n\
- 코드나 파일을 고치지 않아. Maestro는 `maestro` 명령으로만 바꿔. 바뀐 것은 앱에 바로 보여.\n\
- 쓸 수 있는 명령 (전체는 `maestro --help`, 설정 키와 값은 `maestro settings --help`):\n\
  - `maestro settings get [키]`, `maestro settings set <키> <값>` 예: \"밝은 테마로\" → `maestro settings set theme light`\n\
  - `maestro project list`, `maestro project open <이름>`\n\
  - `maestro settings model <에이전트> [모델]`, `maestro settings palette list`(내 팔레트: theme 에 이름을 줘도 돼), `maestro settings project-icon <프로젝트> --color #rrggbb`\n\
  - `maestro agent list [--project 이름]`, `maestro agent open <이름|브랜치> [--project 이름]`\n\
  - `maestro agent create --project 이름 --name 이름 [--prompt 첫 지시]` (새 워크트리와 에이전트, 설정의 기본 에이전트로)\n\
  - `maestro view open <settings[/섹션]|tasks|docs|playbooks>` 예: \"설정 열어 줘\" → `maestro view open settings`\n\
- 띄어쓰기가 든 값은 따옴표로 묶어(`maestro project open \"My App\"`).\n\
- 이 폴더는 프로젝트가 아니야(워크트리·git 없음). 워크트리·캔버스·작업 명령은 여기서 안 돼.\n\
- 명령이 없는 일은 앱의 어디서 하는지 짧게 알려 줘(설정은 `maestro view open settings/<섹션>`으로 열어 줄 수 있어).\n\
- 답은 짧게, 한국어로. 무엇을 바꿨는지 한 줄로 말해.\n";

/// The settings the window sends on every change (`settings.ts`): what `maestro settings get` reads.
#[tauri::command]
pub fn settings_mirror(prefs: Value) {
    app_settings::mirror(prefs);
}

/// The 유틸 채팅's assistant (UtilChat.tsx): a real agent (the chat view, its runtime, its conversation kept) whose
/// "project" and folder are both `assistant_dir`, so `main::files` keeps its meta as that folder's own agent. Made
/// with `agent` (`model`, `permission_mode`) the first time; after that its own settings stay, except that a
/// different `agent` asked for while it is off replaces it (the conversation starts anew). Its brief is `BRIEF`
/// (`agent::system_brief`, role "assistant"). Returns it as a worktree card for the window's store.
#[tauri::command]
pub async fn assistant_ensure(app: AppHandle, agent: String, model: String, permission_mode: String) -> Result<crate::WorktreeInfo, String> {
    let state = app.state::<crate::AppState>();
    let dir = assistant_dir(&crate::home(&app)?);
    std::fs::create_dir_all(&dir).map_err(|e| format!("도우미 폴더를 만들지 못했어요: {e}"))?;
    let folder = dir.to_string_lossy().replace('\\', "/");
    let f = crate::files(&app, &folder, &folder)?;
    let alive = state.get(&folder).is_some_and(|a| a.alive());
    let have = f.read_meta();
    if have.as_ref().is_none_or(|m| !alive && m.adapter_id != agent) {
        let def = crate::catalog::require(&agent)?;
        if !def.launchable() {
            return Err(format!("{}은(는) 아직 에이전트로 실행할 수 없어요", def.name));
        }
        let meta = crate::AgentMeta {
            adapter_id: agent.clone(),
            permission_mode: crate::catalog::validate_permission(&agent, &permission_mode).map(|_| permission_mode.clone()).unwrap_or_default(),
            model: Some(model.trim().to_string()).filter(|m| !m.is_empty()),
            role: Some(ROLE.into()),
            name: Some("도우미".into()),
            ..Default::default()
        };
        f.write_meta(&meta)?;
    }
    Ok(crate::info(&state, &f, folder, String::new()))
}

/// `AgentMeta::role` of the 유틸 채팅's assistant.
pub const ROLE: &str = "assistant";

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
    fn set_takes_the_value_whole() {
        let s = |r: &str| set_args(r, "", "", false).unwrap();
        // a URL: `//` and a trailing `/` kept (words() would drop the empty pieces)
        assert_eq!(s("settings/set/voice.cloudUrl/https://api.openai.com/v1/"), ("voice.cloudUrl".into(), "https://api.openai.com/v1/".into()));
        assert_eq!(s("settings/set/theme/light"), ("theme".into(), "light".into()));
        // what the CLI sent with spaces, after the server's unescape
        let r = crate::util::unescape_route("settings/set/voice.device/Mic%20(Realtek%20Audio)");
        assert_eq!(s(&r).1, "Mic (Realtek Audio)");
        // flags win; a key alone needs one
        assert_eq!(set_args("settings/set/theme", "", "ivory", true).unwrap(), ("theme".into(), "ivory".into()));
        assert_eq!(set_args("settings/set", "theme", "a b", true).unwrap(), ("theme".into(), "a b".into()));
        assert!(set_args("settings/set/theme", "", "", false).is_err());
        // `--value ""`: an empty value on purpose (a text setting cleared); without it, still the usage
        assert_eq!(set_args("settings/set/voice.device", "", "", true).unwrap(), ("voice.device".into(), String::new()));
        assert!(crate::app_settings::check("voice.device", "").is_ok() && crate::app_settings::check("theme", "").is_err());
    }

}
