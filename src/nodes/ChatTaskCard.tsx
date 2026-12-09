import { createContext, useContext, useEffect, useMemo } from "react";
import type { ChatItem } from "../chatFold";
import { tasksAnswered } from "../chatTasks";
import { taskFileOf, useAgentTaskFiles, wantTasks } from "../agentTaskStore";
import { issueRef, subsWord, type AgentMain } from "../tasksModel";
import { Check, ListChecks } from "../icons";
import { useStore } from "../store";

// The chat's task card (docs/features/agents/tasks.md): under a turn whose own `maestro task open` answered the
// instruction, the task bundle it opened — the main, its subs ticked as they finish, where it stands — kept current.
// A press opens the 작업 board.

/** whose chat this is (the task file is the agent's) */
export const ChatAgent = createContext<{ root: string; path: string } | null>(null);

const WORD: Record<AgentMain["status"], string> = { todo: "할 일", open: "진행 중", done: "완료", cancelled: "취소" };

/** The tasks this turn answered with, one card each (nothing when it opened none). */
export function AnsweredTasks({ items }: { items: readonly ChatItem[] }) {
  const who = useContext(ChatAgent);
  const ids = useMemo(() => tasksAnswered(items), [items]);
  useEffect(() => {
    if (who && ids.length) wantTasks(who.root);
  }, [who?.root, ids.length]);
  const file = useAgentTaskFiles((s) => (who ? taskFileOf(s, who.root, who.path) : undefined));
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
            <span className="chat-task-state">{WORD[m.status]}</span>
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
