// What the discard confirmations say (src/discardText.ts): a worktree with one agent reads word for word as before
// worktrees held several, and one with others names and counts them. Run: `npm test`.
import { deepStrictEqual, equal, ok } from "node:assert/strict";
import { busyNote, cleanText, discardTitle, dropAgentText, externalText, helpersOf, leadText, losingNote, mergeMethod, othersOf } from "../src/discardText.ts";
import { visibleIn } from "../src/worktreeModel.ts";

const NONE: string[] = [];
const check = { base: "main", keepBranch: false, mergedByPr: null, backup: false };

// ---------- nobody else in the folder: the texts as they were (copied from discard.tsx before the split) ----------

// a worktree Maestro made, nothing to lose: every commit is in the base
deepStrictEqual(cleanText("api", "agent-3", check, NONE), {
  title: "에이전트 폐기 · api",
  body: "워크트리와 브랜치 'agent-3'를 지워요.\n잃는 작업은 없어요: 커밋은 모두 'main'에 들어가 있어요. 대화 기록은 사라져요.",
  confirm: "폐기",
});
// it checked out a branch that was there before: the branch stays
deepStrictEqual(cleanText("api", "fix/login", { ...check, keepBranch: true }, NONE), {
  title: "에이전트 폐기 · api",
  body: "워크트리 폴더를 지워요. 브랜치 'fix/login'는 남겨요.\n커밋하지 않은 작업은 없어요. 대화 기록은 사라져요.",
  confirm: "폐기",
});
// merged by its PR (a squash leaves a backup ref of the local branch)
deepStrictEqual(cleanText("api", "agent-3", { ...check, mergedByPr: { number: 12, method: "squash" }, backup: true }, NONE), {
  title: "에이전트 폐기 · api",
  body: "워크트리와 브랜치 'agent-3'를 지워요.\n잃는 작업은 없어요: PR #12으로 합쳐졌어요 (squash). 로컬 브랜치는 백업 ref를 남기고 지워요. 대화 기록은 사라져요.",
  confirm: "폐기",
});
deepStrictEqual(cleanText("api", "agent-3", { ...check, mergedByPr: { number: 12, method: "merge" } }, NONE), {
  title: "에이전트 폐기 · api",
  body: "워크트리와 브랜치 'agent-3'를 지워요.\n잃는 작업은 없어요: PR #12으로 합쳐졌어요 (병합 커밋). 대화 기록은 사라져요.",
  confirm: "폐기",
});
// its PR is still open: the PR and the remote branch stay
deepStrictEqual(cleanText("api", "agent-3", { ...check, mergedByPr: { number: 7, open: true } }, NONE), {
  title: "에이전트 폐기 · api",
  body: "워크트리와 브랜치 'agent-3'를 지워요.\n잃는 작업은 없어요: 커밋은 모두 'main'에 들어가 있어요. 대화 기록은 사라져요.\n열린 PR #7과 원격 브랜치는 남아요.",
  confirm: "폐기",
});
deepStrictEqual(cleanText("api", "fix/login", { ...check, keepBranch: true, mergedByPr: { number: 7, open: true } }, NONE), {
  title: "에이전트 폐기 · api",
  body: "워크트리 폴더를 지워요. 브랜치 'fix/login'는 남겨요.\n커밋하지 않은 작업은 없어요. 대화 기록은 사라져요.\n열린 PR #7과 원격 브랜치는 남아요.",
  confirm: "폐기",
});
// work to lose: the dialog's title, and no line more
equal(discardTitle("api", NONE), "에이전트 폐기 · api");
equal(losingNote(NONE), null);
// a worktree made outside Maestro
deepStrictEqual(externalText("legacy", NONE), {
  title: "에이전트 폐기 · legacy",
  body: "폴더는 그대로 두고 에이전트만 떼어 내요. 앱 밖에서 만든 워크트리라 브랜치도 남아요.",
  confirm: "폐기",
});
// the project folder's agent, with and without PRs it asked for
deepStrictEqual(leadText("shop", false, NONE), {
  title: "에이전트 없애기 · shop",
  body: "프로젝트 폴더와 브랜치는 그대로 두고, 이 에이전트와 그 아래 에이전트의 연결만 지워요.",
  confirm: "에이전트 없애기",
});
deepStrictEqual(leadText("shop", true, NONE), {
  title: "에이전트 없애기 · shop",
  body: "프로젝트 폴더와 브랜치는 그대로 두고, 이 에이전트와 그 아래 에이전트의 연결만 지워요.\n에이전트들의 PR 카드는 각 에이전트 블록으로 옮겨 가요. 그 PR의 CI·병합 소식은 더 이상 이 에이전트에게 전하지 않아요.",
  confirm: "에이전트 없애기",
});
equal(mergeMethod("github"), "GitHub에서 합침");
equal(mergeMethod("rebase"), "rebase");
equal(mergeMethod(), "");

