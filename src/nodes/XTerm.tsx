import { useEffect, useRef, useState } from "react";
import { codeFont } from "../platform";
import { listen } from "@tauri-apps/api/event";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { SearchAddon } from "@xterm/addon-search";
import { Unicode11Addon } from "@xterm/addon-unicode11";
import { WebLinksAddon } from "@xterm/addon-web-links";
import "@xterm/xterm/css/xterm.css";
import { b64ToBytes, ipc } from "../ipc";
import { useStore, useWorktree } from "../store";
import { FULL_MIME } from "../RightPanel";
import { ChevronDown, ChevronUp, X } from "../icons";
import { dictating, finishAndWait, useDictation, useDictationTarget } from "../voice/dictation";
import { dropPath, fileB64, IMAGE_EXT, keyAction, typedPath } from "./termKeys";
import { openInWeb, opensInWeb } from "../termAddr";
import type { AgentRuntimePayload, PtyDataPayload, PtySnapshot } from "../types";

// what each terminal on screen shows, by its key (termRefs.ts reads a terminal's last lines as text)
const readers = new Map<string, (lines: number) => string>();
/** the last `lines` lines of the terminal under `key`, as shown (null: not mounted) */
export const termText = (key: string, lines: number) => readers.get(key.toLowerCase())?.(lines) ?? null;

const css = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const isMac = /Mac/i.test(navigator.platform);

/**
 * A backend PTY in xterm: the agent's real terminal (CLI view), or a settings setup terminal.
 * `start` makes sure the PTY exists (default: start/resume the worktree's agent); then scrollback, then live output.
 * `takeOver` (an agent with a chat runtime): while the chat runtime holds the conversation there is no terminal, and
 * a muted bar offers to move it here; while the backend waits for the chat's turn to end before moving it
 * ("agent://switch", the store's `switchPending`), the bar says so. A slow terminal start alone shows nothing.
 * Input as in Orca's terminal (`termKeys.ts`): Shift+Enter a new line, Ctrl+C copies a selection, Ctrl+V pastes, a
 * pasted or dropped image goes in as a saved file's path, a file from the tree as its path (relative under `cwd`),
 * Ctrl+F finds, Ctrl+click opens a link. `agent`: an agent's own terminal (Ctrl+Enter is the CSI-u chord).
 */
