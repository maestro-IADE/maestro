---
title: 에이전트 종류와 카탈로그 (Claude Code, Antigravity, Codex, OpenCode, pi, 채팅 전용 ACP 에이전트 여섯)
area: agents
status: partial
files: [src-tauri/src/catalog.rs, src-tauri/src/cli.rs, src-tauri/src/agent.rs, src-tauri/src/antigravity.rs, src-tauri/src/opencode.rs, src-tauri/src/pi.rs, src-tauri/src/pi_runtime.rs, src-tauri/src/acp_agent.rs, src-tauri/src/acp_log.rs, src-tauri/src/acp_runtime.rs, src-tauri/src/acp_setup.rs, src/agents.tsx, src/main.tsx, src/assets/agents, src-tauri/src/runtime.rs, src-tauri/src/claude.rs, src/settings/agentState.ts, scripts/settings-check.ts]
related: [features/agents/chat-runtime.md, architecture/agent-runtime.md, architecture/agent-adapter-spec.md, features/agents/cli-install.md, features/agents/slash-commands.md, features/agents/answer-summaries.md, architecture/runtime-events.md]
updated: 2026-12-05
---

# 에이전트 종류와 카탈로그

## 요약

Maestro가 아는 에이전트는 Rust의 카탈로그(`catalog.rs` `AGENTS`) 한 곳에 정의돼요. 이름, 로고, 실행 파일, 설치 방법, 지원 런타임, ACP 어댑터, 최소 버전, 로그인 확인, 슬래시 명령, 모델, 기능 플래그가 다 여기 있고, 프런트는 `agent_catalog` 명령으로 받아 써요. 워크트리 에이전트로 쓸 수 있는 건 Claude Code(`claude`), Antigravity CLI(`agy`), Codex(`codex`), OpenCode(`opencode`), pi(`pi`), 그리고 채팅 보기로만 여는 GitHub Copilot(CLI), Grok Build, Kimi Code, Mistral Vibe, Factory Droid, Hermes Agent예요. 채팅 보기는 Claude Code·Antigravity·OpenCode가 ACP로(Claude는 어댑터, 나머지 둘은 CLI 자체), Codex가 자기 서버로, pi가 자기 rpc(`pi --mode rpc`)로 돌아요. → [Codex](codex.md), [pi 채팅 보기](pi-chat.md)

## 동작

| 에이전트 | id | 실행 파일 | 런타임 | 최소 버전 | 상태 |
|---|---|---|---|---|---|
| Claude Code | `claude-code` | `claude` | PTY | 2.0.54 | 채팅, CLI, 승인, 슬래시 명령, 모델 선택 다 돼요 |
| Antigravity | `antigravity` | `agy` | 채팅(`agy acp`, 1.5.4 이상), 터미널 | 1.4.4 | 채팅 보기에서 승인 카드와 슬래시 명령(세션이 주는 목록)이 돼요. 터미널 보기는 전처럼 승인 카드가 없어요 |
| Codex | `codex` | `codex` | 채팅(`codex app-server`), 터미널(Codex TUI) | 없음 | 상태는 훅 없이 rollout과 화면으로 알아요 → [Codex](codex.md) |
| OpenCode | `opencode` | `opencode` | 채팅(`opencode acp`), 터미널(TUI) | 1.0.0 | 로그인 없이 무료 모델로 돌아요. 채팅 기록은 Maestro가 직접 남겨요(아래 "자기 기록") |
| pi | `pi` | `pi` | 채팅(`pi --mode rpc`) + 터미널(TUI), 기록은 둘 다 세션 파일 | 0.70.0 | 도구를 묻지 않고 실행해서 권한 모드는 "모두 허용" 하나예요. 로그인(`/login`이나 제공자 API 키)이 있어야 답해요 |
| GitHub Copilot | `copilot` | `copilot` | 채팅만(`copilot --acp --stdio`) | 1.0.60 | 매번 묻기·모두 허용·계획. 로그인 `copilot login` |
| Grok Build | `grok` | `grok` | 채팅만(`grok agent stdio`) | 1.0.100 | 매번 묻기·모두 허용·계획. 로그인 `grok login` |
| Kimi Code | `kimi` | `kimi` | 채팅만(`kimi acp`) | 0.29.0 | 매번 묻기·자동·모두 허용·계획. 로그인 `kimi login` |
| Mistral Vibe | `mistral-vibe` | `vibe-acp` | 채팅만(`vibe-acp`) | 3.1.4 | 매번 묻기·수정 허용·자동·모두 허용. 로그인 `vibe-acp --setup` |
| Factory Droid | `droid` | `droid` | 채팅만(`droid exec --output-format acp`) | 1.12.1 | 모두 허용만. 로그인은 TUI(`droid`)의 `/login` |
| Hermes Agent | `hermes` | `hermes` | 채팅만(`hermes acp`) | 0.20.0 | 매번 묻기·수정 허용·모두 허용. 로그인 `hermes setup` |

