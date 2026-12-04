---
title: 같은 폴더 워커 (도우미, maestro worktree create --here)
area: orchestration
status: done
files: [src-tauri/src/util.rs, src-tauri/src/main.rs, src-tauri/src/control.rs, src-tauri/src/agent.rs, src-tauri/src/claude.rs, src-tauri/src/helper.rs, src-tauri/src/term.rs, src-tauri/src/bin/maestro-cli.rs, src-tauri/seed/playbooks/default.md, src-tauri/seed/playbooks/multi-lens-review.md, src-tauri/seed/playbooks/review-loop.md, src/store.ts, src/tabModel.ts, src/StageTabs.tsx, src/types.ts, src/Sidebar.tsx, src/sidebarModel.ts, src/agentActions.ts, src/QuickSwitch.tsx, src/RightPanel.tsx, src/agentMenu.tsx, src/discard.tsx, src/nodes/AgentNode.tsx, src/nodes/WorktreeCard.tsx, src/nodes/WorkerStrip.tsx, src/nodes/AgentRows.tsx, src/Canvas.tsx, src/ProjectMap.tsx, src/nodes/mention.ts, src/worktreeModel.ts, src/styles.css, src/ipc.ts, scripts/sidebar-check.ts, scripts/mention-check.ts, scripts/worktree-model-check.ts, src/menuModel.ts, src/discardText.ts, src/AddAgentPopup.tsx]
related: [features/canvas/two-level-canvas.md, features/ui/side-panels.md, features/ui/quick-switch.md, features/orchestration/maestro-cli.md, features/orchestration/worker-hierarchy.md, features/orchestration/worker-done-notes.md, features/orchestration/merge-request.md, features/worktrees/create-worktree.md, features/worktrees/worktree-agents.md, features/worktrees/discard-worktree.md, features/ui/stage-tabs.md, features/ui/menus-and-dialogs.md]
updated: 2026-12-05
---

# 같은 폴더 워커 (도우미)

## 요약

도우미: 에이전트가 `--here`로 만든 같은 폴더 워커예요. 에이전트가 `maestro worktree create --here true`로 자기 폴더에 워커를 하나 더 띄워요. 워크트리, 브랜치, 준비 명령, 병합이 없어요. 턴이 끝나면 보통의 완료 메모를 부모에게 보내고 스스로 닫혀요. 리뷰, 조사, 테스트 돌려 보기, 다른 모델의 의견처럼 고치지 않는 짧은 일에 써요. 파일을 고치는 일은 지금처럼 새 워크트리로 맡겨요.

한 워크트리에 에이전트가 여럿인 구조 전체(첫 에이전트, 사용자가 더한 에이전트, 도우미)와 사용자가 에이전트를 더하는 길은 [워크트리의 에이전트](../worktrees/worktree-agents.md)에 있어요. 이 문서는 그중 도우미예요.

## 동작

**만들기**

- `maestro worktree create --here true --name <이름> [--prompt …] [--agent …] [--model …] [--description …] [--keep-open true]`.
- 부른 에이전트의 폴더에서 바로 시작해요. Lead가 부르면 프로젝트 폴더예요. 워커가 부르면 그 워커의 워크트리예요.
- 아무 에이전트나 부를 수 있고, 부른 쪽이 부모예요(캔버스의 연결, 완료 메모가 가는 곳). 사이드바에서는 부모와 같은 워크트리 카드에 있어요.
- 권한, auto, 정보량은 보통 워커처럼 부모 것을 물려받아요. 첫 지시(`--prompt`)도 보통 워커처럼 보내요.
- `--branch`, `--base`, `--checkout`과는 함께 못 써요. Antigravity는 안 돼요(폴더마다 대화가 하나라서예요). Claude Code와 Codex는 돼요: `--here true --agent codex`로 "Claude가 짜고 Codex가 리뷰"를 해요. → [Codex](../agents/codex.md)
- 같은 폴더에 같은 이름이 이미 있으면 거절하고 `maestro send --to <이름>`을 쓰라고 알려요. 그 이름이 사용자가 더한 에이전트면 "이 폴더에 사용자가 더한 '<이름>' 에이전트가 있어요. 다른 --name 을 쓰세요"로 답해요(그 에이전트는 보고하지 않아서 맡길 수 없어요).

**일하는 동안**

- 브리프에 "이 폴더를 부모와 같이 써요(다른 도우미, 사용자가 이 워크트리에 더한 에이전트도 있을 수 있어요: `maestro whoami`의 `same_folder`). 맡은 파일만 고치고, 커밋·브랜치 바꾸기·stash·reset·rebase·clean은 하지 마세요. 끝낼 때 `## 보고`로 시작하세요"가 들어가요. 코드로 막지는 않아요.
- 승인 카드, 채팅, 캔버스는 보통 에이전트처럼 따로예요.

**끝나면**

- 턴이 끝나면 `[maestro] 워커 '<이름>' 완료` 메모가 부모에게 가요. → [워커 완료 메모](worker-done-notes.md)
- 그 뒤 스스로 닫혀요: 프로세스가 꺼지고 사이드바에서 빠져요. 설정과 대화 기록은 남아요.
- `maestro send --to <이름>`이나 사용자의 입력으로 다시 켜지면 같은 대화를 이어 가고, 사이드바에 다시 보여요.
- `--keep-open true`로 만들었으면 보고한 뒤에도 켜져 있어요.
- 병합 요청과 PR은 없어요(`merge-request`가 거절해요). 고친 내용은 이미 그 폴더에 있어요.

