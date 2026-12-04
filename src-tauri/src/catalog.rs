//! Every agent CLI Maestro knows, in one place: how to find, install, version-check and log in to it, which
//! runtimes run it, and what it supports. The frontend gets this list (`agent_catalog`) instead of keeping its own;
//! detection (`cli.rs`) and launching (`agent.rs`, `antigravity.rs`) read it from here.

use serde::Serialize;

/// How an agent can be run: its real TUI in a terminal (`Pty`, always the fallback), or an ACP adapter for the
/// chat (`Acp`, acp_runtime.rs).
#[derive(Serialize, Clone, Copy, PartialEq, Debug)]
#[serde(rename_all = "camelCase")]
pub enum Runtime {
    Pty,
    Acp,
}

/// How the settings' setup terminal gets the CLI.
#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Install {
    Npm { package: &'static str },
    /// not on npm: the user installs it from this page
    Guide { url: &'static str, text: &'static str },
}

/// How one agent's ACP differs from the others' (acp_runtime.rs; Orca keeps the same split as "ACP dialects").
#[derive(Serialize, Clone, Copy, PartialEq, Debug)]
#[serde(rename_all = "camelCase")]
pub enum Dialect {
    /// Claude Code through `claude-agent-acp`: its transcript, its config's trust, `_meta.claudeCode` options
    Claude,
    /// `agy acp`: its own transcript (the session id is the conversation's), the brief as `_meta.systemPrompt`
    Antigravity,
    /// `opencode acp`: no transcript Maestro reads, so Maestro keeps its own record of the session (acp_log.rs);
    /// the brief and the permissions go in `OPENCODE_CONFIG_CONTENT` (opencode.rs)
    OpenCode,
}

impl Dialect {
    /// The session's durable record is Maestro's own log of the ACP stream (acp_log.rs), not the CLI's transcript.
    pub fn own_log(self) -> bool {
        self == Dialect::OpenCode
    }
}

/// The ACP adapter that would run the agent in the ACP runtime (findings of docs/architecture/acp-runtime-research.md).
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Acp {
    pub dialect: Dialect,
    /// Maestro's permission mode -> the session mode (or `mode` config option) the agent takes for it. Empty: the
    /// same ids. A mode missing here doesn't run under ACP (the terminal takes it), unless `bypass` covers it.
    pub modes: &'static [(&'static str, &'static str)],
    /// `bypassPermissions` for an agent with no such mode: this mode, with every permission prompt allowed by Maestro
    /// without a card
    pub bypass: Option<&'static str>,
    /// npm package of a translator process; None = the CLI is its own ACP server (`args`)
    pub package: Option<&'static str>,
    /// adapter version pinned for the managed install
    pub version: Option<&'static str>,
    pub args: &'static [&'static str],
    /// env var the adapter reads the user's CLI path from
    pub executable_env: Option<&'static str>,
    /// lowest CLI version known to work with the adapter
    pub min_version: &'static str,
    /// the script node runs, inside the package
    pub entry: &'static str,
    /// lowest Node.js the adapter runs on (its `engines.node`)
    pub node_min: &'static str,
    /// env var naming a folder with the adapter already installed (`node_modules/<package>`), used instead of the
    /// managed install (development and tests)
    pub dev_dir_env: Option<&'static str>,
}

/// Where the login state is read from, without running anything (`cli::logged_in`).
#[derive(Clone, Copy, Debug)]
pub enum Login {
    /// `~/.claude/.credentials.json`, `~/.claude.json`'s account, or API key / cloud provider env
    Claude,
    /// `~/.codex/auth.json` or `OPENAI_API_KEY`
    Codex,
    /// agy's token: Windows Credential Manager `gemini:antigravity`, elsewhere `antigravity-oauth-token`
    Antigravity,
    /// nothing to check: OpenCode runs its free models with no login (`opencode auth login` adds providers)
    None,
    /// pi: a provider in `~/.pi/agent/auth.json`, or a provider's API key in the environment
    Pi,
}

/// Where the chat's `/` menu comes from, beyond `slash_builtins`.
#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Slash {
    /// `.claude/commands/**/*.md` and `.claude/skills/*/SKILL.md`, worktree and home (`commands::list`)
    Claude,
    None,
}

