---
title: Tauri 명령 목록
area: reference
status: done
files: [src-tauri/src/main.rs, src/ipc.ts, src-tauri/src/daemon_info.rs, src-tauri/src/worktree.rs, src-tauri/src/agent.rs, src-tauri/src/tui_wait.rs, src-tauri/src/approval.rs, src-tauri/src/catalog.rs, src-tauri/src/cli.rs, src-tauri/src/commands.rs, src-tauri/src/library.rs, src-tauri/src/antigravity.rs, src-tauri/src/runtime.rs, src-tauri/src/pr.rs, src-tauri/src/github.rs, src-tauri/src/project.rs, src-tauri/src/prep.rs, src-tauri/src/newproject.rs, src-tauri/src/openin.rs]
related: [architecture/overview.md, reference/events.md, reference/storage-layout.md, architecture/runtime-events.md]
updated: 2026-12-12
---

# Tauri 명령 목록

## 요약

`src-tauri/src/main.rs`의 `generate_handler!`에 등록된 `#[tauri::command]` 전체 목록이에요(PR 모드 R6에서 10개를 더했어요). 프런트엔드는 모두 `src/ipc.ts`의 `ipc.*` 래퍼를 거쳐서 `invoke`로 불러요. 인자 이름은 Tauri v2 규칙대로 Rust의 snake_case가 JS에서 camelCase로 바뀌어요(`project_root` → `projectRoot`). 아래 표의 인자는 JS 쪽 이름이에요.

실패는 모두 `Result<_, String>`의 `Err(문자열)`로 돌아오고, JS에서는 `invoke`가 그 문자열로 reject돼요. 아래 "반환"은 성공 값만 적었어요.

## 저장소·워크트리

