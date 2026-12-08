import { invoke } from "@tauri-apps/api/core";

/**
 * The DevTools protocol over one socket to the 웹 browser (browser.rs; docs/features/ui/web-panel.md): commands
 * answered by id, events to every listener. Pages are reached through flat sessions on this same socket (`sessionId`).
 */
export type CdpEvent = { method: string; params: any; sessionId?: string };

export class Cdp {
  private id = 0;
  private waiting = new Map<number, { ok: (v: any) => void; fail: (e: Error) => void }>();
  private subs = new Set<(e: CdpEvent) => void>();
  closed = false;
  onClose: (() => void) | null = null;

  private constructor(private ws: WebSocket) {
    ws.onmessage = (m) => {
      const d = JSON.parse(m.data as string);
      if (d.id !== undefined) {
        const w = this.waiting.get(d.id);
        if (!w) return;
        this.waiting.delete(d.id);
        if (d.error) w.fail(new Error(d.error.message ?? "DevTools error"));
        else w.ok(d.result);
      } else if (d.method) this.subs.forEach((f) => f(d));
    };
    ws.onclose = () => {
      this.closed = true;
      this.waiting.forEach((w) => w.fail(new Error("브라우저와 연결이 끊겼어요")));
      this.waiting.clear();
      this.onClose?.();
    };
  }

  static open(url: string): Promise<Cdp> {
    return new Promise((ok, fail) => {
      const ws = new WebSocket(url);
      ws.onopen = () => ok(new Cdp(ws));
      ws.onerror = () => fail(new Error("브라우저에 연결하지 못했어요"));
    });
  }

  send<T = any>(method: string, params: object = {}, sessionId?: string): Promise<T> {
    if (this.closed) return Promise.reject(new Error("브라우저와 연결이 끊겼어요"));
    const id = ++this.id;
    return new Promise<T>((ok, fail) => {
      this.waiting.set(id, { ok, fail });
      this.ws.send(JSON.stringify(sessionId ? { id, method, params, sessionId } : { id, method, params }));
    });
  }

  /** every event (a page's carries its `sessionId`); returns the unsubscribe */
  on(f: (e: CdpEvent) => void): () => void {
    this.subs.add(f);
    return () => void this.subs.delete(f);
  }
}

let conn: Promise<Cdp> | null = null;

type Endpoint = { port: number; path: string; scale: number | null };

/** The browser's socket, the browser started first when it isn't running (one per window; again after a drop). It
    draws at this screen's density: one running at another (or an unknown) one is closed and started again. */
export function browser(): Promise<Cdp> {
  if (!conn) {
    const p = (async () => {
      const scale = window.devicePixelRatio || 1;
      for (let tries = 0; ; tries++) {
        const e = await invoke<Endpoint>("browser_start", { scale });
        const c = await Cdp.open(`ws://127.0.0.1:${e.port}${e.path}`);
        if (tries < 2 && (e.scale === null || Math.abs(e.scale - scale) > 0.01)) {
          const gone = new Promise<void>((ok) => (c.onClose = ok));
          void c.send("Browser.close").catch(() => {});
          await Promise.race([gone, new Promise((ok) => setTimeout(ok, 3000))]);
          // its port let go before a new one starts on the same profile
          await new Promise((ok) => setTimeout(ok, 500));
          continue;
        }
        c.onClose = () => {
          if (conn === p) conn = null;
        };
        return c;
      }
    })();
    conn = p;
    p.catch(() => {
      if (conn === p) conn = null;
    });
  }
  return conn;
}
