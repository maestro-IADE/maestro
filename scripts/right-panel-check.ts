// The right panel's change rows and the PR card's remembered merge method (src/rightPanelModel.ts). Run: `npm test`.
import { deepStrictEqual, equal, ok } from "node:assert/strict";
import { changeCode, folderMerges, parseRightTab, pickPrMethod, prMethodKey, splitPath, splitStaged, conflictPrompt, finishLabel } from "../src/rightPanelModel.ts";
import { folderKey } from "../src/worktreeModel.ts";

// parseRightTab: only "changes" is kept, anything else is the files tab
equal(parseRightTab("changes"), "changes");
equal(parseRightTab("search"), "files", "the 검색 tab of a build that had one: its search is in the files tab now");
equal(parseRightTab("files"), "files");
equal(parseRightTab(null), "files", "nothing stored yet");
equal(parseRightTab("system"), "files", "an unknown value");

// splitPath: the name and the folder as two parts
deepStrictEqual(splitPath("src/nodes/App.tsx"), { name: "App.tsx", dir: "src/nodes" });
deepStrictEqual(splitPath("README.md"), { name: "README.md", dir: "" }, "a file at the top has no folder");
deepStrictEqual(splitPath("docs\\a b\\노트.md"), { name: "노트.md", dir: "docs/a b" }, "backslashes, spaces and Korean");
deepStrictEqual(splitPath("vendor/lib/"), { name: "lib", dir: "vendor" }, "a trailing slash is dropped");

// changeCode: porcelain XY → one letter and its colour group
deepStrictEqual(changeCode("??"), { letter: "U", kind: "add", label: "추적 안 됨" });
equal(changeCode(" M").letter, "M");
equal(changeCode("M ").kind, "mod");
equal(changeCode("MM").letter, "M", "staged and unstaged edits are one M");
equal(changeCode("A ").kind, "add");
equal(changeCode("AM").letter, "A", "added, then edited: still added");
equal(changeCode(" D").kind, "del");
equal(changeCode("R ").label, "이름 바뀜");
equal(changeCode("UU").kind, "conflict");
equal(changeCode("AA").letter, "!", "both added is a conflict too");
equal(changeCode("DD").kind, "conflict");
equal(changeCode("DU").kind, "conflict");

// splitStaged: the index side (X) and the folder side (Y); untracked and conflicts only on the folder side
const sp = splitStaged([
  { code: "M ", path: "a" },
  { code: " M", path: "b" },
  { code: "MM", path: "c" },
  { code: "A ", path: "d" },
  { code: "??", path: "e" },
  { code: "UU", path: "f" },
  { code: " D", path: "g" },
]);
deepStrictEqual(sp.staged, [{ code: "M", path: "a" }, { code: "M", path: "c" }, { code: "A", path: "d" }]);
deepStrictEqual(sp.work, [{ code: "M", path: "b" }, { code: "M", path: "c" }, { code: "??", path: "e" }, { code: "UU", path: "f" }, { code: "D", path: "g" }]);
equal(changeCode(sp.work[4].code).kind, "del");

// conflictPrompt: the files and the operation's own continue/skip; with no files, finding out why git paused
const cp = conflictPrompt("rebase/am", ["src/a.ts", "b c.md"], "C:/w/agent-1");
ok(cp.includes("git rebase --continue") && cp.includes("git rebase --skip") && cp.includes("REBASE_HEAD"), cp);
ok(cp.includes('"src/a.ts"') && cp.includes('"b c.md"') && cp.includes("(2개)"));
const mp = conflictPrompt("merge", ["a"], "C:/w");
ok(mp.includes("git merge --continue") && !mp.includes("--skip") && mp.includes("건너뛰기가 없어요"));
ok(conflictPrompt("merge", [], "C:/w").includes("풀지 않은 충돌 파일은 없어요"));
equal(finishLabel("merge"), "병합 끝내기");
equal(finishLabel("rebase/am"), "리베이스 계속");
equal(finishLabel("cherry-pick"), "계속");

// prMethodKey: one key per project, however its path is spelled
equal(prMethodKey("C:\\Repo\\Maestro"), "maestro.prMethod.c:/repo/maestro");
equal(prMethodKey("c:/repo/maestro/"), prMethodKey("C:\\Repo\\Maestro"), "case and slashes don't matter");

// pickPrMethod: the remembered method while the repo allows it, else the first allowed
const both = { merge: true, squash: true };
equal(pickPrMethod(null, both), "merge", "nothing remembered: merge first");
equal(pickPrMethod("squash", both), "squash", "remembered");
equal(pickPrMethod("squash", { merge: true, squash: false }), "merge", "the repo stopped allowing squash");
equal(pickPrMethod("merge", { merge: false, squash: true }), "squash", "merge commits not allowed");
equal(pickPrMethod("rebase", both), "merge", "an unknown stored value is ignored");
equal(pickPrMethod("squash", { merge: false, squash: false }), "squash", "nothing allowed: keep what was remembered, GitHub says why");

// folderMerges: PR 만들기 and 병합 are a worktree's, whichever of its agents is on screen; never the project folder's
equal(folderMerges("C:/p/wt", "C:/p"), true);
equal(folderMerges("C:/p/wt|Codex", "C:/p"), folderMerges("C:/p/wt", "C:/p"), "an agent beside the first answers as its folder");
equal(folderMerges("c:\\P\\wt\\|리뷰", "C:/p"), true);
equal(folderMerges("C:/p", "C:/p"), false, "the project folder: its branch is the base");
equal(folderMerges("c:\\P\\", "C:/p"), false, "however it is spelled");
equal(folderMerges("C:/p|Codex", "C:/p"), false, "an agent added to the project folder");
// (its private copy of the folder rule agrees with worktreeModel.ts)
for (const [f, r] of [["C:/p/wt|Codex", "C:/p"], ["c:\\P\\|x", "C:/p/"], ["C:/p/wt", "c:/P/WT"]]) equal(folderMerges(f, r), folderKey(f) !== folderKey(r), f);

console.log("right-panel-check: ok");
