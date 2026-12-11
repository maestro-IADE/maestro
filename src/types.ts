// Subset of PRD 6.3 implemented so far.
import type { Edge, Node } from "@xyflow/react";
import type { RelColor } from "./relationModel";

export type AgentStatus = "RUNNING" | "IDLE" | "TERMINATED";

/** A project. `group`: the group folder it sits in (main.rs `RepoInfo`), as `RepoGroup.root` spells it. */
export type Repo = { root: string; name: string; defaultBranch: string; group?: string | null };
/** A folder holding projects, not a repo itself (~/.maestro/groups.json; docs/features/ui/side-panels.md "그룹"). */
export type RepoGroup = { root: string; name: string };
/** What discarding a worktree would lose (worktree.rs `DiscardCheck`). */
export type DiscardCheck = {
  /** the branch the commits were compared with */
  base: string;
  /** uncommitted or untracked files, "XY path" */
  changes: string[];
  /** commits the base lacks (equivalent ones count as merged), "abc1234 subject" */
  commits: string[];
  /** it checked out a branch that existed before: the branch stays */
  keepBranch: boolean;
  /** PR mode: its PR was merged (commits up to the merged head count as merged, a squash too), or is still open */
  mergedByPr: { number: number; method?: string; open?: boolean } | null;
  /** a discard with nothing to lose still leaves a backup ref of the branch (a merged PR's branch the base lacks, as after a squash) */
  backup: boolean;
};
export type DiscardChoice = "clean" | "keep" | "discard";
export type WorktreeInfo = {
  path: string;
  branch: string;
  adapterId: string | null;
  permissionMode: string | null;
  name: string | null;
  description: string | null;
  /** passed as --model on every start; null = the CLI's own default */
  model: string | null;
  /** the reasoning level it starts with (one of its agent's `efforts`); null = the CLI's own default */
  effort: string | null;
  /** auto: "auto" = on (agents.tsx `autoOn`); null = off */
  suggest: string | null;
  /** 정보량 it works with (agents.tsx `INFO_NAMES`; never empty: agent.rs `info_of`) */
  infoLevel: string;
  /** 답변 형식: the Markdown file its brief gives as the shape of its replies; null = its own default */
  answerFormat?: string | null;
  state: { kind: AgentStatus };
  /** the project's Maestro (coordinator) on the project folder itself */
  isMaestro: boolean;
  /** child worktree paths: its workers in the project hierarchy */
  workers: string[];
  /** Markdown files it refers to */
  refs: string[];
  /** made outside Maestro (found in the repo); may have no agent yet */
  external: boolean;
  /** titles of the personas linked to it */
  personas: string[];
  /** Maestro only: where workers branch off and merge back (null = the repo's default branch) */
  baseBranch: string | null;
  /** Maestro only: the project's merge mode */
  mergeMode?: MergeMode | null;
  /** titles of the other (non-persona) documents it refers to */
  docs: string[];
  /** what runs its conversation now; null while its agent is off */
  runtime: AgentRuntime | null;
  /** why its chat runs on the terminal (null: it doesn't, or nothing worth saying) */
  runtimeNote: FallbackReason | null;
  /** the folder it works in: `path` itself, or a same-folder worker's folder (its `path` is then `<folder>|<name>`) */
  folder: string;
  /** a same-folder worker (`maestro worktree create --here`): no branch or merge of its own */
  here: boolean;
  /** a same-folder worker that reported and closed: off the sidebar until it is sent something */
  closed: boolean;
  /** an agent the user added to a worktree that already had one: here is true too; nobody's worker, never closes */
  peer: boolean;
  /** why its 대화 포크 is disabled, shown beside it (fork.rs `blocked`); null = it may fork */
  forkOff?: string | null;
};

/** "acp": the chat runtime (Claude Agent over ACP) · "pty": the agent's own terminal (TUI) */
export type AgentRuntime = "acp" | "pty";
/**
 * Why the chat runs on the terminal (acp_setup.rs `FallbackReason::view`): `kind` plus its fields, and `message`,
 * the muted note to show (null for `notSupported` and `cliView`).
 */
