---
title: 워크트리 폐기 (안전 삭제)
area: worktrees
status: done
files:
  - src-tauri/src/worktree.rs
  - src-tauri/src/main.rs
  - src/discard.tsx
  - src/store.ts
  - src/worktreeModel.ts
  - src/nodes/AgentNode.tsx
  - src/Sidebar.tsx
  - src/ui/Confirm.tsx
  - src/ipc.ts
  - src/types.ts
  - src/styles.css
  - src-tauri/src/pr.rs
  - src-tauri/src/prep.rs
  - src/discardText.ts
  - scripts/discard-check.ts
  - src/agentMenu.tsx
  - src/Workspace.tsx
related:
  - features/worktrees/worktree-setup.md
  - features/orchestration/pr-mode.md
  - features/worktrees/create-worktree.md
  - features/worktrees/branch-selection.md
  - features/worktrees/external-worktrees.md
  - features/orchestration/maestro-agent.md
  - features/ui/side-panels.md
  - reference/tauri-commands.md
  - reference/storage-layout.md
  - features/worktrees/worktree-agents.md
updated: 2026-12-04
---

# 워크트리 폐기 (안전 삭제)

## 요약

워크트리 메뉴의 "폐기…"(프로젝트 폴더 에이전트는 "에이전트 없애기…")로 워크트리를 지울 때, Maestro는 먼저 지우면 잃는 작업(커밋하지 않은 파일, 기준 브랜치에 없는 커밋)이 있는지 점검해요(`check_discard`). 없으면 확인 한 번 뒤 `git worktree remove`(force 없이)와 `git branch -d`로 지우고, 있으면 목록을 보여 주고 보관 / 버리기 / 취소를 고르게 해요. 버릴 때도 `refs/maestro/trash/<브랜치>`에 백업 ref를 남겨서 되돌릴 수 있어요. 점검과 삭제는 git 명령을 여러 번 부르므로, 실행 중에는 메뉴의 폐기 항목이 꺼지고 에이전트 헤더와 사이드바 행(둘째 줄)에 "확인 중…" / "지우는 중…"이 보여요(백신이 프로세스 시작을 붙잡는 PC에서는 몇 초씩 걸려요). 폐기는 두 가지예요: **워크트리 폐기**(폴더의 첫 에이전트와 그 폴더의 에이전트 모두)와 **에이전트 버리기**(그 밖의 에이전트 하나, 폴더는 그대로).

## 동작

- **두 흐름**
  - **워크트리 폐기**("폐기…", 프로젝트 폴더 에이전트의 폴더는 "에이전트 없애기…"): 워크트리 메뉴의 빨간 끝 항목이에요. 사이드바 행과 카드 머리, 캔버스·지도 카드, 워크트리 탭과 하나뿐인 에이전트 탭의 우클릭, 에이전트가 하나인 워크트리의 에이전트 헤더 ⋯에 있어요(열지 않고도 돼요). 폴더의 첫 에이전트를 버리는 것이고, 그 폴더의 다른 에이전트도 모두 함께 지워져요. 아래의 점검과 확인은 이 흐름이에요.
  - **에이전트 버리기**("에이전트 버리기…"): 폴더의 첫 에이전트가 아닌 에이전트(같은 폴더 에이전트, 사용자가 더한 에이전트)의 에이전트 메뉴 끝에 있어요. 사이드바 에이전트 줄, 에이전트 헤더 ⋯, 그 에이전트 탭의 우클릭이에요. 확인 창 "에이전트 버리기 · <이름>", "폴더와 고친 내용은 그대로 두고 이 에이전트와 대화 기록만 지워요.", 빨간 [버리기]. 일하는 중이면 글이 "지금 하는 일이 멈춰요."로 시작해요. 폴더를 건드리지 않아서 점검은 없어요.
    - 그 에이전트가 `--here`로 만든 같은 폴더 에이전트(와 그 에이전트가 만든 에이전트)도 함께 지워져요. 아직 열려 있는 것이 있으면 글이 "폴더와 고친 내용은 그대로 두고 이 에이전트와 이 에이전트가 만든 같은 폴더 에이전트 N개, 그 대화 기록을 지워요."로 바뀌고 그 이름들이 목록으로 나와요. "지금 하는 일이 멈춰요."는 그 에이전트나 그 에이전트 중 하나라도 일하는 중이면 붙어요. 보고하고 닫힌 에이전트는 세지도 적지도 않아요(워크트리 폐기와 같아요).
  - 폴더의 첫 에이전트만 버리고 워크트리를 남길 수는 없어요(그 에이전트의 키가 폴더예요). 첫 에이전트의 에이전트 메뉴에는 빨간 항목이 없어요.
  - 어디서 눌러도 같은 함수(`discardWorktree`, `dropAgent`)라 묻는 말과 분기가 같아요. 에이전트가 없는 외부 워크트리 행의 메뉴에는 폐기가 없어요. 헤더에 늘 보이던 휴지통 버튼은 없앴어요(UI 구조 재구성 단계 6).
