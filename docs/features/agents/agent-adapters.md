---
title: 에이전트 종류와 카탈로그 (Claude Code, Antigravity, Codex)
area: agents
status: partial
files: [src-tauri/src/catalog.rs, src-tauri/src/cli.rs, src-tauri/src/agent.rs, src-tauri/src/antigravity.rs, src/agents.tsx, src/main.tsx, src/assets/agents, src-tauri/src/runtime.rs, src-tauri/src/claude.rs]
related: [features/agents/chat-runtime.md, architecture/agent-runtime.md, architecture/agent-adapter-spec.md, features/agents/cli-install.md, features/agents/slash-commands.md, features/agents/answer-summaries.md, architecture/runtime-events.md]
updated: 2026-12-02
---

# 에이전트 종류와 카탈로그

## 요약

Maestro가 아는 에이전트는 Rust의 카탈로그(`catalog.rs` `AGENTS`) 한 곳에 정의돼요. 이름, 로고, 실행 파일, 설치 방법, 지원 런타임, ACP 어댑터, 최소 버전, 로그인 확인, 슬래시 명령, 모델, 기능 플래그가 다 여기 있고, 프런트는 `agent_catalog` 명령으로 받아 써요. 워크트리 에이전트로 쓸 수 있는 건 Claude Code(`claude`), Antigravity CLI(`agy`), Codex(`codex`, 채팅 보기와 터미널 보기)예요. → [Codex](codex.md)

## 동작

| 에이전트 | id | 실행 파일 | 런타임 | 최소 버전 | 상태 |
|---|---|---|---|---|---|
| Claude Code | `claude-code` | `claude` | PTY | 2.0.54 | 채팅, CLI, 승인, 슬래시 명령, 모델 선택 다 돼요 |
| Antigravity | `antigravity` | `agy` | PTY | 1.4.4 | 채팅, CLI 돼요. 승인 카드와 슬래시 명령 목록은 없어요. 끝까지 확인 안 됨 |
| Codex | `codex` | `codex` | 채팅(`codex app-server`), 터미널(Codex TUI) | 없음 | 상태는 훅 없이 rollout과 화면으로 알아요 → [Codex](codex.md) |

- 에이전트 로고는 사이드바, 카드, 새 워크트리 창, 설정에 보여요(`src/assets/agents/`, 카탈로그의 `logo` 파일 이름). 로고 파일은 배경 없는 마크만 둬요(Antigravity는 앱이 함께 싣는 그라데이션 마크 `antigravity.svg`). 화면에서는 모든 에이전트 로고가 같은 어두운 둥근 사각형 타일(`#141518`, 모서리 28%) 위에 크기의 72%로 놓여요. 타일 안쪽에 얇은 불투명 회색 선(`#3a3c42`, 0.75px) 하나가 어두운 배경에서 경계를 잡아 주고, 밝은 배경에서는 검은 타일 자체가 드러나서 어느 테마·배경에서도 보여요(`AgentLogo`, styles.css `.agent-logo-tile`). 입력창의 둥근 닫기 버튼만 타일 없이 마크만 써요(`AgentLogo bare`).
- 설정에서 설치돼 있어도 끌 수 있어요(`disabledAgents`). 꺼진 에이전트는 새 워크트리에서 안 보여요.
- 고를 수 있는 조건(`agentUsable`): 런타임이 있고, 상태가 "준비됨" 또는 "로그인 필요"이고, 설정에서 끄지 않은 것. "설치 필요"와 "버전 낮음"은 막아요. "로그인 필요"는 파일로 추정한 거라 막지 않고 안내만 해요.

- **런타임:** Claude Code는 `runtimes: ["pty", "acp"]`예요. 채팅은 조건이 맞으면 ACP 어댑터(`claude-agent-acp@0.102.0`, `entry: dist/index.js`, `nodeMin: 22.0.0`, `devDirEnv: MAESTRO_ACP_CLAUDE_DIR`)로, 아니면 PTY로 돌아요. Antigravity는 `acp` 정보를 갖고 있지만 `runtimes`가 `["pty"]`라 PTY만 써요(`agy acp`는 R4 이후). Codex는 `runtimes: ["acp", "pty"]`이고 `acp`는 없어요. 채팅은 ACP 어댑터가 아니라 자기 채팅 런타임(`codex_runtime.rs`)으로, 터미널은 PTY 런타임으로 돌아요. `AgentDef::acp_adapter()`가 `runtimes`에 `acp`가 있을 때만 어댑터를 줘요. → [채팅 런타임](chat-runtime.md)

