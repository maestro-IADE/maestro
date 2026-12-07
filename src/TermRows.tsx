import { ChevronRight, LayoutGrid } from "./icons";
import type { Listed } from "./termList";
import { termStatus } from "./TermDash";
import { TermIcon, useTermRunning } from "./TermName";
import { useTermState } from "./termState";
import { layout, useCardLayout } from "./cardLayout";

/**
 * A folder's terminals as rows (name, then what it runs or how it ended) under their groups (cardLayout.ts: ▸ name
 * count, a click shuts or opens it, the same group as the cards'), and 모두 보기 under them: the 유틸 panel's hover
 * list of its 터미널 tab, and the list beside the 유틸 panel docked at the bottom. `on`: the one on screen
 * (selected; null: the cards, undefined: neither); `pick` shows one, `all` the cards. A group with no terminal is left out.
 */
export function TermRows({ folder, terms, on, pick, all }: { folder: string; terms: Listed[]; on?: string | null; pick: (t: Listed) => void; all: () => void }) {
  const ended = useTermState((s) => s.ended);
  const running = useTermState((s) => s.running);
  const items = useCardLayout((s) => s.items(folder));
  useTermRunning(terms.map((t) => t.id));
  const byKey = new Map(terms.map((t) => [`term:${t.id}`, t]));
  const groups = layout(items, [...byKey.keys()]).filter((e) => e.cards.length);
  const row = (t: Listed) => {
    const st = termStatus(t, ended[t.id]);
    return (
      <button key={t.id} role="option" aria-selected={on === t.id} className="terms-item" onClick={() => pick(t)}>
        <TermIcon running={running[t.id]} size={14} />
        <span className="ellipsis">{t.name}</span>
        {/* running: what it runs (nothing at the prompt); else how it ended */}
        <span className={`ellipsis ${st.bad ? "err" : "muted"}`}>{st.running && !t.setup ? (running[t.id]?.command ?? "") : st.text}</span>
      </button>
    );
  };
  return (
    <>
      {groups.map(({ folder: g, cards }) => (
        <div key={g.id} role="group" aria-label={g.name} className="terms-group" data-open={g.open || undefined}>
          <button className="terms-group-head" aria-expanded={g.open} onClick={() => useCardLayout.getState().toggle(folder, g.id)}>
            <ChevronRight size={14} className="terms-group-caret" />
            <span className="ellipsis">{g.name}</span>
            <span className="muted">{cards.length}</span>
          </button>
          {g.open && cards.map((k) => row(byKey.get(k)!))}
        </div>
      ))}
      {terms.length > 0 && <div className="terms-sep" />}
      <button className="terms-item" aria-selected={on === null} onClick={all}>
        <LayoutGrid size={14} />
        <span>모두 보기</span>
      </button>
    </>
  );
}
