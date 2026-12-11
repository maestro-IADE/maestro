---
title: maestro CLI (에이전트가 Maestro를 조작하는 명령)
area: orchestration
status: done
files:
  - src-tauri/src/bin/maestro-cli.rs
  - src-tauri/src/control.rs
  - src-tauri/src/canvas.rs
  - src-tauri/src/approval.rs
  - src-tauri/src/agent.rs
  - src-tauri/src/main.rs
  - src-tauri/Cargo.toml
  - src-tauri/tauri.conf.json
  - src/App.tsx
  - src-tauri/src/events.rs
  - src-tauri/src/runtime.rs
  - src-tauri/src/catalog.rs
related:
  - features/orchestration/merge-request.md
  - features/agents/auto-toggle.md
  - features/agents/answer-format.md
  - features/agents/info-level.md
  - architecture/local-server.md
  - architecture/agent-runtime.md
  - features/orchestration/maestro-agent.md
  - features/orchestration/worker-hierarchy.md
  - features/orchestration/library-and-personas.md
  - features/worktrees/branch-selection.md
  - reference/storage-layout.md
  - architecture/runtime-events.md
  - features/canvas/canvas-reading.md
  - features/orchestration/same-folder-workers.md
  - features/worktrees/worktree-agents.md
updated: 2026-12-11
---

# maestro CLI (에이전트가 Maestro를 조작하는 명령)

## 요약

`maestro`는 Maestro 안에서 실행 중인 에이전트가 쓰는 명령줄 도구예요. 워크트리 목록 보기·만들기, 다른 에이전트에게 지시 보내기, 답변 읽기, 자기 에이전트의 턴 멈추기(`stop`), 참조 문서 연결을 할 수 있어요. 프로젝트 폴더 에이전트는 `merge-request`로 에이전트 브랜치의 병합을 사용자에게 요청해요. CLI는 `maestro <단어…> --플래그 값` 을 `POST /api/<단어/단어>`로 바꿔 Maestro 로컬 서버에 보내고, 서버는 `control::handle`에서 처리해요. 삭제·폐기 명령은 일부러 없어요(`stop`은 중단 버튼처럼 턴만 멈춰요).

## 동작

`maestro --help`(또는 인자 없음, `-h`, `help`)는 아래 목록을 출력해요(`control::ROUTES`).

