import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { LayoutGrid, Plus, Power, SquareTerminal, Toolbox, X } from "./icons";
import { termsIn, useTermList } from "./termList";
import { IS_WINDOW, openTab, useStore, type TermTab } from "./store";
import { dashFolder } from "./tabModel";
import { termStatus } from "./TermDash";
import { TermIcon, useTermRunning } from "./TermName";
import type { Listed } from "./termList";
import { useTermState } from "./termState";
import { ask } from "./ui/Confirm";
import { openMenu, pointOf } from "./ui/Menu";

/**
 * A worktree's terminals as one tab in its space's bar (docs/features/ui/terminal-tab.md "터미널 모음"): "터미널", and
 * how many when more than one. Pressed: the worktree's terminals dashboard. Hovered: the list of them (name, state),
 * one picked opens it. While one of them is on screen the tab is on and says which. It lists every terminal of the
 * worktree (termList.ts), wherever it shows; × closes this group's tabs of them only (their shells keep running).
 */
export function TermsTab({ groupId, folder, terms, on, shown, index, insert, drag }: {
  groupId: string;
  /** the worktree's folder, as listed */
  folder: string;
  /** this group's tabs of the worktree's terminals (what × closes) */
  terms: TermTab[];
  on: boolean;
  /** the terminal on screen (not the dashboard) */
  shown: TermTab | null;
  index: number;
  insert?: "before" | "after";
  /** dragging it (StageTabs.tsx `dragProps`): all of them move */
  drag?: { draggable: boolean; onDragStart: (e: React.DragEvent) => void; onDrag: (e: React.DragEvent) => void; onDragEnd: (e: React.DragEvent) => void };
}) {
  const [list, setList] = useState<DOMRect | null>(null);
  // every terminal of the worktree (in the 유틸 panel too)
  const all = useTermList((s) => s.terms);
  const mine = termsIn(all, folder);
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

  // the tabs go, the shells stay (in the list, the 유틸 panel's cards)
  const closeAll = () => {
    setList(null);
    for (const t of terms) s().closeTab(t, groupId);
    // the dashboard was on screen: with nothing left to show, back to the worktree's canvas
    if (dashFolder(s().groups[groupId]?.term) !== null) s().openFolder(folder);
  };
  const endAll = async () => {
    if (!(await ask({ title: `터미널 ${mine.length}개를 종료할까요?`, body: "셸이 모두 끝나요", list: mine.map((t) => t.name), confirm: "종료", danger: true }))) return;
    for (const t of mine) s().endTerm(t.id);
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
        onAuxClick={(e) => e.button === 1 && closeAll()}
        onContextMenu={(e) => {
          e.preventDefault();
          setList(null);
          openMenu(
            pointOf(e),
            [
              { label: "새 터미널", icon: <Plus size={14} />, onSelect: () => s().openTerminal(folder, "center") },
              { label: "모두 보기", icon: <LayoutGrid size={14} />, onSelect: dash },
              // the terminal on screen back into the 유틸 panel (a pop-out window has none)
              ...(shown && !IS_WINDOW ? [{ label: "유틸에서 보기", icon: <Toolbox size={14} />, onSelect: () => s().showTermSide(shown) }] : []),
              "sep",
              { label: "탭 닫기", icon: <X size={14} />, onSelect: closeAll },
              { label: "모두 종료", icon: <Power size={14} />, danger: true, disabled: !mine.length, onSelect: () => void endAll() },
            ],
            { owner: e.currentTarget },
          );
        }}
      >
        <span className="tab-icon" aria-hidden>
          <SquareTerminal size={14} />
        </span>
        <span className="tab-label ellipsis">{name}</span>
        {mine.length > 1 && <span className="terms-count">{mine.length}</span>}
        <button
          className="stage-tab-x"
          title="닫기"
          aria-label="터미널 닫기"
          onClick={(e) => {
            e.stopPropagation();
            closeAll();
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
            <TermRows
              terms={mine}
              on={on ? (shown?.id ?? null) : undefined}
              pick={(t) => {
                setList(null);
                openTab(t);
              }}
              all={() => {
                setList(null);
                dash();
              }}
            />
          </div>,
          document.body,
        )}
    </>
  );
}

/**
 * A folder's terminals as rows (name, then what it runs or how it ended) and 모두 보기 under them: the hover list of
 * the stage's 터미널 tab and of the 유틸 panel's, and the list beside the 유틸 panel docked at the bottom. `on`: the
 * one on screen (selected; null: the cards, undefined: neither); `pick` shows one, `all` the cards.
 */
export function TermRows({ terms, on, pick, all }: { terms: Listed[]; on?: string | null; pick: (t: Listed) => void; all: () => void }) {
  const ended = useTermState((s) => s.ended);
  const running = useTermState((s) => s.running);
  useTermRunning(terms.map((t) => t.id));
  return (
    <>
      {terms.map((t) => {
        const st = termStatus(t, ended[t.id]);
        return (
          <button key={t.id} role="option" aria-selected={on === t.id} className="terms-item" onClick={() => pick(t)}>
            <TermIcon running={running[t.id]} size={14} />
            <span className="ellipsis">{t.name}</span>
            {/* running: what it runs (nothing at the prompt); else how it ended */}
            <span className={`ellipsis ${st.bad ? "err" : "muted"}`}>{st.running && !t.setup ? (running[t.id]?.command ?? "") : st.text}</span>
          </button>
        );
      })}
      {terms.length > 0 && <div className="terms-sep" />}
      <button className="terms-item" aria-selected={on === null} onClick={all}>
        <LayoutGrid size={14} />
        <span>모두 보기</span>
      </button>
    </>
  );
}
