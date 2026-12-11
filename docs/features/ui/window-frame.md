---
title: 창 프레임과 위쪽 막대
area: ui
status: done
files: [src-tauri/icons/icon-source-mac.svg, src/App.tsx, src/Workspace.tsx, src/nodes/Attention.tsx, src/UpdateNotice.tsx, src/shortcuts.ts, src/ui/useShortcuts.ts, src/ui/useOsNotify.ts, src/styles.css, src-tauri/tauri.conf.json, src-tauri/tauri.macos.conf.json, src-tauri/src/workspace.rs, src/main.tsx, src-tauri/src/webview.rs, src-tauri/Cargo.toml, src-tauri/capabilities/default.json, src/quitAsk.ts, src-tauri/src/main.rs]
related: [features/ui/macos-system.md, features/ui/attention.md, features/ui/os-notifications.md, features/ui/side-panels.md, features/ui/themes-and-motion.md, features/ui/shortcuts.md, features/ui/settings-dialog.md, features/ui/auto-update.md, features/ui/split-and-windows.md, features/ui/dev-tools.md]
updated: 2026-12-11
---

# 창 프레임과 위쪽 막대

## 요약

Maestro는 운영체제의 기본 제목 표시줄을 끄고(`decorations: false`), 직접 그린 두껍고 둥근 프레임을 써요. macOS에서는 제목 표시줄을 투명하게 깔고(Overlay) macOS의 창 버튼 셋(닫기·최소화·확대)을 막대 왼쪽 끝에 그대로 둬요. 맨 위에는 높이 36px 막대가 늘 있어요. 설정, 뒤로/앞으로, 패널 토글, 업데이트가 여기 있어서 사이드바를 숨기거나 분리 창에 있어도 같은 자리에서 찾아요.

## 동작

메인 창 막대(왼쪽부터):

```
[←] [→] [왼쪽 패널] ······ 빈 곳(끌기) ······ [확인할 일*] [메모리*] [업데이트] [설정*] [오른쪽 패널] [_ □ ×]
* 사이드바를 숨겼을 때만(평소에는 사이드바 바닥)
```

| 요소 | 모양 | 동작 |
| --- | --- | --- |
| 왼쪽 패널 | 28×28 `PanelLeft` | 사이드바 숨기기/보이기. 켜져 있으면 아이콘의 왼쪽 칸이 채워져요(`PanelLeftFilled`) |
| 뒤로 / 앞으로 | 28×28 `ArrowLeft` / `ArrowRight` | 이 창에서 다녀온 곳을 오가요. 갈 곳이 없으면 흐려요(투명도 .4). 툴팁 "뒤로 (Alt+←)", "앞으로 (Alt+→)" → [가운데 화면 탭](stage-tabs.md) |
| 빈 곳 | 남은 폭 전부 | 끌면 창이 움직이고, 더블클릭하면 최대화/복원. 빈 곳뿐 아니라 막대에서 버튼·입력칸·링크가 아닌 곳은 모두 같아요(여백, 버튼 사이 틈, 분리 창의 프로젝트 이름). 개발 빌드의 `dev 모드` 표시는 버튼이라 끌리지 않아요 |
| 확인할 일 | 사이드바를 숨겼을 때만(평소에는 사이드바 바닥의 사용량 옆). 높이 28, `Bell` 16 + 개수 알약(높이 16, 11px/600, 경고색 글자 + 같은 색 16% 면). 0이면 종만 흐리게 | 누르면 400px 팝오버. 툴팁 "확인할 일 (Ctrl+J 다음)" → [확인할 일](attention.md) |
| 업데이트 | 새 버전이 있을 때만. `ArrowDownToLine` + "업데이트"(받는 중이면 "업데이트 42%") | 누르면 288px 팝오버 → [자동 업데이트](auto-update.md) |
| 설정 | 28×28 `Settings`. 사이드바를 숨겼을 때만(평소에는 사이드바 바닥 오른쪽 끝의 톱니). 분리 창은 늘 있어요 | 설정 창을 열어요. 툴팁 "설정 (Ctrl+,)" → [설정 창](settings-dialog.md) |
| 유틸 | 28×28 `Puzzle` | 유틸 패널 숨기기/보이기. 켜져 있으면 칠한 퍼즐이에요(`PuzzleFilled`) → [유틸 패널](util-panel.md) |
| 오른쪽 패널 | 28×28 `PanelRight` | 오른쪽 패널 숨기기/보이기. 켜져 있으면 오른쪽 칸이 채워져요(`PanelRightFilled`) |
| 창 버튼 | 46×36 셋 | 최소화 / 최대화 / 닫기(닫기 hover는 빨강). 최대화된 동안 가운데 버튼은 겹친 두 네모(이전 크기로)예요. macOS에는 없어요(아래) |

