---
title: 오른쪽 패널 (파일, 변경)
area: editor
status: done
files: [src/RightPanel.tsx, src/SearchPanel.tsx, src/FileFinder.tsx, src/fileFindModel.ts, src/fileIcons.tsx, vite.config.ts, src-tauri/src/filefind.rs, scripts/file-find-check.ts, src-tauri/src/fileops.rs, src/rightPanelModel.ts, src/App.tsx, src-tauri/src/main.rs, src-tauri/src/worktree.rs, src/styles.css, scripts/right-panel-check.ts]
related: [features/editor/code-editor.md, features/editor/drag-attach.md, features/ui/side-panels.md, features/ui/system-tab.md, reference/settings-keys.md]
updated: 2026-12-04
---

# 오른쪽 패널

## 요약

오른쪽 패널에는 "파일"과 "변경" 두 탭이 있어요. 지금 고른 에이전트의 워크트리(고르지 않았으면 프로젝트 폴더)의 파일 트리와 git 변경 목록이에요. 파일 탭 맨 위 검색창으로 파일 이름과 내용을 찾아요. 같은 폴더에서 Ctrl+P로 파일을 이름으로 찾아요. 머리(32px)는 사이드바 머리·탭 막대와 한 높이라 세 패널 위 선이 일직선이에요. 변경 탭에는 바뀐 파일 수가 붙고, 고른 탭은 앱을 다시 켜도 남아요. 변경 목록은 에이전트가 작업하는 동안 4초마다 다시 읽어요. 파일을 누르면 편집기가, 변경된 파일을 누르면 HEAD와 비교하는 diff 뷰가 열려요.

## 동작

**머리(32px)**
- 왼쪽 탭 둘, 아이콘만: `Files` 16(파일), `GitCompare` 16(변경) + 바뀐 파일 수(11px, 흐린 숫자, 0이면 숨김, 99+까지). 이름은 툴팁과 `aria-label`이에요. 고르지 않은 탭은 흐린 글자, 마우스를 올리면 진한 글자, 고른 탭은 진한 글자 + 탭 가운데 절반 폭의 2px 밑줄이에요.
- 오른쪽 24×24 버튼: 파일 탭이면 새 파일, 새 폴더, 새로고침, `ListCollapse` "모두 접기"(펼친 폴더를 모두 닫아요), `Ellipsis` "보기"(아래 "정렬과 보기"). 변경 탭이면 `RotateCw` "새로고침".
- 고른 탭은 저장돼요(`maestro.rightTab`). 예전처럼 매번 파일 탭으로 돌아가지 않아서, 변경을 자주 보는 사람은 행 한 번으로 비교가 열려요.

**출처 줄(24px)**
- 목록이 어디 것인지 보여요: 에이전트가 열려 있으면 `GitBranch` 12 + 브랜치 이름(11px 고정폭, 흐린 글자), 아니면 `Folder` 12 + "<프로젝트> · 원본". 마우스를 올리면 폴더 경로가 떠요.

**파일 탭**
- 행 높이 24, 12px. 들여쓰기 `8 + 깊이×12`, 쉐브론 자리 12 → 4 → 아이콘 14 → 6 → 이름.
- 폴더를 누르면 펼쳐져요. 파일을 누르면 미리보기 탭으로, 더블클릭하면 고정 탭으로 편집기가 열려요.
- 아이콘은 파일 종류별이에요(아래 "파일 아이콘"). 끄면 파일, 닫힌 폴더, 열린 폴더 세 가지 선 아이콘이에요.
- 지금 편집기에 열린 파일은 선택 면이 깔려요. 선택·hover 면은 양옆 4px 안쪽, 반경 6이에요.
- 긴 이름은 "…"로 자르고, 마우스를 올리면 전체 경로가 보여요.
- `.git`은 늘 숨겨요. 순서와 숨긴 파일·gitignore 파일은 아래 "정렬과 보기"를 따라요.
- 변경 탭을 보고 돌아와도 펼친 폴더가 그대로예요(두 탭 모두 그려 두고 하나만 보여요). 다른 에이전트로 바꾸거나 "모두 접기"를 누르면 처음 상태로 돌아가요.
- **다시 읽는 때**(펼친 폴더 모두, 펼친 상태는 그대로): 에이전트 상태가 바뀔 때(턴이 끝났거나 시작했을 때), 창이 포커스를 받을 때, 머리의 "새로고침"(`RotateCw`), 파일 탭이 보이고 그 에이전트가 작업 중이면 4초마다. 그래서 에이전트가 만들거나 지운 파일이 늦어도 턴이 끝날 때 보여요. 목록이 그대로면 다시 그리지 않아요. 패널을 숨기면 읽지 않아요.

