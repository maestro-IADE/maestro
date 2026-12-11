---
title: Codex 에이전트 (채팅 보기 codex app-server, 터미널 보기 Codex TUI)
area: agents
status: done
files: [src-tauri/src/codex.rs, src-tauri/src/codex_runtime.rs, src-tauri/src/pty.rs, src-tauri/src/transcript.rs, src-tauri/src/agent.rs, src-tauri/src/catalog.rs, src-tauri/src/cli.rs, src-tauri/src/runtime.rs, src-tauri/src/acp_runtime.rs, src/agents.tsx, src/store.ts, src/StageTabs.tsx, src/agentMenu.tsx, src/nodes/AgentNode.tsx, src/assets/agents/codex.svg, src/styles.css]
related: [features/agents/agent-adapters.md, features/agents/chat-runtime.md, features/agents/chat-view.md, features/agents/cli-view.md, features/agents/approvals.md, features/orchestration/same-folder-workers.md, features/worktrees/worktree-agents.md, architecture/runtime-events.md]
updated: 2026-12-11
---

# Codex 에이전트

## 요약

OpenAI의 Codex CLI를 에이전트로 쓸 수 있어요. 채팅 보기와 터미널 보기 둘 다 돼요. 채팅 보기는 `codex app-server`와 JSON-RPC로 대화하고, 터미널 보기는 Codex의 TUI를 그대로 띄워요. 두 보기는 같은 대화를 이어 가요. 대화 기록은 어느 쪽이든 Codex가 남기는 rollout 파일을 읽어요. 사용자의 `~/.codex`는 건드리지 않아요.

## 동작

**만들기**

- 새 에이전트 창, 에이전트 추가, `maestro worktree create --agent codex`에서 고를 수 있어요.
- `--here true`와 함께 같은 폴더 에이전트로도 쓸 수 있어요. Codex는 대화를 ID로 따로 두기 때문이에요. → [같은 폴더 에이전트](../orchestration/same-folder-workers.md)
- 같은 이유로 사용자가 워크트리에 더하는 에이전트("에이전트 추가")로도 쓸 수 있어요. 한 워크트리에 Codex를 둘 이상 둘 수 있고, 이름은 "Codex", "Codex 2"…예요. → [워크트리의 에이전트](../worktrees/worktree-agents.md)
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
- 명령은 시작하자마자 카드로 보여요(`item/started`). 도는 동안 출력이 0.3초마다 끝 8KB까지 카드에 채워지고(`item/commandExecution/outputDelta`), 끝나면 기록 파일의 결과로 마무리돼요. 같은 명령이 두 번 보이지 않아요.
- 첨부한 이미지(png, jpg, gif, webp)는 그림으로 가요(`localImage`). 다른 첨부는 전처럼 글 뒤의 `@경로`예요.
- 같은 대화를 다른 곳(Codex 앱, 다른 터미널)에서 열고 있으면 "이 대화를 다른 곳에서 열고 있어요. 그쪽을 닫고 다시 시도해 주세요"가 떠요.
- 모델, 추론 단계, 권한을 바꾸면 다음 턴부터 적용돼요. 다시 시작할 필요가 없어요.
- 모델을 고르지 않으면 이 계정의 기본 모델(`model/list`의 기본)로 돌아요. Codex 설정 파일의 기본 모델이 이 계정에서 안 되는 모델일 수 있어서예요.
- 앱을 다시 켜면 `thread/resume`으로 같은 대화를 이어 가요.
- 대화 포크: 새 워크트리에서 잠깐 띄운 `codex app-server`의 `thread/fork`로 Codex가 대화를 복사하고, 새 에이전트가 그 대화를 이어요. → [대화 포크](fork.md)
- `!` 셸 명령은 채팅에서 못 써요. `/` 명령은 그냥 글로 가요.

**Maestro 브리프와 `maestro` 명령**

