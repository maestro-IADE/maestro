import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import { ipc } from "./ipc";
import { useStore } from "./store";
import { useSettings } from "./settings";
import { FileIcon } from "./fileIcons";
import { splitPath } from "./rightPanelModel";
import { rankPaths } from "./fileFindModel";
import { filesOf, Marked } from "./FileFinder";
import { CaretIcon, CaseSensitive, ListFilter, Regex, Search, WholeWord, X } from "./icons";
import { isImeComposing } from "./ime";

// The files tab's search (Ctrl+Shift+F, docs/features/editor/file-explorer.md "검색"): a box over the tree; while it
// has text the tree makes way for the files whose names match and the lines the text matches (search_text,
// filefind.rs), in the folder the panel shows. A hit opens its file at that line. ↑↓ walk the results from the box.

/** what typing waits for before looking in the files */
const WAIT_MS = 250;
/** the name matches shown above the lines */
const NAMES = 10;

/** How the lines are matched, and in which files (comma-separated globs). Kept by the panel, per window. */
export type SearchOpts = { caseSensitive: boolean; wholeWord: boolean; useRegex: boolean; include: string; exclude: string };
export const NO_SEARCH_OPTS: SearchOpts = { caseSensitive: false, wholeWord: false, useRegex: false, include: "", exclude: "" };

export type SearchBoxHandle = { focus: (query?: string) => void };
/** The results' keyboard: a highlighted row moved by ↑↓ and opened by Enter (`false`: none is highlighted). */
export type SearchResultsHandle = { move: (by: 1 | -1) => void; open: (pin: boolean) => boolean };

/** The box: the text, a clear button, 대소문자 구분 / 단어 단위 / 정규식, and 포함·제외 파일 under a filter button. */
export const SearchBox = forwardRef<
  SearchBoxHandle,
  { q: string; setQ: (q: string) => void; opts: SearchOpts; setOpts: (o: SearchOpts) => void; onAgain: () => void; results: React.RefObject<SearchResultsHandle | null> }
>(function SearchBox({ q, setQ, opts, setOpts, onAgain, results }, ref) {
  const input = useRef<HTMLInputElement>(null);
  const filtered = !!(opts.include.trim() || opts.exclude.trim());
  const [filters, setFilters] = useState(filtered);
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
  const toggle = (key: "caseSensitive" | "wholeWord" | "useRegex", title: string, Icon: typeof CaseSensitive) => (
    <button className="icon search-opt" title={title} aria-label={title} aria-pressed={opts[key]} onClick={() => setOpts({ ...opts, [key]: !opts[key] })}>
      <Icon size={14} />
    </button>
  );
  // Enter in any of the boxes: the highlighted result, else the same search again (files may have changed)
  const enter = (e: React.KeyboardEvent) => {
    if (!results.current?.open(e.ctrlKey || e.metaKey)) onAgain();
  };
  return (
    <div className="search-area">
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
            // ↑↓: walk the results; Enter: open the highlighted one (Ctrl: a lasting tab); Esc: back to the tree
            if (e.key === "ArrowDown" || e.key === "ArrowUp") results.current?.move(e.key === "ArrowDown" ? 1 : -1);
            else if (e.key === "Enter") enter(e);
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
        {toggle("caseSensitive", "대소문자 구분", CaseSensitive)}
        {toggle("wholeWord", "단어 단위로", WholeWord)}
        {toggle("useRegex", "정규식", Regex)}
        <button
          className="icon search-opt"
          title={filtered ? `포함·제외 파일 (${[opts.include.trim() && `포함 ${opts.include.trim()}`, opts.exclude.trim() && `제외 ${opts.exclude.trim()}`].filter(Boolean).join(" · ")})` : "포함·제외 파일"}
          aria-label="포함·제외 파일"
          aria-expanded={filters}
          aria-pressed={filters || filtered}
          onClick={() => setFilters(!filters)}
        >
          <ListFilter size={14} />
        </button>
      </div>
      {filters && (
        <>
          {(["include", "exclude"] as const).map((key) => (
            <div key={key} className="search-box search-filter">
              <input
                value={opts[key]}
                placeholder={key === "include" ? "포함할 파일 (*.ts, src/**)" : "제외할 파일 (*.min.js, dist)"}
                aria-label={key === "include" ? "포함할 파일" : "제외할 파일"}
                spellCheck={false}
                autoComplete="off"
                onChange={(e) => setOpts({ ...opts, [key]: e.target.value })}
                onKeyDown={(e) => {
                  if (isImeComposing(e) || e.key !== "Enter") return;
                  e.preventDefault();
                  enter(e);
                }}
              />
              {opts[key] && (
                <button className="icon search-opt" title="지우기" aria-label={key === "include" ? "포함할 파일 지우기" : "제외할 파일 지우기"} onClick={() => setOpts({ ...opts, [key]: "" })}>
                  <X size={14} />
                </button>
              )}
            </div>
          ))}
        </>
      )}
    </div>
  );
});

