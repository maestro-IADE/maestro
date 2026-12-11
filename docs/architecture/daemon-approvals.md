---
title: 승인을 데몬으로 (데몬 단계 5)
area: architecture
status: in-progress
files: [src-tauri/src/approval_broker.rs, src-tauri/src/approval_daemon.rs, src-tauri/src/daemon_approval.rs, src-tauri/src/peer.rs, src-tauri/src/approval.rs, src-tauri/src/daemon.rs, src-tauri/tests/daemon_it.rs]
related: [architecture/daemon.md, architecture/daemon-update.md, architecture/local-server.md, architecture/runtime-events.md]
updated: 2026-12-11
---

# 승인을 데몬으로 (데몬 단계 5)

## 요약

이슈 #72 데몬의 단계 5예요. 승인 카드는 데몬이 맡아요. 데몬이 돌면 승인은 데몬 장부에 올라가고, 답은 데몬 HTTP(`POST /api/approval/answer`)로 받아요. 데몬 WebSocket으로는 아무것도 보내지 않아요(명령 내용이 토큰을 가진 누구에게나 보이지 않게). 답은 물은 앱 실행 파일에서 온 연결만 받아요(OS로 확인). 그 연결도 앱이 메모리에만 가진 키를 들어야 해요. 데몬 토큰 파일만으로는 답할 수 없어요. 묻는 쪽(Claude 훅, ACP·Codex 런타임, computer-use)은 아직 앱에 있어요(단계 4 전). 그래서 앱이 데몬에 물어 두고 데몬에서 답을 기다려요. 데몬이 없으면(`MAESTRO_NO_DAEMON=1`, 아직 안 뜸, 연결 실패, 이 경로가 없는 옛 데몬) 지금처럼 앱 안에서만 기다려요. 사용자에게 보이는 승인 동작은 그대로예요.

## 구조

```
런타임(앱) ─ Approvals::request ─ Broker(앱) ──ask/wait/done──▶ 데몬 장부(daemon_approval.rs)
                     ▲                │                               ▲
   카드(앱 창) ◀──────┘ agent://approval│      answer(앱의 answer_approval) ┘  물은 앱 실행 파일 + 키만
```

- **데몬 장부** (`daemon_approval.rs`, 두 바이너리가 함께 씀, std+serde_json만):
  - `POST /api/approval/ask` {worktreePath, toolName, toolInput, canAlways, turnId, toolCallId, cliAnswer, key} → {id}. `key`(16자 이상)는 따로 두고 내보내지 않아요. 묻는 연결의 실행 파일(`peer.rs`)도 승인과 같이 둬요. OS가 알려 주지 못하면 400이에요.
  - `POST /api/approval/answer` {id, choice, key} → {ok}. 처음 답만 `ok: true`예요. 두 번째는 `ok: false`, 없는 id는 404예요. 키가 다르거나, 물은 실행 파일이 아닌 연결이거나, OS가 알려 주지 못하면 403이에요.
  - `POST /api/approval/wait` {id, ms, key} → `{"state":"answered","choice"}` 또는 `{"state":"waiting"}`. 연결을 `ms`(최대 5초)만큼 쥐고 답을 기다려요. 없는 id는 404, 키가 다르면 403이에요.
  - `POST /api/approval/done` {id, key} → {ok, answer}: 내려요. 그 사이 들어온 답이 있으면 `answer`로 알려요.
  - `POST /api/approval/list` {key}: 그 키로 물은, 아직 답이 없는 승인들(id 순). 물은 실행 파일에서 온 연결에만 보여요(명령 내용이 보여서).
  - 묻는 쪽이 30초 동안 `wait`하지 않으면(앱이 꺼지거나 죽음) 그 승인은 내려가요.
  - WebSocket으로는 아무것도 보내지 않아요(아래 결정 기록).
  - id는 첫 승인 때의 시각(ms)부터 세요. 앱 안 장부의 id(1부터)와도, 다시 시작하기 전 데몬의 id와도 겹치지 않아요.
  - `daemon.rs`의 `handle`에는 `/api/approval…`을 이 장부로 넘기는 갈래 하나만 있어요. 장부는 데몬 포트마다 하나예요(프로세스에 데몬 하나, 테스트는 여럿).
