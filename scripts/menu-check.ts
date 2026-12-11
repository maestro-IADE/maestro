// Which items the worktree menu and the agent menu hold (src/menuModel.ts): the folder's items and the agent's in one
// list while the folder has one agent (the menu as it was before worktrees held several), split once it has more.
// Run: `npm test`.
import { deepStrictEqual, equal, ok } from "node:assert/strict";
import { isUnion, menuIds, opensAgent, without, type MenuFacts, type MenuId, type MenuScope } from "../src/menuModel.ts";

const worker: MenuFacts = { hasAgent: true, chatOnly: false, off: false, primary: true, projectFolder: false, agents: 1 };
const lead: MenuFacts = { ...worker, projectFolder: true };

// one agent in the folder: the same list from either scope
const UNION: MenuId[] = ["open", "openPinned", "split", "window", "terminal", "openIn", "sep", "settings", "addAgent", "addWorker", "view", "sleep", "merge", "unread", "copyBranch", "copyFolder", "sep", "discard"];
equal(isUnion(worker), true);
deepStrictEqual(menuIds("agent", worker), UNION);
deepStrictEqual(menuIds("worktree", worker), UNION);
// (a helper that reported and closed is not counted: `agents` stays 1, and 0 while only a closed one is listed)
deepStrictEqual(menuIds("agent", { ...worker, agents: 0 }), UNION);
// the Lead's folder is the project's own: nothing to merge
deepStrictEqual(menuIds("agent", lead), UNION.filter((id) => id !== "merge"));
deepStrictEqual(menuIds("worktree", lead), UNION.filter((id) => id !== "merge"));

// the menu as it was before 에이전트 추가: 열기, 고정 탭으로 열기, 분할로 열기, 새 창으로 열기, 터미널 열기, …로 열기, ─, 에이전트 설정…, 에이전트 추가,
// 보기 전환, 슬립, 병합·PR 요청, 읽음 표시, 브랜치 이름 복사, 폴더 경로 복사, ─, 폐기…
const TODAY: MenuId[] = ["open", "openPinned", "split", "window", "terminal", "openIn", "sep", "settings", "addWorker", "view", "sleep", "merge", "unread", "copyBranch", "copyFolder", "sep", "discard"];
deepStrictEqual(without(menuIds("agent", worker), ["addAgent"]), TODAY);
deepStrictEqual(without(menuIds("agent", lead), ["addAgent"]), TODAY.filter((id) => id !== "merge"));

// a folder with several agents: the worktree's menu has nothing of one conversation
const three = { ...worker, agents: 3 };
equal(isUnion(three), false);
const wt = menuIds("worktree", three);
deepStrictEqual(wt, ["open", "openPinned", "split", "window", "terminal", "openIn", "sep", "addAgent", "merge", "copyBranch", "copyFolder", "sep", "discard"]);
for (const id of ["settings", "addWorker", "view", "sleep", "unread", "dropAgent"] as MenuId[]) ok(!wt.includes(id), `worktree menu: no ${id}`);
deepStrictEqual(menuIds("worktree", { ...three, projectFolder: true }), wt.filter((id) => id !== "merge"));
// (a worktree menu is the folder's: the same whichever agent's facts it was asked with)
deepStrictEqual(menuIds("worktree", { ...three, primary: false }), wt);
deepStrictEqual(menuIds("worktree", { ...worker, primary: false }), UNION);

// 열기 / 고정 탭으로 열기 / 분할로 열기: the menu's own agent while the folder shows one agent (as before worktrees held
// several: never the file or terminal tab the folder showed last), the worktree's tab once it has more
equal(opensAgent(worker), true);
equal(opensAgent(lead), true);
equal(opensAgent({ ...worker, agents: 0 }), true);
equal(opensAgent({ ...worker, hasAgent: false }), true);
equal(opensAgent(three), false);
// (every list that holds 열기 for one agent is one where the menu's agent is what opens)
for (const f of [worker, lead, { ...worker, agents: 0 }]) ok(isUnion(f) && opensAgent(f));

// its first agent's menu: nothing of the folder, and it cannot go alone (its key is the folder's)
const first = menuIds("agent", three);
deepStrictEqual(first, ["settings", "addWorker", "view", "sleep", "unread"]);
for (const id of ["discard", "dropAgent", "open", "openPinned", "split", "window", "terminal", "openIn", "addAgent", "merge", "copyBranch", "copyFolder"] as MenuId[]) ok(!first.includes(id), `agent menu: no ${id}`);

// an agent beside the first: the same, and 에이전트 버리기 at the end. Never the union, even alone on the list
const other = { ...three, primary: false };
deepStrictEqual(menuIds("agent", other), ["settings", "addWorker", "view", "sleep", "unread", "sep", "dropAgent"]);
deepStrictEqual(menuIds("agent", other).slice(-2), ["sep", "dropAgent"]);
equal(isUnion({ ...other, agents: 1 }), false);
deepStrictEqual(menuIds("agent", { ...other, agents: 1 }), menuIds("agent", other));

