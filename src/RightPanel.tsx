import { createContext, useContext, useEffect, useRef, useState } from "react";
import { ipc } from "./ipc";
import { SYSTEM_ROOT, useStore } from "./store";
import { MD_MIME } from "./LibraryPanel";
import { VIEW_MIME, viewKind } from "./nodes/ViewBlock";
import { ArrowUp, CaretIcon, File, Files, FileText, Folder, FolderOpen, GitBranch, GitCompare, GitMerge, GitPullRequest, ListCollapse, RefreshIcon } from "./icons";
import { samePath } from "./attention";
import { isImeComposing } from "./ime";
import { changeCode, parseRightTab, RIGHT_TAB_KEY, splitPath, type RightTab } from "./rightPanelModel";
import type { AgentStatus, GitState, MergeMode } from "./types";

export const DRAG_MIME = "application/x-maestro-path";

type FileChange = { code: string; path: string };

const POLL_MS = 4000;

/** Bumped to read every open folder of the file tree again (`useTreeTick`); open folders stay open. */
const TreeTick = createContext(0);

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
  const base = wt?.path ?? repo?.root ?? null;
  const changes = useChanges(repo ? base : null, wt?.status, visible, tab === "changes");
  // 작업 중 (what isn't committed, against HEAD) or 브랜치 전체 (everything since the branch left the base)
  const [range, setRange] = useState<"work" | "branch">("work");
  const onChanges = visible && tab === "changes";
  const git = useGitState(repo?.root ?? null, repo ? base : null, changes.files, onChanges);
  const whole = useBranchChanges(repo?.root ?? null, repo ? base : null, changes.files, onChanges && range === "branch");
  useEffect(() => setRange("work"), [base]);
  const [tick, bump] = useTreeTick(repo ? base : null, wt?.status, visible, tab === "files");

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
        <span className="spacer" />
        {tab === "files" ? (
          <>
            <button className="icon rp-act" title="새로고침" aria-label="파일 새로고침" onClick={bump}>
              <RefreshIcon />
            </button>
            <button className="icon rp-act" title="모두 접기" aria-label="모두 접기" onClick={() => setTreeKey((k) => k + 1)}>
              <ListCollapse size={14} />
            </button>
          </>
        ) : (
          <button className="icon rp-act" title="새로고침" aria-label="새로고침" onClick={() => changes.refresh(true)}>
            <RefreshIcon />
          </button>
        )}
      </div>
      <div className="rp-source" title={base}>
        {wt ? <GitBranch size={12} /> : <Folder size={12} />}
        <span className="ellipsis">{wt ? wt.branch : `${repo.name} · 원본`}</span>
      </div>
      {/* both stay mounted, so the open folders survive a look at the changes */}
      <div className="rp-body" hidden={tab !== "files"}>
        <TreeTick.Provider value={tick}>
          <Tree key={`${base}#${treeKey}`} base={base} rel="" depth={0} />
        </TreeTick.Provider>
      </div>
      {tab === "changes" && git.state?.mergeBase && (
        <div className="seg chg-range">
          <button data-on={range === "work" || undefined} onClick={() => setRange("work")}>작업 중</button>
          <button data-on={range === "branch" || undefined} onClick={() => setRange("branch")}>브랜치 전체</button>
        </div>
      )}
      <div className="rp-body" hidden={tab !== "changes"}>
        {range === "branch" && git.state?.mergeBase ? (
          <Changes path={base} files={whole.files} err={whole.err} against={whole.mergeBase ?? undefined} />
        ) : (
          <Changes path={base} files={changes.files} err={changes.err} />
        )}
      </div>
      {tab === "changes" && git.state && (
        <GitBar
          root={repo.root}
          path={base}
          state={git.state}
          worker={!!wt && !samePath(wt.path, repo.root)}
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

type Entry = { name: string; isDir: boolean };
const sameList = (a: Entry[] | null, b: Entry[]) => !!a && a.length === b.length && a.every((x, i) => x.name === b[i].name && x.isDir === b[i].isDir);

function Tree({ base, rel, depth }: { base: string; rel: string; depth: number }) {
  const [items, setItems] = useState<Entry[] | null>(null);
  const [err, setErr] = useState("");
  const tick = useContext(TreeTick);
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
      {items.map((it) => (
        <TreeItem key={it.name} base={base} rel={rel ? `${rel}/${it.name}` : it.name} name={it.name} isDir={it.isDir} depth={depth} />
      ))}
    </>
  );
}

function TreeItem({ base, rel, name, isDir, depth }: { base: string; rel: string; name: string; isDir: boolean; depth: number }) {
  const [open, setOpen] = useState(false);
  const editor = useStore((s) => s.editor);
  const openEditor = useStore((s) => s.openEditor);
  return (
    <>
      <div
        className="tree-row"
        style={{ paddingLeft: 8 + depth * 12 }}
        draggable
        data-selected={(!isDir && editor?.base === base && editor.rel === rel) || undefined}
        title={rel}
        // while a file is dragged, the places that take it light up (styles.css: data-dragging)
        onDragEnd={() => delete document.documentElement.dataset.dragging}
        onDragStart={(e) => {
          // (the canvas lights up for what it can take as a block: a Markdown file, or an image or page to show)
          document.documentElement.dataset.dragging = /\.md$/i.test(rel) || viewKind(rel) ? "file md" : "file";
          e.dataTransfer.setData(DRAG_MIME, rel);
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
          requestAnimationFrame(() => chip.remove());
        }}
        // a click previews the file in the reusable tab, a double click keeps its tab (VS Code)
        onClick={() => (isDir ? setOpen(!open) : openEditor({ base, rel, diff: false }))}
        onDoubleClick={() => !isDir && openEditor({ base, rel, diff: false }, true)}
      >
        <span className="tree-caret caret" data-open={open || undefined}>{isDir && <CaretIcon size={12} />}</span>
        <TreeIcon kind={!isDir ? "file" : open ? "open" : "folder"} />
        <span className={isDir ? "tree-dir" : ""}>{name}</span>
      </div>
      {isDir && open && <Tree base={base} rel={rel} depth={depth + 1} />}
    </>
  );
}

// the file tree's 14px Lucide icons, like the panel head and the source line
const TREE_ICONS = { file: File, folder: Folder, open: FolderOpen };

function TreeIcon({ kind }: { kind: keyof typeof TREE_ICONS }) {
  const I = TREE_ICONS[kind];
  return <I className="tree-icon" data-kind={kind} size={14} />;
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
 * Under the changes: commit everything not committed (a message, Enter), push the branch, and for a worker, hand
 * its work in (a merge request, or a PR in PR mode) without a Lead: the card comes up on the agent's own screen.
 * Each shows only when it has something to do.
 */
function GitBar({ root, path, state, worker, onDone }: { root: string; path: string; state: GitState; worker: boolean; onDone: () => void }) {
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState<"" | "commit" | "push" | "merge">("");
  const [said, setSaid] = useState("");
  const [mode, setMode] = useState<MergeMode>("local");
  useEffect(() => {
    let live = true;
    ipc.projectMergeMode(root).then((m) => live && setMode(m), () => {});
    return () => void (live = false);
  }, [root]);
  useEffect(() => setSaid(""), [path]);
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
  const push = () => run("push", () => ipc.gitPush(path));
  const finish = () =>
    run("merge", async () => {
      await ipc.requestMerge(root, path);
      // the card is on the agent's own screen
      useStore.getState().select(path, true);
      return mode === "pr" ? "PR 카드를 올렸어요" : "병합 카드를 올렸어요";
    });
  const canPush = !!state.branch && !!state.remote && (state.ahead > 0 || !state.upstream) && state.behind === 0;
  const canFinish = worker && state.toBase > 0;
  if (!state.dirty && !canPush && !canFinish && !said && !state.busy && !state.behind) return null;
  const blocked = !!state.busy || !!busy;

  return (
    <div className="git-bar">
      {state.busy && <div className="muted small">git {state.busy} 진행 중</div>}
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
      {(canPush || canFinish || state.behind > 0) && (
        <div className="git-acts">
          {state.branch && state.remote && (
            <button
              disabled={blocked || !canPush}
              title={state.behind > 0 ? `${state.upstream}에 여기 없는 커밋이 ${state.behind}개 있어요` : `${state.remote}/${state.branch}`}
              onClick={() => void push()}
            >
              <ArrowUp size={14} />
              {busy === "push" ? "푸시 중…" : state.ahead > 0 ? `푸시 ${state.ahead}` : "푸시"}
            </button>
          )}
          {canFinish && (
            <button disabled={blocked || state.dirty > 0} title={state.dirty > 0 ? "먼저 커밋하세요" : `${state.base}에 커밋 ${state.toBase}개`} onClick={() => void finish()}>
              {mode === "pr" ? <GitPullRequest size={14} /> : <GitMerge size={14} />}
              {mode === "pr" ? "PR 만들기" : "병합"}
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
 * `against`: the 브랜치 전체 list, compared with where the branch left the base instead of HEAD.
 */
function Changes({ path, files, err, against }: { path: string; files: FileChange[] | null; err: string; against?: string }) {
  const editor = useStore((s) => s.editor);
  const openEditor = useStore((s) => s.openEditor);

  return (
    <div className="changes">
      {err && <div className="err small wrap changes-err">{err}</div>}
      {files && !files.length && !err && <div className="rp-empty">바뀐 파일이 없어요</div>}
      {files?.map((f) => {
        const c = changeCode(f.code);
        const { name, dir } = splitPath(f.path);
        const diff = (pin = false) => openEditor({ base: path, rel: f.path, diff: true, ...(against ? { against } : {}) }, pin);
        return (
          <div
            key={f.path}
            className="change-row"
            data-selected={(editor?.base === path && editor.rel === f.path) || undefined}
            title={`${f.path}\n눌러서 ${against ? "기준 브랜치와" : "HEAD와"} 비교`}
            onClick={() => diff()}
            onDoubleClick={() => diff(true)}
          >
            <span className="chg-code" data-kind={c.kind} title={c.label}>{c.letter}</span>
            <span className="chg-name ellipsis">{name}</span>
            {dir && <span className="chg-dir ellipsis">{dir}</span>}
            <span className="row-acts" onDoubleClick={(e) => e.stopPropagation()}>
              <button
                className="icon"
                title="비교"
                aria-label="비교"
                onClick={(e) => {
                  e.stopPropagation();
                  diff();
                }}
              >
                <GitCompare size={14} />
              </button>
              {c.kind !== "del" && (
                <button
                  className="icon"
                  title="열기"
                  aria-label="열기"
                  onClick={(e) => {
                    e.stopPropagation();
                    openEditor({ base: path, rel: f.path, diff: false });
                  }}
                >
                  <FileText size={14} />
                </button>
              )}
            </span>
          </div>
        );
      })}
    </div>
  );
}
