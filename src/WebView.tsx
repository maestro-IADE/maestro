import { useEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, Globe, LayoutGrid, Plus, RotateCcw, SquareDashedMousePointer, X } from "./icons";
import { useFoundIn } from "./termAddr";
import { closeTab, go, newTab, openUrl, place, showTab, snap, step, tabName, tabsOf, useWeb, vk, type Place } from "./web";
import { pick } from "./webPicks";

/** what the app draws on top of everything (menus, dialogs, popups, hover lists): the native view, always above the
    app's own, would cover them, so it steps aside while one overlaps it (its last picture left in its place) */
const OVER = ".menu, .modal-backdrop, .terms-list, .tb-popover, [role='dialog'], [role='menu']";

/** the page is already at that server (its scheme, host and port) */
const sameAddr = (a: string, b: string | undefined) => {
  try {
    return !!b && new URL(a).origin === new URL(b).origin;
  } catch {
    return false;
  }
};

/**
 * 웹 in the 유틸 panel (docs/features/ui/web-panel.md): the worktree's tab shown (its address row and page), or 모두
 * 보기, its tabs as cards. A worktree with no tab gets a blank one.
 */
export function WebView({ folder }: { folder: string }) {
  const tabs = useWeb((s) => tabsOf(s, folder));
  useEffect(() => {
    if (!tabsOf(useWeb.getState(), folder).list.length) newTab(folder);
  }, [folder]);
  const on = tabs.on && tabs.list.some((t) => t.id === tabs.on) ? tabs.on : null;
  return on ? <WebPage key={on} folder={folder} id={on} /> : <WebCards folder={folder} />;
}

/** 모두 보기: each tab as a card (its last picture, its name), a click shows it; × closes it; 새 탭 last */
function WebCards({ folder }: { folder: string }) {
  const tabs = useWeb((s) => tabsOf(s, folder));
  const snaps = useWeb((s) => s.snaps);
  return (
    <div className="web-cards nokey">
      {tabs.list.map((t) => {
        const shot = snaps[vk(folder, t.id)];
        return (
          <section key={t.id} className="web-card" title={t.url !== "about:blank" ? t.url : undefined} onClick={() => showTab(folder, t.id)}>
            <div className="web-card-shot">{shot ? <img src={shot.src} alt="" /> : <Globe size={20} />}</div>
            <footer>
              <Globe size={12} />
              <span className="ellipsis">{tabName(t)}</span>
              <button
                className="icon"
                title="닫기"
                aria-label={`${tabName(t)} 닫기`}
                onClick={(e) => {
                  e.stopPropagation();
                  closeTab(folder, t.id);
                }}
              >
                <X size={12} />
              </button>
            </footer>
          </section>
        );
      })}
      <button className="web-card web-card-new" onClick={() => newTab(folder)}>
        <Plus size={16} />새 탭
      </button>
    </div>
  );
}

/** a tab: the address row, and under it a slot its real browser view (webview.rs, a native child of the window) is
    kept over — its place followed every frame, hidden while this isn't shown or something of the app's overlaps it */
