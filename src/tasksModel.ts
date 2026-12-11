// The 작업 board's pure parts (TasksBoard.tsx; docs/features/ui/tasks-board.md): the rows of several projects as one
// list, the branch and the first message a started issue or PR gets, and how long ago a row changed. No React, no
// store, no Tauri: scripts/tasks-check.ts tests them. Only `import type` here (Node runs the tests without a bundler).
import type { Branch } from "./types";

export type TaskKind = "issue" | "pr";
/** "merged" is a PR list's own (an issue list reads it as open) */
export type TaskState = "open" | "closed" | "merged" | "all";
/** tasks.rs `TaskQuery`: author and assignee "" (anyone) or a login ("@me": the user), every label in `labels` */
export type TaskQuery = { kind: TaskKind; state: TaskState; search: string; author: string; assignee: string; labels: string[] };
export type TaskLabel = { name: string; color: string };
/** tasks.rs `TaskView`: what the side view reads of a row */
export type TaskView = { number: number; body: string; createdAt: string; comments: Array<{ author: string; body: string; createdAt: string }> };
/** tasks.rs `TaskRow` */
export type TaskRow = {
  number: number;
  title: string;
  url: string;
  /** "OPEN" | "CLOSED" | "MERGED" */
  state: string;
  author: string;
  labels: TaskLabel[];
  assignees: string[];
  updatedAt: string;
  isDraft: boolean;
  headRefName: string;
};
/** tasks.rs `TaskDetail` */
export type TaskDetail = { number: number; title: string; body: string; url: string; headRefName: string; cross: boolean };
/** A row with the project it was read from. */
export type BoardRow = TaskRow & { root: string; slug: string };

