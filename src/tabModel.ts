// A group's tabs in two rows (docs/features/ui/stage-tabs.md): which worktree (folder) a tab belongs to, the top row's
// entries (one per worktree, and each tab no listed worktree owns), a worktree's inner row, and what a group shows as
// tabs open, close and move. `Group.tabs` stays one flat list (workspace.rs is untouched): the two rows are only how
// it is drawn. No React, no store, no Tauri, so scripts/tabs-check.ts can test it. Only `import type` here (Node runs
// the tests without a bundler).
import type { Group, StageTab } from "./store";

// Copied, not imported (worktreeModel.ts `folderOf` / `folderKey`); scripts/tabs-check.ts holds them equal.
const fkey = (p: string): string => p.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
const fof = (key: string): string => {
  const i = key.indexOf("|");
  return i < 0 ? key : key.slice(0, i);
};
const lower = (a: string, b: string | null | undefined) => !!b && a.toLowerCase() === b.toLowerCase();

// ---------- the tab rules ----------

/** folder keys a project lists */
export type Folders = ReadonlySet<string>;
/** every folder `s.worktrees` lists for `root` (bare worktrees too; a project root only when its Lead exists) */
export const knownFolders = (wts: ReadonlyArray<{ folder: string; root: string }>, root: string | null): Set<string> =>
  new Set(root ? wts.filter((w) => w.root === root).map((w) => fkey(w.folder)) : []);

/** The worktree a tab belongs to (a folder key); null = a loose tab (no listed worktree owns it). */
export function folderOfTab(t: StageTab, known: Folders): string | null {
  // an agent's tab and its areas' tabs: the agent's folder (the bar only draws them while the agent is listed)
  if (t.kind === "wt") return fkey(fof(t.path));
  if (t.kind === "file") return known.has(fkey(t.base)) ? fkey(t.base) : null;
  // a terminal: the deepest listed folder it was opened in or under
  const cwd = fkey(t.cwd);
  let best: string | null = null;
  for (const k of known) if ((cwd === k || cwd.startsWith(`${k}/`)) && (best === null || k.length > best.length)) best = k;
  return best;
}

/** A tab's identity as a string (what a window remembers of a worktree's last inner tab). */
export const tabId = (t: StageTab): string =>
  t.kind === "wt" ? `wt:${t.path.toLowerCase()}#${t.zone ?? ""}` : t.kind === "term" ? `term:${t.id}` : `file:${t.base.toLowerCase()}|${t.rel}`;
/** The same tab: an agent's by its key and area, a terminal's by its id, a file's by its folder and path. */
export const sameTab = (a: StageTab, b: StageTab): boolean =>
  a.kind === "wt"
    ? b.kind === "wt" && lower(a.path, b.path) && (a.zone ?? null) === (b.zone ?? null)
    : a.kind === "term"
      ? b.kind === "term" && a.id === b.id
      : b.kind === "file" && lower(a.base, b.base) && a.rel === b.rel;

/** A top-row entry: a folder with its tabs, or one loose tab; `index` = flat index of its first tab. */
export type TopEntry = { folder: string; tabs: StageTab[]; index: number } | { folder: null; tab: StageTab; index: number };
/** The top row: folders and loose tabs, in order of first appearance in the flat list. */
export function topEntries(tabs: StageTab[], known: Folders, visible?: (t: StageTab) => boolean): TopEntry[] {
  const out: TopEntry[] = [];
  const byFolder = new Map<string, StageTab[]>();
  tabs.forEach((t, index) => {
    if (visible && !visible(t)) return;
    const folder = folderOfTab(t, known);
    if (folder === null) return void out.push({ folder, tab: t, index });
    const had = byFolder.get(folder);
    if (had) return void had.push(t);
    const own = [t];
    byFolder.set(folder, own);
    out.push({ folder, tabs: own, index });
  });
  return out;
}
/** A folder's tabs, flat order kept. */
export const folderTabs = (tabs: StageTab[], folder: string, known: Folders, visible?: (t: StageTab) => boolean): StageTab[] =>
  tabs.filter((t) => (!visible || visible(t)) && folderOfTab(t, known) === folder);

