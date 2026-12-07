import { useEffect, useState, type ReactNode } from "react";
import { ipc, type AgentCommand, type ProjectRun } from "./ipc";
import { Bot, ChevronRight, Folder, FolderOpen, FolderPlus, Pencil, Play, Plus, Power, RotateCcw, SquareTerminal, Trash2, X } from "./icons";
import { layout, useCardLayout, type CardFolder } from "./cardLayout";
import { useAgentCommands, useRuns, useShells, useTermForm } from "./runs";
import { sameFolder, useTermList } from "./termList";
import { useStore, type TermTab } from "./store";
import { TermIcon, TermName, useTermRunning } from "./TermName";
import { useTermState } from "./termState";
import { openMenu, pointOf } from "./ui/Menu";

/** the project `folder` (a worktree's, or the project's own) belongs to */
const rootOf = (folder: string) => {
  const s = useStore.getState();
  return s.worktrees.find((w) => sameFolder(w.folder, folder))?.root ?? s.repos.find((r) => sameFolder(r.root, folder))?.root ?? null;
};

/** [+] of the 유틸 panel's cards: a new terminal, a new 예약 실행 (each its popup), or a new folder of cards. */
export function newMenu(owner: Element, folder: string) {
  const root = rootOf(folder);
  const form = useTermForm.getState().open;
  openMenu(
    owner,
    [
      { label: "새 터미널", icon: <SquareTerminal size={14} />, onSelect: () => form({ kind: "term", folder }) },
      ...(root ? [{ label: "새 예약 실행", icon: <Play size={14} />, onSelect: () => form({ kind: "run", folder, root }) }] : []),
      { label: "새 폴더", icon: <FolderPlus size={14} />, onSelect: () => useCardLayout.getState().addFolder(folder) },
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

/** a card dragged in the 유틸 panel: its key (cardLayout.ts), or "folder:<id>" */
const CARD_MIME = "application/x-maestro-card";
let dragging: string | null = null;

/** Where a dragged card would land on this slot: before it (its left edge marked), or into a folder. */
function useDrop(onDrop: (key: string) => void) {
  const [over, setOver] = useState(false);
  return {
    over,
    props: {
      onDragOver: (e: React.DragEvent) => {
        if (!e.dataTransfer.types.includes(CARD_MIME)) return;
        e.preventDefault();
        e.stopPropagation();
        e.dataTransfer.dropEffect = "move";
        setOver(true);
      },
      onDragLeave: (e: React.DragEvent) => !e.currentTarget.contains(e.relatedTarget as Node) && setOver(false),
      onDrop: (e: React.DragEvent) => {
        const key = e.dataTransfer.getData(CARD_MIME) || dragging;
        setOver(false);
        if (!key) return;
        e.preventDefault();
        e.stopPropagation();
        onDrop(key);
      },
    },
  };
}

/** A card's place in the grid: dragged by itself (not from its boxes), a drop before it. */
function Slot({ id, onDropBefore, children }: { id: string; onDropBefore: (key: string) => void; children: ReactNode }) {
  const drop = useDrop((key) => key !== id && onDropBefore(key));
  return (
    <div
      className="card-slot"
      data-drop={drop.over || undefined}
      draggable
      onDragStart={(e) => {
        // a box in it (a command being typed) keeps its own drag (selecting text)
        if ((e.target as HTMLElement).closest("input, textarea")) return e.preventDefault();
        dragging = id;
        e.dataTransfer.setData(CARD_MIME, id);
        e.dataTransfer.effectAllowed = "move";
      }}
      onDragEnd={() => (dragging = null)}
      {...drop.props}
    >
      {children}
    </div>
  );
}

/** A folder of cards: ▸ name (count), a click opens or shuts it; a card dropped on its head goes in, at the end. */
function FolderRow({ folder, entry, cards, render, onDropBefore, onDropInto }: {
  folder: string;
  entry: CardFolder;
  cards: string[];
  render: (key: string, into: string) => ReactNode;
  /** a folder dropped on its head: before it */
  onDropBefore: (key: string) => void;
  /** a card dropped on its head or its empty room: in it, at the end */
  onDropInto: (key: string) => void;
}) {
  const lay = useCardLayout.getState();
  const renaming = useCardLayout((s) => s.renaming === entry.id);
  const [name, setName] = useState(entry.name);
  const self = `folder:${entry.id}`;
  const head = useDrop((key) => key !== self && (key.startsWith("folder:") ? onDropBefore(key) : onDropInto(key)));
  const room = useDrop((key) => !key.startsWith("folder:") && onDropInto(key));
  const done = (keep: boolean) => {
    if (keep) lay.renameFolder(folder, entry.id, name);
    else setName(entry.name);
    lay.setRenaming(null);
  };
  return (
    <div className="card-folder" data-open={entry.open || undefined}>
      <div
        className="card-folder-head"
        data-drop={head.over || undefined}
        draggable={!renaming}
        onDragStart={(e) => {
          dragging = `folder:${entry.id}`;
          e.dataTransfer.setData(CARD_MIME, `folder:${entry.id}`);
          e.dataTransfer.effectAllowed = "move";
        }}
        onDragEnd={() => (dragging = null)}
        onClick={() => !renaming && lay.toggle(folder, entry.id)}
        onContextMenu={(e) => {
          e.preventDefault();
          openMenu(
            pointOf(e),
            [
              { label: entry.open ? "접기" : "펴기", onSelect: () => lay.toggle(folder, entry.id) },
              { label: "이름 바꾸기", icon: <Pencil size={14} />, onSelect: () => lay.setRenaming(entry.id) },
              "sep",
              { label: "폴더 풀기", icon: <X size={14} />, onSelect: () => lay.unfold(folder, entry.id) },
            ],
            { owner: e.currentTarget },
          );
        }}
        {...head.props}
      >
        <ChevronRight size={14} className="card-folder-caret" />
        {entry.open ? <FolderOpen size={14} /> : <Folder size={14} />}
        {renaming ? (
          <input
            className="card-folder-name-edit"
            autoFocus
            value={name}
            maxLength={40}
            onFocus={(e) => e.currentTarget.select()}
            onClick={(e) => e.stopPropagation()}
            onChange={(e) => setName(e.target.value)}
            onBlur={() => done(true)}
            onKeyDown={(e) => {
              if (e.key === "Enter") done(true);
              if (e.key === "Escape") done(false);
            }}
          />
        ) : (
          <span className="card-folder-name ellipsis" onDoubleClick={(e) => (e.stopPropagation(), lay.setRenaming(entry.id))}>
            {entry.name}
          </span>
        )}
        <span className="muted">{cards.length}</span>
      </div>
      {entry.open && (
        <div className="term-dash-grid card-folder-body" {...room.props}>
          {cards.length ? cards.map((k) => render(k, entry.id)) : <p className="card-folder-empty muted">카드를 여기로 끌어 놓으세요</p>}
        </div>
      )}
    </div>
  );
}

/**
 * The cards of a worktree in the 유틸 panel (docs/features/ui/util-panel.md): the project's 예약 실행 that don't run
 * here now (one that does is its terminal's card), its terminals, and what its agents run through their shells, in
 * the order the user dragged them, some in folders (cardLayout.ts). `open` says where a card opens its terminal.
 * `empty`: what shows when there is nothing at all.
 */
export function TermCards({ folder, tabs, open, empty }: { folder: string; tabs: TermTab[]; open: (t: TermTab) => void; empty?: ReactNode }) {
  const ended = useTermState((s) => s.ended);
  useTermRunning(tabs.map((t) => t.id));
  const root = useStore((s) => s.worktrees.find((w) => sameFolder(w.folder, folder))?.root ?? s.repos.find((r) => sameFolder(r.root, folder))?.root ?? null);
  const runs = useRuns(root);
  const list = useTermList((s) => s.terms);
  const live = new Set(list.filter((t) => t.run && sameFolder(t.cwd, folder)).map((t) => t.run));
  const idle = runs.filter((r) => !live.has(r.name));
  // the agents working in this folder, and what they run through their shells
  const worktrees = useStore((s) => s.worktrees);
  const agents = worktrees.filter((w) => sameFolder(w.folder, folder));
  const byAgent = useAgentCommands(agents.map((w) => w.path));
  const agentCmds = agents.flatMap((w) => (byAgent[w.path] ?? []).map((c) => ({ ...c, path: w.path, who: w.name })));
  const items = useCardLayout((s) => s.items(folder));
  const lay = useCardLayout.getState();
  // dropped on the grid itself (past the last card): at the end, at the top
  const end = useDrop((k) => move(k, null, null));

  const cards = new Map<string, ReactNode>();
  if (root) for (const r of idle) cards.set(`run:${r.name}`, <RunCard root={root} folder={folder} run={r} />);
  for (const t of tabs) cards.set(`term:${t.id}`, <TermCard tab={t} end={ended[t.id]} open={() => open(t)} close={() => useStore.getState().endTerm(t.id)} />);
  for (const c of agentCmds) cards.set(`agent:${c.path}#${c.pid}`, <AgentCommandCard {...c} />);
  const present = [...cards.keys()];
  const entries = layout(items, present);
  if (!entries.length) return <>{empty ?? <p className="term-dash-empty muted">터미널이 없어요</p>}</>;

  const move = (key: string, before: string | null, into: string | null) => lay.move(folder, present, key, before, into);
  const render = (key: string, into: string | null) => (
    <Slot key={key} id={key} onDropBefore={(k) => !(k.startsWith("folder:") && into) && move(k, key, into)}>
      {cards.get(key)}
    </Slot>
  );
  return (
    <div className="term-dash-grid" {...end.props}>
      {entries.map((e) =>
        "card" in e ? (
          render(e.card, null)
        ) : (
          <FolderRow
            key={e.folder.id}
            folder={folder}
            entry={e.folder}
            cards={e.cards}
            render={render}
            onDropBefore={(k) => move(k, `folder:${e.folder.id}`, null)}
            onDropInto={(k) => move(k, null, e.folder.id)}
          />
        ),
      )}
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
 * A 예약 실행 not running here, as it was saved (changed only in its popup): its name, its shell and folder when not
 * the default, ✎, and ▶ before its command.
 */
function RunCard({ root, folder, run }: { root: string; folder: string; run: ProjectRun }) {
  const shells = useShells();
  const err = useStore.getState().setError;
  const start = () => useStore.getState().addTerminal(folder, { name: run.name, command: run.command, run: run.name, shell: run.shell, dir: run.dir });
  const edit = () => useTermForm.getState().open({ kind: "run", folder, root, run });
  const where = [run.shell && (shells.find((s) => s.id === run.shell)?.name ?? run.shell), run.dir].filter(Boolean).join(" · ");
  return (
    <section
      className="term-card run-card"
      onContextMenu={(e) => {
        e.preventDefault();
        openMenu(
          pointOf(e),
          [
            { label: "실행", icon: <Play size={14} />, onSelect: start },
            { label: "편집", icon: <Pencil size={14} />, onSelect: edit },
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
        <span className="muted ellipsis">{where || "예약 실행"}</span>
        <button className="icon run-edit" title="편집" aria-label={run.name + " 편집"} onClick={edit}>
          <Pencil size={14} />
        </button>
      </header>
      <div className="term-card-line">
        <button className="icon run-go" title="실행" aria-label={run.name + " 실행"} onClick={start}>
          <Play size={14} />
        </button>
        <span className="term-card-cmd ellipsis" title={run.command}>
          {run.command}
        </span>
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
