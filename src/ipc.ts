import { invoke } from "@tauri-apps/api/core";
/** a 예약 실행 (project.rs `Run`): `shell` a `termShells` id (none: the default), `dir` a folder under the worktree */
export type ProjectRun = { name: string; command: string; shell?: string; dir?: string };
/** a shell a terminal can run (term.rs `shells`), the default first */
export type Shell = { id: string; name: string };
/** a command an agent runs through its shell (main.rs `agent_commands`); `started` in ms since the epoch */
export type AgentCommand = { pid: number; program: string; command: string; started: number };
import type { WS } from "./store";
import type { Drawing } from "./drawing";
import type { TermRunning } from "./termState";
import type { RelFile, Relation } from "./relations";
import type { TaskDetail, TaskKind, TaskLabel, TaskPr, TaskQuery, TaskRow, TaskView, AgentTaskFile } from "./tasksModel";
import type { AgentDef, AgentView, Approval, ApprovalChoice, Branch, CliStatus, DiscardCheck, DiscardChoice, GitState, MemoryReport, MergeFileDiff, MergeMode, MergeRequest, MergeResult, ModelChoice, Picked, PrChecks, PrOptions, ProjectPrep, PrReadiness, PtySnapshot, PullRequest, QueuedPrompt, Readiness, Repo, RepoGroup, RuntimeEvent, SwitchResult, SwitchWhen, TuiWait, UpdateAgentReq, UpdateAgentResult, UsageReport, WorktreeInfo } from "./types";
/** A Markdown file in Maestro's documents or playbooks; `summary` is its first line of body text. */
export type DocFile = { path: string; title: string; summary: string };
/** a PR as the chat's PR card shows it (github.rs `PrGlance`) */
export type PrGlance = { number: number; url: string; title: string; state: "OPEN" | "CLOSED" | "MERGED"; isDraft: boolean; additions: number; deletions: number; checks: PrChecks };

export const b64ToBytes = (b64: string) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));

