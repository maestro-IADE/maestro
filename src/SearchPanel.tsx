import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import { ipc } from "./ipc";
import { useStore } from "./store";
import { useSettings } from "./settings";
import { FileIcon } from "./fileIcons";
import { splitPath } from "./rightPanelModel";
import { rankPaths } from "./fileFindModel";
import { filesOf, Marked } from "./FileFinder";
import { CaretIcon, CaseSensitive, Search, X } from "./icons";
import { isImeComposing } from "./ime";

// The files tab's search (Ctrl+Shift+F, docs/features/editor/file-explorer.md "검색"): a box over the tree; while it
// has text the tree makes way for the files whose names match and the lines with the text in them (search_text,
// filefind.rs), in the folder the panel shows. A hit opens its file at that line.

/** what typing waits for before looking in the files */
const WAIT_MS = 250;
/** the name matches shown above the lines */
const NAMES = 10;

export type SearchBoxHandle = { focus: (query?: string) => void };

/** The box: the text, a clear button and 대소문자 구분. */
export const SearchBox = forwardRef<SearchBoxHandle, { q: string; setQ: (q: string) => void; caseSensitive: boolean; setCase: (on: boolean) => void; onAgain: () => void }>(
  function SearchBox({ q, setQ, caseSensitive, setCase, onAgain }, ref) {
    const input = useRef<HTMLInputElement>(null);
    useImperativeHandle(ref, () => ({
      focus: (query) => {
        if (query) setQ(query);
        // (after the files tab shows)
        requestAnimationFrame(() => {
          input.current?.focus();
          input.current?.select();
        });
      },
    }));
    return (
      <div className="search-box">
        <Search size={14} className="search-glass" />
        <input
          ref={input}
          value={q}
          placeholder="검색"
          aria-label="파일 검색"
          title="파일 검색 (Ctrl+Shift+F)"
          spellCheck={false}
          autoComplete="off"
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (isImeComposing(e)) return;
            // Enter: the same search again (files may have changed); Esc: back to the tree
            if (e.key === "Enter") onAgain();
            else if (e.key === "Escape" && q) setQ("");
            else return;
            e.preventDefault();
          }}
        />
        {q && (
          <button className="icon search-opt" title="지우기" aria-label="검색 지우기" onClick={() => setQ("")}>
            <X size={14} />
          </button>
        )}
        <button className="icon search-opt" title="대소문자 구분" aria-label="대소문자 구분" aria-pressed={caseSensitive} onClick={() => setCase(!caseSensitive)}>
          <CaseSensitive size={14} />
        </button>
      </div>
    );
  },
);

type Result = Awaited<ReturnType<typeof ipc.searchText>>;

/** In place of the tree while the box has text: the files by name, then the lines with the text. Kept mounted (hidden)
 * so a look at the changes keeps them. */
export function SearchResults({ base, q, caseSensitive, again, visible }: { base: string; q: string; caseSensitive: boolean; again: number; visible: boolean }) {
  const hidden = useSettings((s) => s.showHidden);
  const ignored = useSettings((s) => s.showIgnored);
  const [res, setRes] = useState<Result | null>(null);
  const [files, setFiles] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [shut, setShut] = useState<string[]>([]);
  const seq = useRef(0);
  const query = q.trim() ? q : "";

  useEffect(() => {
    const n = ++seq.current;
    if (!query) {
      setRes(null);
      setBusy(false);
      setErr("");
      return;
    }
    setBusy(true);
    const t = setTimeout(() => {
      filesOf(base, hidden, ignored).then((r) => n === seq.current && setFiles(r.files), () => {});
      ipc.searchText(base, query, { caseSensitive, hidden, ignored }).then(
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
  }, [query, caseSensitive, hidden, ignored, base, again]);

  const names = useMemo(() => (query && files ? rankPaths(files, query, NAMES) : []), [files, query]);
  const hits = res?.files.reduce((n, f) => n + f.hits.length, 0) ?? 0;
  const openAt = (rel: string, h: { line: number; col: number; end: number }, pin: boolean) => useStore.getState().openAt(base, rel, h.line, h.col, h.end, pin);
  const openFile = (rel: string, pin: boolean) => useStore.getState().openEditor({ base, rel, diff: false }, pin);

  return (
    <div className="rp-body search-results" hidden={!visible}>
      {names.length > 0 && (
        <>
          <div className="search-head">파일</div>
          {names.map((m) => {
            const { name, dir } = splitPath(m.path);
            return (
              <div key={m.path} className="search-file-row tree-row" title={m.path} onClick={() => openFile(m.path, false)} onDoubleClick={() => openFile(m.path, true)}>
                <FileIcon className="tree-icon" path={name} />
                <span className="search-name ellipsis"><Marked text={name} hits={m.hits} from={m.path.length - name.length} /></span>
                {dir && <span className="search-dir ellipsis">{dir}</span>}
              </div>
            );
          })}
        </>
      )}
      <div className="search-head">
        내용
        <span className="search-sum" aria-live="polite">
          {busy && !res ? "찾는 중…" : err ? <span className="err">{err}</span> : res && hits === 0 ? "없어요" : res ? `파일 ${res.files.length}개 · ${hits}곳${res.truncated ? " · 많아서 일부만" : ""}` : ""}
        </span>
      </div>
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
                <div key={i} className="search-hit tree-row" title={`${f.path}:${h.line}`} onClick={() => openAt(f.path, h, false)} onDoubleClick={() => openAt(f.path, h, true)}>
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
}