type Result = Awaited<ReturnType<typeof ipc.searchText>>;

/** In place of the tree while the box has text: the files by name, then the lines the text matches. Kept mounted
 * (hidden) so a look at the changes keeps them. */
export const SearchResults = forwardRef<SearchResultsHandle, { base: string; q: string; opts: SearchOpts; again: number; visible: boolean }>(function SearchResults(
  { base, q, opts, again, visible },
  ref,
) {
  const hidden = useSettings((s) => s.showHidden);
  const ignored = useSettings((s) => s.showIgnored);
  const [res, setRes] = useState<Result | null>(null);
  const [files, setFiles] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [shut, setShut] = useState<string[]>([]);
  // the 파일 / 내용 sections folded by a press on their heads (kept across searches)
  const [namesShut, setNamesShut] = useState(false);
  const [textShut, setTextShut] = useState(false);
  // the row ↑↓ highlighted (its key), none until they're pressed
  const [hot, setHot] = useState<string | null>(null);
  const seq = useRef(0);
  const box = useRef<HTMLDivElement>(null);
  const query = q.trim() ? q : "";
  const { caseSensitive, wholeWord, useRegex, include, exclude } = opts;

  useEffect(() => {
    const n = ++seq.current;
    setHot(null);
    if (!query) {
      setRes(null);
      setBusy(false);
      setErr("");
      return;
    }
    setBusy(true);
    const t = setTimeout(() => {
      filesOf(base, hidden, ignored).then((r) => n === seq.current && setFiles(r.files), () => {});
      ipc.searchText(base, query, { caseSensitive, wholeWord, useRegex, include, exclude, hidden, ignored }).then(
        (r) => {
          if (n !== seq.current) return;
          setRes(r);
          setErr("");
          setShut([]);
          setBusy(false);
        },
        (e) => {
          if (n !== seq.current) return;
          setRes(null);
          setErr(String(e));
          setBusy(false);
        },
      );
    }, WAIT_MS);
    return () => clearTimeout(t);
  }, [query, caseSensitive, wholeWord, useRegex, include, exclude, hidden, ignored, base, again]);

  const names = useMemo(() => (query && files ? rankPaths(files, query, NAMES) : []), [files, query]);
  const hits = res?.files.reduce((n, f) => n + f.hits.length, 0) ?? 0;
  const openAt = (rel: string, h: { line: number; col: number; end: number }, pin: boolean) => useStore.getState().openAt(base, rel, h.line, h.col, h.end, pin);
  const openFile = (rel: string, pin: boolean) => useStore.getState().openEditor({ base, rel, diff: false }, pin);
  const fold = (path: string) => setShut((s) => (s.includes(path) ? s.filter((p) => p !== path) : [...s, path]));

  // every row as ↑↓ walks them, in the order they're drawn: the names, then each file and its lines (a folded
  // section's rows aren't drawn, so aren't walked)
  const rows: { key: string; act: (pin: boolean) => void }[] = [
    ...(namesShut ? [] : names.map((m) => ({ key: `n:${m.path}`, act: (pin: boolean) => openFile(m.path, pin) }))),
    ...((textShut ? null : res)?.files.flatMap((f) => [
      { key: `f:${f.path}`, act: () => fold(f.path) },
      ...(shut.includes(f.path) ? [] : f.hits.map((h, i) => ({ key: `h:${f.path}:${i}`, act: (pin: boolean) => openAt(f.path, h, pin) }))),
    ]) ?? []),
  ];
  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  const hotRef = useRef(hot);
  hotRef.current = hot;
  useImperativeHandle(ref, () => ({
    move: (by) => {
      const list = rowsRef.current;
      if (!list.length) return;
      const at = list.findIndex((r) => r.key === hotRef.current);
      const next = at < 0 ? (by === 1 ? 0 : list.length - 1) : Math.min(list.length - 1, Math.max(0, at + by));
      setHot(list[next].key);
    },
    open: (pin) => {
      const row = rowsRef.current.find((r) => r.key === hotRef.current);
      row?.act(pin);
      return !!row;
    },
  }));
  useEffect(() => void box.current?.querySelector("[data-hot]")?.scrollIntoView({ block: "nearest" }), [hot]);
  const hotOf = (key: string) => (key === hot ? true : undefined);
  /** a section's head: its caret and name, pressed (or Enter / Space on it) to fold the section */
  const head = (name: string, open: boolean, flip: () => void, sum?: React.ReactNode) => (
    <div
      className="search-head"
      role="button"
      tabIndex={0}
      aria-expanded={open}
      title={open ? "접기" : "펼치기"}
      onClick={flip}
      onKeyDown={(e) => {
        if (e.key !== "Enter" && e.key !== " ") return;
        e.preventDefault();
        flip();
      }}
    >
      <span className="caret" data-open={open || undefined}><CaretIcon size={12} /></span>
      {name}
      {sum}
    </div>
  );

  return (
    <div ref={box} className="rp-body search-results" hidden={!visible}>
      {names.length > 0 && (
        <>
          {head("파일", !namesShut, () => setNamesShut(!namesShut), <span className="search-sum">{names.length}</span>)}
          {!namesShut && names.map((m) => {
            const { name, dir } = splitPath(m.path);
            return (
              <div
                key={m.path}
                className="search-file-row tree-row"
                data-hot={hotOf(`n:${m.path}`)}
                title={m.path}
                onClick={() => openFile(m.path, false)}
                onDoubleClick={() => openFile(m.path, true)}
              >
                <FileIcon className="tree-icon" path={name} />
                <span className="search-name ellipsis"><Marked text={name} hits={m.hits} from={m.path.length - name.length} /></span>
                {dir && <span className="search-dir ellipsis">{dir}</span>}
              </div>
            );
          })}
        </>
      )}
      {head(
        "내용",
        !textShut,
        () => setTextShut(!textShut),
        <span className="search-sum" aria-live="polite">
          {busy && !res && !err ? "찾는 중…" : err ? <span className="err">{err}</span> : res && hits === 0 ? "없어요" : res ? `파일 ${res.files.length}개 · ${hits}곳${res.truncated ? " · 많아서 일부만" : ""}` : ""}
        </span>,
      )}
      {!textShut && res?.files.map((f) => {
        const { name, dir } = splitPath(f.path);
        const isShut = shut.includes(f.path);
        return (
          <div key={f.path} className="search-file">
            <div className="search-file-row tree-row" data-hot={hotOf(`f:${f.path}`)} title={f.path} onClick={() => fold(f.path)}>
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
                  data-hot={hotOf(`h:${f.path}:${i}`)}
                  title={`${f.path}:${h.line}`}
                  onClick={() => openAt(f.path, h, false)}
                  onDoubleClick={() => openAt(f.path, h, true)}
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
