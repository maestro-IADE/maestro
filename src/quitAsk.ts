import { useEffect } from "react";
import { listen } from "@tauri-apps/api/event";
import { ipc } from "./ipc";
import { samePath } from "./attention";
import { useStore } from "./store";
import { ask } from "./ui/Confirm";

/**
 * Closing the main window while agents are in the middle of a turn asks first (docs/features/ui/window-frame.md "끄기
 * 전 확인"), as Orca does: the backend holds the close and sends "app://quit-ask" with their folders. 멈추고 끄기
 * closes the app; 취소 keeps it. Main window only (App).
 */
export function useQuitAsk() {
  useEffect(() => {
    let off: (() => void) | undefined, gone = false, open = false;
    void listen<string[]>("app://quit-ask", async (e) => {
      if (open) return;
      open = true;
      const wts = useStore.getState().worktrees;
      const names = e.payload.map((p) => wts.find((w) => samePath(w.path, p))?.name ?? p);
      const quit = await ask({ title: "일하는 에이전트가 있어요", list: names, confirm: "멈추고 끄기", danger: true });
      open = false;
      void ipc.quitApp(quit).catch(() => {});
    }).then((u) => (gone ? u() : (off = u)));
    return () => {
      gone = true;
      off?.();
    };
  }, []);
}