| Rust 명령 | `ipc.*` | 인자 | 반환 | 용도 |
|---|---|---|---|---|
| `list_repos` | `listRepos` | 없음 | `RepoInfo[]` (`{ root, name, defaultBranch, group }`) | `~/.maestro/repos.json`에 등록된 저장소 목록. `group`은 그 저장소를 품은 가장 깊은 그룹 폴더(없으면 `null`) |
| `add_repo` | `addRepo` | `path` | `RepoInfo` | `git rev-parse --show-toplevel`로 저장소 루트를 찾아 `repos.json`에 추가(이미 있으면 그대로). 손상된 `repos.json`은 옆(`.corrupt-<ms>`)에 옮기고 새로 만들어요. 더 새 Maestro의 파일이면 에러 |
| `repo_state` | `repoState` | `path` | `"ready" \| "empty" \| "none"` | 고른 폴더가 그대로 프로젝트가 될 수 있는지: 커밋 있음 / 저장소지만 커밋 없음 / 저장소 아님 |
| `init_repo` | `initRepo` | `path` | `()` | 저장소가 아니면 `git init -b main`, 커밋이 없으면 있는 파일로 첫 커밋(`Initial commit`, git 사용자 정보가 없으면 Maestro 이름으로). 사이드바가 물어본 뒤에만 불러요 |
| `clone_repo` | `cloneRepo` | `url`, `parent`, `name` | `string` (새 폴더) | 프로젝트 추가 → 저장소 클론. `url`은 `https://`·`http://`·`ssh://`·`사용자@호스트:경로`만(로컬 경로·`file://`·다른 전송·`-`로 시작 거절), `name`은 폴더 하나(빈 값이면 URL에서), `<parent>/<name>`이 없어야 해요. `parent`는 전체 경로여야 하고("위치는 전체 경로로 써 주세요"), 그 자리에 폴더가 아닌 것이 있으면 거절("위치가 폴더가 아니에요"), 없으면 통째로 만들어요(`create_dir_all`, 뒤에서 실패해도 남아요). 폴더를 먼저 만들고 `git clone -- <url> <dest>`를 묻지 않게(`exec::run`, `network`) 10분 한도로 돌려요. 실패하면 "클론하지 못했어요" + git이 한 말 네 줄까지(첫 `error:` 두 줄 + 마지막 줄들, checkout 실패 뒤 git의 안내는 빼고, `Filename too long`이면 `core.longpaths` 한 줄)를 돌려주고 폴더를 지워요. 못 지웠으면 "폴더를 지우지 못했어요: <경로>"가 붙어요. 클론한 뒤 그 경로의 프로젝트 신뢰를 지워요(`project::untrust`: 저장소 루트(`toplevel`)의 데이터 폴더 `project.json` `trusted`, 나머지 설정은 그대로). 같은 경로에 예전에 있던 저장소의 답을 물려받지 않게요. 못 지우면 로그만 남겨요. 프로젝트로 더하지는 않아요(사이드바가 `add_repo`). `spawn_blocking` → [프로젝트 추가 메뉴](../features/ui/add-project.md) |
| `create_project` | `createProject` | `parent`, `name` | `string` (새 폴더) | 프로젝트 추가 → 새 프로젝트. 이름 검사 다음, 아무 폴더도 만들기 전에 git이 있는지(`git --version`) 봐요. 없으면 "git을 찾지 못했어요. Git을 설치해 주세요". 그다음 `clone_repo`와 같은 위치 검사(없는 위치는 만들어요) 뒤 폴더를 만들고 `git init -b main`(다른 저장소 안이어도) + 빈 첫 커밋(`worktree::init_new_repo`). 실패하면 폴더를 지우고, 못 지웠으면 그 한 줄을 붙여요. 만든 뒤 그 프로젝트를 신뢰한 것으로 남겨요(`project::trust_new`: 저장소 루트(`toplevel`) → 프로젝트 데이터 폴더의 `project.json` `trusted`). 그래서 그 에이전트들은 채팅 런타임에서 신뢰를 묻지 않아요. 못 남기면 로그만 남기고 만들기는 성공이에요. `spawn_blocking` |
| `remove_repo` | `removeRepo` | `root` | 없음 | `repos.json`에서 빼요. 디스크의 워크트리는 건드리지 않아요. 그 프로젝트의 신뢰 표시는 지워요(`project::untrust`, `project.json`의 나머지는 그대로). 나중에 다시 더하면 신뢰를 다시 물어요. 못 지우면 로그만 남겨요 |
| `list_groups` | `listGroups` | 없음 | `{ root, name }[]` | `~/.maestro/groups.json`의 그룹(저장소들을 품은 폴더) → [사이드바](../features/ui/side-panels.md) "그룹" |
| `scan_folder` | `scanFolder` | `path` | `{ root, name, state }[]` | 폴더 바로 안의 Git 저장소(`.git`이 폴더, 숨김 제외). `state`는 `"ready"` 또는 커밋이 없으면 `"empty"`. `spawn_blocking` |
| `add_group` | `addGroup` | `path`, `picks` (저장소 루트들) | `{ group, repos }` | 폴더를 그룹으로 한 번 더하고, 바로 안의 커밋 있는 저장소 중 `picks`에 든 것을 `repos.json`에 더해요(있던 것은 그대로). 처음인데 폴더에 커밋 있는 저장소가 하나도 없으면 오류. `repos`는 그 그룹의 모든 프로젝트 |
| `remove_group` | `removeGroup` | `root` | 없음 | 그룹만 빼요. 프로젝트는 목록에 남아요 |
| `list_worktrees` | `listWorktrees` | `projectRoot` | `WorktreeInfo[]` | 프로젝트 폴더 에이전트(있으면 맨 앞) + 저장소의 모든 연결 워크트리(외부 포함), 그 뒤에 폴더마다 그 폴더의 다른 에이전트(키 `<폴더>\|<슬러그>`: 같은 폴더 에이전트와 사용자가 더한 에이전트)를 슬러그 순으로. 뒤의 것은 `agents/`의 메타 파일 이름으로 찾아요(`here_agents`) → [워크트리의 에이전트](../features/worktrees/worktree-agents.md) |
| `list_branches` | `listBranches` | `projectRoot` | `Branch[]` (`{ name, remote, inUse }`) | 로컬 브랜치, 그다음 원격에만 있는 브랜치(짧은 이름) |
| `create_agent` | `createAgent` | `req: { projectRoot, adapterId, permissionMode, branchName, baseBranch, existingBranch, name, description, model, suggest?, infoLevel? }` | `WorktreeInfo` | 새 워크트리 + 에이전트 meta를 만들고 바로 실행(`create_worktree`, `maestro worktree create`와 같은 함수). `suggest`는 auto(`"auto"` = 켜짐, `""`나 없으면 꺼짐, 그 밖은 "auto는 켜기(auto)나 끄기만 돼요: …": `agent::suggest_level`) → [auto](../features/agents/auto-toggle.md). `infoLevel`은 정보량(`""`나 없으면 고른 적 없음, 목록 밖은 "없는 정보량이에요: …": `agent::info_level`) → [정보량](../features/agents/info-level.md). 워크트리를 만들기 전에 에이전트(카탈로그에 있고 실행할 수 있음), 권한(`catalog::validate_permission`), 모델 이름(`agent::check_model`: 영문자·숫자와 `. _ : [ ] / @ -`, `-`로 시작 안 함)을 확인해요. 런타임은 앱의 에이전트 보기를 따라요(`start_want`). 워크트리를 만든 뒤 시작 전에 프로젝트의 워크트리 준비를 해요: git이 추적하지 않고 새 워크트리에서 무시되는 로컬 파일 복사(`prep::copy_local`), 준비 명령이 있으면 시작 뒤 백그라운드 실행(`prep::start_setup`, 끝나면 그 에이전트에게 `[maestro]` 메모). 둘 다 실패해도 만들기는 성공 → [워크트리 준비](../features/worktrees/worktree-setup.md). 시작 실패 시 워크트리와 meta를 지워요 |
| `create_maestro` | `createMaestro` | `req: { projectRoot, adapterId, permissionMode, model, baseBranch, suggest?, infoLevel? }` | `WorktreeInfo` | 프로젝트 폴더 자체에서 도는 프로젝트 폴더 에이전트(role `maestro`)를 만들고 실행. meta를 쓰기 전에 확인: 이미 있거나 meta를 읽지 못하면(손상, 더 새 형식) 에러, 에이전트·권한·모델(`create_agent`와 같음), 커밋이 있는 Git 저장소, `baseBranch`가 비어 있지 않으면 로컬 브랜치. 시작이 실패하면 meta를 지워 다시 만들 수 있어요(`create_with_rollback`) |
| `attach_agent` | `attachAgent` | `req: { projectRoot, worktreePath, adapterId, permissionMode, model, suggest?, infoLevel? }` | 없음 | 에이전트가 없는 워크트리(Maestro 밖에서 만든 것)에 에이전트를 붙이고 실행. 이미 있거나 meta를 읽지 못하면 에러. 에이전트·권한·모델을 먼저 확인하고, 시작이 실패하면 meta를 지워요 |
| `add_agent` | `addAgent` | `req: { projectRoot, folder, adapterId, permissionMode, model, name?, description?, suggest?, infoLevel? }` | `WorktreeInfo` | 에이전트가 있는 워크트리(`folder`)에 에이전트를 하나 더해요(키 `<폴더>\|<슬러그>`, meta에 `peer: true`). 누구의 에이전트도 아니고 닫히지 않아요. `name`이 비면 에이전트 종류 이름("Codex"), 그 폴더에 있으면 "Codex 2"…. 에러: Antigravity("Antigravity는 폴더마다 대화가 하나라 이 워크트리에 더할 수 없어요"), 이 프로젝트에 없는 폴더, 에이전트가 없는 워크트리, 이미 있는 이름, 60자를 넘는 이름. 끝나면 `maestro://worktrees`를 보내요 → [워크트리의 에이전트](../features/worktrees/worktree-agents.md) |
| `update_agent` | `updateAgent` | `req: { projectRoot, worktreePath, name?, description?, permissionMode?, model?, effort?, suggest?, infoLevel?, baseBranch? }` | `{ info: WorktreeInfo, applied: "saved" \| "restart" }` | 만든 뒤 고치기(에이전트 설정 창). 빠진 필드는 그대로, `""`는 지움(이름 → 브랜치, 모델 → CLI 기본, 기준 브랜치 → 저장소 기본). 시작 잠금 안에서, meta 파일 잠금(`Files::update_meta`) 하나로 읽고 → `AgentMeta::patched`(앞뒤 공백 정리, 이름 60자까지, 프로젝트 폴더 에이전트 이름 변경 거부, `baseBranch`는 프로젝트 폴더 에이전트만, 모델은 `check_model`, auto는 `suggest_level`: `""`·`"off"`는 꺼짐으로 지움, 정보량은 `info_level`. 정보량을 고른 적 없이 auto가 바뀌면 그 전에 나오던 정보량을 저장해요) → 바뀐 권한은 `validate_permission`, 바뀐 기준 브랜치는 로컬 브랜치인지 확인 → meta 저장. 그 사이 다른 쓰기(턴의 대화 id 등)가 끼지 않아요. `applied`: 켜져 있고 시작할 때 쓰는 값(권한, 모델, 추론 수준, 브리프에 들어가는 auto·정보량과 프로젝트 폴더 에이전트의 기준 브랜치)이 바뀌었으면 `restart`, 아니면 `saved`(`agent::applied`). 바뀐 것이 권한·모델·추론 수준뿐이고 채팅 런타임으로 돌면 저장 뒤 그 세션에 바로 넣고(`agent::live_change` → `Agent::apply_live`) 성공하면 `saved` |
| `restart_agent` | `restartAgent` | `projectRoot`, `worktreePath` | 없음 | 쉬는 에이전트를 같은 대화·같은 보기로 다시 띄워 바뀐 권한·모델·브리프(정보량, auto, 프로젝트 폴더 에이전트의 기준 브랜치)를 적용(`Agent::restart`). 꺼져 있으면 "꺼져 있어요. 다음 시작부터 적용돼요", 작업 중이면 "작업이 끝나면 다시 시작할 수 있어요", 승인 카드·터미널 질문 대기, 채팅↔터미널 전환 중, 백그라운드 셸이 돌면 이유와 함께 거절(`can_restart`) → [에이전트 실행 방식](../architecture/agent-runtime.md) |
| `check_discard` | `checkDiscard` | `projectRoot`, `worktreePath`, `branch` | `DiscardCheck` (`{ base, changes, commits, keepBranch, mergedByPr, backup }`) | 폐기하면 잃는 작업: 커밋하지 않은 파일(미추적 포함)과 기준 브랜치에 없는 커밋(`git cherry`·squash로 같은 내용이면 병합으로 봐요. PR 모드에서 앱이 본 PR 병합의 머리까지는 방식과 상관없이 병합으로 봐요). `mergedByPr`: `{ number, method }`(합쳐진 PR) 또는 `{ number, open: true }`(열린 PR) 또는 `null`. `backup`: 잃을 게 없어도 폐기가 브랜치 백업 ref를 남김(PR 병합 머리가 있을 때만 봐요). PR이 병합을 기다리면(병합 클릭 중, 머지 큐·자동 병합) `pr::PR_MERGE_PENDING`으로 거절. 에이전트는 끄지 않아요. 프로젝트 폴더 에이전트·외부 워크트리는 빈 결과 |
| `discard_worktree` | `discardWorktree` | `projectRoot`, `worktreePath`, `branch`, `choice` (`"clean"` / `"keep"` / `"discard"`) | `string \| null` (남긴 브랜치나 백업 ref) | 에이전트 종료(아직 도는 준비 명령도 멈추고 메모는 보내지 않음, `prep::forget`) → `worktree::discard`: `clean`은 잃는 게 있으면 거절, 아니면 `git worktree remove`(force 없음) + `git branch -d`. `keep`은 커밋하지 않은 파일을 브랜치에 커밋하고 폴더만 지움. `discard`는 `refs/maestro/trash/<브랜치>` 백업 후 폴더와 브랜치 삭제(`keepBranch`면 브랜치 유지). 그다음 다른 에이전트의 `workers`에서 빼고 meta와 옆 파일 삭제. 프로젝트 폴더 에이전트·외부 워크트리는 meta만 지워요. 함께 가는 에이전트(`goes_with`): `worktreePath`가 폴더의 첫 에이전트면 그 폴더의 다른 에이전트(`<폴더>\|<슬러그>`: 같은 폴더 에이전트와 사용자가 더한 에이전트) 전부, `<폴더>\|<슬러그>` 키면 그 에이전트가 `--here`로 만든 에이전트(와 그 아래)예요. 먼저 끄고, 폴더를 지운 뒤에 meta를 지워요(폴더를 지우지 못하면 남아요). `<폴더>\|<슬러그>` 키는 그 에이전트만 지우고 폴더와 브랜치는 건드리지 않아요. 하나라도 함께 갔으면 `maestro://worktrees`를 보내요. PR 작업(커밋·푸시·만들기) 중이거나 만들기 결과가 애매해 PR을 아직 찾지 못했으면 거절하고(프로젝트 폴더 에이전트는 그 프로젝트의 어느 요청이든, 그리고 PR 병합 클릭 중에도), 에이전트의 PR이 병합을 기다리면(병합 클릭 중, 머지 큐·자동 병합) `PR_MERGE_PENDING`으로 거절해요. 폐기한 에이전트의 PR 기록은 지워요(`maestro://pr-done`). 프로젝트 폴더 에이전트를 폐기하면 그 프로젝트 폴더 에이전트의 PR 기록은 `maestroPath`를 비워 다시 보내요(`maestro://pr`) → [워크트리 폐기](../features/worktrees/discard-worktree.md) |
| `link_worktrees` | `linkWorktrees` | `projectRoot`, `parent`, `child` | 없음 | `child`를 `parent`의 에이전트로. 트리라서 이전 부모에서 빠지고, 고리가 생기거나 프로젝트 폴더 에이전트를 자식으로 두면 거절. 사용자가 워크트리에 더한 에이전트(`peer`)를 자식으로 두는 것("워크트리에 더한 에이전트는 워커가 될 수 없어요")과 두 워크트리(폴더)가 서로를 이끌게 되는 연결도 거절 |
| `unlink_worktrees` | `unlinkWorktrees` | `projectRoot`, `parent`, `child` | 없음 | `parent` meta의 `workers`에서 `child`를 빼요. `child`가 같은 폴더 에이전트(`<폴더>\|<슬러그>`)면 거절("같은 폴더 에이전트는 연결을 끊을 수 없어요") |

