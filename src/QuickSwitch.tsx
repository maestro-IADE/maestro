import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { AgentLogo, agentLabel } from "./agents";
import { AgentGlyph } from "./status";
import { addProject, cloneProject, newProject } from "./Sidebar";
import { flatAgentOrder } from "./sidebarModel";
import { folderKey } from "./worktreeModel";
import { moveHot, pushRecent, QUICK_TABS, quickSections, rotateTab, type QuickItem, type QuickTab } from "./quickModel";
import { keys, keysOf, matchShortcut } from "./shortcuts";
import { isImeComposing } from "./ime";
import { panelBase, selectAttention, useAttentionCount, useStore, type Worktree } from "./store";
import { Marked, useFileList } from "./FileFinder";
import { rankPaths } from "./fileFindModel";
import { FileIcon } from "./fileIcons";
import { ProjectIcon } from "./ProjectIcon";
import { splitPath } from "./rightPanelModel";
import { nextItem } from "./attention";
import { useSettings } from "./settings";
import { Bell, BookOpen, ChevronDown, ChevronRight, FileText, FolderOpen, FolderPlus, Link, ListTodo, MessageCircleQuestion, MessageSquare, PanelLeft, PanelRight, Plus, Search, Settings, SquareTerminal } from "./icons";

// 빠른 이동 (Ctrl+K, docs/features/ui/quick-switch.md): a palette over the agents, the projects and the app's actions,
// built from the store, in three tabs (전체 / 에이전트 / 동작), with a 파일 list under it (Ctrl+P opens it there). Which
// rows match what was typed, and the sections, are quickModel.ts (pure, tested by scripts/quick-check.ts).

/** The side panels of the main window (a pop-out window has none). */
export type PanelToggles = { left: boolean; right: boolean; setLeft: (on: boolean) => void; setRight: (on: boolean) => void };

type Entry = QuickItem & {
  /** what the row draws before the label (actions and projects; an agent draws its glyph) */
  icon?: ReactNode;
  /** muted text after the label (an agent's project, a count) */
  meta?: string;
  /** a keycap on the right (actions with a shortcut) */
  keys?: string;
  w?: Worktree;
  /** what the row shows instead of `label` and `meta` inside its folder (the folder already says the rest) */
  short?: string;
  shortMeta?: string;
  run: () => void;
};

const NOTHING = () => {};

// the rows drawn at most: more than this many matches means the query is too short to pick from anyway
const LIMIT = 100;

// the agents this window showed, latest first (entry ids): 전체 leads with them before anything is typed
let recent: string[] = [];

/** Keeps `recent` as the window's agent on screen changes. */
function useRecentAgents() {
  useEffect(() => {
    const note = (path: string | null) => void (path && (recent = pushRecent(recent, `agent:${path}`)));
    note(useStore.getState().selectedPath);
    return useStore.subscribe((s, prev) => void (s.selectedPath !== prev.selectedPath && note(s.selectedPath)));
  }, []);
}

/** The palette of this window, while the store says it's open (Ctrl+K, or Ctrl+P on its 파일 list). Mounted once per
 * window, in WindowLayers. */
export function QuickSwitch({ panels }: { panels?: PanelToggles }) {
  const tab = useStore((s) => s.palette);
  useRecentAgents();
  if (!tab) return null;
  return createPortal(<QuickPanel panels={panels} tab={tab} onClose={() => useStore.getState().setQuickOpen(false)} />, document.body);
}

