import { useEffect, useRef, useState } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { ipc } from "./ipc";
import { isImeComposing } from "./ime";
import { useBodyKeys } from "./ui/useBodyKeys";
import { openMenu, type MenuItem } from "./ui/Menu";
import { ChevronDown, Plus, X } from "./icons";
import { TASK_MD } from "./TaskSide";
import type { BoardRow, TaskLabel } from "./tasksModel";
import type { Repo } from "./types";

/**
 * 새 이슈 (docs/features/ui/tasks-board.md): writes an issue on a project's GitHub repo without leaving the app
 * (`task_create`, the user's own `gh`). `만들기` adds it to the board; `만들고 시작` then opens the 시작 window on it.
 */
export function NewIssue({ repos, root: first, slugs, onClose, onMade }: {
  repos: Repo[];
  root: string;
  /** each project's repo ("owner/repo"), as the board read it */
  slugs: Record<string, string>;
  onClose: () => void;
  onMade: (row: BoardRow, start: boolean) => void;
}) {
  const [root, setRoot] = useState(first);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [preview, setPreview] = useState(false);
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
      onMade({ ...l.rows[0], root, slug: l.slug }, start);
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

  // 라벨: the repo's labels with their dots, several at once (the menu opens again after each pick, like the filter)
  const labelMenu = (at: Element, chosen: string[]) => {
    const items: MenuItem[] = labels.length
      ? labels.map((l) => ({
          label: l.name,
          icon: <i className="menu-dot" style={{ background: l.color ? `#${l.color}` : undefined }} data-none={!l.color || undefined} />,
          checked: chosen.includes(l.name),
          onSelect: () => {
            const next = chosen.includes(l.name) ? chosen.filter((x) => x !== l.name) : [...chosen, l.name];
            setPicked(next);
            requestAnimationFrame(() => at.isConnected && labelMenu(at, next));
          },
        }))
      : [{ label: "라벨이 없어요", disabled: true, onSelect: () => {} }];
    openMenu(at, items, { minWidth: 240 });
  };
  const whoMenu = (at: Element) =>
    openMenu(
      at,
      [
        { label: "없음", checked: !assignee, onSelect: () => setAssignee("") },
        { label: "나", checked: assignee === "@me", onSelect: () => setAssignee("@me") },
      ],
      { minWidth: 160 },
    );
  const chips = labels.filter((l) => picked.includes(l.name));
  const slug = slugs[root];

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <form className="modal form-dialog new-agent new-issue" onSubmit={(e) => (e.preventDefault(), void submit(false))} onKeyDown={onKey} aria-label="새 이슈">
        <h3 className="modal-title">
          <Plus size={16} />
          <span>새 이슈</span>
          {slug && <span className="new-issue-slug ellipsis">{slug}</span>}
          <button type="button" className="icon modal-x" title="닫기 (Esc)" aria-label="닫기" disabled={busy} onClick={onClose}>
            <X size={14} />
          </button>
        </h3>
        {repos.length > 1 && (
          <label className="field">
            <span className="field-label">프로젝트</span>
            <select value={root} disabled={busy} onChange={(e) => setRoot(e.target.value)}>
              {repos.map((r) => (
                <option key={r.root} value={r.root}>{r.name}</option>
              ))}
            </select>
          </label>
        )}
        <input ref={titleRef} className="new-issue-title" value={title} disabled={busy} placeholder="제목" aria-label="제목" onChange={(e) => setTitle(e.target.value)} />
        <div className="new-issue-body">
          <span className="seg new-issue-tabs" role="tablist" aria-label="본문">
            <button type="button" role="tab" aria-selected={!preview} data-on={!preview || undefined} onClick={() => setPreview(false)}>쓰기</button>
            <button type="button" role="tab" aria-selected={preview} data-on={preview || undefined} onClick={() => setPreview(true)}>미리보기</button>
          </span>
          {preview ? (
            <div className="md tasks-md new-issue-preview">{body.trim() ? <Markdown remarkPlugins={[remarkGfm]} components={TASK_MD}>{body}</Markdown> : <p className="muted">본문 없음</p>}</div>
          ) : (
            <textarea value={body} disabled={busy} placeholder="설명 (마크다운)" aria-label="본문" onChange={(e) => setBody(e.target.value)} />
          )}
        </div>
        <div className="field-row">
          <div className="field">
            <span className="field-label">라벨</span>
            <button type="button" className="new-issue-pick" disabled={busy} aria-haspopup="menu" onClick={(e) => labelMenu(e.currentTarget, picked)}>
              {chips.length ? (
                <span className="tasks-labels">
                  {chips.map((l) => (
                    <span key={l.name} className="tasks-label" style={{ "--label": `#${l.color || "888888"}` } as React.CSSProperties}>{l.name}</span>
                  ))}
                </span>
              ) : (
                <span className="muted">없음</span>
              )}
              <ChevronDown size={14} />
            </button>
          </div>
          <div className="field">
            <span className="field-label">담당자</span>
            <button type="button" className="new-issue-pick" disabled={busy} aria-haspopup="menu" onClick={(e) => whoMenu(e.currentTarget)}>
              <span className={assignee ? undefined : "muted"}>{assignee ? "나" : "없음"}</span>
              <ChevronDown size={14} />
            </button>
          </div>
        </div>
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
