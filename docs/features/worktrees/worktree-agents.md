---
title: 워크트리의 에이전트 (한 워크트리에 에이전트 여럿)
area: worktrees
status: done
files:
  - src-tauri/src/agent.rs
  - src-tauri/src/main.rs
  - src-tauri/src/control.rs
  - src-tauri/src/util.rs
  - src/worktreeModel.ts
  - src/sidebarModel.ts
  - src/tabModel.ts
  - src/menuModel.ts
  - src/discardText.ts
  - src/visualSteps.ts
  - src/canvasGate.ts
  - src/Workspace.tsx
  - src/Canvas.tsx
  - src/nodes/AgentNode.tsx
  - src/AddAgentPopup.tsx
  - src/agentActions.ts
  - src/agentMenu.tsx
  - src/discard.tsx
  - src/ipc.ts
  - src/types.ts
  - src/store.ts
  - src/Sidebar.tsx
  - src/StageTabs.tsx
  - src/RightPanel.tsx
  - src/nodes/WorkerStrip.tsx
  - src/nodes/AgentRows.tsx
  - scripts/worktree-model-check.ts
  - scripts/sidebar-check.ts
  - scripts/tabs-check.ts
  - scripts/menu-check.ts
  - scripts/discard-check.ts
  - scripts/mention-check.ts
related:
  - features/orchestration/same-folder-workers.md
  - features/worktrees/create-worktree.md
  - features/worktrees/discard-worktree.md
  - features/worktrees/external-worktrees.md
  - features/worktrees/commit-push.md
  - features/orchestration/merge-request.md
  - features/orchestration/worker-hierarchy.md
  - features/orchestration/worker-done-notes.md
  - features/orchestration/maestro-cli.md
  - features/ui/side-panels.md
  - features/ui/stage-tabs.md
  - features/ui/menus-and-dialogs.md
  - features/ui/terms.md
  - features/canvas/two-level-canvas.md
  - features/agents/codex.md
  - reference/storage-layout.md
  - reference/tauri-commands.md
updated: 2026-12-05
---

# 워크트리의 에이전트

## 요약

워크트리(폴더)가 그릇이고 그 안에 에이전트가 여럿일 수 있어요. 에이전트는 세 가지예요: 첫 에이전트(키가 폴더 경로), 사용자가 더한 에이전트, 에이전트가 `--here`로 만든 도우미(같은 폴더 에이전트). 파일, 변경 목록, 터미널, 브랜치, 병합·PR은 워크트리의 것이고, 캔버스도 워크트리의 것이에요(워크트리마다 하나, 에이전트들이 같이 써요). 대화, 모델, 권한, 승인, 메모, 상태는 에이전트의 것이에요. 에이전트가 하나인 워크트리는 예전과 똑같이 보이고 똑같이 움직여요.

## 동작

**에이전트의 종류**

| | 첫 에이전트 | 더한 에이전트 | 도우미 |
|---|---|---|---|
| 누가 만드나 | 워크트리를 만들 때 함께(새 에이전트 창, `maestro worktree create`, 프로젝트 폴더 에이전트 만들기, 외부 워크트리의 "에이전트 붙이기") | 사용자("에이전트 추가") | 에이전트(`maestro worktree create --here true`) |
| 키 | 폴더 경로 | `<폴더>\|<슬러그>` | `<폴더>\|<슬러그>` |
| 메타의 표시 | 없음 | `peer: true` | 없음(`peer` 없음) |
| 누구의 에이전트인가 | 만든 쪽(프로젝트 폴더 에이전트나 다른 에이전트)의 에이전트이거나 독립 | 누구의 에이전트도 아니에요. 에이전트로 연결할 수도 없어요 | 만든 에이전트의 에이전트 |
| 완료 메모 | 상위가 있으면 보내요 | 보내지 않아요 | 만든 에이전트에게 보내요 |
| 닫힘 | 닫히지 않아요 | 닫히지 않아요 | 보고하면 닫혀요(`--keep-open true`면 켜 둠) |
| 버리는 법 | "폐기…"(워크트리째), 프로젝트 폴더 에이전트는 "에이전트 없애기…" | "에이전트 버리기…" | "에이전트 버리기…" |

