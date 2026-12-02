---
title: 같은 폴더 워커 (maestro worktree create --here)
area: orchestration
status: done
files: [src-tauri/src/util.rs, src-tauri/src/main.rs, src-tauri/src/control.rs, src-tauri/src/agent.rs, src-tauri/src/claude.rs, src-tauri/src/helper.rs, src-tauri/src/term.rs, src-tauri/src/bin/maestro-cli.rs, src-tauri/seed/playbooks/default.md, src-tauri/seed/playbooks/multi-lens-review.md, src-tauri/seed/playbooks/review-loop.md, src/store.ts, src/types.ts, src/Sidebar.tsx, src/RightPanel.tsx, src/agentMenu.tsx, src/discard.tsx, src/nodes/AgentNode.tsx, src/nodes/WorktreeCard.tsx, scripts/sidebar-check.ts]
related: [features/orchestration/maestro-cli.md, features/orchestration/worker-hierarchy.md, features/orchestration/worker-done-notes.md, features/orchestration/merge-request.md, features/worktrees/create-worktree.md]
updated: 2026-12-02
---

# 같은 폴더 워커

## 요약

에이전트가 `maestro worktree create --here true`로 자기 폴더에 워커를 하나 더 띄워요. 워크트리, 브랜치, 준비 명령, 병합이 없어요. 턴이 끝나면 보통의 완료 메모를 부모에게 보내고 스스로 닫혀요. 리뷰, 조사, 테스트 돌려 보기, 다른 모델의 의견처럼 고치지 않는 짧은 일에 써요. 파일을 고치는 일은 지금처럼 새 워크트리로 맡겨요.

## 동작

**만들기**

- `maestro worktree create --here true --name <이름> [--prompt …] [--agent …] [--model …] [--description …] [--keep-open true]`.
- 부른 에이전트의 폴더에서 바로 시작해요. Lead가 부르면 프로젝트 폴더예요. 워커가 부르면 그 워커의 워크트리예요.
- 아무 에이전트나 부를 수 있고, 부른 쪽이 부모예요(사이드바와 캔버스의 연결).
- 권한, auto, 정보량은 보통 워커처럼 부모 것을 물려받아요. 첫 지시(`--prompt`)도 보통 워커처럼 보내요.
- `--branch`, `--base`, `--checkout`과는 함께 못 써요. Antigravity는 안 돼요(폴더마다 대화가 하나라서예요). Claude Code와 Codex는 돼요: `--here true --agent codex`로 "Claude가 짜고 Codex가 리뷰"를 해요. → [Codex](../agents/codex.md)
- 같은 폴더에 같은 이름이 이미 있으면 거절하고 `maestro send --to <이름>`을 쓰라고 알려요.

**일하는 동안**

- 브리프에 "이 폴더를 부모와 같이 써요. 맡은 파일만 고치고, 커밋·브랜치 바꾸기·stash·reset·rebase·clean은 하지 마세요. 끝낼 때 `## 보고`로 시작하세요"가 들어가요. 코드로 막지는 않아요.
- 승인 카드, 채팅, 캔버스는 보통 에이전트처럼 따로예요.

**끝나면**

- 턴이 끝나면 `[maestro] 워커 '<이름>' 완료` 메모가 부모에게 가요. → [워커 완료 메모](worker-done-notes.md)
- 그 뒤 스스로 닫혀요: 프로세스가 꺼지고 사이드바에서 빠져요. 설정과 대화 기록은 남아요.
- `maestro send --to <이름>`이나 사용자의 입력으로 다시 켜지면 같은 대화를 이어 가고, 사이드바에 다시 보여요.
- `--keep-open true`로 만들었으면 보고한 뒤에도 켜져 있어요.
- 병합 요청과 PR은 없어요(`merge-request`가 거절해요). 고친 내용은 이미 그 폴더에 있어요.

**화면**