**화면**

- 사이드바: 그 폴더의 워크트리 카드 안에 있어요. 카드는 머리(워크트리) 아래에 "에이전트 N개"와 24px 에이전트 줄이 에이전트마다 하나씩 있어요(그 폴더의 첫 에이전트가 맨 위, 같은 폴더 워커와 사용자가 더한 에이전트가 그 아래). 줄에는 상태, 종류 로고, 이름, 모델(또는 기다리는 일)이 보이고, 누르면 그 에이전트의 채팅 탭이 열려요. 만든 에이전트 아래로 들여 쓰지 않아요: 들여쓰기는 워크트리 사이의 것이에요. → [사이드바](../ui/side-panels.md) "워크트리 카드와 에이전트 줄"
  - 닫힌 워커는 보이지 않아요(지금 화면에 연 것은 빼고). 그래서 워커가 일하는 동안에만 카드에 줄이 늘고, 보고하고 닫히면 다시 줄어요.
  - 카드 접힌 줄의 상태는 안의 에이전트 중 가장 급한 것이에요. 머리를 누르면 그 워크트리의 탭(캔버스)이 열려요.
  - Ctrl+Shift+↑/↓는 한 카드의 에이전트를 차례로 지나가요. 빠른 이동(Ctrl+K)에서는 이 에이전트의 줄에 "<워크트리 이름> · <프로젝트>"가 적혀요. → [빠른 이동](../ui/quick-switch.md)
  - 폴더의 첫 에이전트가 목록에 없고 같은 폴더 에이전트 하나만 보일 때(드물어요)는 그 에이전트의 줄 하나가 카드 안에 있어요.
- 탭: 같은 폴더 워커의 채팅 탭은 그 워크트리 공간의 탭 줄에서 그 워크트리의 탭들 바로 뒤에 놓여요(폴더의 캔버스가 메인 탭이고, 첫 에이전트, 사용자가 더한 에이전트의 채팅 탭과 그 폴더의 파일·터미널이 같은 줄에 있어요). 보고하고 닫힌 워커의 탭은 화면에 있을 때만 보여요: 다른 탭으로 가면 탭 줄에서 빠지고(목록에는 남아 있어요), 탭을 닫을 때 그 탭으로 가지는 않아요. → [가운데 화면 탭](../ui/stage-tabs.md) "두 공간"
- 변경 탭과 파일 탭: 그 폴더의 것이라 부모와 같은 목록이에요. 커밋·받기·푸시 버튼도 그 폴더에 해요. 병합과 PR 만들기도 그 폴더(워크트리)의 것으로 보여요(프로젝트 폴더가 아니면). → [커밋·푸시](../worktrees/commit-push.md)
- 메뉴: 같은 폴더 워커의 메뉴는 에이전트 메뉴예요(사용자가 더한 에이전트도 같아요)(에이전트 설정… · 워커 추가 · 보기 전환 · 슬립 · 읽음 표시 · ─ · 에이전트 버리기…). 폴더의 것(터미널 열기, …로 열기, 폴더 경로 복사, 병합·PR 요청, 브랜치 이름 복사, 폐기)은 그 폴더의 워크트리 메뉴에 있어요. → [메뉴, 확인 창, 토스트](../ui/menus-and-dialogs.md)
- Lead 캔버스와 프로젝트 지도: 따로 된 카드가 없어요. 그 폴더의 워크트리 카드 안에 에이전트 줄로 보여요(첫 에이전트가 맨 위, 줄을 누르면 그 에이전트가 열리고 우클릭하면 그 에이전트의 메뉴). Lead의 같은 폴더 워커는 Lead 블록 머리 아래의 줄이에요. 만든 에이전트와의 선은 그리지 않아요. 보고하고 닫히면 줄에서 빠지고 카드가 다시 줄어요. 사용자가 더한 에이전트가 다른 워크트리를 이끌면 선이 그 카드에서 나가요. → [캔버스 구성](../canvas/two-level-canvas.md) "워크트리 카드와 에이전트 줄"
- 캔버스는 워크트리의 것을 같이 써요: 같은 폴더 워커도 그 워크트리의 캔버스(하나)에 그리고, 거기서 읽고, 고른 선택을 받아요. 따로 캔버스가 없어요. 프로젝트 폴더의 워커는 Lead의 캔버스를 써요. → [캔버스 구성](../canvas/two-level-canvas.md) "워크트리마다 캔버스 하나"

**워커 목록과 @멘션**

