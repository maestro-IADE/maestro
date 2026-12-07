import { useEffect } from "react";
import { isImeComposing } from "../ime";
import { guardAllows, matchShortcut, tabNumber, type ShortcutId } from "../shortcuts";
import { barEntries, groupView, isActiveTab, openTab, rememberedInner, selectAttention, useStore } from "../store";
import { innerToShow } from "../tabModel";
import { nextItem } from "../attention";
import { stepAgent } from "../Sidebar";
import { findInFiles } from "../fileFindModel";
import { keySwitchedOff } from "./browserKeys";

// What each shortcut does in this window. The table and the guard are in shortcuts.ts.
const ACTIONS: Record<ShortcutId, (e: KeyboardEvent) => void> = {
  // 빠른 이동 (QuickSwitch.tsx). While it's open its own input takes Ctrl+K (to close it): the guard stops here
  quickSwitch: () => {
    const s = useStore.getState();
    s.setAttentionOpen(false);
    s.setQuickOpen(true);
  },
  // 파일 찾기 (FileFinder.tsx): over 빠른 이동 if that was open
  findFile: () => {
    const s = useStore.getState();
    s.setQuickOpen(false);
    s.setFindOpen(true);
  },
  // the right panel's 검색 tab, shown and focused (App and RightPanel listen)
  findInFiles: () => findInFiles(),
  // the focused group's Nth tab of the top row as its bar shows it, the project's own first; a worktree's tab goes to
  // the inner tab it showed last; past the last one: nothing
  tabN: (e) => {
    const s = useStore.getState();
    const g = s.focus ? s.groups[s.focus] : undefined;
    if (!g) return;
    // (the tab on screen counts as the bar counts it: a closed helper's tab shows only while it is on screen)
    const entry = barEntries(g, s, (t) => isActiveTab(t, groupView(g)))[tabNumber(e) - 1];
    if (entry === undefined) return;
    openTab(entry === null ? null : entry.folder === null ? entry.tab : innerToShow(entry.tabs, rememberedInner(g.id, entry.folder)));
  },
  settings: () => {
    const s = useStore.getState();
    if (!s.settings) s.openSettings();
  },
  back: () => useStore.getState().goNav(-1),
  forward: () => useStore.getState().goNav(1),
  // the agent before / after the one on screen, in sidebar order (folded projects skipped)
  prevAgent: () => stepAgent(-1),
  nextAgent: () => stepAgent(1),
  // F2 on a sidebar row (the guard only lets it through in the list): that agent's settings, at its name. A project
  // head or a row without an agent has nothing to rename
  rename: (e) => {
    const row = e.target instanceof Element ? e.target.closest<HTMLElement>("[data-agent-path]") : null;
    const path = row?.dataset.agentPath;
    if (path) useStore.getState().openAgentSettings({ path, focus: "name" });
  },
  // the next 확인할 일 after the agent on screen's (round to the first), opened in a lasting tab
  nextAttention: () => {
    const s = useStore.getState();
    const it = nextItem(selectAttention(s), s.selectedPath);
    if (it) s.select(it.path, true);
  },
};

/**
 * The window's keyboard shortcuts: one keydown listener on `window` (bubbling, so a terminal or editor that takes
 * the key first stops it there). Nothing while the IME is composing. Mounted once per window (App, WorkspaceWindow).
 */
export function useShortcuts() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // handled already (a terminal, the editor), but not just a browser key switched off (Alt+←, Ctrl+P)
      if ((e.defaultPrevented && !keySwitchedOff(e)) || isImeComposing(e)) return;
      const s = matchShortcut(e);
      const act = s && ACTIONS[s.id];
      if (!s || !act) return;
      const target = e.target instanceof Element ? e.target : null;
      // a dialog open (its backdrop is the page's modal layer): nothing behind it moves
      const dialogOpen = !!document.querySelector(".modal-backdrop");
      if (!guardAllows(s, target, dialogOpen)) return;
      e.preventDefault();
      act(e);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}
