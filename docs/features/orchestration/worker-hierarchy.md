---
title: 에이전트 계층 (상위 블록 → 에이전트 연결)
area: orchestration
status: done
files:
  - src-tauri/src/main.rs
  - src-tauri/src/agent.rs
  - src-tauri/src/control.rs
  - src/Canvas.tsx
  - src/ProjectMap.tsx
  - src/Sidebar.tsx
  - src/sidebarModel.ts
  - src/worktreeModel.ts
  - src/NewAgentDialog.tsx
  - src/Workspace.tsx
  - src/store.ts
related:
  - features/orchestration/merge-request.md
  - features/orchestration/maestro-agent.md
  - features/orchestration/worker-done-notes.md
  - features/orchestration/maestro-cli.md
  - features/canvas/two-level-canvas.md
  - features/ui/side-panels.md
  - reference/tauri-commands.md
  - reference/storage-layout.md
  - features/orchestration/same-folder-workers.md
  - features/worktrees/worktree-agents.md
updated: 2026-12-04
---

# 에이전트 계층 (상위 블록 → 에이전트 연결)

## 요약

에이전트끼리는 "상위 블록 → 에이전트" 관계로 이어져요. 관계는 상위 에이전트 메타의 `workers` 배열(에이전트 워크트리 경로 목록)에 저장되고, 항상 트리 모양을 유지해요(에이전트는 상위가 하나뿐, 고리 금지, Lead는 에이전트가 될 수 없음). 캔버스의 `orchestrates` 선과 사이드바의 들여쓰기 트리는 모두 이 값에서 그려져요. 사이드바의 들여쓰기는 워크트리(폴더) 사이의 것이에요: 같은 폴더의 에이전트는 한 카드에 있고, 다른 폴더에 있는 에이전트의 워크트리만 아래에 달려요.

## 동작

- Lead 캔버스에서 카드의 점을 다른 카드로 끌면, 끈 쪽이 상위, 놓은 쪽이 에이전트가 돼요.
- 카드에서 선을 끌어 빈 캔버스에 놓으면 새 에이전트 창이 에이전트 모드(`새 에이전트 · <부모 이름>`)로 열려요. 만들면 그 카드의 에이전트로 연결되고 고정 탭으로 열려요. 사이드바 행 메뉴와 에이전트 헤더 ⋯의 "에이전트 추가"도 같은 창이에요. → [에이전트 만들기](../worktrees/create-worktree.md)
- Lead 캔버스 도구 막대의 "에이전트"(주 버튼)도 Lead를 상위로 해서 같은 대화상자를 열어요. 다른 에이전트의 캔버스(에이전트 캔버스)에는 이 버튼이 없어요. 에이전트 아래 에이전트는 사이드바 행 메뉴·에이전트 헤더 ⋯의 "에이전트 추가"나, 그 캔버스의 에이전트 블록에서 선을 끌어 빈 곳에 놓아 만들어요.
- 선을 클릭해 선택하면 `×` 버튼이 나오고, 누르거나 `Delete` 키로 연결을 끊어요.
- 다른 상위로 연결하면 이전 상위에서는 빠져요.
- 사용자가 워크트리에 더한 에이전트는 에이전트로 연결할 수 없어요("워크트리에 더한 에이전트는 워커가 될 수 없어요"). 상위가 될 수는 있어요. → [워크트리의 에이전트](../worktrees/worktree-agents.md)
- 두 워크트리가 서로를 이끌게 되는 선은 거절해요("연결하면 고리가 생겨요"). 예: 워크트리 A에 더한 에이전트가 워크트리 B를 이끌 때 B → A 선.
- Lead 캔버스와 프로젝트 지도에서 선은 워크트리 카드 사이에 그려요. 카드는 워크트리(폴더)마다 하나라서:
  - 카드의 에이전트 누구든(첫 에이전트, 같은 폴더 에이전트, 사용자가 더한 에이전트) 다른 워크트리의 에이전트를 이끌면 그 카드에서 그 워크트리의 카드로 선이 가요. 한 카드의 두 에이전트가 같은 워크트리의 에이전트들을 이끌면 선이 둘이에요(선마다 라벨이 따로예요).
  - 같은 폴더 에이전트와 만든 에이전트 사이에는 선이 없어요. 둘은 같은 카드의 에이전트 줄이에요(닫힌 에이전트는 줄에도 없어요).
  - 선을 끊으면 선이 말하는 진짜 에이전트의 연결이 끊겨요. 확인 창의 이름도 그 에이전트의 이름이에요.
  - 카드에서 카드로 새로 끄는 선은 두 카드의 첫 에이전트를 이어요. 줄에 있는 에이전트를 상위로 하려면 그 에이전트의 메뉴 "에이전트 추가"나 `maestro worktree create`를 써요.
  - 캔버스도 고리를 폴더 사이로 봐서, 백엔드가 거절할 선은 처음부터 이어지지 않아요.
  - → [캔버스 구성](../canvas/two-level-canvas.md) "워크트리 카드와 에이전트 줄"