- 에이전트 로고는 사이드바, 카드, 새 워크트리 창, 설정에 보여요(`src/assets/agents/`, 카탈로그의 `logo` 파일 이름). 로고 파일은 배경 없는 마크만 둬요(Antigravity는 앱이 함께 싣는 그라데이션 마크 `antigravity.svg`). 화면에서는 모든 에이전트 로고가 같은 어두운 둥근 사각형 타일(`#141518`, 모서리 28%) 위에 크기의 72%로 놓여요. 타일 안쪽에 얇은 불투명 회색 선(`#3a3c42`, 0.75px) 하나가 어두운 배경에서 경계를 잡아 주고, 밝은 배경에서는 검은 타일 자체가 드러나서 어느 테마·배경에서도 보여요(`AgentLogo`, styles.css `.agent-logo-tile`). 입력창의 둥근 닫기 버튼만 타일 없이 마크만 써요(`AgentLogo bare`).
- 설정에서 설치돼 있어도 끌 수 있어요(`disabledAgents`). 꺼진 에이전트는 새 워크트리에서 안 보여요.
- 고를 수 있는 조건(`agentUsable`): 런타임이 있고, 상태가 "준비됨" 또는 "로그인 필요"이고, 설정에서 끄지 않은 것. "설치 필요"와 "버전 낮음"은 막아요. "로그인 필요"는 파일로 추정한 거라 막지 않고 안내만 해요.

- **런타임:** Claude Code는 `runtimes: ["pty", "acp"]`예요. 채팅은 조건이 맞으면 ACP 어댑터(`claude-agent-acp@0.102.0`, `entry: dist/index.js`, `nodeMin: 22.0.0`, `devDirEnv: MAESTRO_ACP_CLAUDE_DIR`)로, 아니면 PTY로 돌아요. Antigravity와 OpenCode도 `runtimes: ["pty", "acp"]`인데 어댑터가 없어요(`package: None`): CLI가 스스로 ACP 서버라 `agy acp`, `opencode acp`를 바로 띄워요(아래 "CLI 자체 ACP"). pi는 `["acp", "pty"]`이고 Codex처럼 채팅이 자기 런타임(`pi_runtime.rs`)이에요. Codex는 `runtimes: ["acp", "pty"]`이고 `acp`는 없어요. 채팅은 ACP 어댑터가 아니라 자기 채팅 런타임(`codex_runtime.rs`)으로, 터미널은 PTY 런타임으로 돌아요. `AgentDef::acp_adapter()`가 `runtimes`에 `acp`가 있을 때만 어댑터를 줘요. → [채팅 런타임](chat-runtime.md)

**CLI 자체 ACP (Antigravity, OpenCode)**
- 같은 ACP 런타임(`acp_runtime.rs`)이 돌리고, 에이전트마다 다른 점은 카탈로그의 `Acp::dialect`(`Claude` | `Antigravity` | `OpenCode`, Orca의 "ACP dialect"와 같은 나눔)에 따라요.
  - 브리프: Claude는 `_meta.systemPrompt.append` + `_meta.claudeCode.options`, Antigravity는 `_meta.antigravity.systemPrompt.append`(agy가 `initialize`에서 그렇게 받는다고 알려요. 2026-12-10까지는 `_meta.systemPrompt.append`로 보내서 agy 1.5.27이 브리프를 통째로 못 받았어요), OpenCode는 `_meta` 없이 설정으로(아래).
  - 폴더 신뢰: Claude만 Claude 설정의 신뢰를 읽어요. 나머지는 Maestro의 프로젝트 신뢰(`project::trusted_in`)나 이 에이전트의 `acpTrusted`예요.
  - 생각 수준(`effortLevel` 설정 층)은 Claude만이에요.
  - 모델: 세션이 모델을 받지 않아도 Claude가 아니면 그 에이전트의 모델로 그냥 돌아요(Claude는 전처럼 터미널로 돌아가요).
- 권한 모드는 `Acp::modes`로 그 에이전트의 세션 모드에 맞춰요. 세션이 `modes`를 주면 `session/set_mode`, 없으면 `mode` 설정 옵션(`session/set_config_option`, OpenCode)이에요. 맞출 수 없는 모드면 전처럼 터미널로 돌아가요(`ModeRejected`).
  - Antigravity: acceptEdits → `accept-edits`, auto → `auto`, plan → `plan`. `bypassPermissions`는 agy ACP에 없어서 `auto`로 열고 권한 질문을 Maestro가 카드 없이 한 번씩 허용해요(`Acp::bypass`, `auto_allow`).
  - OpenCode: plan → `plan` 에이전트, 나머지 → `build`. 무엇을 묻는지는 OpenCode 권한 설정으로 정해요(아래).
