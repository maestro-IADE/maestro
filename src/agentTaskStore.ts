// Every agent's tasks by project, read once, again on `maestro://tasks`, when the window gets the focus and when a 작업
// is opened (another process may have changed the files; the chat's task cards share it).
import { createContext } from "react";
import { create } from "zustand";
import { listen } from "@tauri-apps/api/event";
import { ipc } from "./ipc";
import { useStore } from "./store";
import { dueOnFocus, keyOf, makeOnScreen, rereadAll, type ReadInfo } from "./taskFresh";
import type { AgentTaskFile } from "./tasksModel";

/** whose chat this is, for its task cards (the task file is the agent's); here, not in the card's file, so the
 * card keeps Fast Refresh */
export const ChatAgent = createContext<{ root: string; path: string } | null>(null);


/** `show`: a project the board should open on, in its 작업 tab (a chat's task block asked); the board takes it once */
/** `readOf`: what each project's latest read could vouch for (`isGone` decides with it) */
export const useAgentTaskFiles = create<{ byRoot: Record<string, AgentTaskFile[]>; readOf: Record<string, ReadInfo>; show: string | null }>(() => ({
  byRoot: {},
  readOf: {},
  show: null,
}));

const asked = new Set<string>();
const put = (root: string, files: AgentTaskFile[], read: ReadInfo) =>
  useAgentTaskFiles.setState((s) => ({ byRoot: { ...s.byRoot, [root]: files }, readOf: { ...s.readOf, [root]: read } }));
const old = (root: string) => useAgentTaskFiles.getState().byRoot[root];
const readNow = (root: string) => rereadAll([root], ipc.agentTasks, old, put).then((w) => w.get(root) === true);
const read = (root: string) => void readNow(root);

/** Reads a project's tasks and its worktrees now (a 작업 opened); resolves to whether every file was read. */
export function refreshTasks(root: string): Promise<boolean> {
  asked.add(root);
  void useStore.getState().refreshWorktrees(root).catch(() => {});
  return readNow(root);
}

const focused = new Map<string, number>();
const onScreen = makeOnScreen();

let listening = false;
/** Reads a project's tasks the first time something asks (then on every change); the caller is on screen until it
 * calls what this returns (an effect's cleanup), and only then is its project read again on window focus. */
export function wantTasks(root: string): () => void {
  if (!listening) {
    listening = true;
    void listen("maestro://tasks", () => asked.forEach(read));
    // another process (a second Maestro, an edit by hand) sends no event: read again when the window comes back
    // only the projects on screen now (a board, a panel, a chat's task block holds its root while mounted)
    // (each project at most once in 30 s, so switching windows doesn't start git for every project each time)
    window.addEventListener("focus", () => {
      for (const r of dueOnFocus(onScreen.roots(), focused, Date.now())) {
        read(r);
        void useStore.getState().refreshWorktrees(r).catch(() => {});
      }
    });
  }
  const release = onScreen.hold(root);
  if (!asked.has(root)) {
    asked.add(root);
    read(root);
  }
  return release;
}

/** One agent's task file in a project, if it has one. */
export const taskFileOf = (s: { byRoot: Record<string, AgentTaskFile[]> }, root: string, agent: string) =>
  s.byRoot[root]?.find((f) => keyOf(f.agent) === keyOf(agent));