- 워크트리의 이름은 첫 에이전트의 이름이에요. 카드 머리와 워크트리의 탭에 그 이름이 보여요.
- 도우미의 만들기, 보고, 닫힘, 다시 켜기 → [같은 폴더 에이전트](../orchestration/same-folder-workers.md)

**에이전트 추가**

- 여는 곳: 워크트리 메뉴의 "에이전트 추가"(사이드바 행과 카드 머리, 캔버스·지도 카드, 탭 우클릭, 에이전트가 하나인 워크트리의 에이전트 헤더 ⋯), 탭 줄 끝의 "+"(화면에 있는 워크트리에 더해요).
- 작은 팝업에서 에이전트, 모델, 권한, 이름을 골라요. [추가]를 누르면 만들어 고정 탭으로 열어요. → [에이전트 만들기](create-worktree.md) "에이전트 추가"
- 이름을 비우면 종류 이름이에요("Codex"). 그 폴더에 이미 있으면 "Codex 2", "Codex 3"…이에요. 이름은 `@이름`과 `maestro send --to 이름`으로 부르는 그 이름이에요.
- Antigravity도 더할 수 있어요(2026-12-04부터). Antigravity는 시작하기 전에 짧은 print 턴(plan 모드, 채팅에는 안 보임)으로 자기 대화를 먼저 만들어요(10초쯤). agy는 폴더마다 대화를 하나만 기록해서, 그렇게 하지 않으면 같은 폴더의 두 에이전트가 한 대화를 나눠 가져요 → [에이전트 어댑터](../agents/agent-adapters.md) "같은 폴더의 Antigravity".
- 에이전트가 없는 워크트리는 "에이전트 연결…"이 먼저예요. 메뉴에 "에이전트 추가"가 없어요. → [외부 워크트리](external-worktrees.md)

**화면**

- 사이드바: 워크트리마다 카드 하나예요. 머리가 워크트리(누르면 그 워크트리의 탭, 캔버스)이고, 그 아래에 "에이전트 N개"와 에이전트 줄이 에이전트마다 하나씩 있어요(하나여도 같아요. 줄을 누르면 그 에이전트의 채팅 탭). → [사이드바](../ui/side-panels.md) "워크트리 카드와 에이전트 줄"
- 탭: 프로젝트 공간과 워크트리 공간 두 가지예요. 프로젝트 공간에서 워크트리의 탭은 그 캔버스로 가고, 워크트리 공간은 그 캔버스가 메인 탭이고 뒤로 에이전트의 채팅 탭과 파일·터미널 탭이 놓여요. → [가운데 화면 탭](../ui/stage-tabs.md) "두 공간"
- 캔버스: 워크트리마다 하나예요. 폴더의 모든 에이전트가 거기에 그리고, 거기서 읽고, 거기서 고른 것을 받아요. 캔버스 아래 입력창은 그 워크트리의 에이전트 하나에게 말을 걸어요(처음은 첫 에이전트, 이름을 누르거나 우클릭해서 바꿔요. 고를 수 있으면 이름에 마우스를 올릴 때 옅은 면이 깔려요). → [캔버스 구성](../canvas/two-level-canvas.md) "워크트리마다 캔버스 하나"
- 메뉴: 워크트리 메뉴(폴더의 것)와 에이전트 메뉴(그 에이전트의 것) 둘이에요. 에이전트가 하나인 워크트리는 둘을 합친 메뉴 하나예요. → [메뉴, 확인 창, 토스트](../ui/menus-and-dialogs.md)
- `@`: 채팅 입력창에서 `@이름 내용`으로 같은 워크트리의 다른 에이전트나 자기 에이전트에게 보내요. → [같은 폴더 에이전트](../orchestration/same-folder-workers.md) "에이전트 목록과 @멘션"
- 프로젝트 폴더 에이전트 캔버스와 프로젝트 지도: 워크트리마다 카드 하나, 에이전트가 여럿이면 카드 안에 에이전트 줄이에요. → [캔버스 구성](../canvas/two-level-canvas.md) "워크트리 카드와 에이전트 줄"
- 빠른 이동과 Ctrl+Shift+↑/↓는 에이전트를 하나씩 지나가요(한 워크트리의 에이전트가 붙어서). → [빠른 이동](../ui/quick-switch.md), [단축키](../ui/shortcuts.md)

