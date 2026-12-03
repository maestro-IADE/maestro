// The worktree as the container of its agents (src/worktreeModel.ts): the folder of an agent key, and the agents of
// one folder; the sidebar's own copy of the folder rule (src/sidebarModel.ts) agrees with it; the cards, the tree and
// the lines of the hub canvas and the project map. Run: `npm test`.
import { deepStrictEqual, equal } from "node:assert/strict";
import { agentsIn, cardAgents, cardKeyOf, cardsOf, cardTree, commentAgent, folderKey, folderOf, foldersAbove, isPrimaryKey, mates, orchLines, primaryOf, repoint, requestShowsOn, visibleIn } from "../src/worktreeModel.ts";
import { cardRows } from "../src/sidebarModel.ts";

// the folder of a key: the key itself, or what is before the first `|`
equal(folderOf("C:/p/wt|코드_리뷰"), "C:/p/wt");
equal(folderOf("C:/p/wt"), "C:/p/wt");
equal(folderOf("C:/p/wt|a|b"), "C:/p/wt");
// a worktree's key, from an agent key or a folder, however it is spelled
equal(folderKey("C:\\P\\wt\\|x"), "c:/p/wt");
equal(folderKey("C:/p/wt/"), "c:/p/wt");
equal(folderKey("C:/p/wt"), folderKey("c:\\P\\WT|Codex"));
// the first agent of a folder is keyed by the folder
equal(isPrimaryKey("C:/p/wt"), true);
equal(isPrimaryKey("C:/p/wt|Codex"), false);

const a = (path: string, closed = false) => ({ path, folder: folderOf(path), closed });
// listed out of order, with mixed slashes and case, as paths from different places are
const all = [a("C:/p/wt|리뷰"), a("C:/p/other"), a("c:\\P\\wt|Codex"), a("C:/p/wt"), a("C:/p/wt|검토", true), a("C:/p/other|Codex")];
const paths = (ws: { path: string }[]) => ws.map((w) => w.path);

// the agents of a folder: its primary first, then the others in list order; never another folder's
deepStrictEqual(paths(agentsIn(all, "C:/p/wt")), ["C:/p/wt", "C:/p/wt|리뷰", "c:\\P\\wt|Codex", "C:/p/wt|검토"]);
deepStrictEqual(paths(agentsIn(all, "c:\\p\\WT\\")), ["C:/p/wt", "C:/p/wt|리뷰", "c:\\P\\wt|Codex", "C:/p/wt|검토"]);
deepStrictEqual(paths(agentsIn(all, "C:/p/other")), ["C:/p/other", "C:/p/other|Codex"]);
deepStrictEqual(agentsIn(all, "C:/p/none"), []);
// a folder with one agent: that agent alone
deepStrictEqual(paths(agentsIn([a("C:/p/solo"), a("C:/p/wt")], "C:/p/solo")), ["C:/p/solo"]);

// the primary of a folder; none while only the others are listed
equal(primaryOf(all, "c:/P/wt/")?.path, "C:/p/wt");
equal(primaryOf(all, "C:/p/other")?.path, "C:/p/other");
equal(primaryOf([a("C:/p/wt|Codex")], "C:/p/wt"), undefined);
equal(primaryOf(all, "C:/p/none"), undefined);

// a helper that reported and closed is left out of what menus, cards and the strip count
deepStrictEqual(paths(visibleIn(all, "C:/p/wt")), ["C:/p/wt", "C:/p/wt|리뷰", "c:\\P\\wt|Codex"]);
deepStrictEqual(paths(visibleIn(all, "C:/p/other")), ["C:/p/other", "C:/p/other|Codex"]);

// the sidebar keeps a private copy of the folder rule (pure modules can't import each other): a card's key is this
// module's `folderKey`, for a first agent, an added one and a folder spelled another way
for (const k of ["C:\\P\\w1\\", "c:/p/w1|Codex", "C:/p"]) equal(cardRows([{ path: k, isMaestro: false, workers: [] }])[0].key, folderKey(k), k);

