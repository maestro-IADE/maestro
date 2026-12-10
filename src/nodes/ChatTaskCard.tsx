import { createContext, useContext, useEffect, useState } from "react";
import { ChatAgent, taskFileOf, useAgentTaskFiles, wantTasks } from "../agentTaskStore";
import { issueRef, mainTurn, subsWord, TURNS, type AgentMain } from "../tasksModel";
import { lookOf } from "../taskLook";
import { drawnHere, type lastTaskPlaces } from "../chatTasks";
import { ipc } from "../ipc";
import { openMenu, type MenuItem } from "../ui/Menu";
import { CaretIcon, Check, Ellipsis, ExternalLink, ListChecks } from "../icons";
import { Spinner } from "../LogoMotion";
import { useAttention, useStore } from "../store";

// The chat's task block (docs/features/agents/tasks.md): where a turn's own `maestro task open` (or `start`, `reopen`)
// ran — in place of that call — the task bundle it answered the instruction with: the main, its subs ticked as they
// finish, its group on the board, kept current, and the board's buttons for it. A task the safety net opened shows at
// the turn's first file edit. An agent answers with text or with a task, so the block stands out as much as a reply:
// the accent frame of the chat's cards and a reply-sized title; done or cancelled, it is one quiet line.

type Who = { root: string; path: string };

/** This chat's agent's tasks, and the board's group word for one (the same rule: the agent's state decides). */
function useChatTasks() {
  const who = useContext(ChatAgent);
  useEffect(() => {
    if (who) wantTasks(who.root);
  }, [who?.root]);
  const file = useAgentTaskFiles((s) => (who ? taskFileOf(s, who.root, who.path) : undefined));
  const wt = useStore((s) => (who ? s.worktrees.find((w) => w.path === who.path) : undefined));
  const attention = useAttention();
  const look = wt ? lookOf(wt, attention) : null;
  const word = (m: AgentMain) => {
    const t = mainTurn(m, look);
    if (m.status === "cancelled") return "취소";
    if (m.ask && m.status === "todo") return t.word;
    return TURNS.find(([k]) => k === t.turn)?.[1] ?? t.word;
  };
  return { who, mains: file?.mains ?? [], word };
}

/** The tasks these ids name, one block each (nothing until they are read). */
/** Where in the whole chat each task was last named (chatTasks.ts `lastTaskPlaces`): its block is drawn there only. */
export const TaskLast = createContext<ReturnType<typeof lastTaskPlaces>>(new Map());

/** `at`: the call these were named at. */
export function TaskBlocks({ ids, at }: { ids: readonly (number | string)[]; at: string }) {
  const { who, mains, word } = useChatTasks();
  const last = useContext(TaskLast);
  if (!who) return null;
  return (
    <>
      {ids.map((id) => {
        // a title: the agent threw away the open's answer; the latest task with that title
        const m = typeof id === "number" ? mains.find((x) => x.id === id) : mains.filter((x) => x.title === id).pop();
        return m && drawnHere(last, m.id, m.title, at) ? <Block key={id} who={who} m={m} word={word(m)} /> : null;
      })}
    </>
  );
}

/** The task the safety net opened in this turn (the agent changed files with none open), if any. */
export function NetTasks({ turnId }: { turnId: string | null }) {
  const { who, mains, word } = useChatTasks();
  if (!who || !turnId) return null;
  return (
    <>
      {mains
        .filter((m) => m.turn === turnId)
        .map((m) => (
          <Block key={m.id} who={who} m={m} word={word(m)} />
        ))}
    </>
  );
}