- **macOS**: 막대 오른쪽 끝의 창 버튼 대신 macOS의 빨강·노랑·초록 버튼이 막대 왼쪽 끝(왼쪽 14px, 막대 높이 가운데)에 있어요. 막대는 그 뒤(84px)부터 시작해요. 전체 화면에서는 그 버튼이 사라지니 막대도 보통처럼 12px부터예요. 오른쪽 끝은 창의 둥근 모서리에서 8px 떨어져요. 창 안의 화면도 창의 둥근 모서리(16px)를 따라 잘려요. 메인 창과 분리 창 모두 같아요. 빈 곳 끌기와 더블클릭은 다른 OS와 같아요.
- 막대 왼쪽 안쪽 8px, 요소 사이 4px. 아이콘 버튼은 28×28(아이콘 16)이에요.
- 선택한 프로젝트 이름은 메인 창 막대에 보이지 않아요(사이드바와 탭에 있어요).
- 창 제목(작업 표시줄과 Alt+Tab에 보이는 이름)은 "Maestro"예요. 확인할 일이 N개 있으면 "(N) Maestro"가 돼요. `npm run tauri dev`로 켠 개발 빌드는 창 제목이 "Maestro (dev)"이고, 위쪽 막대의 왼쪽 버튼들 옆에 호박색 "dev 모드" 표시가 붙어서(메인 창, 분리 창 모두) 나란히 켜 둔 설치 앱과 헷갈리지 않아요. 이 표시는 버튼이에요: 누르면 개발용 시험 메뉴가 나와요(→ [개발용 시험](dev-tools.md)). 창에 포커스가 없을 때 에이전트를 멈춰 세우는 일(도구 승인, 터미널 질문, 병합 요청)이 새로 생기면 메인 창의 작업 표시줄 단추가 깜박여요. → [확인할 일](attention.md) Maestro 창에 포커스가 하나도 없으면 OS 알림도 떠요(설정 → 일반 → "OS 알림"). → [OS 알림](os-notifications.md)
- 분리 창 막대는 `[프로젝트 이름] [←] [→] ··· [확인할 일] [설정] [메인 창으로] [창 버튼]`이에요(패널 토글과 업데이트는 없어요). → [분할과 분리 창](split-and-windows.md)
- 사이드바, 스테이지, 오른쪽 패널은 프레임 안에 둥근 카드처럼 떨어져 놓여요. 가장자리에 붙지 않아요.

**끄기 전 확인**(Orca와 같아요)
- 메인 창을 닫으면(창 버튼 ×, Alt+F4, 작업 표시줄의 창 닫기) 앱이 꺼져요. 백그라운드(데몬)에서 도는 터미널은 끝나지 않아요. CLI 보기의 에이전트와 터미널 탭이 여기에 들어가요. 앱을 다시 열고 그 에이전트나 탭을 열면 같은 터미널에 다시 붙고, 그동안의 화면(최근 1 MB)이 그대로 보여요. 채팅 보기의 에이전트는 끝나고, 다시 켜면 대화를 이어 가요.
- 끝나는 에이전트 가운데 하던 일(턴) 한가운데인 것이 있으면 먼저 물어요: 제목 "일하는 에이전트가 있어요", 그 에이전트 이름 목록, [취소] [멈추고 끄기](빨강, 처음 포커스는 취소). 계속 도는 터미널의 에이전트는 묻는 목록에 들어가지 않아요.
- 쉬고 있는 에이전트, 꺼진 에이전트, 계속 도는 터미널만 있으면 묻지 않고 바로 꺼져요.
- **완전히 끝내기**(설정 → 일반 → 끄기): 확인("Maestro를 완전히 끌까요?", [완전히 끝내기] 빨강)을 받은 뒤, 계속 도는 터미널과 백그라운드까지 모두 끝내고 앱을 꺼요.
- 분리 창을 닫는 것은 묻지 않아요(앱이 꺼지지 않아요).
- 물은 뒤 5초가 지나도 답이 없는 채로 다시 닫으면(질문이 화면에 뜨지 않았거나 Alt+F4를 한 번 더) 묻지 않고 꺼져요. 멈춘 화면 때문에 앱을 끌 수 없게 되지 않으려는 것이에요.

