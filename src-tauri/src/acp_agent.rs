//! Agents that run in the chat view only, over the ACP their CLI serves itself (catalog `Dialect::Generic`): GitHub
//! Copilot CLI, Grok Build, Kimi CLI, Mistral Vibe, Factory Droid, Hermes Agent. They have no terminal view yet, so
//! the PTY side of them is only where their chat's record is read from: Maestro's own log of the ACP stream
//! (acp_log.rs). The brief rides at the head of a new session's first prompt (`acp_log::with_brief`), the one way
//! every ACP agent takes it. Docs: docs/features/agents/agent-adapters.md "채팅 전용 ACP 에이전트".

use crate::acp_log::{self, AcpLogNormalizer};
use crate::agent::{AgentMeta, Files};
use crate::catalog::AgentDef;
use crate::runtime::{Launch, LaunchCtx, PtyAgent};
use crate::transcript::Normalize;
use std::path::{Path, PathBuf};

pub struct AcpAgent {
    id: &'static str,
}

/// The catalog ids served here, in the catalog's order.
static AGENTS: [AcpAgent; 6] = [
    AcpAgent { id: "copilot" },
    AcpAgent { id: "grok" },
    AcpAgent { id: "kimi" },
    AcpAgent { id: "mistral-vibe" },
    AcpAgent { id: "droid" },
    AcpAgent { id: "hermes" },
];

pub fn get(id: &str) -> Option<&'static AcpAgent> {
    AGENTS.iter().find(|a| a.id == id)
}

impl PtyAgent for AcpAgent {
    fn id(&self) -> &'static str {
        self.id
    }

    /// Never a terminal: reached only when the chat runtime couldn't start, so it says why to look in settings.
    fn launch(&self, ctx: &LaunchCtx, _meta: &mut AgentMeta, _files: &Files, _exe: Vec<String>) -> Result<Launch, String> {
        Err(format!("{}은(는) 채팅 보기(ACP)로만 열려요. 채팅 런타임을 시작하지 못했어요. 설정 → 에이전트에서 상태와 로그인을 확인해 주세요", ctx.def.name))
    }

    fn transcript(&self, home: &Path, _cwd: &str, id: &str) -> PathBuf {
        acp_log::path(home, self.id, id)
    }

    fn normalizer(&self) -> Box<dyn Normalize> {
        Box::new(AcpLogNormalizer::default())
    }

    /// The command its chat runs (settings shows it): the CLI and its ACP arguments.
    fn preview(&self, def: &AgentDef, _permission_mode: &str, _model: Option<&str>) -> Vec<String> {
        let mut a = vec![def.bin.to_string()];
        a.extend(def.acp.as_ref().map_or(&[][..], |acp| acp.args).iter().map(|s| s.to_string()));
        a
    }

    fn summarize(&self, _exe: Vec<String>, _system: &str, _input: &str, _model: &str) -> Result<String, String> {
        Err("이 에이전트로는 요약하지 않아요".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::catalog::{self, Dialect, Runtime};

    #[test]
    fn every_generic_agent_is_chat_only_and_served_here() {
        let generic: Vec<_> = catalog::AGENTS.iter().filter(|a| a.acp.as_ref().is_some_and(|acp| acp.dialect == Dialect::Generic)).collect();
        assert_eq!(generic.iter().map(|a| a.id).collect::<Vec<_>>(), AGENTS.iter().map(|a| a.id).collect::<Vec<_>>());
        for def in generic {
            assert_eq!(def.runtimes, [Runtime::Acp], "{}", def.id);
            let acp = def.acp.as_ref().unwrap();
            assert!(acp.package.is_none(), "{}: serves ACP itself", def.id);
            assert!(std::ptr::eq(crate::runtime::pty_agent(def.id) as *const dyn PtyAgent as *const u8, get(def.id).unwrap() as *const AcpAgent as *const u8), "{}", def.id);
            assert!(get(def.id).unwrap().transcript(Path::new("/h"), "/w", "s").ends_with(format!("acp-log/{}/s.jsonl", def.id)));
            assert_eq!(get(def.id).unwrap().preview(def, "default", None)[0], def.bin);
        }
    }
}
