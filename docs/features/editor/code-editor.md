---
title: 코드 편집기와 diff 뷰 (Monaco)
area: editor
status: done
files: [src/CodeView.tsx, src/MarkdownEditor.tsx, src/mdDoc.ts, scripts/md-doc-check.ts, src/sharedDocs.ts, src/ui/Confirm.tsx, src/monaco.ts, src/App.tsx, src/store.ts, src/RightPanel.tsx, src/settings/EditorSection.tsx, src/settings.ts, src/MergeDiffDialog.tsx, src-tauri/src/main.rs, src-tauri/src/worktree.rs, src/styles.css]
related: [features/editor/file-explorer.md, features/editor/drag-attach.md, features/ui/stage-tabs.md, features/orchestration/merge-request.md]
updated: 2026-12-04
---

# 코드 편집기와 diff 뷰

## 요약

오른쪽 패널에서 파일을 누르면 VS Code의 편집기 엔진인 Monaco가 가운데 화면(스테이지) 위에 덮여 열려요. "변경 비교"로 바꾸면 HEAD(마지막 커밋)와 지금 파일을 나란히 보는 diff 뷰가 돼요. 에이전트가 같은 파일을 고치면 알아서 새로 불러오거나 충돌을 알려 줘요.

## 동작

- **열기:** 파일 탭에서 파일을 누르면 편집 모드로, 변경 탭에서 파일을 누르면 변경 비교 모드로 열려요. 한 번 클릭은 미리보기 탭(다음 클릭이 그 자리를 다시 씀), 더블클릭이나 편집은 고정 탭이에요.
- **화면:** 편집기는 스테이지를 덮어요. 아래의 캔버스나 에이전트는 계속 돌고 상태도 그대로예요.
- **머리줄:** 32px(`--h-bar`)로 탭 줄, 에이전트 헤더, 사이드바 머리와 같은 높이예요. 왼쪽에 파일 경로(고정폭 12px), 오른쪽에 모드 전환과 닫기(24×24, `X` 14).
- **모드 전환:** 위쪽 "편집 / 변경 비교"로 바꿔요. 저장 안 한 편집은 전환해도 남아요.
- **Maestro 문서·런북:** `~/.maestro`의 런북·페르소나·문서를 `편집`이나 `변경 비교`로 바꾸면 처음 한 번 확인 창이 떠요(앱이 켜져 있는 동안 파일마다). 기본 제공 파일이 넣어 둔 글과 다르면 머리줄 모드 전환 왼쪽에 `기본값으로`가 보여요. → [문서와 페르소나](../orchestration/library-and-personas.md)
- **마크다운 서식 편집:** `.md`/`.markdown`/`.mdx`는 머리의 모드가 `서식 | 원문 | 미리보기 | 변경 비교`예요(`.html`/`.htm`은 `편집 | 미리보기 | 변경 비교`, 다른 파일은 `편집 | 변경 비교`). 처음 열면 `서식`이에요(변경 탭에서 열면 변경 비교).
  - `서식`: 서식이 보이는 편집기(Milkdown, 새 이슈 본문과 같은 `MarkdownEditor`)로 바로 고쳐요. 위에 도구 막대(제목 1·2·3 | 굵게·기울임·취소선·코드 | 목록·번호 목록·체크리스트 | 인용·코드 블록·구분선), 글은 가운데 860px 읽기 폭이에요. Ctrl+S로 저장하고, 자동 저장도 같아요. 저장 안 한 편집이 있으면 그 내용으로 열려요.
  - 맨 위의 머리말(`---` … `---`, 문서·런북의 `title:`, `files:`)은 편집기에 보이지 않고 그대로 남아요. 파일의 줄 끝(CRLF/LF)과 마지막 줄바꿈도 그대로예요.
  - 열기만 하면 파일은 바뀌지 않아요. 한 번 고치면 본문 전체가 편집기의 마크다운 모양으로 다시 써져요(목록 기호, 빈 줄, 이스케이프 등). 그래서 고친 곳보다 변경 비교가 넓게 보일 수 있어요.
  - 공유 파일(문서·런북·페르소나)은 `서식`에서 읽기만 되다가, 글을 바꿀 키(이동·선택·복사는 빼고)나 도구 막대를 처음 누를 때 원문 편집과 같은 확인을 물어요. 이 창에서 이미 허락한 파일은 다시 묻지 않아요.
  - `원문`: 지금까지의 Monaco 편집이에요. 검색으로 줄을 찾아오면 `원문`으로 바뀌어요.
  - `미리보기`: 읽기만 돼요. 채팅 답변과 같은 렌더러로 그리고(머리말도 보여요), 저장 안 한 편집이 있으면 그 내용으로 보여 줘요. 파일 안의 HTML(`<details>`, `<kbd>`, `<img>`, `<br>` 등)도 그려요. 스크립트·스타일·이벤트 속성은 GitHub처럼 걸러 내요.