**만들기·이름 바꾸기·지우기**
- 머리의 `FilePlus`(새 파일)·`FolderPlus`(새 폴더) 버튼은 맨 위 폴더에 만들어요. 줄 우클릭 메뉴의 새 파일·새 폴더는 폴더면 그 안, 파일이면 그 옆에 만들어요. 빈 곳 우클릭에도 있어요.
- 이름 칸이 그 폴더 맨 위에 생겨요(접혀 있으면 펼쳐요). Enter로 만들고, Esc나 빈 칸에서 나가면 취소예요. 적어 둔 채 나가도 만들어요. 새 파일은 바로 고정 탭으로 열려요.
- 이름 바꾸기(메뉴, F2): 그 줄의 이름이 칸으로 바뀌고 확장자 앞까지 골라져 있어요. 같은 폴더 안에서만 바꿔요. 열린 탭은 새 이름을 따라가요(그 아래 파일들도). 저장하지 않은 파일이 그 안에 있으면(다른 창이나 기억된 탭의 것도) 바꾸지 않고 알려요.
- 휴지통으로 이동(메뉴, Delete): 확인 창(빨강, 처음 포커스는 취소)을 거쳐 운영체제 휴지통으로 옮겨요. 영구 삭제는 하지 않아요. 휴지통에 넣기에 너무 크면 Windows가 영구 삭제를 따로 물어요. 그 파일(폴더면 그 안 파일)의 탭은 모든 창에서 닫혀요. 저장하지 않은 편집이 있으면(다른 창이나 기억된 탭의 것도) 확인 창에 목록이 보여요. 이름 칸 안의 우클릭은 시스템 편집 메뉴예요.
- 이름 규칙: 폴더 없이 이름 하나, `< > : " | ? *`, 끝의 `.`이나 빈칸, Windows 장치 이름(CON, NUL, COM1 …), `.git`(`.git.`도)은 안 돼요. Windows에서는 끝이 `.`이나 빈칸인 기존 파일(WSL 등에서 만든 것)을 바꾸거나 지우지 않아요(Windows가 다른 파일로 읽어서). 경로가 260자를 넘으면 휴지통으로 옮기지 못해요. 같은 이름이 있으면 "같은 이름이 이미 있어요"(대소문자만 바꾸는 이름 바꾸기는 돼요). 트리가 보여 주는 폴더 밖이나 `.git` 안은 바꿀 수 없어요.
- 줄을 누르면 키보드 포커스가 그 줄에 가서 F2·Delete·메뉴 키가 그 줄에 적용돼요.

**변경 탭**
- 행 높이 24(안쪽 0 8 0 12): 상태 글자 상자 16(10px 고정폭 600) → 6 → 파일 아이콘 14 → 6 → 파일 이름(12px 진한 글자) → 6 → 폴더(11px 흐린 글자, 넘치면 말줄임). 이름과 폴더는 따로 그려서 긴 경로에서도 이름이 먼저 보여요. 마우스를 올리면 전체 경로가 떠요.
- 상태 글자: `M` 수정·`R` 이름 바뀜·`T` 형식 바뀜(경고색), `A` 추가·`C` 복사·`U` 추적 안 됨(초록), `D` 삭제(빨강), `!` 충돌(오류색). 글자 위 툴팁이 그 뜻이에요.
- 행을 누르면 HEAD와 비교(미리보기 탭), 더블클릭하면 고정 탭이에요.
- 마우스를 올리거나 행 안에 포커스가 있으면 오른쪽 끝에 20×20 버튼이 행과 같은 면으로 글 끝을 덮어요(글 폭은 그대로). 포커스만 있을 때도 행과 덮개가 함께 hover 면이에요: `GitCompare` "비교", `FileText` "열기"(비교 없이 편집기로. 지운 파일에는 없어요).
- 바뀐 파일이 없으면 가운데에 "바뀐 파일이 없어요". 읽기에 실패하면 목록 위에 오류 글이 보여요.
- **다시 읽는 때**
  - 에이전트 상태가 바뀔 때(작업이 끝났거나 시작했을 때). 그래서 작업이 끝나면 한 번 더 읽어요.
  - 창이 포커스를 받을 때(다른 프로그램에서 파일을 고치고 돌아왔을 때).
  - 변경 탭이 보이고 그 에이전트가 작업 중이면 4초마다.
  - 다른 에이전트로 바꾸거나 오른쪽 패널을 다시 보일 때, `RotateCw`를 누를 때.
  - 앞 읽기가 아직 안 끝났으면 4초 읽기는 건너뛰어요. 그 사이에 들어온 다른 읽기(상태 변경, 포커스, 새로고침)는 앞 읽기가 끝난 뒤 한 번만 해요.
  - 패널을 숨겨 두면 읽지 않아요.
