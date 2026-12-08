/**
 * What the chat box puts ahead of a message (a runbook, a terminal's output, a picked web element, the canvas's
 * selection) goes in an envelope the agent reads as it is, and the chat shows as a chip instead of its text
 * (docs/features/agents/chat-view.md): `<maestro-ref kind="…" title="…">` … `</maestro-ref>`.
 */
export type RefKind = "runbook" | "terminal" | "web" | "canvas";
export type Ref = { kind: RefKind | string; title: string; body: string };

export const wrapRef = (kind: RefKind, title: string, body: string) => `<maestro-ref kind="${kind}" title="${title.replace(/["\n]/g, " ")}">\n${body}\n</maestro-ref>`;

const REF = /<maestro-ref kind="([\w-]+)" title="([^"]*)">\n([\s\S]*?)\n<\/maestro-ref>\s*/g;

/** a sent message as its envelopes and the words typed */
export function splitRefs(text: string): { refs: Ref[]; rest: string } {
  if (!text.includes("<maestro-ref ")) return { refs: [], rest: text };
  const refs: Ref[] = [];
  const rest = text.replace(REF, (_, kind: string, title: string, body: string) => {
    refs.push({ kind, title, body });
    return "";
  });
  return { refs, rest: rest.trim() };
}

/** the words typed alone */
export const ownWords = (text: string) => splitRefs(text).rest;
