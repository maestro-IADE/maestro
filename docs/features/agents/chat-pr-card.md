---
title: 채팅의 PR 카드 (에이전트가 연 PR)
area: agents
status: done
files: [src/chatPrs.ts, src/nodes/ChatPrCard.tsx, src/nodes/AgentNode.tsx, src/ipc.ts, src/styles.css, src-tauri/src/github.rs, src-tauri/src/main.rs, scripts/chat-reduce-check.ts]
related: [features/agents/chat-view.md, features/orchestration/pr-mode.md, reference/tauri-commands.md]
updated: 2026-12-05
---

# 채팅의 PR 카드

## 요약

에이전트가 채팅에서 직접 `gh pr create`로 PR을 열면, 그 턴 아래에 PR 카드가 한 줄 생겨요. 카드에는 PR의 상태, 번호, 제목, 바뀐 줄 수, CI 결과가 보여요. 열려 있는 동안 1분마다 다시 읽어요. 누르면 브라우저에서 PR이 열려요. 앱이 만든 PR(병합 요청 → PR 모드)과 달리 기록·CI 메모·병합 버튼은 없어요. 보여 주기만 해요.

## 동작

- **언제 생기나:** 한 턴의 셸 명령(Claude의 `Bash`, Codex의 명령 실행. 둘 다 채팅에서는 `Bash`) 중 `gh pr create`를 실제로 실행한 것이 있고, 그 출력에 PR 주소가 한 줄에 혼자 찍혔을 때예요(gh가 그렇게 찍어요). 그 턴의 마지막 줄 아래에 붙어요. 명령이 끝나 결과가 오면 바로 보여요(턴이 끝나기 전에도).
- **세지 않는 것:** 따옴표 안의 글(`echo "gh pr create"`), 주석, heredoc 본문, 다른 gh 명령(`gh pr list`, `gh pr view`)의 출력에 나온 주소, 문장 안에 섞인 주소. 이미 있다는 오류와 함께 찍힌 주소는 그 PR로 봐요. 같은 PR은 한 번만.
- **카드 한 줄**(높이 30, 도구 카드와 같은 테두리·바탕):
  - 앞 아이콘: 열림이면 `GitPullRequest` 초록, 초안이면 흐린 색, 합쳐졌으면 `GitMerge` 강조색, 닫혔으면 빨강. 상태는 색으로만 달라지고 자리는 그대로예요.
  - `#번호`(고정폭, 흐린 색), 제목(말줄임), `+더한 줄 −뺀 줄`(고정폭, 초록/빨강, 둘 다 0이면 없음).
  - CI: 통과면 `Check` "CI 통과"(초록), 실패면 `X` "CI 실패 N"(빨강, 마우스를 올리면 실패한 작업 이름), 도는 중이면 도는 표시 + "CI 도는 중", 검사가 없으면 없음.
  - 열림이 아니면 끝에 "초안" / "합쳐짐" / "닫힘".
  - 마우스를 올리면 PR 주소(읽지 못했으면 "읽지 못했어요: …"도). 누르면 기본 브라우저로 열어요.
- **다시 읽기:** 처음 보일 때 한 번 읽고, 열린 PR이면 1분마다 다시 읽어요. 창이 보이지 않는 동안(최소화, 다른 창 뒤의 탭)은 건너뛰어요. 합쳐지거나 닫히면 더 읽지 않아요. 읽기에 실패하면 제목 자리에 "PR"과 번호만 보이고, 다음 차례에 다시 읽어요.
- 지난 대화(기록에서 불러온 턴)에서도 같은 규칙으로 보여요.

## 구현

- `src/chatPrs.ts`(순수): `runsPrCreate(command)`는 heredoc 본문, 따옴표 글, 주석, 이스케이프를 지운 뒤 명령이 시작되는 자리(맨 앞, `;` `&` `|` `(` 줄바꿈 뒤, `NAME=값`·`env`·`time`·`nohup`·`timeout N` 뒤)에 `gh pr create`가 있는지 봐요. Orca의 `native-chat-opened-pull-requests.ts`를 줄여 옮긴 거예요. `prsOpened(items)`는 결과가 있는 `Bash` 도구 항목에서 그 명령이 만든 PR의 주소(`https://호스트/소유자/저장소/pull/N`이 줄 하나에 혼자)를 순서대로, 같은 것은 한 번 모아요.
- `src/nodes/ChatPrCard.tsx`: `OpenedPrs({ items })`가 턴마다(`AgentNode.tsx`의 `Turn` 끝) 카드를 그려요. `PrCard`가 `ipc.prGlance(url)`로 읽고, 열린 동안 `setInterval` 60초(창이 `visible`일 때만).
- `src-tauri/src/github.rs`: `glance(tools, url)`이 `pr_url_in`으로 PR 주소만 골라(그 밖의 글은 gh에 넘기지 않아요) `gh pr view <url> --json number,url,title,state,isDraft,additions,deletions,headRefOid,statusCheckRollup`를 사용자의 gh로 읽어요(`gh_read`, 일시 오류는 다시 시도). `glance_from`이 `live_from_view`(CI 요약 `ci_summary`)를 그대로 써요. 명령 `pr_glance(url)`(`spawn_blocking`).
- 테스트: `scripts/chat-reduce-check.ts` 끝의 "chat PRs"(실행 대 언급, 목록·문장 안 주소, 같은 PR 두 번), `github.rs`의 `a_glance_reads_the_cards_fields_and_refuses_what_isnt_a_pr_url`.

## 제약과 알려진 문제

- 앱의 PR 기록(`pr::Prs`)에 넣지 않아요. 그래서 CI가 실패해도 에이전트에게 메모가 가지 않고, 캔버스의 PR 카드·병합 버튼도 없어요. 그게 필요하면 그 에이전트를 병합 요청(PR 모드)으로 요청해요. 승인이 그 열린 PR을 찾아 이어 써요.
- GitHub만이에요(`gh`). GitLab의 `glab mr create`는 보지 않아요.
- 카드마다 따로 1분마다 읽어요(PR 모드의 묶음 조회·요청 한도 쉼을 쓰지 않아요). 열린 PR 카드가 아주 많이 보이면 요청이 늘어요.
- 출력이 잘린 명령(아주 긴 출력)에서 주소가 잘린 부분에 있으면 카드가 생기지 않아요.
- 터미널(CLI) 보기에서 연 PR은 채팅 기록에 도구 결과가 있어야 보여요.
- 앱 화면은 타입 검사만 했고, 실제 화면은 사용자가 확인해요.

## 결정 기록

- 2026-12-05 (사용자: "작고 바로 끝나는 것 다 끝나고", 3번 "에이전트가 PR을 만들면 채팅에 'PR 열었어요' 카드를 띄우고 그 PR의 CI를 보여 주는 것"): Orca의 채팅 PR 카드를 따랐어요. 에이전트가 직접 PR을 만들 수 있게 된 뒤(2026-11-26) 앱은 그 PR을 몰랐어요(PR 모드 문서의 제약). 기록에 넣어 CI 메모까지 하면 PR 모드의 기록·조회와 얽혀 커져서, 이번에는 보여 주기만 하고 카드마다 `gh pr view`로 읽게 했어요.
