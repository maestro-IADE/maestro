---
title: 에이전트 만들기 (새 에이전트 창)
area: worktrees
status: done
files:
  - src/NewAgentDialog.tsx
  - src/ui/useBodyKeys.ts
  - src/agentForm.ts
  - src/agents.tsx
  - src/Workspace.tsx
  - src/store.ts
  - src/Sidebar.tsx
  - src/ProjectMap.tsx
  - src/Canvas.tsx
  - src/nodes/AgentNode.tsx
  - src/ipc.ts
  - scripts/agent-form-check.ts
  - src-tauri/src/main.rs
  - src-tauri/src/worktree.rs
  - src-tauri/src/agent.rs
  - src-tauri/src/catalog.rs
  - src-tauri/src/prep.rs
  - src-tauri/src/project.rs
  - src-tauri/src/acp_runtime.rs
  - src/AddAgentPopup.tsx
  - src/agentActions.ts
  - src/agentMenu.tsx
  - src/StageTabs.tsx
related:
  - features/worktrees/worktree-setup.md
  - features/agents/chat-runtime.md
  - features/worktrees/branch-selection.md
  - features/agents/auto-toggle.md
  - features/agents/info-level.md
  - features/worktrees/external-worktrees.md
  - features/worktrees/discard-worktree.md
  - features/agents/agent-settings.md
  - features/agents/chat-view.md
  - features/orchestration/maestro-agent.md
  - features/orchestration/worker-hierarchy.md
  - features/orchestration/maestro-cli.md
  - architecture/agent-runtime.md
  - reference/storage-layout.md
  - reference/tauri-commands.md
  - features/orchestration/same-folder-workers.md
  - features/ui/menus-and-dialogs.md
  - features/ui/stage-tabs.md
  - features/worktrees/worktree-agents.md
updated: 2026-12-05
---

# 에이전트 만들기 (새 에이전트 창)

## 요약

새 에이전트 창(`NewAgentDialog`)에서 할 일, 에이전트, 권한, 정보량, auto, 모델을 고르고 **만들고 열기**(Ctrl+Enter)를 누르면 Maestro가 `~/.maestro/projects/<저장소이름>_<해시>/worktrees/<브랜치>`에 git 워크트리를 만들고 에이전트를 실행한 뒤, 그 에이전트를 고정 탭으로 열어요. 할 일은 **보내지 않고** 열린 채팅 입력창에 넣어 두기만 해요(Enter 한 번이면 가요). 창은 하나이고, 무엇을 만드는지(에이전트 / 에이전트 / 프로젝트 폴더 에이전트)는 여는 곳이 정해요. 백엔드는 `create_agent` 명령 → `create_worktree()` → `worktree::create()` 순서이고, 에이전트 설정은 `<project_dir>/agents/<폴더이름>.json`에 저장돼요. 원본 폴더에는 파일이 생기지 않아요. 새 워크트리에는 프로젝트의 워크트리 준비(로컬 파일 복사, 준비 명령)가 따라와요 → [워크트리 준비](worktree-setup.md).

## 동작

- **모드와 여는 곳**(모두 스토어 `openNewAgent({ root, mode, parentPath? })`, 창마다 `WindowLayers`의 `NewAgentHost`가 그려요. 메인 창과 분리 창 둘 다):

  | 모드 | 제목 | 여는 곳 |
  | --- | --- | --- |
  | agent | `Plus` + "새 에이전트 · <프로젝트>" | 프로젝트 머리 hover `+`, 프로젝트 메뉴 "새 에이전트", 에이전트 없는 프로젝트의 "새 에이전트" 줄, 프로젝트 지도 도구 막대와 빈 상태의 "새 에이전트" |
  | worker | `Plus` + "새 에이전트 · <부모 이름>" | 사이드바 행 메뉴·에이전트 헤더 ⋯의 "에이전트 추가", 프로젝트 폴더 에이전트 캔버스 도구 막대의 "에이전트", 카드나 에이전트 블록에서 빈 곳으로 선 끌기 |
  | maestro | `Plus` + "프로젝트 폴더 에이전트 만들기 · <프로젝트>" | 프로젝트 메뉴 "프로젝트 폴더 에이전트 만들기", 프로젝트 지도 도구 막대와 빈 상태, 설정 → 프로젝트 → [프로젝트 폴더 에이전트 문서](../orchestration/maestro-agent.md) |