- 개수는 파일 탭을 보고 있어도 머리에 보여요(4초 읽기만 변경 탭이 보일 때예요).
- 기준 브랜치가 아닌 브랜치에서는 출처 줄 아래 `작업 중 | 브랜치 전체`로 비교 범위를 골라요. 목록 아래에는 할 일이 있을 때만 커밋·푸시·병합(PR) 막대가 보여요. → [커밋·푸시 버튼과 비교 범위](../worktrees/commit-push.md)
- 파일과 폴더를 끌어서 첨부할 수 있어요. → [드래그 첨부](drag-attach.md)
- 이미지(png, jpg, gif, webp, svg)나 HTML 파일을 캔버스로 끌어 놓으면 그 파일을 보여 주는 보기 블록이 생겨요. → [보기 블록](../canvas/view-block.md)

**문서·런북**
- 포커스된 묶음이 [시스템](../ui/system-tab.md)(문서·런북)을 보고 있으면 가운데에 "문서와 런북에는 파일 트리가 없어요"가 보여요. 머리 자리(32px)는 비워 둬서 위 선은 그대로 이어져요.

## 구현

**파일 찾기·검색·목록**
- 백엔드 `src-tauri/src/filefind.rs`: `walker(root, hidden, ignored)`가 `ignore::WalkBuilder`(ripgrep의 걷기)로 git과 같은 규칙을 써요(`.gitignore`, `.git/info/exclude`, 전역 제외, 상위 폴더의 것까지, `.git` 폴더는 늘 빼요, ripgrep의 `.ignore`는 안 봐요).
  - `list_dir(path)` → `{ name, isDir, ignored, mtime }[]`: `read_dir` 전부에, 같은 폴더를 한 단계만 걸어서 나오지 않은 이름을 `ignored`로. 정렬과 숨기기는 프런트(`fileFindModel.ts`의 `arrange`)예요.
  - `list_files(base, hidden, ignored)` → `{ files, truncated }`(파일만, `/` 경로, 50,000개까지).
  - `search_text(base, query, case, hidden, ignored)` → `{ files: [{ path, hits: [{ line, col, end, text, from, to }] }], truncated }`. 파일 경로 순. `col`/`end`는 Monaco 열(UTF-16, 1부터). `text`는 줄(앞 들여쓰기 빼고, 길면 찾은 곳 앞 40자부터 200자, 자른 끝에 `…`), `from`/`to`는 그 안의 찾은 곳(글자 단위). 대소문자 무시는 글자 하나씩 소문자로 맞춰요(위치가 그대로라서).
  - 셋 다 `spawn_blocking`이에요.
- `src/fileFindModel.ts`(순수, `scripts/file-find-check.ts`): `arrange(items, sort, hidden, ignored)`, `extOf`, `matchPath(query, path)`/`rankPaths(paths, query, limit)`(점수: 이름 안에 붙어서 3000+, 경로 안 2000+, 흩어져서 1000+ 이어진 글자·단어 시작·이름 안 가산, 짧은 경로 조금 먼저), `FIND_IN_FILES` 창 이벤트와 `findInFiles(query?)`.
- `src/FileFinder.tsx`: 창마다 하나(Workspace의 레이어, 빠른 이동 옆). 스토어 `findOpen`/`setFindOpen`. 폴더는 스토어의 `panelBase(state)`(오른쪽 패널과 같은 규칙).
- `src/SearchPanel.tsx`: `SearchBox`(검색창, `forwardRef`로 `focus(query?)`)와 `SearchResults`(트리 자리의 결과, 늘 그려 두고 숨겨요). 입력과 대소문자 구분은 `RightPanel`이 들고 있어요. 이름이 맞는 파일은 `FileFinder.tsx`의 `filesOf`(1분 기억)와 `rankPaths`로, 내용은 `search_text`로. 늦게 온 결과는 번호(`seq`)로 버려요.
- 줄로 가기: 스토어 `openAt(base, rel, line, col, end, pin)`이 편집기를 열고 `reveal = { key, line, col, end, n }`을 둬요. `CodeView`가 자기 `fileKey`의 것이면 편집기가 뜬 뒤 선택하고 가운데로 스크롤하고 `reveal`을 비워요.
- 단축키: `shortcuts.ts`의 `findFile`(Ctrl+P), `findInFiles`(Ctrl+Shift+F), 범위 `outside-code`. 편집기 안은 `CodeView`가 Monaco `addCommand`로 같은 일을 해요. `findInFiles`는 창 이벤트라 `App`이 오른쪽 패널을 보이고 `RightPanel`이 파일 탭으로 가서 검색창에 포커스해요.

