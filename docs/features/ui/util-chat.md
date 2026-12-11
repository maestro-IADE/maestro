---
title: 유틸 채팅 (Maestro를 조작하는 도우미)
area: ui
status: in-progress
files: [src/UtilChat.tsx, src/settingsBridge.ts, src/UtilPanel.tsx, src/termList.ts, src/main.tsx, src-tauri/src/app_routes.rs, src-tauri/src/app_settings.rs, src-tauri/src/control.rs, src-tauri/src/main.rs]
related: [features/ui/util-panel.md, features/orchestration/maestro-cli.md, features/ui/settings-dialog.md, features/ui/themes-and-motion.md]
updated: 2026-12-11
---

# 유틸 채팅

## 요약

유틸 패널의 "채팅" 탭(`MessageSquare`, 작업 탭 오른쪽)이에요. Maestro 자체를 조작하는 도우미 에이전트와 나누는 사이드 채팅이에요. "밝은 테마로 바꾸고 싶은데?"라고 하면 도우미가 `maestro settings set theme light`를 돌려 테마가 바로 바뀌어요. 코드는 고치지 않아요. 보조 도구일 뿐이라 다른 기능은 이것에 기대지 않아요. (이슈 #40)

## 동작

- **하나만:** 앱에 하나예요(프로젝트마다가 아님). 어느 워크트리가 화면에 있어도 같은 도우미예요. 탭을 처음 열 때 시작하고, 다른 탭으로 가도 숨겨진 채 계속 돌아요.
- **에이전트:** Claude Code를 Maestro 소유 폴더 `~/.maestro/assistant`에서 터미널로 띄워요(권한 `defaultPermission`, 기본 에이전트가 Claude Code면 그 모델 `agentModels`). 다른 기본 에이전트(Codex, ACP 에이전트)는 실행 줄이 채팅 런타임용 서버라 터미널에 대화형 CLI가 뜨지 않아서 Claude Code로 대신해요. 프로젝트도 워크트리도 git도 아니에요. 시작할 때마다 그 폴더에 `CLAUDE.md`와 `AGENTS.md`(같은 내용, `app_routes::BRIEF`)를 써서 무엇을 위한 에이전트인지와 쓸 수 있는 명령을 알려요.
- **끝나면:** "도우미가 끝났어요 · 다시 시작" 줄이 떠요.
- **⋯ 메뉴:** 채팅 탭에서는 위치만 있어요. +는 없어요.

## 명령 (앱 범위)

프로젝트 없이 되는 명령이에요. 모든 에이전트가 쓸 수 있고, 도우미는 이것만 써요(다른 명령은 "이 채팅에서는 앱 명령만 써요"로 막혀요).

- `maestro settings get [키]`: 지금 값. 창이 바뀔 때마다 Rust에 사본을 보내고(`settings_mirror`) 그걸 읽어요.
- `maestro settings set <키> <값>`: 레지스트리로 값을 확인하고 `maestro://settings-set`을 창에 보내요. 창이 `useSettings`에 바로 넣어 화면에 보여요. `--key`/`--value` 플래그도 돼요.
- `maestro settings --help`: 키마다 한 줄(허용 값 · 설명).
- `maestro project list`, `maestro project open <이름|폴더>`: 프로젝트를 화면에 열어요(`maestro://open-project`).
- `maestro agent list [--project 이름]`, `maestro agent open <이름|브랜치> [--project 이름]`: 에이전트를 화면에 열어요(`maestro://open-agent`). 폴더가 옮겨졌거나 사라진 프로젝트는 건너뛰어요(`--project`로 그 프로젝트를 고르면 오류).
- 띄어쓰기가 든 위치 인자(`project open "My App"`)도 한 단어예요: CLI가 요청 줄에 실을 때 공백·`%`·`?`·`#`를 `%XX`로 바꾸고 서버가 되돌려요(`util::unescape_route`).

## 설정 키 레지스트리

`src-tauri/src/app_settings.rs`. 키는 `src/settings.ts`의 `Prefs` 필드 이름 그대로예요(음성은 `voice.*`, 아래). `Kind`는 `Choice(값들)`, `Bool`, `Number(값들)`, `Text`(아무 글, 비어도 돼요). 설정 페이지마다 `const` 블록(LOOK, CANVAS, CHAT, AGENTS, EDITOR, VOICE)이 있고 `all()`이 이어 붙여요. 새 기능은 자기 블록을 따로 두고 `all()`에 한 줄 더해요. VOICE 블록의 `voice.*` 키는 `settingsBridge.ts`가 음성 저장소(`maestro.voice`)로 보내고(`applyVoiceSetting`), 사본에도 합쳐 보내요(`voiceMirror`). → [음성 입력](voice-input.md)

## 결정 기록

- 2026-12-11: 홈 프로젝트가 아니라 유틸 패널의 사이드 채팅(이슈 #40 Decided).
- 2026-12-11: 설정은 창(zustand, localStorage)에 있어서 `set`은 이벤트로 창에 넘기고, `get`은 창이 보낸 사본을 읽어요. 설정 저장소를 Rust로 옮기는 것보다 작고 되돌리기 쉬워요.
- 2026-12-11: 앱 범위 명령은 `control::handle`에서 `locate`(호출자 폴더 → 프로젝트) 전에 `app_routes::handle`이 먼저 받아요. 그래서 프로젝트 밖 폴더의 도우미도 막히지 않아요. 토큰은 다른 에이전트처럼 폴더별 `agent_token`이에요.
- 2026-12-11: 첫 판의 채팅 화면은 도우미 CLI의 터미널(XTerm)이에요. 에이전트 채팅 화면(AgentFull)은 프로젝트·메타 파일에 묶여 있어 다음 단계로 남겨요.
- 2026-12-11: 안내는 시스템 프롬프트 대신 폴더의 `CLAUDE.md`/`AGENTS.md`예요. 어느 에이전트 CLI든 따로 손대지 않고 읽어요.
- 2026-12-11: 테마는 내장 id 말고 `custom:<id>`(내 팔레트)도 받아요. 없는 팔레트면 창이 기본 테마로 돌아가요.

- 2026-12-11 (리뷰): 도우미는 Claude Code로 고정해요. `preview()`는 실행 파일 이름으로 시작하고, Codex·ACP는 서버 명령이라서요.
- 2026-12-11 (리뷰): 위치 인자는 CLI에서 퍼센트 인코딩해요. BRIEF와 help의 위치 인자 형태를 그대로 쓸 수 있어요.

## 남은 일

- 터미널 대신 Maestro 채팅 화면으로 보이기. 그때 기본 에이전트(Codex 등)도 채팅 런타임으로 쓸 수 있어요.
- 에이전트 만들기, 뷰 열기 같은 다른 UI 동작의 명령.
- 레지스트리에 없는 설정(기본 에이전트, 팔레트 편집, 프로젝트 아이콘 등)의 명령.