/** One list of every project's rows: the same issue read through two projects (one remote) once, newest change first. */
export function boardRows(lists: ReadonlyArray<{ root: string; slug: string; rows: TaskRow[] }>): BoardRow[] {
  const seen = new Set<string>();
  const out: BoardRow[] = [];
  for (const l of lists)
    for (const r of l.rows) {
      const key = r.url || `${l.slug}#${r.number}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ ...r, root: l.root, slug: l.slug });
    }
  // ISO 8601 in UTC sorts as text
  return out.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0));
}

/** The repo's name without its owner ("maestro-IADE/maestro" → "maestro"). */
export const repoName = (slug: string): string => slug.split("/").pop() ?? slug;

/** A started issue's branch: `issue-N`, else `issue-N-2`, `-3`… (local and remote-only names are both taken). */
export function issueBranch(branches: Branch[] | null, n: number): string {
  const base = `issue-${n}`;
  const taken = (name: string) => !!branches?.some((b) => b.name === name);
  if (!taken(base)) return base;
  let i = 2;
  while (taken(`${base}-${i}`)) i++;
  return `${base}-${i}`;
}

/** The started agent's name: "#78 Title", at most 40 characters. */
export const taskName = (d: Pick<TaskDetail, "number" | "title">): string => {
  const s = `#${d.number} ${d.title.trim()}`;
  return s.length > 40 ? `${s.slice(0, 39).trimEnd()}…` : s;
};

/** The started agent's first message: what it is, where, its title and body. */
export function taskPrompt(kind: TaskKind, d: TaskDetail, slug: string): string {
  const what = kind === "pr" ? "PR" : "이슈";
  const head = `GitHub ${what} ${slug}#${d.number}: ${d.title.trim()}`;
  const body = d.body.trim();
  const ask = kind === "pr" ? "이 PR의 브랜치에서 작업해 주세요." : "이 이슈를 해결해 주세요.";
  return [head, d.url, "", body || "(본문 없음)", "", ask].join("\n");
}

/** 맡기기 to one agent, several at once: every task's message under one line saying they go on one branch, in turn. */
export function bundlePrompt(kind: TaskKind, ds: readonly TaskDetail[], slug: string): string {
  if (ds.length === 1) return taskPrompt(kind, ds[0], slug);
  const what = kind === "pr" ? "PR" : "이슈";
  return [`GitHub ${what} ${ds.length}개를 맡아 주세요. 한 브랜치에서 차례로 해 주세요.`, ...ds.map((d) => taskPrompt(kind, d, slug))].join("\n\n---\n\n");
}

/**
 * The 맡기기 window (TaskHandOff.tsx): to a new agent (`new`, its own worktree or one more agent in a worktree there
 * is, under a parent or none) or to an agent there is (`agent`), which does them itself (`self`) or starts an agent
 * per issue (`split`, issues only).
 */
/** `here`: a 작업 started by the agent it belongs to, in its own chat. */
export type HandOff = { to: "here" | "new" | "agent"; how: "self" | "split"; agent: string };
/**
 * What the window starts from: one task to a new agent of its own; a PR whose branch an agent has already, to that
 * agent; several issues, split by the project folder's agent when there is one, else a new agent each.
 */
export function handOffStart(kind: TaskKind, n: number, rootAgent: string | undefined, prAgent?: string): HandOff {
  if (prAgent) return { to: "agent", how: "self", agent: prAgent };
  if (kind === "issue" && n > 1 && rootAgent) return { to: "agent", how: "split", agent: rootAgent };
  return { to: "new", how: "self", agent: rootAgent ?? "" };
}

/** How long ago `iso` was, in short Korean ("방금", "5분 전", "3시간 전", "2일 전", "4달 전", "1년 전"). */
export function ago(iso: string, now: number): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "";
  const m = Math.floor(Math.max(0, now - t) / 60000);
  if (m < 1) return "방금";
  if (m < 60) return `${m}분 전`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}시간 전`;
  const d = Math.floor(h / 24);
  if (d < 30) return `${d}일 전`;
  const mo = Math.floor(d / 30);
  if (mo < 12) return `${mo}달 전`;
  return `${Math.floor(d / 365)}년 전`;
}

/** A row's state in a word: 열림, 초안, 닫힘, 병합됨. */
export const stateWord = (r: Pick<TaskRow, "state" | "isDraft">): string =>
  r.state === "MERGED" ? "병합됨" : r.state === "CLOSED" ? "닫힘" : r.isDraft ? "초안" : "열림";

/** The new issue page of a repo (`slug` is "owner/repo" on github.com, "host/owner/repo" elsewhere). */
export const newIssueUrl = (slug: string): string => {
  const parts = slug.split("/");
  return parts.length >= 3 ? `https://${parts.join("/")}/issues/new` : `https://github.com/${slug}/issues/new`;
};

/**
 * A row's quiet second line, in parts (the board puts " · " between them): number, repo, author, assignees, when it
 * last changed, and its state when it isn't simply open. Each says what it is, so the list needs no column heads.
 */
export function subParts(r: Pick<BoardRow, "number" | "slug" | "author" | "assignees" | "updatedAt" | "state" | "isDraft">, now: number): Array<{ text: string; hint: string }> {
  const out = [
    { text: `#${r.number}`, hint: "번호" },
    { text: repoName(r.slug), hint: r.slug },
  ];
  if (r.author) out.push({ text: `${r.author} 작성`, hint: "작성자" });
  if (r.assignees.length) out.push({ text: `담당 ${r.assignees.join(", ")}`, hint: "담당자" });
  const when = ago(r.updatedAt, now);
  if (when) out.push({ text: `${when} 바뀜`, hint: r.updatedAt });
  const state = stateWord(r);
  if (state !== "열림") out.push({ text: state, hint: "상태" });
  return out;
}

/** tasks.rs `TaskPr`: what came of a task on GitHub. */
export type TaskPr = { number: number; url: string; state: string; isDraft: boolean; headRefName: string; ci: "none" | "pending" | "success" | "failure"; failed: string[] };

/** Each repo's PRs as the lists brought them (the same repo read through two projects once). */
export function prsBySlug(lists: ReadonlyArray<{ slug: string; prs?: TaskPr[] }>): Record<string, TaskPr[]> {
  const out: Record<string, TaskPr[]> = {};
  for (const l of lists) if (l.slug && !out[l.slug]) out[l.slug] = l.prs ?? [];
  return out;
}