## 구현

**카탈로그** (`catalog.rs`)
- `AgentDef` 필드:
  - `id`, `name`, `logo`, `bin`(실행 파일 이름), `dirs`(PATH 다음에 찾아볼 설치 폴더, 홈 기준)
  - `install`: `Npm { package }` 또는 `Guide { url, text }`(Antigravity: 앱 설치 안내)
  - `login_cmd`: 설치 터미널이 설치 뒤 실행하는 명령(`claude`, `agy`, `codex login`)
  - `runtimes`: 지금 실행할 수 있는 런타임. Claude Code는 `[Pty, Acp]`, Antigravity는 `[Pty]`. Codex는 `[Acp, Pty]`. 비어 있으면 실행 불가예요. `launchable()`은 런타임이 하나라도 있는지 봐요
  - `acp`: ACP 어댑터 정보(패키지, 고정 버전, 인자, 실행 파일 경로를 넘기는 env, CLI 최소 버전, `entry`, `node_min`, `dev_dir_env`). 근거는 `docs/architecture/acp-runtime-research.md`
  - `version_args`(`--version`), `min_version`
  - `login`: 로그인 확인 방법(`Login::Claude` / `Codex` / `Antigravity`), `login_hints`: 시작 화면에서 로그인이 필요하다는 뜻의 글자(소문자)
  - `slash`(`Slash::Claude` / `None`), `slash_builtins`(이름, 설명, 안내)
  - `models`: `Fixed`(Claude 별칭 목록) 또는 `Command`(`agy models`)
  - `permission_modes`(프런트 `permissionModes`): 그 에이전트가 받는 권한 모드, 고르는 목록 순서대로. Claude Code `default, acceptEdits, auto, bypassPermissions, plan`, Antigravity `acceptEdits, auto, bypassPermissions, plan`("매번 묻기"가 없어요), Codex `default, acceptEdits, auto, bypassPermissions`(계획이 없어요). 이름과 설명은 [용어](../ui/terms.md) "권한 모드"
  - `features`: `approval_hook`, `image_input`, `session_resume`, `model_command`(채팅 `/model` 목록), `assistant`(보조 모델로 쓸 수 있으면 기본 모델, `""`는 CLI 기본값)
- `get(id)`, `require(id)`, `default_id()`(첫 항목, 다른 정보가 없을 때의 기본 에이전트), `launchable()`, `npm_package()`
- `validate_permission(adapter_id, mode)`: 카탈로그에 없는 에이전트("알 수 없는 에이전트"), 빈 모드("권한을 골라 주세요"), 그 에이전트의 `permission_modes`에 없는 모드("<이름>에서는 쓸 수 없는 권한이에요: <모드>")를 거절해요. 사용자가 고르는 곳(`create_agent`, `attach_agent`, `create_maestro`, `update_agent`)이 써요. `maestro worktree create`의 Lead 권한 상속(control.rs)은 거치지 않아요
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
- `maestro worktree create`의 도움말(`control.rs` `ROUTES`)에는 `--agent claude-code|antigravity`가 글자로 적혀 있어요. 기본값은 `catalog::default_id()`를 써요.
- `features.image_input`은 모두 `false`예요. 채팅에 이미지 입력이 아직 없어요.

## 같은 폴더의 Antigravity

