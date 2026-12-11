// When the 작업 panel's copy of the task files is read again, so a change from another process (a `maestro task`
// command, another Maestro on the same ~/.maestro, an edit by hand) shows up. Pure, so `npm test` runs it.

/** A task file as listed; `unreadable` (corrupt, or written by a newer Maestro) has no agent we can trust. */
export type Listed = { agent: string; unreadable?: boolean };

/**
 * A fresh list over the old copy. `whole`: every file was read, so a task missing from it is really gone. With an
 * unreadable file we can't tell whose it was, so every agent the fresh list lacks keeps its old copy.
 */
export function mergeRead<F extends Listed>(old: readonly F[] | undefined, fresh: readonly F[]): { files: F[]; whole: boolean } {
  const ok = fresh.filter((f) => !f.unreadable);
  if (ok.length === fresh.length) return { files: ok, whole: true };
  const have = new Set(ok.map((f) => f.agent));
  return { files: [...ok, ...(old ?? []).filter((f) => !have.has(f.agent))], whole: false };
}

/**
 * Reads every root, each once; resolves to whether each was read whole. A failed read keeps the old copy and
 * counts as not whole.
 */
export async function rereadAll<F extends Listed>(
  roots: Iterable<string>,
  fetch: (root: string) => Promise<F[]>,
  old: (root: string) => readonly F[] | undefined,
  put: (root: string, files: F[], read: ReadInfo) => void,
): Promise<Map<string, boolean>> {
  const out = new Map<string, boolean>();
  await Promise.all(
    [...new Set(roots)].map((root) =>
      fetch(root).then(
        (list) => {
          const { files, whole } = mergeRead(old(root), list);
          put(root, files, { whole, agents: list.filter((f) => !f.unreadable).map((f) => keyOf(f.agent)) });
          out.set(root, whole);
        },
        () => {
          // no copy yet: an empty one, so the board and the panel stop waiting (and close nothing: no agent vouched)
          put(root, [...(old(root) ?? [])], { whole: false, agents: [] });
          out.set(root, false);
        },
      ),
    ),
  );
  return out;
}

/** An agent key as compared (slashes, case, a trailing `/`). */
export const keyOf = (path: string) => path.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();

/** What the latest read of a project could vouch for: all of it (`whole`), or these agents' files (keys, `keyOf`). */
export type ReadInfo = { whole: boolean; agents: string[] };

/**
 * Whether an open 작업 is gone: only when a read made since it was opened (`read`, undefined before one finished)
 * read its agent's file and the task isn't in it. A stale copy, a failed read, or that agent's file being unreadable
 * must not close it; another agent's broken file doesn't keep it open.
 */
export const isGone = (read: ReadInfo | undefined, agent: string, found: boolean) =>
  !found && !!read && (read.whole || read.agents.includes(keyOf(agent)));

/** Roots due for a read on window focus: not read on focus in the last `gap` ms (alt-tab shouldn't spawn git N times). */
export function dueOnFocus(roots: Iterable<string>, last: Map<string, number>, now: number, gap = 30_000): string[] {
  const due = [...roots].filter((r) => now - (last.get(r) ?? -Infinity) >= gap);
  due.forEach((r) => last.set(r, now));
  return due;
}

/** Which projects are on screen now: each view holds its root while mounted; the focus re-read reads only these. */
export function makeOnScreen() {
  const n = new Map<string, number>();
  return {
    hold(root: string): () => void {
      n.set(root, (n.get(root) ?? 0) + 1);
      let done = false;
      return () => {
        if (done) return;
        done = true;
        const left = (n.get(root) ?? 1) - 1;
        if (left > 0) n.set(root, left);
        else n.delete(root);
      };
    },
    roots: () => [...n.keys()],
  };
}
