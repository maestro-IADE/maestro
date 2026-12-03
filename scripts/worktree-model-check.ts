// The worktree as the container of its agents (src/worktreeModel.ts): the folder of an agent key, and the agents of
// one folder; the sidebar's own copy of the folder rule (src/sidebarModel.ts) agrees with it. Run: `npm test`.
import { deepStrictEqual, equal } from "node:assert/strict";
import { agentsIn, folderKey, folderOf, isPrimaryKey, primaryOf, visibleIn } from "../src/worktreeModel.ts";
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

console.log("worktree-model-check: ok");
