// Pure helpers for the file tree's order and 숨긴 파일 / gitignore toggles, and 파일 찾기's (Ctrl+P) matching. No
// React, no Tauri: scripts/file-find-check.ts runs them under Node. Docs: docs/features/editor/file-explorer.md.

/** The window event that opens the files tab's search (Ctrl+Shift+F), with text to look for if any, and with `under`
 * a folder (from the panel's root) to search only in (폴더에서 찾기). */
export const FIND_IN_FILES = "maestro:find-in-files";
export type FindInFiles = { query?: string; under?: string };
export const findInFiles = (query?: string, under?: string) => window.dispatchEvent(new CustomEvent<FindInFiles>(FIND_IN_FILES, { detail: { query, under } }));

/** How the file tree orders a folder (설정 → 편집기, the files tab's ⋯): VS Code's `explorer.sortOrder` choices. */
export type FileSort = "name" | "type" | "modified" | "mixed";
export const FILE_SORTS: ReadonlyArray<readonly [FileSort, string]> = [
  ["name", "이름"],
  ["type", "종류"],
  ["modified", "수정 시각"],
  ["mixed", "폴더 섞어서"],
];

/** A folder entry as `list_dir` gives it (filefind.rs). */
export type DirItem = { name: string; isDir: boolean; ignored: boolean; mtime: number };

// names compared as people read them: case ignored, numbers by value ("file2" before "file10")
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
const byName = (a: DirItem, b: DirItem) => collator.compare(a.name, b.name);

/** "app.test.ts" → "ts", ".gitignore" → "" (a dot only at the start is a name, not an extension) */
export function extOf(name: string): string {
  const i = name.lastIndexOf(".");
  return i > 0 ? name.slice(i + 1).toLowerCase() : "";
}

/** A folder's entries as the tree shows them: dotfiles and what git ignores left out unless shown, then sorted. */
export function arrange(items: DirItem[], sort: FileSort, hidden: boolean, ignored: boolean): DirItem[] {
  const shown = items.filter((it) => (hidden || !it.name.startsWith(".")) && (ignored || !it.ignored));
  const dirsFirst = (a: DirItem, b: DirItem) => (a.isDir === b.isDir ? 0 : a.isDir ? -1 : 1);
  const cmp: Record<FileSort, (a: DirItem, b: DirItem) => number> = {
    name: (a, b) => dirsFirst(a, b) || byName(a, b),
    mixed: byName,
    // folders by name, files by extension then name
    type: (a, b) => dirsFirst(a, b) || (a.isDir ? 0 : collator.compare(extOf(a.name), extOf(b.name))) || byName(a, b),
    // the newest first, folders still on top
    modified: (a, b) => dirsFirst(a, b) || b.mtime - a.mtime || byName(a, b),
  };
  return [...shown].sort(cmp[sort]);
}

/** A path that matched: how well (higher is better) and which characters of it matched (for bold). */
export type PathMatch = { path: string; score: number; hits: number[] };

const isWordStart = (s: string, i: number) => i === 0 || /[/\\._\- ]/.test(s[i - 1]) || (/[a-z]/.test(s[i - 1]) && /[A-Z]/.test(s[i]));

/**
 * Whether `path` matches what was typed, VS Code's quick open style: the typed letters in order (case ignored), best
 * when they are together in the file's name, then together anywhere, then spread out. Words split by spaces match
 * each on its own, in any order (`ts store` finds `src/store.ts`); all of them must.
 */
export function matchPath(query: string, path: string): PathMatch | null {
  const words = query.trim().split(/\s+/).filter(Boolean);
  if (words.length < 2) return matchWord(words[0] ?? "", path);
  let score = 0;
  const hits = new Set<number>();
  for (const w of words) {
    const m = matchWord(w, path);
    if (!m) return null;
    score += m.score;
    m.hits.forEach((h) => hits.add(h));
  }
  return { path, score: score / words.length, hits: [...hits].sort((a, b) => a - b) };
}

function matchWord(word: string, path: string): PathMatch | null {
  const q = word.toLowerCase();
  if (!q) return { path, score: 0, hits: [] };
  const low = path.toLowerCase();
  const nameAt = Math.max(low.lastIndexOf("/"), low.lastIndexOf("\\")) + 1;
  const name = low.slice(nameAt);
  const run = (from: number, n: number) => Array.from({ length: n }, (_, k) => from + k);
  // shorter paths a little first, among equals
  const short = -path.length / 100;
  const inName = name.indexOf(q);
  if (inName >= 0) {
    const exact = name === q || name.startsWith(`${q}.`);
    return { path, score: 3000 + (exact ? 500 : 0) + (inName === 0 ? 200 : isWordStart(path, nameAt + inName) ? 100 : 0) + short, hits: run(nameAt + inName, q.length) };
  }
  const inPath = low.indexOf(q);
  if (inPath >= 0) return { path, score: 2000 + (isWordStart(path, inPath) ? 100 : 0) + short, hits: run(inPath, q.length) };
  // the letters spread out: taken from the right end back, so they fall in the file name when they can
  const hits: number[] = [];
  let i = low.length - 1;
  for (let k = q.length - 1; k >= 0; k--) {
    while (i >= 0 && low[i] !== q[k]) i--;
    if (i < 0) return null;
    hits.unshift(i--);
  }
  let score = 1000 + short;
  hits.forEach((h, k) => {
    if (k > 0 && hits[k - 1] === h - 1) score += 10;
    if (isWordStart(path, h)) score += 8;
    if (h >= nameAt) score += 4;
  });
  return { path, score, hits };
}

/** The best `limit` matches for `query` among `paths`; with nothing typed, the first ones as they are. */
export function rankPaths(paths: string[], query: string, limit: number): PathMatch[] {
  if (!query.trim()) return paths.slice(0, limit).map((path) => ({ path, score: 0, hits: [] }));
  const got: PathMatch[] = [];
  for (const p of paths) {
    const m = matchPath(query, p);
    if (m) got.push(m);
  }
  got.sort((a, b) => b.score - a.score || collator.compare(a.path, b.path));
  return got.slice(0, limit);
}

/** A found line as the search list shows it: the found part kept in view in a narrow panel. When the text before it is
 * short it stays whole; else only its last few words, after `…` (never starting mid-word). Positions are chars. */
export function hitPreview(text: string, from: number, to: number): { before: string; match: string; after: string } {
  const ch = [...text];
  const before = ch.slice(0, from);
  const match = ch.slice(from, to).join("");
  const after = ch.slice(to).join("");
  if (before.length + (to - from) <= PREVIEW_WHOLE || before.length <= PREVIEW_KEEP) return { before: before.join(""), match, after };
  let tail = before.slice(before.length - PREVIEW_KEEP).join("");
  const cutInWord = /[\p{L}\p{N}_$]/u.test(before[before.length - PREVIEW_KEEP - 1]) && /[\p{L}\p{N}_$]/u.test(tail[0]);
  if (cutInWord) {
    const k = tail.search(/[^\p{L}\p{N}_$][\p{L}\p{N}_$]/u);
    if (k >= 0) tail = tail.slice(k + 1);
  }
  return { before: `…${tail.replace(/^…/, "")}`, match, after };
}
/** the text before a found part kept whole while it and the part fit this many chars, else this many kept */
const PREVIEW_WHOLE = 26;
const PREVIEW_KEEP = 12;