**목록**

- 만들기·이름 바꾸기·지우기: `src-tauri/src/fileops.rs` `check_name`·`create`·`rename`·`trash`(`folder`/`entry`가 트리의 폴더 안인지, `.git`이 아닌지 봐요; `entry`는 부모 폴더의 실제 경로 + 이름이라 링크 자체를 가리켜요). 화면은 `RightPanel.tsx` `TreeCtx`(`naming`), `NameBox`·`NewEntryRow`·`RenameBox`, `trashEntry`, 스토어 `renameFiles`·`forgetFiles`. 시험: `fileops::tests`(이름, 만들기, 이름 바꾸기, 폴더 밖), 손으로 도는 `trash_moves_a_file_to_the_os_trash`(실제 휴지통에 빈 파일 하나).

- `RightPanel({ visible })`(RightPanel.tsx). `visible`은 App.tsx의 `showRight`(오른쪽 패널 보임)예요. 탭은 `useState(readTab)` + `localStorage`(`RIGHT_TAB_KEY`, 읽기·쓰기 모두 try/catch).
- `useChanges(path, status, visible, onTab)`: 변경 목록 상태(`files`, `err`)와 `refresh(queue)`.
  - 진행 중 표시 `inflight`(그 경로)와 `again` 플래그. `refresh(false)`(4초 읽기)는 진행 중이면 그냥 건너뛰고, `refresh(true)`(그 밖)는 `again`을 세워 끝난 뒤 한 번 더 읽어요. 경로가 바뀌면 옛 답은 버려요.
  - 효과: 경로가 바뀌면 목록 비움 / `[path, status, visible]`이 바뀌면 보일 때 한 번 / 보이는 동안 `window` `focus` 이벤트 / `poll = visible && onTab && status === "RUNNING"`일 때만 `setInterval` 하나(4000ms).
- `useTreeTick(path, status, visible, onTab)` → `[tick, bump]`: 위 "다시 읽는 때"마다 `tick`을 올려요(`TreeTick` 컨텍스트로 모든 `Tree`에). `Tree`는 `[base, rel, tick]`이 바뀌면 `list_dir`를 다시 부르고, 답이 같으면(`sameList`) 그대로 둬요. 행은 이름으로 키를 잡아 펼친 상태가 남아요.
- `Tree`, `TreeItem`, `TreeIcon`: 파일 트리. 두 탭 본문(`.rp-body`)을 모두 그리고 `hidden`으로 하나만 보여요. "모두 접기"는 트리의 `key`를 바꿔 다시 그려요.
- `Changes`: 변경 행. 순수 함수는 `src/rightPanelModel.ts`:
  - `splitPath(rel)` → `{ name, dir }`(백슬래시를 `/`로, 끝 `/` 뗌).
  - `changeCode(xy)` → `{ letter, kind: "add" | "mod" | "del" | "conflict", label }`. porcelain 두 글자에서 `??` = U, 충돌(`U`가 있거나 `AA`·`DD`) = `!`, 그 밖은 앞 글자(인덱스 쪽 우선, `AM` = A).
  - `parseRightTab(v)`: `"changes"`만 변경 탭, 나머지는 파일 탭.
  - 테스트: `scripts/right-panel-check.ts`(`npm test`).
