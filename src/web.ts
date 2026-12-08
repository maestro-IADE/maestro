import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { create } from "zustand";

/**
 * 웹's pages (docs/features/ui/web-panel.md): one real browser view per worktree (webview.rs), its address, title and
 * loading as the view reports them. The last address of each worktree is kept on this computer and opened again when
 * its view is first made.
 */
export type WebPage = { url: string; title: string; loading: boolean };

export const fk = (folder: string) => folder.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();

/** `picking`: the views picking an element now (webPicks.ts) */
export const useWeb = create<{ pages: Record<string, WebPage>; error: string | null; picking: Record<string, boolean> }>(() => ({
  pages: {},
  error: null,
  picking: {},
}));

const LAST = "maestro.webLast";
export const lastOf = (folder: string): string | null => {
  try {
    return (JSON.parse(localStorage.getItem(LAST) ?? "{}") as Record<string, string>)[fk(folder)] ?? null;
  } catch {
    return null;
  }
};
const keepLast = (key: string, url: string) => {
  try {
    const all = JSON.parse(localStorage.getItem(LAST) ?? "{}") as Record<string, string>;
    all[key] = url;
    localStorage.setItem(LAST, JSON.stringify(all));
  } catch {}
};

const patch = (key: string, p: Partial<WebPage>) =>
  useWeb.setState((s) => ({ pages: { ...s.pages, [key]: { ...(s.pages[key] ?? { url: "about:blank", title: "", loading: false }), ...p } } }));

void listen<{ key: string; url: string; loading: boolean }>("web://page", (e) => {
  patch(e.payload.key, { url: e.payload.url, loading: e.payload.loading });
  if (e.payload.url && e.payload.url !== "about:blank") keepLast(e.payload.key, e.payload.url);
});
void listen<{ key: string; title: string }>("web://title", (e) => patch(e.payload.key, { title: e.payload.title }));
// a new window the page asked for (a target=_blank link, window.open): opened in the same view
void listen<{ key: string; url: string }>("web://open", (e) => void invoke("web_go", { key: e.payload.key, url: e.payload.url }).catch(() => {}));

/** What was typed in the address row as an address: a scheme kept; a host (with a dot, a port, or localhost) gets
    one (http for this computer, https elsewhere); anything else is searched. */
export function addressOf(typed: string): string {
  const t = typed.trim();
  if (!t) return "about:blank";
  if (/^[a-z][a-z0-9+.-]*:/i.test(t) && !/^[^/:\s]+:\d+/.test(t)) return t;
  if (/\s/.test(t) || !/^(localhost|\[[0-9a-f:]+\]|[^/\s]+\.[^/\s]+|[^/\s:]+:\d+)(\/|$|:|\?|#)/i.test(t)) return `https://www.google.com/search?q=${encodeURIComponent(t)}`;
  return /^(localhost|127\.|0\.0\.0\.0|\[::1\])/i.test(t) ? `http://${t}` : `https://${t}`;
}

export type Place = { x: number; y: number; w: number; h: number };

/** the view of `folder` at `at` (shown) or hidden; made at its last address the first time it shows */
export const place = (folder: string, at: Place, visible: boolean) =>
  invoke("web_place", { key: fk(folder), url: lastOf(folder), at, visible }).then(
    () => useWeb.setState({ error: null }),
    (e) => useWeb.setState({ error: String(e) }),
  );

/** opens what was typed; a worktree with no view yet gets one there (its place is shown once it has an address) */
export const go = (folder: string, typed: string) => {
  const url = addressOf(typed);
  keepLast(fk(folder), url);
  patch(fk(folder), { url });
  return invoke("web_go", { key: fk(folder), url });
};
export const step = (folder: string, what: "back" | "forward" | "reload" | "stop") => invoke("web_step", { key: fk(folder), what });
