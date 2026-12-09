---
title: 외부 워크트리 (Maestro 밖에서 만든 워크트리)
area: worktrees
status: done
files:
  - src-tauri/src/main.rs
  - src-tauri/src/worktree.rs
  - src/nodes/AttachAgent.tsx
  - src/nodes/AgentNode.tsx
  - src/discard.tsx
  - src/Sidebar.tsx
  - src/sidebarModel.ts
  - src/status.tsx
  - src/nodes/WorktreeCard.tsx
  - src/ProjectMap.tsx
  - src/types.ts
  - src/discardText.ts
  - src/agentMenu.tsx
  - src/menuModel.ts
related:
  - features/worktrees/create-worktree.md
  - features/worktrees/branch-selection.md
  - reference/storage-layout.md
  - reference/tauri-commands.md
  - features/worktrees/discard-worktree.md
  - features/ui/side-panels.md
  - features/worktrees/worktree-agents.md
updated: 2026-12-05
---

# 외부 워크트리 (Maestro 밖에서 만든 워크트리)

## 요약

git이나 다른 도구로 만든 워크트리도 `git worktree list`에 나오면 Maestro에 블록으로 보여요. 이런 워크트리는 `external: true`이고 `외부` 배지가 붙어요. 처음에는 에이전트가 없어서 `AttachAgent`로 에이전트를 붙여요. 설정은 `<project_dir>/agents/ext-<경로해시>.json`에 저장되고, 폐기해도 폴더와 브랜치는 그대로 남아요. 에이전트가 없는 동안은 사이드바에 나오지 않아요(설정 → 일반 → "에이전트 없는 워크트리"에서 "보이기"를 고르면 보여요, `showBareWorktrees`). 프로젝트 지도에는 그대로 보여요.

## 동작

- 저장소의 모든 연결된 워크트리가 목록에 나와요. 프로젝트 폴더 자체와 폴더가 지워진 항목(`prunable`)은 빠져요. 브랜치 없이 분리된 HEAD면 `(detached abc1234)`처럼 보여요.
- 카드와 프로젝트 캔버스에 `외부` 배지(`ext-badge`)가 붙어요. 툴팁은 "앱 밖에서 만든 워크트리 (폐기해도 폴더는 그대로)"예요.
- 에이전트가 없으면 블록에 "이 워크트리에는 아직 에이전트가 없어요" 안내와 에이전트·권한 선택, `에이전트 붙이기` 버튼이 나와요. 에이전트 카드에서는 권한 선택 없는 짧은 형태(`compact`)예요.
- 붙이면 그 폴더에서 바로 실행돼요.
- 에이전트를 붙인 뒤에는 Maestro가 만든 워크트리처럼 에이전트를 더 둘 수 있어요(워크트리 메뉴의 "에이전트 추가", 탭 줄 끝의 "+"). 붙인 에이전트가 그 워크트리의 첫 에이전트예요. 에이전트의 `--here` 에이전트도 돼요. 붙이기 전에는 "에이전트 추가"가 없어요("에이전트 연결…"이 먼저). → [워크트리의 에이전트](worktree-agents.md)
- 사이드바에서 에이전트가 없는 행은 상태 레인이 빈 원("에이전트 없음"), 둘째 줄이 "에이전트 연결 필요"(흐린 글자)예요. 레인을 눌러도 아무 일이 없어요. 행 메뉴는 열기 · 에이전트 연결…(고정 탭으로 열어 위 붙이기 화면을 보여요) · 터미널 열기 · 탐색기에서 열기 · …로 열기 · 폴더 경로 복사예요(폐기와 에이전트 추가는 없어요). → [사이드바](../ui/side-panels.md)
- 폐기(워크트리 메뉴의 "폐기…")하면 확인 창("에이전트 폐기 · <이름>", "폴더는 그대로 두고 에이전트만 떼어 내요", [폐기])으로 물은 뒤 에이전트 설정만 지워요. 그 폴더에 에이전트를 더 두었으면 글이 "폴더는 그대로 두고 에이전트 N개를 모두 떼어 내요."가 되고 이름 목록이 붙어요(모두 떼어져요). 더한 에이전트 하나만 떼려면 그 에이전트의 "에이전트 버리기…"예요. 첫 에이전트만 떼고 더한 에이전트를 남길 수는 없어요. 에이전트가 아직 없는 외부 워크트리의 상태 글리프는 빈 원("에이전트 없음")이에요.

## 구현

- 목록: `worktree::list(root)`가 `git worktree list --porcelain`을 `parse_worktree_list()`로 읽어 프로젝트 폴더를 뺀 `(path, branch)`를 돌려줘요. Maestro가 만든 것과 외부 것을 같이 돌려줘요.
- 구분: `worktree::is_managed(path, project_dir)`는 경로가 `<project_dir>/worktrees` 아래인지 봐요(대소문자·구분자 무시). `worktree_infos()`에서 `w.external = !is_managed(...)`.
- 메타 위치: `files(app, root, path)`가 관리 워크트리가 아니면 `<project_dir>/agents/ext-<path_id(path)>.json`을 써요. `path_id`는 소문자·`/` 경로의 FNV-1a 8자리 16진수예요. 폴더 이름이 Maestro 워크트리와 겹칠 수 있어서 경로로 키를 만들어요.
  - 그 폴더의 다른 에이전트(키 `<폴더>|<슬러그>`)는 `ext-<path_id>~<슬러그>.json`이에요. 목록은 이 이름으로 찾아요(`here_slugs("ext-…", …)`, 테스트 `here_agents_are_found_by_their_meta_files`).
