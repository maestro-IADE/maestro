// The sidebar's pure parts (src/sidebarModel.ts): worktree cards in order and indent with their agents, which agents
// the list shows, a several-agent card's lane, the second line's priority, and the order Ctrl+Shift+↑/↓ walks.
// Run: `npm test`.
import { deepStrictEqual, equal } from "node:assert/strict";
import { agentKey, blockRepos, cardRows, cardStatus, childCount, flatAgentOrder, isListed, rowsAbove, sidebarBlocks, MAX_DEPTH, reasonText, rowMeta, stepPath, subtree, visibleRows } from "../src/sidebarModel.ts";
import { attentionItems } from "../src/attention.ts";
import type { Approval, MergeRequest, TuiWait } from "../src/types.ts";

// what waits for the user, as the store holds it, turned into the 확인할 일 list the rows read
type WaitCtx = { approvals: Approval[]; tuiWaits: TuiWait[]; trustWaits?: string[]; merges: MergeRequest[] };
const items = (c: WaitCtx) => attentionItems({ trustWaits: [], ...c, prs: [], worktrees: [], repos: [] });

type W = { root: string; path: string; isMaestro: boolean; workers: string[]; adapterId?: string; external?: boolean };
const wt = (path: string, o: Partial<W> = {}): W => ({ root: "R", path, isMaestro: false, workers: [], adapterId: "claude-code", ...o });
const none: WaitCtx = { approvals: [], tuiWaits: [], merges: [] };
const approval = (worktreePath: string, toolName = "Bash") => ({ id: 1, worktreePath, toolName, toolInput: {}, canAlways: false }) as Approval;
const tui = (worktreePath: string) => ({ worktreePath, source: "cli" }) as TuiWait;
const merge = (maestroPath: string, workerPath: string, id = 1) => ({ id, root: "R", maestroPath, workerPath, workerName: workerPath, branch: "b", base: "main", fileCount: 1, verified: null }) as MergeRequest;

// a: the hierarchy (Maestro → w1 → w2 → w3 → w4), an agent nobody leads with a worker, listed out of order
const wts = [
  wt("C:\\p\\solo"),
  wt("C:\\p\\w3", { workers: ["C:\\p\\w4"] }),
  wt("C:\\p\\w1", { workers: ["c:/p/w2/"] }), // another spelling of the same folder
  wt("C:\\p\\w4"),
  wt("C:\\p\\solo-kid"),
  wt("C:\\p", { isMaestro: true, workers: ["C:\\p\\w1"] }),
  wt("C:\\p\\w2", { workers: ["C:\\p\\w3"] }),
];
wts[0].workers = ["C:\\p\\solo-kid"];
const rows = cardRows(wts);
deepStrictEqual(rows.map((r) => r.primary!.path), ["C:\\p", "C:\\p\\w1", "C:\\p\\w2", "C:\\p\\w3", "C:\\p\\w4", "C:\\p\\solo", "C:\\p\\solo-kid"], "the Maestro first, its workers depth first, then the rest");
deepStrictEqual(rows.map((r) => r.depth), [0, 1, 2, 3, 4, 0, 1]);
equal(MAX_DEPTH, 3);
deepStrictEqual(rows.map((r) => r.shown), [0, 1, 2, 3, 3, 0, 1], "drawn no deeper than three levels");
deepStrictEqual(rows.map((r) => r.loose), [false, false, false, false, false, true, true], "independent agents (and their workers) after the Maestro's tree");
deepStrictEqual(rows.map((r) => r.agents.length), [1, 1, 1, 1, 1, 1, 1], "one agent a folder: one card an agent, as the list was before cards");
equal(rows[1].key, "c:/p/w1");

