---
title: 백그라운드 데몬 (maestro daemon)
area: architecture
status: in-progress
files: [src-tauri/src/daemon.rs, src-tauri/src/daemon_link.rs, src-tauri/src/daemon_pty.rs, src-tauri/src/ptyproc.rs, src-tauri/src/pipeproc.rs, src-tauri/src/proctree.rs, src-tauri/src/acp.rs, src-tauri/src/bin/maestro-cli.rs, src-tauri/src/sink.rs, src-tauri/src/agent.rs, src-tauri/src/pty.rs, src-tauri/src/tui_wait.rs, src-tauri/src/stream.rs]
related: [architecture/daemon-approvals.md, architecture/daemon-update.md, architecture/agent-runtime.md, architecture/local-server.md, architecture/runtime-events.md]
updated: 2026-12-11
---

# 백그라운드 데몬 (maestro daemon)

## 요약

이슈 #72의 결정(옵션 C, Paseo 방식)이에요. 에이전트 프로세스·PTY·터미널·채팅 런타임(ACP/Codex/pi)·워크트리·제어 서버·승인·살아 있는 상태를 백그라운드 프로세스 `maestro daemon`이 맡고, 앱은 그 클라이언트가 돼요. 앱을 닫아도 에이전트는 계속 돌고, 다시 열면 다시 연결해 최근 출력을 보여 줘요.

한 번에 옮기지 않고 단계마다 따로 PR로 내요. 단계마다 앱은 지금과 똑같이 동작해야 해요.

## 단계

| 단계 | 내용 | 상태 |
|---|---|---|
| 1 | 이벤트 싱크 추상화: 에이전트 코드가 `AppHandle::emit` 대신 `EventSink`로 보냄 | 완료 |
| 2 | 데몬 프로세스와 서버(`maestro daemon start/stop/restart/status`, `~/.maestro/daemon.json`, 로그, 토큰 파일, WebSocket 이벤트 + HTTP 명령, 버전·능력 교환), 앱이 데몬을 띄우고 연결 | 완료 |
| 3 | PTY 터미널을 데몬으로 | 완료 |
| 4 | 채팅 런타임(ACP/Codex/pi)을 데몬으로 | 완료(프로세스) |
| 5 | 승인을 데몬으로: 장부는 데몬, 답은 물은 앱 실행 파일에서만, 묻는 쪽(런타임)은 아직 앱([daemon-approvals.md](daemon-approvals.md)) | 완료 |
| 6 | 앱을 닫아도 데몬과 에이전트가 계속 돎, "Maestro 완전히 종료" | 완료(터미널) |
| 7 | 업데이트: 데몬 바이너리를 앱과 따로 설치, 일하는 에이전트가 없을 때만 데몬 교체 (설계: [daemon-update.md](daemon-update.md)) | 예정 |

## 결정된 큰 그림 (이슈 #72)

- **전송**: `127.0.0.1`의 WebSocket(이벤트) + HTTP(명령). 토큰은 `~/.maestro` 아래 파일(권한 0600). CLI가 쓰는 서버가 데몬의 서버가 돼요.
- **버전**: 앱과 데몬이 버전과 능력을 주고받아요. 새 앱은 옛 데몬과 안전한 재시작 전까지 같이 일하고, 능력이 모자라면 재시작을 요청해요.
- **로그·상태**: `~/.maestro/daemon.log`(회전), `~/.maestro/daemon.json`(pid, port, version).
- **나중에**: #51(폰/웹)을 릴레이로.

## 단계 1: 이벤트 싱크

### 무엇이 바뀌었나

- `src-tauri/src/sink.rs`에 `EventSink` 트레잇이 있어요. `emit_value(event, serde_json::Value)` 하나뿐이고, `EmitExt::emit(event, T: Serialize)`가 그 위의 편의 함수예요.
- 구현은 지금 하나예요: `impl EventSink for tauri::AppHandle`. 이벤트 이름과 JSON 모양이 그대로라 창이 받는 것도 그대로예요.
- 에이전트 코드는 `Sink`(`Arc<dyn EventSink>`)를 들고 보내요.
  - `pty.rs`: `PtyRuntime::start`가 `AppHandle` 대신 `Sink`를 받아요(`pty://data`, `pty://exit`). `AppHandle` 의존이 없어졌어요.
  - `tui_wait.rs`: `Watch`가 `Option<Sink>`를 들어요(`agent://tui-wait`). `AppHandle` 의존이 없어졌어요.
  - `agent.rs`: `Agent.events`로 `agent://state`, `agent://event`, `agent://runtime`, `agent://trust-wait`, `agent://switch`, `agent://commands`, `agent://queue`, `maestro://tasks`를 보내요.
  - `stream.rs`, `acp_runtime.rs`, `codex_runtime.rs`, `pi_runtime.rs`는 원래 `Emitter`(클로저 싱크)만 알아서 바꿀 게 없었어요.
- 테스트용 `Recorder`(`#[cfg(test)]`)가 받은 이벤트를 순서대로 모아요. PTY 출력·종료, 상태 변화, TUI 대기가 싱크에 기록되는지 테스트해요.

### 결정 기록

- **이벤트만 추상화, 상태 조회는 그대로**: `agent.rs`에는 아직 `AppHandle`이 남아 있어요. 이벤트를 보내려고가 아니라 `AppState`(다른 에이전트 찾기), `Approvals`(승인 카드), `control::worker_done` 같은 앱 상태를 읽으려고예요. 이것들은 승인(단계 5)·채팅 런타임(단계 4)을 옮길 때 데몬 쪽 상태로 같이 옮겨요. 단계 1에서 같이 바꾸면 PR이 커지고 되돌리기 어려워서 나눴어요.
- **페이로드는 `serde_json::Value`**: 트레잇을 `dyn`으로 쓰려면 제네릭 메서드를 둘 수 없어요. 데몬은 어차피 JSON으로 WebSocket에 보내니 값으로 한 번 바꾸는 비용은 받아들였어요(`pty://data`도 16 ms마다 한 번 묶어 보내요).
- **`Agent::spawn`/`Agent::run` 시그니처는 그대로**: 아직 `AppHandle`을 받아 그 안에서 `sink::of_app`으로 싱크를 만들어요. 호출하는 `main.rs`를 단계 2에서 크게 바꿀 예정이라 지금 건드리지 않았어요.
- **`main.rs`·`control.rs`·`pr.rs` 등의 `app.emit`은 그대로**: 앱 쪽 명령 처리라 에이전트 코드가 아니에요. 데몬으로 옮겨질 때 같은 싱크를 쓰게 해요.

## 단계 2: 데몬 프로세스와 서버

### 무엇이 생겼나

