import { Columns2, Copy, ExternalLink, GitBranch, GitMerge, MessageSquare, Moon, Plus, Settings2, SquareTerminal, Trash2 } from "./icons";
import { openMenu, type MenuAt, type MenuItem } from "./ui/Menu";
import { samePath, useStore, type Worktree } from "./store";
import { useSettings } from "./settings";
import { discardWorktree, dropAgent, useDiscardBusy, useDiscardState } from "./discard";
import { copyText, folderTarget, forkAgent, openInSplit, openInWindow, requestMerge, showAgentAs, turnOffAgent } from "./agentActions";
import { effectiveView, viewSwitch } from "./settingsMigrate";
import { keysOf } from "./shortcuts";
import { chatOnly } from "./agents";
import { openInItems } from "./openIn";
import { menuIds, opensAgent, without, type MenuFacts, type MenuId, type MenuScope } from "./menuModel";
import { folderKey, isPrimaryKey, primaryOf, visibleIn } from "./worktreeModel";
import type { AgentView } from "./types";

// The worktree menu and the agent menu (docs/features/ui/menus-and-dialogs.md "워크트리 메뉴와 에이전트 메뉴"), built in
// one place for every place that opens one: the sidebar's card and agent rows, a canvas card, a map card, the agent
// header's ⋯ and the tabs. Which items and in which order: menuModel.ts `menuIds` (a folder with one agent gets both
// lists in one, the menu it always had). What each item is called and does: the one table below (`itemsOf`).

type Skip = MenuId[];
type Point = { x: number; y: number };
type Opts = {
  /** ids left out (the caller has its own item for them, or it makes no sense there) */
  skip?: Skip;
  /** only these ids, in the menu's order (a tab puts the red item last, after its own) */
  only?: MenuId[];
  /** the header's own view switch: it moves the conversation, the menu's own only changes what the agent shows */
  toggle?: (to: AgentView) => void;
};

const norm = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();

/** What the lists are picked by: `w` for an agent's menu, the folder's first agent for a worktree's. */
function factsOf(w: Worktree): MenuFacts {
  return {
    hasAgent: !!w.adapterId,
    chatOnly: chatOnly(w.adapterId),
    off: w.status === "TERMINATED",
    primary: isPrimaryKey(w.path),
    projectFolder: samePath(w.folder, w.root),
    agents: visibleIn(useStore.getState().worktrees, w.folder).length,
    // every agent copies its own conversation (fork.rs); one that said it can't keeps the item, disabled
    fork: !!w.adapterId,
  };
}

/**
 * Each id's item. `p`: the folder's first agent (the worktree's items act on it and on its folder); `w`: the agent
 * the menu is for (the agent's items); `show`: the agent left on screen by 병합·PR 요청. In a folder with one agent
 * `w` and `p` are the same agent.
 */
function itemsOf(ids: MenuId[], p: Worktree, w: Worktree, at: Point, show: () => string, opts: Opts): MenuItem[] {
  const s = useStore.getState();
  const folder = p.folder;
  // 터미널로 보기 / 채팅으로 돌아가기: this agent's view for now, from the one it shows (docs/features/agents/chat-view.md)
  const global = useSettings.getState().agentView;
  const flip = viewSwitch(effectiveView(w.path, s.viewOverride, global), global);
  const busy = useDiscardState.getState().busy;
  const one = opensAgent(factsOf(w));
  // 열기 is the worktree's: its tab, the worktree's one canvas (an agent's chat opens from its own row)
  const openIt = (pin?: boolean) => s.openFolder(folderKey(folder), pin);
  const table: Record<MenuId, () => MenuItem[]> = {
    sep: () => ["sep"],
    // one agent in the folder: that agent, as a click on its row (never the file or terminal tab the folder showed
    // last, and never a helper that closed but is still on screen). Several: the worktree's tab, i.e. the inner tab
    // it showed last, else its first agent's; a split takes the agent on screen there
    open: () => [{ label: "열기", onSelect: () => openIt() }],
    openPinned: () => [{ label: "고정 탭으로 열기", onSelect: () => openIt(true) }],
    split: () => [{ label: "분할로 열기", icon: <Columns2 size={14} />, onSelect: () => openInSplit(one ? w : folderTarget(p)) }],
    window: () => [{ label: "새 창으로 열기", icon: <ExternalLink size={14} />, onSelect: () => openInWindow(p) }],
    // the user's own shell in this folder, a tab of its project (TermView.tsx)
    terminal: () => [{ label: "터미널 열기", icon: <SquareTerminal size={14} />, onSelect: () => s.openTerminal(folder) }],
    openIn: () => openInItems(folder),
    // its tab shows how to attach an agent (AttachAgent)
    attach: () => [{ label: "에이전트 연결…", icon: <Plus size={14} />, onSelect: () => s.select(p.path, true) }],
    settings: () => [{ label: "에이전트 설정…", icon: <Settings2 size={14} />, shortcut: keysOf("rename"), onSelect: () => s.openAgentSettings({ path: w.path }) }],
    // one more agent in this folder (AddAgentPopup.tsx), where the menu was opened
    addAgent: () => [{ label: "에이전트 추가", icon: <Plus size={14} />, onSelect: () => s.openAddAgent({ root: p.root, folder, at }) }],
    addWorker: () => [{ label: "아래에 새 워크트리", icon: <Plus size={14} />, onSelect: () => s.openNewAgent({ root: w.root, mode: "worker", parentPath: w.path }) }],
    fork: () => [{ label: "대화 포크", icon: <GitBranch size={14} />, disabled: !!w.forkOff, hint: w.forkOff, onSelect: () => void forkAgent(w) }],
    view: () => [
      {
        label: flip.menu,
        icon: flip.to === "cli" ? <SquareTerminal size={14} /> : <MessageSquare size={14} />,
        onSelect: () => (opts.toggle ? opts.toggle(flip.to) : showAgentAs(w.path, flip.to)),
      },
    ],
    // 슬립: its process goes, the conversation stays (docs/features/agents/away-stop.md "슬립")
    sleep: () => [{ label: "슬립", icon: <Moon size={14} />, onSelect: () => void turnOffAgent(w) }],
    // the worktree's work merged (or a PR made) without a Lead: the request is the folder's, its card comes up on
    // every agent of the folder
    merge: () => [{ label: "병합·PR 요청", icon: <GitMerge size={14} />, onSelect: () => void requestMerge(p, show()) }],
    unread: () => [{ label: w.unread ? "읽음으로 표시" : "안 읽음으로 표시", onSelect: () => s.markUnread(w.path, !w.unread) }],
    copyBranch: () => [{ label: "브랜치 이름 복사", icon: <GitBranch size={14} />, onSelect: () => copyText(p.branch) }],
    copyFolder: () => [{ label: "폴더 경로 복사", icon: <Copy size={14} />, onSelect: () => copyText(folder) }],
    // the worktree with every agent in it (the project folder's: the agents only, the folder stays)
    discard: () => [
      { label: samePath(folder, p.root) ? "에이전트 없애기…" : "폐기…", icon: <Trash2 size={14} />, danger: true, disabled: !!busy[norm(p.path)], onSelect: () => void discardWorktree(p) },
    ],
    // this agent alone: its folder stays
    dropAgent: () => [
      { label: "에이전트 버리기…", icon: <Trash2 size={14} />, danger: true, disabled: !!(busy[norm(w.path)] ?? busy[norm(w.folder)]), onSelect: () => void dropAgent(w) },
    ],
  };
  return ids.flatMap((id) => table[id]());
}