/** An agent's own tab (not one of its canvas's areas). */
export const isAgentTab = (t: StageTab): boolean => t.kind === "wt" && !t.zone;
/**
 * The area of a worktree's own tab: its whole canvas. A worktree's tab is an area tab of its folder's first agent
 * (`path`) with this area, so it is told apart from that agent's chat tab (no area) by the same rule as an area's tab.
 */
export const WHOLE = "*";
/**
 * A worktree's terminals dashboard (docs/features/ui/terminal-tab.md "터미널 모음"): what a group's `term` holds while
 * it shows, `dash:` and the folder key. It is no tab of its own: the bar draws a worktree's terminals as one tab.
 */
const DASH = "dash:";
export const dashOf = (folder: string): string => DASH + fkey(folder);
/** The folder key of a dashboard's `term`; null: a terminal's id, or nothing. */
export const dashFolder = (term: string | null | undefined): string | null => (term?.startsWith(DASH) ? term.slice(DASH.length) : null);
/** A worktree's terminal tabs that the bar draws as one 터미널 tab, in their order. */
export const termsOf = (tabs: StageTab[], folder: string, known: Folders): Array<Extract<StageTab, { kind: "term" }>> =>
  tabs.filter((t): t is Extract<StageTab, { kind: "term" }> => t.kind === "term" && folderOfTab(t, known) === folder);

/** A worktree's tab: its whole canvas. */
export const isCanvasTab = (t: StageTab): boolean => t.kind === "wt" && t.zone === WHOLE;
/** The inner row is hidden: exactly one tab and it is an agent tab (a lone zone/file/terminal tab keeps the row). */
export const innerHidden = (tabs: StageTab[]): boolean => tabs.length === 1 && isAgentTab(tabs[0]);
/**
 * The inner tab a folder shows when its top tab is pressed: the remembered one if still there, else its first agent
 * tab (the primary's first), else its first tab; null when it has none.
 */
export function innerToShow(tabs: StageTab[], remembered?: string): StageTab | null {
  const back = remembered ? tabs.find((t) => tabId(t) === remembered) : undefined;
  if (back) return back;
  const agents = tabs.filter(isAgentTab) as Array<Extract<StageTab, { kind: "wt" }>>;
  return agents.find((t) => !t.path.includes("|")) ?? agents[0] ?? tabs[0] ?? null;
}
/**
 * What shows after the tab at flat index `i` closes (`tabs` = the list BEFORE removal), among the tabs `ok` lets show
 * (not hidden in the bar, not closing in the same step): the nearest of the same folder before it, else after it, else
 * the nearest in the flat list before it, else after it, else null.
 */
export function nextAfterClose(tabs: StageTab[], i: number, known: Folders, ok: (t: StageTab) => boolean = () => true): StageTab | null {
  const gone = tabs[i];
  if (!gone) return null;
  const folder = folderOfTab(gone, known);
  const nearest = (fits: (t: StageTab) => boolean) => {
    for (let j = i - 1; j >= 0; j--) if (ok(tabs[j]) && fits(tabs[j])) return tabs[j];
    for (let j = i + 1; j < tabs.length; j++) if (ok(tabs[j]) && fits(tabs[j])) return tabs[j];
    return null;
  };
  return (folder !== null ? nearest((t) => folderOfTab(t, known) === folder) : null) ?? nearest(() => true);
}
/**
 * Which tabs a group's bar draws. `under`, when it has one, is the narrower rule for the agent put under a file or a
 * terminal (`underFor`): a tab the bar draws whose agent is not off. Only that use reads it: a close may still land
 * on an agent that is off, and a worktree's tab may still open on it (the user asked for that agent).
 */