export type FallbackReason = { kind: string; message: string | null; [field: string]: unknown };
/** `switch_runtime` / `fork_session` (agent.rs `SwitchResult`) */
export type SwitchResult = {
  /** busy: not now (`busy` says why) · stuck: the old side didn't stop (a fork can open it) · superseded: a newer switch came */
  status: "done" | "busy" | "stuck" | "superseded";
  runtime: AgentRuntime;
  note: FallbackReason | null;
  busy: "turn" | "approval" | "shell" | null;
};
/**
 * `update_agent`: what to change on an agent made before. A field left out stays; "" clears it (name → the branch,
 * model → the CLI's default, baseBranch → the repo's default). baseBranch is the Maestro's only, and its name can't
 * change.
 */
export type UpdateAgentReq = {
  projectRoot: string;
  worktreePath: string;
  name?: string;
  description?: string;
  permissionMode?: string;
  model?: string;
  /** the reasoning level; "" = the CLI's own default */
  effort?: string;
  /** auto: "auto" = on, "" = off */
  suggest?: string;
  /** 정보량 (agents.tsx `INFO_NAMES`) */
  infoLevel?: string;
  /** 답변 형식: a Markdown file's path; "" = the agent's own default */
  answerFormat?: string;
  baseBranch?: string;
};
/** saved: nothing more to do · restart: the running agent keeps what it started with until it restarts (`restart_agent`) */
export type UpdateAgentResult = { info: WorktreeInfo; applied: "saved" | "restart" };
/** When a switch may happen: only now if quiet, after the turn ends, or interrupting the turn (and a background shell) */
export type SwitchWhen = "ifIdle" | "afterTurn" | "interrupt";
/** The chat runtime of one agent for Settings (acp_setup.rs `AcpStatus`). */
export type AcpStatus = {
  state: "ready" | "notInstalled" | "broken" | "nodeMissing" | "nodeTooOld" | "cliUnsupported" | "loggedOut" | "blocked";
  /** why not ready, in Korean; "" when ready */
  message: string;
  node: string | null;
  nodeMin: string;
  adapterVersion: string | null;
  pinned: string | null;
  /** the MAESTRO_ACP_CLAUDE_DIR folder is used, not the managed install */
  dev: boolean;
  mode: "auto" | "pty";
  /** the CLI serves ACP itself (agy, OpenCode): no adapter, no Node.js */
  native: boolean;
};
/** "acp://install": one npm output line, or the end */
export type AcpInstallEvent = { id: string; kind: "line" | "done" | "failed"; text: string };

export type Branch = { name: string; remote: boolean; inUse: boolean };

export type PromptInputBlockData = {
  label: string;
  attachedContextPaths: string[]; // relative to each worktree root
  lastSentPrompt?: string;
  /** a block just added: its text box takes the focus once */
  focus?: boolean;
};

/** A block selected on an agent canvas, as that agent sees it (`maestro selection`, the chat box's chip). */
export type Picked =
  | { kind: "agent"; name: string; branch: string; path: string }
  | { kind: "document"; title: string; path: string }
  | { kind: "prompt"; name: string }
  // structure drawn on the canvas: a block (name + Markdown notes), an area holding blocks, and where arrows go
  | { kind: "block"; title: string; body: string; area?: string; to: string[] }
  | { kind: "area"; title: string; holds: string[]; to: string[] }
  // a picked line, as a proposition "from —relation: label→ to" with its body (relations.md)
  | { kind: "line"; from: string; to: string; relation: string; label?: string; body?: string }
  // a question block (question-block.md): what it asks and, once answered, the answer. Picking one is how the user
  // shows the agent a question it isn't waiting for (`by: "user"`: one the user put on the canvas)
  | { kind: "question"; title: string; body?: string; choices: string[]; multi?: boolean; answer?: { picked: string[]; text?: string }; by?: "user" };

export type TerminalSize = "S" | "M" | "L";

// Agent status lives in the store, keyed by worktreePath.
export type PtyTerminalNodeData = {
  worktreePath: string;
  branchName: string;
  size?: TerminalSize; // only presets, no free resizing
  // chat or terminal is not the block's: the app's 에이전트 보기 or the agent's own for now (store `viewOverride`);
  // a `view` saved by an older build stays in the file, unread
  compact?: boolean; // shown as a small chip; its chat box comes up at the canvas bottom when selected
  full?: { width: number; height: number }; // the window size to go back to from compact
};

export type AgentView = "chat" | "cli";

