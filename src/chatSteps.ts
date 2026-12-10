import type { ChatItem } from "./chatFold";

// The chat's work steps (docs/features/agents/chat-view.md): an agent's thinking and tool calls between two things it
// says are one quiet line — what it did, counted ("생각 · 명령 3개 실행 · 파일 1개 수정"), or what it is doing now
// ("명령 실행 중 · npm test") — open, one line per step. Pure: `npm test` runs it.

export type Step = Extract<ChatItem, { kind: "tool" | "thinking" }>;
export type StepKind = "think" | "run" | "edit" | "read" | "search" | "web" | "agent" | "other";

// chatTasks.ts `editsFiles`'s list (no value import here: Node runs these tests without a bundler; the check keeps
// the two equal)
export const EDIT = ["edit", "write", "multiedit", "notebookedit", "apply_patch", "applypatch", "patch", "str_replace", "str_replace_editor", "str_replace_based_edit_tool", "create_file", "write_file", "edit_file", "replace"];
const RUN = ["run_command", "bash", "powershell", "shell", "exec", "exec_command", "local_shell", "commandexecution", "command", "terminal", "run_terminal_cmd", "run_shell_command"];
const READ = ["view_file", "read", "read_file", "readfile", "view", "notebookread", "read_many_files"];
const SEARCH = ["find_by_name", "grep", "glob", "ls", "list", "list_dir", "list_directory", "find", "search", "codebase_search", "file_search", "grep_search", "search_file_content"];
const WEB = ["webfetch", "websearch", "web_search", "web_fetch", "fetch", "google_web_search"];
const AGENT = ["task", "agent"];

export const isStep = (it: ChatItem): it is Step => it.kind === "tool" || it.kind === "thinking";

export function stepKind(it: Step): StepKind {
  if (it.kind === "thinking") return "think";
  const n = it.name.trim().split(/[\s(:]/u)[0].toLowerCase();
  if (EDIT.includes(n)) return "edit";
  if (RUN.includes(n)) return "run";
  if (READ.includes(n)) return "read";
  if (SEARCH.includes(n)) return "search";
  if (WEB.includes(n)) return "web";
  if (AGENT.includes(n)) return "agent";
  return typeof it.input?.command === "string" || Array.isArray(it.input?.command) ? "run" : "other";
}

/** One step's word in its line. */
export const STEP_WORD: Record<StepKind, string> = { think: "생각", run: "명령", edit: "수정", read: "읽기", search: "검색", web: "웹", agent: "에이전트", other: "도구" };

// agy sends each argument JSON-encoded ("\"src/a.ts\""): read back
const unquote = (v: unknown): unknown => {
  if (typeof v !== "string" || !v.startsWith('"') || !v.endsWith('"')) return v;
  try {
    return JSON.parse(v);
  } catch {
    return v;
  }
};

/** What a step is about: its file, command, pattern, address (Claude's, Codex's and agy's argument names). */
export function stepTarget(it: Step): string {
  if (it.kind === "thinking") return it.text.trim().split("\n")[0] ?? "";
  const i = it.input ?? {};
  // Codex: a file change carries its files in `changes`, `file_path` empty
  const changed = i.changes && typeof i.changes === "object" ? Object.keys(i.changes)[0] : undefined;
  const pick = [i.file_path, changed, i.path, Array.isArray(i.command) ? i.command.join(" ") : i.command, i.pattern, i.url, i.query, i.TargetFile, i.AbsolutePath, i.Path, i.CommandLine, i.SearchPath, i.Query, i.description, i.prompt, i.toolSummary]
    .map(unquote)
    .find((v) => typeof v === "string" && v.trim());
  if (typeof pick !== "string") return "";
  // a command: the work it does, not Maestro's own bookkeeping riding along (`maestro task start --id 2 >/dev/null`)
  return pick === unquote(i.command) || pick === unquote(i.CommandLine) || Array.isArray(i.command) ? mainCommand(pick) : pick.split("\n")[0];
}

// a shell line's commands: split at && || ; and newlines (a pipeline stays one); Maestro's own and output thrown away
const MAESTRO_OWN = /^(?:(?:\w+=\S*|env)\s+)*maestro(?:\.exe)?\s+(?:task|ask)(?:\s|$)/u;
const DROPPED = /\s+(?:\d?>\s*\/dev\/null|\d?>&\d|>\s*\$null|\|\s*Out-Null)(?=\s|$)/gu;

/** The first command of a shell line that isn't `maestro task …` / `maestro ask …`, without its `>/dev/null`. */
export function mainCommand(line: string): string {
  const parts = line
    .split(/&&|\|\||[;\n]/u)
    .map((p) => p.replace(DROPPED, "").trim())
    .filter(Boolean);
  return parts.find((p) => !MAESTRO_OWN.test(p)) ?? parts[0] ?? "";
}

/** What an answer note (`[maestro] 질문 '…'에 사용자가 답했어요.`) says was picked or written. */
export function answerOf(note: string): string {
  const line = (k: string) => new RegExp(`^${k}: (.+)$`, "mu").exec(note)?.[1].trim();
  const picked = line("고른 것");
  const said = line("답") ?? line("덧붙인 말");
  return [picked, said].filter(Boolean).join(" · ");
}

const ANSWER = /^\[maestro\] (?:질문 '([\s\S]+?)'에 (?:사용자|auto)가 답했어요\.|사용자가 질문을 고쳐서 답했어요\. 고친 질문: '([\s\S]+?)')/u;

/**
 * A message the user didn't type, drawn as one quiet line instead of a bubble: a question's answer Maestro passed on
 * (`답 · 제목 → 고른 것`), a task's 시작 button (`작업 · 2 시작`).
 */
export function quietUser(text: string): { word: string; target: string } | null {
  const t = text.trim();
  const a = ANSWER.exec(t);
  if (a) return { word: "답", target: `${a[1] ?? a[2]} → ${answerOf(t)}` };
  // the 시작 message: its first line alone, or with the task's title and subs under a blank line
  const go = /^작업 (\d+) 시작해 주세요\.(?:\n\n[\s\S]*)?$/u.exec(t);
  if (go) return { word: "작업", target: `${go[1]} 시작` };
  return null;
}

const shellOf = (it: Extract<ChatItem, { kind: "tool" }>): string => {
  const c = unquote(it.input?.command ?? it.input?.CommandLine);
  return Array.isArray(c) ? c.join(" ") : typeof c === "string" ? c : "";
};
const ASK_IN_CHAT = /(?:^|[\s;&|(])maestro(?:\.exe)?\s+ask\b[^\n;&]*--in[\s=]+chat\b/u;
const ASK_TITLE = /--title[\s=]+(?:"((?:\\[\s\S]|[^"\\])*)"|'([^']*)')/u;

