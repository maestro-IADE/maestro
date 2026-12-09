// The sidebar's pure parts (docs/features/ui/side-panels.md): a project's worktree cards (its agents grouped by folder)
// in order and indent, which agents the list shows, a several-agent card's lane, what a row's second line says, and
// the order Ctrl+Shift+↑/↓ walks. No React, no store, no Tauri, so scripts/sidebar-check.ts can test it. Only
// `import type` here (Node runs the tests without a bundler).
import type { Worktree } from "./store";
import type { AttentionItem } from "./attention";
import type { AgentStatus, Repo } from "./types";

// The same folder, whatever the case or slashes: the rule of `samePath` (attention.ts, which the app imports). Copied,
// not imported: Node runs these modules for the tests without a bundler, and one can't import the other.
const norm = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
const samePath = (a: string, b: string) => norm(a) === norm(b);
// util.rs `folder_of`, copied like `norm` above (worktreeModel.ts is the app's copy; scripts/worktree-model-check.ts holds them equal)
const folderOf = (key: string) => {
  const i = key.indexOf("|");
  return i < 0 ? key : key.slice(0, i);
};
const folderKey = (key: string) => norm(folderOf(key));

/** An agent's key in the folded list (`maestro.foldedAgents`): its folder, forward slashes, lower case. */
export const agentKey = norm;

/** How deep a row is drawn: deeper worktrees stay at this indent (their tooltip says how deep they really are). */
export const MAX_DEPTH = 3;

/** The row parts the model reads (a Worktree has them all). */
type RowWt = Pick<Worktree, "path" | "isMaestro" | "workers">;

/** One worktree in a project's list: a folder and the agents working in it. */
export type CardRow<W extends RowWt = Worktree> = {
  /** the folder as a key (`folderKey`): its entry in `maestro.foldedAgents`, its React key */
  key: string;
  /** the folder, as its first agent spells it (else the part of an added agent's key before `|`) */
  folder: string;
  /** the agent whose key is the folder, when it is listed */
  primary?: W;
  /** the folder's listed agents: the first agent first, then the others in list order (never empty) */
  agents: W[];
  /** how many worktrees up it really is (0: nobody leads it) */
  depth: number;
  /** the indent it is drawn at: `depth`, capped at MAX_DEPTH */
  shown: number;
  /** nobody leads it while the project has a Maestro (or it hangs under such a worktree); the sidebar no longer marks it */
  loose: boolean;
};

/**
 * A project's worktrees in hierarchy order, as the canvas arrows draw it: the Maestro's folder first with the
 * worktrees its agents made nested below (depth first), then the ones nobody leads (`loose`, marked only when there is
 * a Maestro) with theirs. Agents sharing a folder share its card: a `--here` helper and an agent the user added sit
 * beside the folder's first agent, not under their maker.
 *
 * `visible` is a parameter, not a filter applied beforehand: who leads whom is read from every agent, so a worktree
 * made by a helper that has since closed stays under that helper's card. A folder with nothing listed is left out and
 * what hangs under it takes its depth.
 */
export function cardRows<W extends RowWt>(wts: W[], visible: (w: W) => boolean = () => true): CardRow<W>[] {
  type Card = { key: string; folder: string; primary?: W; all: W[]; agents: W[] };
  const cards = new Map<string, Card>();
  for (const w of wts) {
    const k = folderKey(w.path);
    let c = cards.get(k);
    if (!c) cards.set(k, (c = { key: k, folder: folderOf(w.path), all: [], agents: [] }));
    const first = norm(w.path) === k;
    if (first) c.folder = w.path;
    if (first) c.all.unshift(w);
    else c.all.push(w);
    if (!visible(w)) continue;
    if (first) {
      c.primary = w;
      c.agents.unshift(w);
    } else c.agents.push(w);
  }
  // the worktrees a card's agents made (hidden agents too): their workers' folders, other than its own
  const kids = (c: Card) => [...new Set(c.all.flatMap((a) => a.workers.map(folderKey)))].filter((k) => k !== c.key && cards.has(k));
  const list = [...cards.values()];
  const led = new Set(list.flatMap(kids));
  const rows: CardRow<W>[] = [];
  const seen = new Set<string>();
  let loose = false;
  const walk = (c: Card, depth: number) => {
    if (seen.has(c.key)) return;
    seen.add(c.key);
    const on = c.agents.length > 0;
    if (on) rows.push({ key: c.key, folder: c.folder, primary: c.primary, agents: c.agents, depth, shown: Math.min(depth, MAX_DEPTH), loose });
    for (const k of kids(c)) walk(cards.get(k)!, on ? depth + 1 : depth);
  };
  list.filter((c) => c.all.some((a) => a.isMaestro)).forEach((c) => walk(c, 0));
  loose = rows.length > 0;
  list.filter((c) => !led.has(c.key)).forEach((c) => walk(c, 0));
  list.forEach((c) => walk(c, 0)); // only reachable through a broken (cyclic) link file
  return rows;
}