/// Models offered for `--model` and the chat's `/model` list (`agent_models`).
pub enum Models {
    /// asked from the CLI: `<bin> <args>` prints one `id<TAB>label` per line
    Command(&'static [&'static str]),
    /// Claude Code's own list with the names it gives them ("Opus 5.5"), asked over its control channel
    /// (`claude::models`); this (alias, name) list when it can't answer
    Claude(&'static [(&'static str, &'static str)]),
    /// Codex's `model/list`, asked from a short-lived `codex app-server` (`codex::models`)
    Codex,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Features {
    /// permission prompts come to the chat as cards (a `PermissionRequest` hook, approval.rs)
    pub approval_hook: bool,
    /// pasted images reach the model (not wired in Maestro's chat yet)
    pub image_input: bool,
    /// the same conversation continues after a restart
    pub session_resume: bool,
    /// `/model` in chat opens Maestro's model list instead of the TUI's picker
    pub model_command: bool,
    /// can answer one-off questions for the assistant model (summaries): its default model, "" = the CLI's own
    pub assistant: Option<&'static str>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentDef {
    pub id: &'static str,
    pub name: &'static str,
    /// file name under `src/assets/agents/`
    pub logo: &'static str,
    /// executable name, looked up on PATH (Windows: `.exe`, then `.cmd`/`.bat`)
    pub bin: &'static str,
    /// where it is usually installed, relative to home: searched after PATH, which may be stale or bare
    #[serde(skip)]
    pub dirs: &'static [&'static str],
    pub install: Install,
    /// what the setup terminal runs once it's installed, so login and first-run screens happen there
    pub login_cmd: &'static str,
    /// runtimes Maestro can run it in now; empty = not launchable yet ("준비 중")
    pub runtimes: &'static [Runtime],
    pub acp: Option<Acp>,
    #[serde(skip)]
    pub version_args: &'static [&'static str],
    /// lowest version the PTY runtime works with (flags and hooks it passes); None = not gated
    pub min_version: Option<&'static str>,
    #[serde(skip)]
    pub login: Login,
    /// lowercase text in the TUI's startup output that means it wants a login (or its first-run setup) first
    #[serde(skip)]
    pub login_hints: &'static [&'static str],
    #[serde(skip)]
    pub slash: Slash,
    /// (name, description, note) of its own commands worth offering in chat
    #[serde(skip)]
    pub slash_builtins: &'static [(&'static str, &'static str, Option<&'static str>)],
    #[serde(skip)]
    pub models: Option<Models>,
    /// permission modes (`AgentMeta::permission_mode`) it takes, in the order the pickers list them
    /// (docs/features/ui/terms.md "권한 모드")
    pub permission_modes: &'static [&'static str],
    /// reasoning levels (`AgentMeta::effort`) it takes, lowest first; empty = it has no such setting
    pub efforts: &'static [&'static str],
    pub features: Features,
}

const OPENS_IN_CLI: Option<&str> = Some("터미널에서 열려요");

/// Claude Code's `--permission-mode` values Maestro offers. `default` (매번 묻기) is still taken by 2.1.302, whose
/// help lists it as `manual`.
const CLAUDE_MODES: &[&str] = &["default", "acceptEdits", "auto", "bypassPermissions", "plan"];