- **데몬 = `maestro` CLI**: `maestro-cli` 바이너리(에이전트가 쓰는 `maestro`)가 `maestro daemon run`으로 데몬이 돼요. 코드는 `src-tauri/src/daemon.rs` 하나이고, 앱(`mod daemon`)과 CLI(`#[path]`)가 같이 써요. std + serde_json + base64만 써요.
- **명령**: `maestro daemon start | stop | restart | status`. 결과는 JSON 한 줄이에요. `status`는 데몬이 없으면 `{"running":false}`와 종료 코드 3을 돌려줘요. `run`은 데몬 자신이 쓰는 내부 명령이에요.
- **파일** (`~/.maestro`):
  - `daemon.json`: `pid`, `port`, `version`, `protocol`, `startedAt`. 임시 파일에 쓴 뒤 이름을 바꿔서, 반쯤 쓰인 파일을 읽을 일이 없어요. 데몬이 멈추면 지워요. 남은 파일이 있어도 그 포트가 답하지 않으면 없는 것으로 보고 지워요.
  - `daemon.token`: 시작할 때마다 새로 만들어요. 유닉스에서는 0600이에요.
  - `daemon.log`: 시작할 때 1 MB가 넘었으면 `daemon.log.1`로 넘겨요.
  - `daemon/<버전>/maestro(.exe)`: 데몬이 실제로 실행되는 복사본이에요. 데몬을 띄우고 나면 다른 버전 폴더는 지워요(실행 중이라 잠긴 폴더는 남아요).
  - `daemon.lock`, `daemon.alive`: 데몬이 살아 있는 동안 OS 파일 잠금으로 쥐고 있어요. 프로세스가 죽으면 OS가 풀어 줘서, 치울 것이 남지 않아요. `daemon.lock`은 누가 데몬이 될지 정하고, `daemon.alive`는 클라이언트가 "데몬이 살아 있나"를 볼 때 써요.
- **서버**: `127.0.0.1`의 빈 포트 하나에서 받아요. 모든 요청에 토큰이 필요해요(`X-Maestro-Token`, `Authorization: Bearer`, 또는 WebSocket을 위한 `?token=`).
  - `GET /api/status`: `info`, 연결된 `clients` 수, `capabilities`.
  - `POST /api/hello`: 버전과 능력을 주고받아요. 보낸 쪽과 받는 쪽 모두 `{version, protocol, capabilities, pid}`를 실어요.
  - `POST /api/emit {event, payload}`: 연결된 모든 WebSocket 클라이언트에 보내요(단계 3부터 런타임이 이 길을 써요).
  - `POST /api/shutdown`: 멈춰요.
  - `GET /ws`: WebSocket이에요. 연결하면 먼저 `{"type":"hello","daemon":{…}}`를 받고, 그 뒤로 `{"type":"event","event","payload"}`를 받아요.
- **데몬은 하나만**: `serve`는 무엇보다 먼저 `daemon.lock`을 잡아요. 잠금을 못 잡은 프로세스는 아무 파일도 건드리지 않고 끝나요. 그 프로세스를 띄운 `start()`는 이미 떠 있는 데몬이 답할 때까지 기다려요. 10초 안에 답이 없으면 띄운 프로세스를 kill해서 고아를 남기지 않아요. 임시 파일 이름은 `<파일>.<pid>.tmp`라서 두 프로세스가 같은 임시 파일을 쓰지 않아요. 실행 파일도 임시 이름으로 복사한 뒤 rename으로 옮겨서, 다른 starter가 반쯤 복사된 파일을 실행하지 않아요. spawn이 실패해도(다른 starter가 파일을 쓰는 중) 바로 오류로 끝내지 않고, 다른 데몬이 답하는지 기다려요.
- **찾을 수 없게 된 데몬**: 데몬은 2초마다 `daemon.json`과 토큰 파일이 자기 것인지 보고, 없어지거나 바뀌었으면 다시 써요. `status()`는 연결이 안 되더라도 `daemon.alive`가 잠겨 있으면(살아 있는 데몬이 있으면) `daemon.json`을 지우지 않아요.
- **핸들을 물려주지 않음**: Windows에서는 `CreateProcessW`를 `bInheritHandles = FALSE`와 `DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP`로 불러요. std의 `Command`는 상속 가능한 핸들을 모두 물려줘서, 데몬이 시작한 쪽의 파이프를 쥐고 있게 돼요(`maestro daemon start | cat`이 끝나지 않음). 유닉스에서는 std가 자기 파일 기술자를 close-on-exec로 열고, stdio는 null, 프로세스 그룹은 따로예요.
- **느린 클라이언트**: WebSocket 클라이언트마다 상한 256짜리 큐와 쓰기 스레드가 있어요(쓰기 한 번에 timeout 10초). `broadcast`는 잠금 안에서 큐에 넣기만 해요. 큐가 가득 차거나 쓰기가 실패하면 그 클라이언트만 닫아요. 그래서 읽지 않는 창 하나가 다른 클라이언트나 `/api/status`를 막지 않아요.
- **살아 있는지 확인**: 데몬이 30초마다 ping을 보내요. 클라이언트(`listen`)는 90초 동안 아무 프레임도 받지 못하면 연결을 끊고 다시 붙어요. `status()`는 연결이 거절되거나 다른 프로세스가 답할 때만 `daemon.json`을 지워요. 답이 늦을 뿐이면 남겨 둬요.
- **앱** (`daemon_link.rs`): 시작할 때 백그라운드 스레드에서 `daemon::ensure`를 불러요. 데몬이 없으면 띄우고, 있으면 hello를 주고받은 뒤 WebSocket으로 연결해 둬요. 연결이 끊기면 2초 뒤부터 다시 시도해요(실패가 이어지면 최대 60초 간격). 받은 메시지 가운데 터미널 출력과 종료(`pty.data`, `pty.exit`)를 써요(단계 3). 채팅 런타임은 아직 앱 안에 있어요. 승인은 데몬 장부에 맡기고 앱이 묻고 답해요([daemon-approvals.md](daemon-approvals.md)). `MAESTRO_NO_DAEMON=1`이면 이 연결을 통째로 끕니다.

### 결정 기록

