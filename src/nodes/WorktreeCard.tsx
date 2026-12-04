import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { isImeComposing } from "../ime";
import { Spinner } from "../LogoMotion";
import { Ellipsis, Maximize2, Minimize2, PersonaIcon } from "../icons";
import { useAgentMenu } from "../agentMenu";
import { Handle, Position, useReactFlow, type NodeProps } from "@xyflow/react";
import { ipc } from "../ipc";
import { AgentGlyph, WorkerDots, glyphState, statusText } from "../status";
import { samePath, selectAttention, usePr, useStore, useWaiting, useWorktree } from "../store";
import type { WorktreeCardNode } from "../types";
import { GRID, RefTags, useAgentBoot, useChat, useFold } from "./AgentNode";
import { lastText } from "../chatFold";
import { AgentLogo, agentLabel } from "../agents";
import { useSettings } from "../settings";
import { AttachAgent } from "./AttachAgent";
import { PrChip } from "./PrCard";
import { cardItem, ciOf } from "../attention";
import { AttentionRow, MergeDiff, openAgent } from "./Attention";
import { lastAnswer, parseReport, reportSummary } from "../report";
import { AgentRows, useCardAgents } from "./AgentRows";

// 13 × 11 grid cells
export const CARD_SIZE = { width: 14 * GRID, height: 11 * GRID };
/** folded: just the header, the persona / document tags (two lines, when there are any) and the prompt box */
export const CARD_COMPACT = { width: 14 * GRID, height: 4 * GRID };
/**
 * An open card's height with `rows` agent rows in it (AgentRows.tsx): a grid cell each, five at most (four agents and
 * the `+N` row). The card's first agent has a row too once it has company; with none the card is its plain size.
 */
export const cardHeight = (rows: number) => CARD_SIZE.height + Math.min(rows, 5) * GRID;

const SIDES = { top: Position.Top, right: Position.Right, bottom: Position.Bottom, left: Position.Left };

/**
 * The Lead's canvas: what one worktree is up to, with a quick prompt box. Double-click opens it. The card is the
 * worktree's: its head, status line, report, last answer and prompt box are its first agent's (whose name is the
 * worktree's name); the other agents of the folder are rows in it, the first agent's row on top
 * (two-level-canvas.md "워크트리 카드와 에이전트 줄"). A worktree with one agent has no rows.
 */
