import { useEffect, useRef, useState } from "react";
import { AGENTS, AgentLogo, agentLabel, agentUsable, chatOnly, sharesFolder } from "./agents";
import { agentItems, worktreeItems } from "./agentMenu";
import type { MenuId } from "./menuModel";
import { waitsAt } from "./attention";
import { glyphState, StatusGlyph } from "./status";
import { ask, askDiscardEdits } from "./ui/Confirm";
import { openMenu, pointOf, type MenuAt, type MenuItem } from "./ui/Menu";
import { BookOpen, ChevronLeft, ChevronRight, Columns2, Ellipsis, ExternalLink, File, FileText, Folder, Frame, GitBranch, GitCompare, Maximize2, MessageSquare, Plus, Settings2, SquareTerminal, X } from "./icons";
import { activeTab, barEntries, fileKey, groupView, isActiveTab, openTab, rememberedInner, samePath, sameTab, SYSTEM_ROOT, useAttention, useStore, useTabLayout, useWaiting, type Group, type StageTab, type TopEntry, type Worktree } from "./store";
import { folderEnd, folderOfTab, folderTabs, innerHidden, innerToShow, isAgentTab, knownFolders, pickUrgent } from "./tabModel";
import { agentsIn, primaryOf, visibleIn } from "./worktreeModel";
import { dragging, dropOn, TAB_MIME, type TabDrag } from "./Workspace";
import { useSettings } from "./settings";
import { effectiveView } from "./settingsMigrate";

/** Whether a screen point is outside this window (where a dropped tab opens a window of its own). */
const outsideWindow = (x: number, y: number) =>
  x < window.screenX || y < window.screenY || x > window.screenX + window.outerWidth || y > window.screenY + window.outerHeight;

/**
 * An agent tab's one leading icon (never two): its state while it asks for a look (승인 대기, 작업 중, 새 응답) or
 * has no agent at all, else the agent's logo, a little faded.
 */
function AgentTabIcon({ w }: { w: Worktree }) {
  const waiting = useWaiting(w.path);
  const noAgent = !w.adapterId;
  const s = glyphState({ status: w.status, waiting, unread: w.unread, noAgent });
  if (s === "idle" || s === "off")
    return (
      <span className="tab-icon tab-logo" title={agentLabel(w.adapterId)}>
        <AgentLogo id={w.adapterId} size={12} />
      </span>
    );
  return <StatusGlyph status={w.status} waiting={waiting} unread={w.unread} noAgent={noAgent} />;
}

/**
 * Full screen ↔ canvas for the agent tab on screen: two icons side by side, the one on screen lit (the full screen's
 * icon is the agent view's: chat or terminal). It changes this tab only; what new tabs open with is the settings'
 * (`agentLayout`, `maestroLayout`).
 */
function LayoutToggle({ group }: { group: Group }) {
  const layout = useTabLayout(group);
  const global = useSettings((s) => s.agentView);
  const terminal = useStore((s) => !chatOnly(s.worktrees.find((w) => w.path === group.path)?.adapterId) && effectiveView(group.path ?? "", s.viewOverride, global) === "cli");
  if (!layout || !group.path) return null;
  const set = (to: "full" | "canvas") => to !== layout && useStore.getState().setTabLayout(group.id, group.path!, to);
  const fullLabel = terminal ? "터미널로 보기" : "채팅으로 보기";
  return (
    <div className="seg layout-seg" role="group" aria-label="보기">
      <button data-on={layout === "full" || undefined} aria-pressed={layout === "full"} title={fullLabel} aria-label={fullLabel} onClick={() => set("full")}>
        {terminal ? <SquareTerminal size={14} /> : <MessageSquare size={14} />}
      </button>
      <button data-on={layout === "canvas" || undefined} aria-pressed={layout === "canvas"} title="캔버스로 보기" aria-label="캔버스로 보기" onClick={() => set("canvas")}>
        <Frame size={14} />
      </button>
    </div>
  );
}

/**
 * A tab row that scrolls sideways when its tabs don't fit: which way there is more (for the top row's arrows), and
 * the open tab kept in view as `deps` change (opening one at the far end, going back / forward). `present`: the row is
 * drawn (a worktree's inner row comes and goes).
 */