// a1: a folder's agents share its card (the first agent first); the worktree an agent made hangs under that agent's card
const hereWts = [wt("C:/p", { isMaestro: true, workers: ["C:/p/w1", "C:/p|리뷰"] }), wt("C:/p/w1", { workers: ["C:/p/w1|테스트"] }), wt("C:/p/w1|테스트"), wt("C:/p|리뷰")];
const here = cardRows(hereWts);
deepStrictEqual(here.map((c) => [c.folder, c.depth, c.agents.map((a) => a.path)]), [["C:/p", 0, ["C:/p", "C:/p|리뷰"]], ["C:/p/w1", 1, ["C:/p/w1", "C:/p/w1|테스트"]]]);
equal(here[1].key, agentKey("C:\\p\\w1\\"), "a fold saved for a worktree's first agent is its worktree's fold");
// an agent a person added (in nobody's workers) joins its folder's card, after the first agent, however the list is ordered or spelled
const peer = cardRows([wt("c:/P/w1|Codex"), wt("C:\\p\\w1")]);
deepStrictEqual(peer.map((c) => [c.key, c.folder, c.primary?.path, c.agents.map((a) => a.path)]), [["c:/p/w1", "C:\\p\\w1", "C:\\p\\w1", ["C:\\p\\w1", "c:/P/w1|Codex"]]]);
// only added agents listed (their first agent isn't): still one card, with no first agent
const orphan = cardRows([wt("C:/p|리뷰")]);
deepStrictEqual([orphan.length, orphan[0].folder, orphan[0].primary, orphan[0].agents.length], [1, "C:/p", undefined, 1]);
// a worktree made by an added agent hangs under that agent's folder, also while that agent is off the list
const made = [wt("C:/p", { isMaestro: true, workers: ["C:/p|리뷰"] }), wt("C:/p|리뷰", { workers: ["C:/p/w9"] }), wt("C:/p/w9")];
deepStrictEqual(cardRows(made).map((c) => [c.key, c.depth, c.agents.length]), [["c:/p", 0, 2], ["c:/p/w9", 1, 1]]);
deepStrictEqual(cardRows(made, (w) => w.path !== "C:/p|리뷰").map((c) => [c.key, c.depth, c.agents.length]), [["c:/p", 0, 1], ["c:/p/w9", 1, 1]], "a hidden agent leaves the card as one agent and keeps its worktrees under it");
// a folder with nothing listed is left out; what hangs under it moves up to its place
deepStrictEqual(cardRows([wt("a", { workers: ["b"] }), wt("b", { workers: ["c"] }), wt("c")], (w) => w.path !== "b").map((c) => [c.key, c.depth]), [["a", 0], ["c", 1]]);

// a2: a worktree's subtree, the worktrees right under it (the count chip), and folding one away
deepStrictEqual(subtree(rows, 1).map((r) => r.primary!.path), ["C:\\p\\w2", "C:\\p\\w3", "C:\\p\\w4"], "w1's workers and theirs, not the agents after them");
deepStrictEqual(subtree(rows, 4), [], "the last of a branch has none");
deepStrictEqual(subtree(rows, 5).map((r) => r.primary!.path), ["C:\\p\\solo-kid"]);
deepStrictEqual(rows.map((_, i) => childCount(rows, i)), [1, 1, 1, 1, 0, 1, 0], "one level down only");
deepStrictEqual(visibleRows(rows, []).length, rows.length, "nothing folded");
deepStrictEqual(visibleRows(rows, [agentKey("C:\\p\\w1\\")]).map((r) => r.primary!.path), ["C:\\p", "C:\\p\\w1", "C:\\p\\solo", "C:\\p\\solo-kid"], "w1 folded: its whole subtree goes, the next tree stays");
deepStrictEqual(visibleRows(rows, [agentKey("C:\\p\\w3"), agentKey("C:\\p")]).map((r) => r.primary!.path), ["C:\\p", "C:\\p\\solo", "C:\\p\\solo-kid"], "a fold inside a folded one changes nothing");
deepStrictEqual(visibleRows(rows, [agentKey("C:\\p\\w4")]).length, rows.length, "an agent with no workers folds nothing");
deepStrictEqual(visibleRows(here, [agentKey("C:\\p\\")]).map((c) => c.key), ["c:/p"], "a folded worktree keeps its own agents; the worktrees under it go");
deepStrictEqual(here.map((_, i) => childCount(here, i)), [1, 0], "the chip counts worktrees, not the agents inside");
// an agent coming on screen unfolds what it hangs under: its leads up to the top, not their other branches
deepStrictEqual(rowsAbove(rows, "c:/p/w3").map((r) => r.primary!.path), ["C:\\p", "C:\\p\\w1", "C:\\p\\w2"], "w3: p, w1, w2");
deepStrictEqual(rowsAbove(rows, "C:\\p\\solo-kid").map((r) => r.primary!.path), ["C:\\p\\solo"], "solo-kid: only solo");
deepStrictEqual(rowsAbove(rows, "C:\\p"), [], "a top row hangs under nothing");
deepStrictEqual(rowsAbove(rows, "C:\\elsewhere"), [], "not on the list: nothing");