- 실행: `acp_setup::probe`가 Node·어댑터 대신 CLI(`cli::command`)와 그 버전만 봐요. 계획(`AcpPlan::native`)에 CLI 명령 줄 전체가 들어가고 `plan_command`가 그것을 띄워요. Claude용 환경 변수(`CLAUDE_*`)는 넘기지 않아요. 설정의 채팅 런타임 줄은 "준비됨 · CLI 자체 ACP · <버전>"이에요(`AcpStatus::native`).
- **OpenCode 설정:** `OPENCODE_CONFIG_CONTENT`(OpenCode가 사용자 설정 위에 합쳐요)에 `instructions`(브리프 파일: 에이전트 메타 옆 `<이름>.brief/AGENTS.md`, 워크트리 밖)와 `permission`을 넣어요(`opencode.rs` `config`). 매번 묻기·plan = 수정·명령·웹 모두 `ask`, 수정 허용 = 수정만 `allow`, 모두 허용 = 모두 `allow`. `ask`인 것은 ACP 권한 질문으로 와서 승인 카드가 돼요. 터미널 보기(TUI)도 같은 환경 변수로 띄워요(`Launch::env`).
- **자기 기록 (OpenCode):** OpenCode는 세션을 자기 데이터베이스에 둬서 Maestro가 읽을 파일이 없어요. 그래서 ACP 런타임이 세션에서 온 것을 `~/.maestro/acp-log/opencode/<세션>.jsonl`에 직접 적고(`acp_log.rs` `AcpLog`), 꼬리가 그것을 다른 에이전트의 기록처럼 읽어요(`AcpLogNormalizer`). 줄: `user`(보낼 때), `text`·`thinking`(블록이 끝날 때 한 덩어리로), `tool`(실행할 때, OpenCode가 명령을 호출 뒤에 주므로 그때까지 모은 입력으로), `tool_end`, `end`(프롬프트의 응답: 멈춘 까닭이나 오류). 다시 열 때(`session/load`)는 세션이 대화를 처음부터 다시 보내므로 기록을 비우고 그것으로 다시 써요. 그래서 TUI에서 한 턴도 다음에 채팅 보기를 열 때 들어와요.
- **채팅 전용 ACP 에이전트 (Copilot, Grok, Kimi, Vibe, Droid, Hermes):** CLI가 스스로 ACP 서버인 에이전트를 터미널 보기 없이 채팅 보기로만 넣었어요(`runtimes: [Acp]`, `Dialect::Generic`, `acp_agent.rs`). 프런트는 이미 있던 `chatOnly`로 보기 전환을 숨겨요. 고른 세 앱(Paseo, Orca, Paradev)이 모두 지원하고 ACP 공식 목록에도 있는 것들이에요.
  - 기록: OpenCode처럼 Maestro가 직접 남겨요(`acp-log/<id>/`). `PtyAgent`는 그 기록을 읽는 자리로만 있고(`AcpAgent`), 터미널로 띄우려 하면 채팅 런타임을 열지 못했다는 안내로 실패해요.
  - 브리프: 에이전트마다 받는 길이 달라(Grok `_meta.rules`, Copilot 지시 폴더 환경 변수, 나머지는 홈 폴더의 AGENTS.md 정도) 하나로 맞췄어요. 새 세션의 첫 프롬프트 머리에 `<maestro-brief>…</maestro-brief>`로 붙여 보내고(`acp_log::with_brief`), 채팅과 기록에는 사용자가 쓴 글만 남겨요(`without_brief`: 다시 열 때의 재생에서도 떼요).
  - 다시 열기: `session/load`를 못 하는 에이전트면(`loadSession` 없음) 오류 대신 새 세션으로 열어요(이 방언만).
  - 권한 모드: `Acp::modes`의 대상 id가 빈 문자열이면 모드를 바꾸지 않고 세션이 시작한 대로 둬요. "모두 허용"은 그 에이전트의 무묻기 모드가 있으면 그것(Kimi `auto`, Vibe `auto-approve`), 없으면 `bypass` 모드 + Maestro가 질문을 카드 없이 허용해요(Copilot `#agent`, Grok 그대로, Droid 그대로, Hermes `dont_ask`).
    - Copilot: 매번 묻기 `https://agentclientprotocol.com/protocol/session-modes#agent`, 계획 `…#plan`(모드 id가 URL이에요).
    - Grok: 매번 묻기는 모드를 바꾸지 않고(2.x가 모드 목록을 주는지 몰라서), 계획 `plan`.
    - Kimi: 매번 묻기 `default`, 자동 `yolo`(평범한 일은 묻지 않고 민감한 것만 물어요), 모두 허용 `auto`, 계획 `plan`.
    - Vibe: `ask`, `accept-edits`, `smart-approve`, `auto-approve`. 계획 모드는 3.0에서 없어졌어요.
    - Droid: 자율 수준이 설정 옵션이고 보고마다 id가 달라, 모두 허용만 둬요(ACP 세션이 가장 높은 수준으로 시작한다는 보고가 있어요).
    - Hermes: 모드는 파일 수정만 정해요(`default`, `accept_edits`, `dont_ask`). 명령은 위험하다고 볼 때만 물어요. 계획 모드는 없어요.
  - 로그인 확인(`Login::Files`): 환경 변수나 홈 아래 파일·폴더가 있으면 로그인돼 있다고 보고, 없으면 "모름"이에요(로그아웃으로 막지 않아요). 키링이나 설정 파일 안의 키는 읽지 않아서, 막으면 로그인한 사람도 못 쓰게 돼요. 로그인이 없으면 시작할 때 에이전트가 `authRequired`로 알려요.
  - 설치: npm 패키지가 있으면 설정의 설치 터미널(Copilot `@github/copilot`, Kimi `@moonshot-ai/kimi-code`, Droid `droid`), 아니면 안내 문구(Grok·Hermes는 PowerShell 설치 스크립트, Vibe는 `uv tool install`).
  - 모델 목록 명령이 있는 것이 없어 모델 고르기는 비어 있어요(세션의 `model` 설정 옵션은 아직 읽지 않아요).
