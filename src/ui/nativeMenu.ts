import { openMenu, pointOf } from "./Menu";
import { FRAME_KEY_GUARD } from "./browserKeys";

// Right clicks (docs/features/ui/menus-and-dialogs.md "우클릭"): only the app's own menus open. The WebView's page
// menu (뒤로, 새로고침, 다른 이름으로 저장, 인쇄, 검사) never shows, in any window, nor in a page a view block shows
// (`withPageMenuBlocked`). Kept: the system edit menu in text
// fields and in terminals (xterm's copy and paste live there), and Monaco's own menu in the editor. Selected text
// elsewhere (a chat reply) gets an app menu with 복사.

/**
 * `html` (a page a view block shows in a sandboxed frame) with the same rule inside it, and the browser keys' rule
 * (browserKeys.ts): the frame's own document never reaches this window's listeners. Put after a doctype, so the page keeps its standards mode.
 */
export function withPageMenuBlocked(html: string): string {
  const guard =
    "<script>addEventListener('contextmenu',function(e){var t=e.target;if(!(t&&t.closest&&t.closest('input,textarea,[contenteditable]')))e.preventDefault()},true);" + FRAME_KEY_GUARD + "</script>";
  const m = /^\s*<!doctype[^>]*>/i.exec(html);
  return m ? m[0] + guard + html.slice(m[0].length) : guard + html;
}

/** Input types that hold text the system edit menu (잘라내기, 복사, 붙여넣기) is for. */
const TEXT_INPUT = new Set(["text", "search", "url", "email", "password", "tel", "number", ""]);

/** Whether a right click at `target` keeps the system menu: a text field, an editable area, a terminal. */
export function keepsNativeMenu(target: EventTarget | null): boolean {
  const el = target instanceof Element ? target : null;
  if (!el) return false;
  if (el.closest(".xterm")) return true;
  const field = el.closest("input, textarea, [contenteditable]");
  if (!field) return false;
  if (field instanceof HTMLInputElement) return TEXT_INPUT.has(field.type);
  return field instanceof HTMLTextAreaElement || (field as HTMLElement).isContentEditable;
}

/** The selected text the click is on, if any (not in a field: those keep the system menu). */
function selectionAt(target: EventTarget | null): string {
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || !(target instanceof Node)) return "";
  const text = sel.toString();
  return text.trim() && sel.containsNode(target, true) ? text : "";
}

/**
 * Installs the rule in this window, once, before anything renders. Capture phase and `preventDefault` only: the
 * app's handlers, Monaco, xterm and React Flow still get the event (none of them checks `defaultPrevented`).
 */
export function blockPageMenu() {
  window.addEventListener(
    "contextmenu",
    (e) => {
      if (keepsNativeMenu(e.target)) return;
      // dev builds: Shift+Alt+right click still reaches 검사 (F12 works too)
      if (import.meta.env.DEV && e.shiftKey && e.altKey) return;
      e.preventDefault();
      const text = selectionAt(e.target);
      // an app menu opened by the element itself (later in the same event) takes this one's place
      if (text) openMenu(pointOf(e), [{ label: "복사", onSelect: () => void navigator.clipboard.writeText(text).catch(() => {}) }]);
    },
    { capture: true },
  );
}
