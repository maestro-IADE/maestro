---
title: 설정 키 목록
area: reference
status: done
files: [src/settings.ts, src/palette.ts, src/settingsMigrate.ts, src/ui/useOsNotify.ts, scripts/view-check.ts, src/App.tsx, src/store.ts, src/StageTabs.tsx, src/UpdateNotice.tsx, src/Sidebar.tsx, src/RightPanel.tsx, src/nodes/PrCard.tsx, src/rightPanelModel.ts, src/ui/ProjectForm.tsx]
related: [reference/storage-layout.md, architecture/overview.md]
updated: 2026-12-11
---

# 설정 키 목록

## 요약

사용자 설정은 `src/settings.ts`의 `useSettings`(zustand `persist`)가 localStorage의 `maestro.settings` 키 하나에 JSON으로 저장해요. 그 밖에 패널 표시·너비와 마지막 위치를 `App.tsx`와 `store.ts`가 각각 다른 localStorage 키에 저장해요. 모두 프런트엔드(웹뷰) 저장소라서 디스크의 `~/.maestro`와는 따로예요.

## `maestro.settings` (useSettings)

| 키 | 타입 | 기본값 | 뜻 |
|---|---|---|---|
| `customThemes` | `{ id, name, base, accent, contrast }[]` | `[]` | 내 팔레트. `base`·`accent`는 `#rrggbb`, `contrast`는 0–100. 나머지 색은 `derivePalette`(palette.ts)가 계산해요. 저장 형식 버전은 그대로(없으면 빈 목록) |
| `theme` | `"graphite"` / `"default"` / `"dark"` / `"mocha"` / `"light"` / `"ivory"` / `"stone"` / `"custom:<id>"` | `"graphite"` | 테마(그래파이트 / 블랙 / 다크 블루 / 모카 / 라이트 / 아이보리 / 스톤). `"default"`는 2026-11-18까지 기본값이던 테마의 id이고 지금 이름은 블랙이에요. 저장된 값은 옮기지 않아요(그 테마를 쓰던 사람은 그대로 블랙). `<html data-theme>`로 적용돼요. `custom:<id>`는 `customThemes`의 팔레트이고, `data-theme="custom"`(라이트면 `"custom-light"`)에 색 토큰을 `<html>` 인라인으로 넣어요. 목록에 없는 값(예: 지워진 `neon`, `forest`, 지운 팔레트)은 `default`으로 보여요. `light`, `ivory`, `stone`(과 밝은 내 팔레트)은 캔버스와 xterm도 밝은 팔레트를 써요. 저장 형식 v1로 올라갈 때 한 번 `default`으로 바뀌어요 |
| `easing` | `"standard"` / `"smooth"` / `"bouncy"` / `"linear"` | `"standard"` | 모든 UI 모션의 곡선. CSS 변수 `--mae-ease` |
| `speed` | `"fast"` (150ms) / `"normal"` (240ms) / `"slow"` (360ms) | `"normal"` | 모션 길이. CSS 변수 `--mae-dur` |
| `motion` | `boolean` | `true` | 모션 켜기. 끄거나 OS가 `prefers-reduced-motion: reduce`면 `--mae-dur`가 `0ms` |
| `canvasBg` | `"dots" \| "lines" \| "cross" \| "none"` | `"lines"` | 캔버스 배경 무늬. 두 캔버스 모두 `CanvasBackground`로 그려요 |
| `edgeShape` | `"step" \| "straight" \| "curve"` | `"step"` | 연결선 모양(꺾은선: 가로·세로로만 꺾임 / 직선: 끝에서 끝까지 곧게 / 곡선). 설정 v4까지는 꺾은선이 `"straight"`로 저장됐고, v5가 그 값을 `"step"`으로 옮겨요. 에이전트 캔버스와 프로젝트 지도의 모든 선(edgePath.ts) |
| `lineLabels` | `"always" \| "selected"` | `"always"` | 선 라벨을 언제 보일지(항상 / 선택할 때). 설정 → 캔버스의 "선 라벨", 캔버스 관계 도구 아래의 토글. → [관계](../features/canvas/relations.md) |
| `toolsShut` | `boolean` | `false` | 캔버스·프로젝트 지도의 세로 도구 막대를 접었는지. 막대 맨 아래 토글로 바꿔요. → [캔버스 조작](../features/canvas/canvas-controls.md) |
| `chatFont` | `"default" \| "system" \| "serif" \| "mono"` | `"default"` | 채팅 글꼴(앱 글꼴 / 시스템 / 명조 / 고정폭). 설정 → 채팅. → [채팅 보기](../features/agents/chat-view.md) |
| `chatSize` | `"sm" \| "md" \| "lg"` | `"md"` | 채팅 글자 크기. 전체 화면 13/14/16px, 캔버스 블록·아래 입력창 12/13/14px. |
| `chatLeading` | `"tight" \| "normal" \| "loose"` | `"normal"` | 채팅 줄 간격 1.6 / 1.75 / 1.95. |
| `chatWidth` | `"narrow" \| "normal" \| "wide"` | `"normal"` | 전체 화면 대화 칸의 폭 680 / 760 / 920px. |
| `chatBubble` | `"narrow" \| "normal" \| "wide"` | `"normal"` | 내 메시지 말풍선이 넓어질 수 있는 폭, 칸의 65 / 85 / 100%. |
| `canvasGap` | `number` | `24` | 캔버스 무늬 간격(px): 12 / 24 / 48 / 96 |
| `canvasAlpha` | `number` | `100` | 캔버스 무늬 진하기(%), 10–100 |
| `canvasFollow` | `boolean` | `true` | 에이전트가 캔버스에 놓은 것으로 화면이 따라가요. 끄면 화면은 그대로 있고 위쪽 알림으로 알려요. 새 키라 저장 형식 버전은 그대로예요(없으면 기본값) |
| `guideMode` | `"auto" \| "manual"` | `"auto"` | 추천 그림(설정 → 캔버스): 바로(`auto`, 차례로 저절로) / 눌러서(`manual`, 캔버스의 안내나 채팅의 '캔버스에 올리기'를 누를 때마다 한 걸음). 예전 이름은 시각화 허용(자동 / 눌러서). 새 키(없으면 기본값) |
| `guideSeconds` | `number` | `4` | 안내 한 줄이 캔버스에 머무는 시간(초): 2 / 4 / 6 / 10. 추천 그림이 바로일 때 다음 걸음까지의 시간이기도 해요. 새 키(없으면 기본값) |
| `invert` | `boolean` | `false` | 색상 반전(설정 → 모양): 테마의 면 여덟 단계의 순서를 거꾸로(밝은 면 ↔ 어두운 면). 글자·선·강조색은 그대로 |
| `bubbleColors` | `Record<string, string>` | `{}` | 내 메시지 말풍선의 색, 테마마다(키: 내장 테마 id 또는 `custom:<id>`, 값: `#rrggbb`). 없는 테마는 자동(테마의 선택 면 색). `<html>`의 `--mae-bubble`로 들어가요 |
| `panelStyle` | `"cards" \| "lines" \| "full"` | `"full"` | 패널 구분: 분리 / 통합 / 와이드(여백 없음, 기본). `<html data-panels>`로 들어가요. 설정 v5까지의 기본값은 `"cards"`였어요(아래 v6) |
| `autoSave` | `boolean` | `false` | 코드 편집기 자동 저장(입력을 멈추고 1초 뒤). 설정 → 편집기 → 저장 |
| `editorWrap` | `boolean` | `true` | 편집기 줄 바꿈(편집기 폭에서). 설정 → 편집기, 편집기 안의 Alt+Z. 첫 빌드의 기본값은 `false`였어요(아래 v9) |
| `editorFontSize` | `number` | `13` | 편집기 글자 크기(px): 11 · 12 · 13 · 14 · 15 · 16 · 18. 설정 → 편집기. 새 키 |
| `editorLineNumbers` | `boolean` | `true` | 편집기 줄 번호. 설정 → 편집기. 새 키 |
| `editorMinimap` | `boolean` | `false` | 편집기 미니맵. 설정 → 편집기. 새 키 |
| `fileIcons` | `"material" \| "material-plain" \| "vscode" \| "vscode-plain" \| "off"` | `"material"` | 파일 종류 아이콘 테마(트리, 변경 목록, 파일 탭, 파일 찾기, 검색): Material / Material · 기본 폴더 / VSCode Icons / VSCode Icons · 기본 폴더 / 끔(선 아이콘). 설정 → 편집기 → 파일 목록. 새 키 |
| `fileSort` | `"name" \| "type" \| "modified" \| "mixed"` | `"name"` | 파일 트리 정렬: 이름(폴더 먼저) / 종류 / 수정 시각 / 폴더 섞어서. 파일 탭의 ⋯, 설정 → 편집기 → 파일 목록. 새 키 |
| `showHidden` | `boolean` | `true` | 점으로 시작하는 파일·폴더를 트리, 파일 찾기, 검색에 보여요. 새 키 |
| `showIgnored` | `boolean` | `true` | `.gitignore`가 빼는 것을 트리(흐리게), 파일 찾기, 검색에 보여요. 새 키 |
| `editorWhitespace` | `"selection" \| "all" \| "none"` | `"selection"` | 편집기 공백 표시: 선택할 때 / 늘 / 끔. 설정 → 편집기. 새 키 |
| `defaultAgent` | `string` | `"auto"` | 새 에이전트의 기본 에이전트 CLI id. `"auto"`는 쓸 수 있는 첫 에이전트. 설정 → 에이전트 → 기본값 카드 한 곳에서만 골라요 |
| `defaultAuto` | `boolean` | `false` | 새 에이전트의 auto(설정 → 에이전트 "새 에이전트의 auto"). 에이전트가 만드는 에이전트는 만든 에이전트의 값을 따라요. → [auto](../features/agents/auto-toggle.md) |
| `defaultPermission` | `string` | `"bypassPermissions"` | 새 에이전트가 시작할 권한 모드(설정 → 에이전트 "새 에이전트의 권한"). 기본은 모두 허용(`bypassPermissions`)이에요(Orca와 같아요, 2026-11-30). 설정 v7까지의 기본값은 `"acceptEdits"`였어요(아래 v8). 고른 에이전트가 받지 않는 값이면 새 에이전트 창이 `acceptEdits`(없으면 그 에이전트의 첫 모드)로 바꿔 시작해요(`permissionFor`, agents.tsx). 이미 있는 에이전트는 에이전트 설정 창에서 바꿔요 |
| `firstRunClosed` | `boolean` | `false` | 설정 → 시작하기를 본 설정 창을 닫은 적 있음. 켜지면 켜질 때 저절로 열리지 않아요 → [시작하기](../features/ui/first-run.md) |
| `firstRunSeen` | `string[]` | `[]` | 시작하기의 마일스톤 중 본 것(`"parallel"`, `"canvas"`). 메인 창이 보는 순간 넣어요. "기본값으로 되돌리기"에도 남아요. 새 키라 저장 형식 버전은 그대로예요 → [시작하기](../features/ui/first-run.md) |
| `disabledAgents` | `string[]` | `[]` | 설치돼 있지만 꺼 둔 에이전트(설정 → 에이전트 행의 스위치). 새 에이전트 창에서 고를 수 없어요 |
| `projectIcons` | `Record<string, { image?: string; color?: string }>` | `{}` | 프로젝트 폴더별 이미지(설정 → 프로젝트 → 이미지): 고른 이미지 파일 경로나 색. 없으면 GitHub 조직의 프로필 이미지, 아니면 폴더에서 정한 색. 기본값으로 되돌리기에도 남아요 → [사이드 패널](../features/ui/side-panels.md) "프로젝트 이미지" |
| `agentModels` | `Record<string, string>` | `{}` | 에이전트별 새 에이전트의 기본 `--model`(설정 → 에이전트 → 관리 → 모델). 없으면 CLI가 정한 모델 |
| `assistantAgent` | `string` | `"claude-code"` | 가벼운 백그라운드 작업(프로젝트 캔버스 요약)에 쓸 에이전트 CLI, 또는 `"off"` |
| `assistantModel` | `string` | `""` | 보조 모델. `""`은 그 에이전트의 싼 기본값(Claude는 Haiku) |
| `agentLayout` | `"full"` / `"canvas"` | `"full"` | 더는 읽지 않아요(2026-12-05). 예전에는 프로젝트 폴더 에이전트가 아닌 에이전트의 새 탭이 처음 여는 화면이었어요. 이제 에이전트의 탭은 채팅, 워크트리의 탭은 캔버스예요. 설정 창의 "열 때 화면 — 에이전트"도 없어요. → [2단계 캔버스](../features/canvas/two-level-canvas.md) |
| `maestroLayout` | `"full"` / `"canvas"` | `"canvas"` | 더는 읽지 않아요(2026-12-05). 예전에는 프로젝트 폴더 에이전트의 새 탭이 처음 여는 화면이었어요. 설정 창의 "열 때 화면 — 프로젝트 폴더 에이전트"도 없어요. |
| `agentView` | `"chat"` / `"cli"` (`AgentView`) | `"chat"` | 에이전트 보기: 전체 화면, 캔버스 블록, 분리 창이 모두 쓰는 채팅/터미널. 바꾸면 다음에 여는 대화부터 이 보기로 열리고(열린 패널은 보기만 바뀌고 돌고 있는 대화는 터미널 위 띠로 넘겨요), "이 에이전트만" 예외(스토어 `viewOverride`, 저장 안 함)가 모두 없어져요. 메인 창이 `set_view_default`로 백엔드에 알려 화면 없는 시작도 이 값을 따라요. 설정 → 일반 → "에이전트 보기"에서만 써요(헤더 아이콘·메뉴·"터미널에서 답하기"는 쓰지 않아요). 저장 형식 v3에서 `fullView`의 값을 이어받았어요 → [채팅 뷰](../features/agents/chat-view.md) |
| `awayMinutes` | `number` (선택지 `5`, `15`, `60`, `0`) | `0` | 떠난 지 이 분이 지난 프로젝트의 쉬는 에이전트를 멈춰요. `0`은 끄지 않음. 예전 기본값 `15`는 v7에서 한 번 `0`으로 바뀌어요. `ipc.setAway`로 백엔드에 전달. 설정 → 일반 → 자리 비움 |
| `sidebarDensity` | `"two"` / `"one"` | `"two"` | 사이드바 세션 행: 두 줄(40px, 이름 + 브랜치·PR 또는 기다리는 일) / 한 줄(28px, 둘째 줄은 툴팁). 새 키라 저장 형식 버전은 그대로예요(없으면 기본값). 설정 → 일반 → "사이드바 줄" → [사이드바](../features/ui/side-panels.md) |
| `hiddenProjects` | `string[]` | `[]` | 사이드바와 레일에서 뺀 프로젝트의 root. 목록에는 남아요. 사이드바 프로젝트 메뉴 "숨기기"로 넣고, 설정 → 프로젝트 → 카드 머리의 눈 아이콘으로 빼요. 새 키라 저장 형식 버전은 그대로예요 → [사이드바](../features/ui/side-panels.md) |
| `showBareWorktrees` | `boolean` | `false` | 사이드바에 에이전트가 없는 워크트리(다른 도구나 세션이 앱 밖에서 만든 것)도 보여요(`true` = 보이기). 숨기기면 빠지고 Ctrl+Shift+↑/↓도 건너뛰어요. 새 키라 저장 형식 버전은 그대로예요. 설정 → 일반 → "에이전트 없는 워크트리" [숨기기 | 보이기] → [사이드바](../features/ui/side-panels.md) |
| `osNotify` | `"all"` / `"waiting"` / `"off"` | `"all"` | Maestro 창에 포커스가 없을 때의 OS 알림: 기다리기 시작함·질문과 정말 끝남(모두) / 기다리기 시작함·질문만(기다릴 때만) / 없음(끔). 메인 창의 `useOsNotify`(ui/useOsNotify.ts)가 읽어요. 모르는 값은 기다릴 때만처럼 동작해요. 새 키라 저장 형식 버전은 그대로예요(없으면 기본값). 설정 → 일반 → "OS 알림" → [OS 알림](../features/ui/os-notifications.md) |

