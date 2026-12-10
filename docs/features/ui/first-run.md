---
title: 첫 실행 안내 (설치부터 첫 에이전트까지)
area: ui
status: partial
files: [src/FirstRun.tsx, src/firstRunModel.ts, scripts/first-run-check.ts, src/App.tsx, src/store.ts, src/settings.ts, src/settings/GeneralSection.tsx, src/settings/AgentsSection.tsx, src/styles.css]
related: [features/agents/cli-install.md, features/ui/add-project.md, features/worktrees/create-worktree.md, features/ui/settings-dialog.md]
updated: 2026-12-11
---

# 첫 실행 안내

## 요약

앱을 처음 켜면 "Maestro 시작하기" 창이 떠서 세 단계를 차례로 안내해요: 에이전트(고르고 설치·로그인) → 프로젝트(추가) → 첫 에이전트(만들기). 이미 끝난 단계는 건너뛰고, 아무 단계에서나 닫을 수 있으며, 설정 → 일반 → 첫 실행 안내 "열기"로 다시 열어요.

## 동작

- 켜질 때: CLI 상태를 읽은 뒤 남은 단계가 있고 안내를 한 번도 닫은 적이 없으면 저절로 열려요. 예전의 "CLI가 하나도 없으면 설정 창 열기"를 대신해요.
- 위쪽 단계 줄(1 에이전트 · 2 프로젝트 · 3 첫 에이전트): 끝난 단계는 체크 표시. 누르면 그 단계를 봐요. 화면의 단계가 끝나면 다음 남은 단계로 저절로 넘어가요.
- 에이전트 단계: 이 빌드에서 돌릴 수 있는 에이전트 목록과 상태(준비됨 / 설치 필요 / 버전 낮음 / 로그인 필요). 설치된 것이 있으면 그것, 없으면 Claude Code를 먼저 골라 둬요.
  - 설치 필요·버전 낮음: 설치 명령과 "설치하고 로그인"(설정의 설치 터미널과 같은 것, 앱 안 터미널에서 npm 설치 후 로그인). npm이 없으면 Node.js 안내.
  - 로그인 필요: "터미널에서 로그인".
  - 준비됨이 하나라도 있으면 단계가 끝나요.
- 프로젝트 단계: 폴더 열기 / 저장소 클론 / 새 프로젝트(빈 화면의 버튼과 같은 동작).
- 첫 에이전트 단계: 프로젝트를 고르고(둘 이상일 때) "에이전트 만들기" → 안내 창이 닫히고 그 프로젝트의 새 에이전트 창이 열려요.
- 닫기(×, "나중에", 바깥 클릭, 모두 끝나면 "끝내기"): 다시는 저절로 열리지 않아요. 단, "에이전트 만들기"로 비켜 준 것은 닫은 것으로 치지 않아서, 에이전트를 만들지 않고 끝냈으면 다음 실행에 다시 떠요.

## 구현

- `firstRunModel.ts`(순수): `firstRunDone`(단계별 끝남: 준비된 에이전트, 프로젝트 수 > 0, Maestro가 아닌 에이전트 워크트리 수 > 0), `firstRunStep`(첫 남은 단계), `firstRunAtLaunch`, `firstRunPick`. 테스트 `scripts/first-run-check.ts`(`npm test`).
- `FirstRun.tsx`: `useFirstRunAtLaunch`(App.tsx, 목록과 CLI 상태가 읽힌 뒤 한 번), `FirstRunHost`(store `firstRun`). 설치·로그인은 `settings/AgentsSection.tsx`의 `SetupTerminal`·`InstallHelp`를 내보내서 그대로 써요(키 `setup:<id>`, 종료 코드 0이면 닫히고 상태를 다시 읽음).
- 설정 `firstRunClosed`(maestro.settings): 닫은 적 있음.

## 제약과 알려진 문제

- 실제 새 PC에서 설치 → 로그인 → 첫 에이전트까지 끝까지 해 보지 않았어요(타입 검사와 순수 로직 테스트만).
- Node.js(npm) 자체는 앱이 설치하지 않아요. 없으면 안내만 해요.
- 채팅 런타임(ACP) 설치는 안내에 넣지 않았어요. 자동 모드에서 없으면 터미널(PTY)로 돌기 때문에 첫 에이전트는 동작해요.
- 안내를 닫으면 진행 중인 설치 터미널도 끝나요(설정 창과 같은 규칙).

## 결정 기록

- 2026-12-11 (#67): 새 창이 아니라 메인 창 위 모달로 했어요. 설치 터미널·프로젝트 추가·새 에이전트 창을 모두 그대로 다시 쓸 수 있어서예요.
- 2026-12-11 (#67, 열린 질문 정리): "닫으면 다시 안 뜸"을 한 설정값(`firstRunClosed`)으로만 기억해요. 단계별 진행은 저장하지 않고 매번 실제 상태(CLI, 프로젝트, 에이전트)에서 다시 계산해서, 다시 열면 남은 단계부터 이어져요. 되돌리기 쉬운 가장 단순한 쪽이에요.
- 2026-12-11 (#67): "에이전트 단계 끝남"은 상태가 준비됨일 때만으로 했어요. 로그인 판정이 "알 수 없음"이면 준비됨으로 나와서 막지 않아요(cli-install.md의 "모르는 건 막지 않는다").
- 2026-12-11 (#67): 첫 에이전트는 안내 안에서 만들지 않고 기존 새 에이전트 창을 열어요. 이름·권한·모델 고르기를 두 군데에 두지 않으려고요.
