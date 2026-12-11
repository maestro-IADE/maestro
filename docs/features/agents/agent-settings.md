---
title: 에이전트 설정 (만든 뒤 이름·설명·권한·정보량·auto·모델 바꾸기)
area: agents
status: done
files:
  - src/AgentSettingsDialog.tsx
  - src/ui/useBodyKeys.ts
  - src/settings/ProjectsSection.tsx
  - src/agentForm.ts
  - src/agents.tsx
  - src/store.ts
  - src/Workspace.tsx
  - src/nodes/AgentNode.tsx
  - src/Sidebar.tsx
  - src/StageTabs.tsx
  - src/ui/useShortcuts.ts
  - src/ipc.ts
  - src/types.ts
  - scripts/agent-form-check.ts
  - src-tauri/src/main.rs
  - src-tauri/src/agent.rs
  - src-tauri/src/catalog.rs
  - src-tauri/src/control.rs
  - src-tauri/src/pty.rs
  - src/settings.ts
  - src/settingsMigrate.ts
  - src/worktreeModel.ts
  - src/agentMenu.tsx
related:
  - features/worktrees/create-worktree.md
  - features/worktrees/branch-selection.md
  - features/agents/approvals.md
  - features/agents/chat-view.md
  - features/agents/auto-toggle.md
  - features/agents/info-level.md
  - features/orchestration/maestro-agent.md
  - features/ui/side-panels.md
  - features/ui/stage-tabs.md
  - features/ui/shortcuts.md
  - architecture/agent-runtime.md
  - reference/tauri-commands.md
updated: 2026-12-04
---

# 에이전트 설정 (만든 뒤 이름·설명·권한·정보량·auto·모델 바꾸기)

## 요약

이미 만든 에이전트의 이름, 설명, 권한, 정보량, auto, 모델, 추론 수준(프로젝트 폴더 에이전트는 이름 대신 에이전트 기준 브랜치)을 에이전트 설정 창(`AgentSettingsDialog`)에서 바꿔요. 저장은 바로 메타 파일에 써요(`update_agent`). 켜져 있는 에이전트는 시작할 때의 권한·모델·브리프로 계속 돌기 때문에, 쉬는 중이면 **저장하고 다시 시작**으로 같은 대화를 이어 가며 다시 띄워요(`restart_agent`). 작업 중이면 저장만 하고, 작업이 끝난 뒤 다시 시작할 수 있어요.

## 동작

- **여는 곳**(모두 스토어 `openAgentSettings({ path, focus? })`, 창마다 `WindowLayers`의 `AgentSettingsHost`가 그려요. 메인 창과 분리 창 둘 다):
  - (입력창과 헤더의 권한·모델 칩은 이 창이 아니라 작은 팝업을 띄워요 → [채팅 뷰](chat-view.md) "입력창")
  - 에이전트 헤더 ⋯ 메뉴의 "에이전트 설정…".
  - 사이드바 행 메뉴와 에이전트 줄 메뉴(⋯, 우클릭) "에이전트 설정…"(오른쪽에 `F2`), 그리고 사이드바 행이나 에이전트 줄에 포커스가 있을 때 **F2**(이름 칸에 포커스, 글 전체 선택). 프로젝트 머리와 에이전트 없는 행에서는 F2가 아무것도 하지 않아요.
  - 에이전트 탭 우클릭 "에이전트 설정…"(에이전트가 붙은 탭만. 에이전트가 여럿인 워크트리의 워크트리 탭에는 없고 안쪽 에이전트 탭에 있어요).
  - 설정 → 프로젝트의 그 프로젝트 줄 "설정…"(프로젝트 폴더 에이전트가 있을 때. 설정 창을 닫고 이 창을 열어요, `settings/ProjectsSection.tsx`).