- **그 폴더에 다른 에이전트가 있으면** 확인 글이 함께 지워지는 에이전트를 세고 이름을 목록으로 보여 줘요. 세는 것은 보이는 에이전트예요. 보고하고 닫힌 같은 폴더 에이전트는 세지도 이름을 쓰지도 않고 말없이 함께 지워요(예전과 같아요). 그래서 보이는 에이전트가 하나인 워크트리의 글은 아래 그대로이고, 예전과 한 글자도 다르지 않아요.
  - Maestro가 만든 워크트리: 제목이 "워크트리 폐기 · <이름>"이 되고, 끝 문장 "대화 기록은 사라져요."가 "에이전트 N개의 대화 기록이 모두 사라져요."로 바뀌어요(N은 첫 에이전트까지 센 수). 잃는 작업 창도 제목이 같고, "지우면 잃는 작업이 있어요" 아래에 "에이전트 N개의 대화 기록도 사라져요" 한 줄이 더 있어요.
  - 외부 워크트리: 제목은 그대로 "에이전트 폐기 · <이름>"이고 글이 "폴더는 그대로 두고 에이전트 N개를 모두 떼어 내요. 앱 밖에서 만든 워크트리라 브랜치도 남아요."예요.
  - 프로젝트 폴더 에이전트: 글에 "이 폴더의 다른 에이전트 N개도 함께 지워요."가 한 줄 더 있어요(N은 프로젝트 폴더 에이전트를 뺀 수). PR 문장은 그 뒤에 그대로예요.
- 프로젝트 폴더 에이전트와 외부 워크트리: 확인 창으로 묻고 에이전트만 떼요. 폴더와 브랜치는 건드리지 않아요. 프로젝트 폴더 에이전트는 "에이전트 없애기 · <이름>"과 [에이전트 없애기], 외부 워크트리는 "에이전트 폐기 · <이름>", "폴더는 그대로 두고 에이전트만 떼어 내요"와 [폐기]예요.
- Maestro가 만든 워크트리:
  - 잃는 작업이 없으면: 확인 창 "에이전트 폐기 · <이름>"에 "워크트리와 브랜치 '<브랜치>'를 지워요. 잃는 작업은 없어요: 커밋은 모두 '<기준>'에 들어가 있어요."가 나오고, 빨간 [폐기]를 누르면 지워요(처음 포커스는 [취소], Enter로 바로 확인되지 않아요). 기존 브랜치를 체크아웃한 워크트리(`keepBranch`)는 "브랜치는 남겨요"로 안내하고 폴더만 지워요.
  - 잃는 작업이 있으면 `에이전트 폐기 · <이름>` 창이 떠요.
    - `커밋하지 않은 파일 N개`: `git status --porcelain` 줄(`XY 경로`), 최대 8개와 `… 외 N개`.
    - `'<기준>'에 없는 커밋 N개`: `abc1234 제목`, 최대 8개.
    - `보관`(기본 버튼): 폴더와 에이전트만 지우고 브랜치는 남겨요. 커밋하지 않은 파일은 그 브랜치에 `maestro: 커밋하지 않은 작업 보관 (<브랜치>)` 커밋으로 넣어요. 나중에 `기존 브랜치`로 워크트리를 다시 만들면 이어서 볼 수 있어요.
    - `버리기`: 브랜치까지 지워요(`keepBranch`면 브랜치는 남아요). 지우기 전에 백업 ref를 남겨요.
    - `취소`(또는 Esc, 바깥 클릭): 아무것도 하지 않아요. 에이전트도 끄지 않아요.