- agy는 대화를 폴더마다 하나만 기록하고(`cache/last_conversations.json`: 폴더 → 마지막 대화 id), 시작할 때 대화 id를 정해 줄 수 없어요. 그래서 같은 폴더에 Antigravity 에이전트가 둘이면 누가 어느 대화인지 알 수 없었고, 2026-12-04 전에는 에이전트 추가와 `--here`에서 Antigravity를 막았어요.
- 이제 한 폴더에 더하는 Antigravity 에이전트(키가 `<폴더>|<슬러그>`: 사용자가 더한 에이전트, `--here` 도우미)는 처음 시작할 때 `seed`(antigravity.rs)가 그 폴더에서 `agy -p "[maestro:start] …" --output-format json --mode plan --add-dir <브리프>`를 한 번 돌려 답의 `conversation_id`를 받아요. 그 id를 메타(`cli_session_id`)에 적고 `--conversation <id>`로 띄워요. 10초쯤 걸리고(모델 호출 한 번), 실패하면 시작이 그 이유로 실패해요.
- 그 턴은 채팅에 보이지 않아요: `AgyNormalizer`가 프롬프트에 `SEED`(`[maestro:start]`)가 든 사용자 단계부터 도구 없는 답이 올 때까지 건너뛰어요.
- 폴더의 첫 에이전트는 seed로 만든 대화를 자기 것으로 잡지 않아요: `conversation_for`가 첫 줄에 `SEED`가 든 대화는 빼요(시작할 때 집어 오기, 새 대화 따라가기 모두).
- 남은 한계: 더한 에이전트가 agy 안에서 `/clear`로 새 대화를 열면 Maestro는 따라가지 않아요(그 에이전트의 키는 agy 기록의 폴더와 맞지 않아요). 그 새 대화는 표시가 없어서 폴더의 첫 에이전트가 따라갈 수도 있어요.

## 결정 기록

- 2026-12-04 (사용자: "에이전트 추가를 할 때 왜 안티그래비티는 없는 거지 불가능 한 건가?" → "응, 해 봐"): 같은 폴더의 Antigravity를 허용했어요. 대화 폴더(`brain/`)에 새로 생긴 것을 잡는 길은 같은 폴더의 두 에이전트가 거의 같이 첫 메시지를 받으면 누구 것인지 갈리지 않아서 버렸어요. print 턴으로 id를 먼저 받는 길은 모델 호출 한 번이 들지만 늘 맞아요.

- 2026-11-14 (다시): 타일 테두리가 안쪽 반투명 흰 선 + 바깥 테마 테두리 두 겹이라 굵고 겹쳐 보였어요. 얇은 불투명 선 한 줄로 줄였어요.
- 2026-11-14 (같은 날): 로고 모양을 통일했어요. 파일은 마크만 두고, 보일 때는 모든 에이전트가 같은 어두운 타일 + 테두리에 들어가요. Claude·OpenAI 마크는 색이 있어 검은 타일 위에서도 보여요.
- 2026-11-14: Antigravity 로고가 설치 프로그램 아이콘(어두운 둥근 타일 위 마크) PNG라 밝은 테마에서 검은 상자로 보였어요. 앱이 함께 싣는 타일 없는 그라데이션 마크 SVG로 바꿨어요.
- Gemini CLI를 넣으려다 서비스 종료를 확인하고 Antigravity CLI로 바꿨어요.
- 2026-11-10 (PRD R2): 정의가 `cli.rs`, `agent.rs`, `NewAgentDialog.tsx`, `SettingsDialog.tsx`, `slashCommands.ts`에 흩어져 있던 걸 `catalog.rs` 하나로 모았어요. 카탈로그는 정적 데이터만 두고, 탐지(`cli.rs`)와 실행(`agent.rs`, `antigravity.rs`)이 읽어 써요. trait로 런타임을 추상화하는 건 R3에서 해요.
- 로고 파일은 프런트에 두고(번들 자산), 카탈로그에는 파일 이름만 둬요.
- 2026-11-13 (UI 구조 재구성 단계 7): 받는 권한 모드를 카탈로그에 두고 백엔드가 확인해요. agy는 모르는 모드를 조용히 accept-edits로 바꿔서, 프런트 목록만 거르면 오래된 화면이나 다른 입구에서 거짓 선택지가 생길 수 있어서예요.
- 최소 버전은 Maestro가 넘기는 플래그·훅이 생긴 버전으로 정했어요. 근거를 못 찾은 에이전트(Codex)는 막지 않아요(Paradev `acpCatalogue.ts`의 "추측으로 막지 않는다"와 같은 방침).
