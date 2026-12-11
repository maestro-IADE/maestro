import { useCallback, useEffect, useMemo, useState } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { ipc } from "./ipc";
import { useAttention, useStore } from "./store";
import { useChatAsks } from "./chatAsks";
import { useAsked } from "./asked";
import { samePath } from "./attention";
import { lookOf } from "./taskLook";
import { agentLabel } from "./agents";
import { refreshTasks, taskFileOf, useAgentTaskFiles, wantTasks } from "./agentTaskStore";
import { isGone } from "./taskFresh";
import { TASK_MD } from "./TaskSide";
import { openMenu, type MenuItem } from "./ui/Menu";
import { ArrowLeft, CaretIcon, Check, Ellipsis, ExternalLink, ListChecks, Play, X } from "./icons";
import { ago, agentFolder, INBOX, issueRef, mainRows, mainTurn, movedTo, subsWord, TURNS, type AgentMain, type MainRow } from "./tasksModel";
import { openMain, sameMain, showInChat, startMain, useMainOpen, useTaskWindows, writeMain, type MainRef } from "./taskOpen";
import { TaskHandOff } from "./TaskHandOff";
import { NewTask } from "./NewTask";

// A 작업 read as an issue is (docs/features/agents/tasks.md "작업 열기"): in the 유틸 panel, its head (title, where it
// stands, whose it is, its buttons) and its body (what and why, its subs as To do, when it's done, what it left). The
// panel's 작업 tab lists the project's 작업 that aren't done, the user's first (확인 필요 · 진행 중 · 할 일).

/** Where an agent's 작업 stands, as an issue handed to it would (questions it put to the user count: 확인 필요). */
export function useMainLook() {
  const worktrees = useStore((s) => s.worktrees);
  const attention = useAttention();
  const asks = useChatAsks((s) => s.byAgent);
  const asked = useAsked((s) => s.list);
  return useCallback(
    (agent: string) => {
      const wt = agent === INBOX ? undefined : (worktrees.find((w) => samePath(w.path, agent)) ?? worktrees.find((w) => samePath(w.path, agentFolder(agent))));
      return { wt, look: wt ? lookOf(wt, attention, asks, asked) : null };
    },
    [worktrees, attention, asks, asked],
  );
}

/** The 작업 board on a project, in its 작업 tab (the 작업 open in the panel stays open beside it). */
export function showBoard(root: string) {
  useAgentTaskFiles.setState({ show: root });
  useStore.getState().openSystem("tasks");
}

/** The buttons a 작업 gets, the same wherever it shows (the board, the panel): its group decides the first. */
export function mainActs(m: MainRow, turn: ReturnType<typeof mainTurn>, at: string | undefined) {
  const s = useStore.getState();
  const ref: MainRef = { root: m.root, agent: m.agent, id: m.id };
  const act = (what: "done" | "cancel" | "reopen" | "share" | "keep" | "remove") =>
    void ipc.agentTaskAct(m.root, m.agent, what, String(m.id)).catch((e) => s.setError(String(e)));
  const finished = m.status === "done" || m.status === "cancelled";
  const more = (owner: Element) => {
    const items: MenuItem[] = [{ label: "수정", onSelect: () => writeMain({ root: m.root, agent: m.agent, id: m.id }) }];
    if (m.status === "todo" && m.agent !== INBOX) items.push({ label: "다른 에이전트로 시작…", onSelect: () => startMain(ref) });
    if (!finished) items.push({ label: "취소", onSelect: () => act("cancel") });
    else items.push({ label: "다시 열기", onSelect: () => act("reopen") });
    if (m.issue) items.push({ label: `이슈 ${issueRef(m.issue)} 열기`, onSelect: () => void ipc.openLink(m.issue).catch((e) => s.setError(String(e))) });
    else if (m.status !== "cancelled") items.push({ label: "이슈로 공유", onSelect: () => act("share") });
    items.push({ label: "작업 보드에서 보기", onSelect: () => showBoard(m.root) });
    items.push("sep", { label: "등록 취소", danger: true, onSelect: () => act("remove") });
    openMenu(owner, items, { minWidth: 200 });
  };
  return { ref, act, more, finished, todo: m.status === "todo", asking: m.status === "todo" && !!m.ask, answer: turn.act === "answer", at };
}