/// The order is the frontend's (pickers, settings tiles); the first is the fallback default.
pub static AGENTS: [AgentDef; 5] = [
    AgentDef {
        id: "claude-code",
        name: "Claude Code",
        logo: "claude-code.svg",
        bin: "claude",
        // native installer, its old local install, npm's default global prefix on Windows
        dirs: &[".local/bin", ".claude/local", ".claude/local/node_modules/.bin", "AppData/Roaming/npm"],
        install: Install::Npm { package: "@anthropic-ai/claude-code" },
        login_cmd: "claude",
        runtimes: &[Runtime::Pty, Runtime::Acp],
        acp: Some(Acp {
            dialect: Dialect::Claude,
            modes: &[],
            bypass: None,
            package: Some("@agentclientprotocol/claude-agent-acp"),
            version: Some("0.102.0"),
            args: &[],
            executable_env: Some("CLAUDE_CODE_EXECUTABLE"),
            min_version: "2.1.226", // Paradev acpCatalogue.ts, checked against adapter 0.85.0
            entry: "dist/index.js",
            node_min: "22.0.0", // engines.node of 0.102.0
            dev_dir_env: Some("MAESTRO_ACP_CLAUDE_DIR"),
        }),
        version_args: &["--version"],
        // PermissionRequest hook 2.0.45, its "always allow" permission updates 2.0.54 (Claude Code changelog)
        min_version: Some("2.0.54"),
        login: Login::Claude,
        login_hints: &["select login method", "choose the text style", "please run /login", "invalid api key", "not logged in"],
        slash: Slash::Claude,
        // Ones that open a picker or dialog only work in the terminal.
        slash_builtins: &[
            ("add-dir", "작업 폴더 추가", None),
            ("agents", "서브에이전트 관리", OPENS_IN_CLI),
            ("clear", "대화 지우고 새로 시작", Some("새 세션이 시작돼 Chat 보기가 이어지지 않아요")),
            ("compact", "대화를 요약해 컨텍스트 줄이기", None),
            ("config", "설정", OPENS_IN_CLI),
            ("context", "컨텍스트 사용량 보기", None),
            ("cost", "이번 세션 비용·시간", None),
            ("doctor", "설치 상태 점검", OPENS_IN_CLI),
            ("help", "도움말", None),
            ("hooks", "훅 설정", OPENS_IN_CLI),
            ("init", "CLAUDE.md 만들기", None),
            ("mcp", "MCP 서버 관리", OPENS_IN_CLI),
            ("memory", "메모리 파일 편집", OPENS_IN_CLI),
            ("model", "모델 바꾸기", None),
            ("permissions", "권한 규칙", OPENS_IN_CLI),
            ("review", "변경 사항 리뷰", None),
            ("rewind", "이전 시점으로 되돌리기", OPENS_IN_CLI),
            ("security-review", "보안 리뷰", None),
            ("status", "버전·계정·모델 상태", OPENS_IN_CLI),
            ("usage", "사용량 한도", OPENS_IN_CLI),
        ],
        // the aliases Claude Code accepts for `--model` and `/model`
        // Which version an alias means depends on the installed CLI, so the list and its names are asked from it.
        // When it can't answer: the aliases under their family names, no version claimed. (No "default": the
        // pickers' own 기본, no `--model` at all, is that choice.)
        models: Some(Models::Claude(&[("opus", "Opus"), ("sonnet", "Sonnet"), ("haiku", "Haiku"), ("fable", "Fable")])),
        permission_modes: CLAUDE_MODES,
        // Claude Code's `--effort` levels
        efforts: &["low", "medium", "high", "xhigh", "max"],
        features: Features { approval_hook: true, image_input: false, session_resume: true, model_command: true, assistant: Some("haiku") },
    },
    AgentDef {
        id: "antigravity",
        name: "Antigravity",
        logo: "antigravity.svg",
        // ships with the Antigravity app (antigravity.google), replaced Gemini CLI for personal accounts in June 2026
        bin: "agy",
        dirs: &["AppData/Local/agy/bin", ".local/bin"],
        install: Install::Guide { url: "https://antigravity.google", text: "npm 패키지가 아니에요. 앱(antigravity.google)을 설치하면 함께 깔려요. 설치 후 다시 확인을 눌러 주세요." },
        login_cmd: "agy",
        runtimes: &[Runtime::Pty, Runtime::Acp],
        // agy speaks ACP itself from 1.5.0; 1.5.4 fixed resume dropping the mode and a hang on a second approval.
        // Its session modes (1.5.24): default, accept-edits, auto, plan; no bypass, so that one is auto with every
        // prompt allowed by Maestro.
        acp: Some(Acp {
            dialect: Dialect::Antigravity,
            modes: &[("acceptEdits", "accept-edits"), ("auto", "auto"), ("plan", "plan")],
            bypass: Some("auto"),
            package: None,
            version: None,
            args: &["acp"],
            executable_env: None,
            min_version: "1.5.4",
            entry: "",
            node_min: "",
            dev_dir_env: None,
        }),
        version_args: &["--version"],
        // `--mode auto` on Windows (agy changelog 1.4.4)
        min_version: Some("1.4.4"),
        login: Login::Antigravity,
        // shortcut: not seen in a real signed-out run yet
        login_hints: &["sign in with google", "please sign in", "not signed in", "login required"],
        // agy has its own commands and skills (`~/.gemini/...`), not read yet; Claude's must not show
        slash: Slash::None,
        slash_builtins: &[],
        models: Some(Models::Command(&["models"])),
        // agy has no "ask every time": a mode it doesn't know runs as accept-edits (antigravity.rs `argv`)
        permission_modes: &["acceptEdits", "auto", "bypassPermissions", "plan"],
        efforts: &[],
        features: Features { approval_hook: false, image_input: false, session_resume: true, model_command: false, assistant: Some("") },
    },
    AgentDef {
        id: "codex",
        name: "Codex",
        logo: "codex.svg",
        bin: "codex",
        // npm's global folder; the Codex desktop app's own copy (`bin/<build>/codex.exe`, newest build first)
        dirs: &["AppData/Roaming/npm", ".local/bin", "AppData/Local/OpenAI/Codex/bin/*"],
        install: Install::Npm { package: "@openai/codex" },
        login_cmd: "codex login",
        // the chat view through `codex app-server` (codex_runtime.rs), the CLI view its TUI (codex.rs `launch`)
        runtimes: &[Runtime::Acp, Runtime::Pty],
        acp: None,
        version_args: &["--version"],
        // `app-server` with thread/turn v2 and `turn/steer` (Orca's minimum is 0.136; 0.167 is what was run here)
        min_version: Some("0.136.0"),
        login: Login::Codex,
        login_hints: &["sign in with chatgpt", "not logged in"],
        slash: Slash::None,
        slash_builtins: &[],
        models: Some(Models::Codex),
        // no plan mode: Codex has no such thing (codex.rs `policy`)
        permission_modes: &["default", "acceptEdits", "auto", "bypassPermissions"],
        efforts: &["low", "medium", "high", "xhigh", "max"],
        features: Features { approval_hook: false, image_input: false, session_resume: true, model_command: false, assistant: None },
    },
    AgentDef {
        id: "opencode",
        name: "OpenCode",
        logo: "opencode.svg",
        bin: "opencode",
        // npm's global folder; its install script's `~/.opencode/bin`
        dirs: &["AppData/Roaming/npm", ".opencode/bin", ".local/bin"],
        install: Install::Npm { package: "opencode-ai" },
        login_cmd: "opencode auth login",
        // the chat view through `opencode acp` (acp_runtime.rs, with its own record: acp_log.rs), the CLI view its
        // TUI (opencode.rs)
        runtimes: &[Runtime::Pty, Runtime::Acp],
        // its modes are agents (the `mode` config option): build, plan. What it may do without asking comes from its
        // permission config, which Maestro sets per mode (opencode.rs `config`)
        acp: Some(Acp {
            dialect: Dialect::OpenCode,
            modes: &[("default", "build"), ("acceptEdits", "build"), ("bypassPermissions", "build"), ("plan", "plan")],
            bypass: None,
            package: None,
            version: None,
            args: &["acp"],
            executable_env: None,
            min_version: "1.0.0",
            entry: "",
            node_min: "",
            dev_dir_env: None,
        }),
        version_args: &["--version"],
        // `acp`, `--session`, `--agent`, `OPENCODE_CONFIG_CONTENT` (1.19.6 is what was run here)
        min_version: Some("1.0.0"),
        login: Login::None,
        login_hints: &[],
        // the `/` menu comes from the session's own command list (ACP)
        slash: Slash::None,
        slash_builtins: &[],
        // `opencode models`: one `provider/model` per line
        models: Some(Models::Command(&["models"])),
        permission_modes: &["default", "acceptEdits", "bypassPermissions", "plan"],
        efforts: &[],
        features: Features { approval_hook: false, image_input: false, session_resume: true, model_command: false, assistant: None },
    },
    AgentDef {
        id: "pi",
        name: "pi",
        logo: "pi.svg",
        bin: "pi",
        dirs: &["AppData/Roaming/npm", ".local/bin"],
        install: Install::Npm { package: "@mariozechner/pi-coding-agent" },
        // its TUI: `/login` there picks a provider
        login_cmd: "pi",
        // its TUI in the terminal; the chat view reads its session file (pi.rs). pi has a protocol of its own (`--mode
        // rpc`), not ACP: not run yet
        runtimes: &[Runtime::Pty],
        acp: None,
        version_args: &["--version"],
        // `--session`, `--append-system-prompt`, session format v3 (0.73.1 is what was run here)
        min_version: Some("0.70.0"),
        login: Login::Pi,
        login_hints: &["no api key found", "use /login"],
        slash: Slash::None,
        slash_builtins: &[],
        models: None,
        // pi never asks before a tool runs: it has no permission modes but this one
        permission_modes: &["bypassPermissions"],
        efforts: &[],
        features: Features { approval_hook: false, image_input: false, session_resume: true, model_command: false, assistant: None },
    },
];

