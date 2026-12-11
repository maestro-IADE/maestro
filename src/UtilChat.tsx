import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { AgentPanel } from "./nodes/AgentNode";
import { agentLabel, agentUsable, defaultAgentOf, permissionFor } from "./agents";
import { useSettings } from "./settings";
import { setAssistantPath, useStore } from "./store";
import type { WorktreeInfo } from "./types";

/** Which agent the assistant runs: the one new agents start with, if any can be used now. Pure, for the check. */
export function assistantAgent(defaultAgent: string, cli: Parameters<typeof agentUsable>[1], disabled: string[]): string | null {
  const id = defaultAgentOf(defaultAgent, cli, disabled);
  return id && agentUsable(id, cli, disabled) ? id : null;
}

type Shown = { kind: "wait" } | { kind: "none" } | { kind: "error"; message: string } | { kind: "ready"; path: string };

/**
 * The 유틸 패널's 채팅 tab (docs/features/ui/util-chat.md): one assistant for the whole app, whichever worktree is on
 * screen. A real agent (the chat view every agent has) of the default agent, in a Maestro-owned folder
 * (`~/.maestro/assistant`, no project), that changes the app with `maestro` commands only. It is made the first time
 * the tab opens and stays mounted (hidden) after.
 */
export function UtilChat({ active }: { active: boolean }) {
  const [opened, setOpened] = useState(active);
  const [shown, setShown] = useState<Shown>({ kind: "wait" });
  const cli = useStore((s) => s.cli);
  useEffect(() => void (active && setOpened(true)), [active]);
  const start = () => {
    const s = useSettings.getState();
    const agent = assistantAgent(s.defaultAgent, cli, s.disabledAgents);
    if (!agent) return setShown({ kind: "none" });
    setShown({ kind: "wait" });
    invoke<WorktreeInfo>("assistant_ensure", { agent, model: s.agentModels[agent] ?? "", permissionMode: permissionFor(agent, s.defaultPermission) }).then(
      (info) => {
        setAssistantPath(info.path);
        useStore.getState().upsert(info.path, info);
        setShown({ kind: "ready", path: info.path });
      },
      (e) => setShown({ kind: "error", message: String(e) }),
    );
  };
  // the CLIs are looked up once at launch: start once they are known (again when they change and none could be used)
  useEffect(() => {
    if (opened && cli && shown.kind !== "ready") start();
  }, [opened, cli]);
  useEffect(() => {
    if (opened && !cli) void useStore.getState().loadCli().catch(() => {});
  }, [opened]);
  if (!opened) return null;
  return (
    <div className="util-chat" style={{ display: active ? "flex" : "none", flexDirection: "column", flex: 1, minHeight: 0 }}>
      {shown.kind === "ready" ? (
        <AgentPanel className="agent-full" path={shown.path} inTab bare />
      ) : (
        <div className="boot">
          {shown.kind === "wait" && <span className="muted">도우미 준비 중…</span>}
          {shown.kind === "none" && (
            <>
              <b>도우미가 쓸 에이전트가 없어요</b>
              <span className="muted small">도우미는 기본 에이전트로 돌아요. {agentLabel("claude-code")} 같은 에이전트를 설치하거나 켜 주세요.</span>
              <div className="boot-actions">
                <button className="primary" onClick={() => useStore.getState().openSettings({ section: "agents" })}>에이전트 설정</button>
                <button onClick={() => void useStore.getState().loadCli(true).then(start, start)}>다시 확인</button>
              </div>
            </>
          )}
          {shown.kind === "error" && (
            <>
              <span className="err wrap">{shown.message}</span>
              <div className="boot-actions">
                <button onClick={start}>다시 시도</button>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
