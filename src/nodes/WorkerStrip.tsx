import { useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { samePath, useStore, type Worktree } from "../store";
import { AgentGlyph } from "../status";
import { AgentLogo } from "../agents";
import { mates as matesOf } from "../worktreeModel";
import { mentionTargets } from "./mention";
import { openMenu } from "../ui/Menu";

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

/**
 * The row over an agent's chat box (docs/features/orchestration/same-folder-workers.md "워커 목록과 @멘션"): the
 * other agents of its worktree (`mates`, each with its kind's logo: beside each other they are told apart by kind as
 * much as by name), then its workers. Each is a chip with its state and name that opens it; a same-folder worker that
 * reported and closed folds into "닫힘 N", and opening one starts it again on its conversation. Right-click: open, or
 * `@name` in the box, on the chips that name reaches (a name means one agent to `@`: mention.ts `mentionTargets`).
 * `sent`: the agent a message just went to (`@name`), lit for a moment.
 */
export function WorkerStrip({ workers, mates, sent, onMention }: { workers: Worktree[]; mates: Worktree[]; sent: string | null; onMention: (name: string) => void }) {
  const [showClosed, setShowClosed] = useState(false);
  if (!workers.length && !mates.length) return null;
  const open = workers.filter((w) => !w.closed);
  const closed = workers.filter((w) => w.closed);
  const go = (p: string) => useStore.getState().select(p);
  // who `@name` reaches, as the box reads it: a chip whose name goes to another one (a worker of the same name wins
  // over an agent beside it) offers no `@name`, the message would land in the wrong chat
  const reach = mentionTargets(workers, mates);
  const chip = (w: Worktree, mate = false) => (
    <button
      key={w.path}
      className="worker-chip"
      data-mate={mate || undefined}
      data-closed={w.closed || undefined}
      data-sent={(sent !== null && samePath(sent, w.path)) || undefined}
      title={w.name}
      onClick={() => go(w.path)}
      onContextMenu={(e) => {
        e.preventDefault();
        openMenu({ x: e.clientX, y: e.clientY }, [
          { label: w.closed ? "다시 열기" : "열기", onSelect: () => go(w.path) },
          ...(reach.some((t) => samePath(t.path, w.path)) ? [{ label: `@${w.name}`, onSelect: () => onMention(w.name) }] : []),
        ]);
      }}
    >
      <AgentGlyph w={w} size={12} />
      {mate && <AgentLogo id={w.adapterId} size={12} />}
      <span className="ellipsis">{w.name}</span>
    </button>
  );
  return (
    <div className="worker-strip" aria-label="에이전트">
      {mates.map((w) => chip(w, true))}
      {mates.length > 0 && workers.length > 0 && <i className="worker-strip-sep" aria-hidden />}
      {open.map((w) => chip(w))}
      {closed.length > 0 && (
        <button className="worker-chip" data-more aria-expanded={showClosed} onClick={() => setShowClosed(!showClosed)}>
          닫힘 {closed.length}
        </button>
      )}
      {showClosed && closed.map((w) => chip(w))}
    </div>
  );
}
