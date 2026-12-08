import { createContext, useContext, useEffect, useRef, useState, type Dispatch, type ReactNode, type SetStateAction } from "react";
import { keepDragImage } from "./ui/dragImage";
import { ipc } from "./ipc";
import { FileIcon } from "./fileIcons";
import { arrange, FILE_SORTS, FIND_IN_FILES, findInFiles, type DirItem, type FindInFiles } from "./fileFindModel";
import { NO_SEARCH_OPTS, SearchBox, SearchResults, type SearchBoxHandle, type SearchOpts, type SearchResultsHandle } from "./SearchPanel";
import { useSettings } from "./settings";
import { fileKey, SYSTEM_ROOT, usePr, useStore } from "./store";
import { MD_MIME } from "./LibraryPanel";
import { VIEW_MIME, viewKind } from "./nodes/ViewBlock";
import { ArrowDown, ArrowUp, Bot, CaretIcon, Check, X, Copy, Ellipsis, FilePlus, Files, FileText, Folder, FolderPlus, GitBranch, GitCompare, GitMerge, GitPullRequest, ListCollapse, Minus, Pencil, Plus, RefreshIcon, RotateCcw, Search, Trash2 } from "./icons";
import { openMenu, pointOf, type MenuAt, type MenuItem } from "./ui/Menu";
import { ask } from "./ui/Confirm";
import { copyText } from "./agentActions";
import { samePath } from "./attention";
import { isImeComposing } from "./ime";
import { changeCode, conflictPrompt, finishLabel, folderMerges, parseRightTab, RIGHT_TAB_KEY, splitPath, splitStaged, type RightTab } from "./rightPanelModel";
import type { AgentStatus, GitState, MergeMode } from "./types";

export const DRAG_MIME = "application/x-maestro-path";
/** dataTransfer type of a dragged file's full path (a terminal types it: XTerm.tsx) */
export const FULL_MIME = "application/x-maestro-full-path";

type FileChange = { code: string; path: string };

const POLL_MS = 4000;

/**
 * The file tree's shared state: `tick` is bumped to read every open folder again (`useTreeTick`; open folders stay
 * open); `naming` is the name being typed: a new file or folder in folder `dir` ("" = the top), or a new name for `rel`.
 */
type Naming = { make: "file" | "folder"; dir: string } | { rename: string } | null;
type TreeState = { base: string; tick: number; bump: () => void; naming: Naming; setNaming: Dispatch<SetStateAction<Naming>> };
const TreeCtx = createContext<TreeState>({ base: "", tick: 0, bump: () => {}, naming: null, setNaming: () => {} });
const parentOf = (rel: string) => (rel.includes("/") ? rel.slice(0, rel.lastIndexOf("/")) : "");

function readTab(): RightTab {
  try {
    return parseRightTab(localStorage.getItem(RIGHT_TAB_KEY));
  } catch {
    return "files";
  }
}

/**
 * The selected agent's files and git changes (the project folder when no agent is open). The tab is remembered, and
 * the changes are read here (not only in their tab) so the head can show how many there are.
 */