// an agent with no terminal view has no 보기 전환; one that is off has no 슬립
ok(!menuIds("agent", { ...worker, chatOnly: true }).includes("view"));
ok(!menuIds("agent", { ...three, chatOnly: true }).includes("view"));
ok(!menuIds("agent", { ...worker, off: true }).includes("sleep"));
ok(!menuIds("agent", { ...other, off: true }).includes("sleep"));
deepStrictEqual(menuIds("agent", { ...other, chatOnly: true, off: true }), ["settings", "addWorker", "unread", "sep", "dropAgent"]);

// a worktree nobody works in: opening it, attaching an agent, its folder
const NONE: MenuId[] = ["open", "attach", "terminal", "openIn", "copyFolder"];
deepStrictEqual(menuIds("agent", { ...worker, hasAgent: false }), NONE);
deepStrictEqual(menuIds("worktree", { ...worker, hasAgent: false }), NONE);
deepStrictEqual(menuIds("worktree", { ...three, hasAgent: false }), NONE);

// the agent header's ⋯: the union without 열기 / 고정 탭으로 열기 (it is on screen already)
const SKIP: MenuId[] = ["open", "openPinned"];
deepStrictEqual(without(menuIds("agent", worker), SKIP), ["split", "window", "terminal", "openIn", "sep", "settings", "addAgent", "addWorker", "view", "sleep", "merge", "unread", "copyBranch", "copyFolder", "sep", "discard"]);
// (in a folder with several agents the header's is the agent list: nothing of it is skipped)
deepStrictEqual(without(menuIds("agent", three), SKIP), first);
deepStrictEqual(without(menuIds("agent", { ...worker, hasAgent: false }), SKIP), ["attach", "terminal", "openIn", "copyFolder"]);

// skipping leaves no separator at an end and none doubled
deepStrictEqual(without(["sep", "open", "sep", "sep", "merge", "sep"], []), ["open", "sep", "merge"]);
deepStrictEqual(without(["open", "sep", "settings", "sep", "discard"], ["settings"]), ["open", "sep", "discard"]);
deepStrictEqual(without(["open", "sep", "discard"], ["discard"]), ["open"]);
deepStrictEqual(without(["open", "sep", "discard"], ["open"]), ["discard"]);
deepStrictEqual(without(menuIds("agent", other), ["dropAgent"]), ["settings", "addWorker", "view", "sleep", "unread"]);
// a tab's worktree items: its own 분할 / 새 창 / 닫기 / 폐기 stand in for these
deepStrictEqual(without(menuIds("worktree", three), ["open", "openPinned", "split", "window", "discard"]), ["terminal", "openIn", "sep", "addAgent", "merge", "copyBranch", "copyFolder"]);
deepStrictEqual(without(menuIds("worktree", worker), ["open", "openPinned", "split", "window", "discard"]), ["terminal", "openIn", "sep", "settings", "addAgent", "addWorker", "view", "sleep", "merge", "unread", "copyBranch", "copyFolder"]);

// 대화 포크 (docs/features/agents/fork.md): an agent's item, after 아래에 새 워크트리, for every agent kind (one that can't
// copy its conversation shows it disabled, agentMenu.tsx); never on a worktree menu of several agents
const forkable = { ...worker, fork: true };
deepStrictEqual(menuIds("agent", forkable), [...UNION.slice(0, UNION.indexOf("addWorker") + 1), "fork", ...UNION.slice(UNION.indexOf("addWorker") + 1)]);
deepStrictEqual(menuIds("agent", { ...three, fork: true }), ["settings", "addWorker", "fork", "view", "sleep", "unread"]);
ok(!menuIds("worktree", { ...three, fork: true }).includes("fork"));
ok(!menuIds("agent", worker).includes("fork"));

// no list starts or ends with a separator or has two in a row, whatever the facts
const bools = [false, true];
for (const scope of ["worktree", "agent"] as MenuScope[])
  for (const hasAgent of bools) for (const chatOnly of bools) for (const off of bools) for (const primary of bools) for (const projectFolder of bools)
    for (const agents of [0, 1, 2, 5]) {
      const f = { hasAgent, chatOnly, off, primary, projectFolder, agents };
      const ids = menuIds(scope, f);
      const say = `${scope} ${JSON.stringify(f)}`;
      ok(ids.length > 0, say);
      ok(ids[0] !== "sep" && ids[ids.length - 1] !== "sep", say);
      ok(!ids.some((id, i) => id === "sep" && ids[i + 1] === "sep"), say);
      // and no item twice
      const items = ids.filter((id) => id !== "sep");
      equal(new Set(items).size, items.length, say);
      // 폐기 and 에이전트 버리기 never together: a menu discards the folder or one agent
      ok(!(ids.includes("discard") && ids.includes("dropAgent")), say);
    }

console.log("menu-check: ok");
