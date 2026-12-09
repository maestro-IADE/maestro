---
title: 스테이징·커밋·받기·푸시·PR 버튼, 충돌 카드와 비교 범위 (변경 탭), 프로젝트 폴더 에이전트 없이 병합 요청
area: worktrees
status: in-progress
files: [src/RightPanel.tsx, src/rightPanelModel.ts, scripts/right-panel-check.ts, src/icons.tsx, src/CodeView.tsx, src/store.ts, src/agentActions.ts, src/agentMenu.tsx, src/nodes/AgentNode.tsx, src/nodes/MergeCard.tsx, src/ipc.ts, src/types.ts, src/styles.css, src-tauri/src/worktree.rs, src-tauri/src/main.rs, src-tauri/src/control.rs, src-tauri/src/merge.rs, src/worktreeModel.ts, src/menuModel.ts]
related: [features/editor/file-explorer.md, features/editor/code-editor.md, features/orchestration/merge-request.md, features/orchestration/pr-mode.md, features/editor/diff-comments.md, features/worktrees/worktree-agents.md]
updated: 2026-12-04
---

# 스테이징·커밋·받기·푸시·PR 버튼과 비교 범위

## 요약

오른쪽 패널 변경 탭에서 사용자가 직접 에이전트의 변경을 파일마다 스테이징하거나 버리고, 커밋하고, 원격의 커밋을 받고(pull), 브랜치를 푸시하고, 에이전트의 브랜치로 PR을 바로 만들 수 있어요(Orca의 소스 컨트롤처럼, 프로젝트 병합 방식과 상관없이). 로컬 병합 방식이면 에이전트의 작업을 기준 브랜치에 넣을 병합 요청도 올릴 수 있어요. 프로젝트 폴더 에이전트가 없어도 돼요. 변경 목록은 "작업 중"(커밋 안 한 것, HEAD와 비교)과 "브랜치 전체"(브랜치가 기준에서 갈라진 뒤 바뀐 모든 것) 중 골라 볼 수 있어요.

## 동작

**비교 범위**
- 에이전트가 기준 브랜치가 아닌 브랜치에 있으면 출처 줄 아래에 `작업 중 | 브랜치 전체` 전환이 보여요. 기준 브랜치 위(프로젝트 폴더의 프로젝트 폴더 에이전트 등)에서는 보이지 않아요.
- 작업 중: 지금까지처럼 `git status`(커밋 안 한 변경)예요. 행을 누르면 HEAD와 비교해요.
- 브랜치 전체: 브랜치가 기준 브랜치에서 갈라진 커밋(merge-base)과 지금 폴더를 비교한 파일 목록이에요. 커밋한 것과 아직 커밋 안 한 것, 추적하지 않는 새 파일(`?`)이 모두 들어가요. 행을 누르면 왼쪽이 그 갈라진 커밋인 비교가 열려요.
- 같은 파일의 비교 탭은 하나예요. 범위를 바꿔 다시 열면 그 탭의 왼쪽만 다시 읽어요(저장 안 한 편집은 남아요).
- 다른 에이전트로 바꾸면 "작업 중"으로 돌아가요.

**스테이징 ("작업 중" 목록)**
- Orca의 소스 컨트롤처럼 목록이 두 묶음이에요. **스테이징됨**(커밋에 들어갈 것, 인덱스가 HEAD와 다른 파일)과 **변경**(아직 올리지 않은 것: 폴더가 인덱스와 다른 파일, 새 파일, 충돌)이에요. 스테이징한 뒤 다시 고친 파일은 두 묶음에 다 있어요. 스테이징된 것이 없으면 "변경"만 보여요.
- 묶음 머리는 작은 회색 글씨로 이름과 개수, 끝에 모두에 대한 버튼이에요. 스테이징됨: [모두 내리기 −]. 변경: [모두 버리기 ↺] [모두 올리기 +].
- 줄에 마우스를 올리면 [비교] [열기] 뒤에 스테이징됨 줄은 [내리기 −], 변경 줄은 [버리기 ↺] [올리기 +]가 보여요. 충돌 파일은 버리기가 없고, 올리기가 "해결됨으로 올리기"예요(git에서 충돌을 푼 것으로 표시하는 방법이에요).
- **올리기**는 그 파일의 지금 모습을 스테이징해요(바뀜, 새 파일, 지움 모두). **내리기**는 인덱스만 HEAD로 돌리고 폴더의 변경은 그대로 둬요.
- **버리기**는 묻고 해요: "<파일>의 변경을 버릴까요?"(여럿이면 "변경 N개를 버릴까요?")와 파일 목록, "추적하는 파일은 스테이징된 내용(없으면 마지막 커밋)으로 돌아가요. 새 파일은 휴지통으로 가요. 스테이징된 것은 그대로예요.", [버리기](빨강). 새 파일은 지우지 않고 휴지통(Windows 휴지통, macOS 휴지통)으로 보내서 되살릴 수 있어요. 모두 버리기는 충돌 파일을 빼요.
- 비교는 두 묶음 모두 지금 파일과 HEAD의 비교예요(인덱스만의 비교는 없어요).
- "브랜치 전체" 목록에는 스테이징이 없어요.