export function RightPanel({ visible }: { visible: boolean }) {
  const { repos, activeRoot, worktrees, selectedPath } = useStore();
  const wt = worktrees.find((w) => w.path === selectedPath && w.root === activeRoot);
  const repo = repos.find((r) => r.root === activeRoot);
  const [tab, setTabState] = useState<RightTab>(readTab);
  const setTab = (t: RightTab) => {
    setTabState(t);
    try {
      localStorage.setItem(RIGHT_TAB_KEY, t);
    } catch {}
  };
  // "모두 접기": a new key remounts the tree with every folder shut
  const [treeKey, setTreeKey] = useState(0);
  // the folder's files and git: the worktree's, whichever of its agents is on screen
  const base = wt?.folder ?? repo?.root ?? null;
  // any agent of the folder at work changes its files: the lists are read again while one is, and when it stops
  const busy = useStore((s) => s.worktrees.some((w) => samePath(w.folder, base ?? "") && w.status === "RUNNING"));
  const status = busy ? "RUNNING" : wt?.status;
  const changes = useChanges(repo ? base : null, status, visible, tab === "changes");
  // 작업 중 (what isn't committed, against HEAD) or 브랜치 전체 (everything since the branch left the base)
  const [range, setRange] = useState<"work" | "branch">("work");
  const onChanges = visible && tab === "changes";
  const git = useGitState(repo?.root ?? null, repo ? base : null, changes.files, onChanges);
  const whole = useBranchChanges(repo?.root ?? null, repo ? base : null, changes.files, onChanges && range === "branch");
  useEffect(() => setRange("work"), [base]);
  const [tick, bump] = useTreeTick(repo ? base : null, status, visible, tab === "files");
  const [naming, setNaming] = useState<Naming>(null);
  useEffect(() => setNaming(null), [base]);
  // 파일에서 검색 (Ctrl+Shift+F): the 검색 tab, its box focused (with the editor's selected text, if any)
  const search = useRef<SearchBoxHandle>(null);
  const [q, setQ] = useState("");
  const results = useRef<SearchResultsHandle>(null);
  const [searchOpts, setSearchOpts] = useState<SearchOpts>(NO_SEARCH_OPTS);
  const [again, setAgain] = useState(0);
  const searching = !!q.trim();
  useEffect(() => {
    const go = (e: Event) => {
      const { query, under } = (e as CustomEvent<FindInFiles>).detail ?? {};
      setTab("files");
      // 폴더에서 찾기: the search narrowed to that folder (cleared with the chip's ×)
      if (under !== undefined) setSearchOpts((o) => ({ ...o, under }));
      search.current?.focus(query);
    };
    window.addEventListener(FIND_IN_FILES, go);
    return () => window.removeEventListener(FIND_IN_FILES, go);
  }, []);

  if (activeRoot === SYSTEM_ROOT)
    return (
      <aside className="rightpanel">
        <div className="rp-head" />
        <div className="rp-empty">문서와 런북에는 파일 트리가 없어요</div>
      </aside>
    );
  if (!repo || !base)
    return (
      <aside className="rightpanel">
        <div className="rp-head" />
      </aside>
    );
  const count = changes.files?.length ?? 0;

  return (
    <aside className="rightpanel">
      <div className="rp-head" role="tablist" aria-label="오른쪽 패널">
        {/* icons only: the name is the tooltip and the accessible name */}
        <button className="rp-tab" role="tab" aria-selected={tab === "files"} title="파일" aria-label="파일" onClick={() => setTab("files")}>
          <Files size={16} />
        </button>
        <button className="rp-tab" role="tab" aria-selected={tab === "changes"} title={count > 0 ? `변경 · 바뀐 파일 ${count}개` : "변경"} aria-label={count > 0 ? `변경, ${count}개` : "변경"} onClick={() => setTab("changes")}>
          <GitCompare size={16} />
          {count > 0 && <span className="rp-count">{count > 99 ? "99+" : count}</span>}
        </button>
      </div>
      {/* where the list is from, and the tab's own buttons on the same line (below the tabs) */}
      <div className="rp-source">
        <span className="rp-source-name" title={base}>
          {wt ? <GitBranch size={12} /> : <Folder size={12} />}
          <span className="ellipsis">{wt ? wt.branch : `${repo.name} · 원본`}</span>
        </span>
        {tab === "files" ? (
          <>
            <button className="icon rp-act" title="새 파일" aria-label="새 파일" onClick={() => setNaming({ make: "file", dir: "" })}>
              <FilePlus size={14} />
            </button>
            <button className="icon rp-act" title="새 폴더" aria-label="새 폴더" onClick={() => setNaming({ make: "folder", dir: "" })}>
              <FolderPlus size={14} />
            </button>
            <button className="icon rp-act" title="새로고침" aria-label="파일 새로고침" onClick={bump}>
              <RefreshIcon />
            </button>
            <button className="icon rp-act" title="모두 접기" aria-label="모두 접기" onClick={() => setTreeKey((k) => k + 1)}>
              <ListCollapse size={14} />
            </button>
            <button className="icon rp-act" title="보기" aria-label="파일 보기 옵션" onClick={(e) => openMenu(e.currentTarget, viewItems())}>
              <Ellipsis size={14} />
            </button>
          </>
        ) : (
          <button className="icon rp-act" title="새로고침" aria-label="새로고침" onClick={() => changes.refresh(true)}>
            <RefreshIcon />
          </button>
        )}
      </div>
      {tab === "files" && <SearchBox ref={search} q={q} setQ={setQ} opts={searchOpts} setOpts={setSearchOpts} onAgain={() => setAgain((n) => n + 1)} results={results} />}
      {/* both stay mounted, so the open folders survive a look at the changes or a search */}
      <div
        className="rp-body"
        hidden={tab !== "files" || searching}
        // the empty space under the tree: making things at the top, reading again, folding
        onContextMenu={(e) => {
          if ((e.target as Element).closest(".tree-row, input")) return;
          e.preventDefault();
          openMenu(pointOf(e), [
            { label: "새 파일…", icon: <FilePlus size={14} />, onSelect: () => setNaming({ make: "file", dir: "" }) },
            { label: "새 폴더…", icon: <FolderPlus size={14} />, onSelect: () => setNaming({ make: "folder", dir: "" }) },
            "sep",
            { label: "새로고침", onSelect: bump },
            { label: "모두 접기", onSelect: () => setTreeKey((k) => k + 1) },
          ]);
        }}
      >
        <TreeCtx.Provider value={{ base, tick, bump, naming, setNaming }}>
          <Tree key={`${base}#${treeKey}`} base={base} rel="" depth={0} />
        </TreeCtx.Provider>
      </div>
      {tab === "changes" && git.state?.mergeBase && (
        <div className="chg-range">
          <div className="seg">
            <button data-on={range === "work" || undefined} onClick={() => setRange("work")}>작업 중</button>
            <button data-on={range === "branch" || undefined} onClick={() => setRange("branch")}>브랜치 전체</button>
          </div>
        </div>
      )}
      <SearchResults ref={results} base={base} q={q} opts={searchOpts} again={again} visible={tab === "files" && searching} />
      <div className="rp-body" hidden={tab !== "changes"}>
        {range === "branch" && git.state?.mergeBase ? (
          <Changes path={base} files={whole.files} err={whole.err} against={whole.mergeBase ?? undefined} />
        ) : (
          <Changes
            path={base}
            files={changes.files}
            err={changes.err}
            onChanged={() => {
              changes.refresh(true);
              git.refresh();
            }}
          />
        )}
      </div>
      {tab === "changes" && git.state && (
        <GitBar
          root={repo.root}
          path={base}
          // the agent on screen: the one asked to resolve a conflict, and the one left on screen by a merge request
          agent={wt?.path ?? base}
          state={git.state}
          // a worktree's work is handed in whichever of its agents is on screen (not the project folder's: the base)
          worker={!!wt && folderMerges(wt.folder, repo.root)}
          onDone={() => {
            changes.refresh(true);
            git.refresh();
          }}
        />
      )}
    </aside>
  );
}

/**
 * `git status` of one folder, read again when the agent's state changes (a turn ended, probably after an edit), when
 * the window gets the focus, and every 4 s while the changes tab is on screen and the agent is working. A poll is
 * skipped while the last read hasn't come back; any other read asked for meanwhile runs once when it does.
 * Nothing is read while the panel is hidden; showing it reads once.
 */
