// The 작업 board's pure parts (src/tasksModel.ts). Run: `npm test`.
import { deepStrictEqual, equal, ok } from "node:assert/strict";
import { ago, agentFolder, issueRef, mainBranch, mainPrompt, startPrompt, movedTo, mainOfIssue, mainRows, mainTurn, mainWord, subsWord, TURNS, boardRows, bundlePrompt, handOffStart, filterChips, parseQuery, queryText, filterStates, isIssueBranch, issueBranch, leadPrompt, mergeLabels, migrateQuery, newIssueUrl, peopleOf, pickAll, prsBySlug, repoName, stateWord, subParts, taskName, taskPr, taskPrompt, taskWorktree, turnOf, type AgentMain, type BoardRow, type TaskPr, type TaskRow, type TaskWt } from "../src/tasksModel.ts";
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

// isIssueBranch: issue-N and its -2… suffixes, not issue-N0 or another issue
ok(isIssueBranch("issue-78", 78) && isIssueBranch("issue-78-2", 78));
ok(!isIssueBranch("issue-780", 78) && !isIssueBranch("issue-7", 78) && !isIssueBranch("feat/issue-78", 78));

// prsBySlug: the first list of a repo keeps it
const pr = (number: number, headRefName: string, state = "OPEN", ci: TaskPr["ci"] = "success", isDraft = false): TaskPr => ({ number, url: `u${number}`, state, isDraft, headRefName, ci, failed: ci === "failure" ? ["test"] : [] });
deepStrictEqual(Object.keys(prsBySlug([{ slug: "o/r", prs: [pr(1, "a")] }, { slug: "o/r", prs: [] }, { slug: "", prs: [] }])), ["o/r"]);
equal(prsBySlug([{ slug: "o/r", prs: [pr(1, "a")] }, { slug: "o/r", prs: [] }])["o/r"].length, 1);

// taskWorktree: by its URL in the description, else by branch in the same repo; never a Lead or a closed worker
const br78: BoardRow = { ...row(78, "2026-12-08T00:00:00Z"), root: "C:/a", slug: "o/r" };
const wt = (p: Partial<TaskWt>): TaskWt => ({ root: "C:/a", path: "C:/a/w", branch: "x", isMaestro: false, closed: false, ...p });
const slugOf = (root: string) => ({ "C:/a": "o/r", "C:/b": "o/r", "C:/c": "o/s" })[root];
equal(taskWorktree(br78, "issue", [wt({ branch: "issue-78" })], slugOf)?.branch, "issue-78");
equal(taskWorktree(br78, "issue", [wt({ root: "C:/b", path: "C:/b/w", branch: "issue-78-2" })], slugOf)?.path, "C:/b/w", "another project of the same repo");
equal(taskWorktree(br78, "issue", [wt({ root: "C:/c", branch: "issue-78" })], slugOf), undefined, "issue-78 of another repo");
equal(taskWorktree(br78, "issue", [wt({ branch: "feat/x", description: br78.url })], slugOf)?.branch, "feat/x", "a Lead's worker found by its description");
equal(taskWorktree(br78, "issue", [wt({ branch: "issue-78", isMaestro: true }), wt({ branch: "issue-78", closed: true })], slugOf), undefined);
equal(taskWorktree(br78, "issue", [wt({ path: "p1", branch: "issue-78" }), wt({ path: "p2", branch: "issue-78", adapterId: "pi" })], slugOf)?.path, "p2", "one with an agent first");
const prRow: BoardRow = { ...br78, number: 80, headRefName: "feat/mac", url: "pr80" };
equal(taskWorktree(prRow, "pr", [wt({ branch: "feat/mac" })], slugOf)?.branch, "feat/mac");
equal(taskWorktree({ ...prRow, headRefName: "" }, "pr", [wt({ branch: "" })], slugOf), undefined);

// taskPr: a PR row's own; an issue's on its worktree's branch, else any issue-N branch, an open one first
const prs = [pr(90, "issue-78", "CLOSED"), pr(91, "issue-78-2"), pr(92, "feat/mac")];
equal(taskPr(br78, "issue", undefined, prs)?.number, 91);
equal(taskPr(br78, "issue", { branch: "issue-78" }, prs)?.number, 90);
equal(taskPr(br78, "issue", { branch: "elsewhere" }, prs), undefined);
equal(taskPr({ number: 92 }, "pr", undefined, prs)?.number, 92);

