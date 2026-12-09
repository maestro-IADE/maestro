---
title: 워크트리 준비 (로컬 파일 복사와 준비 명령, orca.yaml·.worktreeinclude)
area: worktrees
status: done
files:
  - src-tauri/src/prep.rs
  - src-tauri/src/project.rs
  - src-tauri/src/main.rs
  - src-tauri/src/worktree.rs
  - src-tauri/src/agent.rs
  - src-tauri/src/control.rs
  - src-tauri/src/pty.rs
  - src-tauri/src/runtime.rs
  - src/setupTabs.ts
  - src/TermView.tsx
  - src/store.ts
  - src/settings/ProjectsSection.tsx
  - src/settings/prepText.ts
  - scripts/prep-check.ts
  - src/ipc.ts
  - src/types.ts
  - src/styles.css
related:
  - features/worktrees/create-worktree.md
  - features/worktrees/discard-worktree.md
  - features/ui/settings-dialog.md
  - features/orchestration/maestro-cli.md
  - features/agents/chat-runtime.md
  - features/ui/terminal-tab.md
  - reference/storage-layout.md
  - reference/tauri-commands.md
  - reference/events.md
updated: 2026-12-01
---

# 워크트리 준비 (로컬 파일 복사와 준비 명령, orca.yaml·.worktreeinclude)

## 요약

새 워크트리에는 git이 추적하는 파일만 있어서, 에이전트는 프로젝트의 `.env`도 설치된 의존성도 없이 시작했어요. 이제 워크트리를 만들 때 프로젝트 폴더에서 git이 추적하지 않는 로컬 파일 중 새 워크트리에서 git이 무시하는 것을 같은 자리에 복사하고, 준비 명령을 새 워크트리에서 돌려요.

- 복사할 것은 설정의 "복사할 파일"(기본 `.env*`)과, 저장소의 `.worktreeinclude`(Orca·Claude Code와 같은 약속)에 적힌 파일·폴더예요.
- 준비 명령은 설정의 "준비 명령"(예: `npm install`)이 있으면 그것, 없으면 저장소의 `orca.yaml`에 있는 `scripts.setup`이에요(Orca가 고르는 순서). Orca를 쓰던 저장소는 설정 없이 그대로 준비돼요.
- 준비 명령은 그 프로젝트의 탭 묶음에 붙는 **"준비" 터미널 탭**에서 돌아서, 사용자가 진행을 볼 수 있어요.

설정은 설정 → 프로젝트 → "워크트리 준비"에 있고 `<project_dir>/project.json`의 `copyFiles`·`setupCommand`에 저장돼요. 복사나 준비 명령이 실패해도 만들기는 실패하지 않고, 에이전트가 알게 돼요.

## 동작

- **언제**: Maestro가 워크트리를 새로 만들 때마다예요. 새 에이전트 창(에이전트·에이전트), `maestro worktree create` 둘 다 `create_worktree`를 거쳐요. 프로젝트 폴더 에이전트(프로젝트 폴더 자체)와 Maestro 밖에서 만든 워크트리에 에이전트를 붙일 때는 하지 않아요.
- **복사할 파일**(`copyFiles`): 프로젝트 폴더 기준 상대 경로 패턴 목록이에요. 화면에서는 쉼표로 나눠 써요.
  - `*`는 경로 한 칸(폴더 하나) 안에서만 아무 글자와 맞아요(`.env*`, `config/*.json`). 폴더를 건너뛰는 `**`는 없어요(`**`도 한 칸 안의 `*`와 같아요). `*`는 `.`으로 시작하는 이름과도 맞아요.
  - `config/local.json`처럼 하위 경로를 그대로 쓸 수 있어요. `\`도 `/`로 읽어요.
  - 파일만 복사해요. 폴더는 패턴에 맞아도 복사하지 않아요.
  - git이 추적하는 파일은 건너뛰어요(체크아웃에 이미 있어요).
  - 추적하지 않는 파일 중 **새 워크트리에서 git이 무시하는 것만** 복사해요(그 워크트리 커밋의 `.gitignore`, 모든 워크트리가 같이 쓰는 `.git/info/exclude`, 전역 무시 설정). 무시되지 않는 파일(예: `.gitignore`에 빠진 `.env.local`)은 워크트리에서 변경으로 보여 커밋될 수 있어서 복사하지 않고, 복사하지 못한 파일 목록에 "이 워크트리의 .gitignore에 없어 복사하지 않았어요"로 들어가요. 그래서 복사가 끝난 워크트리의 `git status`는 깨끗해요.
  - 새 워크트리에 이미 있는 파일은 절대 덮어쓰지 않아요(조용히 건너뛰어요).
  - 처음 값은 `.env*`예요. 비우면 이 패턴으로는 아무것도 복사하지 않아요(다시 기본값으로 돌아가지 않아요). `.worktreeinclude`는 따로 읽어요.
  - 빈 항목은 저장할 때 말없이 빼요. 절대 경로(`/…`, `C:…`, `\\server…`), `:`가 든 것, `..`, `.git` 안, 파일을 가리키지 않는 것(`.`, `./`)은 저장할 때 이유와 함께 거절해요. 링크를 따라 프로젝트 밖으로 나가는 파일·폴더는 찾을 때 건너뛰어요. 새 워크트리 쪽에서 링크로 된 폴더(그 워크트리 커밋이 링크로 둔 폴더)를 지나 워크트리 밖에 쓰게 되는 파일은 복사하지 않고 실패 목록에 넣어요.
- **`.worktreeinclude`**: 프로젝트 폴더에 이 파일이 있으면, 한 줄에 하나씩 적힌 경로도 복사해요. Orca가 읽는 방식과 같아요.
  - 프로젝트 폴더 기준의 경로 그대로예요. 파일이면 그 파일, 폴더면 그 아래 파일 전부예요. 빈 줄과 `#`으로 시작하는 줄은 건너뛰어요. `./`와 끝의 `/`는 떼고 읽어요.
  - `*`, `?`, `!`로 시작하는 줄(패턴)은 읽지 않고, 복사하지 못한 목록에 "패턴은 읽지 않아요"로 들어가요. 없는 경로는 조용히 건너뛰어요. `..`, 절대 경로, `.git` 안은 이유와 함께 거절해요.
  - 복사 규칙(추적하지 않고 새 워크트리에서 무시되는 것만, 있는 파일은 덮어쓰지 않음, 링크를 따라 밖으로 나가지 않음)은 "복사할 파일"과 같아요. 폴더 안을 돌 때 링크(심볼릭 링크, 정션)는 따라가지 않아요.
  - 두 목록에서 같은 파일은 한 번만 복사해요. 한 번에 500개까지만 복사하고, 넘으면 "복사할 파일이 500개가 넘어…"가 실패 목록에 들어가요(`node_modules` 같은 큰 폴더는 맞지 않아요).
  - 파일이 256KB보다 크면 읽지 않아요.