/** A branch 시작 (or a Lead told by 맡기기) makes for issue `n`: `issue-N`, or `issue-N-2`… when that was taken. */
export const isIssueBranch = (branch: string, n: number): boolean => new RegExp(`^issue-${n}(-[0-9]+)?$`).test(branch);

/** What the board needs of a worktree to tell whether it works on a row. */
export type TaskWt = { root: string; path: string; branch: string; description?: string; adapterId?: string; isMaestro: boolean; closed: boolean };

/**
 * The worktree working on row `r`: the one whose description is its URL (시작 writes it; a Lead told by 맡기기 too),
 * else one on its branch (an issue's `issue-N`, a PR's own) in a project of the same repo. Never a Lead, never a
 * closed same-folder worker; one with an agent first.
 */
export function taskWorktree<W extends TaskWt>(r: Pick<BoardRow, "url" | "number" | "headRefName" | "slug" | "root">, kind: TaskKind, wts: readonly W[], slugOf: (root: string) => string | undefined): W | undefined {
  const sameRepo = (w: TaskWt) => w.root === r.root || slugOf(w.root) === r.slug;
  const onIt = (w: TaskWt) =>
    !w.isMaestro && !w.closed && ((!!r.url && w.description === r.url) || (sameRepo(w) && (kind === "issue" ? isIssueBranch(w.branch, r.number) : !!r.headRefName && w.branch === r.headRefName)));
  const all = wts.filter(onIt);
  return all.find((w) => w.adapterId) ?? all[0];
}

/** Row `r`'s PR: a PR row's own; an issue's, the newest on its worktree's branch, else on an `issue-N` branch (an open one first). */
export function taskPr(r: Pick<TaskRow, "number">, kind: TaskKind, wt: Pick<TaskWt, "branch"> | undefined, prs: readonly TaskPr[]): TaskPr | undefined {
  if (kind === "pr") return prs.find((p) => p.number === r.number);
  const on = prs.filter((p) => (wt ? p.headRefName === wt.branch : isIssueBranch(p.headRefName, r.number)));
  return on.find((p) => p.state === "OPEN") ?? on[0];
}

/** Whose move a row is: the user's (확인 필요), an agent's (진행 중), nobody's yet (할 일), or done (완료). The board's groups, in this order (the user's first: they are the bottleneck). */
export type Turn = "mine" | "doing" | "todo" | "done";
export const TURNS: ReadonlyArray<[Turn, string]> = [
  ["mine", "확인 필요"],
  ["doing", "진행 중"],
  ["todo", "할 일"],
  ["done", "완료"],
];
/** The row's colour word: warn (waits on the user), err (CI failed), accent (moving), ok (ready or merged), muted. */
export type Tone = "warn" | "err" | "accent" | "ok" | "muted";
/** Its button: answer (opens the agent asking), open (the agent), pr (the PR on GitHub), start (시작), none. */
export type Act = "answer" | "open" | "pr" | "start" | "none";
export type TaskTurn = { turn: Turn; word: string; tone: Tone; detail?: string; act: Act };
/** The linked agent as the sidebar sees it (status.tsx `glyphState`), and what keeps it waiting on the user. */
export type AgentLook = { glyph: "waiting" | "running" | "unread" | "idle" | "off" | "none"; wait?: { word: string; text?: string } };

/**
 * Where row `r` stands. In order: closed or merged → done; the agent waits on the user (a question, an approval…) →
 * theirs; its PR's CI failed → theirs; the agent works → its; it answered while unseen → theirs; its PR is a draft or
 * its CI runs → its; its PR is ready → theirs to review; its PR merged → done; an agent resting or off → its; nothing
 * started → nobody's.
 */
