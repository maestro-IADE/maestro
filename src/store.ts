import { create } from "zustand";
import { useShallow } from "zustand/react/shallow";
import { emit, listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { ipc } from "./ipc";
import { useSettings } from "./settings";
import { showUtil, termsIn, underFolder, useTermList } from "./termList";
import { useTermState } from "./termState";
import { insertAt, leaves, withSizes, without, type Layout, type Side } from "./layout";
import { withToast, type Toast } from "./ui/toastList";
import { attentionItems, blockingCount, samePath, waitsAt, type AttentionItem } from "./attention";
import { effectiveView, withOverride } from "./settingsMigrate";
import { chatOnly } from "./agents";
import { folderKey, isPrimaryKey, requestShowsOn } from "./worktreeModel";
import { activeTab, dashFolder, dashOf, folderEnd, termsOf, folderOfTab, folderTabs, groupView, innerToShow, isActiveTab, keepFolder, knownFolders, placeBlockAt, placeInFolder, sameTab, showing, tabId, topEntries, withBlock, withoutFolder, withoutTab, withoutTabs, withTab, withUnder, WHOLE, type Folders, type Shows, type TopEntry } from "./tabModel";
import type { AgentRuntime, AgentStatus, AgentView, Approval, CliStatus, FallbackReason, MergeMode, MergeRequest, PrPollPayload, PullRequest, Repo, RepoGroup, TuiWait, WorktreeInfo } from "./types";

export type Worktree = {
  root: string;
  path: string;
  branch: string;
  /** user-given name, falling back to the branch */
  name: string;
  description?: string;
  adapterId?: string;
  /** the permission mode it runs with (agents.tsx `PERMISSION_NAMES`); null without an agent */
  permissionMode: string | null;
  /** the model it starts with (`--model`); undefined = the CLI's own default */
  model?: string;
  /** the reasoning level it starts with; undefined = the CLI's own default */
  effort?: string;
  /** auto: "auto" = on (agents.tsx `autoOn`); undefined = off */
  suggest?: string;
  /** 정보량 it works with (agents.tsx `INFO_NAMES`) */
  infoLevel?: string;
  isMaestro: boolean;
  workers: string[];
  refs: string[];
  external: boolean;
  personas: string[];
  baseBranch: string | null;
  /** Maestro only: the project's merge mode (PR mode, R6) */
  mergeMode: MergeMode | null;
  docs: string[];
  status: AgentStatus;
  unread: boolean; // finished a turn while not selected (Orca-style attention dot)
  /** what runs its conversation now (null: its agent is off) and why the chat runs on the terminal */
  runtime: AgentRuntime | null;
  runtimeNote: FallbackReason | null;
  /** a chat ↔ CLI switch waiting for the turn to end ("agent://switch"), to this view */
  switchPending: AgentView | null;
  /** the folder it works in (git, files, terminal): `path`, or a same-folder worker's folder */
  folder: string;
  /** a same-folder worker (docs/features/orchestration/same-folder-workers.md) */
  here: boolean;
  /** a same-folder worker that reported and closed */
  closed: boolean;
  /** an agent the user added to a worktree that already had one (here is true too): nobody's worker, never closes */
  peer: boolean;
};

/**
 * A tab above the stage (besides the project's own, always first): a worktree went into, or a file opened.
 * `preview` (VS Code's preview tab): opened by a single click, replaced by the next one; editing, sending,
 * double-clicking it or what it shows makes it stay.
 */
export type SystemView = "docs" | "playbooks";
/**
 * The "project" a group shows Maestro's own documents and playbooks under: it opens like any project (its own
 * project tab, the group's other tabs parked until you come back) and files opened from it become its tabs.
 */
export const SYSTEM_ROOT = "maestro:system";
/**
 * A tab: an agent (its worktree), a file, or a terminal. An agent's tab with `zone` is one of its canvas's areas opened
 * as a tab of its own (zones.md "새 탭에서 열기"): the canvas, gone into that area; `zoneName` is what the tab says. A
 * terminal (docs/features/ui/terminal-tab.md) is the user's shell in folder `cwd`, `id` its process key (`term:<id>`);
 * with `setup`, a new worktree's 준비 터미널 instead (its setup running, prep.rs), named '준비'.
 */
export type TermTab = {
  kind: "term";
  id: string;
  cwd: string;
  name: string;
  setup?: boolean;
  /** typed into its new shell (a 예약 실행's, `maestro run start`'s; termList.ts keeps whether it was) */
  command?: string;
  /** the 예약 실행 it was started from (its card stands in for it until the terminal ends) */
  run?: string;
};
export type StageTab = ({ kind: "wt"; path: string; layout?: "full" | "canvas"; zone?: string; zoneName?: string } | { kind: "file"; base: string; rel: string; diff: boolean; against?: string } | TermTab) & { preview?: boolean };
/** `against`: the commit a diff compares with (the whole branch, from where it left the base); none: HEAD. */
type Editor = { base: string; rel: string; diff: boolean; against?: string };
/**
 * A tab group: one project (`root`), its tabs, and what it shows (`path`: the agent under the stage, null = the
 * project; `editor`: the file over it). Groups sit in a window's split layout; layouts are not a project's.
 */
/**
 * `space`: the worktree (folder key) whose space the group is in while a worktree's canvas is on screen: its tab bar
 * then shows that worktree's tabs, with its canvas as the main tab (tabModel.ts `spaceOf`). None: the project's
 * space, the project's map as its main tab and the worktrees' canvases beside it.
 */
export type Group = { id: string; root: string | null; tabs: StageTab[]; path: string | null; editor: Editor | null; zone?: string | null; term?: string | null; space?: string | null };
/** A project's tabs while no group shows it, so going back to it brings them back. */
type Parked = Pick<Group, "tabs" | "path" | "editor" | "term">;
type Win = { layout: Layout; focus: string };
/**
 * The workspace of every window, kept by the backend (workspace.rs) and shown by each window: windows (their
 * layout and focused group), the groups, and the projects' remembered tabs. A tab moving between windows is one
 * change to it.
 */
export type WS = { windows: Record<string, Win>; groups: Record<string, Group>; parked: Record<string, Parked> };
/** A place in the tab history (back / forward): the project, the agent under the stage, the file over it. */
type Nav = { root: string | null; path: string | null; editor: Editor | null };
export type { Layout, Side };
/**
 * Where the settings dialog opens (settings/SettingsDialog.tsx): a section (general / agents / projects / look /
 * about; an unknown id opens general), and an agent's row (its catalog id, opened at 관리) or a project's card (its
 * root) to scroll to and outline for a moment. Opening again while it's open goes to the new place.
 */
export type SettingsTarget = { section?: string; agent?: string; root?: string };
/**
 * The new agent dialog of this window: for which project, and what it makes (the entry point decides): an agent, a
 * worker of `parentPath`, or the project's Maestro.
 */
export type NewAgentTarget = { root: string; mode: "agent" | "worker" | "maestro"; parentPath?: string };
/**
 * The 에이전트 추가 popup of this window (AddAgentPopup.tsx): one more agent in `folder` (a worktree of project `root`
 * that has an agent already), opened at `at`. `adapterId`: the kind picked already (the inner tab row's "+").
 */
export type AddAgentTarget = { root: string; folder: string; at: { x: number; y: number }; adapterId?: string };
/**
 * The agent settings dialog of this window (AgentSettingsDialog.tsx): for which agent, and which field takes the
 * focus first (F2: the name; a header chip: its own field).
 */
export type AgentSettingsTarget = { path: string; focus?: "name" | "permission" | "model" };
/** a folder as a key: the same whatever the case or slashes */
const pathKey = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
let toastSeq = 0;
export const fileKey = (base: string, rel: string) => `${base}|${rel}`;

/** The folder the right panel shows, and 파일 찾기 and 검색 look in: the worktree of the agent on screen, else the
 * project's own folder; none for the docs and runbooks. */
export function panelBase(s: { repos: { root: string }[]; activeRoot: string | null; worktrees: { path: string; root: string; folder: string }[]; selectedPath: string | null }): string | null {
  if (!s.activeRoot || s.activeRoot === SYSTEM_ROOT) return null;
  const wt = s.worktrees.find((w) => w.path === s.selectedPath && w.root === s.activeRoot);
  return wt?.folder ?? s.repos.find((r) => r.root === s.activeRoot)?.root ?? null;
}
export const newGroupId = () => Math.random().toString(36).slice(2, 10);
/** the shell new terminals run, by name (`term_shell`): their name. Asked once; "터미널" until it answers. */
let shellName = "터미널";
ipc.termShell().then((n) => (shellName = n || shellName), () => {});

/** This webview is a pop-out window (`?ws=1`, from the backend's pool), not the main window. */
export const IS_WINDOW = new URLSearchParams(location.search).has("ws");
/** This window's name in the workspace */
export const ME = IS_WINDOW ? getCurrentWindow().label : "main";

type Store = {
  /** the repo list has been read once (before that, "no repos" would be a lie) */
  ready: boolean;
  /** repos whose worktrees have been read at least once (or failed to read) */
  scanned: string[];
  /** what already waited (approvals, terminal waits, merge requests, PRs) has been asked of the backend once */
  listed: boolean;
  repos: Repo[];
  /** the project groups (folders holding projects), in the order they were added */
  repoGroups: RepoGroup[];
  worktrees: Worktree[];
  /** shows `e` as an error toast (top centre, ui/Toasts.tsx); an empty value closes every toast */
  setError: (e: unknown) => void;
  /** the error toasts on screen in this window, oldest first */
  toasts: Toast[];
  pushToast: (text: string) => void;
  dropToast: (id: number) => void;
  /** the settings dialog of this window: open (at that section) or not */
  settings: SettingsTarget | null;
  openSettings: (target?: SettingsTarget) => void;
  closeSettings: () => void;
  /** the new agent dialog of this window: open (for that project and mode) or not */
  newAgent: NewAgentTarget | null;
  openNewAgent: (target: NewAgentTarget) => void;
  closeNewAgent: () => void;
  /**
   * Who a worktree's canvas talks to in its chat box, by folder (lower case, `/`): an agent of that folder picked by
   * its name in the box (or a right click). None picked, or that one gone or closed: the folder's first agent.
   */
  barAgent: Record<string, string>;
  setBarAgent: (folder: string, path: string) => void;
  /** the 에이전트 추가 popup of this window: open (for that folder) or not */
  addAgent: AddAgentTarget | null;
  openAddAgent: (target: AddAgentTarget) => void;
  closeAddAgent: () => void;
  /** the agent settings dialog of this window: open (for that agent) or not */
  agentSettings: AgentSettingsTarget | null;
  openAgentSettings: (target: AgentSettingsTarget) => void;
  closeAgentSettings: () => void;
  /** 빠른 이동 (Ctrl+K, QuickSwitch.tsx) of this window: open or not */
  quickOpen: boolean;
  setQuickOpen: (open: boolean) => void;
  /** 파일 찾기 (Ctrl+P, FileFinder.tsx) of this window: open or not */
  findOpen: boolean;
  setFindOpen: (open: boolean) => void;
  /** a place in a file to show once its editor is up (검색's hits, fileKey + line and UTF-16 columns from 1); `n` tells
   * two asks for the same place apart */
  reveal: { key: string; line: number; col: number; end: number; n: number } | null;
  /** open `rel` of `base` in the editor (a preview tab, as a click) at that line, the text from `col` to `end` selected */
  openAt: (base: string, rel: string, line: number, col: number, end: number, pin?: boolean) => void;
  /** the top bar's 확인할 일 popover of this window (nodes/Attention.tsx): open or not; 빠른 이동 opens it too */
  attentionOpen: boolean;
  setAttentionOpen: (open: boolean) => void;
  /**
   * The new agent dialog's 할 일, per agent (by `pathKey`), waiting for that agent's chat composer to open: put in its
   * box, never sent (docs/features/agents/chat-view.md "첫 글"). Taken once (`takeSeed`).
   */
  composerSeed: Record<string, string>;
  seedComposer: (path: string, text: string) => void;
  /** the seed waiting for this agent's composer, if any (read only; `dropSeed` once it's in the box) */
  peekSeed: (path: string) => string | undefined;
  dropSeed: (path: string) => void;
  /**
   * "이 에이전트만" views (settingsMigrate.ts `viewKey` → view): agents shown other than the app's 에이전트 보기 for
   * now. Memory only, shared by this app's windows ("view://override"), gone on restart and when 에이전트 보기
   * changes (docs/features/agents/chat-view.md "보기").
   */
  viewOverride: Record<string, AgentView>;
  /** agent `path` shows `view` from now on (null, or the app's view: back to the app's view) */
  setViewOverride: (path: string, view: AgentView | null) => void;
  loadRepos: () => Promise<void>;
  addRepo: (path: string) => Promise<void>;
  removeRepo: (root: string) => Promise<void>;
  /** folder `path` as a group and the picked repos (`picks`, roots) as projects; resolves to how many joined the list */
  addRepoGroup: (path: string, picks: string[]) => Promise<number>;
  /** 그룹 풀기: group `root` goes, its projects stay on the list */
  ungroup: (root: string) => Promise<void>;
  refreshWorktrees: (root: string) => Promise<void>;
  upsert: (root: string, info: WorktreeInfo) => void;
  onAgentState: (path: string, status: AgentStatus) => void;
  /** "agent://runtime", `agent_ready`, a switch's result: what runs it now (ends a pending switch) */
  setRuntime: (path: string, runtime: AgentRuntime, note: FallbackReason | null) => void;
  /** "agent://switch" (a view), or the wait over (null) */
  setSwitchPending: (path: string, view: AgentView | null) => void;
  remove: (path: string) => void;
  /** marks an agent read or unread by hand (the sidebar's status lane and row menu); opening it reads it too */
  markUnread: (path: string, unread: boolean) => void;
  cli: CliStatus | null; // which agent CLIs are installed
  loadCli: (recheck?: boolean) => Promise<CliStatus>; // recheck: "다시 확인" (lifts a blocked chat runtime)

  /** the shared workspace as this window shows it (its own pending changes applied) */
  ws: WS;
  /** joins the backend's workspace; the main window creates its own entry the first time */
  connect: () => Promise<void>;
  /** this window's layout and focused group (null until it's been given one: a warm pop-out window) */
  layout: Layout | null;
  focus: string | null;
  groups: Record<string, Group>;
  /** the focused group's project, worktree and file (mirrored, read-only: change them through the actions) */
  activeRoot: string | null;
  selectedPath: string | null;
  editor: Editor | null;
  /** the terminal over the stage (its id), in the focused group */
  term: string | null;
  /** a project, on its own tab: in the group already showing it, else in the focused group */
  setActive: (root: string) => void;
  /** the project's space in the focused group: its map on screen (the sidebar's project row) */
  openProjectSpace: (root: string) => void;
  /** group `groupId` into worktree `folder`'s space (a folder key), or back to the project's (null) */
  setSpace: (groupId: string, folder: string | null) => void;
  /** a project in a split of its own beside the focused group (or the group already showing it) */
  openProject: (root: string) => void;
  /** `root` dropped on group `target` (from the sidebar): an edge splits it off that way, the centre of its own group
   * (or of an empty one) shows it there, the centre of another project's splits it off on the right */
  openProjectAt: (root: string, target: string, zone: Side | "center") => void;
  /** goes to a worktree (null = the project) in the group of its project; pin = a lasting tab, not the preview */
  select: (path: string | null, pin?: boolean) => void;
  /** an area of an agent's canvas in a tab of its own (zones.md "새 탭에서 열기"), in the focused group */
  openArea: (path: string, zone: string, zoneName: string, pin?: boolean) => void;
  /** a file over the stage (in the group of its project); null takes it off the stage, its tab stays */
  openEditor: (e: Editor | null, pin?: boolean) => void;
  /**
   * a new terminal (the user's shell) in folder `cwd` (a project or an agent's): in the 유틸 panel, or a tab of that
   * project's group (`place`, else settings `termPlace`)
   */
  openTerminal: (cwd: string, place?: "side" | "center") => void;
  /** a new terminal in folder `cwd`, into the list only (its card shows; termList.ts): a 새 터미널 that stays on the cards */
  addTerminal: (cwd: string, from?: { name?: string; command?: string; run?: string }) => TermTab;
  /** terminal `id`'s tab is called `name` (wherever it is) */
  renameTerm: (id: string, name: string) => void;
  /** a terminal's tab, opened or shown again (in the group of its project) */
  openTerminalTab: (tab: TermTab, pin?: boolean) => void;
  /** worktree `folder`'s terminals dashboard over the stage (the group of its project) */
  openTermDash: (folder: string) => void;
  /** worktree `folder`'s terminals where they open (settings `termPlace`): the 유틸 panel's cards, or the dashboard */
  openTermGroup: (folder: string) => void;
  /** a terminal of the list in a tab of its project's group (탭으로 꺼내기), shown there; the panel goes back to its cards */
  popOutSideTerm: (id: string) => void;
  /** a terminal shown in the 유틸 panel (its tab, if any, stays) */
  showTermSide: (tab: TermTab) => void;
  /**
   * terminal `id` ends (termList.ts): out of the list, its tabs closed in every group and every project's remembered
   * tabs, its shell stopped. Closing a tab alone (closeTab) only takes that view away.
   */
  endTerm: (id: string) => void;
  /**
   * a new worktree's '준비' tab (its setup terminal, "prep://setup"), added to the tabs of project `root` without
   * showing it: in a group showing the project, else among its remembered tabs. Main window only.
   */
  addSetupTab: (root: string, tab: TermTab) => void;
  /** `from` in folder `base` was renamed to `to` (the file tree): its tabs, and those of files under it, follow */
  renameFiles: (base: string, from: string, to: string) => void;
  /** `rel` in folder `base` went to the trash (the file tree): its tabs, and those under it, close everywhere */
  forgetFiles: (base: string, rel: string) => void;
  /** the shares of a split's children in this window (the split named by its groups, joined by "+") */
  setSplitSizes: (key: string, sizes: number[]) => void;
  /** full screen or canvas for one worktree tab */
  setTabLayout: (groupId: string, path: string, layout: "full" | "canvas") => void;
  focusGroup: (id: string) => void;
  /** a preview tab becomes a lasting one (in the focused group, or `groupId`) */
  pinTab: (tab: StageTab, groupId?: string) => void;
  /**
   * Closes a tab (of the focused group, or `groupId`); closing the one on screen moves to its neighbour (or the
   * project). A group left without tabs closes too, unless it's the main window's last one.
   */
  closeTab: (tab: StageTab, groupId?: string) => void;
  /**
   * Closes every tab of group `groupId` but `keep` (null: all of them, the project shows) and shows `keep`. The
   * group itself stays, even with no tab left. Unsaved edits of the closed files are dropped (ask first). With `within`
   * (a worktree's folder key) only that worktree's other tabs close.
   */
  closeOthers: (groupId: string, keep: StageTab | null, within?: string) => void;
  /**
   * A tab dropped on group `target` (in any window): in the centre it joins that group (if it's the same
   * project), on an edge a new group splits off that way. `from` (in any window) loses it unless `copy`.
   */
  dropTab: (tab: StageTab, root: string, from: string, target: string, zone: Side | "center", copy?: boolean, index?: number) => void;
  /**
   * A tab of group `groupId` moved along its worktree's inner row: before the tab at flat position `index`, among its
   * own worktree's tabs only (the worktree's tab keeps its place in the top row).
   */
  moveInFolder: (groupId: string, tab: StageTab, index: number) => void;
  /** goes to a worktree (a folder key): its remembered inner tab in its project's group; none open there: its first agent's tab */
  openFolder: (folder: string, pin?: boolean) => void;
  /** closes every tab of worktree `folder` in the group (hidden ones too; unsaved edits of its files are dropped: ask first) */
  closeFolder: (groupId: string, folder: string) => void;
  /** closes the group's tabs outside worktree `folder` (the loose ones too; unsaved edits are dropped: ask first) */
  closeOtherFolders: (groupId: string, folder: string) => void;
  /** a worktree's tabs dropped on group `target`: like dropTab, for all of them together */
  dropFolder: (folder: string, root: string, from: string, target: string, zone: Side | "center", copy?: boolean, index?: number) => void;
  /** a worktree's tabs into a window of their own */
  popOutFolder: (folder: string, from: string, at?: { x: number; y: number }) => Promise<void>;
  /** a worktree's terminals (its 터미널 tab) dropped on group `target`: like dropFolder, for them only (never a copy) */
  dropTerms: (folder: string, root: string, from: string, target: string, zone: Side | "center", index?: number) => void;
  /** a worktree's terminals into a window of their own */
  popOutTerms: (folder: string, from: string, at?: { x: number; y: number }) => Promise<void>;
  /** a whole group dropped on `target` (its project tab dragged): merged in the centre, else moved beside it */
  moveGroup: (id: string, target: string, zone: Side | "center") => void;
  /** a new group beside `target` showing the project's own tab */
  splitEmpty: (target: string, side: Side) => void;
  /** the project's own tab closed: the group's tabs go with it, and the group (the last one in main remembers them) */
  closeProject: (groupId: string) => void;
  /** a tab, or a whole group, into a window of its own (opened at `at`, screen px, if given) */
  popOutTab: (tab: StageTab, from: string, at?: { x: number; y: number }) => Promise<void>;
  popOutGroup: (id: string, at?: { x: number; y: number }) => Promise<void>;
  /** this pop-out window's groups back into the main window, beside its focused group */
  dockHere: () => void;
  /** places visited in this window, for the tab bar's back / forward */
  nav: { list: Nav[]; i: number };
  goNav: (dir: -1 | 1) => void;
  /** files with unsaved edits (fileKey), so their tab shows ● and asks before closing */
  dirtyFiles: string[];
  setFileDirty: (key: string, dirty: boolean) => void;
  /** which board the system project shows (documents or playbooks) */
  systemView: SystemView;
  /** the system project on that board, opened like a project (setActive) */
  openSystem: (view: SystemView) => void;
  approvals: Approval[]; // permission prompts waiting for an answer, from the agents' hooks
  addApproval: (a: Approval) => void;
  dropApproval: (id: number) => void;
  /** agents whose terminal waits for an answer only the CLI view can give; the composer is locked meanwhile */
  tuiWaits: TuiWait[];
  /** sets (or, null, clears) the wait of the agent in `path` */
  setTuiWait: (path: string, w: TuiWait | null) => void;
  /** agents (worktree paths) that stopped at the folder trust question, in either runtime, until it is answered */
  trustWaits: string[];
  /** marks (or, false, clears) the agent in `path` as waiting on trust */
  setTrustWait: (path: string, wait: boolean) => void;
  /** merge requests waiting for the user, shown on the asking Maestro's blocks (not tool approvals) */
  merges: MergeRequest[];
  /** adds or updates one; a newer request of the same worker replaces the older */
  addMerge: (m: MergeRequest) => void;
  dropMerge: (id: number) => void;
  /** PR mode: the workers' pull requests (one per worker) */
  prs: PullRequest[];
  addPr: (p: PullRequest) => void;
  dropPr: (workerPath: string) => void;
  /** PR status polling paused per host (rate limit, login); a pausedUntil of 0 lifts it */
  prPoll: Record<string, PrPollPayload>;
  /** the PR card notice the user hid with ×, per worker (lowercased path): stays hidden while the card remounts */
  seenNotices: Record<string, string>;
  seeNotice: (workerPath: string, notice: string) => void;
  setPrPoll: (p: PrPollPayload) => void;
};

const fromInfo = (root: string, w: WorktreeInfo, prev?: Worktree): Worktree => ({
  root,
  path: w.path,
  branch: w.branch,
  name: w.name || w.branch,
  description: w.description ?? undefined,
  adapterId: w.adapterId ?? undefined,
  permissionMode: w.permissionMode ?? null,
  model: w.model ?? undefined,
  effort: w.effort ?? undefined,
  suggest: w.suggest ?? undefined,
  infoLevel: w.infoLevel || undefined,
  isMaestro: w.isMaestro,
  workers: w.workers,
  refs: w.refs,
  external: w.external,
  personas: w.personas,
  baseBranch: w.baseBranch,
  mergeMode: w.mergeMode ?? null,
  docs: w.docs,
  status: w.state.kind,
  unread: prev?.unread ?? false,
  runtime: w.runtime ?? null,
  runtimeNote: w.runtimeNote ?? null,
  switchPending: prev?.switchPending ?? null,
  folder: w.folder || w.path,
  here: !!w.here,
  closed: !!w.closed,
  peer: !!w.peer,
});

const same = (a: string, b: string | null) => !!b && a.toLowerCase() === b.toLowerCase();

// ---------- tabs within a group ----------

// The tab rules and what a group shows as tabs open, close and move are pure and live in tabModel.ts (tested by
// scripts/tabs-check.ts); here are the store's own parts and the workspace (`WS`) wrappers around them.
export { activeTab, groupView, isActiveTab, sameTab };
export type { TopEntry };

/**
 * Whether a group's bar draws a tab: a wt tab's agent is listed, and it is not a helper that reported and closed,
 * unless that tab is the one on screen (`isOn`): otherwise one opened `--here` helper would keep its worktree's inner
 * row for good. File and terminal tabs always.
 */
export const tabShows = (s: Pick<Store, "worktrees">, isOn?: (t: StageTab) => boolean): Shows => {
  const agent = (path: string) => s.worktrees.find((x) => same(x.path, path));
  const shows = (t: StageTab): boolean => {
    if (t.kind !== "wt") return true;
    const w = agent(t.path);
    return !!w && (!w.closed || !!isOn?.(t));
  };
  // (and what may go under a file or a terminal: never an agent that is off, the stage would start it)
  return withUnder(shows, (path) => agent(path)?.status === "TERMINATED");
};

/**
 * The top row a group's bar shows: its project's own tab (null), when it has a project, then one entry per worktree
 * folder and each loose tab (Ctrl+1…9 counts these). `isOn`: the tab on screen, which shows even when its helper closed.
 */
export const barEntries = (g: Group, s: Pick<Store, "repos" | "worktrees">, isOn?: (t: StageTab) => boolean): Array<TopEntry | null> => [
  ...(g.root && (g.root === SYSTEM_ROOT || s.repos.some((r) => r.root === g.root)) ? [null] : []),
  ...topEntries(g.tabs, knownFolders(s.worktrees, g.root), tabShows(s, isOn)),
];

// A worktree's last inner tab, per group of this window: what its top tab goes back to. Memory only (a restart, a
// pop-out window and a tab moved to another group start from the folder's first agent tab): the tab on screen
// already persists through `path` / `editor` / `term`.
const lastInner = new Map<string, string>();
export const rememberedInner = (groupId: string, folder: string) => lastInner.get(`${groupId}\n${folder}`);

/** Goes to a tab of the focused group (null: its project's own), keeping it as lasting or preview as it is. */
export function openTab(t: StageTab | null) {
  const s = useStore.getState();
  if (t?.kind === "term") return s.openTerminalTab(t, !t.preview);
  if (t?.kind === "file") return s.openEditor({ base: t.base, rel: t.rel, diff: t.diff, ...(t.against ? { against: t.against } : {}) }, !t.preview);
  if (t?.zone) return s.openArea(t.path, t.zone, t.zoneName ?? "", !t.preview);
  s.select(t?.path ?? null, !t?.preview);
}

/** The first screen of a new agent tab, by its role (settings `maestroLayout` / `agentLayout`). */
export const roleLayout = (isMaestro: boolean) => {
  const p = useSettings.getState();
  return isMaestro ? p.maestroLayout : p.agentLayout;
};

// ---------- the workspace (pure: re-run as is when the backend refuses a commit) ----------

const NO_FOLDERS: Folders = new Set();
const emptyGroup = (id: string, root: string | null = null): Group => ({ id, root, tabs: [], path: null, editor: null });
const putGroup = (ws: WS, g: Group): WS => ({ ...ws, groups: { ...ws.groups, [g.id]: g } });
const putWin = (ws: WS, label: string, w: Win): WS => ({ ...ws, windows: { ...ws.windows, [label]: w } });
/** the window whose layout holds group `id` */
const winOf = (ws: WS, id: string) => Object.keys(ws.windows).find((l) => leaves(ws.windows[l].layout).includes(id));
const focusIn = (ws: WS, id: string): WS => {
  const l = winOf(ws, id);
  return l ? putWin(ws, l, { ...ws.windows[l], focus: id }) : ws;
};
const mine = (ws: WS) => ws.windows[ME] as Win | undefined;
const focused = (ws: WS) => {
  const w = mine(ws);
  return w ? ws.groups[w.focus] : undefined;
};
const onFocused = (ws: WS, fn: (g: Group) => Group): WS => {
  const f = focused(ws);
  return f ? putGroup(ws, fn(f)) : ws;
};

// the tabs of the last project tab closed while it was main's only group (closeProject)
const LAST_CLOSED_KEY = "maestro.lastClosedProject";
const lastClosed = (): Record<string, Parked> => {
  try {
    const v = JSON.parse(localStorage.getItem(LAST_CLOSED_KEY) ?? "null") as (Parked & { root: string }) | null;
    return v?.root ? { [v.root]: { tabs: v.tabs ?? [], path: v.path ?? null, editor: v.editor ?? null, term: v.term ?? null } } : {};
  } catch {
    return {};
  }
};
/** `parked` without a project's remembered tabs, which are returned (and leave storage, if it was the last closed). */
/**
 * `parked` with a project's tabs `p` remembered. Tabs it remembers already (the same project left from another group)
 * stay: they are added to, not replaced, so no terminal in them is lost.
 */
function parkInto(parked: Record<string, Parked>, root: string, p: Parked): Record<string, Parked> {
  const had = parked[root];
  return { ...parked, [root]: had ? { ...p, tabs: had.tabs.reduce((acc, t) => withTab(acc, t, true), p.tabs) } : p };
}
function unpark(parked: Record<string, Parked>, root: string): [Record<string, Parked>, Parked] {
  const rest = { ...parked };
  const back = rest[root] ?? { tabs: [], path: null, editor: null, term: null };
  delete rest[root];
  try {
    if (JSON.parse(localStorage.getItem(LAST_CLOSED_KEY) ?? "null")?.root === root) localStorage.removeItem(LAST_CLOSED_KEY);
  } catch {}
  return [rest, back];
}

/**
 * The focus on a group of this window showing `root`: the focused one if it does, else another that does, else
 * the focused group switches to that project (its own tabs are parked until it comes back).
 */
function routeTo(ws: WS, root: string | null): WS {
  const w = mine(ws);
  const f = focused(ws);
  if (!w || !f || !root || f.root === root) return ws;
  const other = leaves(w.layout).find((id) => ws.groups[id].root === root);
  if (other) return putWin(ws, ME, { ...w, focus: other });
  const away = f.root ? parkInto(ws.parked, f.root, { tabs: f.tabs, path: f.path, editor: f.editor, term: f.term ?? null }) : ws.parked;
  const [parked, back] = unpark(away, root);
  return { ...putGroup(ws, { ...f, root, ...back, term: back.term ?? null }), parked };
}

/**
 * `ws` without the projects not in `roots` (a workspace saved before they were removed): their groups close and
 * their remembered tabs go; the system tab stays. Unchanged when nothing is gone.
 */
export function withoutProjects(ws: WS, roots: string[], spare: string): WS {
  const gone = (r: string | null) => !!r && r !== SYSTEM_ROOT && !roots.includes(r);
  const ids = Object.keys(ws.groups).filter((id) => gone(ws.groups[id].root));
  const parkedGone = Object.keys(ws.parked).filter(gone);
  if (!ids.length && !parkedGone.length) return ws;
  let next: WS = { ...ws, parked: { ...ws.parked } };
  for (const r of parkedGone) delete next.parked[r];
  for (const id of ids) if (next.groups[id]) next = removeGroup(next, id, spare);
  // main's last group can't close: it moves on to another project (or none)
  for (const id of Object.keys(next.groups).filter((id) => gone(next.groups[id].root))) next = putGroup(next, { ...next.groups[id], root: roots[0] ?? null });
  return next;
}

/**
 * `ws` without the agent tabs of the projects in `read` whose worktree isn't in `alive` any more (a workspace saved
 * before they were discarded). Unchanged when nothing is gone.
 */
export function withoutGoneAgents(ws: WS, read: string[], alive: string[]): WS {
  let changed = false;
  const clean = <T extends Parked>(g: T, root: string | null): T => {
    if (!root || !read.includes(root)) return g;
    const gone = (p: string) => !alive.some((a) => same(a, p));
    const tabs = g.tabs.filter((t) => (t.kind === "wt" ? !gone(t.path) : t.kind === "term" ? !gone(t.cwd) : true));
    const path = g.path && gone(g.path) ? null : g.path;
    if (tabs.length === g.tabs.length && path === g.path) return g;
    changed = true;
    const term = g.term && tabs.some((t) => t.kind === "term" && t.id === g.term) ? g.term : null;
    return { ...g, tabs, path, term };
  };
  const groups = Object.fromEntries(Object.entries(ws.groups).map(([id, g]) => [id, clean(g, g.root)]));
  const parked = Object.fromEntries(Object.entries(ws.parked).map(([r, p]) => [r, clean(p, r)]));
  return changed ? { ...ws, groups, parked } : ws;
}

/**
 * Group `id` taken out of its window's layout (kept in `groups`): the focus moves to its neighbour; a pop-out
 * window left with nothing goes, the main window gets a fresh empty group (`spare`).
 */
function detach(ws: WS, id: string, spare: string): WS {
  const label = winOf(ws, id);
  if (!label) return ws;
  const w = ws.windows[label];
  const order = leaves(w.layout);
  const layout = without(w.layout, id);
  if (!layout) {
    if (label === "main") return putWin(putGroup(ws, emptyGroup(spare)), label, { layout: { group: spare }, focus: spare });
    const windows = { ...ws.windows };
    delete windows[label];
    return { ...ws, windows };
  }
  const i = order.indexOf(id);
  return putWin(ws, label, { layout, focus: w.focus === id ? (order[i - 1] ?? order[i + 1]) : w.focus });
}
function removeGroup(ws: WS, id: string, spare: string): WS {
  const next = detach(ws, id, spare);
  const groups = { ...next.groups };
  delete groups[id];
  return { ...next, groups };
}
/** A group with no tabs left closes, unless it's the main window's last one (that one shows its project). */
const closesWhenEmpty = (ws: WS, id: string) => {
  const l = winOf(ws, id);
  return !!l && (l !== "main" || leaves(ws.windows[l].layout).length > 1);
};

/** Group `from` after `change` took tabs out of it (closed, moved elsewhere); emptied, it closes. */
function leaveWith(ws: WS, from: string, change: (g: Group) => Group, spare: string): WS {
  const g = ws.groups[from];
  if (!g) return ws;
  const left = change(g);
  return !left.tabs.length && closesWhenEmpty(ws, from) ? removeGroup(ws, from, spare) : putGroup(ws, left);
}
/**
 * Group `from` without `tab` (closed, or moved elsewhere), and without its worktree's hidden tabs when `tab` was the
 * last one of it the bar drew (`withoutTab`); emptied, it closes.
 */
const leaveTab = (ws: WS, from: string, tab: StageTab, spare: string, known: Folders = NO_FOLDERS, visible?: Shows): WS =>
  leaveWith(ws, from, (g) => withoutTab(g, tab, known, visible), spare);

/** `tab` dropped on `target`: joins it in the centre (same project), else a new group `id` beside it. */
/** `list` with `tab` (already in it or not) placed before position `index` of the list as it was. */
const placeAt = (list: StageTab[], tab: StageTab, index: number): StageTab[] => {
  const i = list.findIndex((t) => sameTab(t, tab));
  const rest = list.filter((t) => !sameTab(t, tab));
  const at = i >= 0 && i < index ? index - 1 : index;
  return [...rest.slice(0, at), { ...(i >= 0 ? list[i] : tab), preview: false }, ...rest.slice(at)];
};

function dropTabWS(ws: WS, tab: StageTab, root: string, from: string, target: string, zone: Side | "center", copy: boolean, id: string, spare: string, known: Folders, visible: Shows, index?: number): WS {
  const t = ws.groups[target];
  if (!t) return ws;
  // dragged along its own tab bar: just a new place in the row
  if (from === target && zone === "center") return index == null ? ws : putGroup(ws, { ...t, tabs: placeAt(t.tabs, tab, index) });
  let next: WS;
  if (zone === "center" && t.root === root) {
    const tabs = index == null ? withTab(t.tabs, tab, true) : placeAt(t.tabs, tab, index);
    next = focusIn(putGroup(ws, showing({ ...t, tabs }, tab, known, visible)), target);
  } else {
    // another project's group can't hold this tab: it splits off beside it instead
    const l = winOf(ws, target)!;
    next = putGroup(ws, showing({ ...emptyGroup(id, root), tabs: [{ ...tab, preview: false }] }, tab, known, visible));
    next = putWin(next, l, { layout: insertAt(next.windows[l].layout, target, id, zone === "center" ? "right" : zone), focus: id });
  }
  return copy ? next : leaveTab(next, from, tab, spare, known, visible);
}

/**
 * A worktree's tabs (every tab of `folder` in group `from`, the ones its bar hides too) dropped on `target`, like
 * `dropTabWS` for all of them together: along their own bar they move as a block, in the centre of a group of the same
 * project they join it, else a new group `id` splits off beside it. What `from` showed of them shows there.
 */
function dropFolderWS(ws: WS, folder: string, root: string, from: string, target: string, zone: Side | "center", copy: boolean, id: string, spare: string, known: Folders, visible: Shows, remembered: string | undefined, index?: number): WS {
  const src = ws.groups[from];
  const t = ws.groups[target];
  if (!src || !t) return ws;
  const block = folderTabs(src.tabs, folder, known);
  if (!block.length) return ws;
  if (from === target && zone === "center") return index == null ? ws : putGroup(ws, { ...t, tabs: placeBlockAt(t.tabs, block, index) });
  const shown = blockShown(src, block, visible, remembered);
  let next: WS;
  if (zone === "center" && t.root === root) next = focusIn(putGroup(ws, withBlock(t, block, shown, known, index, visible)), target);
  else {
    const l = winOf(ws, target)!;
    next = putGroup(ws, withBlock(emptyGroup(id, root), block, shown, known, undefined, visible));
    next = putWin(next, l, { layout: insertAt(next.windows[l].layout, target, id, zone === "center" ? "right" : zone), focus: id });
  }
  return copy ? next : leaveWith(next, from, (g) => withoutTabs(g, block, known, visible), spare);
}
/**
 * A worktree's terminals (its 터미널 tab, TermsTab.tsx) dropped on `target`, together: in their own group's centre
 * they move along the bar; elsewhere like a worktree's tabs (`dropFolderWS`), showing where they land the terminal
 * that was on screen, else their dashboard. A dashboard of theirs left behind with nothing in it goes.
 */
function dropTermsWS(ws: WS, folder: string, root: string, from: string, target: string, zone: Side | "center", id: string, spare: string, known: Folders, visible: Shows, index?: number): WS {
  const src = ws.groups[from];
  const t = ws.groups[target];
  if (!src || !t) return ws;
  const block: StageTab[] = termsOf(src.tabs, folder, known);
  if (!block.length) return ws;
  if (from === target && zone === "center") return index == null ? ws : putGroup(ws, { ...t, tabs: placeBlockAt(t.tabs, block, index) });
  const shown = termsShown(src, block, folder);
  let next: WS;
  if (zone === "center" && t.root === root) next = focusIn(putGroup(ws, withBlock(t, block, shown, known, index, visible)), target);
  else {
    const l = winOf(ws, target)!;
    next = putGroup(ws, withBlock(emptyGroup(id, root), block, shown, known, undefined, visible));
    next = putWin(next, l, { layout: insertAt(next.windows[l].layout, target, id, zone === "center" ? "right" : zone), focus: id });
  }
  return leaveWith(next, from, (g) => withoutTerms(g, block, folder, known, visible), spare);
}
/** What moved terminals show where they land: the one on screen if it is theirs, else their dashboard. */
function termsShown(src: Group, block: StageTab[], folder: string): StageTab {
  const on = activeTab(groupView(src));
  return (on && block.find((b) => sameTab(b, on))) ?? { kind: "term", id: dashOf(folder), cwd: folder, name: "" };
}
/** `g` without a worktree's terminals, and without their dashboard (it would show none). */
function withoutTerms<G extends Group>(g: G, block: StageTab[], folder: string, known: Folders, visible: Shows): G {
  const n = withoutTabs(g, block, known, visible);
  return dashFolder(n.term) === folder ? { ...n, term: null } : n;
}

/** The tab a moved worktree shows where it lands: the one on screen if it is the worktree's, else its `innerToShow`. */
function blockShown(src: Group, block: StageTab[], visible: (t: StageTab) => boolean, remembered?: string): StageTab | null {
  const on = activeTab(groupView(src));
  return (on && block.find((b) => sameTab(b, on))) ?? innerToShow(block.filter(visible), remembered);
}

/** Group `id` dropped on `target`: merged into it in the centre (same project), else moved beside it. */
function moveGroupWS(ws: WS, id: string, target: string, zone: Side | "center", spare: string): WS {
  const g = ws.groups[id];
  const t = ws.groups[target];
  if (!g || !t || id === target) return ws;
  if (zone === "center" && g.root === t.root) {
    const merged = { ...t, tabs: g.tabs.reduce((acc, x) => withTab(acc, x, !x.preview), t.tabs), path: g.path ?? t.path, editor: g.editor, term: g.term ?? null };
    return focusIn(removeGroup(putGroup(ws, merged), id, spare), target);
  }
  const next = detach(ws, id, spare);
  const l = winOf(next, target);
  if (!l) return ws;
  return putWin(next, l, { layout: insertAt(next.windows[l].layout, target, id, zone === "center" ? "right" : zone), focus: id });
}

// ---------- syncing with the backend ----------

/**
 * This window's view: the backend's last confirmed workspace with its own pending changes on top. Changes are
 * committed one at a time against the confirmed version; refused (another window committed first), the same
 * change is redone on the newer state. Changes are pure functions with their ids made up front, so redoing one
 * gives the same result.
 */
let confirmed: WS = { windows: {}, groups: {}, parked: {} };
let confirmedV = -1;
const queue: Array<(ws: WS) => WS> = [];
let inflight = false;
let latest: { state: WS; version: number } | null = null;

const view = (ws: WS) => {
  const w = ws.windows[ME];
  const f = w ? ws.groups[w.focus] : undefined;
  return { ws, layout: w?.layout ?? null, focus: w?.focus ?? null, groups: ws.groups, activeRoot: f?.root ?? null, selectedPath: f?.path ?? null, editor: f?.editor ?? null, term: f?.term ?? null };
};
const render = () => {
  const ws = queue.reduce((w, f) => f(w), confirmed);
  useStore.setState(view(ws));
  stopGoneTerms(ws);
};

/**
 * The terminals (their ids) a workspace still has, in a group or a project's remembered tabs. One that is gone (its
 * tab closed, its window closed with ×, its agent discarded) has its shell stopped, by the main window only.
 */
export const termIds = (ws: WS) =>
  new Set([...Object.values(ws.groups), ...Object.values(ws.parked)].flatMap((g) => g.tabs.flatMap((t) => (t.kind === "term" ? [t.id] : []))));
let liveTerms = new Set<string>();
function stopGoneTerms(ws: WS) {
  if (IS_WINDOW) return;
  const now = termIds(ws);
  // a terminal lives while it is in the list (termList.ts): a tab is a view of it, and one opened as a tab (an older
  // workspace's, a '준비' tab, one opened in a tab) joins the list
  const list = useTermList.getState();
  const listed = new Set(list.terms.map((t) => t.id));
  for (const g of [...Object.values(ws.groups), ...Object.values(ws.parked)]) for (const t of g.tabs) if (t.kind === "term" && !listed.has(t.id)) list.add(t);
  for (const t of useTermList.getState().terms) now.add(t.id);
  for (const id of liveTerms) if (!now.has(id)) void ipc.termStop(id).catch(() => {});
  liveTerms = now;
}

async function flush() {
  if (inflight) return;
  inflight = true;
  try {
    while (queue.length) {
      const next = queue[0](confirmed);
      if (next === confirmed) {
        queue.shift();
        continue;
      }
      const r = await ipc.wsCommit(next, confirmedV);
      if (r.ok) {
        confirmed = next;
        confirmedV = r.version;
        queue.shift();
      } else {
        confirmed = r.state!;
        confirmedV = r.version;
      }
      // a broadcast that came in meanwhile and is newer still (another window's) wins
      if (latest && latest.version > confirmedV) ({ state: confirmed, version: confirmedV } = latest);
      latest = null;
      render();
    }
  } catch (e) {
    queue.length = 0;
    render();
    useStore.getState().setError(e);
  } finally {
    inflight = false;
  }
}
const apply = (fn: (ws: WS) => WS) => {
  queue.push(fn);
  render();
  void flush();
};

// where you were (project, agent), so a reload (Ctrl+R, HMR) comes back to it; storage may be unavailable
const LOCATION_KEY = "maestro.location";
const savedLocation = (): { root?: string; path?: string | null } => {
  try {
    return JSON.parse(localStorage.getItem(LOCATION_KEY) ?? "{}");
  } catch {
    return {};
  }
};

const navKey = (n: Nav) => `${n.root}|${n.path}|${n.editor ? fileKey(n.editor.base, n.editor.rel) : ""}`;
/** A history entry can be gone back to while its project, worktree and file's worktree still exist (a closed tab reopens). */
const navValid = (n: Nav, s: Pick<Store, "repos" | "worktrees">) => {
  const known = (p: string) => same(p, n.root) || s.worktrees.some((w) => same(w.path, p));
  return s.repos.some((r) => r.root === n.root) && (!n.path || known(n.path)) && (!n.editor || known(n.editor.base));
};
/** The nearest entry back (-1) or forward (1) that can still be gone to, or -1. */
export const navTarget = (s: Pick<Store, "repos" | "worktrees" | "nav">, dir: -1 | 1) => {
  for (let j = s.nav.i + dir; j >= 0 && j < s.nav.list.length; j += dir) if (navValid(s.nav.list[j], s)) return j;
  return -1;
};

/** The project a worktree or file folder belongs to (a project's own folder is its Maestro's). */
const rootOf = (s: Store, path: string) =>
  s.worktrees.find((w) => same(w.path, path))?.root ?? s.repos.find((r) => same(r.root, path))?.root ?? s.activeRoot;

export const useStore = create<Store>((set, get) => ({
  ready: false,
  scanned: [],
  listed: false,
  repos: [],
  repoGroups: [],
  worktrees: [],
  setError: (e) => (e ? get().pushToast(String(e)) : set({ toasts: [] })),
  toasts: [],
  pushToast: (text) => set((s) => ({ toasts: withToast(s.toasts, text, ++toastSeq, Date.now()) })),
  dropToast: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),
  settings: null,
  openSettings: (target = {}) => set({ settings: target }),
  closeSettings: () => set({ settings: null }),
  newAgent: null,
  openNewAgent: (target) => set({ newAgent: target }),
  closeNewAgent: () => set({ newAgent: null }),
  barAgent: {},
  setBarAgent: (folder, path) => set((s) => ({ barAgent: { ...s.barAgent, [folder.toLowerCase().replace(/\\/g, "/")]: path } })),
  addAgent: null,
  openAddAgent: (target) => set({ addAgent: target }),
  closeAddAgent: () => set({ addAgent: null }),
  agentSettings: null,
  openAgentSettings: (target) => set({ agentSettings: target }),
  closeAgentSettings: () => set({ agentSettings: null }),
  quickOpen: false,
  setQuickOpen: (open) => set({ quickOpen: open }),
  findOpen: false,
  setFindOpen: (open) => set({ findOpen: open }),
  reveal: null,
  openAt: (base, rel, line, col, end, pin = false) => {
    get().openEditor({ base, rel, diff: false }, pin);
    set((s) => ({ reveal: { key: fileKey(base, rel), line, col, end, n: (s.reveal?.n ?? 0) + 1 } }));
  },
  attentionOpen: false,
  setAttentionOpen: (open) => set({ attentionOpen: open }),
  composerSeed: {},
  seedComposer: (path, text) => set((s) => ({ composerSeed: { ...s.composerSeed, [pathKey(path)]: text } })),
  peekSeed: (path) => get().composerSeed[pathKey(path)],
  dropSeed: (path) =>
    set((s) => {
      if (!(pathKey(path) in s.composerSeed)) return s;
      const next = { ...s.composerSeed };
      delete next[pathKey(path)];
      return { composerSeed: next };
    }),

  viewOverride: {},
  setViewOverride: (path, view) => {
    set((s) => ({ viewOverride: withOverride(s.viewOverride, path, view, useSettings.getState().agentView) }));
    void emit("view://override", { from: ME, path, view }).catch(() => {});
  },

  connect: async () => {
    void listen<{ state: WS; version: number }>("workspace://state", (e) => {
      if (e.payload.version <= confirmedV) return;
      if (inflight) latest = e.payload; // applied once the commit in flight is settled
      else {
        confirmed = e.payload.state;
        confirmedV = e.payload.version;
        render();
      }
    });
    const snap = await ipc.wsGet();
    if (snap.version > confirmedV) {
      confirmed = snap.state;
      confirmedV = snap.version;
      render();
    }
    if (!IS_WINDOW) {
      const id = newGroupId();
      apply((ws) => (ws.windows.main ? ws : { ...putWin(putGroup(ws, emptyGroup(id)), "main", { layout: { group: id }, focus: id }), parked: { ...lastClosed(), ...ws.parked } }));
    }
  },

  loadRepos: async () => {
    // unreadable repos.json → show the (empty) app with the error rather than loading forever
    const repos = await ipc.listRepos().catch((e) => (set({ ready: true }), Promise.reject(e)));
    // an unreadable groups.json leaves the projects ungrouped (and says so) rather than hiding them
    const repoGroups = await ipc.listGroups().catch((e) => (get().setError(e), [] as RepoGroup[]));
    set({ ready: true, repos, repoGroups });
    // a workspace brought back from the last run (workspace.json) loses the projects removed since
    if (!IS_WINDOW) apply((ws) => withoutProjects(ws, repos.map((r) => r.root), newGroupId()));
    // the main window starting with no project (a fresh start) goes back to where you were
    if (!IS_WINDOW && !get().activeRoot) {
      const last = savedLocation();
      const back = repos.some((r) => r.root === last.root);
      const root = back ? last.root! : (repos[0]?.root ?? null);
      // the agent is shown once its worktree has loaded (the group looks it up among them)
      const path = back ? (last.path ?? null) : null;
      // through routeTo, so a project closed last time (its tabs remembered) comes back with them
      if (root)
        apply((ws) => {
          if (focused(ws)?.root) return ws;
          const r = routeTo(ws, root);
          return path && !focused(r)?.path ? onFocused(r, (g) => ({ ...g, path, tabs: withTab(g.tabs, { kind: "wt", path }, true) })) : r;
        });
    }
    // one unreadable repo (moved, not a git repo anymore) must not keep the others from loading
    const failed = (await Promise.allSettled(repos.map((r) => get().refreshWorktrees(r.root))))
      .map((res, i) => (res.status === "rejected" ? `${repos[i].name}: ${res.reason}` : ""))
      .filter(Boolean);
    if (failed.length) get().setError(`에이전트를 읽지 못한 프로젝트가 있어요\n${failed.join("\n")}`);
    // and the tabs of agents gone since (only of the projects read just now: one that failed keeps its tabs)
    if (!IS_WINDOW) {
      const read = repos.filter((r) => !failed.some((f) => f.startsWith(`${r.name}: `))).map((r) => r.root);
      const alive = [...get().worktrees.map((w) => w.path), ...repos.map((r) => r.root)];
      apply((ws) => withoutGoneAgents(ws, read, alive));
    }
  },
  addRepo: async (path) => {
    const repo = await ipc.addRepo(path);
    set((s) => ({ repos: s.repos.some((r) => r.root === repo.root) ? s.repos : [...s.repos, repo] }));
    get().setActive(repo.root);
    await get().refreshWorktrees(repo.root);
  },
  removeRepo: async (root) => {
    await ipc.removeRepo(root);
    // its terminals end (in the project folder or one of its worktrees')
    const folders = [root, ...get().worktrees.filter((w) => w.root === root).map((w) => w.folder)];
    for (const t of useTermList.getState().terms) if (folders.some((f) => underFolder(t.cwd, f))) get().endTerm(t.id);
    const repos = get().repos.filter((r) => r.root !== root);
    set((s) => ({ repos, worktrees: s.worktrees.filter((w) => w.root !== root) }));
    const spare = newGroupId();
    // its groups close everywhere; main's last one moves on to another project (or none)
    apply((ws) => {
      let next: WS = { ...ws, parked: { ...ws.parked } };
      delete next.parked[root];
      for (const id of Object.keys(next.groups).filter((id) => next.groups[id].root === root)) next = removeGroup(next, id, spare);
      for (const id of Object.keys(next.groups).filter((id) => next.groups[id].root === root)) next = putGroup(next, { ...next.groups[id], root: repos[0]?.root ?? null });
      return next;
    });
  },
  addRepoGroup: async (path, picks) => {
    const { group, repos: members } = await ipc.addGroup(path, picks);
    const known = new Set(get().repos.map((r) => pathKey(r.root)));
    const fresh = members.filter((r) => !known.has(pathKey(r.root)));
    const byKey = new Map(members.map((r) => [pathKey(r.root), r]));
    set((s) => ({
      repoGroups: s.repoGroups.some((g) => pathKey(g.root) === pathKey(group.root)) ? s.repoGroups : [...s.repoGroups, group],
      // the ones listed already take their group; the new ones go at the end
      repos: [...s.repos.map((r) => byKey.get(pathKey(r.root)) ?? r), ...fresh],
    }));
    await Promise.allSettled(fresh.map((r) => get().refreshWorktrees(r.root)));
    return fresh.length;
  },
  ungroup: async (root) => {
    await ipc.removeGroup(root);
    // read both again: with groups inside groups, a project may now sit in the one around it
    const [repos, repoGroups] = await Promise.all([ipc.listRepos(), ipc.listGroups()]);
    set({ repos, repoGroups });
  },
  refreshWorktrees: async (root) => {
    try {
      const list = await ipc.listWorktrees(root);
      set((s) => {
        const prev = new Map(s.worktrees.map((w) => [w.path, w]));
        return { worktrees: [...s.worktrees.filter((w) => w.root !== root), ...list.map((w) => fromInfo(root, w, prev.get(w.path)))] };
      });
    } finally {
      if (!get().scanned.includes(root)) set((s) => ({ scanned: [...s.scanned, root] }));
    }
  },
  upsert: (root, info) =>
    set((s) => {
      const prev = s.worktrees.find((w) => w.path === info.path);
      const next = fromInfo(root, info, prev);
      return { worktrees: prev ? s.worktrees.map((w) => (w.path === info.path ? next : w)) : [...s.worktrees, next] };
    }),
  onAgentState: (path, status) =>
    set((s) => {
      const onScreen = Object.values(s.groups).some((g) => g.path && same(g.path, path));
      // an agent gone off has no terminal waiting any more, nor a trust question (the backend says so too)
      const off = status === "TERMINATED";
      const tuiWaits = off ? s.tuiWaits.filter((w) => !samePath(w.worktreePath, path)) : s.tuiWaits;
      const trustWaits = off && s.trustWaits.some((p) => samePath(p, path)) ? s.trustWaits.filter((p) => !samePath(p, path)) : s.trustWaits;
      return { tuiWaits, trustWaits, worktrees: s.worktrees.map((w) => (!same(w.path, path) ? w : { ...w, status, unread: w.unread || (status !== "RUNNING" && !onScreen) })) };
    }),
  setRuntime: (path, runtime, note) =>
    set((s) => ({ worktrees: s.worktrees.map((w) => (same(w.path, path) ? { ...w, runtime, runtimeNote: note, switchPending: null } : w)) })),
  setSwitchPending: (path, view) =>
    set((s) => ({ worktrees: s.worktrees.map((w) => (same(w.path, path) ? { ...w, switchPending: view } : w)) })),
  remove: (path) => {
    // a folder's first agent takes the folder's other agents with it (the backend drops them too: main.rs
    // `goes_with`); any other agent goes alone
    const whole = isPrimaryKey(path);
    const goneAgent = (p: string) => same(p, path) || (whole && folderKey(p) === folderKey(path));
    set((s) => ({ worktrees: s.worktrees.filter((w) => !goneAgent(w.path)) }));
    // its terminals leave the list too (the backend stopped their shells; their tabs go below), unless the folder stays
    if (!get().repos.some((r) => same(r.root, path))) for (const t of useTermList.getState().terms) if (underFolder(t.cwd, path)) useTermList.getState().remove(t.id);
    // the discarded worktree's tab and its files' tabs go with it, in every group of every window and every parked project
    apply((ws) => {
      // terminals in the folder or under it (the backend stops those, main.rs `stop_terms_under`), unless the folder
      // stays: the Lead's is the project folder, whose terminals are the project's
      const keepsFolder = get().repos.some((r) => same(r.root, path));
      const under = (p: string) => same(p, path) || p.replace(/\\/g, "/").toLowerCase().startsWith(`${path.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase()}/`);
      const gone = (t: StageTab) => (t.kind === "term" ? !keepsFolder && under(t.cwd) : t.kind === "wt" ? goneAgent(t.path) : same(t.base, path));
      const clean = <T extends Parked>(g: T): T => {
        const tabs = g.tabs.filter((t) => !gone(t));
        const off = !!g.path && goneAgent(g.path);
        return {
          ...g,
          tabs,
          path: off ? null : g.path,
          // the area it showed was that agent's canvas's (a group has one, a parked project's tabs don't)
          ...(off && "zone" in g ? { zone: null } : {}),
          editor: g.editor && same(g.editor.base, path) ? null : g.editor,
          // (a terminals dashboard stays: it is no tab)
          term: g.term && (dashFolder(g.term) !== null || tabs.some((t) => t.kind === "term" && t.id === g.term)) ? g.term : null,
        };
      };
      return {
        ...ws,
        groups: Object.fromEntries(Object.entries(ws.groups).map(([id, g]) => [id, clean(g)])),
        parked: Object.fromEntries(Object.entries(ws.parked).map(([r, p]) => [r, clean(p)])),
      };
    });
  },
  markUnread: (path, unread) =>
    set((s) => ({ worktrees: s.worktrees.map((w) => (same(w.path, path) && w.unread !== unread ? { ...w, unread } : w)) })),
  cli: null,
  loadCli: async (recheck = false) => {
    const cli = await ipc.cliStatus(recheck);
    set({ cli });
    return cli;
  },

  ws: confirmed,
  layout: null,
  focus: null,
  groups: {},
  activeRoot: null,
  selectedPath: null,
  editor: null,
  term: null,
  // the open file belongs to the worktree on screen, so going elsewhere takes it off the stage (its tab stays).
  // A project coming back from its remembered tabs opens as it was left instead.
  openProjectSpace: (root) => {
    get().setActive(root);
    apply((ws) => {
      const id = mine(ws)?.focus;
      const g = id ? ws.groups[id] : undefined;
      return g && g.root === root ? putGroup(ws, { ...g, path: null, editor: null, term: null, zone: null, space: null }) : ws;
    });
  },
  setSpace: (groupId, folder) =>
    apply((ws) => {
      const g = ws.groups[groupId];
      return g && (g.space ?? null) !== folder ? putGroup(ws, { ...g, space: folder }) : ws;
    }),
  setActive: (root) => {
    apply((ws) => {
      const f = focused(ws);
      const r = routeTo(ws, root);
      const g = focused(r);
      const restored = !!f && !!g && g.id === f.id && f.root !== root;
      return restored ? r : onFocused(r, (x) => ({ ...x, path: null, editor: null, term: null }));
    });
  },
  openProject: (root) => {
    const id = newGroupId();
    apply((ws) => {
      const w = mine(ws);
      if (!w) return ws;
      const shown = leaves(w.layout).find((g) => ws.groups[g].root === root);
      if (shown) return putWin(ws, ME, { ...w, focus: shown });
      const [parked, back] = unpark(ws.parked, root);
      return { ...putWin(putGroup(ws, { id, root, ...back }), ME, { layout: insertAt(w.layout, w.focus, id, "right"), focus: id }), parked };
    });
  },
  openProjectAt: (root, target, zone) => {
    const id = newGroupId();
    apply((ws) => {
      const t = ws.groups[target];
      const l = winOf(ws, target);
      if (!t || !l) return ws;
      if (zone === "center" && t.root === root) return focusIn(ws, target);
      const [parked, back] = unpark(ws.parked, root);
      // an empty group (no project yet) takes it
      if (zone === "center" && !t.root) return { ...focusIn(putGroup(ws, { ...t, root, ...back, term: back.term ?? null }), target), parked };
      return { ...putWin(putGroup(ws, { id, root, ...back }), l, { layout: insertAt(ws.windows[l].layout, target, id, zone === "center" ? "right" : zone), focus: id }), parked };
    });
  },
  select: (path, pin = false) => {
    set((s) => ({ worktrees: s.worktrees.map((w) => (w.path === path ? { ...w, unread: false } : w)) }));
    const root = path ? rootOf(get(), path) : get().activeRoot;
    // an agent's tab is its chat (its worktree's canvas is the worktree's own tab: `openFolder`). A new one goes right
    // after its worktree's tabs, so a worktree's canvas and its agents' chats sit side by side
    const known = knownFolders(get().worktrees, root);
    const placed = (tabs: StageTab[]): StageTab[] => {
      if (!path) return tabs;
      const tab: StageTab = { kind: "wt", path, layout: "full" };
      const fresh = !tabs.some((t) => sameTab(t, tab));
      const next = withTab(tabs, tab, pin);
      if (!fresh) return next;
      const i = next.findIndex((t) => sameTab(t, tab));
      const rest = next.filter((_, j) => j !== i);
      const at = folderTabs(rest, folderOfTab(tab, known) ?? "", known).length ? folderEnd(rest, folderOfTab(tab, known)!, known) : rest.length;
      return [...rest.slice(0, at), next[i], ...rest.slice(at)];
    };
    apply((ws) => onFocused(routeTo(ws, root), (g) => ({ ...g, path, editor: null, term: null, zone: null, tabs: placed(g.tabs) })));
  },
  openArea: (path, zone, zoneName, pin = true) => {
    const root = rootOf(get(), path);
    apply((ws) => onFocused(routeTo(ws, root), (g) => ({ ...g, path, editor: null, term: null, zone, tabs: withTab(g.tabs, { kind: "wt", path, zone, zoneName, layout: "canvas" }, pin) })));
  },
  addTerminal: (cwd, from) => {
    // the shell's name (or the 예약 실행's), numbered when the same worktree already has a terminal of that name (pwsh 2, pwsh 3 …)
    const taken = new Set(termsIn(useTermList.getState().terms, cwd).map((t) => t.name));
    const base = from?.name?.trim() || shellName;
    let name = base;
    for (let n = 2; taken.has(name); n++) name = `${base} ${n}`;
    const tab: TermTab = { kind: "term", id: newGroupId(), cwd, name, ...(from?.command ? { command: from.command } : {}), ...(from?.run ? { run: from.run } : {}) };
    useTermList.getState().add(tab);
    return tab;
  },
  openTerminal: (cwd, place) => {
    const s = get();
    if (!rootOf(s, cwd)) return;
    // where: as asked, else where terminals open (settings `termPlace`); a pop-out window has no 유틸 panel
    const side = !IS_WINDOW && (place ?? useSettings.getState().termPlace) === "side";
    const tab = s.addTerminal(cwd);
    if (!side) return s.openTerminalTab(tab, true);
    // in the 유틸 panel: its card, among the worktree's
    useTermList.getState().show(cwd, null);
    showUtil();
  },
  renameTerm: (id, name) => {
    const to = name.trim();
    if (!to) return;
    useTermList.getState().rename(id, to);
    apply((ws) => {
      const fix = <T extends Parked>(g: T): T => (g.tabs.some((t) => t.kind === "term" && t.id === id) ? { ...g, tabs: g.tabs.map((t) => (t.kind === "term" && t.id === id ? { ...t, name: to } : t)) } : g);
      return {
        ...ws,
        groups: Object.fromEntries(Object.entries(ws.groups).map(([k, g]) => [k, fix(g)])),
        parked: Object.fromEntries(Object.entries(ws.parked).map(([r, p]) => [r, fix(p)])),
      };
    });
  },
  renameFiles: (base, from, to) => {
    const moved = (r: string) => (r === from ? to : r.startsWith(`${from}/`) ? to + r.slice(from.length) : null);
    apply((ws) => {
      const fix = <T extends Parked>(g: T): T => ({
        ...g,
        tabs: g.tabs.map((t) => (t.kind === "file" && same(t.base, base) && moved(t.rel) !== null ? { ...t, rel: moved(t.rel)! } : t)),
        editor: g.editor && same(g.editor.base, base) && moved(g.editor.rel) !== null ? { ...g.editor, rel: moved(g.editor.rel)! } : g.editor,
      });
      return {
        ...ws,
        groups: Object.fromEntries(Object.entries(ws.groups).map(([id, g]) => [id, fix(g)])),
        parked: Object.fromEntries(Object.entries(ws.parked).map(([r, p]) => [r, fix(p)])),
      };
    });
  },
  forgetFiles: (base, rel) => {
    const gone = (b: string, r: string) => same(b, base) && (r === rel || r.startsWith(`${rel}/`));
    const ws = get().ws;
    const tabKeys = [...Object.values(ws.groups), ...Object.values(ws.parked)].flatMap((g) => g.tabs.flatMap((t) => (t.kind === "file" && gone(t.base, t.rel) ? [fileKey(t.base, t.rel)] : [])));
    const keys = [...new Set([...tabKeys, ...get().dirtyFiles.filter((k) => gone(k.slice(0, k.indexOf("|")), k.slice(k.indexOf("|") + 1)))])];
    keys.forEach((k) => void ipc.wsDraftSet(k, null));
    set((s) => ({ dirtyFiles: s.dirtyFiles.filter((k) => !keys.includes(k)) }));
    apply((ws) => {
      const clean = <T extends Parked>(g: T): T => {
        if (!g.tabs.some((t) => t.kind === "file" && gone(t.base, t.rel)) && !(g.editor && gone(g.editor.base, g.editor.rel))) return g;
        const tabs = g.tabs.filter((t) => !(t.kind === "file" && gone(t.base, t.rel)));
        return { ...g, tabs, editor: g.editor && gone(g.editor.base, g.editor.rel) ? null : g.editor };
      };
      return {
        ...ws,
        groups: Object.fromEntries(Object.entries(ws.groups).map(([id, g]) => [id, clean(g)])),
        parked: Object.fromEntries(Object.entries(ws.parked).map(([r, p]) => [r, clean(p)])),
      };
    });
  },
  openTerminalTab: (tab, pin = true) => {
    const root = rootOf(get(), tab.cwd);
    const known = knownFolders(get().worktrees, root);
    const visible = tabShows(get());
    apply((ws) => onFocused(routeTo(ws, root), (g) => showing({ ...g, tabs: withTab(g.tabs, tab, pin) }, tab, known, visible)));
  },
  openTermGroup: (folder) => {
    if (IS_WINDOW || useSettings.getState().termPlace === "center") return get().openTermDash(folder);
    useTermList.getState().show(folder, null);
    showUtil();
  },
  popOutSideTerm: (id) => {
    const list = useTermList.getState();
    const tab = list.terms.find((t) => t.id === id);
    if (!tab) return;
    get().openTerminalTab(tab, true);
    if (list.on === id) list.show(list.folder, null);
  },
  showTermSide: (tab) => {
    useTermList.getState().show(tab.cwd, tab.id);
    showUtil();
  },
  endTerm: (id) => {
    for (const [gid, g] of Object.entries(get().ws.groups)) {
      const tab = g.tabs.find((t) => t.kind === "term" && t.id === id);
      if (tab) get().closeTab(tab, gid);
    }
    apply((ws) => {
      if (!Object.values(ws.parked).some((p) => p.tabs.some((t) => t.kind === "term" && t.id === id))) return ws;
      const parked = Object.fromEntries(Object.entries(ws.parked).map(([r, p]) => [r, { ...p, tabs: p.tabs.filter((t) => !(t.kind === "term" && t.id === id)), term: p.term === id ? null : p.term }]));
      return { ...ws, parked };
    });
    useTermList.getState().remove(id);
    useTermState.getState().setEnded(id, null);
    void ipc.termStop(id).catch(() => {});
  },
  openTermDash: (folder) => {
    const root = rootOf(get(), folder);
    const known = knownFolders(get().worktrees, root);
    const visible = tabShows(get());
    const dash: TermTab = { kind: "term", id: dashOf(folder), cwd: folder, name: "" };
    apply((ws) => onFocused(routeTo(ws, root), (g) => showing(g, dash, known, visible)));
  },
  addSetupTab: (root, tab) => {
    if (IS_WINDOW) return;
    apply((ws) => {
      const g = Object.values(ws.groups).find((g) => g.root === root);
      if (g) return putGroup(ws, { ...g, tabs: withTab(g.tabs, tab, true) });
      const p = ws.parked[root] ?? { tabs: [], path: null, editor: null, term: null };
      return { ...ws, parked: { ...ws.parked, [root]: { ...p, tabs: withTab(p.tabs, tab, true) } } };
    });
  },
  openEditor: (editor, pin = false) => {
    const root = editor ? rootOf(get(), editor.base) : null;
    const known = knownFolders(get().worktrees, root);
    const visible = tabShows(get());
    const tab: StageTab | null = editor ? { kind: "file", ...editor } : null;
    // (a file of another worktree than the agent on screen: that worktree's agent goes under it unless it is off, `showing`)
    apply((ws) => onFocused(tab ? routeTo(ws, root) : ws, (g) => (tab ? showing({ ...g, tabs: withTab(g.tabs, tab, pin) }, tab, known, visible) : { ...g, editor: null })));
  },
  setSplitSizes: (key, sizes) => apply((ws) => (mine(ws) ? putWin(ws, ME, { ...mine(ws)!, layout: withSizes(mine(ws)!.layout, key, sizes) }) : ws)),
  setTabLayout: (groupId, path, layout) =>
    apply((ws) => {
      const g = ws.groups[groupId];
      return g ? putGroup(ws, { ...g, tabs: g.tabs.map((t) => (t.kind === "wt" && !t.zone && same(t.path, path) ? { ...t, layout } : t)) }) : ws;
    }),
  focusGroup: (id) => {
    if (get().focus !== id) apply((ws) => (mine(ws) && winOf(ws, id) === ME ? putWin(ws, ME, { ...mine(ws)!, focus: id }) : ws));
  },
  pinTab: (tab, groupId) => {
    const id = groupId ?? get().focus;
    if (!id) return;
    apply((ws) => {
      const g = ws.groups[id];
      if (!g || !g.tabs.some((t) => t.preview && sameTab(t, tab))) return ws;
      return putGroup(ws, { ...g, tabs: g.tabs.map((t) => (sameTab(t, tab) ? { ...t, preview: false } : t)) });
    });
  },
  closeTab: (tab, groupId) => {
    const id = groupId ?? get().focus;
    if (!id) return;
    if (tab.kind === "file") {
      const k = fileKey(tab.base, tab.rel);
      void ipc.wsDraftSet(k, null);
      set((s) => ({ dirtyFiles: s.dirtyFiles.filter((x) => x !== k) }));
    }
    const spare = newGroupId();
    // a close never lands on a tab the bar hides, and a file or terminal it lands on gets its own worktree's agent under it
    const known = knownFolders(get().worktrees, get().groups[id]?.root ?? null);
    const visible = tabShows(get());
    apply((ws) => (ws.groups[id]?.tabs.some((t) => sameTab(t, tab)) ? leaveTab(ws, id, tab, spare, known, visible) : ws));
  },
  closeOthers: (groupId, keep, within) => {
    const g = get().groups[groupId];
    if (!g) return;
    const known = knownFolders(get().worktrees, g.root);
    const visible = tabShows(get());
    // what closes: every other tab, or with `within` only that worktree's other tabs
    const goes = (t: StageTab) => !(keep && sameTab(t, keep)) && (within == null || folderOfTab(t, known) === within);
    const keys = g.tabs.flatMap((t) => (t.kind === "file" && goes(t) ? [fileKey(t.base, t.rel)] : []));
    keys.forEach((k) => void ipc.wsDraftSet(k, null));
    set((s) => ({ dirtyFiles: s.dirtyFiles.filter((k) => !keys.includes(k)) }));
    apply((ws) => {
      const now = ws.groups[groupId];
      if (!now) return ws;
      const left = now.tabs.filter((t) => !goes(t));
      const kept = keep ? left.find((t) => sameTab(t, keep)) : undefined;
      if (!kept) return within == null ? putGroup(ws, { ...now, tabs: [], path: null, editor: null, term: null }) : ws;
      // a file kept: the agent it covered may have lost its tab, so the project shows under it
      const lost = kept.kind !== "wt" && !(now.path && left.some((t) => t.kind === "wt" && same(t.path, now.path)));
      return putGroup(ws, showing({ ...now, tabs: left, ...(lost ? { path: null, zone: null } : {}) }, kept, known, visible));
    });
  },
  dropTab: (tab, root, from, target, zone, copy = false, index) => {
    const id = newGroupId();
    const spare = newGroupId();
    const known = knownFolders(get().worktrees, root);
    const visible = tabShows(get());
    apply((ws) => dropTabWS(ws, tab, root, from, target, zone, copy, id, spare, known, visible, index));
  },
  moveInFolder: (groupId, tab, index) => {
    const known = knownFolders(get().worktrees, get().groups[groupId]?.root ?? null);
    apply((ws) => {
      const g = ws.groups[groupId];
      const tabs = g && placeInFolder(g.tabs, tab, index, known);
      return g && tabs ? putGroup(ws, { ...g, tabs }) : ws;
    });
  },
  // (never a preview: a worktree's tab is where its agents' chat tabs sit, and a preview would be replaced by the next
  // one opened, an agent's chat among them)
  openFolder: (folder, _pin = true) => {
    const s = get();
    // (in its real spelling: the key is lower case)
    const first = s.worktrees.find((w) => isPrimaryKey(w.path) && folderKey(w.path) === folder) ?? s.worktrees.find((w) => folderKey(w.path) === folder);
    if (!first) return;
    // a worktree's space, its canvas (the main tab: an area tab of its folder, the first agent's key, with the area
    // `WHOLE`) on screen
    s.openArea(first.path.split("|")[0], WHOLE, first.name, true);
    const id = mine(get().ws)?.focus;
    if (id) get().setSpace(id, folderKey(first.folder));
  },
  closeFolder: (groupId, folder) => {
    const g = get().groups[groupId];
    if (!g) return;
    const known = knownFolders(get().worktrees, g.root);
    const visible = tabShows(get());
    const keys = folderTabs(g.tabs, folder, known).flatMap((t) => (t.kind === "file" ? [fileKey(t.base, t.rel)] : []));
    keys.forEach((k) => void ipc.wsDraftSet(k, null));
    set((s) => ({ dirtyFiles: s.dirtyFiles.filter((k) => !keys.includes(k)) }));
    const spare = newGroupId();
    // (its terminals' shells stop once their tabs are gone: `stopGoneTerms`)
    apply((ws) => leaveWith(ws, groupId, (now) => withoutFolder(now, folder, known, visible), spare));
  },
  closeOtherFolders: (groupId, folder) => {
    const g = get().groups[groupId];
    if (!g) return;
    const known = knownFolders(get().worktrees, g.root);
    const visible = tabShows(get());
    const remembered = rememberedInner(groupId, folder);
    const keys = g.tabs.flatMap((t) => (t.kind === "file" && folderOfTab(t, known) !== folder ? [fileKey(t.base, t.rel)] : []));
    keys.forEach((k) => void ipc.wsDraftSet(k, null));
    set((s) => ({ dirtyFiles: s.dirtyFiles.filter((k) => !keys.includes(k)) }));
    // the group stays, even with no tab left (like `closeOthers`)
    apply((ws) => (ws.groups[groupId] ? putGroup(ws, keepFolder(ws.groups[groupId], folder, known, remembered, visible)) : ws));
  },
  dropFolder: (folder, root, from, target, zone, copy = false, index) => {
    const id = newGroupId();
    const spare = newGroupId();
    const known = knownFolders(get().worktrees, root);
    const visible = tabShows(get());
    const remembered = rememberedInner(from, folder);
    apply((ws) => dropFolderWS(ws, folder, root, from, target, zone, copy, id, spare, known, visible, remembered, index));
  },
  dropTerms: (folder, root, from, target, zone, index) => {
    const id = newGroupId();
    const spare = newGroupId();
    const known = knownFolders(get().worktrees, root);
    const visible = tabShows(get());
    apply((ws) => dropTermsWS(ws, folder, root, from, target, zone, id, spare, known, visible, index));
  },
  popOutTerms: async (folder, from, at) => {
    const g = get().groups[from];
    const root = g?.root;
    if (!g || !root) return;
    const known = knownFolders(get().worktrees, root);
    const visible = tabShows(get());
    if (!termsOf(g.tabs, folder, known).length) return;
    const label = await ipc.wsTakeWindow();
    const id = newGroupId();
    const spare = newGroupId();
    apply((ws) => {
      const src = ws.groups[from];
      const block: StageTab[] = src ? termsOf(src.tabs, folder, known) : [];
      if (!src || !block.length) return ws;
      const moved = withBlock(emptyGroup(id, root), block, termsShown(src, block, folder), known, undefined, visible);
      const next = putWin(putGroup(ws, moved), label, { layout: { group: id }, focus: id });
      return leaveWith(next, from, (now) => withoutTerms(now, block, folder, known, visible), spare);
    });
    await ipc.wsShowWindow(label, at?.x, at?.y);
  },
  popOutFolder: async (folder, from, at) => {
    const g = get().groups[from];
    const root = g?.root;
    if (!g || !root) return;
    const known = knownFolders(get().worktrees, root);
    const visible = tabShows(get());
    const remembered = rememberedInner(from, folder);
    if (!folderTabs(g.tabs, folder, known).length) return;
    const label = await ipc.wsTakeWindow();
    const id = newGroupId();
    const spare = newGroupId();
    apply((ws) => {
      const src = ws.groups[from];
      const block = src ? folderTabs(src.tabs, folder, known) : [];
      if (!src || !block.length) return ws;
      const moved = withBlock(emptyGroup(id, root), block, blockShown(src, block, visible, remembered), known, undefined, visible);
      const next = putWin(putGroup(ws, moved), label, { layout: { group: id }, focus: id });
      return leaveWith(next, from, (now) => withoutTabs(now, block, known, visible), spare);
    });
    await ipc.wsShowWindow(label, at?.x, at?.y);
  },
  moveGroup: (id, target, zone) => {
    const spare = newGroupId();
    apply((ws) => moveGroupWS(ws, id, target, zone, spare));
  },
  splitEmpty: (target, side) => {
    const id = newGroupId();
    apply((ws) => {
      const l = winOf(ws, target);
      if (!l) return ws;
      return putWin(putGroup(ws, emptyGroup(id, ws.groups[target].root)), l, { layout: insertAt(ws.windows[l].layout, target, id, side), focus: id });
    });
  },
  closeProject: (groupId) => {
    const g = get().groups[groupId];
    if (!g) return;
    const keys = g.tabs.flatMap((t) => (t.kind === "file" ? [fileKey(t.base, t.rel)] : []));
    keys.forEach((k) => void ipc.wsDraftSet(k, null));
    set((s) => ({ dirtyFiles: s.dirtyFiles.filter((k) => !keys.includes(k)) }));
    // its tabs are remembered and come back as they were when the project is opened again
    // (the last project closed is also kept across restarts)
    const kept: Parked = { tabs: g.tabs.map((t) => ({ ...t, preview: false })), path: g.path, editor: g.editor, term: g.term ?? null };
    if (g.root) {
      try {
        localStorage.setItem(LAST_CLOSED_KEY, JSON.stringify({ root: g.root, ...kept }));
      } catch {}
    }
    const spare = newGroupId();
    apply((ws) => {
      const now = ws.groups[groupId];
      if (!now) return ws;
      const parked = now.root ? parkInto(ws.parked, now.root, kept) : ws.parked;
      // the group goes; main's last one stays, with no project until one is picked in the sidebar
      if (closesWhenEmpty(ws, groupId)) return { ...removeGroup(ws, groupId, spare), parked };
      return { ...putGroup(ws, emptyGroup(groupId)), parked };
    });
  },
  popOutTab: async (tab, from, at) => {
    const root = get().groups[from]?.root;
    if (!root) return;
    const label = await ipc.wsTakeWindow();
    const id = newGroupId();
    const spare = newGroupId();
    const known = knownFolders(get().worktrees, root);
    const visible = tabShows(get());
    apply((ws) => {
      const next = putWin(putGroup(ws, showing({ ...emptyGroup(id, root), tabs: [{ ...tab, preview: false }] }, tab, known, visible)), label, { layout: { group: id }, focus: id });
      return leaveTab(next, from, tab, spare, known, visible);
    });
    await ipc.wsShowWindow(label, at?.x, at?.y);
  },
  popOutGroup: async (id, at) => {
    const label = await ipc.wsTakeWindow();
    const spare = newGroupId();
    apply((ws) => (ws.groups[id] ? putWin(detach(ws, id, spare), label, { layout: { group: id }, focus: id }) : ws));
    await ipc.wsShowWindow(label, at?.x, at?.y);
  },
  dockHere: () =>
    apply((ws) => {
      const w = mine(ws);
      const main = ws.windows.main;
      if (!w || !main || ME === "main") return ws;
      let layout = main.layout;
      let after = main.focus;
      for (const id of leaves(w.layout)) {
        layout = insertAt(layout, after, id, "right");
        after = id;
      }
      const windows: Record<string, Win> = { ...ws.windows, main: { layout, focus: after } };
      delete windows[ME];
      return { ...ws, windows };
    }),
  nav: { list: [], i: -1 },
  goNav: (dir) => {
    const s = get();
    const j = navTarget(s, dir);
    if (j < 0) return;
    const n = s.nav.list[j];
    set({ nav: { list: s.nav.list, i: j } });
    // its tab may have been closed or replaced by a newer preview since: it comes back as the preview
    const tab = activeTab({ editor: n.editor, selectedPath: n.path });
    apply((ws) => onFocused(routeTo(ws, n.root), (g) => ({ ...g, path: n.path, editor: n.editor, term: null, tabs: tab ? withTab(g.tabs, tab, false) : g.tabs })));
  },
  systemView: "docs",
  openSystem: (view) => {
    set({ systemView: view });
    get().setActive(SYSTEM_ROOT);
  },
  dirtyFiles: [],
  setFileDirty: (key, dirty) =>
    set((s) => (dirty === s.dirtyFiles.includes(key) ? s : { dirtyFiles: dirty ? [...s.dirtyFiles, key] : s.dirtyFiles.filter((k) => k !== key) })),
  approvals: [],
  addApproval: (a) => set((s) => ({ approvals: s.approvals.some((x) => x.id === a.id) ? s.approvals : [...s.approvals, a] })),
  dropApproval: (id) => set((s) => ({ approvals: s.approvals.filter((a) => a.id !== id) })),
  tuiWaits: [],
  setTuiWait: (path, w) => set((s) => ({ tuiWaits: [...s.tuiWaits.filter((x) => !samePath(x.worktreePath, path)), ...(w ? [w] : [])] })),
  trustWaits: [],
  // the same array when nothing changes: 확인할 일 is made again only on a real change
  setTrustWait: (path, wait) =>
    set((s) => {
      const had = s.trustWaits.some((p) => samePath(p, path));
      if (had === wait) return s;
      return { trustWaits: wait ? [...s.trustWaits, path] : s.trustWaits.filter((p) => !samePath(p, path)) };
    }),
  merges: [],
  addMerge: (m) => set((s) => ({ merges: [...s.merges.filter((x) => x.id !== m.id && !samePath(x.workerPath, m.workerPath)), m].sort((a, b) => a.id - b.id) })),
  dropMerge: (id) => set((s) => ({ merges: s.merges.filter((m) => m.id !== id) })),
  prs: [],
  addPr: (p) => set((s) => ({ prs: [...s.prs.filter((x) => !samePath(x.workerPath, p.workerPath)), p] })),
  dropPr: (workerPath) => set((s) => ({ prs: s.prs.filter((p) => !samePath(p.workerPath, workerPath)) })),
  prPoll: {},
  seenNotices: {},
  seeNotice: (workerPath, notice) => set((s) => ({ seenNotices: { ...s.seenNotices, [workerPath.toLowerCase()]: notice } })),
  setPrPoll: (p) => set((s) => {
    const next = { ...s.prPoll };
    if (p.pausedUntil > 0) next[p.host] = p;
    else delete next[p.host];
    return { prPoll: next };
  }),
}));

