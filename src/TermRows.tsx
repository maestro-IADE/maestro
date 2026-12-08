import type { ReactNode } from "react";
import { Bot, ChevronRight, Globe, LayoutGrid, Pencil, Play, Plus, Power, Square, Trash2, X } from "./icons";
import { attachTerm } from "./termRefs";
import { foundFor, useFound, useFoundOf, webButton } from "./termAddr";
import { openMenu, pointOf } from "./ui/Menu";
import { useTermForm } from "./runs";
import { ipc } from "./ipc";
import type { Listed } from "./termList";
import { openItem, RunButton, runTermsOf, termDot, termStatus, useRunControl } from "./TermDash";
import { TermIcon, useTermRunning } from "./TermName";
import { useTermState } from "./termState";
import { layout, useCardLayout } from "./cardLayout";
import { useRuns } from "./runs";
import { useStore } from "./store";
import { sameFolder } from "./termList";
import type { ProjectRun } from "./ipc";

const endTerm = (id: string) => useStore.getState().endTerm(id);

/**
 * A folder's terminals and 예약 실행 as rows under their groups (cardLayout.ts: ▸ name count, a click shuts or opens
 * it, the same groups as the cards'), and 모두 보기 under them: the 유틸 panel's hover list of its 터미널 tab, and the
 * list beside the 유틸 panel docked at the bottom. A terminal: name, then what it runs or how it ended. A 예약 실행:
 * the same once started (its terminal), else its command; ▶ (■ while it runs) on the right. `on`: the one on screen
 * (selected; null: the cards, undefined: neither); `pick` shows a terminal, `all` the cards. A group with no row is
 * left out. Right-click: the same menu as its card (TermDash.tsx), 터미널 종료 among it.
 */
export function TermRows({ folder, terms, on, pick, all, add }: { folder: string; terms: Listed[]; on?: string | null; pick: (t: Listed) => void; all: () => void; add?: () => void }) {
  const ended = useTermState((s) => s.ended);
  const running = useTermState((s) => s.running);
  const found = useFound((s) => s.by);
  const items = useCardLayout((s) => s.items(folder));
  const root = useStore((s) => s.worktrees.find((w) => sameFolder(w.folder, folder))?.root ?? s.repos.find((r) => sameFolder(r.root, folder))?.root ?? null);
  const runs = useRuns(root);
  useTermRunning(terms.map((t) => t.id));
  const ofRun = root ? runTermsOf(runs, terms) : new Map<string, Listed>();
  const claimed = new Set([...ofRun.values()].map((t) => t.id));
  const rows = new Map<string, ReactNode>();
  if (root)
    for (const r of runs) {
      const t = ofRun.get(r.name) as Listed | undefined;
      rows.set(`run:${r.name}`, <RunRow key={`run:${r.name}`} root={root} folder={folder} run={r} term={t} on={!!t && on === t.id} pick={pick} />);
    }
  for (const t of terms) {
    if (claimed.has(t.id)) continue;
    const st = termStatus(t, ended[t.id]);
    rows.set(
      `term:${t.id}`,
      <button
        key={t.id}
        role="option"
        aria-selected={on === t.id}
        className="terms-item"
        onClick={() => pick(t)}
        onContextMenu={(e) => {
          e.preventDefault();
          openMenu(
            pointOf(e),
            [
              openItem(t),
              { label: "에이전트에게", icon: <Bot size={14} />, onSelect: () => attachTerm(t, running[t.id]?.command ?? running[t.id]?.last?.command ?? null, running[t.id]?.last?.code ?? null) },
              "sep",
              st.running ? { label: "터미널 종료", icon: <Power size={14} />, danger: true, onSelect: () => endTerm(t.id) } : { label: "닫기", icon: <X size={14} />, onSelect: () => endTerm(t.id) },
            ],
            { owner: e.currentTarget },
          );
        }}
      >
        <TermIcon running={running[t.id]} size={14} />
        <span className="ellipsis">{t.name}</span>
        {/* serving an address (termAddr.ts): a 웹 button for it; else running: what it runs (nothing at the prompt);
            else how it ended */}
        {st.running && foundFor(found, running, t.id) ? (
          <span {...webButton(t.cwd, foundFor(found, running, t.id)!)}>
            <Globe size={14} />
          </span>
        ) : (
          <span className={`ellipsis ${st.bad ? "err" : "muted"}`}>{st.running && !t.setup ? (running[t.id]?.command ?? "") : st.text}</span>
        )}
        <span className="term-dot" data-state={termDot(t, ended[t.id], running[t.id])} aria-hidden />
      </button>,
    );
  }
  const groups = layout(items, [...rows.keys()]).filter((e) => e.cards.length);
  return (
    <>
      {groups.map(({ folder: g, cards }) => (
        <div key={g.id} role="group" aria-label={g.name} className="terms-group" data-open={g.open || undefined}>
          <button className="terms-group-head" aria-expanded={g.open} onClick={() => useCardLayout.getState().toggle(folder, g.id)}>
            <ChevronRight size={14} className="terms-group-caret" />
            <span className="ellipsis">{g.name}</span>
            <span className="muted">{cards.length}</span>
          </button>
          {g.open && cards.map((k) => rows.get(k))}
        </div>
      ))}
      {rows.size > 0 && <div className="terms-sep" />}
      <button className="terms-item" aria-selected={on === null} onClick={all}>
        <LayoutGrid size={14} />
        <span>모두 보기</span>
      </button>
      {add && (
        <button className="terms-item" onClick={add}>
          <Plus size={14} />
          <span>새 터미널</span>
        </button>
      )}
    </>
  );
}

