// A group's tabs in two rows (src/tabModel.ts): which worktree a tab belongs to, the top row's entries, a worktree's
// inner row, and what a group shows as tabs open, close and move; its own copy of the folder rule agrees with
// src/worktreeModel.ts. Run: `npm test`.
import { deepStrictEqual, equal } from "node:assert/strict";
import {
  activeTab,
  dashFolder,
  dashOf,
  spaceOf,
  termsOf,
  folderEnd,
  folderOfTab,
  folderTabs,
  groupView,
  innerHidden,
  innerToShow,
  isActiveTab,
  keepFolder,
  knownFolders,
  nextAfterClose,
  pickUrgent,
  placeBlockAt,
  placeInFolder,
  sameTab,
  showing,
  tabId,
  topEntries,
  underFor,
  withBlock,
  withUnder,
  withoutFolder,
  withoutTab,
  withoutTabs,
} from "../src/tabModel.ts";
import { folderKey } from "../src/worktreeModel.ts";
import type { StageTab } from "../src/store.ts";

type Wt = Extract<StageTab, { kind: "wt" }>;
type G = { tabs: StageTab[]; path: string | null; editor: { base: string; rel: string; diff: boolean; against?: string } | null; zone?: string | null; term?: string | null };
const wt = (path: string, o: Partial<Wt> = {}): StageTab => ({ kind: "wt", path, ...o });
const zone = (path: string, z: string): StageTab => ({ kind: "wt", path, zone: z, zoneName: z, layout: "canvas" });
const file = (base: string, rel: string, o: { preview?: boolean } = {}): StageTab => ({ kind: "file", base, rel, diff: false, ...o });
const term = (id: string, cwd: string): StageTab => ({ kind: "term", id, cwd, name: id });
const ids = (ts: Array<StageTab | null>) => ts.map((t) => (t ? tabId(t) : null));
const group = (tabs: StageTab[], on: StageTab | null, path: string | null = null): G => ({ tabs, path, editor: null, zone: null, term: null, ...(on ? showingToday({ tabs, path, editor: null, zone: null, term: null }, on) : {}) });

// today's rules, written out: what the bar did before worktrees had rows (I1: with no listed folder nothing changes)
function showingToday(g: G, tab: StageTab): G {
  return tab.kind === "term"
    ? { ...g, term: tab.id, editor: null }
    : tab.kind === "file"
      ? { ...g, term: null, editor: { base: tab.base, rel: tab.rel, diff: tab.diff, ...(tab.against ? { against: tab.against } : {}) } }
      : { ...g, path: tab.path, editor: null, term: null, zone: tab.zone ?? null };
}
function withoutTabToday(g: G, tab: StageTab): G {
  const i = g.tabs.findIndex((t) => sameTab(t, tab));
  if (i < 0) return g;
  const tabs = g.tabs.filter((_, j) => j !== i);
  if (!isActiveTab(tab, groupView(g))) return { ...g, tabs };
  const next = tabs[i - 1] ?? tabs[i];
  return next ? showingToday({ ...g, tabs }, next) : { ...g, tabs, path: null, editor: null, zone: null, term: null };
}

const NONE = new Set<string>();
const A = "C:/p/a";
const B = "C:/p/b";
const KNOWN = new Set(["c:/p/a", "c:/p/b"]);

// a: the private copy of the folder rule is worktreeModel's `folderKey`
for (const k of ["C:\\P\\w1\\", "c:/p/w1|Codex", "C:/p", "C:/p/wt|a|b", "C:/p/wt/"]) equal(folderOfTab(wt(k), NONE), folderKey(k), k);

