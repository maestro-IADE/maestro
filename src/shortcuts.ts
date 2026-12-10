// The app's keyboard shortcuts: one table, one guard (docs/features/ui/shortcuts.md). Pure: no React, no store, so
// scripts/chrome-check.ts can test it. Keys are written with Ctrl; on macOS tooltips show ⌘ (`keysFor`). The window listener that acts on a match is `useShortcuts` (ui/useShortcuts.ts).
//
// Keys are matched by `code` where a letter or digit is involved, so they work while the Korean IME is on (its `key`
// for J is "ㅓ"). Ctrl+B is left alone on purpose: the terminal's readline uses it.

/** The parts of a KeyboardEvent a shortcut looks at. */
export type KeyLike = { key: string; code: string; ctrlKey: boolean; altKey: boolean; shiftKey: boolean; metaKey: boolean };

export type ShortcutId = "settings" | "back" | "forward" | "nextAttention" | "prevAgent" | "nextAgent" | "tabN" | "rename" | "quickSwitch" | "findFile" | "findInFiles";

export type Shortcut = {
  id: ShortcutId;
  /** what it does, as a tooltip names it */
  label: string;
  /** the keys, as a tooltip shows them */
  keys: string;
  match: (e: KeyLike) => boolean;
  /**
   * Where it still works: "anywhere" also inside text fields and Monaco (only a terminal keeps the key);
   * "outside-fields" not in a text field, a terminal or the editor; "outside-code" also in a text field (the chat
   * composer) but not in a terminal or the editor, whose own keys it would take (Monaco's Ctrl+K chords); "sidebar"
   * only with the sidebar list focused.
   */
  scope: "anywhere" | "outside-fields" | "outside-code" | "sidebar";
};

// Ctrl on Windows and Linux, ⌘ on macOS: either one, alone (no Alt)
const ctrl = (e: KeyLike) => (e.ctrlKey || e.metaKey) && !e.altKey;
const plain = (e: KeyLike) => !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey;

export const SHORTCUTS: readonly Shortcut[] = [
  { id: "settings", label: "설정", keys: "Ctrl+,", scope: "anywhere", match: (e) => ctrl(e) && !e.shiftKey && (e.code === "Comma" || e.key === ",") },
  { id: "back", label: "뒤로", keys: "Alt+←", scope: "outside-fields", match: (e) => e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && e.key === "ArrowLeft" },
  { id: "forward", label: "앞으로", keys: "Alt+→", scope: "outside-fields", match: (e) => e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && e.key === "ArrowRight" },
  { id: "nextAttention", label: "다음 확인할 일", keys: "Ctrl+J", scope: "outside-fields", match: (e) => ctrl(e) && !e.shiftKey && e.code === "KeyJ" },
  { id: "prevAgent", label: "이전 에이전트", keys: "Ctrl+Shift+↑", scope: "outside-fields", match: (e) => ctrl(e) && e.shiftKey && e.key === "ArrowUp" },
  { id: "nextAgent", label: "다음 에이전트", keys: "Ctrl+Shift+↓", scope: "outside-fields", match: (e) => ctrl(e) && e.shiftKey && e.key === "ArrowDown" },
  { id: "tabN", label: "N번째 탭", keys: "Ctrl+1…9", scope: "outside-fields", match: (e) => ctrl(e) && !e.shiftKey && /^Digit[1-9]$/.test(e.code) },
  { id: "rename", label: "에이전트 설정", keys: "F2", scope: "sidebar", match: (e) => plain(e) && e.key === "F2" },
  { id: "quickSwitch", label: "빠른 이동", keys: "Ctrl+K", scope: "outside-code", match: (e) => ctrl(e) && !e.shiftKey && e.code === "KeyK" },
  // (in the editor Monaco keeps its keys: CodeView adds these two itself)
  { id: "findFile", label: "파일 찾기", keys: "Ctrl+P", scope: "outside-code", match: (e) => ctrl(e) && !e.shiftKey && e.code === "KeyP" },
  { id: "findInFiles", label: "파일에서 검색", keys: "Ctrl+Shift+F", scope: "outside-code", match: (e) => ctrl(e) && e.shiftKey && e.code === "KeyF" },
];

/** Whether a `navigator.platform` string is macOS ("MacIntel" …). */
export const isMacPlatform = (platform: string) => /^mac/i.test(platform.trim());

/** This window's OS is macOS (in Node, which has `navigator.platform` too, the OS the tests run on). */
export const IS_MAC = typeof navigator !== "undefined" && isMacPlatform(navigator.platform ?? "");

const MAC_KEYS: [RegExp, string][] = [
  [/\bCtrl\+/g, "⌘"],
  [/\bAlt\+/g, "⌥"],
  [/\bShift\+/g, "⇧"],
];

/**
 * Keys as written in the app ("Ctrl+Shift+F", "Ctrl+더블클릭") shown for `mac`: macOS's symbols run together
 * ("⌘⇧F", "⌘더블클릭"); elsewhere unchanged. Only a "Ctrl+" followed by more keys changes, so plain words stay.
 */
export function keysFor(keys: string, mac: boolean): string {
  if (!mac) return keys;
  return MAC_KEYS.reduce((s, [re, sym]) => s.replace(re, sym), keys);
}

/** `keysFor` for this window: tooltips with keys in them go through it. */
export const keys = (text: string) => keysFor(text, IS_MAC);

const byId = new Map(SHORTCUTS.map((s) => [s.id, s]));

/** "이름 (키)": the tooltip and aria-label of a button that has a shortcut. */
export const tip = (id: ShortcutId) => {
  const s = byId.get(id)!;
  return `${s.label} (${keys(s.keys)})`;
};

/** A shortcut's keys as a tooltip shows them ("Ctrl+J"), for tooltips worded around them. */
export const keysOf = (id: ShortcutId) => keys(byId.get(id)!.keys);

/** Ctrl+1…9: which tab (1 to 9, counted from the project's own tab), or 0 for any other keys. */
export const tabNumber = (e: KeyLike) => {
  const m = /^Digit([1-9])$/.exec(e.code);
  return m ? Number(m[1]) : 0;
};

/** The shortcut these keys press, if any. */
export const matchShortcut = (e: KeyLike): Shortcut | undefined => SHORTCUTS.find((s) => s.match(e));

/** The part of a DOM element the guard asks about (an Element in the app, a plain object in tests). */
export type TargetLike = { closest: (sel: string) => unknown } | null;

const TERMINAL = ".xterm";
const EDITOR = ".monaco-editor";
const FIELD = "input, textarea, select, [contenteditable]:not([contenteditable='false'])";
const SIDEBAR_LIST = ".sb-body";

/**
 * Whether `s` may act on a key pressed with focus in `target`. A terminal always keeps its keys (it is a shell);
 * the editor and text fields keep theirs unless the shortcut works anywhere (a text field also lets "outside-code"
 * through). While a dialog is open only the shortcuts that work anywhere act, so nothing moves behind it.
 */
export function guardAllows(s: Shortcut, target: TargetLike, dialogOpen: boolean): boolean {
  const inside = (sel: string) => !!target?.closest(sel);
  if (inside(TERMINAL)) return false;
  if (s.scope === "anywhere") return true;
  if (dialogOpen) return false;
  // the editor's own text box is a textarea too: asked about first
  if (inside(EDITOR)) return false;
  if (s.scope === "outside-code") return true;
  if (inside(FIELD)) return false;
  if (s.scope === "sidebar") return inside(SIDEBAR_LIST);
  return true;
}
