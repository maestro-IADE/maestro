---
title: 웹 (유틸 패널의 브라우저)
area: ui
status: in-progress
files: [src-tauri/src/browser.rs, src-tauri/src/main.rs, src/cdp.ts, src/web.ts, src/WebView.tsx, src/UtilPanel.tsx, src/termList.ts, src/icons.tsx, src/styles.css]
related: [features/ui/util-panel.md, features/ui/browser-tab.md]
updated: 2026-12-08
---

# 웹 (유틸 패널의 브라우저)

## 요약

유틸 패널의 두 번째 탭이에요. 워크트리마다 브라우저 페이지가 하나씩 있어서, 터미널에서 돌린 dev 서버(`localhost`)나 아무 사이트를 작업 옆에서 열어 보고 눌러 쓸 수 있어요. 다음 단계는 에이전트가 같은 페이지를 다루는 것이에요(이슈 #54).

## 동작

- **열기:** 유틸 패널 머리의 지구본 탭(`Globe`, "웹")이에요. 터미널 탭 바로 오른쪽에 있어요. 터미널 탭이나 터미널 카드를 누르면 다시 터미널로 가요.
- **페이지:** 워크트리마다 하나예요. 화면의 워크트리를 바꾸면 그 워크트리의 페이지로 바뀌어요. 마지막으로 연 주소는 이 컴퓨터에 남아서, 앱을 다시 켜고 처음 웹을 열면 그 주소가 다시 열려요.
- **주소 줄(높이 36):** [← 뒤로] [→ 앞으로] [↻ 새로고침(불러오는 중에는 × 멈추기)] [주소 입력].
  - Enter로 열어요. `http://` 같은 앞부분이 없으면 붙여요. 이 컴퓨터(`localhost`, `127.…`)는 http, 다른 곳은 https예요. 점·포트가 없는 말이나 띄어쓰기가 있으면 Google 검색이에요.
  - 아무것도 연 적이 없으면 주소 입력에 바로 커서가 가요. Esc는 입력을 그만두고 페이지 주소로 돌려놔요.
- **페이지 쓰기:** 누르기, 끌기, 휠 스크롤, 우클릭(페이지의 메뉴), 키 입력이 그대로 페이지로 가요. 한글은 조합이 끝난 글자가 들어가요. 붙여넣기는 이 컴퓨터 클립보드의 글자예요. Ctrl+C·Ctrl+X는 페이지에서 고른 글자를 이 컴퓨터 클립보드에도 넣어요.
- **새 창:** 페이지가 새 창(새 탭 링크, `window.open`)을 열면 같은 페이지에서 그 주소로 가요.
- **알림창:** 페이지의 alert·confirm·prompt는 바로 "확인"으로 닫혀요(보여주지 않아요).
- **로그인:** 사이트 로그인은 Maestro 전용 브라우저 프로필(`~/.maestro/browser`)에 남아요. 평소 쓰는 Chrome·Edge의 로그인과는 따로예요.
- **브라우저가 없을 때:** "Edge나 Chrome이 없어요. 웹을 쓰려면 둘 중 하나를 설치하세요"가 떠요.

## 구현

- **브라우저(`browser.rs`):** 이 컴퓨터에 깔린 Edge나 Chrome(macOS는 Chrome·Edge·Chromium·Brave, Linux는 PATH의 chrome·chromium·edge)을 창 없이(`--headless=new`) 하나 띄워요. 내려받지 않아요.
  - 프로필 `~/.maestro/browser`, DevTools 포트는 비어 있는 아무 번호(`--remote-debugging-port=0`, 127.0.0.1)예요. 브라우저가 프로필에 쓰는 `DevToolsActivePort`(포트, 소켓 경로)를 읽어요.
  - 그 소켓은 앱 자신의 화면만 열 수 있어요(`--remote-allow-origins`: dev 서버 `http://localhost:1420`, 빌드 앱 `http://tauri.localhost`·`https://tauri.localhost`·`tauri://localhost`). 페이지 안의 사이트는 못 열어요.
  - `browser_start(scale)`(async 명령): 살아 있는 것이 있으면 그대로(앱이 다시 켜졌을 때 남아 있던 것도), 없으면 새로 띄우고 15초까지 기다려요. 앱이 끝날 때(`RunEvent::Exit`) 띄운 것을 꺼요.
  - 화면 배율: 새로 띄울 때 `--force-device-scale-factor=<화면 배율>`을 줘요. 이게 없으면 창 없는 브라우저는 배율을 흉내 내도 그림을 CSS 크기로 보내서(500×400 페이지가 배율 2에서도 500×400 그림) 늘려 그리느라 흐려요. 띄운 배율은 프로필의 `maestro-scale`에 적어 두고 `Endpoint.scale`로 알려요. 다른 배율(또는 모르는 배율)로 돌고 있으면 화면이 `Browser.close`로 닫고 다시 띄워요(`cdp.ts`, 두 번까지).
- **연결(`cdp.ts`):** 화면에서 브라우저 소켓 하나로 DevTools 프로토콜을 써요. 명령은 id로 답을 받고, 이벤트는 듣는 곳 모두에게 가요. 페이지는 같은 소켓의 평평한 세션(`Target.attachToTarget` `flatten`)으로 다뤄요.
- **페이지(`web.ts`):** `useWeb.pages`가 워크트리 폴더마다 `{targetId, sessionId, url, title, loading, back, forward}`예요.
  - 처음 연결하면 남아 있던 페이지를 닫아요(빈 페이지 하나는 남겨요: 페이지가 하나도 없으면 브라우저가 끝날 수 있어요). `Target.setDiscoverTargets`로 주소·제목 바뀜(`Target.targetInfoChanged`)을 받아요.
  - 새 페이지: `Target.createTarget` → `attachToTarget` → `Page.enable`, `Emulation.setFocusEmulationEnabled`(화면에 없어도 커서와 포커스가 살아요).
  - 마지막 주소: localStorage `maestro.webLast`(폴더별).
  - 새 창: `openerId`가 우리 페이지인 대상이 주소를 가지면 그 대상을 닫고 연 페이지에서 그 주소로 가요.
- **보기(`WebView.tsx`):**
  - 페이지 크기를 보기 크기에 맞춰요(`Emulation.setDeviceMetricsOverride`, CSS 픽셀, 화면 배율 그대로). 그래서 보기의 한 점이 페이지의 같은 점이에요. 크기가 바뀌면(`ResizeObserver`) 다시 맞춰요.
  - 그림은 `Page.startScreencast`(PNG, 배율만큼 큰 그림)의 프레임을 `<img>`에 바로 넣고, 프레임마다 `screencastFrameAck`를 보내요. 보기가 사라지면 `stopScreencast`예요.
  - 포인터: `Input.dispatchMouseEvent`(누르기·떼기·움직이기는 한 프레임에 한 번·휠). 키: 보이지 않는 `<textarea>`(페이지를 누르면 포커스)가 받아 `Input.dispatchKeyEvent`로 보내요. 조합 중인 키(`isComposing`, 229)는 보내지 않고, 조합이 끝나면 `Input.insertText`예요. 붙여넣기도 `insertText`예요.
- **유틸 패널:** `termList.tool`("term" | "web")이 보이는 탭이에요. 터미널을 보여주는 일(`show(폴더, id)`)은 터미널 탭으로 돌려요. 웹일 때 아래에 붙인 패널의 오른쪽 목록은 숨겨요.

## 제약과 알려진 문제

- 그림은 프레임이라 아주 빠른 애니메이션이나 영상은 끊겨 보일 수 있어요. PNG라 JPEG보다 프레임이 커요(넓은 패널에서 빠르게 스크롤하면 느려질 수 있어요).
- 앱 창을 배율이 다른 모니터로 옮기면 앱을 다시 켤 때까지 그 전 배율로 그려요.
- 마우스 모양(손가락, 글자 커서)이 페이지를 따라 바뀌지 않아요.
- 파일 올리기 창, 다운로드, 페이지의 alert 내용은 아직 안 보여요.
- 페이지는 워크트리마다 하나예요(탭 여러 개는 아직 없어요).
- macOS·Linux에서는 아직 확인하지 않았어요.

## 결정 기록

- 2026-12-08 (사용자: "화질이 구린데??"): 원인은 둘이었어요. ① 창 없는 브라우저는 배율 흉내(`deviceScaleFactor`)를 줘도 그림을 CSS 크기로 보내서, 배율이 1보다 큰 화면에서 늘려 그려 흐렸어요(배율 2로 500×400 페이지 → 500×400 그림, 따로 재 봤어요). 브라우저를 `--force-device-scale-factor`로 띄우니 1000×800이 왔어요. ② JPEG 80이 글자를 뭉갰어요. 그래서 화면 배율로 띄우고 그림을 PNG로 바꿨어요. 앱 안에서는 아직 확인하지 않았어요.

- 2026-12-08 (사용자: "클로드는 어디까지 되어 있지? 에이전트 조작까지인가?" → "둘 다 하자. 웹 탭부터 시작해줘"): 유틸 패널에 웹 탭을 먼저 만들고, 에이전트가 같은 페이지를 다루는 것(#54)은 다음 단계로 했어요.
  - 방식: 전에 해 본 네이티브 웹뷰(자식 웹뷰, 위에 겹친 창)는 앱 화면을 깨뜨렸어요(→ [브라우저 탭](browser-tab.md)). 이번에는 앱 위에 아무것도 겹치지 않아요. 창 없는 Edge/Chrome을 DevTools 프로토콜로 다루고, 그 화면을 프레임으로 받아 패널 안에 그려요. 패널은 그냥 HTML이라 위치·크기·겹침·분할을 다 따라가요.
  - 같은 연결로 에이전트도 페이지를 다룰 수 있어서(#54) 사용자가 보는 페이지와 에이전트가 다루는 페이지가 같아요. 앱 자신의 웹뷰에 디버깅 포트를 여는 방식은 에이전트가 Maestro 화면까지 만질 수 있어서 쓰지 않았어요.
  - 먼저 이 컴퓨터에서 창 없는 Edge로 시작(0.4초), 이동, 클릭, 한글 입력, 프레임 받기가 되는 것을 따로 확인했어요. 앱 안에서는 화면으로 확인하지 않았어요.
