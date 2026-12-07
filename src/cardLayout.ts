import { create } from "zustand";

/**
 * How a worktree's cards in the 유틸 panel are laid out (docs/features/ui/util-panel.md "순서와 폴더"): their order,
 * dragged, and folders one level deep that hold some of them, each open or shut. A card is known by its key
 * ("run:<name>", "term:<id>", "agent:<path>#<pid>"). Kept per worktree in this computer's storage, shared by the
 * windows; a card not placed yet goes at the end, a card gone is skipped (its place is forgotten when it moves).
 */
export type CardFolder = { id: string; name: string; open: boolean; keys: string[] };
export type CardItem = string | CardFolder;
/** what the panel draws: a card, or a folder with its cards present now */
export type Entry = { card: string } | { folder: CardFolder; cards: string[] };

const KEY = "maestro.cardLayout";
const fk = (folder: string) => folder.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
const read = (): Record<string, CardItem[]> => {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    return v && typeof v === "object" && !Array.isArray(v) ? v : {};
  } catch {
    return {};
  }
};

/** The entries of `items` for the cards present now (`present`, in their own order): placed ones where they were, the rest after. */
export function layout(items: CardItem[], present: string[]): Entry[] {
  const here = new Set(present);
  const placed = new Set<string>();
  const out: Entry[] = [];
  for (const it of items) {
    if (typeof it === "string") {
      if (here.has(it) && !placed.has(it)) {
        placed.add(it);
        out.push({ card: it });
      }
    } else {
      const cards = it.keys.filter((k) => here.has(k) && !placed.has(k));
      cards.forEach((k) => placed.add(k));
      out.push({ folder: it, cards });
    }
  }
  for (const k of present) if (!placed.has(k)) out.push({ card: k });
  return out;
}

/** `items` with card or folder `key` taken out (a folder's key: "folder:<id>"). */
function without(items: CardItem[], key: string): { items: CardItem[]; folder?: CardFolder } {
  if (key.startsWith("folder:")) {
    const id = key.slice(7);
    const folder = items.find((i): i is CardFolder => typeof i !== "string" && i.id === id);
    return { items: items.filter((i) => i !== folder), folder };
  }
  return { items: items.map((i) => (typeof i === "string" ? i : { ...i, keys: i.keys.filter((k) => k !== key) })).filter((i) => i !== key) };
}

/**
 * `key` moved: before card `before` (null: at the end), at the top or into folder `into`. `present`: the cards shown
 * now, in their order, so that the place is the one seen even for cards never placed before. A folder only moves at
 * the top.
 */
export function moved(items: CardItem[], present: string[], key: string, before: string | null, into: string | null): CardItem[] {
  // every card seen gets its place first (one never placed sits where it was drawn)
  const shown = layout(items, present);
  let all: CardItem[] = shown.map((e) => ("card" in e ? e.card : { ...e.folder, keys: [...e.cards, ...e.folder.keys.filter((k) => !e.cards.includes(k))] }));
  const out = without(all, key);
  all = out.items;
  const isFolder = key.startsWith("folder:");
  if (into && !isFolder) {
    return all.map((i) => {
      if (typeof i === "string" || i.id !== into) return i;
      const at = before ? i.keys.indexOf(before) : -1;
      const keys = [...i.keys];
      keys.splice(at < 0 ? keys.length : at, 0, key);
      return { ...i, keys };
    });
  }
  const item: CardItem = isFolder ? out.folder! : key;
  if (isFolder && !out.folder) return items;
  const at = before === null ? -1 : all.findIndex((i) => (typeof i === "string" ? i === before : `folder:${i.id}` === before));
  all.splice(at < 0 ? all.length : at, 0, item);
  return all;
}

type Layouts = {
  byFolder: Record<string, CardItem[]>;
  /** the folder whose name is being written (a new one, or 이름 바꾸기) */
  renaming: string | null;
  items: (folder: string) => CardItem[];
  move: (folder: string, present: string[], key: string, before: string | null, into: string | null) => void;
  addFolder: (folder: string) => void;
  renameFolder: (folder: string, id: string, name: string) => void;
  toggle: (folder: string, id: string) => void;
  /** the folder goes; its cards stay where it was */
  unfold: (folder: string, id: string) => void;
  setRenaming: (id: string | null) => void;
};

/** one empty list for every folder with nothing saved: a new [] each call would make `useCardLayout((s) => s.items(f))`
    a new value on every render, and React would draw forever (a blank, frozen window) */
const NONE: CardItem[] = [];

export const useCardLayout = create<Layouts>((set, get) => {
  const put = (folder: string, items: CardItem[]) => {
    const byFolder = { ...get().byFolder, [fk(folder)]: items };
    try {
      localStorage.setItem(KEY, JSON.stringify(byFolder));
    } catch {}
    set({ byFolder });
  };
  const change = (folder: string, id: string, f: (c: CardFolder) => CardItem[]) =>
    put(folder, get().items(folder).flatMap((i) => (typeof i !== "string" && i.id === id ? f(i) : [i])));
  // another window's change
  window.addEventListener("storage", (e) => e.key === KEY && set({ byFolder: read() }));
  return {
    byFolder: read(),
    renaming: null,
    items: (folder) => get().byFolder[fk(folder)] ?? NONE,
    move: (folder, present, key, before, into) => put(folder, moved(get().items(folder), present, key, before, into)),
    addFolder: (folder) => {
      const items = get().items(folder);
      const names = new Set(items.flatMap((i) => (typeof i === "string" ? [] : [i.name])));
      let name = "새 폴더";
      for (let n = 2; names.has(name); n++) name = `새 폴더 ${n}`;
      const id = Math.random().toString(36).slice(2, 10);
      put(folder, [...items, { id, name, open: true, keys: [] }]);
      set({ renaming: id });
    },
    renameFolder: (folder, id, name) => change(folder, id, (c) => [{ ...c, name: name.trim() || c.name }]),
    toggle: (folder, id) => change(folder, id, (c) => [{ ...c, open: !c.open }]),
    unfold: (folder, id) => change(folder, id, (c) => c.keys),
    setRenaming: (renaming) => set({ renaming }),
  };
});