- 한 폴더에 에이전트가 여럿이면: 폴더의 첫 에이전트(워크트리 에이전트, 프로젝트 폴더 에이전트, 외부 워크트리의 에이전트)를 버릴 때 그 폴더의 다른 에이전트(같은 폴더 에이전트, 사용자가 더한 에이전트)도 모두 꺼지고 지워져요. 다른 에이전트 하나만 버리면 그 에이전트와 그것이 `--here`로 만든 에이전트만 지워지고 폴더는 남아요. → [같은 폴더 에이전트](../orchestration/same-folder-workers.md)
- 되돌리기: `git branch <새 이름> refs/maestro/trash/<브랜치>`. 커밋하지 않은 파일이 있었으면 그 ref는 브랜치 끝 위에 그 파일들을 담은 커밋 하나가 더 얹힌 모양이에요. 백업 목록은 `git for-each-ref refs/maestro/trash`로 봐요.

## 구현

- 프론트(`src/discard.tsx`): 훅이 아니라 모듈 상태예요. `useDiscardState`(zustand)가 `busy`(에이전트 키 → `"check" | "remove"`. 폴더의 첫 에이전트의 키는 폴더예요)와 `losing`(`{ wt, check, others } | null`)을 들어요. 메뉴 항목(agentMenu.tsx의 `discard`, `dropAgent`)이 아래 두 함수를 불러요.
  - `discardWorktree(p)`: 첫 에이전트가 아니면 `dropAgent`로 넘겨요. `others = othersOf(worktrees, p.path)`. 프로젝트 폴더 에이전트·외부면 `ask(leadText(…) | externalText(…))` 후 `finish(p, "clean")`(묻기 전에 `busy`를 풀어요). 아니면 `ipc.checkDiscard(root, path, branch)`로 점검하고, `changes`나 `commits`가 있으면 `losing`에 넣어요. 없으면 `ask(cleanText(…))` 후 `finish(p, "clean")`.
  - `dropAgent(w)`: `helpers = helpersOf(worktrees, w.path)`(discardText.ts: 백엔드 `goes_with`의 둘째 갈래처럼 `workers`를 따라 내려가며 같은 폴더의 `|` 키를 모으고, 닫힌 것은 지나가되 돌려주지 않아요. 목록 순서). `ask(dropAgentText(w.name, running, helpers의 이름))` 후 `finish(w, "clean")`. `running`은 `w`나 `helpers` 중 하나라도 `RUNNING`이면 참이에요. 백엔드의 같은 `discard_worktree`가 `<폴더>|<이름>` 키면 폴더를 건드리지 않아요.
  - `finish(w, choice)`: `ipc.discardWorktree(root, path, branch, choice)` 후 스토어 `remove(path)`. `remove`는 폴더의 첫 에이전트면 그 폴더의 에이전트 전부와 그 탭을 빼요(`worktreeModel.ts`의 `isPrimaryKey`, `folderKey`).
  - `<DiscardHost />`: `losing`이 있으면 `DiscardDialog`를 `createPortal`로 `document.body`에 그려요. 창마다 한 번(`WindowLayers`, Workspace.tsx, `ConfirmHost` 옆)이에요. 행이나 카드가 아니라 창이 들고 있어서, 폐기를 시작한 곳(접힌 프로젝트, 닫힌 탭)이 사라져도 창은 남아요.
  - `useDiscardBusy(path, folder)`: 그 에이전트나 그 폴더 전체가 지워지는 중인지. 스토어 훅 한 번에 셀렉터 하나예요(`busy[path] ?? busy[folder]`). 훅 둘을 `??`로 이으면 둘째 훅은 첫째가 비었을 때만 불려서, 폐기가 시작되는 순간 훅 수가 달라지고 React가 던져요(타입 검사는 잡지 못해요). `useAgentMenu`(행·카드)와 `AgentPanel`(헤더)이 써요.
  - `useDiscard(wt)`: 예전 호출부를 위한 얇은 껍데기예요(`here`면 `dropAgent`, 아니면 `discardWorktree`. `dialog`는 늘 `null`).
  - `DiscardDialog`: `.modal.discard` 창, 목록은 `.discard-list`(styles.css). 제목은 `discardTitle(name, others)`, 다른 에이전트가 있으면 `losingNote(others)` 한 줄. 버튼 순서는 `취소`, `버리기`(`danger`), `보관`(`primary`, autoFocus). 실행 중에는 버튼이 비활성이에요.
  - 글(`src/discardText.ts`, 순수 함수. `{ title, body, list?, confirm }`): `dropAgentText(name, running, helpers = [])`, `cleanText`(잃는 작업 없음의 세 가지 글과 열린 PR 문장), `discardTitle`, `losingNote`, `externalText`, `leadText`, `mergeMethod`, `busyNote`(폐기가 도는 동안 사이드바 행·에이전트 줄·에이전트 헤더가 쓰는 "확인 중…" / "지우는 중…"). `othersOf(agents, target)`: 대상과 같은 폴더의, 닫히지 않은 다른 에이전트의 이름(메뉴가 세는 `MenuFacts.agents - 1`과 같은 집합).
  - 시험 `scripts/discard-check.ts`(`npm test`): 다른 에이전트가 없을 때 모든 글이 나누기 전의 글과 글자 그대로 같은지(닫힌 도우미만 있는 폴더도), 둘 있을 때의 제목·수(3)·목록, 일하는 중의 앞 문장, 프로젝트 폴더 에이전트의 PR 문장이 끝에 남는지, 에이전트 버리기에 함께 가는 같은 폴더 에이전트(`helpersOf`: 더한 에이전트의 에이전트, 에이전트의 에이전트, 닫힌 것은 빼고 그 아래는 포함, 다른 폴더의 에이전트는 제외)와 그 글.