- Maestro 브리프는 대화의 개발자 지시(`developerInstructions`)로 들어가요. Claude가 시스템 프롬프트로 받는 것과 같은 글이에요.
- `MAESTRO_URL`, `MAESTRO_TOKEN`, `MAESTRO_WORKTREE`, `MAESTRO_AGENT`, `PATH`가 app-server 프로세스에 가요. Codex가 샌드박스 안에서 돌리는 명령에도 가요(`shell_environment_policy.set.*`).
  - 그래서 Codex도 `maestro` 명령(에이전트 만들기, 캔버스 그리기, 보고)을 써요.
  - 샌드박스 안에서도 로컬 주소(127.0.0.1)에 닿는 것을 확인했어요.

**터미널 보기 (Codex TUI)**

- 설정의 "에이전트 보기"가 터미널이거나, 메뉴·버튼으로 "터미널로 보기"를 고르면 Codex TUI가 그 폴더의 터미널에 떠요.
- 저장된 대화가 있으면 `codex resume <id>`로 이어 가요. 새 대화면 Codex가 rollout을 쓴 뒤 그 폴더의 가장 새 rollout을 찾아 대화 ID를 저장해요(Codex에 새 대화의 ID를 정해 줄 수 없어서예요).
- 채팅 보기와 같은 것을 명령줄로 알려 줘요(`-c` 덮어쓰기라 `~/.codex`에 아무것도 쓰지 않아요):
  - 권한(승인 정책, 샌드박스, 검토자), 모델과 추론 단계
  - 모델을 고르지 않았으면 이 계정의 기본 모델(채팅과 같은 이유: 설정 파일의 기본 모델이 이 계정에서 안 될 수 있어요)
  - Maestro 브리프(`developer_instructions`)
  - `maestro` 명령의 환경(`shell_environment_policy.set.*`)
  - 그 폴더와 저장소 폴더의 신뢰(`projects`). 그래서 폴더 신뢰 질문이 뜨지 않아요.
  - 업데이트 안내 끄기(`check_for_update_on_startup=false`: 그 화면에서 Enter는 "지금 업데이트"예요), `--no-daemon`(공용 서버가 아니라 이 터미널의 환경에서 돌아요)
- npm으로 깔린 Codex는 `cmd.exe`를 거치지 않고 패키지 안의 `codex.exe`를 바로 띄워요. `cmd.exe`의 줄 길이(8191자)가 브리프를 자르기 때문이에요.
- 프로젝트 폴더 에이전트의 첫 지시나 꺼져 있던 동안의 에이전트 메모는 명령줄의 첫 메시지로 가요(Claude와 같아요).
- 보내기: 붙여 넣고 0.4초 뒤 Enter예요. 1.5초 안에 Codex가 일하기 시작하지 않으면("esc to interrupt"가 안 보이면) Enter를 한 번 더 눌러요. Windows에서는 붙여 넣기가 빠른 키 입력으로 들어가서, 바로 뒤의 Enter를 줄바꿈으로 받을 때가 있어서예요.
- 준비: Codex의 로딩 화면에도 입력칸이 있어서, 머리줄이 "loading" 대신 어디서 도는지를 보여 줄 때 준비된 것으로 봐요.
- 시작하면서 묻는 화면(검토가 필요한 훅, 폴더 신뢰, 새 모델 안내)이 떠 있으면 붙여 넣지 않고 "Codex가 시작하면서 묻는 창이 떠 있어요… 터미널 보기에서 답하고 다시 시도해 주세요"를 보여요. 사용자의 훅을 Maestro가 대신 믿거나 끄지 않아요.
- 일하는 중의 승인 질문은 터미널 화면에서 고르는 창으로 보고 "터미널에서 답하기" 띠를 띄워요(Claude TUI와 같은 방식).

**화면**

- 채팅 보기와 터미널 보기를 메뉴·버튼으로 오가요. 오가도 같은 대화예요.
- 이름표 풍선 도움말에 "채팅: Codex app-server"가 보여요.
- 로고는 흰 OpenAI 마크예요. 어두운 타일 위에 놓이고, 타일 없이 쓰는 곳(입력창 닫기 버튼)에서는 밝은 테마일 때 검게 바뀌어요.

## 구현