function useChanges(path: string | null, status: AgentStatus | undefined, visible: boolean, onTab: boolean) {
  const [files, setFiles] = useState<FileChange[] | null>(null);
  const [err, setErr] = useState("");
  const at = useRef(path);
  at.current = path;
  const inflight = useRef<string | null>(null);
  const again = useRef(false);

  const refresh = (queue: boolean) => {
    const p = at.current;
    if (!p) return;
    if (inflight.current === p) {
      if (queue) again.current = true;
      return;
    }
    inflight.current = p;
    again.current = false;
    ipc.gitStatus(p)
      .then((f) => {
        if (at.current !== p) return;
        setFiles(f);
        setErr("");
      })
      .catch((e) => at.current === p && setErr(String(e)))
      .finally(() => {
        if (inflight.current !== p) return;
        inflight.current = null;
        if (again.current && at.current === p) refresh(false);
      });
  };
  const latest = useRef(refresh);
  latest.current = refresh;

  // a different folder: forget the old list before the new one comes
  useEffect(() => {
    setFiles(null);
    setErr("");
  }, [path]);
  useEffect(() => {
    if (visible) latest.current(true);
  }, [path, status, visible]);
  useEffect(() => {
    if (!visible) return;
    const onFocus = () => latest.current(true);
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [visible]);
  // one timer, only while all three hold: the panel shows, the changes tab is open, the agent is working
  const poll = visible && onTab && status === "RUNNING" && !!path;
  useEffect(() => {
    if (!poll) return;
    const t = setInterval(() => latest.current(false), POLL_MS);
    return () => clearInterval(t);
  }, [poll, path]);

  return { files, err, refresh: (queue: boolean) => latest.current(queue) };
}

/**
 * When the file tree reads its open folders again, so files an agent (or anything else) made or removed show up: the
 * agent's state changes (a turn ended), the window gets the focus, the 새로고침 button, and every 4 s while the files
 * tab is on screen and the agent is working. Nothing while the panel is hidden; showing it reads once.
 */
function useTreeTick(path: string | null, status: AgentStatus | undefined, visible: boolean, onTab: boolean): [number, () => void] {
  const [tick, setTick] = useState(0);
  const bump = () => setTick((t) => t + 1);
  useEffect(() => {
    if (visible && path) bump();
  }, [status, visible]);
  useEffect(() => {
    if (!visible) return;
    window.addEventListener("focus", bump);
    return () => window.removeEventListener("focus", bump);
  }, [visible]);
  const poll = visible && onTab && status === "RUNNING" && !!path;
  useEffect(() => {
    if (!poll) return;
    const t = setInterval(bump, POLL_MS);
    return () => clearInterval(t);
  }, [poll, path]);
  return [tick, bump];
}

type Entry = DirItem;
const sameList = (a: Entry[] | null, b: Entry[]) =>
  !!a && a.length === b.length && a.every((x, i) => x.name === b[i].name && x.isDir === b[i].isDir && x.ignored === b[i].ignored && x.mtime === b[i].mtime);

/** The files tab's ⋯: the tree's order, and whether dotfiles and what git ignores show (settings, every window). */
function viewItems(): MenuItem[] {
  const s = useSettings.getState();
  const mark = (on: boolean) => (on ? <Check size={14} /> : <span className="menu-blank" />);
  return [
    ...FILE_SORTS.map(([id, label]): MenuItem => ({ label: `${label} 순`, icon: mark(s.fileSort === id), onSelect: () => s.set({ fileSort: id }) })),
    "sep",
    { label: "숨긴 파일 보기", icon: mark(s.showHidden), onSelect: () => s.set({ showHidden: !s.showHidden }) },
    { label: "gitignore 파일 보기", icon: mark(s.showIgnored), onSelect: () => s.set({ showIgnored: !s.showIgnored }) },
  ];
}

// `dim`: inside a folder git ignores, so is everything under it
function Tree({ base, rel, depth, dim }: { base: string; rel: string; depth: number; dim?: boolean }) {
  const [items, setItems] = useState<Entry[] | null>(null);
  const [err, setErr] = useState("");
  const { tick, naming } = useContext(TreeCtx);
  const sort = useSettings((s) => s.fileSort);
  const hidden = useSettings((s) => s.showHidden);
  const ignored = useSettings((s) => s.showIgnored);
  const making = naming && "make" in naming && naming.dir === rel ? naming.make : null;
  useEffect(() => {
    let live = true;
    // read again on every tick: the rows keep their open state (keyed by name), only a changed list re-renders
    ipc
      .listDir(rel ? `${base}/${rel}` : base)
      .then((next) => {
        if (!live) return;
        setItems((cur) => (sameList(cur, next) ? cur : next));
        setErr("");
      })
      .catch((e) => live && setErr(String(e)));
    return () => void (live = false);
  }, [base, rel, tick]);
  if (err) return <div className="err small" style={{ paddingLeft: 12 + depth * 12 }}>{err}</div>;
  if (!items) return null;
  return (
    <>
      {making && <NewEntryRow dir={rel} kind={making} depth={depth} />}
      {arrange(items, sort, hidden, ignored).map((it) => (
        <TreeItem key={it.name} base={base} rel={rel ? `${rel}/${it.name}` : it.name} name={it.name} isDir={it.isDir} ignored={dim || it.ignored} depth={depth} />
      ))}
    </>
  );
}

function TreeItem({ base, rel, name, isDir, ignored, depth }: { base: string; rel: string; name: string; isDir: boolean; ignored?: boolean; depth: number }) {
  const [open, setOpen] = useState(false);
  const editor = useStore((s) => s.editor);
  const openEditor = useStore((s) => s.openEditor);
  const tree = useContext(TreeCtx);
  const renaming = !!tree.naming && "rename" in tree.naming && tree.naming.rename === rel;
  // a new file or folder being made in this folder: it opens to show the name row
  const makingHere = !!tree.naming && "make" in tree.naming && tree.naming.dir === rel;
  useEffect(() => void (makingHere && isDir && setOpen(true)), [makingHere]);
  // new things go in this folder, or beside this file
  const dir = isDir ? rel : parentOf(rel);
  const menu = (at: MenuAt) =>
    openMenu(at, [
      { label: "새 파일…", icon: <FilePlus size={14} />, onSelect: () => tree.setNaming({ make: "file", dir }) },
      { label: "새 폴더…", icon: <FolderPlus size={14} />, onSelect: () => tree.setNaming({ make: "folder", dir }) },
      ...(isDir ? [{ label: "폴더에서 찾기", icon: <Search size={14} />, onSelect: () => findInFiles(undefined, rel) }] : []),
      "sep",
      { label: "이름 바꾸기", icon: <Pencil size={14} />, shortcut: "F2", onSelect: () => tree.setNaming({ rename: rel }) },
      { label: "경로 복사", icon: <Copy size={14} />, onSelect: () => copyText(`${base.replace(/\\/g, "/")}/${rel}`) },
      { label: "상대 경로 복사", onSelect: () => copyText(rel) },
      "sep",
      { label: "휴지통으로 이동", icon: <Trash2 size={14} />, shortcut: "Delete", danger: true, onSelect: () => void trashEntry(base, rel, name, isDir, tree.bump) },
    ] satisfies MenuItem[]);
  return (
    <>
      <div
        className="tree-row"
        style={{ paddingLeft: 8 + depth * 12 }}
        tabIndex={-1}
        draggable={!renaming}
        onContextMenu={(e) => {
          // in the rename box: its own (system) edit menu, and the box keeps the focus
          if ((e.target as Element).closest("input")) return;
          e.preventDefault();
          menu(e.clientX || e.clientY ? pointOf(e) : e.currentTarget);
        }}
        onKeyDown={(e) => {
          if (renaming) return;
          if (e.key === "F2") tree.setNaming({ rename: rel });
          else if (e.key === "Delete") void trashEntry(base, rel, name, isDir, tree.bump);
          else if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) menu(e.currentTarget);
          else return;
          e.preventDefault();
          e.stopPropagation();
        }}
        data-selected={(!isDir && editor?.base === base && editor.rel === rel) || undefined}
        data-ignored={ignored || undefined}
        title={rel}
        // while a file is dragged, the places that take it light up (styles.css: data-dragging)
        onDragEnd={() => delete document.documentElement.dataset.dragging}
        onDragStart={(e) => {
          // (the canvas lights up for what it can take as a block: a Markdown file, or an image or page to show)
          document.documentElement.dataset.dragging = /\.md$/i.test(rel) || viewKind(rel) ? "file md" : "file";
          e.dataTransfer.setData(DRAG_MIME, rel);
          e.dataTransfer.setData(FULL_MIME, `${base.replace(/\\/g, "/").replace(/\/+$/, "")}/${rel}`);
          // a Markdown file can also become a canvas block (title is read on drop)
          if (/\.md$/i.test(rel)) e.dataTransfer.setData(MD_MIME, JSON.stringify({ path: `${base.replace(/\\/g, "/")}/${rel}`, title: "" }));
          // an image or an HTML file can be shown on the canvas as a view block (view-block.md)
          if (viewKind(rel)) e.dataTransfer.setData(VIEW_MIME, JSON.stringify({ path: `${base.replace(/\\/g, "/")}/${rel}` }));
          e.dataTransfer.effectAllowed = "copy";
          // the browser snapshots the drag image right away, so the chip only has to exist for this frame
          const chip = document.createElement("div");
          chip.className = "drag-chip";
          // the row's own icon (TreeIcon), without the row's spacing and color
          const icon = e.currentTarget.querySelector("svg.tree-icon")?.cloneNode(true) as Element | undefined;
          icon?.removeAttribute("class");
          if (icon) chip.append(icon);
          chip.append(name);
          document.body.append(chip);
          e.dataTransfer.setDragImage(chip, 14, 14);
          keepDragImage(e.nativeEvent);
          requestAnimationFrame(() => chip.remove());
        }}
        // a click previews the file in the reusable tab, a double click keeps its tab (VS Code)
        onClick={() => (isDir ? setOpen(!open) : openEditor({ base, rel, diff: false }))}
        onDoubleClick={() => !isDir && openEditor({ base, rel, diff: false }, true)}
      >
        <span className="tree-caret caret" data-open={open || undefined}>{isDir && <CaretIcon size={12} />}</span>
        <TreeIcon kind={!isDir ? "file" : open ? "open" : "folder"} path={name} />
        {renaming ? <RenameBox rel={rel} name={name} isDir={isDir} /> : <span className={isDir ? "tree-dir" : ""}>{name}</span>}
      </div>
      {isDir && open && <Tree base={base} rel={rel} depth={depth + 1} dim={ignored} />}
    </>
  );
}