// b: the worktree a tab belongs to
equal(folderOfTab(wt("C:\\P\\A"), KNOWN), "c:/p/a");
equal(folderOfTab(zone(A, "z1"), KNOWN), "c:/p/a", "an area's tab is its agent's worktree's");
equal(folderOfTab(wt(`${A}|Codex`), KNOWN), "c:/p/a", "an added agent's tab is its folder's");
equal(folderOfTab(wt("C:/p/unlisted"), KNOWN), "c:/p/unlisted", "an agent's tab is not checked against the list");
equal(folderOfTab(file("C:\\p\\A\\", "x.ts"), KNOWN), "c:/p/a");
equal(folderOfTab(file("C:/docs", "x.md"), KNOWN), null, "a file of no listed worktree is loose");
equal(folderOfTab(term("t1", "C:\\P\\a"), KNOWN), "c:/p/a");
equal(folderOfTab(term("t1", "C:/p/a/sub/dir"), KNOWN), "c:/p/a", "a terminal opened under the folder");
equal(folderOfTab(term("t1", "C:/p/ab"), KNOWN), null, "a folder whose name only starts the same is another folder");
equal(folderOfTab(term("t1", "C:/elsewhere"), KNOWN), null);
// nested worktrees (a project's folder with worktrees inside it): the deepest wins
const NESTED = new Set(["c:/p", "c:/p/.wt/x"]);
equal(folderOfTab(term("t1", "C:/p/.wt/x/src"), NESTED), "c:/p/.wt/x");
equal(folderOfTab(term("t1", "C:/p/src"), NESTED), "c:/p");
// the folders a project lists: its own worktrees' only; no project, none
const listed = [{ folder: "C:\\p\\A", root: "R" }, { folder: "C:/p/a", root: "R" }, { folder: "C:/q", root: "Q" }];
deepStrictEqual([...knownFolders(listed, "R")], ["c:/p/a"]);
deepStrictEqual([...knownFolders(listed, "maestro:system")], []);
deepStrictEqual([...knownFolders(listed, null)], []);

// c: the top row, in order of first appearance
const a1 = wt(A);
const b1 = wt(B);
const a2 = file(A, "x.ts");
const loose = file("C:/docs", "note.md");
const tA = term("ta", A);
{
  const top = topEntries([a1, b1, a2, loose, tA], KNOWN);
  deepStrictEqual(top.map((e) => [e.folder, e.index]), [["c:/p/a", 0], ["c:/p/b", 1], [null, 3]]);
  deepStrictEqual(ids((top[0] as { tabs: StageTab[] }).tabs), ids([a1, a2, tA]), "interleaved tabs gather under their folder's first tab");
  deepStrictEqual(ids([(top[2] as { tab: StageTab }).tab]), ids([loose]));
  // a hidden tab is in no entry, and a folder with only hidden tabs has none; indexes stay flat
  const seen = topEntries([a1, b1, a2, loose, tA], KNOWN, (t) => !sameTab(t, a1) && !sameTab(t, b1));
  deepStrictEqual(seen.map((e) => [e.folder, e.index]), [["c:/p/a", 2], [null, 3]]);
  // no listed folder (the system project, a project root without a Lead): every file and terminal is loose
  deepStrictEqual(topEntries([a2, loose, tA], NONE).map((e) => e.folder), [null, null, null]);
  deepStrictEqual(ids(folderTabs([a1, b1, a2, loose, tA], "c:/p/a", KNOWN)), ids([a1, a2, tA]));
  deepStrictEqual(ids(folderTabs([a1, b1, a2, loose, tA], "c:/p/a", KNOWN, (t) => t.kind !== "term")), ids([a1, a2]));
}

// d: the inner row is hidden only for one agent tab
equal(innerHidden([a1]), true);
equal(innerHidden([zone(A, "z")]), false, "a lone area tab keeps the row: its name shows nowhere else");
equal(innerHidden([a2]), false);
equal(innerHidden([tA]), false);
equal(innerHidden([a1, a2]), false);
equal(innerHidden([a1, wt(`${A}|Codex`)]), false);
equal(innerHidden([]), false);

// e: what a worktree's tab shows when pressed
{
  const peer = wt(`${A}|Codex`);
  deepStrictEqual(innerToShow([peer, a2, a1], tabId(a2)), a2, "the remembered one while it is there");
  deepStrictEqual(innerToShow([peer, a2, a1], tabId(tA)), a1, "remembered gone: the first agent's tab, the primary before an added agent");
  deepStrictEqual(innerToShow([zone(A, "z"), peer, a2]), peer, "no primary's tab: the first agent tab (an area's is not one)");
  deepStrictEqual(innerToShow([a2, tA]), a2, "only files and terminals: the first");
  equal(innerToShow([]), null);
}

