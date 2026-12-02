/** What the terminal view (XTerm.tsx) does with keys, pastes and drops before xterm sees them, as Orca's pane does. */

/** Image kinds a paste or drop takes, by MIME type: the file is saved and its path typed (Claude attaches it). */
export const IMAGE_EXT: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp" };

/** A file's bytes as base64 (no data-URL head). */
export const fileB64 = (f: File) =>
  new Promise<string>((ok, fail) => {
    const r = new FileReader();
    r.onload = () => ok(String(r.result).replace(/^data:[^,]*,/, ""));
    r.onerror = () => fail(r.error);
    r.readAsDataURL(f);
  });

/** A path as typed into a terminal: quoted when it has spaces or shell characters. */
export const typedPath = (p: string) => (/[\s"'&|;<>()$`^%!,]/.test(p) ? `"${p}"` : p);

/** A dragged file's path for a terminal in `cwd`: relative under it (forward slashes), else the full path. */
export function dropPath(full: string, cwd?: string): string {
  const f = full.replace(/\\/g, "/");
  const base = cwd?.replace(/\\/g, "/").replace(/\/+$/, "");
  if (base && f.toLowerCase().startsWith(base.toLowerCase() + "/")) return f.slice(base.length + 1);
  return /^[a-z]:\//i.test(f) ? f.replace(/\//g, "\\") : f;
}

type Key = { type: string; key: string; ctrlKey: boolean; shiftKey: boolean; altKey: boolean; metaKey: boolean; isComposing?: boolean; keyCode?: number };

/**
 * What a key does before xterm sees it. Shift+Enter is a new line (ESC CR: the Alt+Enter that Claude, Codex and
 * shells read as one, Orca's encoding off a kitty-keyboard TUI); Ctrl+Enter in an agent is the CSI-u chord Claude
 * reads on ConPTY; Ctrl+F (Cmd+F) finds, as in Orca (readline's Ctrl+F is the → key); off macOS Ctrl+C with a
 * selection copies and Ctrl+V, Ctrl+Shift+V and Shift+Insert are the browser's paste (xterm would send ^V). null:
 * xterm handles it.
 */
export function keyAction(e: Key, o: { agent: boolean; selected: boolean; mac: boolean }): { send: string } | { copy: true } | { find: true } | "browser" | null {
  if (e.isComposing || e.keyCode === 229) return null; // the IME's own key (a Hangul syllable being committed)
  const mods = (c: boolean, s: boolean, a: boolean, m: boolean) => e.ctrlKey === c && e.shiftKey === s && e.altKey === a && e.metaKey === m;
  const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  if (k === "Enter" && mods(false, true, false, false)) return { send: "\x1b\r" };
  if (k === "Enter" && o.agent && mods(true, false, false, false)) return { send: "\x1b[13;5u" };
  if (k === "f" && (o.mac ? mods(false, false, false, true) : mods(true, false, false, false))) return { find: true };
  if (o.mac) return null; // Cmd+C / Cmd+V are xterm's own there; Ctrl+V stays the agent's (Claude's image paste)
  if (k === "c" && (mods(true, false, false, false) || mods(true, true, false, false)) && o.selected) return { copy: true };
  if (k === "v" && (mods(true, false, false, false) || mods(true, true, false, false))) return "browser";
  if (k === "Insert" && mods(false, true, false, false)) return "browser";
  return null;
}