/**
 * The name being typed in the tree: Enter makes or renames (an error keeps the box, said in a toast), Esc or leaving
 * an empty box cancels, leaving a typed one keeps it. Korean is never cut mid-syllable (`isImeComposing`).
 */
function NameBox({ initial, select, onDone }: { initial: string; select?: [number, number]; onDone: (name: string | null) => Promise<boolean> }) {
  const [text, setText] = useState(initial);
  const busy = useRef(false);
  // the name that was just refused: leaving the box with it cancels instead of asking again
  const refused = useRef<string | null>(null);
  const finish = async (name: string | null) => {
    if (busy.current) return;
    busy.current = true;
    const ok = await onDone(name);
    busy.current = false;
    if (!ok) {
      refused.current = name;
      input.current?.focus();
    }
  };
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const el = input.current;
    if (!el) return;
    el.focus();
    if (select) el.setSelectionRange(select[0], select[1]);
  }, []);
  return (
    <input
      ref={input}
      className="tree-name-input nokey"
      value={text}
      spellCheck={false}
      aria-label="이름"
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onChange={(e) => setText(e.target.value)}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Escape") void finish(null);
        else if (e.key === "Enter" && !isImeComposing(e)) {
          e.preventDefault();
          void finish(text.trim() ? text : null);
        }
      }}
      onBlur={() => void finish(text.trim() && text.trim() !== initial && text !== refused.current ? text : null)}
    />
  );
}