// f: what shows after a close
{
  const tabs = [a1, b1, a2, loose, tA];
  deepStrictEqual(nextAfterClose(tabs, 2, KNOWN), a1, "the nearest of the same folder before it");
  deepStrictEqual(nextAfterClose(tabs, 0, KNOWN), a2, "none before: the nearest of the same folder after it");
  deepStrictEqual(nextAfterClose(tabs, 1, KNOWN), a1, "none of its folder: the flat neighbour before it");
  deepStrictEqual(nextAfterClose([b1, a1], 0, KNOWN), a1, "none before: the flat neighbour after it");
  equal(nextAfterClose([a1], 0, KNOWN), null);
  equal(nextAfterClose(tabs, 9, KNOWN), null);
  // with no listed folder it is today's `tabs[i - 1] ?? tabs[i + 1]`, at every position
  const mixed = [a1, a2, loose, b1, tA, term("tb", B)];
  mixed.forEach((_, i) => deepStrictEqual(nextAfterClose(mixed, i, NONE), mixed[i - 1] ?? mixed[i + 1] ?? null, `position ${i}`));
  // a tab the bar hides (a helper that closed) is never the next tab
  const helper = wt(`${A}|도우미`);
  const hidden = (t: StageTab) => !sameTab(t, helper);
  deepStrictEqual(nextAfterClose([a1, helper, a2, b1], 2, KNOWN, hidden), a1, "skipped: the next one of the folder");
  deepStrictEqual(nextAfterClose([helper, a2, b1], 1, KNOWN, hidden), b1, "skipped: on to the flat neighbours");
  equal(nextAfterClose([helper, a2], 1, KNOWN, hidden), null, "every other tab refused");
}

// g: the agent kept under a file or terminal
{
  const peer = wt(`${A}|Codex`);
  equal(underFor([a1, b1], "c:/p/a", `${A}|Codex`), `${A}|Codex`, "already in the folder: it stays");
  equal(underFor([b1, peer, a1], "c:/p/a", B), A, "another folder's agent: this folder's agent tab, the primary first");
  equal(underFor([b1, peer, zone(A, "z")], "c:/p/a", B), `${A}|Codex`, "no primary's tab: the first agent tab");
  equal(underFor([b1, a2], "c:/p/a", B), B, "no agent tab of the folder: unchanged");
  equal(underFor([b1, a2], "c:/p/a", null), null);
  equal(underFor([a1, b1], null, B), B, "a loose tab: unchanged");
  equal(underFor([b1, peer], "c:/p/a", B, (t) => !sameTab(t, peer)), B, "an agent whose tab the bar hides is never put under");
}

// h: a block of tabs placed together, and the end of a folder's tabs
{
  const b2 = file(B, "y.ts");
  const tabs = [a1, b1, a2, loose, b2];
  deepStrictEqual(ids(placeBlockAt(tabs, [a1, a2], 5)), ids([b1, loose, b2, a1, a2]), "moved forward: the index is of the list as it was");
  deepStrictEqual(ids(placeBlockAt(tabs, [b1, b2], 0)), ids([b1, b2, a1, a2, loose]), "moved backward");
  deepStrictEqual(ids(placeBlockAt(tabs, [a1, a2], 3)), ids([b1, a1, a2, loose, b2]), "between another folder's tabs");
  deepStrictEqual(ids(placeBlockAt([b1, loose], [a1, a2], 1)), ids([b1, a1, a2, loose]), "from outside the list");
  // pinned, and a tab the list has keeps what the list knows of it
  const had = [wt(A, { layout: "canvas", preview: true }), b1];
  deepStrictEqual(placeBlockAt(had, [wt(A)], 2), [b1, { kind: "wt", path: A, layout: "canvas", preview: false }]);
  equal(folderEnd(tabs, "c:/p/a", KNOWN), 3);
  equal(folderEnd(tabs, "c:/p/b", KNOWN), 5);
  equal(folderEnd(tabs, "c:/p/none", KNOWN), 5, "no tab of the folder: the end of the list");
  // a tab moved along its worktree's inner row takes a place among its own worktree's tabs: the flat list holds
  // several worktrees' tabs mixed, and the top row (each worktree at its first tab) must stay as it was
  const tA2 = term("ta", A);
  const mixed = [a1, b1, a2, loose, tA2, b2];
  const top = (l: StageTab[]) => topEntries(l, KNOWN).map((e) => [e.folder, e.index]);
  const toEnd = placeInFolder(mixed, a1, folderEnd(mixed, "c:/p/a", KNOWN), KNOWN)!;
  deepStrictEqual(ids(toEnd), ids([a2, b1, tA2, loose, a1, b2]), "the first tab to the end: the others move up into its place");
  deepStrictEqual(top(toEnd), top(mixed), "the worktree's tab did not move past B's in the top row");
  deepStrictEqual(ids(placeInFolder(mixed, tA2, 0, KNOWN)!), ids([tA2, b1, a1, loose, a2, b2]), "the last tab to the front");
  deepStrictEqual(ids(placeInFolder(mixed, a1, 4, KNOWN)!), ids([a2, b1, a1, loose, tA2, b2]), "before the tab at that flat place");
  deepStrictEqual(ids(placeInFolder(mixed, a2, 2, KNOWN)!), ids(mixed), "onto its own place: nothing moves");
  deepStrictEqual(ids(placeInFolder(mixed, a2, 4, KNOWN)!), ids(mixed), "before its right neighbour: nothing moves");
  // side by side in the list it is the move `placeAt` makes
  deepStrictEqual(ids(placeInFolder([a1, a2, b1], a1, 2, KNOWN)!), ids([a2, a1, b1]));
  // pinned, and what the list knows of the tab is kept
  deepStrictEqual(placeInFolder([wt(A, { layout: "canvas", preview: true }), b1, a2], wt(A), 3, KNOWN), [a2, b1, { kind: "wt", path: A, layout: "canvas", preview: false }]);
  equal(placeInFolder(mixed, loose, 0, KNOWN), null, "a loose tab has no worktree to move in");
  equal(placeInFolder([b1, a2], a1, 0, KNOWN), null, "a tab the list does not have");
}