// every new place goes into the back / forward history (going back itself lands on an entry, so adds nothing)
useStore.subscribe((s) => {
  if (!s.ready || !s.layout) return;
  const cur: Nav = { root: s.activeRoot, path: s.selectedPath, editor: s.editor };
  const at = s.nav.list[s.nav.i];
  if (at && navKey(at) === navKey(cur)) return;
  const list = [...s.nav.list.slice(0, s.nav.i + 1), cur].slice(-50);
  useStore.setState({ nav: { list, i: list.length - 1 } });
});

// each worktree's inner tab on screen is what its top tab goes back to (`rememberedInner`)
useStore.subscribe((s, prev) => {
  if (s.groups === prev.groups) return;
  for (const g of Object.values(s.groups)) {
    const a = activeTab(groupView(g));
    // (a terminal comes back from activeTab with its id only: the group's own tab has its folder)
    const real = a && (g.tabs.find((t) => sameTab(t, a)) ?? a);
    const f = real && folderOfTab(real, knownFolders(s.worktrees, g.root));
    if (real && f) lastInner.set(`${g.id}\n${f}`, tabId(real));
  }
});

useStore.subscribe((s, prev) => {
  if (IS_WINDOW || !s.ready || (s.activeRoot === prev.activeRoot && s.selectedPath === prev.selectedPath)) return;
  try {
    localStorage.setItem(LOCATION_KEY, JSON.stringify({ root: s.activeRoot, path: s.selectedPath }));
  } catch {}
});

