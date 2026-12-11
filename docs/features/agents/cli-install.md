---
title: 에이전트 CLI 탐지, 설치와 로그인
area: agents
status: partial
files: [src-tauri/src/cli.rs, src-tauri/src/catalog.rs, src-tauri/src/main.rs, src-tauri/src/exec.rs, src-tauri/src/pty.rs, src/settings/AgentsSection.tsx, src/settings/ProviderKeyRow.tsx, src/settings/agentState.ts, src/NewAgentDialog.tsx, src/App.tsx, src/styles.css, src-tauri/src/provider_key.rs]
related: [features/agents/chat-runtime.md, features/agents/agent-adapters.md, features/ui/settings-dialog.md, features/agents/cli-view.md, architecture/agent-runtime.md]
updated: 2026-12-11
---

# 에이전트 CLI 탐지, 설치와 로그인

## 요약

카탈로그의 에이전트마다 실행 파일 경로를 찾고, 버전과 로그인 상태를 확인해서 미설치 / 버전 낮음 / 로그인 필요 / 준비됨 중 하나로 알려 줘요(`cli_status`). 네트워크를 쓰지 않고 사용자 설정도 바꾸지 않아요. 설정 → 에이전트 섹션에서 설치되지 않았거나 오래된 CLI를 앱 안의 터미널로 설치·업데이트하고 로그인까지 마칠 수 있어요. 설정 맨 위 [시작하기](../ui/first-run.md)의 "에이전트 설치"도 같은 설치 터미널을 써요(처음 켤 때 저절로 열려요).

## 동작

- 에이전트마다 한 행이 있고 "관리"로 펼쳐요. → [설정 창](../ui/settings-dialog.md)
  - 상태 표시(CLI와 채팅 런타임을 합침): 확인 중 / 준비 중(런타임 없음, Codex) / 설치 필요 / 버전 낮음 / 로그인 필요 / 채팅 런타임 필요 / 사용 중 / 꺼짐
  - 준비되지 않은 이유(예: "Claude Code 2.0.54 이상이 필요해요. 지금은 1.9.0이에요.")는 상태 글의 툴팁과 "관리 → 상태·로그인" 첫 줄에 있어요.
  - 실행 명령 줄에 마우스를 올리면 찾은 실행 파일 경로가 보여요.
  - 행 오른쪽: "기본" 배지, 켜기/끄기 스위치(설치 안 됐거나 버전이 낮으면 켤 수 없음), "관리". 기본 에이전트는 기본값 카드에서만 골라요.
  - 관리 → 상태·로그인: 설치됐으면 "터미널에서 로그인", 안 됐거나 버전이 낮으면 설치 명령과 "설치하고 로그인"(업데이트도 같은 명령).
- 설치·로그인 버튼을 누르면 행 안에 터미널(340px)이 열려요.
  - npm 설치(`npm install -g …`)가 끝나면 바로 CLI를 실행해요. 버전이 낮을 때도 같은 명령으로 최신 버전을 깔아요.
  - 테마, 로그인, 신뢰 같은 첫 실행 화면을 그 자리에서 진행할 수 있어요.
  - Codex는 `codex login`을 실행해요.
  - 프로세스가 종료 코드 0으로 끝나면(설치·로그인을 마치고 CLI를 끝냄) 터미널이 저절로 닫히고 "끝났어요"가 남아요. 0이 아니면(설치 실패 등) 열어 둔 채 "끝났지만 오류가 있었어요 · 종료 코드 N"을 보여요. 어느 쪽이든 설치 상태를 다시 읽어요.
  - 터미널이 화면에서 사라지면(다른 섹션으로 감, 관리를 접음, 설정 창을 닫음) 닫기를 누른 것과 같아요: 프로세스를 끝내고 설치 상태를 다시 읽어요.
