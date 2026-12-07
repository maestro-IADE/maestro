import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AppWindow, ArrowLeft, ExternalLink, Folder, GitBranch, PanelBottom, PanelRight, Plus, SquareTerminal } from "./icons";
import { useStore } from "./store";
import { useSettings } from "./settings";
import { sameFolder, showUtil, termsIn, useTermList } from "./termList";
import { newMenu, TermCards } from "./TermDash";
import { listen } from "@tauri-apps/api/event";
import { TermIcon, TermName } from "./TermName";
import { useTermState } from "./termState";
import { TermFormHost } from "./TermForm";
import { TermRows } from "./TermRows";
import { TermView } from "./TermView";

/**
 * The 유틸 panel (docs/features/ui/util-panel.md): beside the right panel or under the stage (settings `utilDock`),
 * for tools beside the work. For now its one tab is 터미널: the cards of the worktree's terminals (the one on screen,
 * or the one a sidebar button asked for), a click shows that terminal here, with ← back to the cards and 꺼내기 into
 * a tab. Hovering the 터미널 tab lists them; docked at the bottom they are also listed at its right. The terminals are the list's (termList.ts), the same the stage's 터미널 tab shows. Every one stays mounted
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
  // an agent's `maestro run start` (control.rs): a terminal of the list in its folder, its command typed in, its card shown
  useEffect(() => {
    const un = listen<{ cwd: string; name: string; command: string; shell?: string | null; dir?: string | null }>("maestro://run", (e) => {
      const p = e.payload;
      useStore.getState().addTerminal(p.cwd, { name: p.name, command: p.command, run: p.name, shell: p.shell ?? undefined, dir: p.dir ?? undefined });
      show(e.payload.cwd, null);
      showUtil();
    });
    return () => void un.then((f) => f());
  }, []);
  const ended = useTermState((s) => (shown ? s.ended[shown.id] : undefined));
  const opensTab = useSettings((s) => s.termOpen === "tab");
  // hovering the 터미널 tab: the list of them under it (the stage's 터미널 tab does the same)
  const tab = useRef<HTMLButtonElement>(null);
  const timer = useRef<number | undefined>(undefined);
  const [peek, setPeek] = useState<DOMRect | null>(null);
  const later = (f: () => void, ms: number) => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(f, ms);
  };
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const pick = (id: string | null) => {
    window.clearTimeout(timer.current);
    setPeek(null);
    if (here) show(here, id);
  };
  const rows = <TermRows terms={mine} on={shown?.id ?? null} pick={(t) => pick(t.id)} all={() => pick(null)} />;
  const running = useTermState((s) => (shown ? s.running[shown.id] : undefined));

  return (
    <aside className="utilpanel" data-dock={dock}>
      <div className="util-inner">
        <div className="rp-head" role="tablist" aria-label="유틸">
          <button
            ref={tab}
            className="rp-tab"
            role="tab"
            aria-selected
            aria-haspopup="listbox"
            title="터미널"
            aria-label={`터미널, ${mine.length}개`}
            onMouseEnter={() => here && later(() => tab.current && setPeek(tab.current.getBoundingClientRect()), 250)}
            onMouseLeave={() => later(() => setPeek(null), 200)}
            onClick={() => pick(null)}
          >
            <SquareTerminal size={16} />
            {mine.length > 0 && <span className="rp-count">{mine.length}</span>}
          </button>
          {/* the same row says what shows: the terminal (← back to the cards, but at the bottom the list beside does
              that), or the worktree's cards and [+] */}
          {here && <span className="util-sep" aria-hidden />}
          {shown ? (
            <span className="util-crumb">
              {dock !== "bottom" && (
                <button className="icon rp-act" title="카드로" aria-label="카드로" onClick={() => show(here, null)}>
                  <ArrowLeft size={14} />
                </button>
              )}
              <TermIcon running={running} size={14} />
              <TermName tab={shown} className="util-bar-name ellipsis" dblclick />
              {ended && <span className={ended.code === 0 ? "muted" : "err"}>종료 {ended.code ?? "?"}</span>}
            </span>
          ) : (
            here && (
              <span className="util-crumb">
                <span className="rp-source-name" title={here}>
                  {hereWt ? <GitBranch size={12} /> : <Folder size={12} />}
                  <span className="ellipsis">{hereWt ? hereWt.branch : hereRepo ? `${hereRepo.name} · 원본` : ""}</span>
                </span>
                <button className="icon rp-act" title="새로 만들기" aria-label="새로 만들기" aria-haspopup="menu" onClick={(e) => newMenu(e.currentTarget, here)}>
                  <Plus size={14} />
                </button>
              </span>
            )
          )}
          <span className="spacer" />
          {shown && (
            <button className="icon rp-act" title="탭으로 꺼내기" aria-label="탭으로 꺼내기" onClick={() => useStore.getState().popOutSideTerm(shown.id)}>
              <ExternalLink size={14} />
            </button>
          )}
          {/* where a card opens its terminal: here (default), or pressed, a tab of the stage */}
          <button
            className="icon rp-act"
            title={opensTab ? "카드를 누르면 탭에서 열기" : "카드를 누르면 유틸에서 열기"}
            aria-label="카드를 누르면 탭에서 열기"
            aria-pressed={opensTab}
            onClick={() => useSettings.getState().set({ termOpen: opensTab ? "util" : "tab" })}
          >
            <AppWindow size={14} />
          </button>
          {/* where it docks, as a browser's developer tools offer it: the one it is in pressed */}
          <span className="util-dock" role="group" aria-label="붙는 곳">
            <button className="icon rp-act" title="아래에 붙이기" aria-label="아래에 붙이기" aria-pressed={dock === "bottom"} onClick={() => useSettings.getState().set({ utilDock: "bottom" })}>
              <PanelBottom size={14} />
            </button>
            <button className="icon rp-act" title="오른쪽에 붙이기" aria-label="오른쪽에 붙이기" aria-pressed={dock === "right"} onClick={() => useSettings.getState().set({ utilDock: "right" })}>
              <PanelRight size={14} />
            </button>
          </span>
        </div>
        <div className="util-body">
          <div className="util-main">
            {!shown && (
              <div className="util-cards nokey">
                {!here ? (
                  <p className="term-dash-empty muted">프로젝트를 고르세요</p>
                ) : (
                  <TermCards
                    folder={here}
                    tabs={mine}
                    open={(t) => (opensTab ? useStore.getState().popOutSideTerm(t.id) : show(here, t.id))}
                    empty={
                      <div className="term-dash-empty">
                        <button className="ghost" onClick={(e) => newMenu(e.currentTarget, here)}>
                          <Plus size={14} />새로 만들기
                        </button>
                      </div>
                    }
                  />
                )}
              </div>
            )}
            {terms.map((t) => (
              <TermView key={t.id} tab={t} active={shown?.id === t.id} />
            ))}
          </div>
          {/* docked at the bottom it is wide: the list beside it, as an IDE's terminal panel has it */}
          {dock === "bottom" && here && (
            <nav className="util-list" role="listbox" aria-label="터미널">
              {rows}
            </nav>
          )}
        </div>
      </div>
      <TermFormHost />
      {peek &&
        createPortal(
          <div
            className="terms-list"
            role="listbox"
            aria-label="터미널"
            style={{ left: peek.left, top: peek.bottom + 4, maxHeight: window.innerHeight - peek.bottom - 16, overflowY: "auto" }}
            onMouseEnter={() => window.clearTimeout(timer.current)}
            onMouseLeave={() => later(() => setPeek(null), 200)}
          >
            {rows}
          </div>,
          document.body,
        )}
    </aside>
  );
}