export const ipc = {
  listRepos: () => invoke<Repo[]>("list_repos"),
  addRepo: (path: string) => invoke<Repo>("add_repo", { path }),
  repoState: (path: string) => invoke<"ready" | "empty" | "none">("repo_state", { path }),
  initRepo: (path: string) => invoke<void>("init_repo", { path }),
  /** 프로젝트 추가 → 저장소 클론: `git clone` into new folder `name` in `parent` (no prompt, 10 minutes at most); the new folder */
  cloneRepo: (url: string, parent: string, name: string) => invoke<string>("clone_repo", { url, parent, name }),
  /** 프로젝트 추가 → 새 프로젝트: new folder `name` in `parent`, its own repo with a first commit; the new folder */
  createProject: (parent: string, name: string) => invoke<string>("create_project", { parent, name }),
  removeRepo: (root: string) => invoke<void>("remove_repo", { root }),
  // groups: folders holding projects (main.rs "project groups")
  listGroups: () => invoke<RepoGroup[]>("list_groups"),
  /** the git repos right inside a folder, "empty" ones without a commit yet */
  scanFolder: (path: string) => invoke<{ root: string; name: string; state: "ready" | "empty" }[]>("scan_folder", { path }),
  /** the folder becomes a group (once) and the picked repos (roots) projects; again, it takes in new ones */
  addGroup: (path: string, picks: string[]) => invoke<{ group: RepoGroup; repos: Repo[] }>("add_group", { path, picks }),
  /** forgets the group; its projects stay on the list */
  removeGroup: (root: string) => invoke<void>("remove_group", { root }),
  listWorktrees: (projectRoot: string) => invoke<WorktreeInfo[]>("list_worktrees", { projectRoot }),
  /** existingBranch: check out branchName as it is instead of making it new from baseBranch */
  createAgent: (req: { projectRoot: string; adapterId: string; permissionMode: string; branchName: string; baseBranch: string; existingBranch: boolean; name: string; description: string; model: string; suggest?: string; infoLevel?: string }) =>
    invoke<WorktreeInfo>("create_agent", { req }),
  /** 대화 포크: agent `path`'s conversation copied into a new worktree on `branchName` (Claude Code only) */
  forkAgent: (projectRoot: string, path: string, branchName: string) => invoke<WorktreeInfo>("fork_agent", { projectRoot, path, branchName }),
  listBranches: (projectRoot: string) => invoke<Branch[]>("list_branches", { projectRoot }),
  /** Maestro's documents: the personas, then each category (the same for every project) */
  libraryList: () => invoke<Array<{ folder: string; persona: boolean; files: DocFile[] }>>("library_list"),
  /** the playbooks (how the Maestro coordinates workers), as one folder */
  playbookList: () => invoke<Array<{ folder: string; persona: boolean; files: DocFile[] }>>("playbook_list"),
  docsCreate: (folder: string, name: string) => invoke<string>("docs_create", { folder, name }),
  docsImport: (folder: string, files: string[]) => invoke<void>("docs_import", { folder, files }),
  docsDelete: (path: string) => invoke<void>("docs_delete", { path }),
  docsCategory: (name: string) => invoke<void>("docs_category", { name }),
  /** a 문서·런북 file against the text Maestro ships: none (one the user added), same, edited */
  docsDefaultState: (path: string) => invoke<"none" | "same" | "edited">("docs_default_state", { path }),
  /** one built-in file back to the text Maestro ships */
  docsRestore: (path: string) => invoke<void>("docs_restore", { path }),
  /** the built-in files of the 런북 (books) or 문서 board that differ from what ships or are gone: `지침/agent-rules.md` */
  docsDefaultsOff: (books: boolean) => invoke<string[]>("docs_defaults_off", { books }),
  /** every built-in file of one board back to what ships (files the user added stay); how many were written */
  docsRestoreAll: (books: boolean) => invoke<number>("docs_restore_all", { books }),
  personaCreate: (name: string) => invoke<string>("persona_create", { name }),
  mdTitle: (path: string) => invoke<string>("md_title", { path }),
  createMaestro: (req: { projectRoot: string; adapterId: string; permissionMode: string; model: string; baseBranch: string; suggest?: string; infoLevel?: string }) => invoke<WorktreeInfo>("create_maestro", { req }),
  attachAgent: (req: { projectRoot: string; worktreePath: string; adapterId: string; permissionMode: string; model: string; suggest?: string }) => invoke<void>("attach_agent", { req }),
  /** one more agent in a worktree that has one ("+ 에이전트"): name "" = its kind's name */
  addAgent: (req: { projectRoot: string; folder: string; adapterId: string; permissionMode: string; model: string; name?: string; description?: string; suggest?: string; infoLevel?: string }) => invoke<WorktreeInfo>("add_agent", { req }),
  /** an agent's name, description, permission mode, model or (Maestro) base branch, saved; applied says whether a restart applies it */
  updateAgent: (req: UpdateAgentReq) => invoke<UpdateAgentResult>("update_agent", { req }),
  /** an idle agent stopped and started again on the same conversation and view; rejects with why not (off, working, waiting) */
  restartAgent: (projectRoot: string, worktreePath: string) => invoke<void>("restart_agent", { projectRoot, worktreePath }),
  linkWorktrees: (projectRoot: string, parent: string, child: string) => invoke<void>("link_worktrees", { projectRoot, parent, child }),
  unlinkWorktrees: (projectRoot: string, parent: string, child: string) => invoke<void>("unlink_worktrees", { projectRoot, parent, child }),
  /** worktree "" with on=false: drop the reference everywhere */
  setRef: (projectRoot: string, worktree: string, md: string, on: boolean) => invoke<void>("set_ref", { projectRoot, worktree, md, on }),
  /** `steer` (Ctrl+Enter): into the running turn when the chat runtime can, else an ordinary send */
  send: (projectRoot: string, worktreePath: string, text: string, filesAttached: string[] = [], steer = false) =>
    invoke<void>("send_message", { projectRoot, worktreePath, text, filesAttached, steer }),
  /** the user's messages waiting in the chat runtime's queue (the cards above the composer) */
  queuedPrompts: (worktreePath: string) => invoke<QueuedPrompt[]>("queued_prompts", { worktreePath }),
  /** a queued message taken back out (수정 / 삭제); null: it already went */
  unqueuePrompt: (worktreePath: string, n: number) => invoke<QueuedPrompt | null>("unqueue_prompt", { worktreePath, n }),
  /** a queued message put into the running turn now (끼워 넣기) */
  steerPrompt: (worktreePath: string, n: number) => invoke<void>("steer_prompt", { worktreePath, n }),
  stop: (worktreePath: string) => invoke<void>("stop_agent", { worktreePath }),
  /** the agent's process tree goes (its menu's 슬립); a message or its view starts it again on the same conversation */
  turnOffAgent: (worktreePath: string) => invoke<void>("turn_off_agent", { worktreePath }),
  /** every resting agent turned off (the memory warning); resolves to how many */
  turnOffIdle: () => invoke<number>("turn_off_idle"),
  /** the last memory look (memory.rs); "maestro://memory" carries the later ones */
  memoryReport: () => invoke<MemoryReport>("memory_report"),
  // the shared workspace (workspace.rs): every window's layout and tab groups, committed against a version
  wsGet: () => invoke<{ state: WS; version: number }>("ws_get"),
  wsCommit: (state: WS, base: number) => invoke<{ ok: boolean; version: number; state: WS | null }>("ws_commit", { state, base }),
  /** a file's unsaved editor text (null: none), kept where every window sees it */
  wsDraftSet: (key: string, text: string | null) => invoke<void>("ws_draft_set", { key, text }),
  wsDraftGet: (key: string) => invoke<string | null>("ws_draft_get", { key }),
  /** a hidden pop-out window that finished loading reports in */
  wsWindowReady: () => invoke<void>("ws_window_ready"),
  /** a window for a pop-out (a warm one from the pool), then shown (at screen x, y if given) */
  wsTakeWindow: () => invoke<string>("ws_take_window"),
  wsShowWindow: (label: string, x?: number, y?: number) => invoke<void>("ws_show_window", { label, x, y }),
  readTextFile:(base: string, rel: string) => invoke<{ text: string; mtime: number }>("read_text_file", { base, rel }),
  /** rejects with "CHANGED" when the file moved on since `expected` (unless force) */
  writeTextFile: (base: string, rel: string, text: string, expected: number, force = false) => invoke<number>("write_text_file", { base, rel, text, expected, force }),
  fileMtime: (base: string, rel: string) => invoke<number>("file_mtime", { base, rel }),
  fileAtHead: (base: string, rel: string) => invoke<string>("file_at_head", { base, rel }),
  /** the file tree's 새 파일 / 새 폴더: `name` in folder `dir` of `base` ("" = `base`); its path relative to `base` */
  createEntry: (base: string, dir: string, name: string, isDir: boolean) => invoke<string>("create_entry", { base, dir, name, isDir }),
  /** the file tree's 이름 바꾸기, in the same folder; the new path relative to `base` */
  renameEntry: (base: string, rel: string, name: string) => invoke<string>("rename_entry", { base, rel, name }),
  /** the file tree's 휴지통으로 이동 (the OS trash, never for good) */
  trashEntry: (base: string, rel: string) => invoke<void>("trash_entry", { base, rel }),
  /** the file at commit `rev` ("" when it isn't there) */
  fileAtRev: (base: string, rev: string, rel: string) => invoke<string>("file_at_rev", { base, rev, rel }),
  /** the projects on screen in this window, and after how many minutes away the others' idle agents stop (0 = never) */
  /** the blocks selected on agent `owner`'s canvas, for `maestro selection` */
  /** what the agent `owner` drew with `maestro draw` since its canvas last took it */
  takeCanvasDrawings: (owner: string) => invoke<Drawing[]>("take_canvas_drawings", { owner }),
  /** What waits for this agent's canvas, left where it is (the chat shows it while the canvas is closed). */
  peekCanvasDrawings: (owner: string) => invoke<Record<string, unknown>[]>("peek_canvas_drawings", { owner }),
  /** 버리기: the queued things numbered `seqs` are dropped (those the canvas hasn't taken) and the agent is told. */
  discardCanvasDrawing: (owner: string, seqs: number[], what: string) => invoke<void>("discard_canvas_drawing", { owner, seqs, what }),
  setCanvasSelection: (owner: string, items: Picked[]) => invoke<void>("set_canvas_selection", { owner, items }),
  /** The user's answer to question `id` (`maestro ask`) on agent `owner`'s canvas, sent to that agent. `edited`: the
   * user changed the question before answering (the note then carries it as answered: its `body` and `choices`). */
  answerQuestion: (owner: string, q: { id: string; title: string; edited: boolean; body: string; choices: string[] }, picked: string[], text: string) =>
    invoke<void>("answer_question", { owner, id: q.id, title: q.title, edited: q.edited, body: q.body, choices: q.choices, picked, text }),
  /** The answers of question set `set` (`maestro ask --file`), sent together: they reach the agent in one note. */
  /** the choices an agent put in its chat (`maestro ask --in chat`) that still wait */
  chatAsks: (owner: string) => invoke<{ id: string; title: string; body?: string; choices: string[]; multi: boolean; other: boolean }[]>("chat_asks", { owner }),
  /** answers one (the note goes to the agent); with nothing picked and nothing written it is only taken away */
  answerChatAsk: (owner: string, id: string, picked: string[], text: string) => invoke<void>("answer_chat_ask", { owner, id, picked, text }),
  answerQuestions: (owner: string, set: string, answers: { title: string; edited: boolean; body: string; choices: string[]; picked: string[]; text: string }[]) =>
    invoke<void>("answer_questions", { owner, set, answers }),
  /** What a view block shows (view-block.md): an image as base64 with its media type, or a page's text. */
  viewFile: (path: string) => invoke<{ kind: "image" | "html"; mime: string; data: string; mtime: number }>("view_file", { path }),
  /** 0 when the file is missing */
  viewMtime: (path: string) => invoke<number>("view_mtime", { path }),
  // developer tests (DevTools.tsx, dev.rs): the real `maestro` CLI run against a blank test canvas of project `root`
  /** starts the CLI test (or starts it over): `scope` is the stand-in caller the blank test canvas belongs to */
  devCliBegin: (root: string) => invoke<{ scope: string; cli: string }>("dev_cli_begin", { root }),
  /** runs `maestro <args>` as that caller; `file`: JSON passed as `--file <a file holding it>` */
  devCliRun: (root: string, args: string[], file: string | null, name: string | null = null) => invoke<{ code: number; stdout: string; stderr: string; ms: number }>("dev_cli_run", { root, args, file, name }),
  /** ends the CLI test: its canvas file and the relations it declared go */
  devCliEnd: (root: string) => invoke<void>("dev_cli_end", { root }),
  setAway: (activeRoots: string[], minutes: number) => invoke<void>("set_away", { activeRoots, minutes }),
  /** the `/` menu for this worktree's agent: its built-ins, then its custom commands and skills */
  slashCommands: (worktreePath: string, adapterId: string) =>
    invoke<Array<{ name: string; description: string; source: string; note?: string }>>("list_slash_commands", { worktreePath, adapterId }),
  agentCatalog: () => invoke<AgentDef[]>("agent_catalog"),
  /** `recheck` ("다시 확인"): also lifts a chat runtime blocked after failed starts or a crash loop */
  cliStatus: (recheck = false) => invoke<CliStatus>("cli_status", { recheck }),
  /** the Claude and Codex rate-limit windows, read now (sidebar usage button) */
  usageReport: () => invoke<UsageReport>("usage_report"),
  agentModels: (id: string) => invoke<ModelChoice[]>("agent_models", { id }),
  /** the image file picked for a project, as a data URL; null = not an image it can show */
  projectIcon: (path: string) => invoke<string | null>("project_icon", { path }),
  /** the GitHub account owning the project's origin; null = none on github.com */
  projectOwner: (root: string) => invoke<string | null>("project_owner", { root }),
  launchPreview: (id: string, permissionMode: string, model: string) => invoke<string>("launch_preview", { id, permissionMode, model }),
  /** OpenCode's / pi's providers (ids, never keys): with an API key, and logged in by the agent itself (OAuth) */
  providerKeys: (agent: string) => invoke<{ keys: string[]; logins: string[] }>("provider_keys", { agent }),
  /** one provider's API key into the agent's own auth.json; "" removes it */
  setProviderKey: (agent: string, provider: string, key: string) => invoke<void>("set_provider_key", { agent, provider, key }),
  setupStart: (id: string) => invoke<string>("setup_start", { id }),
  /** a terminal tab's shell in `cwd` (started, or the one running); its pty key (`term:<id>`) */
  termStart: (id: string, cwd: string, command?: string, shell?: string) => invoke<string>("term_start", { id, cwd, command: command ?? null, shell: shell ?? null }),
  termShells: () => invoke<Shell[]>("term_shells"),
  /** a terminal tab is gone: its shell stops */
  termStop: (id: string) => invoke<void>("term_stop", { id }),
  /** what terminals run, by id (termState.ts `TermRunning`) */
  agentCommands: (paths: string[]) => invoke<Record<string, AgentCommand[]>>("agent_commands", { paths }),
  stopAgentCommand: (path: string, pid: number) => invoke<void>("stop_agent_command", { path, pid }),
  termRunning: (ids: string[]) => invoke<Record<string, TermRunning>>("term_running", { ids }),
  /** the shell a new terminal runs, by name ("pwsh", "cmd" …) */
  termShell: (shell?: string) => invoke<string>("term_shell", { shell: shell ?? null }),
  /** a '준비' tab's terminal (prep.rs): its key, and how it ended once it has */
  prepTerm: (id: string) => invoke<{ key: string; ended: boolean; code: number | null }>("prep_term", { id }),
  setupStop: (id: string) => invoke<void>("setup_stop", { id }),
  listApprovals: () => invoke<Approval[]>("list_approvals"),
  listTuiWaits: () => invoke<TuiWait[]>("list_tui_waits"),
  /** the agents (worktree paths) waiting on the folder trust question now (`agent://trust-wait` missed) */
  listTrustWaits: () => invoke<string[]>("list_trust_waits"),
  answerApproval: (id: number, choice: ApprovalChoice) => invoke<void>("answer_approval", { id, choice }),
  /** merge requests waiting for the user (also after a restart) */
  listMerges: () => invoke<MergeRequest[]>("list_merges"),
  /**
   * approve: the app merges with --no-ff (PR mode: commits if asked, pushes and opens the PR with `pr`) · reject (with an
   * optional reason). Rejects when it can't go ahead now: the card stays
   */
  answerMerge: (id: number, approve: boolean, reason?: string, pr?: PrOptions) => invoke<MergeResult>("answer_merge", { id, approve, reason: reason ?? null, pr: pr ?? null }),
  // PR mode (R6)
  projectMergeMode: (root: string) => invoke<MergeMode>("project_merge_mode", { root }),
  /** rejects with the reason PR mode can't be used (the mode stays local) or while a PR action runs */
  setMergeMode: (root: string, mode: MergeMode) => invoke<void>("set_merge_mode", { root, mode }),
  /** 워크트리 준비: what each new worktree of the project gets (copied local files, a setup command) */
  /** 예약 실행 (util-panel.md): the project's saved commands; put adds one or changes its command, remove takes it out */
  projectRuns: (root: string) => invoke<ProjectRun[]>("project_runs", { root }),
  /** `was`: the name it had (renamed in place) */
  putProjectRun: (root: string, run: ProjectRun, was?: string) => invoke<ProjectRun[]>("put_project_run", { root, name: run.name, command: run.command, shell: run.shell ?? null, dir: run.dir ?? null, was: was ?? null }),
  removeProjectRun: (root: string, name: string) => invoke<ProjectRun[]>("remove_project_run", { root, name }),
  projectPrep: (root: string) => invoke<ProjectPrep>("project_prep", { root }),
  /** a field left out is kept; answers what is saved. Rejects a pattern outside the project or a multi-line command */
  setProjectPrep: (root: string, change: { copyFiles?: string[]; setupCommand?: string }) =>
    invoke<ProjectPrep>("set_project_prep", { root, copyFiles: change.copyFiles ?? null, setupCommand: change.setupCommand ?? null }),
  /** cached 5 minutes; recheck ("다시 확인") asks again */
  prReadiness: (root: string, recheck = false) => invoke<PrReadiness>("pr_readiness", { root, recheck }),
  /** 작업 board (tasks.rs): one project's issues or PRs */
  taskList: (root: string, query: TaskQuery) => invoke<{ slug: string; rows: TaskRow[]; prs: TaskPr[] }>("task_list", { root, query }),
  /** 작업's 시작: one issue or PR with its body (a PR's branch fetched) */
  taskLabels: (root: string) => invoke<TaskLabel[]>("task_labels", { root }),
  taskView: (root: string, kind: TaskKind, number: number) => invoke<TaskView>("task_view", { root, kind, number }),
  taskDetail: (root: string, kind: TaskKind, number: number) => invoke<TaskDetail>("task_detail", { root, kind, number }),
  /** 새 이슈: `gh issue create` on the project's repo; the new issue as the list's one row */
  taskCreate: (root: string, issue: { title: string; body: string; labels: string[]; assignee: string }) =>
    invoke<{ slug: string; rows: TaskRow[]; prs: TaskPr[] }>("task_create", { root, issue }),
  /** 작업: every agent's tasks in a project (agent_tasks.rs) */
  agentTasks: (root: string) => invoke<AgentTaskFile[]>("agent_tasks", { root }),
  /** 작업's buttons, the same as an agent's `maestro task <act> --id <id>`: done, cancel, reopen (start), share */
  /** `maestro task <what>` with its flags for agent `agent` (`_inbox`: the project's tasks with no agent) */
  agentTaskCall: (root: string, agent: string, what: "open" | "sub" | "note" | "move" | "remove" | "start" | "done" | "seen", input: Record<string, unknown>) =>
    invoke<Record<string, unknown>>("agent_task_call", { root, agent, what, input }),
  agentTaskAct: (root: string, agent: string, act: "done" | "cancel" | "reopen" | "share" | "keep" | "remove", id: string) =>
    invoke<Record<string, unknown>>("agent_task_act", { root, agent, act, id }),
  listPrs: () => invoke<PullRequest[]>("list_prs"),
  /** poll the project's PRs (every project's without a root) now */
  refreshPrs: (root?: string) => invoke<void>("refresh_prs", { root: root ?? null }),
  /**
   * method "merge" | "squash", pinned to the head the card showed. ack: what the user confirmed with "그래도 병합" (the
   * red CI state shown, a change request); GitHub's state then must be green or exactly that, else it's refused.
   */
  mergePr: (workerPath: string, method: "merge" | "squash", headSha: string, ack: { ci: "failure" | "none" | null; changesRequested: boolean } | null) =>
    invoke<PullRequest>("merge_pr", { workerPath, method, headSha, ack }),
  /** "기준 브랜치 받기": fast-forward the project folder when it's clean and on the base */
  prSyncBase: (workerPath: string) => invoke<string>("pr_sync_base", { workerPath }),
  /** the failed CI jobs' logs, trimmed, as text for the dialog (nothing is sent by itself) */
  prFailedLog: (workerPath: string, jobId?: number) => invoke<string>("pr_failed_log", { workerPath, jobId: jobId ?? null }),
  openPr: (workerPath: string) => invoke<void>("open_pr", { workerPath }),
  dismissPr: (workerPath: string) => invoke<void>("dismiss_pr", { workerPath }),
  /** one file of a merge request, at the recorded merge base and tip */
  mergeFile: (id: number, path: string) => invoke<MergeFileDiff>("merge_file", { id, path }),
  summarize: (projectRoot: string, worktreePath: string, assistantAgent: string, assistantModel: string) =>
    invoke<string | null>("summarize_agent", { projectRoot, worktreePath, assistantAgent, assistantModel }),
  /** a play's name from its lines, by the assistant model (canvas-flows.md "제목"); null when it is off */
  titlePlay: (lines: string[], assistantAgent: string, assistantModel: string) => invoke<string | null>("title_play", { lines, assistantAgent, assistantModel }),
  /** waits until the agent takes prompts (or shows the trust dialog, or failed); also says what runs it */
  agentReady: (projectRoot: string, worktreePath: string) => invoke<Readiness>("agent_ready", { projectRoot, worktreePath }),
  /**
   * The chat ↔ CLI switch: the conversation moves to the runtime of `view` (chat: ACP when it can, CLI: the
   * terminal), the same session either way. Starts the agent when none runs.
   */
  switchRuntime: (projectRoot: string, worktreePath: string, view: AgentView, when: SwitchWhen) =>
    invoke<SwitchResult>("switch_runtime", { projectRoot, worktreePath, view, when }),
  /**
   * A view mounts: starts the agent on the view's runtime when none runs; a running one stays where it is (never a
   * takeover on mount). Answers what runs it now.
   */
  startView: (projectRoot: string, worktreePath: string, view: AgentView) =>
    invoke<SwitchResult>("start_view", { projectRoot, worktreePath, view }),
  /**
   * The app's 에이전트 보기 (settings `agentView`): starts no view asked for (a delegation, a resume after away, a
   * quick prompt) run on it. The main window sends it at launch and on every change; memory only in the backend.
   */
  setViewDefault: (view: AgentView) => invoke<void>("set_view_default", { view }),
  /** after a "stuck" switch, with the user's yes: the conversation copied and opened in `view` */
  forkSession: (projectRoot: string, worktreePath: string, view: AgentView) =>
    invoke<SwitchResult>("fork_session", { projectRoot, worktreePath, view }),
  /** installs the chat runtime's adapter; progress comes as "acp://install" */
  acpInstall: (id: string) => invoke<void>("acp_install", { id }),
  acpInstallCancel: (id: string) => invoke<void>("acp_install_cancel", { id }),
  /** "auto": ACP when it can · "pty": always the terminal. Takes effect at the agent's next start */
  setChatRuntime: (id: string, mode: "auto" | "pty") => invoke<void>("set_chat_runtime", { id, mode }),
  /**
   * Yes to the trust question: kept for the whole project, so its other agents waiting in the chat runtime go on too.
   * In the CLI view it presses Claude's own "Yes" (rejects when the dialog can't be read: answer in the terminal)
   */
  acceptTrust: (worktreePath: string) => invoke<void>("accept_trust", { worktreePath }),
  ensureAgent: (projectRoot: string, worktreePath: string) => invoke<void>("ensure_agent", { projectRoot, worktreePath }),
  ptySnapshot: (worktreePath: string) => invoke<PtySnapshot>("pty_snapshot", { worktreePath }),
  ptyWrite: (worktreePath: string, data: string) => invoke<void>("pty_write", { worktreePath, data }),
  ptyResize: (worktreePath: string, cols: number, rows: number) => invoke<void>("pty_resize", { worktreePath, cols, rows }),
  /** a pasted or dropped image saved to a temp file: its full path */
  savePasteImage: (dataB64: string, ext: string) => invoke<string>("save_paste_image", { dataB64, ext }),
  /** an http(s) link opened in the default browser */
  openLink: (url: string) => invoke<void>("open_link", { url }),
  /** the empty stage's star button: signedIn false when gh has no github.com account */
  starStatus: () => invoke<{ signedIn: boolean; starred: boolean }>("star_status"),
  starRepo: () => invoke<void>("star_repo"),
  /** the chat's PR card: a PR an agent opened, read by its URL with the user's gh (rejects with gh's words) */
  prGlance: (url: string) => invoke<PrGlance>("pr_glance", { url }),
  /** the code editors whose launcher is on PATH (openin.rs) */
  editors: () => invoke<Array<{ id: string; label: string }>>("editors"),
  /** a folder opened in the OS file manager (`app: "files"`) or an editor from `editors` */
  openIn: (path: string, app: string) => invoke<void>("open_in", { path, app }),
  /** the answer to "app://quit-ask": quit anyway, or keep the app open */
  quitApp: (quit: boolean) => invoke<void>("quit_app", { quit }),
  /** "완전히 끝내기": every agent and terminal ends, those the daemon keeps after closing too, and the daemon stops */
  quitAll: () => invoke<void>("quit_all"),
  /** the conversation as common events, and the stream (epoch, seq) it was read at */
  transcript: (projectRoot: string, worktreePath: string) => invoke<{ epoch: number; seq: number; events: RuntimeEvent[] }>("get_transcript", { projectRoot, worktreePath }),
  /** what discarding would lose: uncommitted files and commits the base branch lacks (empty for the Maestro and outside worktrees) */
  checkDiscard: (projectRoot: string, worktreePath: string, branch: string) => invoke<DiscardCheck>("check_discard", { projectRoot, worktreePath, branch }),
  /** "clean": refused if anything would be lost · "keep": the work stays on the branch · "discard": a backup ref stays. Returns the kept branch or backup ref */
  discardWorktree: (projectRoot: string, worktreePath: string, branch: string, choice: DiscardChoice) =>
    invoke<string | null>("discard_worktree", { projectRoot, worktreePath, branch, choice }),
  /** a folder's entries, each marked whether git ignores it (unsorted: fileFindModel.ts `arrange` orders them) */
  listDir: (path: string) => invoke<Array<{ name: string; isDir: boolean; ignored: boolean; mtime: number }>>("list_dir", { path }),
  /** 파일 찾기 (Ctrl+P): every file under `base`, paths from it with `/` */
  listFiles: (base: string, hidden: boolean, ignored: boolean) => invoke<{ files: string[]; truncated: boolean }>("list_files", { base, hidden, ignored }),
  /** 검색: the lines `query` matches in the files under `base` (columns are Monaco's: UTF-16, from 1). `include` /
   * `exclude`: comma-separated globs; `under`: a folder from `base` to search only in. Rejects with "정규식 오류: …" / "패턴 오류: …" */
  searchText: (
    base: string,
    query: string,
    opts: { caseSensitive: boolean; wholeWord: boolean; useRegex: boolean; include: string; exclude: string; under: string; hidden: boolean; ignored: boolean },
  ) =>
    invoke<{ files: Array<{ path: string; hits: Array<{ line: number; col: number; end: number; text: string; from: number; to: number }> }>; truncated: boolean }>("search_text", {
      base,
      query,
      opts,
    }),
  /** where an agent's branch stands: what a commit or a push would do */
  gitState: (projectRoot: string, path: string) => invoke<GitState>("git_state", { projectRoot, path }),
  /** every file the branch changes against the base (its commits and what isn't committed); mergeBase null on the base */
  branchChanges: (projectRoot: string, path: string) => invoke<{ mergeBase: string | null; files: Array<{ code: string; path: string }> }>("branch_changes", { projectRoot, path }),
  /** commits everything not committed yet; the new commit's short id */
  gitCommit: (projectRoot: string, path: string, message: string) => invoke<string>("git_commit", { projectRoot, path, message }),
  /** pushes the branch to its remote (never forced) and sets it as upstream */
  gitPush: (path: string, force = false) => invoke<string>("git_push", { path, force }),
  gitPull: (path: string) => invoke<string>("git_pull", { path }),
  /** the conflict card: finish the git operation under way (merge, rebase …) or abandon it (`--abort`) */
  gitEndOperation: (projectRoot: string, path: string, finish: boolean) => invoke<string>("git_end_operation", { projectRoot, path, finish }),
  /** the 변경 panel's per-file staging: "stage", "unstage", or "discard" (unstaged changes back, new files to the trash) */
  gitFiles: (path: string, what: "stage" | "unstage" | "discard", files: string[]) => invoke<void>("git_files", { path, what, files }),
  /** the 변경 panel's PR form: what it starts with, and the PR made from it (main.rs `create_pr`) */
  prDraft: (projectRoot: string, path: string) => invoke<{ title: string; body: string; draft: boolean }>("pr_draft", { projectRoot, path }),
  createPr: (projectRoot: string, path: string, title: string, body: string, draft: boolean) => invoke<MergeResult>("create_pr", { projectRoot, path, title, body, draft }),
  /** a merge request (PR mode: a PR) for this agent from the user, its card on the agent's own panel */
  requestMerge: (projectRoot: string, path: string) => invoke<number>("request_merge", { projectRoot, path }),
  gitStatus: (worktreePath: string) => invoke<Array<{ code: string; path: string }>>("git_status", { worktreePath }),
  loadCanvas: (projectRoot: string, key: string) => invoke<string | null>("load_canvas_state", { projectRoot, key }),
  saveCanvas: (projectRoot: string, key: string, stateJson: string) => invoke<void>("save_canvas_state", { projectRoot, key, stateJson }),
  /** the project's relations (relations.ts): its own, and the colour picked for a built-in one */
  loadRelations: (projectRoot: string) => invoke<RelFile>("load_relations", { projectRoot }),
  /** one change on the file as it is now (never the whole file: an agent may have declared since): returns the file after */
  changeRelations: (projectRoot: string, op: "upsert" | "remove" | "color", args: { relation?: Relation; id?: string; color?: string | null }) =>
    invoke<RelFile>("change_relations", { projectRoot, op, relation: args.relation ?? null, id: args.id ?? null, color: args.color ?? null }),
};