- CSS: `.rp-head`(높이 `var(--h-bar)`), `.rp-tab[aria-selected]::after`(밑줄), `.rp-count`, `.rp-act`, `.rp-source`(높이 `var(--h-row)`), `.rp-empty`, `.tree-row`·`.change-row`(높이 `var(--h-row)`, `margin: 0 4px`, 반경 `--mae-r-item`), `.chg-code[data-kind]`, `.chg-name`, `.chg-dir`, 덮개 `.row-acts`(`position: absolute; right: 4px`, 행의 지금 면, `opacity` 0→1).
- `list_dir(path)`: 폴더 항목을 정렬해서 돌려줘요.
- `git_status(worktree_path)`: `worktree::status` → `git status --porcelain=v1 -z -uall`. `-z`라 한글·공백·따옴표가 든 이름도 따옴표나 `í…` 같은 이스케이프 없이 그대로 와요(`core.quotePath` 설정과 상관없음). 이름 바뀐 파일은 새 이름을 써요.
- 아이콘은 `TREE_ICONS`(icons.tsx의 Lucide `File` / `Folder` / `FolderOpen`, 14px)예요. 드래그 칩은 그 행의 아이콘(`svg.tree-icon`)을 복제해 써요.

**정렬과 보기**(파일 탭 머리의 ⋯, 설정 → 편집기 → 파일 목록에도 같은 값)
- 정렬: 이름 순(기본, 폴더 먼저) / 종류 순(폴더 먼저, 파일은 확장자 다음 이름) / 수정 시각 순(새것 먼저, 폴더 먼저) / 폴더 섞어서 순(폴더와 파일을 이름으로 함께). 이름은 대소문자를 무시하고 숫자는 값으로 비교해요(`file2`가 `file10`보다 먼저). 고른 것에 체크가 보여요. (`fileSort`)
- 숨긴 파일 보기: 점(.)으로 시작하는 파일과 폴더(`.env`, `.github`). 기본 켬. (`showHidden`)
- gitignore 파일 보기: `.gitignore`(`.git/info/exclude`, 전역 제외 파일 포함)가 빼는 것(`node_modules`, 빌드 결과). 기본 켬이고, 보일 때는 흐리게(55%) 그려요. 무시된 폴더 안의 것도 모두 흐려요. (`showIgnored`)
- 두 토글은 파일 찾기와 검색에도 똑같이 적용돼요. 설정이라 모든 창이 같이 바뀌어요.

**검색**(파일 탭 맨 위, Ctrl+Shift+F)
- 출처 줄 아래 28px 검색창: 돋보기, 안내 "검색", 글이 있으면 `X` "지우기", `CaseSensitive` "대소문자 구분" 토글. 트리를 스크롤해도 제자리예요. 치기를 멈추고 0.25초 뒤에 찾아요. Enter는 같은 검색을 다시 해요(파일이 바뀌었을 때). Esc는 칸을 비우고 트리로 돌아가요.
- 글이 있는 동안 트리 자리에 결과가 보여요(트리는 펼친 그대로 숨어 있어요). 위에서부터:
  - "파일": 이름이 맞는 파일 10개까지(파일 찾기와 같은 순서, 맞은 글자 굵게). 누르면 미리보기 탭, 더블클릭은 고정 탭.
  - "내용" + 요약("찾는 중…" / "없어요" / "파일 N개 · M곳", 많아서 끊었으면 " · 많아서 일부만").
- 내용 결과: 파일마다 한 줄(펼침 화살표, 파일 아이콘, 이름, 흐린 폴더, 오른쪽 개수, 누르면 접기)과 그 아래 찾은 줄들(고정폭 11px, 찾은 부분은 강조색 30% 바탕). 줄을 누르면 그 파일이 미리보기 탭으로 열리고 그 줄로 가서 찾은 부분이 선택돼요. 더블클릭은 고정 탭이에요. Markdown 파일은 미리보기 대신 원문으로 열어요.
- 글자 그대로 찾아요(정규식 없음). 1MB가 넘는 파일, 앞 8KB에 NUL이 있는 파일(바이너리)은 건너뛰어요. 모두 2,000곳, 파일마다 100곳, 5초까지 찾고 멈춰요.
- 편집기 안에서 Ctrl+Shift+F를 누르면 한 줄 안에서 고른 글자로 찾기 시작해요. 오른쪽 패널이 숨겨져 있으면 보여요.
- 변경 탭에 갔다 와도 입력과 결과가 남아요.