- 사이드바는 워크트리(폴더)마다 카드 하나를 그리고, Lead의 폴더를 맨 위에, 그 에이전트의 워크트리를 들여쓰기로 아래에 보여요. 들여쓰기는 워크트리 사이의 것이에요.
  - 어떤 카드의 에이전트(첫 에이전트, `--here` 도우미, 사용자가 더한 에이전트 누구든)의 `workers`에 다른 폴더의 에이전트가 있으면 그 폴더의 카드가 아래에 달려요. 사용자가 더한 에이전트가 만든 워크트리도 그 에이전트의 폴더 아래예요.
  - 같은 폴더의 에이전트(`--here` 도우미)는 들여쓰지 않아요. 만든 에이전트와 같은 카드의 에이전트 줄이에요. → [같은 폴더 에이전트](same-folder-workers.md)
  - 보고하고 닫힌 도우미가 만든 워크트리는 도우미가 목록에서 빠진 뒤에도 그 카드 아래에 남아요. 보이는 에이전트가 하나도 없는 폴더(예: 에이전트 없는 외부 워크트리를 숨겼을 때)는 카드가 없고, 그 아래 워크트리는 그 자리로 올라와요.
  - 들여쓰기는 3단계까지이고, 더 깊은 워크트리는 3단계 자리에 두고 툴팁에 "N단계 아래 에이전트"를 적어요. 깊이마다 1px 세로 안내선이 이끄는 카드의 상태 레인 가운데를 지나요. 아무도 이끌지 않는 워크트리는 Lead의 트리 다음에 들여쓰기 없이 와요(그 아래 워크트리도 같이). 이름 옆 개수 칩은 바로 아래 워크트리 수예요(카드 안의 에이전트 수가 아니에요). → [사이드바](../ui/side-panels.md)
- 에이전트 메뉴의 "워커 추가"(사이드바 행, 에이전트가 여럿인 카드에서는 에이전트 줄)는 그 에이전트를 상위로 해서 새 에이전트 창(`새 에이전트 · <저장소>`)을 열어요. Lead가 아닌 에이전트 아래에도, 사용자가 더한 에이전트 아래에도 에이전트를 둘 수 있어요.
- 프로젝트 캔버스(`ProjectMap`)는 읽기 전용 트리예요. 연결은 Lead 캔버스에서만 바꿔요. 카드 아래쪽에 `에이전트 N`이 보여요.
- 에이전트가 한 턴을 끝내면 상위 에이전트 입력창에 완료/실패 메모가 붙어요(별도 문서). 사용자가 더한 에이전트는 누구의 에이전트도 아니라 메모를 보내지 않아요. → [에이전트 완료 메모](worker-done-notes.md)
- 상위는 자기 에이전트의 지금 턴을 `maestro stop --to <에이전트>`로 멈출 수 있어요(중단 버튼과 같아요). 바로 아래 에이전트만 되고, 나 자신·상위·형제·에이전트의 에이전트는 거절돼요. 멈춘 에이전트는 켜진 채 남고, 다음 지시 앞에 멈췄다는 `[maestro]` 메모를 받아요. → [maestro CLI](maestro-cli.md)
- 병합 요청(`maestro merge-request`)은 프로젝트의 Lead만 할 수 있어요. 중간 상위(에이전트를 거느린 에이전트)는 요청할 수 없어요. 대상은 계층과 상관없이 이 프로젝트의 어떤 워크트리든(하위 에이전트, 독립 에이전트, 외부 워크트리) 되고(사용자가 더한 에이전트를 지정하면 그 워크트리, 같은 폴더 에이전트는 합칠 브랜치가 따로 없어 거절), 결과 메모(`[maestro] 병합 …`)는 요청한 Lead에게 가요. 대상 에이전트의 카드에는 `병합 요청` 칩이 붙어요. 에이전트 자신은 보통 기준 브랜치에 합치지 않고 작업이 끝났다고 답해요(직접 합치기, 푸시, PR 만들기·병합은 사용자가 직접 부탁할 때만 해요. Maestro가 막지는 않고, 실행하면 승인 카드를 거쳐요). → [병합 요청](merge-request.md)
- PR 모드(R6)에서는 에이전트의 PR이 그 에이전트 카드·블록 머리·사이드바 줄에 `PR #N` 칩으로 보이고(CI 실패면 빨갛게), PR 카드는 요청한 Lead의 블록에 떠요. PR 메모(`[maestro] PR 생성 …`, `… CI 실패 …`, `… 병합 완료 …`)도 요청한 Lead에게 가요. 키는 요청 결과가 `merge:<에이전트 경로>`, PR 이후 상태가 `pr:<에이전트 경로>`예요(에이전트 완료 메모의 키 = 에이전트 이름과 겹치지 않아요). → [PR 모드](pr-mode.md)