- **`codex.rs`**
  - `ID`, `home_dir`(`CODEX_HOME` 또는 `~/.codex`), `find_rollout`(`sessions/년/월/일/rollout-…-<대화 ID>.jsonl`, 최근 날짜부터)
  - `policy(mode)`, `sandbox_policy`(턴마다 보내는 `sandboxPolicy`), `initialize_params`, `parse_models`, `models(exe)`(잠깐 띄운 읽기 전용 app-server에 `model/list`)
  - `CodexAgent`: `PtyAgent`를 구현해요. `launch`가 TUI의 명령줄(`tui_argv`)을 만들어요. 저장된 대화는 rollout이 있을 때만 `resume`하고, 새 대화면 그 폴더의 시작 시각을 `LAUNCHED`에 적어요. `current_conversation`이 그 뒤에 그 폴더(`session_meta.cwd`)로 쓰인 가장 새 rollout을 찾아요(`newest_for`, 최근 이틀 폴더만).
  - `toml_str`: `-c` 값의 TOML 문자열. `"` `%` `&` `|` `<` `>` `^`도 `\uXXXX`로 써서 `cmd.exe`를 지나도 그대로예요.
  - `trust_roots`: 그 폴더와 `git rev-parse --git-common-dir`의 부모(저장소 폴더). `tui_argv`가 경로마다 그대로·역슬래시·소문자 역슬래시 세 가지로 적어요. Windows에서 Codex는 소문자 역슬래시 경로로 찾아요.
  - `native_exe`: npm 심(`cmd.exe /c call …codex.cmd`)이면 `node_modules/@openai` 아래의 `codex.exe`
  - `default_model`: 계정의 기본 모델(10분 기억)
  - `is_image`, `absolute`, `live_command`: 채팅 런타임의 이미지 첨부와 도는 명령
  - `CodexNormalizer`: rollout의 `event_msg`만 읽어요.
    - `task_started`는 턴 시작, `task_complete`는 끝(오류가 있으면 그 오류로 실패), `turn_aborted`는 중단이에요.
    - 채팅 런타임이 이미 보여 준 명령(`tracker.owner`)은 시작을 다시 보내지 않고 끝만 보내요.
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
  - 도는 명령: `item/started`(commandExecution)에서 `LiveTail::live_tool`이 열린 턴에 도구 카드를 열고, `outputDelta`를 모아 `live_tool_output`(`ToolUpdated`)으로 보내요.
  - 이미지: `Queued.images`가 `turn/start`와 `turn/steer`의 `input`에 `localImage`로 들어가요.
  - "already has an active writer"는 시작 실패(`start_error`)와 턴 실패(`turn_end`)에서 같은 안내 글(`ACTIVE_WRITER`)이 돼요.
  - `kind()`는 `Runtime::Acp`("채팅 런타임")예요. 프런트는 Claude의 ACP와 같게 다뤄요(대기열 카드, 끼워 넣기).
  - 시작 실패: 터미널로 넘어가지 않고 꺼져요. 이유는 로그인 필요, app-server를 모르는 옛 버전, Codex의 말이에요.
- **`agent.rs`**
  - `Target::Codex`와 `Boot`(시작한 채팅 런타임의 `begin`)를 더했어요. `chat_target`이 Codex면 `Target::Codex`를 골라요. 터미널 보기(`Want::Cli`, 전환, 다시 시작)는 `Target::Pty`예요. 갈래(`fork`)는 거절해요.
  - 터미널로 시작하면 `PtyRuntime::codex_screens`를 켜요.
  - 환경: `maestro_env`에서 PATH를 마지막에 두어 `shell_environment_policy.set.PATH`로도 가게 해요.
- **`pty.rs`** (`Scrollback::codex`)
  - `codex_live`: 머리줄 "Codex (v…)" 뒤가 "loading"이 아니면 준비됐어요.
  - `codex_dialog_up`: 고르는 화면의 키 안내("enter confirm · esc skip" 등)가 입력칸 바닥줄보다 뒤에 있으면 묻는 화면이에요. 그때 `codex_dialog()` 오류예요.
  - `asks_trust`는 Codex에서 늘 거짓이에요(신뢰는 명령줄로 주고, 다른 화면의 선택지에도 "trust"가 있어서예요).
  - `prompt`: Codex면 Enter를 0.4초 뒤에 보내고, 1.5초 안에 "esc to interrupt"가 없으면 Enter를 다시 보내요.