- **HTML 미리보기:** `.html`/`.htm`은 `편집`으로 열리고, `미리보기`를 누르면 페이지를 흰 바탕에 그려요(저장 안 한 편집 포함). 아무것도 허용하지 않는 샌드박스라 스크립트·폼이 돌지 않고 앱에 닿지 못해요. 상대 경로로 연결한 파일(CSS, 이미지)은 불러오지 않아요.
- **변경 비교:** 왼쪽이 HEAD, 오른쪽이 지금 파일이에요. 오른쪽은 고칠 수 있어요. 변경 탭의 "브랜치 전체"에서 열면 왼쪽이 브랜치가 기준 브랜치에서 갈라진 커밋이에요(탭의 `against`). → [커밋·푸시 버튼과 비교 범위](../worktrees/commit-push.md)
- **줄 코멘트:** 에이전트 파일의 변경 비교에서 줄 번호를 눌러 코멘트를 남기고, 머리줄 `코멘트 N개 보내기`로 한 번에 보내요. → [diff 줄 코멘트](diff-comments.md)
  - 새 파일은 왼쪽이 비어 보여요.
  - 지워진 파일은 오른쪽이 비고 읽기 전용이에요.
- **저장:** Ctrl+S로 해요(저장 버튼은 없어요). 저장 안 했으면 파일 이름 옆에 ●가 떠요.
- **자동 저장:** 설정 → 편집기 → 저장에서 켜면 입력을 멈추고 1초 뒤에 저장해요. 그 사이 에이전트가 파일을 바꿨으면 덮어쓰지 않고 배너로 알려 줘요. 켜는 순간 저장 안 한 편집이 있으면 바로 저장해요.
- **에이전트와 같은 파일을 고칠 때**
  - 2초마다 디스크의 수정 시각을 확인해요.
  - 내 편집이 없으면 자동으로 다시 불러와요.
  - 내 편집이 있으면 "에이전트가 이 파일을 바꿨어요" 배너가 떠요. 디스크 내용 불러오기와 내 편집으로 덮어쓰기 중에 골라요.
  - 저장할 때 그 사이에 파일이 바뀌었으면 덮어쓰지 않고 같은 배너를 띄워요.