export function XTerm({ root = "", path, start, takeOver, agent = false, cwd }: { root?: string; path: string; start?: () => Promise<unknown>; takeOver?: () => void; agent?: boolean; cwd?: string }) {
  const host = useRef<HTMLDivElement>(null);
  const termRef = useRef<Terminal | null>(null);
  const searchRef = useRef<SearchAddon | null>(null);
  const findBox = useRef<HTMLInputElement>(null);
  const [find, setFind] = useState<string | null>(null); // the find bar: open with its text, or closed
  const setError = useStore((s) => s.setError);
  // the chat runtime owns the conversation (`pty_snapshot.terminal` false, or "agent://runtime" said so)
  const [chatOwns, setChatOwns] = useState(false);
  // a switch to this view waits for the chat's turn to end (only the backend knows: it says so in "agent://switch")
  const waiting = useWorktree(path)?.switchPending === "cli";

  // 음성 입력: dictated phrases are pasted (bracketed, never Enter); Enter while dictating waits for the last words
  const termObj = useRef<Terminal | null>(null);
  useDictationTarget(host, (phrase) => termObj.current?.paste(phrase + " "));

  useEffect(() => {
    const term = new Terminal({
      fontFamily: codeFont(navigator.platform),
      fontSize: 13,
      theme: { background: css("--mae-bg"), foreground: css("--mae-text"), cursor: css("--mae-text") },
      scrollback: 5000,
      allowProposedApi: true, // Unicode 11 widths (emoji, CJK) are a proposed API
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    const search = new SearchAddon();
    term.loadAddon(search);
    term.loadAddon(new Unicode11Addon());
    term.unicode.activeVersion = "11";
    // Ctrl+click (Cmd on macOS) opens a link, as Windows Terminal and VS Code do: in the worktree's 웹 page
    // (termAddr.ts); with Shift too, in the system's browser
    term.loadAddon(
      new WebLinksAddon((e, uri) => {
        if (!(isMac ? e.metaKey : e.ctrlKey)) return;
        if (opensInWeb(uri, e.shiftKey, cwd)) void openInWeb(cwd, uri).catch(setError);
        else ipc.openLink(uri).catch(setError);
      }),
    );
    term.open(host.current!);
    fit.fit();
    termRef.current = term;
    searchRef.current = search;
    const reader = (n: number) => {
      const b = term.buffer.active;
      const out: string[] = [];
      for (let i = Math.max(0, b.length - n * 2); i < b.length; i++) {
        const line = b.getLine(i);
        if (!line) continue;
        // a wrapped line goes on the one before it
        if (line.isWrapped && out.length) out[out.length - 1] += line.translateToString(true);
        else out.push(line.translateToString(true));
      }
      while (out.length && !out[out.length - 1].trim()) out.pop();
      return out.slice(-n).join("\n");
    };
    readers.set(path.toLowerCase(), reader);

    // Snapshot first, then live batches; seq drops batches the snapshot already holds. A newer epoch is a new
    // process under this key (a restart): the terminal starts over from its snapshot.
    let seq = -1, epoch = -1, syncing = true;
    const queued: PtyDataPayload[] = [];
    let disposed = false;
    const write = (p: PtyDataPayload) => {
      if (syncing) return void queued.push(p);
      if (p.epoch < epoch) return;
      if (p.epoch > epoch) {
        queued.push(p);
        return void resync(p.epoch).catch(setError);
      }
      if (p.seq <= seq) return;
      term.write(b64ToBytes(p.dataB64));
      seq = p.seq;
    };
    // the new process may not be registered yet when its first batch arrives: ask again shortly
    const snapshot = (min: number, tries = 0): Promise<PtySnapshot> =>
      ipc.ptySnapshot(path).then((s) => (s.epoch >= min || tries >= 20 ? s : new Promise((r) => setTimeout(r, 100)).then(() => snapshot(min, tries + 1))));
    const resync = (min: number) => {
      syncing = true;
      term.reset();
      return snapshot(min).then((s) => {
        if (disposed) return;
        setChatOwns(s.terminal === false);
        if (s.epoch >= min) term.write(b64ToBytes(s.dataB64));
        epoch = Math.max(s.epoch, min);
        seq = s.epoch >= min ? s.seq : -1;
        syncing = false;
        queued.splice(0).forEach(write);
        // our size may differ from the PTY's; resizing also makes the TUI redraw cleanly
        ipc.ptyResize(path, term.cols, term.rows).catch(() => {});
      });
    };
    const same = (p: string) => p.toLowerCase() === path.toLowerCase();
    const unlisten = listen<PtyDataPayload>("pty://data", (e) => {
      if (!same(e.payload.worktreePath)) return;
      write(e.payload);
    });
    // the conversation moved: to the chat runtime (no terminal), or to a new terminal (its output resyncs by epoch)
    const unRuntime = takeOver
      ? listen<AgentRuntimePayload>("agent://runtime", (e) => same(e.payload.worktreePath) && setChatOwns(e.payload.runtime === "acp"))
      : null;
    // a view already gone by then (unmounted at once, as a dev build's double effect does) starts nothing: two starts
    // of one terminal at the same moment would race
    unlisten
      .then(() => {
        if (disposed) return;
        // a terminal not on screen (a tab behind another, a '준비' tab joining) leaves the keyboard where it is
        return (start ? start() : ipc.ensureAgent(root, path)).then(() => resync(-1)).then(() => !disposed && host.current?.offsetParent && term.focus());
      })
      .catch(setError);

    // xterm auto-answers cursor-position queries; the backend already answers them (agent.rs), and a second
    // reply would land in the TUI's input as text
    const input = term.onData((d) => {
      if (/^\x1b\[\d+;\d+R$/.test(d)) return;
      ipc.ptyWrite(path, d).catch(() => {});
    });
    termObj.current = term;
    let voiceWait = false;
    term.attachCustomKeyEventHandler((e) => {
      const d = useDictation.getState().for;
      if (e.key === "Enter" && !e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey && (voiceWait || (dictating() && d && host.current?.contains(d)))) {
        // (one Enter goes, however many are pressed while waiting)
        if (e.type === "keydown" && !voiceWait) {
          e.preventDefault();
          voiceWait = true;
          void finishAndWait().then(() => {
            voiceWait = false;
            return ipc.ptyWrite(path, "\r").catch(() => {});
          });
        }
        return false;
      }
      const act = keyAction(e, { agent, selected: term.hasSelection(), mac: isMac });
      if (!act) return true;
      if (act === "browser") return false; // not ^V: the browser pastes into xterm's field, and xterm brackets it
      if (e.type === "keydown") {
        e.preventDefault();
        if ("send" in act) ipc.ptyWrite(path, act.send).catch(() => {});
        else if ("copy" in act) {
          void navigator.clipboard.writeText(term.getSelection()).catch(setError);
          term.clearSelection();
        } else if (findBox.current) findBox.current.select(); // already open: back to it
        else setFind(term.getSelection().split("\n")[0] ?? "");
      }
      return false;
    });
    // a pasted image (a screenshot: no text beside it) is saved and its path typed, as Orca does; text is xterm's
    const typeImages = async (images: File[]) => {
      try {
        const paths: string[] = [];
        for (const f of images) paths.push(await ipc.savePasteImage(await fileB64(f), IMAGE_EXT[f.type]));
        if (!disposed) term.paste(paths.map(typedPath).join(" "));
      } catch (err) {
        setError(err);
      }
    };
    const onPaste = (e: ClipboardEvent) => {
      const dt = e.clipboardData;
      if (!dt || dt.getData("text/plain")) return;
      const images = [...dt.files].filter((f) => IMAGE_EXT[f.type]);
      if (!images.length) return;
      e.preventDefault();
      e.stopPropagation();
      void typeImages(images);
    };
    // a file dragged from the file tree goes in as its path; an image from the OS as a saved copy's path (the
    // WebView never learns where an OS file lives)
    const onDragOver = (e: DragEvent) => {
      const t = e.dataTransfer?.types ?? [];
      if (!t.includes(FULL_MIME) && !t.includes("Files")) return;
      e.preventDefault();
      e.dataTransfer!.dropEffect = "copy";
    };
    const onDrop = (e: DragEvent) => {
      const dt = e.dataTransfer;
      if (!dt) return;
      const full = dt.getData(FULL_MIME);
      if (!full && !dt.files.length) return;
      e.preventDefault();
      e.stopPropagation();
      term.focus();
      if (full) return void term.paste(typedPath(dropPath(full, cwd)) + " ");
      const files = [...dt.files];
      const images = files.filter((f) => IMAGE_EXT[f.type]);
      if (images.length < files.length) setError("밖에서 끌어온 파일은 이미지만 넣을 수 있어요");
      if (images.length) void typeImages(images);
    };
    const el = host.current!;
    el.addEventListener("paste", onPaste, true);
    el.addEventListener("dragover", onDragOver);
    el.addEventListener("drop", onDrop, true);

    // Only real size changes reach here: canvas zoom is a CSS transform and doesn't resize the box.
    let timer: number | undefined;
    const ro = new ResizeObserver(() => {
      clearTimeout(timer);
      timer = window.setTimeout(() => {
        fit.fit();
        ipc.ptyResize(path, term.cols, term.rows).catch(() => {});
      }, 150);
    });
    ro.observe(host.current!);

    return () => {
      disposed = true;
      if (readers.get(path.toLowerCase()) === reader) readers.delete(path.toLowerCase());
      clearTimeout(timer);
      ro.disconnect();
      el.removeEventListener("paste", onPaste, true);
      el.removeEventListener("dragover", onDragOver);
      el.removeEventListener("drop", onDrop, true);
      input.dispose();
      termRef.current = null;
      searchRef.current = null;
      unlisten.then((f) => f());
      unRuntime?.then((f) => f());
      term.dispose();
    };
  }, [root, path]);

  // the find bar takes focus when it opens; Enter / Shift+Enter go to the next / previous match, Esc closes it
  const findOpen = find !== null;
  useEffect(() => {
    if (findOpen) findBox.current?.select();
  }, [findOpen]);
  const go = (back = false) => {
    if (!find) return;
    if (back) searchRef.current?.findPrevious(find);
    else searchRef.current?.findNext(find);
  };
  const closeFind = () => {
    setFind(null);
    searchRef.current?.clearDecorations();
    termRef.current?.clearSelection();
    termRef.current?.focus();
  };

  const bar = takeOver && (waiting || chatOwns);
  return (
    <>
      {bar && (
        <div className="xterm-bar small muted">
          {waiting ? (
            <>
              채팅의 턴이 끝나면 터미널로 넘겨요 ·{" "}
              <button className="link small" onClick={() => ipc.stop(path).catch(setError)}>지금 중단하고 전환</button>
            </>
          ) : (
            <>
              지금은 채팅이 대화를 쓰고 있어요 ·{" "}
              <button className="link small" onClick={takeOver}>터미널로 넘기기</button>
            </>
          )}
        </div>
      )}
      <div className="xterm-wrap">
        <div ref={host} className="xterm-host nodrag nowheel nopan" />
        {findOpen && (
          <div className="xterm-find nodrag nopan">
            <input
              ref={findBox}
              value={find}
              placeholder="찾기"
              onChange={(e) => {
                setFind(e.target.value);
                if (e.target.value) searchRef.current?.findNext(e.target.value, { incremental: true });
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") go(e.shiftKey);
                else if (e.key === "Escape") closeFind();
                else return;
                e.preventDefault();
              }}
            />
            <button className="icon" title="이전" onClick={() => go(true)}>
              <ChevronUp size={14} />
            </button>
            <button className="icon" title="다음" onClick={() => go()}>
              <ChevronDown size={14} />
            </button>
            <button className="icon" title="닫기" onClick={closeFind}>
              <X size={14} />
            </button>
          </div>
        )}
      </div>
    </>
  );
}
