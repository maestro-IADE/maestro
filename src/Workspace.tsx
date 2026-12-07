import { Fragment, lazy, Suspense, useEffect, useRef, useState } from "react";
import { create } from "zustand";
import { createPortal } from "react-dom";
import { ReactFlowProvider } from "@xyflow/react";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow, UserAttentionType } from "@tauri-apps/api/window";
import { Canvas } from "./Canvas";
import { ProjectMap } from "./ProjectMap";
import { NewAgentDialog } from "./NewAgentDialog";
import { AddAgentPopup } from "./AddAgentPopup";
import { DiscardHost } from "./discard";
import { AgentSettingsDialog } from "./AgentSettingsDialog";
import { ConfirmHost } from "./ui/Confirm";
import { ImportHost } from "./ui/ImportDialog";
import { ProjectFormHost } from "./ui/ProjectForm";
import { MenuHost } from "./ui/Menu";
import { Toasts } from "./ui/Toasts";
import { useShortcuts } from "./ui/useShortcuts";
import { useOsNotify } from "./ui/useOsNotify";
import { SettingsDialog } from "./settings/SettingsDialog";
import { QuickSwitch, type PanelToggles } from "./QuickSwitch";
import { FileFinder } from "./FileFinder";
import { DevBadge, DevScreen } from "./DevTools";
import { ArrowLeft, ArrowRight, Settings } from "./icons";
import { tip } from "./shortcuts";
import { AgentFull } from "./AgentFull";
import { StageTabs } from "./StageTabs";
import { SystemDashboard } from "./LibraryPanel";
import { LogoLoading, LogoMotion, Spinner } from "./LogoMotion";
import { useSettings } from "./settings";
import { leaves } from "./layout";
import { dashFolder, knownFolders, termsOf, WHOLE } from "./tabModel";
import { activeTab, fileKey, groupView, navTarget, SYSTEM_ROOT, useAttentionCount, useStore, useVisibleRoots, type Group, type Layout, type Side, type StageTab, type SystemView, type TermTab } from "./store";
import { TermView } from "./TermView";
import { TermDash } from "./TermDash";
import { termsIn, useTermList } from "./termList";
import { AttentionButton } from "./nodes/Attention";
import { ipc } from "./ipc";
import type { AgentRuntimePayload, AgentStatePayload, AgentSwitchPayload, Approval, MergeDonePayload, MergeRequest, PrPollPayload, PullRequest, TuiWait } from "./types";

// Monaco is several MB: loaded on the first file opened, not at startup
const CodeView = lazy(() => import("./CodeView"));

const win = getCurrentWindow();
/**
 * dataTransfer type of a dragged tab (`{ tab, root, from }`), of a dragged worktree tab, which carries every tab of
 * its folder (`{ folder, root, from }`), or of a dragged project tab, which carries its whole group (`{ group }`). Ids
 * are all a drop needs: the workspace (and so every window) knows the rest.
 */
export const TAB_MIME = "application/x-maestro-tab";
export type TabDrag =
  | { tab: StageTab; root: string; from: string }
  | { folder: string; root: string; from: string }
  // a worktree's terminals, its 터미널 tab (TermsTab.tsx): they move together
  | { terms: string; root: string; from: string }
  | { group: string }
  // from the sidebar: an agent row, a project head, the 문서·런북 rows (opened where they land, nothing moves)
  | { open: "agent"; path: string; root: string }
  | { open: "project"; root: string }
  | { open: "system"; view: SystemView };

/**
 * The tab being dragged from a bar of this window: its group and, for one tab, the worktree it belongs to (null: a
 * loose tab, a whole worktree, a group). A worktree's inner row reads it to tell a re-order of its own tabs from a tab
 * coming in: `dataTransfer.getData` is not readable during `dragover`. Set when the drag starts, cleared when it ends
 * or lands (a tab that moved to another group is drawn anew there, so its `dragend` never reaches the bar it left)
 * and when a sidebar row's drag starts.
 */
export const dragging: { now: { from: string; folder: string | null } | null } = { now: null };

/** A sidebar row dragged onto a group: opens there (an edge splits that way), like a tab dragged in. */
export const sidebarDrag = (data: Extract<TabDrag, { open: string }>) => ({
  draggable: true,
  onDragStart: (e: React.DragEvent) => {
    e.dataTransfer.setData(TAB_MIME, JSON.stringify(data));
    e.dataTransfer.effectAllowed = "move";
    dragging.now = null;
  },
});