function Block({ who, m, word }: { who: Who; m: AgentMain; word: string }) {
  const [busy, setBusy] = useState<"" | "done" | "cancel" | "reopen" | "share" | "keep" | "go" | "remove">("");
  // the task's 내용 (why, its subs, when it's done, what it left), folded under the block or the finished line
  const [open, setOpen] = useState(false);
  const setError = useStore.getState().setError;
  // the board's buttons: the same as the agent's `maestro task <act>` (the block follows on maestro://tasks)
  const act = (what: "done" | "cancel" | "reopen" | "share" | "keep" | "remove") => {
    setBusy(what);
    void ipc
      .agentTaskAct(who.root, who.path, what, String(m.id))
      .catch((e) => setError(String(e)))
      .finally(() => setBusy(""));
  };
  const finished = m.status === "done" || m.status === "cancelled";
  // proposed: 등록 keeps it on the list as 할 일 (started later, like any), 아니요 cancels it; a 할 일 one's 시작 makes
  // it current and tells the agent to go ahead (the user's message)
  const asking = !!m.ask && m.status === "todo";
  const todo = m.status === "todo" && !asking;
  const go = () => {
    setBusy("go");
    void ipc
      .agentTaskAct(who.root, who.path, "reopen", String(m.id))
      .then(() => ipc.send(who.root, who.path, `작업 ${m.id} 시작해 주세요.`))
      .catch((e) => setError(String(e)))
      .finally(() => setBusy(""));
  };
  const more = (at: HTMLElement) => {
    const items: MenuItem[] = [];
    if (!finished) items.push({ label: "취소", onSelect: () => act("cancel") });
    else {
      items.push({ label: "다시 열기", onSelect: () => act("reopen") });
      if (m.issue) items.push({ label: `이슈 ${issueRef(m.issue)} 열기`, onSelect: () => void ipc.openLink(m.issue).catch((e) => setError(String(e))) });
      else if (m.status !== "cancelled") items.push({ label: "이슈로 공유", onSelect: () => act("share") });
    }
    // the board opens on this chat's project, in its 작업 tab
    items.push({
      label: "작업 보드에서 보기",
      onSelect: () => {
        useAgentTaskFiles.setState({ show: who.root });
        useStore.getState().openSystem("tasks");
      },
    });
    // registered by the agent, the safety net or the user, it shouldn't have been a task: off the list altogether
    items.push({ label: "등록 취소", danger: true, onSelect: () => act("remove") });
    openMenu(at, items, { minWidth: 180 });
  };
  const done = m.subs.filter((s) => s.done).length;
  const hasDetail = m.subs.length > 0 || !!m.now.trim() || !!m.doneWhen.trim() || m.results.length > 0;
  // the agent is on it now: a spinner in the block
  const working = !finished && word === "진행 중";
  // done or cancelled: one quiet line (what it was, how far), its buttons in ⋯
  if (finished)
    return (
      <div className="task-line-wrap">
      <div className="task-line" data-status={m.status} data-open={open || undefined} onClick={() => hasDetail && setOpen(!open)} style={hasDetail ? { cursor: "pointer" } : undefined}>
        <span className="tool-caret caret" data-open={open || undefined}>{hasDetail && <CaretIcon />}</span>
        <ListChecks size={14} className="task-line-icon" />
        <span className="task-line-word">{m.status === "cancelled" ? "작업 취소" : "작업 완료"}</span>
        <span className="task-line-title">{m.title}</span>
        {m.subs.length > 0 && (
          <span className="task-block-count" title={subsWord(m)}>
            {done}/{m.subs.length}
          </span>
        )}
        <button
          className="icon"
          title="더 보기"
          aria-label="더 보기"
          disabled={!!busy}
          onClick={(e) => {
            e.stopPropagation();
            more(e.currentTarget);
          }}
        >
          <Ellipsis size={14} />
        </button>
      </div>
      {open && <TaskDetail m={m} />}
      </div>
    );
  return (
    <div className="approval choice-card task-block" data-status={m.status} data-finished={finished || undefined} data-ask={asking || undefined}>
      <div className="approval-head">
        <ListChecks size={14} className="task-block-icon" />
        <span className="approval-badge">{asking ? "작업 제안" : "작업"}</span>
        {!asking && <span className="task-block-state">{word}</span>}
        {working && <Spinner />}
        {m.subs.length > 0 && (
          <span className="task-block-count" title={subsWord(m)}>
            {done}/{m.subs.length}
          </span>
        )}
      </div>
      <div className="task-block-title">{m.title}</div>
      {asking ? (
        <div className="approval-actions">
          <button className="primary" disabled={!!busy} onClick={() => act("keep")}>
            {busy === "keep" ? "등록하는 중…" : "등록"}
          </button>
          <button disabled={!!busy} onClick={() => act("cancel")}>
            아니요
          </button>
        </div>
      ) : (
      <div className="approval-actions">
        {finished ? (
          <button disabled={!!busy} onClick={() => act("reopen")}>{busy === "reopen" ? "여는 중…" : "다시 열기"}</button>
        ) : todo ? (
          <button className="primary" disabled={!!busy} onClick={go}>
            {busy === "go" ? "시작하는 중…" : "시작"}
          </button>
        ) : (
          <button className="primary" disabled={!!busy} onClick={() => act("done")}>
            <Check size={12} />
            {busy === "done" ? "완료하는 중…" : "완료"}
          </button>
        )}
        {m.issue ? (
          <button onClick={() => void ipc.openLink(m.issue).catch((e) => setError(String(e)))}>
            <ExternalLink size={12} />
            이슈 {issueRef(m.issue)}
          </button>
        ) : (
          m.status !== "cancelled" && (
            <button disabled={!!busy} onClick={() => act("share")}>{busy === "share" ? "공유하는 중…" : "이슈로 공유"}</button>
          )
        )}
        <span className="spacer" />
        <button className="icon" title="더 보기" aria-label="더 보기" onClick={(e) => more(e.currentTarget)}>
          <Ellipsis size={14} />
        </button>
      </div>
      )}
      {/* the block is the task alone; what's in it folds under, at the bottom */}
      {hasDetail && (
        <button className="task-block-fold" data-open={open || undefined} onClick={() => setOpen(!open)}>
          <span className="tool-caret caret" data-open={open || undefined}><CaretIcon /></span>
          {m.subs.length > 0 ? `세부 ${m.subs.length}개` : "내용"}
        </button>
      )}
      {open && <TaskDetail m={m} />}
    </div>
  );
}

/** What a task holds, as an issue would: why and where it stands, its subs (ticked as they finish), when it's done,
 *  what it left. */
function TaskDetail({ m }: { m: AgentMain }) {
  const setError = useStore.getState().setError;
  return (
    <div className="task-detail">
      {m.now.trim() && <p className="task-detail-now">{m.now}</p>}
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
      {m.doneWhen.trim() && <p className="task-detail-row"><b>완료 기준</b> {m.doneWhen}</p>}
      {m.results.length > 0 && (
        <p className="task-detail-row">
          <b>결과</b>{" "}
          {m.results.map((r, i) => (
            <span key={r}>
              {i > 0 && ", "}
              {/^https?:\/\//u.test(r) ? (
                <a href={r} onClick={(e) => { e.preventDefault(); void ipc.openLink(r).catch((err) => setError(String(err))); }}>{r}</a>
              ) : (
                <code>{r}</code>
              )}
            </span>
          ))}
        </p>
      )}
    </div>
  );
}
