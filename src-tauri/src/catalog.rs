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

/// `windows` on Windows, else `unix`: a per-OS value in the catalog (const, so the catalog stays a constant).
pub const fn per_os(windows: &'static str, unix: &'static str, is_windows: bool) -> &'static str {
    if is_windows {
        windows
    } else {
        unix
    }
}

/// How the settings' setup terminal gets the CLI.
#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Install {
    Npm { package: &'static str },
    /// its own installer (an install script, uv): the PowerShell line on Windows, the sh line elsewhere; None = no
    /// installer for this OS, `text` and `url` guide instead
    Script { windows: Option<&'static str>, unix: Option<&'static str>, url: &'static str, text: &'static str },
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
    /// any other CLI that serves ACP itself, in the chat view only (acp_agent.rs): Maestro's own record, and the brief
    /// rides at the head of the session's first prompt (`acp_log::with_brief`), the one way every agent takes it
    Generic,
}

impl Dialect {
    /// The session's durable record is Maestro's own log of the ACP stream (acp_log.rs), not the CLI's transcript.
    pub fn own_log(self) -> bool {
        matches!(self, Dialect::OpenCode | Dialect::Generic)
    }
}

/// The ACP adapter that would run the agent in the ACP runtime (findings of docs/architecture/acp-runtime-research.md).
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Acp {
    pub dialect: Dialect,
    /// Maestro's permission mode -> the session mode (or `mode` config option) the agent takes for it. Empty: the
    /// same ids. A mode missing here doesn't run under ACP (the terminal takes it), unless `bypass` covers it. An
    /// empty id: no mode is set, the session runs as it starts (an agent with no modes, which asks every time).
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

/// A command that tells whether the agent is logged in by its exit code (`cli::login_check`).
#[derive(Clone, Copy, Debug)]
pub struct LoginCheck {
    /// the program: None = the agent's own CLI
    pub bin: Option<&'static str>,
    pub args: &'static [&'static str],
    /// a non-zero exit means logged out; false = only 0 counts (logged in), anything else stays unknown (the
    /// command covers one of several places the login can be, or its exit codes aren't documented)
    pub says_out: bool,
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
    /// logged in when one of these env vars is set or one of these files (relative to home) exists and isn't empty;
    /// neither: unknown (the agent may keep its login where Maestro doesn't read)
    Files { files: &'static [&'static str], env: &'static [&'static str] },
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
    /// pi's `--list-models` table (`pi::parse_models`): the providers it is logged in to
    Pi,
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
    /// a login check command, asked only when the files say nothing (a keyring); None = it has none
    #[serde(skip)]
    pub login_check: Option<LoginCheck>,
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

/// Where the Antigravity app keeps its own `agy` (relative to home): updated with the app, not by the CLI installer.
pub const AGY_APP_DIR: &str = "AppData/Local/agy/bin";

