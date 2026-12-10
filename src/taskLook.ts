// What keeps a 작업 row's agent waiting and how it looks (TasksBoard.tsx, AgentTasks.tsx).
import type { Worktree } from "./store";
import { cardItem, samePath, type AttentionItem } from "./attention";
import { chatAsksOf, type ChatAsk } from "./chatAsks";
import type { Asked } from "./osNotify";
import { glyphState } from "./status";
import type { AgentLook } from "./tasksModel";

/** What keeps a row's agent waiting, in a word and the question or what it wants; where to answer it (a merge request: its Lead).
 * Without `asks`/`asked` (the agents' 작업 and the chat's task block) a question the agent put to the user — a chat choice, a
 * canvas question — doesn't count: it is talk before a task, apart from tasks (docs/features/agents/tasks.md). An issue
 * handed to an agent (the issue board) counts it. */
const WAIT_WORD: Record<string, string> = { approval: "승인 대기", tui: "터미널 질문", trust: "신뢰 확인", merge: "병합 요청" };
export function lookOf(wt: Worktree, items: AttentionItem[], asks: Record<string, ChatAsk[]> = {}, asked: Asked[] = []): AgentLook & { at?: string } {
  const item = cardItem(items, wt.path);
  const ask = chatAsksOf({ byAgent: asks }, wt.path)[0];
  const q = asked.find((a) => samePath(a.path, wt.path));
  const wait = item
    ? { word: WAIT_WORD[item.kind] ?? item.title, text: item.detail ?? item.title }
    : ask
      ? { word: "질문 대기", text: ask.title }
      : q
        ? { word: "질문 대기", text: q.text }
        : undefined;
  return { glyph: glyphState({ status: wt.status, waiting: !!wait, unread: wt.unread, noAgent: !wt.adapterId }), wait, at: item?.path };
}

