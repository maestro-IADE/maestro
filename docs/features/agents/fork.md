---
title: 대화 포크 (대화를 새 워크트리로 복사)
area: agents
status: done
files: [src-tauri/src/fork.rs, src-tauri/src/main.rs, src-tauri/src/claude.rs, src-tauri/src/acp_runtime.rs, src-tauri/src/agent.rs, src-tauri/src/control.rs, src/agentActions.ts, src/agentMenu.tsx, src/menuModel.ts, src/store.ts, src/types.ts, src/ipc.ts]
related: [features/agents/away-stop.md, features/worktrees/create-worktree.md, features/ui/menus-and-dialogs.md, features/agents/codex.md, features/agents/pi-chat.md, features/agents/agent-adapters.md]
updated: 2026-12-11
---

# 대화 포크

## 요약

에이전트 메뉴의 **대화 포크**는 지금까지의 대화를 복사해 새 워크트리에서 이어 가요. 원래 에이전트는 그대로 두고, 다른 방향을 따로 시도할 때 써요. 대화는 그 에이전트가 자기 방식으로 복사해요. Claude Code, Codex, pi는 늘 되고, 그 밖의 에이전트는 대화 복사(ACP `session/fork`)를 지원할 때 돼요.

## 동작

- 메뉴: 에이전트 메뉴(사이드바 행, 카드, 헤더 ⋯, 탭)에서 "아래에 새 워크트리" 다음에 있어요. 에이전트가 있으면 늘 보여요. 대화 복사를 지원하지 않는다고 답한 에이전트는 흐리게 "지원 안 함"을 보여요.
- 새 워크트리: 원래 에이전트가 있는 브랜치에서 새 브랜치 `<원래 브랜치>-fork-N`(쓰이지 않은 가장 작은 N)을 만들어요. 커밋된 코드는 같고, 커밋 안 된 변경은 따라오지 않아요.
- 새 에이전트: 같은 에이전트·권한 모드·모델·추론 수준·auto·정보량·답변 형식으로 켜져요. 이름은 `<원래 이름> 포크`(이름이 없으면 브랜치 이름). 설명은 비워요.
- 대화: 새 워크트리를 만든 뒤, 에이전트가 시작하기 전에 그 폴더를 작업 폴더로 해서 복사해요. 새 대화 id를 새 에이전트에 적고, 새 에이전트는 저장된 대화처럼 그것을 이어요. 그 뒤로 두 대화는 따로 가요.

| 에이전트 | 복사하는 방법 | 새 에이전트가 잇는 방법 |
|---|---|---|
| Claude Code | 대화 기록(`~/.claude/projects/<폴더>/<세션>.jsonl`)을 새 워크트리 폴더 쪽에 새 세션 id로 복사하고, 줄 안의 `sessionId`를 새 id로 바꿔요(Maestro가 복사) | `--resume` / 채팅 `session/load` |
| Codex | 새 폴더에서 잠깐 띄운 `codex app-server`에 `thread/fork { threadId, cwd, excludeTurns }`. Codex가 새 rollout을 바로 써요 | 채팅 `thread/resume`, 터미널 `codex resume <id>` |
| pi | 새 폴더에서 `pi --fork <세션 파일> --mode rpc --offline --no-extensions`를 띄우고 `get_state`로 새 세션 id를 물은 뒤 꺼요. pi가 새 세션 파일 `<시각>_<id>.jsonl`을 써요 | `--session <그 파일>` (채팅·터미널 같음) |
| ACP 에이전트(Antigravity, OpenCode, Copilot, Droid 등) | 새 폴더에서 채팅 런타임을 잠깐 띄워 `initialize`가 `sessionCapabilities.fork`와 `loadSession`을 알릴 때만 `session/fork { sessionId, cwd }` → `session/close` | 채팅 `session/load`(Maestro 자체 기록은 이 재생으로 다시 써요) |

- 복사한 뒤 새 에이전트가 찾을 곳에 사본이 있는지 확인해요(Codex rollout, pi 세션 파일, Antigravity 기록). 없으면 새 대화로 시작하는 대신 오류로 끝내요.
- 만든 뒤 새 에이전트를 화면에 띄워요.

## 오류

- 대화 복사를 지원하지 않음: "<에이전트>은(는) 대화 포크를 지원하지 않아요". 그 뒤로 메뉴 항목이 흐려져요(아래 `acp_fork`).
- 아직 대화가 없음(첫 메시지 전, 기록 파일이 아직 없음): "포크할 대화가 아직 없어요"
- ACP 에이전트의 채팅 런타임을 쓸 수 없음(설정에서 끔, 설치 안 됨, 로그아웃 등): "포크하려면 채팅 런타임이 필요해요"
- 에이전트가 복사에 실패: "Codex가 대화를 포크하지 못했어요: …", "pi가 대화를 포크하지 못했어요: …", "갈래를 만들 수 없어요: …"
- 실패하면 만든 워크트리는 지워요(새 워크트리 만들기와 같음).