| 명령 | 플래그 | 하는 일 |
|---|---|---|
| `maestro whoami` | 없음 | 프로젝트 경로, 내 워크트리, 상위(`parent`), 내 에이전트들, 같은 폴더의 다른 에이전트(`same_folder`: 그 폴더의 첫 에이전트, 사용자가 더한 에이전트, `--here` 에이전트 가운데 나와 닫힌 에이전트를 뺀 카드들, 혼자면 빈 배열), 나에게 연결된 참조 문서(`references`: path, title) |
| `maestro worktree list` | 없음 | 프로젝트의 모든 에이전트 카드. 각 항목에 `role`(`"maestro"` 또는 `""`)과 `parent` 이름. `folder`가 같으면 한 워크트리의 에이전트들이에요. 그 폴더의 첫 에이전트가 아니면 카드에 `here: true`와 `folder`, 사용자가 더한 에이전트면 `peer: true`도 있어요 |
| `maestro worktree create` | `--name`(필수) `--prompt` `--agent claude-code\|antigravity\|codex\|opencode\|pi\|copilot\|grok\|kimi\|mistral-vibe\|droid\|hermes` `--model` `--description` `--branch` `--base` `--checkout` `--here true` `--keep-open true` | 새 워크트리와 에이전트를 만들고 나의 에이전트로 연결. `--here true`면 워크트리 없이 내 폴더에 띄우는 같은 폴더 에이전트예요: 브랜치·준비·병합이 없고 보고하면 닫혀요(`--keep-open true`면 켜 둠) → [같은 폴더 에이전트](same-folder-workers.md). `--here`의 이름이 그 폴더에 사용자가 더한 에이전트의 이름과 겹치면 "이 폴더에 사용자가 더한 '<이름>' 에이전트가 있어요. 다른 --name 을 쓰세요"로 거절해요. 새 에이전트 창과 같은 `create_worktree`라 프로젝트의 워크트리 준비(로컬 파일 복사, 준비 명령)도 해요 → [워크트리 준비](../worktrees/worktree-setup.md). `--prompt`가 있으면 첫 지시로 보냄: 에이전트가 시작하기 전에 에이전트의 `.notes.json`에 보관하고, 터미널 방식의 Claude는 그것을 명령줄의 첫 메시지로 받아요(Claude가 자기 시작 창을 다 지난 뒤 보내요). 채팅 런타임이나 Antigravity는 입력창이 뜬 뒤 보내요. 결과는 카드에 `prompt: {delivered, error?, kept?}`가 붙어요. 지시를 못 보내도(신뢰 확인 필요, 로그인 필요, 시작 실패 등) 에이전트는 이미 있으니 성공(종료 코드 0)이고 `warning`이 붙어요. 그 지시는 새 에이전트의 `.notes.json`에 보관했다가 에이전트의 입력창이 뜨면 보내요: 늦게 끝난 시작이나 CLI 보기에서 마친 로그인·시작 창 답 뒤(에이전트가 켜져 있는 동안 지켜봐요. 터미널 방식은 신뢰 확인 뒤에도 입력창이 뜰 때까지 지켜봐요), 신뢰 확인 뒤, 다시 시작할 때. 그 전에 `maestro send`로 다른 지시를 보내면 보관한 지시가 먼저 가요 |
| `maestro fork` | `--to` `--branch` | 그 에이전트(없으면 나)의 대화를 복사해 새 워크트리에서 이어 가는 에이전트를 만들고 나의 에이전트로 연결. 메뉴의 "대화 포크"와 같은 `fork_worktree`예요. `--branch`가 없으면 `<그 브랜치>-fork-N`. 나와 내 워커만(프로젝트 폴더 에이전트는 이 프로젝트의 누구든). 대화는 그 에이전트가 직접 복사해요: Claude Code, Codex, pi는 늘, 그 밖의 에이전트는 `session/fork`를 지원할 때만(아니면 "<에이전트>은(는) 대화 포크를 지원하지 않아요"). 그리기 도우미 토큰으로는 못 써요. 답은 새 에이전트 카드 `{agent, branch, name, path, status}` → [대화 포크](../agents/fork.md) |
| `maestro branch list` | 없음 | `base`(프로젝트 기준 브랜치)와 `branches`(name, remote, inUse) |
| `maestro library list` | 없음 | Maestro 문서: 페르소나 폴더와 분류 폴더(`~/.maestro/library/<분류>`)의 마크다운 목록 |
| `maestro ref list` | `--to` | 그 에이전트(기본은 나)의 참조 문서. 각 항목에 `persona` 여부 |
| `maestro ref add` | `--path`(필수) `--to` | 마크다운 참조 연결. 그 에이전트 캔버스에 마크다운 블록이 생김 |
| `maestro ref remove` | `--path`(필수) `--to` | 참조 해제 |
| `maestro send` | `--to`(필수) `--text`(필수) | 다른 에이전트에게 지시 보내기. 꺼져 있으면 시작(재개)함. 같은 워크트리의 다른 에이전트에게도 이것으로 말해요(사용자가 더한 에이전트는 완료 메모를 보내지 않으니 답은 `maestro read`로 읽어요). 내가 `stop`으로 멈춘 에이전트면 멈춤 메모를 지시 앞에 붙여 한 메시지로 보내요 |
| `maestro answer-format` | `--set 파일이름\|기본`(필수) `--to` | 그 에이전트(기본은 나)의 답변 형식을 골라요. 파일은 문서의 답변 형식 폴더에서 이름(`.md`는 빼도 됨)이나 제목으로, `기본`이면 형식 없음. 나와 내 에이전트만, 프로젝트 폴더 에이전트는 프로젝트의 누구든 바꿔요. 답 `{agent, answerFormat:{formats, current}, restart, note?}`: 켜져 있으면 `restart: true`, 다시 시작해야 적용돼요. 그리기 도우미 토큰은 못 써요. → [답변 형식](../agents/answer-format.md) |
| `maestro answer-format list` | `--to` | 답변 형식 폴더의 파일 `formats:[{name, title, path}]`과 그 에이전트(기본은 나)가 지금 고른 것 `current`(없으면 null) |
| `maestro read` | `--to` | 그 에이전트(기본은 나)의 상태와 마지막 답변(`lastAnswer`) |
| `maestro stop` | `--to <에이전트>`(필수) | 내 에이전트의 지금 턴을 멈춰요. 화면의 중단 버튼(`stop_agent`)과 같은 `Agent::interrupt`라서 에이전트는 켜진 채 남고 워크트리도 그대로예요. 내 에이전트(`whoami`의 `workers`, 나에게 바로 연결된 것)만 돼요: 나 자신, 상위, 형제, 에이전트의 에이전트는 `"'…'은(는) 내 에이전트가 아니에요 …"` 같은 오류예요. 일하는 중(`RUNNING`)이 아니면(쉼, 꺼짐) 오류 없이 `stopped: false`와 `note: "이미 쉬고 있었어요. 멈출 턴이 없어요"`로 답해요(꺼진 에이전트를 켜지 않아요). 멈췄으면 턴이 끝나기를 5초까지 기다린 뒤 `{ worker, stopped: true, before, now, note }`로 답해요. `before`·`now`는 `running`·`idle`·`off`이고 `worker.status`는 지금 상태예요. 그 안에 턴이 안 끝나면 `now: "running"`과 확인하라는 `note`예요. 멈춘 에이전트에게 줄 `[maestro] 상위 에이전트 '…'이(가) 하던 턴을 중단했어요 …` 메모를 보관했다가 내 다음 지시(`maestro send`) 앞에 붙여 한 메시지로 보내요. 보관하지 못하면 `warning`이 붙어요. 지우거나 폐기하는 명령이 아니에요 |
| `maestro selection` | 없음 | 사용자가 내 캔버스에서 지금 선택한 블록들(`selected`): 에이전트(name, branch, path), 문서(title, path), 프롬프트 블록(name), 구조 블록(kind `block`: title, body, area, to), 영역(kind `area`: title, holds, to), 선(kind `line`: from, to, relation, label, body — "from —관계: 라벨→ to" 명제), 질문 블록(kind `question`: title, body, choices, multi, answer `{picked, text}`, 사용자가 직접 놓은 것은 `by: "user"`). 나 자신의 블록은 빠져요. → [구조 그리기](../canvas/structure-drawing.md) |
| `maestro guide coordinate` | 없음 | 에이전트를 만들어 일을 나누기 전에 한 번 읽는 안내를 `{ guide }`로 줘요: 에이전트에게 지시·중단·읽기, 보고 읽기, 병합 요청, PR 모드면 그 흐름, 기준 브랜치, 런북 목록. 프로젝트 폴더 에이전트가 브리프에서 처음부터 받는 글과 같아요(`agent::coordination`). `maestro guide`만 써도 같아요 |
| `maestro merge-request` | `<에이전트>` 또는 `--to <에이전트>`, `--verified "확인한 내용과 결과"` | 내가 만든 에이전트에, 프로젝트 폴더 에이전트는 어느 에이전트에든. 에이전트 브랜치를 기준 브랜치에 합쳐 달라고 사용자에게 요청해요. 바로 `{ requested, replaced?, worker, branch, base, commits, files, mode, note, pr? }`로 답해요. 사용자가 카드에서 승인하면, 로컬 모드(`mode: "local"`)는 앱이 `--no-ff`로 합치고 결과가 `[maestro] 병합 …` 메모로 와요. PR 모드(`mode: "pr"`, `note: "… 승인되면 앱이 푸시하고 PR을 만들어요 …"`)는 앱이 브랜치를 푸시하고 PR을 만들고 `[maestro] PR …` 메모가 와요. 그 에이전트에 열린 PR이 있으면 `pr: N`(같은 PR이 갱신돼요). 대상을 만들지 않은 에이전트가 부르면 오류예요. 사용자가 워크트리에 더한 에이전트를 지정하면 그 워크트리를 요청해요(프로젝트 폴더 에이전트 폴더에 더한 에이전트면 프로젝트 폴더라 거절). `--here` 에이전트를 지정하면 지금처럼 거절해요. → [병합 요청](merge-request.md), [PR 모드](pr-mode.md) |
| `maestro run start` | `--command 명령 [--name 이름] [--shell 셸] [--dir 하위폴더] [--group 그룹]` 또는 `--name 예약실행 [--group 그룹]` | 내 폴더에 사용자가 보는 Maestro 터미널을 새로 띄우고 명령을 쳐 넣어요. 유틸 패널에 카드로 떠서 사용자가 출력을 보고 끌 수 있어요. dev 서버·watch처럼 오래 도는 명령용이에요. 답 `{started, cwd}`. 그 터미널의 출력은 못 읽어요. → [유틸 패널](../ui/util-panel.md) "예약 실행" |
| `maestro run list` | 없음 | 이 프로젝트의 예약 실행 `{runs:[{name, command}]}` |
| `maestro task open` · `sub` · `done` · `start` · `keep` · `reopen` · `cancel` · `remove` · `move` · `note` · `list` · `share` | `--title`, `--sub`(여러 번), `--later true`, `--ask true`(할 일로 둘지 묻는 제안, 사용자가 등록·아니요), `--issue`, `--id N` 또는 `N.M`, `--line`, `--result`, `--now`, `--done-when`, `--all true`, `--labels` | 지시에 작업 묶음으로 답해요: 메인 작업과 세부 작업을 열고, 세부를 끝냈다고 표시하고(이어진 이슈의 체크박스도), 할 일을 시작하고, 제안을 할 일로 남기고, 다시 열고, 취소하고, 목록에서 없애고(`remove`, 사용자가 시키거나 논의가 접은 것), 다른 에이전트로 넘기고(`move --to 이름|none [--start false]`, 거기서 새 번호), 세부를 고쳐 쓰거나 빼고(`sub --id N.M --line …` / `--remove true`), 설명을 고치고(`open`도 `--now`로 내용을 받아요), 읽고, 이슈로 공유해요. 보드의 버튼과 같은 처리예요. → [작업](../agents/tasks.md) |
| `maestro run add` | `--name`(필수, 40자) `--command`(필수, 한 줄) `--shell`(pwsh · powershell · cmd · gitbash · wsl · zsh · bash · fish, 없으면 기본) `--dir`(워크트리 안 하위 폴더) `--group`(카드를 넣을 그룹. 없으면 만들어요, 내 워크트리에만) | 예약 실행을 저장해요(같은 이름이면 명령을 고쳐요). 프로젝트 설정(`project.json` `runs`)에 남아요. 런북에서 자주 쓰는 명령을 등록할 때 써요 |
| `maestro run remove` | `--name`(필수) | 예약 실행을 지워요. 돌고 있는 터미널은 그대로예요 |
| `maestro web open` | `--url 주소`(필수) | 내 워크트리 웹의 에이전트 탭에서 그 주소를 열고 불러오기가 끝날 때까지(30초까지) 기다려요. 사용자가 같은 탭을 보고 넘겨받을 수 있어요. 답 `{url, title}`, 못 열면 `failed`(refused·dns·timeout·lost·cert·other)와 `note`. 주소에 scheme이 없으면 이 컴퓨터는 http, 다른 곳은 https. → [웹](../ui/web-panel.md) "에이전트가 쓰기" |
| `maestro web read` | 없음 | 에이전트 탭의 페이지를 줄글로: 글, `#` 제목, 누르거나 채울 것은 `[e번호] 종류 "이름"`(값, 체크·선택·꺼짐, 링크 주소, select의 보기). 답 `{url, title, page, elements}`, 24000자를 넘으면 앞부분만과 `note`. 번호는 다음 read 전까지 유효해요 |
| `maestro web click` | `--ref e번호`(필수) | 그 요소를 보이게 스크롤하고 그 자리를 마우스로 눌러요(진짜 마우스 이벤트). 답 `{url, title, note}` |
| `maestro web type` | `[--ref e번호] --text 글 [--clear true] [--enter true]` | 그 요소를 눌러 커서를 두고 글을 넣어요(`--clear`: 있던 글을 고른 뒤 덮어써요, `--enter`: 끝에 Enter). `--ref` 없으면 지금 커서 자리에. select면 그 글(또는 value)의 보기를 골라요(없으면 보기 목록과 함께 오류) |
| `maestro web key` | `--key 키`(필수) | Enter, Tab, Escape, Backspace, Delete, Space, 화살표, Home, End, PageUp, PageDown, 또는 글자 하나를 눌러요 |
| `maestro web shot` | `[--file 경로.png]` | 에이전트 탭 화면을 PNG로 저장해요(없으면 `~/.maestro/shots/web-<시각>.png`, 상대 경로는 내 폴더 기준). 답 `{file}` |
| `maestro web eval` | `--js 식`(필수) | 페이지에서 JavaScript 식을 돌려 값을 받아요(Promise면 기다려요). 답 `{value}`, 예외면 오류 |
| `maestro screen shot` | `[--file 경로.png]` | 데스크톱 화면 전체(모든 모니터)를 PNG로 저장해요. 답 `{file, width, height, note}`. Windows만 → [데스크톱 앱 사용](../agents/computer-use.md) |
| `maestro screen click` | `--x 픽셀 --y 픽셀 [--button left\|right\|double]` | shot 그림의 그 자리를 클릭해요. **매번 승인 카드**(승인 건너뛰기여도). 거부·시간 초과면 아무것도 안 하고 오류 |
| `maestro screen type` | `--text 글 [--enter true]` | 지금 앞에 있는 창에 글을 써요. **매번 승인 카드** |
| `maestro canvas` | `[--brief true]` | 내 캔버스를 읽어요(마지막으로 저장된 것): `areas`(id, title, in, holds, box, 묶음이면 `stack: true`와 위에서 아래 순서의 holds), `blocks`(id, title, body, area, box), `others`(에이전트·에이전트·문서·프롬프트 블록), `arrows`(id, from, to, relation, label, body), `links`(지휘·참조·지시 선), `flows`(저장된 플레이리스트: title, steps, source), `workers`(내 에이전트의 `phase`: running·asking·failed·merge-pending·idle·off, `report`: 마지막 답변의 `## 보고` 블록, 없으면 null), `lint`(겹침, 같은 이름, 이어지지 않은 블록, 빈 영역, 라벨 없는 선). `box`는 절대 좌표 `{x,y,w,h}`. `--brief true`면 본문은 첫 줄만. → [캔버스 읽기와 그림 검사](../canvas/canvas-reading.md), [플레이리스트](../canvas/canvas-flows.md) |
| `maestro draw` | `--file 구조.json` [`--part true`] | 내 캔버스에 구조를 그려요. 형식 `{"layout"?, "areas":[{"title","in"?,"layout"?,"color"?}], "blocks":[{"title","body"?,"area"?,"color"?}], "arrows":[{"from","to","label"?,"as"?,"body"?}], "relations"?:[{"name","pattern"?,"head"?,"color"?,"description"?,"extends"?}]}`. `as`는 선의 관계 이름(없는 이름은 기본 모양으로 선언), `label`은 선 위 짧은 동사구, `body`는 긴 설명. 영역·블록의 `color`는 테두리 색(blue · green · amber · red · violet · teal, 다른 값은 오류)이고 함께 묶이는 것에 같은 색을 줘요. 영역에 `"stack": true`를 주면 묶음이 돼요(든 블록이 준 순서대로 세로 한 줄, `steps`/`states`와 함께는 오류). 영역에 `steps`(단계 수나 이름 목록) 또는 `states`(상태 이름 목록)를 주면 단계·상태가 있는 영역이 되고(둘을 함께 주면 오류, 20개까지), 그 안의 블록·영역·화살표에 `step`(1부터 센 번호, 목록도 됨)이나 `state`(이름)를 주면 그때만 보여요. 그 영역에 없는 번호나 이름은 그리기 전에 오류예요. 이름이 이미 있는 블록은 내용만 고쳐 쓰고, 화살표는 라벨·본문·관계만 바꿔요. 이름 오타(화살표 끝, 속한 영역)와 모르는 `layout` 값은 그리기 전에 오류로 돌려줘요. 좌표 대신 `layout`(`grid` 줄지어 · `flow` 화살표 방향 왼쪽→오른쪽 단계 · `tree` 위→아래 단계)으로 배치해요(맨 위 = 맨 바깥, 영역 = 그 안). 옆으로 길어지면 폭 한도에서 아래로 이어지고(`flow`는 꺾여 되돌아와요), 새 그림은 캔버스의 첫 빈 자리에 놓여요(→ [구조 그리기](../canvas/structure-drawing.md) "배치 규칙"). `--part true`는 프로젝트 일부만 다루는 그림이라 내 이름의 영역 안에 그려요(같은 폴더 도우미는 늘). 답은 `{ drawn, lint }`: `lint`는 `[{level, code, message}]`로 무시된 칸(`meaning` → `description` 같은 제안 포함), 겹친 이름, 자기 자신·두 번 그린 화살표, 빈 영역, 이어지지 않은 블록, 라벨 없는 선, 뜻 없이 자동 선언된 관계를 알려 줘요(그리기는 막지 않아요). → [구조 그리기](../canvas/structure-drawing.md), [캔버스 읽기와 그림 검사](../canvas/canvas-reading.md) |
| `maestro step` | `--area 영역 [--to 번호\|next\|prev]` | 내 캔버스에서 단계가 있는 영역을 다른 단계로 넘겨요. `--to`가 없으면 `next`. 끝에서는 멈춰요. 답 `{ area, mode: "step", current, of, name }`(저장된 캔버스에서 셈한 도착 단계). 없는 영역, 단계가 없는 영역, 상태 영역, 범위 밖 번호는 오류예요. → [영역](../canvas/zones.md) |
| `maestro state` | `--area 영역 --to 상태이름` | 내 캔버스에서 상태가 있는 영역을 그 상태로 바꿔요. 답 `{ area, mode: "state", current, states }`. 그 영역에 없는 상태 이름은 오류예요(있는 이름을 알려 줘요). → [영역](../canvas/zones.md) |
| `maestro ask` | `--title 질문 [--choices "A\|B\|C"] [--multi true] [--other true] [--body 설명] [--in chat] [--suggest true]` | (`--in chat`이면 캔버스가 아니라 채팅에 번호 붙은 선택지로 떠요. 대화의 갈림길과 Maestro 흐름을 권할 때 써요. 답하면 저절로 사라지고, 묶음 `--file`과는 함께 쓰지 못해요. → [채팅 선택지](../agents/chat-choices.md)) (`--suggest true`는 `--in chat`과 함께: Maestro 방식을 권하는 선택지라는 표시라 채팅에 "추천" 카드로 떠요. 캔버스 질문에서는 무시돼요. → [auto](../agents/auto-toggle.md) "추천 카드") 사람에게 묻는 질문 블록을 내 캔버스에 놓아요. 보기가 있으면 객관식(2~8개, `--multi` 여러 개, `--other` 기타 글칸), 없으면 주관식. 답 `{asked, kind, note}`. 사람이 답하면 `[maestro] 질문 … 답했어요` 메모가 와요. 답을 적용한 뒤에는 `maestro erase --question <asked의 id>`로 치워요. → [질문 블록](../canvas/question-block.md) |
| `maestro ask --file` | `--file questions.json` | 질문 여러 개(2~10)를 묶음으로 한 번에 물어요. 형식 `{"title"?, "questions":[{"title","choices"?,"multi"?,"other"?,"body"?}]}`(`choices`는 목록이나 `A\|B` 글, 목록만 줘도 됨). 캔버스에 단계가 있는 영역 하나로 놓이고 사람은 하나씩 답한 뒤 모두 한 번에 보내요. 답 `{asked: [질문 id…], set: 묶음 id, kind: "묶음", note}`. 사람이 보내면 `[maestro] 질문 N개에 사용자가 답했어요` 메모 하나에 번호 줄로 와요. 적용한 뒤 `maestro erase --question <set>`로 묶음째 치워요. → [질문 블록](../canvas/question-block.md) |
| `maestro relation list` | 없음 | 이 프로젝트의 관계: `builtin`(기본 관계·지휘·지시·참조, 뜻과 모양) + `relations`(선언된 것). 새로 선언하기 전에 먼저 보고 다시 써요. → [관계](../canvas/relations.md) |
| `maestro show` | `--file 파일 [--title 제목]` | 내 폴더의 이미지(png·jpg·gif·webp·svg)나 HTML 파일을 내 캔버스에 보기 블록으로 띄워요. 상대 경로는 내 폴더 기준. 파일을 다시 쓰면 블록이 스스로 다시 읽어요. 같은 파일을 다시 show 하면 블록은 하나로 남아요. HTML은 한 파일로 완결돼야 해요. 10MB까지. 답 `{shown, kind, note}`. 치울 때는 `maestro erase --view 파일`. → [보기 블록](../canvas/view-block.md) |
| `maestro say` | `--text 설명 [--play 제목] [--play-end true] [--source "파일\|파일"]` | 내 캔버스에 한 줄 설명을 띄워요(지금 화면이 무엇인지). `draw`·`show`·`ask`·`step`·`state`·`focus`·`tidy`·`erase`의 `--say 설명`(그림 파일의 `"say"`)과 같은 것으로, 그 명령이 놓는 것과 함께 뜨고 잠시 뒤 사라져요. 줄바꿈 없는 120자 안의 한 줄이에요. `--say`만 쓰면 한 번만 보여 주고 플레이리스트에는 넣지 않아요. 다시 볼 만한 여러 걸음 설명일 때만 첫 걸음에 `--play 제목`(30자 안)을 붙이고(`ask`·`tidy`에는 불가), 마지막 걸음의 `--play-end true`·`tidy`/`ask`/`erase`·다음 `--play`·턴 끝·3분 공백으로 닫아요. → [캔버스 조작](../canvas/canvas-controls.md), [플레이리스트](../canvas/canvas-flows.md) |
| `maestro focus` | `--title 이름 [--say 설명]` | 내 캔버스의 화면을 그 블록·영역·질문·보기 블록으로 옮기고 테두리를 밝혀요. 이름이 저장된 캔버스에 아직 없으면 오류가 아니라 답의 `note`로 알려요(방금 그린 것이면 놓인 뒤에 가요. 틀린 이름이면 아무 일도 없어요) |
| `maestro tidy` | `[--area 영역] [--say 설명]` | 내 캔버스의 배치를 한 번 맞춰요: 영역 안의 블록을 줄 맞추고 크기를 맞추고, 그린 것들을 빈틈 없이 다시 놓아요. `--area`면 그 영역 안만. 여러 번 나눠 그린 뒤 마지막에 한 번 써요. → [구조 그리기](../canvas/structure-drawing.md) "배치 정리" |
| `maestro erase` | `--title 이름` \| `--from 이름 --to 이름` \| `--question 질문id` \| `--view 파일` \| `--play 플레이제목` \| `--file 지울것.json` \| `--all true` | 내 캔버스에서 그린 것을 지워요. `--view`는 그 파일(show에 준 경로나 제목)의 보기 블록이에요(`--all true`도 보기 블록을 지워요). `--play`는 플레이리스트에서 그 제목의 플레이만 지워요(캔버스 그림은 그대로, 공백·대소문자 정규화 일치). `--title`은 그 이름의 블록이나 영역(영역 안의 것은 남아 한 단계 바깥으로), `--from/--to`는 그 방향의 화살표, `--question`은 그 질문 블록(`ask`가 준 id, 또는 질문 글 그대로. 답을 적용한 뒤 치우는 용도. 질문 묶음의 id나 이름을 주면 묶음의 영역과 질문이 함께 지워져요), `--file`은 `{"areas":[이름], "blocks":[이름], "arrows":[{"from","to"}], "questions":[id], "plays":[제목]}`, `--all true`는 캔버스의 그림·질문·보기 블록 전부(혼자만 써요. 그린 블록·영역·화살표, 질문 블록과 질문 묶음, 보기 블록. 답을 기다리는 질문도 지워지고 그 답은 오지 않아요). 답은 `{"erased": {areas, blocks, arrows, questions, views, plays?, all}}`로 지운 수예요. `--all true`일 때는 마지막으로 저장된 캔버스에서 센 수이고, 답 없이 지워진 에이전트의 질문 수 `unanswered`가 더 와요. 이름은 마지막으로 저장된 캔버스에서 확인해서, 없는 이름이면 아무것도 지우지 않고 오류예요. 에이전트·문서·프롬프트 블록과 그 선은 지우지 않아요. 사용자는 Ctrl+Z로 되돌려요. → [구조 그리기](../canvas/structure-drawing.md), [플레이리스트](../canvas/canvas-flows.md) |
| `maestro relation remove` | `--name 이름` | 선언한 관계를 지워요. 그 관계로 그린 선은 남아 기본 관계(동작 있는 선은 그 내장 관계)로 돌아가요. 이 관계를 잇던 관계는 이 관계의 부모를 이어요(동작 유지). 내장 관계는 못 지워요. |
| `maestro relation define` | `--name` `[--description]` `[--pattern solid\|dashed\|dotted]` `[--head one\|both\|none]` `[--color blue\|green\|amber\|red\|violet\|teal]` `[--extends 관계]` | 관계를 선언하거나(같은 이름이면) 고쳐요. 비운 칸은 그대로예요. 모양은 이 고정 값들 중에서만, 뜻은 자유. 내장 관계는 `--color`만 돼요. 열린 캔버스가 바로 다시 읽어요(`maestro://relations`). |

