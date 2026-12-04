---
title: auto (Maestro 방식 바로 쓰기)
area: agents
status: done
files: [src-tauri/src/agent.rs, src-tauri/src/main.rs, src-tauri/src/control.rs, src-tauri/seed/playbooks/default.md, src/agents.tsx, src/nodes/RunPicker.tsx, src/nodes/AgentNode.tsx, src/NewAgentDialog.tsx, src/AgentSettingsDialog.tsx, src/agentForm.ts, src/agentActions.ts, src/store.ts, src/types.ts, src/ipc.ts, src/chatAsks.ts, src/nodes/ChoiceCard.tsx, src/nodes/VisualCard.tsx, src/styles.css, scripts/agent-form-check.ts]
related: [features/agents/info-level.md, features/agents/agent-settings.md, features/agents/chat-view.md, features/agents/chat-choices.md, features/agents/chat-visuals.md, features/agents/approvals.md, features/orchestration/maestro-cli.md, features/orchestration/playbook-pick.md, features/ui/terms.md, reference/storage-layout.md]
updated: 2026-12-01
---

# auto (Maestro 방식 바로 쓰기)

## 요약

auto는 에이전트가 Maestro 방식을 먼저 권하지 않고 바로 쓰게 하는 에이전트마다의 켜기/끄기 스위치예요. 기본은 꺼짐이에요. 얼마나 그림으로 보여 주는지는 따로 정보량이 정해요. → [정보량](info-level.md) 에이전트 CLI 자체의 권한 모드(권한)와도 따로예요. 값은 에이전트의 브리프에 들어가서, 켜져 있는 에이전트는 바꾸면 같은 대화로 다시 시작해요.

## 동작

**켜기와 끄기**

- **꺼짐 (기본)**: 브리프 그대로예요. 큰 단계(계획 세우기, 설계 설명, 여러 결정 모으기, 일 나누기)에서 Maestro 방식을 채팅의 추천 카드로 권해요. → [채팅 선택지](chat-choices.md)
- **켜짐**: 권하지 않고 바로 써요. 결정이 여럿 모이면 캔버스에 묻고, 봐야 하는 결과는 보기 블록으로 띄우고, 정보량이 그리라는 것은 바로 그려요. 정보량이 텍스트면 사용자가 청한 것만 그려요.
- 켜져 있어도 비용이 드는 것은 먼저 물어요: 에이전트 만들기, 사용자가 말한 방식 대신 런북 따르기(`maestro ask --in chat --suggest true`).
- 원하지 않는 것은 사용자가 버려요. 버렸다는 메모가 가요.
- 짧은 대화와 작은 수정은 켜져 있어도 그대로예요.
- 정보량이 텍스트면 Maestro 방식을 권하지 않아요. 보통의 코딩 에이전트처럼 일해요. → [정보량](info-level.md)

**바꾸는 곳**

- **입력창 칩**: 권한 칩의 흐린 글이 `<정보량>`이고, 켜져 있으면 " · auto"가 붙어요(예: "수정 자동 시각 · auto"). 누르면 두 칸 팝업 **권한 | 정보량**이 뜨고, 정보량 목록 아래 구분선 밑에 **auto** 줄과 스위치가 있어요(Claude 앱의 노력 수준 아래 Ultracode 스위치처럼). 스위치를 켜고 꺼도 팝업은 남아요. 권한 칸을 눌러도 남고, 정보량 칸을 누르면 닫혀요. 고른 것은 닫힐 때 한 번에 저장돼요(셋을 다 바꿔도 한 번만 다시 시작). → [채팅 뷰](chat-view.md) "입력창"
- **터미널 보기의 헤더**: 권한 칩을 누르면 같은 팝업이 떠요.
- **새 에이전트 창**: 에이전트 · 권한 · 정보량 · auto(스위치) · 모델 한 줄. 처음 값은 꺼짐이고, 에이전트로 여는 창은 부모의 값이에요. → [에이전트 만들기](../worktrees/create-worktree.md)
- **에이전트 설정 창**: 권한 · 정보량 · auto(스위치) · 모델 · 추론 수준 한 줄. → [에이전트 설정](agent-settings.md)
- 스위치의 툴팁은 "Maestro 방식을 묻지 않고 바로 써요"예요.
- **바꾸면**: 켜져 있는 에이전트는 권한을 바꿀 때처럼 같은 대화로 다시 시작해요(`applied: "restart"`. 쉬는 중이면 바로, 일하는 중이면 턴이 끝난 뒤). 꺼져 있으면 다음 시작부터예요.
- **에이전트**: `maestro worktree create`로 만든 에이전트는 만든 에이전트의 auto를 물려받아요(권한처럼). 에이전트 붙이기와 프로젝트 가져오기로 붙인 에이전트는 꺼짐이에요.

