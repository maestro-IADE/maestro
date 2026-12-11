//! 대화 포크 (docs/features/agents/fork.md): an agent's conversation copied for a new agent of the same kind in a new
//! worktree, each agent its own way, so the agent writes its own files:
//! - Claude Code: its transcript copied under a new session id (`claude::fork_session`), resumed with `--resume`
//! - Codex: `thread/fork` of a short-lived `codex app-server` started in the new folder
//! - pi: `pi --fork <session file>` (rpc mode, asked `get_state` for the new session) in the new folder
//! - an ACP agent: `session/fork` (unstable), only when its `initialize` advertises it and `session/load`
//!
//! The copy is made before the new agent starts; it then resumes it like any saved conversation.

use crate::acp::{Client, Incoming, Wire};
use crate::agent::{AgentMeta, Files};
use crate::catalog::{AgentDef, Dialect};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::time::Duration;

/// How an agent's conversation is copied.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Way {
    Claude,
    Codex,
    Pi,
    /// `session/fork`, decided at the copy from the agent's capabilities (`acp_forks`)
    Acp,
}

/// The way `def`'s conversations are copied; None: it has none (an agent with neither its own nor ACP).
pub fn way(def: &AgentDef) -> Option<Way> {
    match def.id {
        "claude-code" => Some(Way::Claude),
        crate::codex::ID => Some(Way::Codex),
        crate::pi::ID => Some(Way::Pi),
        _ => def.acp.as_ref().map(|_| Way::Acp),
    }
}

/// An ACP agent's `initialize` answer says it copies a session (`agentCapabilities.sessionCapabilities.fork`, an
/// object when it does; omitted or null when it doesn't) and reopens one (`loadSession`): the new agent opens its copy
/// with `session/load`, so a copy it can't load is no fork.
pub fn acp_forks(init: &Value) -> bool {
    let caps = &init["agentCapabilities"];
    caps["loadSession"] == true && caps["sessionCapabilities"]["fork"].is_object()
}

/// The menu's muted reason beside a disabled 대화 포크.
pub const UNSUPPORTED_HINT: &str = "지원 안 함";

/// What a fork of `name` answers when it has no way to copy its conversation.
pub fn unsupported(name: &str) -> String {
    format!("{name}은(는) 대화 포크를 지원하지 않아요")
}

/// Why agent `meta`'s 대화 포크 is disabled (the menu's hint), from what is known without running it: an ACP agent
/// whose last `initialize` didn't advertise `session/fork` (`AgentMeta::acp_fork`). None: it may fork (an ACP agent not
/// asked yet is asked at the fork).
pub fn blocked(meta: &AgentMeta) -> Option<&'static str> {
    let def = crate::catalog::get(&meta.adapter_id)?;
    match way(def) {
        None => Some(UNSUPPORTED_HINT),
        Some(Way::Acp) if meta.acp_fork == Some(false) => Some(UNSUPPORTED_HINT),
        _ => None,
    }
}

/// The conversation a fork copies: its agent, its id and its record (the transcript, rollout or session file).
#[derive(Debug, Clone)]
pub struct Source {
    pub adapter_id: String,
    pub session_id: String,
    pub record: PathBuf,
}

/// Whether `src`'s conversation has a record to copy yet. An agent whose record is Maestro's own log (OpenCode and
/// the other ACP agents with no transcript Maestro reads) keeps the conversation in the agent itself: its id will do.
pub fn has_record(def: &AgentDef, record: &Path) -> bool {
    let own_log = def.acp.as_ref().is_some_and(|a| a.dialect.own_log());
    own_log || record.is_file()
}

