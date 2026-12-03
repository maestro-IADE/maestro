---
title: Codex 에이전트 (채팅 보기, codex app-server)
area: agents
status: partial
files: [src-tauri/src/codex.rs, src-tauri/src/codex_runtime.rs, src-tauri/src/agent.rs, src-tauri/src/catalog.rs, src-tauri/src/cli.rs, src-tauri/src/runtime.rs, src-tauri/src/acp_runtime.rs, src/agents.tsx, src/store.ts, src/StageTabs.tsx, src/agentMenu.tsx, src/nodes/AgentNode.tsx, src/assets/agents/codex.svg, src/styles.css]
related: [features/agents/agent-adapters.md, features/agents/chat-runtime.md, features/agents/chat-view.md, features/agents/approvals.md, features/orchestration/same-folder-workers.md, architecture/runtime-events.md]
updated: 2026-12-02
---

# Codex 에이전트

## 요약

OpenAI의 Codex CLI를 에이전트로 쓸 수 있어요. 채팅 보기로만 열려요. Maestro는 `codex app-server`를 띄우고 JSON-RPC로 대화해요. 대화 기록은 Codex가 남기는 rollout 파일을 읽어요. 터미널 보기는 아직 없어요.

## 동작

**만들기**

- 새 에이전트 창, 워커 추가, `maestro worktree create --agent codex`에서 고를 수 있어요.
- `--here true`와 함께 같은 폴더 워커로도 쓸 수 있어요. Codex는 대화를 ID로 따로 두기 때문이에요. → [같은 폴더 워커](../orchestration/same-folder-workers.md)
- 실행 파일은 PATH에서 먼저 찾아요. 그다음 npm 전역 폴더를 보고, 마지막으로 Codex 데스크톱 앱 안의 `AppData/Local/OpenAI/Codex/bin/<빌드>/codex.exe`를 찾아요(가장 새 빌드 먼저).
- 최소 버전은 0.136.0이에요.

**권한**

| Maestro 권한 | Codex 승인 정책 | 샌드박스 | 검토 |
|---|---|---|---|
| 매번 묻기 | `untrusted` (읽기만 하는 몇 명령을 빼고 다 물어요) | 작업 폴더 쓰기 | 사용자 |
| 수정 자동 | `on-request` | 작업 폴더 쓰기 | 사용자 |
| auto | `on-request` | 작업 폴더 쓰기 | Codex 자동 검토(`auto_review`) |
| 전체 허용 | `never` | 없음(`danger-full-access`) | 사용자 |

- "계획(plan)"은 Codex에 없어서 고를 수 없어요.
- Codex가 승인을 요청하면 Maestro의 승인 카드가 떠요.
  - 카드에는 셸 래퍼가 아니라 Codex가 쓴 명령 그대로 보여요.
  - [허용]은 `accept`, [항상]은 `acceptForSession`(이 대화 동안), [거절]은 `decline`으로 답해요. 답이 없으면 `decline`이고, 중단하면 `cancel`이에요.
- Maestro가 보여 줄 수 없는 요청은 거절해서 턴이 이어지게 해요. 권한 프로필 요청, 사용자 입력 요청, MCP elicitation이 그래요.

**대화**

- 보내기는 한 번에 한 턴이고, 일하는 중에 보낸 것은 대기열에 들어가요. Ctrl+Enter(끼워 넣기)는 `turn/steer`로 지금 턴에 넣어요.
- 중단 버튼은 `turn/interrupt`를 보내요. 멈추면 대기 중인 사용자 메시지도 보내지 않은 것으로 남아요(채팅 런타임과 같아요).
- 답은 글자 단위로 실시간으로 보이고(`item/agentMessage/delta`), 기록 파일에 들어오면 그 블록으로 바뀌어요.
- 명령은 끝난 뒤에 카드로 보여요. 기록 파일이 끝난 명령만 적기 때문이에요.
- 모델, 추론 단계, 권한을 바꾸면 다음 턴부터 적용돼요. 다시 시작할 필요가 없어요.
- 모델을 고르지 않으면 이 계정의 기본 모델(`model/list`의 기본)로 돌아요. Codex 설정 파일의 기본 모델이 이 계정에서 안 되는 모델일 수 있어서예요.
- 앱을 다시 켜면 `thread/resume`으로 같은 대화를 이어 가요.
- `!` 셸 명령은 채팅에서 못 써요. `/` 명령은 그냥 글로 가요.

**Maestro 브리프와 `maestro` 명령**