export function turnOf(r: Pick<TaskRow, "state">, wt: boolean, look: AgentLook | null, pr: TaskPr | undefined): TaskTurn {
  if (r.state !== "OPEN") return { turn: "done", word: r.state === "MERGED" ? "병합됨" : "닫힘", tone: r.state === "MERGED" ? "ok" : "muted", act: "none" };
  const open = pr?.state === "OPEN";
  const ref = pr ? `PR #${pr.number}` : undefined;
  if (look?.wait) return { turn: "mine", word: look.wait.word, tone: "warn", detail: look.wait.text, act: "answer" };
  if (open && pr.ci === "failure") return { turn: "mine", word: "CI 실패", tone: "err", detail: [ref, pr.failed.join(", ")].filter(Boolean).join(" · "), act: wt ? "open" : "pr" };
  if (look?.glyph === "running") return { turn: "doing", word: "작업 중", tone: "accent", detail: ref, act: "open" };
  if (look?.glyph === "unread") return { turn: "mine", word: "새 응답", tone: "accent", detail: ref, act: "open" };
  if (open && pr.isDraft) return { turn: "doing", word: "초안 PR", tone: "muted", detail: ref, act: wt ? "open" : "pr" };
  if (open && pr.ci === "pending") return { turn: "doing", word: "CI 도는 중", tone: "accent", detail: ref, act: "pr" };
  if (open) return { turn: "mine", word: "리뷰할 PR", tone: "ok", detail: ref, act: "pr" };
  if (pr?.state === "MERGED") return { turn: "done", word: "PR 병합됨", tone: "ok", detail: ref, act: "none" };
  if (wt) return { turn: "doing", word: look?.glyph === "idle" ? "쉬는 중" : "꺼짐", tone: "muted", detail: ref, act: "open" };
  return { turn: "todo", word: "", tone: "muted", act: "start" };
}

/** 맡기기: what a project's Lead is told of the issues picked, so the board finds its workers (branch, description). */
export function leadPrompt(slug: string, rows: ReadonlyArray<Pick<TaskRow, "number" | "title" | "url">>, labels: readonly string[] = []): string {
  const list = rows.map((r) => `- #${r.number} ${r.title.trim()} (${r.url})`);
  const tag = labels.length ? `, 라벨 ${labels.join(", ")}` : "";
  return [
    `GitHub 이슈 ${rows.length}개를 맡아 주세요 (${slug}${tag}):`,
    ...list,
    "",
    `본문은 \`gh issue view <번호> -R ${slug}\`로 읽어 주세요. 이슈마다 에이전트를 하나씩 만들되(maestro worktree create), 브랜치는 \`issue-<번호>\`, --description 은 그 이슈의 주소로 해 주세요. 같은 파일을 건드릴 이슈는 한 에이전트에 묶거나 순서를 정해 주세요.`,
  ].join("\n");
}

/** The 필터 menu's states for a list kind (병합됨 only for PRs), and a state's word. */
export const filterStates = (kind: TaskKind): Array<[TaskState, string]> => [
  ["open", "열림"],
  ["closed", "닫힘"],
  ...(kind === "pr" ? ([["merged", "병합됨"]] as Array<[TaskState, string]>) : []),
  ["all", "전체"],
];
/** A login as the board says it: "@me" is 나. */
export const who = (login: string) => (login === "@me" ? "나" : login);

/** The filters set apart from the defaults (열림, anyone, no label): the 필터 button's count and its chips, in menu order. */
export type FilterChip = { key: "state" | "author" | "assignee" | "label"; label: string; value: string };
export function filterChips(q: Pick<TaskQuery, "kind" | "state" | "author" | "assignee" | "labels">): FilterChip[] {
  const out: FilterChip[] = [];
  const state = q.kind !== "pr" && q.state === "merged" ? "open" : q.state;
  if (state !== "open") out.push({ key: "state", label: "상태", value: filterStates(q.kind).find(([id]) => id === state)?.[1] ?? state });
  if (q.author) out.push({ key: "author", label: "작성자", value: who(q.author) });
  for (const l of q.labels) out.push({ key: "label", label: "라벨", value: l });
  if (q.assignee) out.push({ key: "assignee", label: "담당자", value: who(q.assignee) });
  return out;
}