// b: no Maestro → no 독립 에이전트 subhead; a broken (cyclic) link still lists every agent once
const plain = cardRows([wt("a", { workers: ["b"] }), wt("b", { workers: ["a"] }), wt("c")]);
deepStrictEqual(plain.map((r) => r.loose), [false, false, false]);
deepStrictEqual(plain.map((r) => r.folder).sort(), ["a", "b", "c"]);

// c: what the second line says, in priority order
const m = wt("C:\\p", { isMaestro: true, workers: ["C:\\p\\w1", "C:\\p\\w2"] });
const ctxAll: WaitCtx = { approvals: [approval("c:/p", "Edit")], tuiWaits: [tui("C:\\p\\")], merges: [merge("C:\\p", "C:\\p\\w1"), merge("C:/p", "C:\\p\\w2", 2)] };
deepStrictEqual(rowMeta(m, items(ctxAll)), { line2: "approval", tool: "Edit", mergeCount: 2 }, "an approval comes first");
equal(rowMeta(m, items({ ...ctxAll, approvals: [] })).line2, "tui", "then a terminal question");
equal(rowMeta(m, items({ ...ctxAll, approvals: [], trustWaits: ["c:/p/"] })).line2, "tui", "a terminal question over the trust question");
equal(rowMeta(m, items({ ...ctxAll, approvals: [], tuiWaits: [], trustWaits: ["c:/p/"] })).line2, "trust", "then the trust question");
equal(rowMeta(m, items({ ...ctxAll, approvals: [], tuiWaits: [] })).line2, "merge", "then the Maestro's merge requests");
equal(rowMeta(wt("C:\\p\\w1"), items({ ...none, trustWaits: ["C:/p/w2"] })).line2, "normal", "another agent's trust question isn't this row's");
deepStrictEqual(rowMeta(m, items(none)), { line2: "normal", mergeCount: 0 });
equal(rowMeta(wt("C:\\p\\w1"), items({ ...none, merges: [merge("C:\\p", "C:\\p\\w1")] })).line2, "normal", "a worker's own merge request is the Maestro's to show");
equal(rowMeta(wt("x", { external: true, adapterId: undefined }), items({ ...none, approvals: [approval("x")] })).line2, "noAgent", "an outside worktree with no agent");
equal(rowMeta(wt("x"), items({ ...none, approvals: [approval("x", "")] })).tool, undefined);

equal(reasonText(rowMeta(m, items(ctxAll))), "승인 대기 · Edit");
equal(reasonText({ line2: "approval", mergeCount: 0 }), "승인 대기");
equal(reasonText({ line2: "tui", mergeCount: 0 }), "터미널 질문");
equal(reasonText({ line2: "trust", mergeCount: 0 }), "신뢰 대기");
equal(reasonText({ line2: "merge", mergeCount: 3 }), "병합 요청 3");
equal(reasonText({ line2: "noAgent", mergeCount: 0 }), "에이전트 연결 필요");
equal(reasonText({ line2: "normal", mergeCount: 0 }), null);