/// Copies `src`'s conversation for the new agent `meta` in folder `path` (its files `files`): the new conversation's
/// id. `maestro`: the new agent's `maestro` environment, for an ACP agent's process.
pub fn copy(home: &Path, src: &Source, path: &str, meta: &AgentMeta, files: &Files, maestro: &[(String, String)]) -> Result<String, String> {
    let def = crate::catalog::require(&src.adapter_id)?;
    match way(def).ok_or_else(|| unsupported(def.name))? {
        Way::Claude => crate::claude::fork_session(&src.record, home, path),
        Way::Codex => {
            let exe = crate::cli::command(def)?;
            let id = codex(&exe, &src.session_id, path, &[])?;
            // where the new agent looks for it (`thread/resume`, `codex resume`): a copy it wouldn't find starts anew
            crate::codex::find_rollout(&crate::codex::home_dir(home), &id).ok_or("Codex가 포크한 대화를 저장하지 않았어요")?;
            Ok(id)
        }
        Way::Pi => {
            let exe = crate::cli::command(def)?;
            let id = pi(&exe, &src.record, path, &[])?;
            if !crate::pi::session_file(home, path, &id).is_file() {
                return Err("pi가 포크한 대화를 찾지 못했어요".into());
            }
            Ok(id)
        }
        Way::Acp => {
            let dialect = def.acp.as_ref().map(|a| a.dialect).unwrap_or(Dialect::Generic);
            let plan = crate::acp_setup::plan_for(def, home, path, crate::acp_setup::Want::Auto).map_err(|_| "포크하려면 채팅 런타임이 필요해요".to_string())?;
            let mut env = crate::acp_setup::acp_env(std::env::vars().map(|(k, _)| k), &plan.cli_exe, maestro, None);
            if def.id == crate::opencode::ID {
                env.1.extend(crate::opencode::env(home, meta, files, path)?);
            }
            let brief = crate::agent::system_brief(home, meta, path);
            let session_meta = crate::acp_runtime::session_meta_for(dialect, &brief, meta.model.as_deref(), None);
            let id = crate::acp_runtime::fork_session(&plan, &env, path, &src.session_id, session_meta).map_err(|e| if e == crate::acp_runtime::FORK_UNSUPPORTED { unsupported(def.name) } else { e })?;
            // agy keeps the copy in its own transcript, which the new agent's start looks for before `session/load`
            if !dialect.own_log() {
                let pa = crate::runtime::pty_agent(def.id);
                let file = crate::runtime::transcript_path(pa, meta, home, path, &id);
                if !written(&file, Duration::from_secs(3)) {
                    return Err(format!("{}이(가) 포크한 대화를 저장하지 않았어요", def.name));
                }
            }
            Ok(id)
        }
    }
}

/// `file` is there, or comes within `wait` (an agent may write it as the session closes).
fn written(file: &Path, wait: Duration) -> bool {
    let until = std::time::Instant::now() + wait;
    loop {
        if file.is_file() {
            return true;
        }
        if std::time::Instant::now() >= until {
            return false;
        }
        std::thread::sleep(Duration::from_millis(200));
    }
}

const START_LIMIT: Duration = Duration::from_secs(30);
const COPY_LIMIT: Duration = Duration::from_secs(120);

/// Codex's `thread/fork` (app-server v2, `ThreadForkParams`): thread `thread_id` copied as a new thread of `cwd`. Its
/// turns aren't wanted back (`excludeTurns`): the new agent reads the rollout.
pub fn codex_fork_params(thread_id: &str, cwd: &str) -> Value {
    json!({ "threadId": thread_id, "cwd": cwd, "excludeTurns": true })
}

/// The new thread's id in `thread/fork`'s answer (`ThreadForkResponse.thread.id`).
pub fn codex_forked_id(r: &Value) -> Result<String, String> {
    r["thread"]["id"].as_str().filter(|s| !s.is_empty()).map(String::from).ok_or_else(|| "Codex가 새 대화 id를 주지 않았어요".to_string())
}

