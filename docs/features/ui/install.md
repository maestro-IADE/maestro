---
title: 설치 (서명 전 빌드 열기)
area: ui
status: partial
files: [README.md]
related: [features/ui/auto-update.md, reference/release.md, features/ui/first-run.md]
updated: 2026-12-11
---

# 설치

## 요약

[최신 릴리스](https://github.com/maestro-IADE/maestro/releases/latest)에서 OS에 맞는 파일을 받아 설치해요(Windows `.exe`/`.msi`, macOS `.dmg`, Linux `.AppImage`/`.deb`/`.rpm`). 빌드에 아직 코드 서명이 없어서 Windows와 macOS가 처음 열 때 막을 수 있어요. 아래처럼 한 번 열어 주면 그다음부터는 그냥 열려요. 설치한 뒤에는 [첫 실행 안내](first-run.md)가 에이전트 설치부터 첫 에이전트까지 이어 줘요.

## 동작

**Windows: SmartScreen**
- "Windows의 PC 보호"(Windows protected your PC) 창이 뜨면 **추가 정보**(More info)를 누르고 **실행**(Run anyway)을 눌러요.
- 게시자가 "알 수 없는 게시자"로 나오는 것은 서명이 없어서예요.

**macOS: "손상되었기 때문에 열 수 없습니다"**
- `.dmg`에서 Maestro를 응용 프로그램 폴더로 옮긴 뒤 터미널에서 한 번 실행해요.

  ```sh
  xattr -dr com.apple.quarantine /Applications/Maestro.app
  ```

- 앱이 실제로 손상된 것이 아니에요. macOS는 인터넷에서 받은, 서명·공증 안 된 앱에 격리 표시(`com.apple.quarantine`)를 붙이고 "손상됨"으로 막아요. 위 명령은 Maestro 한 앱에서만 그 표시를 지워요.
- 다른 곳에 두었다면 경로를 그 자리로 바꿔요.

**Linux**: 서명 경고는 없어요. AppImage는 실행 권한(`chmod +x`)을 주고 열어요.

## 제약과 알려진 문제

- 코드 서명이 없어요(#44). macOS Developer ID 서명·공증과 Windows 코드 서명 인증서는 아직이에요.
- 이 안내는 실제 Mac에서 확인하지 않았어요. 명령은 서명 안 된 앱을 여는 일반적인 방법이에요.
- 자동 업데이트로 바뀐 앱도 같은 이유로 막힐 수 있어요. → [자동 업데이트](auto-update.md)

## 결정 기록

- 2026-12-11 (#44, 지금 할 수 있는 부분): 서명 전까지는 안내로 막아요. README "Try it"과 이 문서에 넣었어요. 릴리스 워크플로(`.github/`)는 건드리지 않았어요.
- 2026-12-11 (#44, 열린 질문 정리): macOS는 "오른쪽 클릭 → 열기"나 "시스템 설정 → 개인정보 보호 및 보안 → 그래도 열기" 대신 `xattr` 한 줄로 했어요. "손상됨" 메시지에는 "그래도 열기"가 나오지 않는 경우가 있어서, 언제나 통하는 쪽을 골랐어요. `sudo`는 붙이지 않았어요(응용 프로그램 폴더의 앱은 보통 사용자 소유). 안 되면 `sudo`를 붙이면 돼요.
- 2026-12-11 (#44): 앱 안(첫 실행 안내)에는 넣지 않았어요. 막힌 앱은 켜지지 않으니 앱 안의 글은 볼 수 없어요.