// i: a tab's identity
equal(sameTab(wt(A), zone(A, "z")), false, "an area's tab is not its agent's tab");
equal(tabId(wt(A)) === tabId(zone(A, "z")), false);
equal(sameTab(wt("C:/P/A"), wt("c:/p/a")), true, "an agent's key whatever the case");
equal(tabId(wt("C:/P/A")), tabId(wt("c:/p/a")));
equal(sameTab(zone(A, "z"), zone(A, "z")), true);
equal(sameTab(file("C:/P/A", "x.ts"), file("c:/p/a", "x.ts")), true);
equal(sameTab(file(A, "X.ts"), file(A, "x.ts")), false, "a file's path keeps its case");
equal(tabId(file(A, "X.ts")) === tabId(file(A, "x.ts")), false);
equal(sameTab(term("t1", A), term("t1", B)), true, "a terminal by its id");
equal(sameTab(term("t1", A), term("t2", A)), false);
equal(sameTab(wt(A), file(A, "x.ts")), false);

// j: the agent a several-agent worktree's tab shows
{
  const ag = (path: string, status: string, unread = false) => ({ path, status, unread });
  const all = [ag("u", "IDLE", true), ag("r", "RUNNING"), ag("w", "IDLE"), ag("i", "IDLE")];
  equal(pickUrgent(all, (p) => p === "w")?.path, "w", "waiting first");
  equal(pickUrgent(all, () => false)?.path, "r", "then the one at work");
  equal(pickUrgent([ag("i", "IDLE"), ag("u", "IDLE", true)], () => false)?.path, "u", "then a new answer");
  equal(pickUrgent([ag("i", "IDLE"), ag("o", "TERMINATED")], () => false), null);
}

