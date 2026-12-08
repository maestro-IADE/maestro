import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ipc, type AgentCommand, type ProjectRun } from "./ipc";
import { AppWindow, Bot, ChevronRight, FolderPlus, Globe, Pencil, Share, Play, Plus, Power, Puzzle, RotateCcw, Square, SquareTerminal, Trash2, X } from "./icons";
import { openInWeb, useFoundOf } from "./termAddr";
import { attachTerm } from "./termRefs";
import { isDefaultGroup, layout, moved, useCardLayout, type CardFolder, type CardItem } from "./cardLayout";
import { useAgentCommands, useRuns, useShells, useTermForm } from "./runs";
import { sameFolder, useTermList } from "./termList";
import { useStore, type TermTab } from "./store";
import { TermIcon, TermName, useTermRunning } from "./TermName";
import { useTermState, type TermRunning } from "./termState";
import { openMenu, pointOf, type MenuItem } from "./ui/Menu";

/** the project `folder` (a worktree's, or the project's own) belongs to */
const rootOf = (folder: string) => {
  const s = useStore.getState();
  return s.worktrees.find((w) => sameFolder(w.folder, folder))?.root ?? s.repos.find((r) => sameFolder(r.root, folder))?.root ?? null;
};

/** What can be made among the 유틸 panel's cards: a new terminal, a new 예약 실행 (each its popup), or a new group of cards. */
export function newItems(folder: string): MenuItem[] {
  const root = rootOf(folder);
  const form = useTermForm.getState().open;
  return [
    { label: "새 터미널", icon: <SquareTerminal size={14} />, onSelect: () => form({ kind: "term", folder }) },
    ...(root ? [{ label: "새 예약 실행", icon: <Play size={14} />, onSelect: () => form({ kind: "run", folder, root }) }] : []),
    { label: "새 그룹", icon: <FolderPlus size={14} />, onSelect: () => useCardLayout.getState().addFolder(folder) },
  ];
}

/** no terminal and no 예약 실행 here: its icon, and the two ways to start one, in the middle of the panel */
export function TermEmpty({ folder, add }: { folder: string; add: () => void }) {
  const root = rootOf(folder);
  return (
    <div className="util-empty">
      <SquareTerminal size={32} strokeWidth={1.25} />
      <div className="util-empty-acts">
        <button onClick={add}>
          <Plus size={14} />새 터미널
        </button>
        {root && (
          <button className="ghost" onClick={() => useTermForm.getState().open({ kind: "run", folder, root })}>
            <Play size={14} />새 예약 실행
          </button>
        )}
      </div>
    </div>
  );
}

export function newMenu(owner: Element, folder: string) {
  openMenu(owner, newItems(folder), { owner });
}

const keyOf = (t: TermTab) => `term:${t.id.toLowerCase()}`;

/** 열기 in the right-click menu of a card or a list row (TermRows.tsx): where, picked there — the 유틸 panel, or a tab */
export const openItem = (t: TermTab): MenuItem => ({
  label: "열기",
  choices: [
    { icon: <Puzzle size={14} />, title: "유틸에서 열기", onSelect: () => useStore.getState().showTermSide(t) },
    { icon: <AppWindow size={14} />, title: "탭에서 열기", onSelect: () => useStore.getState().popOutSideTerm(t.id) },
  ],
});

/** Each 예약 실행's terminal among `tabs`: the first that runs it (a card or a row shows it as the 예약 실행's). */
export function runTermsOf(runs: ProjectRun[], tabs: TermTab[]): Map<string, TermTab> {
  const of = new Map<string, TermTab>();
  for (const t of tabs) if (t.run && runs.some((r) => r.name === t.run) && !of.has(t.run)) of.set(t.run, t);
  return of;
}

/**
 * ▶ and ■ of a 예약 실행 (its card, its row in the lists): ▶ starts it (a new terminal), or runs it again in its
 * terminal (typed into the live shell, or the shell started again with what is saved now once it ended); ■ stops
 * what runs (Ctrl+C). `busy`: a program runs in it (■ shows instead of ▶).
 */
