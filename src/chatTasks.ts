import type { ChatItem } from "./chatFold";

// The chat's task card (docs/features/agents/tasks.md): the tasks a turn's own `maestro task open` (or `start`,
// `reopen`) answered the instruction with. A command counts when it runs `maestro task …` itself, not text it carries;
// the task is the number its JSON answer printed. Pure: `npm test` runs it.

// where a shell starts a command, then `maestro task open|start|reopen`
const TASK = /(?:^|[;&|({`\n]|\b(?:do|then|else)\s)\s*(?:(?:\w+=\S*|env)\s+)*maestro(?:\.exe)?\s+task\s+(open|start|reopen)(?=$|[\s;&|)])/u;
const HEREDOC = /<<-?[ \t]*(['"]?)(\w+)\1[^\n]*\n(?:[\s\S]*?\n)?[ \t]*\2[ \t]*(?=\n|$)/gu;
const CARRIED = /'[^']*'|"(?:\\[\s\S]|[^"\\])*"|(?<=^|[\s;&|(])#[^\n]*|\\[\s\S]/gmu;
// `maestro task open` answers {"id": N, …}; start and reopen {"current": N}
const ID = /"(?:id|current)"\s*:\s*(\d+)/u;

/** Which `maestro task` verb a shell command runs that names a task as the agent's answer, if any. */
export function taskVerb(command: string): "open" | "start" | "reopen" | null {
  const m = TASK.exec(command.replace(HEREDOC, "<<").replace(CARRIED, "''"));
  return m ? (m[1] as "open" | "start" | "reopen") : null;
}

/** The tasks this turn's finished commands opened or took up, in order, each once. */
export function tasksAnswered(items: readonly ChatItem[]): number[] {
  const out: number[] = [];
  for (const it of items) {
    if (it.kind !== "tool" || it.result === undefined || it.isError) continue;
    const command = typeof it.input?.command === "string" ? it.input.command : Array.isArray(it.input?.command) ? it.input.command.join(" ") : "";
    if (!command || !taskVerb(command)) continue;
    const m = ID.exec(it.result);
    if (m && !out.includes(Number(m[1]))) out.push(Number(m[1]));
  }
  return out;
}