pub fn get(id: &str) -> Option<&'static AgentDef> {
    AGENTS.iter().find(|a| a.id == id)
}

/// Like `get`, for code paths that start an agent.
/// A new worktree's branch prefix from agent `id`'s name: its first word, lower case ("Claude Code" → "claude").
pub fn branch_prefix(id: &str) -> String {
    let p: String = get(id).map_or("", |d| d.name).split_whitespace().next().unwrap_or("").to_lowercase().chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-').collect();
    if p.is_empty() { "agent".into() } else { p }
}

pub fn require(id: &str) -> Result<&'static AgentDef, String> {
    get(id).ok_or(format!("알 수 없는 에이전트: {id}"))
}

/// The checks a new or changed permission mode passes: a known agent, and a mode that agent takes. Used where the
/// user picks one (`create_agent`, `attach_agent`, `create_maestro`, `update_agent`) and by `create_worktree`, which
/// `maestro worktree create` goes through too (with its Maestro's mode mapped by `not_looser` first).
pub fn validate_permission(adapter_id: &str, mode: &str) -> Result<(), String> {
    let def = require(adapter_id)?;
    if mode.is_empty() {
        return Err("권한을 골라 주세요".into());
    }
    if !def.permission_modes.contains(&mode) {
        return Err(format!("{}에서는 쓸 수 없는 권한이에요: {mode}", def.name));
    }
    Ok(())
}

