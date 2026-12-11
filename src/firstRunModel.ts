// The 시작하기 checklist's pure parts (settings/StartSection.tsx; docs/features/ui/first-run.md). No React, so
// scripts/first-run-check.ts can run it under Node.
import type { CliAgent } from "./types";

/** 설정: the setup steps, in list order (any can be opened in any order). */
export type SetupStep = "agent" | "default" | "notify" | "project" | "start";
/** 마일스톤: the app seen working. */
export type Milestone = "parallel" | "canvas";
export type CheckId = SetupStep | Milestone;
export const SETUP_STEPS: SetupStep[] = ["agent", "default", "notify", "project", "start"];
export const MILESTONES: Milestone[] = ["parallel", "canvas"];
/** The steps without which no agent can work: only these open the page by itself at launch. */
export const CORE_STEPS: SetupStep[] = ["agent", "project", "start"];

/** What the checklist reads, all of it the real state of now (plus the milestones seen before). */
export type FirstRunFacts = {
  /** the CLI statuses; null: not read yet */
  cli: CliAgent[] | null;
  launchable: (id: string) => boolean;
  /** settings `defaultAgent` ("auto" or an agent id) and whether that agent can be used now */
  defaultAgent: string;
  defaultUsable: boolean;
  /** settings `osNotify`, and the OS's answer (null: not asked or not known yet) */
  osNotify: string;
  notifyGranted: boolean | null;
  projects: number;
  agents: number;
  /** agents working a turn right now */
  running: number;
  /** settings `firstRunSeen`: milestones seen happen once */
  seen: string[];
};

/**
 * The facts are all in: the repo list is read and every project's worktrees were read once (or failed to). Before
 * that "no agent yet" would be a lie (store.ts `loadRepos` sets `ready` before it reads the worktrees).
 */
export const firstRunLoaded = (ready: boolean, roots: string[], scanned: string[]) => ready && roots.every((r) => scanned.includes(r));

/** Agents that count for the 첫 에이전트 step: any agent, the project-folder one too. */
export const countAgents = (ws: { isMaestro: boolean; adapterId?: string | null }[]) => ws.filter((w) => w.isMaestro || !!w.adapterId).length;

/** Agents working a turn now (the 동시에 milestone). */
export const countRunning = (ws: { isMaestro: boolean; adapterId?: string | null; status: string }[]) =>
  ws.filter((w) => (w.isMaestro || !!w.adapterId) && w.status === "RUNNING").length;

/** An agent a new agent can run on now: installed, new enough and logged in (or login unknown). */
export const agentReady = (a: CliAgent, launchable: (id: string) => boolean) => launchable(a.id) && a.status === "ready";

/**
 * Each step done or not, from the state of now: an agent ready; a default agent picked (not 자동) that can be used;
 * OS notifications on and not refused by the OS; a project; an agent. Milestones: seen once, or happening now.
 */
export function firstRunDone(f: FirstRunFacts): Record<CheckId, boolean> {
  return {
    agent: !!f.cli?.some((a) => agentReady(a, f.launchable)),
    default: f.defaultAgent !== "auto" && f.defaultUsable,
    notify: f.osNotify !== "off" && f.notifyGranted !== false,
    project: f.projects > 0,
    start: f.agents > 0,
    parallel: f.seen.includes("parallel") || f.running >= 2,
    canvas: f.seen.includes("canvas"),
  };
}

/** How many of `ids` are done. */
export const doneCount = (d: Record<CheckId, boolean>, ids: CheckId[]) => ids.filter((i) => d[i]).length;

/** The row the page opens on: the first setup step left, else the first milestone left, else the first step. */
export function firstRunPickStep(d: Record<CheckId, boolean>): CheckId {
  return SETUP_STEPS.find((s) => !d[s]) ?? MILESTONES.find((m) => !d[m]) ?? SETUP_STEPS[0];
}

/**
 * Opens 설정 → 시작하기 by itself at launch: the CLI statuses are read, a core step is left (no agent can work yet)
 * and the page was never closed. Picking a default agent or notifications alone never opens it.
 */
export const firstRunAtLaunch = (f: FirstRunFacts, closed: boolean) => {
  if (closed || !f.cli) return false;
  const d = firstRunDone(f);
  return CORE_STEPS.some((s) => !d[s]);
};

/** Marks milestone `m` seen in `seen` (unchanged when it was). */
export const markSeen = (seen: string[], m: Milestone) => (seen.includes(m) ? seen : [...seen, m]);

/** The agent the install step offers first: one already installed (to log in), else Claude Code, else the first. */
export function firstRunPick(cli: CliAgent[], launchable: (id: string) => boolean): string | null {
  const ok = cli.filter((a) => launchable(a.id));
  return (ok.find((a) => a.installed) ?? ok.find((a) => a.id === "claude-code") ?? ok[0])?.id ?? null;
}