- 성공하면 JSON을 보기 좋게 출력하고 종료 코드 0이에요. 결과에 `warning`이 있으면(예: `worktree create`가 에이전트는 만들었지만 첫 지시를 못 보냄) stderr에 `주의: <경고>`도 써요. 종료 코드는 그대로 0이에요. 서버 오류는 `오류: <메시지>`를 stderr에 쓰고 1, 플래그 값이 빠지면 2예요.
- `--to`는 이 프로젝트 워크트리의 이름, 브랜치, 폴더 이름, 전체 경로 중 하나로 찾아요(대소문자 무시).
  - 같은 이름이 여럿이면 내 에이전트가 먼저, 그다음 내 폴더의 에이전트, 그다음 목록의 첫 번째예요. 사용자가 더한 에이전트의 기본 이름("Codex")이 워크트리마다 겹쳐서예요.
  - 브랜치, 폴더 이름, 경로로 찾을 때는 예전처럼 목록의 첫 번째예요(한 폴더의 에이전트들은 브랜치가 같고, 그 폴더의 첫 에이전트가 먼저 나와요).
- `worktree create`의 기본값:
  - `--agent`: 호출한 에이전트와 같은 어댑터, 없으면 `claude-code`
  - 권한 모드: 호출한 에이전트의 `permission_mode`. 새 에이전트의 에이전트가 그 권한을 받지 않으면 받는 것 중 그보다 느슨하지 않은 가장 가까운 것으로 만들어요(엄격한 순서: `plan` < `default` < `acceptEdits` < `auto` < `bypassPermissions`, 예: Claude 프로젝트 폴더 에이전트의 `default` → Antigravity 에이전트의 `plan`). 바뀌면 결과에 `permission` 메모가 붙어요. 그런 권한이 없거나 호출한 에이전트의 설정을 읽지 못하면(없음, 손상, 더 새 형식) 기본값 없이 오류예요
  - `--model`: 영문자·숫자와 `. _ : [ ] / @ -`만, `-`로 시작하지 않음. 다른 글자는 오류예요
  - auto: 호출한 에이전트가 켜 두었으면 켜짐, 아니면 꺼짐. 플래그는 없어요 → [auto](../agents/auto-toggle.md)
  - 정보량: 호출한 에이전트가 쓰는 정보량(`agent::info_of`, 고른 적 없으면 예전 캔버스 추천에서 나온 값). 플래그는 없어요 → [정보량](../agents/info-level.md)
  - 시작 런타임: 앱의 에이전트 보기(설정 → 에이전트)를 따라요. 터미널이면 에이전트도 터미널로 떠요
  - `--branch`: `agent-<워크트리 수 + 1>`
  - `--base`: `base_branch()`(프로젝트 기준 브랜치, 없으면 저장소 기본 브랜치)
  - `--checkout`을 주면 새 브랜치 대신 그 기존 브랜치를 체크아웃해요.