- 이미 설치된 CLI도 같은 터미널로 로그인할 수 있어요.
- npm이 아닌 CLI는 자기 설치기로 설치해요(카탈로그 `Install::Script`). Windows는 PowerShell 한 줄, 다른 OS는 sh 한 줄이에요.
  - Grok Build: `irm https://x.ai/cli/unified/install.ps1 | iex`(Windows만, 다른 OS는 안내 글)
  - Mistral Vibe: `uv tool install --python 3.14 mistral-vibe`(uv 필요)
  - Hermes Agent: 저장소의 `install.ps1`/`install.sh`
  - 설치가 성공하면 카탈로그 `dirs`를 PATH 앞에 붙이고 `login_cmd`를 실행해요. 앱 프로세스의 PATH는 설치 전 것이라서예요.
  - npm이 없어도 이 설치 버튼은 켜져요.
  - Antigravity CLI(`agy`): Windows는 `winget install -e --id Google.AntigravityCLI --accept-source-agreements --accept-package-agreements`, 다른 OS는 `curl -fsSL https://antigravity.google/cli/install.sh | bash`(antigravity.google/docs/cli/install). Antigravity 앱을 깔았다면 `agy`가 이미 있어서 설치 없이 로그인만 해요.
- 이제 카탈로그의 모든 에이전트가 설정의 설치 터미널로 설치돼요. 이 OS에 설치 줄이 없는 것(Grok Build의 Windows 밖)만 안내 글을 보여요.
- OpenCode와 pi는 관리에 "공급자와 API 키"가 있어요. 공급자를 고르고 키를 넣으면 에이전트의 `auth.json`에 저장해요(`provider_key.rs`).
  - pi: `~/.pi/agent/auth.json`(`PI_CODING_AGENT_DIR`), `{ "<공급자>": { "type": "api_key", "key" } }`
  - OpenCode: `~/.local/share/opencode/auth.json`(`XDG_DATA_HOME`), `{ "<공급자>": { "type": "api", "key" } }`
  - 있던 다른 공급자는 그대로 두고, 읽을 수 없는 파일은 건드리지 않아요. 다시 읽을 때는 공급자 이름과 `type`만 봐요.
  - API 키 항목(`api`, `api_key`)은 "저장됨", 에이전트가 직접 한 로그인(OAuth 등)은 "로그인됨"으로 따로 보여요. 로그인된 공급자는 여기서 저장·지우기를 하지 않아요(백엔드도 거절).
  - OpenCode는 키가 없으면 "키 없이도 OpenCode의 무료 모델로 시작해요"라고 보여요.
- "↻ 다시 확인"으로 상태를 다시 읽어요(`cli_status { recheck: true }`: 이번 실행에서 막힌 채팅 런타임도 풀어요). 설정 창을 열 때와 앱이 시작할 때도 다시 읽지만(recheck 없음), 그때는 막힘을 풀지 않아요.
- 새 에이전트 창: 모든 에이전트가 목록에 남고 못 쓰는 것은 이유(" · 설치 필요", " · 버전 낮음", " · 꺼 둠", " · 준비 중")가 붙어요. 고르면 바닥 위 오류 상자에 이유와 "설정에서 설치"(꺼 둔 것은 "설정에서 켜기")가 나오고 "만들고 열기"가 꺼져요. "로그인 필요"는 고를 수 있고 안내 문구가 떠요. → [에이전트 만들기](../worktrees/create-worktree.md)

- **채팅 런타임 어댑터(Claude Code):** 같은 칸에 채팅 런타임 상태(`cli_status`의 `acp`), "채팅 방식: 자동 | 터미널(PTY)", "채팅 런타임 설치" 버튼이 있어요. 설치는 사용자 Node·npm으로 `<app data>/acp/claude-agent-acp@0.102.0/`에 하고(`--omit=optional`, 버전 고정, npx 없음), 진행은 `acp://install`로 와요. Node 22 이상이 없으면 설치 대신 `winget install OpenJS.NodeJS.LTS` 안내를 보여요. "다시 확인"은 채팅 런타임의 캐시와 막힌 상태도 풀어요. → [채팅 런타임](chat-runtime.md)

## 구현

