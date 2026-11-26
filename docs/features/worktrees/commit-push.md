---
title: 커밋·푸시 버튼과 비교 범위 (변경 탭), Lead 없이 병합·PR 요청
area: worktrees
status: in-progress
files: [src/RightPanel.tsx, src/CodeView.tsx, src/store.ts, src/agentActions.ts, src/agentMenu.tsx, src/nodes/AgentNode.tsx, src/nodes/MergeCard.tsx, src/ipc.ts, src/types.ts, src/styles.css, src-tauri/src/worktree.rs, src-tauri/src/main.rs, src-tauri/src/control.rs, src-tauri/src/merge.rs]
related: [features/editor/file-explorer.md, features/editor/code-editor.md, features/orchestration/merge-request.md, features/orchestration/pr-mode.md, features/editor/diff-comments.md]
updated: 2026-11-27
---

# 커밋·푸시 버튼과 비교 범위

## 요약

오른쪽 패널 변경 탭에서 사용자가 직접 에이전트의 작업을 커밋하고, 브랜치를 푸시하고, 워커의 작업을 기준 브랜치에 넣을 병합(PR 모드에서는 PR) 요청을 올릴 수 있어요. Lead가 없어도 돼요. 변경 목록은 "작업 중"(커밋 안 한 것, HEAD와 비교)과 "브랜치 전체"(브랜치가 기준에서 갈라진 뒤 바뀐 모든 것) 중 골라 볼 수 있어요.

## 동작

**비교 범위**
- 에이전트가 기준 브랜치가 아닌 브랜치에 있으면 출처 줄 아래에 `작업 중 | 브랜치 전체` 전환이 보여요. 기준 브랜치 위(프로젝트 폴더의 Lead 등)에서는 보이지 않아요.
- 작업 중: 지금까지처럼 `git status`(커밋 안 한 변경)예요. 행을 누르면 HEAD와 비교해요.
- 브랜치 전체: 브랜치가 기준 브랜치에서 갈라진 커밋(merge-base)과 지금 폴더를 비교한 파일 목록이에요. 커밋한 것과 아직 커밋 안 한 것, 추적하지 않는 새 파일(`?`)이 모두 들어가요. 행을 누르면 왼쪽이 그 갈라진 커밋인 비교가 열려요.
- 같은 파일의 비교 탭은 하나예요. 범위를 바꿔 다시 열면 그 탭의 왼쪽만 다시 읽어요(저장 안 한 편집은 남아요).
- 다른 에이전트로 바꾸면 "작업 중"으로 돌아가요.

**아래 막대 (할 일이 있을 때만)**
- **커밋:** 커밋 안 한 파일이 있으면 `커밋 메시지` 칸과 그 아래 폭을 채운 `커밋` 버튼(테마 강조색)이 보여요. Enter로도 커밋해요(한글 조합 중 Enter는 무시). 커밋 안 한 모든 것(새 파일 포함, .gitignore 대상 제외)을 한 커밋으로 넣어요. 저장소에 git 사용자 이름·메일이 없으면 Maestro 이름으로 서명해요. 저장소의 훅은 그대로 돌아요. 끝나면 `<커밋 id> 커밋했어요`.
- **푸시:** 브랜치에 원격 저장소가 있고 보낼 커밋이 있으면 `↑ 푸시 N` 버튼이 보여요(아직 푸시하지 않은 브랜치는 기준 브랜치에 없는 커밋 수). 푸시와 병합은 조용한 글자 버튼(`.ghost`)이에요. 강제 푸시는 하지 않고, 처음 푸시하면 그 원격 브랜치를 upstream으로 정해요. 원격에 여기 없는 커밋이 있으면 버튼이 꺼지고 툴팁이 그 수를 알려요. 비밀번호를 묻는 창은 띄우지 않아요(자격 증명 관리자가 있으면 그대로 써요).
- **병합 / PR 만들기:** 워커(프로젝트 폴더가 아닌 에이전트)의 브랜치에 기준 브랜치에 없는 커밋이 있으면 보여요. 커밋 안 한 파일이 있으면 꺼져 있어요("먼저 커밋하세요"). 누르면 Lead의 `maestro merge-request`와 같은 병합 요청이 만들어지고, 카드가 그 에이전트 자신의 화면(과 확인할 일)에 떠요. 그 에이전트 탭이 열려요. 승인·거부·변경 보기는 Lead 카드와 똑같아요. 프로젝트 병합 방식이 PR이면 버튼이 `PR 만들기`이고 카드는 PR 카드예요.
- 에이전트 메뉴(사이드바 행, 워커 카드, 패널 ⋯)에도 워커에는 `병합·PR 요청`이 있어요. 같은 일을 해요.
- 진행 중인 git 작업(merge, rebase 등)이 있으면 "git <작업> 진행 중"이 보이고 버튼이 꺼져요.
- 실패하면 오류 토스트로 알려요.

**사용자가 직접 올린 병합 요청**
- 카드의 검증 칸은 "직접 요청했어요", 거부 사유 칸은 "에이전트에게 전해요"예요.
- 결과 메모(`[maestro] 병합 …`)는 Lead가 아니라 그 에이전트에게 가요. 기준 브랜치가 바뀌어 합치지 않았을 때는 "사용자에게 다시 병합을 부탁하세요"라고 안내해요(워커는 `merge-request`를 쓸 수 없어서).

## 구현