export type PromptFlowNode = Node<PromptInputBlockData, "prompt_input_primitive">;
export type TerminalFlowNode = Node<PtyTerminalNodeData, "pty_terminal_node">;
/** Project canvas: one summary card per worktree; clicking it opens that worktree's canvas. */
export type WorktreeCardNode = Node<{ worktreePath: string; compact?: boolean }, "worktree_card">;
/**
 * What anything that can sit in an area keeps when the area has steps or states (zones.ts): the ones it exists in
 * (`when`: their ids); none = all of them.
 */
type When = { when?: string[] };
/** A Markdown file placed on a canvas; shows only its top `#` heading for now. */
export type MarkdownNode = Node<{ path: string; title: string } & When, "markdown_block">;
/**
 * A structure block (FigJam-like): a name and, opened by a double click, Markdown notes kept with the canvas.
 * `color`: its border, one of the six line colours (blocks and areas that belong together wear the same one).
 */
export type StructNode = Node<{ title: string; body?: string; color?: RelColor } & When, "struct_block">;
/**
 * An area that holds blocks and other areas (React Flow parent); dragging a block into it puts it inside.
 * `folded`: shown as a one-line chip, what it holds hidden; `full` is the size it opens back to (zones.ts).
 * `mode`: it has steps (a timeline gone through in order) or states (picked by name), `phases`, and shows the one
 * `at` names: what it holds shows only in the steps or states it exists in (zones.ts `PhaseData`).
 */
export type ZoneNode = Node<
  {
    title: string;
    folded?: boolean;
    full?: { width: number; height: number };
    color?: RelColor;
    mode?: "step" | "state";
    phases?: { id: string; name: string }[];
    at?: string;
    /** the agents' area: made by the app on the Lead's canvas around the Lead's block and the worker cards (zones.md) */
    team?: boolean;
    /** a question set's area (`maestro ask --file`, question-block.md): the set's id; a step per question */
    qset?: string;
    /** a stack (zones.md "묶음"): what it holds sits in one column, and it is always exactly as big as that */
    stack?: boolean;
    /** the layout an agent drew it with (`maestro draw`): the lines in a tree keep to going down, in a flow across (lineSides.ts) */
    layout?: "grid" | "flow" | "tree" | "row";
  } & When,
  "zone"
>;
/**
 * A question this canvas's agent asked the user (`maestro ask`, docs/features/canvas/question-block.md): multiple
 * choice when it has `choices`, free text otherwise. `answer` is set once the user answers (then it's read-only, and
 * with the choices not picked it's the decision's record).
 */
export type QuestionData = {
  qid: string;
  /** the agent (its folder) that asked: the answer goes to it */
  owner: string;
  title: string;
  body?: string;
  choices?: string[];
  multi?: boolean;
  /** a free-text 기타 next to the choices */
  other?: boolean;
  /** drawn by the user on the canvas, not asked by the agent: a drawing only, its answer goes to no agent */
  mine?: boolean;
  /** the agent's question, changed by the user before answering: the answer then carries the question as answered */
  edited?: boolean;
  answer?: { picked: string[]; text?: string; at: number };
  /** in an area with steps or states: the ones it exists in (zones.ts); none = all */
  when?: string[];
  /** one of several asked together (`maestro ask --file`): the set's id. They sit in one area, a step each, and are sent together */
  set?: string;
  /** in a set: the answer kept for this question until the set is sent (it can still be changed) */
  draft?: { picked: string[]; text?: string };
};
export type QuestionNode = Node<QuestionData, "question_block">;
/**
 * A view block (docs/features/canvas/view-block.md): a file shown as it is, an image or a page. `path`: the file
 * (absolute, forward slashes); `at`: when `maestro show` last named it (a new value reads the file again).
 */
export type ViewNode = Node<{ path: string; kind: "image" | "html"; title?: string; at?: number } & When, "view_block">;
export type CanvasNode = PromptFlowNode | TerminalFlowNode | WorktreeCardNode | MarkdownNode | StructNode | ZoneNode | QuestionNode | ViewNode;
/**
 * command_pipe: prompt block → agent block (saved with the canvas)
 * orchestrates: parent → worker worktree, reference: Markdown block → worktree (both drawn from agent settings)
 * arrow: a drawn arrow between structure blocks / areas (saved with the canvas, may carry a label)
 */
/** `child`: a hierarchy line's worker (its folder), so the line can show that worker at work */
/**
 * A line: what it connects (`kind`: three that do something, or a drawn arrow) and, as an instance of a relation
 * (relations.ts), its relation id, short label and long body. `editing` is from before the line editor (ignored).
 */
