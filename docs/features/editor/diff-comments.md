---
title: diff 줄 코멘트를 에이전트에게 보내기
area: editor
status: in-progress
files: [src/diffComments.ts, src/DiffCommenting.tsx, src/CodeView.tsx, src/styles.css, scripts/diff-comments-check.ts, src/worktreeModel.ts, scripts/worktree-model-check.ts]
related: [features/editor/code-editor.md, features/editor/file-explorer.md, features/worktrees/commit-push.md, features/agents/chat-runtime.md]
updated: 2026-12-04
---

# diff 줄 코멘트

## 요약

에이전트가 바꾼 코드를 "변경 비교"로 보면서 줄마다 코멘트를 남기고, 여러 파일에 남긴 코멘트를 모아 그 에이전트에게 한 번에 보내요. 에이전트는 파일·줄·그 줄의 내용·코멘트가 번호대로 적힌 메시지 하나를 받아요. 코드 리뷰를 채팅에 옮겨 적지 않아도 돼요.

## 동작

- **어디서:** 에이전트 폴더의 파일을 변경 비교로 열었을 때, 오른쪽(지금 파일)에서만 돼요. 작업 중 범위와 브랜치 전체 범위 모두 돼요. `~/.maestro` 문서처럼 에이전트 폴더가 아닌 파일에는 없어요.
- **누구의 코멘트인가:** 화면의 에이전트(그 탭 묶음에서 파일 아래에 있는 에이전트)가 그 파일의 폴더에서 일하면 그 에이전트의 코멘트예요. 한 폴더에 에이전트가 여럿이면 코멘트 목록이 에이전트마다 따로이고, 보내기는 화면의 에이전트에게 가요(사용자가 더한 에이전트의 변경을 보며 남긴 코멘트가 폴더의 첫 에이전트에게 가지 않아요). 화면의 에이전트가 다른 폴더 것이거나 없으면 그 폴더의 첫 에이전트예요.
- **남기기:** 줄 번호나 그 앞 여백을 누르면 그 자리에 작은 코멘트 칸이 떠요. 마우스를 올린 줄의 여백에 `+`가 보여요.
  - Enter로 저장, Shift+Enter로 줄바꿈, Esc나 바깥 클릭으로 닫아요. 한글 조합 중 Enter는 저장하지 않아요.
  - 한 줄에 코멘트는 하나예요. 코멘트가 있는 줄을 다시 누르면 고치거나 `삭제`할 수 있어요. 글을 다 지우고 저장해도 지워져요.
- **표시:** 코멘트가 있는 줄은 여백에 점, 줄에 옅은 강조가 생겨요. 점에 마우스를 올리면 코멘트가 보여요.
- **보내기:** 그 에이전트에게 코멘트가 하나라도 있으면 편집기 머리줄에 `코멘트 N개 보내기`와 `버리기`가 보여요(그 에이전트의 어느 파일을 열어도). 버튼 툴팁에 목록이 있어요.
  - 보내면 메시지 하나로 에이전트에게 가고, 코멘트는 비워져요. 에이전트가 작업 중이면 지금 턴이 끝난 뒤 이어서 받아요(채팅 보기), CLI 보기에서는 바로 입력돼요. 에이전트가 꺼져 있으면 켜서 보내요.
  - `버리기`는 확인 창을 거쳐 그 에이전트의 코멘트를 모두 지워요.
- **보내는 메시지:**
  ```
  바뀐 코드에 남긴 리뷰 코멘트 2개예요. 각 줄을 확인하고 반영해 주세요 (줄 번호는 코멘트를 쓸 때 기준이에요).

  1. src/a.ts:12
     > const x = 1;
     이름을 count로 바꿔 주세요

  2. src/b.ts:3
     > import y
     안 쓰는 import예요
  ```
  파일 이름, 줄 순서로 정렬돼요. 인용 줄은 코멘트를 쓸 때의 내용(앞뒤 공백 빼고 200자까지)이에요.

## 구현