- 에이전트의 채팅 보기(전체 화면)에서 입력창 위에 칩이 줄지어 있어요: 같은 워크트리의 다른 에이전트, 그다음 그 에이전트의 워커예요. 둘 다 없으면 줄이 없어요.
  - 같은 워크트리의 다른 에이전트: 그 폴더에서 일하는 에이전트 가운데 자기, 자기 워커, 보고하고 닫힌 워커를 뺀 것이에요. 폴더의 첫 에이전트, 사용자가 더한 에이전트, 다른 에이전트가 `--here`로 만든 워커가 여기 들어요. 폴더의 첫 에이전트가 맨 앞이고 나머지는 목록 순서예요.
  - 워커: 워크트리 워커와 같은 폴더 워커 둘 다예요. 자기가 `--here`로 만든 워커는 여기에만 나와요.
  - 둘이 다 있으면 사이에 가는 세로선이 있어요.
  - 칩: 상태 표시와 이름이에요. 같은 워크트리의 다른 에이전트 칩에는 그 사이에 종류 로고가 있어요. 누르면 그 에이전트가 열려요.
  - 보고하고 닫힌 같은 폴더 워커는 "닫힘 N" 칩 하나로 접혀 있어요. 누르면 펼쳐지고, 닫힌 워커는 점선 칩이에요. 그 칩을 누르면 열리면서 같은 대화로 다시 켜져요(사이드바에도 다시 보여요).
  - 우클릭: "열기"(닫힌 것은 "다시 열기"), "@이름"(입력창 맨 앞에 넣어요). 그 이름이 다른 에이전트에게 가는 칩(자기 워커와 이름이 같은 다른 에이전트)에는 "@이름"이 없어요.
  - 폴더에 혼자인 에이전트, 폴더에 자기와 자기 워커뿐인 에이전트는 예전과 똑같아요(워커 칩만, 워커도 없으면 줄 없음).
- 입력창 맨 앞에 `@`를 치면 목록이 떠요: 워커가 먼저, 그다음 같은 워크트리의 다른 에이전트예요. 줄 오른쪽에 "워커"나 "에이전트"가 적혀요. 고르면(Enter, Tab, 클릭) `@이름 `이 들어가요.
- `@이름 내용`을 보내면 이 에이전트가 아니라 그 에이전트에게 가요. 그 에이전트의 채팅에 직접 친 것과 같아요. 닫힌 워커면 다시 켜져요. 보낸 뒤 그 칩이 잠깐 강조돼요.
  - 이 에이전트의 런북 줄과 캔버스 선택은 같이 가지 않아요.
  - 이름에 띄어쓰기가 있어도 돼요. 이름과 통째로 맞춰 보고, 가장 긴 이름이 먼저예요. 대소문자는 가리지 않아요.
  - 이름 하나는 에이전트 하나예요. 자기 워커와 같은 워크트리의 다른 에이전트가 이름이 같으면(대소문자 무시) 워커에게 가요. 그 다른 에이전트는 `@` 목록에 없고 `@`로 부를 수 없어요(칩을 눌러 열 수는 있어요). 같은 워크트리의 다른 에이전트 둘이 이름이 같으면 앞의 것이에요.
  - 다른 에이전트가 만든 같은 폴더 워커를 `@`로 불러도 그 워커의 완료 메모는 만든 에이전트에게 가요. 부른 쪽에는 오지 않아요.
  - 맨 앞이 아닌 `@`, 목록에 없는 이름은 보통 메시지예요.
- 입력창 안내 글은 같은 워크트리에 다른 에이전트가 있으면 "메시지 입력 · /로 명령어 · @로 에이전트", 워커만 있으면 "메시지 입력 · /로 명령어 · @로 워커"예요.
- 캔버스 아래 입력창에도 `@`는 돼요. 칩 줄은 캔버스에는 없어요(에이전트가 블록과 선으로 이미 보여요).

**버리기**

- 같은 폴더 워커를 버리면("에이전트 버리기…", 확인 창 "에이전트 버리기 · <이름>") 그 워커와 대화 기록, 그 워커의 캔버스만 지워요. 폴더와 고친 내용은 남아요. 그 워커가 `--here`로 만든 워커(와 그 아래)도 함께 지워져요. 사용자가 더한 에이전트를 버릴 때도 같아요. 그중 아직 열려 있는 워커가 있으면 확인 창이 개수를 말하고 이름을 목록으로 보여 줘요(일하는 중인 것이 있으면 "지금 하는 일이 멈춰요."). → [워크트리 폐기](../worktrees/discard-worktree.md)
- 폴더의 첫 에이전트(워크트리 에이전트, Lead, 외부 워크트리의 에이전트)를 버리면 그 폴더의 다른 에이전트가 모두 함께 꺼지고 지워져요(같은 폴더 워커와 사용자가 더한 에이전트). 보고하고 닫힌 워커는 확인 창이 세지도 이름을 쓰지도 않고 함께 지워요. → [워크트리 폐기](../worktrees/discard-worktree.md)
- 같은 폴더 워커는 캔버스에서 연결을 끊을 수 없어요(끊기면 보고하지도 닫히지도 않는 워커로 남아서예요).

**사용자가 더한 에이전트와 다른 점**

- 폴더의 첫 에이전트가 아닌 에이전트는 두 가지예요: 에이전트가 `--here`로 만든 워커(도우미, 이 문서), 그리고 사용자가 워크트리에 더한 에이전트예요. 키 모양(`<폴더>|<슬러그>`), 화면의 자리(같은 카드의 에이전트 줄, 그 워크트리의 탭 옆 채팅 탭, 에이전트 메뉴), 버리는 법("에이전트 버리기…")은 같아요.
- 다른 것은 셋이에요: 더한 에이전트는 누구의 워커도 아니고(캔버스에서 워커로 연결할 수도 없어요), 완료 메모를 보내지 않고, 닫히지 않아요. 브리프도 달라요(`## 보고` 블록 없음, 자기 파일은 이름으로 커밋).
- 더하는 곳, 팝업, 이름 규칙, 브리프, 제약 → [워크트리의 에이전트](../worktrees/worktree-agents.md)