**아래 막대 (할 일이 있을 때만)**
- **커밋:** 커밋 안 한 파일이 있으면 `커밋 메시지` 칸과 그 아래 폭을 채운 `커밋` 버튼(테마 강조색)이 보여요. Enter로도 커밋해요(한글 조합 중 Enter는 무시). 스테이징된 파일이 있으면 **그것만** 커밋해요(Orca와 같아요). 스테이징된 것이 없으면 전처럼 커밋 안 한 모든 것(새 파일 포함, .gitignore 대상 제외)을 한 커밋으로 넣어요. 그래서 스테이징을 쓰지 않으면 예전과 똑같아요. 저장소에 git 사용자 이름·메일이 없으면 Maestro 이름으로 서명해요. 저장소의 훅은 그대로 돌아요. 끝나면 `<커밋 id> 커밋했어요`.
- 버튼 줄은 `↓ 받기` `↑ 푸시` `PR 만들기`(또는 `PR #N`) `병합` 순서예요. 모두 조용한 글자 버튼(`.ghost`)이고, 할 일이 있는 것만 보여요.
- **받기:** 브랜치에 upstream이 있으면(한 번 푸시했으면) 늘 보여요. 원격에 여기 없는 커밋 수를 알면 `받기 N`이에요(이 수는 마지막으로 가져온 때 기준이에요. 받기 자체는 원격에서 새로 가져와요). Orca처럼 `git pull`이에요: 저장소에 `pull.rebase`·`pull.ff`(또는 브랜치의 `rebase`) 설정이 있으면 그대로, 없으면 merge(`--no-rebase`)로 받아요. 합칠 때 메시지 편집기는 띄우지 않아요. 끝나면 `origin/x에서 커밋 N개를 받았어요` 또는 `받을 커밋이 없어요`. 충돌이 나면 merge(또는 rebase)를 그 폴더에 둔 채 멈추고 "충돌이 났어요 (git merge 진행 중): 파일…. 변경 탭의 충돌 카드에서 풀거나 취소하세요"를 오류로 알려요.
- **푸시:** 브랜치에 원격 저장소가 있고 보낼 커밋이 있으면 `↑ 푸시 N` 버튼이 보여요(아직 푸시하지 않은 브랜치는 기준 브랜치에 없는 커밋 수). 처음 푸시하면 그 원격 브랜치를 upstream으로 정해요. 비밀번호를 묻는 창은 띄우지 않아요(자격 증명 관리자가 있으면 그대로 써요).
- **강제 푸시:** 원격에 여기 없는 커밋도 있으면(갈라졌으면) 버튼이 `강제 푸시 N`이 되고, 누르면 "origin/x에 여기 없는 커밋이 N개 있어요 / 강제로 푸시하면 그 커밋은 원격 브랜치에서 사라져요"를 묻고 [강제 푸시](빨강)를 눌러야 해요. 원격 것을 살리려면 먼저 받기를 누르면 돼요. Orca처럼 `--force-with-lease`라, 이 폴더가 마지막으로 본 뒤 원격이 또 바뀌었으면 거절돼요("먼저 받아서 확인하세요").
- **PR 만들기:** 워크트리(프로젝트 폴더가 아닌 폴더)의 브랜치에 기준 브랜치에 없는 커밋이 있고 원격이 있으면, 프로젝트 병합 방식과 상관없이 보여요. 그 폴더의 어느 에이전트가 화면에 있어도 같아요(첫 에이전트, 같은 폴더 에이전트, 사용자가 더한 에이전트). PR과 병합은 폴더의 것이에요. 커밋 안 한 파일이 있으면 꺼져 있어요("먼저 커밋하세요").
  - 누르면 버튼 줄 위에 Orca의 Create PR처럼 작은 칸이 펼쳐져요: `PR 제목`, `설명`, `초안` 체크, [PR 만들기](초안이면 [초안 PR 만들기]) [취소]. 제목과 설명은 PR 카드가 처음 보여 주는 것(커밋 제목, 커밋 목록 등)으로 채워지고, 그 사이에 이미 쓴 칸은 그대로 둬요. 초안은 처음에 꺼져 있어요(Orca 기본값).
  - [PR 만들기]는 바로 푸시하고 `gh pr create`를 돌려요. PR 모드의 PR 카드 승인과 같은 길이라(아래 구현), 만든 PR은 그 에이전트의 PR 카드(CI 상태, 병합 등)로 보이고 PR 기록·메모도 같아요. 끝나면 결과 글(예: `PR #12를 만들었어요`)이 막대 아래에 보여요.
  - GitHub 준비가 안 됐으면(원격 없음, gh 없음, 로그인 안 됨) 아무것도 만들지 않고 이유를 오류로 알려요. 요청을 만든 뒤에 실패하면(푸시 거절 등) 그 PR 카드가 에이전트 화면에 남아, 거기서 이어서 할 수 있어요.
  - 이 브랜치에 열린 PR이 있으면 대신 `PR #N` 버튼이 보이고, 누르면 브라우저로 열어요. 그 뒤의 푸시는 그 PR을 갱신해요.
