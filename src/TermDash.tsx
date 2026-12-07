import { useState } from "react";
import { ipc } from "./ipc";
import { Check, Ellipsis, Pencil, Plus, Power, RotateCcw, X } from "./icons";
import { useSettings } from "./settings";
import { openTab, useStore, type TermTab } from "./store";
import { TermIcon, TermName, useTermRunning } from "./TermName";
import { useTermState } from "./termState";
import { openMenu, pointOf } from "./ui/Menu";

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
        <button className="ghost" onClick={() => void useStore.getState().addTerminal(folder)}>
          <Plus size={14} />새 터미널
        </button>
        <button className="icon" title="터미널 위치" aria-label="터미널 위치" aria-haspopup="menu" onClick={(e) => termPlaceMenu(e.currentTarget)}>
          <Ellipsis size={14} />
        </button>
      </div>
      <TermCards tabs={tabs} open={openTab} />
    </div>
  );
}

/**
 * The cards of a worktree's terminals (the dashboard's, the 유틸 panel's): `open` says where a card opens its terminal.
 * 터미널 종료 (and 닫기 of one that ended) takes it out of the list, every view of it with it.
 */
export function TermCards({ tabs, open }: { tabs: TermTab[]; open: (t: TermTab) => void }) {
  const ended = useTermState((s) => s.ended);
  useTermRunning(tabs.map((t) => t.id));
  return (
    <>
      {tabs.length === 0 ? (
        <p className="term-dash-empty muted">터미널이 없어요</p>
      ) : (
        <div className="term-dash-grid">
          {tabs.map((t) => (
            <TermCard key={t.id} tab={t} end={ended[t.id]} open={() => open(t)} close={() => useStore.getState().endTerm(t.id)} />
          ))}
        </div>
      )}
    </>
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