- 타입(`types.ts`): `DiscardCheck { base, changes, commits, keepBranch }`, `DiscardChoice = "clean" | "keep" | "discard"`.
- 명령(`main.rs`):
  - `owns_folder(app, root, path)`: 프로젝트 폴더 에이전트(`is_root`)가 아니고 `worktree::is_managed`(경로가 `<project_dir>/worktrees` 아래)일 때만 참이에요. 이때만 폴더와 브랜치를 건드려요.
  - `check_discard(projectRoot, worktreePath, branch)`: `owns_folder`가 아니면 빈 `DiscardCheck`. 아니면 meta의 `keep_branch`와 `base_branch(app, root)`(프로젝트 폴더 에이전트의 기준 브랜치, 없으면 저장소 기본 브랜치)로 `worktree::check_discard`. 에이전트는 끄지 않아요.
  - `discard_worktree(projectRoot, worktreePath, branch, choice)`: 에이전트를 끄고, 아직 도는 준비 명령(준비 터미널)도 프로세스 트리째 멈춰요(`prep::forget`과 `stop_terms_under`, 끝 메모는 보내지 않음, 준비 탭도 닫힘 → [워크트리 준비](worktree-setup.md)). 둘 중 하나라도 멈췄으면 300ms 기다려 파일 잠금이 풀리게 해요. `owns_folder`면 `worktree::discard(..., choice)`와 준비 명령 로그(`setup-logs/<워크트리 폴더>.log`) 삭제, 그다음 `forget_agent`. 돌려주는 값은 작업이 간 곳(남긴 브랜치 이름이나 백업 ref), 없으면 `null`이에요. `worktree::discard`가 실패하면 meta는 지우지 않아요.
  - 함께 가는 에이전트: `goes_with(대상, 에이전트들)`이 고르고 `stop_agents`가 먼저 꺼요(`retire`). `forget_agent`는 `worktree::discard`가 끝난 뒤에 해요: 폴더를 지우지 못하면 그 에이전트들의 meta도 지우지 않아요(꺼지기만 해요). 폴더의 첫 에이전트면 그 폴더의 `<폴더>|<이름>` 에이전트 전부, `<폴더>|<이름>` 에이전트면 같은 폴더에서 그 아래(`workers`)의 것만이에요. 다른 폴더의 에이전트는 고르지 않아요. 하나라도 갔으면 끝에 `maestro://worktrees`를 보내서 모든 창이 목록을 다시 읽어요. 테스트: `discarding_a_folder_takes_all_its_agents_and_a_peer_only_its_helpers`.
  - `forget_agent`는 `<폴더>|<이름>` 에이전트의 캔버스 파일과 `.bak`도 지워요(같은 이름으로 다시 더하면 예전 캔버스가 열리지 않게).