- **필드 순서**(창 폭 480, 안쪽 24, 필드 사이 16):
  1. `할 일 선택`: 3줄 입력칸, 처음 포커스. 아래에 "열린 입력창에 넣어 둬요. Enter로 보내요".
  2. 한 줄에 `에이전트` · `권한` · `정보량` · `auto` · `모델`:
     - 에이전트: 로고 + 선택 상자. 모든 에이전트가 목록에 남고, 못 쓰는 것은 이유가 붙어요(" · 꺼 둠", " · 설치 필요", " · 버전 낮음", " · 준비 중"). 로그인이 안 된 것 같으면 " · 로그인 필요"를 붙이지만 고를 수 있어요. 못 쓰는 것을 고르면 바닥 위 오류 상자에 이유와 "설정에서 설치"(꺼 둔 것은 "설정에서 켜기") 글 버튼이 나오고 주 버튼이 꺼져요. 그 버튼은 설정을 에이전트 섹션으로 열고, 설정 창은 새 에이전트 창 **위에** 떠서 닫으면 쓰던 창으로 돌아와요.
     - 권한: 그 에이전트가 받는 모드만(`permissionsFor`, 카탈로그 `permissionModes` 순서). Antigravity에는 "매번 묻기"가 없어요. 처음 값은 설정의 "새 에이전트의 권한"이고, 그 기본은 "모두 허용 (주의)"예요(2026-11-30, Orca와 같아요). 프로젝트 폴더 에이전트 모드에서 모두 허용이면 "이 에이전트가 만드는 에이전트도 이 권한을 물려받아요"가 경고색으로 보여요. 아래 12px 설명은 [용어](../ui/terms.md) 표 그대로. 에이전트를 바꾸면 고른 권한이 그 에이전트에 없을 때 "파일 수정 자동 허용"(없으면 첫 항목)으로 바뀌어요.
     - 정보량: 텍스트 · 시각 · 텍스트+시각 · 시각 max. 처음 값은 시각이고, 에이전트 모드는 부모의 정보량이에요. `create_agent` / `create_maestro`의 `infoLevel`로 가요. → [정보량](../agents/info-level.md)
     - auto: 켜기/끄기 스위치. 툴팁은 "Maestro 방식을 묻지 않고 바로 써요"예요. 처음 값은 꺼짐이고, 에이전트 모드는 부모의 값이에요. 켜면 `create_agent` / `create_maestro`의 `suggest`에 `"auto"`가 가요. → [auto](../agents/auto-toggle.md)
     - 모델: `ipc.agentModels(id)` 목록(`ModelSelect`). 처음엔 설정의 에이전트별 모델(`agentModels[agent]`), 그것도 비면 CLI가 돌리는 모델이 골라져 있어요. "기본" 항목은 없어요.
  3. `고급`(접힘, 에이전트·에이전트 모드): 28px 한 줄 "고급 · 새 브랜치 agent-5 · 기준 main"(기존 브랜치면 "고급 · 기존 브랜치 x"). 펼치면 이름 [선택], 설명 [선택], 새 브랜치 / 기존 브랜치, 브랜치 이름, 기준 브랜치 → [브랜치 고르기](branch-selection.md).