- Maestro 브리프는 대화의 개발자 지시(`developerInstructions`)로 들어가요. Claude가 시스템 프롬프트로 받는 것과 같은 글이에요.
- `MAESTRO_URL`, `MAESTRO_TOKEN`, `MAESTRO_WORKTREE`, `MAESTRO_AGENT`, `PATH`가 app-server 프로세스에 가요. Codex가 샌드박스 안에서 돌리는 명령에도 가요(`shell_environment_policy.set.*`).
  - 그래서 Codex도 `maestro` 명령(워커 만들기, 캔버스 그리기, 보고)을 써요.
  - 샌드박스 안에서도 로컬 주소(127.0.0.1)에 닿는 것을 확인했어요.

**화면**

- 늘 채팅 보기로 열려요. 설정의 "에이전트 보기"가 터미널이어도 그래요.
- "터미널로 보기" 메뉴와 버튼은 Codex에 없어요.
- 이름표 풍선 도움말에 "채팅: Codex app-server"가 보여요.
- 로고는 흰 OpenAI 마크예요. 어두운 타일 위에 놓이고, 타일 없이 쓰는 곳(입력창 닫기 버튼)에서는 밝은 테마일 때 검게 바뀌어요.

## 구현

- **`codex.rs`**
  - `ID`, `home_dir`(`CODEX_HOME` 또는 `~/.codex`), `find_rollout`(`sessions/년/월/일/rollout-…-<대화 ID>.jsonl`, 최근 날짜부터)
  - `policy(mode)`, `sandbox_policy`(턴마다 보내는 `sandboxPolicy`), `initialize_params`, `parse_models`, `models(exe)`(잠깐 띄운 읽기 전용 app-server에 `model/list`)
  - `CodexAgent`: `PtyAgent`를 구현해요. 기록 경로와 리더는 있지만, `launch`는 "아직 채팅 보기로만 열려요"로 거절해요.
  - `CodexNormalizer`: rollout의 `event_msg`만 읽어요.
    - `task_started`는 턴 시작, `task_complete`는 끝, `turn_aborted`는 중단이에요.
    - `item_completed`의 `UserMessage`, `AgentMessage`, `Reasoning`(요약 글이 있을 때), `CommandExecution`(Bash 카드: 파싱된 명령, 출력, 실패 여부), `FileChange`(Edit 카드)를 읽어요. 그 밖의 종류도 이름 그대로 도구 카드로 보여요.
    - 예전 형식의 `user_message`/`agent_message`도 읽어요. 한 파일에서 먼저 나온 형식만 써서 같은 말이 두 번 나오지 않아요.
    - `response_item` 줄(모델의 원본 입력·출력, 개발자 지시, 명령을 감싼 JavaScript `exec`)은 읽지 않아요.
- **`codex_runtime.rs` `CodexRuntime`**
  - 시작: `codex app-server`를 그 폴더에서 띄우고 `initialize` → `initialized` → `model/list` 순서로 불러요. 그다음 `thread/resume`(저장된 대화, rollout이 없으면 새로) 또는 `thread/start`를 불러요(`cwd`, `approvalPolicy`, `sandbox`, `approvalsReviewer`, `developerInstructions`, `config`, `model`).
  - 대화 ID는 `cli_session_id`에, rollout 경로는 `cli_transcript`에 저장해요.
  - 기록: rollout을 `LiveTail::start_seeded`로 읽어 이 에포크의 기록으로 삼아요. 실시간 글은 ACP와 같은 `LiveText`와 `AcpHook`으로 다뤄요.
  - 보내기: `turn/start`(그때의 메타에서 `model`, `effort`, `approvalPolicy`, `approvalsReviewer`, `sandboxPolicy`를 읽어요), 그다음 그 턴의 `turn/completed`를 기다려요. `settle`이 파일을 다시 읽고, 파일에 끝이 없으면 여기서 끝내요.
    - 끝 상태는 `completed`이면 완료, `interrupted`이면 중단, `failed`이면 실패예요. 실패는 `turn.error.message`, 없으면 그 턴의 마지막 `error` 알림을 써요.
  - 승인: `item/commandExecution/requestApproval`, `item/fileChange/requestApproval`(그리고 옛 `execCommandApproval`, `applyPatchApproval`)를 카드로 띄워요. `decision()`이 답을 정해요.
  - `kind()`는 `Runtime::Acp`("채팅 런타임")예요. 프런트는 Claude의 ACP와 같게 다뤄요(대기열 카드, 끼워 넣기).
  - 시작 실패: 터미널로 넘어가지 않고 꺼져요. 이유는 로그인 필요, app-server를 모르는 옛 버전, Codex의 말이에요.