/** `when`, `whenZone`: the line shows only in these steps or states of that area (the one both its ends are in); none = always */
/** `flow`: the way of the layout an arrow was drawn in (a tree: down, a flow: across): its sides keep to it (lineSides.ts) */
/**
 * `parent`, `child`, `agent`: the real agent keys of a line whose end is drawn on a card several agents share (the hub
 * canvas draws one card per worktree): a hierarchy line's two agents, the agent a reference line or a prompt line is
 * for. Without them the line's ends are the cards' own agents.
 */
export type CanvasEdge = Edge<{ kind: "command_pipe" | "orchestrates" | "reference" | "arrow"; relation?: string; label?: string; body?: string; editing?: boolean; parent?: string; child?: string; agent?: string; when?: string[]; whenZone?: string; flow?: "down" | "across" }>;
/** A line's own part kept apart from the line (Canvas.tsx `notes`): lines rebuilt from the agents come back with it. */
export type LineNote = { relation?: string; label?: string; body?: string };

export interface CanvasStateSchema {
  version: "1.0.0";
  rootPath: string;
  activeSkillId: string;
  activeThemeId: string;
  viewport: { x: number; y: number; zoom: number };
  /** 1 = laid out as a tree at least once; a canvas saved before that gets arranged once on load */
  tree?: number;
  /** 1 = the agents' area was made on this canvas once (the Lead's): it isn't made again if the user removes it */
  team?: number;
  /** what an agent showed here with its lines, kept to be looked at again (canvasFlows.ts) */
  flows?: import("./canvasFlows").Flow[];
  nodes: Array<Pick<CanvasNode, "id" | "type" | "position" | "width" | "height" | "data" | "parentId">>;
  edges: Array<Pick<CanvasEdge, "id" | "source" | "target" | "data" | "sourceHandle" | "targetHandle">>;
  /** every line's connection points by line id, kept even while a line is gone for a moment (its agents not loaded yet) */
  handles?: Record<string, [string, string]>;
  /** every line's relation, label and body by line id, kept the same way */
  lines?: Record<string, LineNote>;
}

/** How a turn ended (events.rs `TurnOutcome`). */
export type TurnOutcome =
  | { kind: "done"; stopReason: string }
  | { kind: "failed"; error: string; message: string }
  | { kind: "cancelled" }
  | { kind: "command" }
  | { kind: "replaced" };
/**
 * One step of an agent conversation, the same for every runtime (events.rs `RuntimeEvent`). Durable events come
 * with a `seq` and back from `get_transcript`; live-only ones (delta, approvals, exited, reset) have `seq: null`.
 */
export type RuntimeEvent =
  | { type: "turnStarted"; turnId: string; initiator: "user" | "agent" }
  | { type: "userMessage"; turnId: string; itemId: string; kind: "prompt" | "command" | "shell"; text: string; files: string[] }
  | { type: "agentText"; turnId: string; itemId: string; messageId: string | null; text: string }
  | { type: "thinking"; turnId: string; itemId: string; messageId: string | null; text: string }
  | { type: "toolStarted"; turnId: string; toolCallId: string; messageId: string | null; name: string; input: any }
  | { type: "toolUpdated"; turnId: string; toolCallId: string; status: "pending" | "running" | "completed" | "failed" | null; title: string | null; input: any | null; output: string | null }
  | { type: "toolFinished"; turnId: string; toolCallId: string; output: string; isError: boolean }
  | { type: "notice"; turnId: string; itemId: string; kind: "localCommand" | "interrupted" | "failed"; text: string }
  | { type: "error"; turnId: string | null; kind: string; message: string }
  | { type: "turnEnded"; turnId: string; outcome: TurnOutcome }
  /** when what follows was said (the transcript line's own time, ms): events.rs `Stamp` */
  | { type: "stamp"; at: number }
  | { type: "unknown"; turnId: string | null; source: string; raw: unknown }
  | { type: "delta"; turnId: string; itemId: string; channel: "text" | "thinking" | "toolOutput"; offset: number; text: string }
  | { type: "approvalRequested"; turnId: string | null; toolCallId: string | null; approvalId: number; toolName: string; toolInput: any; canAlways: boolean }
  | { type: "approvalResolved"; turnId: string | null; toolCallId: string | null; approvalId: number; resolution: "allow" | "always" | "deny" | "cli" | "timeout" | "withdrawn" }
  | { type: "exited"; turnId: string | null }
  | { type: "reset"; reason: "restart" | "source" | "truncated" | "switch" | "fallback" };