// turnOf: whose move it is
const open = { state: "OPEN" };
const t = (look: Parameters<typeof turnOf>[2], p?: TaskPr, w = true) => turnOf(open, w, look, p);
deepStrictEqual([turnOf({ state: "CLOSED" }, false, null, undefined).turn, turnOf({ state: "MERGED" }, false, null, undefined).word], ["done", "병합됨"]);
deepStrictEqual(t({ glyph: "waiting", wait: { word: "질문 대기", text: "캐시할까요?" } }, pr(1, "b", "OPEN", "failure")), { turn: "mine", word: "질문 대기", tone: "warn", detail: "캐시할까요?", act: "answer" }, "a question before a failed CI");
deepStrictEqual(t({ glyph: "running" }, pr(1, "b", "OPEN", "failure")), { turn: "mine", word: "CI 실패", tone: "err", detail: "PR #1 · test", act: "open" });
equal(t(null, pr(1, "b", "OPEN", "failure"), false).act, "pr", "no agent: the PR itself");
equal(t({ glyph: "running" }).turn, "doing");
deepStrictEqual([t({ glyph: "unread" }).turn, t({ glyph: "unread" }).word], ["mine", "새 응답"]);
deepStrictEqual([t({ glyph: "idle" }, pr(1, "b", "OPEN", "pending")).turn, t({ glyph: "idle" }, pr(1, "b", "OPEN", "pending")).word], ["doing", "CI 도는 중"]);
equal(t({ glyph: "idle" }, pr(1, "b", "OPEN", "success", true)).word, "초안 PR");
deepStrictEqual([t({ glyph: "idle" }, pr(1, "b")).turn, t({ glyph: "idle" }, pr(1, "b")).word, t({ glyph: "idle" }, pr(1, "b")).act], ["mine", "리뷰할 PR", "pr"]);
deepStrictEqual([t({ glyph: "off" }, pr(1, "b", "MERGED")).turn, t({ glyph: "off" }, pr(1, "b", "MERGED")).word], ["done", "PR 병합됨"]);
deepStrictEqual([t({ glyph: "idle" }).turn, t({ glyph: "idle" }).word, t({ glyph: "off" }).word], ["doing", "쉬는 중", "꺼짐"]);
deepStrictEqual(t(null, undefined, false), { turn: "todo", word: "", tone: "muted", act: "start" });
equal(t(null, pr(1, "b", "CLOSED"), false).turn, "todo", "a closed PR without an agent: nobody's yet");

// leadPrompt: the issues, and how the board will find the workers
const lp = leadPrompt("o/r", [{ number: 54, title: " Browser ", url: "https://github.com/o/r/issues/54" }, { number: 55, title: "Terminals", url: "u55" }]);
ok(lp.startsWith("GitHub 이슈 2개를 맡아 주세요 (o/r):\n- #54 Browser (https://github.com/o/r/issues/54)\n- #55 Terminals (u55)"));
ok(lp.includes("`issue-<번호>`") && lp.includes("--description") && lp.includes("gh issue view <번호> -R o/r"));

// leadPrompt names the labels the issues were picked by
ok(leadPrompt("o/r", [{ number: 1, title: "a", url: "u1" }], ["agents"]).startsWith("GitHub 이슈 1개를 맡아 주세요 (o/r, 라벨 agents):"));

// filters: what differs from the defaults, in menu order; 병합됨 only for PRs
const fq = { kind: "issue" as const, state: "open" as const, author: "", assignee: "", labels: [] as string[] };
deepStrictEqual(filterChips(fq), []);
deepStrictEqual(
  filterChips({ ...fq, state: "closed", author: "@me", labels: ["bug", "ui"], assignee: "bo" }).map((c) => `${c.label}:${c.value}`),
  ["상태:닫힘", "작성자:나", "라벨:bug", "라벨:ui", "담당자:bo"],
);
deepStrictEqual(filterChips({ ...fq, state: "merged" }), [], "an issue list reads merged as open");
deepStrictEqual(filterChips({ ...fq, kind: "pr", state: "merged" }).map((c) => c.value), ["병합됨"]);
deepStrictEqual(filterStates("issue").map(([id]) => id), ["open", "closed", "all"]);
deepStrictEqual(filterStates("pr").map(([id]) => id), ["open", "closed", "merged", "all"]);

// peopleOf: 나 first, then everyone seen, plus the chosen one
const people = [{ author: "zed", assignees: ["bo"] }, { author: "ann", assignees: [] }, { author: "zed", assignees: ["ann", "bo"] }];
deepStrictEqual(peopleOf(people, "author"), ["@me", "ann", "zed"]);
deepStrictEqual(peopleOf(people, "assignee", "cy"), ["@me", "ann", "bo", "cy"]);

// mergeLabels: one per name across repos, by name
deepStrictEqual(mergeLabels([[{ name: "bug", color: "d73a4a" }, { name: "UI", color: "1" }], [{ name: "Bug", color: "x" }, { name: "agents", color: "2" }]]).map((l) => `${l.name}#${l.color}`), ["agents#2", "bug#d73a4a", "UI#1"]);

