// The worktree as the container of its agents (docs/features/orchestration/same-folder-workers.md): which folder an
// agent's key works in, and the agents of one folder. A folder's first agent is keyed by the folder itself; the ones
// beside it (`--here` helpers, agents the user added) are `<folder>|<slug>`. No React, no store, no Tauri, so
// scripts/worktree-model-check.ts can test it. Only `import type` here (Node runs the tests without a bundler).
import type { Worktree } from "./store";

// Copied, not imported (attention.ts `normPath` / `samePath`): Node runs this module for the tests without a bundler.
const norm = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
const same = (a: string, b: string) => norm(a) === norm(b);

/** The folder an agent's key works in (util.rs `folder_of`): the key itself, or the part before the first `|`. */
export const folderOf = (key: string) => {
  const i = key.indexOf("|");
  return i < 0 ? key : key.slice(0, i);
};

/** A worktree's key: its folder, forward slashes, no trailing slash, lower case. Takes an agent key or a folder. */
export const folderKey = (key: string) => norm(folderOf(key));

/** The folder's first agent: its key is the folder. */
export const isPrimaryKey = (key: string) => !key.includes("|");

/** The parts of an agent these rules read (a Worktree has them all). */
type A = Pick<Worktree, "path" | "folder">;

/** The agents working in `folder`, the primary first, then list order. */
export function agentsIn<W extends A>(all: W[], folder: string): W[] {
  const inside = all.filter((w) => same(w.folder, folder));
  return [...inside.filter((w) => isPrimaryKey(w.path)), ...inside.filter((w) => !isPrimaryKey(w.path))];
}

/** The agent whose key is `folder`. */
export const primaryOf = <W extends A>(all: W[], folder: string): W | undefined => all.find((w) => isPrimaryKey(w.path) && same(w.path, folder));

/** `agentsIn` without the helpers that reported and closed. */
export const visibleIn = <W extends A & { closed?: boolean }>(all: W[], folder: string): W[] => agentsIn(all, folder).filter((w) => !w.closed);

/**
 * Whether a merge request or a PR record shows as a card on agent `path`'s block:
 * - on the agent that asked for it (a Lead: `maestroPath`);
 * - one the user asked for of a worktree itself (the 변경 panel, 병합·PR 요청: recorded with the folder as both ends):
 *   on every agent of that folder, so it is decided from whichever of them is on screen;
 * - a PR whose Lead was discarded (`maestroPath` empty): on every agent of its worktree.
 * A Lead's request for another folder shows on the Lead alone.
 */
export const requestShowsOn = (maestroPath: string | null | undefined, workerPath: string, path: string): boolean =>
  same(maestroPath ?? "", path) || ((!maestroPath || same(maestroPath, workerPath)) && same(workerPath, folderOf(path)));

/**
 * The agent a diff's line comments belong to and are sent to, for a file of folder `base`: the agent on screen under
 * it (`under`, its group's) when that one works in the folder, else the folder's first agent. So with an agent the
 * user added on screen, the notes on its changes go to it and not to the folder's first agent.
 */
export const commentAgent = (base: string, under: string | null) => (under && folderKey(under) === folderKey(base) ? under : base);

/**
 * The other agents working in `path`'s folder, for the strip and `@`: not closed, not `path` itself, not one of
 * `path`'s own workers (those are worker chips already); the primary first, then list order. An agent alone in its
 * folder has none, and one whose only company is its own `--here` helpers has none either.
 */
export function mates<W extends Pick<Worktree, "path" | "folder" | "workers" | "closed">>(wts: W[], path: string): W[] {
  const me = wts.find((w) => same(w.path, path));
  const mine = me?.workers ?? [];
  return visibleIn(wts, me?.folder ?? folderOf(path)).filter((w) => !same(w.path, path) && !mine.some((k) => same(k, w.path)));
}

// ---- The hub canvas and the project map (docs/features/canvas/two-level-canvas.md): one card per worktree, the
// agents of the folder as rows inside it. Everything here goes by the FOLDER of an agent's key (`cardKeyOf`), never
// by what is drawn, so the cards, the tree, the lines and the saved edges agree for every kind of `|` agent: one that
// is open (a row), one that reported and closed (in no row) and one that left the list.

/** The parts of an agent the card rules read (a Worktree has them all). */
type C = Pick<Worktree, "path" | "folder" | "workers" | "isMaestro" | "here" | "closed">;

/**
 * One card per worktree, under its first agent. `agents` = the rows inside: every agent of the folder that is not
 * closed, the first agent first, then list order, when there is more than one of them; `[]` when there is one (the
 * card is then the card it always was). A `|` agent whose folder has no first agent in the list gets a card of its own.
 */
export type Card<W> = { primary: W; agents: W[] };