저장 형식은 zustand `persist` 기본 형식(`{ state: {...}, version }`)이고 지금 `version`은 9예요(`SETTINGS_VERSION`). 옛 형식은 순수 함수 `migrateSettings(old, from)`(src/settingsMigrate.ts)가 단계를 차례로 모두 적용해요: v0 → v1 테마를 기본 테마, 이징을 `standard`로 한 번 바꿔요. v1 → v2 이 테마의 id가 `chrome`에서 `default`로 바뀌어서 옮겨요. v2 → v3 `fullView`(전체 화면의 채팅/터미널)를 `agentView`로 이름을 바꿔요(값 `"chat"`/`"cli"`는 이어받고 옛 키는 지워요. 다른 값이면 버리고 기본값). v3 → v4 기본 연결선이 곡선에서 꺾은선(그때 이름은 직선, 값 `"straight"`)이 되어, 저장된 `edgeShape: "curve"`(옛 기본값)를 한 번 `"straight"`로 바꿔요. v4 → v5 꺾은선의 값이 `"step"`이 되고 `"straight"`는 곧은 직선을 뜻하게 되어, 저장된 `"straight"`를 한 번 `"step"`으로 바꿔요(선 모양은 그대로). 예전에는 v0에서 바로 돌려줘 뒤 단계를 건너뛰었어요. `npm test`의 `scripts/view-check.ts`가 v0·v1·v2 입력을 확인해요. `set` 함수는 JSON에 들어가지 않아요. v5 → v6 기본 패널 구분이 분리에서 와이드가 되어, 저장된 `panelStyle: "cards"`(옛 기본값)를 한 번 `"full"`로 바꿔요. 분리를 일부러 골라 둔 사람도 한 번 와이드가 되니 다시 골라야 해요. 그 뒤에 고른 분리는 그대로 남아요. v6 → v7 자리 비운 프로젝트 정리가 기본으로 꺼져서, 저장된 `awayMinutes: 15`(옛 기본값)를 한 번 `0`으로 바꿔요. v7 → v8 새 에이전트의 기본 권한이 모두 허용이 되어(Orca와 같아요), 저장된 `defaultPermission: "acceptEdits"`(옛 기본값)를 한 번 `"bypassPermissions"`로 바꿔요. 파일 수정 자동 허용을 일부러 골라 둔 사람도 한 번 모두 허용이 되니 다시 골라야 해요. 그 뒤에 고른 `acceptEdits`와 다른 값(`default`, `auto`, `plan`)은 그대로 남아요. 이미 만든 에이전트의 권한은 바뀌지 않아요(에이전트마다 저장돼요). v8 → v9 편집기 줄 바꿈이 기본으로 켜져서, 저장된 `editorWrap: false`(첫 빌드의 기본값)를 한 번 `true`로 바꿔요. `scripts/view-check.ts`가 v6 → v7, v7 → v8, v8 → v9도 확인해요.