- **데몬 바이너리는 `maestro-cli`**: 새 바이너리나 앱 exe의 다른 모드를 만들지 않았어요. 이 CLI는 이미 앱 옆에 배포되고 Tauri에 의존하지 않아서 가벼워요.
- **설치 폴더 밖의 복사본에서 실행**: 데몬은 `~/.maestro/daemon/<버전>/`의 복사본으로 실행해요. Windows는 실행 중인 exe를 잠가서, 앱 폴더의 파일로 실행하면 업데이터가 그 파일을 바꾸지 못해요. `~/.maestro/bin/maestro`도 쓰지 않아요. 그 파일은 앱이 시작할 때마다 덮어써요. 옛 버전 폴더는 새 데몬을 띄운 뒤 지워요.
- **포트는 고정하지 않음**: `127.0.0.1:0`으로 빈 포트를 받아 `daemon.json`에 적어요. 다른 프로그램과 부딪힐 일이 없어요.
- **잠금은 OS 파일 잠금(`File::try_lock`)**: pid를 적은 파일만으로는 죽은 데몬의 파일을 치울지 판단해야 해요. OS 잠금은 프로세스와 함께 풀려서 그 판단이 필요 없어요. Rust 1.89부터 std에 있어요.
- **잠금 파일이 둘인 이유**: 살아 있는지 보려면 잠금을 잠깐 잡아 봐야 해요. 이걸 `daemon.lock`으로 하면 그 순간에 뜨던 데몬이 잠금을 못 잡고 끝나요. 그걸 막으려고 재시도를 넣으면, 경쟁에서 진 데몬이 재시도하는 사이 `stop`이 잠금을 풀어 몰래 떠 버려요(실제로 재현했어요). 그래서 `daemon.lock`은 한 번만 시도하고, 살아 있는지는 `daemon.alive`로 봐요. 데몬은 `daemon.alive`를 기다려서라도 잡아요.
- **Windows 소켓 timeout은 읽는 핸들에**: Windows에서는 `try_clone`한 소켓끼리 timeout을 나눠 갖지 않아요. 그래서 읽기 timeout은 실제로 읽는 핸들에, 쓰기 timeout은 쓰기 스레드의 핸들에 걸어요.
- **WebSocket·SHA-1은 직접 구현**: 핸드셰이크와 텍스트·ping·close 프레임만 있으면 돼서 의존성을 늘리지 않았어요. RFC 예시 값으로 테스트해요.
- **버전 규칙** (`needs_restart`): 데몬 버전이 앱보다 낮거나, 프로토콜이 다르거나, 앱에 필요한 능력이 없으면 앱이 데몬을 다시 시작해요. 데몬 버전이 더 높으면 그대로 써요. 단계 2의 데몬에는 에이전트가 없어서 언제 다시 시작해도 안전해요. 단계 3부터는 "일하는 에이전트가 없을 때만"이라는 조건이 붙어요.
- **앱을 닫아도 데몬은 남음**: 이슈 결정대로 데몬은 앱과 따로 살아요. 단계 2에서는 아무것도 들고 있지 않은 작은 프로세스예요. 끄려면 `maestro daemon stop`을 쓰면 되는데, 앱이 열려 있으면 앱이 곧 다시 띄워요.
- **토큰 파일 권한**: 유닉스는 0600이에요. Windows는 사용자 프로필 폴더의 기본 ACL(본인과 관리자만)에 맡겼어요. Windows ACL을 따로 좁히는 일은 남겨 두었어요.
- **상주 서비스 등록 없음**: 작업 스케줄러, launchd, 시작 프로그램에 등록하지 않아요. 앱이나 CLI가 띄울 때만 돌아요.
- **기존 제어 서버(`approval.rs`)는 그대로**: 에이전트의 `MAESTRO_URL`은 아직 앱 안 서버를 가리켜요. 이 서버는 단계 3~5에서 데몬 서버로 합쳐요.
- **`maestro --help`에는 아직 없음**: 도움말 목록은 앱 서버(`control::ROUTES`)에서 와요. `maestro daemon`을 인자 없이 실행하면 사용법이 나와요.

### 확인한 것

- `daemon.rs` 단위 테스트: SHA-1과 accept 키(RFC 값), 프레임 왕복, 버전 규칙, 서버(상태·hello·이벤트·잘못된 토큰·종료 후 정리), 남은 `daemon.json`, 로그 회전.
- `ensure_starts_a_daemon_once_and_reuses_it`(`#[ignore]`, 먼저 `maestro-cli`를 빌드해야 해요): 처음 부르면 띄우고, 다시 부르면 같은 데몬을 쓰고, 능력이 모자라면 다시 시작해요.
- 잃어버린 `daemon.json`·토큰 되살리기(`status`는 그동안 파일을 지우지 않음), Windows 인자 따옴표.
- `#[ignore]` 테스트들(빌드한 `maestro-cli` 필요): `daemon.json`을 잃은 데몬을 `start`가 찾아냄, 시작한 쪽의 파이프를 쥐지 않음(출력을 끝까지 읽는 `output()`이 15초 안에 끝남), 동시 `start` 뒤 `stop`하면 아무 데몬도 다시 뜨지 않음.
- 잠금(두 번째 `serve`는 아무것도 건드리지 않고 실패), 읽지 않는 클라이언트(큐가 차면 그 클라이언트만 닫히고 `status`는 바로 답함), 조용한 데몬(클라이언트가 timeout으로 끝냄), 옛 버전 폴더 정리.
- `starts_at_once_leave_one_daemon`(`#[ignore]`): `start` 4개를 동시에 불러도 모두 같은 데몬을 받고, 로그의 started는 1줄이에요. 임시 `--dir`에서 CLI로 같은 것을 해 봤더니 데몬 프로세스는 하나였고, `stop` 뒤에는 하나도 남지 않았어요.
- 임시 `USERPROFILE`에서 실제 `maestro daemon status/start/restart/stop`을 실행했어요(재시작하면 새 pid가 나오고, 멈추면 파일이 정리돼요).

## 단계 3: PTY 터미널을 데몬으로

### 무엇이 바뀌었나

- **나눈 선**: PTY 프로세스 자체(띄우기, 16 ms 묶음 읽기, 쓰기, 크기, kill, 종료 코드, 커서 위치 질의 답)는 `ptyproc.rs`로 빼서 앱과 데몬이 같이 써요. 출력을 해석하는 일(`Scrollback`의 시작·trust·picker 판정, `LiveTail`, `tui_wait`)은 앱의 `PtyRuntime`에 그대로 있어요. 데몬에서 온 출력도 앱 안에서 난 출력과 똑같이 해석해요.
- **`PtyHost` 트레잇** (`pty.rs`): `spawn(key, SpawnReq, on_data, on_exit) -> PtyProc`. `PtyProc`는 `write`, `resize`, `kill`, `pid`예요.
  - `LocalPty`: 앱 안에서 띄워요. 지금까지와 같은 코드예요.
  - `DaemonPty` (`daemon_link.rs`): 데몬에 띄워요.
  - 새 터미널은 `pty::set_host`로 정한 곳에서 떠요. 앱이 데몬에 연결돼 있으면 데몬, 아니면 앱이에요. 이미 뜬 터미널은 처음 뜬 곳에 그대로 있어요. `PtyRuntime::start`의 모양과 프런트엔드, `pty_*` 명령은 바뀌지 않았어요.
- **환경 변수**: 앱이 바꿀 내용(`TERM`, 호스트 세션 변수 지우기, Maestro 변수, 터미널 탭의 `PATH`)을 순서 있는 목록(`EnvOp`)으로 만들어요. `DaemonPty`는 거기에 앱의 환경 전체(`base`)를 더해 보내요. 데몬은 자기 환경이 아니라 앱의 환경에서 시작해요. 데몬을 CLI가 띄웠을 수도 있어서예요.
- **데몬 쪽** (`daemon_pty.rs`): 터미널마다 최근 출력 1 MB를 바이트 위치(offset)와 함께 들고 있어요.
  - `POST /api/pty/spawn {id, owner, req}`, `/api/pty/kill`, `/api/pty/kill-owner`, `/api/pty/replay {id, from}`, `GET /api/pty/list`
  - 출력은 WebSocket으로 모든 클라이언트에 가요: `{"type":"pty.data","id","at","b64"}`, `{"type":"pty.exit","id","code"}`
  - 입력과 크기는 클라이언트의 WebSocket으로 받아요(`pty.write`, `pty.resize`). HTTP로 받으면 요청마다 연결이 달라서 키 순서가 바뀔 수 있어요.
  - 능력에 `pty`를 더했어요. `/api/status`와 `maestro daemon status`에 돌고 있는 터미널 수(`ptys`)가 나와요.
