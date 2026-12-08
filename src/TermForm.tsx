import { useState } from "react";
import { sameFolder, useTermList } from "./termList";
import { createPortal } from "react-dom";
import { ipc } from "./ipc";
import { Play, SquareTerminal, X } from "./icons";
import { useShells, useTermForm, type TermFormReq } from "./runs";
import { useStore } from "./store";

/** what the command box of a new 예약 실행 shows, and what Tab in it fills in */
const RUN_EXAMPLE = "npm run dev";

/** A folder under the worktree as typed: "/" between parts, none for its top; null when it isn't one (".." or a drive). */
function cleanDir(d: string): string | null {
  const s = d.trim().replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
  if (!s || s === ".") return "";
  if (s.includes(":") || s.split("/").includes("..")) return null;
  return s
    .split("/")
    .filter((p) => p && p !== ".")
    .join("/");
}

/** The popup of a new terminal, a new 예약 실행, or one being changed (runs.ts `useTermForm`); main window. */
export function TermFormHost() {
  const req = useTermForm((s) => s.req);
  return req ? createPortal(<TermForm key={`${req.kind}:${req.folder}:${req.kind === "run" ? (req.run?.name ?? "") : ""}`} req={req} />, document.body) : null;
}

/**
 * 새 터미널: its name (none: the shell's), shell and folder; Enter makes it at once with the default shell.
 * 새 예약 실행 / 예약 실행 편집: name, command (Tab in it empty fills in the example), shell and folder; a new name
 * renames it in place.
 */
function TermForm({ req }: { req: TermFormReq }) {
  const shells = useShells();
  const run = req.kind === "run" ? req.run : undefined;
  const [name, setName] = useState(run?.name ?? "");
  const [command, setCommand] = useState(run?.command ?? "");
  const [shell, setShell] = useState(run?.shell ?? "");
  const [dir, setDir] = useState(run?.dir ?? "");
  const close = useTermForm.getState().close;
  const isRun = req.kind === "run";
  const folder = cleanDir(dir);
  const ok = folder !== null && (!isRun || (!!name.trim() && !!command.trim()));
  // the default shell is no choice of its own: kept as none, so a change of the default follows
  const picked = shell && shell !== shells[0]?.id ? shell : undefined;
  const submit = () => {
    if (!ok) return;
    if (req.kind === "term") {
      useStore.getState().addTerminal(req.folder, { name: name.trim() || undefined, shell: picked, dir: folder || undefined });
      close();
      return;
    }
    const saved = { name: name.trim(), command: command.trim(), shell: picked, dir: folder || undefined };
    ipc.putProjectRun(req.root, saved, run?.name).then(() => {
      // its terminals stay its own under the new name (their card is still this 예약 실행's)
      if (run && run.name !== saved.name) {
        const s = useStore.getState();
        const rootOf = (cwd: string) => s.worktrees.find((w) => sameFolder(w.folder, cwd))?.root ?? s.repos.find((r) => sameFolder(r.root, cwd))?.root;
        for (const t of useTermList.getState().terms) if (t.run === run.name && rootOf(t.cwd) === req.root) useTermList.getState().patch(t.id, { run: saved.name, ...(t.name === run.name ? { name: saved.name } : {}) });
      }
      close();
    }, useStore.getState().setError);
  };
  const title = req.kind === "term" ? "새 터미널" : run ? "예약 실행 편집" : "새 예약 실행";
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <form
        className="modal form-dialog term-form"
        aria-label={title}
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Escape") {
            e.preventDefault();
            close();
          }
        }}
      >
        <h3 className="modal-title">
          {isRun ? <Play size={16} /> : <SquareTerminal size={16} />}
          <span className="ellipsis">{title}</span>
          <button type="button" className="icon modal-x" title="닫기 (Esc)" aria-label="닫기" onClick={close}>
            <X size={14} />
          </button>
        </h3>
        <label className="field">
          <span className="field-label">이름</span>
          <input autoFocus value={name} maxLength={40} spellCheck={false} autoComplete="off" placeholder={isRun ? "dev" : (shells.find((s) => s.id === (shell || shells[0]?.id))?.id ?? "")} onChange={(e) => setName(e.target.value)} />
        </label>
        {isRun && (
          <label className="field">
            <span className="field-label">명령</span>
            <input
              value={command}
              spellCheck={false}
              autoComplete="off"
              placeholder={RUN_EXAMPLE}
              className="mono"
              onChange={(e) => setCommand(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Tab" && !e.shiftKey && !command) {
                  e.preventDefault();
                  setCommand(RUN_EXAMPLE);
                }
              }}
            />
          </label>
        )}
        <div className="field-row">
          <label className="field">
            <span className="field-label">셸</span>
            <select value={shell || shells[0]?.id || ""} onChange={(e) => setShell(e.target.value)}>
              {shells.map((s, i) => (
                <option key={s.id} value={s.id}>
                  {i === 0 ? `${s.name} (기본)` : s.name}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span className="field-label">폴더</span>
            <input value={dir} spellCheck={false} autoComplete="off" placeholder="워크트리 맨 위" aria-invalid={folder === null || undefined} className="mono" onChange={(e) => setDir(e.target.value)} />
          </label>
        </div>
        {folder === null && <p className="field-hint" data-err>워크트리 안 폴더로 써 주세요 (예: apps/web)</p>}
        <div className="dialog-foot">
          <button type="button" onClick={close}>
            취소
          </button>
          <button type="submit" className="primary" disabled={!ok}>
            {req.kind === "term" ? "만들기" : "저장"}
          </button>
        </div>
      </form>
    </div>
  );
}
