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
  put: (root: string, files: F[]) => void,
): Promise<Map<string, boolean>> {
  const out = new Map<string, boolean>();
  await Promise.all(
    [...new Set(roots)].map((root) =>
      fetch(root).then(
        (list) => {
          const { files, whole } = mergeRead(old(root), list);
          put(root, files);
          out.set(root, whole);
        },
        () => void out.set(root, false),
      ),
    ),
  );
  return out;
}

/**
 * Whether an open 작업 is gone: only when a whole read made after it was opened (`fresh`) still lacks it. A copy read
 * before the task was made elsewhere, a failed read or one with an unreadable file must not close it.
 */
export const isGone = (fresh: boolean, found: boolean) => fresh && !found;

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
