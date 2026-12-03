// The worktree as the container of its agents (src/worktreeModel.ts): the folder of an agent key, and the agents of
// one folder; the sidebar's own copy of the folder rule (src/sidebarModel.ts) agrees with it. Run: `npm test`.
import { deepStrictEqual, equal } from "node:assert/strict";
import { agentsIn, commentAgent, folderKey, folderOf, isPrimaryKey, primaryOf, requestShowsOn, visibleIn } from "../src/worktreeModel.ts";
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

console.log("worktree-model-check: ok");
