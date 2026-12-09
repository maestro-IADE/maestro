---
title: 빈 가운데 화면 (아무것도 고르지 않았을 때)
area: ui
status: done
files: [src/StageHome.tsx, src/nodes/Attention.tsx, src/Workspace.tsx, src/styles.css]
related: [features/ui/add-project.md, features/ui/shortcuts.md, features/ui/attention.md, features/ui/quick-switch.md]
updated: 2026-12-09
---

# 빈 가운데 화면

## 요약

프로젝트도 탭도 고르지 않았을 때 가운데에 보이는 화면이에요. 로고, 안내 한 줄, 확인할 일(있을 때만), 프로젝트를 더하는 버튼 셋, 여기서 쓸 단축키 넷이 있어요.

## 동작

- 위에서 아래로: 로고(움직이는 Maestro 로고) → "왼쪽에서 프로젝트를 고르세요"(프로젝트가 하나도 없으면 안 보여요) → 확인할 일 → 버튼 `폴더 열기` · `저장소 클론` · `새 프로젝트` → 단축키 줄.
- 버튼은 사이드바 머리의 프로젝트 추가 메뉴와 같은 동작이에요([add-project.md](add-project.md)).
- 단축키 줄: 빠른 이동, 다음 확인할 일, 다음 에이전트, 설정. 왼쪽에 이름, 오른쪽에 키를 키캡으로 보여 줘요. 누르는 곳은 아니에요.
- 확인할 일: 있을 때만 테두리 상자로 보여요(폭 440px, 화면 높이 절반을 넘으면 스크롤). 위 막대 팝오버와 같은 목록이라 프로젝트별로 묶이고, 승인·신뢰·터미널에서 답하기·변경 보기·열기를 그 자리에서 해요([attention.md](attention.md)).
- 프로젝트를 읽는 동안은 이 화면 대신 "프로젝트와 에이전트를 읽는 중…"이 보여요.

## 구현

- `StageHome`(StageHome.tsx)을 `Workspace.tsx`의 무대가 `root` 없이 다 읽었을 때 그려요.
- 버튼은 `addProject` / `cloneProject` / `newProject`(Sidebar.tsx)를 불러요.
- 키는 `keysOf(id)`(shortcuts.ts)에서 가져와 `+`로 나눠 `kbd.keycap`으로 그려요. 단축키 표를 바꾸면 여기도 따라 바뀌어요.
- 확인할 일은 `AttentionGroups`(nodes/Attention.tsx)예요. 위 막대 팝오버도 같은 컴포넌트를 써요. 병합 요청의 변경 보기는 `MergeDiff`를 이 화면에서 띄워요.
- 스타일: `.stage-home*`(styles.css), 폭 340px(확인할 일이 있으면 440px).

## 결정 기록

- 2026-12-09 (사용자: 첫 모양에 "아니 안 좋아." → "확인할 일 정도는 넣을까?"): 확인할 일 목록을 위 막대 팝오버와 똑같이 넣고, 그 자리에서 답할 수 있게 했어요. 단축키 줄의 개수 표시는 목록과 겹쳐서 뺐어요.
- 2026-12-09 (사용자: Orca의 빈 화면과 나란히 보며 "뭔가 좀 허전하지?? 근데 나는 우리가 좀더 괜찮은 수준까지 왔으면 해 오르카 이상으로"): 확인할 일·일하는 중·최근 목록까지 넣은 초안을 보여 드렸고, 사용자가 "더 단순하게"를 골랐어요. 그래서 목록은 빼고 로고, 버튼 셋, 단축키 넷만 두었어요. 확인할 일 개수 하나만 살아 있는 정보로 남겼어요.