**예전 캔버스 추천에서**

- 예전에 저장된 끔·적극은 꺼짐으로 읽혀요.
- 예전 알아서는 켜짐이에요.
- 정보량을 고른 적 없는 에이전트는 예전 값에서 정보량이 나와요: 끔 → 텍스트, 알아서 → 텍스트+시각. → [정보량](info-level.md)

**추천 카드**

- 추천 카드는 없어진 설정이 아니라 Maestro가 자기 방식을 권하는 카드 모양이에요. 그대로 있어요.
- 배지가 "추천"이에요: 채팅 창구의 그림 카드(→ [채팅 창구](chat-visuals.md)), `--suggest true`로 띄운 채팅 선택지.
- 모양: 색 없는 가는 테두리에 왼쪽 3px 흐린 막대, 흐린 배지, 패널 바탕. 사방이 경고색 테두리인 승인 카드(권한)와 구분돼요. 에이전트의 보통 선택지는 그대로예요(배지 "선택", 강조색 테두리).

## 구현

- 저장: meta `suggest`(`AgentMeta.suggest`). `"auto"`가 켜짐이고, 꺼짐은 저장하지 않아요. `suggest_level(s)`: `""`와 `"off"`는 `None`, `"auto"`는 `Some("auto")`, 그 밖은 "auto는 켜기(auto)나 끄기만 돼요: …" 오류.
- 예전 값: 전에 저장된 `"off"` / `"eager"`는 남아 있어도 꺼짐으로 읽혀요. `WorktreeInfo.suggest`는 `"auto"`나 `null`뿐이에요(`info`가 `"auto"`만 넘겨요). 정보량을 고른 적 없으면 `agent::info_of`가 `"off"` → `"text"`, `"auto"` → `"both"`로 정해요. `AgentMeta::patched`는 auto가 바뀔 때 정보량을 고른 적 없으면 그때의 `info_of` 값을 저장해서 정보량이 그대로 남아요.
- 브리프: `system_brief`가 `MAESTRO_HINT`, 정보량 절(`info_hint`) 다음에 `auto_hint(meta.suggest)`를 붙여요. 켜져 있으면 `AUTO_ON`(`## auto` 절)이고, 꺼져 있으면 아무것도 붙이지 않아요(`MAESTRO_HINT`가 꺼짐 기준으로 쓰여 있어요). 예전 `"off"` / `"eager"`도 아무것도 붙이지 않아요. 예전 끔이 하던 "권하지 않기"는 정보량 텍스트 절(`INFO_TEXT`)이 말해요.
- 바꾸기: `update_agent` 패치의 `suggest`(`AgentPatch.suggest`, `"auto"` = 켜짐, `""` = 꺼짐) → `AgentMeta::patched`가 `suggest_level`로 확인. `agent::applied`가 보는 시작 값에 켜짐 여부가 들어 있어서 켜진 에이전트면 `restart`예요. 예전 `"eager"`에서 꺼짐으로 바꾸는 것은 `saved`예요.
- 만들기: `create_agent`·`create_maestro`·`attach_agent` 요청의 `suggest`(선택, `""` = 꺼짐)를 `suggest_level`로 확인해 meta에 써요(`create_worktree`). 에이전트 붙이기(`AttachAgent.tsx`)와 가져오기(`Sidebar.tsx`)는 보내지 않아요.
- 에이전트: control.rs `worktree/create`가 호출자 meta의 `suggest`가 `"auto"`일 때만 `CreateAgentReq.suggest`로 넘겨요.
- 목록: `WorktreeInfo.suggest` → 스토어 `Worktree.suggest` → `autoOn(suggest)`(agents.tsx: `"auto"`면 켜짐). 툴팁은 `AUTO_TITLE`.
- 칩과 팝업: `useRunMenus`(nodes/RunPicker.tsx)의 `perm(el)`이 `RunPanel`을 `kind: "perm"`으로 열어요. 칸은 "권한"(`permissionsFor`)과 "정보량"(`INFO_LEVELS`)이고, `toggle`(`{ label: "auto", title: AUTO_TITLE, on }`)이 마지막 칸 아래 `.menu-sep` 밑에 `.run-toggle` 줄과 `Switch`로 그려져요. 스위치는 `flip`으로 고른 값만 바꾸고 팝업을 닫지 않아요. 닫힐 때 `closed("perm", [mode, info, on])`(`on`: `"1"` = 켜짐)가 바뀐 것만 `changeAgent(wt, { permissionMode?, infoLevel?, suggest? })`로 저장해요. `Composer`의 칩(`.composer-chip[data-kind="perm"]`)은 `.composer-chip-label`(권한, `data-warn`)과 `.composer-chip-sub`(`INFO_NAMES[infoNow]` + 켜져 있으면 " · auto")예요. `@container (max-width: 339px)`가 `.composer-chip-sub`를 숨겨요.
- 대화상자: `NewAgentDialog`의 `suggest`(처음 값: 부모가 `autoOn`이면 `"auto"`) → `ipc.createAgent` / `createMaestro`. `AgentSettingsDialog`는 `agentPatch`(agentForm.ts)의 `suggest`. 바뀌면 `restart: true`. 두 창 모두 `.field.field-switch` 칸에 `Switch`(settings/parts)를 둬요.
- 추천 카드: control.rs `ask`가 `--in chat`이고 `--suggest true`(`true`·`1`·`yes`)면 질문에 `"suggest": true`를 넣어요. 캔버스 질문에서는 무시돼요. `ChatAsk.suggest`(chatAsks.ts) → `ChoiceCard`가 `suggest-card` 클래스와 배지 "추천". `VisualCards`는 늘 `suggest-card`, 배지 "추천". CSS: `.approval.suggest-card`(`--mae-border` 테두리, 왼쪽 3px `--mae-line-strong`, `--mae-panel` 바탕), `.suggest-card .approval-badge`(`--mae-muted`).
- 지침: `MAESTRO_HINT`의 권하기 명령과 기본 런북(`seed/playbooks/default.md` "흐름을 권하고 고르게 한다")이 `--suggest true`를 써요. 런북은 권하는 것이 auto를 따른다고(켜짐이면 바로 쓰고, 꺼짐이면 큰 단계에서 권하고, 정보량 텍스트면 권하지 않는다) 말해요.
- 시험: agent.rs `auto_is_saved_changed_and_told_in_the_brief`, `an_info_level_is_saved_changed_and_told_in_the_brief`, `scripts/agent-form-check.ts`(`npm test`).

