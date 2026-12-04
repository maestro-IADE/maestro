---
title: 정보량 (텍스트 · 시각 · 텍스트+시각 · 시각 max)
area: agents
status: done
files: [src-tauri/src/agent.rs, src-tauri/src/main.rs, src-tauri/src/control.rs, src/agents.tsx, src/nodes/RunPicker.tsx, src/nodes/AgentNode.tsx, src/NewAgentDialog.tsx, src/AgentSettingsDialog.tsx, src/agentForm.ts, src/agentActions.ts, src/store.ts, src/types.ts, src/ipc.ts, src/styles.css, scripts/agent-form-check.ts]
related: [features/agents/auto-toggle.md, features/agents/chat-view.md, features/agents/agent-settings.md, features/agents/chat-visuals.md, features/canvas/canvas-flows.md, features/worktrees/create-worktree.md]
updated: 2026-12-01
---

# 정보량

## 요약

에이전트가 설명하는 것을 얼마나 그림으로 보여 주는지 정하는 설정이에요: 텍스트 · 시각(기본) · 텍스트+시각 · 시각 max. 에이전트마다 따로 두고, 값은 그 에이전트의 브리프에 들어가요. auto와는 따로예요. auto는 Maestro 방식을 먼저 권하는지 바로 쓰는지이고, 정보량은 그림의 양이에요. → [auto](auto-toggle.md)

## 동작

**단계**

| id | 이름 | 에이전트가 하는 것 |
|---|---|---|
| `text` | 텍스트 | 보통의 코딩 에이전트처럼 글로 설명해요. 스스로 그리거나 보기 블록을 띄우지 않아요. Maestro 방식을 권하거나, 캔버스에 묻거나, 채팅에 선택지를 띄우지도 않아요. 필요한 것은 답 글에서 물어요. 사용자가 청할 때만 써요(보여 달라, 캔버스에 올려 달라, 런북 이름) |
| `visual` | 시각 (기본) | 브리프 그대로예요: 볼 만한 구조나 계획, 봐야 하는 결과처럼 그림이 글보다 나은 곳에서만 그려요 |
| `both` | 텍스트+시각 | 내용이 있는 설명(구조, 흐름, 계획, 비교, 시간에 따른 상태, 바꾼 것과 그 자리, 결과)마다 묻지 않고 그림을 곁들여요. 캔버스에 한 걸음씩(`--say`) 그리거나 결과를 보기 블록으로 띄우고, 글은 평소만큼 써요 |
| `max` | 시각 max | 보여 주는 게 먼저예요. 볼 수 있는 것은 묻지 않고 캔버스에 그리고, 필요한 결정도 캔버스에 질문으로 놓아요. 글은 그림을 짚는 말(`--say` 줄과 무엇을 보면 되는지 몇 줄)만 쓰고, 긴 설명은 사용자가 청할 때만 써요 |

- 어느 단계든 짧은 대화와 작은 수정은 그대로 글이에요.
- 그린 것이 바로 보일지, 누를 때마다 하나씩 보일지는 설정의 "추천 그림 [바로 | 눌러서]"를 따라요. → [캔버스 흐름](../canvas/canvas-flows.md)

**auto와 함께**

- auto는 Maestro 방식(런북, 에이전트로 나누기, 캔버스에 묻기, 채팅 선택지)을 먼저 권하는지만 정해요. 얼마나 그릴지는 정보량이 정해요.
- auto가 꺼져 있으면 큰 단계에서 권해요. 켜져 있으면 권하지 않고, 정보량이 그리라는 것을 바로 그려요.
- 텍스트는 auto와 상관없이 스스로 그리지 않아요. auto가 켜져 있어도 사용자가 청한 것만 그려요.

**고르는 곳**