/** The rows of the card under the agent keyed `key` (`Card.agents`); none for a key that has no card of its own. */
export function cardAgents<W extends C>(wts: W[], key: string): W[] {
  const p = wts.find((w) => same(w.path, key));
  if (!p || !isPrimaryKey(p.path)) return [];
  const beside = wts.filter((w) => !isPrimaryKey(w.path) && !w.closed && folderKey(w.path) === folderKey(p.path));
  return beside.length ? [p, ...beside] : [];
}

/** The cards of `wts`, in list order: one per agent that is its own card (`cardKeyOf`), with its rows. */
export function cardsOf<W extends C>(wts: W[]): Card<W>[] {
  return wts.filter((w) => same(cardKeyOf(wts, w.path), w.path)).map((w) => ({ primary: w, agents: cardAgents(wts, w.path) }));
}

/**
 * The card an agent key belongs to, BY FOLDER, not by what is drawn: the path (in the list's spelling) of the listed
 * agent whose key is `folderOf(key)`, closed or not, whatever `key`'s own state (open, closed, not in the list);
 * `key` itself when the list has no such agent.
 */
export function cardKeyOf<W extends C>(wts: W[], key: string): string {
  return primaryOf(wts, folderOf(key))?.path ?? key;
}

/**
 * The folder keys above `key`'s folder: the folders of the agents that lead any agent of it, and theirs (never the
 * folder itself; a helper led from inside its own folder adds nothing). An agent the user added may lead a worktree,
 * so "who is above whom" is asked between folders: a line that would make two worktrees lead each other is refused
 * (util.rs `relink` does the same in the backend).
 */
export function foldersAbove<W extends C>(wts: W[], key: string): Set<string> {
  const start = folderKey(key);
  const out = new Set<string>();
  for (const queue = [start]; queue.length; ) {
    const f = queue.pop()!;
    for (const lead of wts) {
      const lf = folderKey(lead.path);
      if (lf === start || out.has(lf) || !lead.workers.some((k) => folderKey(k) === f)) continue;
      out.add(lf);
      queue.push(lf);
    }
  }
  return out;
}

/** Each listed worker of `w`, as the list spells it (a key that left the list leads nowhere). */
const workersOf = <W extends C>(wts: W[], w: W): W[] => w.workers.flatMap((k) => wts.find((c) => same(c.path, k)) ?? []);

/**
 * The first agents, each with `workers` replaced by the card keys of the workers of every agent in its folder,
 * without itself and without duplicates: what the tree layout reads.
 */
export function cardTree<W extends C>(wts: W[]): W[] {
  return cardsOf(wts).map(({ primary }) => {
    const kids: string[] = [];
    for (const a of wts) {
      if (!same(cardKeyOf(wts, a.path), primary.path)) continue;
      for (const child of workersOf(wts, a)) {
        const k = cardKeyOf(wts, child.path);
        if (!same(k, primary.path) && !kids.some((x) => same(x, k))) kids.push(k);
      }
    }
    return { ...primary, workers: kids };
  });
}

export type OrchLine = { id: string; parent: string; child: string; from: string; to: string };
/**
 * One line per parent/worker pair whose cards differ: id `<parent key>><child key>` in the list's spellings, `from` /
 * `to` are card keys. A helper in its maker's worktree, open or closed, is inside its maker's card: no line.
 */
export function orchLines<W extends C>(wts: W[]): OrchLine[] {
  return wts.flatMap((w) =>
    workersOf(wts, w).flatMap((child) => {
      const from = cardKeyOf(wts, w.path), to = cardKeyOf(wts, child.path);
      return same(from, to) ? [] : [{ id: `${w.path}>${child.path}`, parent: w.path, child: child.path, from, to }];
    }),
  );
}

/**
 * Saved edges whose end is `card_<a `|` key>` moved to that agent's card: id, handles and data kept; a
 * `command_pipe` whose target moved gets `data.agent = <old key>` (the prompt still goes to that agent); an edge that
 * becomes a self loop is dropped. The same array when nothing changed; `cardKey` returning null leaves an edge alone
 * (agents not loaded yet).
 */
export function repoint<E extends { id: string; source: string; target: string; data?: { kind?: string; agent?: string } }>(edges: E[], cardKey: (agentKey: string) => string | null): E[] {
  const moved = (id: string) => {
    const key = id.startsWith("card_") ? id.slice(5) : "";
    const card = key && !isPrimaryKey(key) ? cardKey(key) : null;
    return card === null || card === key ? id : `card_${card}`;
  };
  let changed = false;
  const out: E[] = [];
  for (const e of edges) {
    const source = moved(e.source), target = moved(e.target);
    if (source === e.source && target === e.target) {
      out.push(e);
      continue;
    }
    changed = true;
    if (source === target) continue;
    const data = e.data?.kind === "command_pipe" && target !== e.target ? { ...e.data, agent: e.target.slice(5) } : e.data;
    out.push({ ...e, source, target, data });
  }
  return changed ? out : edges;
}
