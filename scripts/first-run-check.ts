// The first-run guide's pure parts (src/firstRunModel.ts). Run: `npm test`.
import { deepStrictEqual, equal } from "node:assert/strict";
import { countAgents, firstRunAtLaunch, firstRunLoaded, firstRunDone, firstRunPick, firstRunStep } from "../src/firstRunModel.ts";
import type { CliAgent } from "../src/types.ts";

const a = (id: string, status: CliAgent["status"]): CliAgent => ({
  id, status, installed: status !== "missing", path: null, version: null, minVersion: null, loggedIn: null, installCmd: "", message: "", acp: null,
});
const all = () => true;
const noCodex = (id: string) => id !== "codex";

// nothing installed: start at the agent step
const fresh = { cli: [a("claude-code", "missing"), a("codex", "missing")], launchable: all, projects: 0, agents: 0 };
equal(firstRunStep(fresh), "agent");
deepStrictEqual(firstRunDone(fresh), { agent: false, project: false, start: false });
// installed but not logged in is not done yet
equal(firstRunStep({ ...fresh, cli: [a("claude-code", "loginRequired")] }), "agent");
equal(firstRunStep({ ...fresh, cli: [a("claude-code", "tooOld")] }), "agent");
// a ready agent this build can't run doesn't count
equal(firstRunStep({ ...fresh, cli: [a("codex", "ready")], launchable: noCodex }), "agent");
// skips what's done
equal(firstRunStep({ ...fresh, cli: [a("claude-code", "ready")] }), "project");
equal(firstRunStep({ ...fresh, cli: [a("claude-code", "ready")], projects: 1 }), "start");
equal(firstRunStep({ ...fresh, cli: [a("claude-code", "ready")], projects: 1, agents: 1 }), null);
equal(firstRunStep({ ...fresh, projects: 1, agents: 1 }), "agent", "agent step even with a project and an agent (CLI uninstalled since)");
// statuses not read yet: unknown, not "nothing installed"
equal(firstRunStep({ ...fresh, cli: null }), "agent");

// at launch
equal(firstRunAtLaunch(fresh, false), true);
equal(firstRunAtLaunch(fresh, true), false, "closed once: only by hand");
equal(firstRunAtLaunch({ ...fresh, cli: null }, false), false, "waits for the statuses");
equal(firstRunAtLaunch({ ...fresh, cli: [a("claude-code", "ready")], projects: 1, agents: 1 }, false), false, "all done");

// the agent offered first
equal(firstRunPick(fresh.cli, all), "claude-code");
equal(firstRunPick([a("codex", "missing"), a("claude-code", "missing")], all), "claude-code");
equal(firstRunPick([a("claude-code", "missing"), a("antigravity", "loginRequired")], all), "antigravity", "installed first");
equal(firstRunPick([a("codex", "ready")], noCodex), null);

// loaded: only once every project's worktrees were read (ready comes first in loadRepos)
equal(firstRunLoaded(false, [], []), false, "repo list not read");
equal(firstRunLoaded(true, ["C:/p"], []), false, "ready but the worktrees not read yet: no 'no agent' guess");
equal(firstRunLoaded(true, ["C:/p", "C:/q"], ["C:/p"]), false);
equal(firstRunLoaded(true, ["C:/p"], ["C:/p"]), true);
equal(firstRunLoaded(true, [], []), true, "no project: nothing to wait for");

// the project-folder agent counts as an agent (#84: it's just an agent)
equal(countAgents([{ isMaestro: true, adapterId: "claude-code" }]), 1);
equal(countAgents([{ isMaestro: true }]), 1);
equal(countAgents([{ isMaestro: false }]), 0, "a bare worktree");
equal(countAgents([{ isMaestro: false, adapterId: "codex" }, { isMaestro: false }]), 1);
equal(firstRunStep({ ...fresh, cli: [a("claude-code", "ready")], projects: 1, agents: countAgents([{ isMaestro: true }]) }), null, "a user with only a project-folder agent has nothing left");

console.log("first-run-check: ok");
