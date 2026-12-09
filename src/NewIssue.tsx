import { useEffect, useRef, useState } from "react";
import { ipc } from "./ipc";
import { isImeComposing } from "./ime";
import { useBodyKeys } from "./ui/useBodyKeys";
import { Plus, X } from "./icons";
import { Choice } from "./TaskHandOff";
import type { BoardRow, TaskLabel } from "./tasksModel";
import type { Repo } from "./types";

/**
 * 새 이슈 (docs/features/ui/tasks-board.md): writes an issue on a project's GitHub repo without leaving the app
 * (`task_create`, the user's own `gh`). `만들기` adds it to the board; `만들고 시작` then opens the 시작 window on it.
 */
export function NewIssue({ repos, root: first, onClose, onMade }: {
  repos: Repo[];
  root: string;
  onClose: () => void;
  onMade: (row: BoardRow, start: boolean) => void;
}) {
  const [root, setRoot] = useState(first);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [labels, setLabels] = useState<TaskLabel[]>([]);
  const [picked, setPicked] = useState<string[]>([]);
  const [assignee, setAssignee] = useState<"" | "@me">("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const titleRef = useRef<HTMLInputElement>(null);

  // the repo's labels; another project's labels are another list
  useEffect(() => {
    let live = true;
    setPicked([]);
    setLabels([]);
    void ipc.taskLabels(root).then((l) => live && setLabels(l), () => {});
    return () => {
      live = false;
    };
  }, [root]);
  useEffect(() => titleRef.current?.focus(), []);

  const can = !busy && !!title.trim();
  const submit = async (start: boolean) => {
    if (!can) return;
    setBusy(true);
    setErr("");
    try {
      const l = await ipc.taskCreate(root, { title: title.trim(), body, labels: picked, assignee });
      const row = l.rows[0];
      onMade({ ...row, root, slug: l.slug }, start);
      onClose();
    } catch (e) {
      setErr(String(e));
      setBusy(false);
    }
  };

  const onKey = (e: React.KeyboardEvent | KeyboardEvent) => {
    if (isImeComposing(e)) return;
    if (e.key === "Escape" && !busy) {
      e.stopPropagation();
      return onClose();
    }
    if (e.key !== "Enter") return;
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      void submit(false);
    } else if (e.target instanceof HTMLInputElement) e.preventDefault();
  };
  useBodyKeys(onKey);

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <form className="modal form-dialog new-agent new-issue" onSubmit={(e) => (e.preventDefault(), void submit(false))} onKeyDown={onKey} aria-label="새 이슈">
        <h3 className="modal-title">
          <Plus size={16} />
          <span className="ellipsis">새 이슈</span>
          <button type="button" className="icon modal-x" title="닫기 (Esc)" aria-label="닫기" disabled={busy} onClick={onClose}>
            <X size={14} />
          </button>
        </h3>
        <label className="field">
          <span className="field-label">프로젝트</span>
          <select value={root} disabled={busy} onChange={(e) => setRoot(e.target.value)}>
            {repos.map((r) => (
              <option key={r.root} value={r.root}>{r.name}</option>
            ))}
          </select>
        </label>
        <label className="field">
          <span className="field-label">제목</span>
          <input ref={titleRef} value={title} disabled={busy} onChange={(e) => setTitle(e.target.value)} />
        </label>
        <label className="field">
          <span className="field-label">본문</span>
          <textarea className="new-issue-body" value={body} disabled={busy} placeholder="마크다운" onChange={(e) => setBody(e.target.value)} />
        </label>
        {labels.length > 0 && (
          <div className="field">
            <span className="field-label">라벨</span>
            <span className="new-issue-labels" role="group" aria-label="라벨">
              {labels.map((l) => {
                const on = picked.includes(l.name);
                return (
                  <button
                    key={l.name}
                    type="button"
                    className="tasks-label"
                    aria-pressed={on}
                    data-on={on || undefined}
                    disabled={busy}
                    style={{ "--label": `#${l.color || "888888"}` } as React.CSSProperties}
                    onClick={() => setPicked(on ? picked.filter((x) => x !== l.name) : [...picked, l.name])}
                  >
                    {l.name}
                  </button>
                );
              })}
            </span>
          </div>
        )}
        <Choice label="담당자" value={assignee} disabled={busy} onChange={setAssignee} options={[["", "없음"], ["@me", "나"]]} />
        {err && <div className="dialog-error" role="alert"><span className="wrap">{err}</span></div>}
        <div className="dialog-foot">
          <button type="button" disabled={!can} onClick={() => void submit(true)}>
            만들고 시작
          </button>
          <button type="submit" className="primary" disabled={!can}>
            {busy ? "만드는 중…" : "만들기"}
            {!busy && <kbd className="keycap">Ctrl ↵</kbd>}
          </button>
        </div>
      </form>
    </div>
  );
}