- **병합:** 프로젝트 병합 방식이 로컬일 때만, 에이전트의 브랜치에 기준 브랜치에 없는 커밋이 있으면 보여요. 커밋 안 한 파일이 있으면 꺼져 있어요. 누르면 프로젝트 폴더 에이전트의 `maestro merge-request`와 같은 병합 요청이 만들어지고, 카드가 그 폴더의 모든 에이전트 화면(과 확인할 일)에 떠요. 화면에 있던 에이전트의 탭이 고정 탭으로 열려요. 승인·거부·변경 보기는 프로젝트 폴더 에이전트 카드와 똑같아요.
- 워크트리 메뉴(사이드바 행과 카드 머리, 에이전트 카드, 탭 우클릭, 에이전트가 하나인 워크트리의 패널 ⋯)에도 프로젝트 폴더가 아니면 `병합·PR 요청`이 있어요. 카드를 거치는 길이에요(PR 모드면 PR 카드).
- **충돌 카드:** 진행 중인 git 작업(merge, rebase, cherry-pick, revert, am, bisect)이 있으면 막대 맨 위에 테두리 친 카드가 보여요. 받기·병합 요청 중의 충돌이든, 에이전트나 터미널이 시작한 것이든 같아요. 카드 말고 다른 버튼(커밋, 받기, 푸시 등)은 꺼져요.
  - 첫 줄: **git merge 진행 중**과 `· 충돌 N개`(빨강), 다 풀었으면 `· 풀지 않은 충돌 없음`.
  - [AI로 해결]: 화면에 있는 에이전트(그 폴더의 어느 에이전트든)에게 Orca의 "Resolve with AI"와 같은 지시를 보내고 그 에이전트 화면을 열어요. 지시에는 폴더, 작업, 이어 가는 명령(`git merge --continue` 등), 건너뛰는 명령(rebase·cherry-pick), 충돌 파일 목록(경로는 데이터로만 보라는 말과 함께)이 있고, 규칙은: 먼저 git이 일하는 중인지 보기, `git status`부터, 양쪽과 주변 코드를 보고 풀기(한쪽 통째로 고르지 않기), 다 푼 파일은 스테이징, 이어 가는 명령까지 돌려 끝내기, 다음 충돌이면 반복, `reset --hard`·`stash`·`--abort` 같은 넓은 정리 금지, `git diff --check`와 범위가 분명한 테스트, 푸시나 관계없는 커밋 금지예요. 충돌 파일이 없는데 멈춰 있으면 왜 멈췄는지(훅 실패, 빈 커밋 등)부터 찾아 끝내라는 지시예요. 에이전트가 꺼져 있으면 보내면서 켜요.
  - [병합 끝내기](rebase면 [리베이스 계속], 그 밖은 [계속]): 풀지 않은 충돌이 있으면 꺼져 있어요("충돌을 풀고 올린(스테이징한) 뒤 끝내세요"). 충돌 파일은 변경 목록의 [해결됨으로 올리기]로 올려요. merge는 git이 만든 메시지 그대로 커밋해요(`git commit --no-edit --cleanup=strip`, Orca와 같아요). rebase 등은 `--continue`이고, 다음 커밋에서 또 충돌로 멈추면 그 파일을 알려요. 편집기는 열지 않아요.
  - [취소]: "git merge을(를) 취소할까요? / 이 작업을 시작하기 전으로 돌아가요. 충돌을 푼 내용도 사라져요."를 묻고 [작업 취소](빨강)를 눌러야 해요. `--abort`(bisect는 `bisect reset`)예요.
  - bisect는 [취소]만 있어요. `index.lock`이 남은 경우는 카드 없이 "git index.lock 진행 중"만 보여요.