- `src/diffComments.ts`: `DiffComment {rel, line, quote, text}`, `putComment`(한 줄 하나, 빈 글은 삭제, 정렬), `commentMessage`, zustand `useDiffComments`(에이전트 폴더 키 `agentKey`: 슬래시 통일, 소문자), `setComment`, `clearComments`, `useAgentComments`.
- `src/DiffCommenting.tsx`
  - `useDiffCommenting(editor, agent, rel)`: diff 오른쪽 편집기에 `glyphMargin`을 켜고, `onMouseDown`(여백·줄 번호 영역 → 코멘트 칸), `onMouseMove`(`cmt-add` 꾸밈 하나), 코멘트 줄 꾸밈(`cmt-mark`, `cmt-line`, hover 메시지)을 `createDecorationsCollection`으로 둬요.
  - `CommentPop`: body에 띄우는 고정 위치 칸(`.cmt-pop`).
  - `SendComments`: 머리줄 버튼. `ipc.send(root, agent, commentMessage(list))` → 성공하면 `clearComments`.
- `CodeView.tsx`: diff의 오른쪽 편집기를 `diffEd`로 들고, 그 파일이 에이전트(워크트리나 프로젝트 폴더) 것일 때만 켜요(`owner`). 코멘트의 주인은 순수 `commentAgent(base, under)`(worktreeModel.ts)예요: `under`(그 묶음의 `Group.path`, 파일 아래의 에이전트)의 폴더가 `base`와 같으면 `under`, 아니면 `base`(폴더의 첫 에이전트의 키). 그 키를 `useDiffCommenting`과 `SendComments`에 넘겨요. 저장(`diffComments.ts`)은 에이전트 키별 그대로예요.
- 시험: `scripts/diff-comments-check.ts`, `commentAgent`는 `scripts/worktree-model-check.ts`(`npm test`).

## 제약과 알려진 문제

- 화면에서 확인하지 않았어요(2026-11-25).
- 코멘트는 메모리에만 있어요. 앱을 다시 켜면 사라져요. 창마다 따로예요(다른 창에서 남긴 코멘트는 그 창의 버튼으로만 보내요).
- 왼쪽(지운 줄)에는 남길 수 없어요. 지운 코드에 대한 말은 근처 줄에 남겨야 해요.
- 파일이 바뀌어 줄이 밀리면 점은 원래 줄 번호에 남아요. 메시지의 인용 줄로 에이전트가 찾아요.
- 여러 줄 범위 코멘트는 없어요(한 줄씩).
- 코멘트를 남긴 뒤 화면의 에이전트를 같은 폴더의 다른 에이전트로 바꾸면, 머리줄 버튼과 줄 표시는 새 에이전트의 코멘트를 보여요. 앞 에이전트의 코멘트는 그 에이전트로 돌아가면 다시 보여요.

## 결정 기록

- 2026-12-04 (워크트리 그릇 넷째 단계): 코멘트의 주인을 "파일의 폴더(= 첫 에이전트)"에서 "화면의 에이전트가 그 폴더에서 일하면 그 에이전트"로 바꿨어요. 한 폴더에 에이전트가 여럿이면 변경 목록은 같아도 누구의 일을 리뷰하는지는 화면의 에이전트가 말해 줘요. 예전 규칙이면 사용자가 더한 에이전트의 변경에 단 코멘트가 첫 에이전트에게 가요. 에이전트가 하나인 폴더는 달라지지 않아요(화면의 에이전트 = 첫 에이전트).

- 2026-11-25 (사용자: "123다 구현해봐", MVP 남은 것 2 = diff 줄 코멘트를 에이전트에 보내기): 코멘트는 바로 보내지 않고 모아서 한 번에 보내요. 리뷰는 보통 여러 곳을 본 뒤 한꺼번에 고치게 하는 일이고, 하나씩 보내면 에이전트가 턴을 여러 번 돌아요. 보내는 길은 채팅 입력창과 같은 `send_message`라 채팅·CLI 보기, 작업 중·쉬는 중 모두 같은 규칙을 따라요. 줄 번호가 밀려도 찾을 수 있게 인용 줄을 같이 보내요.