// ---------- who else goes with a folder's first agent ----------

const a = (path: string, name: string, closed = false) => ({ path, name, closed, folder: path.split("|")[0] });
// helpers that reported and closed are deleted without a word: a worktree that only ever ran them has nobody to name
const helpersOnly = [a("C:/p/wt", "api"), a("C:/p/wt|검토", "검토", true), a("C:/p/wt|리뷰", "리뷰", true), a("C:/p/other", "ui")];
deepStrictEqual(othersOf(helpersOnly, "C:/p/wt"), []);
deepStrictEqual(cleanText("api", "agent-3", check, othersOf(helpersOnly, "C:/p/wt")), cleanText("api", "agent-3", check, NONE));
// an agent the user added beside them: it alone
const withPeer = [...helpersOnly, a("c:\\P\\wt|Codex", "Codex")];
deepStrictEqual(othersOf(withPeer, "C:/p/wt"), ["Codex"]);
// (however the target is spelled; never another folder's agents, never the target)
deepStrictEqual(othersOf(withPeer, "c:\\p\\WT\\"), ["Codex"]);
deepStrictEqual(othersOf(withPeer, "C:/p/other"), []);
// a helper still at work is named
deepStrictEqual(othersOf([a("C:/p/wt", "api"), a("C:/p/wt|검토", "검토"), a("C:/p/wt|Codex", "Codex")], "C:/p/wt"), ["검토", "Codex"]);
// the same agents the menus count (worktreeModel.ts `visibleIn`), without the target: MenuFacts.agents - 1
for (const list of [helpersOnly, withPeer]) equal(othersOf(list, "C:/p/wt").length, visibleIn(list, "C:/p/wt").length - 1);
// asked for an agent beside the first: the others of its folder (the first one too)
deepStrictEqual(othersOf(withPeer, "c:\\P\\wt|Codex"), ["api"]);

// ---------- two others: named and counted ----------

const two = ["Codex", "리뷰"];
deepStrictEqual(cleanText("api", "agent-3", check, two), {
  title: "워크트리 폐기 · api",
  body: "워크트리와 브랜치 'agent-3'를 지워요.\n잃는 작업은 없어요: 커밋은 모두 'main'에 들어가 있어요. 에이전트 3개의 대화 기록이 모두 사라져요.",
  list: two,
  confirm: "폐기",
});
deepStrictEqual(cleanText("api", "fix/login", { ...check, keepBranch: true, mergedByPr: { number: 7, open: true } }, two), {
  title: "워크트리 폐기 · api",
  body: "워크트리 폴더를 지워요. 브랜치 'fix/login'는 남겨요.\n커밋하지 않은 작업은 없어요. 에이전트 3개의 대화 기록이 모두 사라져요.\n열린 PR #7과 원격 브랜치는 남아요.",
  list: two,
  confirm: "폐기",
});
deepStrictEqual(cleanText("api", "agent-3", { ...check, mergedByPr: { number: 12, method: "squash" }, backup: true }, two).body,
  "워크트리와 브랜치 'agent-3'를 지워요.\n잃는 작업은 없어요: PR #12으로 합쳐졌어요 (squash). 로컬 브랜치는 백업 ref를 남기고 지워요. 에이전트 3개의 대화 기록이 모두 사라져요.");
equal(discardTitle("api", two), "워크트리 폐기 · api");
equal(losingNote(two), "에이전트 3개의 대화 기록도 사라져요");
equal(losingNote(["Codex"]), "에이전트 2개의 대화 기록도 사라져요");
// outside worktree: the title stays the agent's (nothing of the worktree is deleted), the body counts them all
deepStrictEqual(externalText("legacy", two), {
  title: "에이전트 폐기 · legacy",
  body: "폴더는 그대로 두고 에이전트 3개를 모두 떼어 내요. 앱 밖에서 만든 워크트리라 브랜치도 남아요.",
  list: two,
  confirm: "폐기",
});
// the project folder's agent: the others of the project folder are counted without it, and the PR sentence stays last
deepStrictEqual(leadText("shop", false, two), {
  title: "에이전트 없애기 · shop",
  body: "프로젝트 폴더와 브랜치는 그대로 두고, 이 에이전트와 그 아래 에이전트의 연결만 지워요.\n이 폴더의 다른 에이전트 2개도 함께 지워요.",
  list: two,
  confirm: "에이전트 없애기",
});
const leadPr = leadText("shop", true, two);
equal(leadPr.body, "프로젝트 폴더와 브랜치는 그대로 두고, 이 에이전트와 그 아래 에이전트의 연결만 지워요.\n이 폴더의 다른 에이전트 2개도 함께 지워요.\n에이전트들의 PR 카드는 각 에이전트 블록으로 옮겨 가요. 그 PR의 CI·병합 소식은 더 이상 이 에이전트에게 전하지 않아요.");
ok(leadPr.body.endsWith(leadText("shop", true, NONE).body.split("\n")[1]));
deepStrictEqual(leadPr.list, two);

