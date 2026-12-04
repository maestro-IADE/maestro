import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ipc } from "./ipc";
import { panelBase, useStore } from "./store";
import { useSettings } from "./settings";
import { isImeComposing } from "./ime";
import { matchShortcut } from "./shortcuts";
import { moveHot } from "./quickModel";
import { rankPaths } from "./fileFindModel";
import { FileIcon } from "./fileIcons";
import { splitPath } from "./rightPanelModel";
import { Search } from "./icons";

// 파일 찾기 (Ctrl+P, docs/features/editor/file-explorer.md "파일 찾기"): the files of the folder the right panel shows
// (the agent on screen's worktree, else the project), matched as VS Code's quick open matches. Looks like 빠른 이동.

const LIMIT = 100;

/** The finder of this window, while the store says it's open. Mounted once per window, beside 빠른 이동. */
export function FileFinder() {
  const open = useStore((s) => s.findOpen);
  const base = useStore(panelBase);
  if (!open) return null;
  return createPortal(<FinderPanel base={base} onClose={() => useStore.getState().setFindOpen(false)} />, document.body);
}

// a folder's list, read once per opening (kept a minute for quick re-opens, and for the files tab's search)
const lists = new Map<string, { at: number; files: string[]; truncated: boolean }>();
const KEEP_MS = 60_000;

/** The files under `base` (as the tree's toggles say), from the last minute's read if there is one. */
export function filesOf(base: string, hidden: boolean, ignored: boolean): Promise<{ files: string[]; truncated: boolean }> {
  const key = `${base}|${hidden}|${ignored}`;
  const kept = lists.get(key);
  if (kept && Date.now() - kept.at < KEEP_MS) return Promise.resolve(kept);
  return ipc.listFiles(base, hidden, ignored).then((r) => {
    lists.set(key, { at: Date.now(), ...r });
    return r;
  });
}

function FinderPanel({ base, onClose }: { base: string | null; onClose: () => void }) {
  const hidden = useSettings((s) => s.showHidden);
  const ignored = useSettings((s) => s.showIgnored);
  const key = `${base}|${hidden}|${ignored}`;
  const [list, setList] = useState<{ files: string[]; truncated: boolean } | null>(() => {
    const kept = lists.get(key);
    return kept && Date.now() - kept.at < KEEP_MS ? kept : null;
  });
  const [err, setErr] = useState("");
  const [q, setQ] = useState("");
  const [hot, setHot] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const listEl = useRef<HTMLDivElement>(null);
  const picked = useRef(false);

  useEffect(() => {
    if (!base) return;
    let live = true;
    ipc.listFiles(base, hidden, ignored).then(
      (r) => {
        lists.set(key, { at: Date.now(), ...r });
        if (live) setList(r);
      },
      (e) => live && setErr(String(e)),
    );
    return () => void (live = false);
  }, [key]);

  const rows = useMemo(() => (list ? rankPaths(list.files, q, LIMIT) : []), [list, q]);
  const cur = hot >= 0 && hot < rows.length ? hot : rows.length ? 0 : -1;

  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    input.current?.focus();
    return () => {
      if (!picked.current && before?.isConnected) before.focus({ preventScroll: true });
    };
  }, []);
  useEffect(() => void listEl.current?.querySelector("[data-hot]")?.scrollIntoView({ block: "nearest" }), [cur]);

  const run = (rel: string | undefined, pin = false) => {
    if (!rel || !base) return;
    picked.current = true;
    onClose();
    useStore.getState().openEditor({ base, rel, diff: false }, pin);
  };

  const onKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (isImeComposing(e)) return;
    const sc = matchShortcut(e.nativeEvent);
    if (sc?.id === "findFile") {
      // Ctrl+P again: closes it
      onClose();
    } else if (sc?.id === "quickSwitch") {
      picked.current = true;
      onClose();
      useStore.getState().setQuickOpen(true);
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      setHot(moveHot(cur, rows.length, e.key === "ArrowDown" ? 1 : -1));
    } else if (e.key === "Enter") {
      // Ctrl+Enter: a lasting tab (a click or Enter opens a preview tab, as the tree does)
      run(rows[cur]?.path, e.ctrlKey || e.metaKey);
    } else if (e.key === "Escape") {
      onClose();
    } else if (e.key !== "Tab") return;
    e.preventDefault();
    e.stopPropagation();
  };

  return (
    <div className="modal-backdrop quick-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="quick" role="dialog" aria-modal="true" aria-label="파일 찾기">
        <label className="quick-input">
          <Search />
          <input
            ref={input}
            value={q}
            placeholder={base ? "파일 이름" : "프로젝트를 먼저 고르세요"}
            disabled={!base}
            spellCheck={false}
            autoComplete="off"
            role="combobox"
            aria-expanded="true"
            aria-controls="find-list"
            aria-activedescendant={cur >= 0 ? `find-${cur}` : undefined}
            onChange={(e) => {
              setQ(e.target.value);
              setHot(0);
            }}
            onKeyDown={onKey}
          />
        </label>
        <div ref={listEl} id="find-list" className="quick-list" role="listbox" aria-label="파일 찾기 결과">
          {rows.map((r, i) => {
            const { name, dir } = splitPath(r.path);
            const at = r.path.length - name.length;
            return (
              <div
                key={r.path}
                id={`find-${i}`}
                role="option"
                aria-selected={i === cur}
                className="quick-row"
                data-hot={i === cur || undefined}
                title={r.path}
                onMouseDown={(e) => e.preventDefault()}
                onMouseMove={() => i !== cur && setHot(i)}
                onClick={(e) => run(r.path, e.ctrlKey || e.metaKey)}
                onDoubleClick={() => run(r.path, true)}
              >
                <span className="quick-lead"><FileIcon path={name} /></span>
                <span className="quick-label ellipsis"><Marked text={name} hits={r.hits} from={at} /></span>
                {dir && <span className="quick-meta ellipsis"><Marked text={dir} hits={r.hits} from={0} /></span>}
              </div>
            );
          })}
          {base && list && !rows.length && <div className="quick-empty">{q.trim() ? "맞는 파일이 없어요" : "파일이 없어요"}</div>}
          {err && <div className="quick-empty err">{err}</div>}
        </div>
        <div className="quick-foot">{list?.truncated ? "파일이 많아 앞의 50,000개만 찾아요 · " : ""}Enter 열기 · Ctrl+Enter 고정 탭 · Esc 닫기</div>
      </div>
    </div>
  );
}

/** `text` with the matched characters (positions in the whole path, `text` starting at `from`) in bold. */
export function Marked({ text, hits, from }: { text: string; hits: number[]; from: number }) {
  if (!hits.length) return <>{text}</>;
  const on = new Set(hits.map((h) => h - from).filter((h) => h >= 0 && h < text.length));
  const parts: { t: string; b: boolean }[] = [];
  for (let i = 0; i < text.length; i++) {
    const b = on.has(i);
    const last = parts[parts.length - 1];
    if (last && last.b === b) last.t += text[i];
    else parts.push({ t: text[i], b });
  }
  return <>{parts.map((p, i) => (p.b ? <b key={i} className="find-hit">{p.t}</b> : <span key={i}>{p.t}</span>))}</>;
}
