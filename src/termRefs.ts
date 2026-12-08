import { create } from "zustand";
import { termText } from "./nodes/XTerm";
import { useStore, type TermTab } from "./store";
import { agentIn } from "./webPicks";

/**
 * 에이전트에게 (docs/features/ui/util-panel.md): a terminal's last lines (what it printed, as on screen) attached to
 * the chat box of the worktree's agent on screen as a chip, the same way a picked web element is (webPicks.ts); sent,
 * they go ahead of the message: the terminal, its command and how it ended, then its output.
 */
export type TermRef = { id: number; name: string; command: string | null; code: number | null; text: string };

export const useTermRefs = create<{ by: Record<string, TermRef[]> }>(() => ({ by: {} }));
const NONE: TermRef[] = [];
export const termRefsOf = (s: { by: Record<string, TermRef[]> }, path: string) => s.by[path] ?? NONE;
export const dropTermRef = (path: string, id: number) =>
  useTermRefs.setState((s) => ({ by: { ...s.by, [path]: (s.by[path] ?? []).filter((r) => r.id !== id) } }));
export const clearTermRefs = (path: string) => useTermRefs.setState((s) => ({ by: { ...s.by, [path]: [] } }));

/** what a terminal chip becomes in the message */
export const termRefLine = (r: TermRef) =>
  [
    `[터미널: ${r.name}]${r.command ? ` 명령: ${r.command}` : ""}${r.code !== null ? ` · 종료 코드 ${r.code}` : ""}`,
    "```text",
    r.text,
    "```",
  ].join("\n");

const LINES = 120;
const CHARS = 8000;
let seq = 0;

/** the terminal's last lines to its worktree's agent on screen (`command`/`code`: what it ran and how that ended) */
export function attachTerm(tab: TermTab, command: string | null, code: number | null) {
  const key = `term:${tab.id.toLowerCase()}`;
  const text = (termText(key, LINES) ?? "").slice(-CHARS).trim();
  if (!text) return useStore.getState().setError("터미널에 보낼 내용이 없어요");
  const to = agentIn(tab.cwd);
  if (!to) return useStore.getState().setError("보낼 에이전트가 없어요");
  const ref: TermRef = { id: ++seq, name: tab.name, command, code, text };
  useTermRefs.setState((s) => ({ by: { ...s.by, [to]: [...(s.by[to] ?? []), ref] } }));
}