- 점검(`worktree::check_discard(root, path, branch, base, keep_branch)`):
  - `changes`: `status(path)` = `git status --porcelain=v1 -z -uall`(미추적 포함). 경로는 따옴표·이스케이프 없는 실제 이름이에요(한글 이름 그대로).
  - 기준: `base^{commit}`이 풀리지 않으면(지워진 브랜치 등) 프로젝트 폴더의 현재 브랜치와 HEAD로 비교해요. 비교는 커밋 해시(`base_commit`, 직렬화 안 함)로 해서 워크트리 안의 `HEAD`와 헷갈리지 않아요.
  - 프론트가 보낸 `branch`는 캔버스가 마지막으로 본 값이라, 에이전트가 워크트리 안에서 `git switch`/`checkout`을 했으면 실제와 달라요. 그래서 워크트리의 실제 브랜치(`head_branch()` = `git symbolic-ref -q HEAD`, detached면 없음)도 봐요.
  - `commits`: 워크트리 `HEAD` 기준 `unmerged()`. 단, HEAD가 남는 브랜치 위에 있으면(다른 브랜치로 바꿨거나, `branch` 위인데 `keep_branch`라 남음) 비워요. detached HEAD의 커밋은 폴더와 함께 사라지므로 `keep_branch`여도 세요.
  - HEAD가 `branch`를 떠났고 `branch`가 지워질 거면, `branch` 끝 기준 `unmerged()`도 더해요(중복은 빼요).
- `unmerged(dir, base, tip)`:
  1. `git rev-list --count base..tip`이 0이면 없음.
  2. `git cherry -v base tip`에서 `+`로 시작하는 줄만 남겨요(`-`는 같은 내용의 커밋이 기준에 있음).
  3. 남은 게 있으면 squash 판정: `git merge-tree --write-tree base tip`의 결과 트리가 `base^{tree}`와 같으면(합쳐도 바뀌는 게 없음) 모두 병합된 것으로 봐요. `merge-tree --write-tree`가 없는 git(2.38 미만)이나 충돌이면, 브랜치 전체 변경을 merge-base 위의 커밋 하나로 만들어(`commit-tree`) `git cherry`로 확인해요.
- 삭제(`worktree::discard(root, path, branch, base, keep_branch, choice)`):
  - `Clean`: 다시 점검해서 잃는 게 있으면 거절해요("다시 폐기를 눌러 확인해 주세요"). 점검과 클릭 사이에 에이전트가 작업했을 수 있어서예요. `git worktree remove <path>`(force 없음) 후 `git branch -d`. `-d`는 HEAD(또는 upstream)에 합쳐졌는지만 봐서 거절할 수 있어요. 그때 브랜치 끝이 기준의 조상이면 그냥 `-D`, 아니면(squash로 합쳐진 경우) 백업 ref를 남기고 `-D`.
  - `Keep`: `snapshot()`으로 커밋하지 않은 파일을 커밋으로 만들어, 워크트리가 지금 체크아웃한 브랜치(`head_branch()`, `branch`와 다를 수 있음)를 `update-ref refs/heads/<그 브랜치> <커밋> <커밋의 부모>`로 옮기고, `git worktree remove --force`. 옛 값을 함께 줘서 브랜치가 스냅샷의 부모에 있지 않으면 실패해요(다른 커밋을 덮지 않음). 돌려주는 값은 그 브랜치 이름이에요. detached 워크트리는 백업 ref에 남겨요.
  - `Discard`: `snapshot()` 커밋(없으면 워크트리 `HEAD`)을 `backup()`으로 `refs/maestro/trash/<sanitize(브랜치)>`에 남겨요. `branch`를 지울 거고 그 끝이 이 백업의 조상이 아니면(에이전트가 HEAD를 다른 곳으로 옮김) `branch` 끝도 따로 백업해요(`-2` …). 그다음 `git worktree remove --force`, `keep_branch`가 아니면 `git branch -D`. 백업이 둘이면 돌려주는 값은 `"<HEAD 백업>, <브랜치 백업>"`이에요.
