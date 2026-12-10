---
title: 그리기 도우미 (maestro draw-helper)
area: canvas
status: in-progress
files: [src-tauri/src/helper.rs, src-tauri/src/control.rs, src-tauri/src/approval.rs, src-tauri/src/agent.rs]
related: [features/canvas/structure-drawing.md, features/canvas/canvas-reading.md, features/agents/worker-done-notes.md]
updated: 2026-12-11
---

# 그리기 도우미

## 요약

에이전트가 큰 그림을 그리느라 하던 일을 멈추지 않게, 그림을 보이지 않는 가벼운 모델(Sonnet)에게 맡기는 기능이에요. 에이전트가 `maestro draw-helper --brief "무엇을 그릴지"`를 부르면, 도우미가 그 에이전트의 최근 대화와 캔버스를 읽고 그 에이전트의 캔버스에 그 에이전트 이름으로 그려요. lint도 스스로 고쳐요. 다 그리면 무엇을 그렸는지 `[maestro] 그리기 도우미` 메모로 알려요. 에이전트가 지시하고 확인하고, 도우미가 그리는 구조예요.

## 동작

- **맡기기:** 에이전트가 `maestro draw-helper --brief "…"`를 불러요. 답은 바로 와요(`started`, `model`). 에이전트는 하던 일을 계속해요.
  - brief는 비어 있으면 안 되고 2000자 안이에요. 자세한 것은 도우미가 대화와 파일에서 읽어요.
  - 한 에이전트에 도우미는 한 번에 하나예요. 그리는 중에 또 부르면 "아직 그리고 있어요"로 거절돼요.
- **도우미가 하는 일:**
  - 받는 것: brief, 그 에이전트의 최근 대화(최근 턴의 글 6000자까지).
  - 할 수 있는 것: 그 에이전트 폴더의 파일 읽기(Read, Grep, Glob), `maestro` 명령만(`canvas`, `draw`, `erase`, `show`, `say`, `focus`, `tidy`, `step`, `state`, `relation list`·`define`, `whoami`, `help`, `guide draw`). 처음에 `maestro guide draw`와 `maestro help draw erase show focus step state relation`을 한 번씩 읽고 종류를 골라 `draw` 한 번에 그려요([그리기 전략](draw-strategies.md)).
  - 그림은 파일 없이 `maestro draw --json '…'`로 그려요.
  - 할 수 없는 것: 파일 쓰기·고치기, `maestro` 말고 다른 셸 명령, 사용자에게 묻기(`ask`), 다른 에이전트에게 보내기·멈추기, 병합 요청, 도우미 또 띄우기.
  - 10분 안에 끝나지 않으면 멈춰요. 그때까지 그린 것은 남아요.
- **보고:** 끝나면 `[maestro] 그리기 도우미가 끝났어요 …` 메모가 그 에이전트에게 가요. 그린 영역·블록 이름, 못 그린 것, 남은 lint가 8줄 안으로 들어 있어요. 에이전트가 바로 받을 수 없으면 에이전트 메모처럼 보관했다가 받을 수 있을 때 보내요. 실패하면 `[maestro] 그리기 도우미가 그리지 못했어요: …`예요.
- **에이전트 쪽 안내:** 모든 에이전트의 Maestro 안내(brief)에 이 명령이 한 줄 있어요. 큰 그림이 일을 붙잡을 때 맡기고, 사용자에게 묻는 일과 단계별로 짚어 가는 설명은 직접 하라고 해요.
- 화면에는 도우미가 따로 보이지 않아요. 캔버스에 그림이 나타나고 에이전트에게 메모가 갈 뿐이에요.

## 구현