**더한 에이전트의 브리프**

- `PEER_HINT`가 붙어요. 말하는 것:
  - 이 폴더와 브랜치를 사용자가 둔 다른 에이전트와 함께 써요(`maestro whoami`의 `same_folder`가 그 목록).
  - 누구의 에이전트도 아니에요. 턴이 끝나도 `[maestro]` 메모가 가지 않고 켜진 채 남아요. `## 보고` 블록 없이 평소처럼 답해요.
  - 고치기 전에 `git status`를 봐요. 내가 만들지 않은 변경은 다른 에이전트가 하던 일이라 그대로 둬요.
  - 내 파일만 이름으로 커밋해요(`git add <경로>`. `git add -A`와 `git commit -a`는 쓰지 않아요). 브랜치 바꾸기·stash·reset·rebase·clean은 하지 않아요.
  - 같은 폴더의 다른 에이전트에게는 `maestro send --to <이름>`으로 말해요.
  - 브랜치와 병합 요청·PR은 워크트리에 하나예요.
- 코드로 막지는 않아요. 브리프의 글이에요.
- PR 모드 프로젝트면 에이전트의 PR 안내(`WORKER_PR_HINT`)도 받아요(그 폴더의 브랜치에 커밋하니까요).
- 첫 에이전트의 브리프는 예전 그대로예요. 폴더에 다른 에이전트가 있는지는 `maestro whoami`의 `same_folder`로 알아요. 도우미의 브리프(`HERE_HINT`)는 사용자가 더한 에이전트도 그 폴더에서 일할 수 있다고 한 구절로 알려요.

**병합·PR·변경 목록은 워크트리의 것**

- 변경 탭, 파일 탭, 커밋·받기·푸시, 병합, PR 만들기는 그 폴더의 것이에요. 그 폴더의 어느 에이전트를 보고 있어도 같은 목록과 같은 버튼이에요. → [커밋·푸시](commit-push.md)
- 병합 요청과 PR은 워크트리 이름(첫 에이전트)으로 올라가요. 더한 에이전트를 보며 눌러도 그 워크트리의 요청이에요. 사용자가 직접 올린 요청의 카드는 그 폴더의 모든 에이전트 화면에 떠요. → [병합 요청](../orchestration/merge-request.md)
- `maestro merge-request --to <더한 에이전트>`는 그 워크트리를 요청해요. 도우미를 지정하면 거절해요(합칠 브랜치가 따로 없어요).
- 프로젝트 폴더(프로젝트 폴더 에이전트의 폴더)는 합칠 대상이 아니에요. 그 폴더에 더한 에이전트로 요청해도 거절해요.

**버리기**

- 에이전트 버리기("에이전트 버리기…", 더한 에이전트와 도우미): 그 에이전트와 대화 기록만 지워요. 폴더와 고친 내용은 그대로예요. 그 에이전트가 `--here`로 만든 도우미도 함께 지워져요. 열려 있는 도우미가 있으면 확인 창이 그 수와 이름을 알려요.
- 워크트리 폐기("폐기…", 첫 에이전트): 폴더와 그 안의 에이전트 전부를 지워요. 다른 에이전트가 보이면 제목이 "워크트리 폐기 · <이름>"이고 함께 지워지는 에이전트의 수와 이름을 보여 줘요. 외부 워크트리와 프로젝트 폴더 에이전트의 폴더는 폴더가 남아서 제목이 그대로("에이전트 폐기 · <이름>", "에이전트 없애기 · <이름>")이고 글에 수와 이름만 붙어요. → [워크트리 폐기](discard-worktree.md)

