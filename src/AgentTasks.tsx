import { useEffect, useMemo, useState } from "react";
import { ipc } from "./ipc";
import { refreshTasks, useAgentTaskFiles, wantTasks } from "./agentTaskStore";
import { useAttention, useStore } from "./store";
import { Check, Ellipsis, ExternalLink, ListChecks } from "./icons";
import { agentLabel } from "./agents";
import { samePath } from "./attention";
import { lookOf } from "./taskLook";
import { useChatAsks } from "./chatAsks";
import { useAsked } from "./asked";
import { mainActs } from "./TaskMain";
import { openMain, sameMain, startMain, useMainOpen } from "./taskOpen";
import { ago, agentFolder, issueRef, mainRows, mainTurn, subsWord, TURNS, type MainRow, type TaskPr, type TaskRow } from "./tasksModel";

/**
 * 작업 tab of the board (docs/features/agents/tasks.md): what agents answered instructions with — a main task, with a
 * sub per thing asked — read from every agent's tasks file (agent_tasks.rs), in the board's four groups. Where a main
 * stands follows its agent (working, waiting on the user, done talking) and GitHub (its issue closed, its PR merged);
 * the user closes the rest. The buttons do what `maestro task …` does for an agent.
 */
export function AgentTasks({ roots, board }: { roots: string[]; board: boolean }) {
  const setError = useStore((s) => s.setError);
  const select = useStore((s) => s.select);
  const worktrees = useStore((s) => s.worktrees);
  const attention = useAttention();
  // the same as an issue handed to an agent: a question it put to the user is the user's move (확인 필요)
  const asks = useChatAsks((s) => s.byAgent);
  const asked = useAsked((s) => s.list);
  const opened = useMainOpen((s) => s.open);

  // the same copy as the 작업 panel (agentTaskStore.ts): held while on screen, so `maestro://tasks` and the window's
  // focus (another Maestro, an edit by hand) read it again and the board and the panel never disagree
  useEffect(() => {
    const releases = roots.map((r) => wantTasks(r));
    return () => releases.forEach((f) => f());
  }, [roots]);
  const byRoot = useAgentTaskFiles((s) => s.byRoot);
  const mains = useMemo<MainRow[] | null>(
    () => (roots.every((r) => byRoot[r]) ? mainRows(roots.map((root) => ({ root, files: byRoot[root] }))) : null),
    [roots, byRoot],
  );
  const load = () => roots.forEach((r) => void refreshTasks(r));

  // GitHub, for the mains it decides: a linked issue's state, a worktree's PR (read after the tasks, slower)
  const [gh, setGh] = useState<{ issues: Record<string, string>; prs: TaskPr[] }>({ issues: {}, prs: [] });
  const needGh = !!mains?.some((m) => m.status === "open" || m.status === "todo");
  useEffect(() => {
    if (!needGh) return;
    let live = true;
    const q = { kind: "issue" as const, state: "all" as const, search: "", author: "", assignee: "", labels: [] };
    void Promise.all(roots.map((root) => ipc.taskList(root, q).catch(() => ({ slug: "", rows: [] as TaskRow[], prs: [] as TaskPr[] })))).then((lists) => {
      if (!live) return;
      const issues: Record<string, string> = {};
      for (const l of lists) for (const r of l.rows) if (r.url) issues[r.url] = r.state;
      setGh({ issues, prs: lists.flatMap((l) => l.prs) });
    });
    return () => {
      live = false;
    };
  }, [roots, needGh]);

  const groups = useMemo(() => {
    const view = (mains ?? []).map((m) => {
      const wt = worktrees.find((w) => samePath(w.path, m.agent)) ?? worktrees.find((w) => samePath(w.path, agentFolder(m.agent)));
      const look = wt ? lookOf(wt, attention, asks, asked) : null;
      const on = wt ? gh.prs.filter((p) => p.headRefName === wt.branch) : [];
      const pr = on.find((p) => p.state === "OPEN") ?? on[0];
      const turn = mainTurn(m, look, { issueState: m.issue ? gh.issues[m.issue] : undefined, pr: wt && !wt.isMaestro ? pr : undefined });
      return { m, wt, turn, at: look?.at };
    });
    return TURNS.map(([turn, label]) => ({ turn, label, items: view.filter((v) => v.turn.turn === turn) }));
  }, [mains, worktrees, attention, asks, asked, gh]);
  type Item = (typeof groups)[number]["items"][number];

  const act = (m: MainRow, what: "done" | "cancel" | "reopen" | "share") =>
    void ipc.agentTaskAct(m.root, m.agent, what, String(m.id)).then(load, setError);
  // ⋯: the same menu the panel's 작업 has (수정, 다른 에이전트로 시작, 취소 / 다시 열기, 이슈, 등록 취소)
  const menu = (at: Element, { m, turn }: Item) => mainActs(m, turn, undefined).more(at);
  // a row opens its 작업 in the 유틸 panel, as an issue's row does (again: closes it)
  const ref = (m: MainRow) => ({ root: m.root, agent: m.agent, id: m.id });
  const openFrom = (e: React.MouseEvent, m: MainRow) => {
    if (!(e.target as Element).closest("button, a")) openMain(ref(m));
  };
  const now = Date.now();
  const subLine = ({ m, wt, turn }: Item) => (
    <>
      {turn.word && (
        <span className="tasks-turn" data-tone={turn.tone}>
          {turn.word}
        </span>
      )}
      {turn.detail && <span title={turn.detail}>{turn.detail}</span>}
      {subsWord(m) && <span>{subsWord(m)}</span>}
      {wt && <span title={m.agent}>{wt.name || agentLabel(wt.adapterId)}</span>}
      {m.issue && <span title={m.issue}>{issueRef(m.issue)}</span>}
      <span title={new Date(m.updated).toISOString()}>{ago(new Date(m.updated).toISOString(), now)}</span>
    </>
  );
  const acts = (v: Item) => (
    <>
      {v.m.status === "todo" && (
        <button className="sys-btn tasks-start primary" onClick={() => startMain(ref(v.m))}>
          시작
        </button>
      )}
      {v.m.status !== "todo" && (v.turn.act === "answer" || v.turn.act === "open") && (v.at || v.wt) && (
        <button className={v.turn.act === "answer" ? "sys-btn tasks-start primary" : "sys-btn tasks-start"} onClick={() => select((v.at ?? v.wt?.path)!, true)}>
          {v.turn.act === "answer" ? "답하기" : "열기"}
        </button>
      )}
      {v.turn.turn === "mine" && v.turn.act !== "answer" && (
        <button className="sys-btn tasks-start" onClick={() => act(v.m, "done")}>
          <Check size={12} />
          완료
        </button>
      )}
      {v.m.issue && (
        <button className="icon" title="이슈 열기" aria-label="이슈 열기" onClick={() => void ipc.openLink(v.m.issue).catch(setError)}>
          <ExternalLink size={14} />
        </button>
      )}
      <button className="icon" title="더 보기" aria-label="더 보기" onClick={(e) => menu(e.currentTarget, v)}>
        <Ellipsis size={14} />
      </button>
    </>
  );
  // a main's subs: one line each, as the person asked them
  const subs = ({ m }: Item) =>
    m.subs.length > 0 && (
      <ul className="tasks-subs">
        {m.subs.map((s) => (
          <li key={s.id} data-done={s.done || undefined} title={s.result || undefined}>
            <span className="tasks-subs-box">{s.done && <Check size={10} />}</span>
            <span className="ellipsis">{s.line}</span>
          </li>
        ))}
      </ul>
    );
  const head = (g: (typeof groups)[number]) => (
    <h3 className="tasks-group-head">
      <span className="tasks-pick" />
      <span className="tasks-group-dot" />
      {g.label}
      <span className="tasks-group-count">{g.items.length}</span>
    </h3>
  );
  const cancelled = (v: Item) => v.m.status === "cancelled" || undefined;

  if (mains === null) return <p className="muted tasks-empty">읽는 중…</p>;
  if (!mains.length) return <p className="muted tasks-empty">작업이 없어요</p>;
  if (board)
    return (
      <div className="tasks-board">
        {groups.map((g) => (
          <section key={g.turn} className="tasks-col tasks-group" data-turn={g.turn}>
            {head(g)}
            <div className="tasks-cards" role="list">
              {g.items.map((v) => (
                <div key={v.m.key} className="tasks-card" role="listitem" data-cancelled={cancelled(v)} data-open={sameMain(opened, ref(v.m)) || undefined} onClick={(e) => openFrom(e, v.m)}>
                  <div className="tasks-card-title">{v.m.title}</div>
                  {subs(v)}
                  <div className="tasks-sub">{subLine(v)}</div>
                  <div className="tasks-acts">{acts(v)}</div>
                </div>
              ))}
            </div>
          </section>
        ))}
      </div>
    );
  return (
    <div className="tasks-list" role="list">
      {groups
        .filter((g) => g.items.length)
        .map((g) => (
          <section key={g.turn} className="tasks-group" data-turn={g.turn}>
            {head(g)}
            {g.items.map((v) => (
              <div key={v.m.key} className="tasks-row" role="listitem" data-cancelled={cancelled(v)} data-open={sameMain(opened, ref(v.m)) || undefined} onClick={(e) => openFrom(e, v.m)}>
                <span className="tasks-pick" />
                <span className="tasks-kind">
                  <ListChecks size={16} />
                </span>
                <div className="tasks-main">
                  <div className="tasks-line">
                    <span className="tasks-title" title={v.m.title}>
                      {v.m.title}
                    </span>
                  </div>
                  {v.turn.turn !== "done" && subs(v)}
                  <div className="tasks-sub">{subLine(v)}</div>
                </div>
                <span className="tasks-acts">{acts(v)}</span>
              </div>
            ))}
          </section>
        ))}
    </div>
  );
}

