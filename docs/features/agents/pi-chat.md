---
title: pi 채팅 보기 (pi --mode rpc)
area: agents
status: done
files: [src-tauri/src/pi_runtime.rs, src-tauri/src/pi.rs, src-tauri/src/acp.rs, src-tauri/src/agent.rs, src-tauri/src/catalog.rs, src-tauri/src/cli.rs, src/agents.tsx]
related: [features/agents/agent-adapters.md, features/agents/chat-runtime.md, features/agents/codex.md, features/agents/chat-view.md, features/agents/cli-view.md, architecture/runtime-events.md]
updated: 2026-12-11
---

# pi 채팅 보기

## 요약

pi 에이전트도 채팅 보기로 돌아요. 채팅 보기는 `pi --mode rpc`(pi 자체의 줄 단위 JSON 프로토콜)로 대화하고, 터미널 보기는 전처럼 pi의 TUI예요. 두 보기는 같은 세션 파일을 이어 써요. 대화 기록은 어느 쪽이든 pi가 쓰는 세션 파일을 읽어요.

## 동작

- 새로 만든 pi 에이전트는 채팅 보기로 열려요. 터미널 보기로 바꾸면 TUI가 같은 세션 파일로 떠요.
- 답은 글자 단위로 실시간으로 보이고(`message_update`의 `text_delta`, `thinking_delta`), 세션 파일에 들어오면 그 블록으로 바뀌어요.
- 도구 호출은 세션 파일에서 카드로 보여요(pi는 도구를 돌리기 전에 호출이 든 메시지를 써요). 도는 동안 출력은 0.3초마다 끝 8KB까지 카드에 채워져요(`tool_execution_update`).
- 보내기는 한 번에 하나고, 일하는 중에 보낸 것은 대기열에 들어가요. Ctrl+Enter(끼워 넣기)는 `steer`로 지금 실행에 넣어요(지금 도구 호출들이 끝난 뒤, 다음 모델 호출 전에 들어가요).
- 중단 버튼은 `abort`를 보내요. 멈추면 대기 중인 사용자 메시지도 보내지 않은 것으로 남아요.
- 첨부한 이미지(png, jpg, gif, webp)는 그림으로 가요(`images`, base64). 다른 첨부는 글 뒤의 `@경로`예요.
- 모델과 생각 단계를 바꾸면 돌고 있는 세션에 바로 가요(`set_model`, `set_thinking_level`). pi 기본값으로 되돌리는 것은 다시 시작해야 해요.
- 모델 목록은 `pi --list-models`에서 와요. 로그인한 제공자의 모델만 보여요("모델 · 제공자"). 생각 단계는 끔, 최소, 낮음, 중간, 높음, 매우 높음이에요(`--thinking`).
- 로그인한 제공자가 없으면 보낸 글이 "pi에 로그인된 제공자가 없어요. CLI 보기에서 /login 으로 제공자를 연결해 주세요"로 끝나요.
- pi는 도구를 묻지 않고 돌려서 승인 카드가 없어요. 확장이 띄우는 대화상자(`select`, `confirm`, `input`, `editor`)는 채팅에서 답할 곳이 없어 "취소"로 답해요.
- `!` 셸 명령은 채팅에서 못 써요. 갈래 만들기("stuck" 전환의 복사)는 아직 안 돼요.
- 대화 포크(새 워크트리로 복사)는 돼요: 새 워크트리에서 `pi --fork <세션 파일>`이 대화를 복사해요. → [대화 포크](fork.md)

## 구현

- **프로토콜(`acp.rs` `Wire::Pi`):** ACP 프로세스 클라이언트(`acp::Client`)를 그대로 쓰고 줄의 모양만 바꿨어요. 명령은 `{"id", "type", ...}`, 답은 `{"type":"response","id","success","data"|"error"}`, 나머지 줄은 이벤트(알림)예요. `extension_ui_request`는 요청으로 받아 `extension_ui_response`로 답해요(`Wire::answer`, 오류는 `cancelled: true`).
- **런타임(`pi_runtime.rs` `PiRuntime`):** Codex 런타임(`codex_runtime.rs`)과 같은 틀이에요.
  - 시작: `pi::prepare`(브리프 파일, 세션 id·파일) → `pi::rpc_argv`(`--append-system-prompt`, `--session`, `--model`, `--thinking`, `--mode rpc`) → `get_state`가 답하면 준비 끝 → 세션 파일 꼬리(`LiveTail::start_seeded` + `AcpHook`)와 250ms 틱 스레드.
  - 실행 하나: `prompt`를 보내고(답은 pi의 사전 확인 뒤에 와요: 모델과 키) 그 실행의 `agent_end`까지 기다려요(`ends` 카운터).
  - 끝맺음(`settle`): 0, 300, 700, 1000ms에 세션 파일을 읽어 끝이 보이면 그대로, 안 보이면 여기서 끝내요(`run_end`: 거절된 프롬프트, 중단, pi가 알린 오류 `message_end`의 `stopReason: "error"`나 `auto_retry_end`의 `finalError`, 아니면 완료).
  - 꺼짐: 대기 중인 사용자 글은 "전달되지 않았어요"로, 에이전트 메모는 다시 보관해요(`control::keep_notes`).
- **연결(`agent.rs`):** `own_chat`이 Codex와 pi를 ACP가 아닌 자기 채팅 런타임으로 보내요(`Target::Pi`, `Boot::Pi`). CLI 보기는 전처럼 PTY예요.
- **카탈로그(`catalog.rs`):** pi는 `runtimes: [Acp, Pty]`, `models: Models::Pi`, `efforts: off…xhigh`. `cli.rs`가 `--list-models` 표를 `pi::parse_models`로 읽어요(두 칸 이상 띄운 열 여섯 개인 줄만).
- **화면(`agents.tsx`):** 채팅 엔진 이름 "pi rpc", 생각 단계 이름 끔·최소.
- **확인:** `pi_runtime::fake::runs_a_fake_pi_end_to_end`가 node로 만든 가짜 pi(rpc를 말하고 세션 파일을 pi처럼 씀)로 한 실행, 실패, 로그인 거절, 대화상자 취소, 모델·생각 단계 바꾸기, 끄기를 확인해요(node가 없으면 건너뛰어요). `cargo test --bin maestro pi_live -- --ignored --nocapture`는 설치된 pi를 돌려요.

## 제약과 알려진 문제

- 로그인한 제공자가 없는 이 컴퓨터에서는 실제 답을 받는 실행을 확인하지 못했어요. 설치된 pi 0.73.1로 rpc가 뜨는 것(`get_state`), 프롬프트 거절이 로그인 안내로 끝나는 것까지 확인했어요(`pi_live`).
- 확장 대화상자는 늘 취소돼요. 채팅 카드로 묻는 것은 아직 없어요.
- 갈래 만들기는 Codex처럼 아직 안 돼요.

## 결정 기록

- 2026-12-08 (#66, 사용자: "이제 오래 걸리는 이슈하나 골라서 해결해봐"): pi 채팅 보기를 rpc로 붙였어요. 새 프로세스 클라이언트를 짜지 않고 ACP 클라이언트에 줄 모양(`Wire::Pi`)만 더했어요. 기록은 rpc 이벤트로 새로 만들지 않고 pi의 세션 파일을 그대로 읽어요. 그래야 채팅, `maestro read`, 요약, 터미널 보기가 같은 기록을 봐요. rpc는 파일이 못 주는 것(실시간 글, 도구 출력, 실행의 끝, 중단, 끼워 넣기, 모델 바꾸기)에만 써요.