## 구현

- **키와 폴더**: 에이전트는 키로 찾아요. 폴더의 첫 에이전트의 키는 지금처럼 폴더 경로예요. 같은 폴더 워커와 사용자가 더한 에이전트의 키는 `<폴더>|<슬러그>`예요(`util::here_key`, 슬러그는 이름의 글자·숫자·`-`, 나머지는 `_`). `|`는 Windows 경로에 없는 글자예요. `util::folder_of(key)`가 폴더, `util::here_slug(key)`가 첫 에이전트가 아닌지(슬러그)를 알려 줘요. 둘을 가르는 것은 메타의 `peer`예요.
- 실행 중인 에이전트, 승인, 스트림, 이벤트(`worktreePath`), 노트, 탭, 초안은 모두 키를 써요. 폴더가 필요한 곳만 `folder_of`로 바꿔요:
  - 실행 위치: `Agent::start`의 PTY `cwd`, `AcpCtx.cwd`, `acp_setup::plan_for`, `fork_session`, 그리기 도우미(`helper.rs`).
  - Claude 대화 기록 경로: `claude::session_file`이 키를 폴더로 바꿔요.
  - `maestro` 명령의 상대 경로: `show`, `draw --file`, `ask --file`, `ref add --path`는 `WorktreeInfo.folder` 기준이에요.
- **메타 파일**: `files()`가 폴더 에이전트의 메타 이름에 `~<슬러그>`를 붙여요(예: `agents/agent-1~리뷰.json`, Lead 폴더면 `maestro~리뷰.json`). `.notes.json`, `.settings.json`, `.brief.md`도 이 이름을 따라요.
- **AgentMeta**: `closed`(보고하고 닫힘), `keep_open`, `peer`(사용자가 더한 에이전트). 거짓이면 파일에 쓰지 않아요. `peer`가 없는 예전 파일은 모두 같은 폴더 워커로 읽어요.
- **목록**: `worktree_infos`와 `agent_files`가 메타 파일로 찾아요. 프로젝트의 `agents/` 폴더를 한 번 읽고(`agent_file_names`), 폴더 에이전트의 메타 이름 옆의 `<이름>~<슬러그>.json`을 골라(`here_slugs`) 키 `<폴더>|<슬러그>`로 만들어요(`here_agents`).
  - `.notes.json`, `.settings.json`, `.stop.json`, `.brief.md`, `.json.bak`, `.json.corrupt-…`, 임시 파일은 건너뛰어요(슬러그에는 `.`과 `~`가 없어요).
  - 순서: 폴더 에이전트들(Lead, 그다음 `git worktree list` 순서), 그 뒤에 폴더마다 다른 에이전트를 슬러그 순으로. 만든 순서는 알 수 없어요.
  - 에이전트가 없는 폴더(메타 없음)는 옆 파일을 보지 않아요.
  - 브랜치는 그 폴더 에이전트의 것이에요. `WorktreeInfo`에 `folder`, `here`, `closed`, `peer`가 있어요. `peer`는 `|`가 든 키에서만 참이에요.
  - 부모의 `workers`를 따라가지 않아서, 누구의 워커도 아닌 에이전트(사용자가 더한 것)도 찾아요.
- **누가 불렀나**: `maestro_env`가 `MAESTRO_WORKTREE`(폴더)와 `MAESTRO_AGENT`(키)를 주고, 토큰은 키로 만들어요. `maestro` CLI는 `MAESTRO_AGENT`가 있으면 그것을 `X-Maestro-Worktree`로 보내요. `control::locate`는 git에 폴더를 물어 프로젝트를 찾아요. 사용자 터미널은 `MAESTRO_AGENT`도 물려받지 않아요(`term::AGENT_ENV`).
- **만들기**: `main.rs` `create_here(…, kind: HereKind)`가 둘 다 만들어요(메타 쓰기, 첫 지시 보관, `Agent::spawn`).
  - `HereKind::Helper { keep_open }`: `control.rs` `worktree/create`의 `--here`. 그 뒤 `link`와 `flush_kept`는 보통 워커와 같아요.
  - `HereKind::Peer`: tauri 명령 `add_agent`(`ipc.addAgent`). 메타에 `peer: true`. `link`도 첫 지시도 없어요. 끝나면 `maestro://worktrees`를 보내요.
  - `check_here_agent`가 Antigravity를 두 경우 모두 거절해요. 같은 슬러그의 메타가 이미 있으면 `here_taken`이 종류에 맞는 말로 거절해요.
  - `add_agent`: 폴더가 이 프로젝트의 워크트리가 아니면 "이 프로젝트에 없는 워크트리예요", 그 폴더에 에이전트가 없으면 "이 워크트리에는 아직 에이전트가 없어요". 이름은 `peer_name`이 정해요(같은 폴더의 이름과 대소문자 무시로 겹치거나 같은 슬러그의 메타가 있으면 쓰인 이름).