- **창**(폭 480, 안쪽 24, 필드 사이 16):
  - 제목: `Settings2` + "<이름> 설정". 프로젝트 폴더 에이전트는 "<이름> 설정".
  - 바꿀 수 있는 것: 이름 [선택](프로젝트 폴더 에이전트는 숨김, 최대 60자, 비우면 브랜치 이름. 폴더의 첫 에이전트가 아닌 에이전트는 비워도 원래 이름이 남아요), 설명 [선택], 권한(그 에이전트가 받는 모드만, `permissionsFor`) · 정보량(텍스트 · 시각 · 텍스트+시각 · 시각 max → [정보량](info-level.md)) · auto(켜기/끄기 스위치, 툴팁 "Maestro 방식을 묻지 않고 바로 써요" → [auto](auto-toggle.md)) · 모델(그 에이전트의 모델 목록, 이름만. 모델을 주지 않았으면 CLI가 돌리는 모델이 골라져 있어요, `ModelSelect`) · 추론 수준("기본" + 낮음 · 중간 · 높음 · 매우 높음 · 최대, 추론 수준이 있는 에이전트만) 한 줄, 권한 설명 한 줄(모두 허용은 warn 색), (프로젝트 폴더 에이전트만) 에이전트 기준 브랜치.
  - 읽기 전용 두 칸 표(12px): 에이전트 종류(로고 + 이름), 브랜치, 폴더(그 에이전트가 일하는 폴더, 복사 버튼), 상위(에이전트면 부모 이름).
  - 바닥 위 안내 12px muted: "다시 시작하면 적용돼요". 프로젝트 폴더 에이전트의 권한을 바꾸고 있으면 "새로 만드는 에이전트부터 이 권한을 물려받아요".
  - 버튼: [취소] [저장]. 쉬는 중(IDLE)이고 다시 시작이 필요한 것(권한·정보량·auto·모델·추론 수준·프로젝트 기준 브랜치. 채팅 런타임으로 도는 에이전트는 권한·모델·추론 수준을 바로 바꿔서 정보량·auto·기준 브랜치만)을 바꿨으면 [저장하고 다시 시작](주)이 더해지고 [저장]은 보조가 돼요. 작업 중(RUNNING)이고 그런 것을 바꿨으면 바닥 왼쪽에 "작업이 끝나면 다시 시작할 수 있어요". 바뀐 것이 없으면 [저장]이 꺼져 있어요.
  - 키: Ctrl+Enter = 주 버튼, Esc = 닫기(저장 중 제외), 한 줄 입력칸의 그냥 Enter는 아무것도 하지 않아요. 한글 조합 중에는 키를 보지 않아요. 포커스가 창 밖(페이지 본문)으로 떨어져도 같아요: 저장하는 동안 누른 버튼이 잠겨 포커스를 잃었거나 창의 글자를 눌렀을 때(`ui/useBodyKeys.ts`).
- **결과**(`update_agent`의 `applied`):
  - `saved`(꺼져 있거나 이름·설명만 바뀜): 토스트 없이 닫고, 돌려받은 `info`로 사이드바·탭·헤더가 바로 바뀌어요.
  - 채팅 런타임으로 도는 에이전트의 권한·모델·추론 수준은 저장과 함께 그 세션에 바로 들어가서(`Agent::apply_live`) `saved`예요.
  - `restart`(켜져 있는데 권한·정보량·auto·모델·추론 수준·기준 브랜치가 바뀜. 채팅 런타임이 바로 받은 것은 빼고), [저장]을 눌렀을 때: 창을 닫지 않고 바닥에 "저장했어요. 다시 시작하면 적용돼요" + [닫기] + (쉬는 중이면) [지금 다시 시작]. 필드는 저장한 값으로 잠겨요. 에이전트가 그 사이 쉬는 중이 되면 [지금 다시 시작]이 나타나요.
  - [저장하고 다시 시작] 또는 [지금 다시 시작]: 다시 시작이 성공하면 "다시 시작했어요"를 잠깐(0.9초) 보이고 닫아요. 저장은 됐는데 다시 시작이 거절되면(그 사이 작업을 시작함, 승인 대기, 보기 전환 중, 백그라운드 명령) 오류 상자에 백엔드 이유를 보이고 "저장했어요" 상태로 바뀌어요.
  - 다시 시작하는 동안 그 에이전트의 화면이 잠깐 부팅 화면으로 바뀌는 것은 정상이에요 → [에이전트 런타임 "다시 시작"](../../architecture/agent-runtime.md).
