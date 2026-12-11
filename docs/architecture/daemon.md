---
title: 백그라운드 데몬 (maestro daemon)
area: architecture
status: in-progress
files: [src-tauri/src/daemon.rs, src-tauri/src/daemon_link.rs, src-tauri/src/bin/maestro-cli.rs, src-tauri/src/sink.rs, src-tauri/src/agent.rs, src-tauri/src/pty.rs, src-tauri/src/tui_wait.rs, src-tauri/src/stream.rs]
related: [architecture/agent-runtime.md, architecture/local-server.md, architecture/runtime-events.md]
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
| 3 | PTY 터미널을 데몬으로 | 예정 |
| 4 | 채팅 런타임(ACP/Codex/pi)을 데몬으로 | 예정 |
| 5 | 승인을 데몬으로: 장부는 데몬, 묻는 쪽(런타임)은 아직 앱([daemon-approvals.md](daemon-approvals.md)) | 완료 |
| 6 | 앱을 닫아도 데몬과 에이전트가 계속 돎, "Maestro 완전히 종료" | 예정 |
| 7 | 업데이트: 데몬 바이너리를 앱과 따로 설치, 일하는 에이전트가 없을 때만 데몬 교체 | 예정 |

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
- **앱** (`daemon_link.rs`): 시작할 때 백그라운드 스레드에서 `daemon::ensure`를 불러요. 데몬이 없으면 띄우고, 있으면 hello를 주고받은 뒤 WebSocket으로 연결해 둬요. 연결이 끊기면 2초 뒤부터 다시 시도해요(실패가 이어지면 최대 60초 간격). 받은 메시지는 아직 쓰지 않아요. 에이전트·PTY·승인은 그대로 앱 안에 있어요. `MAESTRO_NO_DAEMON=1`이면 이 연결을 통째로 끕니다.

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