- **`catalog.rs`**
  - Codex: `runtimes: [Acp, Pty]`, `acp: None`(codex-acp 어댑터는 쓰지 않아요), `min_version: 0.136.0`, `models: Models::Codex`, 권한 `default, acceptEdits, auto, bypassPermissions`, 추론 `low…max`, `session_resume: true`.
  - `launchable()`은 이제 "런타임이 하나라도 있나"예요. 예전에는 "터미널이 있나"였어요.
- **`cli.rs`**
  - `dirs`의 `…/*`는 그 안의 폴더들을 최근 수정 순으로 찾아요(`expand`).
  - `codex_models`는 10분 동안 기억해요.
- **화면**
  - `agents.tsx` `chatOnly(id)`(런타임이 있지만 터미널이 없음), `chatEngine(id)`
  - Codex는 이제 `chatOnly`가 아니라 보기 전환 메뉴와 버튼이 있어요.
  - `AgentLogo bare`에 `data-mono`가 붙고, 밝은 테마에서 `invert(1)`이에요.
- **테스트**
  - `codex::tests`: 턴과 명령, 옛 형식과 중단, 권한 대응, rollout 찾기, 모델 목록, TUI 명령줄(`the_tui_is_told_everything_on_its_command_line`), 새 TUI의 대화 찾기, 이미 보인 명령은 끝만
  - `pty::tests::codex_startup_screens_are_dialogs`: 훅 검토·폴더 신뢰 화면, 로딩 화면과 준비된 화면
  - `codex::tests::codex_tui_live`(`--ignored`): 실제 Codex TUI를 PTY로 띄워요. 명령줄의 첫 지시, 브리프, 샌드박스 명령의 `MAESTRO_AGENT`, 폴더 신뢰 질문 없음, rollout에서 대화 찾기, 붙여 넣고 Enter로 보낸 두 번째 지시를 확인해요. 사용자의 훅 검토 화면이 뜨면 "믿지 않고 계속"(3)으로 넘어가요.
  - `codex_runtime::tests`: 승인 답, 턴 끝, 시작 오류
  - `codex_runtime::live::codex_live`(`--ignored`): 실제 Codex로 한 턴을 돌려요.
    - 확인하는 것: 브리프, 샌드박스 명령의 `MAESTRO_AGENT`, 기록, 수정 자동의 파일 쓰기, 꺼진 상태의 기록 읽기
    - `MAESTRO_CODEX_MODE=default`로 돌리면 매번 묻기의 승인 요청도 확인해요.
    - 도는 명령이 끝나기 전에 보였고 두 번 보이지 않는지, 첨부한 빨간 그림을 "red"로 답하는지도 확인해요.
    - 끝나면 대화를 지워요(`thread/delete`와 rollout 파일).

## 제약과 알려진 문제

- 터미널 보기의 상태는 훅이 아니라 rollout으로 알아요. 일하는 중·끝은 rollout의 턴 시작·끝, 승인 대기는 화면의 고르는 창이에요. 그래서 승인 대기는 화면을 읽는 만큼만 정확해요.
- 새 TUI의 대화는 "그 폴더에서 시작한 뒤 쓰인 가장 새 rollout"으로 찾아요(`newest_for`). 찾는 열쇠가 폴더라서, 한 폴더의 Codex 둘(폴더의 첫 에이전트, 사용자가 더한 에이전트, 같은 폴더 에이전트 어느 조합이든)을 터미널 보기로 거의 같은 때 새 대화로 시작하면 서로의 대화를 집을 수 있어요. 그러면 한쪽의 채팅과 `maestro read`가 다른 쪽의 대화를 보여 줘요.
  - 채팅 보기는 괜찮아요. `codex app-server`가 `thread/start`의 답으로 대화 ID를 바로 줘요.
  - 이미 대화가 저장된 Codex(`codex resume <id>`)도 괜찮아요. 새 대화를 시작하는 둘 사이의 일이에요.
  - 피하려면 채팅 보기로 시작해요. 고치지 않았어요: 대화를 에이전트 키로 찾게 하는 것은 다음 일이에요.
