---
title: 답변 형식 (에이전트가 답을 쓰는 모양)
area: agents
status: partial
files: [src-tauri/src/agent.rs, src-tauri/src/main.rs, src-tauri/src/control.rs, src-tauri/src/library.rs, src-tauri/seed/library/답변 형식/short-report.md, src-tauri/seed/library/답변 형식/question-or-instruction.md, src/AgentSettingsDialog.tsx, src/answerFormats.ts, src/agentForm.ts, src/store.ts, src/types.ts, scripts/agent-form-check.ts]
related: [features/agents/info-level.md, features/agents/agent-settings.md, features/orchestration/library-and-personas.md]
updated: 2026-12-11
---

# 답변 형식

## 요약

에이전트가 턴을 끝내는 답을 어떤 모양으로 쓸지 정하는 설정이에요. 형식은 Markdown 파일 하나이고, 고른 파일의 글이 그 에이전트의 브리프에 들어가요. 정보량처럼 브리프로 전하니 Claude Code와 Codex 모두 같은 식으로 받아요. → [정보량](info-level.md)

## 동작

**형식 파일**

- 문서 탭의 **답변 형식** 카테고리(`~/.maestro/library/답변 형식/`)에 있는 `.md` 파일이 형식이에요. 런북처럼 Maestro가 기본 파일을 깔아 주고, 사용자가 고치거나 새로 만들 수 있어요. 기본값으로 되돌리기도 다른 기본 문서와 같아요. → [문서와 페르소나](../orchestration/library-and-personas.md)
- 기본 형식 두 개:
  - **짧은 보고**(`short-report.md`): 결과 한 줄, 바뀐 것 세 줄까지, 확인 못 한 것, 정할 것. 과정 설명·아는 맥락·코드 인용은 빼요.
  - **질문 또는 지시**(`question-or-instruction.md`): 질문이면 첫 문장에 답, 그다음 필요한 근거만. 지시면 짧은 보고 모양. 둘 다면 답 먼저, 그다음 보고. 모호하면 질문으로 보고 끝에 진행할지 물어요.
- 파일 안의 글이 곧 지시예요. 제목(`# …`)이 고르는 목록에 보이는 이름이에요.

**고르는 곳**

- **에이전트 설정 창**: 권한 · 정보량 옆의 **답변 형식** 목록. "기본"(형식 없음, 에이전트 기본 모양)과 답변 형식 카테고리의 파일들. 고른 파일이 폴더에서 사라졌으면 그 파일 이름이 목록에 남아 있어요. → [에이전트 설정](agent-settings.md)
- **`maestro answer-format`**: 에이전트도 명령으로 골라요. `maestro answer-format list`가 형식 파일과 지금 고른 것을, `maestro answer-format [--to 에이전트] --set <파일 이름|기본>`이 바꿔요. 나와 내 에이전트(whoami의 workers)만 바꿀 수 있고, 프로젝트 폴더 에이전트는 그 프로젝트의 누구든 바꿔요. 켜져 있는 에이전트면 답의 `restart: true`와 "다시 시작하면 적용돼요"가 와요. 그리기 도우미 토큰으로는 못 불러요(`helper_may`에 없음). → [maestro CLI](../orchestration/maestro-cli.md)
- 바꾸면 브리프가 바뀌니, 켜져 있는 에이전트는 다시 시작해야 적용돼요(정보량과 같아요). 채팅 런타임이 모델·권한·추론 수준을 바로 받는 경우에도, 형식을 같이 바꿨으면 다시 시작해야 해요(`live_change`가 None).

**브리프**

- `system_brief`가 정보량·auto 다음에 `## Answer format (picked in Maestro; …)` 아래 파일 글을 넣어요(`format_hint`). 시작할 때마다 파일을 다시 읽으니, 파일을 고치면 다음 시작부터 반영돼요.
- 파일이 없어졌거나 비어 있으면 아무것도 넣지 않아요(에이전트 기본 모양).

## 구현

- 저장: `AgentMeta.answer_format`(파일 경로, None = 기본). `AgentPatch.answer_format`("" = 지우기, 없는 파일은 거절 "없는 답변 형식 파일이에요"). `applied`가 바뀐 형식을 다시 시작할 것으로 쳐요.
- 목록: `WorktreeInfo.answerFormat` → `Worktree.answerFormat`. 설정 창은 `useAnswerFormats`(`library_list`에서 `formatFiles`로 걸러 제목순).
- 기본 파일: `library.rs` `BUILTIN`의 `library/답변 형식` 두 줄(`src-tauri/seed/library/답변 형식/`).
- 명령: `control.rs`의 `answer-format`·`answer-format/list` 라우트. `format_files`(`library::FORMATS_DIR` 폴더를 제목순), `pick_format`(파일 이름·`.md` 붙은 이름·제목, 대소문자 무시, `기본`/`default`/`none`은 없음), `check_format_target`(나, 내 워커, 프로젝트 폴더 에이전트면 누구든). 저장은 설정 창과 같은 `AgentMeta::patched` → `agent::applied`로 다시 시작 여부를 답해요.
- 테스트: `agent.rs` `an_answer_format_is_a_file_put_in_the_brief`, `control.rs` `an_answer_format_is_picked_by_name_or_title_and_only_for_my_own`, `scripts/agent-form-check.ts`.

## 결정 기록

- 2026-12-11: 형식은 런북 폴더가 아니라 문서의 카테고리 하나로 둠. 이유: 문서 보드의 보기·편집·새 파일·기본값으로 되돌리기를 그대로 쓰고, 새 폴더·새 탭을 만들지 않으려고(가장 단순하고 되돌리기 쉬움).
- 2026-12-11: 저장은 형식 이름이 아니라 파일 경로. 이유: 사용자가 만든 형식도 같은 식으로 고를 수 있고, 다른 폴더의 파일도 받아요. 파일이 사라지면 조용히 기본 모양으로 돌아가요.
- 2026-12-11: 이번에는 에이전트별로만 고름. 프로젝트 기본값, 새 에이전트 창에서 고르기, 부모에게서 물려받기, 입력창 칩은 아직 없어요(이슈 #56의 남은 일). `maestro` CLI로 바꾸기는 아래에서 더했어요.
- 2026-12-11: Claude Code의 output style 기능을 직접 쓰지 않고 브리프로 전함. 이유: 정보량과 같은 길이라 Codex 등 모든 에이전트에 똑같이 적용되고, CLI 설정 파일을 건드리지 않아요.
- 2026-12-11: 사람이 설정 창에서 하는 일은 에이전트도 명령으로 할 수 있게 `maestro answer-format`을 더함. 설정 하나를 바꾸는 명령은 `maestro auto`뿐이고 설정 패치 라우트는 없어서, 새 명령 하나로 둠. 파일은 경로 대신 이름이나 제목으로 받아요(에이전트가 경로를 몰라도 되게). 바꿀 수 있는 대상은 `maestro stop`보다 넓게 나 자신도 포함하고, 프로젝트 폴더 에이전트는 프로젝트 전체를 맡으니 누구든 바꿔요. 다른 에이전트에게 메모는 보내지 않아요(다시 시작해야 적용되는 것을 답으로 바꾼 쪽에 알려요).