- **닫기**: `control::worker_done`이 `after_turn(here, peer, 부모 있음)`으로 정해요: 부모가 있고 `peer`가 아니면 메모, 그중 `here`면 `close_here`. `close_here`는 `keep_open`이나 `peer`면 닫지 않아요. 아니면 `closed = true`, 프로세스 `kill`, `maestro://worktrees`. `ensure_with`가 닫힌 워커를 켤 때 `closed`를 지워요.
- **막는 곳**: `new_merge_request_in`(`maestro merge-request --to <같은 폴더 워커>`)이 거절해요. `owns_folder`는 `|`가 든 키에게 늘 거짓이라 폴더를 지우지 않아요. `unlink_worktrees`가 거절해요. `link`는 `peer`를 워커로 두는 연결을 거절해요("워크트리에 더한 에이전트는 워커가 될 수 없어요").
- **병합 요청·PR**: 화면의 요청(`request_merge`, `pr_draft`, `create_pr`)은 `worker_info`가 `merge_folder`로 키를 폴더로 바꿔서, 그 폴더의 어느 에이전트 키로 불러도 워크트리(폴더 에이전트)의 요청이 돼요. 프로젝트 폴더는 `<프로젝트>|<이름>`이어도 거절해요.
- **버리기**: `discard_worktree`가 `goes_with(대상, 에이전트들)`로 함께 갈 에이전트를 고르고 `stop_agents`로 먼저 끄고(`retire`), 폴더를 지운 뒤에 `forget_agent`해요. 폴더를 지우지 못하면(잃는 작업이 남음, 파일이 잠김) 그 에이전트들의 메타와 대화는 남아요. 폴더 에이전트면 그 폴더의 `|` 에이전트 전부, `|` 에이전트면 같은 폴더에서 그 아래(`workers`)의 `|` 에이전트예요. 다른 폴더의 에이전트는 고르지 않아요. 하나라도 함께 갔으면 `maestro://worktrees`를 보내요. `forget_agent`는 `|` 에이전트의 캔버스 파일과 `.bak`도 지워요.
- **캔버스 파일**: `canvas_file_key`가 `|`가 든 키는 다른 글자를 `~<16진수>`로 적어요. 한글 이름 둘이 `_`로 겹치지 않게예요. 다른 키는 예전 그대로예요.
- **화면**: `Worktree.folder/here/closed/peer`(store.ts). 폴더 규칙은 `src/worktreeModel.ts`(순수): `folderOf`, `folderKey`, `isPrimaryKey`, `agentsIn`, `primaryOf`, `visibleIn`. store의 `remove(path)`는 폴더 에이전트면 그 폴더의 에이전트와 그 탭을 모두 빼요. `RightPanel`의 `base`는 `folder`, 병합·PR 버튼(`GitBar`의 `worker`)은 `folderMerges(wt.folder, repo.root)`(프로젝트 폴더가 아닌 폴더)예요. 사이드바는 `sidebarModel.ts`의 `cardRows`가 에이전트를 폴더 키로 묶어 카드(`CardRow`: `key`, `folder`, `primary`, `agents`)를 만들고, `isListed`가 닫힌 워커를 빼요(화면에 열린 것은 남겨요). `Sidebar.tsx`는 카드마다 `SessionRow`(머리) 하나와, `agents`가 둘 이상이면 에이전트마다 `AgentRow`(`.sess-agent`)를 그려요. 머리의 레인은 `cardStatus(agents)`, 머리 클릭은 `agentActions.ts`의 `folderTarget(w)`예요. 같은 폴더의 `workers` 항목은 카드의 아래(다른 폴더)로 치지 않아서 들여쓰기가 생기지 않아요. `QuickSwitch.tsx`는 `w.here`인 에이전트의 `meta`에 그 폴더 첫 에이전트의 이름을 붙여요.
- **워커 목록과 @멘션**: `WorkerStrip.tsx`의 `useWorkers(path)`가 그 에이전트의 `workers` 키를 store의 워크트리로 바꿔요. `WorkerStrip`은 `Composer`의 `strip`(전체 화면 채팅만)일 때 그려요. 칩은 `useStore.select`로 열어요. 닫힌 워커는 보기가 열리며 `ensure_with`가 `closed`를 지워요. `mention.ts`의 `mentionOf`(이름 통째 맞춤, 긴 이름 먼저)와 `mentionChoices`(`@` 메뉴)를 `Composer`가 써요. 보내기는 `ipc.send(root, 받는 에이전트의 키, 내용, 첨부)`예요. 시험: `scripts/mention-check.ts`(`npm test`).
  - 같은 워크트리의 다른 에이전트: `worktreeModel.ts`의 `mates(worktrees, path)`(순수)가 골라요. `visibleIn`(그 폴더의 닫히지 않은 에이전트, 첫 에이전트 먼저)에서 자기와 자기 `workers`를 빼요. 혼자인 에이전트는 `[]`예요. `WorkerStrip.tsx`의 `useMates(path)`가 store에서 읽어요(비면 늘 같은 빈 배열).
  - `WorkerStrip({ workers, mates, sent, onMention })`: `mates` 칩(`data-mate`, `AgentGlyph` + `AgentLogo` + 이름), 둘 다 있으면 `.worker-strip-sep`, 열린 워커, "닫힘 N", 펼친 닫힌 워커 순서예요. 둘 다 비면 그리지 않아요. 뿌리의 `aria-label`은 "에이전트"예요. 우클릭 메뉴의 "@이름"은 `mentionTargets(workers, mates)`에 든 칩에만 넣어요(입력창의 `named`와 같은 목록).
  - `@`가 부를 수 있는 이름: `mention.ts`의 `mentionTargets(workers, mates)`가 워커, 그다음 `mates` 순서로 잇고, 이미 나온 이름(대소문자 무시)은 빼요. `Composer`의 `named`가 이것이라 `mentionOf`, `mentionChoices`, 보내기는 그대로예요. 메뉴는 `/` 메뉴와 같은 목록에 들어가요. 줄마다 `kind`(`"worker"` / `"mate"`, slashCommands.ts `MenuRow`)가 있고, 오른쪽 글 "워커"(`WORKER`) · "에이전트"(`MATE`)는 보여 주기만 해요. `@이름`으로 그릴지, 고르면 `@이름 `을 넣을지는 `isMention(row)`가 `kind`로 정해요(채팅 런타임만 아는 `/` 명령도 출처가 "에이전트"라서 글로 가르면 안 돼요). 메뉴 줄의 key는 `kind:출처:이름`이에요.
  - 백엔드는 바뀌지 않았어요. 완료 메모는 `control::worker_done`이 `parent_of`(그 워커를 `workers`에 둔 에이전트)에게 보내서, 누가 `@`로 불렀는지는 상관없어요.
