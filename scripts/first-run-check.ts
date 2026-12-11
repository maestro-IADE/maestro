// 설정 → 시작하기's pure parts (src/firstRunModel.ts). Run: `npm test`.
import { deepStrictEqual, equal } from "node:assert/strict";
import {
  MILESTONES, SETUP_STEPS, countAgents, countRunning, doneCount, firstRunAtLaunch, firstRunDone, firstRunLoaded, firstRunPick, firstRunPickStep, markSeen,
  type FirstRunFacts,
} from "../src/firstRunModel.ts";
import type { CliAgent } from "../src/types.ts";

const a = (id: string, status: CliAgent["status"]): CliAgent => ({
  id, status, installed: status !== "missing", path: null, version: null, minVersion: null, loggedIn: null, installCmd: "", message: "", acp: null,
});
const all = () => true;
const noCodex = (id: string) => id !== "codex";

// nothing installed, nothing picked; notifications on by default (the OS not asked yet)
const fresh: FirstRunFacts = {
  cli: [a("claude-code", "missing"), a("codex", "missing")], launchable: all, defaultAgent: "auto", defaultUsable: false,
  osNotify: "all", notifyGranted: null, projects: 0, agents: 0, running: 0, seen: [],
};
deepStrictEqual(firstRunDone(fresh), { agent: false, default: false, notify: true, project: false, start: false, parallel: false, canvas: false });
equal(firstRunPickStep(firstRunDone(fresh)), "agent");

// 에이전트 설치: only a ready agent this build can run
const agentDone = (f: Partial<FirstRunFacts>) => firstRunDone({ ...fresh, ...f }).agent;
equal(agentDone({ cli: [a("claude-code", "loginRequired")] }), false, "installed but not logged in");
equal(agentDone({ cli: [a("claude-code", "tooOld")] }), false);
equal(agentDone({ cli: [a("codex", "ready")], launchable: noCodex }), false, "ready but not runnable here");
equal(agentDone({ cli: [a("claude-code", "ready")] }), true);
equal(agentDone({ cli: null }), false, "statuses not read yet: unknown, not done");

// 기본 에이전트 선택: a picked agent (not 자동) that can be used now
const defDone = (f: Partial<FirstRunFacts>) => firstRunDone({ ...fresh, ...f }).default;
equal(defDone({ defaultAgent: "auto", defaultUsable: true }), false, "자동 is not a pick");
equal(defDone({ defaultAgent: "codex", defaultUsable: false }), false, "picked but switched off or uninstalled");
equal(defDone({ defaultAgent: "codex", defaultUsable: true }), true);

// OS 알림 켜기: on, and not refused by the OS
const notifyDone = (f: Partial<FirstRunFacts>) => firstRunDone({ ...fresh, ...f }).notify;
equal(notifyDone({ osNotify: "off" }), false);
equal(notifyDone({ osNotify: "waiting", notifyGranted: true }), true);
equal(notifyDone({ osNotify: "all", notifyGranted: false }), false, "the OS refused");

// 프로젝트 · 첫 에이전트
equal(firstRunDone({ ...fresh, projects: 1 }).project, true);
equal(firstRunDone({ ...fresh, agents: 1 }).start, true);

// milestones: seen once stays done; two agents working now counts too
equal(firstRunDone({ ...fresh, running: 1 }).parallel, false);
equal(firstRunDone({ ...fresh, running: 2 }).parallel, true, "happening now");
equal(firstRunDone({ ...fresh, seen: ["parallel"] }).parallel, true, "seen before");
equal(firstRunDone({ ...fresh, seen: ["canvas"] }).canvas, true);
deepStrictEqual(markSeen([], "canvas"), ["canvas"]);
const seen = ["canvas"];
equal(markSeen(seen, "canvas"), seen, "unchanged when seen: no needless settings write");

// counts and the row the page opens on
const d = firstRunDone({ ...fresh, cli: [a("claude-code", "ready")], projects: 1 });
equal(doneCount(d, SETUP_STEPS), 3, "agent, notify, project");
equal(doneCount(d, MILESTONES), 0);
equal(firstRunPickStep(d), "default", "the first setup step left, whatever the order");
const setupAll = firstRunDone({ ...fresh, cli: [a("claude-code", "ready")], defaultAgent: "claude-code", defaultUsable: true, projects: 1, agents: 1 });
equal(firstRunPickStep(setupAll), "parallel", "setup done: the first milestone left");
equal(firstRunPickStep({ ...setupAll, parallel: true, canvas: true }), "agent", "all done: the first row");

// at launch: only a core step (install, project, first agent) opens it; never once closed; waits for the statuses
equal(firstRunAtLaunch(fresh, false), true);
equal(firstRunAtLaunch(fresh, true), false, "closed once: only from the nav");
equal(firstRunAtLaunch({ ...fresh, cli: null }, false), false, "waits for the statuses");
const core = { ...fresh, cli: [a("claude-code", "ready")], projects: 1, agents: 1 };
equal(firstRunAtLaunch(core, false), false, "only 기본 에이전트 left: an existing user isn't interrupted");
equal(firstRunAtLaunch({ ...core, osNotify: "off" }, false), false, "notifications off alone doesn't open it");
equal(firstRunAtLaunch({ ...core, projects: 0 }, false), true);
equal(firstRunAtLaunch({ ...core, cli: [a("claude-code", "loginRequired")] }, false), true, "logged out since");

// the agent offered first in 에이전트 설치
equal(firstRunPick(fresh.cli!, all), "claude-code");
equal(firstRunPick([a("codex", "missing"), a("claude-code", "missing")], all), "claude-code");
equal(firstRunPick([a("claude-code", "missing"), a("antigravity", "loginRequired")], all), "antigravity", "installed first");
equal(firstRunPick([a("codex", "ready")], noCodex), null);

// loaded: only once every project's worktrees were read (ready comes first in loadRepos)
equal(firstRunLoaded(false, [], []), false, "repo list not read");
equal(firstRunLoaded(true, ["C:/p"], []), false, "ready but the worktrees not read yet: no 'no agent' guess");
equal(firstRunLoaded(true, ["C:/p", "C:/q"], ["C:/p"]), false);
equal(firstRunLoaded(true, ["C:/p"], ["C:/p"]), true);
equal(firstRunLoaded(true, [], []), true, "no project: nothing to wait for");

// the project-folder agent counts as an agent (#84: it's just an agent); a bare worktree doesn't
equal(countAgents([{ isMaestro: true, adapterId: "claude-code" }]), 1);
equal(countAgents([{ isMaestro: true }]), 1);
equal(countAgents([{ isMaestro: false }]), 0, "a bare worktree");
equal(countAgents([{ isMaestro: false, adapterId: "codex" }, { isMaestro: false }]), 1);
equal(countRunning([{ isMaestro: false, adapterId: "codex", status: "RUNNING" }, { isMaestro: true, status: "RUNNING" }, { isMaestro: false, adapterId: "codex", status: "IDLE" }]), 2);
equal(countRunning([{ isMaestro: false, status: "RUNNING" }]), 0, "a bare worktree never runs a turn");

console.log("first-run-check: ok");
