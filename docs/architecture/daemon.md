---
title: 백그라운드 데몬 (maestro daemon)
area: architecture
status: in-progress
files: [src-tauri/src/sink.rs, src-tauri/src/agent.rs, src-tauri/src/pty.rs, src-tauri/src/tui_wait.rs, src-tauri/src/stream.rs]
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
| 1 | 이벤트 싱크 추상화: 에이전트 코드가 `AppHandle::emit` 대신 `EventSink`로 보냄 | 이 문서 |
| 2 | 데몬 프로세스와 서버(`maestro daemon start/stop/restart/status`, `~/.maestro/daemon.json`, 로그, 토큰 파일, WebSocket 이벤트 + HTTP 명령, 버전·능력 교환), 앱이 데몬을 띄우고 연결 | 예정 |
| 3 | PTY 터미널을 데몬으로 | 예정 |
| 4 | 채팅 런타임(ACP/Codex/pi)을 데몬으로 | 예정 |
| 5 | 승인을 데몬으로 | 예정 |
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
