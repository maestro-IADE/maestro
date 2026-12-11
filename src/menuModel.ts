// Which items a worktree's menu and an agent's menu hold, and in which order (docs/features/ui/menus-and-dialogs.md
// "워크트리 메뉴와 에이전트 메뉴"). What belongs to the folder (opening it, its terminal, merge, branch, discard) is the
// worktree's; what belongs to one conversation (settings, view, sleep, read) is the agent's. A folder with one agent
// gets both in one list, today's menu. No React, no store, no Tauri: scripts/menu-check.ts tests it, and
// agentMenu.tsx maps each id to its label and action.

export type MenuScope = "worktree" | "agent";
export type MenuId =
  | "open" | "openPinned" | "split" | "window" | "terminal" | "openIn" | "attach"
  | "settings" | "addAgent" | "addWorker" | "view" | "sleep" | "merge" | "unread"
  | "copyBranch" | "copyFolder" | "discard" | "dropAgent" | "fork" | "sep";

export type MenuFacts = {
  /** the menu's agent (agent scope) / the folder's first agent (worktree scope) has an agent attached */
  hasAgent: boolean;
  /** an agent with no terminal view (agents.tsx `chatOnly`): no 보기 전환 */
  chatOnly: boolean;
  /** its process is off already: no 슬립 */
  off: boolean;
  /** the folder's first agent: its key is the folder */
  primary: boolean;
  /** the folder is the project's own (the project-folder agent's): no 병합·PR 요청, and discarding reads "에이전트 없애기…" */
  projectFolder: boolean;
  /** the folder's agents, without the helpers that reported and closed */
  agents: number;
  /** an agent whose conversation 대화 포크 copies into a new worktree (any agent: one that can't shows it disabled) */
  fork?: boolean;
};

/** One agent in the folder and the menu is its: the worktree's items and the agent's in one list. */
export const isUnion = (f: MenuFacts) => f.primary && f.agents <= 1;

/**
 * 열기 / 고정 탭으로 열기 / 분할로 열기 act on the menu's own agent while the folder shows one agent, as they did before
 * a worktree held several (a file or terminal tab of the folder is not what "열기" on an agent means); on the
 * worktree's tab, i.e. the inner tab it showed last, only once the folder has more.
 */
export const opensAgent = (f: MenuFacts) => f.agents <= 1;

/** The ids of a menu, top to bottom. A worktree-scope menu is for the folder's first agent (`primary` is read as true). */
export function menuIds(scope: MenuScope, f: MenuFacts): MenuId[] {
  // a worktree nobody works in yet: opening it shows how to attach an agent
  if (!f.hasAgent) return ["open", "attach", "terminal", "openIn", "copyFolder"];
  const view: MenuId[] = f.chatOnly ? [] : ["view"];
  const sleep: MenuId[] = f.off ? [] : ["sleep"];
  const merge: MenuId[] = f.projectFolder ? [] : ["merge"];
  const fork: MenuId[] = f.fork ? ["fork"] : [];
  const opens: MenuId[] = ["open", "openPinned", "split", "window", "terminal", "openIn"];
  if (isUnion(scope === "worktree" ? { ...f, primary: true } : f))
    return [...opens, "sep", "settings", "addAgent", "addWorker", ...fork, ...view, ...sleep, ...merge, "unread", "copyBranch", "copyFolder", "sep", "discard"];
  if (scope === "worktree") return [...opens, "sep", "addAgent", ...merge, "copyBranch", "copyFolder", "sep", "discard"];
  // one of several agents: only an agent beside the first can go alone (the first agent's key is the folder's)
  return ["settings", "addWorker", ...fork, ...view, ...sleep, "unread", ...(f.primary ? [] : (["sep", "dropAgent"] as MenuId[]))];
}

/** `ids` without the ones in `skip`, and without the separators that leaves at an end or doubled. */
export function without(ids: MenuId[], skip: MenuId[]): MenuId[] {
  const out: MenuId[] = [];
  for (const id of ids) {
    if (id !== "sep" && skip.includes(id)) continue;
    if (id === "sep" && (!out.length || out[out.length - 1] === "sep")) continue;
    out.push(id);
  }
  while (out[out.length - 1] === "sep") out.pop();
  return out;
}