- **탭:** 연 파일마다 가운데 화면 위에 탭이 생겨요. 여러 파일을 열어 두고 오갈 수 있고, 다른 탭에 갔다 와도 저장 안 한 편집이 남아요. → [가운데 화면 탭](../ui/stage-tabs.md)
- **닫기:** 편집기의 ×나 탭의 ×로 닫아요(탭도 함께 닫혀요). 저장 안 한 편집이 있으면 확인 창("저장하지 않은 변경이 있어요", 그 파일 경로, 빨간 [저장하지 않고 닫기])으로 물어요. → [메뉴와 확인 창](../ui/menus-and-dialogs.md) 다른 워크트리나 프로젝트로 옮기면 편집기는 화면에서 내려가고 탭은 남아요.
- **보기:** 테마는 앱의 밝음/어두움을 따라요. 스크롤할 때 위에 고정되는 범위 줄(sticky scroll)은 불투명한 배경이에요.
- **편집기 설정:** 설정 → 편집기에서 줄 바꿈(기본 켬), 글자 크기(기본 13), 줄 번호(기본 켬), 미니맵(기본 끔), 공백 표시(기본 선택할 때만)를 바꿔요. 바꾸면 열린 편집기와 병합 요청의 비교 창에 바로 적용돼요. → [설정 창](../ui/settings-dialog.md)
- **Alt+Z:** 편집기 안에서 줄 바꿈을 켜고 꺼요(VS Code와 같은 키). 설정의 줄 바꿈 값을 바꾸는 것이라 다른 편집기도 같이 바뀌어요.
- **언어 지원:** TS/JS/JSON/CSS/HTML은 자동완성이 돼요. TS/JS는 문법 오류만 표시해요. 나머지 언어는 색 입히기만 돼요.

## 구현

**프런트엔드**
- `CodeView({ base, rel, diff })`(CodeView.tsx)
  - App.tsx에서 `lazy()`로 불러요. Monaco(약 3.8MB와 언어 에이전트들)는 첫 파일을 열 때만 받아요.
  - 파일 탭마다 하나씩, 키 `fileKey(base, rel)`로 떠 있어요. 화면에 없는 것은 `hidden`이라 편집 상태가 유지되고, 모드를 바꿔도 같은 컴포넌트예요.
  - 저장 안 한 상태를 `setFileDirty`로 스토어에 알려서 탭에 ●가 보여요.
- Monaco 설정: `src/monaco.ts`(R5에 CodeView에서 옮김. 병합 요청의 비교 창 `MergeDiffDialog`도 같이 써요. 둘 다 lazy라 Monaco는 처음 열 때만 로드돼요)
  - `loader.config({ monaco })`로 CDN 대신 번들의 Monaco를 써요. 오프라인에서도 열려요.
  - 언어 에이전트는 Vite `?worker`로 불러와요(`self.MonacoEnvironment.getWorker`).
  - `monaco.typescript.{typescript,javascript}Defaults.setDiagnosticsOptions({ noSemanticValidation: true })`
  - 편집기 옵션: 고정 값 `OPTIONS`(글꼴, 스크롤 등)에 설정 → 편집기 값을 얹은 것이 `useEditorOptions()`예요(`wordWrap`, `fontSize`, `lineNumbers`, `minimap`, `renderWhitespace`). CodeView와 MergeDiffDialog가 써요. `@monaco-editor/react`가 `options`가 바뀌면 `updateOptions`로 넘겨서 다시 열지 않아도 돼요. Alt+Z는 `addWrapToggle(editor)`(편집기의 `addCommand`)로 `editorWrap`을 뒤집어요.
  - 테마 `maestro-dark` / `maestro-light`: 편집기와 여백 배경을 투명하게 해서 패널 배경이 보이게 해요.
- diff 편집기는 `language`를 직접 넘겨야 해요(`languageOf(rel)`, 확장자로 찾아요. 편집기 옵션 `OPTIONS`와 함께 `monaco.ts`에 있어요). 안 넘기면 `@monaco-editor/react`가 plain text로 열어서 색이 안 나와요.
- 열린 파일 상태: `useStore().editor`(`{ base, rel, diff } | null`), `openEditor()`

**백엔드**(main.rs, "code editor" 구역)
- `inside(base, rel)`: 경로를 실제 경로로 풀어서 워크트리 밖(`..`, 절대 경로, 밖을 가리키는 링크)이면 거부해요. 아직 없는 파일은 부모 폴더로 확인해요.
- `read_text_file`: 5MB(`EDIT_MAX`)를 넘거나 NUL 바이트가 있으면(바이너리) 거부해요. 수정 시각(`mtime`, ms)과 함께 돌려줘요.
- `write_text_file(base, rel, text, expected, force)`: 디스크의 수정 시각이 `expected`와 다르면 `"CHANGED"` 에러를 내요(`force`면 무시).
- `file_mtime`: 2초 폴링용이에요.
- `file_at_head`: `worktree::show_head` → `git show HEAD:./<rel>`. 끝 줄바꿈이 diff에 잡히지 않게 자르지 않은 출력(`git_raw`)을 써요.
- 테스트: `editor_paths_stay_inside_the_worktree`

