import { useEffect, useState, type ReactNode } from "react";
import { ipc, type AgentCommand, type ProjectRun } from "./ipc";
import { Bot, Check, Ellipsis, Pencil, Play, Plus, Power, RotateCcw, SquareTerminal, Trash2, X } from "./icons";
import { useAgentCommands, useRunDraft, useRuns } from "./runs";
import { sameFolder, useTermList } from "./termList";
import { useSettings } from "./settings";
import { openTab, useStore, type TermTab } from "./store";
import { TermIcon, TermName, useTermRunning } from "./TermName";
import { useTermState } from "./termState";
import { openMenu, pointOf } from "./ui/Menu";

/** [+] of the cards (the 유틸 panel's, the dashboard's): a new terminal of `folder`, or a new 예약 실행 to write. */
export function newMenu(owner: Element, folder: string) {
  openMenu(
    owner,
    [
      { label: "새 터미널", icon: <SquareTerminal size={14} />, onSelect: () => void useStore.getState().addTerminal(folder) },
      { label: "새 예약 실행", icon: <Play size={14} />, onSelect: () => useRunDraft.getState().set(folder) },
    ],
    { owner },
  );
}

/** Where new terminals open (settings `termPlace`): the dashboard's ⋯ (the 유틸 panel's has it too). */
export function termPlaceMenu(owner: Element) {
  const place = useSettings.getState().termPlace;
  const pick = (p: "side" | "center") => useSettings.getState().set({ termPlace: p });
  openMenu(
    owner,
    [
      { label: "새 터미널은 유틸에", icon: place === "side" ? <Check size={14} /> : undefined, onSelect: () => pick("side") },
      { label: "새 터미널은 탭에", icon: place === "center" ? <Check size={14} /> : undefined, onSelect: () => pick("center") },
    ],
    { owner },
  );
}

const keyOf = (t: TermTab) => `term:${t.id.toLowerCase()}`;

/** A terminal's state in words, and whether it still runs. */
export function termStatus(t: TermTab, end: { code: number | null } | undefined): { text: string; running: boolean; bad: boolean } {
  if (!end) return { text: t.setup ? "준비 중" : "실행 중", running: true, bad: false };
  if (t.setup) return end.code === 0 ? { text: "준비 끝", running: false, bad: false } : { text: `준비 실패${end.code !== null ? ` · ${end.code}` : ""}`, running: false, bad: true };
  return { text: `종료 코드 ${end.code ?? "?"}`, running: false, bad: end.code !== 0 };
}

/**
 * A worktree's terminals dashboard (docs/features/ui/terminal-tab.md "터미널 모음"): over the stage like a terminal,
 * one card per terminal of the folder. A card: what it runs (icon, name, command), and a line to send it a command;
 * one that ended says how and offers 다시 시작. A click on the card opens the terminal. The shells themselves run in
 * the group's terminal views (TermView.tsx), which stay mounted.
 */
export function TermDash({ folder, tabs }: { folder: string; tabs: TermTab[] }) {
  return (
    <div className="term-view term-dash nokey">
      <div className="term-dash-head">
        <b>터미널</b>
        <span className="muted">{tabs.length}</span>
        <span className="spacer" />
        <button className="icon" title="새로 만들기" aria-label="새로 만들기" aria-haspopup="menu" onClick={(e) => newMenu(e.currentTarget, folder)}>
          <Plus size={14} />
        </button>
        <button className="icon" title="터미널 위치" aria-label="터미널 위치" aria-haspopup="menu" onClick={(e) => termPlaceMenu(e.currentTarget)}>
          <Ellipsis size={14} />
        </button>
      </div>
      <TermCards folder={folder} tabs={tabs} open={openTab} />
    </div>
  );
}

/**
 * The cards of a worktree's terminals (the dashboard's, the 유틸 panel's): `open` says where a card opens its terminal.
 * 터미널 종료 (and 닫기 of one that ended) takes it out of the list, every view of it with it. Before them the project's
 * 예약 실행 that don't run here now (one that does is its terminal's card), and a new one being written. `empty`: what
 * shows when there is nothing at all.
 */
