import { useShallow } from "zustand/react/shallow";
import { samePath, useStore, type Worktree } from "../store";
import { mates as matesOf } from "../worktreeModel";

const NONE: Worktree[] = [];

/** Agent `path`'s workers (in a worktree of their own or in its folder), in the order it made them. */
export function useWorkers(path: string): Worktree[] {
  return useStore(
    useShallow((s) => {
      const me = s.worktrees.find((w) => samePath(w.path, path));
      if (!me?.workers.length) return NONE;
      return me.workers.map((k) => s.worktrees.find((w) => samePath(w.path, k))).filter((w): w is Worktree => !!w);
    }),
  );
}

/** The other agents working in agent `path`'s folder (worktreeModel `mates`): none for an agent alone in it. */
export function useMates(path: string): Worktree[] {
  return useStore(
    useShallow((s) => {
      const ms = matesOf(s.worktrees, path);
      return ms.length ? ms : NONE;
    }),
  );
}