// d: Ctrl+Shift+↑/↓ walks projects in list order, each in tree order, and skips folded projects
const repos = [{ root: "A" }, { root: "B" }, { root: "C" }];
const all = [wt("a2", { root: "A" }), wt("a1", { root: "A", isMaestro: true, workers: ["a2"] }), wt("b1", { root: "B" }), wt("c1", { root: "C" })];
deepStrictEqual(flatAgentOrder(repos, all, []), ["a1", "a2", "b1", "c1"]);
deepStrictEqual(flatAgentOrder(repos, all, ["B"]), ["a1", "a2", "c1"], "a folded project is skipped");
deepStrictEqual(flatAgentOrder(repos, all, [], [agentKey("A1")]), ["a1", "b1", "c1"], "workers folded under an agent are skipped");
const hereAll = hereWts.map((w) => ({ ...w, root: "A" }));
deepStrictEqual(flatAgentOrder([{ root: "A" }], hereAll, []), ["C:/p", "C:/p|리뷰", "C:/p/w1", "C:/p/w1|테스트"], "each worktree's agents together, then the worktrees under it");
deepStrictEqual(flatAgentOrder([{ root: "A" }], hereAll, [], [agentKey("C:/p")]), ["C:/p", "C:/p|리뷰"]);
deepStrictEqual(flatAgentOrder([{ root: "A" }], hereAll, [], [], (w) => w.path !== "C:/p|리뷰"), ["C:/p", "C:/p/w1", "C:/p/w1|테스트"], "an agent off the list is not a stop");
const order = flatAgentOrder(repos, all, []);
equal(stepPath(order, "a2", 1), "b1");
equal(stepPath(order, "A2", -1), "a1", "paths compare without case");
equal(stepPath(order, "c1", 1), null, "stops at the end");
equal(stepPath(order, "a1", -1), null, "stops at the start");
equal(stepPath(order, null, 1), "a1", "nothing open: down starts at the first");
equal(stepPath(order, "gone", -1), "c1", "not in the order: up starts at the last");
equal(stepPath([], null, 1), null);

// e: groups gather their projects where the first one is listed; empty groups last; an unknown group stands alone
const gA = { root: "C:\\work" };
const gB = { root: "D:/team" };
const rr = [
  { root: "x", name: "x" },
  { root: "C:/work/a", group: "c:/work/" },
  { root: "y", group: null },
  { root: "C:/work/b", group: "C:\\work" },
  { root: "z", group: "E:/gone" },
];
const blocks = sidebarBlocks(rr, [gA, gB]);
deepStrictEqual(
  blocks.map((b) => (b.kind === "repo" ? b.repo.root : `[${b.group.root}: ${b.repos.map((r) => r.root).join(", ")}]`)),
  ["x", "[C:\\work: C:/work/a, C:/work/b]", "y", "z", "[D:/team: ]"],
);
deepStrictEqual(blockRepos(blocks).map((r) => r.root), ["x", "C:/work/a", "C:/work/b", "y", "z"], "the projects in screen order");
deepStrictEqual(sidebarBlocks([], []), []);

// f: which agents the list shows, and a several-agent card's lane
equal(isListed({ path: "x", adapterId: "claude-code" }, false, null), true);
equal(isListed({ path: "x" }, false, null), false, "a worktree with no agent, unless the setting shows them");
equal(isListed({ path: "x" }, true, null), true);
equal(isListed({ path: "C:/p|리뷰", adapterId: "codex", closed: true }, false, "C:/p"), false, "a helper that reported and closed");
equal(isListed({ path: "C:/p|리뷰", adapterId: "codex", closed: true }, false, "c:\\p|리뷰"), true, "unless it is the one on screen");
// (null = no agent attached: an `undefined` argument would take the default)
const ag = (status: "RUNNING" | "IDLE" | "TERMINATED", unread = false, adapterId: string | null = "claude-code") => ({ status, unread, adapterId: adapterId ?? undefined });
deepStrictEqual(cardStatus([ag("IDLE"), ag("RUNNING")]), { status: "RUNNING", unread: false, noAgent: false });
deepStrictEqual(cardStatus([ag("TERMINATED"), ag("IDLE", true)]), { status: "IDLE", unread: true, noAgent: false });
deepStrictEqual(cardStatus([ag("TERMINATED")]), { status: "TERMINATED", unread: false, noAgent: false });
deepStrictEqual(cardStatus([ag("IDLE", true, null)]), { status: "TERMINATED", unread: false, noAgent: true }, "a worktree with no agent attached counts for nothing");

console.log("ok sidebar");
