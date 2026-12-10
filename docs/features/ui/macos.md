---
title: macOS에서
area: ui
status: partial
files: [src/shortcuts.ts, src/platform.ts, src/settings/AgentsSection.tsx, src/settings/AboutSection.tsx, src/Canvas.tsx, src-tauri/src/openin.rs, src-tauri/src/catalog.rs, src-tauri/src/main.rs, src-tauri/src/fileops.rs, scripts/mac-check.ts]
related: [features/ui/macos-system.md, features/ui/shortcuts.md, features/ui/menus-and-dialogs.md, features/ui/window-frame.md]
updated: 2026-12-11
---

# macOS에서

## 요약

앱은 Windows에서 만들고 다듬었어요. macOS에서 다르게 보이거나 움직여야 하는 것을 모았어요(이슈 #68). 아직 실제 Mac에서 하루 써 본 적은 없어요. 코드로 할 수 있는 것만 했고, 그 코드는 PR의 macOS CI가 컴파일·시험해요.

## 동작

| 무엇 | macOS에서 | 어디 |
| --- | --- | --- |
| 단축키 | Ctrl 대신 ⌘도 받아요(Ctrl도 돼요). 툴팁·설정 → 단축키·빠른 이동은 ⌘⇧F처럼 기호로 보여요 | `shortcuts.ts` `keysFor` |
| 캔버스 확대 | ⌘+휠도 확대해요(트랙패드 핀치는 원래 Ctrl+휠로 와요) | `Canvas.tsx` |
| PATH | Finder·Dock에서 연 앱도 셸과 같은 PATH를 써요 → [macOS 시스템 연동](macos-system.md) | `main.rs` `use_shell_path` |
| 휴지통 | Finder 휴지통으로 옮겨요 → [macOS 시스템 연동](macos-system.md) | `fileops.rs` |
| 폴더 열기 | "Finder에서 열기" | `openIn.tsx`, `openin.rs` |
| 편집기로 열기 | PATH에 셸 명령이 없어도 /Applications, ~/Applications의 앱 번들 안 실행 파일을 찾아요(VS Code, Cursor, Windsurf, Zed의 `cli`) | `openin.rs` `mac_bundle` |
| 설치 안내 | Node.js는 `brew install node`(Linux는 nodejs.org). Grok·Hermes는 OS별 설치 명령(`Install::Script`, #95)을 써요: Hermes는 macOS에서도 앱 안에서 `install.sh`로 설치하고 안내 페이지도 macOS용 문서로 가요. Grok은 macOS 명령이 없어 안내만 보여요 | `platform.ts`, `catalog.rs` |
| 캔버스 지우기 | Delete와 함께 Backspace도 | `Canvas.tsx` |

## 제약

- 실제 Mac에서 돌려 보지 않았어요. 글꼴과 스크롤 느낌은 아직 손대지 않았어요(남은 일). 메뉴 막대는 [macOS 시스템 연동](macos-system.md)에 있어요.
- 앱 문구에 직접 쓴 "Ctrl+…"는 툴팁 위주로 바꿨어요. 문서·에이전트 안내 글 속 키는 그대로예요.
- Grok은 macOS 설치 명령을 확신할 수 없어 안내 페이지(docs.grok.com)로 보내요.

## 결정 기록

- 2026-12-11: 키 표는 Ctrl로 적고 보일 때만 ⌘로 바꿔요(`keysFor`). 표를 OS별로 둘로 두면 키 겹침을 한곳에서 볼 수 없어요. 순수 함수로 두고 플랫폼을 인자로 받아 Node 시험(`mac-check.ts`)에서 둘 다 확인해요.
- 2026-12-11: OS별 설치 명령은 #95의 `Install::Script { windows, unix, url, text }`가 맡아요. 이 브랜치의 OS별 안내 글은 병합 때 그쪽으로 합쳤어요(앱 안 설치가 남아야 해요). Hermes 안내 페이지 주소만 `per_os(windows, unix, cfg!(windows))` const fn으로 골라요: Windows는 windows-native 페이지, 그 밖은 문서 첫 페이지예요.
- 2026-12-11: 편집기 앱 번들 찾기는 PATH 다음 순서예요. 사용자가 셸 명령을 깔았으면 그것이 먼저예요.