/** "agent://event". A newer `epoch` means the stream started over: drop what you hold and refetch. */
export type AgentEventPayload = { worktreePath: string; epoch: number; seq: number | null; event: RuntimeEvent };
export type AgentStatePayload = { worktreePath: string; state: { kind: AgentStatus } };
/** One agent of the backend's catalog (catalog.rs `AgentDef`): everything the UI knows about an agent comes from here. */
export type AgentDef = {
  id: string;
  name: string;
  /** file name under src/assets/agents/ */
  logo: string;
  bin: string;
  install:
    | { kind: "npm"; package: string }
    | { kind: "script"; windows: string | null; unix: string | null; url: string; text: string };
  loginCmd: string;
  /** runtimes Maestro can run it in now; empty = not launchable yet */
  runtimes: Array<"pty" | "acp">;
  acp: {
    package: string | null;
    version: string | null;
    args: string[];
    executableEnv: string | null;
    minVersion: string;
    entry: string;
    nodeMin: string;
    devDirEnv: string | null;
  } | null;
  minVersion: string | null;
  /** permission modes it takes, in picker order (catalog.rs `permission_modes`; agents.tsx `PERMISSION_NAMES`) */
  permissionModes: string[];
  /** reasoning levels it takes, lowest first (catalog.rs `efforts`; agents.tsx `EFFORT_NAMES`); empty: it has none */
  efforts: string[];
  features: { approvalHook: boolean; imageInput: boolean; sessionResume: boolean; modelCommand: boolean; assistant: string | null };
};
/** 미설치 / 버전 낮음 / 로그인 필요 / 준비됨 (cli.rs `decide`) */
export type CliAgentStatus = "missing" | "tooOld" | "loginRequired" | "ready";
export type CliAgent = {
  id: string;
  status: CliAgentStatus;
  installed: boolean;
  path: string | null;
  version: string | null;
  minVersion: string | null;
  /** null: couldn't tell from files */
  loggedIn: boolean | null;
  installCmd: string;
  /** why it isn't ready; "" when ready */
  message: string;
  /** its chat runtime (ACP adapter); null for an agent without one */
  acp: AcpStatus | null;
};
/** node: the Node.js version the chat runtime would run on (null: no node.exe found) */
export type CliStatus = { agents: CliAgent[]; npm: boolean; node: string | null };
/** 사용량 (usage.rs): a rate-limit window, how full (0–100) and when it empties (RFC 3339 or unix seconds). */
export type UsageWindow = { label: string; percent: number; resets_at: string | null; resets_unix: number | null };
/** One CLI's windows, or a note why there are none; `as_of`: when Codex wrote them (its last turn). */
export type UsageSource = { windows: UsageWindow[]; note: string | null; as_of: string | null; plan: string | null };
/** memory.rs `Report` ("maestro://memory", `memory_report`): sizes in MB. */
export type MemoryReport = {
  low: boolean;
  totalMb: number;
  availableMb: number;
  /** every agent process tree together */
  agentsMb: number;
  agentsOn: number;
  /** how many 쉬는 에이전트 슬립 would turn off now */
  idle: number;
};

export type UsageReport = { claude: UsageSource; codex: UsageSource };
/** `listed`: offered in the pickers (one that isn't, an older version or a second name, is still named). `default`: what the CLI runs when given no model (at most one; `cli.rs` `ModelChoice`). `effort`: the reasoning effort it runs at when given none, when known. */
export type ModelChoice = { id: string; label: string; listed: boolean; default: boolean; effort?: string | null };
/** Why an agent's TUI didn't come up (agent.rs `LaunchFailure`). */
export type LaunchFailure = { kind: "loginRequired" | "exited" | "timeout"; message: string };
/**
 * turnId / toolCallId: the turn it was asked in and the tool call it is about (best effort; may be null).
 * cliAnswer false: no terminal to hand it to (an ACP chat prompt), so no "터미널에서 답하기".
 */
export type Approval = { id: number; worktreePath: string; toolName: string; toolInput: any; canAlways: boolean; turnId?: string | null; toolCallId?: string | null; cliAnswer?: boolean };
/** `agent_ready` */
export type Readiness = { trustPrompt: boolean; failure: LaunchFailure | null; runtime: AgentRuntime; runtimeNote: FallbackReason | null };
export type ApprovalChoice = "allow" | "always" | "deny" | "cli";
/**
 * The agent's terminal waits for an answer only the CLI view can give ("agent://tui-wait", `list_tui_waits`): a
 * permission card handed to the CLI ("cli") or out of time ("timeout"), or a picker seen in its output ("screen").
 * Nothing is sent to the agent meanwhile: it would land in that question.
 */
