import { useShallow } from "zustand/react/shallow";
import { useStore, type Worktree } from "../store";
import { AgentGlyph } from "../status";
import { AgentLogo, agentLabel } from "../agents";
import { cardAgents } from "../worktreeModel";
import { openAgentMenu } from "../agentMenu";
import { openMenu } from "../ui/Menu";

const NONE: Worktree[] = [];

/**
 * The rows of the card of `primaryPath` (worktreeModel.ts `cardsOf`'s `agents` for that folder): every open agent of
 * the folder, its first agent first, once there is more than one; else the one shared empty array, and the card is
 * the card it always was.
 */
export function useCardAgents(primaryPath: string): Worktree[] {
  return useStore(
    useShallow((s) => {
      const rows = cardAgents(s.worktrees, primaryPath);
      return rows.length ? rows : NONE;
    }),
  );
}

/** One agent of a card's worktree: its state, its kind's logo, its name. A click opens it; right click, its own menu. */
function AgentRow({ w }: { w: Worktree }) {
  return (
    <button
      className="agent-row nodrag"
      title={[w.name, agentLabel(w.adapterId)].join("\n")}
      onClick={() => useStore.getState().select(w.path)}
      // (a double click on a card opens the card's own agent: not from a row)
      onDoubleClick={(e) => e.stopPropagation()}
      // the agent's menu, not the worktree's the card opens: how the first agent's 에이전트 설정, 보기 전환, 슬립 and
      // 읽음 are reached on a card that stands for several agents
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
        openAgentMenu({ x: e.clientX, y: e.clientY }, w, e.currentTarget);
      }}
    >
      <AgentGlyph w={w} size={12} />
      <AgentLogo id={w.adapterId} size={14} />
      <span className="ellipsis">{w.name}</span>
    </button>
  );
}

/**
 * The agents of one worktree inside its card on the Lead's canvas and on the project map (two-level-canvas.md "워크트리
 * 카드와 에이전트 줄"), one 24px row each (a grid cell, so a card grows by whole cells). Past `max` rows the rest fold
 * into one `+N` row that lists their names (one more than `max` is shown as it is: `+1` would take the same row).
 * `inline`: side by side in one line, under the head of the Lead's own block.
 */
export function AgentRows({ agents, max = 4, inline = false }: { agents: Worktree[]; max?: number; inline?: boolean }) {
  if (!agents.length) return null;
  const shown = agents.length > max + 1 ? agents.slice(0, max) : agents;
  const rest = agents.slice(shown.length);
  return (
    <div className="agent-rows" data-inline={inline || undefined}>
      {shown.map((w) => <AgentRow key={w.path} w={w} />)}
      {rest.length > 0 && (
        <button
          className="agent-row nodrag"
          data-more
          aria-label={`에이전트 ${rest.length}개 더`}
          onClick={(e) => openMenu(e.currentTarget, rest.map((w) => ({ label: w.name, onSelect: () => useStore.getState().select(w.path) })), { owner: e.currentTarget })}
          onDoubleClick={(e) => e.stopPropagation()}
          onContextMenu={(e) => {
            e.preventDefault();
            e.stopPropagation();
          }}
        >
          +{rest.length}
        </button>
      )}
    </div>
  );
}