/** A row at the top of folder `dir` for the name of a new file or folder (from the menu or the head's buttons). */
function NewEntryRow({ dir, kind, depth }: { dir: string; kind: "file" | "folder"; depth: number }) {
  const tree = useContext(TreeCtx);
  // this row's request: once answered it closes only itself (another box opened meanwhile stays)
  const mine = tree.naming;
  const alive = useRef(true);
  useEffect(() => () => void (alive.current = false), []);
  const done = async (name: string | null) => {
    if (name === null) {
      tree.setNaming((cur) => (cur === mine ? null : cur));
      return true;
    }
    try {
      const rel = await ipc.createEntry(tree.base, dir, name, kind === "folder");
      tree.bump();
      // a new file opens to be written, unless the panel has moved on (another agent, the box gone) meanwhile
      if (kind === "file" && alive.current) useStore.getState().openEditor({ base: tree.base, rel, diff: false }, true);
      tree.setNaming((cur) => (cur === mine ? null : cur));
      return true;
    } catch (e) {
      useStore.getState().setError(String(e));
      return false;
    }
  };
  return (
    <div className="tree-row" data-naming style={{ paddingLeft: 8 + depth * 12 }}>
      <span className="tree-caret caret" />
      <TreeIcon kind={kind === "file" ? "file" : "folder"} path="" />
      <NameBox initial="" onDone={done} />
    </div>
  );
}

/** The new name for `rel`, in place of its name (the part before the extension selected, as in VS Code). */
function RenameBox({ rel, name, isDir }: { rel: string; name: string; isDir: boolean }) {
  const tree = useContext(TreeCtx);
  const dot = name.lastIndexOf(".");
  const select: [number, number] = [0, !isDir && dot > 0 ? dot : name.length];
  const mine = tree.naming;
  const close = () => tree.setNaming((cur) => (cur === mine ? null : cur));
  const done = async (next: string | null) => {
    if (next === null || next.trim() === name) {
      close();
      return true;
    }
    const s = useStore.getState();
    // unsaved edits under it (in any window, or in a project's remembered tabs) would be left behind by the new path
    const unsaved = await unsavedUnder(tree.base, rel);
    if (unsaved.length) {
      s.setError("저장하지 않은 파일이 있어서 이름을 바꾸지 않았어요. 저장하거나 닫은 뒤 다시 하세요");
      close();
      return true;
    }
    try {
      const to = await ipc.renameEntry(tree.base, rel, next);
      s.renameFiles(tree.base, rel, to);
      close();
      tree.bump();
      return true;
    } catch (e) {
      s.setError(String(e));
      return false;
    }
  };
  return <NameBox initial={name} select={select} onDone={done} />;
}

/**
 * The files under `rel` in `base` with unsaved edits, wherever their tabs are: this window's (`dirtyFiles`), and the
 * drafts the backend keeps for tabs in other windows and in projects' remembered tabs (`ws_draft_get`).
 */
async function unsavedUnder(base: string, rel: string): Promise<string[]> {
  const s = useStore.getState();
  const keys = new Set(s.dirtyFiles.filter((k) => underRel(k, base, rel)));
  const tabs = [...Object.values(s.ws.groups), ...Object.values(s.ws.parked)].flatMap((g) => g.tabs);
  const elsewhere = [...new Set(tabs.flatMap((t) => (t.kind === "file" ? [fileKey(t.base, t.rel)] : [])))].filter((k) => !keys.has(k) && underRel(k, base, rel));
  const drafts = await Promise.all(elsewhere.map((k) => ipc.wsDraftGet(k).then((d) => (d != null ? k : null), () => null)));
  for (const k of drafts) if (k) keys.add(k);
  return [...keys].map((k) => k.slice(k.indexOf("|") + 1));
}

/** Whether file key `k` (store `fileKey`: "base|rel") is `rel` in `base` or a file under it. */
const underRel = (k: string, base: string, rel: string) => {
  const [b, r] = [k.slice(0, k.indexOf("|")), k.slice(k.indexOf("|") + 1)];
  return samePath(b, base) && (r === rel || r.startsWith(`${rel}/`));
};

/**
 * 휴지통으로 이동: asked first (danger: 취소 has the focus), listing unsaved edits that would go with it; then the
 * OS trash, the tabs of what went are closed and the tree read again.
 */