- **이름과 설명**: 이름이 비면 할 일의 첫 줄(최대 40자)을, 할 일도 비면 브랜치 이름을 써요. 설명이 비면 할 일 전체를 설명으로 저장해요(프로젝트 지도 카드·에이전트 카드에 보여요).
- **만들고 열기**: 주 버튼 또는 Ctrl+Enter(입력칸 어디서든, 한글 조합 중에는 아무것도 하지 않아요). 한 줄 입력칸의 그냥 Enter로는 만들지 않아요. 만드는 중에는 "만드는 중…"이고 필드가 잠겨요. Esc와 바깥 클릭은 닫기(만드는 중 제외). 만들기가 실패해 포커스가 본문에 남아도(잠긴 버튼이 포커스를 잃음) Esc와 Ctrl+Enter가 들어요(`ui/useBodyKeys.ts`).
- **만든 뒤**: `upsert` → (에이전트면 `linkWorktrees` + `refreshWorktrees`) → 할 일이 있으면 스토어 `seedComposer(path, 할 일)` → `select(path, true)`로 그 에이전트의 채팅을 고정 탭으로 열어요(새 탭은 그 워크트리의 탭들 뒤에 놓여요. 캔버스는 워크트리의 탭이 보여 줘요). 채팅 입력창이 처음 열릴 때 할 일이 들어 있고 포커스가 가요 → [채팅 보기 "첫 글"](../agents/chat-view.md). 터미널 보기로 열리면 할 일은 채팅 보기를 처음 열 때까지 기다려요. 체크박스("만든 뒤 열기")는 없어요. 늘 열려요.
- 실패하면 바닥 위 오류 상자(`--mae-err` 글, 같은 색 8% 면)에 백엔드 오류가 보이고 창은 그대로예요.
- **신뢰**: 새 워크트리는 프로젝트 저장소의 워크트리라서, 프로젝트를 이미 신뢰했으면(Maestro에서 한 번 답함, 새 프로젝트로 만듦, TUI에서 원래 저장소를 신뢰함) 새 에이전트는 묻지 않아요. 아직이면 채팅 런타임에서 처음 뜰 때 "이 프로젝트를 신뢰할까요?"를 한 번 묻고, 그 답은 프로젝트의 다른 에이전트에게도 가요. 터미널 보기로 뜨면 Claude Code가 원래 저장소의 기록을 보고 정해요. → [채팅 런타임](../agents/chat-runtime.md)
- **에이전트 추가**(이미 있는 워크트리에 에이전트를 하나 더. 새 워크트리는 만들지 않아요): 새 에이전트 창이 아니라 작은 팝업이에요.
  - 여는 곳: 워크트리 메뉴의 "에이전트 추가"(사이드바 행과 카드 머리, 캔버스·지도 카드, 탭 우클릭, 에이전트가 하나인 워크트리의 에이전트 헤더 ⋯)와, 탭 줄 끝 "+"(화면에 있는 워크트리)의 에이전트 종류(그 종류가 골라진 채로 열려요). 에이전트가 아직 없는 워크트리에는 없어요(먼저 "에이전트 연결…").
  - 고르는 것: 에이전트, 모델("기본" + 그 종류의 모델), 권한, 이름이에요. 지금 쓸 수 있는(설치돼 있고 설정에서 끄지 않은) 종류가 모두 나와요: Claude Code, Codex, Antigravity(2026-12-04부터). Antigravity는 시작하기 전에 짧은 print 턴(plan 모드, 채팅에는 안 보임)으로 자기 대화를 먼저 만들어요(10초쯤). agy는 폴더마다 대화를 하나만 기록해서, 그렇게 하지 않으면 같은 폴더의 두 에이전트가 한 대화를 나눠 가져요 → [에이전트 어댑터](../agents/agent-adapters.md) "같은 폴더의 Antigravity".
  - 처음 값: 에이전트는 "+"에서 고른 종류, 아니면 설정의 기본 에이전트(나눠 쓸 수 있는 종류일 때), 아니면 목록의 첫 종류예요. 권한은 설정의 기본 권한(그 종류가 받지 않으면 파일 수정 자동 허용)이고, 종류를 바꾸면 그 종류가 받는 것으로 맞춰져요. 모델 "기본"은 설정의 그 종류 모델, 없으면 CLI 기본값이에요.
  - 이름을 비우면 종류 이름이에요("Codex"). 그 폴더에 이미 있으면 "Codex 2"처럼 번호가 붙어요(이름은 백엔드가 지어요). 이름은 `@이름`과 `--to 이름`으로 부르는 그 이름이에요.
  - auto와 정보량은 팝업에 없고 그 폴더 첫 에이전트의 것을 물려받아요. 만든 뒤 에이전트 설정이나 입력창 칩에서 바꿔요. 할 일 칸도 없어요.
  - [추가](또는 이름 칸에서 Enter)를 누르면 만들어 고정 탭으로 열어요. 거절되면(같은 이름이 이미 있음 등) 토스트로 이유를 알리고 팝업은 그대로예요.
  - 이렇게 더한 에이전트는 닫히지 않는 정식 에이전트예요(누구의 에이전트도 아니에요). → [워크트리의 에이전트](worktree-agents.md). 팝업의 모양과 닫히는 규칙 → [메뉴, 확인 창, 토스트](../ui/menus-and-dialogs.md) "에이전트 추가 팝업"