export function WorktreeCard({ id, data, height }: NodeProps<WorktreeCardNode>) {
  const wt = useWorktree(data.worktreePath);
  const tags = !!wt && wt.personas.length + wt.docs.length > 0;
  const rows = useCardAgents(data.worktreePath);
  const want = cardHeight(rows.length);
  const setFolded = useFold(id, (compact) => ({ size: compact ? CARD_COMPACT : { width: CARD_SIZE.width, height: want }, data: { ...data, compact } }));
  const { updateNode, getNode } = useReactFlow();
  // folded, the card is as tall as its content (one header line, or two with tags): the block follows it
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = box.current;
    if (!data.compact || !el) return;
    const fit = () => updateNode(id, (n) => (n.height === el.offsetHeight ? {} : { height: el.offsetHeight }));
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, [data.compact, tags]);
  // open, the card is its plain size plus a grid cell per agent row: it grows when an agent joins the folder and
  // shrinks back when that one closes or is discarded (also after an undo brought an older height back: `height`).
  // A card that is that tall already is left alone: with one agent nothing is ever written
  useLayoutEffect(() => {
    if (!data.compact && getNode(id)?.height !== want) updateNode(id, { height: want });
  }, [data.compact, want, height]);
  const waiting = useWaiting(data.worktreePath);
  // what waits on this worker (its approval, its terminal question, the trust question, its branch's merge request):
  // answered right here, in the prompt box's place (the same height, so the card doesn't grow into its neighbours).
  // With several agents in the card: the first of them, in row order, that has one (so the card also says so while
  // any of them waits)
  const item = useStore((s) => {
    const items = selectAttention(s);
    for (const a of rows) {
      const i = cardItem(items, a.path);
      if (i) return i;
    }
    return rows.length ? undefined : cardItem(items, data.worktreePath);
  });
  // (the agent it waits on: [열기] opens that one)
  const asker = (item && rows.find((a) => cardItem([item], a.path))?.path) || data.worktreePath;
  const [diff, setDiff] = useState<number | null>(null);
  const pr = usePr(data.worktreePath);
  const chat = useChat(wt?.root ?? "", data.worktreePath);
  const last = useMemo(() => lastText(chat), [chat]);
  // the done report at the end of the latest answer, read by the app (derived, never drawn by an agent)
  const answer = useMemo(() => lastAnswer(chat), [chat]);
  const report = useMemo(() => (answer === null ? null : reportSummary(parseReport(answer))), [answer]);
  const [changed, setChanged] = useState<number | null>(null);
  const [summary, setSummary] = useState<string | null>(null);
  const running = wt?.status === "RUNNING";
  // a card only shows its agent: opening the Lead canvas starts none of them (sending does, in the backend). The
  // start-up states below show only once a send ran into one (the folder trust question, a launch failure)
  const [woken, setWoken] = useState(false);
  const { boot, retry, trust } = useAgentBoot(wt?.root ?? "", data.worktreePath, !!wt?.adapterId && woken);
  const ready = !woken || boot === "ready";
  const shown = woken ? boot : "ready";

  // refresh the change count whenever a turn starts or ends
  useEffect(() => {
    ipc.gitStatus(wt?.folder ?? data.worktreePath).then((f) => setChanged(f.length)).catch(() => setChanged(null));
  }, [data.worktreePath, wt?.folder, wt?.status]);

  // Haiku summary of the latest answer. The backend keeps one per answer, so a visit shows the cached one
  // at once and Haiku runs only when an answer has no summary yet (right after a turn ends).
  const [summarizing, setSummarizing] = useState(false);
  const { assistantAgent, assistantModel } = useSettings();
  // only what the transcript holds asks for a summary: live text deltas (chat runtime) keep coming ~every 50ms and
  // can outlast the turn's end (Claude writes end_turn before the answer line): `durable` counts durable events only
  const durable = chat.durable;
  useEffect(() => {
    if (!wt || running || !durable || assistantAgent === "off") return setSummary(null);
    let live = true;
    setSummarizing(true);
    ipc.summarize(wt.root, wt.path, assistantAgent, assistantModel)
      .then((s) => live && setSummary(s))
      .catch(() => {})
      .finally(() => live && setSummarizing(false));
    return () => {
      live = false;
    };
  }, [wt?.root, running, durable, assistantAgent, assistantModel]);

  // the card stands for the worktree: its menu is the worktree's (with one agent in the folder, the one menu it
  // always had; each row opens its own agent's). An agent beside nobody listed has a card, and a menu, of its own
  const agentMenu = useAgentMenu(wt, wt?.here ? "agent" : "worktree");
  if (!wt) return null;
  // what ⋯ says it opens: the worktree's menu once the card has agent rows (the sidebar's card head says the same)
  const menuLabel = rows.length && !wt.here ? "워크트리 메뉴" : "에이전트 메뉴";
  return (
    <>
    {/* connection points on every side: lines go Maestro ↔ worker (Canvas uses loose connection mode). Outside the
        card: it clips what overflows, and a point sits half outside it */}
    {(["top", "right", "bottom", "left"] as const).map((side) => (
      <Handle key={side} id={side} type="source" position={SIDES[side]} className="wt-handle" />
    ))}
    <div
      ref={box}
      // ⋯ in the head or a right click anywhere on the card: the agent's menu (the sidebar row's), the worktree's
      // when the card has agent rows (a row's own right click opens that agent's)
      onContextMenu={(e) => {
        e.preventDefault();
        agentMenu.open({ x: e.clientX, y: e.clientY }, e.currentTarget);
      }}
      className="node wt-card" data-compact={data.compact || undefined} data-waiting={waiting || !!item || undefined} data-maestro={wt.isMaestro || undefined}>
      <header>
        <AgentGlyph w={wt} />
        <b className="ellipsis" title={`${wt.name}\n${wt.isMaestro ? `프로젝트 폴더 · ${wt.branch}` : `브랜치 ${wt.branch}`}`}>{wt.name}</b>
        {wt.isMaestro && <span className="muted small">에이전트 {wt.workers.length}</span>}
        {/* folded, the rows are away: a dot per agent beside the first one (the head's glyph is the first agent's) */}
        {data.compact && rows.length > 1 && <WorkerDots paths={rows.slice(1).map((a) => a.path)} max={4} label="에이전트" />}
        <span className="spacer" />
        {wt.external && <span className="ext-badge" title="앱 밖에서 만든 워크트리 (폐기해도 폴더는 그대로)">외부</span>}
        <PrChip path={data.worktreePath} />
        <span className="agent-tag muted small"><AgentLogo id={wt.adapterId} size={14} />{agentLabel(wt.adapterId)}</span>
        <button
          className="icon nodrag wt-card-fold"
          title={data.compact ? "펼치기" : "작게 접기"}
          aria-label={data.compact ? "펼치기" : "작게 접기"}
          onClick={() => setFolded(!data.compact)}
          onDoubleClick={(e) => e.stopPropagation()}
        >
          {data.compact ? <Maximize2 size={14} /> : <Minimize2 size={14} />}
        </button>
        <button
          className="icon nodrag wt-card-fold"
          title={menuLabel}
          aria-label={menuLabel}
          onClick={(e) => agentMenu.open(e.currentTarget, e.currentTarget)}
          onDoubleClick={(e) => e.stopPropagation()}
        >
          <Ellipsis size={14} />
        </button>
        {/* folded, the tags sit in the name area, under the name */}
        {data.compact && <RefTags wt={wt} />}
      </header>
      {!data.compact && <div className="wt-card-body">
        <AgentRows agents={rows} />
        {wt.description && <div className="wt-card-desc muted small">{wt.description}</div>}
        {!!wt.personas.length && (
          <div className="wt-card-personas">
            {wt.personas.map((p) => <span key={p} className="persona-badge" title="연결된 페르소나"><PersonaIcon />{p}</span>)}
          </div>
        )}
        <div className="wt-card-meta small">
          <span className={waiting ? "wt-card-waiting" : "muted"}>{statusText(glyphState({ status: wt.status, waiting, unread: wt.unread, noAgent: !wt.adapterId }))}</span>
          <span className="muted">· {changed === null ? "변경 확인 중" : changed ? `변경 ${changed}개 파일` : "변경 없음"}</span>
          {pr?.state === "OPEN" && ciOf(pr) === "failure" && <span className="pr-ci-fail">· CI 실패 {pr.checks.failed}</span>}
        </div>
        {!running && report && !wt.isMaestro && (
          <div className="wt-card-report small" data-tone={report.tone} title={report.detail}>
            <span className="wt-card-report-tag">보고</span>
            <span className="ellipsis">{report.text}</span>
          </div>
        )}
        <div className="wt-card-last">
          {!wt.adapterId ? (
            <AttachAgent wt={wt} compact />
          ) : shown === "starting" ? (
            <span className="muted"><Spinner /> {agentLabel(wt.adapterId)} 준비 중…</span>
          ) : shown === "trust" ? (
            <span>
              처음 여는 프로젝트라 신뢰 확인이 필요해요.
              {/* the 확인할 일 line below has [신뢰] while the backend says it waits */}
              {!(item?.kind === "trust" && samePath(asker, wt.path)) && (
                <>
                  {" "}
                  <button className="nodrag" onClick={trust}>신뢰하고 시작</button>
                </>
              )}
            </span>
          ) : typeof shown === "object" ? (
            <span className="err">
              {shown.error} <button className="nodrag" onClick={retry}>다시 시도</button>
            </span>
          ) : running ? (
            <span className="muted">{last || "작업 중…"}</span>
          ) : summary ? (
            <span title={last}>{summary}</span>
          ) : summarizing ? (
            <span className="muted"><Spinner /> 답변 요약 중…</span>
          ) : (
            last || <span className="muted">아직 대화가 없어요</span>
          )}
        </div>
      </div>}
      {item && (
        <div className="wt-card-attn" onDoubleClick={(e) => e.stopPropagation()}>
          {/* [열기] opens the agent it waits on (the merge request's Maestro is the canvas it's on) */}
          <AttentionRow item={item} size="compact" onOpen={() => openAgent(asker)} onDiff={setDiff} />
        </div>
      )}
      {/* kept mounted under the line, so a half-typed instruction survives an approval */}
      {wt.adapterId && <QuickPrompt root={wt.root} path={wt.path} ready={ready} hidden={!!item} onBlocked={() => setWoken(true)} />}
      {diff != null && <MergeDiff id={diff} onClose={() => setDiff(null)} />}
    </div>
    </>
  );
}