- **브리프**: `MAESTRO_HINT`에 `--here true`를 언제 쓰는지와 `maestro whoami`의 `same_folder`(같은 폴더의 다른 에이전트)가, `HERE_HINT`에 같은 폴더 워커의 규칙이 있어요. `HERE_HINT`는 그 폴더에 다른 도우미와 사용자가 더한 에이전트도 있을 수 있다고 알려요. 세 글은 `--here` 에이전트를 "helper"로 불러요. 같은 폴더 워커에게는 PR 모드 안내와 워크트리 준비 안내가 붙지 않아요. 사용자가 더한 에이전트는 `HERE_HINT` 대신 `PEER_HINT`를 받고, PR 모드면 워커의 PR 안내(`WORKER_PR_HINT`)도 받아요(그 폴더의 브랜치에 커밋하니까요).
- **런북**: 기본 지휘의 공통 규칙에 "같은 폴더 워커" 절(끝 줄: 같은 워크트리의 다른 에이전트(`maestro whoami`의 `same_folder`)가 고치고 있는 파일은 건드리지 않고, 필요하면 `maestro send`로 말하기), multi-lens-review와 review-loop의 리뷰어가 `--here true`예요.
- **탭, 메뉴, 폐기 글**: 탭은 `tabModel.ts`(닫힌 도우미의 탭은 화면에 있을 때만 그리고, 닫을 때의 다음 탭으로 고르지 않아요), 메뉴는 `menuModel.ts`의 `menuIds("agent", …)`(끝 항목 `dropAgent`), 확인 글은 `discardText.ts`(`dropAgentText`, 닫힌 도우미를 세지 않는 `othersOf`)예요.
- 테스트: `util::tests::a_same_folder_key_keeps_its_folder`, `a_slug_keys_back_to_itself`, `tests::same_folder_workers_get_canvases_of_their_own`(main.rs), `agent.rs`의 브리프 테스트, `scripts/sidebar-check.ts`의 a1(같은 폴더의 에이전트는 한 카드에 첫 에이전트부터, 더한 에이전트도 같은 카드, 첫 에이전트가 목록에 없어도 카드 하나, 에이전트가 만든 워크트리는 그 폴더의 카드 아래, 숨은 에이전트는 카드를 한 에이전트로 남기고 제 워크트리는 그대로 아래에)과 d(Ctrl+Shift+↑/↓ 순서), f(`isListed`, `cardStatus`).
  - 목록과 종류(main.rs): `here_agents_are_found_by_their_meta_files`, `info_tells_a_peer_from_a_helper`, `an_added_agent_is_named_after_its_kind_and_numbered_when_taken`, `antigravity_is_never_a_second_agent_of_a_folder`, `a_taken_here_name_says_whose_it_is`.
  - 버리기와 병합(main.rs): `discarding_a_folder_takes_all_its_agents_and_a_peer_only_its_helpers`, `the_project_folder_is_never_merged_whichever_agent_asks`.
  - 메모와 명령(control.rs): `only_a_helper_reports_and_closes`, `a_card_says_helper_or_peer`, `a_name_goes_to_my_worker_then_to_my_folder`. 메타(agent.rs): `an_old_meta_reads_as_a_helper_and_peer_is_written_only_when_set`.
  - 화면 규칙: `scripts/worktree-model-check.ts`(`npm test`). 사이드바가 따로 가진 폴더 규칙(`cardRows`의 `key`)이 `worktreeModel.folderKey`와 같은지도 여기서 봐요.
  - 캔버스 카드: `scripts/worktree-model-check.ts`의 `cardsOf`(열린 워커는 줄, 닫힌 워커는 어느 줄에도 없음, 혼자면 줄 없음), `cardKeyOf`(열림·닫힘·목록에 없음 모두 폴더의 카드), `cardTree`, `orchLines`(만든 에이전트와의 선 없음), `repoint`(예전 카드에 이어 둔 선이 폴더의 카드로), `foldersAbove`. 캔버스 파일은 에이전트마다: `same_folder_workers_get_canvases_of_their_own`(main.rs), `an_agent_beside_the_lead_keeps_a_canvas_of_its_own`(control.rs). `maestro canvas`의 선 이름: `a_line_on_a_shared_card_names_its_real_agents`(canvas.rs).
  - 탭, 메뉴, 폐기 글: `scripts/tabs-check.ts`(숨긴 탭은 다음 탭이 되지 않음, 워크트리 탭을 닫으면 숨긴 탭도 닫힘), `scripts/menu-check.ts`(첫 에이전트가 아닌 에이전트의 메뉴와 `dropAgent`), `scripts/discard-check.ts`(`othersOf`가 닫힌 도우미를 빼고, 보이는 에이전트가 하나면 예전 글 그대로).
  - 칩 줄과 `@`: `scripts/worktree-model-check.ts`의 `mates`(더한 에이전트는 첫 에이전트와 그 열린 워커를 봄, 자기·닫힌 것·자기 워커는 빠짐, 첫 에이전트는 더한 에이전트를 보고 자기 워커는 안 봄, 혼자면 `[]`, 슬래시와 대소문자가 섞인 경로), `scripts/mention-check.ts`의 `mentionTargets`(워커 먼저, 워커와 이름이 같은 에이전트는 빠짐, `mentionOf`가 같은 워크트리의 에이전트를 맞춤, `mentionChoices`가 둘 다 나열).