- 실패하면 오류 토스트로 알려요.

**사용자가 직접 올린 병합 요청**
- 카드의 검증 칸은 "직접 요청했어요", 거부 사유 칸은 "에이전트에게 전해요"예요.
- 결과 메모(`[maestro] 병합 …`)는 프로젝트 폴더 에이전트가 아니라 그 에이전트에게 가요. 기준 브랜치가 바뀌어 합치지 않았을 때는 "사용자에게 다시 병합을 부탁하세요"라고 안내해요(에이전트는 `merge-request`를 쓸 수 없어서).

## 구현

- `worktree.rs` "the user's own commit and push" 구역
  - `git_state(path, base) -> GitState`: branch, upstream(`@{upstream}`), remote(`branch.<b>.remote` → `origin` → 하나뿐인 원격), ahead/behind(upstream이 없으면 ahead = 기준에 없는 커밋 수, 기준 위면 전체 커밋 수), dirty(`status` 수), merge_base(기준 위면 없음), to_base, busy(`in_progress`).
  - `branch_changes(path, merge_base)`: `git diff -z --name-status -M <merge_base>`(작업 폴더 기준) + `status`의 `??`(글자 `?`).
  - `show_rev(path, rev, rel)`: `git show <rev>:./<rel>`. `-`로 시작하거나 `:`이 든 rev는 거절해요.
  - `commit_changes(path, message)`: 메시지 확인 → 진행 중 작업 확인 → 변경 없음 확인 → 스테이징된 것이 없을 때만(`has_staged`: `git diff --cached --quiet`의 종료 코드 1) `git add -A` → (`identity_args`) `git commit -q -m`.
  - 충돌 카드: `GitState.conflicts`(`unmerged_files`: `git diff --name-only --diff-filter=U`의 수). `end_operation(path, finish)`: `in_progress`의 작업을 git 명령으로(`op_command`: `rebase-apply`는 `rebase-apply/applying`이 있으면 `am`, 아니면 `rebase`), 끝내기는 풀지 않은 파일이 있으면 거절, merge는 `[identity] commit --no-edit --cleanup=strip`, 나머지는 `[identity] <cmd> --continue`. 끝난 뒤에도 작업이 남고 충돌이 있으면 "다음 커밋에서 다시 충돌로 멈췄어요". 취소는 `<cmd> --abort`(bisect는 `bisect reset`). 모두 `GIT_TERMINAL_PROMPT=0`, `GIT_EDITOR=true`.
  - 스테이징: `stage_files(path, files)` = `git --literal-pathspecs add -A -- <파일>`, `unstage_files` = `git --literal-pathspecs reset -q -- <파일>`(커밋이 아직 없으면 `rm --cached -q -r --ignore-unmatch`), `discard_files` = 추적하는 파일(`tracked_among`)은 `git --literal-pathspecs restore --worktree -- <파일>`, 나머지는 `fileops::trash`(휴지통). 모두 `check_files`(비어 있음, 절대 경로, 드라이브, `..` 거절)를 거치고, 파일은 200개씩 나눠 넘겨요(Windows 명령줄 길이).
  - `push_branch(path, force)`: `git push --porcelain -u [--force-with-lease] <remote> refs/heads/<b>:refs/heads/<b>`, `GIT_TERMINAL_PROMPT=0`. 거절(non-fast-forward)은 받아서 합치라는 안내로, 강제 푸시의 거절(lease가 맞지 않음)은 먼저 받아서 확인하라는 안내로 바꿔요.
  - `pull_branch(path)`: 브랜치·upstream·진행 중 작업을 확인하고, `pull.rebase`·`pull.ff`·`branch.<b>.rebase` 중 설정된 것이 없으면 `--no-rebase`를 붙여 `git [identity] pull --no-edit`(`GIT_TERMINAL_PROMPT=0`, `GIT_EDITOR=true`). git의 오류 글은 언어마다 달라서, Orca처럼 "갈라졌다"는 글을 보고 다시 돌리는 대신 설정을 먼저 봐요. 실패 뒤 진행 중 작업이 남았으면 충돌로 보고 `git diff --name-only --diff-filter=U`의 파일을 알려요. 받은 커밋 수는 전후 HEAD 사이의 `rev-list --count`.
