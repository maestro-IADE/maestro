// The first-run guide's pure parts (FirstRun.tsx; docs/features/ui/first-run.md). No React, so scripts/first-run-check.ts
// can run it under Node.
import type { CliAgent } from "./types";

export type FirstRunStep = "agent" | "project" | "start";
export const FIRST_RUN_STEPS: FirstRunStep[] = ["agent", "project", "start"];

/** What the guide reads: the CLI statuses (null: not read yet), how many projects, whether any agent was made. */
export type FirstRunFacts = { cli: CliAgent[] | null; launchable: (id: string) => boolean; projects: number; agents: number };

/**
 * The facts are all in: the repo list is read and every project's worktrees were read once (or failed to). Before
 * that "no agent yet" would be a lie (store.ts `loadRepos` sets `ready` before it reads the worktrees).
 */
export const firstRunLoaded = (ready: boolean, roots: string[], scanned: string[]) => ready && roots.every((r) => scanned.includes(r));

/** Agents that count for the 첫 에이전트 step: any agent, the project-folder one too. */
export const countAgents = (ws: { isMaestro: boolean; adapterId?: string }[]) => ws.filter((w) => w.isMaestro || !!w.adapterId).length;

/** An agent a new agent can run on now: installed, new enough and logged in (or login unknown). */
export const agentReady = (a: CliAgent, launchable: (id: string) => boolean) => launchable(a.id) && a.status === "ready";

/** Each step done or not: an agent ready, a project added, an agent made. */
export function firstRunDone(f: FirstRunFacts): Record<FirstRunStep, boolean> {
  return {
    agent: !!f.cli?.some((a) => agentReady(a, f.launchable)),
    project: f.projects > 0,
    start: f.agents > 0,
  };
}

/** The step to show: the first one not done; null when all are (the guide has nothing left to do). */
export function firstRunStep(f: FirstRunFacts): FirstRunStep | null {
  const d = firstRunDone(f);
  return FIRST_RUN_STEPS.find((s) => !d[s]) ?? null;
}

/**
 * Opens by itself at launch: the CLI statuses are read, something is left to do and it wasn't closed before.
 * (Reopened by hand from 설정 → 일반 any time.)
 */
export const firstRunAtLaunch = (f: FirstRunFacts, closed: boolean) => !closed && !!f.cli && firstRunStep(f) !== null;

/** The agent the guide offers first: one already installed (to log in), else Claude Code, else the first. */
export function firstRunPick(cli: CliAgent[], launchable: (id: string) => boolean): string | null {
  const ok = cli.filter((a) => launchable(a.id));
  return (ok.find((a) => a.installed) ?? ok.find((a) => a.id === "claude-code") ?? ok[0])?.id ?? null;
}