async function trashEntry(base: string, rel: string, name: string, isDir: boolean, bump: () => void) {
  const s = useStore.getState();
  const unsaved = await unsavedUnder(base, rel);
  const body = isDir ? "안의 파일도 함께 옮겨요. 휴지통에서 되돌릴 수 있어요" : "휴지통에서 되돌릴 수 있어요";
  const ok = await ask({
    title: `'${name}'을(를) 휴지통으로 옮길까요?`,
    body: unsaved.length ? `${body}. 저장하지 않은 편집 ${unsaved.length}개는 사라져요` : body,
    list: unsaved.length ? unsaved : undefined,
    confirm: "휴지통으로 이동",
    danger: true,
  });
  if (!ok) return;
  try {
    await ipc.trashEntry(base, rel);
    s.forgetFiles(base, rel);
    bump();
  } catch (e) {
    s.setError(String(e));
  }
}

// the file tree's 14px icons: the file type's (fileIcons.tsx), or Lucide's line icons with 파일 아이콘 off
function TreeIcon({ kind, path }: { kind: "file" | "folder" | "open"; path: string }) {
  return <FileIcon className="tree-icon" path={path} kind={kind} />;
}

/**
 * Where the folder's branch stands (`git_state`), read again whenever its changes list is and after the bar's
 * buttons. Only while the changes tab is on screen.
 */
function useGitState(root: string | null, path: string | null, files: FileChange[] | null, on: boolean) {
  const [state, setState] = useState<GitState | null>(null);
  const at = useRef(path);
  at.current = path;
  const refresh = () => {
    const p = at.current;
    if (!root || !p) return;
    ipc.gitState(root, p).then((s) => at.current === p && setState(s), () => at.current === p && setState(null));
  };
  useEffect(() => setState(null), [path]);
  useEffect(() => {
    if (on) refresh();
  }, [on, path, files]);
  return { state, refresh };
}

/** 브랜치 전체: the files the branch changes since it left the base, read when shown and whenever the changes are. */
function useBranchChanges(root: string | null, path: string | null, files: FileChange[] | null, on: boolean) {
  const [got, setGot] = useState<{ files: FileChange[] | null; mergeBase: string | null; err: string }>({ files: null, mergeBase: null, err: "" });
  const at = useRef(path);
  at.current = path;
  useEffect(() => setGot({ files: null, mergeBase: null, err: "" }), [path]);
  useEffect(() => {
    if (!on || !root || !path) return;
    const p = path;
    ipc.branchChanges(root, p).then(
      (r) => at.current === p && setGot({ files: r.files, mergeBase: r.mergeBase, err: "" }),
      (e) => at.current === p && setGot((g) => ({ ...g, err: String(e) })),
    );
  }, [on, root, path, files]);
  return got;
}

/**
 * Under the changes, Orca's source control actions (docs/features/worktrees/commit-push.md): commit everything not
 * committed (a message, Enter); take the upstream's commits (받기); push the branch, forced after asking when the
 * upstream has commits this branch lacks; for a worktree (`worker`: not the project folder), open a pull request now
 * (the PR form in the commit area's place, whatever the project's merge mode), or its open PR once there is one; and
 * in local merge mode hand its work in as a merge request (the card comes up on the folder's agents). Each shows only
 * when it has something to do. `path`: the folder, which is also what a merge request and a PR are keyed by (its
 * first agent's key); `agent`: the agent on screen there, any of the folder's.
 */