export function useRunControl(folder: string, run: ProjectRun, term: TermTab | undefined, end: { code: number | null } | undefined) {
  const running = useTermState((s) => (term ? s.running[term.id] : undefined));
  const st = term ? termStatus(term, end) : null;
  const err = useStore.getState().setError;
  const start = () => {
    if (!term) return useStore.getState().addTerminal(folder, { name: run.name, command: run.command, run: run.name, shell: run.shell, dir: run.dir });
    if (!st?.running) {
      useTermList.getState().patch(term.id, { command: run.command, shell: run.shell, dir: run.dir });
      return useTermState.getState().rerun(term.id);
    }
    ipc.ptyWrite(keyOf(term), `${run.command}\r`).catch(err);
  };
  const stop = () => term && void ipc.ptyWrite(keyOf(term), "\x03").catch(err);
  return { running, st, busy: !!st?.running && !!running?.program, start, stop };
}

/** ▶ (■ while it runs) of a 예약 실행 */
export function RunButton({ name, busy, start, stop, className = "" }: { name: string; busy: boolean; start: () => void; stop: () => void; className?: string }) {
  return busy ? (
    <button className={`icon run-go run-stop ${className}`} title="중지" aria-label={name + " 중지"} onClick={(e) => (e.stopPropagation(), stop())}>
      <Square size={14} />
    </button>
  ) : (
    <button className={`icon run-go ${className}`} title="실행" aria-label={name + " 실행"} onClick={(e) => (e.stopPropagation(), start())}>
      <Play size={14} />
    </button>
  );
}

/**
 * A terminal's dot (cards and list rows): the shell ended (ok, bad), a program running in it (on, blue; a setup
 * always), or at its prompt the last command's result, kept until the next one (ok, bad); idle before the first (or
 * where the shell can't say, cmd).
 */
export function termDot(t: TermTab, end: { code: number | null } | undefined, running: TermRunning | undefined): "on" | "ok" | "bad" | "idle" {
  const st = termStatus(t, end);
  if (!st.running) return st.bad ? "bad" : "ok";
  if (t.setup || running?.program) return "on";
  const last = running?.last;
  return last ? (last.code === 0 ? "ok" : "bad") : "idle";
}

/** A terminal's state in words, and whether it still runs. */
export function termStatus(t: TermTab, end: { code: number | null } | undefined): { text: string; running: boolean; bad: boolean } {
  if (!end) return { text: t.setup ? "준비 중" : "실행 중", running: true, bad: false };
  if (t.setup) return end.code === 0 ? { text: "준비 끝", running: false, bad: false } : { text: `준비 실패${end.code !== null ? ` · ${end.code}` : ""}`, running: false, bad: true };
  return { text: `종료 코드 ${end.code ?? "?"}`, running: false, bad: end.code !== 0 };
}

/** a card dragged in the 유틸 panel: its key (cardLayout.ts), or "folder:<id>" for a group */
const CARD_MIME = "application/x-maestro-card";

/** A card's place in the grid, dragged by itself (not from its boxes). */
function Slot({ id, dragging, start, children }: { id: string; dragging: boolean; start: (key: string) => void; children: ReactNode }) {
  return (
    <div
      className="card-slot"
      data-key={id}
      data-dragging={dragging || undefined}
      draggable
      onDragStart={(e) => {
        // a box in it (a command being typed) keeps its own drag (selecting text)
        if ((e.target as HTMLElement).closest("input, textarea")) return e.preventDefault();
        e.dataTransfer.setData(CARD_MIME, id);
        e.dataTransfer.effectAllowed = "move";
        start(id);
      }}
    >
      {children}
    </div>
  );
}

