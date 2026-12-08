// The 작업 board's pure parts (src/tasksModel.ts). Run: `npm test`.
import { deepStrictEqual, equal, ok } from "node:assert/strict";
import { ago, boardRows, issueBranch, newIssueUrl, repoName, stateWord, subParts, taskName, taskPrompt, type TaskRow } from "../src/tasksModel.ts";
import type { Branch } from "../src/types.ts";

const row = (number: number, updatedAt: string, url = `https://github.com/o/r/issues/${number}`): TaskRow => ({
  number,
  title: `t${number}`,
  url,
  state: "OPEN",
  author: "a",
  labels: [],
  assignees: [],
  updatedAt,
  isDraft: false,
  headRefName: "",
});

// boardRows: every project's rows, newest change first, one remote read twice once
const rows = boardRows([
  { root: "C:/a", slug: "o/r", rows: [row(1, "2026-12-01T00:00:00Z"), row(3, "2026-12-08T00:00:00Z")] },
  { root: "C:/b", slug: "o/r", rows: [row(3, "2026-12-08T00:00:00Z")] },
  { root: "C:/c", slug: "o/s", rows: [row(2, "2026-12-05T00:00:00Z", "https://github.com/o/s/issues/2")] },
]);
deepStrictEqual(rows.map((r) => `${r.slug}#${r.number}`), ["o/r#3", "o/s#2", "o/r#1"]);
equal(rows[0].root, "C:/a", "the first project that listed it keeps it");
deepStrictEqual(boardRows([]), []);

equal(repoName("maestro-IADE/maestro"), "maestro");
equal(repoName("ghe.io/o/r"), "r");

// issueBranch: issue-N, else the next free suffix (remote-only names count)
const br = (name: string, remote = false): Branch => ({ name, remote, inUse: false });
equal(issueBranch(null, 78), "issue-78");
equal(issueBranch([br("main"), br("issue-7")], 78), "issue-78", "another issue's branch isn't this one");
equal(issueBranch([br("issue-78"), br("issue-78-2", true)], 78), "issue-78-3");

// taskName: "#N title", cut at 40
equal(taskName({ number: 78, title: " Tasks screen " }), "#78 Tasks screen");
const long = taskName({ number: 1, title: "x".repeat(60) });
equal(long.length, 40);
ok(long.endsWith("…"));

// taskPrompt: what, where, title, URL, body, the ask
const p = taskPrompt("issue", { number: 78, title: "Tasks", body: "## Now\nbody", url: "https://github.com/o/r/issues/78", headRefName: "", cross: false }, "o/r");
equal(p.split("\n")[0], "GitHub 이슈 o/r#78: Tasks");
ok(p.includes("https://github.com/o/r/issues/78") && p.includes("## Now\nbody") && p.endsWith("이 이슈를 해결해 주세요."));
const q = taskPrompt("pr", { number: 80, title: "Mac", body: "  ", url: "u", headRefName: "feat/mac", cross: false }, "o/r");
ok(q.startsWith("GitHub PR o/r#80: Mac") && q.includes("(본문 없음)") && q.endsWith("이 PR의 브랜치에서 작업해 주세요."));

// ago
const now = Date.parse("2026-12-08T12:00:00Z");
equal(ago("2026-12-08T11:59:40Z", now), "방금");
equal(ago("2026-12-08T11:55:00Z", now), "5분 전");
equal(ago("2026-12-08T09:00:00Z", now), "3시간 전");
equal(ago("2026-12-06T12:00:00Z", now), "2일 전");
equal(ago("2026-08-01T12:00:00Z", now), "4달 전");
equal(ago("2025-11-01T12:00:00Z", now), "1년 전");
equal(ago("2026-12-09T00:00:00Z", now), "방금", "a clock ahead of ours");
equal(ago("", now), "");

// stateWord
equal(stateWord({ state: "OPEN", isDraft: false }), "열림");
equal(stateWord({ state: "OPEN", isDraft: true }), "초안");
equal(stateWord({ state: "CLOSED", isDraft: false }), "닫힘");
equal(stateWord({ state: "MERGED", isDraft: false }), "병합됨");

// newIssueUrl
equal(newIssueUrl("o/r"), "https://github.com/o/r/issues/new");
equal(newIssueUrl("ghe.example.com/o/r"), "https://ghe.example.com/o/r/issues/new");

// subParts: the second line says what each part is; an open row shows no state word
const sub = (r: Partial<TaskRow> & { slug: string }) => subParts({ ...row(78, "2026-12-08T11:00:00Z"), ...r }, now).map((p) => p.text);
deepStrictEqual(sub({ slug: "o/maestro", author: "ann" }), ["#78", "maestro", "ann 작성", "1시간 전 바뀜"]);
deepStrictEqual(sub({ slug: "o/r", author: "", assignees: ["bo", "cy"], state: "MERGED" }), ["#78", "r", "담당 bo, cy", "1시간 전 바뀜", "병합됨"]);
deepStrictEqual(sub({ slug: "o/r", isDraft: true, updatedAt: "" }), ["#78", "r", "a 작성", "초안"]);

console.log("tasks-check: ok");
