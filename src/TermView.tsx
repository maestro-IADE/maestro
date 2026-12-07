import { useEffect } from "react";
import { listen } from "@tauri-apps/api/event";
import { ipc } from "./ipc";
import { XTerm } from "./nodes/XTerm";
import { useStore, type TermTab } from "./store";
import { useTermState } from "./termState";
import { useTermList } from "./termList";
import type { PtyExitPayload } from "./types";

/**
 * A terminal tab (docs/features/ui/terminal-tab.md): the user's shell in the tab's folder, over the stage like a file.
 * Every terminal of a group stays mounted (hidden when not on screen), so switching tabs keeps it as it was. Its shell
 * starts when the tab first mounts (again after a restart, in the same folder: scrollback is not kept). The shell
 * ending on its own (`exit`) closes the tab; ending with an error leaves a bar to start it again or close it.
 * A '준비' tab (`setup`) shows a new worktree's setup instead (prep.rs): never a shell of its own, it stays when the
 * setup ends, with how it went; one whose setup is gone (the app restarted) closes.
 * How it ended and its restarts live in `useTermState`, so the worktree's terminals dashboard sees and starts them too.
 */
export function TermView({ tab, active }: { tab: TermTab; active: boolean }) {
  const key = `term:${tab.id.toLowerCase()}`;
  // how it ended, when that shows a bar (`code` null: it stopped without one)
  const end = useTermState((s) => s.ended[tab.id]) ?? null;
  const setEnd = (e: { code: number | null } | null) => useTermState.getState().setEnded(tab.id, e);
  // a new shell remounts the terminal
  const run = useTermState((s) => s.runs[tab.id]) ?? 0;
  // the terminal ends (the list's, termList.ts): every view of it goes
  const close = () => useStore.getState().endTerm(tab.id);

  useEffect(() => {
    const un = listen<PtyExitPayload>("pty://exit", (e) => {
      if (e.payload.worktreePath.toLowerCase() !== key) return;
      if (e.payload.code === 0 && !tab.setup) close();
      else setEnd({ code: e.payload.code });
    });
    return () => void un.then((f) => f());
  }, [key]);

  const again = () => useTermState.getState().rerun(tab.id);

  const start = tab.setup
    ? () =>
        ipc.prepTerm(tab.id).then(
          (t) => {
            if (t.ended) setEnd({ code: t.code });
            return t.key;
          },
          // gone: the tab goes too (no error to show)
          () => (close(), new Promise<string>(() => {})),
        )
    : // one that ended shows how (another view of it, a panel moved): no new shell until 다시 시작
      () => {
        if (useTermState.getState().ended[tab.id]) return Promise.resolve(key);
        // a 예약 실행's command goes into its first shell and into one started again (다시 시작), not into the shell
        // the app starts again after a restart of its own (the list keeps `typed`)
        const listed = useTermList.getState().terms.find((t) => t.id === tab.id);
        const command = listed?.command && (!listed.typed || run > 0) ? listed.command : undefined;
        // its shell, in its folder (a 예약 실행's under the worktree)
        const cwd = listed?.dir ? `${tab.cwd.replace(/[\\/]+$/, "")}/${listed.dir}` : tab.cwd;
        return ipc.termStart(tab.id, cwd, command, listed?.shell).then((k) => (command && useTermList.getState().typed(tab.id), k));
      };

  return (
    <div className="term-view nokey" hidden={!active}>
      {end !== null && (
        <div className="xterm-bar term-bar small">
          {!tab.setup ? (
            <span className="err">셸이 끝났어요 · 종료 코드 {end.code}</span>
          ) : end.code === 0 ? (
            <span>준비가 끝났어요</span>
          ) : (
            <span className="err">준비가 실패했어요{end.code !== null ? ` · 종료 코드 ${end.code}` : ""}</span>
          )}
          <span className="spacer" />
          {!tab.setup && <button onClick={again}>다시 시작</button>}
          <button onClick={close}>닫기</button>
        </div>
      )}
      <XTerm key={run} path={key} start={start} cwd={tab.cwd} />
    </div>
  );
}
