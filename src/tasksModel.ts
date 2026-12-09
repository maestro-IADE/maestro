// The 작업 board's pure parts (TasksBoard.tsx; docs/features/ui/tasks-board.md): the rows of several projects as one
// list, the branch and the first message a started issue or PR gets, and how long ago a row changed. No React, no
// store, no Tauri: scripts/tasks-check.ts tests them. Only `import type` here (Node runs the tests without a bundler).
import type { Branch } from "./types";

export type TaskKind = "issue" | "pr";
export type TaskState = "open" | "closed" | "all";
export type TaskQuery = { kind: TaskKind; state: TaskState; mine: boolean; search: string };
export type TaskLabel = { name: string; color: string };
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