- **앱 쪽 연결** (`approval_daemon.rs`): `Broker`의 `Remote`를 데몬 HTTP로 구현해요. `daemon.json`과 토큰 파일을 그때그때 읽어요. `MAESTRO_NO_DAEMON=1`이면 쓰지 않아요.
  - 앱 실행마다 키(`run_key`, 64자 무작위)를 하나 만들어 메모리에만 둬요. 모든 요청 본문에 실어 보내요.
  - 데몬 토큰은 `~/.maestro/daemon.token`에 있어서, 같은 사용자로 도는 에이전트도 읽을 수 있어요. 그래서 토큰은 "데몬에 말할 수 있음"까지만이고, 승인에 답하는 건 키가 정해요.
- **`Broker`** (`approval_broker.rs`): 데몬에 맡긴 승인도 앱 장부에 같이 둬요(묻는 스레드, 카드, TUI `settle`).
  - `ask_via(sink, worktree, req, remote)`: 데몬에 먼저 묻고, 받은 id를 카드에도 써요. 데몬이 받지 않으면 앱 id로 앱 안에서만 둬요.
  - `answer(id, choice)`: 데몬에 맡긴 승인이면 데몬으로 보내요(두 번째 답은 데몬이 false). 데몬에 닿지 않으면 앱 안에서 답해요.
  - `Ticket::wait`: 데몬에 맡긴 승인은 데몬에서 1초씩 기다리고, 그 사이 앱 쪽도 봐요(`settle`로 거둬짐, 데몬에 닿지 않을 때 앱에서 준 답).
    - 데몬이 그 승인을 모르면(404·403, 다시 시작됨): 바로 앱 안에서만 기다려요.
    - 답이 없으면(시간 초과, 연결 거절): 세 번 이어질 때까지 다시 물어요. 세 번째에 앱 안으로 넘겨요.
    - 앱 안으로 넘길 때 데몬에서 내리기(`done`)를 해 봐요. 다른 클라이언트의 카드가 내려가고, 그 사이 데몬이 받은 답이 있으면 그 답을 써요.
    - 끝나면 데몬에서도 내려요(`done`).
- **`Approvals::request`** (`approval.rs`): `crate::home(app)`의 데몬을 `remote`로 넘겨요. 호출부(`agent.rs`의 ACP·Codex `Ask`, `screen.rs`, 훅 서버)는 바뀌지 않았어요.

## 누가 답하나 (`peer.rs`)

- **위협 모델:** 에이전트는 사용자와 같은 계정으로 돌아요. 그래서 `~/.maestro/daemon.token`을 읽고 데몬에 HTTP로 말할 수 있어요. 앱 전용 비밀을 파일에 두어도 같은 계정이면 읽혀요. 막으려는 것은 "파일을 읽고 curl 한 줄"로 다른 에이전트의 승인을 허용하는 일이에요. 프롬프트 주입 하나로 그렇게 될 수 있어요.
- **확인:** 데몬은 연결의 상대 프로세스를 OS에 물어요(127.0.0.1 TCP 연결의 소유 pid → 그 실행 파일의 전체 경로).
  - Windows: `GetExtendedTcpTable`(`TCP_TABLE_OWNER_PID_CONNECTIONS`)로 pid, `QueryFullProcessImageNameW`로 경로.
  - Linux: `/proc/net/tcp`에서 연결의 소켓 inode, `/proc/<pid>/fd`에서 `socket:[inode]`를 쥔 프로세스, `/proc/<pid>/exe`.
  - macOS: libproc(`proc_listallpids`, `proc_pidinfo(PROC_PIDLISTFDS)`, `proc_pidfdinfo(PROC_PIDFDSOCKETINFO)`)으로 pid, `proc_pidpath`로 경로. `socket_fdinfo`는 xnu `proc_info.h`의 배치대로 오프셋으로 읽어요. CI의 macOS 테스트가 이 배치를 확인해요.
  - 그 밖의 OS, 또는 찾지 못하면: None → 거절.