- **새 에이전트의 권한(처음 값)**: 설정 → 에이전트 "새 에이전트의 권한"(`defaultPermission`)이고, 기본은 **모두 허용**(`bypassPermissions`)이에요(2026-11-30, Orca와 같아요. 그 전 기본은 파일 수정 자동 허용). 새 에이전트 창, 외부 워크트리의 에이전트 붙이기, 가져오기의 에이전트 붙이기가 이 값으로 시작해요. 고른 에이전트가 그 권한을 받지 않으면 파일 수정 자동 허용(그것도 없으면 첫 모드)으로 바꿔 시작해요(`permissionFor`). 이미 만든 에이전트는 바뀌지 않아요(권한은 에이전트마다 meta에 있어요). → [설정 키](../../reference/settings-keys.md) `defaultPermission`
- **Claude의 모두 허용 첫 확인**: Claude Code는 모두 허용으로 처음 돌 때 한 번 경고 창("Bypass Permissions mode", "No, exit" / "Yes, I accept", No를 가리킨 채)을 띄워요. 사용자의 동의라서 Maestro는 이 창에 답하지 않아요. 터미널 방식에서 이 창이 보이면 시작을 "Claude가 '모두 허용' 모드를 처음 쓰기 전에 확인을 받아요. CLI 보기에서 'Yes, I accept'를 골라 수락하고 다시 시도하거나, 이 에이전트의 권한을 바꿔 주세요."로 멈추고 아무것도 보내지 않아요. 수락하면 Claude가 자기 사용자 설정에 남겨 다시 묻지 않아요. 채팅 런타임은 `session/set_mode`로 모드를 정해서 이 창이 없어요 → [에이전트 런타임](../../architecture/agent-runtime.md) "준비 판정"
- **Claude의 다른 시작 창**: 터미널 방식의 Claude가 시작하면서 다른 창(프로젝트 `.mcp.json`의 MCP 서버를 쓸지 묻는 창 등)을 띄우면, 권한과 상관없이 첫 지시를 붙여 넣지 않고 시작을 "Claude가 시작하면서 묻는 창이 떠 있어요. CLI 보기에서 답하고 다시 시도해 주세요."로 멈춰요. 그 답은 사용자 몫이라 Maestro가 고르지 않아요. CLI 보기에서 답하면 다음 시도에서 바로 시작되고, 에이전트에게 보관된 첫 지시는 그때 가요. 알아보지 못한 화면이 떠 있거나 45초 안에 Claude 입력창이 뜨지 않으면 첫 지시를 보내지 않고 시간 초과로 알려요(메시지가 CLI 보기 확인과 Claude Code 업데이트를 권해요) → [에이전트 런타임](../../architecture/agent-runtime.md) "준비 판정"
- **프로젝트 폴더 에이전트 권한 상속**: 프로젝트 폴더 에이전트가 `maestro worktree create`로 만드는 에이전트는 프로젝트 폴더 에이전트의 권한을 물려받아요(`control.rs`). 에이전트의 에이전트가 그 권한을 받지 않으면 그보다 느슨하지 않은 가장 가까운 권한이에요(예: "매번 묻기" 프로젝트 폴더 에이전트의 Antigravity 에이전트는 "계획만"). 이 창에서 프로젝트 폴더 에이전트 권한을 바꾸면 그 뒤에 만드는 에이전트부터 새 권한이고, 이미 있는 에이전트는 그대로예요(각 에이전트의 권한은 그 에이전트의 설정 창에서 바꿔요). auto와 정보량도 같은 식으로 그대로 물려받아요.
- **모델 이름**: 영문자·숫자와 `. _ : [ ] / @ -`만 되고 `-`로 시작할 수 없어요. 다른 글자가 있으면 저장하지 않고 "모델 이름에 쓸 수 없는 글자가 있어요: …"가 떠요(`agent::check_model`).
- 창이 열린 사이 에이전트가 없어지면(다른 곳에서 폐기) 창이 저절로 닫혀요.