/** Agent state, runtime, approvals and worktree changes from the backend; every window listens to all of them. */
export function useAgentEvents() {
  useEffect(() => {
    const { addApproval, dropApproval, setTuiWait, setTrustWait, addMerge, dropMerge, addPr, dropPr, setPrPoll, onAgentState, setRuntime, setSwitchPending, setError } = useStore.getState();
    let gone = false;
    const approvals = ipc.listApprovals().then((list) => list.forEach(addApproval)).catch(() => {});
    // the agent's terminal waits for an answer there (a card handed to the CLI or out of time, a picker on screen), or
    // no longer. The backend says so only on a change, and a wait that comes back here after it was cleared locks the
    // composer for good: so the list is asked for only once the listener is up, and a path with an event since then
    // keeps that newer news over the list's
    const waitNews = new Set<string>();
    const waitKey = (p: string) => p.replace(/\\/g, "/").replace(/\/$/, "").toLowerCase();
    const tuiWaits = listen<{ worktreePath: string; wait: TuiWait | null }>("agent://tui-wait", (e) => {
      waitNews.add(waitKey(e.payload.worktreePath));
      setTuiWait(e.payload.worktreePath, e.payload.wait);
    });
    const waits = tuiWaits
      .then(() => ipc.listTuiWaits())
      .then((list) => {
        for (const w of list) if (!gone && !waitNews.has(waitKey(w.worktreePath))) setTuiWait(w.worktreePath, w);
      })
      .catch(() => {});
    // an agent stopped at the folder trust question (either runtime), or no longer: the same rule as the terminal
    // waits, so a wait already cleared doesn't come back from an older list
    const trustNews = new Set<string>();
    const trustWaits = listen<{ worktreePath: string; wait: boolean }>("agent://trust-wait", (e) => {
      trustNews.add(waitKey(e.payload.worktreePath));
      setTrustWait(e.payload.worktreePath, e.payload.wait);
    });
    const trusts = trustWaits
      .then(() => ipc.listTrustWaits())
      .then((list) => {
        for (const p of list) if (!gone && !trustNews.has(waitKey(p))) setTrustWait(p, true);
      })
      .catch(() => {});
    const merges = ipc.listMerges().then((list) => list.forEach(addMerge)).catch(() => {});
    const prs = ipc.listPrs().then((list) => list.forEach(addPr)).catch(() => {});
    // what waited before this window loaded is in: from here on a new one is news (OS 알림, ui/useOsNotify.ts)
    void Promise.all([approvals, waits, trusts, merges, prs]).then(() => useStore.setState({ listed: true }));
    const uns = [
      listen<AgentStatePayload>("agent://state", (e) => onAgentState(e.payload.worktreePath, e.payload.state.kind)),
      // started, switched (chat ↔ CLI) or fell back to the terminal; a switch waiting for the turn to end
      listen<AgentRuntimePayload>("agent://runtime", (e) => setRuntime(e.payload.worktreePath, e.payload.runtime, e.payload.note)),
      listen<AgentSwitchPayload>("agent://switch", (e) => setSwitchPending(e.payload.worktreePath, e.payload.pending)),
      listen<Approval>("agent://approval", (e) => addApproval(e.payload)),
      listen<{ id: number }>("agent://approval-done", (e) => dropApproval(e.payload.id)),
      tuiWaits,
      trustWaits,
      // a conductor's merge request, and its end (answered, replaced by a newer one, or its worker discarded)
      listen<MergeRequest>("maestro://merge", (e) => addMerge(e.payload)),
      listen<MergeDonePayload>("maestro://merge-done", (e) => dropMerge(e.payload.id)),
      // PR mode: a pull request made, found, polled or merged; dropped (its worker discarded, or 닫기); polling paused
      listen<PullRequest>("maestro://pr", (e) => addPr(e.payload)),
      listen<{ workerPath: string }>("maestro://pr-done", (e) => dropPr(e.payload.workerPath)),
      listen<PrPollPayload>("maestro://pr-poll", (e) => setPrPoll(e.payload)),
      // an agent ran `maestro worktree create`
      listen<string>("maestro://worktrees", (e) => useStore.getState().refreshWorktrees(e.payload).catch(setError)),
      // a click on an OS notification about an agent (sent to the main window only, main.rs `on_action`): open it
      listen<string>("maestro://notify-open", (e) => useStore.getState().select(e.payload, true)),
    ];
    return () => {
      gone = true;
      uns.forEach((un) => void un.then((f) => f()));
    };
  }, []);
}