## 구현

- **`fork.rs`**
  - `way(def)`: Claude, Codex, pi, 그 밖에 ACP가 있는 에이전트는 Acp. 지금 카탈로그의 모든 에이전트에 길이 있어요.
  - `acp_forks(init)`: `agentCapabilities.loadSession == true`이고 `agentCapabilities.sessionCapabilities.fork`가 객체일 때만 참(ACP 스키마: 빠지거나 `null`이면 지원 안 함).
  - `blocked(meta)`: 메뉴의 흐림 이유. ACP 에이전트의 `acp_fork`가 `false`일 때만 "지원 안 함". 아직 묻지 않았으면(None) 켜 두고 포크할 때 물어요.
  - `has_record`: Claude·Codex·pi·Antigravity는 기록 파일이 있어야 해요. Maestro 자체 기록을 쓰는 에이전트(OpenCode, 그 밖의 ACP)는 대화 id만 있으면 돼요.
  - `copy`: 위 표의 방법. `codex`, `pi`는 `acp::Client`로 띄우고 요청이 오면 거절해요(턴을 돌리지 않아요).
- **`main.rs`**: `fork_worktree`가 원래 에이전트의 meta로 `fork::Source { adapter_id, session_id, record }`를 만들어 `CreateAgentReq.fork_from`에 넣고, `create_worktree`가 워크트리와 준비 뒤에 `fork::copy`를 불러요. 지원 안 함으로 실패하면 원래 에이전트 meta에 `acp_fork = false`를 쓰고 `maestro://worktrees`로 목록을 새로 읽게 해요. `fork_agent` 명령은 `spawn_blocking`에서 돌아요(복사에 몇 초 걸려요). `WorktreeInfo.fork_off`가 `blocked`의 이유예요.
- **`acp_runtime.rs`**: `fork_session(plan, env, cwd, session_id, meta)`는 `acp_forks`가 아니면 `FORK_UNSUPPORTED`로 끝나요. `_meta`는 부르는 쪽이 방언에 맞게 줘요(`session_meta_for`). 채팅 런타임이 뜰 때마다 `initialize` 답으로 `acp_fork`를 적어요(바뀔 때만).
- **화면**: `agentMenu.tsx`가 에이전트가 있으면 항목을 넣고, `forkOff`가 있으면 `disabled` + `hint`로 보여요.
- **테스트**: `fork::tests`(에이전트별 방법, 능력 판단, 메뉴 흐림, 기록 확인, `thread/fork` 요청과 답, pi 명령줄과 `get_state` 답), `scripts/menu-check.ts`(항목 자리). `fork::live`(`cargo test --bin maestro fork::live -- --ignored`)는 설치된 codex와 pi를 임시 폴더의 만든 기록으로 돌려요(`CODEX_HOME`, `PI_CODING_AGENT_DIR`를 임시 폴더로, 로그인·턴 없음).

## 확인한 것과 못 한 것

- Codex 0.167(`codex app-server generate-json-schema`): `ThreadForkParams { threadId, cwd, excludeTurns, … }`, `ThreadForkResponse.thread.id`. 임시 `CODEX_HOME`에서 실제로 `thread/fork`를 부르니 새 폴더의 rollout이 바로 생겼고(`forked_from_id`), `thread/resume`이 그 대화를 열었어요. 터미널의 `codex fork`는 새 id를 알려 주지 않아서 쓰지 않았어요.
- pi 0.73(`pi --help`: `--fork <path|id>`, 0.60에 생김. 최소 버전 0.70): 임시 `PI_CODING_AGENT_DIR`에서 실제로 돌리니 새 폴더의 세션 폴더에 `<시각>_<id>.jsonl`(`parentSession` 포함)이 생기고 `get_state`가 그 id를 줬어요. `--fork`는 `--session`과 같이 못 써요.
- ACP `initialize` 답(세션·턴 없이 물어봄): agy 1.x `fork: {}`, OpenCode 1.19.6 `fork: {}`, Droid 1.28 `fork: {}`, Copilot 1.0.122는 `close`, `list`만(포크 없음). Grok, Kimi, Mistral Vibe, Hermes는 이 컴퓨터에 없어서 묻지 못했어요. 포크할 때 그 답으로 정해요.
- 로그인한 계정으로 실제 대화를 포크해 이어 보지는 못했어요(유료 턴, 사용자 폴더). 특히 원래 에이전트가 같은 대화를 열고 있는 동안의 `thread/fork`·`session/fork`, agy가 포크한 대화를 바로 기록 파일로 쓰는지는 실제 실행으로 확인해야 해요.