- `worktree.rs` "the user's own commit and push" 구역
  - `git_state(path, base) -> GitState`: branch, upstream(`@{upstream}`), remote(`branch.<b>.remote` → `origin` → 하나뿐인 원격), ahead/behind(upstream이 없으면 ahead = 기준에 없는 커밋 수, 기준 위면 전체 커밋 수), dirty(`status` 수), merge_base(기준 위면 없음), to_base, busy(`in_progress`).
  - `branch_changes(path, merge_base)`: `git diff -z --name-status -M <merge_base>`(작업 폴더 기준) + `status`의 `??`(글자 `?`).
  - `show_rev(path, rev, rel)`: `git show <rev>:./<rel>`. `-`로 시작하거나 `:`이 든 rev는 거절해요.
  - `commit_changes(path, message)`: 메시지 확인 → 진행 중 작업 확인 → 변경 없음 확인 → `git add -A` → (`identity_args`) `git commit -q -m`.
  - `push_branch(path)`: `git push --porcelain -u <remote> refs/heads/<b>:refs/heads/<b>`, `GIT_TERMINAL_PROMPT=0`. 거절(non-fast-forward)은 받아서 합치라는 안내로 바꿔요.
- `main.rs` 명령: `git_state(projectRoot, path)`, `branch_changes(projectRoot, path)`, `file_at_rev(base, rev, rel)`, `git_commit(projectRoot, path, message)`(끝나면 `maestro://worktrees`. 그동안 에이전트의 git 명령을 막는 잠금은 없어요: 2026-11-27에 `commit_lock`을 명령 가드와 함께 없앴어요), `git_push(path)`, `request_merge(projectRoot, path)`.
- `control.rs` `new_merge_request(app, root, requester, w, verified)`: `merge-request` 길과 `request_merge`가 같이 쓰는 요청 만들기. `request_merge`는 requester(= `maestro_path`)를 그 워커 자신으로 둬요. 그래서 카드(`useMerges`)와 결과 메모가 그 워커에게 가요.
- `merge.rs` `by_user(req)`: `maestro_path == worker_path`. 메모 문구를 바꿀 때 써요. `MergeCard.tsx`도 같은 비교(`byUser`)로 문구를 바꿔요.
- 화면: `RightPanel.tsx` `useGitState`, `useBranchChanges`, `GitBar`, `Changes`의 `against`. 비교 기준은 탭과 편집기 상태의 `against`(store.ts `StageTab`·`Editor`)로 `CodeView`까지 가요(`fileAtRev`).
- `agentActions.ts` `requestMerge(w)`, 메뉴 두 곳(`agentMenu.tsx`, `AgentNode.tsx` ⋯).
- 시험: `worktree::tests::the_user_commits_and_pushes_a_worker_and_sees_its_whole_branch`(임시 저장소 + bare 원격).

## 제약과 알려진 문제

- 화면에서 확인하지 않았어요(2026-11-25). 실제 GitHub 원격으로 푸시해 보지 않았어요(시험은 로컬 bare 저장소).
- 커밋은 항상 전부예요. 파일을 골라 커밋하거나 staged/unstaged를 나눠 보지는 않아요.
- 커밋 메시지를 AI가 써 주지는 않아요.
- 받기(pull)·리베이스 버튼은 없어요. 원격이 앞서 있으면 에이전트나 터미널로 받아야 해요.
- 브랜치 전체 목록은 기준 브랜치의 로컬 브랜치와 비교해요(원격 기준이 더 앞서 있어도 반영 안 해요).

## 결정 기록

- 2026-11-27 (사용자: "다 오르카 처럼 해줘. 우리는 기본은 orca 같은 ade여야 하는 거야"): 명령 가드를 없앴어요. 아래 항목들의 "가드가 막아요"는 더는 맞지 않아요: 에이전트의 강제 푸시·원격 브랜치 지우기도 막지 않고 승인 카드를 거쳐요(브리프는 사용자가 부탁할 때만 하라고 해요). 커밋 버튼(`git_commit`)도 그동안 에이전트를 막는 잠금(`commit_lock`) 없이 커밋해요. 버튼은 그대로 강제 푸시를 하지 않아요. → [병합 요청](../orchestration/merge-request.md)
- 2026-11-26 (사용자: "orca와 동일한 흐름으로 가야해"): 아래 2026-11-25 항목의 "에이전트의 푸시는 가드가 계속 막고"를 바꿨어요. 이제 에이전트도 Orca처럼 사용자가 부탁하면 직접 `git push`·`gh pr create`를 하고, 다른 명령처럼 승인 카드를 거쳐요(승인 건너뛰기 모드면 바로 실행). 이 버튼은 그대로 사용자가 직접 푸시하는 길이에요. 강제 푸시는 버튼도 하지 않고, 에이전트의 강제 푸시·원격 브랜치 지우기는 가드가 막아요. → [병합 요청](../orchestration/merge-request.md)
- 2026-11-25 (사용자: "123다 구현해봐", MVP 남은 것 1 = 커밋·푸시 버튼 + diff 범위 + Lead 없이 마무리): 커밋·푸시는 앱이 해요. 에이전트의 푸시는 가드가 계속 막고, 사용자의 버튼만 통과해요(앱의 git은 가드를 거치지 않아요). Lead 없이 마무리는 새 길을 만들지 않고 기존 병합 요청을 그 워커 이름으로 만들어 썼어요. 승인 화면, 변경 보기, PR 모드, 재시작 뒤 복구가 그대로 따라와요. 비교 범위는 셋(브랜치/staged/unstaged) 대신 둘(작업 중/브랜치 전체)로 했어요. 앱이 전부 커밋하니 staged 구분은 쓸 일이 거의 없어요.