function useRowScroll(ref: React.RefObject<HTMLDivElement | null>, present: boolean, deps: unknown[]) {
  const [more, setMore] = useState({ left: false, right: false });
  const measure = () => {
    const el = ref.current;
    if (!el) return;
    const left = el.scrollLeft > 1;
    const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
    // (the same object while nothing changed: measuring must not draw the bar again)
    setMore((m) => (m.left === left && m.right === right ? m : { left, right }));
  };
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [present, !!ref.current]);
  useEffect(() => {
    ref.current?.querySelector<HTMLElement>(".stage-tab[data-on]")?.scrollIntoView({ block: "nearest", inline: "nearest" });
    measure();
  }, deps);
  const scrollBy = (dir: -1 | 1) => ref.current?.scrollBy({ left: dir * Math.max(160, (ref.current.clientWidth * 2) / 3), behavior: "smooth" });
  // the mouse wheel scrolls the row sideways, as in VS Code
  const onWheel = (e: React.WheelEvent) => {
    if (e.deltaY && ref.current) ref.current.scrollLeft += e.deltaY;
  };
  return { more, measure, scrollBy, onWheel };
}

type FolderEntry = Extract<TopEntry, { folder: string }>;

// What a tab's menu leaves out of the worktree's and the agent's items (agentMenu.tsx): the tab is open already, it
// has its own 분할 and 새 창으로 열기, and the red items go last, after its own 닫기.
const TAB_SKIP: MenuId[] = ["open", "openPinned", "split", "window", "discard", "dropAgent"];
/** Menu sections with a separator between them; an empty one leaves none. */
const sections = (...parts: MenuItem[][]): MenuItem[] => parts.filter((p) => p.length).flatMap((p, i) => (i ? ["sep" as const, ...p] : p));

/**
 * One group's tab bar (docs/features/ui/stage-tabs.md), in two rows drawn from the group's one flat tab list
 * (tabModel.ts). The top row: the project's own tab first (always there), then one tab per worktree (folder) with
 * something open and each tab no listed worktree owns. Under it, only while the worktree on screen has more open than
 * one agent's tab, that worktree's inner row: its agents, their canvas areas, its files and terminals, and "+" (one
 * more agent in the folder, a terminal). A worktree whose only tab is an agent's is drawn as that agent's tab, as
 * before worktrees had rows.
 *
 * A tab is one leading icon, its name and a close button. A single click opens the preview tab (reused by the next
 * one); editing, sending or a double click keeps it. A tab drags like in VS Code: onto another group's tab bar or
 * centre to join it, onto a group's edge to split that way, outside the window to open a window of its own. A
 * worktree's tab drags every tab of its folder together, the project tab the whole group. On the right: full screen ↔
 * canvas (an agent tab), split right, and the group's menu. Back / forward are in the top bar.
 */