// a merge request or PR the user asked for of a worktree itself (both ends the folder): on its first agent and on an
// agent added to the folder, not on an agent of another folder
equal(requestShowsOn("C:/p/wt", "C:/p/wt", "C:/p/wt"), true);
equal(requestShowsOn("C:/p/wt", "c:\\P\\wt", "C:/p/wt|Codex"), true);
equal(requestShowsOn("C:/p/wt", "C:/p/wt", "C:/p/other"), false);
equal(requestShowsOn("C:/p/wt", "C:/p/wt", "C:/p/other|Codex"), false);
equal(requestShowsOn("C:/p/wt", "C:/p/wt", "C:/p"), false);
// a Lead's request for a worker: on the Lead alone (not on the worker, not on the agents beside either)
equal(requestShowsOn("C:/p", "C:/p/wt", "C:/p"), true);
equal(requestShowsOn("C:/p", "C:/p/wt", "C:/p/wt"), false);
equal(requestShowsOn("C:/p", "C:/p/wt", "C:/p/wt|Codex"), false);
equal(requestShowsOn("C:/p", "C:/p/wt", "C:/p|Codex"), false);
// a PR whose Lead was discarded: on every agent of its worktree
for (const none of ["", null, undefined]) {
  equal(requestShowsOn(none, "C:/p/wt", "C:/p/wt"), true);
  equal(requestShowsOn(none, "C:/p/wt", "C:/p/wt|Codex"), true);
  equal(requestShowsOn(none, "C:/p/wt", "C:/p/other"), false);
  equal(requestShowsOn(none, "C:/p/wt", "C:/p"), false);
}

// a diff's line comments go to the agent on screen when it works in the file's folder, else to the folder's first
equal(commentAgent("C:/p/wt", "c:\\p\\wt|Codex"), "c:\\p\\wt|Codex");
equal(commentAgent("C:/p/wt", "C:/p/wt"), "C:/p/wt");
equal(commentAgent("C:/p/wt", "C:/p/other"), "C:/p/wt");
equal(commentAgent("C:/p/wt", "C:/p/other|Codex"), "C:/p/wt");
equal(commentAgent("C:/p/wt", null), "C:/p/wt");

// the other agents of an agent's worktree, for the strip over its chat box and `@`
const m = (path: string, workers: string[] = [], closed = false) => ({ path, folder: folderOf(path), workers, closed });
const team = [
  m("C:/p/wt|리뷰"), // an open helper of the primary
  m("C:/p/other", ["C:/p/other|도우미"]),
  m("C:/p/wt|Codex", ["C:/p/wt|조사", "C:/p/sub"]), // an agent the user added, with a helper and a worktree of its own
  m("C:/p/wt", ["C:/p/wt|리뷰", "C:/p/wt|검토"]),
  m("C:/p/wt|검토", [], true), // a helper of the primary that reported and closed
  m("C:/p/wt|조사"),
  m("C:/p/sub"),
  m("C:/p/other|도우미"),
  m("C:/p/solo"),
];
// an added agent sees the primary first, then the primary's open helper; not itself, not a closed one, not its own
// helper (a worker chip already), nobody of another folder
deepStrictEqual(paths(mates(team, "C:/p/wt|Codex")), ["C:/p/wt", "C:/p/wt|리뷰"]);
// the primary sees the added agent and that one's helper, not its own helpers (open or closed)
deepStrictEqual(paths(mates(team, "C:/p/wt")), ["C:/p/wt|Codex", "C:/p/wt|조사"]);
// a helper sees everyone else who is open in the folder, its maker included
deepStrictEqual(paths(mates(team, "C:/p/wt|리뷰")), ["C:/p/wt", "C:/p/wt|Codex", "C:/p/wt|조사"]);
// an agent alone in its folder has none, and so has one whose only company is its own helper: the strip, the `@`
// list and the box's hint stay as they were
deepStrictEqual(mates(team, "C:/p/solo"), []);
deepStrictEqual(mates(team, "C:/p/sub"), []);
deepStrictEqual(mates(team, "C:/p/other"), []);
deepStrictEqual(paths(mates(team, "C:/p/other|도우미")), ["C:/p/other"]);
// an agent that isn't listed (yet): whoever works in the folder its key names
deepStrictEqual(paths(mates(team, "C:/p/solo|새로")), ["C:/p/solo"]);
deepStrictEqual(mates([], "C:/p/wt"), []);
// mixed slashes and case, as paths from different places are: the folder, the agent itself and its workers all match
const mixed = [
  { path: "C:\\p\\wt", folder: "c:/p/wt", workers: ["c:/P/wt|리뷰"], closed: false },
  { path: "C:/p/wt|리뷰", folder: "C:/p/wt", workers: [], closed: false },
  { path: "c:\\P\\WT|Codex", folder: "C:\\p\\wt\\", workers: [], closed: false },
];
deepStrictEqual(paths(mates(mixed, "c:/p/WT")), ["c:\\P\\WT|Codex"]);
deepStrictEqual(paths(mates(mixed, "C:/P/wt|Codex")), ["C:\\p\\wt", "C:/p/wt|리뷰"]);

