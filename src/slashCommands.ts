// The commands themselves come per agent from the backend's catalog (`ipc.slashCommands`, `ipc.agentModels`).
export type SlashCmd = { name: string; description: string; source: string; note?: string };

/**
 * What a row of the chat box's menu is. Read this, never `source`: `source` is only the text a row shows on its right,
 * and the backend's labels and ours can be the same word ("에이전트" is what commands.rs calls a command only the
 * runtime reports, and what the `@` menu calls another agent of the worktree).
 */
export type MenuKind = "command" | "model" | "book" | "worker" | "mate";
export type MenuRow = SlashCmd & { kind: MenuKind };

/** `list` as rows of one kind. */
export const rowsOf = (kind: MenuKind, list: SlashCmd[]): MenuRow[] => list.map((c) => ({ ...c, kind }));

/** A row of the `@` menu: picking it writes `@name `, whatever was typed. */
export const isMention = (r: MenuRow) => r.kind === "worker" || r.kind === "mate";

/** What a row shows on its left. */
export const rowLabel = (r: MenuRow) => (isMention(r) ? `@${r.name}` : r.kind === "model" ? r.name : `/${r.name}`);

/**
 * Whether Enter on the highlighted row completes it (a model: sends it) rather than sending what is typed: always for
 * a name or a model, and for a command until it is typed in full (then Enter sends it).
 */
export const enterCompletes = (r: MenuRow, text: string) => isMention(r) || r.kind === "model" || text !== `/${r.name}`;

/** Prefix matches first, then substring matches in name or description. */
export function matchCommands(all: SlashCmd[], query: string): SlashCmd[] {
  const q = query.toLowerCase();
  const pre = all.filter((c) => c.name.toLowerCase().startsWith(q));
  const sub = all.filter((c) => !pre.includes(c) && (c.name.toLowerCase().includes(q) || c.description.toLowerCase().includes(q)));
  return [...pre, ...sub];
}
