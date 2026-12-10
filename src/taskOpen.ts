// Where a 작업 is opened, started and written (docs/features/agents/tasks.md "작업 열기"): the 유틸 panel's 작업 view,
// the 시작 window and the 새 작업 window, asked for from the chat's block, the board and the panel alike.
import { create } from "zustand";
import { showUtil, useTermList } from "./termList";

/** One 작업: its project, its agent's key (`_inbox`: no agent yet) and its number there. */
export type MainRef = { root: string; agent: string; id: number };

export const sameMain = (a: MainRef | null, b: MainRef | null) =>
  !!a && !!b && a.root === b.root && a.id === b.id && a.agent.replace(/\\/g, "/").toLowerCase() === b.agent.replace(/\\/g, "/").toLowerCase();

/** The 작업 read in the 유틸 panel (its 작업 tab, or beside the board's 작업 tab). */
export const useMainOpen = create<{ open: MainRef | null }>(() => ({ open: null }));

/** Opens a 작업 in the 유틸 panel, as an issue opens there (again: closes it). */
export function openMain(ref: MainRef) {
  if (sameMain(useMainOpen.getState().open, ref)) return useMainOpen.setState({ open: null });
  useMainOpen.setState({ open: ref });
  useTermList.getState().setTool("tasks");
  showUtil();
}

/** The windows: 시작 for a 작업, 새 작업 (or 수정: `id`) for a project's agent (`agent`: preset, `_inbox` or ""). */
export const useTaskWindows = create<{
  start: MainRef | null;
  write: { root: string; agent: string; id?: number } | null;
}>(() => ({ start: null, write: null }));

export const startMain = (ref: MainRef) => useTaskWindows.setState({ start: ref });
export const writeMain = (w: { root: string; agent: string; id?: number }) => useTaskWindows.setState({ write: w });
