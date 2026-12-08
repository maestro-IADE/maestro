---
title: CLI 뷰
area: agents
status: done
files: [src/nodes/XTerm.tsx, src/nodes/termKeys.ts, src-tauri/src/termio.rs, scripts/term-keys-check.ts, src/nodes/AgentNode.tsx, src/settingsMigrate.ts, src/agentActions.ts, src-tauri/src/agent.rs, src-tauri/src/main.rs, src-tauri/src/pty.rs, src-tauri/src/stream.rs, src-tauri/src/tui_wait.rs]
related: [features/agents/codex.md, features/agents/chat-runtime.md, architecture/agent-runtime.md, features/agents/chat-view.md, features/agents/approvals.md]
updated: 2026-12-08
---

# CLI 뷰

## 요약

CLI 뷰(화면 글로는 "터미널")는 에이전트의 실제 터미널 화면을 xterm.js로 그대로 보여 줘요. 채팅 뷰와 같은 프로세스예요. 키 입력은 PTY로 바로 가요. 색은 트루컬러로 나와요. 설정의 에이전트 보기를 터미널로 두면 모든 에이전트가, 헤더 아이콘이나 메뉴로 고르면 그 에이전트만 잠시 이 보기로 보여요. → [채팅 뷰](chat-view.md)

## 동작

- 실제 Claude Code/Antigravity/Codex TUI가 그대로 보이고, 직접 타이핑할 수 있어요. Codex의 시작 화면, 보내기, 준비 판단은 → [Codex](codex.md)
- Claude Code는 늘 클래식 화면으로 떠요(`CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN=1`). 전체 화면 렌더러가 기본인 설치에서도 마찬가지예요. Maestro가 화면을 읽는 규칙(입력창, 신뢰 창, 경고 창, 시작 창)을 모두 클래식 화면으로 확인했기 때문이에요. → [에이전트 실행 방식](../../architecture/agent-runtime.md)
- 블록이나 창 크기를 바꾸면 터미널 크기도 맞춰 바뀌어요.
- 에이전트가 다시 시작되면(종료 뒤 재개, 다시 시도) 터미널을 지우고 새 프로세스의 화면부터 그려요. 예전에는 새 프로세스의 `seq`가 0부터 다시 세어져서, 이전 출력 길이를 넘을 때까지 새 출력이 안 보였어요.
- 스크롤바는 앱 테마에 맞춰 얇게 다듬었어요.
- **키와 붙여넣기(Orca와 같아요):** 에이전트 터미널, 터미널 탭, 설치 터미널 모두 같아요(`termKeys.ts`).
  - Shift+Enter는 줄바꿈이에요. `ESC CR`(Alt+Enter)을 보내서 Claude Code·Codex는 새 줄로, 셸은 그대로 받아요. 한글을 조합하는 중의 Enter는 입력기(IME)가 먼저 써요.
  - Ctrl+Enter는 에이전트 터미널에서만 CSI-u(`ESC [13;5u`)로 보내요. Claude가 ConPTY에서 Ctrl+Enter로 읽는 형식이에요. 터미널 탭에서는 xterm 기본(Enter)이에요.
  - Ctrl+C는 글을 골라 두었으면 복사하고 선택을 풀어요. 고른 게 없으면 그대로 Ctrl+C(에이전트 멈춤)예요.
  - Ctrl+V, Ctrl+Shift+V, Shift+Insert는 붙여넣기예요. 브라우저의 붙여넣기라서 xterm이 괄호 붙여넣기(bracketed paste)로 보내요. Claude는 여러 줄을 한 덩어리로 받아요.
  - 글 없이 이미지만 있는 클립보드(스크린샷)를 붙여 넣으면 임시 폴더(`%TEMP%\maestro-paste`)에 저장하고 그 경로를 넣어요. Claude는 이미지 경로를 첨부로 받아요(`[Image #1]`). 하루 지난 이미지는 다음 저장 때 지워요.
  - macOS는 ⌘C·⌘V가 xterm의 것이고, Ctrl+V는 에이전트에게 그대로 가요(Claude의 이미지 붙여넣기 키).
