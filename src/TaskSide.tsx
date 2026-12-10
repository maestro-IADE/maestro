import { useEffect, useState, type ReactNode } from "react";
import { create } from "zustand";
import Markdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { ipc } from "./ipc";
import { CircleDot, ExternalLink, GitPullRequest, X } from "./icons";
import { ago, stateWord, type BoardRow, type TaskKind, type TaskView } from "./tasksModel";

/**
 * The issue (or PR) the 작업 board opened, read in the 유틸 panel (docs/features/ui/tasks-board.md "이슈 보기").
 * `board`: the board is on screen, so the panel shows this view only (no terminals, no web). `extra`: what the board
 * knows of the row beyond GitHub (its agent's state and its buttons), drawn under the head.
 */
/** `tab`: the board's 작업 tab (the panel reads a 작업 then, TaskMain.tsx) or its 이슈 · PR tabs */
type TaskOpen = { board: boolean; tab: "task" | "gh"; kind: TaskKind; row: BoardRow | null; extra: ReactNode };
export const useTaskOpen = create<TaskOpen>(() => ({ board: false, tab: "task", kind: "issue", row: null, extra: null }));

// links in an issue open in the browser (a click would replace the app in its webview); pictures fit the column
/** How the 작업 views draw an issue's markdown (the side view, 새 이슈's 미리보기). */
export const TASK_MD: Components = {
  a: ({ href, children }) => (
    <a
      href={href}
      title={href}
      onClick={(e) => {
        e.preventDefault();
        if (href && /^https?:/i.test(href)) void ipc.openLink(href).catch(() => {});
      }}
    >
      {children}
    </a>
  ),
  img: ({ src, alt }) => <img src={typeof src === "string" ? src : undefined} alt={alt ?? ""} loading="lazy" />,
};

/** The 유틸 panel's 이슈 tool: the row opened on the board, its body and comments read through gh (`task_view`). */
export function TaskSide() {
  const { kind, row, extra } = useTaskOpen();
  if (!row) return <p className="term-dash-empty muted">{kind === "pr" ? "PR을 고르세요" : "이슈를 고르세요"}</p>;
  return <TaskRead key={`${kind}:${row.url}`} kind={kind} r={row} extra={extra} />;
}

function TaskRead({ kind, r, extra }: { kind: TaskKind; r: BoardRow; extra: ReactNode }) {
  const [view, setView] = useState<TaskView | null>(null);
  const [why, setWhy] = useState("");
  useEffect(() => {
    let live = true;
    ipc.taskView(r.root, kind, r.number).then(
      (v) => live && setView(v),
      (e) => live && setWhy(String(e).split("\n")[0]),
    );
    return () => {
      live = false;
    };
  }, [r.root, kind, r.number]);
  const now = Date.now();
  return (
    <div className="tasks-side" aria-label={`#${r.number} ${r.title}`}>
      <header className="tasks-side-head">
        <span className="tasks-kind" data-state={r.state.toLowerCase()} title={stateWord(r)}>
          {kind === "pr" ? <GitPullRequest size={16} /> : <CircleDot size={16} />}
        </span>
        <h3>
          {r.title} <span className="tasks-num muted">#{r.number}</span>
        </h3>
        <button className="icon" title="브라우저에서 열기" aria-label="브라우저에서 열기" onClick={() => void ipc.openLink(r.url).catch(() => {})}>
          <ExternalLink size={14} />
        </button>
        <button className="icon" title="닫기" aria-label="닫기" onClick={() => useTaskOpen.setState({ row: null, extra: null })}>
          <X size={14} />
        </button>
      </header>
      <div className="tasks-side-meta">
        <div className="tasks-sub">
          <span>{stateWord(r)}</span>
          <span>{r.slug.split("/").pop()}</span>
          {r.author && <span>{r.author} 작성</span>}
          {view?.createdAt && <span>{ago(view.createdAt, now)}</span>}
          {r.assignees.length > 0 && <span>담당 {r.assignees.join(", ")}</span>}
        </div>
        {r.labels.length > 0 && (
          <span className="tasks-labels">
            {r.labels.map((l) => (
              <span key={l.name} className="tasks-label" title={l.name} style={{ "--label": `#${l.color || "888888"}` } as React.CSSProperties}>
                <span>{l.name}</span>
              </span>
            ))}
          </span>
        )}
        {extra}
      </div>
      <div className="tasks-side-body">
        {why ? (
          <p className="tasks-failed">{why}</p>
        ) : !view ? (
          <p className="muted">읽는 중…</p>
        ) : (
          <>
            <div className="md tasks-md">{view.body.trim() ? <Markdown remarkPlugins={[remarkGfm]} components={TASK_MD}>{view.body}</Markdown> : <p className="muted">본문 없음</p>}</div>
            {view.comments.map((c, i) => (
              <section key={i} className="tasks-comment">
                <div className="tasks-sub">
                  <b>{c.author || "알 수 없음"}</b>
                  {c.createdAt && <span>{ago(c.createdAt, now)}</span>}
                </div>
                <div className="md tasks-md">
                  <Markdown remarkPlugins={[remarkGfm]} components={TASK_MD}>{c.body}</Markdown>
                </div>
              </section>
            ))}
          </>
        )}
      </div>
    </div>
  );
}