/** The 유틸 panel's 작업 tab: one 작업 read in full when one is open, else (`listed`) the project's that aren't done. */
export function UtilTasks({ root, listed }: { root: string | null; listed: boolean }) {
  const open = useMainOpen((s) => s.open);
  if (open) return <TaskMainView key={`${open.root}|${open.agent}#${open.id}`} at={open} back={listed} />;
  if (!listed) return <p className="term-dash-empty muted">작업을 고르세요</p>;
  if (!root) return <p className="term-dash-empty muted">프로젝트를 고르세요</p>;
  return <MainList root={root} />;
}

const FOLD_KEY = "maestro.utilTasksFolded";

function MainList({ root }: { root: string }) {
  useEffect(() => wantTasks(root), [root]);
  const files = useAgentTaskFiles((s) => s.byRoot[root]);
  const lookAt = useMainLook();
  const select = useStore((s) => s.select);
  const groups = useMemo(() => {
    const view = mainRows([{ root, files: files ?? [] }]).map((m) => {
      const { wt, look } = lookAt(m.agent);
      return { m, wt, turn: mainTurn(m, look), at: look?.at };
    });
    // done is the board's: here, what still waits on someone
    return TURNS.filter(([t]) => t !== "done").map(([turn, label]) => ({ turn, label, items: view.filter((v) => v.turn.turn === turn) }));
  }, [files, root, lookAt]);
  const none = groups.every((g) => !g.items.length);
  // a group folded to its head (kept across restarts)
  const [folded, setFolded] = useState<string[]>(() => {
    try {
      return JSON.parse(localStorage.getItem(FOLD_KEY) ?? "[]");
    } catch {
      return [];
    }
  });
  const fold = (turn: string) => {
    const next = folded.includes(turn) ? folded.filter((t) => t !== turn) : [...folded, turn];
    setFolded(next);
    localStorage.setItem(FOLD_KEY, JSON.stringify(next));
  };
  return (
    <div className="util-tasks">
      {files === undefined ? (
        <p className="muted tasks-empty">읽는 중…</p>
      ) : none ? (
        <p className="muted tasks-empty">남은 작업이 없어요</p>
      ) : (
        groups
          .filter((g) => g.items.length)
          .map((g) => (
            <section key={g.turn} className="tasks-group" data-turn={g.turn} data-folded={folded.includes(g.turn) || undefined}>
              <button type="button" className="tasks-group-head util-group-head" aria-expanded={!folded.includes(g.turn)} onClick={() => fold(g.turn)}>
                <span className="tool-caret caret" data-open={!folded.includes(g.turn) || undefined}><CaretIcon /></span>
                <span className="tasks-group-dot" />
                <span className="util-group-label">{g.label}</span>
                <span className="tasks-group-count">{g.items.length}</span>
              </button>
              {!folded.includes(g.turn) && g.items.map(({ m, wt, turn, at }) => {
                const a = mainActs(m, turn, at);
                return (
                  <div key={m.key} className="util-task-row" role="button" tabIndex={0} onClick={(e) => !(e.target as Element).closest("button") && openMain(a.ref)}>
                    <div className="util-task-title">{m.title}</div>
                    <div className="tasks-sub">
                      {turn.word && <span className="tasks-turn" data-tone={turn.tone}>{turn.word}</span>}
                      <span>{wt ? wt.name || agentLabel(wt.adapterId) : "에이전트 없음"}</span>
                      {subsWord(m) && <span>{subsWord(m)}</span>}
                    </div>
                    <span className="util-task-acts">
                      {a.todo ? (
                        <button className="sys-btn primary" onClick={() => startMain(a.ref)}>시작</button>
                      ) : a.answer && (at || wt) ? (
                        <button className="sys-btn primary" onClick={() => select((at ?? wt?.path)!, true)}>답하기</button>
                      ) : null}
                    </span>
                  </div>
                );
              })}
            </section>
          ))
      )}
    </div>
  );
}

