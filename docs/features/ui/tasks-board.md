---
title: 작업 (GitHub 이슈·PR 보드, 시작하면 에이전트)
area: ui
status: done
files: [src/TasksBoard.tsx, src/tasksModel.ts, scripts/tasks-check.ts, src-tauri/src/tasks.rs, src-tauri/src/main.rs, src/ipc.ts, src/store.ts, src/Sidebar.tsx, src/StageTabs.tsx, src/Workspace.tsx, src/QuickSwitch.tsx, src/icons.tsx, src/styles.css]
related: [features/ui/system-tab.md, features/ui/side-panels.md, features/orchestration/pr-mode.md, features/worktrees/create-worktree.md, features/ui/quick-switch.md]
updated: 2026-12-08
---

# 작업

## 요약

프로젝트들의 GitHub 이슈와 PR을 한 목록으로 보여 주는 보드예요. 줄의 `시작`을 누르면 워크트리와 에이전트가 하나 생기고, 그 이슈나 PR(제목, 주소, 본문)이 에이전트의 첫 메시지로 바로 가요. GitHub은 사용자의 `gh`로 읽기만 하고, 앱은 GitHub에 아무것도 쓰지 않아요(새 이슈는 브라우저에서 열려요).

## 동작

- **여는 법**: 사이드바 맨 위 `작업`(문서·런북 위), 레일의 같은 아이콘, Ctrl+K의 "작업". 문서·런북처럼 시스템 묶음으로 열리고, 첫 탭 이름이 "작업"(`ListTodo`)이에요. → [시스템](system-tab.md)
- **머리 막대** (좁으면 줄을 바꿔요)
  - `이슈 | PR`
  - `열림 | 닫힘 | 전체`
  - `내 담당`: 나에게 배정된 것만(`--assignee @me`)
  - 검색 상자: GitHub 검색 문법(`label:bug`, `author:me` 같은 것)을 그대로 넘겨요. Enter로 적용, Esc로 비워요.
  - 프로젝트 고르기: `모든 프로젝트` 또는 하나
  - `+ 새 이슈`: 고른 프로젝트 저장소의 새 이슈 페이지를 브라우저로 열어요. `모든 프로젝트`일 때는 꺼져 있어요.
  - ↻ 다시 읽기
  - 고른 값들은 저장돼요(localStorage `maestro.tasks`).
- **줄** (최근에 바뀐 것부터, 프로젝트마다 최대 100개)
  - 줄마다 두 줄이에요. 위는 제목(14px, 가장 눈에 띄게)과 그 뒤의 라벨(옅은 칩에 보통 글자, 라벨 색은 앞의 작은 점으로만), 아래는 흐린 한 줄 `#78 · maestro · ann 작성 · 담당 bo · 41분 전 바뀜`(담당자가 없으면 빠지고, 열린 것이 아니면 끝에 초안·닫힘·병합됨). 각 부분이 무엇인지 글에 들어 있어서 열 머리가 없어요.
  - 왼쪽 아이콘: 열림 초록, 초안·닫힘 흐림, 병합됨 강조색.
  - 좁아지면 라벨이 먼저 잘리고, 그다음 제목이 …으로 줄어요. 겹치는 것은 없어요.
  - 마우스를 올리면 `브라우저에서 열기`가 보여요. `시작`은 늘 보이고, 열린 것만 눌러져요.
  - 두 프로젝트가 같은 저장소를 가리키면 그 이슈는 한 번만 나와요.
- **읽지 못한 프로젝트**: 하나를 골랐으면 이유를 빨간 글로 보여요(원격이 없음, gh 없음, 로그인 필요 등). `모든 프로젝트`이면 "읽지 못한 프로젝트 N개"만 흐리게 쓰고, 이름과 이유는 마우스를 올리면 보여요(GitHub에 없는 프로젝트가 흔해서예요).
- **시작**
  - 이슈: 프로젝트 기본 브랜치에서 새 브랜치 `issue-N`(있으면 `issue-N-2`, `-3`…)으로 워크트리를 만들어요.
  - PR: 그 PR의 브랜치를 원격에서 받아 와서, 그 브랜치로 워크트리를 만들어요. 그 브랜치에 이미 에이전트가 있으면 새로 만들지 않고 그 에이전트를 열고, 메시지는 입력창에 넣어 둬요(보내지 않아요). 포크에서 온 PR은 아직 시작할 수 없어요.
  - 에이전트는 설정의 기본값(기본 에이전트, 권한, 모델)이에요. 이름은 "#N 제목", 설명은 이슈 주소예요.
  - 만들어지면 그 에이전트 채팅 탭이 열리고, 첫 메시지가 가요. 첫 줄 "GitHub 이슈 owner/repo#N: 제목", 주소, 본문, 마지막에 "이 이슈를 해결해 주세요."(PR은 "이 PR의 브랜치에서 작업해 주세요.")예요. 보내지 못하면 메시지는 입력창에 남아요.
  - 만드는 동안 그 줄의 버튼은 "만드는 중…"이고, 다른 줄의 `시작`도 잠깐 꺼져요.