// ---- the hub canvas and the project map: one card per worktree, its agents as rows
const c = (path: string, workers: string[] = [], closed = false) => ({ path, folder: folderOf(path), workers, closed, isMaestro: path === "C:/p", here: path.includes("|") });
// the Lead with an open helper and one that reported and closed, wt1 with an agent the user added (listed before
// it, as a scan may), wt2 alone; the added agent leads wt2
const hub = [
  c("C:/p", ["C:/p/wt1", "C:/p|리뷰", "C:/p|검토"]),
  c("C:/p|리뷰"),
  c("C:/p|검토", [], true),
  c("C:/p/wt1|peer", ["C:/p/wt2"]),
  c("C:/p/wt1"),
  c("C:/p/wt2"),
];
const cards = cardsOf(hub);
// three cards, in list order; a card with company lists everyone open, its first agent first whatever the list order
deepStrictEqual(paths(cards.map((x) => x.primary)), ["C:/p", "C:/p/wt1", "C:/p/wt2"]);
deepStrictEqual(paths(cards[0].agents), ["C:/p", "C:/p|리뷰"]);
deepStrictEqual(paths(cards[1].agents), ["C:/p/wt1", "C:/p/wt1|peer"]);
deepStrictEqual(cards[2].agents, []);
// a helper that reported and closed is in no card's rows
equal(cards.some((x) => x.agents.some((w) => w.path === "C:/p|검토")), false);
// a folder whose only other agent is a closed helper: the card it always was
deepStrictEqual(cardsOf([c("C:/p/wt"), c("C:/p/wt|검토", [], true)]).map((x) => [x.primary.path, x.agents.length]), [["C:/p/wt", 0]]);
// an agent beside nobody listed (its folder's first agent is missing) gets a card of its own
deepStrictEqual(cardsOf([c("C:/p/gone|Codex"), c("C:/p/wt")]).map((x) => [x.primary.path, x.agents.length]), [["C:/p/gone|Codex", 0], ["C:/p/wt", 0]]);
// one agent per folder: one card each, no rows (what the canvas drew before)
const plain = [c("C:/p", ["C:/p/a"]), c("C:/p/a", ["C:/p/b"]), c("C:/p/b")];
deepStrictEqual(cardsOf(plain).map((x) => [x.primary, x.agents]), plain.map((w) => [w, []]));
// the rows of one card, as the card itself asks for them
deepStrictEqual(paths(cardAgents(hub, "c:\\P\\wt1")), ["C:/p/wt1", "C:/p/wt1|peer"]);
deepStrictEqual(cardAgents(hub, "C:/p/wt2"), []);
deepStrictEqual(cardAgents(hub, "C:/p/wt1|peer"), []);

// the card of a key goes by its folder: an open helper, a closed one and one that left the list all belong to the
// folder's first agent, in the list's spelling; without one listed, the key is its own card
equal(cardKeyOf(hub, "c:\\p|리뷰"), "C:/p");
equal(cardKeyOf(hub, "C:/p|검토"), "C:/p");
equal(cardKeyOf(hub, "C:/p/wt1|버려진"), "C:/p/wt1");
equal(cardKeyOf(hub, "C:/p/gone|Codex"), "C:/p/gone|Codex");
equal(cardKeyOf(hub, "C:/p/wt2"), "C:/p/wt2");
for (const w of plain) equal(cardKeyOf(plain, w.path), w.path);

// the tree the layout reads: the first agents, led by cards. The Lead's own helpers fold away (open or closed), the
// added agent's worker hangs from wt1; nobody leads itself, nobody is listed twice
const tree = (ws: typeof hub) => cardTree(ws).map((w) => [w.path, w.workers]);
deepStrictEqual(tree(hub), [["C:/p", ["C:/p/wt1"]], ["C:/p/wt1", ["C:/p/wt2"]], ["C:/p/wt2", []]]);
deepStrictEqual(tree([c("C:/p", ["C:/p/wt1", "C:/p|리뷰"]), c("C:/p|리뷰", [], true), c("C:/p/wt1")]), [["C:/p", ["C:/p/wt1"]], ["C:/p/wt1", []]]);
// two agents of wt1 lead agents of wt2: one child; a worker that left the list leads nowhere
deepStrictEqual(tree([c("C:/p/wt1", ["C:/p/wt2", "C:/p/gone"]), c("C:/p/wt1|peer", ["C:/p/wt2|도우미", "C:/p/wt1"]), c("C:/p/wt2"), c("C:/p/wt2|도우미")]), [["C:/p/wt1", ["C:/p/wt2"]], ["C:/p/wt2", []]]);
deepStrictEqual(cardTree(plain), plain);

