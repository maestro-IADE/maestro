import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { LayoutGrid, PanelUtil, Plus, SquareTerminal, X } from "./icons";
import { IS_WINDOW, openTab, useStore, type TermTab } from "./store";
import { dashFolder } from "./tabModel";
import { termStatus } from "./TermDash";
import { TermIcon, useTermRunning } from "./TermName";
import { useTermState } from "./termState";
import { ask } from "./ui/Confirm";
import { openMenu, pointOf } from "./ui/Menu";

/**
 * A worktree's terminals as one tab in its space's bar (docs/features/ui/terminal-tab.md "터미널 모음"): "터미널", and
 * how many when more than one. Pressed: the worktree's terminals dashboard. Hovered: the list of them (name, state),
 * one picked opens it. While one of them is on screen the tab is on and says which. × closes them all (asks first
 * when there are several: their shells end).
 */
export function TermsTab({ groupId, folder, terms, on, shown, index, insert, drag }: {
  groupId: string;
  /** the worktree's folder, as listed */
  folder: string;
  terms: TermTab[];
  on: boolean;
  /** the terminal on screen (not the dashboard) */
  shown: TermTab | null;
  index: number;
  insert?: "before" | "after";
  /** dragging it (StageTabs.tsx `dragProps`): all of them move */
  drag?: { draggable: boolean; onDragStart: (e: React.DragEvent) => void; onDrag: (e: React.DragEvent) => void; onDragEnd: (e: React.DragEvent) => void };
}) {
  const ended = useTermState((s) => s.ended);
  const running = useTermState((s) => s.running);
  const [list, setList] = useState<DOMRect | null>(null);
  useTermRunning(list ? terms.map((t) => t.id) : []);
  const tab = useRef<HTMLDivElement>(null);
  const timer = useRef<number | undefined>(undefined);
  const s = useStore.getState;
  const dash = () => s().openTermDash(folder);
  const later = (f: () => void, ms: number) => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(f, ms);
  };
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const enter = () => later(() => tab.current && setList(tab.current.getBoundingClientRect()), 250);
  const leave = () => later(() => setList(null), 200);

  const closeAll = async () => {
    setList(null);
    if (terms.length > 1 && !(await ask({ title: `터미널 ${terms.length}개를 닫을까요?`, body: "셸이 모두 끝나요", list: terms.map((t) => t.name), confirm: "닫기", danger: true }))) return;
    for (const t of terms) s().closeTab(t, groupId);
    // the dashboard was on screen: with nothing left to show, back to the worktree's canvas
    if (dashFolder(s().groups[groupId]?.term) !== null) s().openFolder(folder);
  };
  const name = shown ? `터미널 · ${shown.name}` : "터미널";

  return (
    <>
      <div
        ref={tab}
        className="stage-tab terms-tab"
        role="tab"
        aria-selected={on}
        data-on={on || undefined}
        data-index={index}
        data-insert={insert}
        aria-haspopup="listbox"
        {...drag}
        onDragStart={(e) => {
          // (its list would stay over the drop)
          window.clearTimeout(timer.current);
          setList(null);
          drag?.onDragStart(e);
        }}
        onMouseEnter={enter}
        onMouseLeave={leave}
        onClick={() => {
          setList(null);
          dash();
        }}
        onAuxClick={(e) => e.button === 1 && void closeAll()}
        onContextMenu={(e) => {
          e.preventDefault();
          setList(null);
          openMenu(
            pointOf(e),
            [
              { label: "새 터미널", icon: <Plus size={14} />, onSelect: () => s().openTerminal(folder, "center") },
              { label: "모두 보기", icon: <LayoutGrid size={14} />, onSelect: dash },
              // the terminal on screen back into the 유틸 panel (a pop-out window has none)
              ...(shown && !shown.setup && !IS_WINDOW ? [{ label: "유틸로 보내기", icon: <PanelUtil size={14} />, onSelect: () => s().sendTermSide(shown) }] : []),
              "sep",
              { label: "모두 닫기", icon: <X size={14} />, danger: true, onSelect: () => void closeAll() },
            ],
            { owner: e.currentTarget },
          );
        }}
      >
        <span className="tab-icon" aria-hidden>
          <SquareTerminal size={14} />
        </span>
        <span className="tab-label ellipsis">{name}</span>
        {terms.length > 1 && <span className="terms-count">{terms.length}</span>}
        <button
          className="stage-tab-x"
          title={terms.length > 1 ? "모두 닫기" : "닫기"}
          aria-label="터미널 닫기"
          onClick={(e) => {
            e.stopPropagation();
            void closeAll();
          }}
        >
          <X size={12} />
        </button>
      </div>
      {list &&
        createPortal(
          <div
            className="terms-list"
            role="listbox"
            aria-label="터미널"
            style={{ left: list.left, top: list.bottom + 4 }}
            onMouseEnter={() => window.clearTimeout(timer.current)}
            onMouseLeave={leave}
          >
            {terms.map((t) => {
              const st = termStatus(t, ended[t.id]);
              return (
                <button
                  key={t.id}
                  role="option"
                  aria-selected={shown?.id === t.id}
                  className="terms-item"
                  onClick={() => {
                    setList(null);
                    openTab(t);
                  }}
                >
                  <TermIcon running={running[t.id]} size={14} />
                  <span className="ellipsis">{t.name}</span>
                  {/* running: what it runs (nothing at the prompt); else how it ended */}
                  <span className={`ellipsis ${st.bad ? "err" : "muted"}`}>{st.running && !t.setup ? (running[t.id]?.command ?? "") : st.text}</span>
                </button>
              );
            })}
            <div className="terms-sep" />
            <button
              className="terms-item"
              onClick={() => {
                setList(null);
                dash();
              }}
            >
              <LayoutGrid size={14} />
              <span>모두 보기</span>
            </button>
          </div>,
          document.body,
        )}
    </>
  );
}
