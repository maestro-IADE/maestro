import { useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { create } from "zustand";
import { ipc } from "./ipc";
import { Spinner } from "./LogoMotion";
import { ask } from "./ui/Confirm";
import { samePath, useStore, type Worktree } from "./store";
import { isPrimaryKey } from "./worktreeModel";
import { cleanText, discardTitle, dropAgentText, externalText, helpersOf, leadText, losingNote, mergeMethod, othersOf } from "./discardText";
import type { DiscardCheck, DiscardChoice } from "./types";

type Busy = "check" | "remove";

/**
 * Discards under way in this window, and the one that found work to lose (its dialog, drawn by `DiscardHost`). Module
 * state, not a hook's: a menu of any place (a row, a card, a tab) starts a discard, and the dialog stays up whatever
 * happens to the place that opened it (its project folded in the sidebar, its tab closed).
 * `busy`: by agent key (a folder's first agent's key is the folder), "check" while looking for work to lose, "remove"
 * while removing (both run several git commands).
 */
export const useDiscardState = create<{ busy: Record<string, Busy>; losing: { wt: Worktree; check: DiscardCheck; others: string[] } | null }>(() => ({ busy: {}, losing: null }));

const norm = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
const setBusy = (key: string, to: Busy | null) =>
  useDiscardState.setState((s) => {
    const busy = { ...s.busy };
    if (to) busy[key] = to;
    else delete busy[key];
    return { busy };
  });

/**
 * An agent's row is busy while it, or its whole folder, is being discarded. One store hook with one selector, never
 * two hook calls joined by `??`: the second would run only while the first is null, so the number of hooks would
 * change the moment a discard starts and React would throw exactly when the user presses 폐기 (tsc does not see it).
 */
export const useDiscardBusy = (path?: string, folder?: string): Busy | null =>
  useDiscardState((s) => s.busy[norm(path ?? "")] ?? s.busy[norm(folder ?? "")] ?? null);

/** Removes agent `w` (and, for a folder's first agent, what goes with it: the backend's and `remove`'s rule). */
async function finish(w: Worktree, choice: DiscardChoice) {
  const key = norm(w.path);
  setBusy(key, "remove");
  try {
    await ipc.discardWorktree(w.root, w.path, w.branch, choice);
    useStore.getState().remove(w.path);
  } finally {
    setBusy(key, null);
  }
}

/**
 * Discarding a worktree (docs/features/worktrees/discard-worktree.md): its first agent `p`, and with it every other
 * agent working in the folder (the texts name the ones still open: discardText.ts `othersOf`). Asks first:
 * - the project-folder agent: "에이전트 없애기", only the agents and worker links go (the project folder and branch stay);
 * - a worktree made outside Maestro: only the agents are taken off (the folder and branch stay);
 * - any other: what it would lose is checked first; nothing to lose asks once, work to lose opens the dialog with
 *   보관 / 버리기 / 취소 (`DiscardHost`).
 */
export async function discardWorktree(p: Worktree): Promise<void> {
  // (an agent beside the folder's first is never the worktree: only it goes)
  if (!isPrimaryKey(p.path)) return dropAgent(p);
  const key = norm(p.path);
  if (useDiscardState.getState().busy[key]) return;
  setBusy(key, "check");
  try {
    const s = useStore.getState();
    const others = othersOf(s.worktrees, p.path);
    // the Lead and outside worktrees only lose their agents: the folder and branch stay
    if (p.isMaestro || p.external) {
      // its workers' PRs stay (each on its own worker's block from then on); their notes go to nobody
      const prs = p.isMaestro && s.prs.some((r) => !r.hidden && samePath(r.maestroPath, p.path));
      const text = p.isMaestro ? leadText(p.name, prs, others) : externalText(p.name, others);
      setBusy(key, null);
      if (await ask({ ...text, danger: true })) await finish(p, "clean");
      return;
    }
    const check = await ipc.checkDiscard(p.root, p.path, p.branch);
    setBusy(key, null);
    if (check.changes.length || check.commits.length) return useDiscardState.setState({ losing: { wt: p, check, others } });
    if (await ask({ ...cleanText(p.name, p.branch, check, others), danger: true })) await finish(p, "clean");
  } catch (e) {
    useStore.getState().setError(e);
  } finally {
    setBusy(key, null);
  }
}

/**
 * 에이전트 버리기: one agent beside its folder's first (a `--here` helper, an agent the user added). It and its
 * conversation go, and the helpers it made there (the confirmation names them); the folder and what it changed there
 * stay.
 */
export async function dropAgent(w: Worktree): Promise<void> {
  if (isPrimaryKey(w.path)) return;
  const key = norm(w.path);
  if (useDiscardState.getState().busy[key]) return;
  try {
    // the same-folder workers it made go with it (main.rs `goes_with`): the text counts and names the open ones, and
    // says work stops when it or one of them is at work
    const helpers = helpersOf(useStore.getState().worktrees, w.path);
    const running = [w, ...helpers].some((a) => a.status === "RUNNING");
    if (await ask({ ...dropAgentText(w.name, running, helpers.map((h) => h.name)), danger: true })) await finish(w, "clean");
  } catch (e) {
    useStore.getState().setError(e);
  }
}

/** The work-to-lose dialog of this window's discard, when one found work to lose. Once per window (WindowLayers). */
export function DiscardHost(): ReactNode {
  const losing = useDiscardState((s) => s.losing);
  if (!losing) return null;
  return createPortal(
    <DiscardDialog key={losing.wt.path} wt={losing.wt} check={losing.check} others={losing.others} onChoose={(choice) => finish(losing.wt, choice)} onClose={() => useDiscardState.setState({ losing: null })} />,
    document.body,
  );
}

/**
 * The discard of one agent for a caller that holds it: the worktree's for a folder's first agent, the agent's alone
 * for any other. `dialog` is always null now (`DiscardHost` draws it).
 */
export function useDiscard(wt: Worktree | undefined) {
  const busy = useDiscardBusy(wt?.path, wt?.folder);
  const discard = async () => {
    if (wt) await (wt.here ? dropAgent(wt) : discardWorktree(wt));
  };
  return { discard, busy, dialog: null };
}

/**
 * Discarding would lose work: lists it and lets the user keep it on the branch, throw it away (a backup ref stays) or
 * cancel. `others`: the other agents of the folder, whose conversations go too.
 */
function DiscardDialog({ wt, check, others, onChoose, onClose }: {
  wt: Worktree;
  check: DiscardCheck;
  others: string[];
  onChoose: (choice: DiscardChoice) => Promise<void>;
  onClose: () => void;
}) {
  const setError = useStore((s) => s.setError);
  const [busy, setBusy] = useState(false);
  const choose = async (choice: DiscardChoice) => {
    setBusy(true);
    try {
      await onChoose(choice);
    } catch (e) {
      setError(e);
    }
    setBusy(false);
    onClose();
  };
  const list = (items: string[]) => (
    <ul className="discard-list">
      {items.slice(0, 8).map((x) => <li key={x} className="ellipsis" title={x}>{x}</li>)}
      {items.length > 8 && <li className="muted">… 외 {items.length - 8}개</li>}
    </ul>
  );
  const also = losingNote(others);
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div className="modal discard" onKeyDown={(e) => e.key === "Escape" && !busy && onClose()}>
        <h3>{discardTitle(wt.name, others)}</h3>
        <p className="muted small">지우면 잃는 작업이 있어요</p>
        {also && <p className="muted small">{also}</p>}
        {check.changes.length > 0 && (
          <div>
            <div className="small">커밋하지 않은 파일 {check.changes.length}개</div>
            {list(check.changes)}
          </div>
        )}
        {check.commits.length > 0 && (
          <div>
            <div className="small">'{check.base}'에 없는 커밋 {check.commits.length}개</div>
            {list(check.commits)}
          </div>
        )}
        {check.mergedByPr && (
          <p className="muted small">
            {check.mergedByPr.open
              ? `열린 PR #${check.mergedByPr.number}과 원격 브랜치는 남아요 (앱은 원격 브랜치를 지우지 않아요).`
              : `PR #${check.mergedByPr.number}으로 합쳐졌어요 (${mergeMethod(check.mergedByPr.method)}). 그 PR의 머리까지 커밋은 합쳐진 것으로 봐요.`}
          </p>
        )}
        <p className="muted small">
          <b>보관</b>: 폴더와 에이전트만 지우고 브랜치 '{wt.branch}'는 남겨요. 커밋하지 않은 파일은 그 브랜치에 커밋으로 넣어요.
          <br />
          <b>버리기</b>: {check.keepBranch ? "폴더와 에이전트를 지워요(브랜치는 남아요)." : "브랜치까지 지워요."} 되돌릴 수 있게 <code>refs/maestro/trash/</code>에 백업을 남겨요.
          <br />
          .gitignore로 무시한 파일은 어느 쪽이든 지워져요.
        </p>
        <div className="modal-actions">
          <button disabled={busy} onClick={onClose}>취소</button>
          <button className="danger" disabled={busy} onClick={() => choose("discard")}>버리기</button>
          <button className="primary" disabled={busy} autoFocus onClick={() => choose("keep")}>{busy ? <Spinner /> : "보관"}</button>
        </div>
      </div>
    </div>
  );
}
