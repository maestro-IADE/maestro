import { create } from "zustand";
import { browser, type Cdp } from "./cdp";

/**
 * 웹's pages (docs/features/ui/web-panel.md): one per worktree, a page of the headless browser (browser.rs) reached
 * through a flat session of the socket (cdp.ts). What the address row shows comes from the browser's own target
 * events. The last address of each worktree is kept on this computer and opened again the first time 웹 shows it.
 */
export type WebPage = {
  targetId: string;
  sessionId: string;
  url: string;
  title: string;
  loading: boolean;
  back: boolean;
  forward: boolean;
};

type Web = {
  /** by worktree folder (`fk`) */
  pages: Record<string, WebPage>;
  error: string | null;
};

export const useWeb = create<Web>(() => ({ pages: {}, error: null }));

const fk = (folder: string) => folder.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
const LAST = "maestro.webLast";
const lastOf = (folder: string): string | null => {
  try {
    return (JSON.parse(localStorage.getItem(LAST) ?? "{}") as Record<string, string>)[fk(folder)] ?? null;
  } catch {
    return null;
  }
};
const keepLast = (folder: string, url: string) => {
  try {
    const all = JSON.parse(localStorage.getItem(LAST) ?? "{}") as Record<string, string>;
    all[fk(folder)] = url;
    localStorage.setItem(LAST, JSON.stringify(all));
  } catch {}
};

const patch = (folder: string, p: Partial<WebPage>) =>
  useWeb.setState((s) => {
    const cur = s.pages[fk(folder)];
    return cur ? { pages: { ...s.pages, [fk(folder)]: { ...cur, ...p } } } : s;
  });

/** the folder whose page is `targetId` / has session `sessionId` */
const folderOf = (f: (p: WebPage) => boolean) => Object.entries(useWeb.getState().pages).find(([, p]) => f(p))?.[0] ?? null;

let wired: Cdp | null = null;
/** the socket once per connection: old pages closed (left from a reload of this window), its events followed */
async function ready(): Promise<Cdp> {
  const c = await browser();
  if (wired === c) return c;
  wired = c;
  useWeb.setState({ pages: {} });
  c.onClose = ((prev) => () => {
    prev?.();
    if (wired === c) wired = null;
    useWeb.setState({ pages: {} });
  })(c.onClose);
  const { targetInfos } = await c.send<{ targetInfos: { targetId: string; type: string }[] }>("Target.getTargets");
  // (one blank page stays: a browser with no page left may quit)
  const old = targetInfos.filter((t) => t.type === "page");
  await Promise.all(old.slice(1).map((t) => c.send("Target.closeTarget", { targetId: t.targetId }).catch(() => {})));
  await c.send("Target.setDiscoverTargets", { discover: true });
  c.on((e) => {
    if (e.method === "Target.targetInfoChanged") {
      const t = e.params.targetInfo as { targetId: string; url: string; title: string; openerId?: string };
      const f = folderOf((p) => p.targetId === t.targetId);
      if (f) {
        patch(f, { url: t.url, title: t.title });
        if (t.url && t.url !== "about:blank") keepLast(f, t.url);
        void history(c, f);
        return;
      }
      // a new window a page opened (target=_blank, window.open): shown in that page instead
      const from = t.openerId && folderOf((p) => p.targetId === t.openerId);
      if (from && t.url && t.url !== "about:blank") {
        void c.send("Target.closeTarget", { targetId: t.targetId }).catch(() => {});
        void go(from, t.url);
      }
    } else if (e.method === "Target.targetDestroyed") {
      const f = folderOf((p) => p.targetId === e.params.targetId);
      if (f) useWeb.setState((s) => ({ pages: Object.fromEntries(Object.entries(s.pages).filter(([k]) => k !== f)) }));
    } else if (e.sessionId) {
      const f = folderOf((p) => p.sessionId === e.sessionId);
      if (!f) return;
      if (e.method === "Page.frameStartedLoading") patch(f, { loading: true });
      else if (e.method === "Page.frameStoppedLoading" || e.method === "Page.loadEventFired") patch(f, { loading: false });
      // alert / confirm / prompt: answered yes (a page waiting on one would stop the screencast)
      else if (e.method === "Page.javascriptDialogOpening") void c.send("Page.handleJavaScriptDialog", { accept: true }, e.sessionId).catch(() => {});
    }
  });
  return c;
}

