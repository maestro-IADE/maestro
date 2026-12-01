import { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { ipc } from "./ipc";
import { XTerm } from "./nodes/XTerm";
import { useStore, type TermTab } from "./store";
import type { PtyExitPayload } from "./types";

/**
 * A terminal tab (docs/features/ui/terminal-tab.md): the user's shell in the tab's folder, over the stage like a file.
 * Every terminal of a group stays mounted (hidden when not on screen), so switching tabs keeps it as it was. Its shell
 * starts when the tab first mounts (again after a restart, in the same folder: scrollback is not kept). The shell
 * ending on its own (`exit`) closes the tab; ending with an error leaves a bar to start it again or close it.
 */
export function TermView({ groupId, tab, active }: { groupId: string; tab: TermTab; active: boolean }) {
  const key = `term:${tab.id.toLowerCase()}`;
  const [code, setCode] = useState<number | null>(null);
  // a new shell remounts the terminal
  const [run, setRun] = useState(0);

  useEffect(() => {
    const un = listen<PtyExitPayload>("pty://exit", (e) => {
      if (e.payload.worktreePath.toLowerCase() !== key) return;
      if (e.payload.code === 0) useStore.getState().closeTab(tab, groupId);
      else setCode(e.payload.code);
    });
    return () => void un.then((f) => f());
  }, [key, groupId]);

  const again = () => {
    setCode(null);
    setRun((n) => n + 1);
  };

  return (
    <div className="term-view nokey" hidden={!active}>
      {code !== null && (
        <div className="xterm-bar term-bar small">
          <span className="err">셸이 끝났어요 · 종료 코드 {code}</span>
          <span className="spacer" />
          <button onClick={again}>다시 시작</button>
          <button onClick={() => useStore.getState().closeTab(tab, groupId)}>닫기</button>
        </div>
      )}
      <XTerm key={run} path={key} start={() => ipc.termStart(tab.id, tab.cwd)} cwd={tab.cwd} />
    </div>
  );
}