- **준비 명령**: 무엇을 돌릴지는 Orca와 같은 순서로 골라요(`prep::choose_setup`).
  1. 설정의 "준비 명령"(`setupCommand`)이 있으면 그것만 돌려요. Orca에서 자기 컴퓨터의 명령이 저장소의 것을 대신하는 것과 같아요.
  2. 비어 있으면(처음 값) 새 워크트리의 `orca.yaml`에서 `scripts.setup`을 읽어요(그 브랜치의 파일이에요). 여러 줄 스크립트(`setup: |`)도 돼요. 단, 프로젝트를 Maestro에서 **신뢰한 뒤에만** 돌려요(새 프로젝트, 또는 "신뢰하고 시작"을 한 번 누른 프로젝트). 신뢰하기 전이면 돌리지 않고, 에이전트 브리프에 "orca.yaml에 준비 스크립트가 있지만 신뢰하기 전이라 돌리지 않았어요. 필요한 설치는 직접 하세요"가 들어가요. Orca도 저장소의 스크립트를 처음 돌리기 전에 물어요.
  3. 둘 다 없으면 아무것도 돌리지 않아요.
  - 새 에이전트가 뜬 뒤 돌기 시작해요. 만들기와 에이전트 시작을 기다리게 하지 않아요.
- **"준비" 터미널 탭**: 준비 명령은 숨은 프로세스가 아니라 터미널에서 돌고, 그 프로젝트의 탭 묶음에 "준비 · <에이전트 이름>" 탭이 붙어요. → [터미널 탭](../ui/terminal-tab.md) "준비 탭"
  - 탭은 조용히 붙어요. 보던 화면을 바꾸지 않고 키보드 입력도 가져가지 않아요. 그 프로젝트가 화면에 없으면 프로젝트가 기억한 탭에 들어가서, 프로젝트를 열면 보여요.
  - 터미널이라 색, 진행 막대, 묻는 입력이 그대로 보이고, 필요하면 직접 답할 수도 있어요.
  - 끝나면 탭은 남고 위에 "준비가 끝났어요"(종료 코드 0) 또는 "준비가 실패했어요 · 종료 코드 N"과 [닫기]가 보여요. 일반 터미널 탭과 달리 [다시 시작]은 없어요.
  - 돌고 있는 탭을 닫으면 준비 명령이 멈추고, 에이전트에게 멈췄다는 메모가 가요.
- **어떻게 돌리는지**: Orca의 실행 파일 방식을 따라, `<project_dir>/setup-logs/<워크트리 폴더>.setup.cmd`(Windows) 또는 `.setup.sh`(그 밖)를 쓰고 그것을 돌려요.
  - Windows: `cmd.exe /d /c <파일>`. 파일은 `@echo off`와 `setlocal EnableExtensions DisableDelayedExpansion` 뒤에, 스크립트 줄마다 `call <줄>`과 `if errorlevel 1 exit /b %errorlevel%`예요. 첫 줄부터 실패한 줄에서 멈추고 그 종료 코드로 끝나요. `call`이라 `npm` 같은 `.cmd`도 돌아오고, `cd`·`set`은 다음 줄에 이어져요. 빈 줄과 주석 줄(`#`, `::`, `rem`)은 빼요. 파일은 콘솔 코드 페이지(OEM, 한국어 Windows는 CP949)로 써서 한글이 든 줄도 쓴 그대로 돌아요. `#!`로 시작하는 스크립트는 POSIX 셸이 있어야 해서 돌리지 않고 이유를 찍은 뒤 종료 코드 1로 끝나요(Orca와 같아요).
  - 그 밖: `bash <파일>`. 파일은 `#!/usr/bin/env bash`, `set -e`, 그리고 스크립트예요. `#!` 줄이 있으면 떼고 그 줄의 옵션(`-eu` 등)을 `set`으로 다시 걸어요.
  - 환경 변수: Orca와 같은 `ORCA_ROOT_PATH`(프로젝트 폴더), `ORCA_WORKTREE_PATH`(새 워크트리), `ORCA_WORKSPACE_NAME`(워크트리 폴더 이름)을 줘요. Orca용으로 쓴 스크립트가 그대로 돌아요. 에이전트용 Maestro 환경(`MAESTRO_*`)은 주지 않아요(터미널 탭과 같아요).
  - 30분 안에 끝나지 않으면 멈춰요.