## 구현

- 프런트:
  - `NewAgentDialog.tsx`: 창 하나. 모드는 `mode`, 에이전트의 부모는 `parentPath`. 프로젝트 폴더 에이전트 모드 세부(기준 브랜치, 병합 방식, 이미 있을 때)는 [프로젝트 폴더 에이전트 문서](../orchestration/maestro-agent.md).
  - `AddAgentPopup.tsx`: 에이전트 추가 팝업. 스토어 `openAddAgent({ root, folder, at, adapterId? })` → `WindowLayers`의 `AddAgentHost`(Workspace.tsx)가 `key={folder}`로 포털에 그려요. 종류 목록은 `AGENTS.filter((a) => sharesFolder(a.id) && agentUsable(a.id, cli, disabledAgents))`. 처음 종류는 `target.adapterId` → `defaultAgentOf(…)`(목록에 있을 때) → 첫 줄. 권한은 `permissionFor(agent, defaultPermission)`, 모델은 `useModels(agent)`. 제출은 `addAgentNow(root, folder, adapterId, { name, model, permissionMode })`(agentActions.ts: `ipc.addAgent`(백엔드 `add_agent`) → `upsert` → `select(…, true)`. 빈 이름과 빈 모델은 기본값, auto와 정보량은 그 폴더 첫 에이전트의 것). 오류는 다시 던져져서 팝업이 `setError`로 보여 주고 열린 채 남아요.
  - `agents.tsx`: `AGENTS`(카탈로그), `defaultAgentOf(defaultAgent, cli, disabled)`(설정의 기본, 못 쓰면 쓸 수 있는 첫 에이전트), `agentBlocker(id, cli, disabled)`("" / "준비 중" / "꺼 둠" / "설치 필요" / "버전 낮음"), `permissionsFor(id)`, `permissionFor(id, wanted)`(받지 않으면 acceptEdits, 그것도 없으면 첫 모드), `useModels(id)`(설정 창과 같이 씀), `BranchSelect`.
  - `agentForm.ts`(순수, `scripts/agent-form-check.ts`가 시험): `branchPrefix(agentName)`(에이전트 이름의 첫 단어, 소문자), `nextAgentBranch(branches, prefix)`(아직 없는 다음 `<prefix>-N`, 로컬·원격 모두 피함), `branchTaken(branches, name)`, `nameFromTask(task)`.
  - 기본 브랜치 이름은 `agent-<이 프로젝트 폴더 에이전트 아닌 에이전트 수 + 1>`부터 비어 있는 첫 번호. 사용자가 브랜치 이름을 고치면 그 값을 써요.
  - `ipc.createAgent({ projectRoot, adapterId, permissionMode, branchName, baseBranch, existingBranch, name, description, model })`. `baseBranch`가 비면 `"HEAD"`.
  - 할 일은 `ipc.send` 계열로 보내지 않아요. 스토어 `composerSeed`(경로를 대소문자·슬래시 무시 키로)에만 넣어요.