- 만들거나 참조를 바꾸면 `maestro://worktrees` 이벤트로 UI가 그 프로젝트 워크트리를 다시 읽어요(`App.tsx`).

## 구현

- 바이너리: `src-tauri/src/bin/maestro-cli.rs`. std와 `serde_json`만 써요.
  - `parse(args)`: `--`로 시작하지 않는 인자는 경로 단어, `--k v`는 JSON 본문 필드예요. 테스트: `words_become_route_and_flags_become_body`.
  - `call(route, body)`: `TcpStream`으로 `MAESTRO_URL`에 HTTP/1.1 `POST /api/<route>`를 보내요. 헤더 `X-Maestro-Token: $MAESTRO_TOKEN`, `X-Maestro-Worktree: $MAESTRO_AGENT`(없으면 `$MAESTRO_WORKTREE`).
  - `MAESTRO_URL` 또는 `MAESTRO_TOKEN`이 없으면 "Maestro가 띄운 에이전트 터미널에서 실행하세요" 오류예요.
- 환경 변수: `agent::maestro_env()`가 에이전트를 띄울 때 넣어요.
  - `MAESTRO_URL`: `127.0.0.1:<port>` (`Approvals::addr()`, 실행마다 포트가 바뀜)
  - `MAESTRO_TOKEN`: 그 워크트리 전용 토큰 (`Approvals::agent_token(worktree)`, 실행마다 새 키로 만든 해시). 서버는 이 토큰이 `MAESTRO_WORKTREE`의 것과 맞을 때만 받아요.
  - `MAESTRO_WORKTREE`: 그 에이전트의 폴더(워크트리 경로)
  - `MAESTRO_AGENT`: 그 에이전트의 키(호출자 식별). 폴더의 첫 에이전트는 폴더와 같고, 같은 폴더 에이전트와 사용자가 더한 에이전트는 `<폴더>|<슬러그>`예요. 토큰도 이 키로 만들어요 → [워크트리의 에이전트](../worktrees/worktree-agents.md)
  - `PATH`: 앞에 `~/.maestro/bin` 추가