## 구현

- **키와 폴더**: 에이전트의 키는 `Worktree.path`예요. 첫 에이전트는 폴더 경로, 나머지는 `<폴더>|<슬러그>`(`util::here_key`). `util::folder_of(key)`가 폴더, `util::here_slug(key)`가 첫 에이전트가 아닌지를 알려 줘요. 키는 바꾸지 않았어요(옮기기 없음).
- **메타**: `AgentMeta.peer`(`agent.rs`, `#[serde(default)]`, 거짓이면 파일에 쓰지 않아요). 더한 에이전트만 참이에요. `peer`가 없는 예전 파일은 모두 도우미로 읽어요. `WorktreeInfo.peer`는 `|`가 든 키에서만 참이에요(`info`).
- **종류**: `HereKind { Helper { keep_open }, Peer }`(`main.rs`). `create_here(…, kind)`가 둘 다 만들어요.
- **목록**: `worktree_infos`와 `agent_files`가 메타 파일로 찾아요. `agent_file_names`가 프로젝트의 `agents/` 폴더를 한 번 읽고, `here_slugs(stem, names)`가 첫 에이전트의 메타 이름 옆의 `<이름>~<슬러그>.json`을 골라, `here_agents`가 키 `<폴더>|<슬러그>`로 만들어요. 순서는 첫 에이전트들(프로젝트 폴더 에이전트, 그다음 `git worktree list` 순서), 그 뒤에 폴더마다 나머지를 슬러그 순으로예요.
- **더하기**: tauri 명령 `add_agent`(`ipc.addAgent`).
  - 거절: 이 프로젝트의 워크트리가 아닌 폴더("이 프로젝트에 없는 워크트리예요". 프로젝트 폴더 에이전트가 없는 프로젝트 폴더도 여기예요), 에이전트가 없는 워크트리("이 워크트리에는 아직 에이전트가 없어요").
  - 이름: `peer_name(typed, kind, taken)`. 친 이름이 그 폴더에 있으면 "이 워크트리에 '<이름>' 에이전트가 이미 있어요", 60자를 넘으면 거절이에요. 비우면 종류 이름, 그다음 "<종류> 2"…예요. 쓰인 이름은 그 폴더 에이전트의 이름(대소문자 무시)과 같은 슬러그의 메타 파일이에요.
  - `create_here(…, HereKind::Peer)` 뒤 `maestro://worktrees`를 보내요. `link`도 첫 지시도 없어요.
  - 화면: `AddAgentPopup.tsx` → `addAgentNow(root, folder, adapterId, { name, model, permissionMode })`(`agentActions.ts`) → `ipc.addAgent` → 스토어 `upsert` → `select(…, true)`.