- 백엔드(`main.rs`):
  - `create_agent(req: CreateAgentReq)` → `create_worktree(app, state, req)`. `create_worktree`는 먼저 `check_new_agent`(카탈로그에 있음, 실행할 수 있음, `catalog::validate_permission`으로 그 에이전트가 받는 권한, `agent::check_model`로 모델 이름)를 거쳐요. 확인은 워크트리를 만들기 **전**이라, 받지 않는 권한(예: Antigravity의 `default`)은 아무것도 만들지 않고 "Antigravity에서는 쓸 수 없는 권한이에요: default"로 거절돼요. 모델 이름은 영문자·숫자와 `. _ : [ ] / @ -`만 되고 `-`로 시작할 수 없어요("모델 이름에 쓸 수 없는 글자가 있어요: …"). `maestro worktree create`도 `create_worktree`를 거쳐 같은 확인을 받아요. 그 전에 프로젝트 폴더 에이전트의 권한을 새 에이전트의 에이전트가 받는, 그보다 느슨하지 않은 권한으로 맞춰요(`catalog::not_looser`, `control.rs`). CLI 쪽은 워크트리를 만든 뒤 `--prompt` 첫 지시를 보내지 못해도 카드를 돌려줘요(`warning`, 지시는 보관). → [maestro CLI](../orchestration/maestro-cli.md)
  - `worktree::project_dir(home, root)` = `~/.maestro/projects/<sanitize(폴더이름)>_<fnv1a(root) 8자리 16진수>`. FNV-1a는 Rust 버전이 바뀌어도 값이 같아서 썼어요.
  - `worktree::create(root, project_dir, branch, base, existing)`: 경로는 `<project_dir>/worktrees/<sanitize(브랜치)>`(영숫자·`-` 외는 `_`). 새 브랜치일 때 이름이나 폴더가 이미 있으면 `-2`, `-3` … 을 붙여 99까지 시도해요. `git worktree add -b <branch> <path> <base>`.
  - 워크트리 준비: `worktree::create` 바로 다음, 에이전트를 띄우기 전에 `project::prep`으로 설정을 읽어 `prep::copy_local`(복사할 파일 패턴과 `.worktreeinclude`의 경로 중 git이 추적하지 않고 새 워크트리에서 무시되는 것을 같은 자리에 복사, 있는 파일은 덮어쓰지 않음), `prep::choose_setup`(설정의 준비 명령, 없으면 신뢰한 프로젝트의 `orca.yaml` `scripts.setup`)과 `prep::begin`(첫 브리프에 들어갈 복사 실패와 준비 기록)을 해요. 에이전트가 뜨면 준비가 있을 때 `start_setup`이 "준비" 터미널 탭에서 돌리고, 끝나면 그 에이전트에게 `[maestro] 준비 명령 …` 메모를 보내요. 둘 다 실패해도 만들기는 성공이에요. 시작이 실패하면 `prep::forget`으로 기록을 지우고 워크트리를 지워요(복사본은 모두 무시되는 파일이라 워크트리가 깨끗해서 `Clean` 지우기가 그대로 돼요). → [워크트리 준비](worktree-setup.md)
  - 메타: `Files::new(pdir, path)` = `<project_dir>/agents/<워크트리 폴더 이름>.json`. `AgentMeta { adapter_id, permission_mode, name, description, model, keep_branch }`를 쓰고(공백만 있으면 `None`) `Agent::spawn`으로 실행해요. 런타임은 앱의 에이전트 보기를 따라요(`start_want(None, view_default)`, `ensure`와 같음): 설정 → 에이전트의 에이전트 보기가 터미널이면 새 에이전트도 터미널로 떠서, 만들고 열린 탭의 터미널이 바로 그 에이전트예요. → [채팅 런타임](../agents/chat-runtime.md)
  - 실행이 실패하면 방금 만든 워크트리를 `worktree::discard(..., DiscardChoice::Clean)`으로 지우고 메타 파일도 지워요(→ [에이전트 폐기](discard-worktree.md)).
  - 결과는 `WorktreeInfo`예요.
