// WebView keys (docs/features/ui/menus-and-dialogs.md "웹뷰 키"): the WebView's own browser keys that would take
// you out of the app or bend the page are switched off; the ones the app survives stay. Reload is left to the window:
// the backend switches the WebView's browser keys off in every app window (webview.rs `own_page`), so F5 / Ctrl+R
// don't reload the app; here only Ctrl+R in a terminal is marked (the shell's history search). Kept: every editing
// key. Off: back and forward (Alt+←/→,
// the mouse's side buttons), page zoom (Ctrl+= / - / 0, Ctrl+wheel), saving or printing the page, its find bar,
// caret browsing, view source, opening a file, a new window; in builds that aren't dev, the developer tools too.
//
// Only `preventDefault`, never `stopPropagation`: the app's shortcuts (Alt+← is its own 뒤로, Ctrl+P its 파일 찾기),
// Monaco (Ctrl+S saves, Ctrl+F finds), xterm and the canvas (Ctrl+wheel zooms it) still get the key. The app's
// shortcut listener skips events something already handled (`defaultPrevented`), so the ones turned off here are
// marked (`switchedOff`) and it lets those through.

export type KeyLike = {
  key: string;
  code: string;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  metaKey: boolean;
};

/** Whether the WebView's own action for this key is switched off. `inTerminal`: the key goes to a terminal. */
export function blocksBrowserKey(e: KeyLike, inTerminal: boolean, dev: boolean): boolean {
  const ctrl = (e.ctrlKey || e.metaKey) && !e.altKey;
  // reload: off in the window itself (webview.rs `own_page`); Ctrl+R in a terminal is the shell's history search
  if (ctrl && e.code === "KeyR") return inTerminal;
  // back and forward
  if (e.altKey && !e.ctrlKey && !e.metaKey && (e.key === "ArrowLeft" || e.key === "ArrowRight")) return true;
  if (e.key === "BrowserBack" || e.key === "BrowserForward") return true;
  // page zoom
  if (ctrl && ["Equal", "Minus", "Digit0", "NumpadAdd", "NumpadSubtract", "Numpad0"].includes(e.code)) return true;
  // save the page, print it, its find bar, view source, open a file, a new window
  if (ctrl && ["KeyS", "KeyP", "KeyF", "KeyG", "KeyU", "KeyO", "KeyN"].includes(e.code) && !(e.shiftKey && e.code === "KeyF")) return true;
  // find next, caret browsing
  if (!e.ctrlKey && !e.metaKey && !e.altKey && (e.key === "F3" || e.key === "F7")) return true;
  // developer tools: dev builds keep them (F12, Ctrl+Shift+I)
  if (!dev && (e.key === "F12" || (ctrl && e.shiftKey && (e.code === "KeyI" || e.code === "KeyJ")))) return true;
  return false;
}

const switchedOff = new WeakSet<Event>();

/** Whether this event's default was switched off here (not handled by anyone): the app's shortcuts still act on it. */
export const keySwitchedOff = (e: Event) => switchedOff.has(e);

/** Installs the rule in this window, once, before anything renders (main.tsx). */
export function blockBrowserKeys() {
  const dev = import.meta.env.DEV;
  window.addEventListener(
    "keydown",
    (e) => {
      const inTerminal = e.target instanceof Element && !!e.target.closest(".xterm");
      if (!blocksBrowserKey(e, inTerminal, dev)) return;
      switchedOff.add(e);
      e.preventDefault();
    },
    { capture: true },
  );
  // Ctrl+wheel (and a touchpad pinch) zooms the page; the canvas and the editor still zoom themselves
  window.addEventListener("wheel", (e) => e.ctrlKey && e.preventDefault(), { capture: true, passive: false });
  // the mouse's side buttons go back and forward
  const side = (e: MouseEvent) => (e.button === 3 || e.button === 4) && e.preventDefault();
  window.addEventListener("mouseup", side, { capture: true });
  window.addEventListener("auxclick", side, { capture: true });
}

/** The same rule as a script for a page a view block shows in a sandboxed frame (its keys never reach this window). */
export const FRAME_KEY_GUARD =
  "addEventListener('keydown',function(e){var c=(e.ctrlKey||e.metaKey)&&!e.altKey,k=e.key,d=e.code;" +
  "if((e.altKey&&!e.ctrlKey&&!e.metaKey&&(k==='ArrowLeft'||k==='ArrowRight'))||k==='BrowserBack'||k==='BrowserForward'||" +
  "(c&&/^(Equal|Minus|Digit0|NumpadAdd|NumpadSubtract|Numpad0|KeyS|KeyP|KeyF|KeyG|KeyU|KeyO|KeyN)$/.test(d))||" +
  "(!e.ctrlKey&&!e.metaKey&&!e.altKey&&(k==='F3'||k==='F7'||k==='F12'))||(c&&e.shiftKey&&(d==='KeyI'||d==='KeyJ')))e.preventDefault()},true);" +
  "addEventListener('wheel',function(e){if(e.ctrlKey)e.preventDefault()},{capture:true,passive:false});" +
  "addEventListener('mouseup',function(e){if(e.button===3||e.button===4)e.preventDefault()},true);";
