---
title: 데스크톱 앱 사용 (computer use)
area: agents
status: partial
files: [src-tauri/src/screen.rs, src/toolPreview.ts, scripts/tool-preview-check.ts, src-tauri/src/control.rs, src-tauri/src/approval.rs, src-tauri/src/main.rs, src-tauri/Cargo.toml, src/nodes/ToolDiff.tsx, src/attention.ts]
related: [features/agents/approvals.md, features/orchestration/maestro-cli.md, features/ui/web-panel.md, architecture/local-server.md]
updated: 2026-12-11
---

# 데스크톱 앱 사용 (computer use)

## 요약

에이전트가 `maestro screen` 명령으로 데스크톱 화면을 캡처하고, 클릭하고, 글을 써요(이슈 #53). 캡처는 PNG 파일로 남고 에이전트가 그 파일을 읽어서 화면을 봐요. 클릭과 입력은 **한 번마다 사용자의 승인 카드**를 거쳐요. 에이전트의 권한 모드(승인 건너뛰기, auto)와 상관없어요. 지금은 Windows만 돼요.

## 동작

- `maestro screen shot [--file 경로.png]`: 모든 모니터를 합친 화면 전체를 PNG로 저장해요. 경로가 없으면 `~/.maestro/shots/screen-<시각>.png`, 상대 경로는 에이전트 폴더 기준이에요. 답: `file`, `width`, `height`, `note`.
- `maestro screen click --x 픽셀 --y 픽셀 [--button left|right|double]`: shot 그림의 그 픽셀 자리를 클릭해요. 그림 밖이면 오류예요.
- `maestro screen type --text 글 [--enter true]`: 지금 앞에 있는 창에 글을 써요. 한글·이모지도 글자 그대로 들어가요(자판 배치와 상관없음). 글 속 줄바꿈은 Enter예요. 보통 먼저 click으로 그 창의 입력칸을 눌러 둬요.
- **승인 카드:** click·type마다 그 에이전트에 "화면 클릭" / "화면 입력" 카드가 떠요.
  - 두 카드 모두 창 제목과 그 창 **프로그램의 전체 경로**(예: `C:\Windows\System32\notepad.exe`)를 보여요. 제목은 창이 마음대로 정하고, 파일 이름은 사본이 아무렇게나 가질 수 있어서 경로까지 보여요.
  - 경고(빨간 ⚠): Windows·Program Files 밖의 프로그램(`%TEMP%`, 워크트리 안 같은 곳), 파일 이름이 원래 이름(버전 정보의 OriginalFilename)과 다를 때, 입력에 Enter가 들어갈 때(`--enter`나 글 속 줄바꿈: "보내면 실행될 수 있어요").
    - '밖'의 기준: `Program Files` 들과 `C:\Windows\System32`·`SysWOW64` 아래만 믿어요(Windows 폴더 전체나 그 바로 안의 파일은 아니에요: `explorer.exe`도 경고가 붙어요). 그 안에서도 사용자가 쓸 수 있는 폴더(`C:\Windows\Temp`, `Tasks`, `System32\spool`, `System32\Tasks`, `com\dmp`, `FxsTmp`, `catroot2` 등)는 믿지 않아요.
  - 클릭 카드: 좌표, 버튼, 그 자리 주변 그림(360×240)에 빨간 동그라미로 누를 곳.
  - 입력 카드: 쓸 글(끝에 Enter면 ⏎)과 줄 수·글자 수. 12줄이 넘으면 잘라 보이고 끝에 '…(N줄 더)'를 붙여요(누르면 나머지가 펼쳐져요). 그리고 그 창의 왼쪽 위 그림(640×400까지).
  - 버튼은 허용·거부뿐이에요. "항상 허용"과 "터미널에서 답하기"는 없어요.
  - 거부하거나 3분 안에 답이 없으면 아무것도 하지 않고 오류로 답해요.
- **안전장치:**
  - Maestro 자기 창에는 클릭·입력을 하지 않아요(에이전트가 자기 승인 카드를 누를 수 없게).
  - 글에 줄바꿈·탭 말고 제어 문자(U+0000–001F: 백스페이스, Esc, 홀로 쓴 `\r` 등, DEL, U+0080–009F)나 보이지 않는 서식 문자(방향 바꾸기 U+200E·200F·U+202A–202E·U+2066–2069, 폭 없는 문자 U+200B–200D·U+2060·BOM(U+FEFF) 등, 유니코드 서식 문자(Cf) 전부)가 있거나, 한 글자에 결합 문자가 4개보다 많이 붙어 있으면(위아래 줄을 덮어 가릴 수 있어서) 카드도 띄우지 않고 오류로 답해요. 카드에 보이는 글이 그대로 들어가게 하려는 거예요.
  - 터미널·셸 창에는 클릭·입력을 하지 않아요. 카드도 띄우지 않고 오류로 답해요. 제목이 아니라 아래 셋으로 가려요.
    - 맨 위 창만이 아니라 그 자리(클릭)나 키보드 초점(입력, `GetGUIThreadInfo`)의 창부터 맨 위 창까지 모두 봐요. 평범한 창 안에 콘솔 창을 자식으로 넣어도(SetParent) 막혀요.
    - 창 클래스: 콘솔·터미널 창(`ConsoleWindowClass`, `CASCADIA_HOSTING_WINDOW_CLASS`, `PseudoConsoleWindow`, `mintty`, `VirtualConsoleClass`, WezTerm). 어떤 프로그램이 띄웠든 막혀요.
    - 프로그램 파일 이름과 원래 이름(OriginalFilename): cmd, PowerShell, pwsh, Windows Terminal, conhost, bash, WSL, mintty, Alacritty, WezTerm, PuTTY 등. 이름을 바꾼 사본(`%TEMP%\notepad.exe`로 복사한 cmd.exe)도 원래 이름이 `Cmd.Exe`라 막혀요.
    - 프로그램을 읽지 못한 창(권한이 더 높은 프로세스 등).
  - 클릭: 허용하면 카드에 보인 창(카드를 띄울 때 그 자리에 있던 창)을 먼저 앞으로 가져와요. 그 창이 닫혔거나 앞으로 오지 않거나, 그 뒤에도 그 자리가 다른 창에 가려져 있으면 클릭하지 않아요. 그다음 그 자리 주변(120×80)을 다시 캡처해 카드에 보인 그림과 견줘요. 화소의 3%를 넘게 달라졌으면(페이지·탭·앱 화면이 바뀜) 클릭하지 않아요. 허용한 뒤 가상 화면(원점·크기)을 다시 읽어 카드 때와 다르면(모니터를 꽂거나 빼거나 해상도를 바꿈) '화면 구성이 바뀌었어요' 오류로 답하고 클릭하지 않아요.
  - 입력: 허용한 뒤 카드에 보인 창을 다시 앞으로 가져와요. 그 창이 닫혔거나 앞으로 오지 않으면 쓰지 않아요. 그 뒤 키보드 초점이 있는 창이 그 창 안에 있는지 다시 봐요. 키보드 초점을 알아내지 못하면(`GetGUIThreadInfo` 실패) '글이 들어갈 곳을 알 수 없어서' 오류로 쓰지 않아요. 초점이 아예 없으면 키가 앞의 창으로 가므로 그 창을 봐요.
  - 캡처와 입력은 한 번에 하나씩만 돌아요. 카드를 기다리는 동안에는 잡지 않아서 다른 에이전트의 shot은 그동안에도 돼요.
- **macOS·Linux:** "아직 Windows에서만 돼요" 오류로 답해요.

## 구현

- `src-tauri/src/screen.rs`: `handle(app, agent, folder, what, input)`. `control.rs`의 `screen/…` 라우트가 불러요.
  - 캡처: GDI `BitBlt`(가상 화면 `SM_XVIRTUALSCREEN` 등) → `GetDIBits` → BGRA를 RGBA로 → `png` 크레이트.
  - 좌표: shot 픽셀 `(x, y)` → 데스크톱 `(left + x, top + y)`(`to_desk`) → `SendInput` 절대 좌표 0..65535(`normalize`, `MOUSEEVENTF_VIRTUALDESK`). Windows가 `dx × 크기 / 65536`을 버림해 픽셀로 되돌리므로 올림으로 만들어요(한 픽셀 앞으로 가지 않게).
  - 입력: `keys()`가 UTF-16 단위마다 `KEYEVENTF_UNICODE` 누름·뗌, 줄바꿈·`--enter`는 `VK_RETURN`.
  - 창: `WindowFromPoint`→`GetAncestor(GA_ROOT)` 또는 `GetForegroundWindow`, 프로그램 파일은 `OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION)`→`QueryFullProcessImageNameW`. 창 클래스는 `GetClassNameW`, 원래 이름은 `GetFileVersionInfoW`→`VerQueryValueW`(`\StringFileInfo\<언어>\OriginalFilename`, 시스템 파일은 언어 리소스라 `cmd.exe.mui`로 와서 `.mui`를 떼요). `refusal(exe, original, class)`가 막을지 정하고, `warnings(exe, original, trusted, enter)`가 카드 경고를 만들어요(`trusted`: `SystemRoot`, `ProgramFiles`, `ProgramFiles(x86)`, `ProgramW6432`).
  - 허용 뒤 견주기: `grab`(RGBA)으로 카드 그림을 남겨 두고, 허용 뒤 150ms 기다려 다시 `grab`해요. `near`(점 주변 120×80)만 `crop`해서 `same_look`(채널 차이 24 넘는 화소가 3% 이하)으로 견줘요.
  - 승인: `ask()`가 `Approvals::request`(approval.rs)를 직접 불러요. `can_always: false`, `cli_answer: false`, `wait_max: 180초`. `gate()`는 `(Resolution::Allow, Some(Choice::Allow))`일 때만 Ok예요. 입력을 만드는 코드는 모두 `gate(...)?` 뒤에 있어요.
- 카드 화면: `ToolDiff.tsx`의 `ToolInputPreview`가 `isScreenInput`이면 `ScreenPreview`(그림+표시 또는 글)를 보여줘요. `attention.ts`의 `approvalSummary`는 그림 대신 좌표나 글을 써요.
- 테스트(`cargo test screen`): 승인 결과별 gate, 거부 시 무동작, 좌표 해석·변환(왼쪽 모니터가 있는 음수 원점), 카드 그림 영역, 키 입력 만들기, PNG, 셸 판별(클래스·원래 이름·파일 이름, 이름 바꾼 사본, IDE·REPL은 막지 않음, 자식으로 넣은 콘솔), 믿는 폴더(쓰기 가능 폴더 제외), 입력 글의 제어·서식 문자(탭은 허용), 카드 글 자르기(`clipLines`, scripts/tool-preview-check.ts), 카드 경고, 그림 견주기, 창 그림 영역. `original_names_come_from_version_info`는 cmd.exe를 임시 폴더에 notepad.exe로 복사해 원래 이름을 읽어요(파일만, 화면은 안 건드림). 실제 화면 캡처는 `#[ignore]`이고, 실제 클릭·입력 테스트는 없어요.

## 제약과 알려진 문제

- Windows만 돼요.
- 좌표는 물리 픽셀이에요. 앱이 DPI 인식(Tauri 기본 매니페스트)이라 shot 그림과 클릭 좌표가 같아요.
- 관리자 권한 창(UAC)에는 Windows가 입력을 막아요. 그때는 "입력을 보내지 못했어요" 오류예요.
- 키 조합(Ctrl+C 같은)과 스크롤·끌기는 아직 없어요.
- 그림 견주기는 점 주변만 봐요. 그 밖이 바뀌면 알아채지 못해요. 창 제목 줄 근처를 누르면 창이 앞으로 오며 색이 바뀌어 거절될 수 있어요. 그때는 다시 shot 하고 시도해요.
- **막지 못하는 것:** IDE 내장 터미널(VS Code·Cursor 등), REPL(python·node), 실행 대화상자(Win+R), 탐색기 주소창, 작업 관리자의 '새 작업 실행'처럼 쓰면 실행되는 창은 막지 않아요. 목록에 없는 터미널도 그래요. 그때는 카드의 전체 경로와 경고(시스템 폴더 밖, Enter)를 보고 사용자가 판단해요.
- 에이전트가 셸에서 자기 방법(PowerShell 등)으로 화면을 건드리는 것까지는 막지 못해요. 그것은 그 에이전트의 권한 모드가 정해요.

## 결정 기록

- **서식 문자는 범위로, 결합 문자는 4개까지.** 유니코드 범주 표 크레이트를 더하지 않고 유니코드 15의 Cf 범위를 직접 적었어요. 결합 문자는 흔한 블록(Mn·Me)을 범위로 보고, 한 글자에 4개까지 둬요(베트남어·태국어·히브리어 점은 3개 이하).
- **초점을 모르면 쓰지 않는다.** 기본은 거절이에요. 초점이 없다는 답만 앞의 창으로 봐요.
- **제어·서식 문자는 막는다(드러내 보이기가 아니라).** 줄바꿈·탭 말고는 쓸 일이 거의 없고, 카드에서 기호로 바꿔 보여 주면 사용자가 읽고 따져야 해요. 막는 쪽이 단순하고 카드와 결과가 늘 같아요. 카드의 글 칸이 잘릴 때는 '…(N줄 더)'로 숨은 줄이 있다고 늘 보여요.
- **믿는 폴더는 좁게.** `%SystemRoot%` 전체가 아니라 System32·SysWOW64·Program Files·Program Files (x86) 아래만, 그 안의 사용자 쓰기 가능 폴더는 빼요. 놓친 쓰기 가능 폴더가 있어도 결과는 경고 하나가 빠지는 것이고, 셸은 창 클래스·원래 이름으로 따로 막혀요.
- **창 사슬 전체를 본다.** 맨 위 창만 보면 자식으로 넣은 콘솔을 놓쳐서, 실제로 클릭·입력을 받는 창부터 맨 위까지 같은 기준으로 봐요.

- **승인은 Maestro가 직접 묻는다.** 에이전트의 권한 프롬프트(훅·ACP)를 거치지 않고 서버가 `Approvals::request`로 카드를 띄워요. 그래서 승인 건너뛰기·auto 모드, 자식 에이전트, `--here` 도우미 모두 같은 카드를 거쳐요. 그리기 도우미 토큰은 `helper_may`에 `screen/*`가 없어서 아예 못 써요. 카드에 답하는 길은 사용자의 버튼뿐이에요(`answer_approval`).
- **"항상 허용" 없음.** 한 번 허용이 다음 입력으로 이어지지 않게 했어요. 혹시 Always가 와도 gate는 거절해요.
- **시간 초과 3분.** 자는 동안 쌓이지 않게 짧게, 다른 승인(약 10분)보다 짧게 잡았어요.
- **macOS·Linux는 지원 안 함 오류.** 이번 범위는 Windows만이에요(이슈 지시). 나중에 `sys` 모듈만 더하면 돼요.
- **명령은 shot·click·type 셋.** key·scroll·drag는 필요해지면 같은 카드 흐름으로 더해요. 가장 단순하고 되돌리기 쉬운 쪽으로 정했어요.
- **셸·터미널 창은 막는다(경고가 아니라).** 창 제목은 위장할 수 있어서, 허용 한 번이 에이전트의 권한 모드 밖에서 명령이 실행되는 길이 되지 않게 했어요. 셸 명령은 원래 에이전트가 자기 셸로 돌리면 돼서 잃는 것이 없어요. 에이전트의 자식 프로세스인지 가리는 것은 이번에 하지 않았어요(프로세스 트리를 따라가야 해서).
- **이름만이 아니라 창 클래스와 원래 이름으로 막는다. 목록은 셸·터미널까지만.** 파일 이름은 사본으로 바꿀 수 있어서 콘솔 창 클래스와 버전 정보의 OriginalFilename도 견줘요. 쓰면 실행되는 다른 창(IDE 터미널, REPL, 실행 대화상자 등)까지 목록을 늘리면 끝이 없어서 넣지 않았어요. 마지막 방어는 사용자가 보는 카드예요(전체 경로, 시스템 밖·Enter 경고). 이 한계를 알고 정했어요.
- **카드는 전체 경로와 경고를 보인다.** 시스템 폴더 밖의 프로그램, 이름이 바뀐 프로그램, Enter가 들어가는 입력은 막지는 않고 빨간 경고로 알려요. 보통 앱도 사용자 폴더에 깔리기 때문이에요.
- **허용 뒤 다시 견준다.** 창 핸들만 같으면 같은 창 안의 다른 페이지를 누를 수 있어서, 점 주변 그림을 다시 견줘요. 작은 변화(캐럿, 호버 색)는 3%까지 봐줘요.
- **카드 그림은 data URL.** 파일 권한 설정 없이 카드에 바로 보이게, 360×240 정도로 작게 넣었어요.
