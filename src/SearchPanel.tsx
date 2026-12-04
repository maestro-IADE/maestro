import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import { ipc } from "./ipc";
import { useStore } from "./store";
import { useSettings } from "./settings";
import { FileIcon } from "./fileIcons";
import { splitPath } from "./rightPanelModel";
import { CaretIcon, CaseSensitive } from "./icons";
import { isImeComposing } from "./ime";

// The right panel's 검색 tab (Ctrl+Shift+F, docs/features/editor/file-explorer.md "검색"): text in the files of the
// folder the panel shows (search_text, filefind.rs), file by file; a hit opens its file at that line.

type Result = Awaited<ReturnType<typeof ipc.searchText>>;

/** what typing waits for before searching */
const WAIT_MS = 250;

export type SearchHandle = { focus: (query?: string) => void };

export const SearchPanel = forwardRef<SearchHandle, { base: string; visible: boolean }>(function SearchPanel({ base, visible }, ref) {
  const hidden = useSettings((s) => s.showHidden);
  const ignored = useSettings((s) => s.showIgnored);
  const [q, setQ] = useState("");
  const [caseSensitive, setCase] = useState(false);
  const [res, setRes] = useState<Result | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [shut, setShut] = useState<string[]>([]);
  const input = useRef<HTMLInputElement>(null);
  const seq = useRef(0);
  const [again, setAgain] = useState(0);

  useImperativeHandle(ref, () => ({
    focus: (query) => {
      if (query) setQ(query);
      // (after the tab shows)
      requestAnimationFrame(() => {
        input.current?.focus();
        input.current?.select();
      });
    },
  }));

  useEffect(() => {
    const n = ++seq.current;
    if (!q.trim()) {
      setRes(null);
      setBusy(false);
      setErr("");
      return;
    }
    setBusy(true);
    const t = setTimeout(() => {
      ipc.searchText(base, q, { caseSensitive, hidden, ignored }).then(
        (r) => {
          if (n !== seq.current) return;
          setRes(r);
          setErr("");
          setShut([]);
          setBusy(false);
        },
        (e) => {
          if (n !== seq.current) return;
          setErr(String(e));
          setBusy(false);
        },
      );
    }, WAIT_MS);
    return () => clearTimeout(t);
  }, [q, caseSensitive, hidden, ignored, base, again]);

  const hits = res?.files.reduce((n, f) => n + f.hits.length, 0) ?? 0;
  const open = (rel: string, h: { line: number; col: number; end: number }, pin: boolean) => useStore.getState().openAt(base, rel, h.line, h.col, h.end, pin);

  return (
    <div className="rp-body search-tab" hidden={!visible}>
      <div className="search-box">
        <input
          ref={input}
          value={q}
          placeholder="검색"
          aria-label="파일에서 검색"
          spellCheck={false}
          autoComplete="off"
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (isImeComposing(e)) return;
            // Enter: the same search again (files may have changed)
            if (e.key === "Enter") setAgain((n) => n + 1);
            else if (e.key === "Escape" && q) setQ("");
            else return;
            e.preventDefault();
          }}
        />
        <button className="icon search-opt" title="대소문자 구분" aria-label="대소문자 구분" aria-pressed={caseSensitive} onClick={() => setCase(!caseSensitive)}>
          <CaseSensitive size={14} />
        </button>
      </div>
      {q.trim() && (
        <div className="search-sum" aria-live="polite">
          {busy && !res ? "찾는 중…" : err ? <span className="err">{err}</span> : res && hits === 0 ? "찾지 못했어요" : res ? `파일 ${res.files.length}개 · ${hits}곳${res.truncated ? " · 많아서 일부만" : ""}` : ""}
        </div>
      )}
      {res?.files.map((f) => {
        const { name, dir } = splitPath(f.path);
        const isShut = shut.includes(f.path);
        return (
          <div key={f.path} className="search-file">
            <div className="search-file-row tree-row" title={f.path} onClick={() => setShut(isShut ? shut.filter((p) => p !== f.path) : [...shut, f.path])}>
              <span className="tree-caret caret" data-open={!isShut || undefined}><CaretIcon size={12} /></span>
              <FileIcon className="tree-icon" path={name} />
              <span className="search-name ellipsis">{name}</span>
              {dir && <span className="search-dir ellipsis">{dir}</span>}
              <span className="search-count">{f.hits.length}</span>
            </div>
            {!isShut &&
              f.hits.map((h, i) => (
                <div
                  key={i}
                  className="search-hit tree-row"
                  title={`${f.path}:${h.line}`}
                  onClick={() => open(f.path, h, false)}
                  onDoubleClick={() => open(f.path, h, true)}
                >
                  <span className="ellipsis">
                    {[...h.text].slice(0, h.from).join("")}
                    <mark>{[...h.text].slice(h.from, h.to).join("")}</mark>
                    {[...h.text].slice(h.to).join("")}
                  </span>
                </div>
              ))}
          </div>
        );
      })}
    </div>
  );
});