// k: what a group shows as a tab opens and closes
{
  // I1: with no listed folder and nothing hidden, opening and closing are today's, whichever tab is on screen
  // (one agent's tab a folder: tabs of one agent's folder close towards each other even without a list)
  const mixed = [a1, a2, loose, b1, tA, term("tb", B), zone("C:/p/c", "z")];
  for (const on of [null, ...mixed]) {
    const g = group(mixed, on, on && on.kind !== "wt" ? A : null);
    for (const t of mixed) {
      deepStrictEqual(showing(g, t), showingToday(g, t), `showing ${tabId(t)} over ${on ? tabId(on) : "the project"}`);
      deepStrictEqual(withoutTabs(g, [t]), withoutTabToday(g, t), `closing ${tabId(t)} over ${on ? tabId(on) : "the project"}`);
    }
  }
  equal(activeTab(groupView(group(mixed, tA)))?.kind, "term");
  // closing a tab that is not on screen changes only the list
  {
    const g = group([a1, a2, b1], a2, A);
    deepStrictEqual(withoutTabs(g, [b1], KNOWN), { ...g, tabs: [a1, a2] });
    equal(withoutTabs(g, [loose], KNOWN), g, "a tab it does not have: the same group");
  }
  // closing the agent tab on screen never lands on a tab the bar hides
  {
    const helper = wt(`${A}|도우미`);
    const hidden = (t: StageTab) => !sameTab(t, helper);
    const g = group([helper, a1, b1], a1);
    const left = withoutTabs(g, [a1], KNOWN, hidden);
    equal(left.path, B, "the nearest is the hidden helper's: the next visible tab");
    deepStrictEqual(ids(left.tabs), ids([helper, b1]), "the hidden tab stays in the list");
    deepStrictEqual(withoutTabs(group([helper, a1], a1), [a1], KNOWN, hidden), { tabs: [helper], path: null, editor: null, zone: null, term: null }, "no visible tab left: the project");
  }
  // landing on a file of another worktree puts that worktree's agent under it, never the closed one
  {
    const fb = file(B, "y.ts");
    const left = withoutTabs(group([b1, a1, fb], a1), [a1], KNOWN);
    deepStrictEqual(left.editor, null, "(the same folder's nearest tab is none, the flat neighbour before it is B's agent)");
    equal(left.path, B);
    const onFile = withoutTabs(group([a1, fb, b1], a1), [a1], KNOWN);
    deepStrictEqual(onFile.editor, { base: B, rel: "y.ts", diff: false });
    equal(onFile.path, B, "B's agent goes under B's file");
    const noAgent = withoutTabs(group([a1, fb], a1), [a1], KNOWN);
    deepStrictEqual(noAgent.editor, { base: B, rel: "y.ts", diff: false });
    equal(noAgent.path, A, "B has no agent tab: what was under stays");
  }
  // opening a file or a terminal of another worktree moves the agent under it there, and drops the area on screen
  {
    const g: G = { tabs: [a1, b1, zone(A, "z")], path: A, editor: null, zone: "z", term: null };
    const f = showing(g, file(B, "y.ts"), KNOWN);
    equal(f.path, B);
    equal(f.zone, null);
    const same = showing(g, file(A, "x.ts"), KNOWN);
    equal(same.path, A);
    equal(same.zone, "z", "the same worktree: nothing under it moves");
    const t = showing(g, term("tb", `${B}/sub`), KNOWN);
    equal(t.path, B);
    equal(t.term, "tb");
    equal(showing(g, loose, KNOWN).path, A, "a loose file: nothing under it moves");
  }
  // but never an agent that is off (asleep, not started yet): under a file or a terminal the stage would start it.
  // What was under stays, as before worktrees had tabs
  {
    const off = withUnder(() => true, (path) => path === B);
    const g: G = { tabs: [a1, b1, zone(A, "z")], path: A, editor: null, zone: "z", term: null };
    const f = showing(g, file(B, "y.ts"), KNOWN, off);
    deepStrictEqual(f.editor, { base: B, rel: "y.ts", diff: false }, "the file opens");
    equal(f.path, A, "over the agent that was there");
    equal(f.zone, "z", "and its area");
    const t = showing(g, term("tb", B), KNOWN, off);
    equal(t.term, "tb");
    equal(t.path, A);
    // (the other way round, A is on: it does go under its own file)
    equal(showing({ ...g, path: B, zone: null }, a2, KNOWN, off).path, A);
    // an agent that is off still opens when its own tab is what opens, and a close still lands on its tab
    equal(showing(g, b1, KNOWN, off).path, B);
    equal(withoutTabs(group([b1, a1], a1), [a1], KNOWN, off).path, B);
    // a close that lands on a file of its worktree leaves it off: the file shows over the project
    const closed = withoutTab(group([a1, file(B, "y.ts"), b1], a1), a1, KNOWN, off);
    deepStrictEqual(closed.editor, { base: B, rel: "y.ts", diff: false });
    equal(closed.path, A, "what was under stays (as with a worktree that has no agent tab)");
    // the rule itself: a tab the bar draws, whose agent is not off; files and terminals are never asked
    const helper = wt(`${A}|도우미`);
    const both = withUnder((x) => !sameTab(x, helper), (path) => path === B);
    deepStrictEqual([a1, b1, helper, a2, tA].map((x) => both(x)), [true, true, false, true, true], "what the bar draws is unchanged");
    deepStrictEqual([a1, b1, helper, a2, tA].map((x) => both.under!(x)), [true, false, false, true, true]);
    equal(underFor([a1, b1], "c:/p/b", A, both.under), A, "an agent that is off is never put under");
    equal(underFor([a1, b1], "c:/p/a", B, both.under), A);
  }
}