function GitBar({ root, path, agent, state, worker, onDone }: { root: string; path: string; agent: string; state: GitState; worker: boolean; onDone: () => void }) {
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState<"" | "commit" | "push" | "pull" | "merge" | "pr" | "end" | "ai">("");
  const [said, setSaid] = useState("");
  const [mode, setMode] = useState<MergeMode>("local");
  // the PR form, open with its fields
  const [form, setForm] = useState<{ title: string; body: string; draft: boolean } | null>(null);
  const pr = usePr(path);
  const openPr = pr && pr.state === "OPEN" && pr.branch === state.branch ? pr : null;
  useEffect(() => {
    let live = true;
    ipc.projectMergeMode(root).then((m) => live && setMode(m), () => {});
    return () => void (live = false);
  }, [root]);
  useEffect(() => {
    setSaid("");
    setForm(null);
  }, [path]);
  const run = async (what: typeof busy, act: () => Promise<string>) => {
    setBusy(what);
    setSaid("");
    try {
      setSaid(await act());
      onDone();
    } catch (e) {
      useStore.getState().setError(String(e));
    } finally {
      setBusy("");
    }
  };
  const commit = () =>
    message.trim() &&
    run("commit", async () => {
      const sha = await ipc.gitCommit(root, path, message);
      setMessage("");
      return `${sha} 커밋했어요`;
    });
  // the upstream has commits this branch lacks: a push goes over them, so it asks first
  const push = async () => {
    const force = state.behind > 0;
    if (force && !(await ask({ title: `${state.upstream}에 여기 없는 커밋이 ${state.behind}개 있어요`, body: "강제로 푸시하면 그 커밋은 원격 브랜치에서 사라져요.", confirm: "강제 푸시", danger: true }))) return;
    await run("push", () => ipc.gitPush(path, force));
  };
  const pull = () => run("pull", () => ipc.gitPull(path));
  // the conflict card (Orca's): the agent on screen resolves it and finishes, or the user finishes or abandons it
  const op = state.busy && state.busy !== "index.lock" ? state.busy : null;
  const resolveWithAi = () =>
    op &&
    run("ai", async () => {
      const files = (await ipc.gitStatus(path)).filter((f) => changeCode(f.code).kind === "conflict").map((f) => f.path);
      await ipc.send(root, agent, conflictPrompt(op, files, path));
      useStore.getState().select(agent, true);
      return "에이전트에게 충돌 해결을 맡겼어요";
    });
  const endOp = async (finish: boolean) => {
    if (!op) return;
    if (!finish && !(await ask({ title: `git ${op}을(를) 취소할까요?`, body: "이 작업을 시작하기 전으로 돌아가요. 충돌을 푼 내용도 사라져요.", confirm: "작업 취소", danger: true }))) return;
    await run("end", () => ipc.gitEndOperation(root, path, finish));
  };
  const finish = () =>
    run("merge", async () => {
      await ipc.requestMerge(root, path);
      // the card is on every agent of the folder: the one on screen stays
      useStore.getState().select(agent, true);
      return "병합 카드를 올렸어요";
    });
  const startPr = () => {
    setForm({ title: "", body: "", draft: false });
    // what a PR card would start with; a field already written in stays
    ipc.prDraft(root, path).then(
      (d) => setForm((f) => (f ? { ...f, title: f.title || d.title, body: f.body || d.body } : f)),
      () => {},
    );
  };
  const createPr = () =>
    form &&
    form.title.trim() &&
    run("pr", async () => {
      const r = await ipc.createPr(root, path, form.title, form.body, form.draft);
      setForm(null);
      return r.message;
    });
  const canPush = !!state.branch && !!state.remote && state.ahead > 0;
  const canPull = !!state.branch && !!state.upstream;
  const canPr = worker && !!state.branch && !!state.remote && state.toBase > 0 && !openPr;
  const canFinish = worker && state.toBase > 0 && mode !== "pr";
  if (!state.dirty && !canPush && !canPull && !canPr && !openPr && !canFinish && !said && !state.busy) return null;
  const blocked = !!state.busy || !!busy;

  return (
    <div className="git-bar">
      {state.busy && !op && <div className="muted small">git {state.busy} 진행 중</div>}
      {op && (
        <div className="git-conflict">
          <div className="small">
            <b>git {op} 진행 중</b>
            <span className={state.conflicts > 0 ? "err" : "muted"}>{state.conflicts > 0 ? ` · 충돌 ${state.conflicts}개` : " · 풀지 않은 충돌 없음"}</span>
          </div>
          <div className="git-acts">
            {op !== "bisect" && (
              <button className="ghost" disabled={!!busy} title="이 폴더의 에이전트가 풀고 끝내요" onClick={() => void resolveWithAi()}>
                <Bot size={14} />
                {busy === "ai" ? "보내는 중…" : "AI로 해결"}
              </button>
            )}
            {op !== "bisect" && (
              <button className="ghost" disabled={!!busy || state.conflicts > 0} title={state.conflicts > 0 ? "충돌을 풀고 올린(스테이징한) 뒤 끝내세요" : undefined} onClick={() => void endOp(true)}>
                <Check size={14} />
                {busy === "end" ? "끝내는 중…" : finishLabel(op)}
              </button>
            )}
            <button className="ghost" disabled={!!busy} onClick={() => void endOp(false)}>
              <X size={14} />
              취소
            </button>
          </div>
        </div>
      )}
      {state.dirty > 0 && (
        <div className="git-commit">
          <input
            value={message}
            placeholder="커밋 메시지"
            aria-label="커밋 메시지"
            disabled={blocked}
            onChange={(e) => setMessage(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !isImeComposing(e)) {
                e.preventDefault();
                void commit();
              }
            }}
          />
          <button className="primary" disabled={blocked || !message.trim()} onClick={() => void commit()}>
            {busy === "commit" ? "커밋 중…" : "커밋"}
          </button>
        </div>
      )}
      {form && canPr && state.dirty === 0 && (
        <div className="git-pr">
          <input value={form.title} placeholder="PR 제목" aria-label="PR 제목" disabled={blocked} onChange={(e) => setForm({ ...form, title: e.target.value })} />
          <textarea value={form.body} placeholder="설명" aria-label="PR 설명" rows={4} disabled={blocked} onChange={(e) => setForm({ ...form, body: e.target.value })} />
          <label className="pr-check">
            <input type="checkbox" checked={form.draft} disabled={blocked} onChange={(e) => setForm({ ...form, draft: e.target.checked })} />
            초안
          </label>
          <div className="git-pr-acts">
            <button className="primary" disabled={blocked || !form.title.trim()} title={`${state.base} ← ${state.branch}`} onClick={() => void createPr()}>
              {busy === "pr" ? "만드는 중…" : form.draft ? "초안 PR 만들기" : "PR 만들기"}
            </button>
            <button className="ghost" disabled={busy === "pr"} onClick={() => setForm(null)}>
              취소
            </button>
          </div>
        </div>
      )}
      {(canPush || canPull || (canPr && !form) || openPr || canFinish) && (
        <div className="git-acts">
          {canPull && (
            <button className="ghost" disabled={blocked} title={state.upstream ?? undefined} onClick={() => void pull()}>
              <ArrowDown size={14} />
              {busy === "pull" ? "받는 중…" : state.behind > 0 ? `받기 ${state.behind}` : "받기"}
            </button>
          )}
          {canPush && (
            <button className="ghost" disabled={blocked} title={state.behind > 0 ? `${state.upstream}에 여기 없는 커밋이 ${state.behind}개 있어요` : `${state.remote}/${state.branch}`} onClick={() => void push()}>
              <ArrowUp size={14} />
              {busy === "push" ? "푸시 중…" : state.behind > 0 ? `강제 푸시 ${state.ahead}` : `푸시 ${state.ahead}`}
            </button>
          )}
          {canPr && !form && (
            <button className="ghost" disabled={blocked || state.dirty > 0} title={state.dirty > 0 ? "먼저 커밋하세요" : `${state.base}에 커밋 ${state.toBase}개`} onClick={startPr}>
              <GitPullRequest size={14} />
              PR 만들기
            </button>
          )}
          {openPr && (
            <button className="ghost" title={openPr.url} onClick={() => void ipc.openLink(openPr.url).catch(useStore.getState().setError)}>
              <GitPullRequest size={14} />
              PR #{openPr.number}
            </button>
          )}
          {canFinish && (
            <button className="ghost" disabled={blocked || state.dirty > 0} title={state.dirty > 0 ? "먼저 커밋하세요" : `${state.base}에 커밋 ${state.toBase}개`} onClick={() => void finish()}>
              <GitMerge size={14} />
              병합
            </button>
          )}
        </div>
      )}
      {said && <div className="muted small ellipsis" title={said}>{said}</div>}
    </div>
  );
}