`WorktreeInfo` 필드(camelCase): `path`, `branch`, `adapterId?`, `permissionMode?`, `name?`, `description?`, `model?`(시작할 때 넘기는 `--model`, 없으면 CLI 기본), `effort?`(추론 수준, 없으면 CLI 기본), `suggest?`(auto: `"auto"` = 켜짐, `null` = 꺼짐. 예전 `"off"` / `"eager"`도 `null`로 와요), `infoLevel`(쓰는 정보량 `"text"` / `"visual"` / `"both"` / `"max"`, 늘 있음. 고른 적 없으면 예전 캔버스 추천에서 나온 값: `agent::info_of`), `state` (`{ kind }`), `isMaestro`, `workers`, `refs`, `external`, `personas`(제목), `baseBranch?`, `docs`(제목), `runtime`(`"acp"` / `"pty"`, 에이전트가 꺼져 있으면 `null`), `runtimeNote`(`FallbackReason` = `{ kind, …필드, message }` 또는 `null`), `folder`(일하는 폴더: 첫 에이전트는 `path`와 같고, 나머지는 `<폴더>\|<슬러그>`의 폴더), `here`(폴더의 첫 에이전트가 아님: 같은 폴더 에이전트나 사용자가 더한 에이전트), `closed`(보고하고 닫힌 같은 폴더 에이전트), `peer`(사용자가 더한 에이전트). 화면은 스토어의 `Worktree.runtime`/`runtimeNote`로 받아 헤더 이름표 툴팁에 써요.

## 에이전트 실행