- **누구와 대조하나:** 승인을 물은 연결의 실행 파일이에요(지금은 Maestro 앱). 답과 목록은 그 실행 파일과 전체 경로가 같은 연결만 받아요(Windows는 대소문자 무시). curl, 셸, 에이전트가 띄운 프로그램, 다른 폴더에 앱 이름으로 둔 사본은 모두 거절이에요.
- **거절돼도 사용자의 답은 살아 있어요.** 앱의 답이 데몬에서 거절되면(확인 실패) `Broker::answer`가 앱 안에서 답해요. 데몬을 쓰지 않을 때와 같아요.
- **한계:** 같은 계정의 프로세스를 OS가 완전히 막지는 못해요.
  - 앱 프로세스에 코드를 넣기(디버그 API, DLL 주입)나 메모리 읽기(키).
  - 사용자 폴더에 설치된 앱 실행 파일을 바꿔치기(Windows는 실행 중인 파일도 이름을 바꿀 수 있어요).
  - 앱 창을 직접 조작하기(화면 클릭).
  - 이 확인은 "토큰 파일 + curl"을 "다른 프로세스 조작이나 바꿔치기"로 올리는 문턱이에요. 샌드박스가 아니에요.
- `peer::of(stream)`은 공용이에요. 단계 3의 터미널 경로(`/api/pty/spawn·kill·kill-owner·replay·list`, WebSocket의 `pty.write`·`pty.resize`)는 아직 토큰만 봐요. 토큰을 읽은 에이전트가 다른 에이전트의 TUI 승인에 키를 넣거나 사용자 터미널에 명령을 넣을 수 있어서, 같은 확인을 걸어야 해요(WebSocket은 연결할 때 한 번 보고 owner와 묶기). 승인 경계와 같은 문제라 단계 3 쪽에서 고쳐요.

## 그대로인 것

- 시간 제한: 훅의 승인은 590초(`WAIT_MAX`, 훅 curl 600초 안). 시간이 지나면 Timeout이고, 허용이 되지 않아요.
- 두 번 답: 처음 답만 들어가요. 데몬에서도, 앱 안에서도 같아요.
- 창을 닫는 건 답이 아니에요. 답은 `answer`로만 들어와요.
- 건너뛰기 모드(bypassPermissions)는 묻기 전에 런타임이 정해요. 이 경로를 타지 않아요.
- computer-use(`screen.rs`)는 권한 모드와 상관없이 매번 카드를 띄워요(`request`, `still_waiting`은 늘 참).
- TUI에서 먼저 답한 승인은 `settle`로 거둬지고, 데몬에서도 내려가요.
- 답하는 길은 예전처럼 앱 창(`answer_approval`)뿐이에요. 에이전트는 데몬 토큰을 읽어도 승인에 답할 수 없어요(위 "누가 답하나").

## 단계 4 뒤에 할 일

- 런타임이 데몬으로 가면 런타임이 데몬 장부에 바로 물어요(HTTP 왕복 없이). 그때 카드 이벤트(`agent://approval`, `agent://approval-done`)를 데몬 WebSocket으로 다시 보내되, `peer::of`로 확인한 앱 연결에만 보내요(모든 클라이언트에 보내면 명령 내용이 토큰을 가진 누구에게나 보여요). 앱은 그걸 받아 창에 넘겨요(`daemon_link`). 지금은 묻는 쪽이 앱이라 앱이 카드 이벤트를 직접 창에 보내요.
- 새로 연결한 창은 `POST /api/approval/list`로 떠 있는 카드를 다시 그려요(지금의 `list_approvals`는 앱 장부를 읽어요. 데몬에 맡긴 승인도 거기 있어요).
- 묻는 쪽이 데몬이 되면 대조할 "물은 실행 파일"이 없어요. 그때는 앱이 hello에서 자기 경로를 알리고, 데몬이 그 연결의 실제 경로(`peer::of`)와 대조해 "앱 실행 파일"로 기억해요. 다만 무엇을 앱으로 믿을지(처음 알린 것, 설치 위치)는 그때 정해요(열린 것).
- PTY 훅 서버(`/permission/…`)도 데몬으로 옮겨요. 훅의 curl은 연결을 쥐고 기다리니 데몬이 그 연결을 쥐어요.
- 능력 이름 `approvals`를 `CAPABILITIES`에 더해요(아래 결정 기록).

