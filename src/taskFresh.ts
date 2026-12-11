// When the 작업 panel's copy of the task files is read again, so a change from another process (a `maestro task`
// command, another Maestro on the same ~/.maestro, an edit by hand) shows up. Pure, so `npm test` runs it.

/** Reads every root, each once, and resolves when all are put (a failed read keeps the old copy). */
export function rereadAll<F>(roots: Iterable<string>, fetch: (root: string) => Promise<F>, put: (root: string, files: F) => void): Promise<void> {
  return Promise.all(
    [...new Set(roots)].map((root) =>
      fetch(root).then(
        (files) => put(root, files),
        () => {},
      ),
    ),
  ).then(() => {});
}

/**
 * Whether an open 작업 is gone: only when a read made after it was opened (`fresh`) still lacks it. A copy read
 * before the task was made elsewhere must not close it.
 */
export const isGone = (fresh: boolean, found: boolean) => fresh && !found;