- 실행 때 생기는 파일: Claude Code는 `<meta>.settings.json`(승인 훅, `Bash(maestro:*)` 허용)과 `<meta>.brief.md`(시스템 브리프), Antigravity는 `<meta>.brief/AGENTS.md`(같은 브리프). 대화 id는 메타의 `cli_session_id`에 저장돼요. 프로젝트에 준비 명령이 있으면 그 출력이 `<project_dir>/setup-logs/<워크트리 폴더>.log`에 남아요.
- git 호출은 Windows에서 `CREATE_NO_WINDOW`로 콘솔 창이 뜨지 않게 해요.

## 제약과 알려진 문제

- `Codex`는 목록에 " · 준비 중"으로 남고 고르면 주 버튼이 꺼져요(런타임 없음).
- 워크트리 폴더 이름은 브랜치 이름에서 나와요. 이름이 다른 두 브랜치가 같은 폴더 이름으로 바뀌면(예: `a/b`와 `a_b`) 뒤의 것은 `-2`가 붙어요.
- 실패 정리에서 기존 브랜치를 체크아웃한 경우(`keep_branch`)는 브랜치를 남겨요.
- 선택 상자의 항목은 브라우저 기본 `<option>`이라 못 쓰는 항목을 따로 흐리게 그리지 못해요. 이유 글자로 구분해요.
- 할 일은 그 창(메인 또는 분리 창)의 스토어에만 있어요. 다른 창에서 그 에이전트의 채팅을 먼저 열면 거기에는 들어가지 않아요. 앱을 다시 켜면 사라져요.

## 결정 기록

- 2026-12-04 (워크트리를 그릇으로 올리는 작업의 넷째 단계): 워크트리에 에이전트를 더하는 것을 새 에이전트 창의 모드로 넣지 않고 작은 팝업으로 만들었어요. 새 에이전트 창은 새 워크트리(할 일, 브랜치, 기준, 고급, Lead의 병합 방식, 폭 480, Ctrl+Enter)를 중심으로 만들어져 있고, 이미 있는 폴더에 하나 더할 때 고를 것은 종류·모델·권한·이름뿐이에요. 가벼운 변경은 창이 아니라 그 자리의 팝업으로 한다는 규칙도 따랐어요. 이름을 비웠을 때의 이름은 화면이 아니라 백엔드가 지어요(이름에서 키를 만드는 규칙이 한 곳에만 있게).