/// A `codex app-server` started in `cwd` (with `env` added) forks thread `thread_id` there: the new thread's id.
/// No turn runs; the rollout is written by Codex as it forks.
pub fn codex(exe: &[String], thread_id: &str, cwd: &str, env: &[(String, String)]) -> Result<String, String> {
    let mut cmd = std::process::Command::new(&exe[0]);
    cmd.args(&exe[1..]).arg("app-server").current_dir(cwd);
    for (k, v) in env {
        cmd.env(k, v);
    }
    let client = Client::spawn(cmd, refuse_requests, |_| {}).map_err(|e| format!("Codex를 실행하지 못했어요: {e}"))?;
    let out = (|| {
        client.request("initialize", crate::codex::initialize_params(), Some(START_LIMIT)).map_err(|e| e.message)?;
        let _ = client.notify("initialized", json!({}));
        let r = client.request("thread/fork", codex_fork_params(thread_id, cwd), Some(COPY_LIMIT)).map_err(|e| e.message)?;
        codex_forked_id(&r)
    })();
    client.kill();
    out.map_err(|e| format!("Codex가 대화를 포크하지 못했어요: {e}"))
}

/// pi copying session file `src` into a new session of the folder it runs in (`--fork`, pi ≥ 0.60), in rpc mode so
/// it can be asked which session that is. No network at its start and no extensions: it only copies.
pub fn pi_fork_argv(exe: Vec<String>, src: &Path) -> Vec<String> {
    let mut a = exe;
    a.extend(["--fork".into(), src.to_string_lossy().into(), "--mode".into(), "rpc".into(), "--offline".into(), "--no-extensions".into()]);
    a
}

/// The new session's id in pi's `get_state` answer (`sessionId`).
pub fn pi_forked_id(state: &Value) -> Result<String, String> {
    state["sessionId"].as_str().filter(|s| !s.is_empty()).map(String::from).ok_or_else(|| "pi가 새 대화 id를 주지 않았어요".to_string())
}

/// pi started in `cwd` (with `env` added) forks session file `src` there: the new session's id. pi writes the copy
/// before it answers anything; it is stopped once it says which session it is on.
pub fn pi(exe: &[String], src: &Path, cwd: &str, env: &[(String, String)]) -> Result<String, String> {
    let argv = pi_fork_argv(exe.to_vec(), src);
    let mut cmd = std::process::Command::new(&argv[0]);
    cmd.args(&argv[1..]).current_dir(cwd);
    for (k, v) in env {
        cmd.env(k, v);
    }
    let client = Client::spawn_wire(cmd, Wire::Pi, refuse_requests, |_| {}).map_err(|e| format!("pi를 실행하지 못했어요: {e}"))?;
    let out = client.request("get_state", json!({}), Some(START_LIMIT)).map_err(|e| {
        let tail = client.stderr_tail();
        if tail.trim().is_empty() {
            e.message
        } else {
            tail.trim().to_string()
        }
    });
    client.close(Duration::from_millis(500));
    out.and_then(|s| pi_forked_id(&s)).map_err(|e| format!("pi가 대화를 포크하지 못했어요: {e}"))
}