- **입력창 칩**: 권한 칩을 누르면 두 칸 팝업 **권한 | 정보량**이 떠요. 정보량 목록 아래 구분선 밑에 auto 스위치가 있어요. 권한 칸을 누르거나 스위치를 바꾸면 팝업은 남고, 정보량 칸을 누르면 닫혀요. 고른 것은 닫힐 때 한 번에 저장돼요(셋을 다 바꿔도 한 번만 다시 시작). 칩의 흐린 글은 "<정보량>"이고, auto가 켜져 있으면 " · auto"가 붙어요(예: "수정 자동 시각 · auto"). → [채팅 뷰](chat-view.md) "입력창"
- **터미널 보기의 헤더**: 권한 칩을 누르면 같은 팝업이 떠요.
- **새 에이전트 창**: 에이전트 · 권한 · 정보량 · auto · 모델 한 줄. 처음 값은 시각이고, 에이전트로 여는 창은 부모의 정보량이에요. → [에이전트 만들기](../worktrees/create-worktree.md)
- **에이전트 설정 창**: 권한 · 정보량 · auto · 모델 · 추론 수준 한 줄. → [에이전트 설정](agent-settings.md)
- **바꾸면**: 켜져 있는 에이전트는 같은 대화로 다시 시작해요(쉬는 중이면 바로, 일하는 중이면 턴이 끝난 뒤). 꺼져 있으면 다음 시작부터예요.
- **에이전트**: `maestro worktree create`로 만든 에이전트는 만든 에이전트의 정보량을 물려받아요(권한, auto처럼). 에이전트 붙이기와 프로젝트 가져오기로 붙인 에이전트는 고른 적이 없는 상태로 시작해요.

**예전 에이전트**

정보량이 생기기 전의 에이전트는 고른 적이 없는 상태예요. 이때는 예전 캔버스 추천이 하던 대로 정해져요: 끔 → 텍스트(스스로 그리지도 권하지도 않았어요), 알아서 → 텍스트+시각(묻지 않고 그렸어요), 그 밖 → 시각. 그래서 이 변경 뒤에도 하던 대로 돌아요. 예전 알아서는 auto 켜짐이에요. 고른 적이 없는 채로 auto를 바꾸면, 바꾸기 전의 정보량이 저장돼서 정보량이 몰래 따라 바뀌지 않아요.

## 구현

- 저장: meta `infoLevel`(`AgentMeta.info_level`: `"text"` / `"visual"` / `"both"` / `"max"`, 없으면 고른 적 없음). `agent::INFO_LEVELS` = `["text", "visual", "both", "max"]`. `info_level(s)`: `""`은 `None`, 목록 밖은 "없는 정보량이에요: …" 오류. 시각도 저장해요(auto와 상관없이 시각으로 남게요).
- 정해진 값: `agent::info_of(meta)`가 고른 값, 없으면 `suggest`에서 `"off"`(예전 끔) → `"text"`, `"auto"` → `"both"`, 그 밖 → `"visual"`.
- 바꾸기: `update_agent` 패치의 `infoLevel`(`AgentPatch.info_level`). `AgentMeta::patched`는 `suggest`가 바뀌는데 `info_level`이 없으면 바꾸기 전의 `info_of`를 저장한 뒤 패치의 `info_level`을 적용해요(같은 패치에 둘 다 있으면 고른 정보량이 이겨요). `agent::applied`의 시작 값에 `info_of`가 들어 있어서 켜진 에이전트면 `restart`예요.
- 브리프: `system_brief`가 `MAESTRO_HINT` 바로 뒤에 `info_hint(info_of(meta))`를 붙이고, 그 뒤에 auto 절(`auto_hint`)을 붙여요. `INFO_TEXT` / `INFO_BOTH` / `INFO_MAX`가 `## 정보량: 텍스트` / `텍스트+시각` / `시각 max` 절이에요. 시각은 아무것도 붙이지 않아요(`MAESTRO_HINT`가 시각 기준으로 쓰여 있어요). `INFO_TEXT`는 그리기와 함께 Maestro 방식 권하기, 캔버스에 묻기, 채팅 선택지도 스스로 하지 말라고 하고, 위의 지침보다 앞선다고 말해요.
- 만들기: `create_agent`·`create_maestro`·`attach_agent` 요청의 `infoLevel`(선택, `""` = 고른 적 없음)을 `info_level`로 확인해 meta에 써요.
- 에이전트: control.rs `worktree/create`가 호출자의 `info_of`를 `CreateAgentReq.info_level`로 넘겨요.
- 목록: `WorktreeInfo.infoLevel`(늘 있음, `info_of`) → 스토어 `Worktree.infoLevel` → `infoOf(id)`(agents.tsx: 없거나 모르는 값은 `"visual"`). 화면 이름은 `INFO_NAMES`, 순서는 `INFO_LEVELS`.
- 팝업: `RunPanel`(nodes/RunPicker.tsx)이 칸 목록 `cols`를 받아요. `perm` 팝업은 권한, 정보량 두 칸과 정보량 아래 auto 스위치(`toggle`)이고, 닫힐 때 `closed("perm", [mode, info, on])`가 바뀐 것만 `changeAgent(wt, { permissionMode?, infoLevel?, suggest? })`로 저장해요. `.menu.run-panel`의 최대 폭은 560px이에요.
- 칩: `Composer`의 `.composer-chip[data-kind="perm"]` 흐린 글이 `INFO_NAMES[infoNow]`이고, `autoNow`면 " · auto"가 붙어요.
- 대화상자: `NewAgentDialog`의 `infoLevel`(처음 값 `infoOf(부모의 infoLevel)`) → `ipc.createAgent` / `createMaestro`. `AgentSettingsDialog`는 `agentPatch`(agentForm.ts)의 `infoLevel`. 바뀌면 `restart: true`.
- 시험: agent.rs `an_info_level_is_saved_changed_and_told_in_the_brief`, `scripts/agent-form-check.ts`(`npm test`).