## 제약과 알려진 문제

- 화면은 확인 안 됨(2026-12-01).
- auto는 브리프의 지침이에요. 앱이 명령을 막지 않아서, 꺼져 있어도 에이전트가 `maestro draw`를 부르면 그려져요.
- auto로 그린 것도 설정 "추천 그림"을 따라요: 눌러서면 캔버스의 안내나 채팅의 '캔버스에 올리기'를 기다려요.
- 새 에이전트의 기본값을 정하는 앱 설정은 없어요(늘 꺼짐, 에이전트만 부모 값).

## 결정 기록

- 2026-12-01 (사용자: "캔버스 추천을 없애고 시각 max를 시각auto로 바꾸자", 이어서 "아니다 그냥 auto 토글로 하고 max 유지", 그리고 Claude 앱의 노력 메뉴 아래 Ultracode 스위치 화면을 보이며 "이것 처럼 말이야"): 캔버스 추천(끔 · 보통 · 적극 · 알아서)을 없애고 켜기/끄기 스위치 auto를 뒀어요. 얼마나 보여 주는지는 정보량 하나가, Maestro 방식을 먼저 권하는지는 auto 하나가 맡아요. 시각 max는 그대로 둬요.
  - 끔이 하던 "권하지 않는 보통의 코딩 에이전트"는 정보량 텍스트로 옮겼어요. 보통은 꺼짐, 알아서는 켜짐이에요. 적극은 없어지고 꺼짐으로 읽혀요.
  - 스위치는 권한 칩 팝업의 정보량 목록 아래에 뒀어요(Claude 앱의 Ultracode 스위치처럼). 팝업은 권한 | 정보량 두 칸이에요. 저장 키는 예전 그대로 `suggest`예요.
