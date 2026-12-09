// What the discard confirmations say (docs/features/worktrees/discard-worktree.md), and which other agents of the
// folder they name. Discarding a folder's first agent is discarding the worktree, so every agent working there goes
// with it: the texts say how many and list them. A worktree with nobody else to name reads as it did before worktrees
// held several agents. No React, no store, no Tauri: scripts/discard-check.ts tests it. Only `import type` here.
import type { DiscardCheck } from "./types";

/** What `ask()` shows (ui/Confirm.tsx `AskOptions`, without `danger`: every one of these is destructive). */
export type DiscardText = { title: string; body: string; list?: string[]; confirm: string };

// Copied, not imported (worktreeModel.ts `folderKey`): Node runs this module for the tests without a bundler.
const norm = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();

/**
 * The names of the other agents that go when `target` (a folder's first agent) is discarded: the agents of its folder
 * that did not report and close, without the target. A closed helper is deleted with the folder without a word, as it
 * always was, so a worktree that only ever ran `--here` helpers keeps the texts of a worktree with one agent.
 */
export const othersOf = (agents: Array<{ path: string; name: string; closed?: boolean; folder: string }>, target: string): string[] => {
  const me = agents.find((a) => norm(a.path) === norm(target));
  const folder = norm(me?.folder ?? target.split("|")[0]);
  return agents.filter((a) => norm(a.folder) === folder && norm(a.path) !== norm(target) && !a.closed).map((a) => a.name);
};

/** How a PR was merged, in words: the user's click (병합 커밋, squash) or GitHub on its own (merge queue, auto-merge, the site). */
export const mergeMethod = (m?: string) => ({ merge: "병합 커밋", squash: "squash", github: "GitHub에서 합침" } as Record<string, string>)[m ?? ""] ?? m ?? "";

const listOf = (others: string[]) => (others.length ? { list: others } : {});

/**
 * What a row or an agent's header says while a discard runs: looking for work to lose (nothing is gone yet, the user
 * may still cancel), then removing. One text for every place: a worktree's discard shows on each agent of its folder,
 * and its check is the long step there (several git commands).
 */
export const busyNote = (busy: "check" | "remove" | null | undefined): string | null => (busy === "check" ? "확인 중…" : busy === "remove" ? "지우는 중…" : null);

/**
 * The agents that go when `target` (an agent beside its folder's first) is dropped alone: the same-folder workers it
 * made with `--here`, and the ones those made, as the backend takes them (main.rs `goes_with`: left without their
 * maker they would never report or close). The walk goes through closed ones too, but only the ones still open are
 * returned: a closed helper is deleted without a word, as it is with its worktree (`othersOf`).
 */
export function helpersOf<A extends { path: string; workers: string[]; closed?: boolean }>(agents: A[], target: string): A[] {
  const folder = norm(target.split("|")[0]);
  const beside = (a: A) => a.path.includes("|") && norm(a.path.split("|")[0]) === folder;
  const out: A[] = [];
  const from = [target];
  while (from.length) {
    const p = norm(from.pop()!);
    const maker = agents.find((a) => norm(a.path) === p);
    if (!maker) continue;
    for (const a of agents) {
      if (!beside(a) || norm(a.path) === norm(target) || out.includes(a)) continue;
      if (!maker.workers.some((w) => norm(w) === norm(a.path))) continue;
      out.push(a);
      from.push(a.path);
    }
  }
  // (in the order the app lists them, the order of the rows the user sees)
  return agents.filter((a) => out.includes(a) && !a.closed);
}

/**
 * 에이전트 버리기: one agent beside the folder's first (a `--here` helper, an agent the user added). It goes, with the
 * same-folder workers it made that are still open (`helpers`, their names: counted and listed); the folder and what
 * was changed there stay. `running`: it or one of them is at work, and that stops.
 */