- **pi:** 터미널 런타임(`pi.rs`)과 채팅 런타임(`pi_runtime.rs`)이 같은 세션 파일을 써요. 새 에이전트는 Maestro가 정한 세션 파일(`<pi 폴더>/sessions/--<경로>--/maestro_<id>.jsonl`, `PI_CODING_AGENT_DIR` 아니면 `~/.pi/agent`)을 `--session`으로 주고, pi가 그 자리에 새 세션을 써요. 다시 시작하면 같은 파일을 줘요. 브리프는 `--append-system-prompt <파일>`이에요. 채팅 보기는 그 파일을 `PiNormalizer`로 읽어요(사용자 메시지, 생각, 답, 도구 호출과 결과, 끝난 까닭). 채팅 보기의 프로세스는 `pi --mode rpc`예요. 모델 목록은 `pi --list-models`(`Models::Pi`), 생각 단계는 `--thinking`이에요. → [pi 채팅 보기](pi-chat.md)
- 로그인 확인: OpenCode는 확인할 것이 없어요(`Login::None`, 무료 모델). pi는 제공자 API 키 환경 변수나 `auth.json`에 제공자가 하나라도 있으면 로그인돼 있다고 봐요(값은 읽지 않아요).
- 모델 목록: `opencode models`(한 줄에 `provider/model`)도 읽어요. 탭 없는 줄은 공백이 없을 때만 id로 봐요(agy의 "Fetching…" 줄은 빼요).

## 구현

**카탈로그** (`catalog.rs`)
- `AgentDef` 필드:
  - `id`, `name`, `logo`, `bin`(실행 파일 이름), `dirs`(PATH 다음에 찾아볼 설치 폴더, 홈 기준)
  - `install`: `Npm { package }` 또는 `Script { windows, unix, url, text }`(자기 설치기: Antigravity winget·install.sh, Grok, Mistral Vibe, Hermes) → [설치와 로그인](cli-install.md)
  - `login_cmd`: 설치 터미널이 설치 뒤 실행하는 명령(`claude`, `agy`, `codex login`)
  - `runtimes`: 지금 실행할 수 있는 런타임. Claude Code는 `[Pty, Acp]`, Antigravity는 `[Pty]`. Codex는 `[Acp, Pty]`. 비어 있으면 실행 불가예요. `launchable()`은 런타임이 하나라도 있는지 봐요
  - `acp`: ACP 어댑터 정보(패키지, 고정 버전, 인자, 실행 파일 경로를 넘기는 env, CLI 최소 버전, `entry`, `node_min`, `dev_dir_env`). 근거는 `docs/architecture/acp-runtime-research.md`
  - `version_args`(`--version`), `min_version`
  - `login`: 로그인 확인 방법(`Login::Claude` / `Codex` / `Antigravity`), `login_check`: 파일로 모를 때 돌리는 확인 명령(Codex, Hermes, Copilot의 `gh`), `login_hints`: 시작 화면에서 로그인이 필요하다는 뜻의 글자(소문자)
  - `slash`(`Slash::Claude` / `None`), `slash_builtins`(이름, 설명, 안내)
  - `models`: `Fixed`(Claude 별칭 목록) 또는 `Command`(`agy models`)
  - `permission_modes`(프런트 `permissionModes`): 그 에이전트가 받는 권한 모드, 고르는 목록 순서대로. Claude Code `default, acceptEdits, auto, bypassPermissions, plan`, Antigravity `acceptEdits, auto, bypassPermissions, plan`("매번 묻기"가 없어요), Codex `default, acceptEdits, auto, bypassPermissions`(계획이 없어요). 이름과 설명은 [용어](../ui/terms.md) "권한 모드"
  - `features`: `approval_hook`, `image_input`, `session_resume`, `model_command`(채팅 `/model` 목록), `assistant`(보조 모델로 쓸 수 있으면 기본 모델, `""`는 CLI 기본값)
- `get(id)`, `require(id)`, `default_id()`(첫 항목, 다른 정보가 없을 때의 기본 에이전트), `launchable()`, `npm_package()`
- `validate_permission(adapter_id, mode)`: 카탈로그에 없는 에이전트("알 수 없는 에이전트"), 빈 모드("권한을 골라 주세요"), 그 에이전트의 `permission_modes`에 없는 모드("<이름>에서는 쓸 수 없는 권한이에요: <모드>")를 거절해요. 사용자가 고르는 곳(`create_agent`, `attach_agent`, `create_maestro`, `update_agent`)이 써요. `maestro worktree create`의 프로젝트 폴더 에이전트 권한 상속(control.rs)은 거치지 않아요
- 프런트로 넘기지 않는 필드(`dirs`, `login`, `login_hints`, `slash*`, `models`, `version_args`)는 `#[serde(skip)]`이에요.

**최소 버전 근거**
- Claude Code 2.0.54: `PermissionRequest` 훅이 2.0.45에 생겼고, 그 훅의 "항상 허용"(권한 갱신)이 2.0.54에 됐어요(Claude Code changelog, `~/.claude/cache/changelog.md`). `approval.rs`가 둘 다 써요.
- Antigravity 1.4.4: Windows에서 `--mode auto`가 이 버전에 생겼어요(`agy changelog`). `--add-dir`·`--conversation`이 언제 생겼는지는 확인 안 됨.
- 이 PC에서 확인한 버전: `claude` 2.1.302, `agy` 1.5.4.

