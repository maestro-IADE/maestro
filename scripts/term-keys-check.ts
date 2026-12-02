// 터미널 입력 (src/nodes/termKeys.ts): what Shift+Enter, Ctrl+Enter, Ctrl+C/V/F do before xterm, how a dragged
// file's path and a saved image's path are typed. Run: `npm test`.
import { deepStrictEqual, equal } from "node:assert/strict";
import { dropPath, keyAction, typedPath } from "../src/nodes/termKeys.ts";

const key = (key: string, m: { ctrl?: boolean; shift?: boolean; alt?: boolean; meta?: boolean; composing?: boolean } = {}) => ({
  type: "keydown",
  key,
  ctrlKey: !!m.ctrl,
  shiftKey: !!m.shift,
  altKey: !!m.alt,
  metaKey: !!m.meta,
  isComposing: !!m.composing,
});
const win = { agent: true, selected: false, mac: false };

// Shift+Enter: a new line (ESC CR) in any terminal; Enter alone stays xterm's
deepStrictEqual(keyAction(key("Enter", { shift: true }), win), { send: "\x1b\r" });
deepStrictEqual(keyAction(key("Enter", { shift: true }), { ...win, agent: false }), { send: "\x1b\r" });
equal(keyAction(key("Enter"), win), null);
// while the IME commits a Hangul syllable the key is the IME's
equal(keyAction(key("Enter", { shift: true, composing: true }), win), null);
// Ctrl+Enter: the CSI-u chord only to an agent
deepStrictEqual(keyAction(key("Enter", { ctrl: true }), win), { send: "\x1b[13;5u" });
equal(keyAction(key("Enter", { ctrl: true }), { ...win, agent: false }), null);
// Ctrl+C copies only with a selection, else it is ^C (the agent's interrupt)
deepStrictEqual(keyAction(key("c", { ctrl: true }), { ...win, selected: true }), { copy: true });
equal(keyAction(key("c", { ctrl: true }), win), null);
// Ctrl+V and Ctrl+Shift+V: the browser's paste, not ^V
equal(keyAction(key("v", { ctrl: true }), win), "browser");
equal(keyAction(key("V", { ctrl: true, shift: true }), win), "browser");
equal(keyAction(key("Insert", { shift: true }), win), "browser");
// Ctrl+F finds (Cmd+F on macOS); on macOS Ctrl+V and Ctrl+C stay the terminal's
deepStrictEqual(keyAction(key("f", { ctrl: true }), win), { find: true });
deepStrictEqual(keyAction(key("f", { meta: true }), { ...win, mac: true }), { find: true });
equal(keyAction(key("v", { ctrl: true }), { ...win, mac: true }), null);
equal(keyAction(key("c", { ctrl: true }), { ...win, mac: true, selected: true }), null);
equal(keyAction(key("a"), win), null);

// a dragged file: relative under the terminal's folder, else the full path (Windows separators on a drive path)
equal(dropPath("C:/w/app/src/a.ts", "C:\\w\\app"), "src/a.ts");
equal(dropPath("c:/W/App/src/a.ts", "C:\\w\\app\\"), "src/a.ts");
equal(dropPath("C:/w/other/a.ts", "C:\\w\\app"), "C:\\w\\other\\a.ts");
equal(dropPath("C:/w/appx/a.ts", "C:\\w\\app"), "C:\\w\\appx\\a.ts");
equal(dropPath("/home/u/a.ts"), "/home/u/a.ts");
// quoted when the shell would split or read it
equal(typedPath("src/a.ts"), "src/a.ts");
equal(typedPath("C:\\Users\\a b\\x.png"), '"C:\\Users\\a b\\x.png"');
equal(typedPath("a&b.txt"), '"a&b.txt"');
console.log("term-keys-check ok");
