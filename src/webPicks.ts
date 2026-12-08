import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { create } from "zustand";
import { useStore } from "./store";
import { fk, folderOfKey, tabsOf, useWeb, vk } from "./web";

/**
 * 요소 고르기 (docs/features/ui/web-panel.md): an element picked in a worktree's 웹 page (webview.rs `web_pick`) waits as
 * a chip in the chat box of that worktree's agent on screen; sent, it goes ahead of the message as text — the page,
 * the selector, the visible text, a piece of its HTML, its size and place.
 */
export type Picked = {
  id: number;
  url: string;
  title: string;
  selector: string;
  tag: string;
  text: string;
  html: string;
  rect: { x: number; y: number; w: number; h: number } | null;
};

export const usePicks = create<{ by: Record<string, Picked[]> }>(() => ({ by: {} }));
const NONE: Picked[] = [];
export const picksOf = (s: { by: Record<string, Picked[]> }, path: string) => s.by[path] ?? NONE;
export const dropPick = (path: string, id: number) =>
  usePicks.setState((s) => ({ by: { ...s.by, [path]: (s.by[path] ?? []).filter((p) => p.id !== id) } }));
export const clearPicks = (path: string) => usePicks.setState((s) => ({ by: { ...s.by, [path]: [] } }));

/** what a picked element becomes in the message */
export const pickLine = (p: Picked) =>
  [
    `[웹 요소] ${p.url}`,
    `선택자: ${p.selector}`,
    `요소: ${p.tag}${p.rect ? ` · ${p.rect.w}×${p.rect.h} (x ${p.rect.x}, y ${p.rect.y})` : ""}`,
    ...(p.text ? [`글자: ${p.text}`] : []),
    "```html",
    p.html,
    "```",
  ].join("\n");

/** picking on or off in `folder`'s tab shown */
export const pick = (folder: string, on: boolean) => {
  const id = tabsOf(useWeb.getState(), folder).on;
  if (id) void invoke("web_pick", { key: vk(folder, id), on }).catch((e) => useWeb.setState({ error: String(e) }));
};

void listen<{ key: string; on: boolean }>("web://pick", (e) =>
  useWeb.setState((s) => ({ picking: { ...s.picking, [e.payload.key]: e.payload.on } })),
);

/** the agent something from `folder` goes to: the worktree's agent on screen; else its own (the one whose folder it
    is); else any agent working there */
export function agentIn(folder: string): string | null {
  const s = useStore.getState();
  const f = fk(folder);
  const mine = s.worktrees.filter((w) => fk(w.folder) === f);
  return (mine.find((w) => w.path === s.selectedPath) ?? mine.find((w) => fk(w.path) === f) ?? mine[0])?.path ?? null;
}

let seq = 0;
void listen<Omit<Picked, "id"> & { key: string }>("web://picked", (e) => {
  const { key, ...p } = e.payload;
  const to = agentIn(folderOfKey(key));
  if (!to) return useWeb.setState({ error: "보낼 에이전트가 없어요" });
  usePicks.setState((st) => ({ by: { ...st.by, [to]: [...(st.by[to] ?? []), { id: ++seq, ...p }] } }));
});