/**
 * The choices an agent put in the chat (`maestro ask --in chat`), kept where it asked: `at` — the call, with the
 * question and its answer once given (from the answer note after it); `hide` — those calls (Maestro's own lines only)
 * and the answer notes matched to one. A note matched to none is drawn as a quiet line (`quietUser`).
 */
export function chatAskPlaces(items: readonly ChatItem[]): { at: Map<string, { title: string; answer: string | null }>; hide: Set<string> } {
  const at = new Map<string, { title: string; answer: string | null }>();
  const hide = new Set<string>();
  const waiting: string[] = []; // keys of asks not answered yet, oldest first
  for (const it of items) {
    if (it.kind === "tool") {
      const sh = shellOf(it);
      if (!sh || !ASK_IN_CHAT.test(sh) || it.isError) continue;
      const m = ASK_TITLE.exec(sh);
      const title = m ? (m[1] !== undefined ? m[1].replace(/\\([\s\S])/gu, "$1") : m[2]).trim() : "";
      if (!title) continue;
      // auto answered it at once (control.rs): its answer is in the call's own output
      const auto = autoAnswer(it.result);
      at.set(it.key, { title, answer: auto });
      if (auto === null) waiting.push(it.key);
      const parts = sh.split(/&&|\|\||[;\n]/u).map((p) => p.replace(DROPPED, "").trim()).filter(Boolean);
      if (parts.every((p) => MAESTRO_OWN.test(p))) hide.add(it.key);
    } else if (it.kind === "user") {
      const a = ANSWER.exec(it.text.trim());
      if (!a) continue;
      const title = (a[1] ?? a[2]).trim();
      const i = waiting.findIndex((k) => at.get(k)!.title === title);
      // auto's answer handed back (control.rs `auto_answers_note`): the question's line already says it
      if (i < 0 && [...at.values()].some((v) => v.title === title && v.answer?.endsWith(" · 자동"))) hide.add(it.key);
      if (i < 0) continue;
      at.get(waiting[i])!.answer = answerOf(it.text);
      waiting.splice(i, 1);
      hide.add(it.key);
    }
  }
  return { at, hide };
}