/** The people the 작성자 and 담당자 menus offer: 나 first, then everyone seen in the rows (and the one chosen now), by name. */
export function peopleOf(rows: ReadonlyArray<Pick<TaskRow, "author" | "assignees">>, which: "author" | "assignee", chosen = ""): string[] {
  const seen = new Set<string>();
  for (const r of rows) for (const p of which === "author" ? [r.author] : r.assignees) if (p) seen.add(p);
  if (chosen && chosen !== "@me") seen.add(chosen);
  return ["@me", ...[...seen].sort((a, b) => a.localeCompare(b))];
}

/** Labels of several repos as one choice list (one entry per name, the first colour), by name. */
export function mergeLabels(lists: ReadonlyArray<readonly TaskLabel[]>): TaskLabel[] {
  const by = new Map<string, TaskLabel>();
  for (const l of lists.flat()) if (!by.has(l.name.toLowerCase())) by.set(l.name.toLowerCase(), l);
  return [...by.values()].sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
}

/** Old prefs (`mine`: 내 담당) as the filters: assigned to @me. */
export function migrateQuery<T extends Partial<TaskQuery>>(p: T & { mine?: boolean }): T {
  const { mine, ...rest } = p;
  return { ...rest, ...(mine && !p.assignee ? { assignee: "@me" } : {}) } as unknown as T;
}

/** 모두 고르기: all of `urls` picked, or (when they all were) none of them; others stay as they were. */
export function pickAll(picked: ReadonlySet<string>, urls: readonly string[]): Set<string> {
  const next = new Set(picked);
  const all = urls.length > 0 && urls.every((u) => picked.has(u));
  for (const u of urls) all ? next.delete(u) : next.add(u);
  return next;
}

/** The filters the search box spells out, GitHub style: `is:open author:@me label:"area: ui" 남은 검색어`. */
export type QueryParts = Pick<TaskQuery, "state" | "author" | "assignee" | "labels" | "search"> & { kind?: TaskKind };

