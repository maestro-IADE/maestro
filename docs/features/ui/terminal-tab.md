---
title: 터미널 탭 (프로젝트·에이전트 폴더에서 셸 열기)
area: ui
status: in-progress
files: [src/TermView.tsx, src/setupTabs.ts, src/store.ts, src/tabModel.ts, src/StageTabs.tsx, src/Workspace.tsx, src/Sidebar.tsx, src/agentMenu.tsx, src/nodes/AgentNode.tsx, src/nodes/XTerm.tsx, src/ipc.ts, src/styles.css, src-tauri/src/term.rs, src-tauri/src/main.rs]
related: [features/worktrees/worktree-setup.md, features/ui/stage-tabs.md, features/ui/side-panels.md, features/ui/split-and-windows.md, features/agents/cli-view.md, features/ui/menus-and-dialogs.md]
updated: 2026-12-04
---

# 터미널 탭

## 요약

에이전트에게 시키지 않고 직접 명령을 칠 때 쓰는 탭이에요. 사이드바 프로젝트 줄 오른쪽 끝의 터미널 버튼을 누르면 그 프로젝트 폴더에서 셸이 열리고, 에이전트 메뉴의 "터미널 열기"는 그 에이전트의 작업 폴더에서 열어요. 터미널은 그 프로젝트의 탭 묶음에 탭 하나로 붙어요(파일 탭처럼 화면 위에 덮여요). 연 폴더가 목록에 있는 워크트리면 그 워크트리의 안쪽 탭이에요.

## 동작

- **여는 곳**
  - 사이드바 프로젝트 머리: 마우스를 올리면 오른쪽 끝에 `SquareTerminal` 버튼(터미널 열기)이 `+`(새 에이전트), `⋯` 앞에 보여요. 프로젝트 메뉴(⋯, 우클릭)에도 "터미널 열기"가 있어요.
  - 에이전트 메뉴(사이드바 행 ⋯·우클릭, 워커 카드, 지도 카드)와 에이전트 헤더 ⋯: "터미널 열기". 그 에이전트의 작업 폴더(워크트리, Lead는 프로젝트 폴더)에서 열려요.
  - 누를 때마다 새 터미널이에요. 이름은 폴더(에이전트면 에이전트 이름)이고, 같은 이름이 있으면 "Lead 2", "Lead 3"처럼 번호가 붙어요.
- **셸:** Windows는 PowerShell 7(`pwsh`)이 있으면 그것, 없으면 Windows PowerShell, 그것도 없으면 `%COMSPEC%`(cmd). macOS·Linux는 로그인 셸(`$SHELL -l`). 에이전트용 환경(`MAESTRO_URL`, `MAESTRO_TOKEN` 등)은 주지 않아요.
- **어느 줄에 있나:** 터미널을 연 폴더(나 그 위 폴더)가 목록에 있는 워크트리면 그 워크트리 탭의 안쪽 줄에 있어요(워크트리 안에 워크트리가 있으면 가장 깊은 쪽). Lead가 있는 프로젝트의 프로젝트 폴더 터미널은 Lead 워크트리의 안쪽 탭이에요. Lead가 없는 프로젝트 폴더의 터미널은 예전처럼 위 줄에 따로 있어요. 워크트리의 안쪽 줄 끝 "+" → "터미널"로도 그 폴더에서 열어요. 터미널을 열면 그 아래 깔리는 에이전트도 그 워크트리의 것으로 바뀌어요. → [가운데 화면 탭](stage-tabs.md) "두 줄"
- **탭:** 아이콘 `SquareTerminal`, 이름, 툴팁에 "터미널"과 폴더. 다른 탭처럼 끌어서 옮기거나 분할·새 창으로 보낼 수 있어요. 탭을 바꿔도 셸과 화면은 그대로예요(숨겨 두기만 해요).
- **끝날 때**
  - 셸에서 `exit`처럼 스스로 끝나면(종료 코드 0) 탭이 닫혀요.
  - 오류로 끝나면 위에 "셸이 끝났어요 · 종료 코드 N"과 [다시 시작] [닫기]가 보여요.
  - 탭을 닫거나, 그 터미널이 든 워크트리 탭을 닫거나(그 폴더의 탭이 모두 닫혀요), 그 탭이 있던 새 창을 ×로 닫거나, 프로젝트를 목록에서 빼면 셸도 끝나요. 프로젝트 탭을 닫아 탭이 기억된 동안에는 셸이 계속 돌아요. 같은 프로젝트를 두 묶음에서 열었다가 둘 다 닫아도, 기억된 탭은 합쳐져서 어느 셸도 끝나지 않아요.
  - 에이전트를 폐기해서 그 폴더가 지워질 때는 그 폴더(와 그 아래)에서 연 터미널도 끝나고 탭이 닫혀요(Windows는 열린 셸이 폴더를 잡고 있어 지울 수 없어서예요). 폴더가 남는 경우(Lead 없애기: 프로젝트 폴더, 앱 밖에서 만든 워크트리)는 터미널도 그대로예요.
