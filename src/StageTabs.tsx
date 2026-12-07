import { useEffect, useRef, useState } from "react";
import { AGENTS, AgentLogo, agentLabel, agentUsable } from "./agents";
import { agentItems, worktreeItems } from "./agentMenu";
import type { MenuId } from "./menuModel";
import { waitsAt } from "./attention";
import { FileIcon } from "./fileIcons";
import { glyphState, StatusGlyph } from "./status";
import { ask, askDiscardEdits } from "./ui/Confirm";
import { openMenu, pointOf, type MenuAt, type MenuItem } from "./ui/Menu";
import { BookOpen, ChevronLeft, ChevronRight, Columns2, Ellipsis, ExternalLink, FileText, Folder, Frame, GitBranch, GitCompare, Pencil, Plus, Settings2, SquareTerminal, X, Power, Toolbox } from "./icons";
import { activeTab, fileKey, groupView, isActiveTab, openTab, samePath, sameTab, SYSTEM_ROOT, tabShows, useAttention, useStore, useWaiting, type Group, type StageTab, type Worktree } from "./store";
import { dashFolder, folderOfTab, isCanvasTab, knownFolders, pickUrgent, spaceOf, termsOf } from "./tabModel";
import { TermsTab } from "./TermsTab";
import { TermName } from "./TermName";
import { useTermState } from "./termState";
import { agentsIn, primaryOf, visibleIn } from "./worktreeModel";
import { dragging, dropOn, TAB_MIME, type TabDrag } from "./Workspace";
import { useSettings } from "./settings";

/** Whether a screen point is outside this window (where a dropped tab opens a window of its own). */
const outsideWindow = (x: number, y: number) =>
  x < window.screenX || y < window.screenY || x > window.screenX + window.outerWidth || y > window.screenY + window.outerHeight;

/**
 * An agent tab's one leading icon (never two): its state while it asks for a look (승인 대기, 작업 중, 새 응답) or
 * has no agent at all, else the agent's logo, a little faded.
 */
function AgentTabIcon({ w }: { w: Worktree }) {
  const waiting = useWaiting(w.path);
  const noAgent = !w.adapterId;
  const s = glyphState({ status: w.status, waiting, unread: w.unread, noAgent });
  if (s === "idle" || s === "off")
    return (
      <span className="tab-icon tab-logo" title={agentLabel(w.adapterId)}>
        <AgentLogo id={w.adapterId} size={12} />
      </span>
    );
  return <StatusGlyph status={w.status} waiting={waiting} unread={w.unread} noAgent={noAgent} />;
}

/**
 * A tab row that scrolls sideways when its tabs don't fit: which way there is more (for the top row's arrows), and
 * the open tab kept in view as `deps` change (opening one at the far end, going back / forward). `present`: the row is
 * drawn (a worktree's inner row comes and goes).
 */
function useRowScroll(ref: React.RefObject<HTMLDivElement | null>, present: boolean, deps: unknown[]) {
  const [more, setMore] = useState({ left: false, right: false });
  const measure = () => {
    const el = ref.current;
    if (!el) return;
    const left = el.scrollLeft > 1;
    const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
    // (the same object while nothing changed: measuring must not draw the bar again)
    setMore((m) => (m.left === left && m.right === right ? m : { left, right }));
  };
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [present, !!ref.current]);
  useEffect(() => {
    ref.current?.querySelector<HTMLElement>(".stage-tab[data-on]")?.scrollIntoView({ block: "nearest", inline: "nearest" });
    measure();
  }, deps);
  const scrollBy = (dir: -1 | 1) => ref.current?.scrollBy({ left: dir * Math.max(160, (ref.current.clientWidth * 2) / 3), behavior: "smooth" });
  // the mouse wheel scrolls the row sideways, as in VS Code
  const onWheel = (e: React.WheelEvent) => {
    if (e.deltaY && ref.current) ref.current.scrollLeft += e.deltaY;
  };
  return { more, measure, scrollBy, onWheel };
}

