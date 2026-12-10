import { create } from "zustand";
import { ipc } from "./ipc";
import { samePath, useStore, type Worktree } from "./store";
import { useSettings } from "./settings";
import { autoOn, infoOf, permissionFor } from "./agents";
import { folderKey, isPrimaryKey, primaryOf } from "./worktreeModel";
import type { AgentView } from "./types";
import { ask } from "./ui/Confirm";
import { nextAgentBranch } from "./agentForm";

/** An agent's 슬립: asks first while it works. Its process goes; the conversation stays for its next start. */
export async function turnOffAgent(w: Worktree) {
  if (w.status === "RUNNING" && !(await ask({ title: "작업 중인 에이전트예요", body: "슬립하면 지금 하는 일이 멈춰요", confirm: "슬립", danger: true }))) return;
  await ipc.turnOffAgent(w.path).catch((e) => useStore.getState().setError(e));
}

// What an agent's menus offer besides opening it (the sidebar row's, the agent header's ⋯): the same actions, one place.

/**
 * The agents whose changed setting (model, reasoning level, permission mode) waits for a restart: they were at work
 * when it was picked, so they restart when the turn ends (the message box does it, `restartIfDue`). By folder.
 */
export const useRestartDue = create<{ due: Record<string, true> }>(() => ({ due: {} }));
const dueKey = (path: string) => path.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
export const restartDue = (s: { due: Record<string, true> }, path: string) => !!s.due[dueKey(path)];
const setDue = (path: string, on: boolean) =>
  useRestartDue.setState((s) => {
    const due = { ...s.due };
    if (on) due[dueKey(path)] = true;
    else delete due[dueKey(path)];
    return { due };
  });

/**
 * A setting picked from the message box's chips (docs/features/agents/chat-view.md): saved at once. A running agent
 * takes it on a restart on the same conversation: now when it rests, else when its turn ends. An agent that is off
 * takes it the next time it starts.
 */
export async function changeAgent(w: Worktree, patch: { model?: string; effort?: string; permissionMode?: string; suggest?: string; infoLevel?: string }) {
  const s = useStore.getState();
  try {
    const r = await ipc.updateAgent({ projectRoot: w.root, worktreePath: w.path, ...patch });
    s.upsert(w.root, r.info);
    if (r.applied !== "restart") return;
    const now = useStore.getState().worktrees.find((x) => samePath(x.path, w.path));
    if (now?.status === "IDLE") await ipc.restartAgent(w.root, w.path);
    else setDue(w.path, true);
  } catch (e) {
    s.setError(e);
  }
}

/** The restart a changed setting waits for, once the agent rests (called by the message box as its state changes). */
export async function restartIfDue(w: Worktree) {
  if (w.status !== "IDLE" || !restartDue(useRestartDue.getState(), w.path)) return;
  setDue(w.path, false);
  // (it may have started on something else meanwhile: the setting is saved, the next start takes it)
  await ipc.restartAgent(w.root, w.path).catch(() => {});
}

/** Puts `text` on the clipboard; a refusal shows as an error toast. */
export const copyText = (text: string) => void navigator.clipboard.writeText(text).catch(useStore.getState().setError);

/** The agent a worktree opens at: the one on screen when it is in `w`'s folder, else `w` (its first agent). */
export function folderTarget(w: Worktree): Worktree {
  const s = useStore.getState();
  return s.worktrees.find((x) => !!s.selectedPath && samePath(x.path, s.selectedPath) && samePath(x.folder, w.folder)) ?? w;
}

/** The agent in a new split beside the focused group (its tab there kept, not a preview). */
export function openInSplit(w: Worktree) {
  const s = useStore.getState();
  if (!s.focus) return;
  s.markUnread(w.path, false);
  s.dropTab({ kind: "wt", path: w.path }, w.root, s.focus, s.focus, "right", true);
}

/**
 * The agent opened on `view` as its own for now (`setViewOverride`: the app's 에이전트 보기 stays; the app's own view
 * ends the exception), in a lasting tab. The terminal shows full screen: an agent's canvas has no terminal of itself.
 * Unlike the header's view switch this moves no conversation: a terminal mounting while the chat holds it offers
 * "터미널로 넘기기" (a terminal question, the sidebar row's menu).
 */
export function showAgentAs(path: string, view: AgentView) {
  const s = useStore.getState();
  s.setViewOverride(path, view);
  s.select(path, true);
  const group = useStore.getState().focus;
  if (view === "cli" && group) s.setTabLayout(group, path, "full");
}

/**
 * The agent's tab, then into a window of its own: a folder's first agent takes its worktree's tabs along (with one tab
 * in the folder that is the tab alone, as before), any other agent goes alone.
 */
export function openInWindow(w: Worktree) {
  const s = useStore.getState();
  s.select(w.path, true);
  const from = useStore.getState().focus;
  if (!from) return;
  if (isPrimaryKey(w.path)) s.popOutFolder(folderKey(w.folder), from).catch(s.setError);
  else s.popOutTab({ kind: "wt", path: w.path }, from).catch(s.setError);
}

/**
 * One more agent in `folder` (the 에이전트 추가 popup's 추가, AddAgentPopup.tsx). Without `opts` it gets the defaults:
 * the kind's name, the default permission and model, and always the folder's first agent's auto and info level. Opens
 * it pinned. `opts`: what the popup picked instead (an empty name is still the default; a model given, "" too, is
 * the one: "" = the CLI's own); a caller that
 * passes them shows the error itself (it is thrown again).
 */
export async function addAgentNow(root: string, folder: string, adapterId: string, opts?: { name?: string; model?: string; permissionMode?: string }): Promise<void> {
  const s = useStore.getState();
  const { defaultPermission, agentModels } = useSettings.getState();
  const primary = primaryOf(s.worktrees, folder);
  try {
    const info = await ipc.addAgent({
      projectRoot: root,
      folder,
      adapterId,
      permissionMode: opts?.permissionMode ?? permissionFor(adapterId, defaultPermission),
      model: opts?.model ?? (agentModels[adapterId] ?? ""),
      name: opts?.name ?? "",
      suggest: autoOn(primary?.suggest) ? "auto" : "",
      infoLevel: infoOf(primary?.infoLevel),
    });
    s.upsert(root, info);
    s.select(info.path, true);
  } catch (e) {
    if (opts) throw e;
    s.setError(e);
  }
}

/**
 * Hands a worktree's work in without a Lead (docs/features/orchestration/merge-request.md "사용자가 직접"): a merge
 * request, or a PR in PR mode, decided on its card like a Lead's. The request is the folder's (`p`, its first agent);
 * the card comes up on every agent of the folder, so `show`, the agent the menu was for, is the one brought on screen.
 */
export async function requestMerge(p: Worktree, show = p.path) {
  try {
    await ipc.requestMerge(p.root, p.path);
    useStore.getState().select(show, true);
  } catch (e) {
    useStore.getState().setError(String(e));
  }
}

/**
 * 대화 포크 (docs/features/agents/fork.md): agent `w`'s conversation copied into a new worktree made from its branch,
 * on `<its branch>-fork-N`, and that agent brought on screen. `w` goes on as it was.
 */
export async function forkAgent(w: Worktree) {
  const s = useStore.getState();
  try {
    const branches = await ipc.listBranches(w.root).catch(() => null);
    const info = await ipc.forkAgent(w.root, w.path, nextAgentBranch(branches, `${w.branch || "agent"}-fork`));
    s.upsert(w.root, info);
    s.select(info.path, true);
  } catch (e) {
    s.setError(String(e));
  }
}