**프런트** (`agents.tsx`, 2026-11-13에 `NewAgentDialog.tsx`에서 옮김)
- `AGENTS`: `loadAgents()`가 `agent_catalog`로 채워요. `main.tsx`가 첫 렌더 전에 기다려서, 이름·로고·선택 목록이 동기적으로 읽을 수 있어요.
- 화면은 `agentDef(id).runtimes.includes("acp")`로 채팅 런타임이 있는 에이전트를 알아요: Chat/CLI 전환이 `switch_runtime`을 거치고(AgentNode.tsx `useRuntimeSwitch`), 설정에 채팅 런타임 행이 생겨요(`ChatRuntimeRow`).
- `agentDef(id)`, `agentLabel(id)`, `agentLaunchable(id)`, `AgentLogo`(로고는 `import.meta.glob`으로 `src/assets/agents/*`를 읽어 카탈로그의 파일 이름으로 찾음), `STATUS_LABEL`, `agentUsable(id, cli, disabled)`, `PERMISSIONS`, `BranchSelect`. 사이드바·설정·카드·탭은 대화상자 파일이 아니라 `agents.tsx`를 가져와요
- 프런트에는 에이전트 id·이름·명령을 하드코딩하지 않아요. 예외는 설정 기본값 `assistantAgent: "claude-code"`(settings.ts) 하나예요.

**실행 파일과 실행** (`cli::command`)
- 실행할 때 이름(`claude`)이 아니라 찾은 경로로 실행해요. 찾는 방법은 `cli-install.md`에 있어요.
- npm `.cmd` shim 옆에 패키지의 `bin/<bin>.exe`가 있으면 그 exe를 바로 실행해요(Claude Code). 없으면 `cmd.exe /c call <shim>`이에요.
- 못 찾으면 시작하지 않고 "실행 파일을 찾지 못했어요"로 실패해요.
- `Agent::spawn`: 카탈로그에 없는 id → "알 수 없는 에이전트", 런타임이 없는 에이전트 → "아직 워크트리 에이전트로 실행할 수 없어요".

**PTY 에이전트:** CLI마다 다른 부분은 `PtyAgent` 트레이트(runtime.rs)예요: `launch`(argv, 세션, 브리프), `transcript`, `current_conversation`, `normalizer`(트랜스크립트 → 공통 이벤트), `preview`, `summarize`. `runtime::pty_agent(id)`가 고르고, `antigravity::ID`로 나누는 곳은 여기뿐이에요. → [에이전트 실행 방식](../../architecture/agent-runtime.md)

**Claude Code** (claude.rs `ClaudeAgent`, `argv`)
- `--permission-mode`, `--settings <승인 훅 파일>`, 시스템 브리프, `--model`을 넘겨요.
- `--permission-mode default`(매번 묻기): 이 PC의 `claude` 2.1.302에서 받아요(`claude --permission-mode default --version`이 통과, 모르는 값은 "Allowed choices are acceptEdits, auto, bypassPermissions, manual, dontAsk, plan"으로 거절). 도움말에는 `default` 대신 `manual`이 보이지만 `default`도 아직 받아요. 2026-11-13 확인. ACP 채팅은 어댑터가 광고한 모드에 없으면 `session/set_mode`를 하지 않고 터미널로 폴백해요(`modeRejected`).
- 세션은 `--session-id` / `--resume`으로 정해요. 그 세션의 트랜스크립트 파일이 있으면 `--resume`, 없으면 `--session-id`예요(Claude는 첫 메시지 때 파일을 만들어서, 파일이 없는 id를 `--resume`하면 실패해요).
- 트랜스크립트 위치: `CLAUDE_CONFIG_DIR`(없거나 비어 있으면 `~/.claude`)`/projects/<경로 슬러그>/<세션 id>.jsonl`(`claude::session_file`). 상대 경로인 `CLAUDE_CONFIG_DIR`는 워크트리 기준이에요. 슬러그는 경로의 UTF-16 단위마다 영문·숫자가 아니면 `-`예요(이모지는 `--`).
- Claude가 훅(SessionStart, Stop)의 `transcript_path`로 알려 준 위치를 meta `cliTranscript { sessionId, path }`에 남겨요(`Agent::note_transcript`, 바뀔 때만 써요). 다음 시작의 `--resume` 판단, 기록 다시 읽기(`runtime::transcript_path`), ACP의 `session/load` 판단은 이 위치를 먼저 보고, 파일이 없으면 계산한 위치를 봐요. 다른 세션 id의 기록은 쓰지 않아요. 그래서 200자를 넘어 Claude가 해시로 줄인 폴더도 터미널에서는 읽혀요.
- 실행 중 채팅(터미널 방식)은 훅이 알려 준 파일로 옮겨 읽어요(`LiveTail::retarget`). 아직 아무것도 읽지 않았고 새 파일도 비어 있으면 경로만 바꾸고, 아니면 그 파일로 새 epoch를 시작해요.
- 승인 훅 파일은 카탈로그 `features.approval_hook`(Claude만 `true`)을 Rust가 읽어서 써요.
- 트랜스크립트는 `ClaudeNormalizer`가 공통 이벤트로 바꿔요. `/clear` 뒤 새 세션을 따라가는 코드(SessionStart 훅)는 있지만 R3에서는 꺼 두었어요(`FOLLOW_SESSIONS`). 채팅은 처음 대화에 머물러요.

