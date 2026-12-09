// 빠른 이동 (Ctrl+K, docs/features/ui/quick-switch.md): which items match what was typed, best first. Pure: no React,
// no store, so scripts/quick-check.ts can test it. The palette that builds the items and draws them is QuickSwitch.tsx.

export type QuickKind = "agent" | "project" | "action";

/**
 * One thing the palette can go to or do. `label` is what the row shows; `keywords` are also searched, below it.
 * `parent`: the folder row it sits in while nothing is typed (an agent in its project, "새 에이전트 · X" in
 * "새 에이전트"). `folderOnly`: a row that is only a folder (nothing to run), left out once something is typed.
 */
export type QuickItem = { id: string; kind: QuickKind; label: string; keywords?: readonly string[]; parent?: string; folderOnly?: true };

/** A row as drawn: in a folder (`depth` 1) or not; `open` only on a folder row (true: its rows are shown under it). */
export type QuickRow<T> = { item: T; depth: 0 | 1; open?: boolean };

/** Lower case, runs of white space as one space, no space at either end. */
export const normQuery = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();

// what may come before a word: a space or the punctuation of names, branches and paths
const SEP = /[\s\-_/.·:#()[\]]/;

/** How `term` sits in `text` (both normalized): 4 the whole of it, 3 at its start, 2 at a word's start, 1 inside, 0 not at all. */
export function matchTier(text: string, term: string): number {
  if (!term) return 0;
  if (text === term) return 4;
  if (text.startsWith(term)) return 3;
  let best = 0;
  for (let i = text.indexOf(term, 1); i > 0; i = text.indexOf(term, i + 1)) {
    if (SEP.test(text[i - 1])) return 2;
    best = 1;
  }
  return best;
}

/**
 * How well `item` matches the query, 0 for not at all. The whole query found in the label wins (110..140, by how it
 * sits there). Otherwise every word of the query has to be found, in the label (5..8) or a keyword (1..4); the score
 * is their average, so it stays under any whole-query match.
 */
export function quickScore(item: QuickItem, q: string): number {
  const query = normQuery(q);
  if (!query) return 0;
  const label = normQuery(item.label);
  const phrase = matchTier(label, query);
  if (phrase) return 100 + phrase * 10;
  const keys = (item.keywords ?? []).map(normQuery);
  const words = query.split(" ");
  let total = 0;
  for (const w of words) {
    const inLabel = matchTier(label, w);
    const s = inLabel ? inLabel + 4 : Math.max(0, ...keys.map((k) => matchTier(k, w)));
    if (!s) return 0;
    total += s;
  }
  return total / words.length;
}

/**
 * The items that match `q`, best first: a match at the start beats one at a word's start, which beats one inside a
 * word; equal scores keep the items' own order (agents in sidebar order, then projects, then actions). An empty
 * query keeps every item in that order. At most `limit`.
 */
export function rankQuick<T extends QuickItem>(items: readonly T[], q: string, limit = Infinity): T[] {
  if (!normQuery(q)) return items.slice(0, limit);
  return items
    .map((it, i) => ({ it, i, s: quickScore(it, q) }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s || a.i - b.i)
    .slice(0, limit)
    .map((x) => x.it);
}

/** The highlighted row after ↑ (-1) or ↓ (1) among `n`: round from either end; -1 when there are none. */
export function moveHot(i: number, n: number, dir: -1 | 1): number {
  if (n <= 0) return -1;
  if (i < 0 || i >= n) return dir > 0 ? 0 : n - 1;
  return (i + dir + n) % n;
}

/** The palette's tabs, in the order Tab walks them: 전체 mixes agents, projects and actions, the others list one kind;
 * 파일 is the files of the right panel's folder (Ctrl+P opens the palette on it), ranked by fileFindModel.ts. */
export type QuickTab = "all" | "agents" | "actions" | "files";
export const QUICK_TABS: readonly QuickTab[] = ["all", "agents", "actions", "files"];

/** The tab after (1) or before (-1) `tab`, round from either end. */
export const rotateTab = (tab: QuickTab, dir: -1 | 1): QuickTab => QUICK_TABS[(QUICK_TABS.indexOf(tab) + dir + QUICK_TABS.length) % QUICK_TABS.length];

/** A titled run of rows. */
export type QuickSection<T> = { id: string; title: string; rows: QuickRow<T>[] };

/**
 * `items` as folders: an item with rows of its own (items whose `parent` is it) is a folder row, its rows right under
 * it while `open` has it. A folder of one row, if it is only a folder, gives way to that row. A row whose folder is not
 * among `items` stands on its own; so does an item that is only a folder and has no rows.
 */
export function foldRows<T extends QuickItem>(items: readonly T[], open: ReadonlySet<string>): QuickRow<T>[] {
  const ids = new Set(items.map((it) => it.id));
  const kids = new Map<string, T[]>();
  for (const it of items) if (it.parent && ids.has(it.parent)) kids.set(it.parent, [...(kids.get(it.parent) ?? []), it]);
  const out: QuickRow<T>[] = [];
  for (const it of items) {
    if (it.parent && ids.has(it.parent)) continue;
    const rows = kids.get(it.id) ?? [];
    if (!rows.length) {
      if (!it.folderOnly) out.push({ item: it, depth: 0 });
    } else if (rows.length === 1 && it.folderOnly) out.push({ item: rows[0], depth: 0 });
    else {
      const on = open.has(it.id);
      out.push({ item: it, depth: 0, open: on });
      if (on) out.push(...rows.map((r): QuickRow<T> => ({ item: r, depth: 1 })));
    }
  }
  return out;
}

/** How many recent agents 전체 leads with before anything is typed. */
export const RECENT_LIMIT = 3;

/**
 * The sections a tab shows. Nothing typed: 전체 is the recent agents (`recent`, latest first, ids of agent items; the
 * one on screen left out by the caller) then the actions in folders; 에이전트 the projects as folders of their agents;
 * 동작 the actions in folders (`open`: the folders shown open, foldRows). Typed: no folders, each kind ranked on its
 * own (folder-only rows left out), the kinds ordered by their best match (ties keep agents, projects, actions).
 * Empty sections are left out; each has at most `limit` rows. 파일 has none here (its rows are files, not items).
 */
export function quickSections<T extends QuickItem>(items: readonly T[], q: string, tab: QuickTab, recent: readonly string[] = [], limit = Infinity, open: ReadonlySet<string> = new Set()): QuickSection<T>[] {
  const flat = (rows: readonly T[]): QuickRow<T>[] => rows.map((item) => ({ item, depth: 0 }));
  const of = (kind: QuickKind) => items.filter((it) => it.kind === kind);
  const kinds: { id: QuickKind; title: string }[] = [
    { id: "agent", title: "에이전트" },
    { id: "project", title: "프로젝트" },
    { id: "action", title: "동작" },
  ].filter((k) => tab === "all" || (tab === "agents" ? k.id !== "action" : tab === "actions" && k.id === "action")) as { id: QuickKind; title: string }[];
  let out: QuickSection<T>[];
  if (!normQuery(q)) {
    if (tab === "all") {
      const byId = new Map(items.map((it) => [it.id, it]));
      const rows = recent.map((id) => byId.get(id)).filter((it): it is T => !!it && it.kind === "agent").slice(0, RECENT_LIMIT);
      out = [{ id: "recent", title: "최근", rows: flat(rows) }, { id: "action", title: "동작", rows: foldRows(of("action"), open).slice(0, limit) }];
    } else if (tab === "agents") {
      out = [{ id: "project", title: "프로젝트", rows: foldRows(items.filter((it) => it.kind !== "action"), open).slice(0, limit) }];
    } else out = tab === "actions" ? [{ id: "action", title: "동작", rows: foldRows(of("action"), open).slice(0, limit) }] : [];
  } else {
    const best = (rows: QuickRow<T>[]) => (rows.length ? quickScore(rows[0].item, q) : 0);
    out = kinds
      .map((k, i) => ({ i, sec: { id: k.id, title: k.title, rows: flat(rankQuick(of(k.id).filter((it) => !it.folderOnly), q, limit)) } }))
      .sort((a, b) => best(b.sec.rows) - best(a.sec.rows) || a.i - b.i)
      .map((x) => x.sec);
  }
  return out.filter((sec) => sec.rows.length > 0);
}

/** `recent` with `id` moved to the front (latest first), at most `keep` long. */
export const pushRecent = (recent: readonly string[], id: string, keep = 20): string[] => [id, ...recent.filter((r) => r !== id)].slice(0, keep);