/** A 예약 실행's row: started, its terminal (a click shows it); else its command. ▶ / ■ on the right. */
function RunRow({ root, folder, run, term, on, pick }: { root: string; folder: string; run: ProjectRun; term?: Listed; on: boolean; pick: (t: Listed) => void }) {
  const ended = useTermState((s) => (term ? s.ended[term.id] : undefined));
  const { running, st, busy, start, stop } = useRunControl(folder, run, term, ended);
  const what = st ? (st.running && !term?.setup ? (running?.command ?? "") : st.text) : run.command;
  // what it serves (a dev server's address): a 웹 button in place of its command
  const url = useFoundOf(term?.id ?? "");
  return (
    <div
      role="option"
      aria-selected={on}
      className="terms-item terms-run"
      data-idle={term ? undefined : ""}
      onClick={() => term && pick(term)}
      onContextMenu={(e) => {
        e.preventDefault();
        openMenu(
          pointOf(e),
          [
            ...(term ? [openItem(term)] : []),
            busy ? { label: "중지", icon: <Square size={14} />, onSelect: stop } : { label: "실행", icon: <Play size={14} />, onSelect: start },
            { label: "편집", icon: <Pencil size={14} />, onSelect: () => useTermForm.getState().open({ kind: "run", folder, root, run }) },
            "sep",
            ...(term ? [st?.running ? { label: "터미널 종료", icon: <Power size={14} />, onSelect: () => endTerm(term.id) } : { label: "닫기", icon: <X size={14} />, onSelect: () => endTerm(term.id) }] : []),
            { label: "지우기", icon: <Trash2 size={14} />, danger: true, onSelect: () => void ipc.removeProjectRun(root, run.name).catch(useStore.getState().setError) },
          ],
          { owner: e.currentTarget },
        );
      }}
    >
      {term ? <TermIcon running={running} size={14} /> : <Play size={14} className="muted" />}
      <span className="ellipsis">{run.name}</span>
      {term && st?.running && url ? (
        <span {...webButton(term.cwd, url)}>
          <Globe size={14} />
        </span>
      ) : (
        <span className={`ellipsis ${st?.bad ? "err" : "muted"}`}>{what}</span>
      )}
      {/* not started: no dot, but its room kept so the rows' dots line up */}
      <span className="term-dot" data-state={term ? termDot(term, ended, running) : "none"} aria-hidden />
      <RunButton name={run.name} busy={busy} start={start} stop={stop} className="terms-run-go" />
    </div>
  );
}
