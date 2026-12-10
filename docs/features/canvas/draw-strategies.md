---
title: 내용 종류별 그리기 전략 (maestro guide draw)
area: canvas
status: in-progress
files: [src-tauri/src/helper.rs, src-tauri/src/control.rs, src-tauri/src/bin/maestro-cli.rs, src-tauri/src/agent.rs, src-tauri/seed/playbooks/default.md]
related: [features/canvas/structure-drawing.md, features/canvas/draw-helper.md, features/canvas/zones.md]
updated: 2026-12-11
---

# 내용 종류별 그리기 전략

## 요약

에이전트가 캔버스에 그릴 때 내용의 종류(구조, 흐름, 비교, 차례, 상황, 묶음, 결과)를 먼저 고르고, 종류마다 정해진 모양대로 `draw` 한 번에 그리게 하는 안내예요. 안내는 `maestro guide draw`로 읽어요. 같은 안내에 호출을 적게 그리는 규칙과, 직접 그릴지 그리기 도우미에게 맡길지의 기준이 들어 있어요. 이슈 #73.

## 동작

- `maestro guide draw`: 안내를 글로 보여 줘요(JSON 한 줄이 아니라 그대로 읽히는 글).
  - 종류표: 종류마다 언제 쓰는지, `layout`, 모양과 규칙.
    - 구조: `tree`(안은 `grid`). 영역 = 경계, 블록 = 책임 하나, 화살표 = 약속. 블록 12개 안.
    - 흐름: `flow`. 블록 = 한 걸음, 화살표가 순서. 되돌아가는 선은 하나까지.
    - 비교: `grid`, 보기마다 `stack` 영역. 같은 순서의 같은 항목. 추천만 색. 화살표 없음.
    - 차례: 영역에 `steps`. 같은 그림을 여러 번 그리지 않아요.
    - 상황: 영역에 `states`.
    - 묶음: `stack: true`.
    - 결과: 그리지 않고 `maestro show`.
  - JSON 뼈대 두 개(흐름, 비교).
  - 싸게 그리기: 읽기는 `canvas --brief true` 한 번, 그린 뒤 다시 읽지 않기(답에 lint), 한 그림은 `draw --json` 한 번, 좌표·빈 body 빼기, 고칠 때는 바뀐 것만 같은 이름으로, lint는 `warn`만, `tidy`는 나눠 그렸을 때만.
  - 직접 그릴까 맡길까: 직접은 블록 8개 안, 한 걸음씩 짚는 설명, 질문과 같이 놓는 그림, 있는 그림 고치기. 도우미는 여러 파일을 읽어야 나오는 큰 구조, 블록 8개 넘는 그림, 일을 멈추지 않고 그려 둘 그림.
- `maestro help draw`, `maestro draw --help`: 이름을 준 명령의 도움말만 보여 줘요. 이름이 없거나 맞는 명령이 없으면 전체 목록이에요.
- 그리기 도우미: 전체 `maestro help` 대신 `maestro guide draw`(모양)와 `maestro help draw erase show focus step state relation`(JSON 칸과 쓸 수 있는 명령)을 한 번씩 읽고, `canvas --brief true`로 읽고, 종류를 골라 `draw` 한 번에 그려요. 도우미 토큰으로 `guide/draw` 길이 열려요.
- 에이전트 안내(`MAESTRO_HINT`)와 기본 지휘 런북의 "캔버스에 그리고 묻기"에 "무엇을 그리는지 먼저 고른다"가 들어갔어요.
- `draw` 도움말 끝에 "그린 뒤 canvas를 다시 읽지 않아도 돼요, 종류별 모양은 `maestro guide draw`"가 붙었어요.

## 구현

- `helper.rs`: `DRAW_GUIDE`(안내 글), `HELPER_PROMPT`의 2)~4) 단계.
- `control.rs`: ROUTES에 `guide draw` 한 줄, 길 `guide/draw`, `helper_may`에 `guide/draw`, `draw` 도움말 끝 한 문장.
- `bin/maestro-cli.rs`: 도움말에서 이름 준 명령만 고르기, 답이 `{"guide": 글}` 하나면 글 그대로 찍기(`guide coordinate`도 같아져요).
- `agent.rs` `MAESTRO_HINT`: 한 문장.
- `seed/playbooks/default.md`: 한 항목.
- 시험: `helper::tests::the_guide_names_a_shape_for_each_kind`(종류가 다 있는지, 뼈대 JSON이 읽히는지, 도우미가 읽을 수 있는지).

## 제약과 알려진 문제

- 비용 감소는 크기로만 쟀어요(2026-12-11): 전체 `maestro help` 약 20KB, `guide draw` 약 3.2KB와 그리기 명령 도움말 약 4.9KB를 합쳐 약 8KB. 도우미가 읽는 도움말이 절반 아래로 줄었어요. 실제 앱에서 도우미 한 번의 토큰·호출 수를 재 보지는 않았어요.
- 종류를 고르는 것은 에이전트의 판단이에요. 앱이 그림을 보고 종류에 맞는지 검사(lint)하지는 않아요.
- 블록 8개·12개 기준은 어림이에요.

## 결정 기록

- 2026-12-11 (이슈 #73, 사용자가 자는 동안 워커가 정함): 전략을 앱 기능이 아니라 안내 글(`guide draw`)로 두었어요. 그리기 명령과 배치는 이미 종류를 다 표현할 수 있어서(`layout`, `steps`, `states`, `stack`), 빠진 것은 "언제 무엇을 쓰나"였기 때문이에요. 글이라 되돌리기 쉬워요.
- 같은 날: 안내를 브리프(모든 에이전트가 늘 받는 글)에 넣지 않고 따로 읽는 명령으로 뒀어요. 브리프에는 한 문장만 더해, 그리지 않는 대화의 토큰은 늘지 않아요.
- 같은 날: 도우미는 전체 도움말 대신 이 안내와 자기가 쓸 수 있는 명령의 도움말만 읽어요. 처음에는 안내만 읽게 했는데, 리뷰에서 `in`·`as`·`relations`·step 목록·color 값 같은 JSON 칸이 빠진다는 지적을 받아 명령별 도움말(`maestro help draw …`)을 더했어요. 칸 설명을 안내에 옮겨 적지 않은 것은 같은 설명을 두 곳에서 관리하지 않으려는 것이에요.
- 같은 날: 직접/맡기기 기준은 블록 수와 일의 성격(한 걸음씩 짚기·질문은 직접)으로 정했어요. 그리기 도우미 문서의 "질문과 단계별 설명은 직접"을 그대로 이었어요.
