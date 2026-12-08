import { useEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, Globe, RotateCcw, SquareDashedMousePointer, X } from "./icons";
import { useFoundIn } from "./termAddr";
import { fk, go, lastOf, place, step, useWeb, type Place } from "./web";
import { pick } from "./webPicks";

/** what the app draws on top of everything (menus, dialogs, popups, hover lists): the native view, always above the
    app's own, would cover them, so it steps aside while one overlaps it */
const OVER = ".menu, .modal-backdrop, .terms-list, .tb-popover, [role='dialog'], [role='menu']";

/**
 * 웹 in the 유틸 panel (docs/features/ui/web-panel.md): the address row, and under it a slot the worktree's real
 * browser view (webview.rs, a native child of the window) is kept over — its place followed every frame (the panel
 * moves and resizes with the layout), hidden while this isn't shown or something of the app's overlaps it.
 */
/** the page is already at that server (its scheme, host and port) */
const sameAddr = (a: string, b: string | undefined) => {
  try {
    return !!b && new URL(a).origin === new URL(b).origin;
  } catch {
    return false;
  }
};

export function WebView({ folder }: { folder: string }) {
  const page = useWeb((s) => s.pages[fk(folder)] ?? null);
  const error = useWeb((s) => s.error);
  const picking = useWeb((s) => !!s.picking[fk(folder)]);
  // what a terminal here serves (termAddr.ts), offered while the page is elsewhere
  const found = useFoundIn(folder);
  const [addr, setAddr] = useState("");
  const [editing, setEditing] = useState(false);
  const slot = useRef<HTMLDivElement>(null);
  // the bar's names: the system tooltip opens downward, under the page (a native view above the app), so the bar
  // draws its own, above
  const [tip, setTip] = useState<{ text: string; x: number; y: number } | null>(null);
  const tipWait = useRef(0);
  const tipOf = (text: string | undefined) => ({
    onMouseEnter: (e: React.MouseEvent<HTMLElement>) => {
      const r = e.currentTarget.getBoundingClientRect();
      window.clearTimeout(tipWait.current);
      if (text) tipWait.current = window.setTimeout(() => setTip({ text, x: r.right, y: r.top }), 500);
    },
    onMouseLeave: () => {
      window.clearTimeout(tipWait.current);
      setTip(null);
    },
  });
  useEffect(() => () => window.clearTimeout(tipWait.current), []);
  const addrBox = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!editing) setAddr(page && page.url !== "about:blank" ? page.url : "");
  }, [page?.url, editing]);

  // the view follows the slot
  useEffect(() => {
    let raf = 0;
    let last = "";
    const tick = () => {
      raf = requestAnimationFrame(tick);
      const el = slot.current;
      if (!el) return;
      const r = el.getBoundingClientRect();
      const at: Place = { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) };
      const covered = [...document.querySelectorAll<HTMLElement>(OVER)].some((o) => {
        if (el.contains(o)) return false;
        const b = o.getBoundingClientRect();
        return b.width > 0 && b.height > 0 && b.left < r.right && b.right > r.left && b.top < r.bottom && b.bottom > r.top;
      });
      // a worktree that never opened an address has no view yet (the panel's own blank instead of a white page)
      const opened = !!lastOf(folder) || (useWeb.getState().pages[fk(folder)]?.url ?? "about:blank") !== "about:blank";
      const visible = opened && at.w > 0 && at.h > 0 && !covered && document.visibilityState === "visible";
      const now = JSON.stringify([at, visible]);
      if (now === last) return;
      last = now;
      void place(folder, at, visible);
    };
    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      void place(folder, { x: 0, y: 0, w: 1, h: 1 }, false);
      if (useWeb.getState().picking[fk(folder)]) void pick(folder, false);
    };
  }, [folder]);

  // nothing opened yet: the address row is where to start
  useEffect(() => {
    if (!page || page.url === "about:blank") addrBox.current?.focus();
  }, [folder]);

  const blank = !page || page.url === "about:blank";
  return (
    <div className="web-view">
      <form
        className="web-bar"
        onSubmit={(e) => {
          e.preventDefault();
          setEditing(false);
          addrBox.current?.blur();
          void go(folder, addr).catch((err) => useWeb.setState({ error: String(err) }));
        }}
      >
        <button type="button" className="icon" {...tipOf("뒤로")} aria-label="뒤로" disabled={blank} onClick={() => void step(folder, "back")}>
          <ArrowLeft size={14} />
        </button>
        <button type="button" className="icon" {...tipOf("앞으로")} aria-label="앞으로" disabled={blank} onClick={() => void step(folder, "forward")}>
          <ArrowRight size={14} />
        </button>
        <button type="button" className="icon" {...tipOf(page?.loading ? "멈추기" : "새로고침")} aria-label={page?.loading ? "멈추기" : "새로고침"} disabled={blank} onClick={() => void step(folder, page?.loading ? "stop" : "reload")}>
          {page?.loading ? <X size={14} /> : <RotateCcw size={14} />}
        </button>
        <input
          ref={addrBox}
          className="web-addr"
          value={addr}
          placeholder="주소"
          spellCheck={false}
          {...tipOf(page?.title || undefined)}
          onFocus={(e) => {
            setEditing(true);
            e.currentTarget.select();
          }}
          onBlur={() => setEditing(false)}
          onChange={(e) => setAddr(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              setEditing(false);
              e.currentTarget.blur();
            }
          }}
        />
        {found && !sameAddr(found.url, page?.url) && (
          <button
            type="button"
            className="web-found ghost"
            {...tipOf(`${found.name} · ${found.url}`)}
            onClick={() => {
              setTip(null);
              void go(folder, found.url).catch((err) => useWeb.setState({ error: String(err) }));
            }}
          >
            <Globe size={12} />
            {found.url.replace(/^https?:\/\//, "").replace(/\/$/, "")}
          </button>
        )}
        <button
          type="button"
          className="icon"
          {...tipOf(picking ? "고르기 그만" : "요소 고르기")}
          aria-label={picking ? "고르기 그만" : "요소 고르기"}
          aria-pressed={picking}
          disabled={blank}
          onClick={() => {
            setTip(null);
            void pick(folder, !picking);
          }}
        >
          <SquareDashedMousePointer size={14} />
        </button>
      </form>
      {tip && (
        <div className="web-tip" style={{ right: Math.max(4, window.innerWidth - tip.x), bottom: window.innerHeight - tip.y + 4 }}>
          {tip.text}
        </div>
      )}
      <div ref={slot} className="web-screen" data-blank={blank || undefined}>
        {error && <p className="web-error err">{error}</p>}
      </div>
    </div>
  );
}
