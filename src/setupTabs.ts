import { useEffect } from "react";
import { listen } from "@tauri-apps/api/event";
import { samePath } from "./attention";
import { useStore } from "./store";

/**
 * A new worktree's setup runs in a terminal the user can watch (docs/features/ui/terminal-tab.md "준비 탭", prep.rs):
 * the backend starts it and sends "prep://setup", and its '준비' tab joins the project's tabs without taking the
 * screen. Main window only (App).
 */
export function useSetupTabs() {
  useEffect(() => {
    let off: (() => void) | undefined, gone = false;
    void listen<{ projectRoot: string; worktreePath: string; id: string }>("prep://setup", (e) => {
      const { projectRoot, worktreePath, id } = e.payload;
      const s = useStore.getState();
      // the agent's name when its worktree is listed already, else its folder's
      const who = s.worktrees.find((w) => samePath(w.path, worktreePath))?.name ?? worktreePath.replace(/[\\/]+$/, "").split(/[\\/]/).pop();
      s.addSetupTab(projectRoot, { kind: "term", id, cwd: worktreePath, name: `준비 · ${who}`, setup: true });
    }).then((u) => (gone ? u() : (off = u)));
    return () => {
      gone = true;
      off?.();
    };
  }, []);
}
