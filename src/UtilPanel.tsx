import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AppWindow, CircleDot, Ellipsis, ExternalLink, GitPullRequest, Globe, ListChecks, MessageSquare, PanelBottom, PanelRight, Plus, Power, SquareTerminal } from "./icons";
import { TaskSide, useTaskOpen } from "./TaskSide";
import { showBoard, UtilTasks } from "./TaskMain";
import { writeMain } from "./taskOpen";
import { WebRows, WebView } from "./WebView";
import { newTab } from "./web";
import { useStore } from "./store";
import { useCardLayout } from "./cardLayout";
import { useSettings } from "./settings";
import { sameFolder, showUtil, termsIn, useTermList } from "./termList";
import { newItems, TermCards, TermEmpty } from "./TermDash";
import { openMenu } from "./ui/Menu";
import { listen } from "@tauri-apps/api/event";
import { TermFormHost } from "./TermForm";
import { TermRows } from "./TermRows";
import { TermView } from "./TermView";
import { UtilChat } from "./UtilChat";

const LIST_W = 220;
const LIST_KEY = "maestro.utilListWidth";
const clampList = (v: number) => Math.round(Math.min(560, Math.max(160, v)));

/** the width of the list beside the panel docked at the bottom, kept on this computer */
function useListWidth() {
  const [w, setW] = useState(() => {
    try {
      const v = Number(localStorage.getItem(LIST_KEY));
      return v ? clampList(v) : LIST_W;
    } catch {
      return LIST_W;
    }
  });
  const set = (v: number) => {
    setW(clampList(v));
    try {
      localStorage.setItem(LIST_KEY, String(clampList(v)));
    } catch {}
  };
  return [w, set] as const;
}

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
  const { terms, folder, on, show, tool } = useTermList();
  // the panel follows the worktree on screen (a sidebar button may point it elsewhere until the next change)
  useEffect(() => {
    const now = useTermList.getState().folder;
    if (base && !(now && sameFolder(now, base))) show(base, null);
  }, [base]);
  const here = folder ?? base;
  const mine = here ? termsIn(terms, here) : [];
  const shown = on ? (terms.find((t) => t.id === on) ?? null) : null;
  // an agent's `maestro run start` (control.rs): a terminal of the list in its folder, its command typed in, its card shown
  useEffect(() => {
    const un = listen<{ cwd: string; name: string; command: string; shell?: string | null; dir?: string | null; saved?: boolean; group?: string | null }>("maestro://run", (e) => {
      const p = e.payload;
      const tab = useStore.getState().addTerminal(p.cwd, { name: p.name, command: p.command, run: p.name, shell: p.shell ?? undefined, dir: p.dir ?? undefined });
      // `--group`: its card (the 예약 실행's when one has that name, TermDash.tsx `runTermsOf`) into that group
      if (p.group) useCardLayout.getState().putIn(p.cwd, p.saved ? `run:${p.name}` : `term:${tab.id}`, p.group);
      show(e.payload.cwd, null);
      showUtil();
    });
    // `maestro run add --group`: the saved one's card into that group of the agent's worktree
    const unGroup = listen<{ cwd: string; key: string; group: string }>("maestro://card-group", (e) => useCardLayout.getState().putIn(e.payload.cwd, e.payload.key, e.payload.group));
    return () => {
      void un.then((f) => f());
      void unGroup.then((f) => f());
    };
  }, []);
  // the 작업 board on screen: the panel is its issue view only (no terminals, no web; their shells keep running)
  const taskOn = useTaskOpen((s) => s.board);
  const taskPr = useTaskOpen((s) => s.kind === "pr");
  // the board's 작업 tab: the panel reads the 작업 picked there
  const taskTab = useTaskOpen((s) => s.tab === "task");
  const opensTab = useSettings((s) => s.termOpen === "tab");
  const endsOnClose = useSettings((s) => s.termClose === "end");
  // hovering the 터미널 tab: the list of them under it (the stage's 터미널 tab does the same); the 웹 tab: its tabs
  const tab = useRef<HTMLButtonElement>(null);
  const webTab = useRef<HTMLButtonElement>(null);
  const timer = useRef<number | undefined>(undefined);
  const [peek, setPeek] = useState<{ at: DOMRect; kind: "term" | "web" } | null>(null);
  const peekAt = (el: HTMLElement | null, kind: "term" | "web") => here && later(() => el && setPeek({ at: el.getBoundingClientRect(), kind }), 250);
  const later = (f: () => void, ms: number) => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(f, ms);
  };
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const pick = (id: string | null) => {
    window.clearTimeout(timer.current);
    setPeek(null);
    useTermList.getState().setTool("term");
    if (here) show(here, id);
  };
  // ⋯: where the panel docks (위치, first), make one, pop the shown terminal out, where a card opens its terminal (its icons kept,
  // as a browser's developer tools keep "Dock side")
  const more = (owner: Element) => {
    const set = useSettings.getState().set;
    openMenu(
      owner,
      [
        {
          label: "위치",
          choices: [
            { icon: <PanelBottom size={14} />, title: "아래에 붙이기", on: dock === "bottom", onSelect: () => set({ utilDock: "bottom" }) },
            { icon: <PanelRight size={14} />, title: "오른쪽에 붙이기", on: dock === "right", onSelect: () => set({ utilDock: "right" }) },
          ],
        },
        ...(taskOn ? [] : ["sep" as const]),
        // the 작업 tab: the same 작업 on the board (and nothing about terminals)
        ...(!taskOn && tool === "tasks" && activeRoot ? [{ label: "작업 보드에서 보기", icon: <ListChecks size={14} />, onSelect: () => showBoard(activeRoot) }] : []),
        ...(taskOn || tool === "tasks" || tool === "chat" ? [] : here ? [...newItems(here), "sep" as const] : []),
        ...(shown && !taskOn && tool !== "tasks" ? [{ label: "탭으로 꺼내기", icon: <ExternalLink size={14} />, onSelect: () => useStore.getState().popOutSideTerm(shown.id) }] : []),
        ...(taskOn || tool === "tasks" || tool === "chat"
          ? []
          : [
              { label: "카드를 탭에서 열기", icon: <AppWindow size={14} />, checked: opensTab, onSelect: () => set({ termOpen: opensTab ? "util" : "tab" }) },
              // a terminal tab's × ends the terminal (it asks first, StageTabs.tsx); off: the tab only, no question
              { label: "탭 닫으면 터미널 종료", icon: <Power size={14} />, checked: endsOnClose, onSelect: () => set({ termClose: endsOnClose ? "tab" : "end" }) },
            ]),
      ],
      { owner },
    );
  };
  // 새 터미널 in the list: one more in this worktree, shown at once (the ⋯ menu's asks for its name and shell)
  const add = () => here && pick(useStore.getState().addTerminal(here).id);
  const rows = here && <TermRows folder={here} terms={mine} on={shown?.id ?? null} pick={(t) => pick(t.id)} all={() => pick(null)} add={add} />;
  // the list beside the panel docked at the bottom: its width dragged at its left edge (double-click: back to 220)
  const [listW, setListW] = useListWidth();

  return (
    <aside className="utilpanel" data-dock={dock}>
      <div className="util-inner">
        <div className="rp-head" role="tablist" aria-label="유틸">
          {taskOn && (
            <button className="rp-tab" role="tab" aria-selected aria-label={taskTab ? "작업" : taskPr ? "PR" : "이슈"} title={taskTab ? "작업" : taskPr ? "PR" : "이슈"}>
              {taskTab ? <ListChecks size={16} /> : taskPr ? <GitPullRequest size={16} /> : <CircleDot size={16} />}
            </button>
          )}
          {!taskOn && (
          <button
            ref={tab}
            className="rp-tab"
            role="tab"
            aria-selected={tool === "term"}
            aria-haspopup="listbox"
            aria-label={`터미널, ${mine.length}개`}
            onMouseEnter={() => peekAt(tab.current, "term")}
            onMouseLeave={() => later(() => setPeek(null), 200)}
            onClick={() => pick(null)}
          >
            <SquareTerminal size={16} />
            {mine.length > 0 && <span className="rp-count">{mine.length}</span>}
          </button>
          )}
          {!taskOn && (
          <button
            ref={webTab}
            className="rp-tab"
            role="tab"
            aria-selected={tool === "web"}
            aria-haspopup="listbox"
            aria-label="웹"
            onMouseEnter={() => peekAt(webTab.current, "web")}
            onMouseLeave={() => later(() => setPeek(null), 200)}
            onClick={() => useTermList.getState().setTool("web")}
          >
            <Globe size={16} />
          </button>
          )}
          {!taskOn && (
            <button className="rp-tab" role="tab" aria-selected={tool === "tasks"} aria-label="작업" title="작업" onClick={() => useTermList.getState().setTool("tasks")}>
              <ListChecks size={16} />
            </button>
          )}
          {/* 채팅: the app's assistant (UtilChat.tsx), one for the whole app */}
          {!taskOn && (
            <button className="rp-tab" role="tab" aria-selected={tool === "chat"} aria-label="채팅" title="채팅" onClick={() => useTermList.getState().setTool("chat")}>
              <MessageSquare size={16} />
            </button>
          )}
          {/* just the tabs and ⋯: what a tab shows (a terminal, its name, back to the cards) its hover list tells */}
          <span className="spacer" />
          {/* + : one more of what the panel shows — a terminal (made at once, as the hover list's 새 터미널) or a web tab */}
          {here && !taskOn && tool === "tasks" && activeRoot && (
            <button className="icon rp-act" title="새 작업" aria-label="새 작업" onClick={() => writeMain({ root: activeRoot, agent: wt?.path ?? "" })}>
              <Plus size={14} />
            </button>
          )}
          {here && !taskOn && tool !== "tasks" && tool !== "chat" && (
            <button className="icon rp-act" title={tool === "web" ? "새 탭" : "새 터미널"} aria-label={tool === "web" ? "새 탭" : "새 터미널"} onClick={() => (tool === "web" ? newTab(here) : add())}>
              <Plus size={14} />
            </button>
          )}
          <button className="icon rp-act" title="더 보기" aria-label="더 보기" aria-haspopup="menu" onClick={(e) => more(e.currentTarget)}>
            <Ellipsis size={14} />
          </button>
        </div>
        <div className="util-body">
          <div className="util-main">
            {taskOn && (taskTab ? <UtilTasks root={activeRoot} listed={false} /> : <TaskSide />)}
            {!taskOn && tool === "tasks" && <UtilTasks root={activeRoot} listed />}
            {!taskOn && tool === "web" && (here ? <WebView key={here} folder={here} /> : <p className="term-dash-empty muted">프로젝트를 고르세요</p>)}
            {!taskOn && tool === "term" && !shown && (
              <div className="util-cards nokey">
                {!here ? (
                  <p className="term-dash-empty muted">프로젝트를 고르세요</p>
                ) : (
                  <TermCards
                    folder={here}
                    tabs={mine}
                    open={(t) => (opensTab ? useStore.getState().popOutSideTerm(t.id) : show(here, t.id))}
                    empty={<TermEmpty folder={here} add={add} />}
                  />
                )}
              </div>
            )}
            <UtilChat active={!taskOn && tool === "chat"} />
            {terms.map((t) => (
              <TermView key={t.id} tab={t} active={!taskOn && tool === "term" && shown?.id === t.id} />
            ))}
          </div>
          {/* docked at the bottom it is wide: the list beside it, as an IDE's terminal panel has it */}
          {dock === "bottom" && here && !taskOn && tool === "term" && (
            <>
              <div
                className="util-list-resizer"
                role="separator"
                aria-orientation="vertical"
                aria-valuenow={listW}
                title="드래그해서 너비 조절 · 더블클릭하면 기본값"
                onDoubleClick={() => setListW(LIST_W)}
                onPointerDown={(e) => {
                  if (e.button !== 0) return;
                  const el = e.currentTarget;
                  const x0 = e.clientX;
                  const w0 = listW;
                  el.setPointerCapture(e.pointerId);
                  el.dataset.on = "";
                  el.onpointermove = (m) => setListW(w0 - (m.clientX - x0));
                  el.onpointerup = el.onpointercancel = () => {
                    el.onpointermove = el.onpointerup = el.onpointercancel = null;
                    delete el.dataset.on;
                  };
                }}
              />
              <nav className="util-list" role="listbox" aria-label="터미널" style={{ width: listW }}>
                {rows}
              </nav>
            </>
          )}
        </div>
      </div>
      <TermFormHost />
      {peek &&
        createPortal(
          <div
            className="terms-list"
            role="listbox"
            aria-label={peek.kind === "web" ? "웹" : "터미널"}
            style={{ left: peek.at.left, top: peek.at.bottom + 4, maxHeight: window.innerHeight - peek.at.bottom - 16, overflowY: "auto" }}
            onMouseEnter={() => window.clearTimeout(timer.current)}
            onMouseLeave={() => later(() => setPeek(null), 200)}
          >
            {peek.kind === "web" && here ? (
              <WebRows
                folder={here}
                done={() => {
                  window.clearTimeout(timer.current);
                  setPeek(null);
                  useTermList.getState().setTool("web");
                }}
              />
            ) : (
              rows
            )}
          </div>,
          document.body,
        )}
    </aside>
  );
}