## 구현

- 저장: `AgentMeta.workers: Vec<String>` (`agent.rs`). `WorktreeInfo.workers`로 프론트에 나가요.
- 연결: `link_worktrees(project_root, parent, child)` → `link()` (`main.rs`).
  - `is_root(root, child)`면 거부해요. child의 메타가 `peer`(사용자가 더한 에이전트)여도 거부해요.
  - `agent_files()`로 Lead와 모든 워크트리, 각 폴더의 다른 에이전트(메타 파일로 찾아요)의 메타를 읽고, 순수 함수 `relink(tree, parent, child)`로 새 `workers`를 계산해요.
  - `relink`는 에이전트 사이의 고리를 본 뒤 폴더 사이의 고리도 봐요: parent의 폴더 위에 있는 폴더들(다른 폴더에서 그 폴더의 에이전트를 이끄는 쪽, 그 위)에 child의 폴더가 있으면 거부해요. parent와 child가 같은 폴더면(같은 폴더 에이전트) 보지 않아요.
  - `relink`는 자기 자신 연결, 메타 없는 상위, 고리(child가 parent의 조상)를 거부해요. child는 모든 목록에서 빠지고 parent 목록 끝에 붙어요. 경로 비교는 대소문자와 `\`/`/`를 무시해요.
  - 바뀐 메타만 다시 써요. 테스트: `relink_keeps_a_tree`.
- 해제: `unlink_worktrees(project_root, parent, child)`는 parent 메타의 `workers`에서 child를 빼요. 같은 폴더 에이전트는 거절해요(끊기면 보고하지도 닫히지도 않아요).
- 폐기: `discard_worktree`는 관리 워크트리든 외부 워크트리든 `forget_agent`로 모든 메타의 `workers`에서 그 경로를 빼요(경로 표기는 `\`/`/`·대소문자 무시).
- CLI: `maestro worktree create`로 만든 워크트리는 `link(app, root, me, new)`로 호출한 에이전트의 에이전트가 돼요. `maestro whoami`는 `parent`와 `workers`를 보여 줘요(`control::parent_of`). `maestro stop`은 호출자 메타의 `workers`에 대상 경로가 있을 때만 멈춰요(`control::check_stop`, 경로는 `util::path_key`로 비교).
- 캔버스(`Canvas.tsx`):
  - `linkFor(a, b)`: 두 카드면 `{kind: "child"}`. 대상이 `isMaestro`이거나 이미 에이전트면 `null`. 고리는 폴더 사이로 봐요: `foldersAbove(worktrees, 상위)`(worktreeModel.ts)에 대상의 폴더가 있으면 `null`(백엔드 `relink`와 같은 판정). `isValidConnection`도 이 함수를 써요.
  - `onConnect` → `ipc.linkWorktrees` 후 `refreshWorktrees`.
  - `onConnectEnd`: 시작 노드가 카드이고 `toNode`가 없으면 `onNewAgent({ parentPath })`. `GroupView`(Workspace.tsx)가 스토어 `openNewAgent({ root, mode: "worker", parentPath })`로 새 에이전트 창을 열고, `NewAgentDialog`가 생성 후 `ipc.linkWorktrees(root, parentPath, info.path)`를 불러요.
  - 선은 `worktrees[].workers`에서 매번 다시 그려요. id는 `orch_<parent>><child>`, `data.kind = "orchestrates"`, `className: "orch"`, 애니메이션 있음. Lead 캔버스(`hub`)에서만 그려요. `orchestrates` 선은 캔버스 파일에 저장하지 않아요.
  - 선의 끝은 카드예요: `idOf(path)` = `card_<cardKeyOf(worktrees, path)>`. id는 진짜 에이전트의 키 그대로이고, `data.parent`·`data.child`에도 그 키를 적어요. 두 끝이 같은 카드면(같은 폴더 에이전트) 그리지 않아요.
  - `onEdgesDelete`: `orchestrates` 선이면 `ipc.unlinkWorktrees`. 누구를 끊을지는 선의 `data.parent`·`data.child`로 정하고, 없으면(예전 선) 카드의 에이전트예요.
  - `treeLayout()`: `cardTree(worktrees)`(카드의 아래 = 그 폴더 모든 에이전트의 에이전트가 속한 카드)를 받아 Lead를 맨 위에 두고 에이전트를 아래에 배치해요. 독립 에이전트는 Lead 아래에 선 없이 붙어요. 계층이 바뀌면 `arrange()`로 다시 배치해요.
- 사이드바(`src/sidebarModel.ts`의 `cardRows(wts, visible?)`, 순수 함수): 에이전트를 폴더 키(`folderKey`: 키의 `|` 앞, 슬래시 통일, 소문자)로 묶어 카드를 만들어요. 카드의 아래(`kids`)는 그 폴더의 모든 에이전트(목록에 안 보이는 것도)의 `workers`가 가리키는 다른 폴더예요. Lead가 있는 카드부터 DFS로 `depth`를 매기고, 그다음 아무도 이끌지 않는 카드를 `loose: true`로 이어 붙여요(Lead가 있을 때만). 마지막 루프는 깨진(순환) 링크 파일로 닿지 않는 항목을 위한 것이에요. 보이는 에이전트가 없는 카드는 행을 내지 않고 아래 카드에 제 깊이를 물려줘요. 화면 깊이 `shown = min(depth, 3)`, 카드 상자는 `margin-left: shown × 20`px, 안내선은 `left = 16 + (k − shown) × 20`(k = 0 … shown−1). 폴더마다 에이전트가 하나면 예전 `treeRows`(에이전트마다 한 행)와 순서·깊이가 같아요. 테스트: `scripts/sidebar-check.ts`(깊이 4에서 화면 깊이 3, Lead가 맨 앞, 독립 에이전트 분리, 같은 폴더 에이전트는 한 카드, 더한 에이전트가 만든 워크트리는 그 폴더 아래, 숨은 에이전트의 워크트리).
- 프로젝트 캔버스(`ProjectMap.tsx`): `orchLines(worktrees)`(worktreeModel.ts: 카드가 다른 부모·에이전트 쌍마다 하나, id `<부모>><에이전트>`)로 `bottom` → `top` 선을 카드 사이에 그려요. `nodesConnectable={false}`라 여기서는 연결을 바꿀 수 없어요.

## 제약과 알려진 문제

- `unlink_worktrees`는 `relink`처럼 경로 표기를 정규화하지 않고 `eq_ignore_ascii_case`만 써요.
- 워크트리 캔버스(`hub`가 아님)에서는 에이전트 카드가 없어서 계층 선도 그려지지 않아요.
- `workers`는 상위 메타 파일에만 있어요. 상위가 메타 없이 사라지면 연결 정보도 같이 사라져요.

## 결정 기록

- 2026-12-04 (워크트리 그릇 첫 단계): 사용자가 워크트리에 더한 에이전트는 에이전트로 연결할 수 없게 했어요(`link`가 거절). "누구의 워커도 아니고 완료 메모도 없다"에 반쯤인 상태(메모는 없는데 누군가의 에이전트)를 두지 않으려는 것이에요. 상위는 될 수 있어서, 고리 검사를 폴더 사이로도 봐요: 에이전트 사이로만 보면 "A에 더한 에이전트가 B를 이끎"과 "B → A" 선이 둘 다 통과해 두 워크트리 카드가 서로를 이끌어요. 이 거절은 사람이 캔버스에서 긋는 선(`link_worktrees`)에만 닿아요. `maestro worktree create`가 만드는 것은 새 도우미나 새 폴더라 걸리지 않아요(에이전트 명령은 막지 않아요).
- 2026-12-04 (워크트리 그릇 여섯째 단계): Lead 캔버스와 지도의 선을 워크트리 카드 사이로 옮겼어요. 예전에는 같은 폴더 에이전트마다 카드와 선이 있어서, 보고하고 닫힌 에이전트의 카드와 선이 캔버스에 쌓였어요. 선 id는 에이전트 키 그대로 두고 끝만 카드로 옮겨서 라벨과 관계가 남아요. 끊을 대상은 선이 적어 둔 에이전트로 정해요(카드로 정하면 더한 에이전트의 선을 끊을 때 첫 에이전트가 끊겨요). → [캔버스 구성](../canvas/two-level-canvas.md)
- 2026-12-04 (워크트리 그릇): 사이드바의 들여쓰기를 에이전트 사이에서 워크트리 사이로 옮겼어요. 예전에는 같은 폴더 에이전트가 만든 에이전트 아래 한 단계 들여쓴 행이었는데, 사용자가 더한 에이전트는 누구의 에이전트도 아니라서 그 규칙으로는 둘 자리가 없었어요(폴더는 같은데 맨 아래 독립 행으로 떨어져요). 폴더로 묶으면 둘 다 같은 카드의 줄이 되고, "들여쓰기 = 다른 폴더"로 뜻이 하나가 돼요. 저장하는 `workers`는 그대로 에이전트 사이의 것이에요.
- 2026-11-27 (사용자: "다 오르카 처럼 해줘. 우리는 기본은 orca 같은 ade여야 하는 거야"): 명령 가드를 없앴어요. 에이전트가 기준 브랜치에 합치지 않는 것도 이제 브리프 지시예요(사용자가 부탁하면 할 수 있고, 승인 카드로 확인). Lead가 아닌 에이전트의 `merge-request` 거절은 그대로예요("워커는 작업이 끝났다고 답하세요"). → [병합 요청](merge-request.md)
- 2026-11-26 (사용자: "orca와 동일한 흐름으로 가야해"): 에이전트는 여전히 기준 브랜치에 합치지 않지만, 푸시·PR은 사용자가 직접 부탁하면 할 수 있게 했어요(승인 카드로 확인). → [병합 요청](merge-request.md)
- 2026-11-24: 누가 누구를 멈출 수 있는지(`maestro stop`)를 이 계층으로 정했어요: 상위 메타의 `workers`에 있는 바로 아래 에이전트만. 계층 밖의 에이전트를 멈추면 사용자나 다른 상위가 시킨 일을 끊을 수 있고, 에이전트의 에이전트는 그 상위가 지휘하고 있어서예요. → [maestro CLI](maestro-cli.md)
- 계층의 진실은 백엔드 메타예요. 캔버스는 선을 저장하지 않고 메타에서 다시 그려요. CLI로 바꾼 연결도 그대로 반영하려는 것이에요(`Canvas.tsx` 주석 "the backend is the truth").
- 끄는 방향이 곧 계층 방향이에요(상위에서 에이전트로).
- 2026-11-13 (UI 구조 재구성 단계 11): 에이전트 캔버스의 `+ 에이전트`를 없앴어요. 에이전트 캔버스는 그 에이전트 한 명의 작업대라 거기서 하위 에이전트를 만드는 일은 드물고, 같은 일을 행·헤더 메뉴 "에이전트 추가"가 해요. 도구 막대는 성격별 묶음(만들기 │ 블록 │ 자료 │ 안내)만 남겼어요.
- 2026-11-13 (UI 구조 재구성 단계 4): "상위 없는 워크트리"를 "독립 에이전트"로 불러요(용어 표). 사이드바 들여쓰기를 3단계에서 멈춰 이름 자리를 지켜요(280px 폭에서 깊이 3이면 이름 178px). 8px 꺾임선은 세로 안내선으로 바꿨어요.