/** Every row the palette can show, before any query: agents in sidebar order, then projects, then actions. */
function useEntries(panels?: PanelToggles): Entry[] {
  const repos = useStore((s) => s.repos);
  const worktrees = useStore((s) => s.worktrees);
  const activeRoot = useStore((s) => s.activeRoot);
  const waiting = useAttentionCount().all;
  const agentView = useSettings((s) => s.agentView);
  const left = panels?.left;
  const right = panels?.right;

  return useMemo(() => {
    const s = () => useStore.getState();
    const repoName = (root: string) => repos.find((r) => r.root === root)?.name ?? "";
    const byPath = new Map(worktrees.map((w) => [w.path, w]));
    // each folder's first agent: an agent beside it (a `--here` helper, one the user added) is found by, and says,
    // that worktree's name too
    const firstOf = new Map(worktrees.filter((w) => !w.here).map((w) => [folderKey(w.path), w]));
    // every agent, folded projects included (the palette is how to reach them without unfolding): a worktree's agents
    // together, its first agent first
    const agents: Entry[] = flatAgentOrder(repos, worktrees, []).flatMap((path) => {
      const w = byPath.get(path);
      if (!w) return [];
      const project = repoName(w.root);
      const home = w.here ? firstOf.get(folderKey(w.path)) : undefined;
      return [{
        id: `agent:${w.path}`,
        kind: "agent" as const,
        label: w.name,
        keywords: [project, w.branch, agentLabel(w.adapterId), ...(home ? [home.name] : []), ...(w.isMaestro ? ["프로젝트 폴더", "lead"] : [])],
        meta: home ? `${home.name} · ${project}` : project,
        // in its project's folder: only the worktree it sits beside, if any
        parent: `project:${w.root}`,
        shortMeta: home?.name,
        w,
        // as a sidebar row's click: a preview tab, its own first screen
        run: () => s().select(w.path),
      }];
    });
    const count = new Map<string, number>();
    for (const w of worktrees) count.set(w.root, (count.get(w.root) ?? 0) + 1);
    const projects: Entry[] = repos.map((r) => ({
      id: `project:${r.root}`,
      kind: "project",
      label: r.name,
      // a folder of its agents (with none: the project map, as when found by typing)
      meta: count.get(r.root) ? `${count.get(r.root)}` : undefined,
      keywords: [r.defaultBranch, "프로젝트 지도"],
      // the project's tile, as the sidebar draws it
      icon: <ProjectIcon root={r.root} name={r.name} size={16} />,
      run: () => s().setActive(r.root),
    }));
    // the project on screen first, for 새 에이전트 and 프로젝트 폴더 에이전트 만들기
    const byActive = [...repos].sort((a, b) => Number(b.root === activeRoot) - Number(a.root === activeRoot));
    const newAgent = (root: string, mode: "agent" | "maestro") => {
      s().setActive(root);
      s().openNewAgent({ root, mode });
    };
    const other = agentView === "chat" ? "cli" : "chat";
    const actions: Entry[] = [
      { id: "settings", kind: "action", label: "설정", keywords: ["settings"], keys: keysOf("settings"), icon: <Settings size={14} />, run: () => s().openSettings() },
      { id: "attention", kind: "action", label: "확인할 일", keywords: ["승인 대기", "병합 요청"], meta: waiting ? `${waiting}개` : undefined, icon: <Bell size={14} />, run: () => s().setAttentionOpen(true) },
      ...(waiting
        ? [{
            id: "nextAttention",
            kind: "action" as const,
            label: "다음 확인할 일",
            keywords: ["승인 대기", "병합 요청"],
            keys: keysOf("nextAttention"),
            icon: <MessageCircleQuestion size={14} />,
            run: () => {
              const st = s();
              const it = nextItem(selectAttention(st), st.selectedPath);
              if (it) st.select(it.path, true);
            },
          }]
        : []),
      // one per project, in a folder each (shown open or closed while nothing is typed; flat once something is)
      { id: "fold:new", kind: "action", label: "새 에이전트", folderOnly: true, icon: <Plus size={14} />, run: NOTHING },
      ...byActive.map((r) => ({ id: `new:${r.root}`, kind: "action" as const, label: `새 에이전트 · ${r.name}`, short: r.name, parent: "fold:new", keywords: ["new agent"], icon: <ProjectIcon root={r.root} name={r.name} size={16} />, run: () => newAgent(r.root, "agent") })),
      { id: "fold:maestro", kind: "action", label: "프로젝트 폴더 에이전트 만들기", folderOnly: true, icon: <Plus size={14} />, run: NOTHING },
      ...byActive
        .filter((r) => !worktrees.some((w) => w.root === r.root && w.isMaestro))
        .map((r) => ({ id: `maestro:${r.root}`, kind: "action" as const, label: `프로젝트 폴더 에이전트 만들기 · ${r.name}`, short: r.name, parent: "fold:maestro", keywords: ["new lead", "maestro", "프로젝트 폴더"], icon: <ProjectIcon root={r.root} name={r.name} size={16} />, run: () => newAgent(r.root, "maestro") })),
      // 프로젝트 추가's three ways (the sidebar head's menu), in its folder, each found by that name too
      { id: "fold:add", kind: "action", label: "프로젝트 추가", folderOnly: true, keywords: ["add project"], icon: <FolderPlus size={14} />, run: NOTHING },
      { id: "addProject", kind: "action", label: "폴더 열기", parent: "fold:add", keywords: ["프로젝트 추가", "폴더", "add project", "open folder"], icon: <FolderOpen size={14} />, run: () => void addProject() },
      { id: "cloneProject", kind: "action", label: "저장소 클론", parent: "fold:add", keywords: ["프로젝트 추가", "add project", "git clone", "복제"], icon: <Link size={14} />, run: () => void cloneProject() },
      { id: "newProject", kind: "action", label: "새 프로젝트", parent: "fold:add", keywords: ["프로젝트 추가", "add project", "new project"], icon: <FolderPlus size={14} />, run: () => void newProject() },
      {
        id: "agentView",
        kind: "action",
        // the app's 에이전트 보기 (settings → 일반), not this agent's: every view opened from now on
        label: other === "cli" ? "에이전트 보기를 터미널로" : "에이전트 보기를 채팅으로",
        keywords: ["에이전트 보기 바꾸기", "채팅", "터미널", "chat", "cli"],
        icon: other === "cli" ? <SquareTerminal size={14} /> : <MessageSquare size={14} />,
        run: () => useSettings.getState().set({ agentView: other }),
      },
      ...(panels
        ? [
            { id: "left", kind: "action" as const, label: left ? "왼쪽 패널 숨기기" : "왼쪽 패널 보이기", keywords: ["사이드바"], icon: <PanelLeft size={14} />, run: () => panels.setLeft(!left) },
            { id: "right", kind: "action" as const, label: right ? "오른쪽 패널 숨기기" : "오른쪽 패널 보이기", keywords: ["파일", "변경"], icon: <PanelRight size={14} />, run: () => panels.setRight(!right) },
          ]
        : []),
      { id: "docs", kind: "action", label: "문서", keywords: ["docs"], icon: <FileText size={14} />, run: () => s().openSystem("docs") },
      { id: "tasks", kind: "action", label: "작업", keywords: ["tasks", "issues", "github", "이슈"], icon: <ListTodo size={14} />, run: () => s().openSystem("tasks") },
      { id: "playbooks", kind: "action", label: "런북", keywords: ["runbook", "playbook"], icon: <BookOpen size={14} />, run: () => s().openSystem("playbooks") },
    ];
    return [...agents, ...projects, ...actions];
  }, [repos, worktrees, activeRoot, waiting, agentView, !!panels, left, right]);
}