## 결정 기록

- 2026-12-11: **기다림은 그대로 동기**. 런타임의 `Ask`(ACP, Codex)와 훅 연결은 원래 자기 스레드에서 답을 기다려요. 콜백·async로 바꾸면 호출부를 모두 고쳐야 해서, 기다리는 쪽은 `Ticket::wait`로 두고 "알림·답"만 앱에서 떼었어요.
- 2026-12-11: **새 파일로 분리**. `approval.rs`에는 서버·훅·토큰이 섞여 있고, 데몬 단계 3과 같은 자리를 고치지 않으려고 장부를 `approval_broker.rs`로 뺐어요. `Approvals`의 공개 메서드는 그대로예요.
- 2026-12-11: **기다림 확인 간격 1초는 그대로**. 짧은 `wait_max`(테스트)는 그만큼만 기다려요.
- 2026-12-11 (단계 5): **묻는 쪽이 앱에 있는 동안은 앱이 데몬에 넘겨요.** 런타임은 단계 4 전까지 앱에 있어요. 앱이 데몬 장부에 물어 두고, 답은 데몬에서 기다려요. 답은 물은 앱의 키를 가진 쪽만 할 수 있어요(아래 "리뷰 뒤" 기록).
- 2026-12-11 (단계 5): **답은 HTTP로 기다려요(WebSocket 아님).** `wait`가 연결을 최대 1초 쥐었다 놓는 걸 되풀이해요. WebSocket이 끊긴 사이 답이 지나가도 잃지 않고, `daemon_link`(단계 3이 고치는 중)를 건드리지 않아요.
- 2026-12-11 (단계 5): **카드는 앱이 창에 직접 보내요.** 데몬의 WebSocket 이벤트를 창으로 넘기는 일은 `daemon_link`의 몫이라 단계 4에서 해요. 지금 넘기면 같은 카드가 두 번 와요.
- 2026-12-11 (단계 5): **데몬에 닿지 않으면 앱 안에서 이어요.** 물을 때 닿지 않으면 처음부터 앱 안에서 기다려요. 기다리는 중에 데몬이 사라지거나 다시 시작하면 그 뒤로는 앱 안에서 받아요. 카드는 그대로 떠 있고, 답이 사라지지 않아요.
- 2026-12-11 (단계 5): **id는 데몬이 매겨요.** 카드·스트림·데몬이 같은 id를 써요. 앱 id(1부터)와 겹치지 않게 데몬은 시각(ms)부터 세요. JS 숫자 범위(2^53) 안이에요.
- 2026-12-11 (단계 5): **능력 이름은 아직 더하지 않아요.** `CAPABILITIES`는 단계 3이 같은 줄을 고치는 중이에요. 이 경로가 없는 옛 데몬은 404로 답하니, 앱은 그걸 보고 앱 안에서 기다려요. 능력 이름은 다음 데몬 PR에서 더해요.
- 2026-12-11 (단계 5): **묻는 쪽이 30초 조용하면 내려요.** 앱이 죽어 `done`을 못 보내도 데몬 목록에 승인이 남지 않게요. 살아 있는 앱은 1초마다 `wait`해요.
- 2026-12-11 (단계 5, 리뷰 뒤): **답하는 권한은 토큰이 아니라 묻는 쪽의 키.** 데몬 토큰은 에이전트도 읽을 수 있는 파일이라, 토큰만으로 답을 받으면 bypass 권한 에이전트가 다른 에이전트의 승인(default·plan 워커, computer-use 카드)을 사용자 대신 허용할 수 있었어요. 앱 실행마다 메모리에만 있는 키를 물을 때 넘기고, 답·기다림·내림·목록은 그 키가 있어야 해요. 그래서 지금 답할 수 있는 클라이언트는 물은 앱뿐이에요. `GET /api/approvals`는 `POST /api/approval/list {key}`로 바꿨어요.
- 2026-12-11 (단계 5, 지휘 결정): **답과 목록은 OS가 알려 준 상대 실행 파일로 가려요.** 토큰도, 파일에 둔 비밀도 같은 계정의 에이전트가 읽을 수 있어서요. 위 "누가 답하나"의 위협 모델과 한계를 따라요. 확인하지 못하면 거절해요(안전 쪽). 키(앱 메모리)는 그대로 두어 두 겹이에요.
- 2026-12-11 (단계 5): **대조할 경로는 hello의 주장이 아니라 묻는 연결에서 OS가 알려 준 경로예요.** 지금 묻는 쪽은 앱이라, 앱이 경로를 말할 필요 없이 데몬이 직접 알아내요. 믿을 주장이 하나 줄고, "처음 알린 쪽을 믿기" 같은 규칙이 필요 없어요. 데몬이 직접 묻게 되면(단계 4) hello 경로 대조를 더해요.
- 2026-12-11 (단계 5): **macOS는 libproc를 직접 선언해요.** `libc` 크레이트에 `socket_fdinfo`가 없고, `lsof`를 부르지 않으려고요. 오프셋은 xnu 헤더 배치대로이고, 테스트(같은 프로세스 연결 → 자기 pid, curl 연결 → curl)가 CI macOS에서 확인해요.
- 2026-12-11 (단계 5, 지휘 결정): **데몬은 승인을 WebSocket으로 보내지 않아요.** 처음에는 `agent://approval`·`agent://approval-done`을 모든 WebSocket 클라이언트에 보냈어요. 그러면 토큰을 읽은 에이전트가 다른 에이전트의 명령 내용(`toolInput`)을 볼 수 있어요. 앱은 그 이벤트로 카드를 그리지 않으니(직접 그려요) 뺐어요. 단계 4 뒤에 필요하면 `peer::of`로 앱 연결에만 보내도록 다시 넣어요.
- 2026-12-11 (단계 5, 리뷰 뒤): **한 번 답이 없다고 데몬을 놓지 않아요.** `wait` 한 번의 오류로 앱 안으로 넘기면, 데몬에 남은 카드에 준 답(`ok: true`)이 버려졌어요. "모르는 승인"(404·403)일 때만 바로 넘기고, 답 없음은 세 번 이어질 때 넘겨요. 넘길 때 `done`으로 데몬의 카드를 내리고, 그 사이 받은 답을 가져와요.