// What a tab's menu leaves out of the worktree's and the agent's items (agentMenu.tsx): the tab is open already, it
// has its own 분할 and 새 창으로 열기, and the red items go last, after its own 닫기.
const TAB_SKIP: MenuId[] = ["open", "openPinned", "split", "window", "discard", "dropAgent"];
/** Menu sections with a separator between them; an empty one leaves none. */
const sections = (...parts: MenuItem[][]): MenuItem[] => parts.filter((p) => p.length).flatMap((p, i) => (i ? ["sep" as const, ...p] : p));

/**
 * One group's tab bar (docs/features/ui/stage-tabs.md), one row: the project's own tab first (its map), then the
 * group's tabs in their order. A worktree's tab shows that worktree's one canvas (it is an area tab of the folder with
 * the area `WHOLE`, tabModel.ts); an agent's tab shows that agent's chat, and opens right after its worktree's tabs; an
 * area's tab, a file and a terminal as before. At the end "+" adds to the worktree on screen: another agent, a
 * terminal.
 *
 * A tab is one leading icon, its name and a close button. A single click opens the preview tab (reused by the next
 * one); editing, sending or a double click keeps it. A tab drags like in VS Code: onto another group's tab bar or
 * centre to join it, onto a group's edge to split that way, outside the window to open a window of its own; the
 * project tab drags the whole group. On the right: split right, and the group's menu.
 */