## 제약과 알려진 문제

- 화면은 확인 안 됨(2026-12-01).
- 정보량은 브리프의 지침이에요. 앱이 그리기를 막지 않아서, 텍스트여도 에이전트가 `maestro draw`를 부르면 그려져요.
- 새 에이전트의 기본값을 정하는 앱 설정은 없어요(늘 시각, 에이전트만 부모의 정보량).

## 결정 기록

- 2026-12-01 (사용자: "캔버스 추천을 없애고 시각 max를 시각auto로 바꾸자", 이어서 "아니다 그냥 auto 토글로 하고 max 유지", 그리고 Claude 앱의 노력 메뉴 아래 Ultracode 스위치 화면을 보이며 "이것 처럼 말이야"): 캔버스 추천을 없애고 auto 스위치를 정보량 목록 아래에 뒀어요. 시각 max는 그대로예요. 예전 끔이 하던 "권하지 않는 보통의 코딩 에이전트"는 텍스트가 맡아요. 보여 주는 양은 정보량 하나, 먼저 권하는지는 auto 하나가 정해요. → [auto](auto-toggle.md)
- 2026-12-01 (사용자: "지금 캔버스 민감도를 정보량으로 바꾸고 텍스트, 시각, 텍스트+시각, 시각 max 로 하자", 이어서 "권한을 추가로 선택 가능하게 하자. 판단수준과 분리해서 3개의 드롭다운으로 하고 캔버스가 2열로 처리하면 되겠네"): 캔버스 추천은 그대로 두고 정보량을 따로 더했어요. 권한, 캔버스 추천, 정보량이 세 칸이고, 캔버스 쪽이 두 칸이에요.
  - 왜: Maestro는 "AI 작업의 유일한 병목은 사람"이라는 데서 시작했어요. 사람이 글을 다 읽고 이해할 수 없으니 그림으로 옮겨 가야 하지만, 사람들은 지금의 글 방식에 익숙해요. 정보량은 그 사이를 사용자가 한 단계씩 옮겨 가게 하는 손잡이예요.
  - 정보량은 그림의 양만, 추천 수준은 권하는 정도만 맡아요. 예전 추천 수준이 둘을 함께 정하던 것(끔은 그리지 않음, 알아서는 묻지 않고 그림)은, 고른 적 없는 정보량을 추천 수준에서 정해서 그대로 이어 가요.
  - 시각이 기본이에요. 기존 브리프가 시각 기준(그림이 나은 곳에서만)으로 쓰여 있어서 지금까지 쓰던 에이전트가 그대로 돌아요.