export type Shows = ((t: StageTab) => boolean) & { under?: (t: StageTab) => boolean };
/** `visible` with its `under` rule; `off`: the agent with this key has no process (asleep, or not started yet). */
export const withUnder = (visible: (t: StageTab) => boolean, off: (path: string) => boolean): Shows =>
  Object.assign((t: StageTab) => visible(t), { under: (t: StageTab) => visible(t) && !(t.kind === "wt" && off(t.path)) });

/**
 * The agent to keep under a file/terminal of `folder`: `path` if it already works there, else the folder's first
 * agent tab's path (primary first), else `path` unchanged. `ok`: the agents that may go there. Not one whose tab the
 * bar hides, and not one that is off: the stage mounts the agent under a file or a terminal, and mounting one starts
 * it. So a file or a terminal of a worktree whose agent sleeps opens over whatever was there, as it did before
 * worktrees had tabs.
 */
export function underFor(tabs: StageTab[], folder: string | null, path: string | null, ok: (t: StageTab) => boolean = () => true): string | null {
  if (folder === null || (path && fkey(fof(path)) === folder)) return path;
  const agents = tabs.filter((t): t is Extract<StageTab, { kind: "wt" }> => t.kind === "wt" && !t.zone && fkey(fof(t.path)) === folder && ok(t));
  return (agents.find((t) => !t.path.includes("|")) ?? agents[0])?.path ?? path;
}
/** `list` with `block` (already in it or not) placed together, pinned, before position `index` of the list as it was. */
export function placeBlockAt(list: StageTab[], block: StageTab[], index: number): StageTab[] {
  const moved = (t: StageTab) => block.some((b) => sameTab(b, t));
  const rest = list.filter((t) => !moved(t));
  const at = index - list.slice(0, index).filter(moved).length;
  // (a tab the list has already keeps what the list knows of it, like its full screen / canvas choice)
  const placed = block.map((b) => ({ ...(list.find((t) => sameTab(t, b)) ?? b), preview: false }));
  return [...rest.slice(0, at), ...placed, ...rest.slice(at)];
}
/**
 * `list` with `tab` moved among its own folder's tabs, before the one at flat position `index` (past the folder's
 * last: at their end), pinned like any dragged tab. Only the places the folder's tabs already hold are used: tabs of
 * several worktrees sit mixed in the flat list (in the order they were opened), and a worktree's place in the top row
 * is its first tab's, so moving that one past another worktree's tab would move the worktree's own tab along the top
 * row. Null: `tab` is loose or not in the list.
 */
export function placeInFolder(list: StageTab[], tab: StageTab, index: number, known: Folders): StageTab[] | null {
  const folder = folderOfTab(tab, known);
  if (folder === null) return null;
  const slots = list.flatMap((t, j) => (folderOfTab(t, known) === folder ? [j] : []));
  const own = slots.map((j) => list[j]);
  const i = own.findIndex((t) => sameTab(t, tab));
  if (i < 0) return null;
  const rest = own.filter((_, k) => k !== i);
  // (its new place among the others: after those that sit before `index`)
  const at = slots.filter((j, k) => k !== i && j < index).length;
  const order = [...rest.slice(0, at), { ...own[i], preview: false }, ...rest.slice(at)];
  const out = [...list];
  slots.forEach((j, k) => (out[j] = order[k]));
  return out;
}
/** Flat index right after a folder's last tab (a drop at the end of its inner row). */
export function folderEnd(tabs: StageTab[], folder: string, known: Folders): number {
  for (let j = tabs.length - 1; j >= 0; j--) if (folderOfTab(tabs[j], known) === folder) return j + 1;
  return tabs.length;
}
/** The agent a worktree tab's icon shows: the most urgent (waiting > RUNNING > unread), null when none asks for a look. */
export function pickUrgent<W extends { path: string; status: string; unread: boolean }>(agents: W[], waiting: (path: string) => boolean): W | null {
  return agents.find((a) => waiting(a.path)) ?? agents.find((a) => a.status === "RUNNING") ?? agents.find((a) => a.unread) ?? null;
}

// ---------- what a group shows ----------

type Shown = Pick<Group, "tabs" | "path" | "editor" | "zone" | "term">;