- **앱을 다시 켜면** 터미널 탭도 돌아오고, 그 탭이 처음 그려질 때 같은 폴더에서 셸을 새로 띄워요. 전에 보이던 출력은 없어요.
- **준비 탭**: 새 워크트리의 준비 명령(설정의 준비 명령이나 저장소 `orca.yaml`의 `scripts.setup`)은 "준비 · <에이전트 이름>" 터미널 탭에서 돌아요. → [워크트리 준비](../worktrees/worktree-setup.md)
  - Maestro가 워크트리를 만들 때 스스로 붙여요. 보던 화면을 바꾸지 않고 키보드도 가져가지 않아요. 그 프로젝트가 화면에 없으면 프로젝트가 기억한 탭에 들어가요.
  - 셸이 아니라 준비 명령이 돌아요. 끝나도 탭은 남고, 위에 "준비가 끝났어요" 또는 "준비가 실패했어요 · 종료 코드 N"과 [닫기]가 보여요. [다시 시작]은 없어요.
  - 돌고 있을 때 닫으면 준비 명령이 멈춰요. 앱을 다시 켜면 준비 탭은 닫혀요.
- 화면에 보이지 않는 터미널(다른 탭 뒤, 뒤에서 붙는 준비 탭)은 시작할 때 키보드 포커스를 가져가지 않아요.
- 복사·붙여넣기는 Ctrl+C(골라 둔 글이 있을 때)와 Ctrl+V예요. 우클릭의 시스템 메뉴도 그대로예요. Shift+Enter 줄바꿈, 이미지 붙여넣기, 파일 끌어놓기, Ctrl+F 찾기, Ctrl+클릭 링크는 에이전트 터미널과 같아요. → [CLI 뷰](../agents/cli-view.md)

## 구현

- `src-tauri/src/term.rs`: `key(id)` = `term:<id 소문자>`, `check_id`(영숫자·`-`, 32자까지), `shell_argv()`, `under(terms, folder)`(폴더와 그 아래에서 도는 터미널).
- `main.rs`
  - `AppState.terms`: 키 → 폴더.
  - `term_start(id, cwd)`: 그 키의 시작 잠금(`start_lock`)을 잡고, 이미 살아 있으면 그 키, 아니면 `Agent::run(app, key, shell_argv(), cwd, &[])`로 PTY를 띄워 agents 맵에 넣어요(설정의 설치 터미널 `setup:<id>`와 같은 길). `pty_*` 명령과 `XTerm`이 그대로 써요.
  - `term_stop(id)`: 맵에서 빼고 끝내요(비동기, 맵 잠금을 놓은 뒤 프로세스 트리를 끝내요).
  - 셸에는 에이전트의 Maestro 환경을 주지 않아요: `pty.rs`가 `term:` 키면 `MAESTRO_URL`·`MAESTRO_TOKEN`·`MAESTRO_WORKTREE`를 지우고, 앱이 그것을 물려받았으면(에이전트가 띄운 개발 빌드) PATH에서 `~/.maestro/bin`도 빼요(`term::path_without_cli`).
  - `agents_on`은 `term:`을 빼요(자리 비움·메모리 계산 대상이 아니에요).
  - `discard_worktree`는 폴더를 지울 때만(`owns_folder`) `stop_terms_under`로 그 폴더의 터미널을 먼저 끝내요.
  - 앱 종료(`RunEvent::Exit`)는 agents 맵 전체를 끝내므로 터미널도 같이 끝나요.
- `store.ts`
  - 탭 종류 `TermTab = { kind: "term"; id; cwd; name }`, 묶음의 `term`(화면 위에 보이는 터미널 id, 파일의 `editor`처럼). `showing`·`withoutTabs`·`activeTab`·`groupView`·`sameTab`(tabModel.ts)과 `openTab`·`routeTo`(기억)·`moveGroupWS`가 이 종류를 알아요. 터미널의 워크트리는 `folderOfTab`이 `cwd`로 정해요(목록의 폴더이거나 그 아래, 가장 깊은 것). 다른 탭(에이전트·파일)을 열면 `term`이 비워져요.
  - `openTerminal(cwd)`: 이름을 정하고 새 id(`newGroupId`)로 `openTerminalTab`. 묶음은 `rootOf(cwd)`의 프로젝트예요.
  - `stopGoneTerms`(`render` 안, 메인 창만): 워크스페이스(묶음과 기억된 탭)에서 사라진 터미널 id마다 `term_stop`. 창 사이로 옮기는 것은 한 번의 변경이라 사라진 것으로 보지 않아요.
  - `remove`(에이전트 폐기)는 지워진 폴더와 그 아래의 터미널 탭을 빼요(프로젝트 폴더면 그대로). `withoutGoneAgents`(다시 켤 때)는 사라진 에이전트 폴더의 터미널 탭을 빼요.
  - 프로젝트의 탭 기억(`routeTo`, `closeProject`)은 이미 기억한 탭에 더해요(`parkInto`). 덮어쓰면 그 안의 터미널이 워크스페이스에서 사라져 셸이 끝났어요.
  - `XTerm`은 효과가 정리된 뒤에는 시작을 부르지 않아요(개발 빌드의 두 번 도는 효과가 셸을 둘 띄우던 것).
