import { useEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, RotateCcw, X } from "./icons";
import { go, listen, pageOf, reload, send, step, useWeb } from "./web";

const fk = (folder: string) => folder.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
/** CDP's modifier bits: Alt 1, Ctrl 2, Meta 4, Shift 8 */
const mods = (e: { altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }) => (e.altKey ? 1 : 0) | (e.ctrlKey ? 2 : 0) | (e.metaKey ? 4 : 0) | (e.shiftKey ? 8 : 0);
const BUTTON = ["left", "middle", "right", "back", "forward"] as const;

/**
 * 웹 in the 유틸 panel (docs/features/ui/web-panel.md): the worktree's page of the headless browser — its address
 * row, and its picture (a screencast, drawn as frames come) that takes the pointer, the wheel and the keys and sends
 * them on. Typing goes through a hidden box so Korean (any IME) composes here and lands as text. The page is as big
 * as this view (in CSS pixels, at the screen's density), so a point here is the same point there.
 */
export function WebView({ folder }: { folder: string }) {
  const page = useWeb((s) => s.pages[fk(folder)] ?? null);
  const error = useWeb((s) => s.error);
  const [addr, setAddr] = useState("");
  const [editing, setEditing] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const img = useRef<HTMLImageElement>(null);
  const keys = useRef<HTMLTextAreaElement>(null);
  const addrBox = useRef<HTMLInputElement>(null);

  // the address row follows the page, unless being written in
  useEffect(() => {
    if (!editing) setAddr(page && page.url !== "about:blank" ? page.url : "");
  }, [page?.url, editing]);

  // the page, its size kept to this view's, its frames drawn while this is shown
  useEffect(() => {
    let live = true;
    let stopFrames: (() => void) | null = null;
    let size = { w: 0, h: 0 };
    const dpr = () => window.devicePixelRatio || 1;
    const fit = async () => {
      const el = box.current;
      if (!el) return;
      const w = Math.max(1, Math.round(el.clientWidth));
      const h = Math.max(1, Math.round(el.clientHeight));
      if (w === size.w && h === size.h) return;
      size = { w, h };
      await send(folder, "Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: dpr(), mobile: false });
      // PNG: text as sharp as the page draws it (JPEG smeared it); the browser draws at this density (browser.rs)
      await send(folder, "Page.startScreencast", { format: "png", maxWidth: Math.round(w * dpr()), maxHeight: Math.round(h * dpr()), everyNthFrame: 1 });
    };
    void (async () => {
      try {
        await pageOf(folder);
        if (!live) return;
        stopFrames = await listen(folder, (method, params) => {
          if (method !== "Page.screencastFrame") return;
          if (img.current) img.current.src = `data:image/png;base64,${params.data}`;
          void send(folder, "Page.screencastFrameAck", { sessionId: params.sessionId }).catch(() => {});
        });
        if (!live) return stopFrames();
        await fit();
        // nothing opened yet: the address row is where to start
        if (useWeb.getState().pages[fk(folder)]?.url === "about:blank") addrBox.current?.focus();
      } catch {}
    })();
    const ro = new ResizeObserver(() => void fit().catch(() => {}));
    if (box.current) ro.observe(box.current);
    return () => {
      live = false;
      ro.disconnect();
      stopFrames?.();
      void send(folder, "Page.stopScreencast").catch(() => {});
    };
  }, [folder]);

  // the pointer and the wheel, at the page's own coordinates (the same CSS pixels)
  useEffect(() => {
    const el = img.current;
    if (!el) return;
    const at = (e: MouseEvent) => {
      const r = el.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    };
    let held = 0;
    let moveQueued: MouseEvent | null = null;
    const mouse = (type: string, e: MouseEvent, extra: object = {}) =>
      void send(folder, "Input.dispatchMouseEvent", { type, ...at(e), modifiers: mods(e), buttons: e.buttons, ...extra }).catch(() => {});
    const down = (e: MouseEvent) => {
      e.preventDefault();
      keys.current?.focus({ preventScroll: true });
      held = e.buttons;
      mouse("mousePressed", e, { button: BUTTON[e.button] ?? "none", clickCount: e.detail || 1 });
    };
    const up = (e: MouseEvent) => {
      held = e.buttons;
      mouse("mouseReleased", e, { button: BUTTON[e.button] ?? "none", clickCount: e.detail || 1 });
    };
    const move = (e: MouseEvent) => {
      // one move a frame
      if (moveQueued) return void (moveQueued = e);
      moveQueued = e;
      requestAnimationFrame(() => {
        const m = moveQueued!;
        moveQueued = null;
        mouse("mouseMoved", m, { button: held & 1 ? "left" : held & 2 ? "right" : held & 4 ? "middle" : "none" });
      });
    };
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      const k = e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? el.clientHeight : 1;
      mouse("mouseWheel", e, { deltaX: e.deltaX * k, deltaY: e.deltaY * k });
    };
    const menu = (e: MouseEvent) => e.preventDefault();
    el.addEventListener("mousedown", down);
    window.addEventListener("mouseup", up);
    el.addEventListener("mousemove", move);
    el.addEventListener("wheel", wheel, { passive: false });
    el.addEventListener("contextmenu", menu);
    return () => {
      el.removeEventListener("mousedown", down);
      window.removeEventListener("mouseup", up);
      el.removeEventListener("mousemove", move);
      el.removeEventListener("wheel", wheel);
      el.removeEventListener("contextmenu", menu);
    };
  }, [folder]);

  const key = (type: "keyDown" | "keyUp", e: React.KeyboardEvent) => {
    const n = e.nativeEvent;
    // a syllable being composed stays here until it ends (then it goes as text)
    if (n.isComposing || n.keyCode === 229) return;
    const ctl = e.ctrlKey || e.metaKey;
    // pasting: the clipboard's text, from the paste event below
    if (ctl && !e.altKey && e.key.toLowerCase() === "v") return;
    e.preventDefault();
    e.stopPropagation();
    const text = type === "keyDown" ? (e.key === "Enter" ? "\r" : e.key.length === 1 && !ctl && !e.altKey ? e.key : undefined) : undefined;
    void send(folder, "Input.dispatchKeyEvent", {
      type: type === "keyUp" ? "keyUp" : text ? "keyDown" : "rawKeyDown",
      key: e.key,
      code: e.code,
      windowsVirtualKeyCode: n.keyCode,
      nativeVirtualKeyCode: n.keyCode,
      modifiers: mods(e),
      autoRepeat: e.repeat,
      location: n.location,
      ...(text ? { text, unmodifiedText: text } : {}),
    }).catch(() => {});
    // copying: what is selected there, onto this computer's clipboard too
    if (type === "keyDown" && ctl && !e.altKey && (e.key.toLowerCase() === "c" || e.key.toLowerCase() === "x"))
      void send<{ result: { value?: string } }>(folder, "Runtime.evaluate", { expression: "String(getSelection()||'')", returnByValue: true })
        .then((r) => void (r.result.value && navigator.clipboard.writeText(r.result.value)))
        .catch(() => {});
  };
  const insert = (text: string) => text && void send(folder, "Input.insertText", { text }).catch(() => {});

  const blank = !page || page.url === "about:blank";
  return (
    <div className="web-view">
      <form
        className="web-bar"
        onSubmit={(e) => {
          e.preventDefault();
          setEditing(false);
          addrBox.current?.blur();
          void go(folder, addr).catch(() => {});
        }}
      >
        <button type="button" className="icon" title="뒤로" aria-label="뒤로" disabled={!page?.back} onClick={() => void step(folder, -1)}>
          <ArrowLeft size={14} />
        </button>
        <button type="button" className="icon" title="앞으로" aria-label="앞으로" disabled={!page?.forward} onClick={() => void step(folder, 1)}>
          <ArrowRight size={14} />
        </button>
        <button type="button" className="icon" title={page?.loading ? "멈추기" : "새로고침"} aria-label={page?.loading ? "멈추기" : "새로고침"} disabled={blank} onClick={() => void reload(folder)}>
          {page?.loading ? <X size={14} /> : <RotateCcw size={14} />}
        </button>
        <input
          ref={addrBox}
          className="web-addr"
          value={addr}
          placeholder="주소"
          spellCheck={false}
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
      </form>
      <div ref={box} className="web-screen" data-blank={blank || undefined}>
        <img ref={img} alt="" draggable={false} />
        {/* the keys: a box nobody sees, focused by a click on the page */}
        <textarea
          ref={keys}
          className="web-keys"
          aria-label={page?.title || "웹 페이지"}
          onKeyDown={(e) => key("keyDown", e)}
          onKeyUp={(e) => key("keyUp", e)}
          onCompositionEnd={(e) => {
            insert(e.data);
            e.currentTarget.value = "";
          }}
          onInput={(e) => {
            // text that came without a key we sent (composition aside): sent as text
            const el = e.currentTarget;
            if ((e.nativeEvent as InputEvent).isComposing) return;
            if (el.value) {
              insert(el.value);
              el.value = "";
            }
          }}
          onPaste={(e) => {
            e.preventDefault();
            insert(e.clipboardData.getData("text/plain"));
          }}
        />
        {error && blank && <p className="web-error err">{error}</p>}
      </div>
    </div>
  );
}