/** The projects on screen in this window count as in use (the backend joins every window's). */
export function useAwayReport() {
  const visibleRoots = useVisibleRoots();
  const awayMinutes = useSettings((s) => s.awayMinutes);
  useEffect(() => void ipc.setAway(visibleRoots, awayMinutes).catch(() => {}), [visibleRoots, awayMinutes]);
}

// the windows' own title (tauri.conf.json, workspace.rs): "(N) " goes before it while N things wait
// a dev build (`npm run tauri dev`) says so in the window title too (taskbar, Alt+Tab)
const TITLE = import.meta.env.DEV ? "Maestro (dev)" : "Maestro";

/**
 * 확인할 일 outside the window (docs/features/ui/attention.md): the title starts with "(N) " while N things wait
 * (set only when N changes; each window its own). `main`: when more things keep an agent waiting than before and the
 * window isn't focused, the taskbar asks for attention once (Informational: a flash, no focus stealing), and OS
 * notifications say which agent waits or is done (useOsNotify.ts).
 */
export function useWindowAttention(main: boolean) {
  useOsNotify(main);
  const { all, blocking } = useAttentionCount();
  const shown = useRef(-1); // set once on start too (a dev build's title differs from tauri.conf.json's)
  const before = useRef(blocking);
  useEffect(() => {
    if (all === shown.current) return;
    shown.current = all;
    void win.setTitle(all ? `(${all}) ${TITLE}` : TITLE).catch(() => {});
  }, [all]);
  useEffect(() => {
    const more = blocking > before.current;
    before.current = blocking;
    if (main && more && !document.hasFocus()) void win.requestUserAttention(UserAttentionType.Informational).catch(() => {});
  }, [blocking]);
}

/**
 * The top bar works as the window's title bar (docs/features/ui/window-frame.md): a left press anywhere on it that
 * isn't a control (button, field, link, menu) drags the window (Windows snap included, and dragging a maximized
 * window restores it), a double click maximizes or restores. Set on the whole `.topbar` header: the
 * `data-tauri-drag-region` attribute only took presses on the element that carries it, so only the blank middle
 * dragged and the padding, gaps and name around it didn't.
 */
export function dragWindow(e: React.MouseEvent) {
  if (e.button !== 0 || (e.target as Element).closest("button, a, input, textarea, select, [role=button], [role=tab], [role=menu], .no-drag")) return;
  e.preventDefault();
  if (e.detail === 2) void win.toggleMaximize().catch(() => {});
  else void win.startDragging().catch(() => {});
}

export function WindowControls() {
  // maximized: the middle button restores, and shows two stacked squares (as Windows' own does)
  const [max, setMax] = useState(false);
  useEffect(() => {
    let off: (() => void) | undefined, gone = false;
    const check = () => void win.isMaximized().then((m) => !gone && setMax(m)).catch(() => {});
    check();
    void win.onResized(check).then((u) => (gone ? u() : (off = u))).catch(() => {});
    return () => {
      gone = true;
      off?.();
    };
  }, []);
  return (
    <div className="win-controls">
      <button title="최소화" onClick={() => win.minimize()}>
        <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden><path d="M0 5h10" stroke="currentColor" /></svg>
      </button>
      <button title={max ? "이전 크기로" : "최대화"} onClick={() => win.toggleMaximize()}>
        {max ? (
          <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden fill="none" stroke="currentColor"><path d="M2.5 2.5V.5h7v7h-2" /><rect x=".5" y="2.5" width="7" height="7" /></svg>
        ) : (
          <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden><rect x=".5" y=".5" width="9" height="9" fill="none" stroke="currentColor" /></svg>
        )}
      </button>
      <button className="win-close" title="닫기" onClick={() => win.close()}>
        <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden><path d="M0 0l10 10M10 0L0 10" stroke="currentColor" /></svg>
      </button>
    </div>
  );
}

/** The logo and a name (the app's, or in a pop-out window its project's). Part of the drag region. */
/** A pop-out's top bar starts with its project's name, which says where it is (the main window shows no mark). */
export function Brand({ name }: { name: string }) {
  return (
    <span className="brand ellipsis" title={name}>
      {name}
    </span>
  );
}