- `snapshot(path, message)`: 임시 인덱스(`GIT_INDEX_FILE` = 임시 폴더의 `maestro-index-<해시>-<pid>`)에 `read-tree HEAD` → `add -A` → `write-tree` 후 `commit-tree <tree> -p HEAD`. 워크트리 자신의 인덱스는 건드리지 않아요. git 사용자 정보가 없으면 `Maestro <maestro@localhost>`로 서명해요(`commit_tree`, `init_repo`와 같은 방식).
- `backup(root, branch, commit)`: 이름이 이미 있으면 `-2`, `-3` …을 붙여서 앞의 백업을 덮어쓰지 않아요. 브랜치 이름의 `/` 등은 `_`로 바꿔요(ref 이름 충돌 방지).
- 워크트리 만들기에 실패했을 때의 정리(`create_worktree`)도 `DiscardChoice::Clean`을 써요.
- 테스트(`worktree.rs`): `discard_check_verdicts`(깨끗함 / 미추적 / 미병합 / cherry-pick / squash / 기준 없음), `clean_discard_removes_folder_and_branch_only_when_nothing_is_lost`, `discard_leaves_a_backup_ref_with_uncommitted_work`, `keep_commits_uncommitted_work_to_the_branch`, `discard_follows_a_branch_switch_inside_the_worktree`(브랜치를 바꾼 워크트리의 점검·보관·버리기, `keep_branch`인 detached 커밋).

## 제약과 알려진 문제

