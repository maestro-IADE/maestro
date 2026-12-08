/** The chat composer's memory (AgentNode.tsx `Composer`), as Claude Code's and Orca's: ↑/↓ through what was sent, and
 * the unsent draft kept per agent. */
import type { ChatItem } from "../chatFold";

/** What the user sent this session, per agent (the raw text, before the runbook line and the canvas prefix). */
const sentHere = new Map<string, string[]>();
const keyOf = (path: string) => path.toLowerCase();

export function rememberSent(path: string, text: string) {
  const list = sentHere.get(keyOf(path)) ?? [];
  if (list[list.length - 1] !== text) list.push(text);
  sentHere.set(keyOf(path), list.slice(-100));
}

/**
 * The prompts ↑ goes back through, oldest first: the chat's own prompts and commands (from earlier runs too), then
 * what was sent here and isn't in the chat yet. Shell lines and repeats in a row are left out.
 */
export function promptHistory(items: readonly ChatItem[], sent: readonly string[] = []): string[] {
  // what went ahead in envelopes (refEnvelope.ts: a runbook, a terminal's output, a web element) isn't what was typed
  const typed = (t: string) => t.replace(/<maestro-ref kind="[\w-]+" title="[^"]*">\n[\s\S]*?\n<\/maestro-ref>\s*/g, "").trim();
  const said = items.flatMap((it) => (it.kind === "user" && it.via !== "shell" && typed(it.text) ? [typed(it.text)] : []));
  const out: string[] = [];
  for (const t of [...said, ...sent.filter((s) => !said.includes(s))]) if (out[out.length - 1] !== t) out.push(t);
  return out;
}

export const sentOf = (path: string): readonly string[] => sentHere.get(keyOf(path)) ?? [];

/** The next place in `history` for ↑ (`-1`, older) or ↓ (`1`, newer); null is the draft itself (past the newest). */
export function recall(history: readonly string[], at: number | null, dir: -1 | 1): number | null {
  if (dir === -1) return history.length ? (at === null ? history.length - 1 : Math.max(0, at - 1)) : null;
  if (at === null) return null;
  return at + 1 >= history.length ? null : at + 1;
}

/** Whether ↑ (↓) goes through the history here rather than moving the caret: nothing selected and the caret on the first (last) line. */
export function atEdge(value: string, start: number, end: number, dir: -1 | 1): boolean {
  if (start !== end) return false;
  return dir === -1 ? !value.slice(0, start).includes("\n") : !value.slice(end).includes("\n");
}

const DRAFT = "maestro.draft:";

/** The draft left in an agent's composer (kept across closing its tab and restarting the app). */
export function loadDraft(path: string): string {
  try {
    return localStorage.getItem(DRAFT + keyOf(path)) ?? "";
  } catch {
    return "";
  }
}

export function saveDraft(path: string, text: string) {
  try {
    if (text) localStorage.setItem(DRAFT + keyOf(path), text);
    else localStorage.removeItem(DRAFT + keyOf(path));
  } catch {
    // storage off (a private window): the draft lives as long as the box
  }
}