- `main.rs` 명령: `git_state(projectRoot, path)`, `branch_changes(projectRoot, path)`, `file_at_rev(base, rev, rel)`, `git_commit(projectRoot, path, message)`(끝나면 `maestro://worktrees`. 그동안 에이전트의 git 명령을 막는 잠금은 없어요: 2026-11-27에 `commit_lock`을 명령 가드와 함께 없앴어요), `git_push(path, force?)`, `git_pull(path)`, `git_files(path, what, files)`(`what` = stage / unstage / discard), `git_end_operation(projectRoot, path, finish)`(끝나면 `maestro://worktrees`), `request_merge(projectRoot, path)`, `pr_draft(projectRoot, path)`, `create_pr(projectRoot, path, title, body, draft)`.
  - `worker_info`: 프로젝트 폴더면 거절, 아니면 그 에이전트의 `WorktreeInfo`(`request_merge`, `pr_draft`, `create_pr`가 같이 써요).
  - `pr_draft`: `control::new_merge_request_in(..., Some(MergeMode::Pr))`로 요청을 만들기만 하고(넣지 않음) 그 `pr_draft`(pr.rs `draft`)를 돌려줘요.
  - `create_pr`: `github::readiness`가 아니면 그 이유로 실패. 그다음 PR 모드 요청(요청자 = 그 에이전트)을 `Merges::insert`하고 곧바로 `merge::answer(id, true, PrOptions { title, body, draft })`. 요청의 모드는 요청마다 있어서(`plan.mode`) 로컬 병합 방식 프로젝트에서도 PR 길로 가요.
