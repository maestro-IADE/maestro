---
title: 백그라운드 데몬 직접 확인 방법
area: architecture
status: done
files: [src-tauri/src/daemon.rs, src-tauri/src/daemon_link.rs, src-tauri/src/daemon_update.rs, src-tauri/src/runtime_host.rs, src-tauri/src/bin/maestro-cli.rs, src/settings/GeneralSection.tsx, src/settings/AboutSection.tsx]
related: [architecture/daemon.md, architecture/daemon-update.md, architecture/daemon-approvals.md, features/agents/approvals.md]
updated: 2026-12-12
---

# 백그라운드 데몬 직접 확인 방법

## 요약

실제 앱으로 데몬(#72)을 손으로 확인하는 순서예요. 터미널이 앱을 닫아도 이어지는지, 채팅 에이전트가 앱을 닫아도 일하는지(`MAESTRO_HOSTED_RUNTIMES=1`), 완전히 끝내기, 데몬 다시 시작, 승인 카드를 차례로 봐요. 각 단계는 할 일, 기대하는 것, 안 되면 볼 곳 순서예요. 구조와 결정은 [daemon.md](daemon.md)에 있어요.

## 동작

### 준비

- 설치된 Maestro는 먼저 끄세요. 설치본과 dev 빌드는 같은 `~/.maestro`를 써서, 서로의 데몬을 믿지 않아요([daemon.md](daemon.md)의 "두 Maestro").
- `maestro` 명령은 앱이 시작할 때 `~/.maestro/bin`에 둬요. PATH에 없으면 전체 경로로 불러요.
  - Windows(PowerShell): `& "$env:USERPROFILE\.maestro\bin\maestro.exe" daemon status`
  - macOS: `~/.maestro/bin/maestro daemon status`
  - 아래에서는 줄여서 `maestro daemon status`라고 써요.
- 데몬 로그: `~/.maestro/daemon.log`(Windows: `%USERPROFILE%\.maestro\daemon.log`). 앱 쪽 메시지(`[maestro] daemon: …`)는 `npm run tauri dev`를 띄운 터미널에 나와요.
- 닫았다 다시 여는 사이에 Rust 코드(`src-tauri/`)를 바꾸지 마세요. 다시 빌드되면 다른 빌드라서, 새 앱은 옛 데몬을 믿지 않고 남은 터미널을 넘겨받지 않아요(5단계 4번).
- 마지막으로, 이미 떠 있는 데몬을 정리해요: `maestro daemon stop`(또는 그 데몬을 띄운 빌드에서 설정 → 일반 → `완전히 끝내기`). 어제의 dev 빌드나 다른 빌드가 띄운 데몬이 남아 있으면 오늘 빌드는 그 데몬을 믿지 않아요. 남은 터미널이나 호스트 때문에 바쁘면 바꾸지도 않아서, 1~3단계가 모두 앱 안에서 돌아요(`app connected`도, 넘겨받기도 보이지 않아요).
  - `maestro`가 `MAESTRO_URL 가 없어요. …`라고 하면 `~/.maestro/bin`의 것이 데몬 이전 버전이에요. dev 앱을 한 번 띄워 새 CLI를 깔게 한 뒤(`npm run tauri dev`), 앱을 끄고 `maestro daemon stop`을 하고 다시 시작해요.

### 1. dev 빌드를 띄우고 데몬 확인

- **할 일**: 레포 폴더에서 `npm run tauri dev`를 실행해요. 이 명령이 `maestro-cli`도 함께 빌드해요(`tauri.conf.json`의 `beforeDevCommand`). 창이 뜨면 다른 터미널에서 `maestro daemon status`를 실행해요. 앱에서는 설정 → 정보의 `데몬 v…` 줄을 봐요.
- **기대**: `status`가 `"running":true`가 든 JSON을 내고 종료 코드 0이에요. 키는 알파벳 순서예요: `{"clients":…,"log":"…daemon.log","pid":…,"port":…,"protocol":…,"ptys":…,"running":true,"startedAt":…,"version":"…"}`. 설정 → 정보는 "앱과 같은 버전이에요"예요. `daemon.log`에 `app connected (app …, daemon …)`가 있어요.
- **안 되면**: `status`가 `{"running":false}`(종료 코드 3)이면 `daemon.log`와 dev 터미널의 `[maestro] daemon:` 줄을 봐요. "maestro-cli not found next to the app"이면 `maestro-cli`가 빌드되지 않은 거예요. `MAESTRO_NO_DAEMON=1`이 켜져 있지 않은지도 봐요. 설정 → 정보가 "꺼져 있어요"이면 그 경우예요.

### 2. 터미널이 앱을 닫아도 이어지는지

- **할 일**:
  1. 사이드바에서 터미널을 하나 열고(`터미널 열기`), 오래 걸리는 명령을 띄워요(예: Windows `ping -n 60 127.0.0.1`, macOS `ping -c 60 127.0.0.1`).
  2. 에이전트 하나를 터미널로 보도록 바꾸고(에이전트 헤더의 아이콘, 툴팁 "이 에이전트만 터미널로 보기", 또는 에이전트 메뉴의 `터미널로 보기`), 일을 하나 시켜요.
  3. 창을 닫아 앱을 끄고, 10초 넘게 기다린 뒤 `maestro daemon status`를 봐요.
  4. `npm run tauri dev`로 다시 열고, 그 터미널 탭과 에이전트를 열어요.
- **기대**: 닫혀 있는 동안 `status`의 `ptys`가 0보다 커요. 다시 열면 같은 터미널(같은 프로세스)에 닫혀 있던 동안의 출력이 이어서 보이고, 입력도 돼요. 에이전트는 채팅이 아니라 터미널로 열리고, 그 터미널에 다시 붙어요. `daemon.log`에 `… taken over by a reopened app`가 있어요.
- **안 되면**: 새 터미널이 떴다면 `daemon.log`에서 그 시각의 `app connected`와 `taken over`를 봐요. 다시 빌드됐다면 dev 터미널에 `[maestro] daemon: …maestro.exe은(는) 이 앱의 데몬이 아니에요`가 나와요(버전 번호가 같아서 설정 → 정보는 "앱과 같은 버전이에요"예요). 준비의 데몬 정리도 했는지 봐요.

### 3. 채팅 에이전트가 앱을 닫아도 일하는지(`MAESTRO_HOSTED_RUNTIMES=1`)

- **할 일**:
  1. 앱을 끄고, 이 변수를 켠 셸에서 다시 띄워요. **다시 열 때도 같은 셸에서 켠 채로** 띄워요.
     - Windows PowerShell: `$env:MAESTRO_HOSTED_RUNTIMES = "1"; npm run tauri dev`
     - Windows cmd: `set MAESTRO_HOSTED_RUNTIMES=1` 다음 `npm run tauri dev`
     - macOS(zsh): `MAESTRO_HOSTED_RUNTIMES=1 npm run tauri dev`
  2. 채팅으로 보는 Claude Code 에이전트와 Codex 에이전트에 1~2분 걸리는 일을 시켜요(예: "이 폴더의 파일을 하나씩 읽고 요약해 줘").
  3. 일하는 도중에 창을 닫아 앱을 꺼요. 1분쯤 기다려요.
  4. 같은 셸에서 다시 띄워요. 에이전트를 열지 않고 사이드바를 먼저 봐요.
- **기대**: 닫혀 있는 동안 작업 관리자(활동 모니터)에 `maestro-host`가 보이고, `status`의 `ptys`에 함께 세져요. 다시 열면 에이전트를 열기 전에 그 에이전트가 일하는 상태로 보여요. 열면 대화가 끊긴 데 없이 이어지고, 닫혀 있던 동안 한 일(도구 호출, 답)이 보여요. `daemon.log`에 `host:<워크트리 경로>: taken over at start`가 있어요. 닫혀 있는 동안 에이전트가 권한을 물었다면, 다시 열었을 때 승인 카드로 떠요.
- **안 되면**:
  - `daemon.log`에 `no runtime host (…), the runtime runs in the app`가 있으면 호스트 사본(`~/.maestro/daemon/<버전>/maestro-host`)을 두지 못한 거예요(디스크, 백신).
  - `not taken over (…)`가 있으면 그 이유를 봐요.
  - 변수가 꺼진 채 다시 열었다면 "제약과 알려진 문제"를 봐요.

### 4. 완전히 끝내기

- **할 일**: 터미널과 채팅 에이전트가 도는 상태에서 설정 → 일반 → `완전히 끝내기`를 누르고, 확인 창에서 다시 `완전히 끝내기`를 눌러요. 그다음 `maestro daemon status`를 실행해요.
- **기대**: 앱이 꺼지고 `status`가 `{"running":false}`(종료 코드 3)예요. 작업 관리자에 `maestro`(데몬), `maestro-host`, 에이전트 프로세스가 남지 않아요. 다시 열면 남은 터미널 없이 새로 시작해요.
- **안 되면**: 남은 프로세스가 있으면 `maestro daemon stop`으로 데몬과 그 프로세스를 모두 끝내요(`{"stopped":true}`). `daemon.log`의 마지막 줄들을 봐요.

### 5. 데몬 상태와 다시 시작

- **할 일**:
  1. 터미널 하나를 돌려 둔 채 `maestro daemon restart`를 실행하고 종료 코드를 봐요(PowerShell `$LASTEXITCODE`, macOS `echo $?`).
  2. `maestro daemon restart --when-idle`를 실행하고, 그 터미널을 끝내요. 열린 에이전트도 모두 꺼요(바쁨에는 데몬에서 도는 채팅 런타임과 에이전트 CLI도 세져요). 에이전트가 하나도 없는 프로젝트에서 해 보면 쉬워요.
  3. 다시 바쁘게 만든 뒤 `maestro daemon restart --force`를 실행해요.
  4. (업데이트 흉내) 터미널을 돌려 둔 채 앱을 닫고, Rust 코드를 조금 바꿔 다시 빌드해 열어요.
- **기대**:
  1. 바쁜 데몬은 다시 시작하지 않고 `{"busy":N,"note":"일하는 중이에요. --force로 바로, --when-idle로 쉬면 다시 시작해요"}`, 종료 코드 4예요.
  2. `--when-idle`은 바로 돌아오고, 데몬에서 도는 것이 모두 끝나면 데몬이 바뀌어요(`status`의 `pid`가 달라져요). 에이전트가 하나라도 열려 있으면 바뀌지 않아요.
  3. `--force`는 바로 다시 시작해서 돌던 터미널이 끝나요.
  4. 새 앱은 옛 데몬을 믿지 않고 앱 안에서 돌아요. 같은 버전의 다른 빌드라서 dev 터미널에 `[maestro] daemon: …\daemon\<버전>\maestro.exe은(는) 이 앱의 데몬이 아니에요`(macOS는 `…/daemon/<버전>/maestro…`)가 나와요. 설정 → 정보는 "앱과 같은 버전이에요"라고만 나와요. 옛 데몬에서 도는 것(터미널, 채팅 런타임)이 모두 끝나고 붙은 앱이 없으면, 링크가 다시 시도할 때(간격은 길면 60초) 새 빌드로 바뀌어요(`status`의 `pid`가 달라져요). 옛 데몬의 터미널은 새 앱이 넘겨받지 않아요(알려진 한계, [daemon-update.md](daemon-update.md)).
     - 버전 번호가 다른 실제 업데이트라면 다르게 보여요. dev 터미널에 `데몬 …을 다시 시작해야 해요. 일이 끝나면 바뀌어요 (N개 진행 중)`이 나오고, `daemon.log`에 `restart when idle asked`가 남아요. 설정 → 정보는 "이전 버전 데몬에서 터미널 N개가 돌아요 · 끝나면 바뀌어요"처럼 나와요.
- **안 되면**: 데몬이 바뀌지 않으면 `maestro daemon status`의 `ptys`(0이어야 해요)와 `clients`를 봐요. `daemon.log`에서 그 시각의 줄들을 봐요(실제 업데이트라면 `restart when idle asked`).

### 6. 승인 카드(데몬을 쓸 때와 안 쓸 때)

- **할 일**:
  1. 권한이 `매번 묻기`인 Claude Code 에이전트를 만들어요(새 에이전트 창의 권한, 또는 설정 → 에이전트 → 새 에이전트의 권한). 파일을 하나 만들라고 시켜요.
  2. 뜬 승인 카드에서 `허용`을 누르고, 한 번 더 시켜 `거부`도 눌러 봐요.
  3. 앱을 `완전히 끝내기`로 끄고, `MAESTRO_NO_DAEMON=1`로 다시 띄워 1~2를 되풀이해요.
     - Windows PowerShell: `$env:MAESTRO_NO_DAEMON = "1"; npm run tauri dev`
     - macOS: `MAESTRO_NO_DAEMON=1 npm run tauri dev`
- **기대**: 두 경우 모두 승인 카드가 뜨고, `허용`이면 파일이 생기고 `거부`면 에이전트가 거부를 알고 멈추거나 다른 길을 찾아요. 데몬을 쓸 때 승인 요청은 데몬의 장부에도 올라가요([daemon-approvals.md](daemon-approvals.md)). 화면에서는 차이가 없어야 해요. `MAESTRO_NO_DAEMON=1`일 때 설정 → 정보의 데몬 줄은 "꺼져 있어요"예요.
- **안 되면**: [daemon-approvals.md](daemon-approvals.md)의 동작과 비교하고, `daemon.log`를 봐요.

### 문제가 있으면 끄는 법

- 채팅 에이전트를 데몬 호스트에서 돌리지 않기: `MAESTRO_HOSTED_RUNTIMES`를 지우고 띄워요(PowerShell `Remove-Item Env:MAESTRO_HOSTED_RUNTIMES`, cmd `set MAESTRO_HOSTED_RUNTIMES=`, macOS는 그 변수 없이 실행). 기본은 꺼져 있어요.
- 데몬을 아예 쓰지 않기: `MAESTRO_NO_DAEMON=1`로 띄워요. 터미널과 런타임이 모두 앱 안에서 돌고, 앱을 닫으면 끝나요.
- 이미 도는 데몬과 그 프로세스를 멈추기: 설정 → 일반 → `완전히 끝내기`, 또는 `maestro daemon stop`.

### 보고할 때 붙일 것

- 몇 단계의 무엇이 기대와 달랐는지, 그때 시각.
- `~/.maestro/daemon.log`(앞선 것은 `daemon.log.1`), `maestro daemon status`의 출력과 종료 코드.
- `npm run tauri dev` 터미널의 `[maestro] daemon:` 줄.
- 켠 환경 변수(`MAESTRO_HOSTED_RUNTIMES`, `MAESTRO_NO_DAEMON`)와 OS.

## 제약과 알려진 문제

- `MAESTRO_HOSTED_RUNTIMES=1`로 닫은 뒤 **변수 없이** 다시 열면, 남은 호스트는 넘겨받지도 끝내지도 않아요. 그 에이전트를 열면 앱 안에서 새 채팅 런타임이 떠서, 호스트와 같은 대화를 함께 쓸 수 있어요. 확인할 때는 다시 열 때도 변수를 켜거나, 먼저 `완전히 끝내기`로 끄세요.
- 업데이트(다른 빌드) 뒤에는 옛 데몬의 터미널과 호스트를 넘겨받지 않아요. 그것들이 끝나면 데몬이 바뀌어요.
- 이 체크리스트는 코드에서 명령·문구·경로를 확인해 썼어요. 실제 앱으로 끝까지 따라 해 보지는 않았어요(이 문서가 그 확인을 위한 것이에요).
