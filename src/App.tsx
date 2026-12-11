import { useEffect, useState } from "react";
import { RightPanel } from "./RightPanel";
import { UtilPanel } from "./UtilPanel";
import { SHOW_UTIL } from "./termList";
import { TaskWindows } from "./TaskMain";
import { addProjectMenu, SideRail, Sidebar } from "./Sidebar";
import { LogoLoading, LogoMotion } from "./LogoMotion";
import { useStore } from "./store";
import { useSettings } from "./settings";
import { ipc } from "./ipc";
import { UpdateNotice, useUpdateCheck } from "./UpdateNotice";
import { DevBadge } from "./DevTools";
import { useShortcuts } from "./ui/useShortcuts";
import { ChevronLeft, ChevronRight, FolderPlus, PanelLeft, PanelLeftFilled, PanelRight, PanelRightFilled, Puzzle, PuzzleFilled } from "./icons";
import { dragWindow, NavButtons, BarSpace, useAgentEvents, useAwayReport, useWindowAttention, WindowControls, WindowLayers, Workspace } from "./Workspace";
import { useQuitAsk } from "./quitAsk";
import { useSetupTabs } from "./setupTabs";
import { FIND_IN_FILES } from "./fileFindModel";
import { useFirstRunAtLaunch, useMilestones } from "./settings/StartSection";

// Per-viewer panel visibility; storage may be unavailable, so default to shown.
function usePanelPref(key: string, def = true) {
  const [on, setOn] = useState(() => {
    try {
      const v = localStorage.getItem(key);
      return v === null ? def : v !== "0";
    } catch {
      return def;
    }
  });
  const set = (v: boolean) => {
    setOn(v);
    try {
      localStorage.setItem(key, v ? "1" : "0");
    } catch {}
  };
  return [on, set] as const;
}

// Per-viewer side panel width (px), clamped to its range when read and when set (a width saved under an older,
// wider range comes back inside this one); same storage caveats as above.
function usePanelWidth(key: string, def: number, min: number, max: number) {
  const clamp = (v: number) => Math.round(Math.min(max, Math.max(min, v)));
  const [w, setW] = useState(() => {
    try {
      const v = Number(localStorage.getItem(key));
      return v ? clamp(v) : def;
    } catch {
      return def;
    }
  });
  const set = (v: number) => {
    setW(clamp(v));
    try {
      localStorage.setItem(key, String(clamp(v)));
    } catch {}
  };
  return [w, set, def] as const;
}

/** Drag handle between a side panel and the stage; double-click restores the default width. */
function Resizer({ side, width, set, def, onDrag }: { side: "left" | "right" | "util" | "bottom"; width: number; set: (v: number) => void; def: number; onDrag: (on: boolean) => void }) {
  const dir = side === "left" ? 1 : -1;
  // under the stage (the 유틸 panel docked at the bottom): a height, dragged up and down
  const across = side === "bottom";
  return (
    <div
      className="resizer"
      data-side={side}
      role="separator"
      aria-orientation={across ? "horizontal" : "vertical"}
      aria-valuenow={width}
      title="드래그해서 너비 조절 · 더블클릭하면 기본값"
      onDoubleClick={() => set(def)}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        const el = e.currentTarget;
        const x0 = across ? e.clientY : e.clientX;
        el.setPointerCapture(e.pointerId);
        onDrag(true);
        el.onpointermove = (m) => set(width + dir * ((across ? m.clientY : m.clientX) - x0));
        el.onpointerup = el.onpointercancel = () => {
          el.onpointermove = el.onpointerup = el.onpointercancel = null;
          onDrag(false);
        };
      }}
    />
  );
}

/**
 * The rail's edge tab: out of the rail's right edge at its middle, a translucent tab with an arrow (‹ hides, › shows),
 * seen only while the pointer is on the rail or near the tab. A click hides the rail; hidden, the same spot at the
 * window's left edge brings the tab back to show it.
 */
