import { create } from "zustand";

// Line comments on a diff (docs/features/editor/diff-comments.md): the user notes lines of an agent's changes in
// the 변경 비교 view, across as many files as they like, then sends them to that agent as one message. Kept per
// agent until sent or thrown away (memory only: a restart forgets them).

export type DiffComment = {
  /** the file, relative to the agent's folder */
  rel: string;
  /** 1-based, in the file as it is now (the diff's right side) */
  line: number;
  /** the line's text when the comment was written, so the agent finds it even if the file moved on */
  quote: string;
  text: string;
};

/** One spelling of an agent's folder for the keys. */
export const agentKey = (path: string) => path.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();

const QUOTE_MAX = 200;

/**
 * `list` with the comment on `rel`:`line` set to `text`: one per line (a second one replaces it); an empty text
 * removes it. Kept in file, then line order.
 */
export function putComment(list: DiffComment[], c: DiffComment): DiffComment[] {
  const rest = list.filter((x) => !(x.rel === c.rel && x.line === c.line));
  const text = c.text.trim();
  if (!text) return rest;
  const quote = c.quote.trim().slice(0, QUOTE_MAX);
  return [...rest, { ...c, text, quote }].sort((a, b) => (a.rel === b.rel ? a.line - b.line : a.rel < b.rel ? -1 : 1));
}

/** The message the agent gets: each comment with its place and the line it is about. */
export function commentMessage(list: DiffComment[]): string {
  const items = list.map((c, i) => {
    const body = c.text.split("\n").map((l) => `   ${l}`).join("\n");
    return `${i + 1}. ${c.rel}:${c.line}\n${c.quote ? `   > ${c.quote}\n` : ""}${body}`;
  });
  return `바뀐 코드에 남긴 리뷰 코멘트 ${list.length}개예요. 각 줄을 확인하고 반영해 주세요 (줄 번호는 코멘트를 쓸 때 기준이에요).\n\n${items.join("\n\n")}`;
}

type State = { byAgent: Record<string, DiffComment[]> };
export const useDiffComments = create<State>(() => ({ byAgent: {} }));

export function setComment(agent: string, c: DiffComment) {
  const k = agentKey(agent);
  useDiffComments.setState((s) => ({ byAgent: { ...s.byAgent, [k]: putComment(s.byAgent[k] ?? [], c) } }));
}

export function clearComments(agent: string) {
  const k = agentKey(agent);
  useDiffComments.setState((s) => {
    const byAgent = { ...s.byAgent };
    delete byAgent[k];
    return { byAgent };
  });
}

const NONE: DiffComment[] = [];
/** An agent's comments (all its files), in file and line order. */
export const useAgentComments = (agent: string) => useDiffComments((s) => s.byAgent[agentKey(agent)] ?? NONE);