/**
 * The space a group is in (docs/features/ui/stage-tabs.md): a worktree's (its folder key) or the project's (null).
 * The project's map on screen: the project's. A worktree's chat, file, terminal or area: that worktree's. A worktree's
 * canvas: that worktree's when the group went into its space (`space`: the sidebar's worktree row, its main tab),
 * else the project's (one of the project's worktree tabs).
 */
export function spaceOf(g: Shown & { space?: string | null }, known: Folders): string | null {
  const a = activeTab(groupView(g));
  if (!a) return null;
  const t = a.kind === "term" ? (g.tabs.find((x) => sameTab(x, a)) ?? a) : a;
  const f = folderOfTab(t, known);
  if (t.kind === "wt" && t.zone === WHOLE) return f !== null && g.space === f ? f : null;
  return f;
}
type View = { editor: Group["editor"]; selectedPath: string | null; zone?: string | null; term?: string | null };
const NONE: Folders = new Set();

/**
 * The tab on screen: the terminal's, else the open file's, else the selected worktree's; null = the project's own. (A
 * terminal comes back with only its id: enough to tell which tab it is. A terminals dashboard comes back as a terminal
 * of its folder, so the space and the agent under it are that worktree's.)
 */
export const activeTab = (s: View): StageTab | null =>
  s.term
    ? { kind: "term", id: s.term, cwd: dashFolder(s.term) ?? "", name: "" }
    : s.editor
      ? { kind: "file", ...s.editor }
      : s.selectedPath
        ? { kind: "wt", path: s.selectedPath, ...(s.zone ? { zone: s.zone } : {}) }
        : null;
export const isActiveTab = (t: StageTab, s: View) => {
  const a = activeTab(s);
  return !!a && sameTab(t, a);
};
export const groupView = (g: Pick<Group, "path" | "editor" | "zone" | "term">) => ({ editor: g.editor, selectedPath: g.path, zone: g.zone ?? null, term: g.term ?? null });

/**
 * A group's tabs after opening `tab`. Already open: it stays where it is (a file's edit/diff mode is updated),
 * and stays a preview only if this open is one too. New: pinned at the end, or as the preview, which takes the
 * old preview's place.
 */
export const withTab = (list: StageTab[], tab: StageTab, pin: boolean): StageTab[] => {
  const i = list.findIndex((t) => sameTab(t, tab));
  // (a worktree tab keeps its own full screen / canvas choice)
  if (i >= 0) return list.map((t, j) => (j === i ? { ...tab, ...(t.kind === "wt" && t.layout ? { layout: t.layout } : {}), preview: !!t.preview && !pin } : t));
  const next = { ...tab, preview: !pin };
  const p = pin ? -1 : list.findIndex((t) => t.preview);
  return p < 0 ? [...list, next] : list.map((t, j) => (j === p ? next : t));
};

/**
 * What a group shows once `tab` opens in it. An agent's tab: that agent. A file or a terminal goes over the stage, and
 * the agent under it stays inside the tab's worktree (`underFor`): the top row, the sidebar and the right panel then
 * name the same worktree. An agent that is off is not moved there (`visible.under`): what was under stays. With no
 * `known` folders nothing moves under it.
 */
export function showing<G extends Shown>(g: G, tab: StageTab, known: Folders = NONE, visible?: Shows): G {
  if (tab.kind === "wt") return { ...g, path: tab.path, editor: null, term: null, zone: tab.zone ?? null };
  const path = underFor(g.tabs, folderOfTab(tab, known), g.path, visible?.under ?? visible);
  // (the area on screen was the old agent's canvas's)
  const under = path === g.path ? {} : { path, zone: null };
  return tab.kind === "term"
    ? { ...g, ...under, term: tab.id, editor: null }
    : { ...g, ...under, term: null, editor: { base: tab.base, rel: tab.rel, diff: tab.diff, ...(tab.against ? { against: tab.against } : {}) } };
}