function RailEdge({ shown, onToggle }: { shown: boolean; onToggle: () => void }) {
  const label = shown ? "레일 숨기기" : "레일 보이기";
  return (
    <div className="rail-edge">
      <button className="rail-edge-tab" title={label} aria-label={label} onClick={onToggle}>
        {shown ? <ChevronLeft size={14} /> : <ChevronRight size={14} />}
      </button>
    </div>
  );
}

// Orca-style shell: repos/agents sidebar | agent canvas | files & changes panel.
export default function App() {
  const { repos, loadRepos, setError } = useStore();
  const [showLeft, setShowLeft] = usePanelPref("maestro.showLeft");
  const [showRight, setShowRight] = usePanelPref("maestro.showRight");
  // 유틸 (UtilPanel.tsx): left of the right panel or under the stage; shut until opened (a terminal opening there opens it)
  const [showUtil, setShowUtil] = usePanelPref("maestro.showUtil", false);
  const dock = useSettings((s) => s.utilDock);
  useEffect(() => {
    const show = () => setShowUtil(true);
    window.addEventListener(SHOW_UTIL, show);
    return () => window.removeEventListener(SHOW_UTIL, show);
  }, []);
  // the rail left by the hidden sidebar can go too (its edge tab, `RailEdge`)
  const [showRail, setShowRail] = usePanelPref("maestro.showRail");
  // 파일에서 검색 (Ctrl+Shift+F) shows the right panel; the panel itself goes to its 검색 tab
  useEffect(() => {
    const show = () => setShowRight(true);
    window.addEventListener(FIND_IN_FILES, show);
    return () => window.removeEventListener(FIND_IN_FILES, show);
  }, []);
  const [leftW, setLeftW, leftDef] = usePanelWidth("maestro.leftWidth", 280, 220, 480);
  const [rightW, setRightW, rightDef] = usePanelWidth("maestro.rightWidth", 320, 220, 560);
  const [utilW, setUtilW, utilDef] = usePanelWidth("maestro.utilWidth", 400, 260, 900);
  const [utilH, setUtilH, utilHDef] = usePanelWidth("maestro.utilHeight", 280, 140, 900);
  const [resizing, setResizing] = useState(false);
  // every project on screen (any split, any window) counts as in use, not just the focused one
  useAwayReport();
  useAgentEvents();
  useShortcuts();
  // 확인할 일 outside the window: "(N) " before the title, the taskbar flashing when something new waits
  useWindowAttention(true);
  // closing while agents work asks first (the backend holds the close)
  useQuitAsk();
  useSetupTabs();
  // 설정 → 시작하기: opened at launch while a core step is left; its milestones kept once seen
  useFirstRunAtLaunch();
  useMilestones();
  // new versions; the button sits at the sidebar's or the rail's foot, here in the top bar only while both are hidden
  useUpdateCheck();
  // until the repo list is read, "add a repo" would be wrong
  const ready = useStore((s) => s.ready);
  // the backend starts agents no view asked for (delegations, resumes, quick prompts) on the app's 에이전트 보기:
  // told at launch and on every change (also one made in a pop-out window, which reaches here through storage)
  const agentView = useSettings((s) => s.agentView);
  useEffect(() => void ipc.setViewDefault(agentView).catch(() => {}), [agentView]);

  useEffect(() => {
    // the shared workspace first: it decides which group shows what
    useStore.getState().connect().then(loadRepos).catch(setError);
    // what's installed: 설정 → 시작하기 opens on it when something is left to do (settings/StartSection.tsx)
    useStore.getState().loadCli().catch(() => {});
  }, []);

  return (
    <div
      className="app"
      data-hide-left={!showLeft || undefined}
      data-hide-right={!showRight || undefined}
      data-hide-util={!showUtil || undefined}
      data-util-dock={dock}
      data-resizing={resizing || undefined}
      style={{ "--mae-sidebar-w": `${leftW}px`, "--mae-right-w": `${rightW}px`, "--mae-util-w": `${utilW}px`, "--mae-util-h": `${utilH}px` } as React.CSSProperties}
    >
      {/* replaces the native title bar (decorations: false). No logo or name here, only controls; a press anywhere on
          the bar but a control drags the window (dragWindow); a double click there
          maximizes */}
      <header className="topbar" onMouseDown={dragWindow}>
        {/* as wide as the sidebar in 와이드, so the tabs that come up into the bar start over the stage */}
        <div className="tb-lead">
          <NavButtons />
          {/* open: the icon's side is filled in */}
          <button className="icon tb-icon" title="왼쪽 패널" aria-label="왼쪽 패널" aria-pressed={showLeft} onClick={() => setShowLeft(!showLeft)}>
            {showLeft ? <PanelLeftFilled /> : <PanelLeft />}
          </button>
          {/* a build from `npm run tauri dev` says so, to tell it apart from the installed app open beside it; pressed,
              it lists the developer tests (DevTools.tsx) */}
          <DevBadge />
        </div>
        {/* an empty stretch that drags the window */}
        <BarSpace />
        {/* as wide as the right panel in 와이드, so the tabs end over the stage */}
        <div className="tb-trail">
        {!showLeft && !showRail && <UpdateNotice />}
        <button className="icon tb-icon" title="유틸" aria-label="유틸" aria-pressed={showUtil} onClick={() => setShowUtil(!showUtil)}>
          {showUtil ? <PuzzleFilled /> : <Puzzle />}
        </button>
        <button className="icon tb-icon" title="오른쪽 패널" aria-label="오른쪽 패널" aria-pressed={showRight} onClick={() => setShowRight(!showRight)}>
          {showRight ? <PanelRightFilled /> : <PanelRight />}
        </button>
        <WindowControls />
        </div>
      </header>
      <div className="shell">
        {/* hidden, the sidebar leaves a rail of icons (문서·런북, the worktree on screen, 확인할 일, settings), which its
            edge tab hides too; hidden, the tab comes back near the window's left edge */}
        {!showLeft && (
          <div className="rail-wrap" data-hidden={!showRail || undefined}>
            {showRail && <SideRail />}
            <RailEdge shown={showRail} onToggle={() => setShowRail(!showRail)} />
          </div>
        )}
        <Sidebar />
        <Resizer side="left" width={leftW} set={setLeftW} def={leftDef} onDrag={setResizing} />
        <main className="stage">
          {!ready ? (
            <LogoLoading text="프로젝트와 에이전트를 읽는 중…" />
          ) : repos.length ? (
            // per tab group: nothing selected → the project map; an agent (the Maestro too) → its full view or its canvas
            <Workspace inWindow={false} />
          ) : (
            <div className="empty stage-empty logo-hello">
              <LogoMotion height={88} className="logo" />
              <p>프로젝트 폴더를 추가하면 에이전트마다 따로 된 작업 폴더에서 일해요</p>
              <button className="primary" aria-haspopup="menu" onClick={(e) => addProjectMenu(e.currentTarget)}>
                <FolderPlus size={14} />
                프로젝트 추가
              </button>
            </div>
          )}
          {/* docked at the bottom: under the stage's tabs and splits, in the stage's frame */}
          {dock === "bottom" && <Resizer side="bottom" width={utilH} set={setUtilH} def={utilHDef} onDrag={setResizing} />}
          {dock === "bottom" && <UtilPanel dock="bottom" />}
        </main>
        {dock === "right" && <Resizer side="util" width={utilW} set={setUtilW} def={utilDef} onDrag={setResizing} />}
        {dock === "right" && <UtilPanel dock="right" />}
        <TaskWindows />
        <Resizer side="right" width={rightW} set={setRightW} def={rightDef} onDrag={setResizing} />
        <RightPanel visible={showRight} />
      </div>
      <WindowLayers panels={{ left: showLeft, right: showRight, setLeft: setShowLeft, setRight: setShowRight }} />
    </div>
  );
}
