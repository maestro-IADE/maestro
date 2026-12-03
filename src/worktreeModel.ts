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