- `control.rs` `new_merge_request(app, root, requester, w, verified)`: `merge-request` 길과 `request_merge`가 같이 쓰는 요청 만들기. `request_merge`는 requester(= `maestro_path`)를 그 워크트리 자신(폴더 = 첫 에이전트의 키)으로 둬요. 그래서 결과 메모는 그 폴더의 첫 에이전트에게 가고, 카드는 그 폴더의 모든 에이전트 화면에 떠요(`useMerges`·`usePrs` → worktreeModel.ts `requestShowsOn`).
- `merge.rs` `by_user(req)`: `maestro_path == worker_path`. 메모 문구를 바꿀 때 써요. `MergeCard.tsx`도 같은 비교(`byUser`)로 문구를 바꿔요.
- 화면: `RightPanel.tsx` `Changes`(작업 중이면 `rightPanelModel.ts` `splitStaged`로 나눠 묶음 머리 `.chg-head`와 줄 버튼, 버리기는 `ask`, 끝나면 `onChanged`로 목록과 막대를 다시 읽음), `useGitState`, `useBranchChanges`, `GitBar`(충돌 카드 `.git-conflict`: AI로 해결은 `ipc.gitStatus`로 충돌 파일을 다시 읽어 `rightPanelModel.ts` `conflictPrompt`를 `ipc.send`, 끝내기 글은 `finishLabel`. 받기·강제 푸시 확인 `ask`·PR 칸 `.git-pr`·열린 PR은 `usePr(path)`에서 상태 `OPEN`이고 브랜치가 같을 때), `Changes`의 `against`. `GitBar`의 `worker`는 `!!wt && folderMerges(wt.folder, root)`(rightPanelModel.ts: 프로젝트 폴더가 아닌 폴더)라 그 폴더의 어느 에이전트가 골라져 있어도 같아요. `path`는 폴더(= 첫 에이전트의 키: 커밋·푸시·병합 요청·PR이 여기에 해요)이고, `agent`(화면의 에이전트 키, 없으면 폴더)는 AI로 해결이 보내는 곳이자 병합 요청 뒤 화면에 남는 에이전트예요. 다시 읽기: 그 폴더의 에이전트 중 하나라도 `RUNNING`이면 `useChanges`와 `useTreeTick`에 `"RUNNING"`을 넘겨요. 화면에 없는 에이전트가 일해도 4초마다 목록을 다시 읽고, 그 에이전트가 멈추면 한 번 더 읽어요. 비교 기준은 탭과 편집기 상태의 `against`(store.ts `StageTab`·`Editor`)로 `CodeView`까지 가요(`fileAtRev`).
- `agentActions.ts` `requestMerge(p, show = p.path)`: 요청은 폴더의 것(`ipc.requestMerge(p.root, p.path)`), `show`는 그 뒤 화면에 남는 에이전트예요. 메뉴 항목은 `agentMenu.tsx`의 표 하나(`merge`: 프로젝트 폴더가 아닐 때, menuModel.ts)예요.
- 시험: `worktree::tests::the_user_commits_and_pushes_a_worker_and_sees_its_whole_branch`(임시 저장소 + bare 원격 + 다른 클론): 커밋, 푸시, 남이 푸시한 커밋 받기, 양쪽이 바뀐 뒤 merge로 받기, 같은 줄 충돌(merge가 남고 다음 받기는 "진행 중"으로 거절), 보통 푸시 거절 뒤 강제 푸시. `worktree::tests::staged_files_are_committed_alone_and_unstaged_changes_can_go`: 올리기·내리기, 스테이징 뒤 다시 고친 파일(`MM`), 버리기가 스테이징된 것을 남기는지, 스테이징된 것만 커밋, 없으면 전부, 잘못된 경로 거절. 새 파일 버리기(휴지통)는 시험에서 돌리지 않아요(진짜 휴지통에 들어가서). `worktree::tests::a_conflict_is_finished_once_resolved_or_abandoned`: 충돌 수, 풀기 전 끝내기 거절, 풀고 올린 뒤 merge 끝내기(git의 메시지), rebase 취소 뒤 HEAD 그대로. `scripts/right-panel-check.ts`가 `splitStaged`, `conflictPrompt`, `finishLabel`, `folderMerges`(`폴더|이름` 키가 그 폴더와 같은 답인지, 프로젝트 폴더는 거짓인지)를 봐요. PR 만들기는 실제 GitHub가 있어야 해서 시험이 없어요.

## 제약과 알려진 문제