- **재연결 때 다시 보내기**: 앱은 터미널마다 다음에 받을 바이트 위치를 기억해요. 위치를 건너뛴 메시지가 오거나 다시 연결되면 `/api/pty/replay`로 빠진 부분을 받아요. 이미 받은 부분은 버려요. 데몬이 더는 들고 있지 않은 부분(1 MB 밖)은 건너뛰어요. 데몬이 모르는 터미널(데몬이 다시 시작됨)은 끝난 것으로 알려요(코드 1).
- **앱을 닫으면 지금처럼 끝남**: 앱의 WebSocket은 `?client=<이번 실행의 id>`로 자기를 밝혀요.
  - 그 클라이언트가 10초 동안 붙어 있지 않으면 데몬이 그 터미널들을 kill해요(lease).
  - 앱이 정상적으로 끝날 때는 에이전트를 kill한 뒤 `kill-owner`로 남은 것까지 바로 끝내요.
  - 데몬이 멈출 때도 자기 터미널을 모두 kill해요.
  - "닫아도 안 꺼짐"은 단계 6에서 lease를 없애면 돼요.

### 결정 기록

- **해석은 앱에, 프로세스만 데몬에**: `Scrollback`·`LiveTail`·`tui_wait`까지 옮기면 채팅 런타임(단계 4)과 얽혀요. 이번에는 출력 바이트만 옮겼어요. 그래서 앱이 다시 연결할 때는 빠진 바이트만 받으면 돼요.
- **연결이 끊긴 채 데몬이 돌아오지 않으면 터미널은 끝남**: 앱은 연결이 끊긴 때를 기억하고, 다시 시도할 때마다(터미널이 있으면 2초 간격) 확인해요. 데몬이 없으면(답이 없고 잠금도 비어 있으면) 바로, 데몬은 있지만 12초(lease 10초 + 여유)가 지나도 다시 붙지 못하면 그때, 데몬에서 돌던 터미널을 모두 끝난 것으로 알려요(코드 1). 데몬 쪽도 그때쯤 이미 kill했어요. 이게 없으면 데몬이 죽고 새 데몬도 뜨지 못할 때(백신이 복사본을 막는 경우 등), 에이전트가 살아 있는 것처럼 보이면서 영원히 멈춰요. 데몬이 다시 뜨면 지금처럼 재연결 때 `replay`의 404로 끝나요.
- **앱이 데몬에 붙지 못하면 앱 안에서**: 연결이 없거나 연결 자체가 거절되면(`HttpError::Connect`) `LocalPty`로 띄워요. 요청은 갔는데 답을 못 받았으면(`HttpError::Io`) 데몬에 이미 떴을 수 있어요. 이때는 kill을 요청하고 실패로 돌려줘요. 같은 에이전트가 두 번 뜨지 않게 하려는 거예요.
- **터미널이 돌고 있으면 데몬을 다시 시작하지 않음**: `ensure`는 재시작이 필요해도 데몬에 터미널이 있으면 하지 않아요. 앱은 그동안 새 터미널을 앱 안에서 띄우고, 백오프하며 다시 시도해요.
- **HTTP 응답은 Content-Length까지만 읽음**: Windows에서는 데몬이 띄운 자식 프로세스(taskkill 등)가 그 순간 열려 있던 소켓을 물려받아 쥘 수 있어요. 그래서 연결이 닫힐 때까지 읽으면, 그 프로세스가 끝날 때 RST(10054)를 받아요. 병렬 테스트에서 재현했고, 단계 2에서 한 번 보였던 `status()` 실패도 같은 원인으로 봐요.
- **데몬이 띄우는 자식은 핸들을 물려받지 않음**: std가 accept한 소켓을 상속 불가로 바꾸는 일은 accept 직후에 따로 일어나요(원자적이지 않음). 그 사이에 std `Command`로 띄운 자식은 그 소켓의 사본을 가질 수 있어요. 그 자식이 kill되면 Windows가 연결을 리셋해서, 클라이언트가 10054를 받아요. 전체 `cargo test`에서 다른 테스트가 띄운 자식 때문에 재현됐어요. 그래서 데몬이 띄우는 자식은 둘 다 핸들을 물려주지 않아요. ConPTY 에이전트는 portable_pty가 `bInheritHandles = 0`으로 띄우고, `taskkill`은 `ptyproc::run_quiet`(`CreateProcessW`, 상속 없음, CREATE_NO_WINDOW)로 띄워요. 같은 프로세스 안에서 다른 테스트가 자식을 띄우는 테스트 환경에서는 이걸 막을 수 없어서, 테스트의 요청만 리셋 때 한 번 다시 보내요. `stop()`은 shutdown의 답을 못 받아도 데몬이 실제로 멈추는지 지켜봐요.
- **데몬이 띄우는 프로그램에 콘솔 창 없음**: 데몬은 콘솔이 없어요(DETACHED_PROCESS). PTY는 ConPTY라 창이 뜨지 않아요. 데몬 안의 `taskkill`에는 CREATE_NO_WINDOW를 붙였어요. 실제 데몬 프로세스로 셸을 띄우고 화면에 콘솔 창이 없음을 확인했어요.
- **`MAESTRO_NO_DAEMON=1`**: 연결을 아예 하지 않으니 호스트는 늘 `LocalPty`예요. 지금까지와 똑같아요.
- **범위 밖**: `codex.rs`가 따로 쓰는 portable_pty(Codex 화면 확인)는 단계 4에서 옮겨요.

### 확인한 것

- `daemon_link` 테스트(같은 프로세스 안의 데몬):
  - 출력과 종료가 링크로 옴
  - 키가 순서대로 감
  - 연결이 끊긴 동안 난 출력을 다시 연결하면 한 번만 받음
  - lease가 지나면 터미널이 끝나고, 돌아오면 그걸 알게 됨
  - `kill-owner`
  - 데몬이 모르는 터미널은 끝남으로 처리
  - 바이트 위치 중복·건너뜀
  - `PtyRuntime` 전체를 데몬 위에서 돌려도 같은 이벤트가 나옴(빈 시작, seq, 종료, 환경 변수 전달)
- `a_terminal_runs_in_a_real_daemon_process`(`#[ignore]`): 실제 데몬 프로세스에서 셸이 돌고(부모 pid가 데몬), 출력이 오고, 콘솔 창이 뜨지 않음.

## 단계 4: 채팅 런타임의 프로세스를 데몬으로

### 무엇이 바뀌었나

