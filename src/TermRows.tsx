import { LayoutGrid } from "./icons";
import type { Listed } from "./termList";
import { termStatus } from "./TermDash";
import { TermIcon, useTermRunning } from "./TermName";
import { useTermState } from "./termState";

/**
 * A folder's terminals as rows (name, then what it runs or how it ended) and 모두 보기 under them: the 유틸 panel's: the hover
 * list of its 터미널 tab, and the list beside the 유틸 panel docked at the bottom. `on`: the
 * one on screen (selected; null: the cards, undefined: neither); `pick` shows one, `all` the cards.
 */
export function TermRows({ terms, on, pick, all }: { terms: Listed[]; on?: string | null; pick: (t: Listed) => void; all: () => void }) {
  const ended = useTermState((s) => s.ended);
  const running = useTermState((s) => s.running);
  useTermRunning(terms.map((t) => t.id));
  return (
    <>
      {terms.map((t) => {
        const st = termStatus(t, ended[t.id]);
        return (
          <button key={t.id} role="option" aria-selected={on === t.id} className="terms-item" onClick={() => pick(t)}>
            <TermIcon running={running[t.id]} size={14} />
            <span className="ellipsis">{t.name}</span>
            {/* running: what it runs (nothing at the prompt); else how it ended */}
            <span className={`ellipsis ${st.bad ? "err" : "muted"}`}>{st.running && !t.setup ? (running[t.id]?.command ?? "") : st.text}</span>
          </button>
        );
      })}
      {terms.length > 0 && <div className="terms-sep" />}
      <button className="terms-item" aria-selected={on === null} onClick={all}>
        <LayoutGrid size={14} />
        <span>모두 보기</span>
      </button>
    </>
  );
}