- **끌어놓기:** 오른쪽 파일 트리에서 파일을 끌어 터미널에 놓으면 경로를 넣어요. 터미널 폴더 아래면 상대 경로, 아니면 전체 경로예요. 공백이나 셸 기호가 있으면 따옴표로 감싸요. 탐색기에서 끌어온 이미지는 붙여넣기처럼 저장한 사본의 경로를 넣어요. 웹뷰는 OS 파일의 실제 위치를 모르기 때문이에요. 이미지가 아닌 OS 파일은 넣지 않고 "밖에서 끌어온 파일은 이미지만 넣을 수 있어요"를 띄워요.
- **찾기:** Ctrl+F(⌘F)를 누르면 오른쪽 위에 찾기 칸이 떠요. Enter는 다음, Shift+Enter는 이전, Esc는 닫기예요. 골라 둔 글이 있으면 그 첫 줄로 시작해요. readline의 Ctrl+F(커서 오른쪽)는 → 키로 하면 돼요.
- **링크:** 웹 주소는 Ctrl+클릭(⌘클릭)으로 그 워크트리의 유틸 패널 웹에서 열려요(→ [웹](../ui/web-panel.md)). Ctrl+Shift+클릭이나 따로 뗀 창에서는 기본 브라우저예요.
- **글자 폭:** 이모지 같은 글자의 폭을 Unicode 11 표로 세요(Orca와 같아요).
- 터미널이 자기 선택지로 답을 기다리는 동안(채팅 뷰가 잠겨 있을 때) 여기서 Enter, 숫자(1–9), Esc, Ctrl+C를 치면 그 상태가 풀리고 채팅 입력창이 다시 열려요. 화살표로 고르는 건 상태를 바꾸지 않아요. → [승인](approvals.md)

- **채팅 런타임과 전환(Claude Code):** 채팅 뷰가 ACP로 돌고 있으면 터미널이 없어요(`pty_snapshot`의 `terminal: false`). 헤더의 터미널 아이콘(`SquareTerminal`)을 누르면 ACP를 끝내고 같은 세션을 `claude --resume <id>`로 띄운 뒤 보기가 바뀌어요(턴 중이면 헤더에 "턴이 끝나면 전환돼요 · 지금 중단하고 전환"). CLI 뷰가 그냥 뜰 때는(앱을 다시 켰을 때, 멀리서 다시 확대했을 때 등) 꺼져 있던 에이전트만 터미널로 띄우고(`start_view(.., "cli")`), 채팅이 쥐고 있는 대화는 가져가지 않아요: "지금은 채팅이 대화를 쓰고 있어요 · 터미널로 넘기기" 띠가 떠요. 설정의 에이전트 보기를 터미널로 바꿨을 때나 사이드바 메뉴로 터미널을 골랐을 때도 이 띠로 옮겨요. 띠의 "터미널로 넘기기"나 헤더 아이콘이 턴을 기다리는 동안(백엔드가 기다림을 알렸을 때만, `agent://switch`) 터미널 위에 "채팅의 턴이 끝나면 터미널로 넘겨요 · 지금 중단하고 전환" 띠가 보여요. 터미널이 늦게 뜨는 것만으로는 띠가 없어요(채팅 런타임 없이 터미널로만 도는 에이전트도 마찬가지). 기다리는 동안 채팅 런타임이 꺼지면 기다림을 그만두고 바로 터미널로 띄워요. 그때 터미널에 친 글은 가지 않아요(`pty_write`가 거절). 채팅으로 돌아가면 TUI를 끝내고 ACP `session/load`로 다시 열어요. 보기는 에이전트마다 기억하지 않아요: 다음 시작은 앱의 에이전트 보기를 따라요(예전의 `lastView`는 읽지 않아요). → [채팅 런타임](chat-runtime.md)
- **잠시 터미널로 보는 중:** 에이전트 보기가 채팅인데 이 에이전트만 터미널로 보고 있으면 보기 전환 아이콘(채팅으로 돌아가기) 모서리에 강조색 점이 있고, 툴팁이 "이 에이전트만 잠시 터미널로 보고 있어요"를 더해요. 2026-12-07까지는 터미널 위에 28px 띠가 있었어요 → [채팅 뷰](chat-view.md) 결정 기록.

## 구현

- `XTerm({ root?, path, start?, takeOver? })`(XTerm.tsx)
  - `start`: PTY가 있게 해요(기본 `ensure_agent`). 채팅 런타임이 있는 에이전트는 `AgentPanel`이 `start_view(.., "cli")`(꺼져 있을 때만 띄움, 돌고 있는 대화는 그대로)를 넘겨요. 기다리는 띠는 시간이 아니라 스토어의 `switchPending === "cli"`(`agent://switch`)로 보여요.
  - `takeOver`: 있으면 띠를 써요. `pty_snapshot.terminal === false`이거나 `agent://runtime`이 `"acp"`를 알리면 "터미널로 넘기기" 띠, `"pty"`면 띠를 내려요(새 터미널 출력은 epoch로 다시 그려요). 띠의 버튼은 헤더 토글과 같은 전환(`useRuntimeSwitch`)이고, "지금 중단하고 전환"은 `stop_agent`예요.
  - 처음에는 `pty_snapshot`으로 지금까지의 출력과 `epoch`를 받아 그려요.
  - 그 뒤로는 `pty://data` 이벤트를 같은 epoch면 `seq`로 걸러서 이어 그려요. 옛 epoch는 버려요.
  - 더 새 epoch가 오면 `term.reset()` 뒤 그 이벤트를 줄 세우고 `pty_snapshot`을 다시 받아요(`resync`). 새 프로세스가 아직 등록되기 전이면 100ms씩 최대 20번 다시 물어요. 그다음 줄 세운 이벤트를 다시 걸러 그리고 `pty_resize`를 보내요. 에이전트를 다시 띄우지는 않아요(`ensure` 안 함).
  - 새 PTY는 시작하자마자 빈 배치(`seq: 0`)를 보내서 이 과정이 바로 일어나요(pty.rs `PtyRuntime::start`).