/// Nothing is asked of a forking process: a request it makes anyway (an approval, pi's extension dialog) is refused.
fn refuse_requests(c: &std::sync::Arc<Client>, inc: Incoming) {
    if let Incoming::Request { id, .. } = inc {
        c.respond_error(&id, -32601, "unsupported");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn meta(adapter: &str, acp_fork: Option<bool>) -> AgentMeta {
        AgentMeta { adapter_id: adapter.into(), acp_fork, ..Default::default() }
    }

    #[test]
    fn every_agent_has_its_own_way() {
        let w = |id: &str| way(crate::catalog::get(id).unwrap());
        assert_eq!(w("claude-code"), Some(Way::Claude));
        assert_eq!(w("codex"), Some(Way::Codex));
        assert_eq!(w("pi"), Some(Way::Pi));
        for id in ["antigravity", "opencode", "copilot", "grok", "kimi", "mistral-vibe", "droid", "hermes"] {
            assert_eq!(w(id), Some(Way::Acp), "{id}");
        }
    }

    #[test]
    fn an_acp_agent_forks_only_when_it_says_so() {
        // as agy 1.x, opencode 1.19 and droid 1.28 answer
        let yes = json!({ "agentCapabilities": { "loadSession": true, "sessionCapabilities": { "fork": {}, "list": {} } } });
        assert!(acp_forks(&yes));
        // as copilot 1.0 answers: no fork
        let copilot = json!({ "agentCapabilities": { "loadSession": true, "sessionCapabilities": { "close": {}, "list": {} } } });
        assert!(!acp_forks(&copilot));
        // null is "not advertised", as omitted
        assert!(!acp_forks(&json!({ "agentCapabilities": { "loadSession": true, "sessionCapabilities": { "fork": null } } })));
        // a copy the new agent couldn't open
        assert!(!acp_forks(&json!({ "agentCapabilities": { "loadSession": false, "sessionCapabilities": { "fork": {} } } })));
        assert!(!acp_forks(&json!({})));
    }

    #[test]
    fn the_menu_disables_only_what_said_no() {
        assert_eq!(blocked(&meta("claude-code", None)), None);
        assert_eq!(blocked(&meta("codex", Some(false))), None);
        assert_eq!(blocked(&meta("pi", None)), None);
        // not asked yet: asked at the fork
        assert_eq!(blocked(&meta("opencode", None)), None);
        assert_eq!(blocked(&meta("opencode", Some(true))), None);
        assert_eq!(blocked(&meta("copilot", Some(false))), Some(UNSUPPORTED_HINT));
        // no agent: no item at all (the menu's `hasAgent`)
        assert_eq!(blocked(&meta("", None)), None);
        assert_eq!(unsupported("GitHub Copilot"), "GitHub Copilot은(는) 대화 포크를 지원하지 않아요");
    }

    #[test]
    fn a_record_is_needed_unless_the_agent_keeps_it() {
        let missing = Path::new("/no/such/record.jsonl");
        assert!(!has_record(crate::catalog::get("claude-code").unwrap(), missing));
        assert!(!has_record(crate::catalog::get("codex").unwrap(), missing));
        assert!(!has_record(crate::catalog::get("antigravity").unwrap(), missing));
        // Maestro's own log may lag; the agent has the session
        assert!(has_record(crate::catalog::get("opencode").unwrap(), missing));
        assert!(has_record(crate::catalog::get("droid").unwrap(), missing));
    }

    #[test]
    fn codex_is_asked_for_a_thread_fork_in_the_new_folder() {
        assert_eq!(codex_fork_params("019b-1", "C:/w/fork"), json!({ "threadId": "019b-1", "cwd": "C:/w/fork", "excludeTurns": true }));
        // ThreadForkResponse, as codex-cli 0.167 answers it
        let r = json!({ "cwd": "C:\\w\\fork", "model": "m", "thread": { "id": "01a2-new", "path": "C:\\x\\rollout-01a2-new.jsonl", "turns": [] } });
        assert_eq!(codex_forked_id(&r).unwrap(), "01a2-new");
        assert!(codex_forked_id(&json!({ "thread": { "id": "" } })).is_err());
    }

    #[test]
    fn pi_is_told_to_fork_the_session_file() {
        let a = pi_fork_argv(vec!["pi".into()], Path::new("/s/2026_abc.jsonl"));
        assert_eq!(a, ["pi", "--fork", "/s/2026_abc.jsonl", "--mode", "rpc", "--offline", "--no-extensions"]);
        // never with --session: pi refuses the pair
        assert!(!a.iter().any(|x| x == "--session"));
        assert_eq!(pi_forked_id(&json!({ "sessionId": "01a2-pi", "sessionFile": "/x" })).unwrap(), "01a2-pi");
        assert!(pi_forked_id(&json!({})).is_err());
    }
}

/// The real CLIs, offline, on records made up in a temporary folder (no login, no turn, nothing of the user's
/// touched: `CODEX_HOME` and `PI_CODING_AGENT_DIR` point there). `cargo test --bin maestro fork::live -- --ignored`
#[cfg(test)]
mod live {
    use super::*;

    fn scratch(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("maestro-fork-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    #[ignore]
    fn codex_forks_a_thread_into_another_folder() {
        let exe = crate::cli::command(crate::catalog::get("codex").unwrap()).expect("codex");
        let d = scratch("codex");
        let (home, a, b) = (d.join("codex-home"), d.join("a"), d.join("b"));
        let day = home.join("sessions/2026/12/11");
        for p in [&day, &a, &b] {
            std::fs::create_dir_all(p).unwrap();
        }
        let id = "019b0000-0000-7000-8000-0000000000aa";
        let cwd_a = a.to_string_lossy().replace('\\', "/");
        let lines = [
            json!({ "timestamp": "2026-12-11T01:00:00.000Z", "type": "session_meta", "payload": { "id": id, "timestamp": "2026-12-11T01:00:00.000Z", "cwd": cwd_a, "originator": "codex_cli_rs", "cli_version": "0.167.0", "source": "cli", "model_provider": "openai" } }),
            json!({ "timestamp": "2026-12-11T01:00:01.000Z", "type": "event_msg", "payload": { "type": "task_started", "turn_id": "t1" } }),
            json!({ "timestamp": "2026-12-11T01:00:01.000Z", "type": "response_item", "payload": { "type": "message", "role": "user", "content": [{ "type": "input_text", "text": "remember PINEAPPLE" }] } }),
            json!({ "timestamp": "2026-12-11T01:00:01.000Z", "type": "event_msg", "payload": { "type": "user_message", "message": "remember PINEAPPLE", "images": [] } }),
            json!({ "timestamp": "2026-12-11T01:00:02.000Z", "type": "event_msg", "payload": { "type": "task_complete", "turn_id": "t1" } }),
        ];
        let text: String = lines.iter().map(|l| format!("{l}\n")).collect();
        std::fs::write(day.join(format!("rollout-2026-12-11T01-00-00-{id}.jsonl")), text).unwrap();
        let env = [("CODEX_HOME".to_string(), home.to_string_lossy().to_string())];
        let new = codex(&exe, id, &b.to_string_lossy(), &env).unwrap();
        assert_ne!(new, id);
        let rollout = crate::codex::find_rollout(&home, &new).expect("the fork's rollout");
        let copy = std::fs::read_to_string(rollout).unwrap();
        assert!(copy.contains("remember PINEAPPLE"));
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    #[ignore]
    fn pi_forks_a_session_into_another_folder() {
        let exe = crate::cli::command(crate::catalog::get("pi").unwrap()).expect("pi");
        let d = scratch("pi");
        let (agent_dir, a, b) = (d.join("pi-agent"), d.join("a"), d.join("b"));
        for p in [&agent_dir, &a, &b] {
            std::fs::create_dir_all(p).unwrap();
        }
        let src = d.join("src.jsonl");
        let lines = [
            json!({ "type": "session", "version": 3, "id": "aaaaaaaa-0000-4000-8000-000000000001", "timestamp": "2026-12-11T01:00:00.000Z", "cwd": a.to_string_lossy() }),
            json!({ "type": "message", "id": "e1", "parentId": null, "timestamp": "2026-12-11T01:00:01.000Z", "message": { "role": "user", "content": [{ "type": "text", "text": "remember PINEAPPLE" }], "timestamp": 1765414801000u64 } }),
        ];
        std::fs::write(&src, lines.iter().map(|l| format!("{l}\n")).collect::<String>()).unwrap();
        let env = [("PI_CODING_AGENT_DIR".to_string(), agent_dir.to_string_lossy().to_string())];
        let cwd = b.to_string_lossy().to_string();
        let new = pi(&exe, &src, &cwd, &env).unwrap();
        // where Maestro's pi agent looks for it (pi::session_file, with the same agent dir)
        let dir = agent_dir.join("sessions");
        let found = std::fs::read_dir(&dir).unwrap().flatten().flat_map(|e| std::fs::read_dir(e.path()).unwrap().flatten()).map(|e| e.path()).find(|p| p.to_string_lossy().ends_with(&format!("_{new}.jsonl")));
        let copy = std::fs::read_to_string(found.expect("the fork's session file")).unwrap();
        assert!(copy.contains("remember PINEAPPLE"));
        assert!(copy.contains("parentSession"));
        let _ = std::fs::remove_dir_all(&d);
    }
}