**Antigravity** (antigravity.rs `AgyAgent`)
- 데이터 폴더: `~/.gemini/antigravity-cli/`
- 권한 모드 매핑(`argv`). 카탈로그가 `default`를 받지 않아서 아래 넷만 와요:
  - `acceptEdits` → `--mode accept-edits`
  - `plan` → `--mode plan`
  - `auto` → `--mode auto`
  - `bypassPermissions` → `--dangerously-skip-permissions`
- 이어 하기는 `--conversation <id>`예요. agy는 대화 id를 미리 정할 수 없어요. 그래서 `cache/last_conversations.json`(작업 폴더 → 최근 대화)에서 워크트리 경로로 찾아요(`conversation_for`).
- `AgyNormalizer`가 `USER_INPUT` / `PLANNER_RESPONSE` / `GENERIC` / `SYSTEM_MESSAGE`를 Claude와 같은 공통 이벤트로 바꿔요. 생각만 있는 응답은 `thinking`으로 남기고, 모르는 단계는 `unknown`으로 담아요.
- 대화가 아직 없이 시작했으면 agy가 `last_conversations.json`에 기록하는 대로 그 대화를 가져와요(R3 전과 같아요). 그 뒤 더 최근 대화로 옮겨 가는 것은 따라가지 않아요(`FOLLOW_SESSIONS`, R3에서는 꺼짐).
- `GENERIC` 단계인데 기다리는 도구가 없으면 버리지 않고 `unknown`으로 담아요.
- 모델 목록은 카탈로그의 `Models::Command(["models"])`로 `agy models`에서 읽어요(`cli::models` → `agent_models`). Claude Code는 `Models::Claude`로 CLI에 직접 물어요(→ [슬래시 명령](slash-commands.md) "모델 목록").
- 시스템 브리프: agy에는 시스템 프롬프트 옵션이 없어요. 그래서 Claude와 같은 브리프(`system_brief`)를 `<meta>.brief/AGENTS.md`로 쓰고, 그 폴더를 `--add-dir`로 넘겨요. agy는 작업 공간 폴더의 `AGENTS.md`/`GEMINI.md`를 규칙으로 읽어요(`agy -p`로 확인, 2026-11-01). 워크트리 안에는 아무 파일도 안 생겨요.
- 요약용 호출(`ask`)은 임시 폴더에서 실행해요. 그래야 그 대화가 워크트리 대화로 잡히지 않아요.

**보조 모델** (agent.rs `summarize`·`play_title` → `assist` → `PtyAgent::summarize(exe, system, input, model)`, 시스템 프롬프트를 받아요: 답변 요약은 `SUMMARY_PROMPT`, 플레이 제목은 `PLAY_TITLE_PROMPT`): 카탈로그 `features.assistant`가 있는 에이전트만 돼요. 모델이 비어 있으면 그 기본 모델(Claude는 `haiku`)을 써요.

## 제약과 알려진 문제