// k2: one tab closed or moved away (the x of a tab, a drag to another group, a pop-out)
{
  const helper = wt(`${A}|도우미`);
  const hidden = (t: StageTab) => !sameTab(t, helper);
  const NOTHING = { tabs: [], path: null, editor: null, zone: null, term: null };
  // the worktree's last drawn tab: its hidden tabs go with it, so the group is left empty (and closes)
  deepStrictEqual(withoutTab(group([helper, a1], a1), a1, KNOWN, hidden), NOTHING);
  deepStrictEqual(withoutTab(group([a1, helper], a1), a1, KNOWN, hidden), NOTHING);
  // (a file or a terminal as the last drawn tab too)
  deepStrictEqual(withoutTab(group([helper, a2], a2, null), a2, KNOWN, hidden), NOTHING);
  // (not on screen: only the list changes, and the hidden tab still goes)
  {
    const g = group([helper, a1, b1], b1);
    deepStrictEqual(withoutTab(g, a1, KNOWN, hidden), { ...g, tabs: [b1] });
  }
  // another worktree's tab is next: it shows, nothing hidden is left behind
  {
    const left = withoutTab(group([helper, a1, b1], a1), a1, KNOWN, hidden);
    deepStrictEqual(ids(left.tabs), ids([b1]));
    equal(left.path, B);
  }
  // the closed helper's tab is the one on screen: it is drawn, so closing the agent tab beside it leaves it there
  {
    const g = group([a1, helper], helper);
    const left = withoutTab(g, a1, KNOWN, hidden);
    deepStrictEqual(ids(left.tabs), ids([helper]));
    equal(left.path, `${A}|도우미`, "what is on screen stays");
  }
  // another drawn tab of the worktree is left: the hidden one stays in the list (a close never lands on it)
  {
    const left = withoutTab(group([helper, a1, a2], a1), a1, KNOWN, hidden);
    deepStrictEqual(ids(left.tabs), ids([helper, a2]));
    deepStrictEqual(left.editor, { base: A, rel: "x.ts", diff: false });
  }
  // the hidden tabs of another worktree are not touched
  deepStrictEqual(ids(withoutTab(group([helper, a1, b1], b1), b1, KNOWN, hidden).tabs), ids([helper, a1]));
  // a loose tab takes nothing with it; and with nothing hidden it is `withoutTabs` for the one tab (I1)
  deepStrictEqual(ids(withoutTab(group([helper, loose], loose), loose, KNOWN, hidden).tabs), ids([helper]));
  for (const on of [a1, a2, b1, loose]) {
    const g = group([a1, a2, loose, b1], on, on.kind !== "wt" ? A : null);
    for (const t of g.tabs) deepStrictEqual(withoutTab(g, t, KNOWN), withoutTabs(g, [t], KNOWN), `closing ${tabId(t)} over ${tabId(on)}`);
  }
}

// l: a worktree's tab closed
{
  const helper = wt(`${A}|도우미`);
  const hidden = (t: StageTab) => !sameTab(t, helper);
  const tabs = [a1, b1, a2, loose, helper, tA];
  const left = withoutFolder(group(tabs, a2, A), "c:/p/a", KNOWN, hidden);
  deepStrictEqual(ids(left.tabs), ids([b1, loose]), "every tab of the folder goes, the hidden one too; the others stay in order");
  equal(left.path, B, "the nearest remaining visible tab shows");
  equal(left.editor, null);
  // a loose file on screen over the folder's agent: the file stays, nothing of the folder under it
  const over = withoutFolder(group(tabs, loose, A), "c:/p/a", KNOWN, hidden);
  deepStrictEqual(over.editor, { base: "C:/docs", rel: "note.md", diff: false });
  equal(over.path, null);
  // its terminal on screen: closed with it
  equal(withoutFolder(group(tabs, tA, A), "c:/p/a", KNOWN, hidden).term, null);
  // the only worktree: an empty group showing the project
  deepStrictEqual(withoutFolder(group([a1, a2, tA], tA, A), "c:/p/a", KNOWN), { tabs: [], path: null, editor: null, zone: null, term: null });
  // another worktree's tabs are untouched
  const other = group(tabs, b1);
  deepStrictEqual(withoutFolder(other, "c:/p/a", KNOWN), { ...other, tabs: [b1, loose] });
}

