import type { ChatItem } from "./chatFold";

// The chat's task block (docs/features/agents/tasks.md): the tasks a turn's own `maestro task open` (or `start`,
// `reopen`) answered the instruction with, drawn where it ran. A command counts when it runs `maestro task …` itself,
// not text it carries; the task is the number its JSON answer printed. A call that only runs `maestro task …` is
// drawn as the block, not as a tool row. Pure: `npm test` runs it.

// where a shell starts a command, then `maestro task open|start|reopen`
const TASK = /(?:^|[;&|({`\n]|\b(?:do|then|else)\s)\s*(?:(?:\w+=\S*|env)\s+)*maestro(?:\.exe)?\s+task\s+(open|start|reopen)(?=$|[\s;&|)])/u;
const HEREDOC = /<<-?[ \t]*(['"]?)(\w+)\1[^\n]*\n(?:[\s\S]*?\n)?[ \t]*\2[ \t]*(?=\n|$)/gu;
const CARRIED = /'[^']*'|"(?:\\[\s\S]|[^"\\])*"|(?<=^|[\s;&|(])#[^\n]*|\\[\s\S]/gmu;
// `maestro task open` answers {"id": N, "note": …}; start and reopen {"current": N} (not a list's ids, nor a sub's "N.M")
const ID = /"id"\s*:\s*(\d+)\s*,\s*"note"|"current"\s*:\s*(\d+)/gu;

/** Which `maestro task` verb a shell command runs that names a task as the agent's answer, if any. */
export function taskVerb(command: string): "open" | "start" | "reopen" | null {
  const m = TASK.exec(command.replace(HEREDOC, "<<").replace(CARRIED, "''"));
  return m ? (m[1] as "open" | "start" | "reopen") : null;
}

// one command of a line: split at && || ; | and newlines (in what's left once quotes and heredocs are out)
const SEP = /&&|\|\||[;|\n]/u;
const TASK_CMD = /^(?:(?:\w+=\S*|env)\s+)*maestro(?:\.exe)?\s+task(?:\s|$)/u;

/** Whether every command a shell line runs is `maestro task …` (then the line is the task block, not a tool row). */
export function taskOnly(command: string): boolean {
  const parts = command
    .replace(HEREDOC, "<<")
    .replace(CARRIED, "''")
    .split(SEP)
    .map((p) => p.trim())
    .filter(Boolean);
  return parts.length > 0 && parts.every((p) => TASK_CMD.test(p));
}

/** Whether a tool call writes files (agent_tasks.rs `edits_files`: the safety net opens a task on the first one). */
export function editsFiles(tool: string): boolean {
  const first = tool.trim().split(/[\s(:]/u)[0].toLowerCase();
  return ["edit", "write", "multiedit", "notebookedit", "apply_patch", "applypatch", "patch", "str_replace", "str_replace_editor", "str_replace_based_edit_tool", "create_file", "write_file", "edit_file", "replace"].includes(first);
}

/** The shell line a call ran: Claude's and Codex's `command`, agy's `CommandLine` (sent JSON-encoded: `"\"ls\""`). */
const commandOf = (it: Extract<ChatItem, { kind: "tool" }>): string => {
  const c = it.input?.command ?? it.input?.CommandLine;
  if (Array.isArray(c)) return c.join(" ");
  if (typeof c !== "string") return "";
  if (c.startsWith('"') && c.endsWith('"')) {
    try {
      const v = JSON.parse(c);
      if (typeof v === "string") return v;
    } catch {
      // as it is
    }
  }
  return c;
};

/**
 * Where a turn's task blocks go: `at` — after which item, the tasks its command opened or took up (each once);
 * `hide` — the calls that only run `maestro task …` (a failed one stays, so its error shows); `edit` — the turn's
 * first file-writing call, where a task the safety net opened in that turn goes.
 */
/** A task a call named: its number, or — when the agent threw the answer away — the title it opened it with. */
export type TaskRef = number | string;

// what the command itself says, for when its answer is gone (`>/dev/null`, `| grep …`): start/reopen's `--id N`,
// open's `--title "…"`
const ARG_ID = /--id[\s=]+(\d+)(?![.\d])/u;
const ARG_TITLE = /--title[\s=]+(?:"((?:\\[\s\S]|[^"\\])*)"|'([^']*)')/u;
function fromCommand(command: string, verb: "open" | "start" | "reopen"): TaskRef | null {
  if (verb !== "open") {
    const m = ARG_ID.exec(command);
    return m ? Number(m[1]) : null;
  }
  const m = ARG_TITLE.exec(command);
  const t = m ? (m[1] !== undefined ? m[1].replace(/\\([\s\S])/gu, "$1") : m[2]).trim() : "";
  return t || null;
}

export function taskPlan(items: readonly ChatItem[]): { at: Map<string, TaskRef[]>; hide: Set<string>; edit: ChatItem | null } {
  const at = new Map<string, TaskRef[]>();
  const hide = new Set<string>();
  const seen = new Set<TaskRef>();
  let edit: ChatItem | null = null;
  for (const it of items) {
    if (it.kind !== "tool") continue;
    if (!edit && editsFiles(it.name)) edit = it;
    const command = commandOf(it);
    if (!command) continue;
    if (!it.isError && taskOnly(command)) hide.add(it.key);
    if (it.result === undefined || it.isError || !taskVerb(command)) continue;
    // one line may open several (a message's second task, opened for later)
    const verb = taskVerb(command)!;
    let ids: TaskRef[] = [...it.result.matchAll(ID)].map((m) => Number(m[1] ?? m[2])).filter((id) => !seen.has(id));
    // an open whose answer was cut down (`… | grep '"id"'` keeps only `"id": 3,`): its first id, when the line lists
    // nothing else that has ids
    if (!ids.length && verb === "open" && !/\btask\s+list\b/u.test(command)) {
      const one = /"id"\s*:\s*(\d+)/u.exec(it.result);
      if (one && !seen.has(Number(one[1]))) ids = [Number(one[1])];
    }
    // the answer thrown away: what the command names
    if (!ids.length) {
      const ref = fromCommand(command, verb);
      if (ref !== null && !seen.has(ref)) ids = [ref];
    }
    for (const id of ids) seen.add(id);
    if (ids.length) at.set(it.key, [...new Set(ids)]);
  }
  return { at, hide, edit };
}

/**
 * Where each task's block goes in the whole chat: the last call that opened or took it up (a proposal later started,
 * a task reopened by a follow-up). A task is drawn once, there; its earlier places draw nothing.
 */
export function lastTaskPlaces(items: readonly ChatItem[]): Map<TaskRef, { key: string; n: number }> {
  const last = new Map<TaskRef, { key: string; n: number }>();
  // taskPlan per call: each call's own ids, none skipped as seen before; `n` orders the places
  items.forEach((it, n) => {
    if (it.kind !== "tool") return;
    for (const id of taskPlan([it]).at.get(it.key) ?? []) last.set(id, { key: it.key, n });
  });
  return last;
}

/** Whether task `id` titled `title` is drawn at call `key`: its last place, by number or by title (a call named it
 * either way). */
export function drawnHere(last: ReadonlyMap<TaskRef, { key: string; n: number }>, id: number, title: string, key: string): boolean {
  const places = [last.get(id), last.get(title)].filter((p) => p !== undefined);
  if (!places.length) return true;
  return places.reduce((a, b) => (b.n > a.n ? b : a)).key === key;
}
