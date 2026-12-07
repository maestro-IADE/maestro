import { useEffect } from "react";
import { ipc } from "./ipc";
import { ArrowLeft, Ellipsis, ExternalLink, Folder, GitBranch, Plus, SquareTerminal } from "./icons";
import { useStore, type TermTab } from "./store";
import { sameFolder, useSideTerms } from "./sideTerms";
import { TermCards, termPlaceMenu } from "./TermDash";
import { TermIcon, TermName } from "./TermName";
import { useTermState } from "./termState";
import { TermView } from "./TermView";

/** A terminal of the panel goes: out of its list, its shell stopped. */
const closeSide = (t: TermTab) => {
  useSideTerms.getState().remove(t.id);
  void ipc.termStop(t.id).catch(() => {});
};

/**
 * The 유틸 panel (docs/features/ui/util-panel.md): left of the right panel, for tools beside the work. For now its
 * one tab is 터미널: the cards of the worktree's terminals (the one on screen, or the one a sidebar button asked for),
 * a click shows that terminal here, with ← back to the cards and 꺼내기 out to a tab. Every terminal of the panel stays
 * mounted (hidden when not shown), so their shells and screens keep going.
 */
export function UtilPanel() {
  const { repos, activeRoot, worktrees, selectedPath } = useStore();
  const wt = worktrees.find((w) => w.path === selectedPath && w.root === activeRoot);
  const repo = repos.find((r) => r.root === activeRoot);
  const base = wt?.folder ?? repo?.root ?? null;
  const { terms, folder, on, show } = useSideTerms();
  // the panel follows the worktree on screen (a sidebar button may point it elsewhere until the next change)
  useEffect(() => void (base && show(base, null)), [base]);
  const here = folder ?? base;
  const mine = here ? terms.filter((t) => sameFolder(t.cwd, here)) : [];
  const shown = on ? (terms.find((t) => t.id === on) ?? null) : null;
  const hereWt = here ? worktrees.find((w) => sameFolder(w.folder, here)) : undefined;
  const hereRepo = here ? repos.find((r) => sameFolder(r.root, here)) : undefined;
  const ended = useTermState((s) => (shown ? s.ended[shown.id] : undefined));
  const running = useTermState((s) => (shown ? s.running[shown.id] : undefined));

  return (
    <aside className="utilpanel">
      <div className="rp-head" role="tablist" aria-label="유틸">
        <button className="rp-tab" role="tab" aria-selected title="터미널" aria-label={`터미널, ${mine.length}개`}>
          <SquareTerminal size={16} />
          {mine.length > 0 && <span className="rp-count">{mine.length}</span>}
        </button>
      </div>
      {shown ? (
        <div className="rp-source util-bar">
          <button className="icon rp-act" title="터미널 모음" aria-label="터미널 모음으로" onClick={() => show(here, null)}>
            <ArrowLeft size={14} />
          </button>
          <TermIcon running={running} size={14} />
          <TermName tab={shown} className="util-bar-name ellipsis" dblclick />
          {ended && <span className={ended.code === 0 ? "muted" : "err"}>종료 {ended.code ?? "?"}</span>}
          <span className="spacer" />
          <button className="icon rp-act" title="탭으로 꺼내기" aria-label="탭으로 꺼내기" onClick={() => useStore.getState().popOutSideTerm(shown.id)}>
            <ExternalLink size={14} />
          </button>
        </div>
      ) : (
        <div className="rp-source">
          <span className="rp-source-name" title={here ?? undefined}>
            {hereWt ? <GitBranch size={12} /> : <Folder size={12} />}
            <span className="ellipsis">{hereWt ? hereWt.branch : hereRepo ? `${hereRepo.name} · 원본` : ""}</span>
          </span>
          {here && (
            <button className="icon rp-act" title="새 터미널" aria-label="새 터미널" onClick={() => useStore.getState().openTerminal(here, "side")}>
              <Plus size={14} />
            </button>
          )}
          <button className="icon rp-act" title="터미널 위치" aria-label="터미널 위치" aria-haspopup="menu" onClick={(e) => termPlaceMenu(e.currentTarget)}>
            <Ellipsis size={14} />
          </button>
        </div>
      )}
      <div className="util-body">
        {!shown && (
          <div className="util-cards nokey">
            {!here ? (
              <p className="term-dash-empty muted">프로젝트를 고르세요</p>
            ) : mine.length ? (
              <TermCards tabs={mine} open={(t) => show(here, t.id)} close={closeSide} />
            ) : (
              <div className="term-dash-empty">
                <button className="ghost" onClick={() => useStore.getState().openTerminal(here, "side")}>
                  <Plus size={14} />새 터미널
                </button>
              </div>
            )}
          </div>
        )}
        {terms.map((t) => (
          <TermView key={t.id} groupId="" tab={t} active={shown?.id === t.id} onClose={() => closeSide(t)} />
        ))}
      </div>
    </aside>
  );
}
