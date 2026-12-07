import { useEffect, useMemo, useState } from "react";
import type { ChatItem } from "../chatFold";
import { prsOpened, type OpenedPr } from "../chatPrs";
import { ipc, type PrGlance } from "../ipc";
import { Check, GitMerge, GitPullRequest, X } from "../icons";
import { useStore } from "../store";

// The chat's PR card (docs/features/agents/chat-pr-card.md): under a turn whose own `gh pr create` opened a pull
// request, one line per PR with its state, title, size and CI, read with the user's gh and read again every minute
// while it is open. A press opens it in the browser.

/** while a PR is open, how often its card reads it again (only while the window is in view) */
const EVERY_MS = 60_000;

/** The PRs this turn opened, one card each (nothing when it opened none). */
export function OpenedPrs({ items }: { items: readonly ChatItem[] }) {
  const prs = useMemo(() => prsOpened(items), [items]);
  if (!prs.length) return null;
  return (
    <div className="chat-prs">
      {prs.map((p) => (
        <PrCard key={p.url} pr={p} />
      ))}
    </div>
  );
}

function PrCard({ pr }: { pr: OpenedPr }) {
  const [g, setG] = useState<PrGlance | null>(null);
  const [err, setErr] = useState("");
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let live = true;
    ipc.prGlance(pr.url).then(
      (r) => {
        if (!live) return;
        setG(r);
        setErr("");
      },
      (e) => live && setErr(String(e)),
    );
    return () => void (live = false);
  }, [pr.url, tick]);
  const open = !g || g.state === "OPEN";
  useEffect(() => {
    if (!open) return;
    const t = window.setInterval(() => document.visibilityState === "visible" && setTick((n) => n + 1), EVERY_MS);
    return () => window.clearInterval(t);
  }, [open]);

  const state = g ? (g.state === "MERGED" ? "merged" : g.state === "CLOSED" ? "closed" : g.isDraft ? "draft" : "open") : "unknown";
  const Icon = state === "merged" ? GitMerge : GitPullRequest;
  const name = { merged: "합쳐짐", closed: "닫힘", draft: "초안", open: "열림", unknown: "" }[state];
  const c = g?.checks;
  return (
    <button
      className="chat-pr"
      data-state={state}
      title={`${pr.url}${err ? `\n읽지 못했어요: ${err}` : ""}`}
      onClick={() => void ipc.openLink(pr.url).catch(useStore.getState().setError)}
    >
      <Icon size={14} className="chat-pr-icon" aria-label={name || undefined} />
      <span className="chat-pr-num">#{pr.number}</span>
      <span className="chat-pr-title ellipsis">{g?.title ?? (err ? "PR" : "")}</span>
      {g && (g.additions > 0 || g.deletions > 0) && (
        <span className="chat-pr-size">
          <span className="add">+{g.additions}</span> <span className="del">−{g.deletions}</span>
        </span>
      )}
      {c && c.state !== "none" && (
        <span className="chat-pr-ci" data-ci={c.state} title={c.state === "failure" ? c.failedJobs.map((j) => j.name).filter(Boolean).join(", ") : undefined}>
          {c.state === "success" ? <Check size={12} /> : c.state === "failure" ? <X size={12} /> : <span className="spinner" aria-hidden="true" />}
          {c.state === "success" ? "CI 통과" : c.state === "failure" ? `CI 실패 ${c.failed}` : "CI 도는 중"}
        </span>
      )}
      {state !== "open" && state !== "unknown" && <span className="chat-pr-state">{name}</span>}
    </button>
  );
}
