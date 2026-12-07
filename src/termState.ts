import { create } from "zustand";

/**
 * What a terminal runs (main.rs `term_running`): its shell, the newest program in it with its short command line, and
 * the last command it finished (`code` 0: it succeeded; PowerShell only, term.rs `with_results`).
 */
export type TermRunning = { shell: string; program: string | null; command: string | null; last: { code: number; command: string } | null };

// What each terminal tab's view knows of its shell (TermView.tsx), for the worktree's terminals dashboard (TermDash.tsx)
// and the 터미널 tab's list: how it ended (null: it runs; a number or null code once it ended), and a count that
// starts it again when it goes up. Also what each one runs (read while the dashboard or the list is open; the last
// answer is kept, so a terminal that ended still shows its shell), and the terminal whose name is being edited.
// Memory only, this window's.
type TermState = {
  ended: Record<string, { code: number | null } | undefined>;
  runs: Record<string, number | undefined>;
  running: Record<string, TermRunning | undefined>;
  /** the terminal whose name is being edited (TermName.tsx), wherever its name shows */
  renaming: string | null;
  setEnded: (id: string, end: { code: number | null } | null) => void;
  /** a new shell in the same tab (its view remounts the terminal) */
  rerun: (id: string) => void;
  setRunning: (got: Record<string, TermRunning>) => void;
  setRenaming: (id: string | null) => void;
};

export const useTermState = create<TermState>((set) => ({
  ended: {},
  runs: {},
  running: {},
  renaming: null,
  setEnded: (id, end) => set((s) => ({ ended: { ...s.ended, [id]: end ?? undefined } })),
  rerun: (id) => set((s) => ({ ended: { ...s.ended, [id]: undefined }, runs: { ...s.runs, [id]: (s.runs[id] ?? 0) + 1 } })),
  setRunning: (got) => set((s) => ({ running: { ...s.running, ...got } })),
  setRenaming: (renaming) => set({ renaming }),
}));
