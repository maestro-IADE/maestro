import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { create } from "zustand";
import { useTermList } from "./termList";

/**
 * 웹's pages (docs/features/ui/web-panel.md): each worktree has its tabs, each one real browser view (webview.rs,
 * keyed `<folder>#<tab>`), its address, title and loading as the view reports them. The tabs (their addresses and
 * titles) are kept on this computer; a view is made when its tab is first shown. `on` null: 모두 보기 (the cards).
 * `snaps`: each view's last picture (`web_snap`), drawn in its place while something of the app covers it, and on the
 * cards.
 */
/** `fail`: how its last load failed (webview.rs `watch`: refused, dns, timeout, lost, cert, other), drawn by the app */
export type WebPage = { url: string; title: string; loading: boolean; fail?: string | null };
export type WebTab = { id: string; url: string; title: string };
export type WebTabs = { list: WebTab[]; on: string | null };
export type Snap = { src: string; w: number };

export const fk = (folder: string) => folder.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
/** a tab's view */
export const vk = (folder: string, id: string) => `${fk(folder)}#${id}`;
const split = (key: string) => {
  const i = key.lastIndexOf("#");
  return { folder: key.slice(0, i), id: key.slice(i + 1) };
};
/** the folder (as `fk`) of a view's key */
export const folderOfKey = (key: string) => split(key).folder;

const KEY = "maestro.webTabs";
const OLD = "maestro.webLast";
function read(): Record<string, WebTabs> {
  try {
    const got = JSON.parse(localStorage.getItem(KEY) ?? "null") as Record<string, WebTabs> | null;
    if (got) return got;
    // the one page a worktree had before it had tabs
    const old = JSON.parse(localStorage.getItem(OLD) ?? "{}") as Record<string, string>;
    return Object.fromEntries(Object.entries(old).map(([f, url]) => [f, { list: [{ id: "1", url, title: "" }], on: "1" }]));
  } catch {
    return {};
  }
}

export const useWeb = create<{
  pages: Record<string, WebPage>;
  error: string | null;
  /** the views picking an element now (webPicks.ts) */
  picking: Record<string, boolean>;
  tabs: Record<string, WebTabs>;
  snaps: Record<string, Snap>;
}>(() => ({ pages: {}, error: null, picking: {}, tabs: read(), snaps: {} }));

// the main window's page loaded (again, after a reload): views left from before are hidden until their tab places
// them; and hidden as it goes (a pop-out window, `?ws=1`, has no 웹 and leaves them be)
if (!new URLSearchParams(location.search).has("ws")) {
  void invoke("web_hide_all").catch(() => {});
  window.addEventListener("beforeunload", () => void invoke("web_hide_all").catch(() => {}));
}

useWeb.subscribe((s, prev) => {
  if (s.tabs === prev.tabs) return;
  try {
    localStorage.setItem(KEY, JSON.stringify(s.tabs));
  } catch {}
});

const NONE: WebTabs = { list: [], on: null };
export const tabsOf = (s: { tabs: Record<string, WebTabs> }, folder: string) => s.tabs[fk(folder)] ?? NONE;
const setTabs = (folder: string, f: (t: WebTabs) => WebTabs) => useWeb.setState((s) => ({ tabs: { ...s.tabs, [fk(folder)]: f(tabsOf(s, folder)) } }));
const patchTab = (key: string, p: Partial<WebTab>) => {
  const { folder, id } = split(key);
  const t = useWeb.getState().tabs[folder];
  if (!t?.list.some((x) => x.id === id)) return;
  setTabs(folder, (t) => ({ ...t, list: t.list.map((x) => (x.id === id ? { ...x, ...p } : x)) }));
};
const patch = (key: string, p: Partial<WebPage>) =>
  useWeb.setState((s) => ({ pages: { ...s.pages, [key]: { ...(s.pages[key] ?? { url: "about:blank", title: "", loading: false }), ...p } } }));

/** the tab an agent drives (webagent.rs `maestro web …`): one per worktree */
export const AGENT_TAB = "agent";

