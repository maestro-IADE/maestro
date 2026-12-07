import { useEffect } from "react";
import { ArrowLeft, Check, Ellipsis, ExternalLink, Folder, GitBranch, Plus, SquareTerminal } from "./icons";
import { useStore } from "./store";
import { useSettings } from "./settings";
import { sameFolder, termsIn, useTermList } from "./termList";
import { TermCards } from "./TermDash";
import { TermIcon, TermName } from "./TermName";
import { useTermState } from "./termState";
import { TermView } from "./TermView";
import { openMenu } from "./ui/Menu";

/** The panel's ⋯: where it docks (beside the right panel, or under the stage) and where new terminals open. */
function utilMenu(owner: Element) {
  const { utilDock, termPlace, set } = useSettings.getState();
  const tick = (on: boolean) => (on ? <Check size={14} /> : undefined);
  openMenu(
    owner,
    [
      { label: "오른쪽에 붙이기", icon: tick(utilDock === "right"), onSelect: () => set({ utilDock: "right" }) },
      { label: "아래에 붙이기", icon: tick(utilDock === "bottom"), onSelect: () => set({ utilDock: "bottom" }) },
      "sep",
      { label: "새 터미널은 유틸에", icon: tick(termPlace === "side"), onSelect: () => set({ termPlace: "side" }) },
      { label: "새 터미널은 탭에", icon: tick(termPlace === "center"), onSelect: () => set({ termPlace: "center" }) },
    ],
    { owner },
  );
}

/**
 * The 유틸 panel (docs/features/ui/util-panel.md): beside the right panel or under the stage (settings `utilDock`),
 * for tools beside the work. For now its one tab is 터미널: the cards of the worktree's terminals (the one on screen,
 * or the one a sidebar button asked for), a click shows that terminal here, with ← back to the cards and 꺼내기 into
 * a tab. The terminals are the list's (termList.ts), the same the stage's 터미널 tab shows. Every one stays mounted
 * here (hidden when not shown), so their shells run and their ends are seen even with no other view.
 */
export function UtilPanel({ dock }: { dock: "right" | "bottom" }) {
  const { repos, activeRoot, worktrees, selectedPath } = useStore();
  const wt = worktrees.find((w) => w.path === selectedPath && w.root === activeRoot);
  const repo = repos.find((r) => r.root === activeRoot);
  const base = wt?.folder ?? repo?.root ?? null;
  const { terms, folder, on, show } = useTermList();
  // the panel follows the worktree on screen (a sidebar button may point it elsewhere until the next change)
  useEffect(() => {
    const now = useTermList.getState().folder;
    if (base && !(now && sameFolder(now, base))) show(base, null);
  }, [base]);
  const here = folder ?? base;
  const mine = here ? termsIn(terms, here) : [];
  const shown = on ? (terms.find((t) => t.id === on) ?? null) : null;
  const hereWt = here ? worktrees.find((w) => sameFolder(w.folder, here)) : undefined;
  const hereRepo = here ? repos.find((r) => sameFolder(r.root, here)) : undefined;
  const ended = useTermState((s) => (shown ? s.ended[shown.id] : undefined));
  const running = useTermState((s) => (shown ? s.running[shown.id] : undefined));

  return (
    <aside className="utilpanel" data-dock={dock}>
      <div className="util-inner">
        <div className="rp-head" role="tablist" aria-label="유틸">
          <button className="rp-tab" role="tab" aria-selected title="터미널" aria-label={`터미널, ${mine.length}개`}>
            <SquareTerminal size={16} />
            {mine.length > 0 && <span className="rp-count">{mine.length}</span>}
          </button>
          <span className="spacer" />
          <button className="icon rp-act" title="유틸 메뉴" aria-label="유틸 메뉴" aria-haspopup="menu" onClick={(e) => utilMenu(e.currentTarget)}>
            <Ellipsis size={14} />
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
              <button className="icon rp-act" title="새 터미널" aria-label="새 터미널" onClick={() => void useStore.getState().addTerminal(here)}>
                <Plus size={14} />
              </button>
            )}
          </div>
        )}
        <div className="util-body">
          {!shown && (
            <div className="util-cards nokey">
              {!here ? (
                <p className="term-dash-empty muted">프로젝트를 고르세요</p>
              ) : mine.length ? (
                <TermCards tabs={mine} open={(t) => show(here, t.id)} />
              ) : (
                <div className="term-dash-empty">
                  <button className="ghost" onClick={() => void useStore.getState().addTerminal(here)}>
                    <Plus size={14} />새 터미널
                  </button>
                </div>
              )}
            </div>
          )}
          {terms.map((t) => (
            <TermView key={t.id} tab={t} active={shown?.id === t.id} />
          ))}
        </div>
      </div>
    </aside>
  );
}