## 제약과 알려진 문제

- 목록이 메타 파일을 따라서, 부모가 사라진 예전 같은 폴더 워커의 메타가 남아 있으면 그것도 목록에 나와요(닫힌 것은 사이드바에 보이지 않아요).
- 사용자가 더한 에이전트의 이름을 바꿔도 키(슬러그)는 처음 이름 그대로예요.
- Lead 캔버스와 지도에서 닫힌 워커는 보이지 않아요. 다시 열려면 만든 에이전트의 채팅 위 칩 줄 "닫힘 N"이나 빠른 이동을 써요.
- 고치는 범위는 브리프로만 정해요. 같은 폴더 워커가 커밋하거나 stash하면 부모의 일에 섞여요.
- 사용자가 같은 폴더 워커의 채팅에서 직접 말해도 턴이 끝나면 닫혀요. 다시 보내면 이어서 켜져요.
- 닫힌 워커를 칩으로 열면 보기만 해도 다시 켜져요. 다음 턴이 끝날 때 다시 닫혀요.
- 자기 워커와 이름이 같은 같은 워크트리의 에이전트는 `@`로 부를 수 없어요(워커가 먼저예요). 칩으로 열어서 직접 말해요.
- 같은 워크트리의 다른 에이전트 칩 줄과 그 `@`는 개발 빌드에서 움직여 보지 않았어요(타입 검사와 `npm test`만).
- 앱 화면을 눈으로 보지는 않았어요. 개발 빌드를 원격 디버깅으로 움직여 확인했어요: 워커 줄, `@` 메뉴와 이름 채우기, `@리뷰 …`가 그 워커에게만 가는 것, Lead가 실제로 `--here` 워커를 만들고 그 워커가 보고하고 닫히는 것, "닫힘 1"과 펼치기, 칩으로 다시 켜기.

## 결정 기록

- 2026-12-02 (사용자: "워크트리에 에이전트 여러개는 혹시 어떤 구조려나?", Orca 오케스트레이터 분석 뒤 "설계해 줘", 추천 이유 설명 뒤 "그래 해봐"): 1단계로 만들었어요. 정한 것:
  - 기본은 지금처럼 새 워크트리이고 `--here`를 더했어요. 기존 흐름, 브리프, 병합이 안 바뀌고, 실수로 같은 파일을 같이 고치는 일을 기본에서 막아요.
  - 보고하면 저절로 닫혀요. 짧은 보조 일이라 켜 두면 사이드바와 메모리만 차지해요. 대화는 남아서 `send`로 이어 가요.
  - 고치는 범위는 브리프로만 정해요. 에이전트 명령을 코드로 막지 않는다는 원칙이고, 도구를 막아도 셸로 고칠 수 있어요.
  - 새 에이전트 창에는 넣지 않았어요. 사람이 쓸 곳이 아직 분명하지 않고, 창에 선택지가 늘어나요. (2026-12-04에 사람이 같은 폴더에 에이전트를 더하는 길이 따로 생겼어요: "에이전트 추가". 도우미가 아니라 닫히지 않는 에이전트예요. → [워크트리의 에이전트](../worktrees/worktree-agents.md))