/** what a tab is called: its title, else its host, else 새 탭 (에이전트 for the agent's) */
export const tabName = (t: WebTab) =>
  t.title || (t.url !== "about:blank" ? t.url.replace(/^https?:\/\//, "").replace(/\/$/, "") : "") || (t.id === AGENT_TAB ? "에이전트" : "새 탭");

void listen<{ key: string; url: string; loading: boolean }>("web://page", (e) => {
  // the browser's error document stands in for the address that failed: the address stays
  if (/^chrome-error:/i.test(e.payload.url)) return patch(e.payload.key, { loading: e.payload.loading });
  const was = useWeb.getState().pages[e.payload.key];
  // somewhere else now: the failure was the other address's (the same one again keeps it until it ends)
  const fail = was?.fail && e.payload.url !== was.url ? null : was?.fail;
  patch(e.payload.key, { url: e.payload.url, loading: e.payload.loading, fail });
  if (e.payload.url && e.payload.url !== "about:blank") patchTab(e.payload.key, { url: e.payload.url });
});
void listen<{ key: string; title: string }>("web://title", (e) => {
  patch(e.payload.key, { title: e.payload.title });
  patchTab(e.payload.key, { title: e.payload.title });
});
void listen<{ key: string; ok: boolean; why: string }>("web://done", (e) => {
  const { key, ok, why } = e.payload;
  patch(key, { fail: ok ? null : why, loading: false });
  // a failed page has no picture worth keeping
  if (!ok)
    useWeb.setState((s) => {
      const { [key]: _s, ...snaps } = s.snaps;
      return { snaps };
    });
});
// an agent opened its page (webagent.rs): its tab, last in the list; shown when the panel is on this worktree's 웹
void listen<{ key: string }>("web://agent", (e) => {
  const { folder, id } = split(e.payload.key);
  setTabs(folder, (t) => (t.list.some((x) => x.id === id) ? t : { ...t, list: [...t.list, { id, url: "about:blank", title: "" }] }));
  const l = useTermList.getState();
  if (l.tool === "web" && l.folder && fk(l.folder) === folder) showTab(folder, id);
});
// a new window the page asked for (a target=_blank link, window.open): a new tab beside it
void listen<{ key: string; url: string }>("web://open", (e) => {
  const { folder } = split(e.payload.key);
  newTab(folder, e.payload.url);
});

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

const fail = (e: unknown) => useWeb.setState({ error: String(e) });

/** the tab's view at `at` (shown) or hidden; made at its address the first time it shows */
export const place = (folder: string, id: string, at: Place, visible: boolean) => {
  const tab = tabsOf(useWeb.getState(), folder).list.find((t) => t.id === id);
  return invoke("web_place", { key: vk(folder, id), url: tab && tab.url !== "about:blank" ? tab.url : null, at, visible }).then(() => useWeb.setState({ error: null }), fail);
};

/** a picture of the tab's view as it shows now, `w` its width in the app's pixels */
export const snap = (folder: string, id: string, w: number) =>
  invoke<string>("web_snap", { key: vk(folder, id) }).then(
    (src) => useWeb.setState((s) => ({ snaps: { ...s.snaps, [vk(folder, id)]: { src, w } } })),
    () => {},
  );

const newId = () => Math.random().toString(36).slice(2, 8);

/** a new tab (at `url`, else blank), shown */
export function newTab(folder: string, url = "about:blank") {
  const id = newId();
  setTabs(folder, (t) => ({ list: [...t.list, { id, url, title: "" }], on: id }));
  if (url !== "about:blank") patch(vk(folder, id), { url });
  return id;
}
/** the tab shown; null: 모두 보기 */
export const showTab = (folder: string, id: string | null) => setTabs(folder, (t) => ({ ...t, on: id }));
/** a tab closed (its view goes); the one beside it shown, or 모두 보기 when it was the last */
export function closeTab(folder: string, id: string) {
  const key = vk(folder, id);
  setTabs(folder, (t) => {
    const i = t.list.findIndex((x) => x.id === id);
    const list = t.list.filter((x) => x.id !== id);
    const on = t.on !== id ? t.on : (list[Math.min(i, list.length - 1)]?.id ?? null);
    return { list, on };
  });
  useWeb.setState((s) => {
    const { [key]: _p, ...pages } = s.pages;
    const { [key]: _s, ...snaps } = s.snaps;
    return { pages, snaps };
  });
  void invoke("web_close", { key }).catch(() => {});
}

/** opens what was typed in the tab shown (none: a new one) */
export function go(folder: string, typed: string) {
  const url = addressOf(typed);
  const on = tabsOf(useWeb.getState(), folder).on;
  if (!on) return void newTab(folder, url);
  patch(vk(folder, on), { url });
  patchTab(vk(folder, on), { url });
  void invoke("web_go", { key: vk(folder, on), url }).catch(fail);
}

/** `url` from outside the page (a terminal's link or address): a tab already at that server, else the tab shown if
    it is blank, else a new tab */
export function openUrl(folder: string, url: string) {
  const t = tabsOf(useWeb.getState(), folder);
  const origin = (u: string) => {
    try {
      return new URL(u).origin;
    } catch {
      return u;
    }
  };
  const same = t.list.find((x) => x.url !== "about:blank" && origin(x.url) === origin(url));
  const shown = t.list.find((x) => x.id === t.on);
  const into = same ?? (shown && shown.url === "about:blank" ? shown : null);
  if (!into) return void newTab(folder, url);
  showTab(folder, into.id);
  go(folder, url);
}

export const step = (folder: string, what: "back" | "forward" | "reload" | "stop") => {
  const on = tabsOf(useWeb.getState(), folder).on;
  if (!on) return;
  // a failed page isn't the address any more (the browser's error document): that address again
  const p = useWeb.getState().pages[vk(folder, on)];
  if (what === "reload" && p?.fail) return void invoke("web_go", { key: vk(folder, on), url: p.url }).catch(fail);
  void invoke("web_step", { key: vk(folder, on), what }).catch(fail);
};