/// The order is the frontend's (pickers, settings tiles); the first is the fallback default.
pub static AGENTS: [AgentDef; 11] = [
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
        login_check: None,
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
        // winget's links (Google.AntigravityCLI) before the app's own copy, so a CLI installed from Settings wins over
        // an older one the app carries (also on the setup terminal's PATH); the install script's `~/.local/bin`
        dirs: &["AppData/Local/Microsoft/WinGet/Links", AGY_APP_DIR, ".local/bin"],
        install: Install::Script {
            windows: Some("winget install -e --id Google.AntigravityCLI --accept-source-agreements --accept-package-agreements"),
            unix: Some("curl -fsSL https://antigravity.google/cli/install.sh | bash"),
            url: "https://antigravity.google/docs/cli/install",
            text: "Antigravity CLI(agy)를 설치해요. 앱을 깔았다면 이미 있어요",
        },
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
        login_check: None,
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
        // `codex login status`: 0 logged in, 1 not (also with a keyring store)
        login_check: Some(LoginCheck { bin: None, args: &["login", "status"], says_out: true }),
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
        login_check: None,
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
        // the chat view runs `pi --mode rpc` (its own protocol, pi_runtime.rs), the CLI view its TUI; both keep the
        // same session file (pi.rs)
        runtimes: &[Runtime::Acp, Runtime::Pty],
        acp: None,
        version_args: &["--version"],
        // `--session`, `--append-system-prompt`, session format v3 (0.73.1 is what was run here)
        min_version: Some("0.70.0"),
        login: Login::Pi,
        login_check: None,
        login_hints: &["no api key found", "use /login"],
        slash: Slash::None,
        slash_builtins: &[],
        models: Some(Models::Pi),
        // pi never asks before a tool runs: it has no permission modes but this one
        permission_modes: &["bypassPermissions"],
        // `--thinking` / `set_thinking_level`
        efforts: &["off", "minimal", "low", "medium", "high", "xhigh"],
        features: Features { approval_hook: false, image_input: false, session_resume: true, model_command: false, assistant: None },
    },
    // ---- chat view only (acp_agent.rs): CLIs that serve ACP themselves, with Maestro's own record ----
    AgentDef {
        id: "copilot",
        name: "GitHub Copilot",
        logo: "copilot.svg",
        bin: "copilot",
        // npm's global folder; winget's links
        dirs: &["AppData/Roaming/npm", "AppData/Local/Microsoft/WinGet/Links"],
        install: Install::Npm { package: "@github/copilot" },
        login_cmd: "copilot login",
        runtimes: &[Runtime::Acp],
        // its session modes are URLs (bare `plan` is refused); allow-all is a flag or a config option, not a mode,
        // so 모두 허용 is the agent mode with every prompt allowed by Maestro
        acp: Some(Acp {
            dialect: Dialect::Generic,
            modes: &[("default", "https://agentclientprotocol.com/protocol/session-modes#agent"), ("plan", "https://agentclientprotocol.com/protocol/session-modes#plan")],
            bypass: Some("https://agentclientprotocol.com/protocol/session-modes#agent"),
            package: None,
            version: None,
            args: &["--acp", "--stdio"],
            executable_env: None,
            // `--acp` 0.0.397, session/load 0.0.410; allow_all and effort fixes 1.0.60
            min_version: "1.0.60",
            entry: "",
            node_min: "",
            dev_dir_env: None,
        }),
        version_args: &["--version"],
        min_version: Some("1.0.60"),
        // a token in the environment, else `copilot login`'s (Credential Manager, or config.json without a keychain)
        login: Login::Files { files: &[".copilot/config.json"], env: &["COPILOT_GITHUB_TOKEN", "GH_TOKEN", "GITHUB_TOKEN"] },
        // its OAuth token is in the keychain, which isn't read; the GitHub CLI's login is its last fallback, so
        // `gh auth status` 0 means logged in and anything else says nothing
        login_check: Some(LoginCheck { bin: Some("gh"), args: &["auth", "status"], says_out: false }),
        login_hints: &[],
        slash: Slash::None,
        slash_builtins: &[],
        // no list command: the session's `model` config option
        models: None,
        permission_modes: &["default", "bypassPermissions", "plan"],
        efforts: &[],
        features: Features { approval_hook: false, image_input: false, session_resume: true, model_command: false, assistant: None },
    },
    AgentDef {
        id: "grok",
        name: "Grok Build",
        logo: "grok.svg",
        // xAI's CLI (Cursor became Grok Build in Nov 2026; its 2.x CLI installs as `grok` too)
        bin: "grok",
        dirs: &[".grok/bin", "AppData/Roaming/npm"],
        install: Install::Script {
            windows: Some("irm https://x.ai/cli/unified/install.ps1 | iex"),
            unix: None,
            url: "https://docs.grok.com/build/overview",
            text: "설치 방법은 docs.grok.com에 있어요",
        },
        login_cmd: "grok login",
        runtimes: &[Runtime::Acp],
        // modes default (asks as its own config says), plan, ask; 2.x may not list them, so 매번 묻기 sets none
        acp: Some(Acp {
            dialect: Dialect::Generic,
            modes: &[("default", ""), ("plan", "plan")],
            bypass: Some(""),
            package: None,
            version: None,
            args: &["agent", "stdio"],
            executable_env: None,
            // the ACP registry's pin
            min_version: "1.0.100",
            entry: "",
            node_min: "",
            dev_dir_env: None,
        }),
        version_args: &["--version"],
        min_version: Some("1.0.100"),
        login: Login::Files { files: &[".grok/auth.json"], env: &["XAI_API_KEY"] },
        login_check: None,
        login_hints: &[],
        slash: Slash::None,
        slash_builtins: &[],
        models: None,
        permission_modes: &["default", "bypassPermissions", "plan"],
        efforts: &[],
        features: Features { approval_hook: false, image_input: false, session_resume: true, model_command: false, assistant: None },
    },
    AgentDef {
        id: "kimi",
        name: "Kimi Code",
        logo: "kimi.svg",
        // Moonshot's Kimi Code CLI (the TypeScript one, `~/.kimi-code`; the archived Python kimi-cli is not it)
        bin: "kimi",
        // its installer's folder, npm's global folder
        dirs: &[".kimi-code/bin", "AppData/Roaming/npm"],
        install: Install::Npm { package: "@moonshot-ai/kimi-code" },
        login_cmd: "kimi login",
        runtimes: &[Runtime::Acp],
        // modes default (asks), plan, yolo (routine work without asking: Maestro's auto), auto (never asks)
        acp: Some(Acp {
            dialect: Dialect::Generic,
            modes: &[("default", "default"), ("auto", "yolo"), ("bypassPermissions", "auto"), ("plan", "plan")],
            bypass: None,
            package: None,
            version: None,
            args: &["acp"],
            executable_env: None,
            // `kimi acp` 0.9.0, Windows workspaces 0.14.1, API-key logins 0.28.1
            min_version: "0.29.0",
            entry: "",
            node_min: "",
            dev_dir_env: None,
        }),
        version_args: &["--version"],
        min_version: Some("0.29.0"),
        // an OAuth login in credentials/ (an API key in config.toml isn't read: unknown then)
        login: Login::Files { files: &[".kimi-code/credentials"], env: &[] },
        login_check: None,
        login_hints: &[],
        slash: Slash::None,
        slash_builtins: &[],
        models: None,
        permission_modes: &["default", "auto", "bypassPermissions", "plan"],
        efforts: &[],
        features: Features { approval_hook: false, image_input: false, session_resume: true, model_command: false, assistant: None },
    },
    AgentDef {
        id: "mistral-vibe",
        name: "Mistral Vibe",
        logo: "mistral-vibe.svg",
        // the ACP server is its own executable next to `vibe`
        bin: "vibe-acp",
        // uv's tool folder
        dirs: &[".local/bin"],
        install: Install::Script {
            windows: Some("uv tool install --python 3.14 mistral-vibe"),
            unix: Some("uv tool install --python 3.14 mistral-vibe"),
            url: "https://docs.mistral.ai/vibe/code/cli/install-setup",
            text: "uv가 필요해요(docs.astral.sh/uv)",
        },
        login_cmd: "vibe-acp --setup",
        runtimes: &[Runtime::Acp],
        // its modes are its approval policies (3.1.4): ask, accept-edits, smart-approve, auto-approve. No plan mode.
        acp: Some(Acp {
            dialect: Dialect::Generic,
            modes: &[("default", "ask"), ("acceptEdits", "accept-edits"), ("auto", "smart-approve"), ("bypassPermissions", "auto-approve")],
            bypass: None,
            package: None,
            version: None,
            args: &[],
            executable_env: None,
            min_version: "3.1.4",
            entry: "",
            node_min: "",
            dev_dir_env: None,
        }),
        version_args: &["--version"],
        min_version: Some("3.1.4"),
        // the key in the environment or ~/.vibe/.env, or a browser sign-in (a key kept in the keyring isn't read)
        login: Login::Files { files: &[".vibe/.env", ".vibe/oidc_tokens.json"], env: &["MISTRAL_API_KEY"] },
        login_check: None,
        login_hints: &[],
        slash: Slash::None,
        slash_builtins: &[],
        models: None,
        permission_modes: &["default", "acceptEdits", "auto", "bypassPermissions"],
        efforts: &[],
        features: Features { approval_hook: false, image_input: false, session_resume: true, model_command: false, assistant: None },
    },
    AgentDef {
        id: "droid",
        name: "Factory Droid",
        logo: "droid.svg",
        bin: "droid",
        // its Windows installer's `~/bin`, the shell one's `~/.local/bin`, npm's global folder
        dirs: &["bin", ".local/bin", "AppData/Roaming/npm"],
        install: Install::Npm { package: "droid" },
        // no login subcommand: `/login` in its TUI
        login_cmd: "droid",
        runtimes: &[Runtime::Acp],
        // its autonomy is a config option whose ids differ between reports, and an ACP session starts at its highest:
        // only 모두 허용 is offered, its session as it starts with every prompt allowed by Maestro
        acp: Some(Acp {
            dialect: Dialect::Generic,
            modes: &[],
            bypass: Some(""),
            package: None,
            version: None,
            args: &["exec", "--output-format", "acp"],
            executable_env: None,
            // sessions leaked into each other before 1.12.1
            min_version: "1.12.1",
            entry: "",
            node_min: "",
            dev_dir_env: None,
        }),
        version_args: &["--version"],
        min_version: Some("1.12.1"),
        login: Login::Files { files: &[".factory/auth.v2.keyring", ".factory/auth.v2.file", ".factory/auth.json"], env: &["FACTORY_API_KEY"] },
        login_check: None,
        login_hints: &[],
        slash: Slash::None,
        slash_builtins: &[],
        models: None,
        permission_modes: &["bypassPermissions"],
        efforts: &[],
        features: Features { approval_hook: false, image_input: false, session_resume: true, model_command: false, assistant: None },
    },
    AgentDef {
        id: "hermes",
        name: "Hermes Agent",
        logo: "hermes.svg",
        bin: "hermes",
        // its installer's launcher folder (Windows), else pipx/uv's
        dirs: &["AppData/Local/hermes/bin", ".local/bin"],
        install: Install::Script {
            windows: Some("iex (irm https://raw.githubusercontent.com/NousResearch/hermes-agent/main/scripts/install.ps1)"),
            unix: Some("curl -fsSL https://raw.githubusercontent.com/NousResearch/hermes-agent/main/scripts/install.sh | bash"),
            url: per_os("https://hermes-agent.nousresearch.com/docs/user-guide/windows-native", "https://hermes-agent.nousresearch.com/docs", cfg!(windows)),
            text: "설치 방법은 hermes-agent.nousresearch.com에 있어요",
        },
        login_cmd: "hermes setup",
        runtimes: &[Runtime::Acp],
        // its modes govern file edits only (default asks, accept_edits, dont_ask); shell commands ask when it finds
        // them dangerous. 모두 허용 = dont_ask with every prompt allowed by Maestro. No plan mode.
        acp: Some(Acp {
            dialect: Dialect::Generic,
            modes: &[("default", "default"), ("acceptEdits", "accept_edits")],
            bypass: Some("dont_ask"),
            package: None,
            version: None,
            args: &["acp"],
            executable_env: None,
            min_version: "0.20.0",
            entry: "",
            node_min: "",
            dev_dir_env: None,
        }),
        version_args: &["--version"],
        min_version: Some("0.20.0"),
        // a provider key in its .env or the environment, or an OAuth login in auth.json (Windows home
        // %LOCALAPPDATA%\hermes, elsewhere ~/.hermes)
        login: Login::Files {
            files: &["AppData/Local/hermes/auth.json", "AppData/Local/hermes/.env", ".hermes/auth.json", ".hermes/.env"],
            env: &["OPENROUTER_API_KEY", "OPENAI_API_KEY", "ANTHROPIC_API_KEY", "XAI_API_KEY", "GEMINI_API_KEY", "GOOGLE_API_KEY", "DEEPSEEK_API_KEY", "MISTRAL_API_KEY", "KIMI_API_KEY"],
        },
        // `hermes auth status` (its credential manager); exit codes aren't documented, so only 0 counts
        login_check: Some(LoginCheck { bin: None, args: &["auth", "status"], says_out: false }),
        login_hints: &[],
        slash: Slash::None,
        slash_builtins: &[],
        models: None,
        permission_modes: &["default", "acceptEdits", "bypassPermissions"],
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
            _ => None,
        }
    }

    /// The line the setup terminal installs it with on this OS: npm, or its own installer (PowerShell on Windows).
    pub fn install_line(&self, windows: bool) -> Option<String> {
        match self.install {
            Install::Npm { package } => Some(format!("npm install -g {package}")),
            Install::Script { windows: w, unix: u, .. } => (if windows { w } else { u }).map(str::to_string),
        }
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn install_hints_follow_the_os() {
        assert_eq!(super::per_os("win", "unix", true), "win");
        assert_eq!(super::per_os("win", "unix", false), "unix");
        // off Windows nothing asks for PowerShell: no installer line (checked on every OS), and no hint text
        let powershell = |t: &str| ["PowerShell", "irm ", "iex"].iter().any(|w| t.contains(w));
        for a in super::AGENTS.iter() {
            if let Some(line) = a.install_line(false) {
                assert!(!powershell(&line), "{}: {line}", a.id);
            }
            if let super::Install::Script { text, .. } = &a.install {
                assert!(cfg!(windows) || !powershell(text), "{}: {text}", a.id);
            }
        }
    }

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
        // Claude Code, Antigravity, OpenCode and the chat-only ones run under ACP
        let acp: Vec<_> = AGENTS.iter().filter(|a| a.acp_adapter().is_some()).map(|a| a.id).collect();
        assert_eq!(acp, ["claude-code", "antigravity", "opencode", "copilot", "grok", "kimi", "mistral-vibe", "droid", "hermes"]);
        // every Maestro mode with an ACP mode is one of its permission modes; bypass only where it has no such mode
        for (def, acp) in AGENTS.iter().filter_map(|a| a.acp_adapter().map(|acp| (a, acp))) {
            assert!(acp.modes.iter().all(|(m, _)| def.permission_modes.contains(m)), "{}", def.id);
            assert!(acp.bypass.is_none() || !acp.modes.iter().any(|(m, _)| *m == "bypassPermissions"), "{}", def.id);
        }
        assert!(AGENTS.iter().filter(|a| a.acp_adapter().is_some()).all(|a| a.launchable()));
        // an agent with no terminal has a chat that runs every mode it lists
        for def in AGENTS.iter().filter(|a| !a.runtimes.contains(&Runtime::Pty)) {
            if def.id == "codex" {
                continue;
            }
            let acp = def.acp_adapter().unwrap();
            assert!(def.permission_modes.iter().all(|m| acp.modes.iter().any(|(x, _)| x == m) || (*m == "bypassPermissions" && acp.bypass.is_some())), "{}", def.id);
        }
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