- `.gitignore`로 무시한 파일(빌드 결과, `node_modules` 등)은 점검에 안 잡히고 보관·백업에도 들어가지 않아요. 창에 안내 문구가 있어요.
- 기준은 프로젝트 폴더 에이전트의 기준 브랜치(없으면 저장소 기본 브랜치) 하나예요. 워크트리를 만든 기준이 달랐어도(다른 브랜치에서 갈라짐) 그 브랜치와 비교해요. 워크트리별 기준은 meta에 저장하지 않아요.
- `git cherry`는 병합 커밋을 보지 않아요. 기준 브랜치를 받아 온 병합 커밋만 있는 브랜치는 깨끗하게 나와요.
- PR 모드(R6)에서 앱이 본 PR 병합은 그 PR의 머리를 `mergedHeads`(`~/.maestro/pull-requests.json`)에 남겨요. `check_discard`·`discard`·`unmerged`가 받는 `merged_heads`는 그 목록이고(`Prs::merged_heads(에이전트, 브랜치)`), 로컬에 있는 머리만 써요: 잃는 커밋 = R1 판정 ∩ `rev-list tip ^머리1 ^머리2 …`. 그래서 squash로 합쳐졌거나(앱의 squash든 GitHub에서 한 squash·rebase든 `git cherry`로 안 보임) 로컬 기준을 아직 빨리감기하지 않았어도 그 머리까지의 커밋은 합쳐진 것으로 보고, 그 뒤 커밋은 그대로 보여요. 점검 결과의 `mergedByPr`(`{ number, method }`, 열린 PR이면 `{ number, open: true }`)로 확인 창이 "PR #N으로 합쳐졌어요 (squash)" 또는 "열린 PR #N과 원격 브랜치는 남아요"를 말해요. squash로 합쳐진 브랜치는 `branch -d`가 안 되고 기준의 조상도 아니라서 기존 길대로 백업 ref를 남기고 `-D`로 지워요. 점검 결과의 `backup`(PR 병합 머리가 있을 때만 봐요: `-d`가 지울 수 없고(업스트림, 없으면 프로젝트 폴더 HEAD에 끝이 없음) 기준에도 끝이 없음)이 참일 때만 확인 창이 "로컬 브랜치는 백업 ref를 남기고 지워요"를 말해요. 방식은 한국어로 보여요(병합 커밋 / squash / GitHub에서 합침). 앱이 보지 못한 병합(기록이 없음)은 R1 판정 그대로예요. PR 작업(커밋·푸시·만들기) 중이거나 만들기 결과가 애매해 PR을 아직 찾지 못한 에이전트는 "PR 작업 중이거나, 앱이 만든 PR을 아직 찾지 못한 병합 요청이 있어요. 병합 요청 카드에서 '다시 확인'으로 PR을 찾거나 요청을 거부한 뒤 다시 해 주세요"로 거절하고(프로젝트 폴더 에이전트는 그 프로젝트의 어느 요청이든 그렇거나 PR 병합 클릭이 진행 중이면 거절), PR이 병합을 기다리는 에이전트(병합 클릭 진행 중, 머지 큐·자동 병합)도 "이 에이전트의 PR이 병합을 기다리고 있어요 …"로 거절해요(폐기 점검에서 먼저). 폐기한 뒤에는 그 에이전트의 PR 기록도 지워요(`maestro://pr-done`, GitHub의 PR과 원격 브랜치는 그대로). → [PR 모드](../orchestration/pr-mode.md)
- 앱이 `--no-ff`로 합친 에이전트(병합 요청 승인, R5)는 브랜치 끝이 기준의 조상이 되어 `unmerged()`가 비고, 깨끗하게 폐기되며 `branch -d`도 돼요(테스트 `merged_worker_discards_clean`). 폐기하면 그 에이전트의 대기 중인 병합 요청도 사라져요(`Merges::withdraw_worker`). 프로젝트 폴더 에이전트를 폐기하면 그 프로젝트 폴더 에이전트의 대기 요청도 메모 없이 사라져요(`Merges::withdraw_maestro`). 그 프로젝트 폴더 에이전트의 PR 기록은 에이전트에 남지만 프로젝트 폴더 에이전트 연결이 끊겨요(`Prs::orphan_maestro`: 메모 없음, 새 프로젝트 폴더 에이전트 블록에 안 보임). 그 PR 카드는 각 에이전트 자신의 블록으로 옮겨 가서 병합·기준 브랜치 받기·실패 로그 첨부(에이전트에게)·닫기를 계속 쓸 수 있어요. 프로젝트 폴더 에이전트 폐기 확인 창은 그런 PR이 있으면 이것과 "그 PR의 CI·병합 소식은 더 이상 어느 프로젝트 폴더 에이전트에게도 전하지 않아요"를 덧붙여요. → [병합 요청](../orchestration/merge-request.md)
- 백업 ref(`refs/maestro/*`)는 `git push` 기본 동작으로 올라가지 않고, 저절로 지워지지 않아요. 정리는 `git update-ref -d refs/maestro/trash/<이름>`으로 직접 해요.
- `보관`은 기존 브랜치(`keepBranch`)에도 커밋을 하나 얹어요. 그 브랜치를 다른 곳에서 쓰고 있었다면 커밋이 하나 늘어난 것으로 보여요.
- 서브모듈이 있는 워크트리는 `git worktree remove`(force 없음)가 거절해요. 그 오류가 그대로 보여요.
- 에이전트가 브랜치를 바꾼 워크트리에서 확인 창과 안내 문구의 브랜치 이름은 캔버스가 아는 옛 이름이에요. 점검과 삭제는 실제 HEAD와 그 이름의 브랜치를 둘 다 봐요. HEAD가 옮겨 간 다른 브랜치는 지우지 않고 남아요.

## 결정 기록