- 키 구분자는 설계 때의 `#` 대신 `|`예요. `#`은 Windows 폴더 이름에 들어갈 수 있어서예요.
- 2026-12-04 (사용자: "#46도 해야 하는 거 아니야?", "응 #46 해줘"): 2단계로 워커 목록과 `@멘션`을 넣었어요. 정한 것:
  - 목록은 같은 폴더 워커만이 아니라 그 에이전트의 워커 전부예요. 사용자에게는 둘 다 "내 워커"라서예요.
  - 목록은 전체 화면 채팅에만 두었어요. 캔버스에는 워커가 블록과 선으로 이미 있어요.
  - 닫힌 워커는 따로 창을 두지 않고 "닫힘 N"으로 접었어요. 늘 보이면 줄이 길어지고, 안 보이면 찾을 길이 없어서예요.
  - `@이름`은 맨 앞에서만 받아요. 글 가운데의 `@`는 경로나 메일 주소일 수 있어요.
  - 워커에게 가는 메시지에는 이 에이전트의 런북 줄과 캔버스 선택을 붙이지 않아요. 그 워커의 채팅에 직접 친 것과 같게 했어요.
- 2026-12-04 (사용자: "워크트리가 탭 그룹을 가지는 게 맞는 거 같고", "응 설계안 정리해줘"): 워크트리 그릇의 첫 단계로 사용자가 더한 에이전트(`peer`)를 백엔드에 넣었어요. 정한 것:
  - 키는 그대로예요(`<폴더>|<슬러그>`). 옮기기가 없고, 예전 메타는 모두 같은 폴더 워커로 읽혀요.
  - 종류는 `HereKind`(도우미 / 더한 에이전트) 하나로 나눠요. 불리언 둘이면 뜻 없는 조합이 생겨요.
  - 목록은 메타 파일로만 찾아요. `--here` 워커는 늘 만든 쪽의 폴더에 키가 생겨서, 예전의 `workers` 따라가기가 찾던 것을 모두 찾고 누구의 워커도 아닌 에이전트도 찾아요.
  - 더한 에이전트는 워커로 연결할 수 없어요. "누구의 워커도 아니고 메모도 없다"에 반쯤인 상태를 두지 않으려는 것이에요.
  - 빈 이름은 백엔드가 정해요(`peer_name`). 슬러그 규칙을 화면에 한 벌 더 두지 않아요.
- 2026-12-04 (워크트리 그릇 둘째 단계): 사이드바와 빠른 이동이 에이전트를 워크트리로 묶어 보여요. 같은 폴더 워커는 만든 에이전트 아래 들여 쓴 행에서 같은 카드의 에이전트 줄로 옮겼어요. 정한 것:
  - 에이전트가 하나인 워크트리는 예전 행 그대로예요. 줄은 둘 이상일 때만 생겨요. 워커가 닫히면 다시 행 하나라서, `--here`를 쓰지 않는 사람에게는 달라지는 것이 없어요.
  - 줄의 글자는 이름이에요(종류가 아니라). `@이름`, `--to 이름`으로 부르는 것이 보여야 해요.
  - 저장하는 것은 바꾸지 않았어요. 접기 목록(`maestro.foldedAgents`)의 값도 첫 에이전트의 키 = 폴더라 그대로 읽혀요.
- 2026-12-04 (워크트리 그릇 여섯째 단계): Lead 캔버스와 프로젝트 지도에서 같은 폴더 워커와 더한 에이전트를 따로 된 카드 대신 그 폴더 카드의 에이전트 줄로 그려요. 정한 것:
  - 캔버스는 에이전트마다 그대로예요. 바뀐 것은 Lead 캔버스와 지도가 그리는 카드예요. (2026-12-05에 워크트리마다 하나로 바뀌었어요 → [캔버스 구성](../canvas/two-level-canvas.md) 결정 기록)
  - 닫힌 워커는 줄에도 없어요(사이드바와 같은 규칙). 예전에는 닫힌 워커의 카드와 선이 Lead 캔버스에 계속 남았어요.
  - 예전 카드에 이어 둔 프롬프트 선은 그 폴더의 카드로 옮기되 여전히 그 워커에게 보내요. 선이 가리키던 에이전트가 바뀌면 안 돼서예요.
- 2026-12-04 (워크트리 그릇 마지막 단계, 문서 정리): 이 문서를 도우미(에이전트가 `--here`로 만든 같은 폴더 워커)의 문서로 좁히고, 여러 에이전트가 한 워크트리를 쓰는 구조 전체는 [워크트리의 에이전트](../worktrees/worktree-agents.md)로 옮겼어요. 정한 것:
  - 이름 "같은 폴더 워커"는 그대로 둬요. 화면과 오류 글("같은 폴더 워커는 연결을 끊을 수 없어요"), 기본 런북의 절 이름이 이 말이에요. "도우미"는 사용자가 더한 에이전트와 가를 때 쓰는 짧은 말이에요. → [용어](../ui/terms.md)
  - `--here`는 도우미의 길로만 남겨요. 사람이 더하는 에이전트는 명령이 아니라 화면("에이전트 추가")에서 만들어요.
  - 브리프의 세 글(`MAESTRO_HINT`, `HERE_HINT`, `PEER_HINT`)이 같은 말을 쓰게 맞췄어요: 폴더와 브랜치를 합쳐 "worktree", 디스크의 자리는 "folder", `--here` 에이전트는 "helper". 규칙은 바꾸지 않았어요. `HERE_HINT`에는 사용자가 더한 에이전트도 그 폴더에서 일할 수 있다는 구절 하나, `MAESTRO_HINT`의 `maestro whoami` 설명에는 `same_folder` 하나가 늘었어요.
