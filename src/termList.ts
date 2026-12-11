import { create } from "zustand";
import type { TermTab } from "./store";

/** A terminal of the list: `typed` once its `command` went into its first shell (not again after a restart of the app). */
export type Listed = TermTab & { typed?: boolean };

/**
 * Every terminal there is (docs/features/ui/util-panel.md "터미널 목록"): one list for the 유틸 panel and the stage
 * alike. A terminal's tab in a group, or the panel showing it, is only a view of one of these: closing a view leaves
 * the shell running; it ends only when the terminal leaves this list (store `endTerm`, its shell exiting, its folder
 * discarded, its project removed). Kept across restarts (the shells start again in the same folder) and shared by the
 * windows through storage. Also what the panel shows: the worktree (`folder`) and the terminal (`on`, null: the
 * worktree's cards). No import of the store's runtime (it imports this).
 */
type TermList = {
  terms: Listed[];
  /** the folder whose terminals the panel shows (it follows the worktree on screen; a sidebar button sets it too) */
  folder: string | null;
  /** the terminal the panel shows; null: the folder's cards */
  on: string | null;
  /** the panel's tab: 터미널 (the cards, a terminal), or 웹 (the worktree's page, WebView.tsx) */
  tool: "term" | "web" | "tasks" | "chat";
  setTool: (tool: "term" | "web" | "tasks" | "chat") => void;
  add: (t: TermTab) => void;
  remove: (id: string) => void;
  rename: (id: string, name: string) => void;
  /** a 예약 실행's terminal brought in line with the saved one (its name, command, shell, folder): the next start uses it */
  patch: (id: string, p: Partial<Pick<Listed, "name" | "command" | "run" | "shell" | "dir">>) => void;
  /** its command was typed into its shell */
  typed: (id: string) => void;
  show: (folder: string | null, on?: string | null) => void;
};

const KEY = "maestro.terminals";
const OLD_KEY = "maestro.sideTerms";
const read = (): Listed[] => {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? localStorage.getItem(OLD_KEY) ?? "[]");
    return Array.isArray(v) ? v.filter((t) => t && t.kind === "term" && typeof t.id === "string" && typeof t.cwd === "string") : [];
  } catch {
    return [];
  }
};
const save = (terms: Listed[]) => {
  try {
    localStorage.setItem(KEY, JSON.stringify(terms));
    localStorage.removeItem(OLD_KEY);
  } catch {}
};

export const useTermList = create<TermList>((set, get) => ({
  terms: read(),
  folder: null,
  on: null,
  tool: "term",
  setTool: (tool) => set({ tool }),
  add: (t) => {
    if (get().terms.some((x) => x.id === t.id)) return;
    const terms = [...get().terms, { kind: "term" as const, id: t.id, cwd: t.cwd, name: t.name, ...(t.setup ? { setup: true } : {}), ...(t.command ? { command: t.command } : {}), ...(t.run ? { run: t.run } : {}), ...(t.shell ? { shell: t.shell } : {}), ...(t.dir ? { dir: t.dir } : {}) }];
    save(terms);
    set({ terms });
  },
  typed: (id) => {
    if (!get().terms.some((t) => t.id === id && t.command && !t.typed)) return;
    const terms = get().terms.map((t) => (t.id === id ? { ...t, typed: true } : t));
    save(terms);
    set({ terms });
  },
  remove: (id) => {
    if (!get().terms.some((x) => x.id === id)) return;
    const terms = get().terms.filter((x) => x.id !== id);
    save(terms);
    set((s) => ({ terms, on: s.on === id ? null : s.on }));
  },
  rename: (id, name) => {
    if (!get().terms.some((t) => t.id === id && t.name !== name)) return;
    const terms = get().terms.map((t) => (t.id === id ? { ...t, name } : t));
    save(terms);
    set({ terms });
  },
  patch: (id, p) => {
    if (!get().terms.some((t) => t.id === id)) return;
    const terms = get().terms.map((t) => {
      if (t.id !== id) return t;
      const next: Listed = { ...t, ...p };
      // a field set to nothing goes (the default shell, the worktree's own folder)
      for (const k of ["shell", "dir"] as const) if (k in p && !p[k]) delete next[k];
      return next;
    });
    save(terms);
    set({ terms });
  },
  // a terminal shown: on the 터미널 tab (following the worktree on screen leaves the tab as it is)
  show: (folder, on = null) => set(on ? { folder, on, tool: "term" } : { folder, on }),
}));

// another window changed the list: read it again
window.addEventListener("storage", (e) => e.key === KEY && useTermList.setState({ terms: read() }));

const fk = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
/** The same folder (case, slashes and a trailing slash aside). */
export const sameFolder = (a: string, b: string) => fk(a) === fk(b);
/** `p` is `folder` or under it. */
export const underFolder = (p: string, folder: string) => fk(p) === fk(folder) || fk(p).startsWith(`${fk(folder)}/`);
/** A worktree's terminals (opened in its folder), in the list's order. */
export const termsIn = (terms: TermTab[], folder: string) => terms.filter((t) => sameFolder(t.cwd, folder));

/** The app shows the 유틸 panel (App.tsx listens). */
export const SHOW_UTIL = "maestro:show-util";
export const showUtil = () => window.dispatchEvent(new Event(SHOW_UTIL));