## 결정 기록

- 2026-12-11 "새 탭"과 "새 워크스페이스"의 뜻(이슈 #52의 열린 질문): 포크는 항상 **새 워크트리 + 새 에이전트**예요. 같은 폴더의 새 탭(에이전트 추가)은 두 대화가 같은 파일을 고쳐 부딪히므로 고르지 않았어요. 가장 단순하고, 필요 없으면 폐기로 되돌릴 수 있어요.
- 2026-12-11 기준 브랜치: 원래 에이전트의 현재 브랜치. 대화가 그 코드 위에서 나왔기 때문이에요. 커밋 안 된 변경은 옮기지 않아요(원래 워크트리를 건드리지 않으려고).
- 2026-12-11 Claude Code만(아래 항목으로 바뀜): 다른 에이전트(Codex, ACP, pi)는 대화를 각자 서버·형식으로 두어 Maestro가 복사할 길이 아직 없다고 보고 메뉴에서 숨겼어요.
- 2026-12-11 대화 중 포크: 그 순간까지 저장된 기록만 복사해요. 원래 에이전트는 멈추지 않아요.
- 2026-12-11 설명은 가져가지 않아요: 작업 보드는 설명에 적힌 이슈·PR 주소로 그 작업을 맡은 워크트리를 찾아요(`tasksModel.ts` `taskWorktree`). 가져가면 포크도 같은 작업을 맡은 것처럼 걸려요.
- 2026-12-11 `maestro fork [--to 에이전트] [--branch 이름]`: 에이전트도 포크할 수 있어요. `--to`가 없으면 나, `--branch`가 없으면 메뉴와 같은 `<브랜치>-fork-N`. 나와 내 워커만, 프로젝트 폴더 에이전트는 그 프로젝트의 누구든(merge-request와 같은 규칙). 만든 포크는 부른 에이전트의 워커로 연결돼요(`worktree create`처럼): 그래야 `send`·`read`·`merge-request`로 다룰 수 있어요. 그리기 도우미 토큰은 못 써요. (처음엔 메뉴만 있었어요.)
- 2026-12-11 답변 형식도 가져가요(밤사이 병합 점검): 포크(#93)와 답변 형식(#92)이 같은 밤에 따로 들어가서 포크가 답변 형식을 빠뜨렸어요. 대화가 그 형식으로 이어져 왔으니 같은 형식으로 켜요.
- 2026-12-11 (사용자: "#52는 왜 클로드만 되는 거니?") 모든 에이전트로 넓혔어요. "Maestro가 복사할 길이 없다"는 틀렸어요: 에이전트마다 자기 복사 방법이 있었어요. Maestro가 남의 저장소를 흉내 내 복사하지 않고, 에이전트가 자기 파일을 쓰게 해요.
  - Codex는 app-server의 `thread/fork`(`cwd`를 새 폴더로), pi는 `--fork`, ACP 에이전트는 `session/fork`. Claude Code는 그대로 기록 파일 복사예요(동작을 바꾸지 않으려고).
  - Codex 터미널의 `codex fork`, OpenCode·Droid의 `--fork` 같은 TUI 옵션은 쓰지 않았어요. 대화형으로 뜨고 새 id를 미리 알 수 없어서예요. 복사를 먼저 해 두면 새 에이전트는 채팅·터미널 어느 보기로 떠도 저장된 대화를 잇는 평소 길로 가요.
  - ACP 에이전트는 포크할 때마다 그 에이전트의 `initialize` 답으로 정해요(지원은 버전마다 바뀌어요: 연구 문서에는 agy에 포크가 없었는데 지금은 있어요). 그래서 메뉴는 미리 숨기지 않고, 한 번 "지원 안 함"이라고 답한 에이전트만 흐리게 "지원 안 함"을 보여요(지금 확인된 것은 Copilot). 다음에 채팅 런타임이 뜰 때 다시 물어 바뀌면 풀려요.
  - `loadSession`도 요구해요. 새 에이전트가 사본을 `session/load`로 열어야 해서, 포크만 되고 열 수 없으면 포크가 아니에요.
  - 사본이 새 에이전트가 찾을 곳에 없으면 오류로 끝내요. 조용히 새 대화로 시작하면 사용자는 포크가 된 줄 알기 때문이에요.
  - "stuck" 전환의 갈래(`Agent::fork`)도 같은 `fork_session`을 써서, 이제 지원을 먼저 확인하고 방언에 맞는 `_meta`를 보내요(전에는 Claude의 `_meta`를 모든 ACP 에이전트에 보냈어요).