// m: 다른 탭 닫기 on a worktree's tab
{
  const helper = wt(`${A}|도우미`);
  const hidden = (t: StageTab) => !sameTab(t, helper);
  const tabs = [b1, helper, a1, loose, a2, tA];
  const kept = keepFolder(group(tabs, a2, A), "c:/p/a", KNOWN, undefined, hidden);
  deepStrictEqual(ids(kept.tabs), ids([helper, a1, a2, tA]), "only the folder's tabs stay (loose ones go)");
  deepStrictEqual(kept.editor, { base: A, rel: "x.ts", diff: false }, "the tab on screen stays when it is the folder's");
  equal(kept.path, A);
  // another worktree's tab was on screen: the remembered inner tab, else the first agent's, never a hidden one
  equal(keepFolder(group(tabs, b1), "c:/p/a", KNOWN, tabId(tA), hidden).term, "ta");
  const first = keepFolder(group(tabs, b1), "c:/p/a", KNOWN, tabId(helper), hidden);
  equal(first.path, A, "a remembered tab the bar hides is not the answer");
  equal(first.editor, null);
  // only files left of the folder: the agent that was under has no tab any more
  const files = keepFolder(group([b1, a2], b1), "c:/p/a", KNOWN);
  deepStrictEqual(files.editor, { base: A, rel: "x.ts", diff: false });
  equal(files.path, null);
  // nothing of the folder in the group: the project
  deepStrictEqual(keepFolder(group([b1, loose], b1), "c:/p/a", KNOWN), { tabs: [], path: null, editor: null, zone: null, term: null });
}

// n: a worktree's tabs joining a group together
{
  const empty: G = { tabs: [], path: null, editor: null, zone: null, term: null };
  const pre = file(A, "x.ts", { preview: true });
  const moved = withBlock(empty, [a1, pre, tA], pre, KNOWN);
  deepStrictEqual(moved.tabs, [{ ...a1, preview: false }, { ...pre, preview: false }, { ...tA, preview: false }], "pinned, in order");
  deepStrictEqual(moved.editor, { base: A, rel: "x.ts", diff: false }, "what was on screen is on screen");
  equal(moved.path, A, "and the block's agent is under the file");
  equal(withBlock(empty, [a1, tA], tA, KNOWN).term, "ta");
  equal(withBlock(empty, [a1, tA], null, KNOWN).path, null, "nothing to show: only the list");
  // some of the block is there already: no duplicates
  const has: G = { tabs: [b1, a1, loose], path: B, editor: null, zone: null, term: null };
  deepStrictEqual(ids(withBlock(has, [a1, a2], a1, KNOWN).tabs), ids([b1, a1, loose, a2]));
  equal(withBlock(has, [a1, a2], a1, KNOWN).path, A);
  // at a place: together there, as `placeBlockAt` orders them
  deepStrictEqual(ids(withBlock(has, [a1, a2], a1, KNOWN, 3).tabs), ids(placeBlockAt(has.tabs, [a1, a2], 3)));
  deepStrictEqual(ids(withBlock(has, [a1, a2], a1, KNOWN, 3).tabs), ids([b1, loose, a1, a2]));
}


// a worktree's terminals dashboard: no tab, `term` = dash:<folder key>; on screen it is that worktree's space
{
  equal(dashOf("C:/P/A/"), "dash:c:/p/a");
  equal(dashFolder(dashOf(A)), "c:/p/a");
  equal(dashFolder("x1"), null);
  equal(dashFolder(null), null);
  const ta = term("ta", `${A}/sub`);
  const tb = term("tb", B);
  const tabs = [a1, ta, b1, tb, term("ta2", A)];
  deepStrictEqual(termsOf(tabs, "c:/p/a", KNOWN).map((t) => t.id), ["ta", "ta2"]);
  const g = { tabs, path: null, editor: null, zone: null, term: dashOf(A) };
  const on = activeTab(groupView(g))!;
  equal(on.kind, "term");
  equal(folderOfTab(on, KNOWN), "c:/p/a");
  equal(spaceOf(g, KNOWN), "c:/p/a");
  // showing it keeps an agent of that worktree under it
  const shown = showing({ ...g, term: null, path: B }, { kind: "term", id: dashOf(A), cwd: "c:/p/a", name: "" }, KNOWN);
  equal(shown.term, "dash:c:/p/a");
  equal(shown.path, A);
  // closing a terminal while the dashboard shows: the dashboard stays
  equal(withoutTabs(g, [ta], KNOWN).term, "dash:c:/p/a");
}

console.log("tabs-check: ok");