## 확인한 것

- `approval_broker` 단위 테스트(`Recorder` 싱크):
  - 다른 스레드의 답이 기다림을 끝내요. 요청·완료 이벤트는 싱크로만 나가고, 두 번째 답은 false예요.
  - 묻는 쪽이 그만두면 거둬져요.
  - 시간 초과는 None이에요(허용 아님).
  - TUI에서 답해진 것만 `settle`로 거둬져요(다른 에이전트·다른 호출은 남음).
  - 모르는 답은 CLI로 넘겨요.
  - 가짜 데몬(`Remote`)으로:
    - 데몬에 맡긴 승인은 데몬으로 답해요(두 번째는 false). `settle`하면 데몬에서도 내려요.
    - 데몬이 사라지면 앱 안에서 답해요. 물을 때 없으면 앱 id예요.
    - 답 없음 두 번은 데몬을 놓지 않아요. 계속 없으면 앱 안으로 넘기고, 데몬이 그 사이 받은 답은 `done`으로 가져와요.
- `peer` 테스트(이 컴퓨터는 Windows, 같은 테스트가 CI의 Linux·macOS에서도 돌아요): 같은 프로세스의 연결 → 자기 pid와 자기 실행 파일, curl의 연결 → curl의 pid와 curl 실행 파일, `/proc/net/tcp` 줄 읽기, 경로 비교(Windows만 대소문자 무시).
- `daemon_approval` 단위 테스트: 묻기·한 번 답·기다림·내림(내릴 때 답을 알려 줌), 키는 목록에도 나가지 않음, 키가 있어도 물은 실행 파일이 아니면(curl, 다른 폴더의 maestro.exe, bash, 알 수 없음) 답·목록이 거절, OS가 알려 주지 못한 물음은 400, 키 없음·다른 키는 답·기다림·내림 403이고 목록은 빔, 키 없는 물음은 400, 쥐고 있던 `wait`가 답에 바로 끝남, 조용한 묻는 쪽의 승인은 내려감.
- `approval_daemon` 테스트(진짜 데몬 `serve`):
  - 데몬 토큰만 가진 프로세스(에이전트)는 답·내림이 403이고 목록이 비어요. 앱의 답은 들어가요.
  - 키를 가진 클라이언트가 HTTP로 답하면 앱의 기다림이 그 답을 받아요.
  - 앱의 답도 데몬을 거치고 한 번만 들어가요.
  - 데몬이 없거나 기다리는 중에 멈추면 앱 안에서 이어요.
  - 시간 초과는 데몬에서도 내려요.