## 그 밖의 localStorage 키

| 키 | 값 | 기본값 | 쓰는 곳 | 뜻 |
|---|---|---|---|---|
| `maestro.showLeft` | `"1"` / `"0"` | 보임(`"0"`이 아니면 보임) | `App.tsx` `usePanelPref` | 왼쪽 사이드바 표시 |
| `maestro.showRight` | `"1"` / `"0"` | 보임 | `App.tsx` `usePanelPref` | 오른쪽 패널 표시 |
| `maestro.leftWidth` | 숫자 문자열(px) | `280` (읽을 때와 저장할 때 220~480으로 자름) | `App.tsx` `usePanelWidth` | 왼쪽 사이드바 너비. 예전 범위(180~)로 저장된 값도 220 아래면 220으로 읽어요 |
| `maestro.rightWidth` | 숫자 문자열(px) | `320` (220~560으로 자름) | `App.tsx` `usePanelWidth` | 오른쪽 패널 너비 |
| `maestro.rightTab` | `"files"` / `"changes"` | `"files"` (다른 값도 파일 탭) | `RightPanel.tsx` (`RIGHT_TAB_KEY`, `parseRightTab`) | 오른쪽 패널에서 마지막으로 연 탭. 앱을 다시 켜도 그 탭으로 열려요 → [오른쪽 패널](../features/editor/file-explorer.md) |
| `maestro.prMethod.<프로젝트>` | `"merge"` / `"squash"` | 없음(허용된 첫 방식: 병합 커밋 → squash) | `nodes/PrCard.tsx` (`prMethodKey`, `pickPrMethod`) | 그 프로젝트에서 마지막으로 고른 PR 병합 방식. `<프로젝트>`는 프로젝트 폴더 경로를 소문자·`/`로 맞추고 끝 `/`를 뗀 것(예: `maestro.prMethod.c:/repo/maestro`). 접힌 PR 카드의 `PR 병합`이 이 방식으로 바로 합쳐요. 저장소가 그 방식을 막았으면 허용된 첫 방식을 써요 → [PR 모드](../features/orchestration/pr-mode.md) |
| `maestro.foldedProjects` | JSON 문자열 배열(프로젝트 root) | `[]` (모두 펼침) | `Sidebar.tsx` `useFolded` (`FOLD_KEY`) | 사이드바에서 접힌 프로젝트. 저장할 때 목록에 없는 root는 빠져요. Ctrl+Shift+↑/↓도 이 값을 읽어 접힌 프로젝트를 건너뛰어요(`readFolded`) → [사이드바](../features/ui/side-panels.md) |
| `maestro.foldedGroups` | JSON 문자열 배열(그룹 폴더) | `[]` (모두 펼침) | `Sidebar.tsx` `useFoldedGroups` (`GROUP_FOLD_KEY`) | 사이드바에서 접힌 그룹. 저장할 때 목록에 없는 그룹은 빠져요. Ctrl+Shift+↑/↓가 접힌 그룹의 프로젝트를 건너뛰어요(`readFoldedGroups`) → [사이드바](../features/ui/side-panels.md) |
| `maestro.foldedAgents` | JSON 문자열 배열(에이전트 폴더, 슬래시 통일·소문자) | `[]` (모두 펼침) | `Sidebar.tsx` `useAgentFold` (`AGENT_FOLD_KEY`) | 사이드바에서 에이전트를 접은 에이전트(에이전트 개수 칩). 저장할 때 목록에 없는 에이전트는 빠져요. Ctrl+Shift+↑/↓가 접힌 에이전트를 건너뛰어요 → [사이드바](../features/ui/side-panels.md) |
| `maestro.projectParent` | 폴더 경로 문자열 | 없음(`~/maestro/projects`: `defaultParent(homeDir())`, 처음 쓸 때 백엔드가 만들어요) | `ui/ProjectForm.tsx` (`PARENT_KEY`, `savedParent`) | 저장소 클론·새 프로젝트 창의 "위치"로 마지막에 성공한 폴더. 위치 칸에 `~`로 썼어도 홈 폴더를 넣은 전체 경로로 저장해요(`expandHome`). 두 창이 같이 써요 → [프로젝트 추가 메뉴](../features/ui/add-project.md) |
| `maestro.projectsShut` | `"1"` / `"0"` | 없음 | `Sidebar.tsx` (`OLD_SHUT_KEY`, 이행만) | 옛 키(프로젝트 목록 전체 접기). 목록을 처음 읽을 때 지워요. `"1"`이고 `maestro.foldedProjects`가 없으면 그때의 모든 프로젝트를 접힌 것으로 옮겨요 |
| `maestro.location` | JSON `{ root, path }` | `{}` | `store.ts` (`LOCATION_KEY`) | 마지막으로 연 프로젝트(`activeRoot`)와 에이전트(`selectedPath`). 새로 고침 후 그 자리로 돌아가요 |
| `maestro.updateSeen` | 버전 문자열(예: `"0.3.3"`) | 없음 | `UpdateNotice.tsx` (`SEEN_KEY`) | 업데이트 팝오버가 저절로 열린 마지막 버전. 같은 버전이면 다시 저절로 열지 않고 버튼만 보여요 → [자동 업데이트](../features/ui/auto-update.md) |