## 구현

- `AgentSettingsDialog.tsx`: `AgentSettingsDialog({ target, onClose })`가 `useWorktree`로 에이전트를 찾고 `Form`을 그려요. 처음 값(`start`)은 열 때 한 번 잡아요(`Worktree.name`이 브랜치와 같으면 이름이 없던 것으로 보고 빈 칸 + 브랜치 안내). 폴더의 첫 에이전트가 아닌 에이전트(`!isPrimaryKey(path)`: 같은 폴더 에이전트, 사용자가 더한 에이전트)는 늘 자기 이름이 있어요(`@이름`, `--to 이름`이 받는 것). 그래서 처음 값이 늘 `wt.name`이고, 빈 칸의 안내 글은 에이전트 종류 이름이며, 빈 이름은 보내지 않아요(`agentPatch`에 `name.trim() || start.name`). 이름을 바꿔도 키(`<폴더>|<이름에서 만든 부분>`)는 그대로예요. 폴더 칸은 `wt.folder`예요(이런 에이전트의 `path`는 폴더가 아니라 키예요).
- 보낼 것: 순수 `agentPatch(was, now, maestro)`(`src/agentForm.ts`) → `{ patch, changed, restart }`. 바뀐 필드만 `patch`에 넣어요(공백 정리, 프로젝트 폴더 에이전트 이름 제외, 기준 브랜치는 프로젝트 폴더 에이전트만). 빈 문자열은 지우기(이름 → 브랜치 이름, 모델 → CLI 기본값). 시험은 `scripts/agent-form-check.ts`(`npm test`).
- `ipc.updateAgent({ projectRoot, worktreePath, ...patch })` → `{ info, applied }` → `upsert(root, info)`. `ipc.restartAgent(projectRoot, worktreePath)`.
- 다시 시작 버튼은 `wt.status === "IDLE"`일 때만(스토어 상태라 창이 열린 동안 바뀌면 따라가요). 실제 거절 판단은 백엔드 `can_restart`와 `Agent::restart`가 해요.
- 스토어: `agentSettings: { path, focus?: "name" | "permission" | "model" } | null`, `openAgentSettings`, `closeAgentSettings`. 호스트는 `Workspace.tsx` `AgentSettingsHost`(키 = 경로 + 포커스라 다른 입구에서 다시 열면 새로 그려요).
- F2: 단축키 표의 `rename`(`shortcuts.ts`, 범위 `sidebar` = 사이드바 목록 안에서만). `ui/useShortcuts.ts`가 포커스된 요소에서 `[data-agent-path]`(에이전트가 붙은 세션 행만 가짐)를 찾아 `openAgentSettings({ path, focus: "name" })`.
- 헤더 칩: `nodes/AgentNode.tsx` `HeadChips`. 권한 칩(`permissionOf`의 짧은 이름, 모두 허용은 warn, 누르면 권한 | 정보량 팝업, 정보량 아래 auto 스위치), 모델 칩(모노, 값 없으면 CLI가 돌리는 모델 이름, 최대 160px 말줄임, 누르면 모델 | 추론 수준 팝업), 프로젝트 폴더 에이전트 병합 칩(누르면 `openSettings({ section: "projects", root })`), 폴백 칩. 블록 폭 420px 미만이면 모두 숨겨요(컨테이너 쿼리).
- 창 순서: `WindowLayers`는 새 에이전트 창 → 에이전트 설정 창 → 설정 창 순으로 그려서, 대화상자 안의 "설정에서 설치" 같은 링크로 연 설정 창이 위에 떠요.
- 백엔드: `update_agent`(시작 잠금 안에서 `Files::update_meta` 하나로: 읽기 → `AgentMeta::patched`(모델은 `check_model`, auto는 `suggest_level`, 정보량은 `info_level`) → 바뀐 권한만 `validate_permission`, 바뀐 기준 브랜치만 존재 확인 → 쓰기 → `applied`), `restart_agent`(`can_restart` → `Agent::restart`) → [Tauri 명령](../../reference/tauri-commands.md).
- meta 잠금: meta를 읽고-고쳐-쓰는 곳(턴의 대화 id·트랜스크립트 위치, 요약, 에이전트 연결, 참조, 폐기 정리, 이 창)은 모두 `Files::update_meta`로 파일마다 하나인 잠금 안에서 해요. 저장한 권한이 돌던 턴의 쓰기에 덮여 되돌아가거나, 이 창의 저장이 그 사이 바뀐 대화 id를 지우지 않아요. → [저장 위치](../../reference/storage-layout.md)