/** Every project on screen in this window (any group), e.g. to keep their agents from being stopped as "away". */
export const useVisibleRoots = () =>
  useStore(useShallow((s) => (s.layout ? [...new Set(leaves(s.layout).map((id) => s.groups[id]?.root).filter((r): r is string => !!r))] : [])));

export const useWorktree = (path: string) => useStore((s) => s.worktrees.find((w) => w.path === path));

/** The view agent `path` shows here: its "이 에이전트만" exception, else 에이전트 보기 (settingsMigrate.ts). */
export function useAgentView(path: string): AgentView {
  const global = useSettings((p) => p.agentView);
  return useStore((s) => (chatOnly(s.worktrees.find((w) => w.path === path)?.adapterId) ? "chat" : effectiveView(path, s.viewOverride, global)));
}

// "이 에이전트만" views across this app's windows: a change in one shows in the others, and a window coming up
// (a pop-out) asks the others for theirs. Memory only: nothing is stored, a restart starts with none.
type OverrideMsg = { from: string; path: string; view: AgentView | null };
void listen<OverrideMsg>("view://override", (e) => {
  if (e.payload.from === ME) return;
  useStore.setState((s) => ({ viewOverride: withOverride(s.viewOverride, e.payload.path, e.payload.view, useSettings.getState().agentView) }));
}).catch(() => {});
void listen<{ from: string; overrides: Record<string, AgentView> }>("view://overrides", (e) => {
  if (e.payload.from === ME) return;
  useStore.setState((s) => ({ viewOverride: { ...e.payload.overrides, ...s.viewOverride } }));
}).catch(() => {});
void listen<{ from: string }>("view://hello", (e) => {
  const mine = useStore.getState().viewOverride;
  if (e.payload.from !== ME && Object.keys(mine).length) void emit("view://overrides", { from: ME, overrides: mine }).catch(() => {});
})
  .then(() => emit("view://hello", { from: ME }))
  .catch(() => {});
