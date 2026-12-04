// `@이름` in the chat box (docs/features/orchestration/same-folder-workers.md "에이전트 목록과 @멘션"): a message that
// starts with a worker's name goes to that worker instead of the agent whose box it is, and so does one that starts
// with the name of another agent of the worktree. Names may hold spaces, so a name is matched whole against the ones
// `@` can name (the longest that fits), never cut at the first space.

export type Named = { name: string; path: string };

const lower = (s: string) => s.toLocaleLowerCase();

/**
 * Who `@` can name: the workers first, then the other agents of the worktree; a later entry whose name is already
 * taken (whatever the case) is left out, so a name means one agent.
 */
export function mentionTargets(workers: Named[], mates: Named[]): Named[] {
  const out: Named[] = [];
  for (const w of [...workers, ...mates]) if (!out.some((o) => lower(o.name) === lower(w.name))) out.push(w);
  return out;
}

/**
 * `@name rest` at the start of `text` for one of `workers` (case-insensitive, the longest name that fits, followed by
 * white space or nothing): that worker and the rest, trimmed. null: no worker is named.
 */
export function mentionOf(text: string, workers: Named[]): { to: Named; text: string } | null {
  if (!text.startsWith("@")) return null;
  const body = text.slice(1);
  const hit = [...workers]
    .sort((a, b) => b.name.length - a.name.length)
    .find((w) => w.name && lower(body).startsWith(lower(w.name)) && (body.length === w.name.length || /\s/.test(body[w.name.length])));
  return hit ? { to: hit, text: body.slice(hit.name.length).trim() } : null;
}

/**
 * While a name is being typed (`@` and the start of it, nothing after a full name yet): the workers it may be, in
 * their order. null: no `@` menu.
 */
export function mentionChoices(text: string, workers: Named[]): Named[] | null {
  if (!text.startsWith("@") || text.includes("\n") || !workers.length) return null;
  const q = lower(text.slice(1));
  // a whole name and something after it: the message is being written now
  if (mentionOf(text, workers) && q.length > 0 && workers.some((w) => q.startsWith(lower(w.name)) && q.length > w.name.length)) return null;
  const hits = workers.filter((w) => lower(w.name).startsWith(q));
  return hits.length ? hits : null;
}