**파일 찾기**(Ctrl+P)
- 빠른 이동(Ctrl+K)과 같은 모양의 창이 떠요. 입력칸 안내 "파일 이름". 오른쪽 패널의 폴더(에이전트의 워크트리, 아니면 프로젝트 폴더)의 파일을 VS Code처럼 맞춰요: 친 글자가 파일 이름 안에 붙어 있으면 먼저(이름이 그 글자로 시작하면 더 먼저), 경로 안에 붙어 있으면 그다음, 글자가 순서대로 흩어져 있으면 그다음이에요. 빈칸과 대소문자는 무시해요. 맞은 글자는 굵게 보여요.
- 줄: 파일 아이콘, 이름, 흐린 폴더. 위에서 100개까지. 아무것도 안 쳤으면 앞의 100개예요.
- Enter·클릭은 미리보기 탭, Ctrl+Enter·Ctrl+클릭·더블클릭은 고정 탭이에요. ↑↓로 고르고 Esc나 Ctrl+P로 닫아요. Ctrl+K는 빠른 이동으로 바꿔요.
- 편집기 안에서도 Ctrl+P가 돼요. 파일 목록은 열 때마다 읽고 1분 동안 기억해요. 50,000개가 넘으면 앞의 것만 찾고 아래에 알려요.

## 제약과 알려진 문제

- 에이전트가 쉬는 동안 다른 프로그램이 만든 파일은 창 포커스나 "새로고침" 때 보여요(파일 감시는 없어요).
- 이름 바뀐 파일의 diff는 HEAD 쪽을 새 이름으로 찾아서 새 파일처럼 보여요.
- 큰 저장소에서는 `git status -uall`이 무거워요. 그래서 4초 읽기는 변경 탭이 보이고, 그 에이전트가 작업 중이고, 앞 읽기가 끝났을 때만 해요. 프로젝트 폴더(에이전트를 고르지 않음)에는 작업 중 상태가 없어서 4초 읽기를 하지 않아요.
- 창 포커스 읽기는 파일 탭을 보고 있어도 해요(머리 개수 때문). 패널을 숨기면 하지 않아요.
- 앱 화면은 타입 검사만 했고, 실제 화면은 사용자가 확인해요.
- 검색은 정규식, 포함/제외 경로, 바꾸기가 없어요.
- 폴더 목록은 4초마다 다시 읽을 때도 gitignore를 다시 읽어요(`ignore` 크레이트가 그 폴더부터 저장소 맨 위까지의 `.gitignore`를 읽어요). 아주 깊은 폴더를 많이 펼치면 조금 더 일해요.

## 파일 아이콘

- 파일 트리, 변경 목록, 가운데 파일 탭, 파일 찾기, 검색의 아이콘이 VS Code 아이콘 테마와 같아요. 설정 → 편집기 → 파일 목록 → 파일 아이콘(드롭다운, `fileIcons`): Material(기본, Material Icon Theme) / Material · 기본 폴더 / VSCode Icons(vscode-icons) / VSCode Icons · 기본 폴더 / 끔. "기본 폴더"는 `src`·`docs` 같은 폴더 이름별 아이콘 없이 모든 폴더가 기본 폴더 아이콘이에요. 둘 다 MIT예요.
- 고르는 순서(VS Code 아이콘 테마와 같아요): 파일은 이름 전체(`package.json`, `Dockerfile`) → 확장자, 긴 것부터(`d.ts`가 `ts`보다 먼저) → 기본 파일 아이콘. 폴더는 이름(`src`, `docs`, `node_modules`), 열리면 열린 아이콘, 없으면 기본 폴더 아이콘. 대소문자는 가리지 않아요.
- 밝은 테마에서는 Material이 밝은 바탕용으로 따로 둔 아이콘을 써요(`toml_light` 같은 것). VSCode Icons에는 그런 표가 없어요.
- 아이콘 표를 처음 받기 전에는 잠깐 선 아이콘이 보여요.

**구현**
- `vite.config.ts`의 `fileIcons()` 플러그인: 아이콘 묶음 둘(`material`, `vscode`)을 `/file-icons/<묶음>/<이름>.svg`와 `/file-icons/<묶음>/map.json`으로 내줘요. 개발 중에는 `node_modules`에서 바로, 빌드에는 `dist/file-icons/<묶음>/`로 svg와 `map.json`, 저작권 고지(`LICENSE`)를 복사해요.
  - `material`: `material-icon-theme` 패키지의 svg 1,261개와 `material-icons.json`(확장자·파일 이름·폴더 이름·열린 폴더 이름 표, 밝은 테마 표만 남기고 아이콘 id를 svg 이름으로, 약 380KB).
  - `vscode`: 이름 표는 `vscode-icons-js`의 생성 표(언어별 확장자 → 확장자 하나 → 확장자 둘 순으로 덮어 `getIconForFile`과 같게, 열린 폴더는 `_opened`), svg는 Iconify의 `@iconify-json/vscode-icons`(이름의 `_`가 `-`)에서 표가 쓰는 것만(약 800개) 만들어요.