/** One 작업 in full, as the panel reads an issue. */
export function TaskMainView({ at, back }: { at: MainRef; back?: boolean }) {
  useEffect(() => wantTasks(at.root), [at.root]);
  const m = useAgentTaskFiles((s) => taskFileOf(s, at.root, at.agent)?.mains.find((x) => x.id === at.id));
  // the cached copy may be older than the task (made or changed by another process): read again on open, and only
  // a read made since then may say it is gone
  // `fresh`: a whole read since opening; `partial`: that read failed or had an unreadable file (kept the old copy)
  const [fresh, setFresh] = useState(false);
  const [partial, setPartial] = useState(false);
  useEffect(() => {
    let live = true;
    setFresh(false);
    setPartial(false);
    void refreshTasks(at.root).then((whole) => {
      if (!live) return;
      setFresh(whole);
      setPartial(!whole);
    });
    return () => {
      live = false;
    };
  }, [at.root, at.agent, at.id]);
  const loaded = fresh;
  const lookAt = useMainLook();
  const select = useStore((s) => s.select);
  const close = () => useMainOpen.setState({ open: null });
  // taken off the list (등록 취소) while open: back to where it was opened from
  useEffect(() => {
    if (isGone(fresh, !!m)) close();
  }, [fresh, !m]);
  // what auto closed, looked at now: out of 확인 필요
  const unseen = !!m?.check;
  useEffect(() => {
    if (unseen) void ipc.agentTaskCall(at.root, at.agent, "seen", { id: String(at.id) }).catch(() => {});
  }, [unseen, at.root, at.agent, at.id]);
  if (!m)
    return (
      <div className="tasks-side">
        <header className="tasks-side-head">
          {back && <BackButton />}
          <h3 className="muted">{loaded ? "없는 작업이에요" : partial ? "작업 파일을 읽을 수 없어요" : "읽는 중…"}</h3>
          {!back && <CloseButton onClick={close} />}
        </header>
      </div>
    );
  // started on another agent: where it went
  const went = m.status === "moved" ? movedTo(m) : null;
  if (went) {
    const to = useStore.getState().worktrees.find((w) => samePath(w.path, went.agent));
    return (
      <div className="tasks-side">
        <header className="tasks-side-head">
          {back && <BackButton />}
          <h3>{m.title}</h3>
          {!back && <CloseButton onClick={close} />}
        </header>
        <div className="tasks-side-meta">
          <div className="tasks-sub">
            <span>{to ? `${to.name || agentLabel(to.adapterId)}에게 넘김` : "다른 에이전트에게 넘김"}</span>
          </div>
          <div className="tasks-acts">
            <button className="sys-btn" onClick={() => openMain({ root: at.root, agent: went.agent, id: went.id })}>넘긴 작업 보기</button>
          </div>
        </div>
      </div>
    );
  }
  const row: MainRow = { ...m, root: at.root, agent: at.agent, key: `${at.agent}#${m.id}` };
  const { wt, look } = lookAt(at.agent);
  const turn = mainTurn(m, look);
  const a = mainActs(row, turn, look?.at);
  const done = m.subs.filter((s) => s.done).length;
  return (
    <div className="tasks-side" aria-label={`작업 ${m.id} ${m.title}`}>
      <header className="tasks-side-head">
        {back && <BackButton />}
        <span className="tasks-kind" data-state={a.finished ? "closed" : "open"}>
          <ListChecks size={16} />
        </span>
        <h3>
          {m.title} <span className="tasks-num muted">작업 {m.id}</span>
        </h3>
        {!back && <CloseButton onClick={close} />}
      </header>
      <div className="tasks-side-meta">
        <div className="tasks-sub">
          <span className="tasks-turn" data-tone={turn.tone}>{turn.word || TURNS.find(([k]) => k === turn.turn)?.[1]}</span>
          <span>{wt ? wt.name || agentLabel(wt.adapterId) : "에이전트 없음"}</span>
          {m.issue && <span title={m.issue}>{issueRef(m.issue)}</span>}
          <span title={new Date(m.updated).toISOString()}>{ago(new Date(m.updated).toISOString(), Date.now())}</span>
        </div>
        <div className="tasks-acts">
          {a.asking && (
            <button className="sys-btn primary" onClick={() => a.act("keep")}>등록</button>
          )}
          {a.todo ? (
            <button className={a.asking ? "sys-btn" : "sys-btn primary"} onClick={() => startMain(a.ref)}>
              <Play size={12} />
              시작
            </button>
          ) : a.answer && (a.at || wt) ? (
            <button className="sys-btn primary" onClick={() => select((a.at ?? wt?.path)!, true)}>답하기</button>
          ) : !a.finished && turn.turn === "mine" ? (
            <button className="sys-btn primary" onClick={() => a.act("done")}>
              <Check size={12} />
              완료
            </button>
          ) : a.finished ? (
            <button className="sys-btn" onClick={() => a.act("reopen")}>다시 열기</button>
          ) : null}
          {wt && (
            <button className="sys-btn" onClick={() => showInChat(a.ref, () => select(wt.path, true))}>대화 보기</button>
          )}
          {m.issue && (
            <button className="icon" title="이슈 열기" aria-label="이슈 열기" onClick={() => void ipc.openLink(m.issue).catch(() => {})}>
              <ExternalLink size={14} />
            </button>
          )}
          <button className="icon" title="더 보기" aria-label="더 보기" onClick={(e) => a.more(e.currentTarget)}>
            <Ellipsis size={14} />
          </button>
        </div>
      </div>
      <div className="tasks-side-body">
        <MainBody m={m} done={done} />
      </div>
    </div>
  );
}