## 제약과 알려진 문제

- 추론 수준(`AgentMeta.effort`, 2026-11-18): 카탈로그의 `efforts`가 있는 에이전트만 받아요(지금은 Claude Code: low · medium · high · xhigh · max). 터미널 방식은 시작할 때 `--effort <수준>`으로, 채팅 런타임은 Maestro 설정 층에 `effortLevel`로 넣어요(`acp_runtime::effort_settings`. 2026-11-27부터 이 설정 층에는 추론 수준만 들어가요). 채팅 런타임 쪽은 실제로 먹는지 확인하지 않았어요. 모델·권한처럼 다시 시작해야 적용돼요(`agent::applied`).
- 모델·추론 수준·권한·정보량·auto는 이 창을 열지 않고 입력창의 칩 팝업에서 바로 바꿀 수 있어요(→ [채팅 뷰](chat-view.md) "입력창").

- 실행 중인 에이전트에 권한·모델을 바로 적용하지 않아요(ACP `session/set_mode`·`set_model` 없음). 저장 + 쉬는 중이면 다시 시작까지만 해요.
- 만든 뒤 에이전트 종류(Claude Code → Codex)와 일반 에이전트의 브랜치는 바꿀 수 없어요.
- 이름을 브랜치와 똑같이 지어 둔 에이전트는 창에서 이름 칸이 빈 것으로 보여요(이름 없음과 구분하지 못함). 그대로 저장하면 아무것도 바뀌지 않아요.
- 모델 목록은 `agent_models`가 내놓는 것만이에요(Claude Code: 계열마다 가장 새 버전, 이름에 버전 포함 → [슬래시 명령](slash-commands.md) "모델 목록"). 목록에 없는 모델이 저장돼 있으면 그 값을 맨 위 항목으로 보여 줘요.
- 포커스 가두기는 없어요(확인 창만 가둬요). 입력칸에 포커스가 있는 동안 터미널이 키를 가져가지 않는 것은 다른 대화상자와 같아요.

## 결정 기록

