import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import Markdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { ipc } from "./ipc";
import { isImeComposing } from "./ime";
import { useSettings } from "./settings";
import { useAttention, useStore, type Worktree } from "./store";
import { CircleDot, ExternalLink, GitPullRequest, ListFilter, Play, Plus, RefreshIcon, Search, X } from "./icons";
import { openMenu, type MenuItem } from "./ui/Menu";
import { agentBlocker, agentLabel, defaultAgentOf, infoOf, permissionFor } from "./agents";
import { maestroBaseArg } from "./agentForm";
import { cardItem, samePath, type AttentionItem } from "./attention";
import { chatAsksOf, useChatAsks, type ChatAsk } from "./chatAsks";
import { useAsked } from "./asked";
import type { Asked } from "./osNotify";
import { glyphState } from "./status";
import {
  ago,
  boardRows,
  filterChips,
  filterStates,
  issueBranch,
  leadPrompt,
  mergeLabels,
  migrateQuery,
  parseQuery,
  queryText,
  peopleOf,
  pickAll,
  who,
  newIssueUrl,
  prsBySlug,
  stateWord,
  subParts,
  taskName,
  taskPr,
  taskPrompt,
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
  type TaskView,
  type TaskTurn,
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
type Prefs = TaskQuery & { project: string; view: "list" | "board" };
const PREFS = "maestro.tasks";
const DEF: Prefs = { kind: "issue", state: "open", search: "", author: "", assignee: "", labels: [], project: "", view: "list" };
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
  // the search box's text, the filters spelled out GitHub style (is:open label:bug …); it applies on Enter
  const [typed, setTyped] = useState(() => queryText(prefs));
  /** the filters changed (from the 필터 menu): the search box says them at once */
  const applyFilters = (patch: Partial<QueryParts>) => {
    setPrefs(patch);
    setTyped(queryText({ ...prefs, ...patch }));
  };
  /** Enter: the search box's words become the filters (and the kind, for is:issue / is:pr) */
  const applyTyped = () => {
    const { kind, ...parts } = parseQuery(typed);
    setPrefs({ ...parts, ...(kind ? { kind } : {}) });
    setTyped(queryText(parts));
  };
  // a project that left the list falls back to all of them
  const project = repos.some((r) => r.root === prefs.project) ? prefs.project : "";
  const roots = useMemo(() => (project ? [project] : repos.map((r) => r.root)), [project, repos]);

  const [rows, setRows] = useState<BoardRow[] | null>(null);
  // each repo's recent PRs (what the started rows came to)
  const [prs, setPrs] = useState<Record<string, TaskPr[]>>({});
  // the projects that couldn't be read, and why
  const [failed, setFailed] = useState<Array<{ name: string; why: string }>>([]);
  // the slug of each project read (새 이슈 needs it)
  const [slugs, setSlugs] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(false);
  const run = useRef(0);
  const load = () => {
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
  useEffect(load, [roots, prefs.kind, prefs.state, prefs.search, prefs.author, prefs.assignee, prefs.labels.join("\n")]);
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

  // the issues picked (their URLs), for 하나씩 시작 or Lead에게 맡기기
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const togglePick = (url: string) =>
    setPicked((was) => {
      const next = new Set(was);
      if (!next.delete(url)) next.add(url);
      return next;
    });
  // a picked row that left the list (reloaded, filtered) isn't picked any more
  const pickedRows = (rows ?? []).filter((r) => picked.has(r.url));

  // what is being made: a row's url, or "lead"
  const [starting, setStarting] = useState("");
  /** 시작, one row after another; the ones that fail are named in one message and the rest go on. */
  const start = async (list: BoardRow[]) => {
    if (starting) return;
    const failed: string[] = [];
    for (const r of list) {
      setStarting(r.url);
      try {
        await startTask(prefs.kind, r);
        setPicked((was) => new Set([...was].filter((u) => u !== r.url)));
      } catch (e) {
        failed.push(list.length > 1 ? `#${r.number}: ${e}` : String(e));
      }
    }
    setStarting("");
    if (failed.length) setError(failed.join("\n"));
  };
  const handToLead = async (list: BoardRow[]) => {
    if (starting) return;
    setStarting("lead");
    try {
      await giveToLeads(list, prefs.labels);
      setPicked(new Set());
    } catch (e) {
      setError(e);
    } finally {
      setStarting("");
    }
  };

  // where each row stands: the agent on it (the store's worktrees, its waits and questions) and its PR
  const worktrees = useStore((s) => s.worktrees);
  const attention = useAttention();
  const asks = useChatAsks((s) => s.byAgent);
  const asked = useAsked((s) => s.list);
  const select = useStore((s) => s.select);
  const groups = useMemo(() => {
    const slugOf = (root: string) => slugs[root];
    const view = (rows ?? []).map((r) => {
      const wt = taskWorktree(r, prefs.kind, worktrees, slugOf);
      const rowPr = taskPr(r, prefs.kind, wt, prs[r.slug] ?? []);
      const look = wt ? lookOf(wt, attention, asks, asked) : null;
      return { r, wt, pr: rowPr, turn: turnOf(r, !!wt, look, rowPr), at: look?.at };
    });
    return TURNS.map(([turn, label]) => ({ turn, label, items: view.filter((v) => v.turn.turn === turn) }));
  }, [rows, prs, slugs, worktrees, attention, asks, asked, prefs.kind]);
  type Item = (typeof groups)[number]["items"][number];

  // the row read in full beside the list (its url); gone from the list, the view closes
  const [openUrl, setOpenUrl] = useState("");
  const openItem = openUrl ? groups.flatMap((g) => g.items).find((v) => v.r.url === openUrl) : undefined;
  /** a click on a row opens it, except on its buttons and its pick box */
  const openFrom = (e: React.MouseEvent, url: string) => {
    if (!(e.target as Element).closest("button, input, a, .tasks-label")) setOpenUrl(openUrl === url ? "" : url);
  };
  useEffect(() => {
    if (!openUrl) return;
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as Element | null;
      if (e.key === "Escape" && !t?.closest("input, textarea, [contenteditable]")) setOpenUrl("");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [openUrl]);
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
        <button className="sys-btn tasks-start" disabled={!!starting} title="워크트리를 만들고 에이전트에게 맡겨요" onClick={() => void start([r])}>
          <Play size={12} />
          {starting === r.url ? "만드는 중…" : "시작"}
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
  const groupHead = (g: (typeof groups)[number]) => (
    <h3 className="tasks-group-head">
      {/* 모두 고르기: every issue nobody took, in the pick lane over theirs (filter by a label, pick all, hand them to the Lead) */}
      <span className="tasks-pick">{g.turn === "todo" && !pr && <PickAll urls={g.items.filter((v) => v.r.state === "OPEN").map((v) => v.r.url)} picked={picked} onChange={setPicked} />}</span>
      <span className="tasks-group-dot" />
      {g.label}
      <span className="tasks-group-count">{g.items.length}</span>
    </h3>
  );

  const newIssue = () => {
    const slug = project ? slugs[project] : "";
    if (slug) void ipc.openLink(newIssueUrl(slug)).catch(setError);
  };
  const now = Date.now();
  const pr = prefs.kind === "pr";

  return (
    <div className="system tasks">
      <header className="system-head">
        <h2>작업</h2>
        <span className="seg" role="radiogroup" aria-label="종류">
          <button type="button" role="radio" aria-checked={!pr} data-on={!pr || undefined} onClick={() => setPrefs({ kind: "issue" })}>이슈</button>
          <button type="button" role="radio" aria-checked={pr} data-on={pr || undefined} onClick={() => setPrefs({ kind: "pr" })}>PR</button>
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
        <button className="sys-btn" disabled={!project || !slugs[project]} title={project ? undefined : "프로젝트를 고르세요"} onClick={newIssue}>
          <Plus size={14} />새 이슈
        </button>
        <button className="icon" title="다시 읽기" aria-label="다시 읽기" disabled={loading} onClick={load}>
          <RefreshIcon />
        </button>
      </header>
      {/* the filters as GitHub search words: the menu writes them here, words typed here set the menu's ✓ */}
      <div className="tasks-query">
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
              if (e.key === "Enter") applyTyped();
              // Esc: back to what is applied
              if (e.key === "Escape") setTyped(queryText(prefs));
            }}
          />
          {/* typed but not applied yet: Enter applies, Esc goes back */}
          {typed !== queryText(prefs) && <kbd className="tasks-enter">Enter</kbd>}
          {typed && (
            <button
              className="icon"
              title="모두 지우기"
              aria-label="모두 지우기"
              onClick={() => {
                setTyped("");
                setPrefs(parseQuery(""));
              }}
            >
              <X size={12} />
            </button>
          )}
        </div>
      </div>
      <div className="tasks-split">
        <div className="system-body tasks-body" data-view={board ? "board" : "list"}>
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
            // 칸반: the same groups as columns (끝남 only when it has any); a card moves when its agent does, never by a drag
            <div className="tasks-board" data-loading={loading || undefined}>
              {groups
                .filter((g) => g.turn !== "done" || g.items.length)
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
                          onClick={(e) => openFrom(e, v.r.url)}
                          onKeyDown={(e) => e.key === "Enter" && e.target === e.currentTarget && setOpenUrl(v.r.url)}
                        >
                          <div className="tasks-card-top">
                            {pickBox(v)}
                            <span className="tasks-kind" title={stateWord(v.r)}>{pr ? <GitPullRequest size={14} /> : <CircleDot size={14} />}</span>
                            <span className="tasks-num">#{v.r.number}</span>
                            <span className="muted ellipsis">{v.r.slug.split("/").pop()}</span>
                          </div>
                          <div className="tasks-card-title">{v.r.title}</div>
                          {labelsOf(v.r)}
                          {v.turn.turn !== "todo" && v.turn.turn !== "done" && <div className="tasks-sub">{turnParts(v)}</div>}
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
                        onClick={(e) => openFrom(e, v.r.url)}
                        onKeyDown={(e) => e.key === "Enter" && e.target === e.currentTarget && setOpenUrl(v.r.url)}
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
        </div>
        {/* the row clicked, read in full: its body and comments, beside the list */}
        {openItem && (
          <TaskSide key={openItem.r.url} kind={prefs.kind} item={openItem} now={now} labels={labelsOf(openItem.r)} status={openItem.turn.turn !== "todo" ? <div className="tasks-sub">{turnParts(openItem)}</div> : null} acts={actsOf(openItem)} onClose={() => setOpenUrl("")} />
        )}
      </div>
      {/* the picked issues: started one by one, or handed to their project's Lead, which splits them into workers */}
      {pickedRows.length > 0 && (
        <div className="tasks-bar" role="toolbar" aria-label="고른 이슈">
          <b>{pickedRows.length}개 고름</b>
          <span className="tasks-bar-list" title={pickedRows.map((r) => `#${r.number} ${r.title}`).join("\n")}>
            {pickedRows.map((r) => `#${r.number}`).join(", ")}
          </span>
          <span className="spacer" />
          <button className="sys-btn" disabled={!!starting} onClick={() => void start(pickedRows)}>
            하나씩 시작
          </button>
          <button className="sys-btn primary" disabled={!!starting} title="프로젝트의 Lead가 워커로 나눠 시작해요" onClick={() => void handToLead(pickedRows)}>
            {starting === "lead" ? "맡기는 중…" : "Lead에게 맡기기"}
          </button>
          <button className="icon" title="고르기 풀기" aria-label="고르기 풀기" onClick={() => setPicked(new Set())}>
            <X size={14} />
          </button>
        </div>
      )}
    </div>
  );
}

/**
 * 시작: the issue or PR read in full, a worktree with the default agent made for it, its tab opened and its first
 * message sent. A PR whose branch already has an agent here opens that agent with the message waiting in its composer.
 */
async function startTask(kind: TaskKind, r: BoardRow) {
  const s = useStore.getState();
  const repo = s.repos.find((x) => x.root === r.root);
  if (!repo) throw new Error("프로젝트가 목록에 없어요");
  const d = await ipc.taskDetail(r.root, kind, r.number);
  if (kind === "pr" && d.cross) throw new Error("포크에서 온 PR은 아직 시작할 수 없어요");
  const prompt = taskPrompt(kind, d, r.slug);
  if (kind === "pr") {
    const had = useStore.getState().worktrees.find((w) => w.root === r.root && w.branch === d.headRefName);
    if (had) {
      s.seedComposer(had.path, prompt);
      s.select(had.path, true);
      return;
    }
  }
  const { defaultAgent, defaultPermission, disabledAgents, agentModels } = useSettings.getState();
  const agent = defaultAgentOf(defaultAgent, s.cli, disabledAgents);
  const blocked = agentBlocker(agent, s.cli, disabledAgents);
  if (blocked) throw new Error(`기본 에이전트를 쓸 수 없어요 (${blocked}). 설정 > 에이전트에서 골라 주세요`);
  const branches = await ipc.listBranches(r.root).catch(() => null);
  const info = await ipc.createAgent({
    projectRoot: r.root,
    adapterId: agent,
    permissionMode: permissionFor(agent, defaultPermission),
    branchName: kind === "pr" ? d.headRefName : issueBranch(branches, d.number),
    baseBranch: repo.defaultBranch || "HEAD",
    existingBranch: kind === "pr",
    name: taskName(d),
    description: d.url,
    model: agentModels[agent] ?? "",
    suggest: "",
    infoLevel: infoOf(undefined),
  });
  s.upsert(r.root, info);
  s.select(info.path, true);
  // starts the agent and sends (not waited on: the row is free again once the worktree is made); a failure leaves the
  // message in its composer
  void ipc.send(r.root, info.path, prompt).catch((e) => {
    useStore.getState().seedComposer(info.path, prompt);
    useStore.getState().setError(e);
  });
}

/** What keeps a row's agent waiting, in a word and the question or what it wants; where to answer it (a merge request: its Lead). */
const WAIT_WORD: Record<string, string> = { approval: "승인 대기", tui: "터미널 질문", trust: "신뢰 확인", merge: "병합 요청" };
function lookOf(wt: Worktree, items: AttentionItem[], asks: Record<string, ChatAsk[]>, asked: Asked[]): AgentLook & { at?: string } {
  const item = cardItem(items, wt.path);
  const ask = chatAsksOf({ byAgent: asks }, wt.path)[0];
  const q = asked.find((a) => samePath(a.path, wt.path));
  const wait = item
    ? { word: WAIT_WORD[item.kind] ?? item.title, text: item.detail ?? item.title }
    : ask
      ? { word: "질문 대기", text: ask.title }
      : q
        ? { word: "질문 대기", text: q.text }
        : undefined;
  return { glyph: glyphState({ status: wt.status, waiting: !!wait, unread: wt.unread, noAgent: !wt.adapterId }), wait, at: item?.path };
}

/**
 * Lead에게 맡기기: the picked issues, by project, to its Lead (one is made with the default agent where there is none),
 * which reads them and starts a worker for each (`leadPrompt` tells it the branch and description the board finds
 * them by). The last Lead told is opened.
 */
// links in an issue open in the browser (a click would replace the app in its webview); pictures fit the column
const SIDE_MD: Components = {
  a: ({ href, children }) => (
    <a
      href={href}
      title={href}
      onClick={(e) => {
        e.preventDefault();
        if (href && /^https?:/i.test(href)) void ipc.openLink(href).catch(() => {});
      }}
    >
      {children}
    </a>
  ),
  img: ({ src, alt }) => <img src={typeof src === "string" ? src : undefined} alt={alt ?? ""} loading="lazy" />,
};

/**
 * The side view: a row read in full. Its head from the list (title, labels, where it stands, its buttons), then its
 * body and comments read through gh (`task_view`, read again each time it opens).
 */
function TaskSide({ kind, item, now, labels, status, acts, onClose }: { kind: TaskKind; item: { r: BoardRow; turn: TaskTurn }; now: number; labels: ReactNode; status: ReactNode; acts: ReactNode; onClose: () => void }) {
  const { r } = item;
  const [view, setView] = useState<TaskView | null>(null);
  const [why, setWhy] = useState("");
  useEffect(() => {
    let live = true;
    ipc.taskView(r.root, kind, r.number).then(
      (v) => live && setView(v),
      (e) => live && setWhy(String(e).split("\n")[0]),
    );
    return () => {
      live = false;
    };
  }, [r.root, kind, r.number]);
  return (
    <aside className="tasks-side" aria-label={`#${r.number} ${r.title}`}>
      <header className="tasks-side-head">
        <span className="tasks-kind" data-state={r.state.toLowerCase()} title={stateWord(r)}>
          {kind === "pr" ? <GitPullRequest size={16} /> : <CircleDot size={16} />}
        </span>
        <h3>
          {r.title} <span className="tasks-num muted">#{r.number}</span>
        </h3>
        <button className="icon" title="닫기 (Esc)" aria-label="닫기" onClick={onClose}>
          <X size={14} />
        </button>
      </header>
      <div className="tasks-side-meta">
        <div className="tasks-sub">
          <span>{stateWord(r) || "열림"}</span>
          <span>{r.slug.split("/").pop()}</span>
          {r.author && <span>{r.author} 작성</span>}
          {view?.createdAt && <span>{ago(view.createdAt, now)}</span>}
          {r.assignees.length > 0 && <span>담당 {r.assignees.join(", ")}</span>}
        </div>
        {labels}
        {status}
        <div className="tasks-acts">{acts}</div>
      </div>
      <div className="tasks-side-body">
        {why ? (
          <p className="tasks-failed">{why}</p>
        ) : !view ? (
          <p className="muted">읽는 중…</p>
        ) : (
          <>
            <div className="md tasks-md">{view.body.trim() ? <Markdown remarkPlugins={[remarkGfm]} components={SIDE_MD}>{view.body}</Markdown> : <p className="muted">본문 없음</p>}</div>
            {view.comments.map((c, i) => (
              <section key={i} className="tasks-comment">
                <div className="tasks-sub">
                  <b>{c.author || "알 수 없음"}</b>
                  {c.createdAt && <span>{ago(c.createdAt, now)}</span>}
                </div>
                <div className="md tasks-md">
                  <Markdown remarkPlugins={[remarkGfm]} components={SIDE_MD}>{c.body}</Markdown>
                </div>
              </section>
            ))}
          </>
        )}
      </div>
    </aside>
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

async function giveToLeads(list: BoardRow[], labels: string[] = []) {
  const byRoot = new Map<string, BoardRow[]>();
  for (const r of list) byRoot.set(r.root, [...(byRoot.get(r.root) ?? []), r]);
  for (const [root, rows] of byRoot) {
    const s = useStore.getState();
    const repo = s.repos.find((x) => x.root === root);
    if (!repo) throw new Error("프로젝트가 목록에 없어요");
    let lead = s.worktrees.find((w) => w.root === root && w.isMaestro);
    if (!lead) {
      const { defaultAgent, defaultPermission, disabledAgents, agentModels } = useSettings.getState();
      const agent = defaultAgentOf(defaultAgent, s.cli, disabledAgents);
      const blocked = agentBlocker(agent, s.cli, disabledAgents);
      if (blocked) throw new Error(`기본 에이전트를 쓸 수 없어요 (${blocked}). 설정 > 에이전트에서 골라 주세요`);
      const info = await ipc.createMaestro({
        projectRoot: root,
        adapterId: agent,
        permissionMode: permissionFor(agent, defaultPermission),
        model: agentModels[agent] ?? "",
        baseBranch: maestroBaseArg(repo.defaultBranch, repo.defaultBranch),
        infoLevel: infoOf(undefined),
      });
      s.upsert(root, info);
      lead = useStore.getState().worktrees.find((w) => samePath(w.path, info.path));
      if (!lead) throw new Error("Lead를 만들지 못했어요");
    }
    const prompt = leadPrompt(rows[0].slug, rows, labels);
    const path = lead.path;
    s.select(path, true);
    await ipc.send(root, path, prompt).catch((e) => {
      useStore.getState().seedComposer(path, prompt);
      throw e;
    });
  }
}