**경로 찾기** (`cli::find`, `find_in`)
1. PATH의 폴더를 순서대로 봐요(터미널이 실행할 것과 같게).
2. 그다음 카탈로그 `dirs`(홈 기준)를 봐요. PATH가 오래됐거나(앱을 켠 뒤 설치) 비어 있을 때(Finder에서 실행)를 위해서예요.
   - Claude Code: `.local/bin`, `.claude/local`, `.claude/local/node_modules/.bin`, `AppData/Roaming/npm`
   - Antigravity: `AppData/Local/Microsoft/WinGet/Links`(winget), `AppData/Local/agy/bin`(앱에 딸린 사본, `AGY_APP_DIR`), `.local/bin`. 설정에서 깐 CLI가 앱의 옛 사본보다 먼저 잡히게 winget을 앞에 둬요(설치 터미널의 PATH 앞붙이기도 같은 순서).
   - Codex: `AppData/Roaming/npm`, `.local/bin`
- Windows는 `.exe`, `.cmd`, `.bat` 순으로 찾아요. npm이 함께 두는 확장자 없는 sh shim과 `.ps1`은 실행할 수 없어서 안 봐요(Nimbalyst `claudeExecutableResolver.ts`와 같은 방식).
- macOS/Linux는 시작할 때 로그인 셸(`$SHELL -ilc`, 없으면 `/bin/zsh`)의 PATH를 읽어요(`main.rs` `use_shell_path` → `login_shell_path`). `exec::run`으로 10초까지만 기다리고, 넘거나 표시(`__MAESTRO_PATH__`) 사이 값이 온전히 오지 않으면 원래 PATH를 그대로 써요. rc 파일에는 `MAESTRO_SHELL_PROBE=1`이 보여서 무거운 부분을 건너뛸 수 있어요. 창이 뜨기 전에 동기로 돌아서 rc가 느리면 시작이 그만큼(최악 약 12초) 늦어요. Windows는 레지스트리 PATH를 다시 읽지 않아요.

**실행 명령** (`cli::launcher`, `cli::command`)
- `.cmd`/`.bat` shim이면 옆의 `node_modules/<패키지>/bin/<bin>.exe`를 찾아 바로 실행해요(T3 Code `ClaudeExecutable.ts`와 같은 방식). 없으면 `cmd.exe /c call <shim 경로>`예요. `call`을 앞에 두는 건 shim 경로에 공백이 있어 따옴표로 시작하면, 뒤 인자에도 따옴표가 있을 때 `cmd /c`가 처음과 마지막 따옴표를 지워 실행이 깨지기 때문이에요.
- `command(def)`가 실패하면 "실행 파일을 찾지 못했어요"예요. 실행 실패 분류의 "실행 파일 없음"이 이거예요(`architecture/agent-runtime.md`).

**버전** (`probe_version`, `parse_version`, `older`)
- `<실행 파일> --version`을 창 없이 실행하고 8초가 지나면 끊어요. 출력에서 처음 나오는 `x.y.z`를 읽어요.
- 버전을 못 읽으면 막지 않아요.
- 이 PC 기준 걸린 시간: `claude.exe --version` 약 0.7초, `agy --version` 약 1초. `claude.cmd`를 거치면 약 4.5초였어요. 세 에이전트는 스레드로 동시에 확인해요(`status()`).