- 사이드바: 만든 에이전트 아래로 들여 쓴 줄이에요. 둘째 줄은 브랜치 대신 "같은 폴더"예요. 닫힌 워커는 보이지 않아요(지금 화면에 연 것은 빼고).
- 변경 탭과 파일 탭: 그 폴더의 것이라 부모와 같은 목록이에요. 커밋·받기·푸시 버튼도 그 폴더에 해요. 병합 요청·PR 만들기는 없어요.
- 메뉴: "터미널 열기", "…로 열기", "폴더 경로 복사"는 그 폴더예요. "병합·PR 요청", "브랜치 이름 복사"는 없어요.
- 캔버스는 자기 것이 따로 있어요.

**버리기**

- 같은 폴더 워커를 버리면 그 워커와 대화 기록만 지워요. 폴더와 고친 내용은 남아요.
- 폴더 주인(워크트리 에이전트, Lead)을 버리면 그 폴더의 같은 폴더 워커도 함께 꺼지고 지워져요.
- 같은 폴더 워커는 캔버스에서 연결을 끊을 수 없어요(부모 목록으로 찾기 때문이에요).

## 구현

- **키와 폴더**: 에이전트는 키로 찾아요. 보통 에이전트의 키는 지금처럼 폴더 경로예요. 같은 폴더 워커의 키는 `<폴더>|<슬러그>`예요(`util::here_key`, 슬러그는 이름의 글자·숫자·`-`, 나머지는 `_`). `|`는 Windows 경로에 없는 글자예요. `util::folder_of(key)`가 폴더, `util::here_slug(key)`가 같은 폴더 워커인지를 알려 줘요.
- 실행 중인 에이전트, 승인, 스트림, 이벤트(`worktreePath`), 노트, 탭, 초안은 모두 키를 써요. 폴더가 필요한 곳만 `folder_of`로 바꿔요:
  - 실행 위치: `Agent::start`의 PTY `cwd`, `AcpCtx.cwd`, `acp_setup::plan_for`, `fork_session`, 그리기 도우미(`helper.rs`).
  - Claude 대화 기록 경로: `claude::session_file`이 키를 폴더로 바꿔요.
  - `maestro` 명령의 상대 경로: `show`, `draw --file`, `ask --file`, `ref add --path`는 `WorktreeInfo.folder` 기준이에요.
