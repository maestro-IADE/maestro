import { useEffect, useMemo, useRef, useState } from "react";
import { ipc } from "./ipc";
import { isImeComposing } from "./ime";
import { useSettings } from "./settings";
import { useStore } from "./store";
import { CircleDot, ExternalLink, GitPullRequest, Play, Plus, RefreshIcon, Search } from "./icons";
import { agentBlocker, defaultAgentOf, infoOf, permissionFor } from "./agents";
import { boardRows, issueBranch, newIssueUrl, stateWord, subParts, taskName, taskPrompt, type BoardRow, type TaskKind, type TaskQuery, type TaskRow, type TaskState } from "./tasksModel";

/**
 * 작업 (docs/features/ui/tasks-board.md): the projects' GitHub issues or PRs in one list, read through the user's `gh`
 * (tasks.rs). A row's 시작 makes a worktree with the default agent (설정 > 에이전트) whose first message is the
 * issue or PR: an issue on a new `issue-N` branch, a PR on its own branch. Nothing here writes to GitHub.
 */

type Prefs = TaskQuery & { project: string };
const PREFS = "maestro.tasks";
const DEF: Prefs = { kind: "issue", state: "open", mine: false, search: "", project: "" };
const readPrefs = (): Prefs => {
  try {
    return { ...DEF, ...JSON.parse(localStorage.getItem(PREFS) ?? "{}") };
  } catch {
    return DEF;
  }
};

const STATES: Array<[TaskState, string]> = [
  ["open", "열림"],
  ["closed", "닫힘"],
  ["all", "전체"],
];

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
  // the search box's text; it applies on Enter
  const [typed, setTyped] = useState(prefs.search);
  // a project that left the list falls back to all of them
  const project = repos.some((r) => r.root === prefs.project) ? prefs.project : "";
  const roots = useMemo(() => (project ? [project] : repos.map((r) => r.root)), [project, repos]);

  const [rows, setRows] = useState<BoardRow[] | null>(null);
  // the projects that couldn't be read, and why
  const [failed, setFailed] = useState<Array<{ name: string; why: string }>>([]);
  // the slug of each project read (새 이슈 needs it)
  const [slugs, setSlugs] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(false);
  const run = useRef(0);
  const load = () => {
    const n = ++run.current;
    setLoading(true);
    const q: TaskQuery = { kind: prefs.kind, state: prefs.state, mine: prefs.mine, search: prefs.search };
    void Promise.all(
      roots.map((root) =>
        ipc.taskList(root, q).then(
          (l) => ({ root, ...l, why: "" }),
          (e) => ({ root, slug: "", rows: [] as TaskRow[], why: String(e) }),
        ),
      ),
    ).then((lists) => {
      if (n !== run.current) return;
      setRows(boardRows(lists.filter((l) => !l.why)));
      setSlugs((was) => ({ ...was, ...Object.fromEntries(lists.filter((l) => l.slug).map((l) => [l.root, l.slug])) }));
      setFailed(lists.filter((l) => l.why).map((l) => ({ name: repos.find((r) => r.root === l.root)?.name ?? l.root, why: l.why.split("\n")[0] })));
      setLoading(false);
    });
  };
  useEffect(load, [roots, prefs.kind, prefs.state, prefs.mine, prefs.search]);

  // the row being started (its url)
  const [starting, setStarting] = useState("");
  const start = async (r: BoardRow) => {
    if (starting) return;
    setStarting(r.url);
    try {
      await startTask(prefs.kind, r);
    } catch (e) {
      setError(e);
    } finally {
      setStarting("");
    }
  };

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
        <span className="seg" role="radiogroup" aria-label="상태">
          {STATES.map(([id, label]) => (
            <button key={id} type="button" role="radio" aria-checked={prefs.state === id} data-on={prefs.state === id || undefined} onClick={() => setPrefs({ state: id })}>
              {label}
            </button>
          ))}
        </span>
        <span className="seg">
          <button type="button" aria-pressed={prefs.mine} data-on={prefs.mine || undefined} title="나에게 배정된 것만" onClick={() => setPrefs({ mine: !prefs.mine })}>
            내 담당
          </button>
        </span>
        <div className="search-box tasks-search">
          <Search size={14} className="search-glass" />
          <input
            value={typed}
            placeholder="GitHub 검색 · Enter"
            spellCheck={false}
            onChange={(e) => setTyped(e.target.value)}
            onKeyDown={(e) => {
              if (isImeComposing(e)) return;
              if (e.key === "Enter") setPrefs({ search: typed.trim() });
              if (e.key === "Escape" && typed) {
                setTyped("");
                setPrefs({ search: "" });
              }
            }}
          />
        </div>
        <select className="tasks-project" value={project} aria-label="프로젝트" onChange={(e) => setPrefs({ project: e.target.value })}>
          <option value="">모든 프로젝트</option>
          {repos.map((r) => (
            <option key={r.root} value={r.root}>
              {r.name}
            </option>
          ))}
        </select>
        <span className="spacer" />
        <button className="sys-btn" disabled={!project || !slugs[project]} title={project ? undefined : "프로젝트를 고르세요"} onClick={newIssue}>
          <Plus size={14} />새 이슈
        </button>
        <button className="icon" title="다시 읽기" aria-label="다시 읽기" disabled={loading} onClick={load}>
          <RefreshIcon />
        </button>
      </header>
      <div className="system-body tasks-body">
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
        ) : (
          <div className="tasks-list" role="list" data-loading={loading || undefined}>
            {rows.map((r) => (
              <div key={r.url} className="tasks-row" role="listitem" data-state={r.state.toLowerCase()} data-draft={r.isDraft || undefined}>
                <span className="tasks-kind" title={stateWord(r)}>{pr ? <GitPullRequest size={16} /> : <CircleDot size={16} />}</span>
                {/* the title leads; labels after it give way first when narrow; the rest is one quiet line under it */}
                <div className="tasks-main">
                  <div className="tasks-line">
                    <span className="tasks-title" title={r.title}>{r.title}</span>
                    {r.labels.length > 0 && (
                      <span className="tasks-labels">
                        {r.labels.map((l) => (
                          <span key={l.name} className="tasks-label" title={l.name} style={{ "--label": `#${l.color || "888888"}` } as React.CSSProperties}>
                            <span>{l.name}</span>
                          </span>
                        ))}
                      </span>
                    )}
                  </div>
                  <div className="tasks-sub">
                    {subParts(r, now).map((p, i) => (
                      <span key={i} title={p.hint}>{p.text}</span>
                    ))}
                  </div>
                </div>
                <span className="tasks-acts">
                  <button className="icon" title="브라우저에서 열기" aria-label="브라우저에서 열기" onClick={() => void ipc.openLink(r.url).catch(setError)}>
                    <ExternalLink size={14} />
                  </button>
                  <button className="sys-btn tasks-start" disabled={!!starting || r.state !== "OPEN"} title={r.state === "OPEN" ? "워크트리를 만들고 에이전트에게 맡겨요" : "열린 것만 시작할 수 있어요"} onClick={() => void start(r)}>
                    <Play size={12} />
                    {starting === r.url ? "만드는 중…" : "시작"}
                  </button>
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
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