export type TuiWait = { worktreePath: string; source: "cli" | "timeout" | "screen"; toolName?: string | null; turnId?: string | null; toolCallId?: string | null };
/** A file a merge request changes (code: A M D R T); add/del null: binary. */
export type ChangedFile = { code: string; path: string; oldPath: string | null; add: number | null; del: number | null };
/**
 * A conductor's `maestro merge-request` waiting for the user (merge.rs). The app merges exactly `tipSha` into `base`
 * while it is still `baseSha`. "maestro://merge" brings one, "maestro://merge-done" ends it.
 */
export type MergeRequest = {
  id: number;
  root: string;
  /** the Maestro that asked: its blocks show the card */
  maestroPath: string;
  workerPath: string;
  workerName: string;
  verified: string | null;
  requestedAt: number;
  branch: string;
  base: string;
  baseSha: string;
  tipSha: string;
  mergeBase: string;
  /** "abc1234 subject", oldest first (at most 100; commitCount has them all) */
  commits: string[];
  commitCount: number;
  /** at most 500; fileCount, adds and dels count them all */
  files: ChangedFile[];
  fileCount: number;
  adds: number;
  dels: number;
  /** false: git older than 2.38 couldn't predict conflicts */
  conflictsChecked: boolean;
  workerUntracked: number;
  projectDirty: string[];
  /** the project's merge mode when asked: the approval does what was planned (absent on R5 requests: local) */
  mode?: MergeMode;
  /** PR mode: tracked files the worker hasn't committed (committed only if the user ticks "커밋하고 진행") */
  workerDirty?: string[];
  remote?: string | null;
  /** what commits and conflicts were computed against (`refs/remotes/<remote>/<base>` in PR mode when it exists) */
  cmpRef?: string;
  /** PR mode: the worker's open PR, which the approval updates by a push */
  existingPr?: number | null;
  /** PR mode: what the approval has done so far */
  pr?: PrProgress | null;
  /** PR mode: the title and body the card starts from */
  prDraft?: { title: string; body: string; draft: boolean } | null;
};
/** `answer_merge`: what happened (an Err means the card stays: the folder isn't ready, the remote moved, or it was answered already) */
export type MergeResult = { outcome: "merged" | "rejected" | "stale" | "conflict" | "failed" | "pr" | "recovered" | "pr-updated" | "found"; commit: string | null; message: string; pr?: PullRequest };

// ---------- PR mode (R6) ----------