- **캔버스 키**: 한 워크트리에 캔버스 하나예요. `control.rs`의 `canvas_key(me, root)`가 에이전트의 폴더로 정해요(프로젝트 폴더면 프로젝트 폴더 에이전트의 `"overview"`, 아니면 폴더 이름). 그리는 일(`draw`, `erase`, `ask`, `focus`, `tidy`…)의 대기열과 고른 것(`selection`)도 에이전트가 아니라 폴더(`me.folder`)에 쌓여요. 프런트는 `visualSteps.ts`의 `keyOf`와 `canvasGate.ts`가 `|` 앞(폴더)만 써서 같은 곳을 봐요.
- **예전 캔버스 합치기**: 워크트리 캔버스를 처음 열 때(`load_canvas_state`) `main.rs`의 `fold_side_canvases`가 첫 에이전트 뒤에 더한 에이전트들의 캔버스 파일(`<폴더>~7c<슬러그>.json`)을 워크트리의 캔버스에 한 번 합치고(`folded`: 블록, 영역, 선을 오른쪽에 붙여요. 에이전트 자신의 블록은 가져오지 않아요) 그 파일을 지워요.
- **턴이 끝나면**: `control::worker_done`이 `after_turn(here, peer, 부모 있음)`으로 (메모, 닫기)를 정해요. 더한 에이전트는 둘 다 아니에요. 도우미는 둘 다예요.
- **에이전트 연결**: `link`가 `peer`인 child를 거절해요("워크트리에 더한 에이전트는 에이전트가 될 수 없어요"). 상위는 될 수 있어서, `relink`가 에이전트 사이의 고리 뒤에 폴더 사이의 고리도 봐요(두 워크트리가 서로를 이끄는 선을 거절). → [에이전트 계층](../orchestration/worker-hierarchy.md)
- **버리기**: `discard_worktree`가 `goes_with(대상, 에이전트들)`로 함께 갈 에이전트를 골라요. 첫 에이전트면 그 폴더의 `|` 에이전트 전부, `|` 에이전트면 같은 폴더에서 그 아래(`workers`)의 `|` 에이전트예요. 다른 폴더의 에이전트는 고르지 않아요.
- **병합·PR**: `merge_folder(project_root, key)`가 키를 폴더로 바꾸고 프로젝트 폴더면 거절해요("프로젝트 폴더는 합칠 대상이 아니에요"). `worker_info`가 이것으로 그 폴더의 첫 에이전트를 찾아서, `request_merge`, `pr_draft`, `create_pr`를 어느 에이전트 키로 불러도 워크트리의 요청이 돼요.
- **`--to 이름`**: `control::pick_target(all, key, me)`. 그 이름의 에이전트가 여럿이면 내 에이전트, 그다음 내 폴더의 에이전트, 그다음 목록의 첫 번째예요. 브랜치나 경로로 맞은 것은 예전 그대로예요. → [maestro CLI](../orchestration/maestro-cli.md)
- **브리프**: `agent::system_brief`가 `|`가 든 키에 `peer`면 `PEER_HINT`(PR 모드면 `WORKER_PR_HINT`도), 아니면 `HERE_HINT`를 붙여요.
- **화면의 폴더 규칙**: `src/worktreeModel.ts`(순수). `folderOf`, `folderKey`, `isPrimaryKey`, `agentsIn`, `primaryOf`, `visibleIn`, `requestShowsOn`, `commentAgent`, `mates`, `cardsOf`, `cardKeyOf`, `cardTree`, `orchLines`, `repoint`, `foldersAbove`. 사이드바는 `sidebarModel.ts`(`cardRows`, `isListed`, `cardStatus`), 탭은 `tabModel.ts`, 메뉴는 `menuModel.ts`(`menuIds`), 폐기 글은 `discardText.ts`예요. 순수 모듈은 서로를 불러올 수 없어서 `norm`/`folderOf` 두 줄을 따로 갖고, 시험이 둘이 같은지 봐요.
- **스토어**: `Worktree.folder/here/closed/peer`. `remove(path)`는 첫 에이전트면 그 폴더의 에이전트와 탭을 모두 빼요.
- **테스트**
  - Rust(`cargo test`), `main.rs`: `here_agents_are_found_by_their_meta_files`, `info_tells_a_peer_from_a_helper`, `an_added_agent_is_named_after_its_kind_and_numbered_when_taken`, `antigravity_is_never_a_second_agent_of_a_folder`, `a_taken_here_name_says_whose_it_is`, `discarding_a_folder_takes_all_its_agents_and_a_peer_only_its_helpers`, `the_project_folder_is_never_merged_whichever_agent_asks`, `relink_keeps_a_tree`(폴더 사이의 고리).
  - `control.rs`: `only_a_helper_reports_and_closes`, `a_card_says_helper_or_peer`, `a_name_goes_to_my_worker_then_to_my_folder`.
  - `agent.rs`: `an_old_meta_reads_as_a_helper_and_peer_is_written_only_when_set`, `brief_carries_persona_and_references`(`PEER_HINT`와 `HERE_HINT`), `worker_brief_in_pr_mode_says_merge_never_rebase`.
  - `util.rs`: `a_same_folder_key_keeps_its_folder`, `a_slug_keys_back_to_itself`.
  - 스크립트(`npm test`): `scripts/worktree-model-check.ts`(폴더 규칙, 병합 카드가 뜨는 곳, 칩 줄의 `mates`, 캔버스 카드), `scripts/sidebar-check.ts`(카드와 에이전트 줄, 순서), `scripts/tabs-check.ts`(탭 규칙), `scripts/menu-check.ts`(두 메뉴와 합친 메뉴), `scripts/discard-check.ts`(확인 글), `scripts/mention-check.ts`(`@`).