async function history(c: Cdp, folder: string) {
  const p = useWeb.getState().pages[folder];
  if (!p) return;
  try {
    const h = await c.send<{ currentIndex: number; entries: unknown[] }>("Page.getNavigationHistory", {}, p.sessionId);
    patch(folder, { back: h.currentIndex > 0, forward: h.currentIndex < h.entries.length - 1 });
  } catch {}
}

const making = new Map<string, Promise<WebPage>>();

/** The worktree's page, made (at its last address) the first time. */
export function pageOf(folder: string): Promise<WebPage> {
  const k = fk(folder);
  const have = useWeb.getState().pages[k];
  if (have) return Promise.resolve(have);
  let m = making.get(k);
  if (!m) {
    m = (async () => {
      const c = await ready();
      const again = useWeb.getState().pages[k];
      if (again) return again;
      const { targetId } = await c.send<{ targetId: string }>("Target.createTarget", { url: "about:blank" });
      const { sessionId } = await c.send<{ sessionId: string }>("Target.attachToTarget", { targetId, flatten: true });
      await c.send("Page.enable", {}, sessionId);
      // a page not on screen still gets the caret, focus events and :focus styles
      await c.send("Emulation.setFocusEmulationEnabled", { enabled: true }, sessionId);
      const page: WebPage = { targetId, sessionId, url: "about:blank", title: "", loading: false, back: false, forward: false };
      useWeb.setState((s) => ({ pages: { ...s.pages, [k]: page }, error: null }));
      const last = lastOf(folder);
      if (last) void c.send("Page.navigate", { url: last }, sessionId).catch(() => {});
      return page;
    })();
    making.set(k, m);
    m.catch((e) => useWeb.setState({ error: String(e?.message ?? e) })).finally(() => making.delete(k));
  }
  return m;
}

/** What was typed in the address row as an address: a scheme kept; a host (with a dot, a port, or localhost) gets
    one (http for this computer, https elsewhere); anything else is searched. */
export function addressOf(typed: string): string {
  const t = typed.trim();
  if (!t) return "about:blank";
  if (/^[a-z][a-z0-9+.-]*:/i.test(t) && !/^[^/:\s]+:\d+/.test(t)) return t;
  if (/\s/.test(t) || !/^(localhost|\[[0-9a-f:]+\]|[^/\s]+\.[^/\s]+|[^/\s:]+:\d+)(\/|$|:|\?|#)/i.test(t)) return `https://www.google.com/search?q=${encodeURIComponent(t)}`;
  return /^(localhost|127\.|0\.0\.0\.0|\[::1\])/i.test(t) ? `http://${t}` : `https://${t}`;
}

export async function go(folder: string, typed: string) {
  const p = await pageOf(folder);
  const c = await ready();
  await c.send("Page.navigate", { url: addressOf(typed) }, p.sessionId);
}

export async function step(folder: string, by: -1 | 1) {
  const p = await pageOf(folder);
  const c = await ready();
  const h = await c.send<{ currentIndex: number; entries: { id: number }[] }>("Page.getNavigationHistory", {}, p.sessionId);
  const e = h.entries[h.currentIndex + by];
  if (e) await c.send("Page.navigateToHistoryEntry", { entryId: e.id }, p.sessionId);
}

export async function reload(folder: string) {
  const p = await pageOf(folder);
  const c = await ready();
  await c.send(p.loading ? "Page.stopLoading" : "Page.reload", {}, p.sessionId);
}

/** a command to the worktree's page (the view's screencast and input) */
export async function send<T = any>(folder: string, method: string, params: object = {}): Promise<T> {
  const p = await pageOf(folder);
  const c = await ready();
  return c.send<T>(method, params, p.sessionId);
}

/** the worktree page's events (frames), while subscribed */
export async function listen(folder: string, f: (method: string, params: any) => void): Promise<() => void> {
  const p = await pageOf(folder);
  const c = await ready();
  return c.on((e) => e.sessionId === p.sessionId && f(e.method, e.params));
}
