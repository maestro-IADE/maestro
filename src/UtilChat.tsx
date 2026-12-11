import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { XTerm } from "./nodes/XTerm";
import { useSettings } from "./settings";
import type { PtyExitPayload } from "./types";

const ID = "assistant";
const KEY = `term:${ID}`;

/**
 * The 유틸 패널's 채팅 tab (docs/features/ui/util-chat.md): one assistant for the whole app, whichever worktree is on
 * screen. It runs the default agent in a Maestro-owned folder (`~/.maestro/assistant`, no project) and changes the app
 * with `maestro` commands only. Its terminal starts the first time the tab opens and stays mounted (hidden) after.
 */
export function UtilChat({ active }: { active: boolean }) {
  const [opened, setOpened] = useState(active);
  const [run, setRun] = useState(0);
  const [ended, setEnded] = useState(false);
  useEffect(() => void (active && setOpened(true)), [active]);
  useEffect(() => {
    const un = listen<PtyExitPayload>("pty://exit", (e) => e.payload.worktreePath.toLowerCase() === KEY && setEnded(true));
    return () => void un.then((f) => f());
  }, []);
  if (!opened) return null;
  const start = () => {
    const s = useSettings.getState();
    const agent = s.defaultAgent;
    return invoke<string>("assistant_start", { id: ID, agent, model: s.agentModels[agent] ?? "", permissionMode: s.defaultPermission });
  };
  return (
    <div className="util-chat" style={{ display: active ? "flex" : "none", flexDirection: "column", flex: 1, minHeight: 0 }}>
      {ended && (
        <div className="term-ended">
          <span className="muted">도우미가 끝났어요</span>
          <button
            onClick={() => {
              setEnded(false);
              setRun((n) => n + 1);
            }}
          >
            다시 시작
          </button>
        </div>
      )}
      <XTerm key={run} path={KEY} start={start} />
    </div>
  );
}