- 설치: `agent::install_cli(home)`이 앱 시작 때(`main()`의 `setup`) 앱 실행 파일 옆의 `maestro-cli(.exe)`를 `~/.maestro/bin/maestro(.exe)`로 복사해요. `.cmd` 대신 복사본을 쓰는 이유는 Git Bash(Windows에서 Claude의 Bash 도구)도 찾게 하려는 것이에요. 실행 중인 에이전트가 이전 복사본을 쓰고 있으면 복사가 조용히 실패하고 다음 시작 때 바뀌어요.
- 빌드: `Cargo.toml`의 `default-run = "maestro"`, `tauri.conf.json`의 `beforeDevCommand`가 `cargo build --bin maestro-cli`를 먼저 실행해요.
- 서버 라우팅: `approval.rs`의 `Approvals::handle`이 경로가 `/api/`로 시작하면 `x-maestro-worktree` 헤더를 호출자로 읽고, `x-maestro-token`이 그 호출자의 `agent_token`과 같은지 확인하고(틀리면 403 `"토큰이 맞지 않아요"`), 본문을 JSON으로 읽어 `control::handle(app, route, caller, input)`를 불러요. 성공 200, 실패 400 `{ "error": ... }`예요. 본문은 최대 4MB만 읽어요.
- `control::handle`:
  - `help`는 호출자 없이도 `ROUTES`를 돌려줘요. 나머지는 `MAESTRO_WORKTREE`가 비면 오류예요.
  - `locate()`: `worktree::main_checkout(caller)`로 저장소를 먼저 추측하고, 안 되면 등록된 모든 저장소를 훑어 호출자 워크트리를 찾아요(Windows에서 git 호출이 약 0.3초라 추측을 먼저 해요).
  - `worktree/create` → `worker_mode()`(호출자 meta를 `try_read_meta`로 읽고 `catalog::not_looser`), 호출자 meta의 `suggest`가 `"auto"`일 때만 `CreateAgentReq.suggest`로 → `create_worktree()`(새 에이전트 창과 같은 함수: `check_new_agent`로 에이전트·권한·모델 확인, `start_want(None, view_default)`로 시작) → `link(app, root, me, new)` → `deliver()`. 테스트: `a_worker_takes_its_maestros_mode_never_a_looser_one`, `a_worker_never_gets_a_looser_mode_than_its_maestro`.
  - `flush_kept()`(`worktree create --prompt`): 첫 지시는 `create_worktree`가 에이전트를 띄우기 전에 `keep_prompt`로 보관해요(`CreateAgentReq.first_prompt`). 시작이 그것을 명령줄로 가져갔으면(`take_for_argv`) 바로 보낸 것이고(`delivered: true`), 아니면 `wait_ready()` 뒤 `send_kept_notes`로 보내요. 못 보내면 보관한 채 `warning`이에요.
  - `deliver()`(`send`): `ensure()`로 에이전트를 시작(재개)하고 `wait_ready()`가 신뢰 확인이거나 시작 실패(로그인 필요 등)면 그 이유로 오류, 아니면 남은 보관 메모(`.notes.json`)를 `send_kept_notes`로 먼저 보낸 뒤 `agent.send()`. 둘은 따로 가는 프롬프트라서 ACP에서는 두 턴이에요.
  - `send` → `target()` → `take_stop_note(<대상 meta>.stop.json, 호출자 경로)`(호출자 자신이 남긴 멈춤 메모만 꺼냄) → 있으면 `with_stop_note(메모, 글)`로 메모와 지시를 한 글로 → `deliver()`. 보내지 못하면 꺼낸 메모를 다시 보관해요(`keep_stop_note`).
  - `ref/add`·`ref/remove` → `md_path()`(상대 경로는 호출자 워크트리 기준, 추가는 존재하는 `.md`만) → `set_reference()`(캔버스와 같은 함수).
  - `read` → `last_answer()`: `runtime::history()`(채팅 뷰와 같은 공통 이벤트) + `events::last_answer`. 마지막 `agentText`가 있는 단위(Claude: 트랜스크립트 한 줄, Antigravity: 한 단계)의 글 블록을 `\n`으로 이어요. 턴 도중에 부르면 지금까지 쓴 마지막 글이 나와요(빈 글 블록도 포함). 같은 `itemId`로 다시 온 글(ACP의 빈 글 → 전체 글 upsert)은 블록 하나로, 마지막 글만 써요. 에이전트가 실행 중이고 그 런타임이 자기 기록을 가지면(ACP, R4) 그 기록을 읽어요. R3 이전과 결과가 같아요.
  - `target(…, me)` → `pick_target(all, key, me)`(순수 함수): 이름이 `key`인 에이전트 중 `me.workers`에 있는 것, 없으면 `me.folder`에서 일하는 것, 없으면 예전의 첫 일치(이름, 프로젝트 폴더 에이전트 별칭, 브랜치, 경로, 폴더 이름). `--to`를 받는 모든 명령이 써요. 테스트: `a_name_goes_to_my_worker_then_to_my_folder`.
  - `whoami`의 `same_folder`는 `same_folder(all, me)`, 카드의 `peer`는 `card()`가 붙여요. 테스트: `a_card_says_helper_or_peer`.
  - `merge-request`(`r == "merge-request" || r.starts_with("merge-request/")`): `merge_target()`(경로 뒤 단어 → `--to`) → `target()` → 대상이 `peer`면 그 폴더로 다시 `target()`(폴더 에이전트) → `check_merge_caller()`(대상이 프로젝트 폴더가 아니고, 호출자가 프로젝트 폴더 에이전트이거나 대상이 호출자의 `workers`에 있음) → `project::merge_mode()` → `pr::plan_opts()`(PR 모드: 원격, 합쳐진 PR 머리, 마지막 squash, 열린 PR) → `worktree::plan_merge_with()` → PR 모드면 `pr::draft()`(카드의 제목·본문 초안) → `Merges::insert()`. 사용자를 기다리지 않고 바로 답해요. `--help`의 설명도 두 방식을 말해요("로컬 모드면 Maestro가 --no-ff로 합치고, PR 모드면 앱이 브랜치를 푸시하고 PR을 만들어요"). → [병합 요청](merge-request.md)
  - `stop` → `target()`(`send`·`read`와 같은 찾기) → `check_stop(me, me.workers, 대상, 이름)`(순수 함수, 경로는 `util::path_key`로 비교. 테스트: `an_agent_stops_only_its_own_workers`) → 대상이 살아 있고 `AgentState::Running`일 때만 `Agent::interrupt()`(중단 버튼의 `stop_agent`와 같은 함수) → `keep_stop_note(<대상 meta>.stop.json, 호출자 경로, stop_note(호출자 이름))` → `settle(agent, STOP_WAIT)`(100ms마다 보며 `Running`을 벗어나기를 5초까지 기다림).
    - `keep_stop_note`는 멈춤 메모를 보관 메모 대기열(`.notes.json`)이 아닌 따로 된 파일(`Files::stops()` = `<meta>.stop.json`, `[키, 메모]` 쌍, `NOTES` 잠금 아래 `util::atomic_write`)에 보관만 해요. 지금 붙여 넣으면 멈춘 직후 새 턴이 시작되기 때문이에요. 키는 `stop:<호출자 경로 소문자>`(`stop_key`)라서 같은 호출자가 다시 멈추면 앞의 메모를 바꿔요. 이 파일은 `send`만 읽어요(`take_stop_note`): 시작, 보기 열기(`agent_ready`), 다시 시작, 신뢰 확인, 에이전트 완료 메모처럼 `.notes.json`을 비우는 때는 멈춤 메모를 붙이지 않아요. 메모 글(`stop_note`)은 늘 지시와 함께 가서 "아래 '…'의 지시를 따르세요"로 끝나요. 테스트: `a_stop_note_waits_for_the_next_instruction`.
    - 메모는 `interrupt`가 된 뒤에만 보관해요. `interrupt`가 실패하면 오류로 답하고 메모를 남기지 않아요.
  - 모르는 경로는 `"모르는 명령: …"` 오류예요.
