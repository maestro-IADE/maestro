import { create } from "zustand";
import type { TermTab } from "./store";

/**
 * Terminals that live in the 유틸 panel (docs/features/ui/util-panel.md), not among a group's tabs: their list (kept
 * across restarts, the shells start again in the same folder), the worktree the panel shows the terminals of, and the
 * one it shows (null: the worktree's cards). Main window only. No import of the store's runtime (it imports this).
 */
type SideTerms = {
  terms: TermTab[];
  /** the folder whose terminals the panel shows (it follows the worktree on screen; a sidebar button sets it too) */
  folder: string | null;
  /** the terminal the panel shows; null: the folder's cards */
  on: string | null;
  add: (t: TermTab) => void;
  remove: (id: string) => void;
  rename: (id: string, name: string) => void;
  show: (folder: string | null, on?: string | null) => void;
};

const KEY = "maestro.sideTerms";
const read = (): TermTab[] => {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(v) ? v.filter((t) => t && t.kind === "term" && typeof t.id === "string" && typeof t.cwd === "string") : [];
  } catch {
    return [];
  }
};
const save = (terms: TermTab[]) => {
  try {
    localStorage.setItem(KEY, JSON.stringify(terms));
  } catch {}
};

export const IN_WINDOW = new URLSearchParams(location.search).has("ws");

export const useSideTerms = create<SideTerms>((set, get) => ({
  terms: IN_WINDOW ? [] : read(),
  folder: null,
  on: null,
  add: (t) => {
    const terms = [...get().terms.filter((x) => x.id !== t.id), t];
    save(terms);
    set({ terms });
  },
  remove: (id) => {
    const terms = get().terms.filter((x) => x.id !== id);
    save(terms);
    set((s) => ({ terms, on: s.on === id ? null : s.on }));
  },
  rename: (id, name) => {
    if (!get().terms.some((t) => t.id === id)) return;
    const terms = get().terms.map((t) => (t.id === id ? { ...t, name } : t));
    save(terms);
    set({ terms });
  },
  show: (folder, on = null) => set({ folder, on }),
}));

/** The same folder (case, slashes and a trailing slash aside). */
export const sameFolder = (a: string, b: string) => {
  const k = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
  return k(a) === k(b);
};

/** The app shows the 유틸 panel (App.tsx listens). */
export const SHOW_UTIL = "maestro:show-util";
export const showUtil = () => window.dispatchEvent(new Event(SHOW_UTIL));