// the lines: none inside one card (a helper of its maker, open or closed), one per pair whose cards differ, named by
// the real agents and drawn between their cards
deepStrictEqual(orchLines(hub), [
  { id: "C:/p>C:/p/wt1", parent: "C:/p", child: "C:/p/wt1", from: "C:/p", to: "C:/p/wt1" },
  { id: "C:/p/wt1|peer>C:/p/wt2", parent: "C:/p/wt1|peer", child: "C:/p/wt2", from: "C:/p/wt1", to: "C:/p/wt2" },
]);
deepStrictEqual(orchLines([c("C:/p/wt1", ["C:/p/wt1|검토"]), c("C:/p/wt1|검토", [], true)]), []);
deepStrictEqual(orchLines(plain).map((l) => [l.id, l.from, l.to]), [["C:/p>C:/p/a", "C:/p", "C:/p/a"], ["C:/p/a>C:/p/b", "C:/p/a", "C:/p/b"]]);

// saved edges that pointed at a helper's old card move to its folder's card
const keyOf = (k: string) => cardKeyOf(hub, k);
const pipe = { id: "e1", source: "p1", target: "card_C:/p|리뷰", sourceHandle: "right", targetHandle: "left", data: { kind: "command_pipe", relation: "r1" } };
const closedPipe = { id: "e2", source: "p1", target: "card_C:/p|검토", data: { kind: "command_pipe" } };
const inside = { id: "e3", source: "card_C:/p|리뷰", target: "card_C:/p", data: { kind: "arrow" } };
const arrow = { id: "e4", source: "card_C:/p/wt1|peer", target: "b1", data: { kind: "arrow", label: "뒤에" } };
const own = { id: "e5", source: "p1", target: "card_C:/p/wt2", data: { kind: "command_pipe" } };
const unknown = { id: "e6", source: "p1", target: "card_C:/p/gone|Codex", data: { kind: "command_pipe" } };
type E = { id: string; source: string; target: string; data?: { kind?: string; agent?: string } };
deepStrictEqual(repoint<E>([pipe, closedPipe, inside, arrow, own, unknown], keyOf), [
  // a pipe keeps its id, points and relation, and says which agent it sends to
  { ...pipe, target: "card_C:/p", data: { kind: "command_pipe", relation: "r1", agent: "C:/p|리뷰" } },
  { ...closedPipe, target: "card_C:/p", data: { kind: "command_pipe", agent: "C:/p|검토" } },
  // (the arrow between a helper's card and its own folder's card would join the card to itself: gone)
  { ...arrow, source: "card_C:/p/wt1" },
  own,
  unknown,
]);
// a first agent's edges are untouched, and the same array comes back (no state change, no save)
const kept: E[] = [own, { id: "e7", source: "card_C:/p", target: "card_C:/p/wt1", data: { kind: "orchestrates" } }, { id: "e8", source: "b1", target: "b2" }];
equal(repoint(kept, keyOf), kept);
// the agents not loaded yet: nothing moves
const early: E[] = [pipe, inside];
equal(repoint(early, () => null), early);

// who is above whom, between folders: the Lead leads wt1, wt1's added agent leads wt2
deepStrictEqual([...foldersAbove(hub, "C:/p/wt2")].sort(), ["c:/p", "c:/p/wt1"]);
deepStrictEqual([...foldersAbove(hub, "C:/p/wt1")], ["c:/p"]);
deepStrictEqual([...foldersAbove(hub, "C:/p/wt1|peer")], ["c:/p"]);
// (a helper led from inside its own folder adds nothing, and nobody leads the project folder)
deepStrictEqual([...foldersAbove(hub, "C:/p|리뷰")], []);
// so a line wt2 -> wt1 is refused (wt1 is above wt2) and a line from wt1 to a worktree beside wt2 is not
const mayLead = (parent: string, child: string) => !foldersAbove([...hub, c("C:/p/wt3")], parent).has(folderKey(child));
equal(mayLead("C:/p/wt2", "C:/p/wt1"), false);
equal(mayLead("C:/p/wt2", "C:/p"), false);
equal(mayLead("C:/p/wt1", "C:/p/wt3"), true);
equal(mayLead("C:/p/wt3", "C:/p/wt2"), true);

console.log("worktree-model-check: ok");
