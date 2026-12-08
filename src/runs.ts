import { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { create } from "zustand";
import { ipc, type AgentCommand, type ProjectRun, type Shell } from "./ipc";

/**
 * 예약 실행 (docs/features/ui/util-panel.md): a project's saved commands (project.rs `runs`), read again whenever any
 * window or an agent (`maestro run add`) changes them ("maestro://runs").
 */
export function useRuns(root: string | null): ProjectRun[] {
  const [runs, setRuns] = useState<ProjectRun[]>([]);
  useEffect(() => {
    if (!root) return setRuns([]);
    let live = true;
    const load = () => ipc.projectRuns(root).then((r) => live && setRuns(r), () => {});
    void load();
    const un = listen<string>("maestro://runs", (e) => e.payload === root && void load());
    return () => {
      live = false;
      void un.then((f) => f());
    };
  }, [root]);
  return runs;
}

/**
 * The popup of a new terminal, a new 예약 실행, or one being changed (TermForm.tsx): `folder` the worktree's, `root`
 * its project (where 예약 실행 are kept).
 */
export type TermFormReq = { kind: "term"; folder: string } | { kind: "run"; folder: string; root: string; run?: ProjectRun };
export const useTermForm = create<{ req: TermFormReq | null; open: (r: TermFormReq) => void; close: () => void }>((set) => ({
  req: null,
  open: (req) => set({ req }),
  close: () => set({ req: null }),
}));

/** The shells a terminal can run here (term.rs `shells`), the default first: read once. */
let shellList: Promise<Shell[]> | null = null;
export function useShells(): Shell[] {
  const [got, setGot] = useState<Shell[]>([]);
  useEffect(() => {
    shellList ??= ipc.termShells().catch(() => []);
    void shellList.then(setGot);
  }, []);
  return got;
}

/**
 * What the agents of `paths` (worktree paths) run through their shells, looked at every 3 s while shown: their
 * read-only cards in the 유틸 panel. By path.
 */
export function useAgentCommands(paths: string[]): Record<string, AgentCommand[]> {
  const key = paths.join("|");
  const [got, setGot] = useState<Record<string, AgentCommand[]>>({});
  useEffect(() => {
    if (!key) return setGot({});
    let stop = false;
    let timer: number | undefined;
    const tick = () =>
      ipc
        .agentCommands(key.split("|"))
        .then((g) => !stop && setGot(g))
        .catch(() => {})
        .finally(() => {
          if (!stop) timer = window.setTimeout(tick, 3000);
        });
    void tick();
    return () => {
      stop = true;
      window.clearTimeout(timer);
    };
  }, [key]);
  return got;
}
