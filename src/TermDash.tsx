import { useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { Terminal } from "@xterm/xterm";
import { b64ToBytes, ipc } from "./ipc";
import { Plus, SquareTerminal } from "./icons";
import { openTab, useStore, type TermTab } from "./store";
import { useTermState } from "./termState";
import type { PtyDataPayload } from "./types";

const css = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const keyOf = (t: TermTab) => `term:${t.id.toLowerCase()}`;

/** A terminal's state in words, and whether it still runs. */
export function termStatus(t: TermTab, end: { code: number | null } | undefined): { text: string; running: boolean; bad: boolean } {
  if (!end) return { text: t.setup ? "준비 중" : "실행 중", running: true, bad: false };
  if (t.setup) return end.code === 0 ? { text: "준비 끝", running: false, bad: false } : { text: `준비 실패${end.code !== null ? ` · ${end.code}` : ""}`, running: false, bad: true };
  return { text: `끝남 · 코드 ${end.code ?? "?"}`, running: false, bad: end.code !== 0 };
}

/**
 * A worktree's terminals dashboard (docs/features/ui/terminal-tab.md "터미널 모음"): over the stage like a terminal,
 * one card per terminal of the folder. A card: its name and state, its folder, the last lines of its screen (live), a
 * line to send a command, and 열기; one that ended says how and offers 다시 시작. The shells themselves run in the
 * group's terminal views (TermView.tsx), which stay mounted.
 */
export function TermDash({ groupId, folder, tabs }: { groupId: string; folder: string; tabs: TermTab[] }) {
  const ended = useTermState((s) => s.ended);
  const newTerm = () => useStore.getState().openTerminal(folder);
  return (
    <div className="term-view term-dash nokey">
      <div className="term-dash-head">
        <SquareTerminal size={14} />
        <b>터미널</b>
        <span className="muted">{tabs.length}</span>
        <span className="spacer" />
        <button className="small" onClick={newTerm}>
          <Plus size={14} />새 터미널
        </button>
      </div>
      {tabs.length === 0 ? (
        <p className="term-dash-empty muted">터미널이 없어요</p>
      ) : (
        <div className="term-dash-grid">
          {tabs.map((t) => (
            <TermCard key={t.id} groupId={groupId} folder={folder} tab={t} end={ended[t.id]} />
          ))}
        </div>
      )}
    </div>
  );
}

function TermCard({ groupId, folder, tab, end }: { groupId: string; folder: string; tab: TermTab; end: { code: number | null } | undefined }) {
  const [line, setLine] = useState("");
  const st = termStatus(tab, end);
  const open = () => openTab(tab);
  // its folder, from the worktree's (a terminal may have been opened in a folder under it)
  const norm = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "");
  const rel = norm(tab.cwd).toLowerCase().startsWith(norm(folder).toLowerCase()) ? norm(tab.cwd).slice(norm(folder).length).replace(/^\//, "") : tab.cwd;
  const send = () => {
    if (!line.trim()) return;
    ipc.ptyWrite(keyOf(tab), `${line}\r`).catch(useStore.getState().setError);
    setLine("");
  };
  return (
    <section className="term-card" data-ended={!st.running || undefined}>
      <header className="term-card-head">
        <span className="term-dot" data-state={st.running ? "on" : st.bad ? "bad" : "off"} aria-hidden />
        <b className="ellipsis">{tab.name}</b>
        <span className={st.bad ? "err small" : "muted small"}>{st.text}</span>
        <span className="spacer" />
        <button className="small" onClick={open}>
          열기
        </button>
      </header>
      <div className="term-card-path muted small ellipsis" title={tab.cwd}>
        {rel || "."}
      </div>
      <button className="term-peek-btn" title="열기" aria-label={`${tab.name} 열기`} onClick={open}>
        <TermPeek path={keyOf(tab)} />
      </button>
      {st.running && !tab.setup ? (
        <form
          className="term-card-send"
          onSubmit={(e) => {
            e.preventDefault();
            send();
          }}
        >
          <input value={line} onChange={(e) => setLine(e.target.value)} placeholder="명령 보내기" aria-label={`${tab.name}에 명령 보내기`} spellCheck={false} />
        </form>
      ) : (
        <div className="term-card-foot">
          {!st.running && !tab.setup && <button onClick={() => useTermState.getState().rerun(tab.id)}>다시 시작</button>}
          {!st.running && <button onClick={() => useStore.getState().closeTab(tab, groupId)}>닫기</button>}
        </div>
      )}
    </section>
  );
}

/**
 * The last lines of a terminal's screen, live and read only: its scrollback in a small xterm of its own. It never
 * resizes the shell (the terminal's own view does), so lines wider than the card are cut at its edge.
 */
function TermPeek({ path }: { path: string }) {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const term = new Terminal({
      fontFamily: "Cascadia Mono, Consolas, monospace",
      fontSize: 11,
      rows: 6,
      cols: 160,
      scrollback: 200,
      disableStdin: true,
      cursorBlink: false,
      theme: { background: css("--mae-bg"), foreground: css("--mae-text-2") || css("--mae-text"), cursor: "transparent", cursorAccent: "transparent" },
    });
    term.open(host.current!);
    let disposed = false;
    let seq = -1, epoch = -1, ready = false;
    const queued: PtyDataPayload[] = [];
    const write = (p: PtyDataPayload) => {
      if (!ready) return void queued.push(p);
      if (p.epoch < epoch) return;
      // a new shell under this key: its screen starts over
      if (p.epoch > epoch) {
        term.reset();
        epoch = p.epoch;
        seq = -1;
      }
      if (p.seq <= seq) return;
      term.write(b64ToBytes(p.dataB64));
      seq = p.seq;
    };
    const un = listen<PtyDataPayload>("pty://data", (e) => e.payload.worktreePath.toLowerCase() === path && write(e.payload));
    ipc
      .ptySnapshot(path)
      .then((s) => {
        if (disposed) return;
        term.write(b64ToBytes(s.dataB64));
        epoch = s.epoch;
        seq = s.seq;
      })
      // not started yet: only what comes from now on
      .catch(() => {})
      .finally(() => {
        ready = true;
        queued.splice(0).forEach(write);
      });
    return () => {
      disposed = true;
      void un.then((f) => f());
      term.dispose();
    };
  }, [path]);
  return <div className="term-peek" ref={host} aria-hidden />;
}
