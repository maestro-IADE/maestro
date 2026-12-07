---
title: 끌 때 따라다니는 잔상 없애기
area: ui
status: done
files: [src/ui/dragImage.ts, src/main.tsx, src/RightPanel.tsx]
related: [features/ui/util-panel.md, features/ui/stage-tabs.md, features/editor/file-explorer.md]
updated: 2026-12-08
---

# 끌 때 따라다니는 잔상 없애기

## 요약

무엇을 끌든 포인터 밑에 그 요소의 반투명 복사본(브라우저가 그리는 끌기 그림)이 따라다니지 않아요. 끌리는 것은 제자리에서 보여요. 유틸 카드는 놓일 자리로 가 있고, 탭과 놓을 곳은 칠해져요.

## 동작

- 앱의 모든 창, 모든 끌기에 해당해요: 유틸 카드와 그룹, 가운데 탭, 사이드바 줄, 문서 목록, 선택한 글자.
- 파일 트리에서 파일을 끌 때의 작은 칩(아이콘과 파일 이름)은 남겨요. 캔버스나 터미널로 무엇을 옮기는지 보여 주는 표지라서 잔상이 아니에요.
- OS에서 앱으로 끌어오는 파일은 OS가 그려서 그대로예요.

## 구현

- `src/ui/dragImage.ts` `hideDragImages()`: `document`의 `dragstart`에서 1×1 투명 GIF로 `setDragImage`. React의 핸들러(루트에 붙어요)가 먼저 돌고 이 리스너가 뒤에 돌아요. `main.tsx`가 창마다 한 번 불러요.
- 제 그림을 쓰는 끌기는 `keepDragImage(e.nativeEvent)`로 표시해요. 지금은 `RightPanel.tsx` 파일 트리의 칩 하나예요.

## 제약과 알려진 문제

- 새 끌기가 제 그림을 그리려면 `keepDragImage`를 불러야 해요. 부르지 않으면 투명 그림으로 덮여요.

## 결정 기록

- 2026-12-08 (사용자: "dnd시 이 잔상은 없애도 될꺼 같아. 이게 웹이펙트인가? 여튼 프로젝트 자체에서 없어도 될거 같아"): 브라우저가 끌기 때 그리는 반투명 복사본을 앱 전체에서 껐어요. 유틸 카드는 이제 끄는 동안 직접 자리를 옮겨서 복사본이 두 번째 그림일 뿐이에요. 파일 트리의 칩은 요소의 복사본이 아니라 따로 만든 표지라서 남겼어요.