- 에이전트 더하기: `add_agent`는 그 폴더의 첫 에이전트에 `adapter_id`가 없으면 "이 워크트리에는 아직 에이전트가 없어요"로 거절해요. 메뉴는 `menuIds`(menuModel.ts)가 에이전트 없는 워크트리에 `addAgent`를 넣지 않아요.
- 에이전트 붙이기: `AttachAgent.tsx` → `ipc.attachAgent({ projectRoot, worktreePath, adapterId, permissionMode, model })` → `attach_agent` (`main.rs`).
  - 메타가 이미 있으면 `"이미 에이전트가 있는 워크트리예요"` 오류예요.
  - 쓰기 전에 에이전트(카탈로그, 실행 가능)와 권한(`catalog::validate_permission`)을 확인해요(`check_new_agent`, 2026-11-13).
  - `AgentMeta { adapter_id, permission_mode, model }`을 `create_with_rollback` 안에서 쓰고 `ensure()`로 실행해요. 시작이 실패하면 메타를 지워서 다시 `AttachAgent` 상태로 돌아가요.
  - 모델은 설정의 `agentModels[agent]`예요. 성공하면 `refreshWorktrees(root)`.
  - 에이전트 목록은 `agentUsable`로 걸러요. 기본값은 설정의 `defaultAgent`, `defaultPermission`. 권한 목록은 고른 에이전트가 받는 모드만(`permissionsFor`)이고, 기본 권한을 그 에이전트가 받지 않으면 `permissionFor`로 바꿔 보내요(백엔드 `attach_agent`가 받지 않는 권한을 거절해서예요).
- 표시: `AgentNode`와 `WorktreeCard`는 `wt.adapterId`가 없으면 `AttachAgent`를 보여 줘요. 사이드바는 `rowMeta`(`src/sidebarModel.ts`)가 `adapterId` 없음을 `line2: "noAgent"`로 가장 먼저 판정해요(승인·질문보다 앞).
- 폐기: 프론트(`discardWorktree`, `src/discard.tsx`. 글은 `src/discardText.ts`의 `externalText(name, others)`)는 외부 워크트리면 `check_discard` 없이 `ask()` 후 `discardWorktree(..., "clean")`을 불러요. `discard_worktree`는 `owns_folder`(프로젝트 폴더 에이전트가 아니고 `is_managed`)가 거짓이면 에이전트를 끄고 `forget_agent`로 메타와 그 옆 파일(`.json.bak`, `.settings.json`, `.brief.md`, `.brief/`, `.notes.json`, `.stop.json`)만 지워요. `git worktree remove`나 브랜치 삭제를 하지 않아요. 그 폴더의 다른 에이전트(`goes_with`)도 같이 끄고 메타를 지워요. `check_discard`도 이런 워크트리에는 빈 결과를 돌려줘요.

## 제약과 알려진 문제

- `attach_agent`는 이름·설명을 받지 않아요. 이름은 브랜치로 보여요.
- 에이전트를 떼도 워크트리는 목록에 남고 다시 `AttachAgent` 상태로 돌아가요.

## 결정 기록

- 2026-12-04 (워크트리 그릇): 외부 워크트리도 에이전트를 여럿 둬요. 규칙은 Maestro가 만든 워크트리와 같고(첫 에이전트가 있어야 더할 수 있음, 폐기는 폴더의 에이전트 전부), 다른 것은 폐기가 폴더와 브랜치를 남긴다는 것 하나예요. 그래서 확인 글이 "지워요"가 아니라 "에이전트 N개를 모두 떼어 내요"이고, 제목은 다른 에이전트가 있어도 "에이전트 폐기"예요(워크트리는 남으니 "워크트리 폐기"가 아니에요).
- 2026-11-24: 폐기 때 지우는 옆 파일에 `.stop.json`(상위의 `maestro stop` 멈춤 메모)을 더했어요. 남겨 두면 같은 폴더에 다시 붙인 에이전트가 이전 상위의 멈춤 메모를 다음 지시와 함께 받아요. → [maestro CLI](../orchestration/maestro-cli.md)
- 외부 워크트리는 Maestro가 만든 것이 아니라서 폴더와 브랜치를 절대 건드리지 않아요(`discard_worktree` 주석).
- 2026-11-13 (UI 구조 재구성 단계 4): 사이드바의 에이전트 없는 행은 둘째 줄로 "에이전트 연결 필요"를 알리고, 메뉴는 할 수 있는 것(열기, 연결, 경로 복사)만 남겼어요. 붙일 에이전트가 없는 행에 폐기·읽음 표시는 뜻이 없어요.
- 메타 파일 이름을 폴더 이름이 아니라 경로 해시로 정했어요. 외부 워크트리 폴더 이름이 Maestro 워크트리와 겹칠 수 있어서예요(`files()` 주석).
