import { useEffect, useState } from "react";
import { ipc } from "./ipc";
import { useSettings } from "./settings";

// 파일 찾기's file list (Ctrl+P, docs/features/editor/file-explorer.md "파일 찾기"): the files of the folder the right
// panel shows (the agent on screen's worktree, else the project). The palette that shows them is 빠른 이동's 파일 list
// (QuickSwitch.tsx); the right panel's 검색 tab reads the same list.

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

/** The files under `base` for one opening: the last minute's list at once if there is one, then a fresh read. */
export function useFileList(base: string | null): { list: { files: string[]; truncated: boolean } | null; err: string } {
  const hidden = useSettings((s) => s.showHidden);
  const ignored = useSettings((s) => s.showIgnored);
  const key = `${base}|${hidden}|${ignored}`;
  const [list, setList] = useState<{ files: string[]; truncated: boolean } | null>(() => {
    const kept = lists.get(key);
    return kept && Date.now() - kept.at < KEEP_MS ? kept : null;
  });
  const [err, setErr] = useState("");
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
  return { list, err };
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