export function StageTabs({ group, focused, inWindow }: { group: Group; focused: boolean; inWindow: boolean }) {
  const root = group.root;
  const repo = useStore((s) => s.repos.find((r) => r.root === root));
  const worktrees = useStore((s) => s.worktrees);
  const dirtyFiles = useStore((s) => s.dirtyFiles);
  const systemView = useStore((s) => s.systemView);
  // what waits for the user: a worktree's tab shows the most urgent of its agents
  const attention = useAttention();
  // where a tab dragged over the row would go: before the tab at that flat index of the group (its length = at the
  // end); null = not over it
  const [dropAt, setDropAt] = useState<number | null>(null);
  // where the pointer last was while dragging a tab (dragend itself may report 0, 0 once outside the window)
  const lastPos = useRef({ x: 0, y: 0 });
  const list = useRef<HTMLDivElement>(null);
  const { closeTab, pinTab, dropTab, splitEmpty, popOutTab, popOutGroup } = useStore.getState();
  const view = groupView(group);
  // (a terminal comes back from activeTab with its id only: the group's own tab has its folder and name)
  const shownTab = activeTab(view);
  const onScreen = shownTab?.kind === "term" ? (group.tabs.find((t) => sameTab(t, shownTab)) ?? null) : shownTab;
  // the system project's tab is named after the board it shows (문서 / 런북)
  const home = root === SYSTEM_ROOT ? { name: systemView === "playbooks" ? "런북" : "문서", root: "Maestro 문서와 런북 (~/.maestro)" } : repo;
  // the worktrees of this project (none for the system project)
  const known = knownFolders(worktrees, root);
  const mine = worktrees.filter((w) => w.root === root);
  // the tabs the row draws (an agent's whose worktree is gone, or whose helper closed and isn't on screen, are not)
  const visible = tabShows({ worktrees }, (t) => isActiveTab(t, view));
  // the space the group is in: a worktree's (its canvas is the main tab, then its chats, files and terminals) or the
  // project's (the map is the main tab, then the worktrees' canvases, and any tab no worktree owns)
  const space = spaceOf(group, known);
  const inSpace = (t: StageTab) => {
    const f = folderOfTab(t, known);
    return space === null ? isCanvasTab(t) || f === null : f === space && !isCanvasTab(t);
  };
  const shown = group.tabs.map((t, index) => ({ t, index })).filter(({ t }) => visible(t) && inSpace(t));
  // the worktree whose space this is: its first agent (its name is the worktree's)
  const spaceAgent = space === null ? undefined : (mine.find((w) => w.folder.toLowerCase().replace(/\\/g, "/") === space && samePath(w.path, w.folder)) ?? mine.find((w) => w.folder.toLowerCase().replace(/\\/g, "/") === space));
  const spaceAgents = spaceAgent ? mine.filter((w) => !w.closed && samePath(w.folder, spaceAgent.folder)) : [];
  const spaceUrgent = spaceAgent ? pickUrgent(spaceAgents, (p) => waitsAt(attention, p)) : null;
  const canvasOn = !!onScreen && isCanvasTab(onScreen);
  // the worktree on screen: the one "+" adds to
  const active = onScreen ? folderOfTab(onScreen, known) : null;
  // a worktree's space draws its terminals as one tab, where the first of them is (terminal-tab.md "터미널 모음")
  const spaceTerms = space !== null ? termsOf(group.tabs, space, known) : [];
  const termOn = onScreen?.kind === "term" && spaceTerms.some((t) => t.id === onScreen.id) ? spaceTerms.find((t) => t.id === onScreen.id)! : null;
  const dashOn = space !== null && dashFolder(group.term) === space;

  // more tabs than fit (after they've shrunk to their minimum): arrows scroll the row, and say which way there's more
  const { more, measure, scrollBy, onWheel } = useRowScroll(list, true, [group.tabs.length, group.path, group.zone, group.editor?.base, group.editor?.rel]);

  const indexAt = (x: number) => {
    const tabs = [...(list.current?.querySelectorAll<HTMLElement>(".stage-tab[data-index]") ?? [])];
    const over = tabs.find((t) => {
      const r = t.getBoundingClientRect();
      return x < r.left + r.width / 2;
    });
    return over ? Number(over.dataset.index) : group.tabs.length;
  };

  const isDirty = (t: StageTab) => t.kind === "file" && dirtyFiles.includes(fileKey(t.base, t.rel));
  const close = async (t: StageTab) => {
    if (t.kind === "file" && isDirty(t) && !(await askDiscardEdits(t.rel))) return;
    closeTab(t, group.id);
  };
  // every tab but `keep` (null: every tab, the project stays): asks first only about unsaved edits
  const closeOthers = async (keep: StageTab | null) => {
    const going = group.tabs.filter((t) => !(keep && sameTab(t, keep)));
    const unsaved = going.flatMap((t) => (t.kind === "file" && isDirty(t) ? [t.rel] : []));
    if (
      unsaved.length &&
      !(await ask({ title: "다른 탭을 닫을까요?", body: `저장하지 않은 파일 ${unsaved.length}개의 편집은 사라져요`, list: unsaved, confirm: "닫기", danger: true }))
    )
      return;
    useStore.getState().closeOthers(group.id, keep);
  };
  // the project's own tab takes the group's tabs with it. Its tabs are remembered (they come back when the project
  // is opened again), so it only asks about unsaved edits.
  const closeHome = async () => {
    if (!home) return;
    const unsaved = group.tabs.flatMap((t) => (t.kind === "file" && isDirty(t) ? [t.rel] : []));
    if (
      unsaved.length &&
      !(await ask({
        title: `'${home.name}' 탭을 닫을까요?`,
        body: `탭 ${group.tabs.length}개는 기억해 두었다가 다시 열면 되살려요.\n저장하지 않은 파일 ${unsaved.length}개의 편집은 사라져요.`,
        list: unsaved,
        confirm: "닫기",
        danger: true,
      }))
    )
      return;
    useStore.getState().closeProject(group.id);
  };
  const split = (t: StageTab | null, side: "right" | "bottom") => (t && root ? dropTab(t, root, group.id, group.id, side, true) : splitEmpty(group.id, side));
  const others = (keep: StageTab | null) => shown.some(({ t }) => !keep || !sameTab(t, keep));

  // the group's menu (⋯ on the right, and a right click on the project tab)
  const groupMenu = (at: MenuAt, owner?: Element) => {
    const items: MenuItem[] = [
      { label: "오른쪽으로 분할", icon: <Columns2 size={14} />, onSelect: () => split(onScreen, "right") },
      { label: "아래로 분할", onSelect: () => split(onScreen, "bottom") },
      ...(!inWindow ? [{ label: "이 묶음을 새 창으로", icon: <ExternalLink size={14} />, disabled: !group.tabs.length, onSelect: () => void popOutGroup(group.id) }] : []),
      "sep",
      { label: "다른 탭 모두 닫기", disabled: !others(onScreen), onSelect: () => void closeOthers(onScreen) },
    ];
    openMenu(at, items, { owner });
  };
  // A tab's menu: its own items (분할, 새 창, 고정), then what it stands for (a worktree's tab: the worktree's menu; an
  // agent's tab: the agent's; a file, a terminal, an area's tab: nothing more), then 닫기, and the red items last.
  const tabMenu = (at: { x: number; y: number }, t: StageTab, owner: Element) => {
    const all = useStore.getState().worktrees;
    const w = t.kind === "wt" && (!t.zone || isCanvasTab(t)) ? all.find((x) => samePath(x.path, t.path)) : undefined;
    let about: MenuItem[] = [];
    let red: MenuItem[] = [];
    if (w && isCanvasTab(t)) {
      about = worktreeItems(w, at, { skip: TAB_SKIP });
      red = worktreeItems(w, at, { only: ["discard"] });
    } else if (w) {
      about = agentItems(w, at, { skip: TAB_SKIP });
      red = agentItems(w, at, { only: ["discard", "dropAgent"] });
    } else if (t.kind === "term") {
      about = [
        { label: "이름 바꾸기", icon: <Pencil size={14} />, onSelect: () => useTermState.getState().setRenaming(t.id) },
        // the same terminal in the 유틸 panel (a pop-out window has none)
        ...(!inWindow ? [{ label: "유틸에서 보기", icon: <Toolbox size={14} />, onSelect: () => useStore.getState().showTermSide(t) }] : []),
      ];
      // closing the tab only takes this view away: ending the shell is its own item
      red = [{ label: "터미널 종료", icon: <Power size={14} />, danger: true, onSelect: () => useStore.getState().endTerm(t.id) }];
    }
    const items = sections(
      [
        { label: "오른쪽으로 분할", icon: <Columns2 size={14} />, onSelect: () => split(t, "right") },
        { label: "아래로 분할", onSelect: () => split(t, "bottom") },
        { label: "새 창으로 열기", icon: <ExternalLink size={14} />, onSelect: () => void popOutTab(t, group.id).catch(useStore.getState().setError) },
        ...(t.preview ? [{ label: "탭 고정", onSelect: () => pinTab(t, group.id) }] : []),
        // an area's tab (of a worktree's canvas): its first agent's name, description, permission and model
        ...(t.kind === "wt" && t.zone && !isCanvasTab(t) && all.some((x) => x.adapterId && samePath(x.path, t.path))
          ? [{ label: "에이전트 설정…", icon: <Settings2 size={14} />, onSelect: () => useStore.getState().openAgentSettings({ path: t.path }) }]
          : []),
      ],
      about,
      [
        { label: "닫기", icon: <X size={14} />, onSelect: () => void close(t) },
        {
          label: "다른 탭 닫기",
          disabled: !others(t),
          onSelect: () => void closeOthers(t),
        },
      ],
      red,
    );
    openMenu(at, items, { owner, minWidth: about.length ? 220 : undefined });
  };
  // "+": one more agent in the worktree on screen (each kind that is installed; picking one opens the
  // 에이전트 추가 popup with that kind picked, under the "+"), a terminal there
  const addMenu = (owner: Element, folder: string) => {
    const s = useStore.getState();
    const first = mine.find((w) => samePath(w.path, w.folder) && w.folder.toLowerCase().replace(/\\/g, "/") === folder) ?? mine.find((w) => w.folder.toLowerCase().replace(/\\/g, "/") === folder);
    const path = first?.folder;
    if (!root || !path) return;
    const kinds = AGENTS.filter((a) => agentUsable(a.id, s.cli, useSettings.getState().disabledAgents));
    // a folder whose first agent isn't connected yet can't take a second one: connecting it comes first
    const agents: MenuItem[] =
      first && !first.adapterId
        ? [{ label: "에이전트 연결…", onSelect: () => s.select(first.path, true) }]
        : kinds.map((a) => ({
            label: agentLabel(a.id),
            icon: <AgentLogo id={a.id} size={14} />,
            onSelect: () => {
              const r = owner.getBoundingClientRect();
              s.openAddAgent({ root, folder: path, at: { x: r.left, y: r.bottom + 4 }, adapterId: a.id });
            },
          }));
    openMenu(owner, [...agents, ...(agents.length ? (["sep"] as const) : []), { label: "터미널", icon: <SquareTerminal size={14} />, onSelect: () => s.openTerminal(path) }], { owner });
  };

  // dragging a tab (or the project tab with its group): where it is, and a window of its own if let go outside.
  // `folder`: the worktree of a dragged tab (Workspace.tsx `dragging`).
  const dragProps = (data: TabDrag, outside: (at: { x: number; y: number }) => void, folder: string | null = null) => ({
    draggable: true,
    onDragStart: (e: React.DragEvent) => {
      e.dataTransfer.setData(TAB_MIME, JSON.stringify(data));
      e.dataTransfer.effectAllowed = "move";
      dragging.now = { from: group.id, folder };
    },
    onDrag: (e: React.DragEvent) => void ((e.screenX || e.screenY) && (lastPos.current = { x: e.screenX, y: e.screenY })),
    // dropped where nothing took it, outside this window: a window of its own, right there
    onDragEnd: (e: React.DragEvent) => {
      dragging.now = null;
      if (e.dataTransfer.dropEffect !== "none") return;
      const at = e.screenX || e.screenY ? { x: e.screenX, y: e.screenY } : lastPos.current;
      if (outsideWindow(at.x, at.y)) outside(at);
    },
  });

  // One tab. A worktree's (its canvas): the worktree's name, one icon (the agent of it that asks for a look, else a
  // branch), the worktree's menu. An agent's (its chat): its state or logo, its name, the agent's menu.
  const renderTab = (t: StageTab, index: number, insert: "before" | "after" | undefined) => {
    const on = isActiveTab(t, view);
    const wt = t.kind === "wt" ? worktrees.find((w) => w.path.toLowerCase() === t.path.toLowerCase()) : undefined;
    if (t.kind === "wt" && !wt) return null; // its worktree is gone (or not read yet)
    const canvas = isCanvasTab(t);
    const area = t.kind === "wt" && !!t.zone && !canvas;
    const agents = canvas ? mine.filter((w) => !w.closed && w.folder.toLowerCase() === wt!.folder.toLowerCase()) : [];
    const urgent = canvas ? pickUrgent(agents, (p) => waitsAt(attention, p)) : null;
    const name = t.kind === "wt" ? (area ? t.zoneName || "영역" : wt!.name) : t.kind === "term" ? t.name : t.rel.split("/").pop()!;
    const dirty = isDirty(t);
    const what =
      t.kind === "wt"
        ? area
          ? `${wt!.name} › ${name}`
          : canvas
            ? `${wt!.name}\n브랜치 ${wt!.branch}`
            : `${wt!.name}\n${agentLabel(wt!.adapterId)}`
        : t.kind === "term"
          ? `터미널\n${t.cwd}`
          : `${t.rel}${t.diff ? "\n변경 비교" : ""}`;
    return (
      <div
        key={t.kind === "wt" ? `${t.path}#${t.zone ?? ""}` : t.kind === "term" ? `term:${t.id}` : fileKey(t.base, t.rel)}
        className="stage-tab"
        role="tab"
        aria-selected={on}
        data-on={on || undefined}
        data-preview={t.preview || undefined}
        data-kind={canvas ? "worktree" : t.kind === "wt" && !area ? "agent" : undefined}
        data-unread={(!on && (canvas ? agents.some((a) => a.unread) : !!wt?.unread)) || undefined}
        data-index={index}
        data-insert={insert}
        title={`${what}${t.preview ? "\n미리보기 탭 · 더블클릭하면 고정" : ""}`}
        {...(root ? dragProps({ tab: t, root, from: group.id }, (at) => void popOutTab(t, group.id, at), folderOfTab(t, known)) : {})}
        onClick={() => {
          openTab(t);
          // a worktree's canvas opened from the project's space stays in the project's space
          if (canvas) useStore.getState().setSpace(group.id, null);
        }}
        onDoubleClick={() => pinTab(t, group.id)}
        // middle click closes, as in browsers and editors
        onAuxClick={(e) => e.button === 1 && close(t)}
        onContextMenu={(e) => {
          e.preventDefault();
          tabMenu(pointOf(e), t, e.currentTarget);
        }}
      >
        {area ? (
          <span className="tab-icon" aria-hidden>
            <Frame size={14} />
          </span>
        ) : canvas ? (
          urgent ? (
            <AgentTabIcon w={urgent} />
          ) : (
            <span className="tab-icon" aria-hidden>
              <GitBranch size={14} />
            </span>
          )
        ) : wt ? (
          <AgentTabIcon w={wt} />
        ) : t.kind === "term" ? (
          <span className="tab-icon" aria-hidden>
            <SquareTerminal size={14} />
          </span>
        ) : (
          <span className="tab-icon" aria-hidden>
            <FileIcon path={t.kind === "file" ? t.rel : name} />
          </span>
        )}
        {t.kind === "term" ? <TermName tab={t} className="tab-label ellipsis" /> : <span className="tab-label ellipsis">{name}</span>}
        {t.kind === "file" && t.diff && (
          <span className="tab-diff" title="변경 비교" aria-label="변경 비교">
            <GitCompare size={12} />
          </span>
        )}
        <button
          className="stage-tab-x"
          data-dirty={dirty || undefined}
          title={dirty ? "저장하지 않음 · 닫기" : "닫기"}
          aria-label={`${name} 닫기`}
          onClick={(e) => {
            e.stopPropagation();
            close(t);
          }}
        >
          <X size={12} />
        </button>
      </div>
    );
  };

  return (
    <div className="stage-tabs" data-focused={focused || undefined} data-lone={!shown.length || undefined}>
      {(more.left || more.right) && (
        <button className="tab-scroll" title="왼쪽 탭" aria-label="왼쪽 탭으로" disabled={!more.left} onClick={() => scrollBy(-1)}>
          <ChevronLeft size={14} />
        </button>
      )}
      <div
        ref={list}
        className="stage-tab-list"
        role="tablist"
        onScroll={measure}
        onWheel={onWheel}
        // a tab dropped on the bar joins this group
        onDragOver={(e) => {
          if (!e.dataTransfer.types.includes(TAB_MIME)) return;
          e.preventDefault();
          e.stopPropagation();
          setDropAt(indexAt(e.clientX));
        }}
        onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && setDropAt(null)}
        onDrop={(e) => {
          const at = indexAt(e.clientX);
          setDropAt(null);
          const raw = e.dataTransfer.getData(TAB_MIME);
          if (!raw) return;
          e.preventDefault();
          e.stopPropagation();
          // a tab lands at that spot in the row (from this bar: just moves along it)
          dropOn(raw, group.id, "center", at);
        }}
      >
        {spaceAgent && space && root ? (
          // a worktree's space: its canvas is the main tab (× closes the worktree's tabs and goes back to the project's)
          <div
            className="stage-tab home"
            role="tab"
            aria-selected={canvasOn}
            data-on={canvasOn || undefined}
            data-kind="worktree"
            title={`${spaceAgent.name}\n브랜치 ${spaceAgent.branch}`}
            onClick={() => useStore.getState().openFolder(space)}
            onContextMenu={(e) => {
              e.preventDefault();
              const at = pointOf(e);
              openMenu(at, sections(worktreeItems(spaceAgent, at, { skip: TAB_SKIP }), worktreeItems(spaceAgent, at, { only: ["discard"] })), { owner: e.currentTarget, minWidth: 220 });
            }}
          >
            {spaceUrgent ? (
              <AgentTabIcon w={spaceUrgent} />
            ) : (
              <span className="tab-icon" aria-hidden>
                <GitBranch size={14} />
              </span>
            )}
            <span className="tab-label ellipsis">{spaceAgent.name}</span>
            <button
              className="stage-tab-x"
              title="닫기"
              aria-label={`${spaceAgent.name} 닫기`}
              onClick={(e) => {
                e.stopPropagation();
                const st = useStore.getState();
                st.closeFolder(group.id, space);
                st.setSpace(group.id, null);
              }}
            >
              <X size={12} />
            </button>
          </div>
        ) : home && root && (
          <div
            className="stage-tab home"
            role="tab"
            aria-selected={!onScreen}
            data-on={!onScreen || undefined}
            title={`${home.root}\n끌면 이 묶음의 탭이 모두 함께 옮겨져요`}
            onClick={() => openTab(null)}
            onAuxClick={(e) => e.button === 1 && closeHome()}
            onContextMenu={(e) => {
              e.preventDefault();
              groupMenu(pointOf(e), e.currentTarget);
            }}
            {...dragProps({ group: group.id }, (at) => void popOutGroup(group.id, at))}
          >
            <span className="tab-icon" aria-hidden>
              {root !== SYSTEM_ROOT ? <Folder size={14} /> : systemView === "playbooks" ? <BookOpen size={14} /> : <FileText size={14} />}
            </span>
            <span className="tab-label ellipsis">{home.name}</span>
            <button
              className="stage-tab-x"
              title="프로젝트 닫기 · 탭들은 기억해 뒀다가 다시 열면 되살려요"
              aria-label={`${home.name} 닫기`}
              onClick={(e) => {
                e.stopPropagation();
                closeHome();
              }}
            >
              <X size={12} />
            </button>
          </div>
        )}
        {shown.map(({ t, index }, n) => {
          const insert = dropAt === index ? "before" : dropAt === group.tabs.length && n === shown.length - 1 ? "after" : undefined;
          if (t.kind !== "term" || !spaceAgent || !spaceTerms.some((x) => x.id === t.id)) return renderTab(t, index, insert);
          if (t.id !== spaceTerms[0].id) return null;
          return (
            <TermsTab
              key="terms"
              groupId={group.id}
              folder={spaceAgent.folder}
              terms={spaceTerms}
              on={dashOn || !!termOn}
              shown={termOn}
              index={index}
              insert={insert}
              // dragged: all of them, along the bar, onto a split or out into a window of their own
              drag={root && space !== null ? dragProps({ terms: space, root, from: group.id }, (at) => void useStore.getState().popOutTerms(space, group.id, at), space) : undefined}
            />
          );
        })}
        {space !== null && active && (
          <button className="icon inner-add" title="추가" aria-label="추가" aria-haspopup="menu" onClick={(e) => addMenu(e.currentTarget, active)}>
            <Plus size={14} />
          </button>
        )}
      </div>
      {(more.left || more.right) && (
        <button className="tab-scroll" title="오른쪽 탭" aria-label="오른쪽 탭으로" disabled={!more.right} onClick={() => scrollBy(1)}>
          <ChevronRight size={14} />
        </button>
      )}
      <div className="tab-actions">
        <button className="icon" title="오른쪽으로 분할" aria-label="오른쪽으로 분할" onClick={() => split(onScreen, "right")}>
          <Columns2 size={14} />
        </button>
        <button className="icon" title="탭 묶음 메뉴" aria-label="탭 묶음 메뉴" onClick={(e) => groupMenu(e.currentTarget)}>
          <Ellipsis size={14} />
        </button>
      </div>
    </div>
  );
}