/** A group of cards: ▸ name (count), a click opens or shuts it. Cards dragged over its head or its empty room go in. */
function FolderRow({ folder, entry, cards, render, dragging, holds, start }: {
  folder: string;
  entry: CardFolder;
  cards: string[];
  render: (key: string, into: string) => ReactNode;
  /** the group itself is being dragged */
  dragging: boolean;
  /** the card being dragged would land in it */
  holds: boolean;
  start: (key: string) => void;
}) {
  const lay = useCardLayout.getState();
  const renaming = useCardLayout((s) => s.renaming === entry.id);
  const [name, setName] = useState(entry.name);
  const done = (keep: boolean) => {
    if (keep) lay.renameFolder(folder, entry.id, name);
    else setName(entry.name);
    lay.setRenaming(null);
  };
  return (
    <div className="card-folder" data-key={`folder:${entry.id}`} data-open={entry.open || undefined} data-dragging={dragging || undefined}>
      <div
        className="card-folder-head"
        data-drop={holds || undefined}
        draggable={!renaming}
        onDragStart={(e) => {
          e.dataTransfer.setData(CARD_MIME, `folder:${entry.id}`);
          e.dataTransfer.effectAllowed = "move";
          start(`folder:${entry.id}`);
        }}
        onClick={() => !renaming && lay.toggle(folder, entry.id)}
        onContextMenu={(e) => {
          e.preventDefault();
          openMenu(
            pointOf(e),
            [
              { label: entry.open ? "접기" : "펴기", onSelect: () => lay.toggle(folder, entry.id) },
              { label: "이름 바꾸기", icon: <Pencil size={14} />, onSelect: () => lay.setRenaming(entry.id) },
              ...(isDefaultGroup(entry) ? [] : ["sep" as const, { label: "그룹 풀기", icon: <X size={14} />, onSelect: () => lay.unfold(folder, entry.id) }]),
            ],
            { owner: e.currentTarget },
          );
        }}
      >
        <ChevronRight size={14} className="card-folder-caret" />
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
        <div className="term-dash-grid card-folder-body">
          {cards.length ? cards.map((k) => render(k, entry.id)) : <p className="card-folder-empty muted">카드를 여기로 끌어 놓으세요</p>}
        </div>
      )}
    </div>
  );
}

/** where a card or group lies in the window, without the slide it is in now: `in` the group it sits in (its place then relative to it) */
type Spot = { x: number; y: number; in: string | null };
const shiftOf = (n: Element) => {
  const t = getComputedStyle(n).transform;
  const m = t && t !== "none" ? new DOMMatrixReadOnly(t) : null;
  return { x: m?.m41 ?? 0, y: m?.m42 ?? 0 };
};

/**
 * Cards that change places slide there (FLIP): each render measures where every `[data-key]` in `grid` lies; when
 * `animate` says so, one that moved starts where it was and slides to its new place.
 */
function useSlide(grid: React.RefObject<HTMLDivElement | null>, animate: React.MutableRefObject<boolean>) {
  const spots = useRef(new Map<string, Spot>());
  const measure = (play: boolean) => {
    const el = grid.current;
    if (!el) return;
    const next = new Map<string, Spot>();
    const groups = new Map<string, { x: number; y: number }>();
    for (const n of el.querySelectorAll<HTMLElement>("[data-key]")) {
      const key = n.dataset.key!;
      const group = n.parentElement?.closest<HTMLElement>(".card-folder") ?? null;
      const own = shiftOf(n);
      const up = group ? shiftOf(group) : { x: 0, y: 0 };
      const r = n.getBoundingClientRect();
      let x = r.left - own.x - up.x;
      let y = r.top - own.y - up.y;
      const gid = group?.dataset.key ?? null;
      if (key.startsWith("folder:")) groups.set(key, { x, y });
      else if (gid && groups.has(gid)) {
        x -= groups.get(gid)!.x;
        y -= groups.get(gid)!.y;
      }
      next.set(key, { x, y, in: gid });
      const was = spots.current.get(key);
      if (!play || !was) continue;
      // in the same group: its place in it (the group slides on its own); else where it was in the window
      const same = was.in === gid;
      if (!same && (was.in || gid)) {
        // moved into or out of a group: from where it was in the window
        const wasAbs = was.in ? { x: was.x + (spots.current.get(was.in)?.x ?? 0), y: was.y + (spots.current.get(was.in)?.y ?? 0) } : was;
        const nowAbs = gid ? { x: x + groups.get(gid)!.x, y: y + groups.get(gid)!.y } : { x, y };
        slide(n, wasAbs.x - nowAbs.x + own.x, wasAbs.y - nowAbs.y + own.y);
      } else slide(n, was.x - x + own.x, was.y - y + own.y);
    }
    spots.current = next;
  };
  useLayoutEffect(() => {
    measure(animate.current);
    animate.current = false;
  });
  return () => measure(false);
}

/** where `n` lies on screen without the slides in flight (its own and those of the cards or groups holding it, up to `grid`) */
function placeOf(n: HTMLElement, grid: HTMLElement) {
  let dx = 0;
  let dy = 0;
  for (let e: HTMLElement | null = n; e && e !== grid; e = e.parentElement) {
    if (!e.dataset.key) continue;
    const s = shiftOf(e);
    dx += s.x;
    dy += s.y;
  }
  const r = n.getBoundingClientRect();
  return { left: r.left - dx, top: r.top - dy, right: r.right - dx, bottom: r.bottom - dy, width: r.width, height: r.height };
}

