import { useEffect, useMemo, useRef, useState } from "react";
import { useTaskOpen } from "./TaskSide";
import { TaskHandOff } from "./TaskHandOff";
import { NewIssue } from "./NewIssue";
import { showUtil } from "./termList";
import { ipc } from "./ipc";
import { isImeComposing } from "./ime";
import { useAttention, useStore, type Worktree } from "./store";
import { CircleDot, ExternalLink, GitPullRequest, ListChecks, ListFilter, Play, Plus, RefreshIcon, Search, X } from "./icons";
import { openMenu, type MenuItem } from "./ui/Menu";
import { agentLabel } from "./agents";
import { useChatAsks } from "./chatAsks";
import { useAsked } from "./asked";
import { lookOf } from "./taskLook";
import { AgentTasks } from "./AgentTasks";
import { writeMain } from "./taskOpen";
import { useAgentTaskFiles, wantTasks } from "./agentTaskStore";
import {
  boardRows,
  mainOfIssue,
  mainWord,
  type MainRow,
  filterChips,
  filterStates,
  mergeLabels,
  migrateQuery,
  parseQuery,
  queryText,
  peopleOf,
  pickAll,
  who,
  prsBySlug,
  stateWord,
  subParts,
  taskPr,
  taskWorktree,
  turnOf,
  TURNS,
  type AgentLook,
  type BoardRow,
  type QueryParts,
  type TaskKind,
  type TaskLabel,
  type TaskPr,
  type TaskQuery,
  type TaskRow,
  type FilterChip,
} from "./tasksModel";

/**
 * 작업 (docs/features/ui/tasks-board.md): the projects' GitHub issues or PRs, read through the user's `gh` (tasks.rs),
 * grouped by whose move each is: the user's (an agent asks, its PR's CI failed or it is ready to review), an agent's
 * (it works, its CI runs), nobody's yet, done. A row's agent is the worktree started for it (its description is the
 * row's URL, or its branch `issue-N` / the PR's). 시작 makes one with the default agent (설정 > 에이전트) whose first
 * message is the issue or PR; issues picked together go one by one, or to their project's Lead, which splits them
 * into workers. Nothing here writes to GitHub.
 */

/** what the board shows besides the query: a project (or all), and as a list or as columns (칸반) */
type Prefs = TaskQuery & { project: string; view: "list" | "board"; tab: "task" | "gh" };
const PREFS = "maestro.tasks";
const DEF: Prefs = { kind: "issue", state: "open", search: "", author: "", assignee: "", labels: [], project: "", view: "list", tab: "task" };
const readPrefs = (): Prefs => {
  try {
    const p: Prefs = { ...DEF, ...migrateQuery(JSON.parse(localStorage.getItem(PREFS) ?? "{}")) };
    // filters once typed as a search (label:bug) read as the filters they are
    const { kind: _kind, ...parts } = parseQuery(queryText(p));
    return { ...p, ...parts };
  } catch {
    return DEF;
  }
};