## 제약과 알려진 문제

- 첫 에이전트만 버리고 워크트리를 남길 수는 없어요. 첫 에이전트의 키가 폴더라서, 첫 에이전트를 버리는 것이 워크트리를 버리는 것이에요.
- "에이전트 없애기"와 외부 워크트리의 "폐기"도 그 폴더의 에이전트를 모두 지워요(폴더와 브랜치는 남아요).
- 프로젝트 폴더 에이전트가 없는 프로젝트 폴더에는 에이전트를 더할 수 없어요. 첫 에이전트가 있어야 워크트리로 쳐요.
- 더한 에이전트는 에이전트로 연결할 수 없어요. 상위는 될 수 있어요.
- 한 폴더의 Codex 둘을 터미널 보기로 거의 동시에 새로 시작하면 서로의 대화를 집을 수 있어요. 채팅 보기는 괜찮아요. → [Codex](../agents/codex.md)
- 한 워크트리의 에이전트들이 한 캔버스를 같이 써서, 누가 그렸는지는 카드 이름으로만 알아요(예전처럼 캔버스가 갈려 있지 않아요). 한 에이전트가 만든 그림을 다른 에이전트가 지울 수 있어요.
- 에이전트 줄에 시간(마지막 활동)을 보이지 못했어요(데이터에 없어요). 화면은 개발 빌드의 원격 디버깅(CDP)으로 확인했고 눈으로 보지는 않았어요.
- 병합·PR의 결과 메모, 확인할 일, 사이드바의 대기 표시는 첫 에이전트에만 붙어요(카드는 모두에게 떠요).
- 목록의 순서는 슬러그 순이에요. 더한 순서는 알 수 없어요(메타에 만든 때가 없어요).
- 더한 에이전트의 이름을 바꿔도 키(슬러그)는 처음 이름 그대로예요. 이름을 바꿀 때 그 폴더의 다른 이름과 겹치는지는 보지 않아요.
- 같은 파일을 같이 고치는 일은 브리프로만 막아요. 한 폴더의 에이전트가 `git add -A`로 커밋하면 다른 에이전트의 일이 섞여요.
- 앱 화면을 눈으로 보지는 않았어요(타입 검사, `npm test`, `cargo test`).

## 결정 기록