/** The project's merge mode: "local" (R5's --no-ff in the project folder) or "pr" (push and a pull request) */
export type MergeMode = "local" | "pr";
/** 워크트리 준비 (`project_prep`): local files copied into each new worktree (patterns, `*` within a folder) and the command run there ("" = none) */
export type ProjectPrep = { copyFiles: string[]; setupCommand: string };
/** `pr_readiness`: whether PR mode can run for the project, and the first reason it can't */
export type PrReadiness = {
  ok: boolean;
  remote: string | null;
  host: string;
  owner: string;
  repo: string;
  slug: string;
  gh: "missing" | "loggedOut" | "unknown" | "ready" | "";
  ghVersion: string | null;
  mergeAllowed: boolean;
  squashAllowed: boolean;
  message: string;
  checkedAt: number;
};
/** Where a PR-mode approval is (written before each outside call) */
export type PrStep = "none" | "committing" | "committed" | "pushing" | "pushed" | "creating" | "unconfirmed";
export type PrProgress = {
  step: PrStep;
  commitMessage: string | null;
  commitParent: string | null;
  appCommit: string | null;
  /** the app's commit holds other files than the card showed (a commit hook changed them): never pushed, the request has to be made again */
  commitMismatch: string | null;
  pushSha: string | null;
  createAttemptAt: number | null;
  title: string;
  body: string;
  draft: boolean;
  lastEmptyLookupAt: number | null;
  error: string | null;
  /** what a lookup found, not a failure ("기존 PR #N을 찾았어요 …"): shown muted */
  notice: string | null;
};
/** What the card sends with an approval in PR mode */
export type PrOptions = { commitMessage: string | null; title: string; body: string; draft: boolean; updateBody: boolean; recreate: boolean; checkOnly: boolean };
export type FailedJob = { name: string; jobId: number | null; runId: number | null };
export type PrChecks = { state: "none" | "pending" | "success" | "failure"; passed: number; failed: number; pending: number; failedJobs: FailedJob[]; headSha: string };
/** A worker's pull request as the app knows it (pr.rs `PrRecord`); "maestro://pr" brings one, "maestro://pr-done" drops it */
export type PullRequest = {
  root: string;
  maestroPath: string;
  workerPath: string;
  workerName: string;
  branch: string;
  base: string;
  remote: string;
  host: string;
  owner: string;
  repo: string;
  number: number;
  url: string;
  appCreated: boolean;
  state: "OPEN" | "CLOSED" | "MERGED";
  isDraft: boolean;
  headSha: string;
  reviewDecision: string | null;
  mergeable: string;
  mergeStateStatus: string;
  autoMerge: boolean;
  queued: boolean;
  checks: PrChecks;
  ciNotedSha: string | null;
  mergeAttempt: { method: string; seenHead: string; at: number } | null;
  merged: { method: string; commit: string | null; head: string; at: number } | null;
  mergedHeads: string[];
  afterMerge: { baseUpdated: string | null; message: string } | null;
  error: string | null;
  /** a status, not a failure: what the last approval did ("기존 PR #N을 찾아 이어 썼어요", a body not updated: its
   * card is gone by then), or where a merge click stands ("병합 대기열/자동 병합에 들어갔어요") */
  notice: string | null;
  checkedAt: number;
  hidden: boolean;
  /** merged by the user's click, the conductor's note not sent yet (sent on the next start if the app went down) */
  noteOwed: boolean;
};
/** "maestro://pr-poll": polling a host paused (rate limit, login) or resumed (pausedUntil 0) */
export type PrPollPayload = { host: string; pausedUntil: number; message: string };
/** `merge_file`: one file at the recorded merge base (original) and tip (modified); null: not there */
export type MergeFileDiff = { original: string | null; modified: string | null; binary: boolean; tooLarge: boolean };
/** "maestro://merge-done" */
export type MergeDonePayload = { id: number; maestroPath: string; outcome: string };
/** "agent://runtime": what runs the conversation now (started, switched, or fell back to the terminal) */
export type AgentRuntimePayload = { worktreePath: string; runtime: AgentRuntime; note: FallbackReason | null };
/** "agent://switch": a switch is waiting for the turn to end */
/** "agent://switch": a switch waits for the turn to end (`pending`: the view it moves to); null: that wait is over without a swap */
export type AgentSwitchPayload = { worktreePath: string; pending: AgentView | null };
/** `pty_snapshot`. terminal false: the chat runtime owns the conversation, there's no terminal to show */
export type PtySnapshot = { dataB64: string; seq: number; epoch: number; terminal: boolean };
/** "pty://data". `seq` = bytes so far; a newer `epoch` = a new process under this key (the terminal starts over). */
export type PtyDataPayload = { worktreePath: string; dataB64: string; seq: number; epoch: number };
/** "pty://exit": the process under this key ended with this exit code (settings' setup terminals close on 0). */
export type PtyExitPayload = { worktreePath: string; code: number };

/** Where an agent's branch stands, for the 변경 panel's commit and push (worktree.rs `GitState`). */
export type GitState = {
  /** null: detached */
  branch: string | null;
  /** e.g. "origin/feat/x"; null: never pushed */
  upstream: string | null;
  /** where a push goes; null: the repo has no remote */
  remote: string | null;
  /** commits a push would send */
  ahead: number;
  /** upstream commits not here */
  behind: number;
  /** files not committed */
  dirty: number;
  base: string;
  /** where the branch left the base; null on the base */
  mergeBase: string | null;
  /** commits the base lacks */
  toBase: number;
  /** a git operation under way (merge, rebase …) */
  busy: string | null;
  /** files still unmerged (a conflict not resolved yet) while `busy` */
  conflicts: number;
};

/** A message the user sent while the agent works, waiting in the chat runtime's queue ("agent://queue", `queued_prompts`). */
/** `steer`: the runtime can put it into the running turn (the card's 끼워 넣기, Ctrl+Shift+Enter) */
export type QueuedPrompt = { n: number; text: string; files: string[]; steer: boolean };
export type QueuePayload = { worktreePath: string; items: QueuedPrompt[] };