/**
 * `g` without the tabs in `gone` (hidden ones too). The tab on screen stays: only the list changes. It went: the
 * nearest tab that may show (`nextAfterClose`: `visible` and not in `gone`) is shown instead; none: the project.
 */
export function withoutTabs<G extends Shown>(g: G, gone: StageTab[], known: Folders = NONE, visible?: Shows): G {
  const going = (t: StageTab) => gone.some((x) => sameTab(x, t));
  if (!g.tabs.some(going)) return g;
  const tabs = g.tabs.filter((t) => !going(t));
  const on = activeTab(groupView(g));
  const i = on ? g.tabs.findIndex((t) => sameTab(t, on)) : -1;
  if (i < 0 || !going(g.tabs[i])) return { ...g, tabs };
  const next = nextAfterClose(g.tabs, i, known, (t) => !going(t) && (!visible || visible(t)));
  return next ? showing({ ...g, tabs }, next, known, visible) : { ...g, tabs, path: null, editor: null, zone: null, term: null };
}

/**
 * One tab closed or moved away. It was the last tab of its worktree the bar draws: the worktree's hidden tabs (a
 * helper that reported and closed) go with it, as they do when a worktree's own tab closes. Left behind they would
 * keep a split pane or a pop-out window open with nothing in it. A closed helper's tab that is on screen counts as
 * drawn (`visible` alone does not know what is on screen): closing the tab beside it must not take it away.
 */
export function withoutTab<G extends Shown>(g: G, tab: StageTab, known: Folders = NONE, visible?: Shows): G {
  const folder = folderOfTab(tab, known);
  const drawn = (t: StageTab) => !visible || visible(t) || isActiveTab(t, groupView(g));
  const rest = folder === null ? [] : folderTabs(g.tabs, folder, known).filter((t) => !sameTab(t, tab));
  return withoutTabs(g, rest.some(drawn) ? [tab] : [tab, ...rest], known, visible);
}

/**
 * A worktree tab closed: `withoutTabs` for every tab of `folder` (hidden ones too); then an agent of that folder no
 * longer stays under what is left (a file of another folder was on screen over it).
 */
export function withoutFolder<G extends Shown>(g: G, folder: string, known: Folders, visible?: Shows): G {
  const left = withoutTabs(g, folderTabs(g.tabs, folder, known), known, visible);
  return left.path && fkey(fof(left.path)) === folder ? { ...left, path: null, zone: null } : left;
}

/**
 * 다른 탭 닫기 on a worktree tab: only `folder`'s tabs stay (loose ones go too). The tab on screen stays when it is the
 * folder's; else the folder's `innerToShow` (`remembered` first, never a hidden tab). An agent whose tab went is not
 * kept under what is left.
 */
export function keepFolder<G extends Shown>(g: G, folder: string, known: Folders, remembered?: string, visible?: Shows): G {
  const tabs = folderTabs(g.tabs, folder, known);
  const lost = !!g.path && !tabs.some((t) => t.kind === "wt" && lower(t.path, g.path));
  const kept: G = { ...g, tabs, ...(lost ? { path: null, zone: null } : {}) };
  const on = activeTab(groupView(g));
  const show = (on && tabs.find((t) => sameTab(t, on))) ?? innerToShow(visible ? tabs.filter(visible) : tabs, remembered);
  return show ? showing(kept, show, known, visible) : { ...kept, path: null, editor: null, zone: null, term: null };
}

/**
 * A worktree's tabs joining `g` together (dropped on its bar, a new group, a new window): pinned; at `index` of the
 * list as it was (`placeBlockAt`) or, with none, each where `withTab` puts it; then `shown` is on screen.
 */
export function withBlock<G extends Shown>(g: G, block: StageTab[], shown: StageTab | null, known: Folders, index?: number, visible?: Shows): G {
  const tabs = index == null ? block.reduce((acc, t) => withTab(acc, t, true), g.tabs) : placeBlockAt(g.tabs, block, index);
  const next: G = { ...g, tabs };
  return shown ? showing(next, shown, known, visible) : next;
}