export function TasksBoard() {
  const repos = useStore((s) => s.repos);
  const setError = useStore((s) => s.setError);
  const [prefs, setPrefsState] = useState(readPrefs);
  const setPrefs = (p: Partial<Prefs>) =>
    setPrefsState((was) => {
      const next = { ...was, ...p };
      try {
        localStorage.setItem(PREFS, JSON.stringify(next));
      } catch {}
      return next;
    });
  // a chat's task block asked for its project: the 작업 tab on that project (once)
  const show = useAgentTaskFiles((s) => s.show);
  useEffect(() => {
    if (show === null) return;
    setPrefs({ project: show, tab: "task" });
    useAgentTaskFiles.setState({ show: null });
  }, [show]);
  // the search box's text, the filters spelled out GitHub style (is:open label:bug …); it applies on Enter
  const [typed, setTyped] = useState(() => queryText(prefs));
  /** the filters changed (from the 필터 menu): the search box says them at once */
  const applyFilters = (patch: Partial<QueryParts>) => {
    setPrefs(patch);
    setTyped(queryText({ ...prefs, ...patch }));
  };
  /** the search box's words as the filters (and the kind, for is:issue / is:pr); Enter also writes them back tidy */
  const applyTyped = (tidy: boolean) => {
    const { kind, ...parts } = parseQuery(typed);
    if (queryText(parts) !== queryText(prefs) || (kind && kind !== prefs.kind)) setPrefs({ ...parts, ...(kind ? { kind } : {}) });
    if (tidy) setTyped(queryText(parts));
  };
  // typed (or deleted) words apply by themselves once the typing stops, so the filters always say what the box says
  const applyRef = useRef(applyTyped);
  applyRef.current = applyTyped;
  useEffect(() => {
    const t = window.setTimeout(() => applyRef.current(false), 600);
    return () => window.clearTimeout(t);
  }, [typed]);
  // a project that left the list falls back to all of them
  const project = repos.some((r) => r.root === prefs.project) ? prefs.project : "";
  const roots = useMemo(() => (project ? [project] : repos.map((r) => r.root)), [project, repos]);

  const [rows, setRows] = useState<BoardRow[] | null>(null);
  // each repo's recent PRs (what the started rows came to)
  const [prs, setPrs] = useState<Record<string, TaskPr[]>>({});
  // the projects that couldn't be read, and why
  const [failed, setFailed] = useState<Array<{ name: string; why: string }>>([]);
  // the slug of each project read (a row's PR is found by it)
  const [slugs, setSlugs] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(false);
  const run = useRef(0);
  const tasksTab = prefs.tab === "task";
  const load = () => {
    // the 작업 tab reads agents' tasks itself (AgentTasks.tsx)
    if (tasksTab) return;
    const n = ++run.current;
    setLoading(true);
    const q: TaskQuery = { kind: prefs.kind, state: prefs.state, search: prefs.search, author: prefs.author, assignee: prefs.assignee, labels: prefs.labels };
    void Promise.all(
      roots.map((root) =>
        ipc.taskList(root, q).then(
          (l) => ({ root, ...l, why: "" }),
          (e) => ({ root, slug: "", rows: [] as TaskRow[], prs: [] as TaskPr[], why: String(e) }),
        ),
      ),
    ).then((lists) => {
      if (n !== run.current) return;
      setRows(boardRows(lists.filter((l) => !l.why)));
      setPrs(prsBySlug(lists.filter((l) => !l.why)));
      setSlugs((was) => ({ ...was, ...Object.fromEntries(lists.filter((l) => l.slug).map((l) => [l.root, l.slug])) }));
      setFailed(lists.filter((l) => l.why).map((l) => ({ name: repos.find((r) => r.root === l.root)?.name ?? l.root, why: l.why.split("\n")[0] })));
      setLoading(false);
    });
  };
  useEffect(load, [roots, tasksTab, prefs.kind, prefs.state, prefs.search, prefs.author, prefs.assignee, prefs.labels.join("\n")]);
  // the repos' labels (the 라벨 filter's choices), read once per set of projects
  const [labelChoices, setLabelChoices] = useState<TaskLabel[]>([]);
  useEffect(() => {
    let live = true;
    void Promise.all(roots.map((root) => ipc.taskLabels(root).catch(() => [] as TaskLabel[]))).then((lists) => live && setLabelChoices(mergeLabels(lists)));
    return () => {
      live = false;
    };
  }, [roots]);
  // everyone seen in this view's rows, for the 작성자 and 담당자 choices (kept while filtering narrows the rows)
  const seenRows = useRef<TaskRow[]>([]);
  useEffect(() => {
    if (rows) seenRows.current = [...rows, ...seenRows.current].slice(0, 1000);
  }, [rows]);

  /** 필터: 상태, 작성자, 라벨, 담당자, each opening its choices in its place; 라벨 stays open to pick several. */
  const chips = filterChips(prefs);
  const dropChip = (c: FilterChip) =>
    applyFilters(c.key === "state" ? { state: "open" } : c.key === "label" ? { labels: prefs.labels.filter((l) => l !== c.value) } : { [c.key]: "" });
  const openFilters = (at: Element) => {
    const people = (which: "author" | "assignee") => {
      const now = prefs[which];
      const items: MenuItem[] = [
        { label: "모두", checked: !now, onSelect: () => applyFilters({ [which]: "" }) },
        ...peopleOf(seenRows.current, which, now).map((p): MenuItem => ({ label: who(p), checked: now === p, onSelect: () => applyFilters({ [which]: now === p ? "" : p }) })),
      ];
      openMenu(at, items, { minWidth: 240 });
    };
    const labelMenu = (chosen: string[]) => {
      const all = mergeLabels([labelChoices, chosen.map((name) => ({ name, color: "" }))]);
      const items: MenuItem[] = all.length
        ? all.map((l) => ({
            label: l.name,
            icon: <i className="menu-dot" style={{ background: l.color ? `#${l.color}` : undefined }} data-none={!l.color || undefined} />,
            checked: chosen.includes(l.name),
            onSelect: () => {
              const next = chosen.includes(l.name) ? chosen.filter((x) => x !== l.name) : [...chosen, l.name];
              applyFilters({ labels: next });
              requestAnimationFrame(() => at.isConnected && labelMenu(next));
            },
          }))
        : [{ label: "라벨이 없어요", disabled: true, onSelect: () => {} }];
      openMenu(at, items, { minWidth: 240 });
    };
    openMenu(
      at,
      [
        {
          label: "상태",
          hint: filterStates(prefs.kind).find(([id]) => id === prefs.state)?.[1] ?? "열림",
          more: true,
          onSelect: () => openMenu(at, filterStates(prefs.kind).map(([id, label]) => ({ label, checked: prefs.state === id, onSelect: () => applyFilters({ state: id }) })), { minWidth: 240 }),
        },
        { label: "작성자", hint: prefs.author ? who(prefs.author) : undefined, more: true, onSelect: () => people("author") },
        { label: "라벨", hint: prefs.labels.join(", ") || undefined, more: true, onSelect: () => labelMenu(prefs.labels) },
        { label: "담당자", hint: prefs.assignee ? who(prefs.assignee) : undefined, more: true, onSelect: () => people("assignee") },
        "sep",
        { label: "모든 필터 지우기", disabled: !chips.length, onSelect: () => applyFilters({ state: "open", author: "", assignee: "", labels: [] }) },
      ],
      { minWidth: 240 },
    );
  };

  // read again every 2 minutes while the window is seen: a PR an agent opened, its CI, shows without a click
  const loadRef = useRef(load);
  loadRef.current = load;
  useEffect(() => {
    const t = setInterval(() => !document.hidden && loadRef.current(), 120_000);
    return () => clearInterval(t);
  }, []);

  // the issues picked (their URLs), started together
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const togglePick = (url: string) =>
    setPicked((was) => {
      const next = new Set(was);
      if (!next.delete(url)) next.add(url);
      return next;
    });
  // a picked row that left the list (reloaded, filtered) isn't picked any more
  const pickedRows = (rows ?? []).filter((r) => picked.has(r.url));

  // 시작: the window for one project's rows at a time (picked across projects: one after another)
  const [handing, setHanding] = useState<BoardRow[][]>([]);
  const handOff = (list: BoardRow[]) => {
    const byRoot = new Map<string, BoardRow[]>();
    for (const r of list) byRoot.set(r.root, [...(byRoot.get(r.root) ?? []), r]);
    setHanding([...byRoot.values()]);
  };

  // where each row stands: the agent on it (the store's worktrees, its waits and questions) and its PR
  const worktrees = useStore((s) => s.worktrees);
  const attention = useAttention();
  const asks = useChatAsks((s) => s.byAgent);
  const asked = useAsked((s) => s.list);
  const select = useStore((s) => s.select);
  // an issue handed to an agent or shared from a task: its main, shown on the issue's row (the same task, one row)
  useEffect(() => {
    if (prefs.kind !== "issue") return;
    const releases = roots.map((r) => wantTasks(r));
    return () => releases.forEach((f) => f());
  }, [roots, prefs.kind]);
  const taskFiles = useAgentTaskFiles((s) => s.byRoot);
  const linked = useMemo(() => Object.values(taskFiles).flat(), [taskFiles]);
  const groups = useMemo(() => {
    const slugOf = (root: string) => slugs[root];
    const view = (rows ?? []).map((r) => {
      const wt = taskWorktree(r, prefs.kind, worktrees, slugOf);
      const rowPr = taskPr(r, prefs.kind, wt, prs[r.slug] ?? []);
      const look = wt ? lookOf(wt, attention, asks, asked) : null;
      return { r, wt, pr: rowPr, turn: turnOf(r, !!wt, look, rowPr), at: look?.at, main: prefs.kind === "issue" ? mainOfIssue(linked, r.url) : undefined };
    });
    return TURNS.map(([turn, label]) => ({ turn, label, items: view.filter((v) => v.turn.turn === turn) }));
  }, [rows, prs, slugs, worktrees, attention, asks, asked, prefs.kind, linked]);
  /** the linked main's line on an issue row: its state and subs, the subs listed on hover */
  const mainPart = (v: { main?: MainRow }) =>
    v.main && (
      <span className="tasks-main-link" title={["작업 " + v.main.title, ...v.main.subs.map((s) => `${s.done ? "☑" : "☐"} ${s.line}`)].join("\n")}>
        <ListChecks size={12} />
        {mainWord(v.main)}
      </span>
    );
  type Item = (typeof groups)[number]["items"][number];

  // the row read in full in the 유틸 panel (TaskSide.tsx); while the board is on screen the panel shows that only
  const openUrl = useTaskOpen((s) => s.row?.url ?? "");
  const openItem = openUrl ? groups.flatMap((g) => g.items).find((v) => v.r.url === openUrl) : undefined;
  useEffect(() => {
    useTaskOpen.setState({ board: true });
    return () => useTaskOpen.setState({ board: false });
  }, []);
  useEffect(() => {
    if (useTaskOpen.getState().kind !== prefs.kind) useTaskOpen.setState({ kind: prefs.kind, row: null, extra: null });
  }, [prefs.kind]);
  useEffect(() => useTaskOpen.setState({ tab: prefs.tab }), [prefs.tab]);
  /** a click on a row opens it in the panel (again: closes it), except on its buttons and its pick box */
  const openRow = (v: Item) => {
    if (openUrl === v.r.url) return useTaskOpen.setState({ row: null, extra: null });
    useTaskOpen.setState({ kind: prefs.kind, row: v.r });
    showUtil();
  };
  const openFrom = (e: React.MouseEvent, v: Item) => {
    if (!(e.target as Element).closest("button, input, a, .tasks-label")) openRow(v);
  };
  const board = prefs.view === "board";

  // a row's pieces, the same in the list, on a card and in the side view
  const labelsOf = (r: TaskRow) =>
    r.labels.length > 0 && (
      <span className="tasks-labels">
        {r.labels.map((l) => (
          <span key={l.name} className="tasks-label" title={l.name} style={{ "--label": `#${l.color || "888888"}` } as React.CSSProperties}>
            <span>{l.name}</span>
          </span>
        ))}
      </span>
    );
  const turnParts = ({ turn, wt }: Item) => (
    <>
      {turn.word && turn.turn !== "done" && (
        <span className="tasks-turn" data-tone={turn.tone}>
          {turn.word}
        </span>
      )}
      {turn.detail && <span title={turn.detail}>{turn.detail}</span>}
      {turn.turn !== "todo" && turn.turn !== "done" && wt && <span title={wt.path}>{agentLabel(wt.adapterId) || wt.name}</span>}
    </>
  );
  const pickBox = ({ r, turn }: Item) =>
    turn.turn === "todo" && !pr && r.state === "OPEN" && <input type="checkbox" aria-label={`#${r.number} 고르기`} checked={picked.has(r.url)} onChange={() => togglePick(r.url)} />;
  const actsOf = ({ r, wt, pr: rowPr, turn, at }: Item) => (
    <>
      <button className="icon" title="브라우저에서 열기" aria-label="브라우저에서 열기" onClick={() => void ipc.openLink(r.url).catch(setError)}>
        <ExternalLink size={14} />
      </button>
      {turn.act === "start" && (
        <button className="sys-btn tasks-start" onClick={() => handOff([r])}>
          <Play size={12} />
          시작
        </button>
      )}
      {(turn.act === "answer" || turn.act === "open") && (at || wt) && (
        <button className={turn.act === "answer" ? "sys-btn tasks-start primary" : "sys-btn tasks-start"} onClick={() => select((at ?? wt?.path)!, true)}>
          {turn.act === "answer" ? "답하기" : "열기"}
        </button>
      )}
      {turn.act === "pr" && rowPr && (
        <button className="sys-btn tasks-start" onClick={() => void ipc.openLink(rowPr.url).catch(setError)}>
          PR 보기
        </button>
      )}
    </>
  );
  // the panel's view of the open row kept current: its latest data, its agent's state, its buttons (drawn there)
  useEffect(() => {
    if (!openItem) return void (useTaskOpen.getState().extra && useTaskOpen.setState({ extra: null }));
    useTaskOpen.setState({
      row: openItem.r,
      extra: (
        <>
          {openItem.turn.turn !== "todo" && openItem.turn.turn !== "done" && <div className="tasks-sub">{turnParts(openItem)}</div>}
          <div className="tasks-acts">{actsOf(openItem)}</div>
        </>
      ),
    });
  });
  const groupHead = (g: (typeof groups)[number]) => (
    <h3 className="tasks-group-head">
      {/* 모두 고르기: every issue nobody took, in the pick lane over theirs (filter by a label, pick all, hand them to the Lead) */}
      <span className="tasks-pick">{g.turn === "todo" && !pr && <PickAll urls={g.items.filter((v) => v.r.state === "OPEN").map((v) => v.r.url)} picked={picked} onChange={setPicked} />}</span>
      <span className="tasks-group-dot" />
      {g.label}
      <span className="tasks-group-count">{g.items.length}</span>
    </h3>
  );

  // 새 이슈: written in the app; once made the list reads again (an issue list), and 만들고 시작 opens 시작 on it
  const [writing, setWriting] = useState(false);
  const made = (row: BoardRow, start: boolean) => {
    if (prefs.kind === "pr") setPrefs({ kind: "issue" });
    else load();
    if (start) handOff([row]);
  };
  const now = Date.now();
  const pr = prefs.kind === "pr";

  return (
    <div className="system tasks">
      <header className="system-head">
        <h2>작업</h2>
        <span className="seg" role="radiogroup" aria-label="종류">
          <button type="button" role="radio" aria-checked={tasksTab} data-on={tasksTab || undefined} onClick={() => setPrefs({ tab: "task" })}>작업</button>
          <button type="button" role="radio" aria-checked={!tasksTab && !pr} data-on={(!tasksTab && !pr) || undefined} onClick={() => setPrefs({ tab: "gh", kind: "issue" })}>이슈</button>
          <button type="button" role="radio" aria-checked={!tasksTab && pr} data-on={(!tasksTab && pr) || undefined} onClick={() => setPrefs({ tab: "gh", kind: "pr" })}>PR</button>
        </span>
        <select className="tasks-project" value={project} aria-label="프로젝트" onChange={(e) => setPrefs({ project: e.target.value })}>
          <option value="">모든 프로젝트</option>
          {repos.map((r) => (
            <option key={r.root} value={r.root}>
              {r.name}
            </option>
          ))}
        </select>
        <span className="spacer" />
        <span className="seg" role="radiogroup" aria-label="보기">
          <button type="button" role="radio" aria-checked={!board} data-on={!board || undefined} onClick={() => setPrefs({ view: "list" })}>목록</button>
          <button type="button" role="radio" aria-checked={board} data-on={board || undefined} onClick={() => setPrefs({ view: "board" })}>칸반</button>
        </span>
        <button
          className="icon"
          title={tasksTab ? "새 작업" : "새 이슈"}
          aria-label={tasksTab ? "새 작업" : "새 이슈"}
          disabled={!repos.length}
          onClick={() => (tasksTab ? writeMain({ root: project || repos[0].root, agent: "" }) : setWriting(true))}
        >
          <Plus size={14} />
        </button>
        <button className="icon" title="다시 읽기" aria-label="다시 읽기" disabled={loading || tasksTab} onClick={load}>
          <RefreshIcon />
        </button>
      </header>
      {/* the filters as GitHub search words: the menu writes them here, words typed here set the menu's ✓ */}
      {!tasksTab && <div className="tasks-query">
        <button className="sys-btn tasks-filter" aria-haspopup="menu" onClick={(e) => openFilters(e.currentTarget)}>
          <ListFilter size={14} />
          필터
          {chips.length > 0 && <span className="tasks-filter-count">{chips.length}</span>}
        </button>
        <div className="search-box tasks-search">
          <Search size={14} className="search-glass" />
          <input
            value={typed}
            placeholder="검색 · Enter"
            aria-label="필터와 검색"
            spellCheck={false}
            onChange={(e) => setTyped(e.target.value)}
            onKeyDown={(e) => {
              if (isImeComposing(e)) return;
              if (e.key === "Enter") applyTyped(true);
              // Esc: back to what is applied
              if (e.key === "Escape") setTyped(queryText(prefs));
            }}
          />
          {typed && (
            <button
              className="icon"
              title="모두 지우기"
              aria-label="모두 지우기"
              onClick={() => setTyped("")}
            >
              <X size={12} />
            </button>
          )}
        </div>
      </div>}
      {/* the filters set, as before: each with its ✕ (the box above loses that word too) */}
      {!tasksTab && chips.length > 0 && (
        <div className="tasks-chips">
          {chips.map((c) => (
            <span key={`${c.key}:${c.value}`} className="tasks-chip">
              <span className="muted">{c.label}:</span>
              <b>{c.value}</b>
              <button className="icon" title="이 필터 지우기" aria-label={`${c.label} ${c.value} 필터 지우기`} onClick={() => dropChip(c)}>
                <X size={12} />
              </button>
            </span>
          ))}
        </div>
      )}
      <div className="tasks-split">
        <div className="system-body tasks-body" data-view={board ? "board" : "list"}>
          {tasksTab ? <AgentTasks roots={roots} board={board} /> : <>
          {/* one project: why it couldn't be read; all of them: how many weren't (often not on GitHub at all), the why on hover */}
          {project
            ? failed.map((f) => (
                <p key={f.name} className="tasks-failed">
                  {f.why}
                </p>
              ))
            : failed.length > 0 && (
                <p className="tasks-failed muted" title={failed.map((f) => `${f.name}: ${f.why}`).join("\n")}>
                  읽지 못한 프로젝트 {failed.length}개
                </p>
              )}
          {rows === null ? (
            <p className="muted tasks-empty">읽는 중…</p>
          ) : !rows.length ? (
            <p className="muted tasks-empty">{loading ? "읽는 중…" : pr ? "PR이 없어요" : "이슈가 없어요"}</p>
          ) : board ? (
            // 칸반: the same groups as columns, all four always; a card moves when its agent does, never by a drag
            <div className="tasks-board" data-loading={loading || undefined}>
              {groups
                .map((g) => (
                  <section key={g.turn} className="tasks-col tasks-group" data-turn={g.turn}>
                    {groupHead(g)}
                    <div className="tasks-cards" role="list">
                      {g.items.map((v) => (
                        <div
                          key={v.r.url}
                          className="tasks-card"
                          role="listitem"
                          tabIndex={0}
                          data-state={v.r.state.toLowerCase()}
                          data-picked={picked.has(v.r.url) || undefined}
                          data-open={openUrl === v.r.url || undefined}
                          onClick={(e) => openFrom(e, v)}
                          onKeyDown={(e) => e.key === "Enter" && e.target === e.currentTarget && openRow(v)}
                        >
                          <div className="tasks-card-top">
                            {pickBox(v)}
                            <span className="tasks-kind" title={stateWord(v.r)}>{pr ? <GitPullRequest size={14} /> : <CircleDot size={14} />}</span>
                            <span className="tasks-num">#{v.r.number}</span>
                            <span className="muted ellipsis">{v.r.slug.split("/").pop()}</span>
                          </div>
                          <div className="tasks-card-title">{v.r.title}</div>
                          {labelsOf(v.r)}
                          {((v.turn.turn !== "todo" && v.turn.turn !== "done") || v.main) && (
                            <div className="tasks-sub">
                              {v.turn.turn !== "todo" && v.turn.turn !== "done" && turnParts(v)}
                              {mainPart(v)}
                            </div>
                          )}
                          <div className="tasks-acts">{actsOf(v)}</div>
                        </div>
                      ))}
                    </div>
                  </section>
                ))}
            </div>
          ) : (
            <div className="tasks-list" role="list" data-loading={loading || undefined}>
              {groups
                .filter((g) => g.items.length)
                .map((g) => (
                  <section key={g.turn} className="tasks-group" data-turn={g.turn}>
                    {groupHead(g)}
                    {g.items.map((v) => (
                      <div
                        key={v.r.url}
                        className="tasks-row"
                        role="listitem"
                        tabIndex={0}
                        data-state={v.r.state.toLowerCase()}
                        data-draft={v.r.isDraft || undefined}
                        data-picked={picked.has(v.r.url) || undefined}
                        data-open={openUrl === v.r.url || undefined}
                        onClick={(e) => openFrom(e, v)}
                        onKeyDown={(e) => e.key === "Enter" && e.target === e.currentTarget && openRow(v)}
                      >
                        <span className="tasks-pick">{pickBox(v)}</span>
                        <span className="tasks-kind" title={stateWord(v.r)}>{pr ? <GitPullRequest size={16} /> : <CircleDot size={16} />}</span>
                        {/* the title leads; labels after it give way first when narrow; under it, where the task stands, then the rest */}
                        <div className="tasks-main">
                          <div className="tasks-line">
                            <span className="tasks-title" title={v.r.title}>{v.r.title}</span>
                            {labelsOf(v.r)}
                          </div>
                          <div className="tasks-sub">
                            {turnParts(v)}
                            {mainPart(v)}
                            {subParts(v.r, now)
                              .filter((p) => !(v.turn.turn !== "todo" && p.hint === "작성자"))
                              .map((p, i) => (
                                <span key={i} title={p.hint} className={p.hint === "번호" ? "tasks-num" : undefined}>
                                  {p.text}
                                </span>
                              ))}
                          </div>
                        </div>
                        <span className="tasks-acts">{actsOf(v)}</span>
                      </div>
                    ))}
                  </section>
                ))}
            </div>
          )}
          </>}
        </div>
      </div>
      {/* the picked issues: started together, set in the 시작 window */}
      {!tasksTab && pickedRows.length > 0 && (
        <div className="tasks-bar" role="toolbar" aria-label="고른 이슈">
          <b>{pickedRows.length}개 고름</b>
          <span className="tasks-bar-list" title={pickedRows.map((r) => `#${r.number} ${r.title}`).join("\n")}>
            {pickedRows.map((r) => `#${r.number}`).join(", ")}
          </span>
          <span className="spacer" />
          <button className="sys-btn primary" onClick={() => handOff(pickedRows)}>
            <Play size={12} />
            시작
          </button>
          <button className="icon" title="고르기 풀기" aria-label="고르기 풀기" onClick={() => setPicked(new Set())}>
            <X size={14} />
          </button>
        </div>
      )}
      {writing && <NewIssue repos={repos} root={project || repos[0].root} slugs={slugs} onClose={() => setWriting(false)} onMade={made} />}
      {handing[0] && (
        <TaskHandOff
          key={handing[0][0].url}
          kind={prefs.kind}
          rows={handing[0]}
          labels={prefs.labels}
          onClose={() => setHanding((was) => was.slice(1))}
          onDone={() => {
            const gone = new Set(handing[0].map((r) => r.url));
            setPicked((was) => new Set([...was].filter((u) => !gone.has(u))));
          }}
        />
      )}
    </div>
  );
}

/** The pick box of a group: on when all its rows are picked, half when some are; a click picks all or none. */
function PickAll({ urls, picked, onChange }: { urls: string[]; picked: Set<string>; onChange: (s: Set<string>) => void }) {
  const n = urls.filter((u) => picked.has(u)).length;
  return (
    <input
      type="checkbox"
      aria-label="모두 고르기"
      title="모두 고르기"
      disabled={!urls.length}
      checked={!!urls.length && n === urls.length}
      ref={(el) => {
        if (el) el.indeterminate = n > 0 && n < urls.length;
      }}
      onChange={() => onChange(pickAll(picked, urls))}
    />
  );
}