- `src/fileIcons.tsx`: `FILE_ICON_THEMES`(드롭다운), `FileIcon({ path, kind, size })`가 `<img>`를 그려요. `iconName(map, path, kind, light, plain)`이 고르는 규칙이에요(`plain`이면 폴더 이름 표를 안 봐요). 설정이 끔이거나 표가 아직 없으면 Lucide `File`/`Folder`/`FolderOpen`이에요. 묶음마다 표를 한 번만 받아요.

## 결정 기록

- 2026-12-04 (사용자: "보통 서칭이 탭으로 있지 않고 파일탭 안에서 존재 하징 않나?" → "파일 탭으로 옮겨"): 검색을 따로 된 탭(VS Code의 검색 칸을 따른 것)에서 파일 탭 맨 위 검색창으로 옮겼어요. 탭이 하나 줄고, 파일을 보다가 바로 찾아요. 글을 치면 트리 자리에 이름이 맞는 파일과 내용이 맞는 줄이 함께 나와요. 예전 빌드에서 고른 탭이 "search"로 저장돼 있으면 파일 탭으로 열어요.
- 2026-12-04 (사용자: "다른 ade 보니까 파일 기능이 좀 많네??? sort 기준도 있고, 파일/폴더 추가 나 숨긴 파일 보기 숨기기 파일 이름 혹은 내용으로 검색 우리 다 있나?" → "순서대로 끊김 없이 하고 파일 아이콘 좀더 추가할 수 있다면 설정에서 드롭다운으로 선택하는 선택지를 좀 늘려줘"): 파일 찾기(Ctrl+P), 숨긴 파일·gitignore 토글, 정렬 기준, 검색 탭(Ctrl+Shift+F)을 더하고, 파일 아이콘을 다섯 가지 중에 고르게 했어요. gitignore는 git이 읽는 대로 읽으려고 ripgrep이 쓰는 `ignore` 크레이트를 붙였어요(git을 폴더마다 부르지 않아요). gitignore 대상은 VS Code처럼 기본으로 보이되 흐리게 그려요. 숨기면 `node_modules`가 늘 보이던 사람이 놀라요. 검색은 정규식 없이 글자 그대로, 대소문자 구분만 골라요. 정규식·포함/제외 경로·바꾸기는 필요해지면 더해요. 아이콘은 VSCode Icons(MIT)를 더하고, 두 묶음마다 폴더 이름별 아이콘을 뺀 "기본 폴더"를 둬서 다섯 가지예요. Seti·Catppuccin 같은 다른 테마는 npm에 이름 표와 svg가 같이 있는 패키지가 없어서 넣지 않았어요.
- 2026-12-04 (사용자: "vscode 익스텐션처럼 파일별 로고 다르게 사용하는 것은 못하나?" → 익스텐션 기능을 먼저 만들지 Material 아이콘만 넣을지 물어서, 아이콘만 넣기로): 파일 종류별 아이콘을 Material Icon Theme(MIT, npm `material-icon-theme`)으로 넣었어요. 익스텐션 기능은 두 번째로 넣을 것이 생길 때 만들어요. 그때 아이콘 테마 자리(`fileIcons` 설정, `/file-icons/`)에 다른 테마를 끼우면 돼요. 아이콘 1,261개를 화면 코드가 하나씩 불러오면 개발 모드가 느려서, Vite 플러그인이 `/file-icons/`로 내주고 빌드에 복사해요.