**키 입력과 캔버스**
- `.code-view`에 `nokey` 클래스가 있어요. 아래에 살아 있는 React Flow는 `.nokey` 안의 키를 무시해요(`isInputDOMNode`).
- Monaco 0.55는 textarea 대신 EditContext로 입력을 받아요. 그래서 이 클래스가 없으면 React Flow가 입력 중인 줄 모르고, 스페이스를 캔버스 이동용으로 가져가 버렸어요(스페이스가 안 눌리던 버그). Backspace/Delete로 선택된 캔버스 블록을 지울 위험도 있었어요.
- `서식`은 `MarkdownEditor`(MarkdownEditor.tsx)에 `richBody(draft ?? 디스크)`(mdDoc.ts: 머리말과 그 뒤 빈 줄, CR을 뺀 본문)를 열 때 한 번 주고, 바뀔 때마다 `withBody(지금 글, md)`(머리말·줄 끝·마지막 줄바꿈을 원래대로)를 Monaco와 같은 `edited(v)`로 넘겨요(초안, 더러움 표시, 자동 저장). 디스크에서 다시 읽을 때마다 `reads`가 올라 편집기를 새로 열어요. Monaco가 내려가 있어서 저장은 `draft`에서 읽어요. `미리보기`는 `RichText`(AgentNode.tsx, `className="cv-md"`, `html`)예요. `html`이면 `rehype-raw`로 HTML을 읽고 `rehype-sanitize`(기본 스키마 = GitHub)로 걸러요. 채팅 답변은 `html` 없이 그대로예요. `.html`의 `미리보기`는 `<iframe className="cv-html" sandbox="" srcDoc>`예요. 보기는 `mdView`(`rich` | `preview` | `edit`)이고 변경 비교에서 돌아오면 그대로예요. 공유 파일은 `mayEdit`(처음 값 `editAllowed(path)`)가 거짓인 동안 `readOnly`이고, 바깥 상자(`.cv-rich`, `tabIndex=-1`)가 키를 받아 `okToEdit`를 물어요. 읽기 전용에서 다시 편집 가능으로 바뀔 때는 `editorViewCtx`에 `setProps({})`로 알려요.

**스타일**(styles.css, "code editor" 구역)
- `.code-view`는 스테이지 위 `position: absolute; inset: 0; z-index: 30`이에요.
- 배경은 `--cv-bg`(채팅 화면 바닥색 `--mae-chat` 아래 검정)예요. 그래서 옆의 에이전트 채팅과 같은 색이에요(그래파이트는 블록 색보다 진해요). 비치는 테마(네온)에서 캔버스가 뒤로 보이지 않게 해요.

## 제약과 알려진 문제

- 열린 파일마다 Monaco 편집기가 하나씩 살아 있어서, 파일을 아주 많이 열어 두면 메모리를 더 써요.
- 프로젝트 설정(tsconfig, node_modules)을 모르니 타입 오류는 꺼 뒀어요.
- 실제 앱에서 열고 저장하는 흐름은 확인하지 않았어요. `서식`의 한글 입력과 저장도 화면에서 보지 않았어요.
- `서식`에서 한 번 고치면 본문의 마크다운 모양이 편집기 방식으로 바뀌어요(위 참고). 에이전트가 함께 고치는 문서는 변경 비교가 지저분해질 수 있어요.
- `서식`에는 링크 버튼이 없어요(주소를 붙여 넣으면 링크가 돼요). 표는 보이지만 표를 고치는 도구는 없어요.

## 결정 기록

