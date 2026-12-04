import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { monaco } from "./monaco";
import { isImeComposing } from "./ime";
import { ipc } from "./ipc";
import { useStore } from "./store";
import { clearComments, commentMessage, setComment, useAgentComments, type DiffComment } from "./diffComments";
import { ask } from "./ui/Confirm";

// Line comments in the 변경 비교 view (docs/features/editor/diff-comments.md): a click on a line's number or the
// margin before it opens a small note; noted lines get a mark; the header sends all of the agent's notes at once.

type Open = { line: number; quote: string; text: string; x: number; y: number };

const GUTTER = new Set([monaco.editor.MouseTargetType.GUTTER_GLYPH_MARGIN, monaco.editor.MouseTargetType.GUTTER_LINE_NUMBERS, monaco.editor.MouseTargetType.GUTTER_LINE_DECORATIONS]);

/**
 * Comments on the diff's right side (`editor`, once mounted) of file `rel`, kept for agent `agent`: the agent the
 * notes go to, by its key (not the file's folder: each agent working in a folder has its own notes on the folder's
 * files; CodeView picks it, worktreeModel.ts `commentAgent`). null: not an agent's folder, nothing to comment on.
 * Returns the popup to render.
 */
export function useDiffCommenting(editor: monaco.editor.ICodeEditor | null, agent: string | null, rel: string) {
  const all = useAgentComments(agent ?? "");
  const mine = all.filter((c) => c.rel === rel);
  const [open, setOpen] = useState<Open | null>(null);
  const marks = useRef<monaco.editor.IEditorDecorationsCollection | null>(null);
  const hover = useRef<monaco.editor.IEditorDecorationsCollection | null>(null);
  const mineRef = useRef(mine);
  mineRef.current = mine;

  useEffect(() => {
    if (!editor || !agent) return;
    editor.updateOptions({ glyphMargin: true });
    marks.current = editor.createDecorationsCollection();
    hover.current = editor.createDecorationsCollection();
    const down = editor.onMouseDown((e) => {
      const line = e.target.position?.lineNumber;
      if (!line || !GUTTER.has(e.target.type)) return;
      e.event.preventDefault();
      const had = mineRef.current.find((c) => c.line === line);
      setOpen({ line, quote: editor.getModel()?.getLineContent(line) ?? "", text: had?.text ?? "", x: e.event.posx, y: e.event.posy });
    });
    // a + before the line under the pointer: where a click adds a note
    const move = editor.onMouseMove((e) => {
      const line = e.target.position?.lineNumber;
      const noted = line != null && mineRef.current.some((c) => c.line === line);
      hover.current?.set(line && !noted ? [{ range: new monaco.Range(line, 1, line, 1), options: { glyphMarginClassName: "cmt-add" } }] : []);
    });
    const leave = editor.onMouseLeave(() => hover.current?.clear());
    return () => {
      down.dispose();
      move.dispose();
      leave.dispose();
      marks.current?.clear();
      hover.current?.clear();
    };
  }, [editor, agent]);

  // the noted lines: a mark in the margin, a tint on the line, the note on hover
  useEffect(() => {
    marks.current?.set(
      mine.map((c) => ({
        range: new monaco.Range(c.line, 1, c.line, 1),
        options: { isWholeLine: true, className: "cmt-line", glyphMarginClassName: "cmt-mark", glyphMarginHoverMessage: { value: c.text } },
      })),
    );
  }, [editor, mine.map((c) => `${c.line}:${c.text}`).join("|")]);

  const pop =
    open && agent ? (
      <CommentPop
        at={open}
        onClose={() => setOpen(null)}
        onSave={(text) => {
          setComment(agent, { rel, line: open.line, quote: open.quote, text });
          setOpen(null);
        }}
      />
    ) : null;
  return { pop, count: all.length };
}

/** The note editor at the click: Enter keeps it (Shift+Enter a new line), an emptied note goes, Esc closes. */
function CommentPop({ at, onSave, onClose }: { at: Open; onSave: (text: string) => void; onClose: () => void }) {
  const [text, setText] = useState(at.text);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const out = (e: MouseEvent) => !box.current?.contains(e.target as Node) && onClose();
    window.addEventListener("mousedown", out, true);
    return () => window.removeEventListener("mousedown", out, true);
  }, []);
  const left = Math.max(8, Math.min(at.x, window.innerWidth - 328));
  const top = Math.min(at.y + 12, window.innerHeight - 160);
  return createPortal(
    <div ref={box} className="cmt-pop nokey" style={{ left, top }}>
      <div className="muted small">{at.line}번째 줄</div>
      <textarea
        autoFocus
        value={text}
        placeholder="코멘트"
        rows={3}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.stopPropagation();
            onClose();
          } else if (e.key === "Enter" && !e.shiftKey && !isImeComposing(e)) {
            e.preventDefault();
            onSave(text);
          }
        }}
      />
      <div className="cmt-acts">
        {at.text && (
          <button className="danger" onClick={() => onSave("")}>
            삭제
          </button>
        )}
        <span className="spacer" />
        <button onClick={onClose}>취소</button>
        <button className="primary" disabled={!text.trim()} onClick={() => onSave(text)}>
          저장
        </button>
      </div>
    </div>,
    document.body,
  );
}

/**
 * The header's 코멘트 N개 보내기: every note kept for agent `agent` (on all files) sent to it as one message, then
 * they're gone; the ✕ throws them away. Nothing when there are none.
 */
export function SendComments({ agent, root }: { agent: string; root: string }) {
  const list = useAgentComments(agent);
  const [busy, setBusy] = useState(false);
  if (!list.length) return null;
  const send = async (items: DiffComment[]) => {
    setBusy(true);
    try {
      await ipc.send(root, agent, commentMessage(items));
      clearComments(agent);
    } catch (e) {
      useStore.getState().setError(String(e));
    } finally {
      setBusy(false);
    }
  };
  const drop = async () => {
    if (await ask({ title: `코멘트 ${list.length}개를 버릴까요?`, confirm: "버리기", danger: true })) clearComments(agent);
  };
  return (
    <span className="cmt-send">
      <button className="primary" disabled={busy} title={list.map((c) => `${c.rel}:${c.line} ${c.text}`).join("\n")} onClick={() => void send(list)}>
        {busy ? "보내는 중…" : `코멘트 ${list.length}개 보내기`}
      </button>
      <button className="link muted small" disabled={busy} onClick={() => void drop()}>
        버리기
      </button>
    </span>
  );
}
