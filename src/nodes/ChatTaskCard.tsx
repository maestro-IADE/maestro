import { createContext, useContext, useEffect, useMemo } from "react";
import type { ChatItem } from "../chatFold";
import { tasksAnswered } from "../chatTasks";
import { taskFileOf, useAgentTaskFiles, wantTasks } from "../agentTaskStore";
import { issueRef, mainTurn, subsWord, TURNS, type AgentMain } from "../tasksModel";
import { lookOf } from "../taskLook";
import { useChatAsks } from "../chatAsks";
import { useAsked } from "../asked";
import { Check, ListChecks } from "../icons";
import { useAttention, useStore } from "../store";

// The chat's task card (docs/features/agents/tasks.md): under a turn whose own `maestro task open` answered the
// instruction, the task bundle it opened — the main, its subs ticked as they finish, where it stands — kept current.
// A press opens the 작업 board.

/** whose chat this is (the task file is the agent's) */
export const ChatAgent = createContext<{ root: string; path: string } | null>(null);


/** The tasks this turn answered with, one card each (nothing when it opened none). */
export function AnsweredTasks({ items }: { items: readonly ChatItem[] }) {
  const who = useContext(ChatAgent);
  const ids = useMemo(() => tasksAnswered(items), [items]);
  useEffect(() => {
    if (who && ids.length) wantTasks(who.root);
  }, [who?.root, ids.length]);
  const file = useAgentTaskFiles((s) => (who ? taskFileOf(s, who.root, who.path) : undefined));
  // the board's group, by the same rule (the agent's state decides an open task's group)
  const wt = useStore((s) => (who ? s.worktrees.find((w) => w.path === who.path) : undefined));
  const attention = useAttention();
  const asks = useChatAsks((s) => s.byAgent);
  const asked = useAsked((s) => s.list);
  const look = wt ? lookOf(wt, attention, asks, asked) : null;
  const word = (m: AgentMain) => {
    const t = mainTurn(m, look);
    return m.status === "cancelled" ? "취소" : (TURNS.find(([k]) => k === t.turn)?.[1] ?? t.word);
  };
  if (!who || !ids.length) return null;
  const mains = ids.map((id) => file?.mains.find((m) => m.id === id)).filter((m): m is AgentMain => !!m);
  if (!mains.length) return null;
  return (
    <div className="chat-tasks">
      {mains.map((m) => (
        <button key={m.id} className="chat-task" data-status={m.status} title="작업 보드에서 보기" onClick={() => useStore.getState().openSystem("tasks")}>
          <div className="chat-task-head">
            <ListChecks size={14} className="chat-task-icon" />
            <span className="chat-task-title ellipsis">{m.title}</span>
            {subsWord(m) && <span className="chat-task-count">{subsWord(m)}</span>}
            {m.issue && <span className="chat-task-count">{issueRef(m.issue)}</span>}
            <span className="chat-task-state">{word(m)}</span>
          </div>
          {m.subs.length > 0 && (
            <ul className="tasks-subs">
              {m.subs.map((s) => (
                <li key={s.id} data-done={s.done || undefined}>
                  <span className="tasks-subs-box">{s.done && <Check size={10} />}</span>
                  <span className="ellipsis">{s.line}</span>
                </li>
              ))}
            </ul>
          )}
        </button>
      ))}
    </div>
  );
}