- 2026-12-04 (워크트리를 그릇으로 올리는 작업의 넷째 단계): 폐기를 "워크트리 폐기"와 "에이전트 버리기"로 나눴어요. 한 폴더에 에이전트가 여럿이면 "폐기"가 에이전트 하나를 지우는지 폴더를 지우는지 메뉴만 보고 알 수 없었어요.
  - 폴더의 첫 에이전트가 아닌 에이전트는 종류(같은 폴더 에이전트, 사용자가 더한 에이전트)와 상관없이 "에이전트 버리기 · <이름>"이에요. 예전 제목 "같은 폴더 워커 폐기 · <이름>"과 [폐기]는 [버리기]로 바뀌었어요. 하는 일이 같아서 이름도 하나로 했어요.
  - 에이전트 버리기의 글은 함께 지워지는 열린 같은 폴더 에이전트를 세고 이름을 적어요. 백엔드는 버리는 에이전트가 만든 에이전트까지 멈추고 지우는데 글은 "이 에이전트와 대화 기록만"이라고 해서, 화면에 보이고 일하는 중일 수도 있는 에이전트가 말 없이 사라졌어요. 함께 가는 것이 없으면 글은 그대로예요.
  - 보이는 에이전트가 하나인 워크트리의 글은 바꾸지 않았어요(`discard-check`가 예전 글을 글자 그대로 들고 지켜요). 닫힌 같은 폴더 에이전트를 세지 않는 것도 그래서예요: `--here` 에이전트를 한 번이라도 쓴 워크트리는 그 메타가 남아 있어서, 세면 거의 모든 워크트리의 글이 바뀌어요.
  - 흐름을 `useDiscard` 훅에서 모듈 상태와 `DiscardHost`로 옮겼어요. 탭 메뉴에서도 부를 수 있어야 했고, 잃는 작업 창이 프로젝트를 접으면 닫히던 문제가 같이 없어졌어요.

- 2026-11-24: 폐기할 때 그 워크트리에서 아직 도는 준비 명령을 멈춰요. Windows에서는 `npm install`처럼 파일을 잡고 있는 명령 때문에 폴더 지우기가 실패할 수 있고, 지운 폴더에서 30분까지 돌 수도 있어서예요. 로그도 함께 지워요. → [워크트리 준비](worktree-setup.md)
- 2026-11-13 (UI 구조 재구성 단계 6): 헤더 휴지통을 ⋯ 메뉴 끝으로 옮겼어요. 레이아웃 토글 바로 옆에 늘 보이던 파괴 동작이라 잘못 누르기 쉬웠어요. 누르는 횟수는 2에서 3으로 늘었고, 일부러예요.
- PRD D5: 삭제 전 점검 → 있으면 보관/버리기/취소, 버릴 때 백업 ref, Maestro가 만든 워크트리만 지우고 브랜치는 `-d`로. 예전에는 항상 `git worktree remove --force` + `git branch -D`라서 커밋하지 않은 작업과 합치지 않은 커밋이 사라질 수 있었어요.
- `git cherry`로 같은 내용의 커밋을 병합된 것으로 보는 방식은 Nimbalyst `GitWorktreeService.ts`의 `uniqueCommitsAhead`를 참고했어요(코드는 새로 썼어요). squash 판정은 `git cherry`만으로는 여러 커밋을 하나로 합친 경우를 못 잡아서 `merge-tree`를 더했어요.
- `보관`의 뜻을 "폴더는 지우고 브랜치에 남기기"로 정했어요. 폴더까지 남기면 취소와 다를 게 없고, Maestro 관리 폴더에 에이전트 없는 워크트리가 남아요.
- 커밋하지 않은 파일은 stash 대신 임시 인덱스로 만든 커밋에 담아요. `git stash`는 워크트리가 지워지면 찾기 어렵고, 미추적 파일 처리도 옵션에 따라 달라요.
- 2026-11-13 (UI 구조 재구성 단계 4): 폐기 흐름을 `AgentPanel`에서 `useDiscard` 훅(`src/discard.tsx`)으로 옮겨 사이드바 행 메뉴와 같이 써요. Lead·외부 워크트리 분기를 훅 안에 그대로 옮겨, 어느 입구에서든 폴더를 지우는 길(`check_discard` → `Clean`/`Keep`/`Discard`)은 Maestro가 만든 워크트리에서만 열려요. 행 hover에는 폐기를 두지 않았어요(메뉴 끝, 빨강).
- 잃는 작업이 있을 때의 창은 버튼 세 개(취소 / 버리기 / 보관)가 필요해서, 다른 대화상자(`RefPicker`, `NewAgentDialog`)와 같은 `.modal` 모양으로 따로 만들었어요. 잃는 작업이 없을 때와 Lead·외부 워크트리의 확인은 앱 확인 창(`ask()`, 빨간 [폐기] / [Lead 없애기])이에요. 2026-11-13에 브라우저 `confirm()`에서 바꿨고, 두 창의 폭(440)·안쪽 여백·버튼 모양을 맞췄어요. → [메뉴와 확인 창](../ui/menus-and-dialogs.md)