/// Permission modes from the strictest to the loosest: plan (no edits) < default (asks every time) < acceptEdits <
/// auto < bypassPermissions.
const STRICT_TO_LOOSE: &[&str] = &["plan", "default", "acceptEdits", "auto", "bypassPermissions"];

/// The mode a worker of agent `adapter_id` gets for its Maestro's `mode` (`maestro worktree create`): the same one
/// when it takes it, else the loosest one it takes that is still no looser (a claude `default` → agy's `plan`).
/// Never a looser one; Err when there is none, or the mode isn't known.
pub fn not_looser(adapter_id: &str, mode: &str) -> Result<&'static str, String> {
    let def = require(adapter_id)?;
    let rank = STRICT_TO_LOOSE.iter().position(|m| *m == mode).ok_or(format!("알 수 없는 권한이에요: {mode}"))?;
    STRICT_TO_LOOSE[..=rank]
        .iter()
        .rev()
        .find(|m| def.permission_modes.contains(m))
        .copied()
        .ok_or(format!("{}에는 {mode}보다 느슨하지 않은 권한이 없어요", def.name))
}

/// The agent a worktree gets when nothing else says which.
pub fn default_id() -> &'static str {
    AGENTS[0].id
}

impl AgentDef {
    /// It can run as an agent now: some runtime runs it (the terminal, its fallback; or a chat runtime of its own,
    /// Codex's)
    pub fn launchable(&self) -> bool {
        !self.runtimes.is_empty()
    }

    /// The ACP adapter it runs under, when ACP is one of its runtimes (not just researched).
    pub fn acp_adapter(&self) -> Option<&Acp> {
        self.acp.as_ref().filter(|_| self.runtimes.contains(&Runtime::Acp))
    }