- 2026-12-09 (사용자: "근데 미리보기가 html은 못 읽는 건가?" → 마크다운 안 HTML과 `.html` 파일 중 "둘 다"): 마크다운 `미리보기`가 파일 안 HTML 태그를 걸러서 그리고, `.html` 파일에 샌드박스 `미리보기`를 더했어요. 채팅 답변은 HTML을 글자로 두는 그대로예요(에이전트 답변이 화면을 바꾸지 않게).
- 2026-12-09 (사용자: "테마에서 에이전트 채팅 배경보다 코드 에디터 배경이 연하네?"): 코드 편집기 배경을 블록 색(`--mae-node`)에서 채팅 바닥색(`--mae-chat`)으로 바꿨어요. 그래파이트만 두 색이 달라서(#2c2c2c / #1e1e1e) 편집기가 더 밝아 보였어요. 다른 테마는 두 색이 같아 그대로예요.
- 2026-12-09 (사용자: "마크다운 편집할때 모나코만 쓰는 곳들에 혹시 이걸 선택지로 줄 수도 있으려나?" → "서식 편집을 기본으로 해서 진행해"): 마크다운 파일에 고칠 수 있는 `서식`(새 이슈와 같은 Milkdown 편집기)을 더하고 기본 모드로 뒀어요. 처음엔 `미리보기`를 `서식`으로 바꿨다가 (사용자: "미리보기가 빠진거 같은데?") 읽기만 하는 `미리보기`를 다시 넣었어요. Monaco 편집은 `원문`이에요. 머리말은 편집기에 넣지 않고 떼어 두었다가 그대로 붙이고, 줄 끝과 마지막 줄바꿈도 원래대로 둬요. 한 번 고치면 본문 모양이 정리되는 것은 Milkdown이 마크다운을 다시 쓰는 방식이라 남아요.
- 2026-12-04 (사용자: "줄바꿈 ON, material파일 아이콘 을 기본으로"): 줄 바꿈의 기본을 켬으로 바꿨어요. 첫 빌드에서 꺼진 채 저장된 값(`editorWrap: false`)은 설정 v9에서 한 번 켬으로 옮겨요. 파일 아이콘은 처음부터 Material이 기본이에요.
- 2026-12-04 (사용자: "가로 넘치면 줄바꿈 하는 거 설정 할 수 없나? 약간 기본적인 편집기 설정 같은 것들도 있어야 할 거 같아서..."): 설정의 화면 묶음에 "편집기"를 더했어요. 줄 바꿈, 글자 크기, 줄 번호, 미니맵, 공백 표시, 자동 저장(일반 → 파일 편집에서 옮김)이에요. 줄 바꿈은 VS Code처럼 편집기 안에서 Alt+Z로도 바꿔요. 들여쓰기 크기는 넣지 않았어요: Monaco가 파일 내용에서 알아내서(`detectIndentation`) 설정 값이 거의 쓰이지 않아요.
- 2026-11-25: 비교 기준(`against`)과 줄 코멘트를 더했어요. 범위를 바꾸면 왼쪽만 다시 읽어 저장 안 한 편집이 남아요.
- **VS Code 전체 대신 Monaco:** Orca도 `monaco-editor`와 `@monaco-editor/react`를 써요. code-server 같은 VS Code 전체는 수백 MB에 Node 서버까지 필요해서 버렸어요.
- **CodeMirror 6 대신 Monaco:** 더 가볍지만, 에이전트 작업 검토에 핵심인 diff 뷰가 기본으로 들어 있어서 Monaco를 골랐어요.
- **미니맵 끔:** 에이전트 작업을 검토하는 용도라 코드를 훑어 다닐 필요가 적어요.
- **저장 버튼 없앰:** Ctrl+S만 남겼어요.
- 원래 오른쪽 패널 안에 있던 글자 diff(`git_diff_file`)는 이 diff 뷰로 대체하고 지웠어요.
- 2026-11-13 (UI 구조 재구성 단계 6): 머리줄을 안쪽 여백 높이(약 37px)에서 32px 고정으로 바꿨어요. 세 패널과 에이전트 헤더의 위 선이 한 높이로 이어져요.
