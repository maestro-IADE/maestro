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

/** The event that tells a chat to stop following its end (AgentNode.tsx `useStickyScroll`). */
export const UNSTICK = "maestro-unstick";
/** The event that tells a chat to draw all its earlier turns (a long chat draws only its latest ones at first). */
export const REVEAL = "maestro-reveal";

const norm = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();

/**
 * 대화 보기: the 작업's agent opened (`open`: select its tab, the store's `select`) and its chat scrolled to the task's
 * block, which flashes once. The chat draws a moment after it opens, so the block is looked for a while; a task with no
 * block in the chat (never drawn there) leaves the chat where it was.
 */
export function showInChat(ref: MainRef, open: () => void) {
  open();
  const until = Date.now() + 4000;
  let revealed = false;
  const look = () => {
    const el = [...document.querySelectorAll<HTMLElement>("[data-task-id]")].find(
      (e) => e.dataset.taskId === String(ref.id) && norm(e.dataset.taskAgent ?? "") === norm(ref.agent) && e.offsetParent !== null,
    );
    if (!el) {
      // an older turn the chat hasn't drawn yet: have it draw them all, then look again
      const chat = [...document.querySelectorAll<HTMLElement>(".messages[data-chat-agent]")].find(
        (m) => norm(m.dataset.chatAgent ?? "") === norm(ref.agent) && m.offsetParent !== null,
      );
      if (chat && !revealed) {
        revealed = true;
        chat.dispatchEvent(new Event(UNSTICK));
        chat.dispatchEvent(new Event(REVEAL));
      }
      if (Date.now() < until) window.setTimeout(look, 150);
      return;
    }
    // the chat follows its end while it loads: told to stay, it is scrolled to the block now and again once it settles
    el.closest(".messages")?.dispatchEvent(new Event(UNSTICK));
    el.scrollIntoView({ block: "center" });
    for (const ms of [300, 900]) window.setTimeout(() => el.isConnected && el.scrollIntoView({ block: "center" }), ms);
    el.classList.remove("task-flash");
    void el.offsetWidth;
    el.classList.add("task-flash");
    window.setTimeout(() => el.classList.remove("task-flash"), 2000);
  };
  window.setTimeout(look, 100);
}