**로그인** (`logged_in`, 파일만 읽어요)
- Claude Code(`claude_logged_in`):
  - env `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `CLAUDE_CODE_OAUTH_TOKEN`, `CLAUDE_CODE_USE_BEDROCK`, `CLAUDE_CODE_USE_VERTEX` 중 하나가 있으면 로그인됨
  - `CLAUDE_CONFIG_DIR`(없거나 비어 있으면 `~/.claude`, `claude::config_dir`)의 `.credentials.json`에 `claudeAiOauth`가 있으면 로그인됨(Windows, Linux)
  - `~/.claude.json`이나 설정 폴더 안의 `.claude.json`, 둘 중 하나라도 `oauthAccount`나 `primaryApiKey`가 있으면 로그인됨(macOS는 토큰이 키체인에 있어서 이걸로 봐요). 설정 폴더에 계정 없는 오래된 파일이 있어도 `~/.claude.json`까지 봐요
  - 아니면 로그인 필요
- Codex(`codex_logged_in`): `OPENAI_API_KEY`, 또는 `CODEX_HOME`(`~/.codex`)의 `auth.json`에 `tokens`/`OPENAI_API_KEY`. `config.toml`이 keyring 저장을 쓰면 "알 수 없음"
- 파일이 아무것도 말해 주지 않으면("알 수 없음") 카탈로그 `login_check`(`LoginCheck { bin, args, says_out }`)가 있는 에이전트는 그 명령을 실행해요(`cli::login_check`). 출력은 읽지 않고 종료 코드만 봐요. 8초 안에 안 끝나거나 프로그램이 없으면 알 수 없음이에요.
  - 0이면 로그인됨. 0이 아니면 `says_out`일 때만 로그인 필요, 아니면 알 수 없음으로 둬요.
  - Codex: `codex login status`(`says_out`). keyring 저장도 이걸로 알아요.
  - Hermes Agent: `hermes auth status`. 종료 코드가 문서에 없어서 0만 믿어요.
  - GitHub Copilot: `gh auth status`(`bin: "gh"`, PATH에서 찾음). Copilot은 env → 키체인 OAuth → GitHub CLI 로그인 순으로 찾아서, gh 로그인이 있으면 로그인됨이고 없으면 키체인에 있을 수 있어 알 수 없음이에요.
  - 확인 명령이 없는 에이전트: Grok Build(`grok login`/`logout`만), Kimi Code(`kimi login`만), Mistral Vibe(`~/.vibe/.env`), Factory Droid, Antigravity(Windows 밖: 키링, `agy`에 상태 명령 없음). 이들은 파일·env로만 보고, 모르면 알 수 없음이에요. 채팅 보기에서는 ACP `authRequired`로 로그인이 필요하다는 걸 알려 줘요.
- Antigravity(`antigravity_logged_in`): Windows는 자격 증명 관리자의 `gemini:antigravity` 항목이 있는지 `CredReadW`로 봐요(비밀값은 읽자마자 해제, 들여다보지 않음). 다른 OS는 `~/.gemini/antigravity-cli/antigravity-oauth-token` 파일이 있으면 로그인됨, 없으면 "알 수 없음"(키링은 확인하려면 권한을 물어서). 위치는 Orca `antigravity-host-acp.ts`, `native-windows-credentials.ts`에서 확인했어요.

**상태 판정** (`decide(found, version, min, logged_in)`)
1. 실행 파일이 없으면 `missing`(미설치)
2. 버전과 최소 버전이 둘 다 있고 버전이 낮으면 `tooOld`(버전 낮음)
3. 로그인이 확실히 안 돼 있으면 `loginRequired`(로그인 필요)
4. 나머지는 `ready`(준비됨). 알 수 없는 버전·로그인은 막지 않아요.
- 테스트: `decides_status`, `parses_and_compares_versions`, `finds_windows_executables_before_shims`, `skips_npm_shim_for_package_exe`, `runs_shim_with_spaces_and_quoted_args`(Windows), `reads_login_state_from_files`. 이 PC에서 실제 결과를 보려면 `cargo test -- --ignored cli_status_live --nocapture`.

**명령과 화면**
- `cli::status(recheck)` → `cli_status(recheck?)`: 에이전트별 `{ id, status, installed, path, version, minVersion, loggedIn, installCmd, message }`와 npm 유무를 돌려줘요.
- `cli::setup_argv(id)` → `setup_line`: 쓸 수 있게 설치돼 있으면 카탈로그 `login_cmd`만, 없거나 버전이 낮으면 설치 줄(`AgentDef::install_line`) 다음에 `login_cmd`를 만들어요. npm은 `cmd.exe /c`(다른 OS `sh -c`), 설치기는 Windows에서 `powershell.exe -NoProfile -ExecutionPolicy Bypass -Command`로 돌려요. 이 OS에 설치 줄이 없으면 오류예요. `installCmd`도 같은 설치 줄이에요.
- `provider_keys(agent)` / `set_provider_key(agent, provider, key)`: OpenCode·pi의 키 저장(빈 키는 지우기). 화면은 `settings/ProviderKeyRow.tsx`.
- `setup_start(id)`: `Agent::run`으로 PTY를 띄워요. 키는 `setup:<id>`예요. `setup_stop`으로 끝내요.
- `settings/AgentsSection.tsx`: `AgentRow`(상태 글자는 `settings/agentState.ts` `agentRowState`), `SetupTerminal`(`XTerm`을 그 키로 붙이고 `pty://exit`를 들음, 열린 채 언마운트되면 `setupStop` + `loadCli`), `InstalledDetails`(설치된 에이전트의 관리), `InstallHelp`(npm 명령 또는 카탈로그 `install.text`). 버전이 낮으면 관리가 `InstallHelp`를 보여요.
- 종료 코드: pty.rs의 프로세스 감시 스레드가 끝날 때 `pty://exit { worktreePath, code }`를 보내요(`agent://state` TERMINATED보다 먼저). → [이벤트](../../reference/events.md)
- 상태 글자 색: `.agent-state[data-tone=…]`(styles.css). "설치 필요", "버전 낮음", "로그인 필요", "채팅 런타임 필요"는 경고색, "사용 중"은 초록이에요.
- App.tsx: 시작할 때 `loadCli()`를 읽고, 핵심 단계가 남았으면 설정 창을 시작하기로 열어요(`settings/StartSection.tsx`). 예전에는 설치된 게 없으면 에이전트 섹션을 열었고, 그다음(#91)에는 첫 실행 모달을 열었어요(2026-12-11 #67에서 바꿈).

## 제약과 알려진 문제

- 설치 터미널로 실제 설치와 로그인을 끝까지 해 보지 않았어요.
- npm(Node.js)이 없으면 설치 버튼이 동작하지 않아요.
- 로그인 판정은 파일 존재로 추정해요. 토큰이 만료·폐기됐는지는 몰라요(네트워크를 안 쓰기 때문). 그래서 "로그인 필요"여도 실행은 막지 않고, 실제로 로그인 화면이 뜨면 시작 실패로 알려 줘요(`architecture/agent-runtime.md`).
- Windows에서 앱을 켠 뒤 PATH에 추가된 폴더는 카탈로그 `dirs`에 있을 때만 찾아요.
- 설치 중에 다른 섹션으로 가거나 설정 창을 닫으면 npm 설치가 중간에 멈춰요. 다시 "설치하고 로그인"을 누르면 처음부터 해요.
- 설치기 줄(Grok, Hermes)과 OpenCode·pi의 auth.json 형식은 문서로만 확인했고 이 PC에서 실제로 돌려 보지 않았어요(테스트는 만든 명령과 쓴 JSON만 봐요).
- pi에는 키 없이 쓸 무료 모델을 따로 고르지 않았어요. OpenRouter 키를 넣으면 그 무료 모델을 고를 수 있어요.
- Antigravity가 버전이 낮으면 설치 터미널이 같은 설치 줄(winget install / install.sh)을 다시 돌려요. winget은 이미 깔린 패키지를 올리지 않을 수 있어요(`agy update`는 연결하지 않았어요).
- 낮은 `agy`가 앱에 딸린 사본(`AppData/Local/agy/bin`)이면 "Antigravity 앱을 업데이트해 주세요"로 안내해요. 그 폴더가 PATH에 있으면 winget으로 새 CLI를 깔아도 PATH가 먼저라 상태 확인은 옛 사본을 봐서예요.
- winget 패키지 id(`Google.AntigravityCLI`)와 install.sh 주소, `hermes auth status`, `gh auth status`로 Copilot을 보는 방법은 문서로만 확인했어요. 이 PC에서 실제로 돌려 보지 않았어요.

## 결정 기록

- 2026-12-11 (맥에서 확인): Claude Code가 로그인돼 있는데 "로그인 필요"로 나왔어요. `~/.claude/.claude.json`에 계정 없는 오래된 파일(10월)이 있었고, 로그인 확인은 그 파일을 먼저 읽으면 `~/.claude.json`을 보지 않았어요. 이제 두 파일 중 하나라도 계정이 있으면 로그인됨이에요. 같은 맥에서 Claude Code 업데이트가 반쯤 끊겨 실행 파일이 망가졌을 때(종료 코드 126)도 "로그인 필요"로 보였는데, 이건 아직 따로 알아보지 않아요(사용자 결정 대기).
- 2026-12-11 (#69 나머지): Antigravity를 앱이 아니라 CLI(`agy`)로 설치해요. Flutter 문서와 antigravity.google/docs/cli/install에 winget `Google.AntigravityCLI`와 `cli/install.sh`가 있어서예요. Homebrew cask도 있지만 macOS만이라 install.sh 하나로 맞췄어요. 쓸 데가 없어진 `Install::Guide`는 지웠어요.
- 2026-12-11 (#69 나머지, 리뷰 수정): 앱에 딸린 옛 `agy`가 winget으로 깐 새 CLI를 가려 "버전 낮음"이 풀리지 않을 수 있었어요. winget 폴더를 앞에 두고, 옛 앱 사본이면 앱을 업데이트하라고 안내해요. 앱 사본을 건너뛰고 찾는 안은 PATH에서 먼저 찾는 규칙을 깨서 고르지 않았어요.
- 2026-12-11 (#69 나머지): 남은 에이전트의 로그인 확인 명령을 찾았어요. 상태 명령이 문서에 있는 건 Hermes(`hermes auth status`)뿐이고, Copilot은 자기 명령 대신 `gh auth status`로 한 갈래만 봐요. 종료 코드 뜻이 확실하지 않은 명령은 0만 로그인됨으로 믿고(`says_out: false`), 틀려도 "로그인 필요"로 잘못 막지 않게 했어요. 명령이 없는 에이전트(Grok, Kimi, Vibe, Droid, Windows 밖 Antigravity)는 로그인 화면을 띄우지 않고는 알 길이 없어서 지금처럼 파일·env로 두었어요.

- 2026-12-11 (#69): 이슈의 열린 질문을 가장 단순한 쪽으로 정했어요.
  - Antigravity는 앱 설치기라서 앱 안 터미널로 돌리지 않고 안내로 남겨요(winget id를 확인하지 못함). → 같은 날 #69 나머지에서 바꿨어요(아래).
  - 로그인 확인 명령은 파일로 알 수 없을 때만, 종료 코드만 봐요. 처음 결정(명령을 쓰지 않음)을 뒤집은 건 keyring에 둔 로그인을 "알 수 없음"으로 두지 않으려고예요. 지금은 동작을 확인한 Codex만 넣었어요.
  - (리뷰 수정) 같은 공급자 id에 에이전트의 OAuth 로그인이 있으면 저장·지우기를 거절해요. 처음엔 type을 보지 않아 "지우기"가 구독 로그인을 지울 수 있었어요.
  - OpenCode·pi 키는 각자의 `/login`·`auth login`이 쓰는 그 auth.json에 직접 써요. Maestro 쪽에 따로 저장하면 에이전트를 터미널에서 켤 때 안 보이기 때문이에요. 공급자는 두 에이전트에 같은 id로 있는 8개만 보여요.

- 2026-11-13 (리뷰 수정): 설치 터미널이 사라지면 프로세스도 끝내요. 설정이 다섯 섹션으로 나뉜 뒤 섹션을 바꾸거나 관리를 접거나 창을 닫으면 터미널만 사라지고 `setup:<id>` 프로세스(npm 설치, 로그인 CLI)는 화면 없이 돌았어요. 끝나도 `pty://exit`를 듣는 곳이 없어 행 상태가 낡은 채로 남았어요. 프로세스를 설정 창 밖에서 지켜보는 안은 화면 없는 프로세스를 남겨서 고르지 않았어요.
- 2026-11-13 (UI 구조 재구성 단계 9): 설치 터미널을 끝난 뒤 직접 닫던 것을 종료 코드 0이면 저절로 닫게 했어요(닫기 한 번 줄임). 실패한 설치는 출력을 읽어야 해서 열어 둬요. 타일을 행으로 바꾸고 "기본으로"를 없앴어요.

- 2026-11-10 (PRD R2): 설치 여부(`where`/`which`)만 보던 것을 경로·버전·로그인 판정으로 바꿨어요. Orca의 ready/tooOld/unknown/missing처럼 "모르는 건 막지 않는다"를 따랐어요.
- 로그인 확인에 `claude auth status` 같은 명령을 쓰지 않았어요. 토큰 갱신이나 네트워크 호출이 일어날 수 있어서, 파일과 env만 봐요.