## 제약과 알려진 문제

- `App.tsx`, `store.ts`, `UpdateNotice.tsx`, `Sidebar.tsx`, `RightPanel.tsx`, `PrCard.tsx`, `ui/ProjectForm.tsx`의 키는 localStorage를 못 쓰는 환경이면 try/catch로 기본값을 써요(`maestro.updateSeen`을 못 읽으면 팝오버가 확인할 때마다 저절로 열려요). `maestro.settings`는 zustand `persist`에 맡겨요.
- `maestro.prMethod.*`은 프로젝트를 목록에서 빼도 지우지 않아요(값 하나라 작고, 다시 추가하면 그대로 써요).
- 너비를 두 번 클릭해 기본값으로 되돌리는 것도 같은 키에 저장해요(`Resizer`).

## 결정 기록

- 2026-11-30 (사용자: "Orca처럼 바꿔줘", "새 에이전트의 기본 권한도 Orca처럼 '묻지 않기'로 바꿀까요?"에 답하며): `defaultPermission`의 기본값을 `"acceptEdits"`에서 `"bypassPermissions"`(모두 허용)로 바꾸고 `SETTINGS_VERSION`을 8로 올렸어요. Orca는 에이전트를 처음부터 모든 권한으로 띄워요(Claude는 `--dangerously-skip-permissions`). 옛 기본값을 그대로 저장해 둔 사람도 새 기본을 받도록 v8에서 한 번 옮겨요(v6·v7과 같은 방식). 이미 있는 에이전트, Lead가 만드는 에이전트가 Lead의 권한을 물려받는 규칙(`not_looser`), 받지 않는 권한일 때의 대체(`permissionFor`의 `acceptEdits`)는 그대로예요. Claude가 이 모드를 처음 쓸 때 띄우는 확인 창은 Maestro가 대신 답하지 않아요 → [에이전트 설정](../features/agents/agent-settings.md)
- 2026-11-24: `osNotify`를 더했어요(OS 알림). `showBareWorktrees`처럼 새 키라서 `SETTINGS_VERSION`은 올리지 않았어요. zustand `persist`가 저장된 값을 기본값 위에 얹어서, 키가 없는 옛 설정은 기본값 `"all"`을 받아요. → [OS 알림](../features/ui/os-notifications.md)
- 2026-11-24 (프로젝트 추가 메뉴): `maestro.projectParent`를 더했어요. 복제·새 프로젝트는 보통 같은 폴더(예: `~/code`)에 쌓이니, 마지막 위치를 기억하면 창을 열고 URL만 붙여 넣으면 돼요. 실패한 위치는 저장하지 않아요. → [프로젝트 추가 메뉴](../features/ui/add-project.md)
- 2026-11-24 (사용자가 Orca의 새 프로젝트 창을 보여 주며: "orca는 보이는 이미지와 같이 적절한 기본값으로 만들어 준다는데 그것도 우리가 해줘야 하지 않을까?"): `maestro.projectParent`가 없을 때의 위치를 목록 맨 끝 프로젝트가 있는 폴더(없으면 홈 폴더)에서 `~/maestro/projects`(Orca의 `~/orca/projects`와 같은 꼴)로 바꿨어요. 키 이름과 값 형식, 성공했을 때만 저장하는 것은 그대로예요. 위 기록의 "복제"는 지금 이름으로 저장소 클론이에요. → [프로젝트 추가 메뉴](../features/ui/add-project.md)
- 2026-11-24 (리뷰): `maestro.projectParent`에는 `~`를 푼 전체 경로를 저장해요. 위치 줄이 `~`로 보여 주는 꼴대로 위치 칸에 쓰면 백엔드가 "위치는 전체 경로로 써 주세요"로 거절해서, 창이 보내기 전에 `expandHome`으로 바꾸고 저장도 그 값으로 해요. → [프로젝트 추가 메뉴](../features/ui/add-project.md)