// a new 에이전트 보기 (here or, through storage, in another window) ends every exception: they were "for now"
useSettings.subscribe((p, prev) => {
  if (p.agentView !== prev.agentView && Object.keys(useStore.getState().viewOverride).length) useStore.setState({ viewOverride: {} });
});
/**
 * Full screen or canvas for the agent group `g` shows (null: it shows its project): the tab's own choice, else its
 * role's first screen (a tab from before it had one).
 */
export function useTabLayout(g: Group): "full" | "canvas" | null {
  const own = g.path ? g.tabs.find((t): t is Extract<StageTab, { kind: "wt" }> => t.kind === "wt" && !t.zone && same(t.path, g.path))?.layout : undefined;
  const maestro = useStore((s) => !!g.path && !!s.worktrees.find((w) => same(w.path, g.path))?.isMaestro);
  const role = useSettings((p) => (maestro ? p.maestroLayout : p.agentLayout));
  // (an area's tab is its canvas)
  return g.path ? (g.zone ? "canvas" : (own ?? role)) : null;
}
export const useApprovals = (path: string) => useStore(useShallow((s) => s.approvals.filter((a) => same(a.worktreePath, path))));
/** the same folder, whatever the case or slashes (pure, in attention.ts) */
export { samePath };
/**
 * The merge cards on an agent's block: the requests it (a Lead) asked for, and the ones the user asked for of its own
 * worktree, which show on every agent of that folder (worktreeModel.ts `requestShowsOn`).
 */
