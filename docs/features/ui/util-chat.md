---
title: 유틸 채팅 (Maestro를 조작하는 도우미)
area: ui
status: in-progress
files: [src/UtilChat.tsx, src/nodes/AgentNode.tsx, src-tauri/src/agent.rs, src/settingsBridge.ts, src/UtilPanel.tsx, src/termList.ts, src/main.tsx, src-tauri/src/app_routes.rs, src-tauri/src/app_settings.rs, src-tauri/src/control.rs, src-tauri/src/main.rs]
related: [features/ui/util-panel.md, features/orchestration/maestro-cli.md, features/ui/settings-dialog.md, features/ui/themes-and-motion.md]
updated: 2026-12-11
---

# 유틸 채팅

## 요약

유틸 패널의 "채팅" 탭(`MessageSquare`, 작업 탭 오른쪽)이에요. Maestro 자체를 조작하는 도우미 에이전트와 나누는 사이드 채팅이에요. "밝은 테마로 바꾸고 싶은데?"라고 하면 도우미가 `maestro settings set theme light`를 돌려 테마가 바로 바뀌어요. 코드는 고치지 않아요. 보조 도구일 뿐이라 다른 기능은 이것에 기대지 않아요. (이슈 #40)

## 동작

- **하나만:** 앱에 하나예요(프로젝트마다가 아님). 어느 워크트리가 화면에 있어도 같은 도우미예요. 탭을 처음 열 때 시작하고, 다른 탭으로 가도 숨겨진 채 계속 돌아요.
- **에이전트:** 다른 에이전트와 같은 진짜 에이전트예요. 화면은 에이전트 채팅 화면(`AgentPanel`, 전체 화면 탭과 같음)이고, 채팅 ↔ 터미널 전환도 똑같이 돼요. 에이전트 메뉴(⋯: 폐기, 병합, 포크…)는 없어요(`bare`).
  - 처음 열 때 설정의 기본 에이전트로 만들어요: `defaultAgentOf`(기본 에이전트를 쓸 수 없으면 쓸 수 있는 첫 에이전트), 그 에이전트의 모델 `agentModels`, 권한 `defaultPermission`(그 에이전트가 못 받으면 `permissionFor`).
  - 폴더는 Maestro 소유 `~/.maestro/assistant`예요. 프로젝트도 워크트리도 git도 아니에요. `assistant_ensure`가 그 폴더를 "프로젝트이자 폴더"로 보고 메타(`~/.maestro/projects/assistant_<해시>/agents/maestro.json`, role `assistant`, 이름 "도우미")를 처음 한 번 써요. 그 뒤로는 그 메타를 그대로 써요. 도우미가 꺼져 있을 때 기본 에이전트가 바뀌었으면 새 에이전트로 바꿔요(대화는 새로 시작).
  - 안내(브리프)는 `agent::system_brief`가 role `assistant`일 때 `app_routes::BRIEF`만 줘요(워크트리·캔버스 안내 없이).
  - 창의 스토어에 그 에이전트 카드를 넣어(`upsert`) 상태·답이 다른 에이전트처럼 흘러요. 사이드바에는 안 나와요(등록된 프로젝트가 아니라서). 확인할 일 항목이나 알림에서 도우미를 열면(`select`) 화면을 그 폴더로 바꾸지 않고 유틸 패널의 채팅 탭을 열어요(`setAssistantPath`).
- **쓸 에이전트가 없을 때:** 설치되어 쓸 수 있는 에이전트가 하나도 없으면 "도우미가 쓸 에이전트가 없어요" 안내와 [에이전트 설정] [다시 확인]이 떠요. 에이전트가 떴는데 시작에 실패하면(로그인 등) 채팅 화면의 오류 줄과 [다시 시도]가 그대로 보여요.
- **⋯ 메뉴:** 채팅 탭에서는 위치만 있어요. +는 없어요.

## 명령 (앱 범위)

프로젝트 없이 되는 명령이에요. 모든 에이전트가 쓸 수 있고, 도우미는 이것만 써요(다른 명령은 "이 채팅에서는 앱 명령만 써요"로 막혀요).

- `maestro settings get [키]`: 지금 값. 창이 바뀔 때마다 Rust에 사본을 보내고(`settings_mirror`) 그걸 읽어요.
- `maestro settings set <키> <값>`: 레지스트리로 값을 확인하고 `maestro://settings-set`을 창에 보내요. 창이 `useSettings`에 바로 넣어 화면에 보여요. `--key`/`--value` 플래그도 돼요.
- `maestro settings --help`: 키마다 한 줄(허용 값 · 설명). `theme`에는 내 팔레트 이름을 줘도 돼요(`custom:<id>`로 바꿔요).
- 레지스트리 밖 설정: `maestro settings model <에이전트> [모델]`(에이전트별 기본 모델, 모델 없이: CLI 기본), `maestro settings palette list`(내 팔레트 이름과 theme 값), `maestro settings project-icon <프로젝트> --color #rrggbb | --image <파일> | --clear true`. 맵 전체(`agentModels`, `projectIcons`)를 고쳐 같은 `maestro://settings-set`으로 보내요.
- `maestro project list`, `maestro project open <이름|폴더>`: 프로젝트를 화면에 열어요(`maestro://open-project`).
- `maestro agent list [--project 이름]`, `maestro agent open <이름|브랜치> [--project 이름]`: 에이전트를 화면에 열어요(`maestro://open-agent`). 폴더가 옮겨졌거나 사라진 프로젝트는 건너뛰어요(`--project`로 그 프로젝트를 고르면 오류).
- `maestro agent create`는 도우미만 써요(프로젝트 에이전트는 자기 권한을 넘지 않는 `worktree create`). `defaultAgent`·`defaultPermission`·`defaultAuto`의 `settings set`도 도우미만 해요(`app_settings::only_assistant`): 프로젝트 에이전트가 뒤에 만들어질 에이전트의 권한을 올리지 못하게.
- `maestro agent create --project 이름 --name 이름 [--agent] [--model] [--description] [--prompt 첫 지시] [--open false]`: 새 워크트리와 에이전트를 만들고 화면에 열어요. 에이전트·모델·권한은 설정의 기본값이고, 브랜치는 `<에이전트>-N`, 기준은 프로젝트의 기준 브랜치예요(`worktree create`와 같은 `create_worktree`).
- `maestro view open <settings[/섹션]|tasks|docs|playbooks> [--project 이름]`: 설정(섹션), 작업 보드(그 프로젝트 또는 화면의 프로젝트), Maestro 문서·플레이북을 열어요(`maestro://open-view`).
- 띄어쓰기가 든 위치 인자(`project open "My App"`)도 한 단어예요: CLI가 요청 줄에 실을 때 공백·`%`·`?`·`#`를 `%XX`로 바꾸고 서버가 되돌려요(`util::unescape_route`).

## 설정 키 레지스트리

`src-tauri/src/app_settings.rs`. 키는 `src/settings.ts`의 `Prefs` 필드 이름 그대로예요(음성은 `voice.*`, 아래). `Kind`는 `Choice(값들)`, `Bool`, `Number(값들)`, `Text`(아무 글, 비어도 돼요), `Agent`(auto 또는 카탈로그의 에이전트 id). 설정 페이지마다 `const` 블록(LOOK, CANVAS, CHAT, AGENTS, EDITOR, VOICE)이 있고 `all()`이 이어 붙여요. 새 기능은 자기 블록을 따로 두고 `all()`에 한 줄 더해요. VOICE 블록의 `voice.*` 키는 `settingsBridge.ts`가 음성 저장소(`maestro.voice`)로 보내고(`applyVoiceSetting`), 사본에도 합쳐 보내요(`voiceMirror`). → [음성 입력](voice-input.md)

## 결정 기록

- 2026-12-11: 홈 프로젝트가 아니라 유틸 패널의 사이드 채팅(이슈 #40 Decided).
- 2026-12-11: 설정은 창(zustand, localStorage)에 있어서 `set`은 이벤트로 창에 넘기고, `get`은 창이 보낸 사본을 읽어요. 설정 저장소를 Rust로 옮기는 것보다 작고 되돌리기 쉬워요.
- 2026-12-11: 앱 범위 명령은 `control::handle`에서 `locate`(호출자 폴더 → 프로젝트) 전에 `app_routes::handle`이 먼저 받아요. 그래서 프로젝트 밖 폴더의 도우미도 막히지 않아요. 토큰은 다른 에이전트처럼 폴더별 `agent_token`이에요.
- 2026-12-11: 첫 판의 채팅 화면은 도우미 CLI의 터미널(XTerm)이에요. 에이전트 채팅 화면(AgentFull)은 프로젝트·메타 파일에 묶여 있어 다음 단계로 남겨요.
- 2026-12-11: 안내는 시스템 프롬프트 대신 폴더의 `CLAUDE.md`/`AGENTS.md`예요. 어느 에이전트 CLI든 따로 손대지 않고 읽어요.
- 2026-12-11: 테마는 내장 id 말고 `custom:<id>`(내 팔레트)도 받아요. 없는 팔레트면 창이 기본 테마로 돌아가요.

- 2026-12-11 (리뷰): 도우미는 Claude Code로 고정해요. `preview()`는 실행 파일 이름으로 시작하고, Codex·ACP는 서버 명령이라서요.
- 2026-12-11 (리뷰): 위치 인자는 CLI에서 퍼센트 인코딩해요. BRIEF와 help의 위치 인자 형태를 그대로 쓸 수 있어요.

- 2026-12-11 (2부): 채팅 탭을 터미널에서 진짜 에이전트의 채팅 화면으로 바꿨어요. 런타임이 에이전트마다 다른 시작 방식을 맡으니, 도우미도 Claude Code 고정이 아니라 설정의 기본 에이전트로 돌아요.
- 2026-12-11 (2부): 도우미의 메타는 assistant 폴더를 프로젝트 루트로 둔 `files()` 규칙을 그대로 써요. 따로 저장 자리를 만드는 것보다 작아요.
- 2026-12-11 (2부): `settings set`의 값은 키 뒤의 글자 전부예요(`set_args`, `/`와 끝의 `/`도 그대로). 테스트가 있어요.
- 2026-12-11 (2부): 팔레트는 고르기(theme)와 목록만 명령으로 둬요. 팔레트 만들기·고치기는 설정 화면에 남겨요(색 세 개를 고르는 편집기라 말로 하기 어려워요).

- 2026-12-11 (리뷰): 사용자가 시키는 도우미는 사용자 손과 같아서 기본값을 따르지만, 프로젝트 에이전트가 같은 명령으로 권한을 넓히지 못하게 `agent create`와 기본 에이전트·권한 바꾸기를 도우미에게만 열어요.

## 남은 일

- 팝아웃 창에서는 도우미 경로를 몰라서, 그 창의 확인할 일에서 도우미 항목을 누르면 탭이 하나 더해질 수 있어요(드문 경우).

- 팔레트 만들기·고치기, 단축키 바꾸기 같은 편집기형 설정의 명령.
- 도우미의 답이 확인할 일(attention)과 OS 알림에 다른 에이전트처럼 잡혀요. 따로 거를지는 써 보고 정해요.