- 자동 허용: `Approvals::write_settings()`가 에이전트별 `--settings` 파일(`<meta>.settings.json`)에 `"permissions": { "allow": ["Bash(maestro:*)"] }`를 넣어요. `maestro` 명령마다 승인을 묻지 않게 해요. 같은 파일에는 승인 훅(`PermissionRequest`)과 신호 훅(`Stop`·`SessionStart`)만 있고, `PreToolUse` 훅이나 `permissions.deny`는 없어요(2026-11-27에 명령 가드와 deny 목록을 없앴어요). → [승인](../agents/approvals.md)
- 에이전트에게 주는 안내: `agent::system_brief()`의 `MAESTRO_HINT`가 Claude에는 `--append-system-prompt-file`(`<meta>.brief.md`)로, Antigravity에는 `--add-dir`로 넘긴 규칙 폴더(`<meta>.brief/AGENTS.md`)로 전달돼요. "`maestro`가 PATH에 있고, `worktree list`/`worktree create`/`send`/`read`로 위임·병렬화하고, `whoami`로 상위·에이전트·참조 문서를 보고 그 문서를 먼저 읽어라"는 내용이에요. 프로젝트 폴더 에이전트에게는 `COORDINATOR_HINT`가 더 붙어요. 캔버스 그리기 사용법(`canvas`로 먼저 읽기, `layout`, `relation list` 다시 쓰기, 새 관계의 `description`, `lint` 고치기)은 `MAESTRO_HINT`에, 에이전트 `workers` 읽기와 에이전트 멈추기(엉뚱한 방향이면 `maestro stop --to <worker>` 뒤 `maestro send`로 바로잡고, 상태를 보려고 멈추지는 않음)는 `COORDINATOR_HINT`에 있어요.
- 개발 빌드에서는 시작할 때 `[maestro] MAESTRO_URL=…`을 stderr에 출력해요. 토큰은 워크트리마다 달라서, 아무 터미널에서 시험하려면 그 워크트리에서 Maestro가 띄운 에이전트의 환경에 있는 `MAESTRO_TOKEN`과 `MAESTRO_WORKTREE`를 같이 써야 해요.

- **채팅 런타임(ACP)에서:** `maestro send`는 ACP 큐에 들어가 차례대로 가요. 에이전트가 ACP로 돌아도 `maestro` 명령은 묻지 않고 돌아요(`allowedTools: ["Bash(maestro:*)"]`, 환경 변수는 어댑터를 거쳐 CLI에 그대로 가요). `maestro read`는 같은 트랜스크립트를 읽어서 런타임과 상관없이 같은 답을 줘요.

## 제약과 알려진 문제

- `maestro stop` 실행 확인(2026-11-24, 개발 빌드, 모델 haiku, 화면은 보지 않음): 프로젝트 폴더 에이전트가 만든 에이전트가 `ping -n 200 127.0.0.1`을 돌리는 동안(`RUNNING`) 프로젝트 폴더 에이전트가 `maestro stop --to stop-test`를 실행하자 `{ before: "running", now: "idle", stopped: true, note: "멈췄어요. …" }`로 답했고 에이전트는 쉼이 됐어요. 이어 프로젝트 폴더 에이전트의 `maestro send --to stop-test --text …`는 에이전트에게 "[maestro] 상위 에이전트 '프로젝트 폴더 에이전트'이(가) 하던 턴을 중단했어요. … 아래 '프로젝트 폴더 에이전트'의 지시를 따르세요." + 빈 줄 + 지시 한 메시지로 갔고, 에이전트는 지시대로 답했어요. Claude Code는 앞에서 도는 `sleep`을 막아서(백그라운드로 돌리고 턴을 끝내요) 멈출 턴을 만들려면 다른 긴 명령이 필요했어요.
- 삭제·폐기·연결 해제 명령은 없어요(`ref remove`는 있음). 워크트리를 없애는 건 사용자가 UI에서만 해요. `merge-request`도 요청만 하고, 병합(또는 PR 모드의 푸시·PR 생성·PR 병합)은 사용자의 승인 뒤 앱이 해요. PR을 만들거나 합치는 `maestro` 명령은 없어요. 에이전트는 사용자가 부탁하면 `git push`, `gh pr create`, `gh pr merge` 같은 git·gh 명령을 직접 쓸 수 있어요(Orca처럼). Maestro는 어떤 git·gh 명령도 따로 막지 않고(2026-11-27), 다른 명령처럼 권한 모드를 따라 승인 카드를 거치거나 `bypassPermissions`면 바로 실행돼요. 두 병합 방식에서 같아요.
- 호출자는 같은 프로젝트의 워크트리만 다룰 수 있어요(`target()`이 `root` 안에서만 찾음).
- `stop`의 멈춤 메모는 멈춘 상위의 다음 `maestro send`하고만 가요. 사용자가 그 사이 에이전트의 입력창에 직접 쓴 글(`send_message`)에는 붙지 않고, 그 뒤 상위의 다음 지시 앞에 그대로 붙어요(멈춘 것은 사실이라 지우지 않아요). 상위가 다시 지시하지 않으면 `.stop.json`에 남아 있다가 에이전트를 폐기할 때 지워져요(`forget_agent`).
- 멈춘 에이전트에게 다른 보관 메모(`.notes.json`: 그 에이전트의 에이전트 완료 메모, 보내지 못한 첫 지시 등)가 있으면 `deliver()`가 그것을 바로잡는 지시보다 먼저 따로 보내요. ACP에서는 그 메모만의 턴이 하나 더 돌고, 그 턴의 완료 메모가 상위에게 먼저 가요. 멈춤 메모와는 상관없이 원래 있던 `deliver()`의 동작이에요.
- 여러 단계 아래의 에이전트(에이전트의 에이전트)는 그 바로 위 상위만 멈출 수 있어요. 프로젝트 폴더 에이전트가 손자 에이전트를 멈추려면 그 상위에게 `maestro send`로 시켜야 해요.
- 토큰은 워크트리마다 달라요(R5). 에이전트가 `MAESTRO_WORKTREE`만 다른 워크트리로 바꾸면 403이에요. 다른 에이전트의 환경 변수(같은 사용자 프로세스)를 읽어 내면 그 에이전트로 행세할 수 있지만, 서버는 `127.0.0.1`에만 열리고 키는 실행마다 바뀌어요.
- `Bash(maestro:*)` 자동 허용 규칙은 Claude Code에만 있어요. Antigravity는 허용 규칙을 넘기는 방법을 확인하지 못해서, `maestro` 명령을 처음 쓸 때 권한을 물을 수 있어요("항상 허용"하면 그 뒤로는 안 물어요). 안내 문구(브리프)는 Antigravity도 받아요.
- 릴리스 빌드에서 `maestro-cli`가 앱 옆에 함께 번들되는지는 확인 안 됨이에요(`beforeBuildCommand`는 `npm run build`뿐이에요).
- 응답 파싱은 단순해요. `Connection: close`로 받은 전체를 `\r\n\r\n`에서 나눠요.