- 화면에서 확인하지 않았어요(2026-11-25, 받기·강제 푸시·PR 칸은 2026-12-01). 실제 GitHub 원격으로 푸시하거나 PR을 만들어 보지 않았어요(시험은 로컬 bare 저장소).
- 파일 안의 일부(줄, 덩어리)만 스테이징하지는 못해요. 비교 화면도 인덱스와 폴더를 나눠 보여 주지 않아요.
- Orca와 달리 스테이징된 것이 없을 때 커밋 버튼이 "모두 올리기"가 되지 않고 전부 커밋해요.
- 커밋 메시지와 PR 제목·설명을 AI가 써 주지는 않아요.
- Orca에 있는 "커밋하고 푸시", "동기화(Sync)", "가져오기(Fetch)", "기준에서 리베이스"는 없어요.
- 충돌 파일을 양쪽으로 나눠 보는 검토 화면(Orca의 "Review conflicts")은 없어요. 충돌 파일을 누르면 충돌 표시가 든 파일과 HEAD의 비교가 열려요. rebase에서 지금 커밋 건너뛰기 버튼도 없어요(AI 지시에는 있어요).
- AI로 해결은 화면에 있는 에이전트에게 보내요(에이전트를 고르지 않고 프로젝트 폴더를 보고 있으면 그 폴더의 에이전트). 에이전트가 일하는 중이면 보통 보내기처럼 대기열에 들어가요.
- 받기 수는 마지막으로 가져온 때 기준이에요. 앱이 원격을 주기적으로 가져오지 않아서, 받기를 누르기 전에는 0으로 보일 수 있어요.
- PR은 GitHub만 돼요(Orca는 GitLab·Bitbucket·Azure DevOps·Gitea도). 기준 브랜치는 프로젝트의 기준 브랜치로 정해져 있어요(PR 칸에서 고르지 못해요). PR을 만든 뒤 브라우저를 열지 않아요.
- 강제 푸시는 Orca와 달리 늘 확인을 받아요. Orca는 원격의 커밋이 같은 패치일 때(리베이스·수정 뒤)만 강제 푸시를 주 버튼으로 내고 묻지 않아요.
- 브랜치 전체 목록은 기준 브랜치의 로컬 브랜치와 비교해요(원격 기준이 더 앞서 있어도 반영 안 해요).

## 결정 기록

- 2026-12-04 (워크트리를 그릇으로 올리는 작업의 넷째 단계): PR 만들기와 병합을 "에이전트를 골랐을 때"가 아니라 "프로젝트 폴더가 아닌 폴더를 보고 있을 때"로 바꿨어요. 예전에는 같은 폴더 에이전트를 화면에 두면 두 버튼이 사라졌어요. 변경 목록과 커밋은 이미 폴더 기준이었고, 병합과 PR도 폴더(브랜치)의 것이에요. AI로 해결과 병합 요청 뒤의 화면은 폴더의 첫 에이전트가 아니라 지금 보고 있는 에이전트로 가요.

- 2026-12-02 (사용자: Orca 맞추기 다음으로 "충돌 화면"): 진행 중인 git 작업이 있으면 변경 탭에 Orca의 충돌 카드(AI로 해결, 병합 끝내기, 취소)를 띄워요.
  - AI로 해결은 Orca의 지시글(source-control-conflict-prompts.ts)을 한국어로 옮겨 그 폴더의 에이전트에게 보내요. 브리프는 "되돌리기 어려운 git 명령은 사용자가 부탁할 때만"이라고 하는데, 이 버튼이 그 부탁이라 에이전트가 `--continue`까지 해요. `--abort`와 넓은 정리 명령은 지시에서 막아요.
  - 끝내기는 Orca처럼 풀지 않은 파일이 없을 때만 돼요. merge의 커밋 메시지는 git이 만든 것을 그대로 써요(커밋 메시지 칸을 쓰게 하지 않음).
  - 취소는 확인을 받아요. 푼 내용까지 사라지는 일이라서예요(Orca는 위험한 동작으로 표시만 해요).

- 2026-12-01 (사용자: Orca 맞추기 다음으로 "파일별 스테이징"): 변경 목록을 Orca처럼 스테이징됨/변경 두 묶음으로 나누고 파일마다 올리기·내리기·버리기를 넣었어요. 백엔드의 상태 목록은 이미 git의 XY 두 글자를 가지고 있어서 바꾸지 않고, 화면에서 나눠요(`splitStaged`).
  - 스테이징된 것이 없으면 커밋 버튼이 전처럼 전부 커밋해요. Orca는 이때 "Stage All"을 먼저 누르게 하지만, 스테이징을 모르는 사용자에게 한 단계가 늘어요(평범하게 쓰는 길은 그대로여야 해요).
  - 새 파일 버리기는 Orca의 `git clean -ffdx`(영구 삭제) 대신 휴지통으로 보내요. 파일 트리의 지우기와 같은 길(`fileops::trash`)이고, 되돌릴 수 있어서예요.

