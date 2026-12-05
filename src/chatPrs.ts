import type { ChatItem } from "./chatFold";

// The chat's PR card (docs/features/agents/chat-pr-card.md): the pull requests a turn's own commands opened. A command
// counts when it runs `gh pr create` itself (not text it carries: quotes, a heredoc, a comment, `echo "gh pr
// create"`), and the PR is the URL its output printed on a line of its own, as gh does. Pure: `npm test` runs it.

export type OpenedPr = { url: string; number: number };

// where a shell starts a command: the start, or after a separator, past `NAME=value` and a few wrappers
const CREATE = /(?:^|[;&|({`\n]|\b(?:do|then|else)\s)\s*(?:(?:\w+=\S*|env|time|nohup|timeout\s+\S+)\s+)*gh\s+pr\s+create(?=$|[\s;&|)])/u;
// a heredoc's body, and quoted text, comments and escapes: what a command carries, not what it runs
const HEREDOC = /<<-?[ \t]*(['"]?)(\w+)\1[^\n]*\n(?:[\s\S]*?\n)?[ \t]*\2[ \t]*(?=\n|$)/gu;
const CARRIED = /'[^']*'|"(?:\\[\s\S]|[^"\\])*"|(?<=^|[\s;&|(])#[^\n]*|\\[\s\S]/gmu;
// gh prints the new PR's URL alone on its line
const PR_LINE = /^[ \t]*(https?:\/\/[^\s/]+\/[^\s/]+\/[^\s/]+\/pull\/(\d+))[ \t]*$/gmu;

/** Whether a shell command runs `gh pr create` (not merely mentions it). */
export function runsPrCreate(command: string): boolean {
  return CREATE.test(command.replace(HEREDOC, "<<").replace(CARRIED, "''"));
}

/** The PRs this turn's finished shell commands opened, in order, each once. */
export function prsOpened(items: readonly ChatItem[]): OpenedPr[] {
  const out: OpenedPr[] = [];
  for (const it of items) {
    if (it.kind !== "tool" || it.name !== "Bash" || it.result === undefined) continue;
    const command = typeof it.input?.command === "string" ? it.input.command : "";
    if (!command || !runsPrCreate(command)) continue;
    for (const m of it.result.matchAll(PR_LINE)) {
      if (!out.some((p) => p.url === m[1])) out.push({ url: m[1], number: Number(m[2]) });
    }
  }
  return out;
}