- Codex의 터미널 보기는 훅이 없어서 승인 대기를 화면으로만 알아요. → [Codex](codex.md)
- Antigravity는 승인 훅이 없어서 권한 확인을 CLI 뷰에서 답해야 해요. `maestro` 명령 자동 허용 규칙도 넘기지 못해요.
- 브리프 규칙 폴더를 대화형 실행(TUI)에서 읽는지, 그 폴더에 신뢰 확인을 묻는지는 실제로 확인하지 않았어요. 확인한 건 `-p` 실행뿐이에요.
- Antigravity의 `login_hints`는 실제로 로그아웃된 상태에서 본 문구가 아니에요. 확인 안 됨.
- `maestro worktree create`의 도움말(`control.rs` `ROUTES`)에는 `--agent claude-code|antigravity|codex|opencode|pi|copilot|grok|kimi|mistral-vibe|droid|hermes`가 글자로 적혀 있어요(에이전트를 더하면 같이 고쳐요). 기본값은 `catalog::default_id()`를 써요.
- `features.image_input`은 모두 `false`예요. 채팅에 이미지 입력이 아직 없어요.
- 로고 출처: Claude·OpenAI·GitHub Copilot·Mistral은 simple-icons(CC0), Grok·Kimi·OpenCode·pi는 LobeHub icons(MIT)의 마크예요. Factory Droid와 Hermes Agent는 쓸 만한 공개 마크를 찾지 못해 Maestro가 그린 단순한 마크예요(Nous Research 마크는 경로가 2만 자쯤이라 넣지 않았어요). Mistral만 브랜드 주황(`#FA520F`), 나머지 흰 마크는 타일 없이 쓰일 때 밝은 테마에서 어둡게 바뀌어요(`MONO`).
- GitHub Copilot CLI(1.0.121)는 실제로 확인했어요(`MAESTRO_LIVE_AGENT=copilot cargo test -- --ignored native_acp_live_generic --nocapture`, `native_acp_live_generic_asks`): 한 턴, 같은 세션 다시 열기, 첫 프롬프트의 브리프가 기록에 안 보이는 것, 매번 묻기의 승인 질문과 실행, 계획 모드. 세션의 모드는 `modes`와 `mode` 설정 옵션 둘 다 줘요. Copilot은 매번 묻기에서도 `echo` 같은 안전한 명령은 묻지 않고 실행해요(쓰기 명령은 물어요). 권한은 `allow_all` 설정 옵션(off / auto / on)이 따로 있어서, Maestro의 "자동"을 `auto`(LLM이 안전하다고 본 것만 허용)에 맞출 수 있지만 아직 넣지 않았어요. npm이 만드는 `copilot.ps1`은 PowerShell 실행 정책에 막힐 수 있어요. Maestro는 `.cmd`를 찾아 실행해서 상관없고, 사용자가 직접 로그인할 때는 `copilot.cmd login`이에요.
- 나머지 다섯(Grok, Kimi, Vibe, Droid, Hermes)은 실제로 돌려 보지 않았어요: 이 컴퓨터에 설치·로그인이 없어요. 명령, 모드 id, 로그인 파일 자리는 공식 문서와 소스를 조사한 대로예요(2026-12-05). 특히 Grok 2.x(Cursor 바탕)의 모드, Droid의 자율 수준, Vibe·Hermes의 실제 모드 목록은 첫 실행에서 확인해야 해요. 모드를 맞추지 못하면 시작이 그 이유로 실패해요(채팅 전용이라 터미널로 넘어가지 못해요).
- 채팅 전용 여섯은 터미널 보기가 없어요. 넣으려면 에이전트마다 TUI 실행 인자와 자기 기록 파일 읽기가 필요해요.
- pi는 "모두 허용" 하나뿐이라, 매번 묻기·수정 허용으로 도는 프로젝트 폴더 에이전트는 `--agent pi` 워커를 만들 수 없어요(`not_looser`가 더 느슨한 모드를 주지 않아요).
- OpenCode의 터미널 보기에서 새로 연 세션은 Maestro가 id를 모르고(파일이 없어요), 채팅 보기는 따로 새 세션을 열어요. 채팅 보기에서 연 세션을 터미널로 열면(`--session`) 같은 세션이에요.
- pi는 `/tree`로 가지를 나누면 두 가지가 파일 순서대로 다 보여요. 지금 가지만 고르지 않아요.
- pi는 로그인 없이 확인했어요: 실행 인자(`--append-system-prompt`, `--session`)를 받아 로그인 안내까지 가는 것, rpc가 뜨고 거절이 로그인 안내로 끝나는 것, 세션 파일 읽기(단위)와 가짜 pi로 한 실행(단위)만 확인했고, 실제 답을 받는 것은 확인하지 못했어요.
- Antigravity·OpenCode의 ACP 실행은 실제 CLI로 확인했어요(`cargo test -- --ignored native_acp_live --test-threads=1`: 한 턴, 같은 세션 다시 열기, OpenCode 매번 묻기의 승인). 앱 화면에서는 확인하지 않았어요.

## 같은 폴더의 Antigravity

- agy는 대화를 폴더마다 하나만 기록하고(`cache/last_conversations.json`: 폴더 → 마지막 대화 id), 시작할 때 대화 id를 정해 줄 수 없어요. 그래서 같은 폴더에 Antigravity 에이전트가 둘이면 누가 어느 대화인지 알 수 없었고, 2026-12-04 전에는 에이전트 추가와 `--here`에서 Antigravity를 막았어요.
- 이제 한 폴더에 더하는 Antigravity 에이전트(키가 `<폴더>|<슬러그>`: 사용자가 더한 에이전트, `--here` 도우미)는 처음 시작할 때 `seed`(antigravity.rs)가 그 폴더에서 `agy -p "[maestro:start] …" --output-format json --mode plan --add-dir <브리프>`를 한 번 돌려 답의 `conversation_id`를 받아요. 그 id를 메타(`cli_session_id`)에 적고 `--conversation <id>`로 띄워요. 10초쯤 걸리고(모델 호출 한 번), 실패하면 시작이 그 이유로 실패해요.
- 그 턴은 채팅에 보이지 않아요: `AgyNormalizer`가 프롬프트에 `SEED`(`[maestro:start]`)가 든 사용자 단계부터 도구 없는 답이 올 때까지 건너뛰어요.
- 폴더의 첫 에이전트는 seed로 만든 대화를 자기 것으로 잡지 않아요: `conversation_for`가 첫 줄에 `SEED`가 든 대화는 빼요(시작할 때 집어 오기, 새 대화 따라가기 모두).
- 남은 한계: 더한 에이전트가 agy 안에서 `/clear`로 새 대화를 열면 Maestro는 따라가지 않아요(그 에이전트의 키는 agy 기록의 폴더와 맞지 않아요). 그 새 대화는 표시가 없어서 폴더의 첫 에이전트가 따라갈 수도 있어요.

## 결정 기록