/**
 * The top bar's place for the tab row (docs/features/ui/stage-tabs.md "창 위쪽 막대의 탭"): in 와이드 with the window
 * showing one group (no split), that group's tabs go up into the window's bar. `TabSlot` is the place; the group
 * draws its `StageTabs` there through a portal.
 */
const useTabSlot = create<{ el: HTMLElement | null }>(() => ({ el: null }));
export function TabSlot() {
  return <div className="tb-tabs" ref={(el) => useTabSlot.setState({ el })} />;
}

/** Back / forward through the places visited in this window (store `nav`), for the top bar. */
export function NavButtons() {
  const canBack = useStore((s) => navTarget(s, -1) >= 0);
  const canForward = useStore((s) => navTarget(s, 1) >= 0);
  const goNav = useStore((s) => s.goNav);
  return (
    <>
      <button className="icon tb-icon" title={tip("back")} aria-label={tip("back")} disabled={!canBack} onClick={() => goNav(-1)}>
        <ArrowLeft />
      </button>
      <button className="icon tb-icon" title={tip("forward")} aria-label={tip("forward")} disabled={!canForward} onClick={() => goNav(1)}>
        <ArrowRight />
      </button>
    </>
  );
}

/** The top bar's settings button: opens this window's settings dialog. */
export function SettingsButton() {
  return (
    <button className="icon tb-icon" title={tip("settings")} aria-label={tip("settings")} onClick={() => useStore.getState().openSettings()}>
      <Settings />
    </button>
  );
}

/**
 * The window's own layers, outside any group: the new agent dialog, the 에이전트 추가 popup and the agent settings
 * dialog, the settings dialog (after them, so a link from one of them, like "설정에서 설치", opens over it and closing
 * it goes back), 빠른 이동 (Ctrl+K; `panels`: the main window's side panels, for its toggles), menus, 프로젝트 추가's
 * forms, confirmations, the discard dialog (work to lose), error toasts.
 */
export function WindowLayers({ panels }: { panels?: PanelToggles }) {
  const settings = useStore((s) => s.settings);
  const closeSettings = useStore((s) => s.closeSettings);
  return (
    <>
      <NewAgentHost />
      <AddAgentHost />
      <AgentSettingsHost />
      {settings && <SettingsDialog target={settings} onClose={closeSettings} />}
      {/* a developer test (dev builds) takes the window under the top bar until it is ended */}
      <DevScreen />
      <QuickSwitch panels={panels} />
      <FileFinder />
      <MenuHost />
      <ProjectFormHost />
      <ConfirmHost />
      <DiscardHost />
      <ImportHost />
      <Toasts />
    </>
  );
}

/** The new agent dialog this window's store asks for (`openNewAgent`), for a project still in the list. */
function NewAgentHost() {
  const t = useStore((s) => s.newAgent);
  const repo = useStore((s) => (s.newAgent ? s.repos.find((r) => r.root === s.newAgent!.root) : undefined));
  const close = useStore((s) => s.closeNewAgent);
  if (!t || !repo) return null;
  return <NewAgentDialog key={`${t.root}|${t.mode}|${t.parentPath ?? ""}`} repo={repo} mode={t.mode} parentPath={t.parentPath} onClose={close} />;
}

/** The 에이전트 추가 popup this window's store asks for (`openAddAgent`), over the page where it was asked for. */
function AddAgentHost() {
  const t = useStore((s) => s.addAgent);
  const close = useStore((s) => s.closeAddAgent);
  if (!t) return null;
  return createPortal(<AddAgentPopup key={t.folder} target={t} onClose={close} />, document.body);
}

/** The agent settings dialog this window's store asks for (`openAgentSettings`). */
function AgentSettingsHost() {
  const t = useStore((s) => s.agentSettings);
  const close = useStore((s) => s.closeAgentSettings);
  if (!t) return null;
  return <AgentSettingsDialog key={`${t.path}|${t.focus ?? ""}`} target={t} onClose={close} />;
}

// ---------- a tab group on screen ----------