| Rust 명령 | `ipc.*` | 인자 | 반환 | 용도 |
|---|---|---|---|---|
| `send_message` | `send` | `projectRoot`, `worktreePath`, `text`, `filesAttached` (기본 `[]`), `steer?` (기본 `false`) | 없음 | 채팅 입력을 에이전트 터미널에 붙여 넣어요. `steer`(Ctrl+Enter)는 채팅 런타임이 턴을 돌리는 중이고 대기열이 비었으면 그 턴에 끼워 넣어요(`_session/steering`), 아니면 보통 보내기. 필요하면 먼저 시작/이어서 실행(`ensure`). 신뢰 확인을 기다리면 "프로젝트 신뢰 확인이 먼저 필요해요", 시작에 실패하면(로그인 필요 등) 그 이유로 에러 |
| `ensure_agent` | `ensureAgent` | `projectRoot`, `worktreePath` | 없음 | CLI 뷰가 붙을 터미널이 있게 에이전트를 시작/재개 |
| `agent_ready` | `agentReady` | `projectRoot`, `worktreePath` | `{ trustPrompt: boolean, failure: { kind: "loginRequired" \| "exited" \| "timeout", message } \| null, runtime: "acp" \| "pty", runtimeNote: FallbackReason \| null }` | TUI가 뜰 때까지 기다려요(최대 45초). 신뢰 확인을 기다리면(채팅 런타임은 Maestro의 질문, 터미널은 Claude의 창) `trustPrompt: true`. 못 뜨면 `failure`에 이유. 실행 파일이 없으면 명령 자체가 에러예요 → [에이전트 실행 방식](../architecture/agent-runtime.md) |
| `accept_trust` | `acceptTrust` | `worktreePath` | 없음 | 실행 중인 에이전트의 신뢰 확인에 "예"(`Agent::accept_trust`). 살아 있지 않으면 "에이전트가 실행 중이 아니에요". 채팅 런타임은 Maestro의 질문을 풀고, 터미널은 Claude의 창에서 "Yes"를 고르는 키를 눌러요(창을 읽지 못하면 아무것도 누르지 않고 "신뢰 창의 선택지를 알아보지 못했어요. 터미널 보기에서 직접 답해 주세요"로 에러, 창에서 기다리는 중이 아니거나 이미 터미널에서 답했으면 누르지 않고 성공). "예"는 프로젝트의 것으로 남아요(`project.json` `trusted`). 그 뒤 이 에이전트의 보관 메모를 보내고, 같은 프로젝트에서 채팅 런타임으로 신뢰를 기다리던 살아 있는 다른 에이전트도 풀고 그 보관 메모를 보내요. 다른 에이전트의 터미널 창에는 답하지 않아요. `async`, 일은 `spawn_blocking`(키 사이 150ms, 파일 쓰기) → [채팅 런타임](../features/agents/chat-runtime.md) |
| `stop_agent` | `stop` | `worktreePath` | 없음 | 현재 턴만 중단(TUI에 Esc). 에이전트 프로세스는 계속 돌아요 |
| `get_transcript` | `transcript` | `projectRoot`, `worktreePath` | `{ epoch, seq, events: RuntimeEvent[] }` | 대화를 공통 이벤트로(`runtime::snapshot`): 실행 중인 런타임이 자기 기록을 가지면(ACP, R4) 그것, 아니면 에이전트 CLI의 대화 기록 파일을 처음부터 읽어 변환. 두 번의 epoch 읽기 사이에 읽고, 다르면 한 번 더 읽어요. 에이전트가 실행 중이 아니어도 돼요 |
| `list_slash_commands` | `slashCommands` | `worktreePath`, `adapterId` | `{ name, description, source, note? }[]` | 그 에이전트의 `/` 메뉴: 카탈로그의 기본 명령, 그다음 그 에이전트가 읽는 사용자 명령·스킬(Claude: `.claude/commands`, `.claude/skills`; 워크트리와 홈). Antigravity는 빈 목록. ACP로 도는 중이면 어댑터가 안 받는 것에 "채팅에서는 안 돼요 · 터미널에서" 메모, 어댑터만 아는 것은 끝에 `source: "에이전트"`로 (`commands::with_runtime`) |
| `switch_runtime` | `switchRuntime` | `projectRoot`, `worktreePath`, `view` (`"chat"` / `"cli"`), `when` (`"ifIdle"` / `"afterTurn"` / `"interrupt"`) | `SwitchResult { status: "done" \| "busy" \| "stuck" \| "superseded", runtime, note, busy: "turn" \| "approval" \| "shell" \| null }` | 채팅↔CLI 전환(`Agent::switch`). 실행 중이 아니면(기다리는 동안 꺼진 경우도) 그 보기의 런타임으로 시작해요. `afterTurn`은 턴이 끝날 때까지(최대 30분) 응답을 미뤄요 → [채팅 런타임](../features/agents/chat-runtime.md) |
| `start_view` | `startView` | `projectRoot`, `worktreePath`, `view` (`"chat"` / `"cli"`) | `SwitchResult`(늘 `done`, 지금 도는 런타임) | 보기가 뜰 때(채팅의 `useAgentBoot`, CLI의 XTerm `start`): 꺼져 있으면 그 보기의 런타임으로 시작하고, 돌고 있으면 그대로 둬요(마운트로 대화를 가져가지 않아요). 보기를 meta에 기억하지 않아요 |
| `set_view_default` | `setViewDefault` | `view` (`"chat"` / `"cli"`) | 없음 | 앱의 에이전트 보기(설정 `agentView`)를 알려요. 메인 창이 시작할 때와 값이 바뀔 때 불러요. `AppState.view_default`(메모리, 기본 채팅)에 두고, 보기를 묻지 않은 시작(`ensure`: 보내기, 위임, 자리 비움 뒤 재개 등)이 `start_want`로 이 값을 따라요(채팅 = 자동, 터미널 = 터미널). 모르는 값은 "알 수 없는 보기" 에러 → [채팅 런타임](../features/agents/chat-runtime.md) |
| `fork_session` | `forkSession` | `projectRoot`, `worktreePath`, `view` | `SwitchResult` | `stuck` 뒤 사용자가 동의했을 때만: 대화를 `session/fork`로 복사해 그 보기로 열어요. 복사하는 사이 옛 프로세스가 끝나 에이전트가 꺼졌으면 사본 위에 그 보기의 런타임으로 한 번만 시작해요 |

## 터미널(PTY)

| Rust 명령 | `ipc.*` | 인자 | 반환 | 용도 |
|---|---|---|---|---|
| `pty_snapshot` | `ptySnapshot` | `worktreePath` | `{ dataB64, seq, epoch, terminal }` | 스크롤백(최대 1MB)을 base64로, 그 PTY의 epoch와 함께. 에이전트가 없으면 빈 값과 지금 epoch(`stream::pty_epoch`), `terminal: true`. ACP 런타임이 대화를 쥐고 있으면 `terminal: false` |
| `pty_write` | `ptyWrite` | `worktreePath`, `data` | 없음 | 키 입력을 PTY에 써요. 에이전트가 없으면 아무것도 안 해요. ACP 런타임이 대화를 쥐고 있으면 에러예요(XTerm은 무시하고 "CLI로 전환" 띠를 보여요) |
| `pty_resize` | `ptyResize` | `worktreePath`, `cols`, `rows` | 없음 | PTY 크기 변경 |
| `queued_prompts` | `queuedPrompts` | `worktreePath` | `QueuedPrompt[]` (`{ n, text, files, steer }`, `steer`: 끼워 넣기를 할 수 있음) | 채팅 런타임 대기열의 내 글(에이전트 메모 빼고). 돌고 있지 않거나 터미널 방식이면 빈 목록 → [채팅 뷰](../features/agents/chat-view.md) |
| `unqueue_prompt` | `unqueuePrompt` | `worktreePath`, `n` | `QueuedPrompt \| null` | 대기열에서 꺼내요(카드의 수정·삭제). 이미 갔으면 `null` |
| `steer_prompt` | `steerPrompt` | `worktreePath`, `n` | 없음 | 대기열의 글을 돌고 있는 턴에 끼워 넣어요(`_session/steering`). 어댑터가 못 하면 "이 에이전트는 끼워 넣기를 못 해요 …", 이미 갔으면 "이미 보냈어요" |
| `save_paste_image` | `savePasteImage` | `dataB64`, `ext` | `string` (전체 경로) | 터미널에 붙여 넣거나 끌어놓은 이미지를 `%TEMP%/maestro-paste/paste-<ms>.<ext>`로 저장(`termio::save_image`). `ext`는 png·jpg·jpeg·gif·webp만, 30MB까지. 하루 지난 이미지는 이때 지워요 → [CLI 뷰](../features/agents/cli-view.md) |
| `open_link` | `openLink` | `url` | 없음 | 터미널에서 Ctrl+클릭한 링크를 기본 브라우저로 열어요(`termio::open_link`, Windows는 `ShellExecuteW`). http/https만, 제어 문자나 `"`가 든 주소는 "웹 주소만 열 수 있어요" |
| `pr_glance` | `prGlance` | `url` | `{ number, url, title, state, isDraft, additions, deletions, checks }` | 채팅의 PR 카드: 에이전트가 연 PR을 그 주소로 사용자의 gh(`gh pr view`)에서 읽어요. PR 주소가 아니면 "PR 주소가 아니에요" |
| `editors` | `editors` | 없음 | `{ id, label }[]` | PATH에 실행 명령이 있는 편집기(VS Code `code`, Cursor `cursor`, Windsurf `windsurf`, Zed `zed`) → [메뉴, 확인 창, 토스트](../features/ui/menus-and-dialogs.md) "밖에서 열기" |
| `open_in` | `openIn` | `path`, `app` | 없음 | 폴더를 OS 파일 관리자(`app: "files"`)나 `editors`의 편집기로 열어요(`openin::open_in`). 폴더가 없으면 "폴더가 없어요", 모르는 `app`이면 "모르는 편집기예요" |
| `quit_app` | `quitApp` | `quit` | 없음 | `app://quit-ask`의 답. `true`면 메인 창을 닫아 앱을 꺼요(이번엔 묻지 않아요), `false`면 그대로 → [창 프레임](../features/ui/window-frame.md) "끄기 전 확인" |

`worktreePath` 자리에 `setup:<id>` 키를 넣으면 설정 창의 설치 터미널에도 똑같이 동작해요.

## 승인