function slide(n: HTMLElement, dx: number, dy: number) {
  if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return;
  n.style.transition = "none";
  n.style.transform = `translate(${dx}px, ${dy}px)`;
  void n.offsetWidth;
  n.style.transition = "";
  n.style.transform = "";
}

/**
 * The cards of a worktree in the 유틸 panel (docs/features/ui/util-panel.md): the project's 예약 실행 that don't run
 * here now (one that does is its terminal's card), its terminals, and what its agents run through their shells, in
 * the order the user dragged them, some in groups (cardLayout.ts). `open` says where a card opens its terminal.
 * `empty`: what shows when there is nothing at all.
 *
 * Dragging draws the order it would make: the card takes its new place at once and the others slide out of its way
 * (or back); dropping keeps it, Esc or a drop elsewhere puts it all back.
 */
export function TermCards({ folder, tabs, open, empty }: { folder: string; tabs: TermTab[]; open: (t: TermTab) => void; empty?: ReactNode }) {
  const ended = useTermState((s) => s.ended);
  useTermRunning(tabs.map((t) => t.id));
  const root = useStore((s) => s.worktrees.find((w) => sameFolder(w.folder, folder))?.root ?? s.repos.find((r) => sameFolder(r.root, folder))?.root ?? null);
  const runs = useRuns(root);
  const list = useTermList((s) => s.terms);
  // the agents working in this folder, and what they run through their shells
  const worktrees = useStore((s) => s.worktrees);
  const agents = worktrees.filter((w) => sameFolder(w.folder, folder));
  const byAgent = useAgentCommands(agents.map((w) => w.path));
  const agentCmds = agents.flatMap((w) => (byAgent[w.path] ?? []).map((c) => ({ ...c, path: w.path, who: w.name })));
  const items = useCardLayout((s) => s.items(folder));
  // the drag going on: what is dragged and the order it would make now
  const [drag, setDragState] = useState<{ key: string; items: CardItem[] } | null>(null);
  const dragNow = useRef<{ key: string; items: CardItem[] } | null>(null);
  const overSeen = useRef(false);
  const animate = useRef(false);
  const grid = useRef<HTMLDivElement>(null);
  const remeasure = useSlide(grid, animate);
  const setDrag = (d: { key: string; items: CardItem[] } | null, slide = true) => {
    dragNow.current = d;
    animate.current = slide;
    setDragState(d);
  };
  // the drag ends without a drop here (Esc, or let go elsewhere): all goes back. A card moved into a shut group is
  // gone from the page, and so is its dragend: the first mouse move after the drag says it too.
  useEffect(() => {
    if (!drag) return;
    const end = () => dragNow.current && setDrag(null);
    const moved = () => overSeen.current && end();
    window.addEventListener("dragend", end, true);
    window.addEventListener("mousemove", moved, true);
    return () => {
      window.removeEventListener("dragend", end, true);
      window.removeEventListener("mousemove", moved, true);
    };
  }, [!!drag]);

  const cards = new Map<string, ReactNode>();
  // a 예약 실행 is one card whether it runs or not: its terminal (the first here that runs it) is shown in it
  const ofRun = root ? runTermsOf(runs, tabs) : new Map<string, TermTab>();
  const claimed = new Set([...ofRun.values()].map((t) => t.id));
  if (root)
    for (const r of runs) {
      const t = ofRun.get(r.name);
      cards.set(`run:${r.name}`, <RunCard root={root} folder={folder} run={r} term={t} end={t && ended[t.id]} open={t && (() => open(t))} close={t && (() => useStore.getState().endTerm(t.id))} />);
    }
  for (const t of tabs) if (!claimed.has(t.id)) cards.set(`term:${t.id}`, <TermCard tab={t} end={ended[t.id]} open={() => open(t)} close={() => useStore.getState().endTerm(t.id)} />);
  for (const c of agentCmds) cards.set(`agent:${c.path}#${c.pid}`, <AgentCommandCard {...c} />);
  const present = [...cards.keys()];
  const entries = layout(drag?.items ?? items, present);
  // nothing at all (기본 alone, empty): the empty state
  if (!present.length && entries.length < 2) return <>{empty ?? <p className="term-dash-empty muted">터미널이 없어요</p>}</>;

  const top = entries.map((e) => `folder:${e.folder.id}`);
  const order = entries.flatMap((e) => [`folder:${e.folder.id}`, ...e.cards]);
  const groupOf = (key: string) => entries.find((e) => e.cards.includes(key));
  const start = (key: string) => {
    remeasure();
    overSeen.current = false;
    dragNow.current = { key, items };
    // the next frame: changing the dragged element now would spoil the picture the drag carries
    requestAnimationFrame(() => dragNow.current?.key === key && setDrag({ key, items }, false));
  };
  /** the dragged card would go before `before` (null: at the end), at the top or in group `into` */
  const aim = (before: string | null, into: string | null) => {
    const d = dragNow.current;
    if (!d) return;
    const next = moved(d.items, present, d.key, before, into);
    if (JSON.stringify(next) !== JSON.stringify(d.items)) setDrag({ key: d.key, items: next });
  };
  /**
   * The pointer at (x, y) during a drag: what lies under it decides. Places are measured without the slides in
   * flight, so a card sliding under the pointer never sends the dragged one back. Over a card the dragged one takes
   * its place only once the pointer is past the card's middle (across a row: left/right; between rows or in one
   * column: up/down), so the two never trade places back and forth.
   */
  const hover = (x: number, y: number) => {
    const d = dragNow.current;
    const el = grid.current;
    if (!d || !el) return;
    const isGroup = d.key.startsWith("folder:");
    const hits = [...el.querySelectorAll<HTMLElement>(".card-slot[data-key], .card-folder-head, .card-folder-body")]
      .map((n) => ({ n, r: placeOf(n, el) }))
      .filter(({ r }) => x >= r.left && x < r.right && y >= r.top && y < r.bottom);
    const hit = hits.find((h) => h.n.classList.contains("card-slot")) ?? hits.find((h) => h.n.classList.contains("card-folder-head")) ?? hits[0];
    if (!hit) return;
    const group = hit.n.closest<HTMLElement>(".card-folder")?.dataset.key?.slice(7) ?? null;
    // a group's head or its empty room: a card goes in, at its end
    if (!hit.n.classList.contains("card-slot")) {
      if (!group) return;
      if (!isGroup) {
        const g = entries.find((e) => e.folder.id === group);
        if (g && !g.cards.includes(d.key)) aim(null, group);
        return;
      }
      if (!hit.n.classList.contains("card-folder-head")) return;
    }
    const key = hit.n.classList.contains("card-slot") ? hit.n.dataset.key! : `folder:${group}`;
    const into = hit.n.classList.contains("card-slot") ? group : null;
    if (key === d.key || (isGroup && into)) return;
    const self = el.querySelector<HTMLElement>(`[data-key="${CSS.escape(d.key)}"]`);
    const me = self ? placeOf(self, el) : null;
    const r = hit.r;
    const sameRow = !!me && me.top < r.bottom && r.top < me.bottom && r.width < el.clientWidth * 0.9;
    const past = sameRow ? x > r.left + r.width / 2 : y > r.top + r.height / 2;
    const after = order.indexOf(d.key) > order.indexOf(key);
    if (after && !past) return aim(key, into);
    if (!after && past) {
      const row = into ? (groupOf(key)?.cards ?? []) : top;
      aim(row[row.indexOf(key) + 1] ?? null, into);
    }
  };
  const render = (key: string, into: string | null) => (
    <Slot key={key} id={key} dragging={drag?.key === key} start={start}>
      {cards.get(key)}
    </Slot>
  );
  return (
    <div
      ref={grid}
      className="term-dash-grid"
      onDragOver={(e) => {
        if (!dragNow.current || !e.dataTransfer.types.includes(CARD_MIME)) return;
        overSeen.current = true;
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
        hover(e.clientX, e.clientY);
      }}
      onDrop={(e) => {
        const d = dragNow.current;
        if (!d) return;
        e.preventDefault();
        useCardLayout.getState().place(folder, d.items);
        setDrag(null);
      }}
    >
      {entries.map((e) => (
        <FolderRow
          key={e.folder.id}
          folder={folder}
          entry={e.folder}
          cards={e.cards}
          render={render}
          dragging={drag?.key === `folder:${e.folder.id}`}
          holds={!!drag && !drag.key.startsWith("folder:") && e.cards.includes(drag.key)}
          start={start}
        />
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
 * A 예약 실행 (changed only in its popup, from the right-click menu): its name, its shell and folder when not the
 * default, and ▶ left of its command's box. Started, it stays this card: its terminal's state shows in it (the dot,
 * how it ended), a click opens the terminal, ▶ runs the saved command again (in the same shell, or the shell started
 * again once it ended, with what was saved since), ■ stops what runs (Ctrl+C).
 */
function RunCard({ root, folder, run, term, end, open, close }: {
  root: string;
  folder: string;
  run: ProjectRun;
  term?: TermTab;
  end?: { code: number | null };
  open?: () => void;
  close?: () => void;
}) {
  const shells = useShells();
  const err = useStore.getState().setError;
  const { running, st, busy, start, stop } = useRunControl(folder, run, term, end);
  const edit = () => useTermForm.getState().open({ kind: "run", folder, root, run });
  const where = [run.shell && (shells.find((s) => s.id === run.shell)?.name ?? run.shell), run.dir].filter(Boolean).join(" · ");
  // as a terminal card's dot: a program running (blue), the last command's result (green, red), how the shell ended
  const last = st?.running && !running?.program ? running?.last : null;
  const dot = term ? termDot(term, end, running) : null;
  const failed = last && last.code !== 0 ? last.code : null;
  return (
    <section
      className="term-card run-card"
      data-live={term ? "" : undefined}
      data-state={dot ?? undefined}
      onClick={open}
      onContextMenu={(e) => {
        e.preventDefault();
        openMenu(
          pointOf(e),
          [
            ...(term ? [openItem(term), { label: "에이전트에게", icon: <Bot size={14} />, onSelect: () => attachTerm(term, run.command, failed) }] : []),
            busy ? { label: "중지", icon: <Square size={14} />, onSelect: stop } : { label: "실행", icon: <Play size={14} />, onSelect: start },
            { label: "편집", icon: <Pencil size={14} />, onSelect: edit },
            "sep" as const,
            ...(term && close ? [st?.running ? { label: "터미널 종료", icon: <Power size={14} />, onSelect: close } : { label: "닫기", icon: <X size={14} />, onSelect: close }] : []),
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
        {term && st?.running && <FoundLink tab={term} />}
        {st && !st.running ? <span className={st.bad ? "err" : "muted"}>{st.text}</span> : failed !== null ? <span className="err">코드 {failed}</span> : <span className="muted ellipsis">{where || "예약 실행"}</span>}
        {term && failed !== null && <RefButton onClick={() => attachTerm(term, run.command, failed)} />}
        {dot && <span className="term-dot" data-state={dot} aria-hidden />}
      </header>
      {/* ▶ (■ while it runs) outside the command's box, at its left; 편집 is in the right-click menu */}
      <div className="run-row" onClick={(e) => e.stopPropagation()}>
        <RunButton name={run.name} busy={busy} start={start} stop={stop} />
        <div className="term-card-line">
          <span className="term-card-cmd ellipsis" title={run.command}>
            {run.command}
          </span>
        </div>
      </div>
    </section>
  );
}

/** a command failed: its output to the agent (termRefs.ts) */
function RefButton({ onClick }: { onClick: () => void }) {
  return (
    <button
      className="term-ref icon"
      title="에이전트에게"
      aria-label="에이전트에게"
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
    >
      <Share size={13} />
    </button>
  );
}

/** the address the terminal's program serves (termAddr.ts): opens it in the worktree's 웹 page */
function FoundLink({ tab }: { tab: TermTab }) {
  const url = useFoundOf(tab.id);
  if (!url) return null;
  return (
    <button
      className="term-found ghost"
      title={`웹에서 열기 · ${url}`}
      onClick={(e) => {
        e.stopPropagation();
        void openInWeb(tab.cwd, url).catch(useStore.getState().setError);
      }}
    >
      <Globe size={12} />
      {url.replace(/^https?:\/\//, "").replace(/\/$/, "")}
    </button>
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
  const dot = termDot(tab, end, running);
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
            openItem(tab),
            { label: "에이전트에게", icon: <Bot size={14} />, onSelect: () => attachTerm(tab, command, failed) },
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
        {st.running && <FoundLink tab={tab} />}
        {(!st.running || tab.setup) && <span className={st.bad ? "err" : "muted"}>{st.text}</span>}
        {failed !== null && <span className="err">코드 {failed}</span>}
        {failed !== null && <RefButton onClick={() => attachTerm(tab, last?.command ?? null, failed)} />}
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