/** One-line prompt straight to this worktree's agent, without opening it. */
function QuickPrompt({ root, path, ready, hidden, onBlocked }: { root: string; path: string; ready: boolean; hidden?: boolean; onBlocked: () => void }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const setError = useStore((s) => s.setError);
  const field = useRef<HTMLInputElement>(null);
  const send = async () => {
    if (!text.trim() || busy) return;
    setBusy(true);
    try {
      await ipc.send(root, path, text);
      setText("");
    } catch (e) {
      // the agent couldn't take it (the folder trust question, a failed start): the card shows why, with its button
      if (/신뢰|시작|실행/.test(String(e))) onBlocked();
      else setError(e);
    }
    setBusy(false);
    field.current?.focus(); // the next instruction goes right in
  };
  return (
    <div className="wt-card-prompt nodrag" hidden={hidden} onDoubleClick={(e) => e.stopPropagation()}>
      <input
        ref={field}
        value={text}
        // read-only (not disabled) while sending, so the field keeps the focus for the next instruction
        readOnly={busy}
        disabled={!ready}
        placeholder={!ready ? "준비 중…" : busy ? "보내는 중…" : "바로 지시하기 · Enter"}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !isImeComposing(e)) send();
        }}
      />
      <button className="primary" disabled={!text.trim() || busy || !ready} onClick={send}>보내기</button>
    </div>
  );
}