- 입력은 `pty_write`로, 크기 변경은 `@xterm/addon-fit` 뒤 `pty_resize`로 보내요.
- `XTerm`의 `agent`(에이전트 터미널: Ctrl+Enter를 CSI-u로)와 `cwd`(끌어놓은 파일을 상대 경로로 쓸 폴더). `AgentPanel`은 둘 다, 터미널 탭은 `cwd`만 넘겨요.
- 키는 `attachCustomKeyEventHandler`에서 `keyAction`(termKeys.ts)으로 정해요. 보낼 바이트는 `pty_write`로 직접, 복사는 `navigator.clipboard`, 붙여넣기는 xterm에 맡겨요(`false`를 돌려 ^V를 막고 브라우저가 붙여 넣게).
- 이미지는 `paste`(캡처 단계, 글이 없을 때만)와 `drop`에서 `save_paste_image`로 저장하고 `term.paste(경로)`로 넣어요. 파일 트리는 `FULL_MIME`(RightPanel.tsx)으로 전체 경로를 실어 보내요.
- 애드온: `@xterm/addon-search`(찾기), `@xterm/addon-web-links`(링크, `open_link`), `@xterm/addon-unicode11`(`allowProposedApi`).
- 시험: `scripts/term-keys-check.ts`(`npm test`)가 키, 끌어놓은 경로, 따옴표를 확인해요. `termio.rs`의 시험이 이미지 저장과 http(s)만 여는 것을 확인해요.
- xterm이 내는 커서 위치 응답(CPR)은 버려요. 백엔드가 이미 답하기 때문이에요. → [에이전트 실행 방식](../../architecture/agent-runtime.md)
- 글꼴은 `Cascadia Mono, Consolas, monospace`예요.
- 설정 창의 설치·로그인 터미널도 같은 컴포넌트를 써요. 이때 키는 `setup:<id>`예요. → [CLI 설치](cli-install.md)

## 결정 기록

- 2026-12-01 (사용자: Orca와 Maestro 비교 뒤 먼저 맞출 것으로 "터미널 입력부터"): 터미널 입력을 Orca 터미널과 같게 했어요. Shift+Enter가 보내기가 되고, Ctrl+V가 ^V가 되고, Ctrl+C가 선택이 있어도 에이전트를 멈추던 것이 Orca·Windows Terminal에서 넘어온 사람에게 가장 먼저 걸리는 차이였어요. Shift+Enter는 Orca가 kitty 키보드를 안 쓰는 TUI에 보내는 `ESC CR`, Ctrl+Enter는 Orca가 Claude에 보내는 CSI-u예요. Ctrl+F도 Orca 기본(`Mod+F`)을 따랐어요. 이미지 붙여넣기는 Orca처럼 임시 파일 경로를 넣어요(Claude가 경로를 이미지로 받아요). OS에서 끈 파일의 경로는 웹뷰가 주지 않아서 이미지만 사본으로 받아요. Tauri의 끌어놓기를 켜면 경로를 받지만 Windows에서 앱 안의 HTML 끌어놓기(파일 트리, 탭)가 깨져요.

- 2026-11-30 (사용자: "고쳐줘", 다른 권한 모드에서 시작 창에 첫 지시가 들어가는 문제): Claude Code를 클래식 화면으로 띄워요. 전체 화면 렌더러는 화면을 순서대로 다시 그리지 않아서, 입력창 뒤에 옛 줄이 다시 그려지면 Maestro가 입력창을 놓치거나 시작 창으로 잘못 볼 수 있다는 리뷰가 있었어요. Claude 실행 파일의 설명대로 이 변수가 언제나 클래식 화면을 쓰게 해요. → [에이전트 실행 방식](../../architecture/agent-runtime.md)
- 2026-11-13 (UI 구조 재구성 단계 12): 보기 이름을 화면 글에서 "터미널"로 통일하고 띠 문구를 "터미널로 넘기기", "채팅의 턴이 끝나면 터미널로 넘겨요"로 바꿨어요. 잠시 터미널로 보는 에이전트에는 돌아가는 띠를 뒀어요(예외가 보이지 않으면 "왜 이것만 터미널이지"가 남아요). 백엔드가 마지막 보기(`lastView`)를 기억해 다음 시작을 터미널로 하던 것은 끊었어요.
- **색이 안 나오던 문제:** Maestro를 Claude Code 안에서 실행하면 `NO_COLOR`와 `CLAUDE_CODE_*` 환경 변수를 물려받아 흰 글자만 나왔어요. 이 변수들을 지우고 `COLORTERM=truecolor`를 넣어 고쳤어요.
