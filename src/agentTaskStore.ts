// Every agent's tasks by project, read once and again on `maestro://tasks` (the chat's task cards share it).
import { createContext } from "react";
import { create } from "zustand";
import { listen } from "@tauri-apps/api/event";
import { ipc } from "./ipc";
import type { AgentTaskFile } from "./tasksModel";

/** whose chat this is, for its task cards (the task file is the agent's); here, not in the card's file, so the
 * card keeps Fast Refresh */
export const ChatAgent = createContext<{ root: string; path: string } | null>(null);

const keyOf = (path: string) => path.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();

/** `show`: a project the board should open on, in its 작업 tab (a chat's task block asked); the board takes it once */
export const useAgentTaskFiles = create<{ byRoot: Record<string, AgentTaskFile[]>; show: string | null }>(() => ({ byRoot: {}, show: null }));

const asked = new Set<string>();
const read = (root: string) =>
  void ipc.agentTasks(root).then(
    (files) => useAgentTaskFiles.setState((s) => ({ byRoot: { ...s.byRoot, [root]: files } })),
    () => {},
  );

let listening = false;
/** Reads a project's tasks the first time something asks (then on every change). */
export function wantTasks(root: string) {
  if (!listening) {
    listening = true;
    void listen("maestro://tasks", () => asked.forEach(read));
  }
  if (asked.has(root)) return;
  asked.add(root);
  read(root);
}

/** One agent's task file in a project, if it has one. */
export const taskFileOf = (s: { byRoot: Record<string, AgentTaskFile[]> }, root: string, agent: string) =>
  s.byRoot[root]?.find((f) => keyOf(f.agent) === keyOf(agent));
