// 웹뷰 키 (src/ui/browserKeys.ts): which of the WebView's own browser keys are switched off. Run: `npm test`.
import { equal } from "node:assert/strict";
import { blocksBrowserKey } from "../src/ui/browserKeys.ts";

const k = (key: string, code: string, m: { ctrl?: boolean; shift?: boolean; alt?: boolean; meta?: boolean } = {}) => ({
  key,
  code,
  ctrlKey: !!m.ctrl,
  shiftKey: !!m.shift,
  altKey: !!m.alt,
  metaKey: !!m.meta,
});
const off = (e: ReturnType<typeof k>, inTerminal = false, dev = false) => blocksBrowserKey(e, inTerminal, dev);

// reload isn't marked here (the backend's `own_page` turns it off for the window), but Ctrl+R in a terminal is the shell's
equal(off(k("F5", "F5")), false);
equal(off(k("r", "KeyR", { ctrl: true })), false);
equal(off(k("R", "KeyR", { ctrl: true, shift: true })), false);
equal(off(k("r", "KeyR", { ctrl: true }), true), true);
equal(off(k("F5", "F5"), true), false);

// back and forward
equal(off(k("ArrowLeft", "ArrowLeft", { alt: true })), true);
equal(off(k("ArrowRight", "ArrowRight", { alt: true })), true);
equal(off(k("BrowserBack", "BrowserBack")), true);
// a plain arrow, or a word jump in a field, is not
equal(off(k("ArrowLeft", "ArrowLeft")), false);
equal(off(k("ArrowLeft", "ArrowLeft", { ctrl: true })), false);

// page zoom
equal(off(k("=", "Equal", { ctrl: true })), true);
equal(off(k("+", "Equal", { ctrl: true, shift: true })), true);
equal(off(k("-", "Minus", { ctrl: true })), true);
equal(off(k("0", "Digit0", { ctrl: true })), true);
equal(off(k("+", "NumpadAdd", { meta: true })), true);
// Ctrl+1…9 are the app's tabs
equal(off(k("1", "Digit1", { ctrl: true })), false);

// save, print, find, view source, open, new window
for (const code of ["KeyS", "KeyP", "KeyF", "KeyG", "KeyU", "KeyO", "KeyN"]) equal(off(k(code.slice(3).toLowerCase(), code, { ctrl: true })), true, code);
// Ctrl+Shift+F is the app's 파일에서 검색
equal(off(k("F", "KeyF", { ctrl: true, shift: true })), false);
equal(off(k("F3", "F3")), true);
equal(off(k("F7", "F7")), true);
// AltGr (Ctrl+Alt) types characters: never a browser key
equal(off(k("@", "KeyQ", { ctrl: true, alt: true })), false);

// editing keys stay
for (const code of ["KeyC", "KeyV", "KeyX", "KeyZ", "KeyY", "KeyA"]) equal(off(k(code.slice(3).toLowerCase(), code, { ctrl: true })), false, code);

// developer tools: off unless dev
equal(off(k("F12", "F12")), true);
equal(off(k("F12", "F12"), false, true), false);
equal(off(k("I", "KeyI", { ctrl: true, shift: true })), true);
equal(off(k("I", "KeyI", { ctrl: true, shift: true }), false, true), false);

console.log("browser-keys-check: ok");