| Rust 명령 | `ipc.*` | 인자 | 반환 | 용도 |
|---|---|---|---|---|
| `list_approvals` | `listApprovals` | 없음 | `Approval[]` | 지금 대기 중인 권한 요청(이벤트를 놓친 블록용) |
| `list_tui_waits` | `listTuiWaits` | 없음 | `TuiWait[]` | 터미널이 자기 선택지로 답을 기다리는 에이전트들(`agent://tui-wait`를 놓친 창용) |
| `list_trust_waits` | `listTrustWaits` | 없음 | `string[]` (워크트리 경로) | 지금 신뢰 확인을 기다리는 살아 있는 에이전트들(`alive` + `Agent::waits_trust`: 채팅 런타임은 Maestro의 질문, 터미널은 Claude의 창이 아직 사라지지 않음). `agent://trust-wait`를 놓친 창용 → [확인할 일](../features/ui/attention.md) |
| `answer_approval` | `answerApproval` | `id`, `choice` (`"allow"` / `"always"` / `"deny"` / `"cli"`) | 없음 | 권한 요청에 답해요. `cli`는 터미널 프롬프트로 되돌려요 |
| `list_merges` | `listMerges` | 없음 | `MergeRequest[]` | 대기 중인 병합 요청(이벤트를 놓친 블록, 앱 재시작 뒤). → [병합 요청](../features/orchestration/merge-request.md) |
| `answer_merge` | `answerMerge` | `id`, `approve`, `reason` (거부 사유, 선택), `pr` (PR 모드: `PrOptions { commitMessage, title, body, draft, updateBody, recreate, checkOnly }`, 선택. `checkOnly`("다시 확인")은 찾기만 해요: 커밋·푸시·만들기 없음) | `MergeResult { outcome: "merged" \| "rejected" \| "stale" \| "conflict" \| "failed" \| "pr" \| "recovered" \| "pr-updated" \| "found", commit, message, pr? }`(`found`: "다시 확인"이나 재시작이 PR을 찾았지만 이 요청의 커밋이 아직 원격 브랜치에 없거나 커밋할 변경이 남아서 PR만 기록하고 요청은 남음. 그 안내는 오류가 아니라 요청의 `pr.notice`) | 로컬 모드 요청: 앱이 프로젝트 폴더에서 `git merge --no-ff <기록한 tip>`. PR 모드 요청: (확인 시 커밋) → 기록한 커밋 푸시 → 만들기 직전 확인 → `gh pr create`(또는 열린 PR 재사용·복구), `pr`은 그 PR 기록. 오류(문자열)는 지금 할 수 없다는 뜻이고(다른 브랜치, 커밋하지 않은 변경, 원격이 다름, gh 로그인 없음, GitHub의 거절(초안 미지원 …), 원격의 푸시 거부, 결과 확인 못 함, 이미 처리됨 …) 카드가 남아요. PR 모드의 오류는 요청의 `pr.error`에도 저장돼서 카드가 다시 그려져도 보여요. `spawn_blocking` → [PR 모드](../features/orchestration/pr-mode.md) |
| `merge_file` | `mergeFile` | `id`, `path` (그 요청의 파일 중 하나) | `MergeFileDiff { original, modified, binary, tooLarge }` | 병합 요청의 한 파일을 기록한 merge-base와 tip에서 읽어요. 한쪽이 2MB를 넘거나 바이너리면 내용 없이 표시만 |

## PR 모드 (R6)