/** Which part of a group the pointer is over: within a quarter of an edge splits that way, else the centre. */
function zoneAt(e: React.DragEvent, el: HTMLElement): Side | "center" {
  const r = el.getBoundingClientRect();
  const x = (e.clientX - r.left) / r.width;
  const y = (e.clientY - r.top) / r.height;
  const edges: Array<[Side, number]> = [["left", x], ["right", 1 - x], ["top", y], ["bottom", 1 - y]];
  const [side, d] = edges.reduce((a, b) => (b[1] < a[1] ? b : a));
  return d < 0.25 ? side : "center";
}

/** A tab, a worktree's tabs or a whole group dropped on `target`, from this window or another (the workspace is shared). */
export function dropOn(raw: string, target: string, zone: Side | "center", index?: number) {
  const d = JSON.parse(raw) as TabDrag;
  const s = useStore.getState();
  dragging.now = null;
  if ("group" in d) s.moveGroup(d.group, target, zone);
  else if ("terms" in d) s.dropTerms(d.terms, d.root, d.from, target, zone, index);
  else if ("folder" in d) s.dropFolder(d.folder, d.root, d.from, target, zone, false, index);
  else if ("tab" in d) s.dropTab(d.tab, d.root, d.from, target, zone, false, index);
  else if (d.open === "agent") {
    // an empty group takes the project first, then the agent joins it
    if (zone === "center" && !s.groups[target]?.root) s.openProjectAt(d.root, target, "center");
    s.markUnread(d.path, false);
    // (from no group, and a copy: nothing leaves anywhere)
    s.dropTab({ kind: "wt", path: d.path }, d.root, "", target, zone, true, index);
  } else if (d.open === "project") s.openProjectAt(d.root, target, zone);
  else {
    useStore.setState({ systemView: d.view });
    s.openProjectAt(SYSTEM_ROOT, target, zone);
  }
}

/**
 * One tab group: its tab bar and what its open tab shows, for its own project. Its own React Flow provider, so
 * two canvases don't share a viewport. Pressing anywhere in it makes it the focused group. A tab (or a project
 * tab, with its whole group, or a sidebar row) dragged over it shows where it would land: an edge splits that way,
 * the centre joins this group.
 */