export const dropAgentText = (name: string, running: boolean, helpers: string[] = []): DiscardText => ({
  title: `에이전트 버리기 · ${name}`,
  body:
    (running ? "지금 하는 일이 멈춰요.\n" : "") +
    (helpers.length
      ? `폴더와 고친 내용은 그대로 두고 이 에이전트와 이 에이전트가 만든 같은 폴더 에이전트 ${helpers.length}개, 그 대화 기록을 지워요.`
      : "폴더와 고친 내용은 그대로 두고 이 에이전트와 대화 기록만 지워요."),
  ...listOf(helpers),
  confirm: "버리기",
});

/** The title of discarding a worktree Maestro made: the agent's while it is alone there, the worktree's with others. */
export const discardTitle = (name: string, others: string[]) => `${others.length ? "워크트리" : "에이전트"} 폐기 · ${name}`;

/**
 * A worktree Maestro made, with nothing to lose (every commit is in the base or in a merged PR, nothing uncommitted):
 * asked once. `check`: what `check_discard` found.
 */
export function cleanText(name: string, branch: string, check: Pick<DiscardCheck, "base" | "keepBranch" | "mergedByPr" | "backup">, others: string[]): DiscardText {
  const pr = check.mergedByPr;
  const chats = others.length ? `에이전트 ${others.length + 1}개의 대화 기록이 모두 사라져요.` : "대화 기록은 사라져요.";
  const body = check.keepBranch
    ? `워크트리 폴더를 지워요. 브랜치 '${branch}'는 남겨요.\n커밋하지 않은 작업은 없어요. ${chats}`
    : pr && !pr.open
      ? `워크트리와 브랜치 '${branch}'를 지워요.\n잃는 작업은 없어요: PR #${pr.number}으로 합쳐졌어요 (${mergeMethod(pr.method)}).${check.backup ? " 로컬 브랜치는 백업 ref를 남기고 지워요." : ""} ${chats}`
      : `워크트리와 브랜치 '${branch}'를 지워요.\n잃는 작업은 없어요: 커밋은 모두 '${check.base}'에 들어가 있어요. ${chats}`;
  const remote = pr?.open ? `\n열린 PR #${pr.number}과 원격 브랜치는 남아요.` : "";
  return { title: discardTitle(name, others), body: body + remote, ...listOf(others), confirm: "폐기" };
}

/** The line the work-to-lose dialog adds under "지우면 잃는 작업이 있어요" while other agents go with the worktree. */
export const losingNote = (others: string[]): string | null => (others.length ? `에이전트 ${others.length + 1}개의 대화 기록도 사라져요` : null);

/** A worktree made outside Maestro: its folder and branch stay, the agents are taken off. */
export const externalText = (name: string, others: string[]): DiscardText => ({
  title: `에이전트 폐기 · ${name}`,
  body: others.length
    ? `폴더는 그대로 두고 에이전트 ${others.length + 1}개를 모두 떼어 내요. 앱 밖에서 만든 워크트리라 브랜치도 남아요.`
    : "폴더는 그대로 두고 에이전트만 떼어 내요. 앱 밖에서 만든 워크트리라 브랜치도 남아요.",
  ...listOf(others),
  confirm: "폐기",
});

/**
 * The project folder's agent: the folder and its branch stay, its agent and worker links go, and the agents added to the project
 * folder with it. `prs`: PRs it asked for are still on show (their cards move to their workers' blocks).
 */
export const leadText = (name: string, prs: boolean, others: string[]): DiscardText => ({
  title: `에이전트 없애기 · ${name}`,
  body:
    "프로젝트 폴더와 브랜치는 그대로 두고, 이 에이전트와 그 아래 에이전트의 연결만 지워요." +
    (others.length ? `\n이 폴더의 다른 에이전트 ${others.length}개도 함께 지워요.` : "") +
    (prs ? "\n에이전트들의 PR 카드는 각 에이전트 블록으로 옮겨 가요. 그 PR의 CI·병합 소식은 더 이상 이 에이전트에게 전하지 않아요." : ""),
  ...listOf(others),
  confirm: "에이전트 없애기",
});