function WebPage({ folder, id }: { folder: string; id: string }) {
  const key = vk(folder, id);
  const page = useWeb((s) => s.pages[key] ?? null);
  const tabUrl = useWeb((s) => tabsOf(s, folder).list.find((t) => t.id === id)?.url ?? "about:blank");
  const shot = useWeb((s) => s.snaps[key] ?? null);
  const error = useWeb((s) => s.error);
  const picking = useWeb((s) => !!s.picking[key]);
  // what a terminal here serves (termAddr.ts), offered while the page is elsewhere
  const found = useFoundIn(folder);
  const url = page?.url ?? tabUrl;
  const [addr, setAddr] = useState("");
  const [editing, setEditing] = useState(false);
  const slot = useRef<HTMLDivElement>(null);
  const shown = useRef<Place | null>(null);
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
    if (!editing) setAddr(url !== "about:blank" ? url : "");
  }, [url, editing]);

  // the view follows the slot; covered, it leaves its picture there first
  useEffect(() => {
    let raf = 0;
    let last = "";
    let token = 0;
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
      // a tab that never opened an address has no view yet (the panel's own blank instead of a white page)
      const s = useWeb.getState();
      const opened = (s.pages[key]?.url ?? tabsOf(s, folder).list.find((t) => t.id === id)?.url ?? "about:blank") !== "about:blank";
      const visible = opened && at.w > 0 && at.h > 0 && !covered && document.visibilityState === "visible";
      const now = JSON.stringify([at, visible]);
      if (now === last) return;
      last = now;
      const t = ++token;
      const was = shown.current;
      shown.current = visible ? at : null;
      if (!visible && was) void snap(folder, id, was.w).finally(() => t === token && void place(folder, id, at, false));
      else void place(folder, id, at, visible);
    };
    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      token++;
      const was = shown.current;
      shown.current = null;
      const hide = () => void place(folder, id, { x: 0, y: 0, w: 1, h: 1 }, false);
      if (was) void snap(folder, id, was.w).finally(hide);
      else hide();
      if (useWeb.getState().picking[key]) pick(folder, false);
    };
  }, [key]);

  // a page done loading: its picture for 모두 보기
  useEffect(() => {
    if (page?.loading !== false) return;
    const t = window.setTimeout(() => shown.current && void snap(folder, id, shown.current.w), 600);
    return () => window.clearTimeout(t);
  }, [page?.loading, page?.url]);

  // nothing opened yet: the address row is where to start
  useEffect(() => {
    if (url === "about:blank") addrBox.current?.focus();
  }, [key]);

  const blank = url === "about:blank";
  return (
    <div className="web-view">
      <form
        className="web-bar"
        onSubmit={(e) => {
          e.preventDefault();
          setEditing(false);
          addrBox.current?.blur();
          go(folder, addr);
        }}
      >
        <button type="button" className="icon" {...tipOf("뒤로")} aria-label="뒤로" disabled={blank} onClick={() => step(folder, "back")}>
          <ArrowLeft size={14} />
        </button>
        <button type="button" className="icon" {...tipOf("앞으로")} aria-label="앞으로" disabled={blank} onClick={() => step(folder, "forward")}>
          <ArrowRight size={14} />
        </button>
        <button type="button" className="icon" {...tipOf(page?.loading ? "멈추기" : "새로고침")} aria-label={page?.loading ? "멈추기" : "새로고침"} disabled={blank} onClick={() => step(folder, page?.loading ? "stop" : "reload")}>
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
        {found && !sameAddr(found.url, url) && (
          <button
            type="button"
            className="web-found ghost"
            {...tipOf(`${found.name} · ${found.url}`)}
            onClick={() => {
              setTip(null);
              openUrl(folder, found.url);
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
            pick(folder, !picking);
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
        {shot && !blank && <img className="web-snap" src={shot.src} style={{ width: shot.w }} alt="" />}
        {error && <p className="web-error err">{error}</p>}
      </div>
    </div>
  );
}

/** the 웹 tab's hover list (UtilPanel.tsx): the worktree's tabs (× closes one), then 모두 보기 and 새 탭 */
export function WebRows({ folder, done }: { folder: string; done: () => void }) {
  const tabs = useWeb((s) => tabsOf(s, folder));
  const shown = (id: string | null) => {
    showTab(folder, id);
    done();
  };
  return (
    <>
      {tabs.list.map((t) => (
        <button key={t.id} role="option" aria-selected={tabs.on === t.id} className="terms-item" title={t.url !== "about:blank" ? t.url : undefined} onClick={() => shown(t.id)}>
          <Globe size={14} />
          <span className="ellipsis">{tabName(t)}</span>
          <span
            role="button"
            className="terms-x"
            title="닫기"
            aria-label={`${tabName(t)} 닫기`}
            onClick={(e) => {
              e.stopPropagation();
              closeTab(folder, t.id);
            }}
          >
            <X size={12} />
          </span>
        </button>
      ))}
      {tabs.list.length > 0 && <div className="terms-sep" />}
      <button className="terms-item" aria-selected={tabs.on === null} onClick={() => shown(null)}>
        <LayoutGrid size={14} />
        <span>모두 보기</span>
      </button>
      <button
        className="terms-item"
        onClick={() => {
          newTab(folder);
          done();
        }}
      >
        <Plus size={14} />
        <span>새 탭</span>
      </button>
    </>
  );
}