export function TermCards({ folder, tabs, open, empty }: { folder: string; tabs: TermTab[]; open: (t: TermTab) => void; empty?: ReactNode }) {
  const ended = useTermState((s) => s.ended);
  useTermRunning(tabs.map((t) => t.id));
  const root = useStore((s) => s.worktrees.find((w) => sameFolder(w.folder, folder))?.root ?? s.repos.find((r) => sameFolder(r.root, folder))?.root ?? null);
  const runs = useRuns(root);
  const list = useTermList((s) => s.terms);
  const live = new Set(list.filter((t) => t.run && sameFolder(t.cwd, folder)).map((t) => t.run));
  const idle = runs.filter((r) => !live.has(r.name));
  const drafting = useRunDraft((s) => s.folder !== null && sameFolder(s.folder, folder));
  // the agents working in this folder, and what they run through their shells
  const worktrees = useStore((s) => s.worktrees);
  const agents = worktrees.filter((w) => sameFolder(w.folder, folder));
  const byAgent = useAgentCommands(agents.map((w) => w.path));
  const agentCmds = agents.flatMap((w) => (byAgent[w.path] ?? []).map((c) => ({ ...c, path: w.path, who: w.name })));
  if (!tabs.length && !idle.length && !agentCmds.length && !(drafting && root)) return <>{empty ?? <p className="term-dash-empty muted">터미널이 없어요</p>}</>;
  return (
    <div className="term-dash-grid">
      {drafting && root && <RunEditor root={root} done={() => useRunDraft.getState().set(null)} />}
      {root && idle.map((r) => <RunCard key={r.name} root={root} folder={folder} run={r} />)}
      {tabs.map((t) => (
        <TermCard key={t.id} tab={t} end={ended[t.id]} open={() => open(t)} close={() => useStore.getState().endTerm(t.id)} />
      ))}
      {agentCmds.map((c) => (
        <AgentCommandCard key={c.path + c.pid} {...c} />
      ))}
    </div>
  );
}