/**
 * The change rows: the status letter, the file name, then its folder; 비교 and 열기 cover the row's end on hover.
 * `against`: the 브랜치 전체 list, compared with where the branch left the base instead of HEAD. Without it (작업 중)
 * the list is Orca's source control (docs/features/worktrees/commit-push.md "스테이징"): 스테이징됨 and 변경, each
 * row with 내리기 or 올리기 / 버리기, each heading with the same for all its files; `onChanged` reads it all again.
 */
function Changes({ path, files, err, against, onChanged }: { path: string; files: FileChange[] | null; err: string; against?: string; onChanged?: () => void }) {
  const editor = useStore((s) => s.editor);
  const openEditor = useStore((s) => s.openEditor);
  const [busy, setBusy] = useState(false);

  const act = async (what: "stage" | "unstage" | "discard", list: FileChange[]) => {
    if (!list.length || busy) return;
    if (what === "discard") {
      const ok = await ask({
        title: list.length === 1 ? `${splitPath(list[0].path).name}의 변경을 버릴까요?` : `변경 ${list.length}개를 버릴까요?`,
        body: "추적하는 파일은 스테이징된 내용(없으면 마지막 커밋)으로 돌아가요. 새 파일은 휴지통으로 가요. 스테이징된 것은 그대로예요.",
        list: list.map((f) => f.path),
        confirm: "버리기",
        danger: true,
      });
      if (!ok) return;
    }
    setBusy(true);
    try {
      await ipc.gitFiles(path, what, list.map((f) => f.path));
    } catch (e) {
      useStore.getState().setError(String(e));
    } finally {
      setBusy(false);
      onChanged?.();
    }
  };

  const row = (f: FileChange, side: "staged" | "work" | null) => {
    const c = changeCode(f.code);
    const { name, dir } = splitPath(f.path);
    const diff = (pin = false) => openEditor({ base: path, rel: f.path, diff: true, ...(against ? { against } : {}) }, pin);
    const button = (title: string, icon: ReactNode, onClick: () => void) => (
      <button
        className="icon"
        title={title}
        aria-label={title}
        disabled={busy}
        onClick={(e) => {
          e.stopPropagation();
          onClick();
        }}
      >
        {icon}
      </button>
    );
    return (
      <div
        key={`${side ?? ""}:${f.path}`}
        className="change-row"
        data-selected={(editor?.base === path && editor.rel === f.path) || undefined}
        title={`${f.path}\n눌러서 ${against ? "기준 브랜치와" : "HEAD와"} 비교`}
        onClick={() => diff()}
        onDoubleClick={() => diff(true)}
      >
        <span className="chg-code" data-kind={c.kind} title={c.label}>{c.letter}</span>
        <FileIcon className="chg-icon" path={name} />
        <span className="chg-name ellipsis">{name}</span>
        {dir && <span className="chg-dir ellipsis">{dir}</span>}
        <span className="row-acts" onDoubleClick={(e) => e.stopPropagation()}>
          {button("비교", <GitCompare size={14} />, () => diff())}
          {c.kind !== "del" && button("열기", <FileText size={14} />, () => openEditor({ base: path, rel: f.path, diff: false }))}
          {side === "work" && c.kind !== "conflict" && button("버리기", <RotateCcw size={14} />, () => void act("discard", [f]))}
          {side === "work" && button(c.kind === "conflict" ? "해결됨으로 올리기" : "올리기", <Plus size={14} />, () => void act("stage", [f]))}
          {side === "staged" && button("내리기", <Minus size={14} />, () => void act("unstage", [f]))}
        </span>
      </div>
    );
  };

  const head = (title: string, list: FileChange[], acts: ReactNode) => (
    <div className="chg-head">
      <span className="ellipsis">{title}</span>
      <span className="chg-count">{list.length}</span>
      <span className="spacer" />
      {acts}
    </div>
  );
  const headButton = (title: string, icon: ReactNode, onClick: () => void) => (
    <button className="icon" title={title} aria-label={title} disabled={busy} onClick={onClick}>
      {icon}
    </button>
  );

  const split = files && !against && onChanged ? splitStaged(files) : null;
  // a conflict can't be put back to anything: 모두 버리기 leaves those
  const discardable = split ? split.work.filter((f) => changeCode(f.code).kind !== "conflict") : [];

  return (
    <div className="changes">
      {err && <div className="err small wrap changes-err">{err}</div>}
      {files && !files.length && !err && <div className="rp-empty">바뀐 파일이 없어요</div>}
      {split ? (
        <>
          {split.staged.length > 0 && head("스테이징됨", split.staged, headButton("모두 내리기", <Minus size={14} />, () => void act("unstage", split.staged)))}
          {split.staged.map((f) => row(f, "staged"))}
          {split.work.length > 0 &&
            head(
              "변경",
              split.work,
              <>
                {discardable.length > 0 && headButton("모두 버리기", <RotateCcw size={14} />, () => void act("discard", discardable))}
                {headButton("모두 올리기", <Plus size={14} />, () => void act("stage", split.work))}
              </>,
            )}
          {split.work.map((f) => row(f, "work"))}
        </>
      ) : (
        files?.map((f) => row(f, null))
      )}
    </div>
  );
}