- **로그**: 끝나면 터미널에 보였던 글을 `<project_dir>/setup-logs/<워크트리 폴더>.log`에 써요. 맨 위에 `$ <명령>`(orca.yaml이면 `$ orca.yaml scripts.setup`), 맨 끝 줄은 `[maestro] ` 뒤에 끝난 모양이에요: `종료 코드 N`, `시간이 다 돼 멈췄어요`, `종료 코드 없이 멈췄어요`. 터미널 화면을 글로 옮긴 것이라 색은 빠지고, 화면을 다시 그린 부분은 겹쳐 보일 수 있어요.
- **에이전트가 듣는 것**:
  - 시작할 때(브리프): 준비 명령이 도는 동안 시작한 에이전트의 브리프에 `## 워크트리 준비` 절이 붙어요. "준비 명령 `…`을 돌리기 시작했다(사용자에게는 '준비' 터미널 탭으로 보인다), 끝나면 `[maestro] 준비 명령` 메모가 온다, 그 전에는 같은 설치를 직접 하지 말고 설치가 있어야 하는 일(빌드, 테스트)은 메모를 받은 뒤에 하라". orca.yaml의 스크립트를 신뢰 전이라 돌리지 않았으면 그 문단이, 복사하지 못한 파일(`.gitignore`에 없어 복사하지 않은 것, `.worktreeinclude`의 패턴 포함)이 있으면 이유와 함께 그 목록도 이 절에 있어요.
  - 끝날 때(메모): `[maestro] 준비 명령이 끝났어요: npm install (종료 코드 0). 로그: …`(orca.yaml이면 `orca.yaml scripts.setup`). 실패하면 `준비 명령이 실패했어요 … (종료 코드 N)`, 시간 초과면 `…30분 안에 끝나지 않아 멈췄어요`, 실행하지 못하면 `준비 명령을 실행하지 못했어요 … (이유)`. 실패한 경우에는 로그의 마지막 15줄과 "필요한 설치는 이제 직접 하세요"가 붙어요. 그 15줄에서는 제어 문자(ESC, 줄 가운데의 `\r` 등, 탭은 남김)를 빼요.
  - 메모는 에이전트 완료 메모와 같은 길(`control::tell`)로 가요: 입력창이 떠 있으면 바로 붙여 넣고, 꺼져 있거나 신뢰 확인 중이면 `.notes.json`에 보관했다가 다음에 뜰 때 보내요(키 `setup:<워크트리 경로>`).