- 2026-12-08 (#66, 사용자: "이제 오래 걸리는 이슈하나 골라서 해결해봐"): pi의 채팅 보기를 터미널 + 세션 파일 읽기에서 `pi --mode rpc` 런타임으로 바꿨어요. → [pi 채팅 보기](pi-chat.md)
- 2026-12-05 (사용자: "로고가 제대로 매칭 안되어 있는 거 같은데? GitHub Copilot CLI 도 좀 생소한데"): 직접 그린 마크를 공개 아이콘 세트의 브랜드 마크로 바꾸고(simple-icons, LobeHub), 이름을 다른 앱들처럼 "GitHub Copilot"으로 줄였어요.
- 2026-12-05 (사용자: "acp 를 사용하면서 파세오와 오르카, 파라데브 가 모두 지원하는 교집합" → Cursor 빼고 여섯 → "LEGGO"): 세 앱이 모두 지원하고 ACP 공식 목록에 있는 여섯을 채팅 보기 전용으로 넣었어요. 터미널 보기까지 넣으면 에이전트마다 TUI 인자·기록 파일 읽기를 따로 짜야 해서(하나에 반나절쯤), 공통 ACP 층 하나(`Dialect::Generic`)로 여섯을 한 번에 붙이는 쪽을 골랐어요. 브리프를 받는 길이 제각각이라 첫 프롬프트에 붙이는 한 가지로 통일했어요. Cursor CLI는 Grok Build로 합쳐지고 있어 뺐어요. Kimi는 보관된 Python kimi-cli가 아니라 그 뒤를 이은 Kimi Code CLI예요.
- 2026-12-05 (#57, 사용자: "에이전트 지원을 좀더 늘리고 싶어. pi 랑 open code 등등" → 범위 "OpenCode, pi, 공통 ACP, Antigravity를 ACP로" → "다 알아서 해"): ACP 런타임을 Claude 전용에서 넓혔어요. Orca처럼 공통 ACP 층 하나에 에이전트별 차이(dialect)만 두었어요. OpenCode와 agy는 CLI가 스스로 ACP를 말해서 어댑터 설치가 없어요. OpenCode는 읽을 수 있는 대화 파일이 없어서 Maestro가 ACP 흐름을 직접 기록해요. 그 기록을 `session/load`의 재생으로 다시 쓰게 해서 터미널에서 한 턴도 놓치지 않아요. pi는 ACP가 아니라 자기 RPC를 쓰고 Orca도 RPC로 붙여요. 오늘은 터미널 + 세션 파일 읽기로 넣고, RPC 채팅 런타임은 남겼어요. Gemini CLI는 2026년 6월 서비스가 끝나 Antigravity로 넘어갔으므로 넣지 않았어요.
- 2026-12-04 (사용자: "에이전트 추가를 할 때 왜 안티그래비티는 없는 거지 불가능 한 건가?" → "응, 해 봐"): 같은 폴더의 Antigravity를 허용했어요. 대화 폴더(`brain/`)에 새로 생긴 것을 잡는 길은 같은 폴더의 두 에이전트가 거의 같이 첫 메시지를 받으면 누구 것인지 갈리지 않아서 버렸어요. print 턴으로 id를 먼저 받는 길은 모델 호출 한 번이 들지만 늘 맞아요.

- 2026-11-14 (다시): 타일 테두리가 안쪽 반투명 흰 선 + 바깥 테마 테두리 두 겹이라 굵고 겹쳐 보였어요. 얇은 불투명 선 한 줄로 줄였어요.
- 2026-11-14 (같은 날): 로고 모양을 통일했어요. 파일은 마크만 두고, 보일 때는 모든 에이전트가 같은 어두운 타일 + 테두리에 들어가요. Claude·OpenAI 마크는 색이 있어 검은 타일 위에서도 보여요.
- 2026-11-14: Antigravity 로고가 설치 프로그램 아이콘(어두운 둥근 타일 위 마크) PNG라 밝은 테마에서 검은 상자로 보였어요. 앱이 함께 싣는 타일 없는 그라데이션 마크 SVG로 바꿨어요.
- Gemini CLI를 넣으려다 서비스 종료를 확인하고 Antigravity CLI로 바꿨어요.
- 2026-11-10 (PRD R2): 정의가 `cli.rs`, `agent.rs`, `NewAgentDialog.tsx`, `SettingsDialog.tsx`, `slashCommands.ts`에 흩어져 있던 걸 `catalog.rs` 하나로 모았어요. 카탈로그는 정적 데이터만 두고, 탐지(`cli.rs`)와 실행(`agent.rs`, `antigravity.rs`)이 읽어 써요. trait로 런타임을 추상화하는 건 R3에서 해요.
- 로고 파일은 프런트에 두고(번들 자산), 카탈로그에는 파일 이름만 둬요.
- 2026-11-13 (UI 구조 재구성 단계 7): 받는 권한 모드를 카탈로그에 두고 백엔드가 확인해요. agy는 모르는 모드를 조용히 accept-edits로 바꿔서, 프런트 목록만 거르면 오래된 화면이나 다른 입구에서 거짓 선택지가 생길 수 있어서예요.
- 최소 버전은 Maestro가 넘기는 플래그·훅이 생긴 버전으로 정했어요. 근거를 못 찾은 에이전트(Codex)는 막지 않아요(Paradev `acpCatalogue.ts`의 "추측으로 막지 않는다"와 같은 방침).