export function StageTabs({ group, focused, inWindow }: { group: Group; focused: boolean; inWindow: boolean }) {
  const root = group.root;
  const repo = useStore((s) => s.repos.find((r) => r.root === root));
  const worktrees = useStore((s) => s.worktrees);
  const dirtyFiles = useStore((s) => s.dirtyFiles);
  const systemView = useStore((s) => s.systemView);
  // what waits for the user: a worktree tab holding several agents shows the most urgent of them
  const attention = useAttention();
  // where a tab dragged over a row would go: before the tab at that flat index of the group (its length = at the end);
  // null = not over it. The inner row marks a spot only for its own worktree's tabs.
  const [dropAt, setDropAt] = useState<number | null>(null);
  const [innerDropAt, setInnerDropAt] = useState<number | null>(null);
  // where the pointer last was while dragging a tab (dragend itself may report 0, 0 once outside the window)
  const lastPos = useRef({ x: 0, y: 0 });
  const list = useRef<HTMLDivElement>(null);
  const innerList = useRef<HTMLDivElement>(null);
  const { closeTab, pinTab, dropTab, splitEmpty, popOutTab, popOutGroup, popOutFolder, closeFolder, closeOtherFolders, moveInFolder } = useStore.getState();
  const view = groupView(group);
  // (a terminal comes back from activeTab with its id only: the group's own tab has its folder and name)
  const shownTab = activeTab(view);
  const onScreen = shownTab?.kind === "term" ? (group.tabs.find((t) => sameTab(t, shownTab)) ?? null) : shownTab;
  // the system project's tab is named after the board it shows (문서 / 런북)
  const home = root === SYSTEM_ROOT ? { name: systemView === "playbooks" ? "런북" : "문서", root: "Maestro 문서와 런북 (~/.maestro)" } : repo;
  // the worktrees of this project (none for the system project: every tab is loose there, the bar as it always was)
  const known = knownFolders(worktrees, root);
  const mine = worktrees.filter((w) => w.root === root);
  // the top row as the bar shows it (an agent tab whose worktree is gone, or whose helper closed, is left out)
  const entries = barEntries(group, { repos: repo ? [repo] : [], worktrees }, (t) => isActiveTab(t, view)).filter((e): e is TopEntry => e !== null);
  const active = onScreen ? folderOfTab(onScreen, known) : null;
  const activeEntry = entries.find((e): e is FolderEntry => e.folder !== null && e.folder === active);
  // the inner row: the tabs of the worktree on screen, unless its one tab is an agent's
  const inner = activeEntry && !innerHidden(activeEntry.tabs) ? activeEntry.tabs : null;
  const flatIndex = (t: StageTab) => group.tabs.findIndex((x) => sameTab(x, t));

  // more tabs than fit (after they've shrunk to their minimum): arrows scroll the top row, and say which way there's more
  const { more, measure, scrollBy, onWheel } = useRowScroll(list, true, [group.tabs.length, group.path, group.editor?.base, group.editor?.rel, inner?.length, active]);
  const innerScroll = useRowScroll(innerList, !!inner, [group.tabs.length, group.path, group.editor?.base, group.editor?.rel, inner?.length, active]);

  const indexIn = (el: HTMLElement | null, x: number, end: number) => {
    const tabs = [...(el?.querySelectorAll<HTMLElement>(".stage-tab[data-index]") ?? [])];
    const over = tabs.find((t) => {
      const r = t.getBoundingClientRect();
      return x < r.left + r.width / 2;
    });
    return over ? Number(over.dataset.index) : end;
  };
  const indexAt = (x: number) => indexIn(list.current, x, group.tabs.length);

  const isDirty = (t: StageTab) => t.kind === "file" && dirtyFiles.includes(fileKey(t.base, t.rel));
  const close = async (t: StageTab) => {
    if (t.kind === "file" && isDirty(t) && !(await askDiscardEdits(t.rel))) return;
    closeTab(t, group.id);
  };
  // every tab but `keep` (null: every tab, the project stays), or with `within` only that worktree's other tabs: asks
  // first only about unsaved edits
  const closeOthers = async (keep: StageTab | null, within?: string) => {
    const going = (within == null ? group.tabs : folderTabs(group.tabs, within, known)).filter((t) => !(keep && sameTab(t, keep)));
    const unsaved = going.flatMap((t) => (t.kind === "file" && isDirty(t) ? [t.rel] : []));
    if (
      unsaved.length &&
      !(await ask({ title: "다른 탭을 닫을까요?", body: `저장하지 않은 파일 ${unsaved.length}개의 편집은 사라져요`, list: unsaved, confirm: "닫기", danger: true }))
    )
      return;
    useStore.getState().closeOthers(group.id, keep, within);
  };
  // the project's own tab takes the group's tabs with it. Its tabs are remembered (they come back when the project
  // is opened again), so it only asks about unsaved edits.
  const closeHome = async () => {
    if (!home) return;
    const unsaved = group.tabs.flatMap((t) => (t.kind === "file" && isDirty(t) ? [t.rel] : []));
    if (
      unsaved.length &&
      !(await ask({
        title: `'${home.name}' 탭을 닫을까요?`,
        body: `탭 ${group.tabs.length}개는 기억해 두었다가 다시 열면 되살려요.\n저장하지 않은 파일 ${unsaved.length}개의 편집은 사라져요.`,
        list: unsaved,
        confirm: "닫기",
        danger: true,
      }))
    )
      return;
    useStore.getState().closeProject(group.id);
  };
  const split = (t: StageTab | null, side: "right" | "bottom") => (t && root ? dropTab(t, root, group.id, group.id, side, true) : splitEmpty(group.id, side));
  const others = (keep: StageTab | null) => entries.some((e) => (e.folder === null ? [e.tab] : e.tabs).some((t) => !keep || !sameTab(t, keep)));

  // ---------- a worktree's tab (the top row's head of a folder with an inner row) ----------

  // the folder's agents as the list has them (the first agent first), its name and branch: its first agent's
  const headOf = (e: FolderEntry) => {
    const agents = visibleIn(mine, e.folder);
    const first = primaryOf(mine, e.folder) ?? agentsIn(mine, e.folder)[0];
    return { agents, first, name: first?.name ?? e.folder.split("/").pop() ?? "", branch: first?.branch ?? "" };
  };
  // what a press on it shows: the inner tab it showed last, else its first agent's
  const innerOf = (e: FolderEntry) => innerToShow(e.tabs, rememberedInner(group.id, e.folder));
  // closing it closes every tab of the folder (the ones the bar hides too). With one tab that is that tab's close.
  const closeFolderAsk = async (e: FolderEntry) => {
    const all = folderTabs(group.tabs, e.folder, known);
    if (all.length === 1) return close(all[0]);
    const unsaved = all.flatMap((t) => (t.kind === "file" && isDirty(t) ? [t.rel] : []));
    if (
      unsaved.length &&
      !(await ask({ title: `'${headOf(e).name}' 탭을 닫을까요?`, body: `저장하지 않은 파일 ${unsaved.length}개의 편집은 사라져요`, list: unsaved, confirm: "닫기", danger: true }))
    )
      return;
    closeFolder(group.id, e.folder);
  };
  const closeOtherFoldersAsk = async (e: FolderEntry) => {
    const unsaved = group.tabs.flatMap((t) => (t.kind === "file" && folderOfTab(t, known) !== e.folder && isDirty(t) ? [t.rel] : []));
    if (
      unsaved.length &&
      !(await ask({ title: "다른 탭을 닫을까요?", body: `저장하지 않은 파일 ${unsaved.length}개의 편집은 사라져요`, list: unsaved, confirm: "닫기", danger: true }))
    )
      return;
    closeOtherFolders(group.id, e.folder);
  };
  // 분할 copies one tab of the worktree, never a terminal (one shell would show twice): the one on screen when it is
  // this worktree's, else the one its tab would show
  const splitTabOf = (e: FolderEntry) => {
    const t = (e.folder === active && onScreen ? e.tabs.find((x) => sameTab(x, onScreen)) : undefined) ?? innerOf(e);
    return t && t.kind !== "term" ? t : (e.tabs.find(isAgentTab) ?? e.tabs.find((x) => x.kind !== "term") ?? null);
  };

  // the group's menu (⋯ on the right, and a right click on the project tab)
  const groupMenu = (at: MenuAt, owner?: Element) => {
    const items: MenuItem[] = [
      { label: "오른쪽으로 분할", icon: <Columns2 size={14} />, onSelect: () => split(onScreen, "right") },
      { label: "아래로 분할", onSelect: () => split(onScreen, "bottom") },
      ...(!inWindow ? [{ label: "이 묶음을 새 창으로", icon: <ExternalLink size={14} />, disabled: !group.tabs.length, onSelect: () => void popOutGroup(group.id) }] : []),
      "sep",
      { label: "다른 탭 모두 닫기", disabled: !others(onScreen), onSelect: () => void closeOthers(onScreen) },
    ];
    openMenu(at, items, { owner });
  };
  // A tab's menu: its own items (분할, 새 창, 고정), then what it stands for, then 닫기, and the red items last.
  // - a tab of the inner row (`within`: its worktree; 다른 탭 닫기 closes only that worktree's other tabs): an agent's
  //   tab gets the agent's menu;
  // - a worktree's only tab, drawn in the top row (`folder`), stands for the worktree and for that agent: the
  //   worktree's menu, and the agent's after it when the folder has other agents (with one agent the worktree's menu
  //   holds both already);
  // - a file, a terminal, an area's tab: its own items only.
  const tabMenu = (at: { x: number; y: number }, t: StageTab, owner: Element, o: { folder?: string; within?: string } = {}) => {
    const { within } = o;
    const all = useStore.getState().worktrees;
    const w = t.kind === "wt" && !t.zone ? all.find((x) => samePath(x.path, t.path)) : undefined;
    let about: MenuItem[] = [];
    let red: MenuItem[] = [];
    if (w && within != null) {
      about = agentItems(w, at, { skip: TAB_SKIP });
      red = agentItems(w, at, { only: ["discard", "dropAgent"] });
    } else if (w && o.folder != null) {
      const p = primaryOf(all, o.folder);
      const several = visibleIn(all, o.folder).length > 1;
      // (a helper that closed, on screen alone: its folder's first agent is another one, so only its own menu)
      const whole = p && (several || samePath(p.path, w.path)) ? p : undefined;
      const own = several || !whole;
      about = sections(whole ? worktreeItems(whole, at, { skip: TAB_SKIP }) : [], own ? agentItems(w, at, { skip: TAB_SKIP }) : []);
      red = [...(whole ? worktreeItems(whole, at, { only: ["discard"] }) : []), ...(own ? agentItems(w, at, { only: ["dropAgent"] }) : [])];
    }
    const items = sections(
      [
        { label: "오른쪽으로 분할", icon: <Columns2 size={14} />, onSelect: () => split(t, "right") },
        { label: "아래로 분할", onSelect: () => split(t, "bottom") },
        { label: "새 창으로 열기", icon: <ExternalLink size={14} />, onSelect: () => void popOutTab(t, group.id).catch(useStore.getState().setError) },
        ...(t.preview ? [{ label: "탭 고정", onSelect: () => pinTab(t, group.id) }] : []),
        // an area's tab (of an agent's canvas): that agent's name, description, permission and model
        ...(t.kind === "wt" && t.zone && all.some((x) => x.adapterId && samePath(x.path, t.path))
          ? [{ label: "에이전트 설정…", icon: <Settings2 size={14} />, onSelect: () => useStore.getState().openAgentSettings({ path: t.path }) }]
          : []),
      ],
      about,
      [
        { label: "닫기", icon: <X size={14} />, onSelect: () => void close(t) },
        {
          label: "다른 탭 닫기",
          disabled: within == null ? !others(t) : !folderTabs(group.tabs, within, known).some((x) => !sameTab(x, t)),
          onSelect: () => void closeOthers(t, within),
        },
      ],
      red,
    );
    openMenu(at, items, { owner, minWidth: about.length ? 220 : undefined });
  };
  // a worktree tab's menu: the tab's own items for the folder's tabs together, the worktree's menu between them, and
  // 폐기… last
  const folderMenu = (at: { x: number; y: number }, e: FolderEntry, owner: Element) => {
    const p = primaryOf(useStore.getState().worktrees, e.folder);
    const previews = e.tabs.filter((t) => t.preview);
    const items = sections(
      [
        { label: "오른쪽으로 분할", icon: <Columns2 size={14} />, onSelect: () => split(splitTabOf(e), "right") },
        { label: "아래로 분할", onSelect: () => split(splitTabOf(e), "bottom") },
        { label: "새 창으로 열기", icon: <ExternalLink size={14} />, onSelect: () => void popOutFolder(e.folder, group.id).catch(useStore.getState().setError) },
        ...(previews.length ? [{ label: "탭 고정", onSelect: () => previews.forEach((t) => pinTab(t, group.id)) }] : []),
      ],
      p ? worktreeItems(p, at, { skip: TAB_SKIP }) : [],
      [
        { label: "닫기", icon: <X size={14} />, onSelect: () => void closeFolderAsk(e) },
        { label: "다른 탭 닫기", disabled: entries.length < 2, onSelect: () => void closeOtherFoldersAsk(e) },
      ],
      p ? worktreeItems(p, at, { only: ["discard"] }) : [],
    );
    openMenu(at, items, { owner, minWidth: 220 });
  };
  // the inner row's "+": one more agent in this folder (each kind that can share one and is installed; picking one
  // opens the 에이전트 추가 popup with that kind picked, under the "+"), a terminal
  const addMenu = (owner: Element, folder: string) => {
    const s = useStore.getState();
    const first = primaryOf(mine, folder);
    // (the folder in its real spelling: `folder` is a key, lower case)
    const path = (first ?? agentsIn(mine, folder)[0])?.folder;
    if (!root || !path) return;
    const kinds = AGENTS.filter((a) => sharesFolder(a.id) && agentUsable(a.id, s.cli, useSettings.getState().disabledAgents));
    // a folder whose first agent isn't connected yet can't take a second one: connecting it comes first
    const agents: MenuItem[] =
      first && !first.adapterId
        ? [{ label: "에이전트 연결…", onSelect: () => s.select(first.path, true) }]
        : kinds.map((a) => ({
            label: agentLabel(a.id),
            icon: <AgentLogo id={a.id} size={14} />,
            onSelect: () => {
              const r = owner.getBoundingClientRect();
              s.openAddAgent({ root, folder: path, at: { x: r.left, y: r.bottom + 4 }, adapterId: a.id });
            },
          }));
    openMenu(owner, [...agents, ...(agents.length ? (["sep"] as const) : []), { label: "터미널", icon: <SquareTerminal size={14} />, onSelect: () => s.openTerminal(path) }], { owner });
  };

  // dragging a tab (or a worktree's tab with its folder's tabs, or the project tab with its group): where it is, and
  // a window of its own if let go outside. `folder`: the worktree of one dragged tab (Workspace.tsx `dragging`).
  const dragProps = (data: TabDrag, outside: (at: { x: number; y: number }) => void, folder: string | null = null) => ({
    draggable: true,
    onDragStart: (e: React.DragEvent) => {
      e.dataTransfer.setData(TAB_MIME, JSON.stringify(data));
      e.dataTransfer.effectAllowed = "move";
      dragging.now = { from: group.id, folder };
    },
    onDrag: (e: React.DragEvent) => void ((e.screenX || e.screenY) && (lastPos.current = { x: e.screenX, y: e.screenY })),
    // dropped where nothing took it, outside this window: a window of its own, right there
    onDragEnd: (e: React.DragEvent) => {
      dragging.now = null;
      if (e.dataTransfer.dropEffect !== "none") return;
      const at = e.screenX || e.screenY ? { x: e.screenX, y: e.screenY } : lastPos.current;
      if (outsideWindow(at.x, at.y)) outside(at);
    },
  });

  // One tab: a loose tab or a worktree's only (agent) tab in the top row, as the bar always drew it, and (`within`)
  // a tab of the worktree's inner row. `index`: its flat index in the group's list.
  const renderTab = (t: StageTab, index: number, insert: "before" | "after" | undefined, o: { folder?: string; within?: string } = {}) => {
    const on = isActiveTab(t, view);
    const wt = t.kind === "wt" ? worktrees.find((w) => w.path.toLowerCase() === t.path.toLowerCase()) : undefined;
    if (t.kind === "wt" && !wt) return null; // its worktree is gone (or not read yet)
    const name = t.kind === "wt" ? (t.zone ? t.zoneName || "영역" : wt!.name) : t.kind === "term" ? t.name : t.rel.split("/").pop()!;
    const dirty = isDirty(t);
    const what =
      t.kind === "wt"
        ? t.zone
          ? `${wt!.name} › ${name}`
          : // (inside its worktree's row the branch is the worktree tab's: an agent's tab says which agent it is)
            o.within != null
            ? `${wt!.name}\n${agentLabel(wt!.adapterId)}`
            : `${wt!.name}\n브랜치 ${wt!.branch}`
        : t.kind === "term"
          ? `터미널\n${t.cwd}`
          : `${t.rel}${t.diff ? "\n변경 비교" : ""}`;
    return (
      <div
        key={t.kind === "wt" ? `${t.path}#${t.zone ?? ""}` : t.kind === "term" ? `term:${t.id}` : fileKey(t.base, t.rel)}
        className={o.within != null ? "stage-tab inner" : "stage-tab"}
        role="tab"
        aria-selected={on}
        data-on={on || undefined}
        data-preview={t.preview || undefined}
        data-unread={(!!wt?.unread && !on) || undefined}
        data-index={index}
        data-folder={o.folder}
        data-insert={insert}
        title={`${what}${t.preview ? "\n미리보기 탭 · 더블클릭하면 고정" : ""}`}
        {...(root ? dragProps({ tab: t, root, from: group.id }, (at) => void popOutTab(t, group.id, at), folderOfTab(t, known)) : {})}
        onClick={() => openTab(t)}
        onDoubleClick={() => pinTab(t, group.id)}
        // middle click closes, as in browsers and editors
        onAuxClick={(e) => e.button === 1 && close(t)}
        onContextMenu={(e) => {
          e.preventDefault();
          tabMenu(pointOf(e), t, e.currentTarget, o);
        }}
      >
        {t.kind === "wt" && t.zone ? (
          <span className="tab-icon" aria-hidden>
            <Frame size={14} />
          </span>
        ) : wt ? (
          <AgentTabIcon w={wt} />
        ) : t.kind === "term" ? (
          <span className="tab-icon" aria-hidden>
            <SquareTerminal size={14} />
          </span>
        ) : (
          <span className="tab-icon" aria-hidden>
            <File size={14} />
          </span>
        )}
        <span className="tab-label ellipsis">{name}</span>
        {t.kind === "file" && t.diff && (
          <span className="tab-diff" title="변경 비교" aria-label="변경 비교">
            <GitCompare size={12} />
          </span>
        )}
        <button
          className="stage-tab-x"
          data-dirty={dirty || undefined}
          title={dirty ? "저장하지 않음 · 닫기" : "닫기"}
          aria-label={`${name} 닫기`}
          onClick={(e) => {
            e.stopPropagation();
            close(t);
          }}
        >
          <X size={12} />
        </button>
      </div>
    );
  };

  // A worktree's tab in the top row: its name, one icon (its agent's; with several agents the one that asks for a
  // look, else a branch), and × for the whole folder. Its tabs are in the inner row while it is on screen.
  const renderHead = (e: FolderEntry, insert: "before" | "after" | undefined) => {
    const { agents, name, branch } = headOf(e);
    const on = e.folder === active;
    const preview = e.tabs.every((t) => t.preview);
    const urgent = agents.length > 1 ? pickUrgent(agents, (p) => waitsAt(attention, p)) : null;
    const dirty = e.tabs.some(isDirty);
    const pin = () => e.tabs.forEach((t) => t.preview && pinTab(t, group.id));
    return (
      <div
        key={`folder:${e.folder}`}
        className="stage-tab"
        role="tab"
        aria-selected={on}
        data-on={on || undefined}
        data-preview={preview || undefined}
        data-unread={(!on && agents.some((a) => a.unread)) || undefined}
        data-index={e.index}
        data-folder={e.folder}
        data-insert={insert}
        title={`${name}\n브랜치 ${branch}${preview ? "\n미리보기 탭 · 더블클릭하면 고정" : ""}`}
        {...(root
          ? e.tabs.length === 1
            ? dragProps({ tab: e.tabs[0], root, from: group.id }, (at) => void popOutTab(e.tabs[0], group.id, at), e.folder)
            : dragProps({ folder: e.folder, root, from: group.id }, (at) => void popOutFolder(e.folder, group.id, at))
          : {})}
        onClick={() => {
          const t = innerOf(e);
          if (t) openTab(t);
        }}
        onDoubleClick={pin}
        onAuxClick={(ev) => ev.button === 1 && closeFolderAsk(e)}
        onContextMenu={(ev) => {
          ev.preventDefault();
          folderMenu(pointOf(ev), e, ev.currentTarget);
        }}
      >
        {agents.length === 1 ? (
          <AgentTabIcon w={agents[0]} />
        ) : urgent ? (
          <AgentTabIcon w={urgent} />
        ) : (
          <span className="tab-icon" aria-hidden>
            <GitBranch size={14} />
          </span>
        )}
        <span className="tab-label ellipsis">{name}</span>
        <button
          className="stage-tab-x"
          data-dirty={dirty || undefined}
          title={dirty ? "저장하지 않음 · 닫기" : "닫기"}
          aria-label={`${name} 닫기`}
          onClick={(ev) => {
            ev.stopPropagation();
            closeFolderAsk(e);
          }}
        >
          <X size={12} />
        </button>
      </div>
    );
  };

  const innerEnd = activeEntry ? folderEnd(group.tabs, activeEntry.folder, known) : 0;
  // only a tab of this worktree, dragged from this bar, is put at a spot of the inner row: anything else coming in
  // joins the group and sits in its own worktree's row (a tab's worktree is its folder, never where it was dropped)
  const ownDrag = () => !!activeEntry && dragging.now?.from === group.id && dragging.now.folder === activeEntry.folder;
  // a tab of a worktree with more open, dragged from this bar, has no place of its own in the top row (its worktree's
  // tab has): no spot is marked for it there
  const innerDrag = () => {
    const d = dragging.now;
    return d?.from === group.id && d.folder !== null && entries.some((x) => x.folder !== null && x.folder === d.folder && x.tabs.length > 1);
  };

  return (
    <>
      <div className="stage-tabs" data-focused={focused || undefined} data-lone={!entries.length || undefined}>
        {(more.left || more.right) && (
          <button className="tab-scroll" title="왼쪽 탭" aria-label="왼쪽 탭으로" disabled={!more.left} onClick={() => scrollBy(-1)}>
            <ChevronLeft size={14} />
          </button>
        )}
        <div
          ref={list}
          className="stage-tab-list"
          role="tablist"
          onScroll={measure}
          onWheel={onWheel}
          // a tab dropped on the bar joins this group
          onDragOver={(e) => {
            if (!e.dataTransfer.types.includes(TAB_MIME)) return;
            e.preventDefault();
            e.stopPropagation();
            setDropAt(innerDrag() ? null : indexAt(e.clientX));
          }}
          onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && setDropAt(null)}
          onDrop={(e) => {
            const at = indexAt(e.clientX);
            setDropAt(null);
            const raw = e.dataTransfer.getData(TAB_MIME);
            if (!raw) return;
            e.preventDefault();
            e.stopPropagation();
            // a tab of a worktree's inner row has no place of its own in the top row: its worktree's tab has
            const d = JSON.parse(raw) as TabDrag;
            if ("tab" in d && d.from === group.id) {
              const f = folderOfTab(d.tab, known);
              if (entries.some((x) => x.folder !== null && x.folder === f && x.tabs.length > 1)) return;
            }
            // a tab lands at that spot in the row (from this bar: just moves along it)
            dropOn(raw, group.id, "center", at);
          }}
        >
          {home && root && <div
            className="stage-tab home"
            role="tab"
            aria-selected={!onScreen}
            data-on={!onScreen || undefined}
            title={`${home.root}\n끌면 이 묶음의 탭이 모두 함께 옮겨져요`}
            onClick={() => openTab(null)}
            onAuxClick={(e) => e.button === 1 && closeHome()}
            onContextMenu={(e) => {
              e.preventDefault();
              groupMenu(pointOf(e), e.currentTarget);
            }}
            {...dragProps({ group: group.id }, (at) => void popOutGroup(group.id, at))}
          >
            <span className="tab-icon" aria-hidden>
              {root !== SYSTEM_ROOT ? <Folder size={14} /> : systemView === "playbooks" ? <BookOpen size={14} /> : <FileText size={14} />}
            </span>
            <span className="tab-label ellipsis">{home.name}</span>
            <button
              className="stage-tab-x"
              title="프로젝트 닫기 · 탭들은 기억해 뒀다가 다시 열면 되살려요"
              aria-label={`${home.name} 닫기`}
              onClick={(e) => {
                e.stopPropagation();
                closeHome();
              }}
            >
              <X size={12} />
            </button>
          </div>}
          {entries.map((e, n) => {
            const insert = dropAt === e.index ? "before" : dropAt === group.tabs.length && n === entries.length - 1 ? "after" : undefined;
            if (e.folder === null) return renderTab(e.tab, e.index, insert);
            // its one tab is an agent's: that agent's tab, as it was before worktrees had rows
            return innerHidden(e.tabs) ? renderTab(e.tabs[0], e.index, insert, { folder: e.folder }) : renderHead(e, insert);
          })}
        </div>
        {(more.left || more.right) && (
          <button className="tab-scroll" title="오른쪽 탭" aria-label="오른쪽 탭으로" disabled={!more.right} onClick={() => scrollBy(1)}>
            <ChevronRight size={14} />
          </button>
        )}
        <div className="tab-actions">
          {onScreen?.kind === "wt" && !onScreen.zone && <LayoutToggle group={group} />}
          <button className="icon" title="오른쪽으로 분할" aria-label="오른쪽으로 분할" onClick={() => split(onScreen, "right")}>
            <Columns2 size={14} />
          </button>
          <button className="icon" title="탭 묶음 메뉴" aria-label="탭 묶음 메뉴" onClick={(e) => groupMenu(e.currentTarget)}>
            <Ellipsis size={14} />
          </button>
        </div>
      </div>
      {inner && activeEntry && (
        <div className="inner-tabs" data-focused={focused || undefined}>
          <div
            ref={innerList}
            className="stage-tab-list"
            role="tablist"
            aria-label="워크트리 탭"
            onWheel={innerScroll.onWheel}
            onDragOver={(e) => {
              if (!e.dataTransfer.types.includes(TAB_MIME)) return;
              e.preventDefault();
              e.stopPropagation();
              setInnerDropAt(ownDrag() ? indexIn(innerList.current, e.clientX, innerEnd) : null);
            }}
            onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && setInnerDropAt(null)}
            onDrop={(e) => {
              const at = ownDrag() ? indexIn(innerList.current, e.clientX, innerEnd) : undefined;
              setInnerDropAt(null);
              const raw = e.dataTransfer.getData(TAB_MIME);
              if (!raw) return;
              e.preventDefault();
              e.stopPropagation();
              // its own tab: a new place among this worktree's tabs. The flat list holds the tabs of several worktrees
              // mixed, so it moves within the places its worktree's tabs hold (`placeInFolder`), not along the list:
              // that could carry the worktree's own tab past another's in the top row.
              const d = JSON.parse(raw) as TabDrag;
              if (at != null && "tab" in d && d.from === group.id) moveInFolder(group.id, d.tab, at);
              else dropOn(raw, group.id, "center");
            }}
          >
            {inner.map((t, n) => {
              const i = flatIndex(t);
              return renderTab(t, i, innerDropAt === i ? "before" : innerDropAt === innerEnd && n === inner.length - 1 ? "after" : undefined, { within: activeEntry.folder });
            })}
            <button className="icon inner-add" title="추가" aria-label="추가" aria-haspopup="menu" onClick={(e) => addMenu(e.currentTarget, activeEntry.folder)}>
              <Plus size={14} />
            </button>
          </div>
        </div>
      )}
    </>
  );
}