- **나눈 선(단계 3과 같음)**: ACP·Codex·pi 런타임은 모두 `acp::Client::spawn`/`spawn_wire`로 프로세스를 띄우고, 그 위의 JSON-RPC는 `Client::start(reader, writer)`로 이미 transport와 떨어져 있어요. 이번에 데몬으로 옮긴 것은 그 아래의 **프로세스**(파이프 stdin/stdout/stderr)예요. JSON-RPC 해석과 런타임 상태(`AcpRuntime`, `CodexRuntime`, `PiRuntime`)는 앱에 그대로 있어요.
- **`pipeproc.rs`(공용)**: 파이프 프로세스를 띄우고(`PipeReq`: argv, cwd, 환경 변경 목록, 앱 환경 `base`), stdout·stderr를 바이트로 읽고, 두 스트림을 끝까지 읽은 뒤(종료 뒤 최대 1초) 종료 코드를 알려요. 창은 없고(CREATE_NO_WINDOW), 트리 전체를 job으로 묶어요.
- **`proctree.rs`(공용)**: `proc::Tree`(job object / 프로세스 그룹)와 `contain`을 앱과 데몬이 같이 쓰도록 옮겼어요. `proc.rs`는 다시 내보내기만 해요.
- **데몬 장부(`daemon_pty.rs`)**: 터미널과 런타임 프로세스를 같은 장부에서 다뤄요. 프로세스마다 스트림별 출력(터미널 1 MB, 런타임 stdout·stderr 각 8 MB)을 바이트 위치와 함께 들고 있어요.
  - `POST /api/proc/spawn {id, owner, req}`, `POST /api/proc/tree-gone {id}`
  - kill과 replay는 터미널과 같은 경로(`/api/pty/kill`, `/api/pty/replay`에 `stream`)를 써요.
  - 출력은 `{"type":"proc.data","id","stream","at","b64"}`, 종료는 `{"type":"proc.exit","id","code"}`(시그널로 끝나면 `null`)예요.
  - 입력은 WebSocket의 `proc.write`로 받고, 입력 끝은 `proc.close`로 받아요.
  - 능력에 `proc`을 더했어요.
- **앱(`daemon_link.rs`, `acp.rs`)**:
  - 앱이 데몬에 연결돼 있으면 `Client::spawn_wire`가 `daemon_link::spawn_pipe`로 데몬에 띄우고, `Client::over_remote`로 그 스트림을 읽어요.
  - stdout은 지금처럼 JSON 줄로 읽어요. stderr는 오류 메시지용 꼬리로 남겨요.
  - 종료는 `proc.exit`을 받은 뒤 1초를 기다려 처리해요. 지금의 `watch`와 같은 동작이에요.
  - kill(트리 전체)과 `tree_gone`은 데몬에 물어요.
  - 연결이 안 돼 있으면(`MAESTRO_NO_DAEMON=1` 포함) 지금처럼 앱 안에서 띄워요.
- **재연결·lease·데몬 사라짐**: 터미널과 같아요. 빠진 바이트는 스트림별로 replay로 받아요. 앱이 10초 동안 연결돼 있지 않으면 데몬이 kill해요. 데몬이 사라지면 앱에서 종료 코드 1로 끝내요.

### 결정 기록

- **프로토콜 상태는 아직 앱에**: `AcpRuntime` 등을 데몬으로 옮기려면 데몬 바이너리(`maestro-cli`)가 앱 크레이트의 절반(이벤트, transcript, `stream::Emitter`, `acp_setup`, catalog, 승인)을 함께 빌드해야 해요. 이번 단계에서는 프로세스 소유만 옮겼어요. 앱의 `Client`는 transport만 바꿔 같은 줄을 읽어요. 그래서 동작은 그대로이고, 되돌리기도 쉬워요.
- **단계 6에 남는 일**: 앱을 닫아도 런타임이 살아 있게 하려면, 다시 연 앱이 진행 중인 JSON-RPC 세션에 다시 붙어야 해요. 방법은 둘이에요. 하나는 런타임 상태(세션 id, 기다리는 요청)를 데몬으로 옮기는 것이고, 다른 하나는 새 앱이 세션을 다시 불러오는(`session/load`, `thread/resume`) 것이에요. 단계 6에서 정해요. 데몬이 stdout을 8 MB까지 들고 있는 것은 그때 쓸 수 있어요.
- **런타임 버퍼를 8 MB로**: 런타임의 stdout은 상태 그 자체라서 바이트가 빠지면 JSON 줄이 깨져요. 그래서 터미널(1 MB)보다 넉넉히 둬요. lease(10초) 안에 8 MB를 넘기는 일은 드물어요.
- **std `Command`로 띄움(데몬 안)**: 파이프를 물려줘야 해서 std `Command`를 써요. 그래서 그 순간 accept 중이던 소켓 사본을 런타임 프로세스가 가질 수 있어요(단계 3의 경쟁 구간). 이 때문에 클라이언트가 리셋을 받는 경우는 이렇게 막혀 있어요.
  - HTTP 응답은 Content-Length까지만 읽어요.
  - WebSocket을 닫을 때는 `shutdown`을 써요. `shutdown`은 사본이 남아 있어도 연결 자체를 끊어요.
  - 물려줄 핸들 목록을 좁히는 일(`PROC_THREAD_ATTRIBUTE_HANDLE_LIST`)은 std가 지원하지 않아서 남겨 두었어요.
- **`raw_arg` 없음**: `PipeReq::of`는 `Command`의 프로그램·인자·디렉터리·환경 변경을 읽어요. 런타임은 `raw_arg`를 쓰지 않아요. 쓰게 되면 그 인자는 데몬에서 다시 따옴표가 붙어요.

### 보안: 프로세스는 주인 키로만

데몬 토큰은 `~/.maestro/daemon.token`에 있어서 같은 사용자의 아무 프로세스나 읽을 수 있어요. 토큰만으로 다른 에이전트의 터미널에 입력하거나 출력을 엿보면 안 돼요. 그래서 단계 3·4의 프로세스를 주인 키에 묶었어요. 단계 5의 승인과 같은 방식이에요.

- **키**: 앱이 실행마다 메모리에서만 만들어요(64자, `RandomState` 네 개로 256비트). 파일, 로그, `daemon.json`, WebSocket 이벤트, 프로세스 id 어디에도 실리지 않아요. 프로세스 id에는 따로 둔 공개 태그(`app-xxxxxxxx`)를 써요.
- **띄울 때**: `spawn` 요청에 키(`owner`)를 실어요. 데몬은 그 프로세스의 주인 키로 기억해요. 32자보다 짧은 키는 받지 않아요.
- **키가 맞아야 되는 것**: kill, replay, `tree-gone`, `list`(자기 것만, 키는 빼고 보여 줌), `kill-owner`. 키가 없거나 다르면 403이고, 없는 프로세스는 404예요.
- **WebSocket**: 키는 URL이 아니라 `X-Maestro-Client` 헤더로 줘요. 키를 주는 연결은 앱 실행 파일에서 온 것만 받아요(`peer::of`, 업그레이드 전에 403). 키 없이 토큰만 가진 연결은 데몬의 일반 이벤트(`/api/emit`)만 받아요. 터미널 출력과 승인은 이 길로 가지 않아요.
  - 출력(`pty.data`, `proc.data`, 종료)은 그 프로세스의 주인 키를 준 연결에만 가요. 토큰만 가진 연결이나 다른 키를 준 연결은 받지 못해요.
  - 입력, 크기, 입력 끝(`pty.write`, `pty.resize`, `proc.write`, `proc.close`)도 주인 키를 준 연결에서 온 것만 받아요.
  - lease 유지도 주인 키를 준 연결만 돼요.