const pick = (ids: MenuId[], opts: Opts) => without(opts.only ? ids.filter((id) => opts.only!.includes(id)) : ids, opts.skip ?? []);

/** The WORKTREE menu's items for the folder of its first agent `p`; `at`: where 에이전트 추가's popup opens. */
export function worktreeItems(p: Worktree, at: Point, opts: Opts = {}): MenuItem[] {
  // (the agent on screen stays there when it is one of this folder's)
  return itemsOf(pick(menuIds("worktree", factsOf(p)), opts), p, p, at, () => folderTarget(p).path, opts);
}

/** The AGENT menu's items for agent `w`; in a folder with one agent that is the worktree's menu too. */
export function agentItems(w: Worktree, at: Point, opts: Opts = {}): MenuItem[] {
  const p = primaryOf(useStore.getState().worktrees, w.folder) ?? w;
  return itemsOf(pick(menuIds("agent", factsOf(w)), opts), p, w, at, () => w.path, opts);
}

/** Where a popup opened from a menu's item goes: the point of a right click, or under the element (a ⋯ button). */
const pointAt = (at: MenuAt): Point => {
  if (!(at instanceof Element)) return at;
  const r = at.getBoundingClientRect();
  return { x: r.left, y: r.bottom + 4 };
};

/** Opens the worktree menu of `folder` (an agent key or a folder of a listed worktree). */
export function openWorktreeMenu(at: MenuAt, folder: string, owner?: Element): void {
  const p = primaryOf(useStore.getState().worktrees, folderKey(folder));
  if (p) openMenu(at, worktreeItems(p, pointAt(at)), { owner, minWidth: 220 });
}

/** Opens agent `w`'s menu. */
export function openAgentMenu(at: MenuAt, w: Worktree, owner?: Element, opts: Opts = {}): void {
  openMenu(at, agentItems(w, pointAt(at), opts), { owner, minWidth: 220 });
}

/**
 * The menu of one agent's place (a row, a card): `open` it at a point or under an element; `busy` while the agent, or
 * its whole folder, is being discarded. `scope`: "worktree" where the place stands for a folder with several agents
 * (a folder with one agent gets the same list from either). `dialog` is always null now (`DiscardHost` draws the
 * discard dialog once per window); kept for callers.
 */
export function useAgentMenu(w: Worktree | undefined, scope: MenuScope = "agent"): { open: (at: MenuAt, owner?: Element) => void; dialog: null; busy: "check" | "remove" | null } {
  // (one hook, whatever `w` and `scope` are: a card flips between one and several agents while it is mounted)
  const busy = useDiscardBusy(w?.path, w?.folder);
  const open = (at: MenuAt, owner?: Element) => {
    if (!w) return;
    if (scope === "worktree") openWorktreeMenu(at, w.folder, owner);
    else openAgentMenu(at, w, owner);
  };
  return { open, dialog: null, busy };
}
