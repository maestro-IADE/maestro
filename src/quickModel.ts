// 빠른 이동 (Ctrl+K, docs/features/ui/quick-switch.md): which items match what was typed, best first. Pure: no React,
// no store, so scripts/quick-check.ts can test it. The palette that builds the items and draws them is QuickSwitch.tsx.

export type QuickKind = "agent" | "project" | "action";

/** One thing the palette can go to or do. `label` is what the row shows; `keywords` are also searched, below it. */
export type QuickItem = { id: string; kind: QuickKind; label: string; keywords?: readonly string[] };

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
export type QuickSection<T> = { id: string; title: string; rows: T[] };

/** How many recent agents 전체 leads with before anything is typed. */
export const RECENT_LIMIT = 3;

/**
 * The sections a tab shows. Nothing typed: 전체 is the recent agents (`recent`, latest first, ids of agent items; the
 * one on screen left out by the caller) then the actions; 에이전트 every agent then every project; 동작 every action.
 * Typed: each kind ranked on its own, the kinds ordered by their best match (ties keep agents, projects, actions).
 * Empty sections are left out; each has at most `limit` rows. 파일 has none here (its rows are files, not items).
 */
export function quickSections<T extends QuickItem>(items: readonly T[], q: string, tab: QuickTab, recent: readonly string[] = [], limit = Infinity): QuickSection<T>[] {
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
      out = [{ id: "recent", title: "최근", rows }, { id: "action", title: "동작", rows: of("action").slice(0, limit) }];
    } else out = kinds.map((k) => ({ id: k.id, title: k.title, rows: of(k.id).slice(0, limit) }));
  } else {
    const best = (rows: T[]) => (rows.length ? quickScore(rows[0], q) : 0);
    out = kinds
      .map((k, i) => ({ i, sec: { id: k.id, title: k.title, rows: rankQuick(of(k.id), q, limit) } }))
      .sort((a, b) => best(b.sec.rows) - best(a.sec.rows) || a.i - b.i)
      .map((x) => x.sec);
  }
  return out.filter((sec) => sec.rows.length > 0);
}

/** `recent` with `id` moved to the front (latest first), at most `keep` long. */
export const pushRecent = (recent: readonly string[], id: string, keep = 20): string[] => [id, ...recent.filter((r) => r !== id)].slice(0, keep);