const TAB_LABEL: Record<QuickTab, string> = { all: "전체", agents: "에이전트", actions: "동작", files: "파일" };
const PLACEHOLDER: Record<QuickTab, string> = { all: "에이전트, 프로젝트, 동작 찾기", agents: "에이전트, 프로젝트 찾기", actions: "동작 찾기", files: "파일 찾기" };

/** A drawn row: an entry (in a folder at `depth` 1; `open` set on a folder row) or a file. */
type Row = { key: string; entry?: Entry; depth?: 0 | 1; open?: boolean; file?: { path: string; hits: number[] } };

function QuickPanel({ panels, tab, onClose }: { panels?: PanelToggles; tab: QuickTab; onClose: () => void }) {
  const entries = useEntries(panels);
  const base = useStore(panelBase);
  const files = tab === "files";
  // the folders shown open (projects in 에이전트, the per-project actions): the project on screen to begin with
  const [open, setOpen] = useState<Set<string>>(() => new Set([`project:${useStore.getState().activeRoot}`]));
  const toggle = (id: string, on = !open.has(id)) => setOpen((o) => {
    const next = new Set(o);
    if (on) next.add(id);
    else next.delete(id);
    return next;
  });
  const fileList = useFileList(files ? base : null);
  const [q, setQ] = useState("");
  const [hot, setHot] = useState(0);
  const sections = useMemo(() => {
    if (!files) {
      const at = useStore.getState().selectedPath;
      const rec = recent.filter((id) => id !== `agent:${at}`);
      return quickSections(entries, q, tab, rec, LIMIT, open).map((sec) => ({
        title: sec.title,
        rows: sec.rows.map((r): Row => ({ key: r.item.id, entry: r.item, depth: r.depth, open: r.open })),
      }));
    }
    const found = fileList.list ? rankPaths(fileList.list.files, q, LIMIT) : [];
    return [{ title: "", rows: found.map((f): Row => ({ key: f.path, file: f })) }];
  }, [files, entries, q, tab, fileList.list, open]);
  const rows = useMemo(() => sections.flatMap((sec) => sec.rows), [sections]);
  const box = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  // a picked row leaves the focus to what it opens; Esc or a press outside hands it back to where it was
  const picked = useRef(false);
  const cur = hot >= 0 && hot < rows.length ? hot : rows.length ? 0 : -1;

  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    input.current?.focus();
    // something outside taking the focus (a terminal focusing itself) hands it back to the input
    const onFocus = (e: FocusEvent) => {
      if (!(e.target instanceof Node && box.current?.contains(e.target))) input.current?.focus();
    };
    document.addEventListener("focusin", onFocus, true);
    return () => {
      document.removeEventListener("focusin", onFocus, true);
      if (!picked.current && before?.isConnected) before.focus({ preventScroll: true });
    };
  }, []);
  // the highlighted row stays in view as ↑/↓ move it
  useEffect(() => void list.current?.querySelector("[data-hot]")?.scrollIntoView({ block: "nearest" }), [cur]);

  // a new list starts with an empty query and its first row
  const fresh = () => {
    setQ("");
    setHot(0);
    input.current?.focus();
  };
  const pickTab = (t: QuickTab) => {
    useStore.getState().setPalette(t);
    fresh();
  };

  const run = (r: Row | undefined, pin = false) => {
    if (!r) return;
    // a folder row opens or closes (the highlight stays on it)
    if (r.entry && r.open !== undefined) return toggle(r.entry.id);
    picked.current = true;
    onClose();
    if (r.entry) r.entry.run();
    // a file: a preview tab as the tree's click; Ctrl+Enter (or Ctrl+click) a lasting one
    else if (r.file && base) useStore.getState().openEditor({ base, rel: r.file.path, diff: false }, pin);
  };

  const onKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (isImeComposing(e)) return;
    const sc = matchShortcut(e.nativeEvent);
    // Ctrl+P: the 파일 tab (closes it there); Ctrl+K: from 파일 back to 전체, else closes
    if (sc?.id === "quickSwitch" || sc?.id === "findFile") {
      e.preventDefault();
      e.stopPropagation();
      if (sc.id === "findFile" ? files : !files) onClose();
      else pickTab(sc.id === "findFile" ? "files" : "all");
      return;
    }
    // Ctrl+, goes on to the window (settings): the palette makes way for it
    if (sc?.id === "settings") {
      picked.current = true;
      onClose();
      return;
    }
    const nav = { ArrowDown: 1, ArrowUp: -1 } as const;
    if (e.key in nav) {
      setHot(moveHot(cur, rows.length, nav[e.key as keyof typeof nav]));
    } else if (e.key === "Enter") {
      run(rows[cur], e.ctrlKey || e.metaKey);
    } else if (e.key === "Escape") {
      onClose();
    } else if ((e.key === "ArrowRight" || e.key === "ArrowLeft") && !q && rows[cur]?.entry) {
      // → opens the folder on the highlight; ← closes it, or from a row in a folder goes up to that folder and closes it
      const r = rows[cur];
      if (e.key === "ArrowRight") {
        if (r.open === false) toggle(r.key, true);
      } else if (r.open) toggle(r.key, false);
      else if (r.depth === 1 && r.entry?.parent) {
        const up = rows.findIndex((x) => x.key === r.entry?.parent);
        if (up >= 0) setHot(up);
        toggle(r.entry.parent, false);
      }
    } else if (e.key === "Tab") {
      // the next tab (Shift+Tab back); the focus stays in the input
      pickTab(rotateTab(tab, e.shiftKey ? -1 : 1));
    } else return;
    e.preventDefault();
    e.stopPropagation();
  };

  const placeholder = files && !base ? "프로젝트를 먼저 고르세요" : PLACEHOLDER[tab];
  const empty = files ? (base && fileList.list ? (q.trim() ? "맞는 파일이 없어요" : "파일이 없어요") : "") : "맞는 항목이 없어요";
  let n = -1;
  return (
    <div className="modal-backdrop quick-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={box} className="quick" role="dialog" aria-modal="true" aria-label={files ? "파일 찾기" : "빠른 이동"}>
        <label className="quick-input">
          <Search />
          <input
            ref={input}
            value={q}
            placeholder={placeholder}
            // no project: nothing to type, but the input keeps the focus so Tab, Esc and the keys still work
            readOnly={files && !base}
            spellCheck={false}
            autoComplete="off"
            role="combobox"
            aria-expanded="true"
            aria-controls="quick-list"
            aria-activedescendant={cur >= 0 ? `quick-${cur}` : undefined}
            onChange={(e) => {
              setQ(e.target.value);
              setHot(0);
            }}
            onKeyDown={onKey}
          />
        </label>
        <div className="quick-tabs" role="tablist">
          {QUICK_TABS.map((t) => (
            <button key={t} role="tab" aria-selected={t === tab} data-on={t === tab || undefined} onMouseDown={(e) => e.preventDefault()} onClick={() => pickTab(t)}>
              {TAB_LABEL[t]}
            </button>
          ))}
        </div>
        <div ref={list} id="quick-list" className="quick-list" role="listbox" aria-label={files ? "파일 찾기 결과" : "빠른 이동 결과"}>
          {sections.map((sec, si) => (
            <div key={si} role="group" aria-label={sec.title || undefined}>
              {sec.title && <div className="quick-section">{sec.title}</div>}
              {sec.rows.map((r) => {
                const i = ++n;
                return (
                  <div
                    key={r.key}
                    id={`quick-${i}`}
                    role="option"
                    aria-selected={i === cur}
                    className="quick-row"
                    data-kind={r.entry?.kind ?? "file"}
                    data-depth={r.depth || undefined}
                    data-hot={i === cur || undefined}
                    title={r.file?.path}
                    // the input keeps the focus (typing goes on); the pointer only moves the highlight once it moves
                    onMouseDown={(e) => e.preventDefault()}
                    onMouseMove={() => i !== cur && setHot(i)}
                    onClick={(e) => run(r, e.ctrlKey || e.metaKey)}
                    onDoubleClick={() => r.file && run(r, true)}
                  >
                    {r.entry ? <EntryRow e={r.entry} depth={r.depth ?? 0} open={r.open} /> : r.file && <FileRow f={r.file} />}
                  </div>
                );
              })}
            </div>
          ))}
          {!rows.length && empty && <div className="quick-empty">{empty}</div>}
          {files && fileList.err && <div className="quick-empty err">{fileList.err}</div>}
        </div>
        <div className="quick-foot">
          {files
            ? `${fileList.list?.truncated ? "파일이 많아 앞의 50,000개만 찾아요 · " : ""}Tab 탭 바꾸기 · Enter 열기 · ${keys("Ctrl+Enter")} 고정 탭 · Esc 닫기`
            : "Tab 탭 바꾸기 · Enter 열기 · Esc 닫기"}
        </div>
      </div>
    </div>
  );
}

