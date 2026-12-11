---
title: 승인 요청과 응답 (데몬 단계 5 준비)
area: architecture
status: in-progress
files: [src-tauri/src/approval_broker.rs, src-tauri/src/approval.rs, src-tauri/tests/daemon_it.rs]
related: [architecture/daemon.md, architecture/daemon-update.md, architecture/local-server.md, architecture/runtime-events.md]
updated: 2026-12-11
---

# 승인 요청과 응답 (데몬 단계 5 준비)

## 요약

이슈 #72 데몬의 단계 5(승인을 데몬으로) 준비예요. 승인 카드는 "요청 이벤트를 보내고, 답을 id로 받는" 모양이 됐어요. 기다리는 장부(`approval_broker.rs`의 `Broker`)는 Tauri 앱을 몰라요. 알리는 일은 `Sink`(단계 1의 이벤트 싱크)로, 답은 `answer(id, choice)`로 받아요. 그래서 단계 5에서는 장부를 데몬으로 옮기고, 싱크를 WebSocket으로, 답을 HTTP 명령으로 바꾸기만 하면 돼요. 앱에서 보이는 것은 그대로예요.

## 구조

- **`Broker`** (`approval_broker.rs`): 답을 기다리는 승인들. 복제하면 같은 장부를 나눠 가져요.
  - `ask(sink, worktree, req) → Ticket`: id를 매기고, `agent://approval`을 싱크로 보내고, 그 에이전트의 채팅 스트림에 `ApprovalRequested`를 넣어요.
  - `answer(id, "allow"|"always"|"deny"|"cli") → bool`: 아무 스레드·프로세스·연결에서나 불러요. 이미 답했거나, 거둬졌거나, 시간이 지났으면 false예요.
  - `settle(worktree, turn, tool_call)`: TUI에서 먼저 답해진 승인을 거둬요.
  - `pending()`: 새로 열린 창이 보여 줄 남은 승인(id 순).
  - `request(...)`: `ask` 뒤 `wait`. 지금 모든 런타임이 이걸로 물어요.
- **`Ticket::wait(still_waiting)`**: 답, 시간 초과(`wait_max`), 묻는 쪽이 그만둠(`still_waiting`이 false), 거둬짐 가운데 하나로 끝나요. 끝나면 `agent://approval-done`을 보내고 스트림에 `ApprovalResolved`를 넣어요. 답이 없으면 선택은 None이에요. 침묵이 허용이 되는 일은 없어요.
- **`Approvals`** (`approval.rs`): 로컬 서버(훅, `/api`, 토큰)는 그대로이고, 승인 장부만 `Broker`에 맡겨요. `request(app, …)`는 `sink::of_app(app)`을 넘겨 위임해요. 호출부(`agent.rs`, `screen.rs`, 훅)는 바뀌지 않았어요.
- 타입(`Approval`, `ApprovalReq`, `Choice`)은 `approval_broker.rs`로 옮기고 `approval.rs`에서 다시 내보내요(`crate::approval::…` 경로 그대로).

## 단계 5에서 할 일 (이 준비 위에)

1. 데몬이 `Broker`를 하나 갖고, 런타임(단계 4에서 데몬으로 옮겨진)이 데몬의 싱크로 `ask`해요.
2. 데몬 서버에 `POST /api/approval/answer {id, choice}`와 `GET /api/approvals`(= `pending`)를 더해요. 앱의 `answer_approval`·`list_approvals` 명령은 이 둘을 불러요.
3. 다시 연결한 앱은 `GET /api/approvals`로 떠 있는 카드를 다시 그려요(WebSocket이 끊긴 사이의 `agent://approval`을 잃어도).
4. PTY 훅 서버(`/permission/…`)도 데몬으로 옮겨요. 훅의 curl은 연결을 쥐고 기다리니, 데몬이 그 연결을 쥐어요.
5. `tests/daemon_it.rs`에 "WebSocket으로 `agent://approval`을 받고 HTTP로 답하면 기다리던 쪽이 그 답을 받는다"를 더해요.

## 결정 기록

- 2026-12-11: **기다림은 그대로 동기**. 런타임의 `Ask`(ACP, Codex)와 훅 연결은 원래 자기 스레드에서 답을 기다려요. 콜백·async로 바꾸면 호출부를 모두 고쳐야 해서, 기다리는 쪽은 `Ticket::wait`로 두고 "알림·답"만 앱에서 떼었어요.
- 2026-12-11: **새 파일로 분리**. `approval.rs`에는 서버·훅·토큰이 섞여 있고, 데몬 단계 3과 같은 자리를 고치지 않으려고 장부를 `approval_broker.rs`로 뺐어요. `Approvals`의 공개 메서드는 그대로예요.
- 2026-12-11: **기다림 확인 간격 1초는 그대로**. 짧은 `wait_max`(테스트)는 그만큼만 기다려요.

## 확인한 것

- `approval_broker` 단위 테스트(`Recorder` 싱크): 다른 스레드의 답이 기다림을 끝냄(요청·완료 이벤트가 싱크로만 나감, 두 번째 답은 false), 묻는 쪽이 그만두면 거둬짐, 시간 초과는 None(허용 아님), TUI에서 답해진 것만 `settle`로 거둬짐(다른 에이전트·다른 호출은 남음), 모르는 답은 CLI로 넘김.

## 데몬 통합 테스트 장치 (`src-tauri/tests/daemon_it.rs`)

데몬을 밖에서 검사하는 장치예요. `cargo test`가 빌드한 `maestro-cli`로 임시 `--dir`에 진짜 데몬을 띄우고, 데몬 코드와 아무것도 나누지 않은 채 TCP로 말해요(HTTP 요청, WebSocket 핸드셰이크와 프레임 읽기를 테스트 안에 따로 구현).

- 검사: 시작 전 `status`(종료 코드 3), `start` 뒤 파일(`daemon.json`, `daemon.token`, `daemon.lock`, 버전 폴더), 틀린 토큰은 401(HTTP·WebSocket 모두), `status`·`hello`의 버전과 능력, WebSocket 두 개가 hello 뒤 `emit`을 받음, 나간 클라이언트는 세지 않음, `restart`(새 pid·새 토큰, 옛 연결이 끊기고 새 연결이 다시 이벤트를 받음), 두 번째 `start`는 같은 데몬, `stop` 뒤 파일과 포트 정리.
- `Harness`가 끝날 때(`Drop`) 데몬을 멈추고 폴더를 지워서, 실패해도 데몬이 남지 않아요.
- 단계 3·4·5는 같은 장치에 자기 검사를 더하면 돼요(예: 위 "단계 5에서 할 일" 5).
- **CLI 출력은 파이프로 받아요**(`Command::output()`). 처음엔 Windows에서 `start`가 띄운 데몬이 CLI의 stdout 파이프를 물려받아 끝나지 않았어요. 이 장치가 그걸 찾았고, 지금 데몬은 핸들을 물려받지 않고 떠요(`daemon.rs`: `CreateProcessW`, `bInheritHandles` 거짓). 다시 생기면 이 테스트가 멈춰요.
- `status`·`stop`은 출력 전체가 아니라 키 하나(`running`, `stopped`)와 종료 코드로 봐요. 출력에 키가 더해져도 깨지지 않게요.
