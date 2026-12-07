import { create } from "zustand";

/**
 * How a worktree's cards in the 유틸 panel are laid out (docs/features/ui/util-panel.md "순서와 그룹"): groups, one
 * level, each open or shut, and every card in one of them, in the order dragged. The 기본 group (`DEFAULT_GROUP`)
 * is always there and holds every card not put elsewhere. A card is known by its key ("run:<name>", "term:<id>",
 * "agent:<path>#<pid>"). Kept per worktree in this computer's storage, shared by the windows; a card not placed yet
 * goes at the end of 기본, a card gone is skipped (its place kept until it moves).
 */
export type CardFolder = { id: string; name: string; open: boolean; keys: string[] };
/** as stored: groups, and (from before every card had a group) loose cards, which belong to 기본 */
export type CardItem = string | CardFolder;
/** what the panel draws: a group with its cards present now */
export type Entry = { folder: CardFolder; cards: string[] };

export const DEFAULT_GROUP = "default";
export const isDefaultGroup = (g: { id: string }) => g.id === DEFAULT_GROUP;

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

/** `items` as groups only: 기본 made where the first loose card was (at the top if none), loose cards moved into it */
export function grouped(items: CardItem[]): CardFolder[] {
  const loose = items.filter((i): i is string => typeof i === "string");
  const groups = items.filter((i): i is CardFolder => typeof i !== "string");
  const def = groups.find(isDefaultGroup);
  if (def) return loose.length ? groups.map((g) => (g === def ? { ...g, keys: [...g.keys, ...loose.filter((k) => !g.keys.includes(k))] } : g)) : groups;
  const first = items.findIndex((i) => typeof i === "string");
  const before = first < 0 ? 0 : items.slice(0, first).filter((i) => typeof i !== "string").length;
  return [...groups.slice(0, before), { id: DEFAULT_GROUP, name: "기본", open: true, keys: loose }, ...groups.slice(before)];
}

/** The groups of `items` with the cards present now (`present`, in their own order): placed ones where they were, the rest at the end of 기본. */
export function layout(items: CardItem[], present: string[]): Entry[] {
  const here = new Set(present);
  const placed = new Set<string>();
  const out = grouped(items).map((g) => {
    const cards = g.keys.filter((k) => here.has(k) && !placed.has(k));
    cards.forEach((k) => placed.add(k));
    return { folder: g, cards };
  });
  const def = out.find((e) => isDefaultGroup(e.folder))!;
  for (const k of present) if (!placed.has(k)) def.cards.push(k);
  return out;
}

/**
 * `key` moved: a card before card `before` in group `into` (`before` null: at its end; `into` null: 기본); a group
 * ("folder:<id>") before group `before` (null: last). `present`: the cards shown now, in their order, so that the
 * place is the one seen even for cards never placed before.
 */
export function moved(items: CardItem[], present: string[], key: string, before: string | null, into: string | null): CardItem[] {
  // every card seen gets its place first (one never placed sits where it was drawn)
  let all: CardFolder[] = layout(items, present).map((e) => ({ ...e.folder, keys: [...e.cards, ...e.folder.keys.filter((k) => !e.cards.includes(k))] }));
  if (key.startsWith("folder:")) {
    const g = all.find((i) => i.id === key.slice(7));
    if (!g) return all;
    all = all.filter((i) => i !== g);
    const at = before === null ? -1 : all.findIndex((i) => `folder:${i.id}` === before);
    all.splice(at < 0 ? all.length : at, 0, g);
    return all;
  }
  const to = into ?? DEFAULT_GROUP;
  return all.map((g) => {
    const keys = g.keys.filter((k) => k !== key);
    if (g.id !== to) return { ...g, keys };
    const at = before ? keys.indexOf(before) : -1;
    keys.splice(at < 0 ? keys.length : at, 0, key);
    return { ...g, keys };
  });
}

type Layouts = {
  byFolder: Record<string, CardItem[]>;
  /** the folder whose name is being written (a new one, or 이름 바꾸기) */
  renaming: string | null;
  items: (folder: string) => CardItem[];
  /** the order a drag made (TermCards), kept */
  place: (folder: string, items: CardItem[]) => void;
  addFolder: (folder: string) => void;
  renameFolder: (folder: string, id: string, name: string) => void;
  toggle: (folder: string, id: string) => void;
  /** the folder goes; its cards stay where it was */
  unfold: (folder: string, id: string) => void;
  /** card `key` to the end of the group named `name` (made at the end if there's none; "기본": the default group): an agent's `--group` (control.rs `run start`, `run add`) */
  putIn: (folder: string, key: string, name: string) => void;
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
  const change = (folder: string, id: string, f: (c: CardFolder) => CardFolder) => put(folder, grouped(get().items(folder)).map((g) => (g.id === id ? f(g) : g)));
  // another window's change
  window.addEventListener("storage", (e) => e.key === KEY && set({ byFolder: read() }));
  return {
    byFolder: read(),
    renaming: null,
    items: (folder) => get().byFolder[fk(folder)] ?? NONE,
    place: (folder, items) => put(folder, items),
    addFolder: (folder) => {
      const items = grouped(get().items(folder));
      const names = new Set(items.map((g) => g.name));
      let name = "새 그룹";
      for (let n = 2; names.has(name); n++) name = `새 그룹 ${n}`;
      const id = Math.random().toString(36).slice(2, 10);
      put(folder, [...items, { id, name, open: true, keys: [] }]);
      set({ renaming: id });
    },
    renameFolder: (folder, id, name) => change(folder, id, (c) => ({ ...c, name: name.trim() || c.name })),
    toggle: (folder, id) => change(folder, id, (c) => ({ ...c, open: !c.open })),
    unfold: (folder, id) => {
      if (id === DEFAULT_GROUP) return;
      const all = grouped(get().items(folder));
      const g = all.find((i) => i.id === id);
      if (g) put(folder, all.filter((i) => i !== g).map((i) => (isDefaultGroup(i) ? { ...i, keys: [...i.keys, ...g.keys] } : i)));
    },
    putIn: (folder, key, name) => {
      const n = name.trim();
      if (!n) return;
      let all = grouped(get().items(folder)).map((g) => ({ ...g, keys: g.keys.filter((k) => k !== key) }));
      let to = all.find((g) => g.name === n) ?? (n === "기본" ? all.find(isDefaultGroup) : undefined);
      if (!to) {
        to = { id: Math.random().toString(36).slice(2, 10), name: n, open: true, keys: [] };
        all = [...all, to];
      }
      const id = to.id;
      put(folder, all.map((g) => (g.id === id ? { ...g, keys: [...g.keys, key] } : g)));
    },
    setRenaming: (renaming) => set({ renaming }),
  };
});