- 사용자의 훅이 검토를 기다리면(플러그인이 바뀐 때 등) 터미널 보기를 켤 때마다 그 화면이 떠요. 터미널 보기에서 "모두 믿고 계속"을 고르면 Codex가 기억해요. "믿지 않고 계속"은 이번만이에요.
- 터미널 보기에서는 이미지 첨부가 `@경로` 글로 가요. 도는 명령의 카드도 끝나야 생겨요(TUI 화면에는 바로 보여요).
- 앱 화면을 눈으로 보지는 않았어요. 개발 빌드를 원격 디버깅으로 움직여 확인했어요: 터미널 보기로 시작, 훅 검토 화면 알림, 답한 뒤 보내기, 채팅 보기로 전환해 같은 대화 잇기, 다시 터미널로 전환해 이어 가기(세 번째 메시지라고 답함).

## 결정 기록

- 2026-12-02 (사용자: Codex 설계 뒤 "1단계 만들기"): 채팅 보기부터 `codex app-server`로 붙였어요.
  - codex-acp 어댑터 대신 Codex의 공식 프로그램용 프로토콜을 골랐어요. Node나 별도 패키지가 필요 없고, Codex 버전과 늘 맞고, 끼워 넣기·중단·모델 목록이 다 있어요.
  - 기록은 Claude 채팅 런타임처럼 Codex의 rollout 파일을 정본으로 읽어요. 그래야 꺼진 에이전트의 채팅, `maestro read`, 완료 메모, 요약이 같은 리더 하나로 돼요.
  - 매번 묻기는 `untrusted` + 작업 폴더 쓰기예요. 읽기 전용 + `on-request`로 시험하니 Codex가 승인을 요청하지 않고 "읽기 전용이라 못 한다"며 멈췄어요. `untrusted`에서는 명령마다 승인을 요청했어요.
  - 전역 설정(`~/.codex`)은 바꾸지 않아요. 훅이 필요한 터미널 보기를 미룬 이유예요.
- 2026-12-03 (사용자: "codex 지원이 그렇게 오래 걸린다는 것은 완전 틀린 말 같고 orca 폴더를 참고 해서 코덱스 해야할 일 구현 e2e으로 끝내버려"): 2단계를 끝냈어요. 정한 것:
  - Orca는 `~/.codex/hooks.json`에 훅을, `~/.codex/config.toml`에 폴더 신뢰를 써요. Maestro는 사용자 전역 설정을 바꾸지 않는다는 약속이 있어서 훅 없이 갔어요. 대화 ID는 새 rollout을 찾아 알고, 상태는 rollout과 화면으로 알아요. Orca도 훅이 놓치는 턴 끝을 rollout으로 메우니, rollout만으로 충분했어요.
  - 폴더 신뢰는 `-c projects=…`로 이번 실행에만 줬어요. 처음엔 경로 철자가 달라 질문이 떴고, 소문자 역슬래시 철자를 더하니 사라졌어요.
  - 사용자의 훅 검토 화면은 Maestro가 대신 답하지 않아요. 훅을 믿을지는 사용자 몫이라, 묻는 화면으로 알리고 터미널 보기에서 답하게 했어요.
  - Orca를 따라 `--no-daemon`, `check_for_update_on_startup=false`, 보낸 뒤 Enter 다시 누르기(Orca는 1.2초)를 넣었어요.
  - 실제로 돌려 보니 Codex 로딩 화면에 입력칸과 바닥줄이 먼저 그려지고 훅 검토 화면이 그 뒤에 떠서, 붙여 넣은 지시의 Enter가 훅 화면을 골랐어요. 그래서 머리줄이 "loading"을 벗어나야 준비로 봐요(Orca의 "loading 머리줄은 입력을 버린다"와 같은 판단).
  - 사용자 설정의 기본 모델(`gpt-6.2-astra`)이 이 계정에서 안 돼서 TUI의 첫 턴이 실패했어요. 채팅처럼 계정의 기본 모델을 명령줄로 줘요. 실패한 턴은 그 오류가 보이게 했어요.
- 2026-12-02 (사용자: "근데 코덱스 로고는 왜 초록색이냐?"): simple-icons의 OpenAI 마크가 옛 ChatGPT 초록(`#10A37F`)으로 칠해져 있었어요. 지금의 OpenAI·Codex 마크처럼 흰색으로 바꿨어요.