    pub fn npm_package(&self) -> Option<&'static str> {
        match self.install {
            Install::Npm { package } => Some(package),
            Install::Guide { .. } => None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ids_unique_and_launchable_ones_have_a_floor() {
        let mut ids: Vec<_> = AGENTS.iter().map(|a| a.id).collect();
        ids.sort();
        ids.dedup();
        assert_eq!(ids.len(), AGENTS.len());
        assert_eq!(default_id(), "claude-code");
        for a in AGENTS.iter().filter(|a| a.launchable()) {
            assert!(a.min_version.is_some(), "{}", a.id);
            assert!(a.login_hints.iter().all(|h| *h == h.to_lowercase()), "{}", a.id);
        }
        // Codex: its chat runtime (codex_runtime.rs) and its TUI
        assert!(get("codex").is_some_and(|a| a.launchable() && a.runtimes.contains(&Runtime::Pty)));
        assert!(get(crate::antigravity::ID).is_some_and(|a| a.launchable())); // the PTY runtime's own branch

        assert!(require("nope").is_err());
        // Claude Code, Antigravity and OpenCode run under ACP; every agent can still fall back to its terminal
        let acp: Vec<_> = AGENTS.iter().filter(|a| a.acp_adapter().is_some()).map(|a| a.id).collect();
        assert_eq!(acp, ["claude-code", "antigravity", "opencode"]);
        // every Maestro mode with an ACP mode is one of its permission modes; bypass only where it has no such mode
        for (def, acp) in AGENTS.iter().filter_map(|a| a.acp_adapter().map(|acp| (a, acp))) {
            assert!(acp.modes.iter().all(|(m, _)| def.permission_modes.contains(m)), "{}", def.id);
            assert!(acp.bypass.is_none() || !acp.modes.iter().any(|(m, _)| *m == "bypassPermissions"), "{}", def.id);
        }
        assert!(AGENTS.iter().filter(|a| a.acp_adapter().is_some()).all(|a| a.launchable()));
    }

    #[test]
    fn permission_modes_are_per_agent() {
        assert!(validate_permission("claude-code", "default").is_ok());
        assert!(validate_permission("claude-code", "bypassPermissions").is_ok());
        assert!(validate_permission("antigravity", "acceptEdits").is_ok());
        // agy would run "default" as accept-edits without a word
        assert!(validate_permission("antigravity", "default").is_err());
        assert!(validate_permission("claude-code", "manual").is_err());
        assert!(validate_permission("claude-code", "").is_err());
        assert!(validate_permission("nope", "default").is_err());
        // every mode is one the pickers know (agents.tsx `PERMISSION_NAMES`)
        let known = ["default", "acceptEdits", "auto", "bypassPermissions", "plan"];
        assert!(AGENTS.iter().all(|a| !a.permission_modes.is_empty() && a.permission_modes.iter().all(|m| known.contains(m))));
        assert!(AGENTS.iter().all(|a| a.permission_modes.iter().all(|m| STRICT_TO_LOOSE.contains(m))));
    }

    #[test]
    fn a_worker_never_gets_a_looser_mode_than_its_maestro() {
        // taken as it is
        assert_eq!(not_looser("antigravity", "acceptEdits"), Ok("acceptEdits"));
        assert_eq!(not_looser("claude-code", "default"), Ok("default"));
        assert_eq!(not_looser("antigravity", "bypassPermissions"), Ok("bypassPermissions"));
        // agy has no "asks every time": the next stricter one, never accept-edits
        assert_eq!(not_looser("antigravity", "default"), Ok("plan"));
        assert_eq!(not_looser("antigravity", "plan"), Ok("plan"));
        assert!(not_looser("antigravity", "manual").is_err());
        assert!(not_looser("nope", "default").is_err());
    }

    #[test]
    fn slash_lists_are_per_agent() {
        assert!(get("claude-code").unwrap().slash_builtins.iter().any(|c| c.0 == "compact"));
        // Antigravity must not borrow Claude's commands
        let agy = get("antigravity").unwrap();
        assert!(agy.slash_builtins.is_empty() && agy.slash == Slash::None);
    }
}