## 구현

- `<header className="topbar">`(App.tsx, 분리 창은 Workspace.tsx `WorkspaceWindow`). 높이 `var(--h-chrome)`(36px), 버튼 `.tb-icon`(`var(--icon-btn-lg)` 28px), 글 버튼 `.tb-text`(높이 28, 12px).
- 창 끌기: 막대(`header.topbar`) 전체의 `onMouseDown={dragWindow}`(Workspace.tsx)가 왼쪽 버튼 누름을 받아, 누른 곳이 컨트롤(`button, a, input, textarea, select, [role=button|tab|menu], .no-drag`) 안이 아니면 `startDragging()`(Windows 스냅, 최대화 창을 끌면 복원), 두 번째 클릭(`detail === 2`)이면 `toggleMaximize()`를 불러요. `data-tauri-drag-region`은 쓰지 않아요.
- 부품(Workspace.tsx): `Brand`(분리 창의 프로젝트 이름. 메인 창 막대에는 로고도 이름도 없어요), `NavButtons`(뒤로/앞으로, `navTarget`·`goNav`), `SettingsButton`(`openSettings()`), `WindowControls`, `WindowLayers`(창마다 한 번, 이 순서로: 새 에이전트 창 `NewAgentHost`, 에이전트 설정 창 `AgentSettingsHost`, 설정 창, 빠른 이동 `QuickSwitch`, 메뉴 `MenuHost`, 확인 창 `ConfirmHost`, 토스트. 설정 창이 두 대화상자 뒤라 "설정에서 설치" 같은 링크가 그 위에 열려요). 툴팁은 `shortcuts.ts`의 `tip(id)`로 만들어요. → [단축키](shortcuts.md)
- 확인할 일은 `AttentionButton`(nodes/Attention.tsx)이에요. 메인 창과 분리 창 막대 모두 설정 앞에 있어요.
- 창 제목과 작업 표시줄: `useWindowAttention(main)`(Workspace.tsx)을 `App`(main = true)과 `WorkspaceWindow`(false)가 불러요. 개수가 바뀔 때만 `getCurrentWindow().setTitle()`, 메인 창만 `requestUserAttention(UserAttentionType.Informational)`과 OS 알림(`useOsNotify(main)`, ui/useOsNotify.ts).
- 창 버튼: `getCurrentWindow().minimize()` / `toggleMaximize()` / `close()`
- macOS: `src-tauri/tauri.macos.conf.json`이 메인 창 설정을 바꿔요(`decorations: true`, `titleBarStyle: "Overlay"`, `hiddenTitle: true`, `trafficLightPosition: {x: 14, y: 20}`). 분리 창은 workspace.rs `build`가 `#[cfg(target_os = "macos")]`로 같은 값을 줘요(두 곳의 값을 같이 고쳐요). 화면은 main.tsx가 `navigator.platform`으로 macOS면 `<html data-os="mac">`을 붙이고, `WindowControls`는 그때 아무것도 그리지 않아요. CSS `:root[data-os="mac"]:not([data-fullscreen]) .topbar`가 왼쪽 안쪽을 84px로 해요. 전체 화면은 main.tsx가 창 크기가 바뀔 때마다 `isFullscreen()`으로 보고 `<html data-fullscreen>`을 붙였다 떼요. 오른쪽 8px은 메인 창의 `.tb-trail`과 분리 창의 막대에 안쪽 여백으로 줘요. 둥근 모서리: macOS는 창을 둥글게 그리지만 페이지 화면은 그 위에 네모로 남아서(tauri#14165) 모서리마다 네모 바탕이 보였어요. webview.rs `own_page`가 macOS에서 `round_corners(ns_window)`로 창의 content view 레이어에 `cornerRadius` 16과 `masksToBounds`를 줘요(objc2 `msg_send!`).
- 끄기 전 확인: main.rs의 `RunEvent::WindowEvent { label: "main", CloseRequested }`에서 `working_agents`(에이전트이고 살아 있고 상태가 `Running`이고 데몬에 남지 않는 것, `Agent::kept`가 거짓)를 보고, `may_close(quit_ok, working, quit_asked)`가 거짓이면 `api.prevent_close()` 하고 메인 창에 `app://quit-ask`(그 워크트리 경로 목록)을 보내요. `useQuitAsk`(src/quitAsk.ts, `App`에서만)가 `ask()`로 묻고 `quit_app(quit)`로 답해요. `quit: true`면 `quit_ok`를 세우고 메인 창을 다시 닫아서, 평소 닫기와 같은 길(`Destroyed` → `app.exit(0)` → `RunEvent::Exit`)로 가요. `RunEvent::Exit`은 데몬에 남는 터미널(`Agent::kept`)을 빼고 에이전트를 끝내고, `daemon_link::shutdown`(데몬에 남은 이 앱의 채팅 런타임 끝내기, 터미널은 남김)을 불러요. 완전히 끝내기는 `quit_all` 명령이에요(`ipc.quitAll`, settings/GeneralSection.tsx). `quit_all` 표시를 세우고 같은 길로 닫으면, `RunEvent::Exit`이 모든 에이전트를 끝내고 `daemon_link::quit_all`(데몬의 이 앱 것 모두 끝내기, 데몬 멈추기)을 불러요. → [백그라운드 데몬](../../architecture/daemon.md) 단계 6 `quit_asked`는 물은 시각이고 답이 오면 지워요. 시험: main.rs `closing_asks_only_while_agents_work_and_a_stuck_ask_lets_it_go`.
- 권한(capabilities/default.json): start-dragging, minimize, toggle-maximize, close, set-title, request-user-attention, 알림 셋(`notification:allow-is-permission-granted`, `allow-request-permission`, `allow-notify`). 권한 없이 부르면 실행 중에 거부돼요
- 로고(`LogoMotion`, LogoMotion.tsx): 검은 공으로 만든 메타볼 M이에요. 양쪽 두 덩어리(오케스트라)는 위·아래 공이 목으로 이어져 있고, 가운데 아래 작은 공이 지휘자예요. 공들을 흐린 뒤 알파 경계로 다시 자르는 SVG 필터로 이음새를 매끄럽게 해요. 색은 테마의 글자색(`--mae-text`, 글자 옆에서는 그 글자색)을 따라서 타일 없이 그려요. 정사각형이에요(viewBox `-4 -6.5 56 56`). 위쪽 막대에서는 정지 상태예요. 움직이는 로딩 로고는 멈춰 있을 땐 정지 로고와 똑같고, 돌기 시작하면 색이 있는 빛 버전으로 서서히 바뀌었다가(`lit`) 제자리에 돌아오기 직전 다시 원래 색으로 돌아와요. 각 덩어리는 한 바퀴를 다 돌아 자기 자리로 돌아와요. 빛 버전은 공 다섯 개에 색(`BALL_COLORS`)을 주고 공마다 중심이 흰색이에요. 덩어리끼리 겹치는 곳은 `mix-blend-mode: plus-lighter`(가산 혼합)로 더해지고, 은은한 빛 번짐과 로고 중심의 흰빛이 있어요(시험 중).
- 앱 아이콘(검은 둥근 모서리 사각형 타일 위 옅은 로고. 2026-11-15에 원 타일에서 바꿨어요, 사용자 요청. 타일 색은 2026-11-18에 진회색 `#111`에서 검정 `#000`으로 바꿨어요, 사용자 요청 "데스크탑 로고 배경이 약간 진회색이지? 검은색으로"): 같은 모양을 `src-tauri/icons/icon-source.svg`로 둬요. SVG에서 바로 각 크기를 만들면 로고를 잇는 goo 필터(흐림 + 가파른 알파 문턱)가 가장자리 중간색을 없애 작은 크기에서 계단이 져요. 그래서 `npx tauri icon src-tauri/icons/icon-source.svg -o <임시폴더> --png 4096`으로 크게 한 장 그리고, 1024로 Lanczos 축소한 PNG를 `npx tauri icon <그 PNG>`에 넣어 모든 크기를 만들어요(2026-11-18). 안드로이드·iOS 폴더는 지웠어요. 웹사이트 파비콘(maestro-web `public/icon.png`, 256px)도 같은 4096 그림을 줄여 만들어요. 아이콘을 바꾼 뒤에는 앱을 다시 빌드해야 실행 파일에 들어가요(`build.rs`를 건드려 다시 빌드). **macOS 아이콘은 따로예요**: `src-tauri/icons/icon-source-mac.svg`는 같은 타일과 로고를 애플 아이콘 격자에 맞춘 것이에요(1024 캔버스 안에 824 크기, 모서리 185, 둘레 100은 비워요). 같은 방법(4096으로 그려 1024로 줄이기)으로 만든 PNG에서 `icon.icns`만 가져와요. `tauri.conf.json`의 `bundle.icon`에 `icons/icon.icns`가 있어야 맥 번들이 그것을 써요(없으면 128px PNG를 키워 써요). Windows 아이콘은 지금처럼 큰 타일이에요.
- 로딩 화면(`LogoLoading`): 2026-12-09부터 28px 회전 원이에요(사용자: "기존 로고 에니메이션으로 로딩하던 것들 다 그냥 원형로딩으로 바꾸자.. 조금 부담스러운거 같아. 대신 로고 애니메이션이 초기화면에 들어갔으니 이걸로 만족할래"). 아래는 그 전까지 쓰던 움직이는 로고 루프의 기록이에요(`LogoMotion`의 `moving`, 지금은 쓰는 곳이 없어요). 움직이는 로고는 빈 가운데 화면의 `LogoLive`(웹사이트와 같은 코드)로 옮겨 갔어요.
  - 로고 모양으로 잠깐 멈춰요.
  - 지휘자가 먼저 출발하고 오케스트라가 조금 늦게 따라와요.
  - 셋이 가운데 쪽으로 모여(완전히 한 점이 되지 않고 세 갈래가 보이게, `GATHER` 0.62) 녹아 붙은 채 한 바퀴 더 돌아요. 그동안 공들이 각자 조금씩 엇갈려 퍼졌다 모였다를 세 번 반복해서 꼬물거려요(`WIGGLES`, `WIGGLE`). 공마다 크기도 제 박자로 커졌다 작아졌다 해요(`PULSES`, `PULSE`).
  - 다음 자리로 퍼지면서 각자 그 자리 모양이 돼요. 그래서 매 단계 끝에 정확히 로고 모양이에요.
  - 화면의 모든 로딩 로고는 시계 하나로 함께 움직여요(`LogoMotion.tsx`의 `moving` 집합 + `requestAnimationFrame` 하나). 로고가 화면에 붙는 순간 ref 콜백으로 등록되고 떨어지면 빠져서, 어느 컴포넌트에서 쓰든 따로 신경 쓸 게 없어요. 로딩 로고가 하나도 없으면 시계도 멈춰요.
  - 설정에서 모션을 끄면 멈춘 로고로 보여요. 운영체제의 동작 줄이기(Windows의 애니메이션 효과 끔)는 따르지 않아요. 로딩 표시까지 멈추면 로딩 중인지 알 수 없어서예요.
  - (예전) "프로젝트와 에이전트를 읽는 중…" 화면에 썼어요. 지금 그 화면과 글자 옆 작은 로딩 표시는 모두 회전 원(`.spinner`)이에요.

## 제약과 알려진 문제

- macOS 창 버튼의 자리는 처음(14, 18)에 Mac에서 보니 막대 가운데보다 2pt쯤 위라 (14, 20)으로 내렸어요. (14, 20), 둥근 모서리 16px, 오른쪽 8px, 전체 화면은 아직 Mac에서 보지 않았어요. 모서리 반지름은 macOS 26의 제목 표시줄만 있는 창 기준 값이라, 다른 macOS 버전에서는 창의 모서리와 조금 다를 수 있어요. 창 끌기, 더블클릭, 세 버튼의 동작도 Mac에서 확인 안 됨이에요.
- 막대 왼쪽 안쪽 여백(12px)과 버튼 사이 4px 틈은 드래그 영역이 아니에요. 창을 끌려면 가운데 빈 곳(분리 창은 프로젝트 이름도)을 잡아요.
- 분리 창이 아주 좁으면 프로젝트 이름이 먼저 말줄임으로 줄어요(최대 240px).

## 결정 기록

- 2026-12-11 (사용자: 맥 Dock 아이콘 사진과 함께 "로고가 사진처럼 뭐에 감싸져 있어"): macOS 26은 애플 격자(1024 안의 824 타일)를 채우지 않는 아이콘을 회색 타일 안에 넣어 보여요. 우리 타일은 캔버스의 93%를 채웠고, 번들 아이콘 목록에 `icon.icns`가 없어서 맥은 128px PNG에서 아이콘을 만들었어요. 맥용 소스를 격자에 맞춰 따로 두고 `icon.icns`를 목록에 넣었어요. 맥에서 아직 보지 않았어요.
- 2026-12-08 (사용자: "우리 특정상황에서 탭을 창 탭까지 올려버리게 했는데 이러면 창잡고 드래그 등등 유용한 이펙트가 안되고 넘 특정상황에서만 위로 올라오니까 그냥 한 칸 밑에 있는 걸 유지해보리자"): 위쪽 막대에 탭이 올라오지 않아요. 막대의 가운데는 늘 창을 끄는 빈 곳(`BarSpace`, `.tb-space`)이고, 왼쪽·오른쪽 버튼 묶음은 와이드에서도 내용만큼의 폭이에요. → [가운데 화면 탭](stage-tabs.md)
- 2026-12-08 (사용자가 Mac에서 보고: 버튼 위쪽 여유가 부족함, 창의 둥근 모서리 뒤로 각진 배경이 보임, 오른쪽 패널 버튼이 창 끝에 붙어 잘림, 그리고 "전체 화면일 때는 그 여백을 없애서"): 버튼을 2pt 내리고(y 18 → 20), 페이지를 창 모서리에 맞춰 자르고, 막대 오른쪽에 8px을 두고, 전체 화면에서는 왼쪽 자리를 비우지 않게 했어요.
- 2026-12-08 (사용자: Mac에서 개발 빌드를 띄워 보고 "흠 보니까 알겠네 가장 중요한 문제가 있어. mac의 창버튼이 아니네"): macOS에서는 Windows 모양의 창 버튼을 그리지 않고 macOS의 창 버튼을 써요. 제목 표시줄을 다시 켜지 않고 Overlay로 깐 것은 막대(탭, 패널 토글, 끌기)를 그대로 두려는 것이에요. 버튼은 macOS 앱들처럼 막대 왼쪽 끝이에요. → 이슈 #68
- 2026-12-05 (사용자: "그리고 메모리와 알림은 왼쪽사이트 의 사용량 오른 쪽으로 붙이자. 메모리라는 글자도 없애버리고. 그리고 탭을 창 부분에 올려 버려", 이어서 "와이드인 경우에서만.."): 와이드에서 탭 줄을 창 막대로 올렸어요. 와이드는 패널이 창 끝까지 붙어서 막대 아래 탭 줄이 한 줄 더 쌓여 보였어요. 분할 화면은 묶음마다 탭 줄이 있어야 해서 그대로 두고, 분리·통합은 패널이 떠 있는 모양이라 탭이 패널 위에 붙어 있는 편이 맞아서 바꾸지 않았어요. 확인할 일과 메모리 경고는 사이드바 바닥의 사용량 옆으로 옮겼어요(사이드바를 숨기면 막대로 돌아와요). 메모리 경고는 글자 없이 아이콘만 남겼어요.
- 2026-12-01 (사용자: "열기·종료 경고", Orca와 맞추는 작업의 다섯 번째): 하던 일 중인 에이전트가 있을 때 앱을 끄면 먼저 물어요. Maestro는 앱이 꺼질 때 에이전트를 모두 끝내서(Orca는 터미널 세션을 데몬에 남기고 "완전히 끄기"일 때만 물어요) 실수로 ×를 누르면 일이 중간에 잘렸어요. 쉬는 에이전트는 다시 켜면 대화를 이어 가니 묻지 않아요. 백엔드가 닫기를 붙잡는 방식이라 ×뿐 아니라 Alt+F4, 작업 표시줄 닫기도 같이 막아요.

- 2026-11-24: 창 밖 신호에 OS 알림을 더했어요(2026-11-13에 비목표로 뺀 것). 깜박임만으로는 어느 에이전트가 왜 기다리는지 창을 열어야 알 수 있었어요. 작업 표시줄 배지 아이콘은 여전히 없어요. → [OS 알림](os-notifications.md)

- 2026-11-19 (사용자: "좌우 사이드바 누르면 색칠해진 아이콘으로 바뀌게 토글 가능한가? 아이콘에 왼쪽이 찬 아이콘이 있나" → "아 그리고 최대화 최소화 버튼 X 옆에"): Lucide에는 칸이 채워진 패널 아이콘이 없어서 같은 틀에 칸만 채운 아이콘을 그려 넣었어요(icons.tsx `PanelLeftFilled`, `PanelRightFilled`). 열린 표시는 이제 아이콘뿐이에요(글자색을 진하게 하던 `data-on`은 뺐어요). 두 번째 말은 "창 버튼도 상태를 아이콘으로 보여 달라"로 읽어서, 최대화된 동안 가운데 버튼을 Windows처럼 겹친 두 네모로 바꿨어요(`win.isMaximized`, `onResized`). 이 해석은 제 판단이에요. 화면에서 확인하지 않았어요.

- 2026-11-17 (버그, 사용자: "창 위를 잡고 끄는 윈도우 로직이 없어"): 창 끌기를 `data-tauri-drag-region`에서 막대 전체의 `dragWindow`로 바꿨어요. 이 속성은 그 속성이 붙은 요소를 직접 누를 때만 동작해서 가운데 빈칸만 끌렸고, 막대의 여백·버튼 사이 틈·이름 위를 잡으면 아무 일도 없었어요. 실제 창 제목 막대처럼 컨트롤이 아닌 곳은 모두 잡히게 했어요.
- 2026-11-14: 개발 빌드와 설치 앱을 같이 켜 두면 구분이 안 됐어요(위쪽 막대에 앱 이름이 없어서 더 그랬어요). 개발 빌드(`import.meta.env.DEV`)에만 "dev 모드" 표시와 "Maestro (dev)" 창 제목을 붙였어요. 창 제목은 이제 시작할 때도 한 번 정해요(`useWindowAttention`의 `shown`이 -1에서 시작).
- 2026-11-14: 메인 창 위쪽 막대에서 로고와 "Maestro" 글자를 뺐어요. 요즘 데스크톱 앱(Linear, Zed, Orca 등)처럼 막대에는 조작만 두고, 앱 이름은 창 제목과 작업 표시줄이 보여 줘요. 분리 창은 어느 프로젝트 창인지 알아야 해서 이름만 남겼어요.
- 참고 영상(Codex 앱)처럼 프레임을 두껍고 둥글게 하고, 위쪽 막대를 프레임과 합쳤어요.
- 2026-11-13 (UI 구조 재구성 단계 2): 막대를 44px에서 36px로 줄이고 설정·뒤로/앞으로·업데이트를 이리로 모았어요. 예전에는 설정이 사이드바 아래와(사이드바를 숨기면) 캔버스 줌 막대 톱니에 있어서, 사이드바를 숨긴 채 전체 화면이거나 분리 창에 있으면 설정을 열 수 없었어요. 뒤로/앞으로는 마지막 탭 묶음 끝에 있어서 분할하면 자리가 움직였어요. 탭 줄을 창 위끝으로 올리는 Orca 방식은 패널 스타일과 분리 창이 막대를 전제로 해서 하지 않았어요.
- 드래그 영역을 막대 전체가 아니라 빈 칸(과 분리 창의 이름)에만 달았어요. 버튼이 드래그 영역 안에 있으면 클릭이 먹지 않을 수 있어요.
- 2026-11-13 (UI 구조 재구성 단계 5): 확인할 일 버튼을 채우고, 창 밖에서도 알 수 있게 제목 앞 "(N) "과 작업 표시줄 깜박임을 더했어요. OS 알림(알림 센터)과 작업 표시줄 배지 아이콘은 하지 않았어요(비목표).
- 2026-12-08 (사용자: "이게 새 터미널 만들끼 까지의 과정이 너무 기니까 이 버튼을 기본에 터미널 생성하고 열리는 것 까지 동작으로 하자 그리고 유틸 버튼은 활성화 되었을 떄 색이 좀 꽉찬 아이콘으로 토글되야 될듯 한데?"): 유틸 버튼도 오른쪽 패널 버튼처럼 열린 동안 칠한 아이콘(`PuzzleFilled`, Lucide 퍼즐과 같은 선에 면을 채움)으로 바뀌어요. 화면에서 확인하지 않았어요.