- **메타 파일**: `files()`가 폴더 에이전트의 메타 이름에 `~<슬러그>`를 붙여요(예: `agents/agent-1~리뷰.json`, Lead 폴더면 `maestro~리뷰.json`). `.notes.json`, `.settings.json`, `.brief.md`도 이 이름을 따라요.
- **AgentMeta**: `closed`(보고하고 닫힘), `keep_open`. 둘 다 거짓이면 파일에 쓰지 않아요.
- **목록**: `worktree_infos`와 `agent_files`가 각 에이전트의 `workers`에서 `|`가 든 키를 찾아 더해요. 브랜치는 그 폴더 에이전트의 것이에요. `WorktreeInfo`에 `folder`, `here`, `closed`가 있어요.
- **누가 불렀나**: `maestro_env`가 `MAESTRO_WORKTREE`(폴더)와 `MAESTRO_AGENT`(키)를 주고, 토큰은 키로 만들어요. `maestro` CLI는 `MAESTRO_AGENT`가 있으면 그것을 `X-Maestro-Worktree`로 보내요. `control::locate`는 git에 폴더를 물어 프로젝트를 찾아요. 사용자 터미널은 `MAESTRO_AGENT`도 물려받지 않아요(`term::AGENT_ENV`).
- **만들기**: `control.rs` `worktree/create`의 `--here` → `main.rs` `create_here`(메타 쓰기, 첫 지시 보관, `Agent::spawn`), 그 뒤 `link`와 `flush_kept`는 보통 워커와 같아요.
- **닫기**: `control::worker_done`이 메모를 보낸 뒤 `close_here`: `keep_open`이 아니면 `closed = true`, 프로세스 `kill`, `maestro://worktrees`. `ensure_with`가 닫힌 워커를 켤 때 `closed`를 지워요.
- **막는 곳**: `new_merge_request_in`(병합 요청, PR 초안, PR 만들기)이 거절해요. `owns_folder`는 같은 폴더 워커에게 늘 거짓이라 폴더를 지우지 않아요. `unlink_worktrees`가 거절해요.
- **버리기**: `discard_worktree`가 폴더 에이전트를 버릴 때 `drop_here_workers`로 그 폴더의 같은 폴더 워커를 `retire`하고 `forget_agent`해요.
- **캔버스 파일**: `canvas_file_key`가 `|`가 든 키는 다른 글자를 `~<16진수>`로 적어요. 한글 이름 둘이 `_`로 겹치지 않게예요. 다른 키는 예전 그대로예요.
- **화면**: `Worktree.folder/here/closed`(store.ts). `RightPanel`의 `base`는 `folder`, `worker`는 `here`가 아닐 때만. `Sidebar`는 닫힌 줄을 빼고 둘째 줄에 "같은 폴더". 사이드바 들여쓰기는 `treeRows`가 키 그대로 부모 목록을 따라가서 저절로 돼요.
- **브리프**: `MAESTRO_HINT`에 `--here true`를 언제 쓰는지, `HERE_HINT`가 같은 폴더 워커의 규칙이에요. 같은 폴더 워커에게는 PR 모드 안내와 워크트리 준비 안내가 붙지 않아요.
- **런북**: 기본 지휘의 공통 규칙에 "같은 폴더 워커" 절, multi-lens-review와 review-loop의 리뷰어가 `--here true`예요.
- 테스트: `util::tests::a_same_folder_key_keeps_its_folder`, `tests::same_folder_workers_get_canvases_of_their_own`(main.rs), `agent.rs`의 브리프 테스트, `scripts/sidebar-check.ts`의 a1.

## 제약과 알려진 문제

- 사용자의 새 에이전트 창에는 "같은 폴더" 선택지가 없어요. 에이전트가 부를 때만 만들어져요. 같은 폴더에서 직접 돌리려면 그 폴더의 터미널 탭에서 `claude`를 켜요.
- 고치는 범위는 브리프로만 정해요. 같은 폴더 워커가 커밋하거나 stash하면 부모의 일에 섞여요.
- 사용자가 같은 폴더 워커의 채팅에서 직접 말해도 턴이 끝나면 닫혀요. 다시 보내면 이어서 켜져요.
- Lead 채팅 위의 워커 목록 패널, `@이름` 멘션은 아직 없어요(2단계).
- 앱에서 직접 확인하지 않았어요. 실제 에이전트로 `--here` 워커를 만들어 보고, 닫히고 다시 켜지는 것도 아직 안 돌려 봤어요.

## 결정 기록

- 2026-12-02 (사용자: "워크트리에 에이전트 여러개는 혹시 어떤 구조려나?", Orca 오케스트레이터 분석 뒤 "설계해 줘", 추천 이유 설명 뒤 "그래 해봐"): 1단계로 만들었어요. 정한 것:
  - 기본은 지금처럼 새 워크트리이고 `--here`를 더했어요. 기존 흐름, 브리프, 병합이 안 바뀌고, 실수로 같은 파일을 같이 고치는 일을 기본에서 막아요.
  - 보고하면 저절로 닫혀요. 짧은 보조 일이라 켜 두면 사이드바와 메모리만 차지해요. 대화는 남아서 `send`로 이어 가요.
  - 고치는 범위는 브리프로만 정해요. 에이전트 명령을 코드로 막지 않는다는 원칙이고, 도구를 막아도 셸로 고칠 수 있어요.
  - 새 에이전트 창에는 넣지 않았어요. 사람이 쓸 곳이 아직 분명하지 않고, 창에 선택지가 늘어나요.
- 키 구분자는 설계 때의 `#` 대신 `|`예요. `#`은 Windows 폴더 이름에 들어갈 수 있어서예요.