/** A 작업's body, as an issue's: Now, To do, Done when, what it left. */
export function MainBody({ m, done, quiet }: { m: AgentMain; done: number; quiet?: boolean }) {
  return (
    <div className="main-body">
      {m.now.trim() ? (
        <div className="md tasks-md">
          <Markdown remarkPlugins={[remarkGfm]} components={TASK_MD}>{m.now}</Markdown>
        </div>
      ) : (
        !quiet && <p className="muted">내용 없음</p>
      )}
      {m.subs.length > 0 && (
        <section>
          <h4 className="main-body-head">
            세부 <span className="muted">{done}/{m.subs.length}</span>
          </h4>
          <ul className="tasks-subs main-body-subs">
            {m.subs.map((s) => (
              <li key={s.id} data-done={s.done || undefined} title={s.result || undefined}>
                <span className="tasks-subs-box">{s.done && <Check size={10} />}</span>
                <span>{s.line}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
      {m.doneWhen.trim() && (
        <section>
          <h4 className="main-body-head">완료 기준</h4>
          <p className="main-body-text">{m.doneWhen}</p>
        </section>
      )}
      {m.results.length > 0 && (
        <section>
          <h4 className="main-body-head">결과</h4>
          <ul className="main-body-results">
            {m.results.map((r) => (
              <li key={r}>
                {/^https?:\/\//u.test(r) ? (
                  <a href={r} onClick={(e) => (e.preventDefault(), void ipc.openLink(r).catch(() => {}))}>{r}</a>
                ) : (
                  <code>{r}</code>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

function BackButton() {
  return (
    <button className="icon" title="작업 목록" aria-label="작업 목록" onClick={() => useMainOpen.setState({ open: null })}>
      <ArrowLeft size={14} />
    </button>
  );
}

function CloseButton({ onClick }: { onClick: () => void }) {
  return (
    <button className="icon" title="닫기" aria-label="닫기" onClick={onClick}>
      <X size={14} />
    </button>
  );
}

export { sameMain };

/** The 시작 and 새 작업 windows, asked for from anywhere (taskOpen.ts); mounted once at the app's root. */
export function TaskWindows() {
  const { start, write } = useTaskWindows();
  const m = useAgentTaskFiles((s) => (start ? taskFileOf(s, start.root, start.agent)?.mains.find((x) => x.id === start.id) : undefined));
  useEffect(() => {
    if (start) return wantTasks(start.root);
  }, [start?.root]);
  return (
    <>
      {start && m && (
        <TaskHandOff
          kind="issue"
          rows={[]}
          labels={[]}
          main={{ ...m, root: start.root, agent: start.agent, key: `${start.agent}#${m.id}` }}
          onClose={() => useTaskWindows.setState({ start: null })}
          onDone={() => {}}
        />
      )}
      {write && <NewTask root={write.root} agent={write.agent} id={write.id} onClose={() => useTaskWindows.setState({ write: null })} />}
    </>
  );
}
