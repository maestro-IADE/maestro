import { create } from "zustand";

// What each terminal tab's view knows of its shell (TermView.tsx), for the worktree's terminals dashboard (TermDash.tsx)
// and the 터미널 tab's list: how it ended (null: it runs; a number or null code once it ended), and a count that
// starts it again when it goes up. Memory only, this window's.
type TermState = {
  ended: Record<string, { code: number | null } | undefined>;
  runs: Record<string, number | undefined>;
  setEnded: (id: string, end: { code: number | null } | null) => void;
  /** a new shell in the same tab (its view remounts the terminal) */
  rerun: (id: string) => void;
};

export const useTermState = create<TermState>((set) => ({
  ended: {},
  runs: {},
  setEnded: (id, end) => set((s) => ({ ended: { ...s.ended, [id]: end ?? undefined } })),
  rerun: (id) => set((s) => ({ ended: { ...s.ended, [id]: undefined }, runs: { ...s.runs, [id]: (s.runs[id] ?? 0) + 1 } })),
}));