/** The rows below row `i` (the worktrees under it, theirs, …): the ones after it that sit deeper, up to the next that doesn't. */
export function subtree<R extends { depth: number }>(rows: R[], i: number): R[] {
  const out: R[] = [];
  for (let j = i + 1; j < rows.length && rows[j].depth > rows[i].depth; j++) out.push(rows[j]);
  return out;
}

/** The worktrees right under row `i` on the list (one level down), what its count chip shows: not the agents inside it. */
export const childCount = <R extends { depth: number }>(rows: R[], i: number) => subtree(rows, i).filter((r) => r.depth === rows[i].depth + 1).length;

/** The rows left on screen when the worktrees in `folded` (their `key`s) have what hangs under them folded away. */
export function visibleRows<R extends { key: string; depth: number }>(rows: R[], folded: string[]): R[] {
  const out: R[] = [];
  let hideBelow = Infinity; // the depth of the folded row whose subtree is being skipped
  for (const r of rows) {
    if (r.depth > hideBelow) continue;
    hideBelow = folded.includes(r.key) ? r.depth : Infinity;
    out.push(r);
  }
  return out;
}

/** The rows the agent at `path` hangs under (its worktree's lead, theirs, … up to depth 0): what has to unfold for it to show. */
export function rowsAbove<R extends { depth: number; agents: { path: string }[] }>(rows: R[], path: string): R[] {
  const i = rows.findIndex((r) => r.agents.some((a) => samePath(a.path, path)));
  const out: R[] = [];
  for (let j = i - 1, d = i < 0 ? 0 : rows[i].depth; j >= 0 && d > 0; j--) {
    if (rows[j].depth < d) {
      out.unshift(rows[j]);
      d = rows[j].depth;
    }
  }
  return out;
}

/** Whether a project's list shows this agent: one with an agent attached (or every worktree, by the setting), and
 *  not a helper that reported and closed, unless it is the one on screen. */
export const isListed = (w: { path: string; adapterId?: string; closed?: boolean }, showBare: boolean, selectedPath: string | null) =>
  (showBare || !!w.adapterId) && (!w.closed || (!!selectedPath && samePath(w.path, selectedPath)));

/** A card's lane when it holds several agents: the most urgent of them, in the terms status.tsx `glyphState` reads. */
export function cardStatus(agents: Array<Pick<Worktree, "status" | "unread" | "adapterId">>): { status: AgentStatus; unread: boolean; noAgent: boolean } {
  const live = agents.filter((a) => !!a.adapterId);
  return {
    status: live.some((a) => a.status === "RUNNING") ? "RUNNING" : live.some((a) => a.status === "IDLE") ? "IDLE" : "TERMINATED",
    unread: live.some((a) => a.unread),
    noAgent: !live.length,
  };
}

/**
 * What a session row's second line shows. In priority order: no agent attached (an outside worktree) > a tool
 * approval ("승인 대기 · <도구>") > a terminal question > the folder trust question ("신뢰 대기") > the Maestro's
 * merge requests ("병합 요청 N") > the normal line (agent logo, branch, PR). How many workers an agent has is its
 * count chip, on the first line (`childCount`).
 */
export type RowMeta = {
  line2: "normal" | "approval" | "tui" | "trust" | "merge" | "noAgent";
  /** approval: the tool it asks about */
  tool?: string;
  /** the merge requests this Maestro asked for (0 for others) */
  mergeCount: number;
};