function GroupView({ group, focused, inWindow, alone = false }: { group: Group; focused: boolean; inWindow: boolean; alone?: boolean }) {
  // the window's only group, in 와이드: its tabs up in the window's bar
  const slot = useTabSlot((s) => s.el);
  const up = useSettings((s) => s.panelStyle === "full") && alone && slot;
  const root = group.root;
  const scope = useStore((s) => s.worktrees.find((w) => w.path === group.path && w.root === root)?.path);
  const loading = useStore((s) => !s.ready || (!!root && !s.scanned.includes(root)));
  // a worktree's tab (an area tab, the whole canvas being `WHOLE`) shows its worktree's one canvas; an agent's tab
  // shows that agent's chat
  const folder = scope?.split("|")[0];
  const [zone, setZone] = useState<Side | "center" | null>(null);
  const fileTabs = group.tabs.filter((t): t is Extract<StageTab, { kind: "file" }> => t.kind === "file");
  const termTabs = group.tabs.filter((t): t is TermTab => t.kind === "term");
  // a worktree's terminals dashboard on screen: that folder (its path as listed) and its terminals
  const dashKey = dashFolder(group.term);
  const worktrees = useStore((s) => s.worktrees);
  const dashPath = dashKey ? worktrees.find((w) => w.root === root && w.folder.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase() === dashKey)?.folder : undefined;
  // (every terminal of the worktree, wherever it shows: termList.ts)
  const allTerms = useTermList((s) => s.terms);
  const dashTabs = dashPath ? termsIn(allTerms, dashPath) : [];
  const { focusGroup, pinTab, openNewAgent } = useStore.getState();
  const systemView = useStore((s) => s.systemView);
  // a drag that ended anywhere (dropped elsewhere, Esc) takes the drop preview with it
  useEffect(() => {
    if (!zone) return;
    const off = () => setZone(null);
    window.addEventListener("dragend", off);
    window.addEventListener("drop", off);
    return () => {
      window.removeEventListener("dragend", off);
      window.removeEventListener("drop", off);
    };
  }, [!!zone]);

  return (
    <ReactFlowProvider>
      <section
        className="group"
        data-focused={focused || undefined}
        onMouseDownCapture={() => focusGroup(group.id)}
        // a tab coming in: from here on the drop layer below takes the drag (canvas, terminal and editor would eat it)
        onDragEnterCapture={(e) => e.dataTransfer.types.includes(TAB_MIME) && setZone((z) => z ?? "center")}
        onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && setZone(null)}
      >
        {up ? createPortal(<StageTabs group={group} focused={focused} inWindow={inWindow} />, up) : <StageTabs group={group} focused={focused} inWindow={inWindow} />}
        {/* a double click anywhere in what a preview tab shows keeps that tab (like double-clicking the tab) */}
        <div
          className="stage-body"
          onDoubleClick={() => {
            const t = activeTab(groupView(group));
            if (t) pinTab(t, group.id);
          }}
        >
          {root === SYSTEM_ROOT ? (
            <SystemDashboard view={systemView} />
          ) : loading || !root ? (
            <div className="empty">
              {/* no tab: the Maestro logo with a line under it */}
              {!root && !loading ? (
                <div className="logo-hello">
                  <LogoMotion height={88} className="logo" />
                  <p className="muted">왼쪽에서 프로젝트를 고르세요</p>
                </div>
              ) : (
                <LogoLoading text="프로젝트와 에이전트를 읽는 중…" />
              )}
            </div>
          ) : scope && !group.zone ? (
            <AgentFull key={scope} path={scope} />
          ) : scope && folder ? (
            <Canvas
              key={`${root}|${folder}|${group.zone ?? ""}`}
              root={root}
              scope={folder}
              area={group.zone && group.zone !== WHOLE ? group.zone : undefined}
              onNewAgent={(o) => openNewAgent(o?.parentPath ? { root, mode: "worker", parentPath: o.parentPath } : { root, mode: "agent" })}
              // an agent's chat opens as a tab of its own next to the worktree's
              onFull={(agent) => useStore.getState().select(agent ?? folder, true)}
            />
          ) : (
            <ProjectMap
              key={root}
              root={root}
              onNewAgent={() => openNewAgent({ root, mode: "agent" })}
              onNewMaestro={() => openNewAgent({ root, mode: "maestro" })}
            />
          )}
          {/* over the stage, so the canvas or agent underneath keeps running and keeps its state;
              every open file stays mounted (hidden when not on screen) so its unsaved edits survive tab switches */}
          {fileTabs.length > 0 && (
            <Suspense fallback={group.editor && <div className="code-view empty"><p className="muted"><Spinner /> 편집기 불러오는 중…</p></div>}>
              {fileTabs.map((t) => (
                <CodeView
                  key={fileKey(t.base, t.rel)}
                  groupId={group.id}
                  base={t.base}
                  rel={t.rel}
                  diff={t.diff}
                  against={t.against}
                  active={!!group.editor && group.editor.base === t.base && group.editor.rel === t.rel}
                />
              ))}
            </Suspense>
          )}
          {/* terminals too: each stays mounted, so its shell's screen survives tab switches */}
          {root && termTabs.map((t) => <TermView key={t.id} tab={t} active={group.term === t.id} />)}
          {root && dashPath && <TermDash folder={dashPath} tabs={dashTabs} />}
          {zone && (
            <div
              className="drop-layer"
              onDragOver={(e) => {
                e.preventDefault();
                e.dataTransfer.dropEffect = "move";
                setZone(zoneAt(e, e.currentTarget));
              }}
              onDrop={(e) => {
                e.preventDefault();
                const where = zoneAt(e, e.currentTarget);
                setZone(null);
                const raw = e.dataTransfer.getData(TAB_MIME);
                if (raw) dropOn(raw, group.id, where);
              }}
            >
              <div className="drop-preview" data-zone={zone} />
            </div>
          )}
        </div>
      </section>
    </ReactFlowProvider>
  );
}