/** The answer auto gave a `maestro ask` in its output (`"auto": true, "answer": …`), marked as auto's; null when the user is asked. */
function autoAnswer(out: string | undefined): string | null {
  if (!out || !out.includes('"auto"')) return null;
  try {
    const j = JSON.parse(out.slice(out.indexOf("{"), out.lastIndexOf("}") + 1));
    return j?.auto === true && typeof j.answer === "string" ? `${j.answer} · 자동` : null;
  } catch {
    return null;
  }
}

/** Still going: a call with no result yet, thinking still streaming. */
export const stepLive = (it: Step): boolean => (it.kind === "tool" ? it.result === undefined : !!it.live);

const DOING: Record<StepKind, string> = { think: "생각 중", run: "명령 실행 중", edit: "파일 수정 중", read: "파일 읽는 중", search: "찾는 중", web: "웹 보는 중", agent: "에이전트 실행 중", other: "도구 실행 중" };

/**
 * The line a run of steps folds to: its live step's doing word and target while it goes, else what was done, counted
 * (files counted once each), with the failures.
 */
export function stepsSummary(steps: readonly Step[]): { text: string; target: string; live: boolean; failed: number } {
  const failed = steps.filter((s) => s.kind === "tool" && s.isError).length;
  const last = steps[steps.length - 1];
  // thinking going: its latest line, as it comes
  if (last && stepLive(last)) return { text: DOING[stepKind(last)], target: last.kind === "tool" ? stepTarget(last) : (last.text.trim().split("\n").pop() ?? ""), live: true, failed };
  const n = { run: 0, search: 0, web: 0, agent: 0, other: 0 };
  const files = { edit: new Set<string>(), read: new Set<string>() };
  let thought = false;
  steps.forEach((s, i) => {
    const k = stepKind(s);
    if (k === "think") thought = true;
    else if (k === "edit" || k === "read") files[k].add(stepTarget(s) || `#${i}`);
    else n[k]++;
  });
  const parts = [
    thought && "생각",
    n.run && `명령 ${n.run}개 실행`,
    files.edit.size && `파일 ${files.edit.size}개 수정`,
    files.read.size && `파일 ${files.read.size}개 읽음`,
    n.search && `검색 ${n.search}번`,
    n.web && `웹 ${n.web}번`,
    n.agent && `에이전트 ${n.agent}개`,
    n.other && `도구 ${n.other}개`,
  ].filter(Boolean) as string[];
  return { text: parts.join(" · ") || "생각", target: "", live: false, failed };
}

/**
 * Model switches in the chat: Claude records each one as a `/model x` command and its "Set model to …" output — the
 * user's, and also the ones made as a session loads (the adapter re-applies settings.json's `model`, then Maestro its
 * agent's own), two bubbles each start. A run of them, with nothing said between, is one quiet line with the model it
 * ended on: `quiet` — the switch that shows and that model; `hide` — every other switch and every switch's output.
 */
export function modelSwitches(items: readonly ChatItem[]): { quiet: Map<string, string>; hide: Set<string> } {
  const quiet = new Map<string, string>();
  const hide = new Set<string>();
  let run: string | null = null; // the key of the run's last switch
  for (const it of items) {
    const sw = it.kind === "user" && it.via === "command" ? /^\/model\s+(\S.*)$/u.exec(it.text.trim()) : null;
    if (sw) {
      if (run) {
        hide.add(run);
        quiet.delete(run);
      }
      run = it.key;
      quiet.set(it.key, sw[1].trim());
      continue;
    }
    if (it.kind === "notice" && it.noticeKind === "localCommand" && run && /^Set model to\b/u.test(it.text.trim())) {
      hide.add(it.key);
      // the model as the CLI names it: "Set model to `opus (claude-opus-5-5)`"
      const named = /`([^`]+)`/u.exec(it.text);
      if (named && quiet.has(run)) quiet.set(run, named[1]);
      continue;
    }
    // turn edges, thinking with nothing said and the like don't end a run; anything drawn does
    if (it.kind === "user" || it.kind === "text" || it.kind === "tool" || it.kind === "notice") run = null;
  }
  return { quiet, hide };
}