| Rust 명령 | `ipc.*` | 인자 | 반환 | 용도 |
|---|---|---|---|---|
| `project_merge_mode` | `projectMergeMode` | `root` | `"local" \| "pr"` | 프로젝트의 병합 방식(`<project_dir>/project.json`, 없으면 `local`) |
| `project_prep` | `projectPrep` | `root` | `ProjectPrep { copyFiles, setupCommand }` | 프로젝트의 워크트리 준비(`<project_dir>/project.json`, 없으면 `[".env*"]`, `""`) → [워크트리 준비](../features/worktrees/worktree-setup.md) |
| `set_project_prep` | `setProjectPrep` | `root`, `copyFiles` (선택), `setupCommand` (선택) | `ProjectPrep` (저장한 값) | 워크트리 준비 변경. 빠진 값은 그대로. 패턴은 다듬어 저장(공백·빈 것·겹침 제거, `\` → `/`)하고, 빈 패턴이 아닌데 절대 경로·`:`·`..`·`.git` 안이거나 파일을 가리키지 않으면(`.`) 이유 문자열로 실패(아무것도 쓰지 않음). 명령은 앞뒤 공백을 빼고, 여러 줄이면 실패. 더 새 Maestro의 파일이면 실패 |
| `set_merge_mode` | `setMergeMode` | `root`, `mode` | 없음 | 병합 방식 변경. `pr`은 사전 조건(원격, gh, 로그인, 저장소, 원격 기준)이 맞아야 하고 아니면 이유 문자열로 실패(방식은 그대로). PR 작업 중이거나 만들기 결과가 애매해 PR을 아직 찾지 못한 요청이 있으면 실패(`pr::PR_UNRESOLVED`). 바꾸면 대기 요청을 거두고(`withdrawn`) 지휘자에게 메모, `maestro://worktrees`. `spawn_blocking` |
| `pr_readiness` | `prReadiness` | `root`, `recheck` | `PrReadiness { ok, remote, host, owner, repo, slug, gh, ghVersion, mergeAllowed, squashAllowed, message, checkedAt }` | PR 모드를 쓸 수 있는지와 첫 실패 이유(한국어). 프로젝트마다 5분 보관, `recheck`면 다시. `spawn_blocking` |
| `list_prs` | `listPrs` | 없음 | `PullRequest[]` | 앱이 아는 PR(숨긴 것 빼고). 시작할 때와 이벤트를 놓친 블록용 |
| `refresh_prs` | `refreshPrs` | `root` (선택) | 없음 | 그 프로젝트(없으면 모두)의 PR을 지금 조회(요청 한도로 쉬는 중이어도 한 번) |
| `merge_pr` | `mergePr` | `workerPath`, `method` (`"merge"` / `"squash"`), `headSha` (카드가 본 머리), `ack` (`{ ci: "failure" \| "none" \| null, changesRequested }` 또는 null: 사용자가 "그래도 병합"으로 확인한 것) | `PullRequest` | PR 병합: 확인(조회와 같은 GraphQL 쿼리로: 열림, 초안 아님, 기준, 머리 같음, 충돌 없음, 리뷰·보호 규칙, 방금 읽은 그 머리의 CI. 다른 머리의 CI는 쓰지 않아요. CI는 통과이거나 `ack.ci`와 같아야 하고, 변경 요청은 `ack.changesRequested`일 때만. 아니면 거절하고 지금 체크를 기록에 써요) → `gh pr merge --merge\|--squash --match-head-commit` → 결과 읽기 → 합쳐졌으면 먼저 기록하고 이 클릭으로 합쳐졌으면 프로젝트 폴더 빨리감기(깨끗하고 기준에 있을 때만). 대기열이면 `queued`. `spawn_blocking` |
| `pr_sync_base` | `prSyncBase` | `workerPath` | `string` (메시지) | 합쳐진 PR의 기준 브랜치를 프로젝트 폴더로 빨리감기(같은 조건). 아니면 이유로 실패 |
| `pr_failed_log` | `prFailedLog` | `workerPath`, `jobId` (선택) | `string` | 실패한 CI 작업 로그(작업 단위 `gh api …/actions/jobs/{id}/logs`, 안 되면 `gh run view --log-failed`)를 줄여 에이전트에게 보낼 글로. 저장하거나 보내지 않아요 |
| `open_pr` | `openPr` | `workerPath` | 없음 | 기록한 PR 주소(`https://<호스트>/<o>/<r>/pull/<n>` 꼴만)를 브라우저로 |
| `dismiss_pr` | `dismissPr` | `workerPath` | 없음 | 합쳐졌거나 닫힌 PR 카드 숨기기(`maestro://pr-done`) |

## 요약·모델

| Rust 명령 | `ipc.*` | 인자 | 반환 | 용도 |
|---|---|---|---|---|
| `summarize_agent` | `summarize` | `projectRoot`, `worktreePath`, `assistantAgent`, `assistantModel` | `string \| null` | 최근 답변의 짧은 요약(프로젝트 캔버스 카드용). meta의 `summary`/`summaryKey`에 캐시. 한 번에 하나씩만 실행 |
| `agent_models` | `agentModels` | `id` | `{ id, label, listed }[]` | 에이전트의 모델과 그 이름. Claude Code는 CLI에 직접 물은 목록(이름에 버전 포함, 10분 기억), Antigravity는 `agy models`. `listed`: 고르는 곳에 내놓는 것(계열마다 가장 새 버전). 없으면 빈 목록 |

## CLI 설치

| Rust 명령 | `ipc.*` | 인자 | 반환 | 용도 |
|---|---|---|---|---|
| `agent_catalog` | `agentCatalog` | 없음 | `AgentDef[]` | 에이전트 카탈로그(`catalog.rs`): id, 이름, 로고 파일, 실행 파일, 설치, 런타임, ACP 어댑터, 최소 버전, 받는 권한 모드(`permissionModes`), 기능 플래그. 탐지는 안 해요. 프런트가 첫 렌더 전에 한 번 받아요 |
| `cli_status` | `cliStatus` | `recheck?`(기본 false) | `{ agents: { id, status, installed, path, version, minVersion, loggedIn, installCmd, message, acp: AcpStatus \| null }[], npm, node: string \| null }` | 카탈로그 에이전트마다 실행 파일 경로·버전·로그인을 확인한 상태(`missing` / `tooOld` / `loginRequired` / `ready`)와 npm 유무, Node 버전. `acp`(ACP 에이전트만) = `{ state: "ready" \| "notInstalled" \| "broken" \| "nodeMissing" \| "nodeTooOld" \| "cliUnsupported" \| "loggedOut" \| "blocked", message, node, nodeMin, adapterVersion, pinned, dev, mode: "auto" \| "pty" }`. 채팅 런타임 확인 캐시를 먼저 비워요. `recheck: true`("다시 확인")일 때만 이번 실행의 막힘(`blocked`)도 풀어요. 네트워크 없음 → [CLI 탐지](../features/agents/cli-install.md) |
| `acp_install` | `acpInstall` | `id` | 없음 | 채팅 런타임 어댑터 설치를 시작해요(별도 스레드, 에이전트마다 하나). 진행은 `acp://install` |
| `acp_install_cancel` | `acpInstallCancel` | `id` | 없음 | 진행 중인 설치의 npm을 끝내요 |
| `set_chat_runtime` | `setChatRuntime` | `id`, `mode` (`"auto"` / `"pty"`) | 없음 | `~/.maestro/runtimes.json`에 저장. 실행 중인 에이전트는 다음 시작부터 |
| `launch_preview` | `launchPreview` | `id`, `permissionMode`, `model` | `string` | 설정 에이전트 행에 보여 줄 실행 명령(세션·훅·브리프 인자는 빼고) |
| `setup_start` | `setupStart` | `id` | `string` (`setup:<id>`) | 설치(없거나 버전이 낮으면) 후 로그인용으로 CLI를 띄우는 설정 창 터미널. 이미 살아 있으면 그 키를 돌려줘요 |
| `setup_stop` | `setupStop` | `id` | 없음 | 설치 터미널 종료 |

## 캔버스 상태

| Rust 명령 | `ipc.*` | 인자 | 반환 | 용도 |
|---|---|---|---|---|
| `load_canvas_state` | `loadCanvas` | `projectRoot`, `key` | `string \| null` | `canvases/<key>.json` 원문. 없으면 `null`. 손상됐으면 읽히는 `.bak`, 그것도 없거나 더 새 형식(`version` 앞 숫자 > 1)이면 에러 |
| `save_canvas_state` | `saveCanvas` | `projectRoot`, `key`, `stateJson` | 없음 | 캔버스 JSON을 원자적으로(.tmp 후 rename) 저장 |

`key`는 프로젝트 폴더 에이전트 캔버스면 `overview`, 워크트리 캔버스면 워크트리 폴더 이름이에요(`Canvas.tsx`). 영숫자·`-`·`_` 밖의 문자는 `_`로 바뀌어요.

## 문서·참조

| Rust 명령 | `ipc.*` | 인자 | 반환 | 용도 |
|---|---|---|---|---|
| `library_list` | `libraryList` | 없음 | `{ folder, persona, files: { path, title }[] }[]` | 페르소나 폴더(맨 앞, `persona: true`) + 문서 분류 폴더 |
| `playbook_list` | `playbookList` | 없음 | `{ folder, persona, files }[]` (폴더 하나) | 런북 목록 |
| `docs_create` | `docsCreate` | `folder`, `name` | `string` (파일 경로) | 페르소나·분류 폴더에 `<name>.md` 새로 만들기 |
| `docs_import` | `docsImport` | `folder`, `files` | 없음 | 바깥 마크다운을 그 폴더로 복사(겹치면 `-2`…) |
| `docs_delete` | `docsDelete` | `path` | 없음 | 페르소나·분류 폴더의 문서 하나 지우기 |
| `docs_category` | `docsCategory` | `name` | 없음 | 새 분류 폴더 |
| `docs_default_state` | `docsDefaultState` | `path` | `"none" \| "same" \| "edited"` | 문서·런북 파일이 Maestro가 넣어 둔 글과 같은지. 사용자가 만든 파일이면 `none` |
| `docs_restore` | `docsRestore` | `path` | 없음 | 기본 제공 파일 하나를 넣어 둔 글로 덮어쓰기. 사용자 파일이면 에러 |
| `docs_defaults_off` | `docsDefaultsOff` | `books` | `string[]` (`폴더/파일`) | 런북(`true`)·문서 보드에서 넣어 둔 글과 다르거나 지워진 기본 파일 |
| `docs_restore_all` | `docsRestoreAll` | `books` | `number` (쓴 개수) | 그 보드의 기본 파일을 모두 넣어 둔 글로(지운 것은 다시 만듦). 사용자 파일은 그대로 |
| `persona_create` | `personaCreate` | `name` | `string` (파일 경로) | `~/.maestro/personas/<name>.md` 새로 만들기. 같은 이름이 있으면 에러 |
| `md_title` | `mdTitle` | `path` | `string` | Markdown 파일의 맨 위 `#` 제목(파일 트리에서 끌어 놓을 때) |
| `set_ref` | `setRef` | `projectRoot`, `worktree`, `md`, `on` | 없음 | 에이전트 meta의 `refs`에 Markdown 참조 추가/제거. `worktree`가 `""`이고 `on=false`면 모든 에이전트에서 제거. 페르소나면 실행 중인 에이전트에 바로 안내 메시지를 보내요 |

## 파일 편집기

| Rust 명령 | `ipc.*` | 인자 | 반환 | 용도 |
|---|---|---|---|---|
| `read_text_file` | `readTextFile` | `base`, `rel` | `{ text, mtime }` | 편집기용 텍스트 읽기. 5MB 초과·NUL 바이트(바이너리)는 거절 |
| `write_text_file` | `writeTextFile` | `base`, `rel`, `text`, `expected`, `force` (기본 `false`) | `number` (새 mtime) | 읽었을 때의 mtime(`expected`)과 다르면 `"CHANGED"`로 거절(`force`면 덮어씀) |
| `file_mtime` | `fileMtime` | `base`, `rel` | `number` | 파일 mtime(ms). 없으면 `0`. 편집기가 폴링해요 |
| `file_at_head` | `fileAtHead` | `base`, `rel` | `string` | HEAD 시점의 파일 내용(diff용). 새 파일이면 `""` |
| `file_at_rev` | `fileAtRev` | `base`, `rev`, `rel` | `string` | 커밋 `rev` 시점의 파일 내용(브랜치 전체 비교). 없으면 `""`. 철자 검사는 `file_at_head`와 같고, `-`로 시작하거나 `:`이 든 rev는 거절 |

`read_text_file`, `write_text_file`, `file_mtime`은 `inside()`로 `rel`이 `base` 밖(`..`, 절대 경로, 밖으로 나가는 링크)이면 거절해요. `file_at_head`는 철자만 검사해요(절대 경로나 `..` 거절).

## 오른쪽 패널·git

| Rust 명령 | `ipc.*` | 인자 | 반환 | 용도 |
|---|---|---|---|---|
| `list_dir` | `listDir` | `path` | `{ name, isDir, ignored, mtime }[]` | 폴더 목록(`.git` 제외, 순서 없음: 프런트가 정렬). `ignored`는 git이 무시하는 것(filefind.rs) |
| `list_files` | `listFiles` | `base`, `hidden`, `ignored` | `{ files: string[], truncated }` | 파일 찾기(Ctrl+P): 폴더 아래 파일 전부(`/` 경로, 50,000개까지) |
| `search_text` | `searchText` | `base`, `query`, `opts: { caseSensitive, wholeWord, useRegex, include, exclude, under, hidden, ignored }` | `{ files: [{ path, hits: [{ line, col, end, text, from, to }] }], truncated }`, 잘못된 정규식·패턴이면 오류 | 파일 탭의 검색: 글자 그대로나 정규식, 단어 단위, 포함·제외 glob(쉼표로 여러 개). 열은 UTF-16 1부터 |
| `git_status` | `gitStatus` | `worktreePath` | `{ code, path }[]` | 변경된 파일 목록 |
| `create_entry` | `createEntry` | `base`, `dir`, `name`, `isDir` | `string` | 파일 트리의 새 파일·새 폴더(이름 하나, 폴더 밖·`.git` 거절), 만든 것의 상대 경로 → [오른쪽 패널](../features/editor/file-explorer.md) |
| `rename_entry` | `renameEntry` | `base`, `rel`, `name` | `string` | 같은 폴더 안 이름 바꾸기(같은 이름이 있으면 거절, 대소문자만은 됨), 새 상대 경로 |
| `trash_entry` | `trashEntry` | `base`, `rel` | `void` | 운영체제 휴지통으로(영구 삭제 안 함; 링크는 링크만) |
| `term_start` | `termStart` | `id`, `cwd` | `string` | 터미널 탭의 셸(이미 돌면 그것), PTY 키 `term:<id>` → [터미널 탭](../features/ui/terminal-tab.md) |
| `term_stop` | `termStop` | `id` | `void` | 그 셸을 끝냄 |
| `prep_term` | `prepTerm` | `id` | `{ key, ended, code }` | 준비 탭의 터미널(키 `term:<id>`): 끝났는지와 종료 코드. 없으면 오류(앱을 다시 켰음) → [워크트리 준비](../features/worktrees/worktree-setup.md) |
| `git_state` | `gitState` | `projectRoot`, `path` | `GitState` | 브랜치·upstream·원격·ahead/behind·커밋 안 한 파일 수·기준 브랜치·merge-base·기준에 없는 커밋 수·진행 중 git 작업 → [커밋·푸시](../features/worktrees/commit-push.md) |
| `branch_changes` | `branchChanges` | `projectRoot`, `path` | `{ mergeBase, files }` | merge-base와 지금 폴더 사이의 파일(커밋 + 커밋 안 한 것 + 새 파일 `?`). 기준 위면 `mergeBase: null` |
| `git_commit` | `gitCommit` | `projectRoot`, `path`, `message` | `string` | 스테이징된 것만, 없으면 커밋 안 한 모든 것을 한 커밋으로(`git add -A`), 새 커밋 짧은 id. 그동안 에이전트의 git 명령은 막지 않아요(2026-11-27에 `commit_lock`을 명령 가드와 함께 없앴어요) |
| `git_push` | `gitPush` | `path`, `force` (선택) | `string` | 브랜치를 원격에 푸시(`-u`, `force`면 `--force-with-lease`), 비밀번호 창 없음 |
| `git_files` | `gitFiles` | `path`, `what` (`"stage"` / `"unstage"` / `"discard"`), `files` | `void` | 변경 탭의 파일별 스테이징: 올리기(`add -A`), 내리기(`reset`), 버리기(추적 파일은 `restore --worktree`, 새 파일은 휴지통) → [커밋·받기·푸시·PR](../features/worktrees/commit-push.md) |
| `git_end_operation` | `gitEndOperation` | `projectRoot`, `path`, `finish` | `string` | 변경 탭 충돌 카드: 진행 중인 git 작업을 끝내기(merge는 `commit --no-edit`, 나머지는 `--continue`, 풀지 않은 파일이 있으면 거절) 또는 취소(`--abort`) |
| `git_pull` | `gitPull` | `path` | `string` | upstream의 커밋 받기(`git pull`, 설정이 없으면 merge). 충돌이면 merge를 남기고 오류 → [커밋·받기·푸시·PR](../features/worktrees/commit-push.md) |
| `pr_draft` | `prDraft` | `projectRoot`, `path` | `PrDraft { title, body, draft }` | 변경 탭 PR 칸이 처음 보여 줄 제목·설명(PR 카드와 같은 초안). `path`는 그 폴더의 어느 에이전트 키든 돼요(`worker_info`가 `merge_folder`로 워크트리를 찾아요). `create_pr`, `request_merge`도 같아요. 프로젝트 폴더(와 그 폴더에 더한 에이전트)는 "프로젝트 폴더는 합칠 대상이 아니에요"로 거절 |
| `create_pr` | `createPr` | `projectRoot`, `path`, `title`, `body`, `draft` | `MergeResult` | 프로젝트 병합 방식과 상관없이 에이전트의 PR을 바로 만듦: PR 모드 요청을 넣고 곧바로 승인. GitHub 준비가 안 됐으면 오류 |
| `request_merge` | `requestMerge` | `projectRoot`, `path` | `number` | 사용자가 직접 만드는 병합 요청(PR 모드는 PR). 요청자 = 그 워크트리(폴더의 첫 에이전트. `path`가 그 폴더에 더한 에이전트의 키여도 같아요) → [병합 요청](../features/orchestration/merge-request.md) |

## 자리 비움

| Rust 명령 | `ipc.*` | 인자 | 반환 | 용도 |
|---|---|---|---|---|
| `set_away` | `setAway` | `activeRoot` (`string \| null`), `minutes` | 없음 | 화면에 있는 프로젝트와 자리 비움 기준(분, `0`=끔)을 알려요. 30초마다 도는 `reap_away`가 이 값으로 다른 프로젝트의 쉬는 에이전트를 멈춰요 |
| `turn_off_agent` | `turnOffAgent` | `worktreePath` | 없음 | 에이전트 메뉴의 슬립. 프로세스 트리를 끝내요(`Agent::kill`). 대화는 남고 다음 시작에 이어서 켜져요 |
| `turn_off_idle` | `turnOffIdle` | 없음 | `number` | 메모리 경고의 쉬는 에이전트 슬립. 쉬고(`Idle`), 승인 대기·전환·백그라운드 셸이 없는 에이전트를 모두 끄고 몇 개인지 돌려줘요. `spawn_blocking` |
| `memory_report` | `memoryReport` | 없음 | `MemoryReport` | 마지막 메모리 측정(10초마다, memory.rs). 다음 것은 `maestro://memory` → [에이전트 끄기](../features/agents/away-stop.md) |

## 데몬

| Rust 명령 | `ipc.*` | 인자 | 반환 | 용도 |
|---|---|---|---|---|
| `daemon_state` | 없음(`AboutSection.tsx`가 `invoke`) | 없음 | `{ app, off? , running?, version?, busy?, terminals?, approvals?, restartWhenIdle?, waitingMs? }` | 설정 → 정보의 데몬 줄. 꺼져 있으면(`MAESTRO_NO_DAEMON=1`) `off`, 없으면 `running: false`. 단계 7 전 데몬은 `busy`가 `null`이에요. `spawn_blocking` → [데몬 업데이트](../architecture/daemon-update.md) |
| `daemon_restart_now` | 없음(같음) | 없음 | `daemon_state`와 같음 | 사용자의 "지금 다시 시작": 데몬을 멈추고(그 안의 터미널도) 앱 옆 `maestro-cli`로 이 버전의 데몬을 이 앱을 섬기게 띄워요. 앱의 연결은 스스로 다시 붙어요. 일하는 것이 있으면 화면이 한 번 더 누르게 해요. `spawn_blocking` |

## 제약과 알려진 문제

- `ipc.ts`에 래퍼가 없는 명령은 없어요.
- `ensure()`를 거치는 명령(`send_message`, `ensure_agent`, `agent_ready`)은 meta가 없는 워크트리면 "이 워크트리에는 에이전트 설정이 없습니다"로 실패해요. 꺼져 있던 에이전트를 띄울 때는 앱의 에이전트 보기(`set_view_default`)를 따르고 meta `lastView`는 보지 않아요. 메인 창이 알리기 전(앱이 막 켜진 순간)의 시작은 채팅이에요.
- 카탈로그에서 런타임이 없는 에이전트(`codex`)는 `cli_status`에는 나오지만 새로 만들거나 붙이면(`create_agent`, `create_maestro`, `attach_agent`) 아무것도 만들기 전에 "아직 에이전트로 실행할 수 없어요", 이미 있는 meta로 시작하면 "아직 워크트리 에이전트로 실행할 수 없어요" 에러예요.
- `maestro worktree create`(control.rs)는 프로젝트 폴더 에이전트의 권한을 그대로 물려주고 `validate_permission`을 거치지 않아요. Claude 프로젝트 폴더 에이전트가 "매번 묻기"(`default`)로 Antigravity 에이전트를 만들면 agy는 그 모드를 모르니 accept-edits로 돌아요.
- `clone_repo`는 돌기 시작하면 멈출 길이 없어요(10분 한도까지 기다려요).

## 결정 기록

- 2026-11-24 (리뷰): `clone_repo`와 `remove_repo`가 그 경로의 프로젝트 신뢰를 지워요(`project::untrust`). 프로젝트 데이터 폴더는 경로만으로 정해져서, 같은 경로에 새로 클론한 저장소나 목록에서 뺐다 다시 더한 것(다른 저장소일 수도 있어요)이 예전 답을 물려받을 수 있었어요. `accept_trust`는 `async`로 바꿨어요: TUI 키를 150ms 간격으로 누르고 `project.json`을 쓰는 동안 메인 스레드를 붙잡았어요. 꺼진 에이전트는 거절하고, `list_trust_waits`와 함께 풀기는 살아 있는 에이전트만 봐요.
- 2026-11-24 (사용자: 새 프로젝트의 에이전트가 모두 신뢰 확인에서 멈춘 실행 뒤 "방법 찾아봐", 제안 뒤 "응, 고쳐줘"): `accept_trust`의 "예"를 프로젝트의 것으로 남기고, 그때 같은 프로젝트에서 기다리던 채팅 런타임 에이전트도 함께 풀어요. Claude Code가 신뢰를 저장소마다 두는 것에 맞췄어요. 다른 에이전트의 터미널 창에 저절로 답하지 않는 것은 Claude의 창에 답하면 Claude Code의 설정이 바뀌어서예요(사용자가 그 에이전트에서 직접 누른 것만 답해요). `create_project`는 만든 프로젝트를 처음부터 신뢰해요. 안의 것을 모두 Maestro가 만들었어요. `clone_repo`와 폴더 열기는 내용이 어디서 왔는지 몰라서 한 번 물어요. `list_trust_waits`는 `list_tui_waits`처럼 이벤트를 놓친 창을 위한 것이에요. → [채팅 런타임](../features/agents/chat-runtime.md)
- 2026-11-24: `project_prep` / `set_project_prep`를 더했어요(설정 → 프로젝트의 워크트리 준비). 두 값을 한 쌍으로 읽고, 쓸 때는 바뀐 칸만 보내도록 둘 다 선택으로 받아요. 화면이 칸마다 따로 저장해서, 다른 칸의 값을 덮어쓰지 않게 하려는 것이에요. 다듬은 값을 돌려줘 화면이 저장된 그대로 보여요.
- 2026-11-24 (리뷰 반영): `create_agent`의 워크트리 준비는 새 워크트리에서 git이 무시하는 로컬 파일만 복사해요. 무시되지 않는 복사본은 워크트리를 깨끗하지 않게 만들어 시작 실패 때 워크트리를 지우지 못했고, 폐기의 스냅숏이 그 파일을 커밋했어요. → [워크트리 준비](../features/worktrees/worktree-setup.md)
- 2026-11-24 (사용자: 프로젝트 추가를 Orca처럼 폴더 열기 · URL로 복제 · 새 프로젝트로): `clone_repo`와 `create_project`를 더했어요. 둘 다 새 폴더 경로만 돌려주고 목록에 더하는 건 하지 않아요. 프런트가 폴더 열기와 같은 길(`repo_state` → `add_repo`)로 더해서, 빈 저장소를 복제했을 때의 첫 커밋 확인까지 한곳에 있어요. → [프로젝트 추가 메뉴](../features/ui/add-project.md)
- 2026-11-24 (리뷰): `clone_repo`의 실패 이유를 "마지막 줄들"에서 첫 `error:` 줄 + 마지막 줄들로 바꾸고, 반쯤 만든 폴더를 못 지웠을 때 그 경로를 이유에 붙였어요. Windows의 checkout 실패는 마지막 줄이 모두 git의 안내라 진짜 이유가 안 보였고, 말없이 남은 폴더는 다음 시도를 "이미 있는 폴더예요"로 막았어요.
- 2026-11-24 (사용자: "url로 복제라는 말보다는 클론이 좀더 맞는 라이팅 같은데? 클론이란말 다 쓰잖아.", 그리고 Orca 창을 보여 주며 "적절한 기본값으로 만들어 준다는데 그것도 우리가 해줘야 하지 않을까?"): `clone_repo`의 오류 글이 "복제"에서 "클론"이 됐어요("클론하지 못했어요", "10분 안에 끝나지 않아 클론을 멈췄어요", "…만 클론할 수 있어요"). 두 명령이 없는 위치를 거절하던 것("위치 폴더가 없어요")을 통째로 만들도록 바꿨어요. 화면의 기본 위치 `~/maestro/projects`가 처음엔 없어서예요. 상대 경로와 파일은 이유를 따로 말해요. `create_project`는 폴더를 만들기 전에 git이 있는지 봐요. 위 기록의 "URL로 복제"·"복제"는 그때의 이름이에요. → [프로젝트 추가 메뉴](../features/ui/add-project.md)