- `helper.rs`
  - `start(app, root, agent_path, brief)`: brief를 확인하고(`check_brief`), 에이전트마다 하나만 돌게 `RUNNING`에 넣은 뒤 스레드에서 `run`을 돌려요. 끝나면 `control::tell(…, "draw-helper", done_note(…))`로 메모를 보내요(키 `draw-helper`라 보관될 때도 하나만 남아요).
  - `run`: `claude -p --model sonnet --output-format json --no-session-persistence --setting-sources local --strict-mcp-config --disable-slash-commands --append-system-prompt HELPER_PROMPT --allowedTools Read Grep Glob "Bash(maestro:*)" --disallowedTools Edit Write NotebookEdit WebFetch WebSearch Task`를 그 에이전트의 폴더에서 띄우고 `helper_input(brief, 대화)`를 표준 입력으로 줘요. 대화는 `control::history_of` → `events::recent_turn_text(…, 6000)`예요.
  - 환경: `agent::maestro_env`(MAESTRO_URL, MAESTRO_WORKTREE = 그 에이전트, PATH에 `~/.maestro/bin`)에서 `MAESTRO_TOKEN`만 도우미 토큰으로 바꿔요.
  - `report_in`이 JSON 답의 `result`를 읽어요. `LIMIT` 10분.
- `approval.rs`: `helper_token(path)`는 `agent_token`과 같은 키로 `helper:<경로>`를 해시한 토큰이에요. `/api/`에서 토큰이 그 에이전트 것이 아니고 도우미 것이면 `control::helper_may(route)`인 길만 통과해요(아니면 403 "그리기 도우미는 캔버스를 읽고 그리는 명령만 쓸 수 있어요"). 호출자는 그대로 그 에이전트라 그림이 그 캔버스에 그 이름으로 들어가요.
- `control.rs`: 길 `draw-helper`, `helper_may`, `draw --json`(`drawing_text`: 파일 대신 JSON 글), ROUTES 도움말 두 줄.
- `agent.rs` `MAESTRO_HINT`: 맡기는 법 한 줄.
- 시험: `helper::tests`(brief, 입력 순서, 보고와 메모, 열리는 길), `approval::tests`(도우미 토큰이 에이전트 토큰과 다름), `control::tests`(`drawing_text`).

## 제약과 알려진 문제

- 실제 앱에서 도우미를 끝까지 돌려 보지는 않았어요(2026-11-24). Claude Code가 도우미의 플래그를 받아들이는 것만 확인했어요.
- 모델은 Sonnet으로 고정이에요. 설정에서 바꿀 수 없어요.
- 도우미는 사용자 설정(`--setting-sources local`), MCP, 훅 없이 돌아요. 그 에이전트의 CLAUDE.md 같은 프로젝트 설정도 읽지 않아요.
- 그리는 중인 도우미를 멈추는 버튼은 없어요(앱을 끄면 같이 끝나지 않을 수 있어요: 10분 제한이 마지막 안전장치예요).
- 에이전트가 이미 그 캔버스를 그리는 중이면 둘이 같은 이름을 서로 고쳐 쓸 수 있어요.

## 결정 기록

- 2026-11-24 (사용자가 11-24에 백로그에 넣은 생각 "일을 시키고 확인하고 하는 구조… 맥락도 이어주고", 그리고 "4를 해봐"): 첫 판을 만들었어요. 숨은 도우미는 워크트리 없이 그 에이전트의 폴더에서 읽기만 하고, 그 에이전트 이름으로 그려요. 보고는 에이전트 메모와 같은 길(`tell`)로 가요. 파일을 쓸 수 없게 하려고 그림을 JSON 글로 주는 `draw --json`을 더했어요. 토큰을 따로 둔 것은 도우미가 에이전트 이름으로 `send`·`stop`·병합 요청 같은 일을 하지 못하게 하려는 것이에요.
- 2026-12-11 (이슈 #73): 도우미가 전체 `maestro help`(약 20KB) 대신 `maestro guide draw`와 그리기 명령 도움말(합쳐 약 8KB)을 읽고, 그린 뒤 캔버스를 다시 읽지 않게 했어요. 호출과 토큰을 줄이려는 것이에요.
