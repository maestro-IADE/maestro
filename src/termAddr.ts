import { listen } from "@tauri-apps/api/event";
import { create } from "zustand";
import { b64ToBytes } from "./ipc";
import { IS_WINDOW } from "./store";
import { sameFolder, showUtil, useTermList } from "./termList";
import { useTermState } from "./termState";
import { openUrl } from "./web";
import type { PtyDataPayload, PtyExitPayload } from "./types";

/**
 * 터미널 ↔ 웹 (docs/features/ui/web-panel.md): the address a 유틸 terminal's program says it serves on this computer
 * (a dev server's `Local: http://localhost:5173/`), the last one each terminal printed, so its card and the 웹 address
 * row can open it; and opening a link in a worktree's 웹 page.
 */
export type Found = { url: string; at: number };

export const useFound = create<{ by: Record<string, Found> }>(() => ({ by: {} }));

/** a local address with a port (0.0.0.0, a server's "every address", is opened as localhost) */
const ADDR = /\bhttps?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\])(?::\d{2,5})(?:\/[^\s"'<>`)\]]*)?/gi;
// eslint-disable-next-line no-control-regex
const ANSI = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]/g;

export function lastAddress(text: string): string | null {
  const all = text.replace(ANSI, "").match(ADDR);
  if (!all) return null;
  return all[all.length - 1].replace("://0.0.0.0", "://localhost").replace(/[.,;:]+$/, "");
}

// what each terminal printed last (an address split across two batches is still found)
const tails = new Map<string, string>();
const dec = new TextDecoder();
const idOf = (key: string) => (key.startsWith("term:") ? key.slice(5) : null);

void listen<PtyDataPayload>("pty://data", (e) => {
  const id = idOf(e.payload.worktreePath);
  if (!id) return;
  const text = (tails.get(id) ?? "") + dec.decode(b64ToBytes(e.payload.dataB64));
  tails.set(id, text.slice(-300));
  const url = lastAddress(text);
  if (!url || useFound.getState().by[id]?.url === url) return;
  useFound.setState((s) => ({ by: { ...s.by, [id]: { url, at: Date.now() } } }));
});
void listen<PtyExitPayload>("pty://exit", (e) => {
  const id = idOf(e.payload.worktreePath);
  if (!id) return;
  tails.delete(id);
  useFound.setState((s) => {
    const { [id]: _, ...rest } = s.by;
    return { by: rest };
  });
});

/** the terminal's address, while it may still serve it (the shell known to be back at its prompt: not) */
export function useFoundOf(termId: string): string | null {
  const found = useFound((s) => s.by[termId.toLowerCase()]?.url ?? null);
  const atPrompt = useTermState((s) => {
    const r = s.running[termId];
    return !!r && !r.program;
  });
  return atPrompt ? null : found;
}

/** the same for a list of rows (one read of both stores) */
export const foundFor = (by: Record<string, Found>, running: Record<string, { program: string | null } | undefined>, termId: string) => {
  const r = running[termId];
  return r && !r.program ? null : (by[termId.toLowerCase()]?.url ?? null);
};

/** a row's 웹 button: the address it serves, opened in the worktree's 웹 page */
export const webButton = (folder: string, url: string) => ({
  role: "button",
  className: "terms-web",
  title: `웹에서 열기 · ${url}`,
  "aria-label": "웹에서 열기",
  onClick: (e: { stopPropagation: () => void }) => {
    e.stopPropagation();
    void openInWeb(folder, url);
  },
});

/** the newest address a terminal of `folder` printed */
export function useFoundIn(folder: string): { url: string; name: string } | null {
  const by = useFound((s) => s.by);
  const terms = useTermList((s) => s.terms);
  let best: { url: string; name: string; at: number } | null = null;
  for (const t of terms) {
    const f = by[t.id.toLowerCase()];
    if (f && sameFolder(t.cwd, folder) && (!best || f.at > best.at)) best = { url: f.url, name: t.name, at: f.at };
  }
  return best && { url: best.url, name: best.name };
}

/** `url` in `folder`'s 웹 page: the 유틸 panel shown, on 웹, at that worktree */
export function openInWeb(folder: string, url: string) {
  const list = useTermList.getState();
  list.show(folder, null);
  list.setTool("web");
  showUtil();
  openUrl(folder, url);
  return Promise.resolve();
}

/** a terminal's Ctrl+click: http(s) in the worktree's 웹 page; with Shift (or another kind, or a pop-out window,
    where there is no 유틸 panel) where the system opens it */
export const opensInWeb = (uri: string, shift: boolean, cwd: string | undefined): cwd is string =>
  !!cwd && !shift && !IS_WINDOW && /^https?:\/\//i.test(uri);