export const useMerges = (path: string) => useStore(useShallow((s) => s.merges.filter((m) => requestShowsOn(m.maestroPath, m.workerPath, path))));
/** what this agent's terminal waits for, while it does */
export const useTuiWait = (path: string) => useStore((s) => s.tuiWaits.find((w) => samePath(w.worktreePath, path)));
/** this agent waits on the folder trust question */
export const useTrustWait = (path: string) => useStore((s) => s.trustWaits.some((p) => samePath(p, path)));
// 확인할 일, made once per change of what it reads (attention.ts): every selector below shares the same array. The
// worktrees change on every status update, so only what the list reads of them (root, path, name) is compared, and
// that key is built once per worktrees array: every row, glyph and project head calls this on every store update,
// and all but the first call of an update find the same array and skip the string work.
const NO_ATTENTION: AttentionItem[] = [];
let attnIn: { approvals: unknown; tuiWaits: unknown; trustWaits: unknown; merges: unknown; prs: unknown; repos: unknown; wts: string } | null = null;
let attnOut: AttentionItem[] = NO_ATTENTION;
let wtsOf: { list: unknown; key: string } | null = null;
function worktreesKey(list: Worktree[]): string {
  if (wtsOf?.list !== list) wtsOf = { list, key: list.map((w) => `${w.root}\n${w.path}\n${w.name}`).join("\n\n") };
  return wtsOf.key;
}
/** Everything waiting for the user, sorted (project → kind → arrival): the same array until something in it changes. */
export function selectAttention(s: Pick<Store, "approvals" | "tuiWaits" | "trustWaits" | "merges" | "prs" | "repos" | "worktrees">): AttentionItem[] {
  // nothing to show: no need to look at the worktrees at all
  if (!s.approvals.length && !s.tuiWaits.length && !s.trustWaits.length && !s.merges.length && !s.prs.length) return NO_ATTENTION;
  const wts = worktreesKey(s.worktrees);
  const i = attnIn;
  if (
    i &&
    i.approvals === s.approvals &&
    i.tuiWaits === s.tuiWaits &&
    i.trustWaits === s.trustWaits &&
    i.merges === s.merges &&
    i.prs === s.prs &&
    i.repos === s.repos &&
    i.wts === wts
  )
    return attnOut;
  attnIn = { approvals: s.approvals, tuiWaits: s.tuiWaits, trustWaits: s.trustWaits, merges: s.merges, prs: s.prs, repos: s.repos, wts };
  attnOut = attentionItems(s);
  return attnOut;
}
/** 확인할 일: the list (the top bar's popover, the sidebar, Ctrl+J) */
export const useAttention = () => useStore(selectAttention);
/** how many things wait for the user (the top bar's count, the window title) and how many keep an agent waiting */
export const useAttentionCount = () =>
  useStore(
    useShallow((s) => {
      const items = selectAttention(s);
      return { all: items.length, blocking: blockingCount(items) };
    }),
  );
/** something keeps this agent waiting for the user: a tool approval (in a card or in the terminal), the trust question, or a merge request it asked for */
export const useWaiting = (path: string) => useStore((s) => waitsAt(selectAttention(s), path));
/** this worker's pull request (PR mode), unless dismissed */
export const usePr = (path: string) => useStore((s) => s.prs.find((p) => !p.hidden && samePath(p.workerPath, path)));
/**
 * The PR cards on an agent's block: the pull requests of the workers this Maestro asked for; the PR the user made of
 * its own worktree (the 변경 panel, 병합·PR 요청), on every agent of that folder; and on a worktree's agents its PR once
 * the Maestro that asked was discarded (`maestroPath` empty), so the PR stays reachable (merge, base update, failed
 * log, dismiss) with no note going to a later Maestro.
 */
export const usePrs = (path: string) => useStore(useShallow((s) => s.prs.filter((p) => !p.hidden && requestShowsOn(p.maestroPath, p.workerPath, path))));