## 구현

- 백엔드 `tasks.rs`
  - `task_list(root, query)`: `gh issue list` / `gh pr list -R <slug> --state … --limit 100 --json …`(`--assignee @me`, `--search`는 있을 때만). 답을 `TaskRow`로 읽어요(`parse_rows`).
  - `task_detail(root, kind, number)`: `gh issue view` / `gh pr view --json …`로 본문까지 읽어요. 포크가 아닌 PR이면 `git fetch --no-tags <remote> +refs/heads/B:refs/remotes/<remote>/B`로 브랜치를 받아 와요. 그래서 `git worktree add <path> B`가 원격 추적 브랜치에서 로컬 브랜치를 만들어요.
  - 저장소는 PR 모드의 확인(`github::check`)을 gh 로그인까지만 해서 찾아요(`full: false`). 읽기에는 푸시 권한도, 원격의 기준 브랜치도 필요 없어서예요. 찾은 저장소는 5분 동안 기억해요.
  - 모든 gh 호출은 `Tools::gh_read`(일시적 실패는 다시 시도)예요. 실패는 `github::classify`로 나눠 한국어로 알려요.
- 프론트엔드
  - `TasksBoard.tsx`: 머리 막대와 줄. `모든 프로젝트`면 프로젝트마다 `task_list`를 동시에 부르고 `boardRows`로 합쳐요. 늦게 온 이전 요청의 답은 버려요(`run` 카운터).
  - `startTask`: `task_detail` → (PR이면 같은 브랜치의 에이전트 찾기) → `create_agent`(이슈는 새 브랜치, PR은 `existingBranch`) → `select` → `send_message`(기다리지 않아요).
  - `tasksModel.ts`: `boardRows`(합치기·중복 빼기·정렬), `subParts`(둘째 줄), `issueBranch`, `taskName`, `taskPrompt`, `ago`, `stateWord`, `newIssueUrl`. 테스트는 `scripts/tasks-check.ts`.
  - `SystemView`에 `"tasks"`가 더해졌어요. `GroupView`는 `systemView === "tasks"`이면 `TasksBoard`를, 아니면 `SystemDashboard`를 그려요.

## 제약과 알려진 문제

- GitHub Projects(프로젝트 보드)는 아직 없어요. `gh project`는 `project` 권한의 로그인이 따로 필요해요.
- 포크에서 온 PR은 시작할 수 없어요(브랜치가 이 저장소 원격에 없어요).
- 시작은 기본 에이전트로 바로 만들어요. 에이전트·브랜치를 고르는 창은 없어요.
- 목록은 프로젝트마다 최근 100개까지예요. 더 오래된 것은 검색으로 찾아요.
- 화면에서 직접 확인한 것은 아니에요(타입 검사와 테스트까지).

## 결정 기록

- 2026-12-09 (사용자, 작업 화면을 보고: "작업에서 테그의 가독성이 좀 많이 떨어진달까?"): 라벨을 라벨 색의 글자·테두리로 그렸더니 GitHub의 옅은 색(`enhancement`의 하늘색, 거의 흰 `agents`)은 밝은 테마에서 글자가 흐리거나 테두리가 사라졌어요. 이제 글자는 늘 읽히는 보통 색이고 옅은 칩 위에 있어요. 라벨 색은 앞의 작은 점으로만 보여요(옅은 색도 보이게 가는 테두리를 둘러요).
- 2026-12-08 (사용자, 첫 화면을 보고: "가로 줄이면 먹는다.. 그리고 ux가 제목이 메인이어야 할 거 아니야.. 무슨 열인지 설명도 없고.."): 열 9개짜리 표를 두 줄 짜리 줄로 바꿨어요. 라벨이 줄어들지 않아 제목이 0 너비가 되고 라벨이 옆 열로 넘쳤어요. 이제 제목이 첫 줄의 주인공이고, 번호·저장소·작성자·담당·시간은 "ann 작성", "담당 bo", "41분 전 바뀜"처럼 무엇인지 말하는 글로 둘째 줄에 모았어요. 열 머리를 두는 대신 글이 스스로 설명해요.
- 2026-12-08 (사용자: "이슈에 작업 기능도 올리자. 오르카 보니까 이 작업기능 좋네", 이슈 #78 → "방금 올린 이슈 바로 작업해보자"): 이슈·PR 목록을 새 화면으로 만들지 않고 문서·런북 옆의 시스템 보드로 넣었어요. 여는 법·탭·분할이 이미 있어서예요. 시작은 한 번 누르면 끝나게 했어요(이슈의 "Done when": 한 번 클릭으로 이슈가 자기 워크트리의 에이전트가 되고 첫 메시지에 제목과 본문). 그래서 새 에이전트 창처럼 할 일을 입력창에 넣어 두지 않고 바로 보내요. 저장소 확인은 PR 모드의 것을 가볍게(로그인까지) 써요. PR 모드의 전체 확인은 푸시 권한이 없는 저장소를 막는데, 읽기만 하는 보드에는 맞지 않아서예요.