- `tests/daemon_it.rs`(`maestro-cli`로 띄운 진짜 데몬, Windows에서 실행): 목록의 승인에 키가 없어요. 토큰만으로는 답이 403이에요. 토큰과 키를 다 든 curl도 403, 묻는 쪽(테스트 실행 파일)과 같은 이름으로 다른 폴더에 둔 curl 사본도 403이에요. 키를 든 HTTP 답은 한 번만 들어가고, `wait`가 그 답을 줘요. `done` 뒤 목록이 비어요. 그동안 붙어 있던 WebSocket 클라이언트는 승인에 대해 아무것도 받지 않아요(다음에 받는 이벤트가 그 뒤에 보낸 표시 이벤트).

## 데몬 통합 테스트 장치 (`src-tauri/tests/daemon_it.rs`)

데몬을 밖에서 검사하는 장치예요. `cargo test`가 빌드한 `maestro-cli`로 임시 `--dir`에 진짜 데몬을 띄우고, 데몬 코드와 아무것도 나누지 않은 채 TCP로 말해요(HTTP 요청, WebSocket 핸드셰이크와 프레임 읽기를 테스트 안에 따로 구현).

- 검사: 시작 전 `status`(종료 코드 3), `start` 뒤 파일(`daemon.json`, `daemon.token`, `daemon.lock`, 버전 폴더), 틀린 토큰은 401(HTTP·WebSocket 모두), `status`·`hello`의 버전과 능력, WebSocket 두 개가 hello 뒤 `emit`을 받음, 나간 클라이언트는 세지 않음, `restart`(새 pid·새 토큰, 옛 연결이 끊기고 새 연결이 다시 이벤트를 받음), 두 번째 `start`는 같은 데몬, `stop` 뒤 파일과 포트 정리. 단계 5의 승인 검사도 여기 있어요.
- `Harness`가 끝날 때(`Drop`) 데몬을 멈추고 폴더를 지워서, 실패해도 데몬이 남지 않아요.
- 다른 단계도 같은 장치에 자기 검사를 더하면 돼요.
- **CLI 출력은 파이프로 받아요**(`Command::output()`). 처음엔 Windows에서 `start`가 띄운 데몬이 CLI의 stdout 파이프를 물려받아 끝나지 않았어요. 이 장치가 그걸 찾았고, 지금 데몬은 핸들을 물려받지 않고 떠요(`daemon.rs`: `CreateProcessW`, `bInheritHandles` 거짓). 다시 생기면 이 테스트가 멈춰요.
- `status`·`stop`은 출력 전체가 아니라 키 하나(`running`, `stopped`)와 종료 코드로 봐요. 출력에 키가 더해져도 깨지지 않게요.