- 2026-11-25 (같은 날, 검토 반영): 대소문자만 다른 이름이 따로 있는 디스크(Linux 등)에서 그 파일을 덮어쓰던 것(이름 비교 대신 디스크가 같은 파일이라고 하는지로), `\\?\` 앞붙이를 떼면서 끝이 `.`인 이름이 다른 파일을 가리키거나 네트워크 드라이브(`\\?\UNC\…`)가 상대 경로가 되던 것, 다른 창의 저장 안 한 편집을 못 보던 것, 이름 칸 우클릭이 줄 메뉴를 열어 이름을 바꿔 버리던 것, 느린 만들기가 끝나면서 새로 연 칸을 닫던 것을 고쳤어요.
- 2026-11-25 (사용자: "우측 패널에서 파일과 폴더를 만들거나 지우는 거 정도는 할 수 있어야 할 거 같은데?"): 만들기·이름 바꾸기·휴지통 이동을 더했어요(`fileops.rs`, `create_entry`·`rename_entry`·`trash_entry`). 지우기는 영구 삭제 대신 휴지통이에요(Windows는 `SHFileOperationW`에 되돌리기 플래그, 이미 잠금 파일에 있던 `windows-sys`라 새로 받는 것 없음; macOS Finder, Linux `gio trash`). 링크를 지우면 링크만 지우고 가리키는 곳은 건드리지 않아요. 이름 칸은 문서 패널의 새 문서 칸과 같은 규칙(Enter, Esc, 한글 조합)이에요.

- 2026-11-25: 변경 탭에 비교 범위 전환과 커밋·푸시·병합 막대를 더했어요. 이유는 [커밋·푸시 버튼과 비교 범위](../worktrees/commit-push.md)의 결정 기록에 있어요.
- 2026-11-17 (사용자: "파일 새로 생긴 게 목록에 잘 안 뜨는 거 같은데?"): 파일 트리가 폴더를 펼칠 때 한 번만 읽어서, 에이전트가 만든 파일이 접었다 펴기 전에는 보이지 않았어요. 변경 목록과 같은 때(상태 변경, 창 포커스, 작업 중 4초, 새로고침 버튼)에 펼친 폴더를 다시 읽게 했어요. 운영체제 파일 감시(notify)는 큰 저장소에서 이벤트가 쏟아지고 백엔드 상태가 늘어서 쓰지 않았어요.
- 2026-11-13 (리뷰 수정): 트리 아이콘을 손으로 옮겨 적은 경로에서 icons.tsx의 Lucide 컴포넌트로 바꿨어요. 다시 만든 패널 머리와 소스 줄은 Lucide `Folder`·`File`을 쓰는데 트리만 따로 적은 경로라 아이콘 집합이 둘이었어요.
- 2026-11-13 (리뷰 수정): 변경 행에 키보드 포커스만 있을 때도 행과 덮개에 hover 면을 칠해요. 덮개는 `background: inherit`인데 행이 `:focus-within`에서 면이 없어, Tab으로 [비교]·[열기]에 오면 버튼이 투명한 면으로 파일 이름과 폴더 글자 위에 그려졌어요.
- 2026-11-13 (UI 구조 재구성 단계 10): 머리를 32px로 낮추고 탭에 아이콘과 바뀐 파일 수를 붙였어요. 출처(브랜치/원본)는 머리 안 두 번째 줄이던 것을 24px 출처 줄로 따로 뺐어요. 세 패널 머리가 같은 높이가 되고, 변경을 열지 않아도 몇 개 바뀌었는지 보여요.
- 같은 날: 변경 행을 전체 경로 한 덩어리에서 이름 / 폴더 두 요소로 나눴어요. 좁은 패널에서 `src/features/…/App.tsx`의 이름이 잘려 보이지 않던 문제예요.
- 같은 날: 탭을 기억해요(`maestro.rightTab`). 매번 파일 탭으로 돌아가서 변경 비교가 두 번 누름이던 것(흐름 F7)이 한 번이 돼요.
- 같은 날: 변경 목록을 작업 중 4초마다 다시 읽어요. 예전에는 상태가 바뀔 때만 읽어서 긴 작업 동안 목록이 낡아 있었어요. 비용 때문에 "보이는 변경 탭 + 작업 중 + 앞 읽기 끝남" 세 조건을 모두 지켜요. 숨긴 패널은 읽지 않아요.
- 같은 날: 탭 이름 "변경사항" → "변경"(용어 표). 개수 "N개 파일 변경" 줄은 머리 개수로 옮기고 없앴어요.
- 같은 날: 시스템 탭에서 빈 패널 대신 안내 한 줄을 보여요. 빈 패널은 고장처럼 보였어요.
- 같은 날(계획에 없던 것): 상태 글자에 `U`(추적 안 됨, 예전 `??`)와 `!`(충돌)를 정했어요. 16px 상자에 두 글자가 들어가지 않아서예요. 덮개의 "열기"는 지운 파일에서 숨겨요(열 파일이 없어요).