- `TermView.tsx`: `.term-view`(파일 보기처럼 화면 위, 숨김은 그리지 않음) 안에 `XTerm path="term:<id>" start={termStart}`. `pty://exit`로 끝을 알아요. 준비 탭(`TermTab.setup`)은 `start`가 `prepTerm(id)`이고(이미 끝났으면 끝난 모양, 없으면 탭을 닫고 시작하지 않음), 종료 코드 0에도 닫지 않아요.
- `setupTabs.ts` `useSetupTabs`(App, 메인 창): `prep://setup`을 받아 `store.addSetupTab`. 준비 탭의 `cwd`는 새 워크트리의 폴더라 그 워크트리의 안쪽 탭이고, 준비 탭이 있는 동안 그 워크트리는 안쪽 줄이 보여요. 준비 터미널 자체는 main.rs `start_setup`이 `term:<id>` 키로 띄워 `AppState.terms`에 넣어서, 닫기·폐기·앱 종료가 셸과 같아요.
- `XTerm.tsx`: 시작한 뒤 `host.offsetParent`가 있을 때만(화면에 보일 때만) `term.focus()`.
- 탭 줄(`StageTabs.tsx`)과 묶음(`Workspace.tsx` `GroupView`)이 터미널 탭을 그려요.
- 시험: `term::tests`(키, id, 폴더 아래 찾기).

## 제약과 알려진 문제

- 화면에서 확인하지 않았어요(2026-11-25).
- 셸을 고르는 설정은 없어요.
- 다시 켜면 출력 기록은 사라져요(새 셸이에요).
- 같은 터미널 탭을 복사해서(Ctrl 끌기) 두 곳에 두면 같은 셸을 두 화면이 같이 보여요.
- 백엔드가 ConPTY의 커서 위치 질문(`ESC[6n`)에 늘 1;1로 답해요. Windows의 PowerShell은 괜찮지만, 그 답을 쓰는 다른 셸(fish 등)은 프롬프트 위치가 어긋날 수 있어요.
- 프로젝트 하위 폴더에서 바로 여는 메뉴는 없어요(파일 트리에서 열기 등). 셸에서 `cd`로 옮겨요.

## 결정 기록

- 2026-12-04: 터미널 탭이 그 폴더의 워크트리 탭 안쪽 줄로 들어갔어요(저장은 그대로, `cwd`로 계산). 워크트리 탭을 닫으면 그 폴더의 셸도 끝나요. → [가운데 화면 탭](stage-tabs.md) 결정 기록

- 2026-12-01 (사용자: "셋업 맞추기"): 새 워크트리의 준비 명령을 Orca의 Setup 터미널처럼 보이는 탭에서 돌려요. 새 화면을 만들지 않고 터미널 탭에 `setup` 표시만 더했어요. 뒤에서 붙는 탭이 입력을 뺏지 않게, 화면에 없는 터미널은 포커스를 가져가지 않게 바꿨어요(일반 터미널 탭과 에이전트 터미널도 같아요).

- 2026-12-01 (사용자: Orca와 Maestro 비교 뒤 먼저 맞출 것으로 "터미널 입력부터"): 터미널 탭도 에이전트 터미널과 같은 키와 붙여넣기를 써요(`XTerm` 하나). Ctrl+Enter만 에이전트 터미널에서 CSI-u예요. 셸에서는 그 형식을 모를 수 있어서예요.

- 2026-11-25 (같은 날, 검토 반영): 같은 터미널의 동시 시작이 셸 둘을 띄우고 밀려난 셸의 종료가 살아 있는 탭을 닫던 것(시작 잠금), Lead를 없애면 프로젝트 터미널이 같이 끝나던 것(폴더가 지워질 때만), 같은 프로젝트를 두 묶음에서 닫으면 먼저 기억한 터미널이 끝나던 것(기억 합치기), 터미널을 보던 채 분할하면 이름·폴더 없는 탭이 생기던 것(탭 줄이 실제 탭을 써요), 다른 프로젝트로 바꿔도 터미널 표시가 남던 것, 에이전트가 띄운 개발 빌드의 셸이 그 에이전트 토큰을 물려받던 것을 고쳤어요.

- 2026-11-25 (사용자: "좌측 사이드에 프로젝트 이름 오른쪽 끝에 해당 위치에서 cli 실행하는 거 만들어야 겠다. 탭으로 여는 거고 프로젝트 탭에 종속되게. … 우클릭 옵션도 제공하자"): 새 PTY 길을 만들지 않고 설치 터미널처럼 agents 맵의 `term:<id>` 키로 띄웠어요. `pty_*` 명령, 스크롤백, `XTerm`, 종료 처리, 앱 종료 때 끄기가 모두 그대로 따라와요. 탭은 파일처럼 화면 위에 덮어서(묶음의 `term`), 아래의 에이전트나 캔버스가 그대로 살아 있어요. 셸 끄기는 각 닫기 동작마다 넣지 않고 "워크스페이스에서 사라졌는가"로 한 곳(`stopGoneTerms`)에서 해요. 창을 ×로 닫거나 프로젝트를 빼는 것까지 같은 규칙으로 처리돼요.