- **비교**: 키는 상수 시간으로 비교해요(`daemon_pty::same`).
- **띄우기는 앱만**: 키만으로는 "띄우기"를 막지 못해요. 토큰을 읽은 프로세스가 키를 지어내면 되기 때문이에요. 그래서 데몬이 아무 명령이나 띄워 주면, 샌드박스 안의 명령(예: curl만 허용된 에이전트)이 데몬을 통해 밖에서 명령을 돌릴 수 있어요(리뷰에서 재현). 그래서 이렇게 막아요.
  - 앱은 데몬을 띄울 때 자기 실행 파일을 `daemon run --app <경로>`로 넘겨요.
  - 데몬은 `/api/pty/spawn`, `/api/proc/spawn`, `/api/pty/kill-owner`에서 OS에 연결 상대의 실행 파일을 물어요(`peer::of`). 그게 그 앱이 아니면 403이에요.
  - CLI로 띄운 데몬은 앱이 정해지지 않아서 아무것도 띄우지 않아요. hello가 그 데몬이 섬기는 앱을 알려 줘서, 앱은 자기 데몬이 아니면 다시 시작해요(돌고 있는 프로세스가 없을 때만).
  - **두 Maestro**: 실행 파일이 다른 두 앱(설치본과 dev 빌드)이 같은 `~/.maestro`를 쓰면, 서로 데몬을 다시 시작해 몇 초마다 뺏어 갈 수 있었어요(리뷰에서 재현). 그래서 다른 앱을 섬기는 데몬은, 키를 준 그 앱의 연결이 붙어 있는 동안(`/api/status`의 `apps`)은 다시 시작하지 않아요. 그동안 이 앱은 터미널과 런타임을 앱 안에서 돌리고, 그 앱이 떠난 뒤에 데몬을 가져와요. 여러 앱을 한 데몬이 함께 섬기는 일은 단계 6·7에서 다뤄요.
  - 데몬이 403을 주면 앱은 그 터미널이나 런타임을 앱 안에서 띄워요.
  - `peer.rs`는 단계 5(#139)가 main에 넣은 파일과 같아요.
- **런타임 자식은 stdio만 물려받음(Windows)**: std `Command`는 자식에게 데몬의 상속 가능한 핸들을 모두 넘겨요. 그래서 런타임이 spawn 요청을 받은 연결의 소켓 사본을 평생 쥐고 있었고, 응답을 끝까지 읽는 클라이언트는 매번 리셋(10054)을 받았어요(리뷰에서 재현, 4번 중 4번). 이제 `pipeproc`는 Windows에서 `CreateProcessW`로 띄우면서 `STARTUPINFOEX`의 `PROC_THREAD_ATTRIBUTE_HANDLE_LIST`에 자기 stdio 파이프 셋만 넣어요. 그래서 다른 핸들은 넘어가지 않아요. 프로그램은 자식 환경의 PATH로 찾고(확장자가 없으면 `.exe`를 붙임), 명령줄은 MSVC 규칙으로 따옴표를 붙이고, 환경 블록은 앱 환경에 변경 목록을 적용해 만들어요(이름은 대소문자를 가리지 않음). `.bat`/`.cmd`를 바로 띄울 때만 std로 띄우는데, 지금 런처는 그런 경우가 없어요(`cmd.exe /c call`로 감싸요). unix는 std가 파일 기술자를 close-on-exec로 열어서 이 문제가 없어요.
- **앱도 데몬을 확인함**: 데몬이 앱을 확인하는 것만으로는 부족해요. 토큰만으로 진짜 데몬을 끄거나(`/api/shutdown`) 데몬이 없을 때, 아무 프로그램이나 `daemon.json`과 토큰을 써 두고 그 포트에서 답할 수 있어요. 그러면 앱이 그 가짜에 실행 키, 앱 환경 전체(비밀 포함), 입력을 보내고, 승인의 "허용"을 그대로 믿었어요(리뷰에서 재현). 그래서 이렇게 바꿨어요.
  - 비밀을 싣는 요청(`daemon::secure_request`: spawn, kill, replay, 목록, 승인)과 키를 주는 WebSocket(`connect_as`)은 보내기 전에 연결 상대를 확인해요(`daemon::trusted`). OS로 서버 쪽 프로세스를 찾고(`peer::of`, 데몬이 앱을 볼 때와 같은 방법), 그 실행 파일이 앱이 설치한 자리(`~/.maestro/daemon/<버전>/maestro(.exe)`)에 있고, 그 이미지가 앱 옆의 `maestro-cli`와 **바이트까지 같아야** 해요. Linux에서는 `/proc/<pid>/exe`를 읽어요. 경로만으로는 부족해요(`~/.maestro`는 사용자가 쓸 수 있는 곳이에요). 확인한 (pid, 포트)는 기억해 두고, 같은 프로세스 안 데몬(테스트)은 믿어요.
  - `ensure`도 쓰려는 데몬을 확인해요. 확인되지 않은 데몬은 옛 버전처럼 다뤄요.
    - 쉬고 있고(`ptys` 0) 다른 앱도 붙어 있지 않으면, 멈추고 이 빌드로 다시 띄워요. 버전은 같은데 바이트만 다른 dev 빌드를 다시 빌드한 경우도 이렇게 풀려요. 이게 없을 때는 쉬는 옛 데몬을 끝까지 거절하고 바꾸지도 않았어요(리뷰에서 재현).
    - 멈추라는 말을 듣지 않는 가짜에는 stop이 실패해서 Err이에요.
    - 바쁘면 그대로 둬요.
    - Err일 때 앱은 터미널·런타임·승인을 앱 안에서 처리해요.
  - **남은 것(macOS)**: macOS에서는 실행 중인 이미지 자체를 읽는 방법이 없어서(`/proc/<pid>/exe` 같은 것), `proc_pidpath` 경로에 있는 지금 파일을 비교해요. 그래서 가짜를 띄운 뒤 그 경로에 진짜 파일을 갖다 놓으면 속을 수 있어요. 코드 서명 확인(같은 팀 ID)으로 바꾸는 일로 남겨 두었어요. Windows는 실행 중인 이미지를 잠가서, Linux는 `/proc/<pid>/exe`를 읽어서 이 문제가 없어요. 승인(`approval_daemon`)도 같은 `secure_request`를 거쳐서, 확인되지 않은 데몬이면 앱 안 Broker로 가요.
  - **연결 직후의 확인(Linux·macOS)**: 앱은 연결 직후, 데몬이 그 연결을 accept하기 전에 상대를 물어요. 그런 연결은 Linux `/proc/net/tcp`에서 inode가 0이고, macOS에서는 어느 프로세스의 fd에도 없어요. 그래서 처음에는 아무도 찾지 못해, Linux 앱이 자기 데몬을 늘 믿지 못했어요(Ubuntu CI에서 드러남). 이제 accept 전의 연결은 그 로컬 주소에서 listen하는 소켓의 주인(서버)으로 봐요. 클라이언트 소켓은 늘 주인이 있어서, 데몬이 앱을 확인하는 쪽은 바뀌지 않아요.
  - **시작할 때 한 번 점검(`peers_can_be_told`)**: 앱은 데몬을 쓰기 전에, 이 OS가 로컬 연결의 상대를 알려 주는지 자기 연결로 한 번 점검해요. accept 전과 후, 양쪽 방향을 모두 봐요. 안 되면 데몬을 아예 쓰지 않아요(링크도, 승인도). 모든 것이 데몬 이전처럼 앱 안에서 돌아요. `trusted`도 같은 점검을 따라서, 이런 시스템에서는 어떤 데몬도 믿지 않아요. 확인 실패가 "모름"이면 데몬을 다시 시작하지도 않아요. 다시 시작해도 새 데몬 역시 확인할 수 없기 때문이에요. 맥 CI가 이 점검(`this_os_tells_who_is_at_the_other_end`)을 통과하지 못하면, 맥에서는 데몬을 쓰지 않는 쪽으로 정해요. 코드 서명 확인과 함께 후속 일로 남겨요.
  - **테스트**: 데몬 테스트(`daemon_link`의 `linked`, `approval_daemon`)는 상대를 알 수 없는 OS에서 건너뛰지 않아요. 대신 앱 안으로 떨어지는지 검사해요. 터미널과 런타임이 앱 안에서 뜨는지, 데몬에는 아무것도 없는지, 키가 가지 않는지, 프롬프트가 앱 id로 앱 안에 남는지를 봐요.
  - **OS가 상대를 알려 주지 않으면 믿지 않아요**: 다른 사용자나 다른 네임스페이스의 `/proc`처럼 OS가 상대를 알려 주지 않으면, 데몬을 믿지 않아요. 그러면 터미널·런타임·승인을 앱 안에서 처리해요(안전한 쪽). 이 경우를 흉내 내는 테스트가 있어요(`NO_PEER`).
  - `install()`은 크기가 아니라 내용을 비교해요. 같은 크기의 다른 바이너리가 놓여 있으면 바꿔 놓아요(실행 중이라 바꿀 수 없으면 그 데몬은 확인을 통과하지 못해요).
  - `/api/shutdown`은 앱만으로 좁히지 않았어요. CLI의 `maestro daemon stop`도 써야 하고, 에이전트는 그 CLI를 PATH에 갖고 있어요. 그래서 좁혀도 막지 못해요. 끄는 것은 서비스 중단일 뿐이고, 그 뒤 자리를 차지한 가짜는 위 확인 때문에 아무것도 받지 못해요.
- **키 하나**: 앱의 링크는 단계 5의 실행 키(`approval_daemon::run_key()`)를 그대로 써요. 승인과 터미널·런타임이 한 키로 묶여요.
- **단계 6에 남는 일**: 앱을 닫았다 열면 키가 바뀌어서, 새 앱은 옛 프로세스에 다시 붙을 수 없어요. 키를 안전하게 넘겨받는 방법(예: OS 자격 증명 저장소)은 단계 6에서 정해요.

### 확인한 것

- 주인 키:
  - 토큰만, 다른 키, 짧은 키로 kill·replay·`tree-gone`을 하면 403이에요.
  - `list`는 남에게 빈 목록이고, 주인에게도 키를 보여 주지 않아요. 다른 키의 `kill-owner`는 0개를 kill해요.
  - 토큰만 가진 WebSocket과 다른 키의 WebSocket은 출력을 받지 못하고, 그쪽에서 보낸 입력과 입력 끝은 무시돼요.
  - 다른 키의 연결은 lease를 유지하지 못해요.
  - 실제 데몬 프로세스에서도 같고(`#[ignore]`), `daemon.json`·`daemon.log`·`daemon.token`에 키가 없어요.
  - 실제 데몬에 다른 프로그램(curl)이 토큰과 지어낸 키로 `/api/proc/spawn`·`/api/pty/spawn`·`kill-owner`를 보내면 403이고, 그 명령은 실행되지 않아요(표시 파일이 생기지 않음). 앱 확인을 일부러 없애면 200이 나와 테스트가 실패하는 것도 확인했어요.
  - 다른 앱을 섬기는 데몬은 우리에게 아무것도 띄우지 않아요. 터미널과 런타임은 앱 안에서 떠요.
  - CLI로 띄운 데몬(앱 없음)은 앱의 `ensure`가 다시 시작해요.
  - 가짜 python 서버(`daemon::fake_daemon`, `#[ignore]`)를 띄워 시험했어요. 이 서버는 `daemon.json`과 토큰을 차지하고, 앱을 섬기는 것처럼 hello에 답하고, 승인 대기에 곧장 "allow"를 줘요.
    - 앱의 `ensure`가 거절해요. 키를 준 WebSocket과 `secure_request`도 Untrusted예요.
    - 가짜가 받은 요청 기록에 키, `X-Maestro-Client`, spawn이 없어요.
    - 승인은 가짜의 "allow"를 받지 않아요. 앱 안에서 사용자 답을 기다려요.
    - 확인을 일부러 끄면 두 테스트가 실패해요(승인 쪽은 "allowed without the user").
  - 이 빌드가 아닌 데몬(진짜 `maestro-cli`에 바이트 하나를 덧붙인 닮은꼴)을 실제로 띄우면, 앱의 `ensure`는 "이 앱의 데몬이 아니에요"로 거절해요. 키를 준 WebSocket, `secure_request`(목록·승인)도 Untrusted예요. 터미널은 앱 안에서 뜨고, 데몬에는 하나도 뜨지 않아요. 같은 자리에 진짜 빌드를 띄우면 다시 믿어요. 확인을 일부러 끄면 이 테스트가 실패하는 것도 확인했어요.
  - 실제 데몬에 curl이 주인 키를 붙여 WebSocket을 열면 403이에요. 업그레이드 전에 거절해요. 이 확인이 101 뒤에 있던 동안에는 테스트가 실패해서, 순서를 바로잡았어요.
- 핸들 상속:
  - 우리 쪽에 열린 소켓을 일부러 상속 가능하게 해 두고 런타임 자식을 띄워도, 그 소켓은 우리와 함께 닫혀요. std 경로로 바꾸면 이 테스트가 실패해요(자식이 소켓을 쥠).
  - 실제 데몬에서 `/api/proc/spawn`·`/api/pty/spawn`의 응답을 끝까지 읽어도 리셋이 없어요. 고치기 전에는 4번 모두 리셋이었어요.
  - 키 비교를 일부러 없애면 이 테스트들이 실패하는 것도 확인했어요.
- `pipeproc`: 입력을 읽고, stdout·stderr를 따로 내고, 환경 변수가 전달되고, 종료 코드가 와요. `Command`가 `PipeReq`로 바뀌어요.
- `daemon_link`:
  - 런타임 프로세스가 링크로 입력을 받고 두 스트림을 내요.
  - `acp::Client`가 데몬의 프로세스 위에서 요청에 답을 받고, 입력이 끝나면 프로세스가 끝나요.
  - 데몬이 사라지면 끝나고, 연결이 없으면 데몬에 띄우지 않아요.
- `a_runtime_process_runs_in_a_real_daemon_process`(`#[ignore]`): 실제 데몬 프로세스에서 런타임 프로세스의 부모가 데몬이고, 링크로 오가요.

## 단계 6: 닫아도 안 꺼짐

### 무엇이 바뀌었나

- **터미널은 남아요**: 앱을 닫아도 데몬이 돌리는 터미널(PTY: CLI 보기 에이전트, 터미널 탭)은 끝나지 않아요.
  - 앱을 정상적으로 닫으면 데몬에 `kill-owner {keepTerminals: true}`를 보내요. 이 앱의 채팅 런타임만 끝나고 터미널은 남아요.
  - 앱이 죽었을 때도 lease(10초)는 채팅 런타임만 끝내요. 터미널은 남아요.
  - 앱 안에서 돈 터미널(데몬이 없었을 때)은 지금처럼 끝나요.
- **다시 붙기(`adopt`)**: 데몬의 프로세스마다 앱이 부르는 이름(`name`: 워크트리 경로, `term:<id>`)을 같이 기억해요.
  - 다시 연 앱이 같은 이름으로 터미널을 시작하려 하면, `DaemonPty::spawn`이 먼저 `/api/pty/adopt`로 그 터미널을 새 키로 넘겨받아요. 그러면 새로 띄우지 않아요.
  - 넘겨받은 뒤에는 데몬이 들고 있던 출력(1 MB)을 처음부터 다시 받아요. 그래서 그동안의 화면이 그대로 보여요(`catch_up_one`).
  - 에이전트는 그 워크트리에 남은 터미널이 있으면(`/api/pty/left`) 채팅 대신 CLI로 시작해서 그 터미널에 붙어요. 같은 대화에 프로세스가 둘 생기지 않게 하려는 거예요.
- **다시 연 앱의 키**: 실행 키는 실행마다 새로 만들어요(메모리에만 있어요). 그래서 옛 키를 넘겨받지 않고, 터미널의 주인을 새 키로 바꿔요.
  - 넘겨받기(`adopt`)와 남은 목록(`left`)은 OS로 확인한 앱 실행 파일만 할 수 있어요(`peer::of`). 그래서 토큰을 읽은 다른 프로그램은 넘겨받지 못해요.
  - 주인 앱이 아직 붙어 있는 터미널(키를 준 WebSocket이 열려 있음)은 넘겨받지 않아요. 그 경우 새 앱은 자기 터미널을 새로 띄워요.
  - 넘겨받은 뒤 옛 키로는 그 터미널에 닿지 않아요.
  - 출력은 그 순간의 주인 키에게 가요(데몬 장부의 `owner`가 바뀔 수 있음).
- **완전히 끝내기**: 설정 → 일반 → 끄기의 [완전히 끝내기](`quit_all`)예요. 모든 에이전트를 끝내고, 데몬의 이 앱 것을 모두 끝내고, 데몬을 멈춰요. `maestro daemon stop`도 데몬과 그 프로세스를 모두 끝내요.
- **창 닫기 확인**: 데몬에 남는 터미널의 에이전트는 "일하는 에이전트" 목록에 들어가지 않아요. 닫아도 멈추지 않기 때문이에요. 트레이는 두지 않았어요. 창을 닫으면 앱은 꺼지고, 남는 것은 데몬이에요.

### 결정 기록

- **채팅 런타임은 남기지 않고 이어 가기로**: 채팅 런타임(ACP·Codex·pi)의 프로세스는 데몬에 있지만, 프로토콜 상태는 앱에 있어요. 상태는 기다리는 요청 id, 진행 중인 턴, 권한 요청 같은 것이에요(단계 4). 앱이 닫힌 동안에도 런타임은 권한 요청을 보낼 수 있는데, 그 요청을 들고 기다려 줄 쪽이 없어요. 다시 연 앱이 중간부터 stdout을 읽어도 이미 지나간 요청과 응답을 맞출 수 없고요. 그래서 이번 단계에서는 앱을 닫으면 채팅 런타임을 끝내요. 다시 켜면 지금처럼 저장된 세션 id로 대화를 이어 가요(`session/load`, `thread/resume`). 채팅 런타임까지 남기려면 런타임 상태(`AcpRuntime` 등)를 데몬으로 옮겨야 해요. 그러면 승인 장부(단계 5)가 권한 요청을 들고 있으면 돼요. 그래서 다음 단계의 일로 남겨요.
- **터미널은 다시 붙기만 하면 돼요**: 터미널은 바이트 스트림이라, 데몬이 들고 있는 출력을 다시 보내면 화면이 이어져요. 프로토콜 상태가 없어요. 앱 쪽 해석(`Scrollback`, transcript `LiveTail`)은 다시 보낸 출력과 transcript 파일로 다시 만들어져요.
- **키는 넘기지 않고 바꿔요**: 옛 키를 디스크에 두면(OS 자격 증명 저장소 등) 다른 프로세스가 읽을 길이 생겨요. 그래서 새 앱이 앱 실행 파일임을 OS로 확인받고, 주인이 떠난 터미널만 새 키로 바꿔요. 단계 5의 승인은 앱을 닫으면 끝나는 런타임의 것이라 넘겨받을 일이 없어요.
- **트레이 없음**: 이슈의 옵션 B(트레이로 숨기기) 대신, 창을 닫으면 앱은 꺼지고 데몬이 터미널을 들고 있어요. "완전히 끝내기"는 설정에 둬요(자주 쓰지 않아서요).
- **lease는 채팅 런타임에만**: 데몬이 다시 붙을 수 없는 것(채팅 런타임)만 앱이 떠나면 끝내요. 터미널은 앱이 돌아오거나, 사용자가 끝내거나, 완전히 끝낼 때까지 남아요.
- **이 앱의 다른 빌드**: 앱을 업데이트해 바이트가 달라지면, 남은 터미널이 있는 동안 옛 데몬은 바쁜 상태예요. 그래서 새 앱은 그 데몬을 믿지 않고(단계 4의 확인) 앱 안에서 돌아요. 옛 데몬의 터미널을 새 빌드가 넘겨받는 일은 업데이트(단계 7)에서 다뤄요.

### 확인한 것

- 같은 프로세스 안 데몬(`daemon_link` 테스트):
  - 앱이 닫혀도 런타임은 끝나고 터미널은 lease가 지나도 남아요.
  - 다시 연 앱(새 키)이 같은 이름으로 넘겨받으면 닫히기 전 출력이 먼저 오고, 새 입력도 되고, 같은 pid예요. 옛 키로는 쓸 수 없고, 남은 목록은 비어요.
  - 다른 앱이 붙어 있는 터미널은 넘겨받지 않아요.
  - `kill-owner`(완전히 끝내기)는 터미널까지 끝내요.
  - lease 테스트는 런타임 기준으로 바꿨어요.
- 실제 데몬 프로세스(`a_real_daemon_keeps_a_terminal_for_the_reopened_app`, `#[ignore]`):
  - 앱 연결이 끊기고 11초가 지나도 터미널이 남아요.
  - 앱이 아닌 curl은 `/api/pty/left`와 `/api/pty/adopt`에서 403이에요.
  - 다시 연 앱이 같은 pid를 넘겨받아 닫히기 전 출력을 보여 줘요.