- 2026-12-01 (사용자: Orca와 비교한 목록의 7번을 고르며 "7번 하기"): 병합 요청을 거치지 않는 Orca의 소스 컨트롤 동작을 넣었어요: 받기(pull), 강제 푸시, 바로 PR 만들기.
  - 받기는 Orca와 같은 `git pull`이고, 설정이 없을 때 merge로 받는 것도 Orca의 대비책과 같아요. 갈라진 것을 오류 글로 알아채는 대신 설정을 먼저 봐요(git 글은 언어마다 달라요).
  - PR 만들기는 새 길을 만들지 않고, PR 모드 요청을 만들어 곧바로 승인하는 것으로 했어요. 커밋 확인, 푸시, `gh pr create`, 만든 PR 찾기(애매한 만들기 뒤 중복 방지), PR 기록, CI·병합 메모가 그대로 따라와요. 요청의 모드를 요청마다 정할 수 있게(`new_merge_request_in`) 해서 로컬 병합 방식 프로젝트에서도 PR을 만들 수 있어요. Orca에서는 병합 방식 설정 없이 PR을 만들 수 있어서예요.
  - PR 칸은 대화상자가 아니라 막대 안에 펼쳐요(Orca의 Create PR도 커밋 칸 자리에 나와요). 초안 기본값은 Orca처럼 꺼짐이에요. PR 카드는 검증이 없으면 초안을 켜는데, 여기는 사용자가 직접 누른 것이라 Orca를 따랐어요.
  - 강제 푸시는 확인을 받아요. Orca는 같은 패치일 때만 묻지 않고 내지만, Maestro는 그 판별(`git cherry`) 없이 갈라졌으면 늘 묻는 쪽을 골랐어요. 남의 커밋을 지울 수 있는 일이라서예요.
  - PR 모드 프로젝트의 변경 탭 버튼은 카드를 띄우던 `PR 만들기`에서 바로 만드는 `PR 만들기`로 바뀌었어요. 카드를 거치는 길은 에이전트 메뉴의 `병합·PR 요청`에 남아 있어요.
  - 파일별 stage·unstage는 이번에 넣지 않았어요(Orca 비교 목록에서 따로 있는 항목이에요).

- 2026-11-27 (사용자: "다 오르카 처럼 해줘. 우리는 기본은 orca 같은 ade여야 하는 거야"): 명령 가드를 없앴어요. 아래 항목들의 "가드가 막아요"는 더는 맞지 않아요: 에이전트의 강제 푸시·원격 브랜치 지우기도 막지 않고 승인 카드를 거쳐요(브리프는 사용자가 부탁할 때만 하라고 해요). 커밋 버튼(`git_commit`)도 그동안 에이전트를 막는 잠금(`commit_lock`) 없이 커밋해요. 버튼은 그대로 강제 푸시를 하지 않아요. → [병합 요청](../orchestration/merge-request.md)
- 2026-11-26 (사용자: "orca와 동일한 흐름으로 가야해"): 아래 2026-11-25 항목의 "에이전트의 푸시는 가드가 계속 막고"를 바꿨어요. 이제 에이전트도 Orca처럼 사용자가 부탁하면 직접 `git push`·`gh pr create`를 하고, 다른 명령처럼 승인 카드를 거쳐요(승인 건너뛰기 모드면 바로 실행). 이 버튼은 그대로 사용자가 직접 푸시하는 길이에요. 강제 푸시는 버튼도 하지 않고, 에이전트의 강제 푸시·원격 브랜치 지우기는 가드가 막아요. → [병합 요청](../orchestration/merge-request.md)
- 2026-11-25 (사용자: "123다 구현해봐", MVP 남은 것 1 = 커밋·푸시 버튼 + diff 범위 + Lead 없이 마무리): 커밋·푸시는 앱이 해요. 에이전트의 푸시는 가드가 계속 막고, 사용자의 버튼만 통과해요(앱의 git은 가드를 거치지 않아요). Lead 없이 마무리는 새 길을 만들지 않고 기존 병합 요청을 그 에이전트 이름으로 만들어 썼어요. 승인 화면, 변경 보기, PR 모드, 재시작 뒤 복구가 그대로 따라와요. 비교 범위는 셋(브랜치/staged/unstaged) 대신 둘(작업 중/브랜치 전체)로 했어요. 앱이 전부 커밋하니 staged 구분은 쓸 일이 거의 없어요.
