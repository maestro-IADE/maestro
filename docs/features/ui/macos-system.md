---
title: macOS 시스템 연동 (메뉴 막대, PATH, 휴지통)
area: ui
status: partial
files: [src-tauri/src/macmenu.rs, src-tauri/src/main.rs, src-tauri/src/fileops.rs, src-tauri/Info.plist]
related: [features/ui/macos.md, features/ui/window-frame.md, features/editor/file-explorer.md, features/agents/cli-install.md]
updated: 2026-12-11
---

# macOS 시스템 연동 (메뉴 막대, PATH, 휴지통)

## 요약

macOS에서 앱이 운영체제와 맞물리는 세 곳이에요(이슈 #68). 메뉴 막대는 Mac 앱의 기본 메뉴(앱·편집·보기·윈도우)라서 ⌘C, ⌘V, ⌘Q 같은 키가 돼요. PATH는 Finder에서 연 앱도 터미널과 같은 PATH를 써요. 파일 지우기는 Finder 휴지통으로 가요. 실제 Mac에서는 아직 확인하지 않았어요. 코드는 PR의 macOS CI가 컴파일·시험해요.

## 동작

### 메뉴 막대

| 메뉴 | 항목 |
| --- | --- |
| Maestro | Maestro에 관하여, 서비스, Maestro 가리기(⌘H), 기타 가리기(⌥⌘H), 모두 보기, Maestro 종료(⌘Q) |
| 편집 | 실행 취소(⌘Z), 실행 복귀(⇧⌘Z), 오려두기(⌘X), 복사하기(⌘C), 붙여넣기(⌘V), 전체 선택(⌘A) |
| 보기 | 전체 화면 시작(⌃⌘F) |
| 윈도우 | 최소화(⌘M), 확대/축소, 윈도우 닫기(⌘W: 분리 창만 닫아요) |

- **Maestro 종료(⌘Q)**: 메인 창 닫기와 같아요. 일하는 에이전트가 있으면 "일하는 에이전트가 있어요"를 먼저 물어요. → [창 프레임](window-frame.md) "끄기 전 확인"
- **윈도우 닫기(⌘W)**: 분리 창(`ws-N`)에서는 그 창을 닫아요. 메인 창에서는 아무것도 하지 않아요. 메인 창을 닫으면 앱이 꺼지기 때문이에요.
- Windows와 Linux에는 메뉴 막대가 없어요(앱이 그리는 막대만 있어요).

### PATH

Finder나 Dock에서 연 앱은 PATH가 짧아요(`/usr/bin:/bin:/usr/sbin:/sbin`). 그래서 앱은 시작할 때 셸에 PATH를 물어서 써요.

1. 사용자의 셸(`$SHELL`)에 `-ilc`로 물어요(10초까지). 셸은 이때 `MAESTRO_SHELL_PROBE=1`을 받아요.
2. 그 셸이 답하지 못하면(없음, 실패, 시간 넘김) 운영체제 기본 셸에 물어요(macOS는 `/bin/zsh`, Linux는 `/bin/bash`, 3초까지). nu, csh, tcsh, xonsh, elvish, pwsh는 문법이 달라서 처음부터 건너뛰고 기본 셸에 물어요. fish는 물어봐요.
3. 받은 PATH(다 실패하면 원래 PATH) 끝에 흔한 설치 폴더 가운데 있는 것을 붙여요: `/opt/homebrew/bin`, `/opt/homebrew/sbin`, `/usr/local/bin`, `~/.local/bin`, `~/.cargo/bin`, `~/.bun/bin`, `~/.volta/bin`, `~/.deno/bin`, `~/.npm-global/bin`, `~/bin`. 이미 있는 폴더는 다시 붙이지 않고, 사용자 순서가 앞에 남아요.

### 휴지통

- 먼저 Finder에게 휴지통으로 옮겨 달라고 해요. 그러면 Finder의 "되돌려 놓기"가 돼요. 처음 한 번 macOS가 "Maestro가 Finder를 제어하려고 해요"를 물어요(Info.plist의 설명 글이 보여요).
- 사용자가 거부했거나 Finder가 못 하면 `NSFileManager`의 휴지통 옮기기로 같은 휴지통에 넣어요. 이 경로는 권한이 필요 없고, Finder의 "되돌려 놓기"만 안 돼요.
- 영구 삭제는 하지 않아요. 둘 다 안 되면 오류를 보여요.

## 구현

- 메뉴: `src-tauri/src/macmenu.rs`. `spec(app_name)`이 메뉴를 데이터(제목과 `Item` 목록)로 만들어요. 그래서 모든 OS에서 시험돼요. `build`가 이 데이터로 Tauri 메뉴를 만들고, `on_event`가 `QUIT_ID`를 받으면 메인 창을 `close()`로 닫아요. `CLOSE_ID`를 받으면 포커스된 창이 `closes_on_cmd_w`(라벨이 `ws-`로 시작)일 때만 닫아요. `main.rs`의 `main`에서 `if cfg!(target_os = "macos")`일 때만 `.menu(...)`와 `.on_menu_event(...)`를 달아요. 컴파일은 모든 OS에서 돼요.
- PATH: `main.rs`의 `use_shell_path`(`#[cfg(not(windows))]`), `probe_shells`, `with_known_dirs`, `login_shell_path`, `marked_path`. 시험: `probe_shells_skip_foreign_syntax_and_end_with_the_default`, `known_dirs_are_added_after_the_users_path`, `login_shell_probe_is_bounded`(unix만).
- 휴지통: `fileops.rs`의 `to_trash`(macOS), `finder_delete_script`(AppleScript 문자열 따옴표 처리, 모든 OS에서 시험), `file_manager_trash`(objc2 `msg_send!`로 `trashItemAtURL:resultingItemURL:error:`). `src-tauri/Info.plist`의 `NSAppleEventsUsageDescription`은 tauri-codegen이 앱의 Info.plist에 합쳐요.

## 제약

- 실제 Mac에서 돌려 보지 않았어요. `file_manager_trash`의 objc2 호출은 macOS CI의 컴파일만 거쳐요.
- 서명할 때 hardened runtime을 쓰면 Finder를 제어하는 데 `com.apple.security.automation.apple-events` 권한(entitlement)이 필요해요. 이 권한이 없으면 Finder 경로가 거부되고, `NSFileManager` 경로로 넘어가요(→ #44 서명).
- PATH의 흔한 폴더에 nvm(`~/.nvm/versions/node/*/bin`)은 없어요. nvm은 셸 rc에서 설정되니 1·2단계에서 받아요.
- 메뉴에 "설정…"(⌘,)은 넣지 않았어요. ⌘,는 앱의 단축키 표가 이미 받아서, 메뉴에도 넣으면 두 번 열려요.

## 결정 기록

- 2026-12-11: 메뉴는 Tauri 기본 메뉴(`enable_macos_default_menu`, 원래 켜져 있음)를 쓰지 않고 직접 만들어요. 기본 메뉴의 종료는 NSApp `terminate`라서, 일하는 에이전트를 묻는 창 닫기 확인을 건너뛰고 앱을 바로 꺼요. 종료만 앱의 항목으로 바꾸고 나머지는 기본 메뉴와 같은 macOS 항목이에요. 항목 이름은 macOS 한국어 메뉴의 말을 따랐어요.
- 2026-12-11 (리뷰): 윈도우 닫기(⌘W)도 앱의 항목으로 바꿨어요. 기본 항목(`close_window`)은 메인 창을 닫아서, 쉬는 에이전트만 있으면 묻지 않고 앱이 꺼졌어요. 탭이 있는 앱이라 "탭 닫기"로 ⌘W를 누르기 쉬워요. 그래서 메인 창에서는 전처럼 아무 일도 하지 않고, 분리 창만 닫아요. 숨기기(hide)는 고르지 않았어요. 창이 사라졌다가 Dock을 눌러야 돌아오면 더 헷갈려요.
- 2026-12-11: 메뉴를 다는 분기는 `#[cfg]`가 아니라 `cfg!`예요. Windows에서도 같은 코드가 컴파일되고 시험돼요.
- 2026-12-11: 휴지통은 Finder를 먼저 쓰고, 안 되면 `NSFileManager`로 넘어가요. `NSFileManager`만 쓰면 권한은 필요 없지만 "되돌려 놓기"가 안 돼요. Finder만 쓰면 권한을 거부했을 때 지우기가 아예 안 돼요.
- 2026-12-11: PATH 확인이 실패해도 흔한 설치 폴더를 붙여요. Homebrew로 깐 `node`나 `git`을 못 찾는 것이 Finder로 연 앱의 가장 흔한 문제라서, 셸 rc가 망가져도 찾게 했어요. 끝에 붙이므로 사용자의 순서를 바꾸지 않아요.