- 2026-12-01 (사용자: "지금 캔버스 민감도를 정보량으로 바꾸고 텍스트, 시각, 텍스트+시각, 시각 max 로 하자", "권한을 추가로 선택 가능하게 하자. 판단수준과 분리해서 3개의 드롭다운으로 하고 캔버스가 2열로 처리하면 되겠네"): 추천 수준은 그대로 두고 그림의 양을 정보량으로 떼어 냈어요. 추천 수준은 Maestro 방식을 먼저 권하는 정도만 맡고, 끔·적극·알아서 절이 그리기를 정보량에 맡겨요. 정보량을 고른 적 없는 에이전트는 예전 추천 수준이 하던 대로(끔 → 텍스트, 알아서 → 텍스트+시각) 정해져서 그대로 돌아요. 팝업은 권한 | 캔버스 추천 | 정보량 세 칸이에요. → [정보량](info-level.md)
- 2026-11-24 (사용자: "시각화라던가 우리 마에스트로의 독점적인 캔버스 사용 기능은 허용이 아니라 추천이라는 것으로 흐름을 좀 나누자. 뭐 허용은 퓨어 에이전트의 기능인데"): 에이전트 CLI의 권한(허용)과 Maestro만의 방식을 나눴어요. Maestro 방식을 얼마나 먼저 쓰는지를 에이전트마다 추천 수준으로 두고, 설정의 "시각화 허용 [자동 | 눌러서]"는 "추천 그림 [바로 | 눌러서]"로 이름을 바꿨어요(키 `guideMode`와 값은 그대로).
  - "에이전트 처음 만들 때도 있어야": 새 에이전트 창에도 칸을 뒀어요. 에이전트는 권한처럼 만든 에이전트의 수준을 물려받아요.
  - "적극 다음 단계까지 넣는 건 어때?": 알아서를 더했어요. 더 자주 권하는 것이 아니라 묻지 않고 하는 단계예요. 그린 것은 사용자가 버릴 수 있어서 묻지 않고, 비용이 드는 것(에이전트 만들기, 사용자가 말한 방식 대신 런북 따르기)은 계속 물어요.
  - 보통은 브리프에 아무것도 더하지 않아요. 기존 브리프가 보통 기준으로 쓰여 있어서, 지금까지 쓰던 에이전트가 그대로 돌아요.
  - "추천을 선택하는 시각적으로 보여주는 방식도 허용과 조금의 차별점을 주고": 추천 카드를 승인 카드(경고색 테두리)와 다르게 했어요. 브리프와 기본 런북의 권하기 명령에 `--suggest true`를 붙여, 에이전트 자신의 질문과 Maestro의 추천이 채팅에서 달라 보여요.
  - "이상한 민트색 말고 추론 수준처럼 연하게": 추천에 청록색을 써 봤다가 뺐어요. 칩의 "추천 …"은 추론 수준처럼 흐린 글자이고, 추천 카드는 색 없이 흐린 테두리·왼쪽 막대·흐린 배지예요.
  - "판단 수준의 방패 아이콘도 빼자", "왼쪽에 있는 모델 선택과 비슷한 ui로 한번에 팝업이 하나로", "슬래쉬 없애자": 권한 칩의 방패를 빼고, 권한과 추천을 칩 하나와 두 칸 팝업 하나로 합쳤어요(모델 칩과 같은 팝업). 칩 글은 빗금 없이 "<권한> 추천 <수준>"이에요. 좁은 입력창에서는 "추천 …"을 숨기고 권한 이름을 남겨요.
  - "추천이라고만 쓰니까 조금 불친절하다. 캔버스라는 단어를 넣을까? 팝업에만?": 팝업의 칸 이름과 두 대화상자의 칸 이름을 "캔버스 추천"으로 했어요. 칩은 자리가 없어 "추천 …" 그대로예요.
