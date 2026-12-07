//! OpenCode (`opencode`) under the PTY runtime (its TUI, the CLI view) and what both runtimes give it. Its chat view
//! is `opencode acp` (acp_runtime.rs); OpenCode keeps its sessions in its own database, so the chat's record is
//! Maestro's log of the ACP stream (acp_log.rs), and that is what `transcript` points at. A turn typed in the TUI
//! reaches that log when the chat view opens the session again (`session/load` replays it).
//!
//! Maestro's brief and what OpenCode may do without asking go in `OPENCODE_CONFIG_CONTENT`, which OpenCode merges
//! over the user's own config: the brief as an `instructions` file outside the worktree (nothing to commit by
//! mistake), and a `permission` block for the permission mode. Docs: docs/features/agents/agent-adapters.md.

use crate::acp_log::{self, AcpLogNormalizer};
use crate::agent::{system_brief, AgentMeta, Files};
use crate::catalog::AgentDef;
use crate::runtime::{Launch, LaunchCtx, PtyAgent};
use crate::transcript::Normalize;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

pub const ID: &str = "opencode";

pub struct OpenCodeAgent;
pub static OPENCODE: OpenCodeAgent = OpenCodeAgent;

/// What OpenCode may do without asking, per Maestro's permission mode: `ask` makes it send a permission prompt (an
/// approval card). Plan runs OpenCode's read-only `plan` agent, which asks for the rest.
pub fn permission(mode: &str) -> Value {
    let (edit, bash, web) = match mode {
        "bypassPermissions" => ("allow", "allow", "allow"),
        "acceptEdits" => ("allow", "ask", "ask"),
        _ => ("ask", "ask", "ask"),
    };
    json!({ "edit": edit, "bash": bash, "webfetch": web })
}

/// The config merged over the user's: the brief file as instructions, the permissions for `mode`.
pub fn config(mode: &str, brief: &Path) -> Value {
    json!({ "instructions": [brief.to_string_lossy()], "permission": permission(mode) })
}

/// Writes the brief where OpenCode reads it (next to the agent's meta, outside the worktree) and gives the env var.
pub fn env(home: &Path, meta: &AgentMeta, files: &Files, worktree: &str) -> Result<Vec<(String, String)>, String> {
    let dir = files.meta.with_extension("brief");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let brief = dir.join("AGENTS.md");
    std::fs::write(&brief, system_brief(home, meta, worktree)).map_err(|e| e.to_string())?;
    Ok(vec![("OPENCODE_CONFIG_CONTENT".into(), config(&meta.permission_mode, &brief).to_string())])
}

/// The TUI's command line: the session it continues, the model (`provider/model`), the plan agent.
pub fn argv(exe: Vec<String>, permission_mode: &str, session: Option<&str>, model: Option<&str>) -> Vec<String> {
    let mut a = exe;
    if let Some(id) = session {
        a.extend(["--session".into(), id.into()]);
    }
    if let Some(m) = model.filter(|m| !m.is_empty()) {
        a.extend(["--model".into(), m.into()]);
    }
    if permission_mode == "plan" {
        a.extend(["--agent".into(), "plan".into()]);
    }
    a
}

impl PtyAgent for OpenCodeAgent {
    fn id(&self) -> &'static str {
        ID
    }

    fn launch(&self, ctx: &LaunchCtx, meta: &mut AgentMeta, files: &Files, exe: Vec<String>) -> Result<Launch, String> {
        let env = env(ctx.home, meta, files, ctx.worktree)?;
        let id = meta.cli_session_id.clone();
        let argv = argv(exe, &meta.permission_mode, id.as_deref(), meta.model.as_deref());
        Ok(Launch { argv, transcript: id.as_ref().map(|id| acp_log::path(ctx.home, ID, id)), resumed: id.is_some(), env })
    }

    fn transcript(&self, home: &Path, _cwd: &str, id: &str) -> PathBuf {
        acp_log::path(home, ID, id)
    }

    fn normalizer(&self) -> Box<dyn Normalize> {
        Box::new(AcpLogNormalizer::default())
    }

    fn preview(&self, def: &AgentDef, permission_mode: &str, model: Option<&str>) -> Vec<String> {
        argv(vec![def.bin.into()], permission_mode, None, model)
    }

    fn summarize(&self, _exe: Vec<String>, _system: &str, _input: &str, _model: &str) -> Result<String, String> {
        Err("OpenCode로는 요약하지 않아요".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_mode_sets_what_it_asks_for_and_the_tui_flags() {
        assert_eq!(permission("default"), json!({ "edit": "ask", "bash": "ask", "webfetch": "ask" }));
        assert_eq!(permission("acceptEdits")["edit"], "allow");
        assert_eq!(permission("acceptEdits")["bash"], "ask");
        assert_eq!(permission("bypassPermissions"), json!({ "edit": "allow", "bash": "allow", "webfetch": "allow" }));
        let c = config("plan", Path::new("C:/m/a.brief/AGENTS.md"));
        assert_eq!(c["instructions"][0], "C:/m/a.brief/AGENTS.md");
        assert_eq!(c["permission"]["edit"], "ask");
        assert_eq!(argv(vec!["opencode".into()], "plan", Some("ses_1"), Some("opencode/big-pickle")), ["opencode", "--session", "ses_1", "--model", "opencode/big-pickle", "--agent", "plan"]);
        assert_eq!(argv(vec!["opencode".into()], "default", None, Some("")), ["opencode"]);
    }
}