/** The search box's words, a quoted part kept whole (`label:"area: ui"` is one). */
function words(text: string): string[] {
  return text.match(/(?:[^\s"]+|"[^"]*"?)+/g) ?? [];
}
const unquote = (v: string) => v.replace(/^"|"$/g, "");
const quote = (v: string) => (/[\s"]/.test(v) ? `"${v.replace(/"/g, "")}"` : v);

/**
 * The search box read as filters: `is:open|closed|merged` (or `state:`) the state, no such word meaning all of them;
 * `is:issue|pr` the kind; `author:`, `assignee:`, every `label:`; whatever else is left goes to GitHub's search as is.
 */
export function parseQuery(text: string): QueryParts {
  const q: QueryParts = { state: "all", author: "", assignee: "", labels: [], search: "" };
  const rest: string[] = [];
  for (const w of words(text)) {
    const m = /^(is|state|author|assignee|label):(.+)$/i.exec(w);
    const key = m?.[1].toLowerCase();
    const v = m ? unquote(m[2]) : "";
    if (key && (key === "is" || key === "state") && /^(open|closed|merged|all)$/i.test(v)) q.state = v.toLowerCase() as TaskState;
    else if (key === "is" && /^(issue|pr)$/i.test(v)) q.kind = v.toLowerCase() as TaskKind;
    else if ((key === "author" || key === "assignee") && v) q[key] = v;
    else if (key === "label" && v) q.labels.includes(v) || q.labels.push(v);
    else rest.push(w);
  }
  q.search = rest.join(" ");
  return q;
}

/** The filters written back into the search box, in the menu's order, the rest after them. */
export function queryText(q: Pick<TaskQuery, "state" | "author" | "assignee" | "labels" | "search">): string {
  return [
    q.state !== "all" ? `is:${q.state}` : "",
    q.author ? `author:${quote(q.author)}` : "",
    ...q.labels.map((l) => `label:${quote(l)}`),
    q.assignee ? `assignee:${quote(q.assignee)}` : "",
    q.search.trim(),
  ]
    .filter(Boolean)
    .join(" ");
}

// ---------- 작업: an agent's answer to an instruction (agent_tasks.rs) ----------

/** agent_tasks.rs `Sub`: one `-` line the person asked for */
export type AgentSub = { id: number; line: string; done: boolean; result: string };
/** agent_tasks.rs `Main`. todo: answered, not started; open: the agent's current one; done; cancelled. */
export type AgentMain = {
  id: number;
  title: string;
  /** moved: started on another agent (`moved` says where); its chat keeps a line, the board shows it there */
  status: "todo" | "open" | "done" | "cancelled" | "moved";
  subs: AgentSub[];
  now: string;
  doneWhen: string;
  issue: string;
  results: string[];
  /** proposed: a todo one the user hasn't kept yet (the chat's block asks 등록 / 아니요) */
  ask?: boolean;
  /** the chat turn the safety net opened it in (none when the agent opened it) */
  turn?: string;
  /** moved: `<agent key>#<its id there>` */
  moved?: string;
  /** auto closed it (its turn ended with the subs done): waits in 확인 필요 until the user opens it */
  check?: boolean;
  created: number;
  updated: number;
};
/** agent_tasks.rs `TaskFile`: one agent's tasks */
export type AgentTaskFile = { agent: string; mains: AgentMain[]; unreadable?: boolean };
/** A main on the board: its project and its agent (the agent's key: a worktree path, or `<folder>|<slug>`). */
export type MainRow = AgentMain & { root: string; agent: string; key: string };

/** Every project's mains as one list, the latest change first. */
export function mainRows(lists: ReadonlyArray<{ root: string; files: readonly AgentTaskFile[] }>): MainRow[] {
  const out: MainRow[] = [];
  // a moved one is on the board where it went
  for (const l of lists) for (const f of l.files) for (const m of f.mains) if (m.status !== "moved") out.push({ ...m, root: l.root, agent: f.agent, key: `${f.agent}#${m.id}` });
  return out.sort((a, b) => b.updated - a.updated);
}

/** The project's tasks with no agent yet (agent_tasks.rs `INBOX`): the user's 새 작업 left for later. */
export const INBOX = "_inbox";

/** A moved main's new place (`<agent key>#<id>`). */
export function movedTo(m: Pick<AgentMain, "moved">): { agent: string; id: number } | null {
  const at = m.moved?.lastIndexOf("#") ?? -1;
  if (!m.moved || at < 0) return null;
  return { agent: m.moved.slice(0, at), id: Number(m.moved.slice(at + 1)) };
}

/** A 작업 started on an agent other than its own: the message that hands it over (already its task `id` there). */
export function mainPrompt(m: Pick<AgentMain, "title" | "now" | "subs" | "doneWhen" | "issue">, id: number): string {
  const parts = [`작업 ${id}: ${m.title.trim()}`];
  if (m.now.trim()) parts.push(m.now.trim());
  const left = m.subs.filter((s) => !s.done);
  if (left.length) parts.push(["세부:", ...left.map((s) => `- ${s.line}`)].join("\n"));
  if (m.doneWhen.trim()) parts.push(`완료 기준: ${m.doneWhen.trim()}`);
  if (m.issue) parts.push(`이슈: ${m.issue}`);
  parts.push(`이 작업을 지금 시작해 주세요. 이미 내 작업 ${id}로 열려 있으니 새 작업을 열지 말고, 세부를 끝낼 때마다 maestro task done --id ${id}.N 으로 표시해요.`);
  return parts.join("\n\n");
}

/**
 * The 시작 button's message to the agent that has the 작업 (and auto's, agent_tasks.rs `start_prompt`): its first line
 * the chat draws as a quiet line, the rest what the task is, so the agent doesn't take it for another it talked about.
 */
export function startPrompt(m: Pick<AgentMain, "id" | "title" | "subs">): string {
  const left = m.subs.filter((s) => !s.done);
  return [`작업 ${m.id} 시작해 주세요.`, "", m.title.trim(), ...(left.length ? ["세부:", ...left.map((s) => `- ${s.line}`)] : [])].join("\n");
}

/** A started 작업's branch: `task-N`, else `task-N-2`, `-3`… */
export function mainBranch(branches: Branch[] | null, n: number): string {
  const base = `task-${n}`;
  const taken = (name: string) => !!branches?.some((b) => b.name === name);
  if (!taken(base)) return base;
  let i = 2;
  while (taken(`${base}-${i}`)) i++;
  return `${base}-${i}`;
}

/** The agent's folder: a same-folder agent's key is `<folder>|<slug>`. */
export const agentFolder = (agent: string): string => agent.split("|")[0];

/** "세부 2/3", or nothing without subs. */
export const subsWord = (m: Pick<AgentMain, "subs">): string => (m.subs.length ? `세부 ${m.subs.filter((s) => s.done).length}/${m.subs.length}` : "");

const issueKey = (url: string) => url.trim().replace(/\/+$/, "").toLowerCase();

/** The main an issue is linked to (shared as, or handed over with): the latest one not cancelled, else the latest. */
export function mainOfIssue(files: readonly AgentTaskFile[], url: string): MainRow | undefined {
  const k = issueKey(url);
  const all = mainRows([{ root: "", files }]).filter((m) => m.issue && issueKey(m.issue) === k);
  return all.find((m) => m.status !== "cancelled") ?? all[0];
}

/** An issue row's line for its linked main: where the agent's task stands and how many of its subs are done. */
export const mainWord = (m: Pick<AgentMain, "status" | "subs">): string =>
  [({ todo: "할 일", open: "진행 중", done: "완료", cancelled: "취소", moved: "넘김" } as const)[m.status], subsWord(m)].filter(Boolean).join(" · ");

/** What GitHub says of a main's linked issue and its worktree's PR. */
export type MainGh = { issueState?: string; pr?: TaskPr; prMergedAt?: number };

/**
 * Where a main stands. In order: cancelled or done → 완료; its issue closed → 완료; its worktree's PR merged after it
 * began → 완료; not started → 할 일; then by its agent: waits on the user → 확인 필요; works → 진행 중; answered while
 * unseen, resting or off → 확인 필요 (the result is the user's to look at).
 */
export function mainTurn(m: Pick<AgentMain, "status" | "created"> & { ask?: boolean; check?: boolean }, look: AgentLook | null, gh: MainGh = {}): TaskTurn {
  if (m.status === "cancelled") return { turn: "done", word: "취소", tone: "muted", act: "none" };
  if (m.status === "moved") return { turn: "done", word: "넘김", tone: "muted", act: "none" };
  // closed by auto, not looked at yet
  if (m.status === "done" && m.check) return { turn: "mine", word: "결과 확인", tone: "ok", act: "open" };
  if (m.status === "done") return { turn: "done", word: "완료", tone: "ok", act: "none" };
  if (gh.issueState && gh.issueState !== "OPEN") return { turn: "done", word: "이슈 닫힘", tone: "ok", act: "none" };
  const ref = gh.pr ? `PR #${gh.pr.number}` : undefined;
  if (gh.pr?.state === "MERGED" && (gh.prMergedAt ?? Infinity) >= m.created) return { turn: "done", word: "PR 병합됨", tone: "ok", detail: ref, act: "none" };
  // proposed: whether to keep it on the list is the user's to say
  if (m.status === "todo" && m.ask) return { turn: "mine", word: "제안", tone: "warn", act: "answer" };
  if (m.status === "todo") return { turn: "todo", word: "", tone: "muted", act: "open" };
  if (look?.wait) return { turn: "mine", word: look.wait.word, tone: "warn", detail: look.wait.text, act: "answer" };
  if (look?.glyph === "running") return { turn: "doing", word: "작업 중", tone: "accent", detail: ref, act: "open" };
  if (look?.glyph === "unread") return { turn: "mine", word: "새 응답", tone: "accent", detail: ref, act: "open" };
  return { turn: "mine", word: "결과 확인", tone: "ok", detail: ref, act: "open" };
}

/** A linked issue's number and repo from its URL ("https://github.com/o/r/issues/87" → "#87"). */
export const issueRef = (url: string): string => {
  const m = /\/issues\/(\d+)/.exec(url);
  return m ? `#${m[1]}` : url;
};