function EntryRow({ e, depth, open }: { e: Entry; depth: 0 | 1; open?: boolean }) {
  const inside = depth === 1;
  const meta = inside ? e.shortMeta : e.meta;
  return (
    <>
      {/* an agent: its logo in the icon column (as the project's tile is), its state at the right end */}
      <span className="quick-lead">{e.w ? <AgentLogo id={e.w.adapterId} size={14} /> : e.icon}</span>
      <span className="quick-label ellipsis">{(inside && e.short) || e.label}</span>
      {meta && <span className="quick-meta ellipsis">{meta}</span>}
      {e.w && <span className="quick-logo"><AgentGlyph w={e.w} size={12} /></span>}
      {e.keys && <kbd className="keycap">{e.keys}</kbd>}
      {/* a folder row: its chevron at the right end, so every row's icon stays in one column */}
      {open !== undefined && <span className="quick-fold">{open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}</span>}
    </>
  );
}

function FileRow({ f }: { f: { path: string; hits: number[] } }) {
  const { name, dir } = splitPath(f.path);
  const at = f.path.length - name.length;
  return (
    <>
      <span className="quick-lead"><FileIcon path={name} /></span>
      <span className="quick-label ellipsis"><Marked text={name} hits={f.hits} from={at} /></span>
      {dir && <span className="quick-meta ellipsis"><Marked text={dir} hits={f.hits} from={0} /></span>}
    </>
  );
}
