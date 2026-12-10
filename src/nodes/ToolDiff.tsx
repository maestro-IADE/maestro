import { useMemo, useState, type ReactNode } from "react";
import { clipLines, relPath, toolPreview, type ToolPreview } from "../toolPreview";

const PREFIX = { " ": " ", "+": "+", "-": "-", "@": "" } as const;

/**
 * A file change's preview (toolPreview.ts): path, +/− counts or line count, then the first `rows` lines and
 * "N줄 더 보기". Expanded it is still bounded (MAX_LINES, the box's max-height scroll). hidePath: the caller's own
 * header already shows the path (ToolRow).
 */
export function ToolPreviewView({ p, rows, root, hidePath }: { p: ToolPreview; rows: number; root?: string; hidePath?: boolean }) {
  const [all, setAll] = useState(false);
  const shown = all ? p.lines : p.lines.slice(0, rows);
  const hidden = p.lines.length - rows;
  return (
    <div className="tool-diff">
      <div className="tool-diff-head">
        {!hidePath && p.path && <span className="ellipsis" title={p.path}>{relPath(p.path, root)}</span>}
        {p.kind === "diff" ? (
          <span className="tool-diff-stat"><span className="merge-add">+{p.adds}</span> <span className="merge-del">−{p.dels}</span></span>
        ) : (
          p.lines.length > 0 && <span className="muted small">{p.total}줄</span>
        )}
        {p.note && <span className="muted small">{p.note}</span>}
      </div>
      {shown.length > 0 && (
        <div className="tool-diff-lines nowheel">
          {shown.map((l, i) => (
            <div key={i} className="dl" data-op={l.op}>{PREFIX[l.op]}{l.text}</div>
          ))}
        </div>
      )}
      {hidden > 0 && (
        <button className="link muted small" onClick={() => setAll(!all)}>{all ? "접기" : `${hidden}줄 더 보기`}</button>
      )}
      {all && p.cut > 0 && <div className="muted small">… {p.cut}줄은 너무 길어 생략했어요</div>}
    </div>
  );
}

/** The preview of a tool call when it changes a file (Edit, MultiEdit, Write, NotebookEdit), else `fallback`. */
export function ToolInputPreview({ name, input, rows, root, fallback }: { name: string; input: any; rows: number; root?: string; fallback: ReactNode }) {
  const p = useMemo(() => toolPreview(name, input), [name, input]);
  if (isScreenInput(input)) return <ScreenPreview input={input} />;
  return p ? <ToolPreviewView p={p} rows={rows} root={root} /> : <>{fallback}</>;
}

/** `maestro screen click|type` (screen.rs): Maestro's own card, not an agent tool */
export const isScreenInput = (i: any): boolean => (i?.action === "click" || i?.action === "type") && "window" in (i ?? {});

/** The text to type: a long one is cut with "…(N줄 더)" that opens the rest, so nothing is out of sight unsaid */
function TypedText({ text, enter }: { text: string; enter: boolean }) {
  const [all, setAll] = useState(false);
  const { shown, more } = clipLines(text, all ? Infinity : 12);
  return (
    <>
      <pre style={{ margin: 0, whiteSpace: "pre-wrap", wordBreak: "break-all" }}>{shown}{!more && enter ? " ⏎" : ""}</pre>
      {more > 0 && (
        <button className="link small" onClick={() => setAll(true)}>…({more}줄 더)</button>
      )}
    </>
  );
}

/** The click's place (a picture with a mark in the middle of the point) or the text to type */
function ScreenPreview({ input }: { input: any }) {
  const src = typeof input.preview === "string" && input.preview.startsWith("data:image/png;base64,") ? input.preview : null;
  // the program's full path, not only the title (a window names itself) or a file name (a copy takes any)
  const warns: string[] = Array.isArray(input.warnings) ? input.warnings.filter((w: unknown) => typeof w === "string") : [];
  const app = (
    <>
      <div className="muted small">창: {input.window || "제목 없음"}</div>
      <div className="small" style={{ wordBreak: "break-all" }}>프로그램: {input.app || "알 수 없음"}</div>
      {warns.map((w) => (
        <div key={w} className="small" style={{ color: "#e5484d" }}>⚠ {w}</div>
      ))}
    </>
  );
  if (input.action === "type")
    return (
      <div className="approval-body nowheel" style={{ maxHeight: "none" }}>
        {app}
        <div className="muted small">{input.lines ?? 1}줄 · {input.chars ?? String(input.text ?? "").length}자</div>
        <TypedText text={String(input.text ?? "")} enter={!!input.enter} />
        {src && <img src={src} alt="쓸 창" style={{ display: "block", maxWidth: "100%", marginTop: 4 }} />}
      </div>
    );
  const [mx, my, mw, mh] = Array.isArray(input.mark) ? input.mark : [0, 0, 0, 0];
  return (
    <div className="approval-body nowheel" style={{ maxHeight: "none" }}>
      {app}
      <div className="muted small">({input.x}, {input.y}) · {input.button}</div>
      {src && (
        <div style={{ position: "relative", marginTop: 4, maxWidth: "100%", width: mw || undefined }}>
          <img src={src} alt="클릭할 자리" style={{ display: "block", width: "100%" }} />
          {mw > 0 && mh > 0 && (
            <span
              style={{ position: "absolute", left: `${(mx / mw) * 100}%`, top: `${(my / mh) * 100}%`, width: 14, height: 14, margin: "-7px 0 0 -7px", border: "2px solid #e5484d", borderRadius: "50%", pointerEvents: "none" }}
            />
          )}
        </div>
      )}
    </div>
  );
}