- 2026-12-05 (사용자: "왼쪽에서 워크트리를 누르면 상단 탭이 그 영역만의 공간으로 사용되는 것으로 바꾸는 거 아니었어?", 이어서 "그렇게 바꿔주고 워크트리마다 캔버스는 하나를 쓰는 게 좋을 거 같아. … 탭은 프로젝트를 누르면 워크트리를 탭으로 선택할 수 있고 워크트리 탭은 캔버스로 바로 가는 거야. 캔버스에서 하단 채팅창에서는 에이전트를 우클릭이나 이름클릭으로 선택 할 수 있고 … 3번째 사진 기능은 빼도 되겠네"): 캔버스를 에이전트의 것에서 워크트리의 것으로 옮겼어요. 아래 2026-12-04의 "캔버스는 에이전트마다 그대로예요"를 뒤집었어요. 사용자가 워크트리를 하나의 공간으로 보고, 그 탭이 캔버스로 곧장 가기를 원해서, 에이전트마다 캔버스가 있으면 워크트리 탭이 갈 곳이 하나가 아니에요.
  - 사용자의 선택: 에이전트의 채팅은 워크트리 탭 옆의 탭으로 열고, 사이드바에서 워크트리를 누르면 그 워크트리의 탭(캔버스)을 열어요. 이미 있던 캔버스는 첫 에이전트의 것이 워크트리의 캔버스가 되고 나머지는 거기에 합쳐요(`fold_side_canvases`). 합친 뒤 옛 파일은 지워요.
  - 걱정했던 "이름이 겹치고 `maestro draw`의 주인이 흐려지는" 문제는 받아들였어요. 이제 폴더의 모든 에이전트가 같은 캔버스에 그리고 같은 선택을 받아요. 대신 Lead가 있는 프로젝트 폴더의 에이전트들은 Lead의 캔버스(`overview`)를 써요.
  - 캔버스 아래 입력창은 한 에이전트에게만 말해요. 처음은 첫 에이전트이고, 이름을 누르거나 우클릭으로 고르면 바뀌어요(`barAgent`). 고른 에이전트의 채팅은 ⤢로 탭에서 열어요.
- 2026-12-04 (사용자: "생각해보니까 파일 구조도 워크트리 마다 바뀌니까 워크트리가 탭 그룹을 가지는 게 맞는 거 같고, 폴더를 누르면 워크트리를 탭으로 가질수 있게 하면되겠네", "응 설계안 정리해줘"): 워크트리를 그릇으로 올렸어요. 파일, 변경, 터미널, 브랜치, 병합은 폴더의 것인데 모두 에이전트에 달려 있어서, 한 폴더에 에이전트가 둘이면 같은 목록과 같은 버튼이 두 군데 생겼어요. 정한 것:
  - 키를 바꾸지 않았어요. 첫 에이전트의 키가 폴더 경로라 "워크트리"와 "첫 에이전트"가 같은 키예요. 덕분에 저장된 것(메타, 탭, 접기, 캔버스)을 옮길 일이 없고 예전 빌드가 새 빌드의 파일을 그대로 읽어요. 대가는 첫 에이전트만 버릴 수 없다는 것이에요. 필요해지면 그때 키를 나눠요.
  - 사용자가 더한 에이전트는 닫히지 않아요. 보고하면 닫히는 것은 `--here` 도우미에만 남겼어요. 사람이 둔 에이전트가 턴마다 사라지면 쓸 수 없어요.
  - 목록은 메타 파일로 찾아요. 더한 에이전트는 누구의 에이전트도 아니라 `workers`를 따라가서는 찾을 수 없어요. 도우미는 늘 만든 쪽의 폴더에 키가 생겨서 같은 방법으로 모두 찾아요.
  - 캔버스는 에이전트마다 그대로예요. 같은 폴더의 에이전트들이 한 캔버스에 그리면 이름이 겹치고 `maestro draw`의 주인이 흐려져요. 바뀐 것은 Lead 캔버스와 지도의 카드뿐이에요. (2026-12-05에 뒤집었어요. 아래 첫 기록.)
  - `maestro worktree create`의 기본은 새 워크트리 그대로예요. 같은 파일을 같이 고치는 사고를 기본에서 막는 판단을 유지하고, 같은 폴더는 `--here true`를 붙일 때만이에요.
  - 에이전트가 하나인 워크트리는 예전과 똑같이 보여요. 대부분의 워크트리가 이 경우라, 달라지는 화면을 에이전트가 여럿인 폴더로 좁혔어요.
  - 병합 요청의 요청자는 그대로 워크트리 자신이에요. 결과 메모를 워크트리 첫 에이전트의 부모에게도 보내는 것은 만들지 않았어요. → [병합 요청](../orchestration/merge-request.md) 결정 기록