/**
 * The row's meta from the 확인할 일 list (attention.ts `attentionItems`): an item belongs to the row of its `path`
 * (the asking agent; the Maestro for a merge request). PRs don't change the second line (it shows the PR already).
 */
export function rowMeta(wt: Pick<Worktree, "path" | "isMaestro" | "adapterId">, items: AttentionItem[]): RowMeta {
  const mine = items.filter((i) => samePath(i.path, wt.path));
  const mergeCount = wt.isMaestro ? mine.filter((i) => i.kind === "merge").length : 0;
  const base = { mergeCount };
  if (!wt.adapterId) return { line2: "noAgent", ...base };
  const approval = mine.find((i) => i.kind === "approval");
  if (approval) return { line2: "approval", tool: approval.tool || undefined, ...base };
  if (mine.some((i) => i.kind === "tui")) return { line2: "tui", ...base };
  if (mine.some((i) => i.kind === "trust")) return { line2: "trust", ...base };
  if (mergeCount > 0) return { line2: "merge", ...base };
  return { line2: "normal", ...base };
}

/** The second line's words when it stands for what waits (or the missing agent); null for the normal line. */
export function reasonText(m: RowMeta): string | null {
  switch (m.line2) {
    case "approval":
      return m.tool ? `승인 대기 · ${m.tool}` : "승인 대기";
    case "tui":
      return "터미널 질문";
    case "trust":
      return "신뢰 대기";
    case "merge":
      return `병합 요청 ${m.mergeCount}`;
    case "noAgent":
      return "에이전트 연결 필요";
    default:
      return null;
  }
}

/** What the project list draws: a project on its own, or a group with its projects. */
export type Block<R, G> = { kind: "repo"; repo: R } | { kind: "group"; group: G; repos: R[] };

/**
 * The project list in screen order: projects as listed, except that a group gathers all of its projects where the
 * first of them is listed. Groups with no project left come last. A project whose group isn't known stands alone.
 */
export function sidebarBlocks<R extends { root: string; group?: string | null }, G extends { root: string }>(repos: R[], groups: G[]): Block<R, G>[] {
  const groupOf = (r: R) => (r.group ? groups.find((g) => samePath(g.root, r.group!)) : undefined);
  const out: Block<R, G>[] = [];
  const shown = new Set<G>();
  for (const r of repos) {
    const g = groupOf(r);
    if (!g) out.push({ kind: "repo", repo: r });
    else if (!shown.has(g)) {
      shown.add(g);
      out.push({ kind: "group", group: g, repos: repos.filter((x) => groupOf(x) === g) });
    }
  }
  for (const g of groups) if (!shown.has(g)) out.push({ kind: "group", group: g, repos: [] });
  return out;
}

/** The projects of `blocks` in screen order. */
export const blockRepos = <R, G>(blocks: Block<R, G>[]): R[] => blocks.flatMap((b) => (b.kind === "repo" ? [b.repo] : b.repos));

/**
 * Every agent in sidebar order (projects as listed, each one's worktrees in tree order, a worktree's agents together
 * with the first agent first), leaving out folded projects, the worktrees folded under another (`foldedAgents`,
 * `agentKey`s) and the agents `visible` turns down: the order Ctrl+Shift+↑/↓ walks.
 */
export function flatAgentOrder<W extends RowWt & { root: string }>(repos: Pick<Repo, "root">[], worktrees: W[], folded: string[], foldedAgents: string[] = [], visible?: (w: W) => boolean): string[] {
  return repos
    .filter((r) => !folded.includes(r.root))
    .flatMap((r) => visibleRows(cardRows(worktrees.filter((w) => w.root === r.root), visible), foldedAgents).flatMap((c) => c.agents.map((a) => a.path)));
}

/**
 * The agent one step from `current` in `order` (-1 up, 1 down), or null at either end. With no current agent (or one
 * not in the order: its project is folded) down starts at the first and up at the last.
 */
export function stepPath(order: string[], current: string | null, dir: -1 | 1): string | null {
  if (!order.length) return null;
  const i = current ? order.findIndex((p) => samePath(p, current)) : -1;
  if (i < 0) return dir > 0 ? order[0] : order[order.length - 1];
  return order[i + dir] ?? null;
}
