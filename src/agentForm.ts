// The new agent and agent settings dialogs' pure parts (NewAgentDialog.tsx, AgentSettingsDialog.tsx). No React, no
// store, no Tauri: scripts/agent-form-check.ts tests them. Docs: docs/features/agents/agent-settings.md,
// docs/features/worktrees/create-worktree.md.
import type { Branch, UpdateAgentReq } from "./types";

/** A new worktree's branch prefix from its agent's name: the first word, lower case ("Claude Code" → "claude"). */
export const branchPrefix = (agentName: string): string => agentName.trim().split(/\s+/)[0].toLowerCase().replace(/[^a-z0-9-]/g, "") || "agent";

/** The first `<prefix>-N` (from 1 up) that no branch of the repo has yet, local or remote ("codex-2"). */
export const nextAgentBranch = (branches: Branch[] | null, prefix: string): string => {
  let n = 1;
  while (branches?.some((b) => b.name === `${prefix}-${n}`)) n++;
  return `${prefix}-${n}`;
};

/** A new branch name the repo already has (local, or remote-only): git would refuse it, or it would shadow one. */
export const branchTaken = (branches: Branch[] | null, name: string): boolean => {
  const n = name.trim();
  return !!n && !!branches?.some((b) => b.name === n);
};

/** The name a new agent takes from its 할 일 when it has none: the first non-empty line, at most 40 characters. */
export const nameFromTask = (task: string): string => {
  const line = task.split(/\r?\n/).map((l) => l.trim()).find(Boolean) ?? "";
  return line.length > 40 ? `${line.slice(0, 39).trimEnd()}…` : line;
};

/** What the agent settings dialog edits, as text (an empty name: the branch's; an empty model: the CLI's default). */
/**
 * The base branch a new Maestro is made with: "" (the repo's default, read again by the backend and not checked)
 * while the field still holds the default the dialog filled in. That default can be one `create_maestro` would
 * refuse as not a local branch: "HEAD" in a detached checkout with no origin, or the origin's default branch when
 * it isn't checked out here.
 */
export const maestroBaseArg = (base: string, repoDefault: string): string => {
  const b = base.trim();
  return b === repoDefault.trim() ? "" : b;
};

export type AgentFields = { name: string; description: string; permissionMode: string; model: string; effort: string; suggest: string; infoLevel: string; answerFormat?: string; baseBranch: string };
export type AgentPatch = Omit<UpdateAgentReq, "projectRoot" | "worktreePath">;

/**
 * The `update_agent` patch from what the agent had (`was`) to the dialog's fields (`now`): only what changed
 * (the backend checks only that). The Maestro's name is fixed and only it has a base branch. `restart`: a running
 * agent takes it only on a restart (the permission mode, the model, the reasoning level; auto, the 정보량 and the
 * Maestro's base branch in its brief).
 */
/** `live`: the agent runs on the chat runtime, which takes a permission mode, model or reasoning level as it runs
 * (`update_agent` → `apply_live`): only what is in the brief (auto, 정보량, the Lead's base branch) needs a restart. */
export function agentPatch(was: AgentFields, now: AgentFields, maestro: boolean, live = false): { patch: AgentPatch; changed: boolean; restart: boolean } {
  const patch: AgentPatch = {};
  if (!maestro && now.name.trim() !== was.name.trim()) patch.name = now.name.trim();
  if (now.description.trim() !== was.description.trim()) patch.description = now.description.trim();
  if (now.permissionMode !== was.permissionMode) patch.permissionMode = now.permissionMode;
  if (now.model !== was.model) patch.model = now.model;
  if (now.effort !== was.effort) patch.effort = now.effort;
  if (now.suggest !== was.suggest) patch.suggest = now.suggest;
  if (now.infoLevel !== was.infoLevel) patch.infoLevel = now.infoLevel;
  if ((now.answerFormat ?? "") !== (was.answerFormat ?? "")) patch.answerFormat = now.answerFormat ?? "";
  if (maestro && now.baseBranch !== was.baseBranch) patch.baseBranch = now.baseBranch;
  const restart = [...(live ? [] : [patch.permissionMode, patch.model, patch.effort]), patch.suggest, patch.infoLevel, patch.answerFormat, patch.baseBranch].some((v) => v !== undefined);
  return { patch, changed: Object.keys(patch).length > 0, restart };
}

/** A library file as `library_list` gives it (ipc.ts `DocFile`). */
type FormatFile = { path: string; title: string; summary: string };

/** The 문서 category whose files are the 답변 형식 an agent can be given (docs/features/agents/answer-format.md). */
export const FORMATS_FOLDER = "답변 형식";

/** Whether a library folder (its full path) is the 답변 형식 category. */
export const isFormatsFolder = (folder: string): boolean => folder.replace(/\\/g, "/").replace(/\/+$/, "").split("/").pop() === FORMATS_FOLDER;

/** The 답변 형식 files among the library's folders, by title. */
export function formatFiles(folders: Array<{ folder: string; persona: boolean; files: FormatFile[] }>): FormatFile[] {
  return folders.filter((f) => !f.persona && isFormatsFolder(f.folder)).flatMap((f) => f.files).sort((a, b) => a.title.localeCompare(b.title));
}

/** A file's name without folder or `.md`, for a picked format no longer in the folder. */
export const fileTitle = (path: string): string => (path.replace(/\\/g, "/").split("/").pop() ?? path).replace(/\.md$/i, "");
