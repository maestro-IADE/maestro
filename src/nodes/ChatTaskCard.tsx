import { useContext, useEffect } from "react";
import { ChatAgent, taskFileOf, useAgentTaskFiles, wantTasks } from "../agentTaskStore";
import { issueRef, mainTurn, subsWord, TURNS, type AgentMain } from "../tasksModel";
import { lookOf } from "../taskLook";
import { useChatAsks } from "../chatAsks";
import { useAsked } from "../asked";
import { Check, ListChecks } from "../icons";
import { useAttention, useStore } from "../store";

// The chat's task block (docs/features/agents/tasks.md): where a turn's own `maestro task open` (or `start`, `reopen`)
// ran — in place of that call — the task bundle it answered the instruction with: the main, its subs ticked as they
// finish, its group on the board, kept current. A task the safety net opened shows at the turn's first file edit.
// Drawn as the chat's own cards (the choice card's frame), quiet: it waits for nothing.

/** This chat's agent's tasks, and the board's group word for one (the same rule: the agent's state decides). */
function useChatTasks() {
  const who = useContext(ChatAgent);
  useEffect(() => {
    if (who) wantTasks(who.root);
  }, [who?.root]);
  const file = useAgentTaskFiles((s) => (who ? taskFileOf(s, who.root, who.path) : undefined));
  const wt = useStore((s) => (who ? s.worktrees.find((w) => w.path === who.path) : undefined));
  const attention = useAttention();
  const asks = useChatAsks((s) => s.byAgent);
  const asked = useAsked((s) => s.list);
  const look = wt ? lookOf(wt, attention, asks, asked) : null;
  const word = (m: AgentMain) => {
    const t = mainTurn(m, look);
    return m.status === "cancelled" ? "취소" : (TURNS.find(([k]) => k === t.turn)?.[1] ?? t.word);
  };
  return { mains: file?.mains ?? [], word };
}

/** The tasks these ids name, one block each (nothing until they are read). */
export function TaskBlocks({ ids }: { ids: readonly number[] }) {
  const { mains, word } = useChatTasks();
  return (
    <>
      {ids.map((id) => {
        const m = mains.find((x) => x.id === id);
        return m ? <Block key={id} m={m} word={word(m)} /> : null;
      })}
    </>
  );
}

/** The task the safety net opened in this turn (the agent changed files with none open), if any. */
export function NetTasks({ turnId }: { turnId: string | null }) {
  const { mains, word } = useChatTasks();
  if (!turnId) return null;
  return (
    <>
      {mains
        .filter((m) => m.turn === turnId)
        .map((m) => (
          <Block key={m.id} m={m} word={word(m)} />
        ))}
    </>
  );
}

function Block({ m, word }: { m: AgentMain; word: string }) {
  const meta = [word, subsWord(m), m.issue ? issueRef(m.issue) : ""].filter(Boolean).join(" · ");
  return (
    <div className="approval choice-card task-block" data-status={m.status}>
      <div className="approval-head">
        <span className="approval-badge">작업</span>
        <b className="ellipsis">{m.title}</b>
        <span className="spacer" />
        <span className="task-block-meta">{meta}</span>
        <button className="icon" title="작업 보드에서 보기" aria-label="작업 보드에서 보기" onClick={() => useStore.getState().openSystem("tasks")}>
          <ListChecks size={14} />
        </button>
      </div>
      {m.subs.length > 0 && (
        <div className="choice-list" role="list">
          {m.subs.map((s) => (
            <div key={s.id} className="task-block-item" role="listitem" data-done={s.done || undefined}>
              <i>{s.done ? <Check size={12} /> : s.id}</i>
              <span>{s.line}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