/** The split layout, drawn as nested rows and columns of groups. */
function LayoutView({ node, focus, inWindow, alone = false }: { node: Layout; focus: string; inWindow: boolean; alone?: boolean }) {
  const group = useStore((s) => ("group" in node ? s.groups[node.group] : undefined));
  const box = useRef<HTMLDivElement>(null);
  // while the line between two children is dragged: their shares, live; saved to the workspace on release
  const [live, setLive] = useState<number[] | null>(null);
  if ("group" in node) return group ? <GroupView group={group} focused={node.group === focus} inWindow={inWindow} alone={alone} /> : null;
  const sizes = live ?? node.sizes ?? node.children.map(() => 1);
  const row = node.dir === "row";

  const drag = (i: number) => (e: React.PointerEvent) => {
    if (e.button !== 0 || !box.current) return;
    const el = e.currentTarget as HTMLElement;
    el.setPointerCapture(e.pointerId);
    const total = sizes.reduce((a, b) => a + b, 0);
    const span = row ? box.current.clientWidth : box.current.clientHeight;
    const start = row ? e.clientX : e.clientY;
    const pair = sizes[i] + sizes[i + 1];
    const min = total * 0.08; // a group never shrinks below ~8% of the split
    let next = sizes;
    el.onpointermove = (m) => {
      const d = (((row ? m.clientX : m.clientY) - start) / span) * total;
      const a = Math.min(pair - min, Math.max(min, sizes[i] + d));
      next = sizes.map((v, j) => (j === i ? a : j === i + 1 ? pair - a : v));
      setLive(next);
    };
    el.onpointerup = el.onpointercancel = () => {
      el.onpointermove = el.onpointerup = el.onpointercancel = null;
      useStore.getState().setSplitSizes(leaves(node).join("+"), next);
      setLive(null);
    };
  };

  return (
    <div ref={box} className="split" data-dir={node.dir} data-resizing={live ? "" : undefined}>
      {node.children.map((c, i) => (
        <Fragment key={"group" in c ? c.group : leaves(c).join("+")}>
          {i > 0 && <div className="split-gutter" role="separator" aria-orientation={row ? "vertical" : "horizontal"} title="끌어서 비율 조절 · 더블클릭하면 같게" onPointerDown={drag(i - 1)} onDoubleClick={() => useStore.getState().setSplitSizes(leaves(node).join("+"), node.children.map(() => 1))} />}
          <div className="split-cell" style={{ flex: `${sizes[i]} 1 0` }}>
            <LayoutView node={c} focus={focus} inWindow={inWindow} />
          </div>
        </Fragment>
      ))}
    </div>
  );
}

/** This window's tab groups. Back / forward are in the top bar (NavButtons). */
export function Workspace({ inWindow }: { inWindow: boolean }) {
  const layout = useStore((s) => s.layout);
  const focus = useStore((s) => s.focus);
  if (!layout || !focus) return null;
  return (
    <div className="groups">
      <LayoutView node={layout} focus={focus} inWindow={inWindow} alone={"group" in layout} />
    </div>
  );
}

// ---------- pop-out windows ----------

/**
 * A pop-out window. The backend keeps one loaded and hidden; popping a tab out gives it an entry in the shared
 * workspace and shows it, so it's on screen at once. Tab groups only (it splits too), no sidebars. Tabs drag
 * between it and the main window; "메인 창으로" sends all of them back as splits. Once nothing in the workspace
 * belongs to it any more (its last tab left, it was docked) it closes.
 */
export function WorkspaceWindow() {
  const focusedRepo = useStore((s) => s.repos.find((r) => r.root === s.activeRoot));
  const has = useStore((s) => !!s.layout);
  const had = useRef(false);
  useAgentEvents();
  useAwayReport();
  useShortcuts();
  useWindowAttention(false);

  useEffect(() => {
    const s = useStore.getState();
    // ready to be handed a group the moment its data is in
    void s.connect().then(() => s.loadRepos()).then(() => ipc.wsWindowReady()).catch(s.setError);
  }, []);
  useEffect(() => {
    if (has) had.current = true;
    else if (had.current) void win.close();
  }, [has]);

  if (!has) return null;
  return (
    <div className="app ws-window">
      {/* the main window's bar, less the panel toggles (no side panels here) and the update (the main window's) */}
      <header className="topbar" onMouseDown={dragWindow}>
        <Brand name={focusedRepo?.name ?? "Maestro"} />
        <NavButtons />
        {/* a build from `npm run tauri dev` says so, to tell it apart from the installed app open beside it; pressed,
            it lists the developer tests (DevTools.tsx) */}
        <DevBadge />
        <TabSlot />
        <AttentionButton />
        <SettingsButton />
        <button className="tb-text dock-btn" title="이 창의 탭을 모두 메인 창의 분할 화면으로 돌려보내요" onClick={() => useStore.getState().dockHere()}>
          메인 창으로
        </button>
        <WindowControls />
      </header>
      <div className="shell">
        <main className="stage">
          <Workspace inWindow />
        </main>
      </div>
      <WindowLayers />
    </div>
  );
}