// ---------- 에이전트 버리기: any agent beside the folder's first ----------

deepStrictEqual(dropAgentText("Codex", false), {
  title: "에이전트 버리기 · Codex",
  body: "폴더와 고친 내용은 그대로 두고 이 에이전트와 대화 기록만 지워요.",
  confirm: "버리기",
});
// at work: that stops, said first
const running = dropAgentText("Codex", true);
equal(running.title, "에이전트 버리기 · Codex");
equal(running.body, "지금 하는 일이 멈춰요.\n폴더와 고친 내용은 그대로 두고 이 에이전트와 대화 기록만 지워요.");
ok(running.body.startsWith("지금 하는 일이 멈춰요.\n"));
equal(running.confirm, "버리기");

// the same-folder workers it made go with it (main.rs `goes_with`): counted and named, and work stops when one runs
{
  const F = "C:/p/wt";
  const a = (path: string, name: string, workers: string[] = [], closed = false) => ({ path, name, workers, closed });
  const agents = [
    a(F, "wt", [`${F}|Codex`, `${F}|own`, "C:/p/other"]),
    a(`${F}|Codex`, "Codex", [`${F}|review`, `${F}|done`, "C:/p/far"]),
    a(`${F}|review`, "검토", [`${F}|deep`]),
    a(`${F}|deep`, "깊이"),
    a(`${F}|done`, "끝난 것", [`${F}|under`], true),
    a(`${F}|under`, "그 아래"),
    a(`${F}|own`, "첫 에이전트의 에이전트"),
    a("C:/p/far", "다른 워크트리", [`${F}|own`]),
    a("C:/p/other", "other"),
  ];
  const names = (target: string) => helpersOf(agents, target).map((h) => h.name);
  // a peer with open helpers: its own, the helper of its helper, and what a closed one made; the closed one is not
  // named (it goes without a word, as with its worktree)
  deepStrictEqual(names(`${F}|Codex`), ["검토", "깊이", "그 아래"]);
  // (a worker in another folder is not a helper: it stays; nor is what the folder's first agent made)
  ok(!names(`${F}|Codex`).includes("다른 워크트리") && !names(`${F}|Codex`).includes("첫 에이전트의 에이전트"));
  // a helper that made its own helper
  deepStrictEqual(names(`${F}|review`), ["깊이"]);
  // nobody under it; an agent that is not listed; any case and slashes
  deepStrictEqual(names(`${F}|deep`), []);
  deepStrictEqual(names(`${F}|gone`), []);
  deepStrictEqual(names("c:\\p\\WT|codex"), names(`${F}|Codex`));
  // a loop in the links ends, and never names the agent itself
  const loop = [a(`${F}|x`, "x", [`${F}|y`]), a(`${F}|y`, "y", [`${F}|x`])];
  deepStrictEqual(helpersOf(loop, `${F}|x`).map((h) => h.name), ["y"]);

  deepStrictEqual(dropAgentText("Codex", false, ["검토", "깊이"]), {
    title: "에이전트 버리기 · Codex",
    body: "폴더와 고친 내용은 그대로 두고 이 에이전트와 이 에이전트가 만든 같은 폴더 에이전트 2개, 그 대화 기록을 지워요.",
    list: ["검토", "깊이"],
    confirm: "버리기",
  });
  // one of them at work (or the agent itself): that stops, said first
  equal(dropAgentText("Codex", true, ["검토"]).body, "지금 하는 일이 멈춰요.\n폴더와 고친 내용은 그대로 두고 이 에이전트와 이 에이전트가 만든 같은 폴더 에이전트 1개, 그 대화 기록을 지워요.");
  // nobody goes with it: the text as it was
  deepStrictEqual(dropAgentText("Codex", false, []), dropAgentText("Codex", false));
  ok(!("list" in dropAgentText("Codex", false)));
}

// ---------- while a discard runs: what the rows and the agent's header say ----------

// looking for work to lose is not removing yet (a worktree's check shows on every agent row of its folder)
equal(busyNote("check"), "확인 중…");
equal(busyNote("remove"), "지우는 중…");
equal(busyNote(null), null);
equal(busyNote(undefined), null);

console.log("discard-check: ok");