- 2026-12-11 (사용자: "아니 이렇게 답변형식을 정하는 게 아니야... 그냥 이건 일단 없애고.. 이슈로 두자"): 에이전트마다 답변 형식 파일을 고르는 칸(#92)과 `maestro answer-format`(#104)을 없앴어요. 어떻게 정할지는 이슈 #56에서 다시 정해요. 이미 문서 폴더에 깔린 "답변 형식" 파일은 사용자 파일이라 지우지 않아요.
- 2026-12-04 (워크트리 그릇 넷째 단계): 한 워크트리에 에이전트가 여럿일 수 있어서 설정 창의 두 곳을 고쳤어요. 폴더 칸은 에이전트 키가 아니라 그 에이전트가 일하는 폴더를 보여 줘요(첫 에이전트가 아닌 에이전트의 키는 `<폴더>|<슬러그>`라 경로가 아니에요). 그런 에이전트의 빈 이름은 저장하지 않아요: 그 이름이 줄, 안쪽 탭, 칩에 보이는 이름이고 `@이름`과 `--to 이름`으로 부르는 이름이라(종류가 아니라 이름을 보여 주기로 했어요), 비우면 부를 길이 없어져요. 첫 에이전트는 예전처럼 비우면 브랜치 이름이에요. → [워크트리의 에이전트](../worktrees/worktree-agents.md)

- 2026-12-01 (사용자: "재시작 없이 바꾸기", Orca와 맞추는 작업의 네 번째): `update_agent`가 meta를 저장한 뒤, 바뀐 것이 권한·모델·추론 수준뿐이고(브리프에 들어가는 auto·정보량·기준 브랜치는 그대로) 에이전트가 채팅 런타임으로 돌면 그 세션에 바로 넣어요(`agent::live_change` → `Runtime::apply_live`). 성공하면 `saved`, 거절되면 전처럼 `restart`. 창의 [저장하고 다시 시작]도 이 경우엔 나오지 않아요(`agentPatch`의 `live`).

- 2026-12-01 (사용자: "캔버스 추천을 없애고 시각 max를 시각auto로 바꾸자", 이어서 "아니다 그냥 auto 토글로 하고 max 유지", 그리고 Claude 앱의 노력 메뉴 아래 Ultracode 스위치 화면을 보이며 "이것 처럼 말이야"): 캔버스 추천 칸을 빼고 정보량 뒤에 auto 스위치를 뒀어요. 한 줄은 권한 · 정보량 · auto · 모델 · 추론 수준이에요. auto도 브리프에 들어가서 바꾸면 다시 시작해야 적용돼요. → [auto](auto-toggle.md)
- 2026-12-01 (사용자: "지금 캔버스 민감도를 정보량으로 바꾸고 텍스트, 시각, 텍스트+시각, 시각 max 로 하자", "권한을 추가로 선택 가능하게 하자. 판단수준과 분리해서 3개의 드롭다운으로 하고 캔버스가 2열로 처리하면 되겠네"): 한 줄에 캔버스 추천 옆 "정보량" 칸을 더했어요. 추천 수준처럼 브리프에 들어가서 바꾸면 다시 시작해야 적용돼요. → [정보량](info-level.md)
- 2026-11-30 (사용자: "고쳐줘", "다른 권한 모드에서 시작 창에 첫 지시가 들어가는 문제도 고칠까요?"에 답하며): 모두 허용이 아닌 권한의 Claude도 터미널 방식에서 자기 입력창이 그려질 때까지 기다리고, 그 전에 다른 시작 창이 보이면 알리고 멈춰요. 전에는 신뢰 창 뒤에 뜬 MCP 서버 창에 첫 지시가 들어가 그 Enter가 "Continue without using this MCP server"를 골랐어요(실제 실행으로 확인). → [에이전트 런타임](../../architecture/agent-runtime.md)
- 2026-11-30 (사용자: "Orca처럼 바꿔줘", "새 에이전트의 기본 권한도 Orca처럼 '묻지 않기'로 바꿀까요?"에 답하며): 새 에이전트의 기본 권한을 파일 수정 자동 허용에서 모두 허용(`bypassPermissions`)으로 바꿨어요. Orca처럼 처음부터 묻지 않고 일하게 하려는 것이에요. 바뀐 것은 사용자가 고르지 않았을 때의 처음 값뿐이에요. Lead의 에이전트가 Lead 권한을 물려받는 규칙(`not_looser`)과 받지 않는 권한일 때의 대체(`permissionFor`의 파일 수정 자동 허용)는 그대로예요: 대체를 모두 허용으로 바꾸면 "매번 묻기"를 고른 사람의 Antigravity 에이전트가 더 느슨해져요. Claude의 첫 확인 창은 Maestro가 대신 답하지 않고 사용자에게 넘겨요("Yes, I accept"를 대신 누르면 사용자가 하지 않은 동의가 되고, 프롬프트를 붙여 넣으면 Enter가 "No, exit"를 골라 Claude가 꺼져요).
- 2026-11-24 (사용자: "시각화라던가 우리 마에스트로의 독점적인 캔버스 사용 기능은 허용이 아니라 추천이라는 것으로 흐름을 좀 나누자", "추천이라고만 쓰니까 조금 불친절하다. 캔버스라는 단어를 넣을까? 팝업에만?"): 권한 옆에 "캔버스 추천" 칸을 더했어요. 브리프에 들어가는 값이라 Lead의 기준 브랜치처럼 다시 시작해야 적용돼요. → [auto](auto-toggle.md)
- 2026-11-13 (리뷰 수정): Esc와 Ctrl+Enter를 폼의 `onKeyDown`에서만 받아서, 저장 중에 누른 [저장]이 잠기며 포커스가 본문으로 떨어지면 저장이 실패한 뒤에도 키가 듣지 않았어요. 포커스가 본문에 있을 때의 키를 `window`에서 받아 같은 처리로 넘겨요(`useBodyKeys`). 설정 창처럼 모든 키를 `window`에서 받지 않은 것은 폼 안 키를 터미널·확인 창과 겹치지 않게 하려는 것이에요.
- 2026-11-13 (UI 구조 재구성 단계 8): 라이브 적용 대신 "저장 + 쉬는 중이면 다시 시작"으로 했어요. ACP의 세션 중간 모드·모델 바꾸기가 검증되지 않았기 때문이에요(PRD S12).
- 2026-11-13 (리뷰 수정): meta 쓰기를 파일마다 잠그는 `update_meta`로 모았어요. 시작 잠금만 쥐면 잠금 없이 meta 전체를 다시 쓰는 곳(ACP의 대화 id 기록, 트랜스크립트 위치, 요약)과 겹쳐, "모두 허용"에서 "매번 묻기"로 바꾼 저장이 디스크에서 되돌아가고 다음 시작이 다시 모두 허용으로 뜰 수 있었어요. 비교 후 다시 시도 대신 잠금을 고른 것은 쓰는 곳이 모두 한 프로세스 안이라서예요.
- 2026-11-13 (리뷰 수정): 모델 이름을 엄격한 글자 집합으로 확인해요. 이 창에서 모델을 만든 뒤에도 고칠 수 있게 되면서, Windows의 `cmd.exe /c call <cli>.cmd` 실행에 `&`·`|` 같은 글자가 그대로 넘어가 명령으로 실행될 수 있었어요. 예전 meta에 남은 이상한 모델은 터미널로 시작할 때도 거절해요.
- 2026-11-13 (리뷰 수정): `maestro worktree create`의 에이전트 권한은 맞춰서 만들고(그보다 느슨하지 않은 가장 가까운 것), 거절하지 않아요. Antigravity에는 "매번 묻기"가 없어 거절하면 그런 Lead는 agy 에이전트를 아예 만들 수 없기 때문이에요. 바뀌면 결과에 `permission` 메모를 붙여 Lead가 알게 해요.
- 2026-11-13 (단계 8): [저장하고 다시 시작]은 쉬는 중이면서 다시 시작이 필요한 것을 바꿨을 때만 보여요. 이름·설명만 바꾸고 다시 시작하는 것은 대화를 끊기만 하기 때문이에요.
- 2026-11-13 (단계 8): Lead의 제목은 이름("Maestro") 대신 "Lead 설정"이에요. Lead 이름은 바꿀 수 없고, 용어 표의 이름이 더 분명해서예요.
- 2026-11-13 (단계 8): 바닥 안내 문구는 앱 문구 규칙대로 끝 마침표를 뺐어요(PRD 화면 8의 문장에는 마침표가 있음).
- 2026-11-13 (단계 8): 탭 더블클릭은 "탭 고정"이라 이름 바꾸기에 쓰지 않아요. 이름 바꾸기는 사이드바 F2와 이 창이에요(PRD S10).