- 선택: 캔버스가 선택이 바뀔 때마다 `set_canvas_selection(owner, items)`로 알려 `AppState.selection`(워크트리 경로별, 메모리에만)에 두고, `selection` 경로가 호출한 에이전트 것을 돌려줘요. 캔버스가 닫히면 비워요. 에이전트 안내문(`MAESTRO_HINT`)에 "사용자가 '선택한 것', '이것들'이라고 하면 먼저 `maestro selection`을 보라"는 규칙이 있어요.

## 결정 기록

- 2026-12-11: 사람이 UI로 하는 일은 에이전트도 명령으로 할 수 있어야 해서 `maestro fork [--to] [--branch]`를 더했어요. 권한은 `merge-request`와 같은 범위(나·내 워커, 프로젝트 폴더 에이전트는 누구든)이고, 그리기 도우미에게는 열지 않아요(`helper_may`). → [대화 포크](../agents/fork.md)
- 2026-12-11 (사용자: "#52는 왜 클로드만 되는 거니?"): `maestro fork`도 메뉴와 같이 모든 에이전트로 넓혔어요. 도움말의 "Claude Code만 돼요"를 각 에이전트가 직접 복사한다는 말로 바꿨어요. → [대화 포크](../agents/fork.md)
- 2026-12-11 (이슈 #74): 플레이리스트 기준을 CLI에 맞췄어요. `--play-end true`(열린 플레이 닫기), `erase --play "<제목>"`(낡은 플레이 제거), `ask`·`tidy`의 `--play` 거절, `enqueue`의 명령 시각 `at` 기록을 더하고 `ROUTES`의 `canvas`·`say`·`erase` 도움말을 갱신했어요. → [플레이리스트](../canvas/canvas-flows.md)

- 2026-12-11 (사용자: "이거 허용만 잘 해두면 사람 클릭없이도 다 진행되는 흐름도 나오지?", 이미 있던 auto와 합칠지 묻자 "auto 하나로 합치기 (추천)", "응 만들어줘"): `maestro auto [--to 에이전트] --on true|false`와 `maestro task seen --id N`(auto가 닫은 작업을 봤다고 표시, 화면이 작업을 열 때 불러요)을 더했어요. auto가 켜져 있으면 `maestro ask`는 첫 보기로 바로 답하고, `task open --ask true`는 할 일이 돼요. → [auto](../agents/auto-toggle.md)

- 2026-12-10 (사용자: "에이전트가 못하는 일이 있으면 안되는 거야"): `task` 명령들을 더했어요. 작업 보드에서 사람이 하는 일(완료, 취소, 다시 열기, 이슈로 공유)을 에이전트도 같은 처리로 해요. 같은 플래그를 여러 번 주면 목록이 되게 CLI를 바꿨어요(`--sub a --sub b`). → [작업](../agents/tasks.md)
- 2026-12-09 (사용자: "LEAD 라는 개념을 명세하여 쓸 필요가 있을까???? 그냥 런북 이런데에서만 개념적으로 가지고 있으면 되는 거 안야?", Orca의 오케스트레이션 비교를 들은 뒤 "이슈로 남기고 바로 작업을 시작해 … 잘못 정한 거 있으면 다시 첨삭하면 되니까"): `guide coordinate`를 더하고 `merge-request`를 대상을 만든 에이전트에게도 열었어요(#84). 지휘하는 법이 프로젝트 폴더 에이전트의 브리프에만 있어서, 다른 에이전트가 에이전트를 만들면 이끄는 법을 몰랐어요. 브리프에 늘 싣지 않고 필요할 때 읽게 한 것은 Orca가 조율하는 법을 필요할 때 불러 읽는 스킬로 두는 것과 같아요: 그냥 쓰는 에이전트의 브리프가 길어지지 않아요.
- 2026-12-08 (사용자: "좋아 이제 에이전트가 웹 페이지 조작하게 해보자"): `web open`·`read`·`click`·`type`·`key`·`shot`·`eval`을 더했어요(#54). 에이전트는 사용자가 보는 웹의 에이전트 탭을 쓰고, 브리프 `MAESTRO_HINT`에 한 문장을 더했어요. → [웹](../ui/web-panel.md)
- 2026-12-08 (사용자: "런북이나 이런 곳에 새 예약 실행을 만들어 줄 수 있는 기능도 추가해줘야해. cli 명령어를 만들긴 해야겠구나", "에이전트가 실행한 cmd 들도 여기에 있어야 목록에 떠야 하는 거야", 고른 것 "둘 다"): `run start`·`run list`·`run add`·`run remove`를 더했어요. 에이전트가 오래 도는 명령을 제 셸 대신 `run start`로 돌리면 사용자가 유틸 패널에서 보고 끌 수 있어요(브리프 `MAESTRO_HINT`에 한 문장). 그래도 제 셸로 돌린 명령은 앱이 프로세스 목록에서 찾아 읽기 전용 카드로 보여줘요.
- 2026-12-04 (워크트리 그릇): 한 워크트리에 에이전트를 여럿 둘 수 있게 되면서 명령 넷이 바뀌었어요. 새로 막은 명령은 없어요.
  - `whoami`에 `same_folder`가 생겼어요. 같은 폴더에서 누가 일하는지는 `workers`와 `parent`로 알 수 없어요(사용자가 더한 에이전트는 누구의 에이전트도 아니에요). 혼자인 에이전트는 빈 배열 하나가 늘 뿐이에요.
  - `--to <이름>`은 같은 이름이 여럿일 때 내 에이전트, 그다음 내 폴더의 에이전트를 먼저 골라요. 더한 에이전트의 기본 이름이 종류 이름("Codex")이라 워크트리마다 겹쳐요. 에이전트가 먼저인 것은 Lead의 `merge-request --to Codex`, `stop --to Codex`가 예전에 뜻하던 에이전트를 그대로 가리키게 하려는 것이고, 입력창의 `@이름`과 같은 순서예요. 브랜치·경로로 찾는 것은 그대로 뒀어요(한 폴더의 에이전트는 브랜치가 같아서, `--to <내 브랜치>`가 내 도우미가 되면 안 돼요).
  - `merge-request --to <더한 에이전트>`는 거절하지 않고 그 워크트리를 요청해요. 거절 글("같은 폴더 에이전트라 합칠 브랜치가 없어요")이 더한 에이전트에게는 사실이 아니에요. 도우미를 지정하면 예전처럼 거절해요.
  - `--here --name X`가 그 폴더에 사용자가 더한 에이전트 X와 겹치면 "`maestro send --to X`를 쓰세요" 대신 다른 이름을 쓰라고 답해요. 그 에이전트는 보고하지 않아서 일을 넘겨받을 수 없어요.
  - `--help`의 글(`ROUTES`)도 맞췄어요: `whoami`의 `same_folder`가 누구인지, `worktree create --here`의 에이전트가 목록에 `here: true`로 나온다는 것, `send --to`가 무엇으로 찾고 같은 이름이면 누가 먼저인지.

- 2026-12-01 (사용자: "Orca처럼 첫 지시를 명령줄로 넘기게 바꿀까요?"에 "바꿔줘", 이어서 "이제 철학을 단단히 주입 했으니 orca와 동일하게 맞추는 작업 이어가자"): `worktree create --prompt`의 첫 지시를 에이전트가 시작하기 전에 보관하고, 터미널 방식의 Claude는 그것을 명령줄로 받게 했어요. Claude가 시작 창을 스스로 지나간 뒤 보내서, 시작 창이 떠도 지시가 그 창에 들어가거나 "다시 시도" 경고가 나지 않아요.

- 2026-11-27 (사용자: "다 오르카 처럼 해줘. 우리는 기본은 orca 같은 ade여야 하는 거야"): 명령 가드와 deny 목록을 없앴어요. `--settings` 파일에는 `Bash(maestro:*)` 허용과 승인·신호 훅만 남고, 에이전트의 git·gh 명령(강제 푸시, `gh pr merge`, gh 관리 명령 포함)은 막지 않고 승인 카드를 거쳐요. 아래 2026-11-26 항목의 "계속 막아요"를 바꿨어요. → [병합 요청](merge-request.md)
- 2026-11-26 (사용자: "orca와 동일한 흐름으로 가야해"): 에이전트도 사용자가 부탁하면 직접 푸시하고 PR을 만들 수 있어요(승인 카드로 확인). gh 규칙은 두 병합 방식에서 같아졌어요. 강제 푸시·`gh pr merge`·gh 관리·토큰 명령·쓰는 `gh api`는 계속 막아요. → [병합 요청](merge-request.md)
- 2026-11-24: `worktree create`로 만든 에이전트도 프로젝트의 워크트리 준비를 받아요(같은 `create_worktree`). Lead가 만든 에이전트가 `.env` 없이, 의존성 없이 시작하지 않게 하려는 것이에요. 준비 명령이 도는 동안은 에이전트의 브리프가 알려 주고, 끝나면 에이전트에게 `[maestro] 준비 명령` 메모가 가요(Lead에게는 가지 않아요). → [워크트리 준비](../worktrees/worktree-setup.md)
- 2026-11-24 (리뷰 수정): 멈춤 메모를 보관 메모 대기열(`.notes.json`)에서 빼서 따로 된 파일(`.stop.json`)에 두고, 멈춘 상위의 다음 `send`가 지시 앞에 붙여 한 메시지로 보내게 바꿨어요. 대기열에 두면 `deliver()`가 메모와 지시를 따로 보내서 ACP에서는 늘 두 턴이 돌았어요. 메모만 받은 첫 턴이 끝나면 `[maestro] 에이전트 … 완료` 메모가 바로잡는 지시의 턴보다 먼저 Lead에게 가서, 바로잡기가 끝났거나 무시됐다고 읽혀 같은 지시를 다시 보낼 수 있었어요. 보기 열기(`agent_ready`)·다시 시작·신뢰 확인·에이전트 완료 메모(`tell`)도 대기열을 비우며 멈춤 메모만 붙여 지시 없는 턴을 열었어요(멈춘 에이전트가 하위 에이전트의 결과를 받아 멈춘 방향으로 계속 갈 수도 있었어요). 메모 글의 "지시 없이 이 메모만 왔으면 턴을 끝내고 기다리세요"도 이제 필요 없어서 뺐어요. `deliver()` 자체를 보관 메모와 지시를 한 메시지로 보내게 바꾸는 것은 하지 않았어요: 보내지 못한 첫 지시와 다른 보관 메모의 동작까지 바뀌는 더 큰 변경이라서예요(작은 쪽). 메모 저장은 메모리(`AppState`)가 아니라 파일로 했어요: 앱을 다시 켜도 멈춘 이유가 다음 지시와 함께 가요.
- 2026-11-24: `stop`을 더했어요. Lead는 에이전트를 만들고 시키고 읽을 수는 있었지만 엉뚱한 방향으로 가는 에이전트를 멈출 수 없어서, 사용자가 그 에이전트를 찾아 중단 버튼을 눌러야 했어요. 중단 버튼과 같은 `interrupt`만 해서 되돌릴 수 없는 일은 하지 않아요(에이전트는 켜진 채, 워크트리는 그대로). 그래서 "에이전트는 아무것도 허물 수 없다"는 판단과 `Bash(maestro:*)` 자동 허용은 그대로이고, 에이전트 폐기·제거는 계속 넣지 않아요. 대상은 바로 아래 에이전트뿐이에요: 다른 에이전트를 멈추면 사용자나 다른 상위가 시킨 일을 끊을 수 있고, 에이전트의 에이전트는 그 상위가 맡아요. 멈춤 메모는 바로 붙이지 않고 보관해요: 붙이면 멈춘 직후 새 턴이 시작돼 멈춘 뜻이 없어져요. 쉬는 에이전트는 오류 대신 "이미 쉬고 있었어요"로 답해요: 멈추려던 턴이 그사이 끝난 것은 실패가 아니어서예요. `merge-request`처럼 `maestro stop api`의 단어로 받는 것은 넣지 않고 `send`·`read`와 같은 `--to`만 받아요(작은 쪽).
- 2026-11-24 (사용자: "추천을 선택하는 시각적으로 보여주는 방식도 허용과 조금의 차별점을 주고", "에이전트 처음 만들 때도 있어야"): `ask --in chat`에 `--suggest true`를 더했어요. 브리프와 기본 런북의 권하는 명령이 이것을 써서, Maestro의 추천이 에이전트 자신의 질문과 다르게 보여요. `worktree create`는 권한처럼 캔버스 추천 수준도 만든 에이전트의 것을 물려줘요. → [캔버스 추천](../agents/auto-toggle.md)
- 2026-11-16: `canvas`(캔버스 읽기)를 더하고, `draw`에 `layout`과 응답의 `lint`를 더했어요. 에이전트가 자기 캔버스를 제목으로만 가리키고 내용과 위치를 못 읽었어요. 에이전트의 상태와 완료 보고는 그림이 아니라 런타임에서 파생해 `workers`로 줘요. 브리프 문구(`MAESTRO_HINT`·`COORDINATOR_HINT`)에는 2026-11-17에 넣었어요. → [Maestro 에이전트](maestro-agent.md)
- 2026-11-14 (같은 날): `erase`와 `relation remove`를 더했어요. 지우기 명령도 그리기처럼 열린 캔버스에 이벤트로 넘기고(닫혀 있으면 열 때), 이름은 저장된 캔버스로 먼저 확인해요. 관계 파일 변경은 모두 한 잠금 아래 "지금 파일 읽기 → 바꾸기 → 검사 → 쓰기"로 해서, 두 에이전트가 동시에 선언해도 한쪽이 사라지지 않아요. 그림의 화살표에 동작 있는 관계(참조·지휘·지시와 그 자식)를 `as`로 주면 오류예요(예전엔 조용히 기본 관계가 됐어요). `selection`에 선택한 선(kind `line`)이 들어가요.
- 2026-11-14: `relation list`/`relation define`과 `draw`의 `as`·`body`·`relations`를 더했어요(관계: 선의 종류를 선언하고 쓰기). 선언을 강제하지 않으려고 `as`의 새 이름은 자동 선언해요.
- 삭제 명령을 넣지 않았어요. 에이전트는 워크트리를 추가하고 서로 대화할 수만 있고, 아무것도 허물 수 없게 하려는 것이에요(`control.rs` 머리 주석). 이 덕분에 `Bash(maestro:*)`를 자동 허용해도 된다고 판단했어요(`approval.rs` 주석: 매번 물으면 조율이 멈춰요). `merge-request`가 생겨도 이 판단은 그대로예요: 요청은 카드만 띄우고, 저장소를 바꾸는 건 사용자의 승인 클릭이에요.
- `/api` 토큰을 워크트리별로 바꿨어요(R5). 전역 토큰과 헤더의 워크트리만 보면 에이전트가 Lead로 행세해 `merge-request`를 부를 수 있어서예요. CLI 바이너리는 바뀌지 않았어요.
- 별도 서버 대신 승인용 로컬 서버(`approval.rs`)에 `/api/` 경로를 더했어요.
- 브리프는 파일로 넘겨요. 여러 줄 인자는 `cmd.exe /c`가 첫 줄바꿈에서 잘라서예요.
- 2026-11-13 (리뷰 수정): `worktree create`가 Lead의 권한을 확인 없이 물려줘서, "매번 묻기" Claude Lead가 만든 Antigravity 에이전트가 accept-edits로 파일을 고쳤어요(agy는 모르는 모드를 accept-edits로 돌려요). 이제 `create_worktree`가 확인하고, 그 전에 권한을 느슨하지 않은 쪽으로 맞춰요. 호출자 meta를 못 읽을 때 `acceptEdits`로 넘어가던 기본값도 없앴어요: 기본값이 사용자가 고른 것보다 느슨할 수 있어서예요. 맞추지 않고 거절하면 그런 Lead는 agy 에이전트를 만들 수 없어서 맞추는 쪽을 골랐어요.
- 2026-11-13 (리뷰 수정): 에이전트도 앱의 에이전트 보기를 따라 시작해요. 늘 채팅 런타임으로 떠서, 에이전트 보기가 터미널이어도 에이전트는 채팅이 대화를 쥐고 있었어요.
- 2026-12-08 (사용자: "좋다. 에이전트가 터미널 블럭 만드는 창구도 열어 뒀지?" → 빠진 것으로 그룹을 못 고른다고 답하자 "응, 추가해줘"): `run start`, `run add`에 `--group`을 더했어요. 카드가 내 워크트리 유틸 패널의 그 이름 그룹에 들어가요(없으면 만들어요). → [유틸 패널](../ui/util-panel.md)
