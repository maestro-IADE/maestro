import { useMemo, useRef, useState } from "react";
import { ipc } from "./ipc";
import { isImeComposing } from "./ime";
import { useBodyKeys } from "./ui/useBodyKeys";
import { useStore, type Worktree } from "./store";
import { samePath } from "./attention";
import { agentLabel } from "./agents";
import { MarkdownEditor } from "./MarkdownEditor";
import { taskFileOf, useAgentTaskFiles } from "./agentTaskStore";
import { ListChecks, X } from "./icons";
import { INBOX } from "./tasksModel";
import { startMain } from "./taskOpen";

/**
 * 새 작업 / 수정 (docs/features/agents/tasks.md "사람이 만드는 작업"): what the user puts on the list themselves, as a new
 * issue is written — a title, what and why, a sub per line, when it's done — for an agent of the project or for no
 * agent yet (`_inbox`: 시작 picks one). It waits as 할 일; `만들고 시작` opens 시작 at once. Writing one changes
 * nothing for any agent. With `id`: that 작업 rewritten (its subs by place: rewritten, dropped, added).
 */
export function NewTask({ root: root0, agent: agent0, id, onClose }: { root: string; agent: string; id?: number; onClose: () => void }) {
  const repos = useStore((s) => s.repos);
  const worktrees = useStore((s) => s.worktrees);
  const [root, setRoot] = useState(root0);
  const agents = useMemo(() => worktrees.filter((w) => w.root === root && !w.closed && !!w.adapterId).sort((a, b) => Number(b.isMaestro) - Number(a.isMaestro)), [worktrees, root]);
  const was = useAgentTaskFiles((s) => (id ? taskFileOf(s, root0, agent0)?.mains.find((m) => m.id === id) : undefined));
  // a new one: the agent on screen when it is the project's, else none yet
  const [agent, setAgent] = useState(() => (id ? agent0 : (agents.find((w) => samePath(w.path, agent0))?.path ?? INBOX)));
  const [title, setTitle] = useState(was?.title ?? "");
  const [now, setNow] = useState(was?.now ?? "");
  const [subs, setSubs] = useState(was?.subs.map((s) => s.line).join("\n") ?? "");
  const [doneWhen, setDoneWhen] = useState(was?.doneWhen ?? "");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const titleRef = useRef<HTMLInputElement>(null);
  const can = !busy && !!title.trim();
  const lines = subs.split("\n").map((l) => l.trim()).filter(Boolean);

  const submit = async (start: boolean) => {
    if (!can) return;
    setBusy(true);
    setErr("");
    try {
      const call = (what: Parameters<typeof ipc.agentTaskCall>[2], input: Record<string, unknown>) => ipc.agentTaskCall(root, agent, what, input);
      if (id && was) {
        await call("note", { id: String(id), title: title.trim(), now, "done-when": doneWhen });
        // subs by place: a changed line rewritten (a done one stays done), the old ones past the end dropped, new added
        for (const [i, s] of was.subs.entries()) {
          if (i >= lines.length) await call("sub", { id: `${id}.${s.id}`, remove: "true" });
          else if (lines[i] !== s.line) await call("sub", { id: `${id}.${s.id}`, line: lines[i] });
        }
        for (const line of lines.slice(was.subs.length)) await call("sub", { id: String(id), line });
        onClose();
        return;
      }
      const out = await call("open", { title: title.trim(), now, sub: lines, later: "true" });
      const n = Number(out.id);
      if (doneWhen.trim()) await call("note", { id: String(n), "done-when": doneWhen });
      onClose();
      if (start) startMain({ root, agent, id: n });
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
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      void submit(false);
    }
  };
  useBodyKeys(onKey);
  const nameOf = (w: Worktree) => `${w.name || agentLabel(w.adapterId)}${w.isMaestro ? " · 프로젝트 폴더" : w.branch ? ` · ${w.branch}` : ""}`;

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <form className="modal form-dialog new-agent new-issue new-task" onSubmit={(e) => (e.preventDefault(), void submit(false))} onKeyDown={onKey} aria-label={id ? "작업 수정" : "새 작업"}>
        <h3 className="modal-title">
          <ListChecks size={16} />
          <span>{id ? `작업 ${id} 수정` : "새 작업"}</span>
          <button type="button" className="icon modal-x" title="닫기 (Esc)" aria-label="닫기" disabled={busy} onClick={onClose}>
            <X size={14} />
          </button>
        </h3>
        {!id && (
          <div className="field-row">
            {repos.length > 1 && (
              <label className="field">
                <span className="field-label">프로젝트</span>
                <select
                  value={root}
                  disabled={busy}
                  onChange={(e) => {
                    setRoot(e.target.value);
                    setAgent(INBOX);
                  }}
                >
                  {repos.map((r) => (
                    <option key={r.root} value={r.root}>{r.name}</option>
                  ))}
                </select>
              </label>
            )}
            <label className="field">
              <span className="field-label">에이전트</span>
              <select value={agent} disabled={busy} onChange={(e) => setAgent(e.target.value)}>
                <option value={INBOX}>나중에 정하기</option>
                {agents.map((w) => (
                  <option key={w.path} value={w.path}>{nameOf(w)}</option>
                ))}
              </select>
            </label>
          </div>
        )}
        <input ref={titleRef} autoFocus className="new-issue-title" value={title} disabled={busy} placeholder="제목" aria-label="제목" onChange={(e) => setTitle(e.target.value)} />
        <MarkdownEditor value={now} onChange={setNow} placeholder="무엇을 왜" label="내용" disabled={busy} />
        <label className="field">
          <span className="field-label">세부</span>
          <textarea className="new-task-subs" rows={4} value={subs} disabled={busy} placeholder="한 줄에 하나" onChange={(e) => setSubs(e.target.value)} />
        </label>
        <label className="field">
          <span className="field-label">완료 기준</span>
          <input value={doneWhen} disabled={busy} onChange={(e) => setDoneWhen(e.target.value)} />
        </label>
        {err && <div className="dialog-error" role="alert"><span className="wrap">{err}</span></div>}
        <div className="dialog-foot">
          {!id && (
            <button type="button" disabled={!can} onClick={() => void submit(true)}>
              만들고 시작
            </button>
          )}
          <button type="submit" className="primary" disabled={!can}>
            {busy ? (id ? "저장하는 중…" : "만드는 중…") : id ? "저장" : "만들기"}
            {!busy && <kbd className="keycap">Ctrl ↵</kbd>}
          </button>
        </div>
      </form>
    </div>
  );
}