- **설정 화면**: 설정 → 프로젝트의 프로젝트 카드, 병합 방식 바로 아래에 "워크트리 준비" 작은 제목과 두 줄이 있어요. "준비 명령"을 비워 두면 저장소의 `orca.yaml`을 따라요(화면에는 따로 쓰여 있지 않아요). "복사할 파일"(placeholder `.env*`)과 "준비 명령"(placeholder `npm install`)은 글칸이고, 칸을 벗어나거나 Enter를 누르면 저장해요(바뀐 게 없으면 쓰지 않아요). 저장된 값은 백엔드가 다듬은 것으로 다시 보여요(공백·빈 항목·겹친 항목 제거, `\` → `/`). 거절되면 줄 아래에 빨간 글로 이유가 나오고 칸은 쓴 그대로예요.
- **폐기**: 준비 명령이 아직 도는 워크트리를 폐기하면 그 터미널을 프로세스 트리째 멈추고 "준비" 탭도 닫히며, 메모는 보내지 않아요. 뜨는 중이었으면 뜨자마자 멈춰요. Maestro가 만든 워크트리면 로그 파일도 지워요.

## 구현

- `prep.rs`(새 모듈):
  - 패턴: `segments(pattern)`(검사하고 칸으로 나눔, 오류는 한국어), `clean_patterns(list)`(저장할 모양), `matches(pat, name, fold)`(칸 하나의 `*` 맞추기, `fold`는 대소문자 무시. Windows·macOS에서 켜요). 모두 순수 함수이고 단위 시험이 있어요.
  - `.worktreeinclude`: `include_files(root, failed)`가 파일(`symlink_metadata`로 보통 파일이고 256KB 이하일 때만)을 줄마다 읽어요. 패턴(`*`, `?`, 앞의 `!`)은 `failed`에 넣고, 나머지는 `segments`로 검사해(같은 거절 이유) `canonicalize`한 경로가 프로젝트 폴더 안일 때 파일은 그대로, 폴더는 `walk`(이름 순, `.git`과 링크는 건너뜀, 500개를 넘으면 멈춤)로 그 아래 파일을 내놔요. `copy_local`이 패턴으로 찾은 것 뒤에 겹치지 않게 붙여요.
  - 찾기: `find(root, segs, fold)`가 칸마다 이름 그대로 붙이거나(`*` 없음) `read_dir`로 맞는 이름을 골라 내려가요(이름 순). 이름이 `.git`이면 건너뛰고, `canonicalize`한 경로가 프로젝트 폴더(`canonicalize`) 밖이면 버려요. 마지막 칸은 파일, 중간 칸은 폴더만 남겨요. 한 번에 500개까지만 복사해요(넘으면 그 사실이 실패 목록에 들어가요).
  - `copy_local(root, worktree, patterns) -> Copied { copied, failed }`: 찾은 경로를 `worktree::tracked_among`(`git --literal-pathspecs ls-files -z -- <경로…>`, 200개씩)으로 추적 여부를 보고, 추적하지 않고 새 워크트리에 아직 없는 것을 `worktree::ignored_among`(새 워크트리에서 `git -c core.quotePath=false check-ignore -- ./<경로…>`, 200개씩. 없는 경로도 물을 수 있어요. 종료 코드 1은 "하나도 아님")으로 물어, 무시되는 것만 `copy_new`로 복사하고 나머지는 이유와 함께 `failed`에 넣어요. git이 답하지 못하면 아무것도 복사하지 않아요. `check-ignore`는 `--literal-pathspecs`를 받지 않아서 `./`를 붙여 `:`로 시작하는 이름이 pathspec 마법으로 읽히지 않게 해요. git이 따옴표로 감싸는 이름(`"`, `\`, 제어 문자)은 그대로 돌아오지 않아 무시되지 않는 것으로 쳐요(복사 안 함).
  - `copy_new(root, from, to)`: 대상에 무엇이든 있으면 건너뛰어요. `inside(root, to)`로 대상 폴더의 있는 데까지를 `canonicalize`해 워크트리(`canonicalize`) 안인지 보고, 아니면(링크·정션을 지나 밖으로 나가면) 폴더를 만들기 전에 거절해요. `create_new`로 열어 쓰는 사이에 생긴 파일도 덮어쓰지 않아요. Unix에서는 원본의 권한으로 만들어요(`OpenOptionsExt::mode`, 0600인 `.env`가 쓰는 동안 남에게 읽히지 않게). 다 쓴 뒤 원본의 권한(실행 비트, Windows의 읽기 전용)을 옮겨요.
  - 고르기: `choose_setup(command, worktree, trusted) -> (Option<Setup { label, script }>, Option<건너뛴 이유>)`. 명령이 있으면 그것(`label`도 명령). 없으면 `orca_setup`(새 워크트리의 `orca.yaml`, 보통 파일이고 256KB 이하) → `yaml_string(text, ["scripts", "setup"])`. 신뢰 전이면 건너뛴 이유를 돌려줘요. `yaml_string`은 블록 YAML에서 중첩 키의 글을 읽는 작은 파서예요: 들여쓰기로 부모 블록 안의 키를 찾고(주석·빈 줄 건너뜀, 따옴표 키 됨), 값은 블록(`|`, `>`, `-`/`+`, 들여쓰기 숫자), 큰따옴표(`\"`, `\\`, `\n`, `\t`), 작은따옴표(`''`), 보통 글(` #` 뒤는 주석, `~`·`null`은 없음)을 읽어요. 흐름 형식(`{…}`), 앵커, 태그는 읽지 않아요(없는 것으로 쳐요). BOM은 떼요.
  - 실행 파일: `runner_text(script, windows)`(순수, 위 규칙), `runner_bytes(text)`(Windows는 `WideCharToMultiByte(CP_OEMCP)`, 실패하거나 다른 OS면 UTF-8), `runner_path(log)`(= 로그 옆 `.setup.cmd`/`.setup.sh`), `runner_argv(runner)`(`%ComSpec% /d /c <파일>` 또는 `bash <파일>`), `runner_env(root, worktree)`(`ORCA_*` 셋, Windows는 `\` 경로).
  - 브리프 기록: 프로세스 메모리의 표(`PREPS`, 워크트리 경로 키 `util::path_key`)에 `Prep { failed, setup: Option<Running { id, label, term }>, skipped }`를 둬요. `begin(worktree, copied, setup_label, skipped)`이 에이전트가 시작하기 **전에** 기록하고 실행 id를 돌려줘요. 말할 것이 없으면(`quiet`) 기록하지 않아요. `brief(worktree)`가 `agent::system_brief`에서 `## 워크트리 준비` 절을 만들어요. `forget(worktree)`는 기록을 지우고 돌던 준비 터미널을 끝내요(`Agent::kill`).
  - 지켜보기: `watch_setup(app, root, worktree, term, log, id)`가 터미널(`Agent`)을 기록에 넣어요. 그 사이 `forget`됐으면 바로 끝내요. 스레드가 500ms마다 살아 있는지 보고, `SETUP_TIMEOUT`(30분)이 지나면 끝내요(그 뒤 10초까지 기다려요). 끝나면 `finish`(기록이 아직 이 실행 id의 것일 때만 `setup`을 빼고 `label`을 돌려줌)가 있을 때만: 터미널 스크롤백(`Agent::snapshot`, base64)을 `pty::plain_rows`로 글로 바꿔 로그에 쓰고, `done_note`와 `tail_lines`로 메모를 만들어 `control::tell(app, root, worktree, "setup:<경로>", note)`로 보내요. 종료 코드는 `Agent::exit_code` → `Runtime::exit_code`(PTY가 끝날 때 `PtyRuntime`이 `exited`를 켜기 전에 적어 둬요. 다른 런타임은 늘 `None`)예요. `start_failed`는 실행 파일을 못 쓰거나 PTY를 못 띄웠을 때 `NotStarted` 메모를 보내요.
  - `log_path(project_dir, worktree)` = `<project_dir>/setup-logs/<워크트리 폴더 이름>.log`.
- `project.rs`: `ProjectSettings`에 `copy_files`(`#[serde(default = "default_copy_files")]`, 없으면 `[".env*"]`)와 `setup_command`(없으면 `""`)를 더했어요. 형식 버전(`FILE_VERSION` 1)은 그대로예요. 예전 파일은 기본값으로 읽히고, 예전 빌드는 모르는 필드를 무시해요. `prep(home, root) -> Prep`, `write_prep(home, root, copy_files?, setup_command?)`(빠진 값은 그대로, 패턴은 `clean_patterns`, 명령은 앞뒤 공백 제거, 여러 줄이면 거절).
- `main.rs`:
  - `create_worktree`: `worktree::create` 다음, `Agent::spawn` 전에 `project::prep` → `prep::copy_local` → `prep::choose_setup`(신뢰는 `project::trusted_in(pdir)`) → `prep::begin`. 시작이 성공하면 고른 준비가 있을 때 `start_setup`.
  - `start_setup(app, state, root, worktree, pdir, setup, prep_id)`: 실행 파일을 쓰고 id `setup-<실행 id>-<밀리초 16진>`으로 `Agent::run(app, "term:<id>", runner_argv, worktree, runner_env)`를 띄워요. 터미널 탭의 셸과 같은 길이라 agents 맵과 `AppState.terms`(키 → 폴더)에 넣어요. 그래서 탭의 `XTerm`, `term_stop`, 폐기의 `stop_terms_under`, 앱 종료가 그대로 이 터미널에 들어요. 메인 창에 `prep://setup { projectRoot, worktreePath, id }`를 보내고 `prep::watch_setup`을 불러요. 실패하면 `prep::start_failed`.
  - 명령 `prep_term(id) -> { key, ended, code }`: 준비 탭이 자기 터미널을 찾을 때 써요. 맵에 없으면 오류("준비 터미널이 없어요"). 시작이 실패하면 `prep::forget` 뒤에 워크트리를 지워요(`DiscardChoice::Clean`). 복사한 파일은 모두 무시되는 것이라 워크트리가 깨끗해서 이 지우기가 그대로 돼요.
  - `discard_worktree`: 에이전트를 빼면서 `prep::forget`(멈췄으면 에이전트를 끈 것처럼 300ms 기다려 파일 잠금을 풀어요), 폴더를 지운 뒤 로그 파일을 지워요.
  - 명령 `project_prep(root)`, `set_project_prep(root, copy_files?, setup_command?)`.
- `agent.rs` `system_brief`: 에이전트 PR 안내 뒤에 `prep::brief(worktree)`를 붙여요. 브리프는 시작할 때마다 만들어요. 준비 명령이 끝난 뒤 다시 시작한 에이전트의 브리프에서는 준비 명령 문단만 빠지고, 복사하지 못한 파일 목록은 앱이 켜져 있는 동안 그 절에 남아요(목록이 없으면 절도 없어요). 앱을 다시 켜면 목록도 없어요.
- 프런트:
  - `setupTabs.ts` `useSetupTabs`(App, 메인 창): `prep://setup`을 받아 `store.addSetupTab(root, { kind: "term", id, cwd, name: "준비 · <이름>", setup: true })`. `addSetupTab`은 그 프로젝트를 보여 주는 묶음이 있으면 그 탭 목록에, 없으면 프로젝트가 기억한 탭(`parked`)에 고정 탭으로 더하고, 보이는 것(`term`, `path`)은 바꾸지 않아요.
  - `TermView.tsx`: `setup` 탭은 셸을 띄우지 않고 `ipc.prepTerm`으로 그 터미널에 붙어요. 이미 끝났으면 끝난 모양을 보여요. 없으면(앱을 다시 켰음) 탭을 닫아요. `pty://exit`가 와도 닫지 않고 끝난 모양을 보여요.
  - `XTerm.tsx`: 터미널이 화면에 없으면(`offsetParent` 없음) 시작한 뒤 포커스를 가져가지 않아요. 뒤에서 붙는 준비 탭이 입력 중인 키보드를 뺏지 않게 하려는 거예요.
  - `ipc.projectPrep(root)`, `ipc.setProjectPrep(root, { copyFiles?, setupCommand? })`, 타입 `ProjectPrep`(types.ts).
  - `settings/ProjectsSection.tsx` `PrepRows`: 처음에 읽어 오고, 칸마다 blur에서 저장(Enter는 blur, 한글 조합 중 Enter는 무시). "복사할 파일"은 `settings/prepText.ts`의 `parseCopyFiles`(쉼표로 나눔, 공백·빈 것·겹침 제거) / `copyFilesText`(", "로 이음) / `copyFilesChanged`로 바뀐 것만 보내요. `scripts/prep-check.ts`가 `npm test`에서 확인해요.
  - CSS: `.set-prep`, `.set-prep-title`(styles.css).

## 제약과 알려진 문제

- 실행 확인(2026-11-24): 개발 빌드를 WebView2 원격 디버깅으로 띄워 페이지 안에서 버튼을 누르고 결과 글자를 읽어 돌렸어요. 화면을 눈으로 보지는 않았어요. 새 프로젝트(`.gitignore`에 `.env*`, 루트에 `.env`·`.env.local`)에 준비 명령 `echo prep-ok> prep-marker.txt`를 두고, 프로젝트 폴더 에이전트가 `maestro worktree create`로 에이전트를 만들게 했어요(모델 haiku). 에이전트 폴더에 `.env`·`.env.local`이 같은 내용으로 복사됐고, 준비 명령이 `prep-marker.txt`를 만들었고, `setup-logs/agent-2.log`에 명령과 "[maestro] 종료 코드 0"이 남았고, 에이전트 폴더의 `git status`는 무시된 파일 셋뿐이었어요. 준비 끝 메모 "[maestro] 준비 명령이 끝났어요: … (종료 코드 0). 로그: …"는 프로젝트 폴더 에이전트가 준 첫 지시와 한 메시지로 에이전트에게 갔어요.
- (고침, 2026-11-24) 위 실행에서는 새 프로젝트의 에이전트가 폴더 신뢰 확인에서 멈췄어요. 첫 지시는 보관되고, 프로젝트 폴더 에이전트의 `worktree create` 답에 "그 워크트리는 폴더 신뢰 확인이 먼저 필요해요 (Maestro 화면에서 확인)"가 왔고, 사용자가 화면에서 신뢰를 누르면 보관된 지시(와 준비 끝 메모)가 그때 갔어요. 신뢰가 에이전트마다라서 에이전트를 만들 때마다 한 번씩 눌러야 했어요. 이제 신뢰는 프로젝트마다 하나이고, 새 프로젝트는 처음부터 신뢰한 것이라 에이전트도 묻지 않아요. 클론하거나 열어 온 프로젝트는 처음 한 번 묻고, 그 "예"가 그때 기다리던 같은 프로젝트의 에이전트(채팅 런타임)도 함께 풀어 보관된 지시와 준비 끝 메모가 가요. 묻는 동안 프로젝트 폴더 에이전트가 받는 답은 "그 워크트리는 프로젝트 신뢰 확인이 먼저 필요해요 (사용자가 Maestro 화면에서 신뢰하면 이어서 가요)"예요. 고친 흐름은 이 문서를 쓸 때 앱에서 다시 돌려 확인 안 됨이에요. → [채팅 런타임](../agents/chat-runtime.md)
- 준비 명령의 기록(브리프 절, 메모를 보낼지)은 앱 메모리에만 있어요. 준비 명령이 도는 중에 앱을 끄면 터미널과 함께 끝나고 메모는 오지 않으며, 에이전트의 다음 브리프에도 그 절이 없어요. 다시 켜면 "준비" 탭은 닫혀요(터미널을 남겨 두지 않아요).
- 준비 명령으로 서버를 띄워 두는 용도는 맞지 않아요. 준비 터미널을 닫거나 폐기하면 프로세스 트리째 끝나요.
- 복사는 만들 때 한 번이에요. 나중에 프로젝트 폴더의 `.env`를 바꿔도 이미 있는 워크트리에는 가지 않아요.
- 쉼표로 나누므로 이름에 쉼표가 든 파일은 화면에서 쓸 수 없어요. `:`가 든 이름도 쓸 수 없어요(Windows의 드라이브·스트림 때문에 모든 OS에서 막았어요).
- 준비 명령은 에이전트가 쓰는 `MAESTRO_*` 환경 변수와 `maestro` CLI 경로를 받지 않아요.
- Orca의 `orca.yaml`에서 읽는 것은 `scripts.setup`뿐이에요. `scripts.archive`(폐기 전에 돌리기), `defaultTabs`(기본 터미널 탭), `worktree.sharedDirectories`(`node_modules` 같은 폴더를 링크로 같이 쓰기), `issueCommand`, `setupAgentStartupPolicy`(준비가 끝날 때까지 에이전트를 기다리게 하기)는 아직 읽지 않아요. 에이전트는 늘 바로 시작하고 브리프로 기다리라는 말을 들어요.
- Orca의 설정 화면에 있는 "공유 명령과 로컬 명령 둘 다 돌리기"는 없어요. 로컬 명령이 있으면 그것만 돌아요.
- orca.yaml 스크립트를 신뢰 전이라 건너뛴 것은 에이전트 브리프에만 있어요. 화면에는 따로 알리지 않아요.
- YAML은 작은 파서로 읽어서, 흐름 형식(`scripts: {setup: …}`), 앵커(`&`, `*`), 여러 줄 보통 글은 읽지 않아요(준비가 없는 것으로 쳐요).
- Windows의 실행 파일은 `call`로 줄마다 돌려서, `if`·`for`로 시작하는 줄이나 괄호로 묶은 여러 줄 블록은 돌지 않아요(Orca와 같아요). OEM 코드 페이지에 없는 글자(이모지 등)는 `?`로 바뀌어요.
- 새 워크트리에서 무시되지 않는 파일은 복사하지 않아요. 에이전트에게 필요한 로컬 파일은 프로젝트의 `.gitignore`에 넣어 **커밋**하거나(새 워크트리는 커밋된 `.gitignore`를 따라서, 프로젝트 폴더에서 커밋하지 않은 수정은 쓰이지 않아요) `.git/info/exclude`에 넣어야 복사돼요.
- 워크트리 쪽 링크 검사는 복사할 때 한 번이에요. 검사와 쓰기 사이에 누가 폴더를 링크로 바꾸는 경우는 막지 않아요.
- 형식 버전을 올리지 않아서, 이 기능 전의 Maestro(같은 `~/.maestro`를 쓰는 개발 빌드나 되돌린 버전)가 병합 방식을 바꾸면 `project.json`을 다시 쓰면서 두 설정이 빠져요. 그 뒤로는 기본값(`.env*`, 준비 명령 없음)으로 읽혀요.
- 화면에서 확인하지 않았어요(설정 줄의 모양, 실제 `npm install` 실행, "준비" 탭이 붙는 모양과 끝난 막대, 탭을 닫아 멈추기). 실행 파일 규칙(실패한 줄에서 멈춤, 종료 코드)은 단위 시험에서 cmd·bash로 실제로 돌려 확인했어요. PTY 안에서 돈 적은 없어요(2026-12-01).

## 결정 기록

- 2026-12-01 (사용자: Orca와 비교한 목록의 6번을 고르며 "셋업 맞추기"): Orca 저장소가 설정 없이 그대로 준비되게 했어요. `orca.yaml`의 `scripts.setup`과 `.worktreeinclude`를 읽고, 준비 명령을 숨은 프로세스 대신 보이는 "준비" 터미널 탭에서 돌려요.
  - 고르는 순서(로컬 명령이 있으면 그것만, 없으면 저장소의 것)와 실행 파일(줄마다 `call` 후 실패하면 멈춤, bash `set -e`), 환경 변수(`ORCA_*`)는 Orca 코드를 따라 했어요. Orca용으로 쓴 스크립트가 같은 결과를 내야 옮겨 와도 어색하지 않아요.
  - 저장소의 스크립트는 프로젝트를 신뢰한 뒤에만 돌려요. 클론한 저장소의 코드를 사용자가 모르게 돌리지 않으려는 거예요. Orca는 처음 한 번 묻는데, Maestro에는 이미 프로젝트 신뢰("신뢰하고 시작")가 있어서 그것을 같은 뜻으로 썼어요. 그래서 처음 신뢰를 누르기 전에 만든 첫 워크트리는 준비 없이 시작해요.
  - 터미널은 새 길을 만들지 않고 터미널 탭과 같은 `term:<id>` PTY로 띄웠어요. 닫기, 폐기, 앱 종료가 터미널 탭 규칙을 그대로 따라요. 종료 코드는 그동안 이벤트로만 나가서, 런타임에 적어 두는 자리(`Runtime::exit_code`)를 더했어요.
  - 로그 파일은 남겼어요. 실패 메모가 로그 경로와 끝 15줄을 주는데, 이제 출력이 터미널로 가서 끝날 때 화면 글을 로그로 옮겨요.
  - Windows 실행 파일을 OEM 코드 페이지로 쓰는 쪽을 골랐어요. 아래 11-24 기록처럼 `chcp 65001`은 준비가 띄우는 프로그램의 출력 방식까지 바꿔요. 터미널(ConPTY)은 콘솔 코드 페이지 그대로의 출력을 바르게 보여 주므로, 실행 파일만 그 코드 페이지로 맞췄어요. 그래서 예전의 OEM으로 로그 읽기(`decode_log`)는 뺐어요.
  - `.worktreeinclude`는 Orca처럼 경로 그대로만 읽어요. 패턴은 "복사할 파일"이 이미 맡고 있어요. Orca는 폴더를 통째로 복사하지만 Maestro는 같은 500개 한도를 둬요. 큰 폴더(`node_modules`)는 Orca도 복사 대신 `sharedDirectories` 링크를 권해서, 그것은 다음 일로 남겼어요.

- 2026-11-24 (사용자: 위 실행에서 새 프로젝트의 에이전트가 모두 신뢰 확인에서 멈춘 뒤 "방법 찾아봐", 제안 뒤 "응, 고쳐줘"): 에이전트마다 신뢰를 묻던 것을 프로젝트마다 한 번으로 바꿨어요. Claude Code가 신뢰를 저장소마다 두고 워크트리는 원래 저장소의 신뢰를 쓰는 것에 맞춘 거예요. 새 프로젝트는 안의 것을 모두 Maestro가 만들어서 처음부터 신뢰해요. 신뢰는 Maestro의 `project.json`에 두고 Claude Code의 설정은 쓰지 않아요. → [채팅 런타임](../agents/chat-runtime.md)
- 2026-11-24: 새 워크트리에는 git이 추적하는 파일만 있어서 에이전트가 `.env`도 의존성도 없이 시작했어요. 에이전트가 설치부터 하거나 환경 변수가 없어 실패하지 않게, 만들 때 채워 줘요. 기본값은 복사 `.env*`, 준비 명령 없음이라 설정하지 않은 프로젝트에서는 `.env*` 복사 말고 달라지는 게 없어요.
- 2026-11-24: "준비 명령이 돌고 있다"는 첫 메모나 첫 지시 대신 **브리프**에 넣었어요. 시작하자마자 메모를 붙여 넣으면 사용자가 아무 말도 하지 않았는데 턴이 하나 돌고(평범하게 쓰는 길에 의식이 생겨요), 사용자의 첫 글에 덧붙이면 사용자 글을 고치게 돼요. 브리프는 그 에이전트가 시작할 때 읽고 다시 시작하면 사라져서, 도는 동안에만 말하는 데 맞아요. 끝났다는 소식은 그때 일어난 일이라 메모로 보내요.
- 2026-11-24: 복사하지 못한 파일도 같은 이유로 메모가 아니라 브리프에 넣었어요. 준비 명령이 없으면 끝 메모도 없어서, 실패를 알릴 자리가 브리프뿐이에요.
- 2026-11-24: 무시되지 않는 미추적 파일도 복사해요(작업 지시: "무시되거나 추적하지 않는 로컬 파일"). 대신 그런 파일은 브리프에서 이름을 대고 커밋하지 말라고 해요. 프로젝트 폴더에서는 사용자가 지켜보지만, 에이전트는 `git add -A`를 자주 써서 `.gitignore`에 빠진 `.env`가 에이전트 브랜치에 커밋되고 PR 모드면 원격에 올라갈 수 있어요. 무시된 파일만 복사하는 안은 작업 지시와 달라서 고르지 않았어요.
- 2026-11-24: 패턴은 칸 하나 안의 `*`만 둬요. 폴더를 건너는 `**`나 gitignore 문법은 찾는 범위가 커지고(큰 `node_modules`를 다 돌 수 있어요) 프로젝트 밖으로 나가는 경우를 막기 어려워요. 찾는 범위가 패턴의 깊이로 정해져요.
- 2026-11-24: 추적 여부는 경로를 찾은 뒤 `git ls-files`로 물어요. git의 pathspec `*`는 폴더를 건너서 맞아 위 규칙과 달라서, 맞추기는 직접 하고 git에는 그 경로만 `--literal-pathspecs`로 물어요.
- 2026-11-24: 준비 명령을 폐기 때 멈춰요. Windows에서는 `npm install`이 잡은 파일 때문에 폴더 지우기가 실패하고, 지운 폴더에서 30분 돌 수도 있어서예요.
- 2026-11-24 (리뷰 반영): 위의 "무시되지 않는 미추적 파일도 복사한다"를 뒤집어, **새 워크트리에서 git이 무시하는 파일만** 복사해요. 무시되지 않는 복사본은 워크트리의 `git status`에 변경으로 보여서 세 가지가 깨졌어요. (1) 에이전트 시작이 실패했을 때의 `Clean` 지우기가 거절되고 그 오류가 버려져, 워크트리·브랜치·복사한 비밀 파일이 고아로 남았어요. (2) 손대지 않은 에이전트도 폐기할 때마다 보관/버리기를 물었어요. (3) 그 두 선택 모두 `snapshot`(`git add -A`)이 그 파일을 커밋했어요. `보관`이면 에이전트 브랜치에 들어가 병합·푸시될 수 있어요. 브리프의 "커밋하지 마세요"로는 Maestro 자신의 커밋을 막지 못해요. 버린 대안: 시작 실패 때만 복사본을 지우기((1)만 고쳐요), 복사한 경로를 `.git/info/exclude`에 넣기(모든 워크트리와 프로젝트 폴더가 같이 쓰는 파일이라 사용자의 프로젝트 폴더에서도 그 파일이 무시돼 버려요). 무시 여부는 파일이 생기기 전에 물어야 해서 `ls-files --others` 대신 없는 경로도 받는 `check-ignore`를 써요.
- 2026-11-24 (리뷰 반영): 실패 메모의 로그 끝 줄에서 제어 문자를 빼요. 메모는 PTY 에이전트에게 괄호 붙여 넣기(`ESC[200~ … ESC[201~` + `\r`)로 가서, 설치 스크립트가 일부러 실패하며 `ESC[201~`를 찍으면 붙여 넣기가 끝나고 나머지가 키로 읽혔어요(`\r`은 보내기, `ESC[Z`는 권한 모드 바꾸기). merge.rs `clean_text`, pr.rs와 같은 처리예요.
- 2026-11-24 (리뷰 반영): 복사 대상 쪽 링크도 막아요. 워크트리의 커밋은 프로젝트 폴더와 다를 수 있어서, 그 커밋이 `config`를 링크로 두면 `create_dir_all`과 `create_new`가 링크를 따라 비밀 파일을 워크트리 밖에 썼어요. 대상 폴더를 있는 데까지 `canonicalize`해 워크트리 안인지 보는 쪽을 골랐어요(링크 종류를 가리지 않고, Windows 정션도 걸러요). Unix에서는 파일을 처음부터 원본 권한으로 만들어, 다 쓴 뒤 권한을 옮기기 전 남이 열어 둘 틈을 없앴어요.
- 2026-11-24 (리뷰 반영): 준비 명령이 기록에 트리를 넣기 전에 폐기되면 아무도 멈출 수 없어 30분까지 돌 수 있었어요. 띄우기 전에 한 번 보고, 띄운 뒤 기록이 사라졌으면 바로 멈춰요.
- 2026-11-24 (리뷰 반영, 2026-12-01에 터미널로 옮기며 빠짐): Windows에서 cmd가 파일로 내보내는 자기 메시지는 OEM 코드 페이지(한국어 Windows는 CP949)라 UTF-8로 읽으면 깨졌어요. 가장 흔한 실패(`'npm'은(는) 내부 또는 외부 명령…`)의 설명 줄이 메모에서 사라져서, UTF-8이 아닌 줄만 OEM으로 읽어요. 명령 앞에 `chcp 65001`을 붙이는 안은 사용자 명령이 띄우는 프로그램의 출력 방식까지 바꿔서 고르지 않았어요.
