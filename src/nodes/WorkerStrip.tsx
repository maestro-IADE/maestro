import { useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { samePath, useStore, type Worktree } from "../store";
import { AgentGlyph } from "../status";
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

/**
 * The row of an agent's workers over its chat box (docs/features/orchestration/same-folder-workers.md "워커 목록과
 * @멘션"): each a chip with its state and name that opens it; a same-folder worker that reported and closed folds
 * into "닫힘 N", and opening one starts it again on its conversation. Right-click: open, or `@name` in the box.
 * `sent`: the worker a message just went to (`@name`), lit for a moment.
 */
export function WorkerStrip({ workers, sent, onMention }: { workers: Worktree[]; sent: string | null; onMention: (name: string) => void }) {
  const [showClosed, setShowClosed] = useState(false);
  if (!workers.length) return null;
  const open = workers.filter((w) => !w.closed);
  const closed = workers.filter((w) => w.closed);
  const go = (p: string) => useStore.getState().select(p);
  const chip = (w: Worktree) => (
    <button
      key={w.path}
      className="worker-chip"
      data-closed={w.closed || undefined}
      data-sent={(sent !== null && samePath(sent, w.path)) || undefined}
      title={w.name}
      onClick={() => go(w.path)}
      onContextMenu={(e) => {
        e.preventDefault();
        openMenu({ x: e.clientX, y: e.clientY }, [
          { label: w.closed ? "다시 열기" : "열기", onSelect: () => go(w.path) },
          { label: `@${w.name}`, onSelect: () => onMention(w.name) },
        ]);
      }}
    >
      <AgentGlyph w={w} size={12} />
      <span className="ellipsis">{w.name}</span>
    </button>
  );
  return (
    <div className="worker-strip" aria-label="워커">
      {open.map(chip)}
      {closed.length > 0 && (
        <button className="worker-chip" data-more aria-expanded={showClosed} onClick={() => setShowClosed(!showClosed)}>
          닫힘 {closed.length}
        </button>
      )}
      {showClosed && closed.map(chip)}
    </div>
  );
}