- **`agent.rs`**
  - `Target::Codex`와 `Boot`(시작한 채팅 런타임의 `begin`)를 더했어요. `chat_target`이 Codex면 `Target::Codex`를 고르고, `has_terminal`은 Codex의 터미널 전환을 거절해요. 갈래(`fork`)도 거절해요.
  - 환경: `maestro_env`에서 PATH를 마지막에 두어 `shell_environment_policy.set.PATH`로도 가게 해요.
- **`catalog.rs`**
  - Codex: `runtimes: [Acp]`, `acp: None`(codex-acp 어댑터는 쓰지 않아요), `min_version: 0.136.0`, `models: Models::Codex`, 권한 `default, acceptEdits, auto, bypassPermissions`, 추론 `low…max`, `session_resume: true`.
  - `launchable()`은 이제 "런타임이 하나라도 있나"예요. 예전에는 "터미널이 있나"였어요.
- **`cli.rs`**
  - `dirs`의 `…/*`는 그 안의 폴더들을 최근 수정 순으로 찾아요(`expand`).
  - `codex_models`는 10분 동안 기억해요.
- **화면**
  - `agents.tsx` `chatOnly(id)`(런타임이 있지만 터미널이 없음), `chatEngine(id)`
  - `useAgentView`와 `StageTabs`는 `chatOnly`면 늘 채팅이에요.
  - `agentMenu`와 `AgentNode` 메뉴는 보기 전환 항목을 빼요.
  - `AgentLogo bare`에 `data-mono`가 붙고, 밝은 테마에서 `invert(1)`이에요.
- **테스트**
  - `codex::tests`: 턴과 명령, 옛 형식과 중단, 권한 대응, rollout 찾기, 모델 목록
  - `codex_runtime::tests`: 승인 답, 턴 끝, 시작 오류
  - `codex_runtime::live::codex_live`(`--ignored`): 실제 Codex로 한 턴을 돌려요.
    - 확인하는 것: 브리프, 샌드박스 명령의 `MAESTRO_AGENT`, 기록, 수정 자동의 파일 쓰기, 꺼진 상태의 기록 읽기
    - `MAESTRO_CODEX_MODE=default`로 돌리면 매번 묻기의 승인 요청도 확인해요.
    - 끝나면 대화를 지워요(`thread/delete`와 rollout 파일).

## 제약과 알려진 문제

- 터미널 보기(Codex TUI)는 없어요. 대화 ID와 상태를 받으려면 Codex 훅을 등록해야 하는데, `~/.codex`(사용자 전역 설정)를 건드려야 해서 2단계로 미뤘어요.
- Maestro는 `~/.codex/config.toml`에 폴더 신뢰를 쓰지 않아요. 신뢰하지 않은 폴더의 `.codex` 설정이 읽히는지는 아직 확인하지 않았어요.
- 명령은 끝나야 카드가 생겨요. 돌고 있는 명령은 보이지 않아요.
- 이미지 첨부는 경로 글로만 가요.
- 사용자의 Codex 훅(`~/.codex/hooks.json`, 플러그인 훅)도 그대로 돌아요.
- 같은 대화를 다른 곳(Codex 앱 등)에서 열고 있으면 이어 가기가 실패할 수 있어요("already has an active writer").
- 앱 화면에서는 아직 보지 않았어요. 새 에이전트 창, 모델·추론 고르기, 승인 카드, 끼워 넣기, 중단은 실제 화면에서 확인해야 해요.

## 결정 기록

- 2026-12-02 (사용자: Codex 설계 뒤 "1단계 만들기"): 채팅 보기부터 `codex app-server`로 붙였어요.
  - codex-acp 어댑터 대신 Codex의 공식 프로그램용 프로토콜을 골랐어요. Node나 별도 패키지가 필요 없고, Codex 버전과 늘 맞고, 끼워 넣기·중단·모델 목록이 다 있어요.
  - 기록은 Claude 채팅 런타임처럼 Codex의 rollout 파일을 정본으로 읽어요. 그래야 꺼진 에이전트의 채팅, `maestro read`, 완료 메모, 요약이 같은 리더 하나로 돼요.
  - 매번 묻기는 `untrusted` + 작업 폴더 쓰기예요. 읽기 전용 + `on-request`로 시험하니 Codex가 승인을 요청하지 않고 "읽기 전용이라 못 한다"며 멈췄어요. `untrusted`에서는 명령마다 승인을 요청했어요.
  - 전역 설정(`~/.codex`)은 바꾸지 않아요. 훅이 필요한 터미널 보기를 미룬 이유예요.
- 2026-12-02 (사용자: "근데 코덱스 로고는 왜 초록색이냐?"): simple-icons의 OpenAI 마크가 옛 ChatGPT 초록(`#10A37F`)으로 칠해져 있었어요. 지금의 OpenAI·Codex 마크처럼 흰색으로 바꿨어요.