// migrateQuery: 내 담당 becomes assigned to me
deepStrictEqual(migrateQuery({ kind: "issue", mine: true }), { kind: "issue", assignee: "@me" });
deepStrictEqual(migrateQuery({ kind: "issue", mine: false, assignee: "" }), { kind: "issue", assignee: "" });

// pickAll: all of them, or none when all were; the rest untouched
deepStrictEqual([...pickAll(new Set(["x"]), ["a", "b"])].sort(), ["a", "b", "x"]);
deepStrictEqual([...pickAll(new Set(["a", "b", "x"]), ["a", "b"])], ["x"]);
deepStrictEqual([...pickAll(new Set(["a"]), ["a", "b"])].sort(), ["a", "b"]);
deepStrictEqual([...pickAll(new Set(), [])], []);

// the search box is the filters: read and written back
deepStrictEqual(parseQuery('is:open author:@me label:bug label:"area: ui" assignee:bo 캐시 no:milestone'), { state: "open", author: "@me", assignee: "bo", labels: ["bug", "area: ui"], search: "캐시 no:milestone" });
deepStrictEqual(parseQuery(""), { state: "all", author: "", assignee: "", labels: [], search: "" }, "no is: word: every state");
deepStrictEqual(parseQuery("IS:Closed is:pr label:bug label:bug"), { state: "closed", author: "", assignee: "", labels: ["bug"], search: "", kind: "pr" });
equal(parseQuery("is:blocked author:").search, "is:blocked author:", "what isn't a filter goes to GitHub as is");
equal(queryText({ state: "open", author: "@me", assignee: "", labels: ["bug", "area: ui"], search: " 캐시 " }), 'is:open author:@me label:bug label:"area: ui" 캐시');
equal(queryText({ state: "all", author: "", assignee: "", labels: [], search: "" }), "");
const round = 'is:merged label:"good first issue" assignee:ann x';
equal(queryText(parseQuery(round)), round);

// 맡기기: one task to a new agent; several issues split by the project folder's agent, else a new agent each; a
// PR its branch's agent has already goes back to that agent
deepStrictEqual(handOffStart("issue", 1, "C:/p"), { to: "new", how: "self", agent: "C:/p" });
deepStrictEqual(handOffStart("issue", 3, "C:/p"), { to: "agent", how: "split", agent: "C:/p" });
deepStrictEqual(handOffStart("issue", 3, undefined), { to: "new", how: "self", agent: "" });
deepStrictEqual(handOffStart("pr", 2, "C:/p"), { to: "new", how: "self", agent: "C:/p" });
deepStrictEqual(handOffStart("pr", 1, "C:/p", "C:/p/.wt/x"), { to: "agent", how: "self", agent: "C:/p/.wt/x" });
// one agent, several tasks: each message in full, one after another
const dA = { number: 1, title: "A", body: "a", url: "u1", headRefName: "", cross: false };
const dB = { number: 2, title: "B", body: "", url: "u2", headRefName: "", cross: false };
equal(bundlePrompt("issue", [dA], "o/r"), taskPrompt("issue", dA, "o/r"));
const both = bundlePrompt("issue", [dA, dB], "o/r");
ok(both.startsWith("GitHub 이슈 2개를 맡아 주세요. 한 브랜치에서 차례로 해 주세요.\n\n---\n\n"));
ok(both.includes(taskPrompt("issue", dA, "o/r")) && both.endsWith(taskPrompt("issue", dB, "o/r")));

