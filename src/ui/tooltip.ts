// Tooltips (docs/features/ui/tooltips.md): every `title` in the app shows in the app's own box instead of the OS's.
// Nothing changes where titles are written: on the first hover an element's `title` moves to `data-tip` (so the OS box
// never shows), and after a short wait a small box under it (above it near the bottom edge) shows that text. A title
// of several lines shows its first line as the heading and the rest quieter. Moving straight on to the next titled
// element shows its box at once. A press, a key, a scroll or the pointer leaving hides it.

const DELAY = 500;
/** after a box was shown, the next one comes at once within this long */
const WARM = 400;
const GAP = 6;
const EDGE = 8;

let box: HTMLDivElement | null = null;
let current: Element | null = null;
let timer: number | undefined;
let lastHidden = 0;
let installed = false;

/** Moves `el`'s title aside (the OS box never shows) and gives back the text to show. */
function takeTitle(el: Element): string {
  const t = el.getAttribute("title");
  if (t !== null) {
    el.removeAttribute("title");
    if (t) {
      el.setAttribute("data-tip", t);
      // an element named only by its title keeps that name for screen readers
      if (!el.hasAttribute("aria-label") && !el.textContent?.trim()) el.setAttribute("aria-label", t.split("\n")[0]);
    } else el.removeAttribute("data-tip");
  }
  return el.getAttribute("data-tip") ?? "";
}

function ensureBox(): HTMLDivElement {
  if (box && box.isConnected) return box;
  box = document.createElement("div");
  box.className = "app-tip";
  box.setAttribute("role", "tooltip");
  document.body.appendChild(box);
  return box;
}

function fill(b: HTMLDivElement, text: string) {
  b.replaceChildren();
  const [head, ...rest] = text.split("\n");
  const h = document.createElement("div");
  h.className = "app-tip-head";
  h.textContent = head;
  b.appendChild(h);
  const more = rest.join("\n").trim();
  if (more) {
    const m = document.createElement("div");
    m.className = "app-tip-more";
    m.textContent = more;
    b.appendChild(m);
  }
}

function place(b: HTMLDivElement, el: Element) {
  const r = el.getBoundingClientRect();
  const w = b.offsetWidth;
  const h = b.offsetHeight;
  let top = r.bottom + GAP;
  if (top + h > window.innerHeight - EDGE) top = r.top - GAP - h;
  let left = r.left + r.width / 2 - w / 2;
  left = Math.max(EDGE, Math.min(left, window.innerWidth - EDGE - w));
  b.style.top = `${Math.max(EDGE, top)}px`;
  b.style.left = `${left}px`;
}

function show(el: Element) {
  // a title written again since (React re-rendered with a new one) wins
  const text = takeTitle(el);
  if (!text || !el.isConnected) return;
  const b = ensureBox();
  fill(b, text);
  b.removeAttribute("data-show");
  b.style.top = "-9999px";
  b.style.left = "-9999px";
  place(b, el);
  // next frame: the fade starts from the placed box
  requestAnimationFrame(() => current === el && b.setAttribute("data-show", ""));
}

function hide() {
  window.clearTimeout(timer);
  if (box?.hasAttribute("data-show")) lastHidden = performance.now();
  box?.removeAttribute("data-show");
  current = null;
}

function over(e: PointerEvent) {
  if (e.pointerType === "touch") return;
  const el = (e.target as Element | null)?.closest?.("[title], [data-tip]");
  if (!el || el === current) return;
  // the OS box must never get its chance, even before ours shows
  const text = takeTitle(el);
  hide();
  if (!text) return;
  current = el;
  const warm = performance.now() - lastHidden < WARM;
  timer = window.setTimeout(() => current === el && show(el), warm ? 0 : DELAY);
}

function out(e: PointerEvent) {
  if (!current) return;
  const to = e.relatedTarget as Node | null;
  if (to && current.contains(to)) return;
  hide();
}

/** Once per window, before anything renders (main.tsx). */
export function installTooltips() {
  if (installed) return;
  installed = true;
  document.addEventListener("pointerover", over, true);
  document.addEventListener("pointerout", out, true);
  document.addEventListener("pointerdown", hide, true);
  document.addEventListener("keydown", hide, true);
  document.addEventListener("wheel", hide, { capture: true, passive: true });
  window.addEventListener("blur", hide);
}