/** how long since `ms` (epoch ms), short: "40초", "12분", "2시간 5분" */
function since(ms: number, now: number): string {
  const s = Math.max(0, Math.floor((now - ms) / 1000));
  if (s < 60) return `${s}초`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}분`;
  return `${Math.floor(m / 60)}시간${m % 60 ? ` ${m % 60}분` : ""}`;
}

/**
 * A command an agent runs through its shell (a dev server, a watcher, a long build), seen in the process list: who
 * runs it, the command, how long, and 종료. Read only: its output is the agent's.
 */
function AgentCommandCard({ path, who, pid, command, started }: AgentCommand & { path: string; who: string }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 10_000);
    return () => window.clearInterval(t);
  }, []);
  const stop = () => void ipc.stopAgentCommand(path, pid).catch(useStore.getState().setError);
  return (
    <section className="term-card run-card">
      <header>
        <Bot size={14} className="run-icon" />
        <span className="term-card-name ellipsis" title={who}>
          {who}
        </span>
        <span className="spacer" />
        <span className="muted">{since(started, now)}째</span>
      </header>
      <div className="term-card-line agent-cmd-line">
        <span className="term-card-prompt" aria-hidden>
          ›
        </span>
        <span className="term-card-cmd ellipsis" title={command}>
          {command}
        </span>
        <span className="spacer" />
        <button className="icon run-go" title="종료" aria-label={`${command} 종료`} onClick={stop}>
          <Power size={14} />
        </button>
      </div>
    </section>
  );
}

/**
 * A 예약 실행 not running here: its name, ✎ to change it, and the line with ▶ before its command (Enter does the same).
 * The command can be changed for this once before running it; 명령 저장 keeps the change.
 */
function RunCard({ root, folder, run }: { root: string; folder: string; run: ProjectRun }) {
  const [text, setText] = useState(run.command);
  const [editing, setEditing] = useState(false);
  useEffect(() => setText(run.command), [run.command]);
  const err = useStore.getState().setError;
  if (editing) return <RunEditor root={root} from={run} done={() => setEditing(false)} />;
  const start = () => {
    const command = text.trim();
    if (command) useStore.getState().addTerminal(folder, { name: run.name, command, run: run.name });
  };
  const changed = text.trim() !== run.command && !!text.trim();
  return (
    <section
      className="term-card run-card"
      onContextMenu={(e) => {
        e.preventDefault();
        openMenu(
          pointOf(e),
          [
            { label: "실행", icon: <Play size={14} />, onSelect: start },
            { label: "편집", icon: <Pencil size={14} />, onSelect: () => setEditing(true) },
            ...(changed ? [{ label: "명령 저장", icon: <Check size={14} />, onSelect: () => void ipc.putProjectRun(root, run.name, text).catch(err) }] : []),
            "sep" as const,
            { label: "지우기", icon: <Trash2 size={14} />, danger: true, onSelect: () => void ipc.removeProjectRun(root, run.name).catch(err) },
          ],
          { owner: e.currentTarget },
        );
      }}
    >
      <header>
        <span className="term-card-name ellipsis" title={run.name}>
          {run.name}
        </span>
        <span className="spacer" />
        <span className="muted">예약 실행</span>
        <button className="icon run-edit" title="편집" aria-label={run.name + " 편집"} onClick={() => setEditing(true)}>
          <Pencil size={14} />
        </button>
      </header>
      <form
        className="term-card-line"
        onSubmit={(e) => {
          e.preventDefault();
          start();
        }}
      >
        <button type="submit" className="icon run-go" title="실행" aria-label={run.name + " 실행"} disabled={!text.trim()}>
          <Play size={14} />
        </button>
        <input value={text} onChange={(e) => setText(e.target.value)} aria-label={run.name + " 명령"} spellCheck={false} />
      </form>
    </section>
  );
}

/** what the command box of a new 예약 실행 shows, and what Tab in it fills in */
const RUN_EXAMPLE = "npm run dev";

/**
 * A 예약 실행 being written (새 예약 실행, `from` absent) or changed (편집): its name and command; Enter (or 저장) saves
 * it to the project, Esc or 취소 drops it. A new name renames it. Tab in an empty command box fills in the example.
 */
function RunEditor({ root, from, done }: { root: string; from?: ProjectRun; done: () => void }) {
  const [name, setName] = useState(from?.name ?? "");
  const [command, setCommand] = useState(from?.command ?? "");
  const ok = !!name.trim() && !!command.trim();
  const save = () => {
    if (!ok) return;
    const renamed = from && from.name !== name.trim();
    ipc
      .putProjectRun(root, name, command)
      .then(() => (renamed ? ipc.removeProjectRun(root, from.name) : undefined))
      .then(done, useStore.getState().setError);
  };
  const keys = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") done();
    if (e.key === "Enter") {
      e.preventDefault();
      save();
    }
  };
  return (
    <section className="term-card run-card run-draft">
      <header>
        <input className="run-name" value={name} onChange={(e) => setName(e.target.value)} onKeyDown={keys} placeholder="이름" aria-label="예약 실행 이름" autoFocus spellCheck={false} maxLength={40} />
        <button className="ghost" onClick={done}>
          취소
        </button>
        <button className="ghost" onClick={save} disabled={!ok}>
          저장
        </button>
      </header>
      <div className="term-card-line">
        <Play size={14} className="run-icon" />
        <input
          value={command}
          onChange={(e) => setCommand(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Tab" && !e.shiftKey && !command) {
              e.preventDefault();
              setCommand(RUN_EXAMPLE);
              return;
            }
            keys(e);
          }}
          placeholder={RUN_EXAMPLE}
          aria-label="예약 실행 명령"
          spellCheck={false}
        />
      </div>
    </section>
  );
}

function TermCard({ tab, end, open, close }: { tab: TermTab; end: { code: number | null } | undefined; open: () => void; close: () => void }) {
  const [line, setLine] = useState("");
  const running = useTermState((s) => s.running[tab.id]);
  const st = termStatus(tab, end);
  const again = () => useTermState.getState().rerun(tab.id);
  const send = () => {
    if (!line.trim()) return;
    ipc.ptyWrite(keyOf(tab), `${line}\r`).catch(useStore.getState().setError);
    setLine("");
  };
  // the dot: the shell ended (how), a program running in it (blue), or at its prompt the last command's result, kept
  // until the next one (green, red); colourless before the first (or where the shell can't say, cmd)
  const last = st.running && !tab.setup && !running?.program ? running?.last : null;
  const dot = !st.running ? (st.bad ? "bad" : "ok") : tab.setup || running?.program ? "on" : last ? (last.code === 0 ? "ok" : "bad") : "idle";
  // the words beside the name: what runs now, else the last command (and its code when it failed)
  const command = st.running ? (running?.command ?? last?.command ?? null) : null;
  const failed = last && last.code !== 0 ? last.code : null;
  return (
    <section
      className="term-card"
      data-state={dot}
      onClick={open}
      onContextMenu={(e) => {
        e.preventDefault();
        openMenu(
          pointOf(e),
          [
            { label: "열기", onSelect: open },
            { label: "이름 바꾸기", icon: <Pencil size={14} />, onSelect: () => useTermState.getState().setRenaming(tab.id) },
            ...(!st.running && !tab.setup ? [{ label: "다시 시작", icon: <RotateCcw size={14} />, onSelect: again }] : []),
            "sep" as const,
            st.running ? { label: "터미널 종료", icon: <Power size={14} />, danger: true, onSelect: close } : { label: "닫기", icon: <X size={14} />, onSelect: close },
          ],
          { owner: e.currentTarget },
        );
      }}
    >
      <header>
        <TermIcon running={running} />
        <TermName tab={tab} className="term-card-name ellipsis" dblclick />
        {command && (
          <span className="term-card-cmd ellipsis" title={command}>
            {command}
          </span>
        )}
        <span className="spacer" />
        {(!st.running || tab.setup) && <span className={st.bad ? "err" : "muted"}>{st.text}</span>}
        {failed !== null && <span className="err">코드 {failed}</span>}
        <span className="term-dot" data-state={dot} aria-hidden />
      </header>
      {st.running && !tab.setup ? (
        <form
          className="term-card-line"
          onClick={(e) => e.stopPropagation()}
          onContextMenu={(e) => e.stopPropagation()}
          onSubmit={(e) => {
            e.preventDefault();
            send();
          }}
        >
          <span className="term-card-prompt" aria-hidden>
            ›
          </span>
          <input value={line} onChange={(e) => setLine(e.target.value)} placeholder="명령 보내기" aria-label={`${tab.name}에 명령 보내기`} spellCheck={false} />
        </form>
      ) : !st.running ? (
        <div className="term-card-line" onClick={(e) => e.stopPropagation()}>
          <span className="spacer" />
          {!tab.setup && (
            <button className="ghost" onClick={again}>
              다시 시작
            </button>
          )}
          <button className="ghost" onClick={close}>
            닫기
          </button>
        </div>
      ) : null}
    </section>
  );
}