// 작업: the groups, the user's turn first
deepStrictEqual(TURNS.map(([, l]) => l), ["확인 필요", "진행 중", "할 일", "완료"]);
const main = (id: number, status: AgentMain["status"], updated: number, subs: Array<[string, boolean]> = []): AgentMain => ({
  id,
  title: `m${id}`,
  status,
  subs: subs.map(([line, done], i) => ({ id: i + 1, line, done, result: "" })),
  now: "",
  doneWhen: "",
  issue: "",
  results: [],
  created: 10,
  updated,
});
// mainRows: every agent's mains, latest change first, each keyed by its agent and number
const mr = mainRows([
  { root: "C:/p", files: [{ agent: "C:/p/.wt/a", mains: [main(1, "done", 5), main(2, "open", 30)] }] },
  { root: "C:/q", files: [{ agent: "C:/q|h1", mains: [main(1, "todo", 20)] }] },
]);
deepStrictEqual(mr.map((m) => m.key), ["C:/p/.wt/a#2", "C:/q|h1#1", "C:/p/.wt/a#1"]);
equal(agentFolder("C:/q|h1"), "C:/q");
equal(subsWord(main(1, "open", 1, [["a", true], ["b", false]])), "세부 1/2");
equal(subsWord(main(1, "open", 1)), "");
equal(issueRef("https://github.com/o/r/issues/87"), "#87");
// an issue row's linked main: by its URL (case, a trailing slash), the latest not cancelled first
{
  const u = "https://github.com/o/r/issues/87";
  const m = (id: number, status: "open" | "done" | "cancelled", at: number, issue: string) => ({ ...main(id, status, at, [["a", true], ["b", false]]), issue });
  const files = [{ agent: "C:/p/.wt/a", mains: [m(1, "cancelled", 30, u), m(2, "open", 10, "HTTPS://github.com/o/r/issues/87/"), m(3, "done", 40, "https://github.com/o/r/issues/8")] }];
  equal(mainOfIssue(files, u)?.id, 2);
  equal(mainOfIssue(files, "https://github.com/o/r/issues/9"), undefined);
  equal(mainWord(m(2, "open", 1, u)), "진행 중 · 세부 1/2");
}
// mainTurn: done and cancelled, then GitHub, then not started, then by the agent
const look = (glyph: "waiting" | "running" | "unread" | "idle" | "off" | "none", wait?: string) => ({ glyph, ...(wait ? { wait: { word: wait } } : {}) });
equal(mainTurn(main(1, "cancelled", 1), look("running")).word, "취소");
equal(mainTurn(main(1, "done", 1), null).turn, "done");
// a proposed task waits on the user (확인 필요), not in 할 일
deepStrictEqual([mainTurn({ ...main(1, "todo", 1), ask: true }, look("idle")).turn, mainTurn({ ...main(1, "todo", 1), ask: true }, look("idle")).word], ["mine", "제안"]);
equal(mainTurn(main(1, "todo", 1), look("idle")).turn, "todo");
equal(mainTurn(main(1, "open", 1), look("running"), { issueState: "CLOSED" }).word, "이슈 닫힘");
const merged: TaskPr = { number: 4, url: "u", state: "MERGED", isDraft: false, headRefName: "b", ci: "none", failed: [] };
equal(mainTurn(main(1, "open", 1), look("idle"), { pr: merged, prMergedAt: 50 }).turn, "done");
// a PR merged before the task began isn't this task's
equal(mainTurn(main(1, "open", 1), look("idle"), { pr: merged, prMergedAt: 5 }).turn, "mine");
equal(mainTurn(main(1, "todo", 1), look("running")).turn, "todo");
deepStrictEqual(mainTurn(main(1, "open", 1), look("waiting", "승인 대기")), { turn: "mine", word: "승인 대기", tone: "warn", detail: undefined, act: "answer" });
equal(mainTurn(main(1, "open", 1), look("running")).turn, "doing");
equal(mainTurn(main(1, "open", 1), look("unread")).word, "새 응답");
equal(mainTurn(main(1, "open", 1), look("idle")).word, "결과 확인");
equal(mainTurn(main(1, "open", 1), null).turn, "mine");

// a 작업 moved to another agent: off this board (it shows where it went), its new place read back
const moved = { ...main(3, "todo", 1), status: "moved" as const, moved: "C:/w/a|b#7" };
equal(mainRows([{ root: "r", files: [{ agent: "a", mains: [main(1, "open", 1), moved] }] }]).length, 1);
deepStrictEqual(movedTo(moved), { agent: "C:/w/a|b", id: 7 });
// closed by auto, not looked at yet: 확인 필요 as 결과 확인; looked at: 완료
equal(mainTurn({ ...main(4, "done", 1), check: true }, null).word, "결과 확인");
equal(mainTurn({ ...main(4, "done", 1), check: true }, null).turn, "mine");
equal(mainTurn(main(4, "done", 1), null).turn, "done");
// the 시작 message: the task under its first line, only the subs left
equal(startPrompt({ id: 3, title: "README 다듬기", subs: [{ id: 1, line: "표 정리", done: true }, { id: 2, line: "예시 추가", done: false }] } as any), "작업 3 시작해 주세요.\n\nREADME 다듬기\n세부:\n- 예시 추가");
equal(movedTo(main(1, "open", 1)), null);
equal(mainTurn(moved, null).word, "넘김");
// handed over: its title, what and why, the subs left, and "it's already your task N"
const handed = mainPrompt({ title: "색 정하기", now: "버튼 색이 제각각", subs: [{ id: 1, line: "주 버튼", done: true, result: "" }, { id: 2, line: "보조 버튼", done: false, result: "" }], doneWhen: "", issue: "" }, 4);
ok(handed.startsWith("작업 4: 색 정하기\n\n버튼 색이 제각각\n\n세부:\n- 보조 버튼"));
ok(handed.includes("이미 내 작업 4로 열려 있으니"));
equal(mainBranch([{ name: "task-3" } as Branch], 3), "task-3-2");

console.log("tasks-check: ok");