- 2026-12-01 (사용자: "캔버스 추천을 없애고 시각 max를 시각auto로 바꾸자", 이어서 "아니다 그냥 auto 토글로 하고 max 유지", 그리고 Claude 앱의 노력 메뉴 아래 Ultracode 스위치 화면을 보이며 "이것 처럼 말이야"): 한 줄의 캔버스 추천 칸을 빼고 정보량 뒤에 auto 스위치를 뒀어요. 에이전트는 부모의 auto로 시작해요. → [auto](../agents/auto-toggle.md)
- 2026-12-01 (사용자: "지금 캔버스 민감도를 정보량으로 바꾸고 텍스트, 시각, 텍스트+시각, 시각 max 로 하자", "권한을 추가로 선택 가능하게 하자. 판단수준과 분리해서 3개의 드롭다운으로 하고 캔버스가 2열로 처리하면 되겠네"): 한 줄에 캔버스 추천 옆 "정보량" 칸을 더했어요. 에이전트는 캔버스 추천처럼 부모의 정보량으로 시작해요. → [정보량](../agents/info-level.md)
- 2026-11-24 (사용자: 새 프로젝트의 에이전트가 모두 신뢰 확인에서 멈춘 실행 뒤 "방법 찾아봐", 제안 뒤 "응, 고쳐줘"): 새로 만든 에이전트가 신뢰를 다시 묻지 않게 했어요. 신뢰가 에이전트의 meta에만 남아서, 새 워크트리의 에이전트는 늘 처음부터 물었어요. 이제 신뢰는 프로젝트의 것이라 워크트리가 물려받아요(Claude Code도 워크트리에 원래 저장소의 신뢰를 써요). → [채팅 런타임](../agents/chat-runtime.md)
- 2026-11-24: 워크트리를 만든 뒤 에이전트를 띄우기 전에 워크트리 준비를 넣었어요. 새 에이전트가 `.env`도 의존성도 없이 시작했어요. 복사는 첫 브리프가 결과를 알도록 시작 전에 하고, 준비 명령은 만들기를 기다리게 하지 않도록 에이전트가 뜬 뒤 백그라운드로 돌려요. → [워크트리 준비](worktree-setup.md)
- 2026-11-24 (리뷰 반영): 새 워크트리에서 git이 무시하는 로컬 파일만 복사해요. 무시되지 않는 복사본이 있으면 워크트리가 깨끗하지 않아, 시작 실패 때의 `Clean` 지우기가 말없이 실패해 워크트리·브랜치·복사한 비밀 파일이 남았어요. → [워크트리 준비](worktree-setup.md)
- 2026-11-24 (사용자: "에이전트 처음 만들 때도 있어야"): 한 줄에 "캔버스 추천" 칸을 더했어요. 에이전트는 `maestro worktree create`처럼 부모의 수준으로 시작해요. → [캔버스 추천](../agents/auto-toggle.md)
- 2026-11-13 (리뷰 수정): 포커스가 본문으로 떨어졌을 때의 Esc·Ctrl+Enter를 `window`에서 받아요(`useBodyKeys`). 만드는 중 잠긴 [만들고 열기]가 포커스를 잃어, 실패한 뒤에는 입력칸을 다시 누를 때까지 키가 듣지 않았어요.
- 워크트리를 원본 저장소 안이 아니라 `~/.maestro/projects/` 아래에 둬요. 원본 폴더에 파일이 생기지 않게 하려는 것이에요(`App.tsx` 안내 문구).
- 실행에 실패한 워크트리는 남기지 않아요. 고아 워크트리를 막으려는 것이에요(`create_worktree` 주석).
- 2026-11-13 (UI 구조 재구성 단계 7): 권한은 백엔드가 에이전트마다 확인해요. agy는 모르는 모드를 조용히 accept-edits로 돌려서(`antigravity::argv`), 화면에서 고른 것과 다른 권한으로 도는 일을 막으려는 것이에요.
- 2026-11-13 (리뷰 수정): 확인을 `create_agent`에서 `create_worktree`로 옮겼어요. `maestro worktree create`는 이 확인을 건너뛰어, "매번 묻기" Lead가 만든 agy 에이전트가 accept-edits로 돌았어요. 모델 이름도 같이 확인해요: npm CLI가 `cmd.exe /c call <cli>.cmd`로 뜰 때 portable-pty는 공백·따옴표가 있을 때만 인자를 따옴표로 감싸서, 모델 이름의 `&`·`|`가 명령으로 실행될 수 있었어요.
- 2026-11-13 (리뷰 수정): 새 에이전트가 늘 채팅 런타임(ACP)으로 뜨던 것을 앱의 에이전트 보기를 따르게 했어요. 에이전트 보기가 터미널인데 만들고 열면 탭은 터미널인데 대화는 채팅이 쥐고 있어 "지금은 채팅이 대화를 쓰고 있어요" 띠만 보였어요(단계 12의 "시작은 에이전트 보기를 따름"이 이 경로만 빠져 있었어요).
- 2026-11-13 (단계 8): 할 일은 만들자마자 보내지 않고 입력창에 넣어 둬요. 만들자마자 보내면 ACP 부팅·폴더 신뢰 확인과 경쟁해 메시지를 잃을 수 있어서예요. 클릭 수는 같아요(Enter 한 번).
- 2026-11-13 (단계 8): 창을 모드별로 나누지 않고(같은 필드에 파일만 늘어요) 여는 곳이 모드를 정해요. 종류 세그먼트는 두지 않아요.
- 2026-11-13 (단계 8): 에이전트 모드 제목에도 `Plus` 아이콘을 붙였어요(계획은 에이전트·Lead만 아이콘). 세 모드의 제목 줄 모양을 맞추려는 것이에요.
- 2026-11-13 (단계 8): 원격에만 있는 브랜치 이름도 "이미 있는 브랜치"로 막아요. 같은 이름의 로컬 브랜치를 새로 만들면 원격 브랜치와 헷갈리기 때문이에요.
