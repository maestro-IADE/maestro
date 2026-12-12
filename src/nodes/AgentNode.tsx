import { createContext, Fragment, memo, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { keys } from "../shortcuts";
import { isImeComposing } from "../ime";
import { LogoMotion, Spinner } from "../LogoMotion";
import { cancelDictation, dictating, finishAndWait, toggleDictation, useDictation, useDictationTarget } from "../voice/dictation";
import { DictationBar } from "../voice/DictationBar";
import { insertPhrase, VOICE_KEYS } from "../voice/voiceModel";
import { useVoice } from "../voice/voiceSettings";
import { ArrowUp, BookOpen, CaretIcon, ChevronDown, ChevronUp, Copy, CornerDownRight, DocIcon, Ellipsis, LayoutGrid, Maximize2, MessageSquare, Mic, Minimize2, Paperclip, PersonaIcon, Pencil, Plus, Settings2, Check, Slash, Square, SquareDashedMousePointer, SquareTerminal, X } from "../icons";
import { open as openFiles } from "@tauri-apps/plugin-dialog";
import { openMenu, type MenuItem } from "../ui/Menu";
import { copyText } from "../agentActions";
import { useRunMenus } from "./RunPicker";
import { bookLine, pickBook, pickedBook, playbooks, usePicked } from "../playbookPick";
import { clearPicks, dropPick, pickLine, picksOf, usePicks } from "../webPicks";
import { clearTermRefs, dropTermRef, termRefLine, termRefsOf, useTermRefs } from "../termRefs";
import { splitRefs, wrapRef } from "../refEnvelope";
import { gate } from "../canvasGate";
import { AgentUsage } from "../UsageButton";
import { Background, BackgroundVariant, Handle, NodeResizeControl, Position, useReactFlow, useStore as useFlowStore, type NodeProps } from "@xyflow/react";
import { BAR_BLUR_MAX, BAR_LAYOUTS, BAR_PARTS, barEdge, motionMs, useSettings, type BarLayout, type BarPart } from "../settings";
import { listen } from "@tauri-apps/api/event";
import Markdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import rehypeRaw from "rehype-raw";
import rehypeSanitize from "rehype-sanitize";
import { ipc, type DocFile } from "../ipc";
import { OpenedPrs } from "./ChatPrCard";
import { NetTasks, TaskBlocks, TaskLast } from "./ChatTaskCard";
import { lastTaskPlaces, taskPlan } from "../chatTasks";
import { REVEAL, UNSTICK } from "../taskOpen";
import { chatAskPlaces, isStep, modelSwitches, quietUser, STEP_WORD, stepKind, stepLive, stepsSummary, stepTarget, type Step } from "../chatSteps";
import { ChatAgent } from "../agentTaskStore";
import { DRAG_MIME } from "../RightPanel";
import { AgentGlyph } from "../status";
import { XTerm } from "./XTerm";
import { fileB64, IMAGE_EXT } from "./termKeys";
import { atEdge, loadDraft, promptHistory, recall, rememberSent, saveDraft, sentOf } from "./composerHistory";
import { AttachAgent } from "./AttachAgent";
import { AgentLogo, agentDef, agentLabel, chatEngine, INFO_NAMES, permissionOf } from "../agents";
import { ask } from "../ui/Confirm";
import { useDiscardBusy } from "../discard";
import { busyNote } from "../discardText";
import { openAgentMenu } from "../agentMenu";
import { ApprovalCards } from "./ApprovalCards";
import { ToolPreviewView } from "./ToolDiff";
import { toolPreview } from "../toolPreview";
import { PrChip } from "./PrCard";
import { useMates, useWorkers } from "./WorkerStrip";
import { AgentRows, useCardAgents } from "./AgentRows";
import { mentionChoices, mentionOf, mentionTargets } from "./mention";
import { enterCompletes, isMention, matchCommands, rowLabel, rowsOf, type MenuRow, type SlashCmd } from "../slashCommands";
import { samePath, useAgentView, useStore, useTrustWait, useTuiWait, useWaiting, useWorktree, type Worktree } from "../store";
import { viewSwitch } from "../settingsMigrate";
import type { AgentEventPayload, AgentView, Picked, QueuedPrompt, QueuePayload, SwitchResult, SwitchWhen, TerminalFlowNode, TerminalSize } from "../types";
import { chatItems, emptyChat, hasDrawn, isDrawn, lastText, loadChat, reduceChat, type ChatItem, type ChatState } from "../chatFold";

const LOD_ZOOM = 0.6;
export const GRID = 24;

/**
 * The canvas pattern picked in 설정 > 모양 (both canvases), on the snap grid. Its own quiet colour (--mae-grid, a step
 * below the card outlines, so blocks keep their edge against it), faded by `alpha`. Zoomed out, the spacing doubles
 * as often as needed to stay at least 12px on screen: React Flow shrinks the gap with the zoom but not the line,
 * which would otherwise turn the background into a solid tint.
 */
export function CanvasBackground() {
  const bg = useSettings((s) => s.canvasBg) ?? "lines";
  const pick = useSettings((s) => s.canvasGap) ?? GRID;
  const alpha = useSettings((s) => s.canvasAlpha) ?? 100;
  const zoom = useFlowStore((s) => s.transform[2]);
  if (bg === "none") return null;
  let gap = pick;
  while (gap * zoom < 12) gap *= 2;
  const base = bg === "dots" ? "var(--mae-grid-dot)" : "var(--mae-grid)";
  return (
    <Background
      gap={gap}
      variant={bg === "dots" ? BackgroundVariant.Dots : bg === "lines" ? BackgroundVariant.Lines : BackgroundVariant.Cross}
      size={bg === "cross" ? 7 : bg === "dots" ? 1 : undefined}
      lineWidth={bg === "lines" ? 0.6 : 1}
      color={`color-mix(in srgb, ${base} ${alpha}%, transparent)`}
    />
  );
}
// All multiples of GRID so nodes stay on the grid.
// The canvas's size ladder, in 24px grid cells (docs/features/canvas/two-level-canvas.md "블록 크기"): small blocks
// 10 wide (documents, structure blocks), cards and folded blocks 14 wide (worker cards, map cards, prompt blocks,
// folded agents and cards, all 4 tall when folded), agent blocks 4:3 in three steps.
export const TERM_SIZES: Record<TerminalSize, { width: number; height: number }> = {
  S: { width: 20 * GRID, height: 15 * GRID },
  M: { width: 28 * GRID, height: 21 * GRID },
  L: { width: 36 * GRID, height: 27 * GRID },
};

/** An agent block folded to a chip: it's just there; selecting it brings up its chat box (AgentBar). */
export const COMPACT_SIZE = { width: 14 * GRID, height: 4 * GRID };

/** How far an agent block can be resized (grid multiples): small enough to stay readable, not past a screen. */
export const AGENT_LIMITS = { minWidth: 18 * GRID, minHeight: 14 * GRID, maxWidth: 50 * GRID, maxHeight: 40 * GRID };
export const clampAgentSize = (width: number, height: number) => ({
  width: Math.min(AGENT_LIMITS.maxWidth, Math.max(AGENT_LIMITS.minWidth, Math.round(width / GRID) * GRID)),
  height: Math.min(AGENT_LIMITS.maxHeight, Math.max(AGENT_LIMITS.minHeight, Math.round(height / GRID) * GRID)),
});

/**
 * An agent block on an agent canvas: the agent panel, resized by dragging its bottom-right corner, with
 * link points on every side (workers, references, prompt blocks; the canvas connects in loose mode).
 */
export function AgentNode({ id, data }: NodeProps<TerminalFlowNode>) {
  const lod = useFlowStore((s) => s.transform[2] < LOD_ZOOM);
  // the Lead's block on its own canvas stands for the project folder, as a worker card stands for its worktree: the
  // open agents of that folder (the Lead first) are a line of rows under its head once there is more than one
  // (two-level-canvas.md "워크트리 카드와 에이전트 줄"). Any other agent block is one agent's: no rows
  const lead = useStore((s) => s.worktrees.some((w) => w.isMaestro && samePath(w.path, data.worktreePath)));
  const rows = useCardAgents(data.worktreePath);
  // the window comes back at the size it had
  const fold = useFold(id, (compact, n) =>
    compact
      ? { size: COMPACT_SIZE, data: { ...data, compact, full: { width: n.width ?? TERM_SIZES.M.width, height: n.height ?? TERM_SIZES.M.height } } }
      : { size: data.full ?? TERM_SIZES.M, data: { ...data, compact } },
  );
  return (
    <>
      {/* outside the panel so they sit on the block's edges, not its header */}
      {([["top", Position.Top], ["right", Position.Right], ["bottom", Position.Bottom], ["left", Position.Left]] as const).map(([side, pos]) => (
        <Handle key={side} id={side} type="source" position={pos} className="wt-handle" />
      ))}
      {data.compact ? (
        <AgentChip path={data.worktreePath} onExpand={() => fold(false)} />
      ) : (
        <>
          <NodeResizeControl position="bottom-right" className="agent-resize" {...AGENT_LIMITS} />
          {/* chat or terminal: the app's 에이전트 보기, or this agent's own for now (never kept on the block) */}
          <AgentPanel
            className="node node-agent"
            path={data.worktreePath}
            lod={lod}
            rows={lead && rows.length ? <AgentRows inline agents={rows} /> : undefined}
            extra={
              <button className="icon nodrag" title="작게 접기 · 접힌 블록을 누르면 캔버스 아래 입력창이 열려요" aria-label="작게 접기" onClick={() => fold(true)}>
                <Minimize2 size={14} />
              </button>
            }
          />
        </>
      )}
    </>
  );
}

/**
 * Folding a block to its small version and back: it shrinks to / grows from its own centre (not snapped to the
 * grid, which would pull it off centre), moving at the motion setting's pace.
 */
export function useFold(
  id: string,
  next: (compact: boolean, n: { width?: number; height?: number }) => { size: { width: number; height: number }; data: Record<string, unknown> },
) {
  const { updateNode } = useReactFlow();
  return (compact: boolean) => {
    updateNode(id, (n) => {
      const { size, data } = next(compact, n);
      const w = n.width ?? size.width, h = n.height ?? size.height;
      const position = { x: n.position.x + (w - size.width) / 2, y: n.position.y + (h - size.height) / 2 };
      return { ...size, position, className: "folding", data };
    });
    // the transition class only while it moves, or dragging the block would lag behind the pointer
    setTimeout(() => updateNode(id, { className: undefined }), motionMs(useSettings.getState()) + 50);
  };
}

/** The folded agent block: who it is and what it's doing, nothing more. */
function AgentChip({ path, onExpand }: { path: string; onExpand: () => void }) {
  const wt = useWorktree(path);
  const waiting = useWaiting(path);
  if (!wt) return null;
  return (
    <div className="node agent-chip" data-waiting={waiting || undefined} title={`${wt.name}\n브랜치 ${wt.branch}\n누르면 캔버스 아래 입력창을 열고 닫아요`}>
      <div className="agent-chip-row">
        <AgentGlyph w={wt} />
        <AgentLogo id={wt.adapterId} size={18} />
        <b className="ellipsis">{wt.name}</b>
        <PrChip path={path} />
        {waiting && <span className="agent-chip-wait small">승인 대기</span>}
        {/* its own click only: a click on the chip itself opens / closes the canvas's chat box (Canvas onNodeClick),
            and a double click there does more, so neither may reach the chip from here */}
        <button
          className="icon nodrag"
          title="창으로 펼치기"
          aria-label="창으로 펼치기"
          onClick={(e) => {
            e.stopPropagation();
            onExpand();
          }}
          onDoubleClick={(e) => e.stopPropagation()}
        >
          <Maximize2 size={14} />
        </button>
      </div>
      <RefTags wt={wt} />
    </div>
  );
}

/** A folded block's personas and referenced documents as tags, two lines at most. */
export function RefTags({ wt }: { wt: { personas: string[]; docs: string[] } }) {
  if (!wt.personas.length && !wt.docs.length) return null;
  return (
    <div className="ref-tags" title={[...wt.personas.map((p) => `페르소나 · ${p}`), ...wt.docs.map((d) => `문서 · ${d}`)].join("\n")}>
      {wt.personas.map((p) => <span key={`p${p}`} className="persona-badge"><PersonaIcon />{p}</span>)}
      {wt.docs.map((d) => <span key={`d${d}`} className="doc-badge"><DocIcon />{d}</span>)}
    </div>
  );
}

/**
 * The chat box under a canvas, remembered for the session per canvas (open or not) and per agent (how much
 * conversation shows), so going to full screen and back finds it as it was.
 */
export const barOpen = new Map<string, boolean>();
const peeks = new Map<string, number>();
const PEEK_MIN = 160; // the conversation opened by its button (or a double click on the grip): a few lines

const arrows = (to: string[]) => (to.length ? ` → ${to.join(", ")}` : "");
const pickedLine = (p: Picked) =>
  p.kind === "agent"
    ? `에이전트 ${p.name} (브랜치 ${p.branch}, ${p.path})`
    : p.kind === "document"
      ? `문서 ${p.title} (${p.path})`
      : p.kind === "block"
        ? `블록 ${p.title}${p.area ? ` [영역 ${p.area}]` : ""}${arrows(p.to)}${p.body ? `\n  ${p.body.trim().split("\n").join("\n  ")}` : ""}`
        : p.kind === "area"
          ? `영역 ${p.title}: ${p.holds.join(", ") || "비어 있음"}${arrows(p.to)}`
          : p.kind === "line"
            ? `선 ${p.from} —${p.relation}${p.label ? `: ${p.label}` : ""}→ ${p.to}${p.body ? `\n  ${p.body.trim().split("\n").join("\n  ")}` : ""}`
            : p.kind === "question"
              ? [
                  `질문 ${p.title}${p.by === "user" ? " (사용자가 캔버스에 직접 놓은 질문)" : ""}`,
                  p.body && `설명: ${p.body.trim()}`,
                  p.choices.length > 0 && `보기${p.multi ? " (여러 개 고르기)" : ""}: ${p.choices.join(" | ")}`,
                  p.answer ? `답: ${[p.answer.picked.join(", "), p.answer.text?.trim()].filter(Boolean).join(" · ")}` : "답: 아직 없음",
                ]
                  .filter(Boolean)
                  .join("\n  ")
              : `프롬프트 블록 ${p.name}`;
const pickedName = (p: Picked) => (p.kind === "line" ? `${p.from} → ${p.to}` : "title" in p ? p.title : p.name);

/** The agents a worktree's chat box can talk to (agent `path`'s folder's open ones) as menu items, `path` ticked. None
 * when it has only the one. */
function barChoices(path: string): MenuItem[] {
  const s = useStore.getState();
  const folder = path.split("|")[0].toLowerCase().replace(/\\/g, "/");
  const mates = s.worktrees.filter((w) => !!w.adapterId && !w.closed && w.folder.toLowerCase().replace(/\\/g, "/") === folder);
  if (mates.length < 2) return [];
  return mates.map((w) => ({
    label: w.name,
    icon: samePath(w.path, path) ? <Check size={14} /> : <AgentLogo id={w.adapterId} size={14} />,
    onSelect: () => s.setBarAgent(folder, w.path),
  }));
}

/**
 * The chat box's right-click menu (its head, the button under it): the 설정 → 캔버스 "아래 입력창" choices a click
 * sets — its place back, 레이아웃, 표시 — and the settings for the rest (투명도, 블러, 배경 분리 are sliders there).
 */
export function openBarMenu(e: React.MouseEvent, path?: string) {
  e.preventDefault();
  const s = useSettings.getState();
  // who the box talks to, when its worktree has more than one agent: each of them, the one it talks to now ticked
  const talks = path ? barChoices(path) : [];
  const set = (p: Parameters<typeof s.set>[0]) => useSettings.getState().set(p);
  const layout = s.barLayout ?? "default";
  const hide = s.barHide ?? [];
  const on = (yes: boolean) => (yes ? <Check size={14} /> : undefined);
  openMenu({ x: e.clientX, y: e.clientY }, [
    ...talks,
    ...(talks.length ? (["sep"] as const) : []),
    { label: "처음 자리로", disabled: !s.barAt, onSelect: () => set({ barAt: null }) },
    "sep",
    ...(Object.keys(BAR_LAYOUTS) as BarLayout[]).map((l) => ({ label: BAR_LAYOUTS[l].label, icon: on(layout === l), onSelect: () => set({ barLayout: l }) })),
    ...(layout === "simple"
      ? []
      : [
          "sep" as const,
          ...(Object.keys(BAR_PARTS) as BarPart[]).map((p) => ({
            label: BAR_PARTS[p],
            icon: on(!hide.includes(p)),
            onSelect: () => set({ barHide: hide.includes(p) ? hide.filter((x) => x !== p) : [...hide, p] }),
          })),
        ]),
    "sep",
    { label: "입력창 설정…", icon: <Settings2 size={14} />, onSelect: () => useStore.getState().openSettings({ section: "canvas" }) },
  ]);
}

/**
 * The button under the canvas that opens / closes the chat box (AgentBar). Closed, a 32px pill that says to whom:
 * the agent's logo and "<이름>에게 지시" (its name on its own canvas too). Open, a round button with that
 * agent's mark alone (no tile) that closes it, with a faint chrome sheen on hover.
 */
export function BarButton({ path, open, onClick }: { path: string; open: boolean; onClick: () => void }) {
  const wt = useWorktree(path);
  if (!open) {
    const label = `${wt?.name ?? "에이전트"}에게 지시`;
    return (
      <button className="bar-pill" title={`${label} · 입력창 열기`} aria-expanded={false} onClick={onClick} onContextMenu={(e) => openBarMenu(e, path)}>
        <AgentLogo id={wt?.adapterId} size={16} />
        <span className="ellipsis">{label}</span>
      </button>
    );
  }
  return (
    <button
      className="bar-button"
      data-on
      title="입력창 닫기"
      aria-label="입력창 닫기"
      aria-expanded
      onClick={onClick}
      onContextMenu={(e) => openBarMenu(e, path)}
    >
      <AgentLogo id={wt?.adapterId} size={20} bare />
    </button>
  );
}

/** The chat box along the canvas bottom, for the canvas's own agent (open until its button closes it). */
export function AgentBar({ path, picked, onUnpick, onClose, onFull, cards = true }: {
  /** its approval and merge cards: off while this agent's own block on the canvas is open and shows them */
  cards?: boolean;
  path: string;
  picked: Picked[];
  onUnpick: () => void;
  onClose: () => void;
  onFull?: () => void;
}) {
  const wt = useWorktree(path);
  // the terminal's own question is answered in the full view, on its terminal: this agent's only (the app's
  // 에이전트 보기 stays as it is)
  const openCli =
    onFull &&
    (() => {
      useStore.getState().setViewOverride(path, "cli");
      onFull();
    });
  // the conversation peeking above the box: dragged up to show more, down to hide; kept per agent
  const [peek, setPeekState] = useState(() => peeks.get(path) ?? 0);
  const setPeek = (h: number) => {
    peeks.set(path, h);
    setPeekState(h);
  };
  const chat = useChat(wt?.root ?? "", path);
  // its look (설정 → 캔버스 "아래 입력창"): parts hidden, background, and where it was dragged to
  const hide = useSettings((s) => s.barHide ?? []);
  const alpha = useSettings((s) => s.barAlpha ?? 100);
  const blur = useSettings((s) => ((s.barBlur ?? 100) / 100) * BAR_BLUR_MAX);
  const at = useSettings((s) => s.barAt ?? null);
  const layout = useSettings((s) => s.barLayout ?? "default");
  const edge = useSettings((s) => s.barEdge ?? 50);
  const grip = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    const el = e.currentTarget as HTMLElement;
    el.setPointerCapture(e.pointerId);
    // its piece (아일랜드, 심플) follows the pointer while dragged, not a beat behind it
    const piece = el.closest(".agent-bar-peek");
    piece?.setAttribute("data-drag", "");
    // never taller than the canvas leaves room for (the box's own head, input and button take about 260px, and it
    // may have been moved up)
    const host = el.closest(".react-flow") as HTMLElement | null;
    const room = (host?.clientHeight ?? window.innerHeight) - 260 + Math.min(0, at?.y ?? 0);
    const y0 = e.clientY, h0 = peek, max = Math.max(96, Math.min(window.innerHeight * 0.6, room));
    const move = (m: PointerEvent) => setPeekState(Math.max(0, Math.min(max, h0 + y0 - m.clientY)));
    const up = (u: PointerEvent) => {
      el.removeEventListener("pointermove", move);
      piece?.removeAttribute("data-drag");
      const h = Math.max(0, Math.min(max, h0 + y0 - u.clientY));
      setPeek(h < 48 ? 0 : h); // a short pull snaps shut
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up, { once: true });
  };
  // moved by its head (심플 has none: by the empty part of its tool row), kept in 설정 → 캔버스 "아래 입력창"; drawn
  // on the element while dragging, saved on release. A box let go near its own place snaps back there.
  const inControl = (t: EventTarget) => !!(t as Element).closest?.("button, a, input, select, textarea");
  const move = (e: React.PointerEvent) => {
    if (e.button !== 0 || inControl(e.target)) return;
    const head = e.currentTarget as HTMLElement;
    const bar = head.closest(".agent-bar") as HTMLElement | null;
    const host = head.closest(".react-flow") as HTMLElement | null;
    if (!bar || !host) return;
    head.setPointerCapture(e.pointerId);
    const r = bar.getBoundingClientRect(), h = host.getBoundingClientRect();
    const x0 = at?.x ?? 0, y0 = at?.y ?? 0, px = e.clientX, py = e.clientY;
    const to = (m: PointerEvent) => ({
      x: Math.round(x0 + Math.max(h.left + 8 - r.left, Math.min(h.right - 8 - r.right, m.clientX - px))),
      y: Math.round(y0 + Math.max(h.top + 8 - r.top, Math.min(h.bottom - 8 - r.bottom, m.clientY - py))),
    });
    const go = (m: PointerEvent) => {
      const p = to(m);
      bar.style.translate = `${p.x}px ${p.y}px`;
    };
    head.addEventListener("pointermove", go);
    head.addEventListener(
      "pointerup",
      (u) => {
        head.removeEventListener("pointermove", go);
        if (Math.abs(u.clientX - px) + Math.abs(u.clientY - py) < 4) {
          bar.style.translate = at ? `${at.x}px ${at.y}px` : "";
          return;
        }
        const p = to(u);
        const home = Math.abs(p.x) < 16 && Math.abs(p.y) < 16;
        if (home) bar.style.translate = "";
        useSettings.getState().set({ barAt: home ? null : p });
      },
      { once: true },
    );
  };
  const barMenu = (e: React.MouseEvent) => !inControl(e.target) && openBarMenu(e, path);
  // no head to drag by (심플, or 아일랜드 with both its name and buttons hidden): the input box's empty part instead
  // (its tool row, or the box itself when it is one line)
  const noHead = layout === "simple" || (layout === "island" && hide.includes("name") && hide.includes("buttons"));
  const bySimpleRow = (t: EventTarget) => noHead && !!(t as Element).closest?.(".composer-row, .composer-box") && !inControl(t);
  // the canvas selection goes along with each message; its × clears the selection on the canvas too
  const along = picked.length > 0;
  const prefix = along ? `[캔버스에서 선택한 블록]\n${picked.map((p) => `- ${pickedLine(p)}`).join("\n")}` : "";
  const { boot, retry, trust } = useAgentBoot(wt?.root ?? "", path, !!wt?.adapterId);
  // the grip that pulls the conversation up, always inside a box: at the top of the card (기본); in 아일랜드 at the top
  // of the conversation's own piece. Shut, that piece is a thin island of the grip alone when there is no ^ (버튼
  // hidden), which widens to the box's width and grows as it is pulled up; with ^ there is none until ^ opens it.
  // 심플 shows no conversation at all.
  const pieceGrip = layout !== "default";
  const shutIsland = layout === "island" && hide.includes("buttons");
  const gripEl = (
    <div
      className="agent-bar-grip"
      title="끌어 올리면 대화가 보여요 · 더블클릭으로 열고 닫기"
      onPointerDown={grip}
      onDoubleClick={() => setPeek(peek ? 0 : PEEK_MIN)}
    />
  );
  if (!wt) return null;
  return (
    <div
      className="agent-bar nodrag nowheel nopan"
      data-layout={layout}
      data-rowdrag={noHead || undefined}
      data-hide={hide.join(" ") || undefined}
      data-glass={alpha < 100 || undefined}
      style={{ translate: at ? `${at.x}px ${at.y}px` : undefined, "--bar-bg": `${alpha}%`, "--bar-blur": `${blur}px`, ...barEdge(edge) } as React.CSSProperties}
      onPointerDown={(e) => bySimpleRow(e.target) && move(e)}
      onDoubleClick={(e) => bySimpleRow(e.target) && useSettings.getState().set({ barAt: null })}
      onContextMenu={(e) => bySimpleRow(e.target) && barMenu(e)}
    >
      {!pieceGrip && gripEl}
      {layout === "simple"
        ? null
        : pieceGrip
        ? (peek > 0 || shutIsland) && (
            <div className="agent-bar-peek" data-shut={peek > 0 ? undefined : ""} style={{ height: peek > 0 ? peek : 16 }}>
              {gripEl}
              {peek > 0 && <Messages chat={chat} running={wt.status === "RUNNING"} agent={wt.adapterId} at={wt} />}
            </div>
          )
        : peek > 0 && (
            <div className="agent-bar-peek" style={{ height: peek }}>
              <Messages chat={chat} running={wt.status === "RUNNING"} agent={wt.adapterId} at={wt} />
            </div>
          )}
      <div className="agent-bar-head" onPointerDown={move} onDoubleClick={(e) => !inControl(e.target) && useSettings.getState().set({ barAt: null })} onContextMenu={barMenu}>
        {/* two groups, so 아일랜드 can draw them as a pill on each side: who it is, and its buttons */}
        <span className="agent-bar-who">
          <AgentGlyph w={wt} />
          {/* its name picks who the box talks to, when the worktree has more agents than this one */}
          <b
            className="ellipsis"
            data-pick={barChoices(path).length > 0 || undefined}
            title={`${wt.name}\n브랜치 ${wt.branch}`}
            onPointerDown={(e) => barChoices(path).length > 0 && e.stopPropagation()}
            onClick={(e) => {
              const items = barChoices(path);
              if (!items.length) return;
              const r = e.currentTarget.getBoundingClientRect();
              openMenu({ x: r.left, y: r.top - 4 }, items);
            }}
          >
            {wt.name}
          </b>
          <AgentTag wt={wt} />
          <PrChip path={wt.path} />
        </span>
        <span className="spacer" />
        <span className="agent-bar-tools">
          <button
            className="icon agent-bar-x"
            title={peek ? "대화 접기" : "대화 펼치기"}
            aria-label={peek ? "대화 접기" : "대화 펼치기"}
            aria-expanded={peek > 0}
            onClick={() => setPeek(peek ? 0 : PEEK_MIN)}
          >
            {peek ? <ChevronDown size={14} /> : <ChevronUp size={14} />}
          </button>
          {onFull && (
            <button className="icon agent-bar-x" title="전체 화면으로 보기" aria-label="전체 화면으로 보기" onClick={onFull}>
              <Maximize2 size={14} />
            </button>
          )}
          <button className="icon agent-bar-x" title="닫기" aria-label="입력창 닫기" onClick={onClose}>
            <X size={14} />
          </button>
        </span>
      </div>
      {along && (
        <div className="agent-bar-picked">
          {along && (
            <>
              <span className="picked-chip" title={picked.map(pickedLine).join("\n")}>
                선택 {picked.length}개
                <button className="icon" title="선택 해제" aria-label="선택 해제" onClick={onUnpick}><X size={12} /></button>
              </span>
              <span className="muted small ellipsis">{picked.map(pickedName).join(", ")}</span>
            </>
          )}
        </div>
      )}
      {cards && <ApprovalCards path={path} onOpenCli={openCli} />}
      <TuiWaitBand path={path} onOpenCli={openCli} />
      {!wt.adapterId ? (
        <AttachAgent wt={wt} />
      ) : boot === "ready" ? (
        <Composer root={wt.root} path={path} running={wt.status === "RUNNING"} acp={wt.runtime === "acp"} prefix={prefix || undefined} />
      ) : boot === "trust" ? (
        <div className="agent-bar-note small">처음 여는 프로젝트라 신뢰 확인이 필요해요 <button onClick={trust}>신뢰하고 시작</button></div>
      ) : typeof boot === "object" ? (
        <div className="agent-bar-note small err">{boot.error} <button onClick={retry}>다시 시도</button></div>
      ) : (
        <div className="agent-bar-note small muted"><Spinner /> {agentLabel(wt.adapterId)} 준비 중…</div>
      )}
    </div>
  );
}

/**
 * One agent in its own worktree, as a chat or as its real terminal (same process either way).
 * Used as a canvas block and as the full-screen agent view (`inTab`).
 *
 * On a canvas block, its header (32px, docs/features/agents/chat-view.md "헤더"): its state, name and the agent's
 * logo, then the chips (permission, the Maestro's merge mode, "터미널로 실행 중" when the chat fell back), hidden on a
 * block narrower than 420px; on the right a switch's note, 중단 while it works, the view switch, `extra` and the ⋯ menu.
 * In a tab there is no header row: the tab has the name, the agent and the branch (its tooltip), and the rest floats
 * in the pane's top-right corner (`agent-float`), the same in every pane of a split, so nothing moves when you go
 * from one pane to another.
 *
 * Chat or terminal: the app's 에이전트 보기, or this agent's own for now (`useAgentView`, the store's
 * `viewOverride`), the same in every place it shows. The view switch moves the conversation (`useRuntimeSwitch`) and
 * then sets this agent's exception only.
 */
export function AgentPanel({ path, lod = false, inTab = false, bare = false, extra, rows, className }: {
  path: string;
  lod?: boolean;
  /** filling a tab (full screen): the tab already shows its name and state */
  inTab?: boolean;
  /** not an agent of a project (the 유틸 채팅's assistant, UtilChat.tsx): no agent menu (discard, merge, fork…) */
  bare?: boolean;
  extra?: React.ReactNode; // header, before the ⋯ menu
  /** right under the header: the agents of the Lead's folder, on its own canvas (AgentRows.tsx) */
  rows?: React.ReactNode;
  className: string;
}) {
  const wt = useWorktree(path);
  const setError = useStore((s) => s.setError);
  const chat = useChat(wt?.root ?? "", path);
  // while it, or its whole folder, is being discarded (started from any menu: discard.tsx)
  const busy = useDiscardBusy(wt?.path, wt?.folder);
  const view = useAgentView(path);
  const global = useSettings((p) => p.agentView);
  const sw = useRuntimeSwitch(wt, (v) => useStore.getState().setViewOverride(path, v));
  if (!wt) return null;
  const running = wt.status === "RUNNING";
  const toggle = sw.toggle;
  // the one view switch (header icon, ⋯ menu): to the other view, as this agent's exception or back from it
  const flip = viewSwitch(view, global);
  // a switch waiting for the turn to end: started here, or (another window) by the backend's "agent://switch"
  const waiting = sw.state?.phase === "waiting" || !!wt.switchPending;

  // the ⋯ menu: the agent's menu as every place builds it (agentMenu.tsx), without 열기 (it is on screen). In a folder
  // with one agent that is the sidebar row's list, the worktree's items with it. Its view switch is the header's own,
  // which moves the conversation
  const menu = (at: Element) => openAgentMenu(at, wt, at, { toggle: (to) => void toggle(to), skip: ["open", "openPinned"] });

  const head = (
    <>
      {inTab ? <RunButton wt={wt} run={view === "cli"} /> : <HeadChips wt={wt} run={view === "cli" || lod} />}
      {!inTab && <span className="spacer" />}
      {sw.state?.phase === "switching" ? (
          <span className="muted small switch-note"><Spinner /> 전환 중…</span>
        ) : waiting ? (
          <span className="muted small switch-note ellipsis" title="지금 턴이 끝나면 대화를 넘겨요">
            턴이 끝나면 전환돼요 ·{" "}
            <button className="link small" onClick={() => ipc.stop(wt.path).catch(setError)}>지금 중단하고 전환</button>
          </span>
        ) : null}
        {/* 중단 belongs where the work is: the message box's send button is 중단 while it works, and the terminal
            has Esc. Only a block zoomed out (no message box, no terminal) keeps it up here */}
        {running && wt.adapterId && lod && (
          <button className="head-stop nodrag" title="지금 작업을 멈춰요" onClick={() => ipc.stop(wt.path).catch(setError)}>
            <Square size={12} />
            중단
          </button>
        )}
        {wt.adapterId && (
          // seen the other way than the app's 에이전트 보기 for now: a dot on the switch says so (no band over the view)
          <button
            className="icon nodrag view-switch"
            title={view !== global ? `${flip.label}\n이 에이전트만 잠시 ${view === "cli" ? "터미널로" : "채팅으로"} 보고 있어요` : flip.label}
            aria-label={flip.label}
            aria-busy={!!sw.state || undefined}
            onClick={() => void toggle(flip.to)}
          >
            {flip.to === "cli" ? <SquareTerminal size={14} /> : <MessageSquare size={14} />}
            {view !== global && <span className="view-dot" aria-hidden />}
          </button>
        )}
        {extra}
        {busy && <span className="muted small discard-busy">{busyNote(busy)}</span>}
        {!bare && (
          <button className="icon nodrag" title="에이전트 메뉴" aria-label="에이전트 메뉴" onClick={(e) => menu(e.currentTarget)}>
            <Ellipsis size={14} />
          </button>
        )}
    </>
  );

  return (
    <div className={className} data-view={view}>
      {inTab ? (
        <div className="agent-float">{head}</div>
      ) : (
        <header className="agent-head">
          <AgentGlyph w={wt} />
          <b className="agent-name ellipsis" title={`${wt.name}\n브랜치 ${wt.branch}`}>{wt.name}</b>
          <AgentKind wt={wt} />
          {head}
        </header>
      )}
      {rows}
      {!wt.adapterId ? (
        <AttachAgent wt={wt} />
      ) : lod ? (
        <>
          {/* zoomed out the conversation shrinks to its last text, but what waits for the user stays */}
          <ApprovalCards path={wt.path} />
          <div className="lod">{lastText(chat) || <span className="muted">아직 대화가 없어요</span>}</div>
        </>
      ) : (
        <>
          {view === "cli" ? (
            <>
              <ApprovalCards path={wt.path} />
              {sw.acp ? (
                // starts on the terminal when nothing runs; while the chat runtime holds the conversation (here or in
                // another place showing the chat) a bar offers to take it over: never on mount
                <XTerm root={wt.root} path={wt.path} start={() => sw.start("cli")} takeOver={() => toggle("cli")} agent cwd={wt.folder} />
              ) : (
                <XTerm root={wt.root} path={wt.path} agent cwd={wt.folder} />
              )}
            </>
          ) : (
            <ChatBody root={wt.root} path={wt.path} chat={chat} running={running} acp={sw.acp} onOpenCli={() => toggle("cli")} />
          )}
        </>
      )}
    </div>
  );
}

/**
 * The agent's name tag in the canvas chat box's head. Its tooltip says what runs the chat (the chat runtime, ACP);
 * a real fallback to the terminal (not the Settings choice, not the terminal view) shows the header's
 * "터미널로 실행 중" chip, with the reason in its tooltip, opening the agent's row in Settings.
 */
function AgentTag({ wt }: { wt: Worktree }) {
  const note = wt.runtimeNote;
  const fellBack = wt.runtime === "pty" && !!note?.message && note.kind !== "forced";
  return (
    <>
      <span className="agent-tag muted small" title={wt.runtime === "acp" ? `채팅: ${chatEngine(wt.adapterId)}` : undefined}>
        <AgentLogo id={wt.adapterId} size={14} />
        {agentLabel(wt.adapterId)}
      </span>
      {fellBack && (
        <button
          className="head-chip nodrag"
          data-tone="warn"
          title={`${note!.message}\n누르면 에이전트 설정을 열어요`}
          onClick={() => useStore.getState().openSettings({ section: "agents", agent: wt.adapterId })}
        >
          터미널로 실행 중
        </button>
      )}
    </>
  );
}

/**
 * Which agent runs it, in a canvas block's header: its logo (a tab names it in its tooltip).
 * The tooltip says what runs the chat when it's the chat runtime.
 */
function AgentKind({ wt }: { wt: Worktree }) {
  if (!wt.adapterId) return null;
  const label = agentLabel(wt.adapterId);
  const title = wt.runtime === "acp" ? `${label}\n채팅: ${chatEngine(wt.adapterId)}` : label;
  return (
    <span className="agent-kind" title={title}>
      <AgentLogo id={wt.adapterId} size={14} />
    </span>
  );
}

/**
 * A header's chips (20px, docs/features/agents/chat-view.md): the permission mode (a menu) and the model with its
 * reasoning level (a panel of the two side by side; RunPicker.tsx `useRunMenus`), the Maestro's merge mode (opens the project's card in settings), and "터미널로
 * 실행 중" when the chat fell back to the terminal (its tooltip the runtime's reason; a click opens the agent's row
 * in settings).
 * `run`: the permission mode, the model and the reasoning level are shown here. In the chat they are on the message
 * box instead (`Composer`), where the next message is written; the terminal view has no message box, so they stay up
 * here.
 */
/**
 * Full screen, among the floating buttons: the header's chips folded into one icon of the same 24px as the others.
 * Its menu: 권한 and 모델 (terminal view only: the chat has them on the message box), each opening the chip's own panel
 * at this button; the Lead's 병합; "터미널로 실행 중" when the chat fell back. A dot on the icon while something warns
 * (모두 허용 in the terminal view, the fallback). Nothing to list: no button.
 */
function RunButton({ wt, run }: { wt: Worktree; run: boolean }) {
  const menus = useRunMenus(wt);
  const at = useRef<HTMLButtonElement>(null);
  if (!wt.adapterId) return null;
  const s = useStore.getState();
  const perm = run && wt.permissionMode ? permissionOf(wt.permissionMode) : null;
  const note = wt.runtimeNote;
  const fellBack = wt.runtime === "pty" && !!note?.message && note.kind !== "forced";
  const model = `${menus.modelName}${menus.effortName ? ` · ${menus.effortName}` : ""}`;
  const items: MenuItem[] = [];
  if (perm) items.push({ label: `권한 · ${perm.short}`, onSelect: () => at.current && menus.perm(at.current) });
  if (run) items.push({ label: `모델 · ${model}`, onSelect: () => at.current && menus.model(at.current) });
  if (wt.isMaestro) items.push({ label: `병합 · ${wt.mergeMode === "pr" ? "PR" : "로컬"}`, onSelect: () => s.openSettings({ section: "projects", root: wt.root }) });
  if (fellBack) items.push({ label: "터미널로 실행 중…", onSelect: () => s.openSettings({ section: "agents", agent: wt.adapterId }) });
  if (!items.length) return null;
  const warn = !!perm?.warn || fellBack;
  const tip = [perm?.short, run ? model : null, fellBack ? note!.message : null].filter(Boolean).join("\n");
  return (
    <>
      <button ref={at} className="icon nodrag" title={tip || "실행 설정"} aria-label="실행 설정" aria-haspopup="menu" onClick={(e) => openMenu(e.currentTarget, items)}>
        <Settings2 size={14} />
        {warn && <span className="view-dot" data-tone="warn" aria-hidden />}
      </button>
      {menus.panel}
    </>
  );
}

function HeadChips({ wt, run }: { wt: Worktree; run: boolean }) {
  const menus = useRunMenus(wt);
  const perm = wt.permissionMode ? permissionOf(wt.permissionMode) : null;
  const note = wt.runtimeNote;
  // a real fallback: not the Settings choice (forced), not the CLI view
  const fellBack = wt.runtime === "pty" && !!note?.message && note.kind !== "forced";
  const pr = wt.mergeMode === "pr";
  if (!wt.adapterId) return null;
  const s = useStore.getState();
  return (
    <span className="head-chips">
      {run && perm && (
        <button
          className="head-chip nodrag"
          data-warn={perm.warn || undefined}
          title={`권한 · ${perm.label}`}
          aria-haspopup="menu"
          onClick={(e) => menus.perm(e.currentTarget)}
        >
          {perm.short}
        </button>
      )}
      {run && (
        <button className="head-chip head-chip-model nodrag" title={menus.levels ? "모델 · 추론 수준" : "모델"} aria-haspopup="menu" onClick={(e) => menus.model(e.currentTarget)}>
          {menus.modelName}
          {menus.effortName && ` · ${menus.effortName}`}
        </button>
      )}
      {menus.panel}
      {wt.isMaestro && (
        <button
          className="head-chip nodrag"
          title={`${pr ? "병합 방식 · PR\n에이전트마다 브랜치를 올리고 PR을 만들어 합쳐요" : "병합 방식 · 로컬\n에이전트의 브랜치를 이 컴퓨터에서 기준 브랜치에 합쳐요"}\n누르면 프로젝트 설정을 열어요`}
          onClick={() => s.openSettings({ section: "projects", root: wt.root })}
        >
          병합 · {pr ? "PR" : "로컬"}
        </button>
      )}
      {fellBack && (
        <button
          className="head-chip nodrag"
          data-tone="warn"
          title={`${note!.message}\n누르면 에이전트 설정을 열어요`}
          onClick={() => useStore.getState().openSettings({ section: "agents", agent: wt.adapterId })}
        >
          터미널로 실행 중
        </button>
      )}
    </span>
  );
}

type SwitchState = { view: AgentView; phase: "switching" | "waiting" } | null;

/**
 * The chat / terminal switch of an agent with a chat runtime (catalog `runtimes` has "acp"). While its agent runs, the
 * conversation moves to the view's runtime first (`switch_runtime`: the chat on ACP when it can, the CLI on the
 * terminal, the same session), then the view changes; a running turn or an open approval makes it wait for the turn
 * to end; a background shell, or an old process that won't stop (offered as a new branch of the conversation), asks
 * first. Nothing running: the view changes at once and the new view starts the agent on its runtime as it mounts
 * (`start_view`, from the chat's `useAgentBoot` and the CLI's `XTerm start`), showing a start error in place. A mount
 * never takes a running conversation over: the same worktree may show the other view elsewhere (a pop-out, the full
 * view, a canvas block coming back from far zoom), and only a click here (or the terminal's "터미널로 넘기기") moves it.
 * Other agents just change the view: both views show the same terminal.
 */
function useRuntimeSwitch(wt: Worktree | undefined, onView: (v: AgentView) => void) {
  const setError = useStore((s) => s.setError);
  const setRuntime = useStore((s) => s.setRuntime);
  const setSwitchPending = useStore((s) => s.setSwitchPending);
  const [state, setState] = useState<SwitchState>(null);
  const last = useRef(0);
  const view = useRef(onView);
  view.current = onView;
  // a switch that ends after this panel went away (the turn it waited for ended later, another worktree is in the
  // full view now) changes no view and asks nothing (the runtime moved all the same; nothing is remembered for the
  // next start, which follows the app's 에이전트 보기)
  useEffect(() => () => void ++last.current, []);
  const acp = !!agentDef(wt?.adapterId)?.runtimes.includes("acp");
  const root = wt?.root ?? "", path = wt?.path ?? "";

  /**
   * One switch call (default: after a running turn). "done" records what runs it now; any other end but a newer
   * switch's ends the "턴이 끝나면 전환돼요" the backend's "agent://switch" put up.
   */
  const claim = (v: AgentView, when: SwitchWhen = "afterTurn"): Promise<SwitchResult> =>
    ipc.switchRuntime(root, path, v, when).then(
      (r) => {
        if (r.status === "done") setRuntime(path, r.runtime, r.note);
        else if (r.status !== "superseded") setSwitchPending(path, null);
        return r;
      },
      (e) => {
        setSwitchPending(path, null);
        throw e;
      },
    );

  const toggle = async (v: AgentView) => {
    // nothing running: the mounting view starts it (no wait here for a cold start)
    if (!wt || !acp || !wt.runtime) {
      // an older switch still on its way gives up its view and spinner to this click
      ++last.current;
      setState(null);
      return onView(v);
    }
    // a newer click wins (the backend answers the older one "superseded"); the same view again cancels a wait
    const my = ++last.current;
    const mine = () => my === last.current;
    setState({ view: v, phase: "switching" });
    try {
      let when: SwitchWhen = "ifIdle";
      for (;;) {
        const r = await claim(v, when);
        if (!mine() || r.status === "superseded") return;
        if (r.status === "done") return view.current(v);
        if (r.status === "stuck") {
          const fork = await ask({ title: "전환하지 못했어요", body: "이전 프로세스가 끝나지 않았어요. 대화를 새 갈래로 열 수 있어요.", confirm: "새 갈래로 열기" });
          if (!fork || !mine()) return;
          const f = await ipc.forkSession(root, path, v);
          if (f.status === "done" && mine()) {
            setRuntime(path, f.runtime, f.note);
            view.current(v);
          }
          return;
        }
        if (r.busy === "shell") {
          const go = await ask({ title: "백그라운드 셸이 멈춰요", body: "지금 전환하면 돌고 있는 백그라운드 셸이 멈춰요", confirm: "그래도 전환", danger: true });
          if (!go || !mine()) return;
          when = "interrupt";
        } else if (when === "ifIdle") {
          setState({ view: v, phase: "waiting" });
          when = "afterTurn";
        } else return; // waited as long as the backend does: leave it as it is
      }
    } catch (e) {
      if (mine()) setError(e);
    } finally {
      if (mine()) {
        setState(null);
        setSwitchPending(path, null);
      }
    }
  };
  /** a view mounting: starts the agent on its runtime when it's off, else just says what runs it */
  const start = (v: AgentView): Promise<SwitchResult> =>
    ipc.startView(root, path, v).then((r) => {
      setRuntime(path, r.runtime, r.note);
      return r;
    });

  return { acp, state, toggle, start };
}

/**
 * The chat's items (chatFold.ts `reduceChat`), kept up to date event by event. Loads the history, then folds each
 * `agent://event` in: one event's work is the latest turn's size, not the chat's (interface PRD I1).
 */
export function useChat(root: string, path: string): ChatState {
  const [chat, setChat] = useState<ChatState>(emptyChat);
  useEffect(() => {
    if (!root) return;
    // Load history, then fold live events in; the reducer skips seqs the history already had and anything from an
    // older epoch. A newer epoch (the agent restarted, or its stream moved to another conversation) reloads it all.
    // The state lives here, not in a setState updater: the reducer is pure, but this keeps one fold per event.
    let cur: ChatState | null = null; // null while loading
    const queued: { p: AgentEventPayload; at: number }[] = [];
    let disposed = false;
    const load = () => {
      cur = null;
      ipc.transcript(root, path)
        .then((t) => {
          if (disposed) return;
          cur = loadChat(t);
          setChat(cur);
          queued.splice(0).forEach((q) => add(q.p, q.at));
        })
        .catch(() => {});
    };
    const add = (p: AgentEventPayload, at: number) => {
      if (!cur) return void queued.push({ p, at });
      if (p.epoch > cur.epoch) {
        queued.push({ p, at });
        return load();
      }
      const next = reduceChat(cur, { epoch: p.epoch, seq: p.seq, event: p.event, at });
      if (next !== cur) setChat((cur = next));
    };
    const un = listen<AgentEventPayload>("agent://event", (e) => {
      if (e.payload.worktreePath.toLowerCase() !== path.toLowerCase()) return;
      add(e.payload, Date.now());
    });
    un.then(load);
    return () => {
      disposed = true;
      un.then((f) => f());
    };
  }, [root, path]);
  return chat;
}

// ---------- views ----------

/** error: why it couldn't start (a missing executable, a login, an exit, a timeout), as the backend words it */
export type Boot = "starting" | "trust" | "ready" | { error: string };

/**
 * Starts the agent (if needed) and tracks it until it takes input. Every agent view waits on this. `view`: the
 * chat view of an agent with a chat runtime starts it on ACP when it's off (`start_view`). A running conversation,
 * an idle one on the terminal too, stays where it is until the user clicks Chat; the chat works on the terminal too.
 */
export function useAgentBoot(root: string, path: string, enabled = true, view?: AgentView) {
  const [boot, setBoot] = useState<Boot>("starting");
  const setRuntime = useStore((s) => s.setRuntime);
  const check = () => {
    setBoot("starting");
    // starts it on this view's runtime when it's off; never takes a running conversation over (the toggle does)
    const claim = view ? ipc.startView(root, path, view).catch(() => null) : Promise.resolve(null);
    claim
      .then(() => ipc.agentReady(root, path))
      .then((r) => {
        setRuntime(path, r.runtime, r.runtimeNote);
        setBoot(r.failure ? { error: r.failure.message } : r.trustPrompt ? "trust" : "ready");
      })
      .catch((e) => setBoot({ error: String(e) }));
  };
  // no agent on this worktree yet (found in the repo): nothing to start until one is attached
  useEffect(() => void (enabled && root && check()), [root, path, enabled]);
  // the trust question answered elsewhere (확인할 일, or another agent of the project: one yes covers it all): the
  // wait ends, so look again instead of keeping the question up. A stop ends the wait too, and looking again would
  // start the agent anew (agentReady starts one that is off): so only once its state has had a moment to come in, and
  // only while it isn't off
  const trustWait = useTrustWait(path);
  const waited = useRef(trustWait);
  // (read when the moment is over: 신뢰하고 시작 here looks again by itself)
  const bootNow = useRef(boot);
  bootNow.current = boot;
  useEffect(() => {
    const ended = waited.current && !trustWait;
    waited.current = trustWait;
    if (!ended || !enabled || !root) return;
    const t = setTimeout(() => {
      const w = useStore.getState().worktrees.find((x) => samePath(x.path, path));
      if (bootNow.current === "trust" && w && w.status !== "TERMINATED") check();
    }, 300);
    return () => clearTimeout(t);
  }, [trustWait]);
  const trust = () => ipc.acceptTrust(path).then(check, (e) => setBoot({ error: String(e) }));
  return { boot, retry: check, trust };
}

/** Chat view, shown only once the agent takes input: input pasted earlier would be lost. */
function ChatBody({ root, path, chat, running, acp, onOpenCli }: {
  root: string;
  path: string;
  chat: ChatState;
  running: boolean;
  /** the agent has a chat runtime: started on it when nothing runs yet (a running conversation stays where it is) */
  acp: boolean;
  onOpenCli: () => void;
}) {
  const { boot, retry: check, trust } = useAgentBoot(root, path, true, acp ? "chat" : undefined);
  const wt = useWorktree(path);
  const label = agentLabel(wt?.adapterId);

  if (boot === "ready")
    return (
      <>
        <Messages chat={chat} running={running} agent={wt?.adapterId} at={wt} />
        <ApprovalCards path={path} onOpenCli={onOpenCli} />
        <TuiWaitBand path={path} onOpenCli={onOpenCli} />
        <Composer root={root} path={path} running={running} acp={wt?.runtime === "acp"} chat={chat} />
      </>
    );
  return (
    <div className="boot">
      {boot === "starting" ? (
        <>
          <Spinner />
          <span className="muted">{label} 준비 중…</span>
        </>
      ) : boot === "trust" ? (
        <>
          <b>이 프로젝트를 신뢰할까요?</b>
          <span className="muted small">{label}이(가) 이 프로젝트를 처음 열어서, 안의 파일과 설정을 믿어도 되는지 물어요.</span>
          <div className="boot-actions">
            <button className="primary" onClick={trust}>신뢰하고 시작</button>
            <button onClick={onOpenCli}>터미널에서 보기</button>
          </div>
        </>
      ) : (
        <>
          <span className="err wrap">{boot.error}</span>
          <div className="boot-actions">
            <button onClick={check}>다시 시도</button>
            <button onClick={onOpenCli}>터미널에서 보기</button>
          </div>
        </>
      )}
    </div>
  );
}

/** How many earlier turns a chat draws at first, and how many more each time the user scrolls to its top. */
const TURN_PAGE = 30;

/**
 * A long chat draws only its latest turns (`TURN_PAGE`), more as the user scrolls up (reverse infinite scroll): the
 * history is all in memory, but a chat of hundreds of turns would otherwise build them all on open. `from` is the
 * first turn drawn, fixed once the history is in, so a new turn at the bottom never takes one off the top under the
 * user. Turns put on above keep what is on screen where it was. `REVEAL` (대화 보기 on an older 작업, taskOpen.ts)
 * draws them all.
 */
function useTurnWindow(count: number, box: React.RefObject<HTMLDivElement | null>, agent: string | undefined) {
  const [from, setFrom] = useState<number | null>(null);
  // another agent's chat, or the history reloaded shorter (a new epoch): start over from its latest turns
  useEffect(() => setFrom(null), [agent]);
  const start = from === null || from > count ? Math.max(0, count - TURN_PAGE) : from;
  useEffect(() => {
    if (from === null && count > 0) setFrom(start);
  }, [from, count, start]);
  // scrolled to the top: the page above, the view held where it was
  const held = useRef<number | null>(null);
  const top = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = top.current, root = box.current;
    if (!el || !root || start === 0) return;
    const io = new IntersectionObserver(
      (es) => {
        if (!es.some((e) => e.isIntersecting)) return;
        held.current = root.scrollHeight - root.scrollTop;
        setFrom(Math.max(0, start - TURN_PAGE));
      },
      { root, rootMargin: "600px 0px 0px 0px" },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [start, box]);
  useLayoutEffect(() => {
    const root = box.current;
    if (root && held.current !== null) root.scrollTop = root.scrollHeight - held.current;
    held.current = null;
  }, [start, box]);
  useEffect(() => {
    const root = box.current;
    if (!root) return;
    const all = () => setFrom(0);
    root.addEventListener(REVEAL, all);
    return () => root.removeEventListener(REVEAL, all);
  }, [box]);
  return { start, top };
}

// Follow new output while the user is at the bottom; leave them alone once they scroll up.
function useStickyScroll(chat: ChatState, running: boolean) {
  const ref = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  useLayoutEffect(() => {
    if (stick.current && ref.current) ref.current.scrollTop = ref.current.scrollHeight;
  }, [chat, running]);
  const onScroll = (e: React.UIEvent<HTMLDivElement>) => {
    const el = e.currentTarget;
    stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
  };
  // something showed a place up the chat (a 작업's 대화 보기, taskOpen.ts): stay there while the chat loads
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const off = () => (stick.current = false);
    el.addEventListener(UNSTICK, off);
    return () => el.removeEventListener(UNSTICK, off);
  }, []);
  return { ref, onScroll };
}

/**
 * The chat's items, turn by turn: an earlier turn's array doesn't change while the latest one streams, so it isn't
 * drawn again (`Turn` and `Row` are memo'd). Rows are keyed by item, so a tool row stays open when a live text
 * above it goes. Only what `isDrawn` says draws (the look before I1); the other kinds wait for I2's cards.
 */
function Messages({ chat, running, agent, at }: { chat: ChatState; running: boolean; agent?: string | null; at?: { root: string; path: string } | null }) {
  // whose chat: a turn's task card reads that agent's tasks
  const who = useMemo(() => (at ? { root: at.root, path: at.path } : null), [at?.root, at?.path]);
  // /model runs (a session's load makes two): one quiet line each; read only by the rows they touch (Switches)
  const switches = useMemo(() => modelSwitches(chatItems(chat)), [chat]);
  // a task's block is drawn once, where it was last opened or taken up (TaskLast)
  const taskLast = useMemo(() => lastTaskPlaces(chatItems(chat)), [chat]);
  // the chat choices, kept where they were asked with their answers (AskPlaces)
  const asks = useMemo(() => chatAskPlaces(chatItems(chat)), [chat]);
  const sticky = useStickyScroll(chat, running);
  const { start, top } = useTurnWindow(chat.turns.length, sticky.ref, at?.path);
  return (
    <AskPlaces.Provider value={asks}>
    <ChatAgent.Provider value={who}>
    <Switches.Provider value={switches}>
    <TaskLast.Provider value={taskLast}>
    <div className="messages nodrag nowheel" {...sticky} data-chat-agent={at?.path}>
      {/* the earlier turns not drawn yet: scrolling up to here draws the page above */}
      {start > 0 && <div ref={top} className="chat-more" aria-hidden />}
      {/* nothing said yet: the agent's logo and one line under it (Maestro's logo alone when it has no kind) */}
      {!hasDrawn(chat) && (
        <div className="empty-chat">
          {agent ? (
            <>
              <AgentLogo id={agent} size={56} />
              <p>{agentLabel(agent)}와 어떤 작업을 해볼까요?</p>
              <span className="empty-chat-hint muted small">기능 구현 · 코드 설명 · 버그 수정 · 논리 시각화</span>
            </>
          ) : (
            <LogoMotion height={64} className="logo" />
          )}
        </div>
      )}
      {/* the tail keeps its key (its index) when it becomes an earlier turn */}
      {chat.turns.slice(start).map((items, k) => (
        // an earlier turn off screen skips its layout and paint (styles.css .chat-turn)
        <div key={start + k} className="chat-turn">
          <Turn items={items} />
        </div>
      ))}
      <Turn key={chat.turns.length} items={chat.tail} last={running ? undefined : lastSaid(chat.tail)} />
      {running && (
        <div className="thinking muted small">
          <Spinner /> 작업 중…
        </div>
      )}
    </div>
    </TaskLast.Provider>
    </Switches.Provider>
    </ChatAgent.Provider>
    </AskPlaces.Provider>
  );
}

const AskPlaces = createContext<ReturnType<typeof chatAskPlaces>>({ at: new Map(), hide: new Set() });

/** A choice the agent put in the chat, where it asked: its question and, once answered, what was picked. The card
 *  itself waits under the chat (ApprovalCards) until then. */
function AskLine({ title, answer }: { title: string; answer: string | null }) {
  return (
    <div className="step-head" data-plain>
      <span className="tool-caret" />
      <span className="step-word">질문</span>
      <span className="step-say ellipsis">{title}</span>
      <span className={answer ? "step-say ask-answer ellipsis" : "step-say muted"}>{answer ? `→ ${answer}` : "답 기다림"}</span>
    </div>
  );
}

const Switches = createContext<ReturnType<typeof modelSwitches>>({ quiet: new Map(), hide: new Set() });

/** A /model command: the quiet line of its run, or nothing (an earlier switch of the run); any other message as said. */
function UserRow({ it, last }: { it: Extract<ChatItem, { kind: "user" }>; last: boolean }) {
  const sw = useContext(Switches);
  if (sw.hide.has(it.key)) return null;
  const model = sw.quiet.get(it.key);
  if (model !== undefined)
    return (
      <div className="step-head" data-plain>
        <span className="tool-caret" />
        <span className="step-word">모델</span>
        <span className="step-target ellipsis">{model}</span>
      </div>
    );
  // what the user didn't type (a question's answer passed on, a task's 시작 button): one quiet line
  const q = quietUser(it.text);
  if (q)
    return (
      <div className="step-head" data-plain>
        <span className="tool-caret" />
        <span className="step-word">{q.word}</span>
        <span className="step-say ellipsis">{q.target}</span>
      </div>
    );
  return <UserMsg it={it} last={last} />;
}

function NoticeRow({ it }: { it: Extract<ChatItem, { kind: "notice" }> }) {
  const sw = useContext(Switches);
  if (sw.hide.has(it.key)) return null;
  return <div className={`msg-note small${it.noticeKind === "failed" ? " err" : " muted"}`}>{it.text}</div>;
}

/** The key of the last message (yours or the agent's text) among these items, if any: its time and copy stay in view. */
const lastSaid = (items: readonly ChatItem[]) => {
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i];
    if (isDrawn(it) && (it.kind === "user" || it.kind === "text")) return it.key;
  }
  return undefined;
};

/** `last`: the key of the chat's last message, when it is among these (the latest turn, at rest). */
const Turn = memo(function Turn({ items, last }: { items: readonly ChatItem[]; last?: string }) {
  // the task blocks: where the agent's maestro task open ran (in place of a call that only runs maestro task), and a
  // task the safety net opened at the turn's first file edit
  const tasks = useMemo(() => taskPlan(items), [items]);
  const asks = useContext(AskPlaces);
  // thinking and tool calls between two things said are one run (Steps); a task block breaks a run where its command
  // ran; the safety net's task goes after the run holding the turn's first file edit
  const out: React.ReactNode[] = [];
  let run: Step[] = [];
  const flush = () => {
    if (!run.length) return;
    const net = tasks.edit && run.includes(tasks.edit as Step) ? tasks.edit : null;
    out.push(
      <Fragment key={run[0].key}>
        <Steps steps={run} />
        {net && <NetTasks turnId={net.turnId} />}
      </Fragment>,
    );
    run = [];
  };
  for (const it of items) {
    if (!tasks.hide.has(it.key) && !asks.hide.has(it.key)) {
      if (isStep(it)) run.push(it);
      else if (isDrawn(it)) {
        flush();
        out.push(<Row key={it.key} it={it} last={it.key === last} />);
      }
    }
    if (tasks.at.has(it.key)) {
      flush();
      out.push(<TaskBlocks key={`task:${it.key}`} ids={tasks.at.get(it.key)!} at={it.key} />);
    }
    const ask = asks.at.get(it.key);
    if (ask) {
      flush();
      out.push(<AskLine key={`ask:${it.key}`} title={ask.title} answer={ask.answer} />);
    }
  }
  flush();
  return (
    <>
      {out}
      {/* a PR this turn's own gh pr create opened: its state and CI, live */}
      <OpenedPrs items={items} />
    </>
  );
});

/** A run of steps: one quiet line, what was done counted or what is being done now; open, a line per step. One step
 *  is just its line. */
function Steps({ steps }: { steps: Step[] }) {
  const [open, setOpen] = useState(false);
  if (steps.length === 1) return <StepRow it={steps[0]} />;
  const s = stepsSummary(steps);
  // thinking going: its words, in the text's own type
  const says = s.live && steps[steps.length - 1].kind === "thinking";
  return (
    <div className="steps">
      <div className="step-head" onClick={() => setOpen(!open)}>
        <span className="tool-caret caret" data-open={open || undefined}><CaretIcon /></span>
        <span className="step-word">{s.text}</span>
        {s.target && <span className={`${says ? "step-say" : "step-target"} ellipsis`}>{s.target}</span>}
        {s.failed > 0 && <span className="step-failed">실패 {s.failed}</span>}
        {s.live && <Spinner />}
      </div>
      {open && (
        <div className="steps-list">
          {steps.map((it) => <StepRow key={it.key} it={it} />)}
        </div>
      )}
    </div>
  );
}

const StepRow = ({ it }: { it: Step }) => (it.kind === "tool" ? <ToolRow it={it} /> : <ThinkingRow it={it} />);

/** The agent's thinking, one quiet line: while it thinks, its latest words; done, just 생각, its text when opened.
 *  Claude's thinking can come without text: then just 생각. */
function ThinkingRow({ it }: { it: Extract<ChatItem, { kind: "thinking" }> }) {
  const [open, setOpen] = useState(false);
  const said = !!it.text.trim();
  return (
    <div className="thinking-row">
      <div className="step-head" data-plain={!said || undefined} onClick={() => said && setOpen(!open)}>
        <span className="tool-caret caret" data-open={open || undefined}>{said && <CaretIcon />}</span>
        <span className="step-word">{it.live ? "생각 중" : "생각"}</span>
        {!open && said && it.live && <span className="step-say ellipsis">{it.text.trim().split("\n").pop()}</span>}
        {it.live && <Spinner />}
      </div>
      {open && <RichText text={it.text} className="msg-text thinking-text" />}
    </div>
  );
}

/** "오후 3:04" for today, "11월 17일 오후 3:04" for another day. */
const saidAt = (at: number) => {
  const d = new Date(at);
  const time = d.toLocaleTimeString("ko-KR", { hour: "numeric", minute: "2-digit" });
  return d.toDateString() === new Date().toDateString() ? time : `${d.getMonth() + 1}월 ${d.getDate()}일 ${time}`;
};

/**
 * Under a message: when it was said (when that is known) and a button that copies its text. Out of sight until the
 * pointer is on the message; `shown`: in view all the time (the chat's last message).
 */
function MsgMeta({ at, text, shown }: { at?: number; text: string; shown: boolean }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="msg-meta" data-shown={shown || undefined}>
      {at !== undefined && <time dateTime={new Date(at).toISOString()} title={new Date(at).toLocaleString("ko-KR")}>{saidAt(at)}</time>}
      <button
        className="icon"
        title="복사"
        aria-label="메시지 복사"
        onClick={() => {
          copyText(text);
          setCopied(true);
          window.setTimeout(() => setCopied(false), 1200);
        }}
      >
        {copied ? <Check size={12} /> : <Copy size={12} />}
      </button>
    </div>
  );
}

const REF_ICON: Record<string, React.ReactNode> = {
  runbook: <BookOpen size={12} />,
  terminal: <SquareTerminal size={12} />,
  web: <SquareDashedMousePointer size={12} />,
  canvas: <LayoutGrid size={12} />,
};

/** What was sent: what went ahead of it (refEnvelope.ts) as chips, a click shows one's text; then the words typed, a
    long message (over 6 lines or 400 characters) cut there, `… 펼치기` on the next line in the bubble; opened, 접기 under its end. */
function UserMsg({ it, last }: { it: Extract<ChatItem, { kind: "user" }>; last: boolean }) {
  const { refs, rest } = useMemo(() => splitRefs(it.text), [it.text]);
  const [open, setOpen] = useState<number | null>(null);
  const [full, setFull] = useState(false);
  const cut = useMemo(() => {
    const head = rest.split("\n").slice(0, 6).join("\n");
    const short = (head.length > 400 ? head.slice(0, 400) : head).trimEnd();
    return short.length < rest.trimEnd().length ? short : null;
  }, [rest]);
  const shownRef = open !== null ? refs[open] : null;
  return (
    <div className="msg-user">
      {!!refs.length && (
        <div className="msg-refs">
          {refs.map((r, i) => (
            <button key={i} className="msg-ref" aria-expanded={open === i} title={r.title} onClick={() => setOpen(open === i ? null : i)}>
              {REF_ICON[r.kind] ?? <Paperclip size={12} />}
              <span className="ellipsis">{r.title}</span>
            </button>
          ))}
        </div>
      )}
      {shownRef && <pre className="msg-ref-body">{shownRef.body}</pre>}
      {rest && (
        <div className="bubble">
          {cut && !full ? (
            <>
              {cut}
              <div className="msg-fold-row">
                …{" "}
                <button className="msg-fold" onClick={() => setFull(true)}>
                  펼치기
                </button>
              </div>
            </>
          ) : (
            rest
          )}
          {cut && full && (
            <button className="msg-fold" data-open onClick={() => setFull(false)}>
              접기
            </button>
          )}
        </div>
      )}
      {!!it.files.length && <div className="muted small">첨부: {it.files.join(", ")}</div>}
      <MsgMeta at={it.at} text={it.text} shown={last} />
    </div>
  );
}

const Row = memo(function Row({ it, last }: { it: ChatItem; last: boolean }) {
  switch (it.kind) {
    case "user":
      return <UserRow it={it} last={last} />;
    case "text":
      return (
        <div className="msg-agent">
          <RichText text={it.text} />
          <MsgMeta at={it.at} text={it.text} shown={last} />
        </div>
      );
    case "notice":
      return <NoticeRow it={it} />;
    default:
      return null;
  }
});

/** One tool call, collapsed. Open: a file change's diff (the approval card's view) or the raw input, then the result. */
function ToolRow({ it }: { it: Extract<ChatItem, { kind: "tool" }> }) {
  const [open, setOpen] = useState(false);
  const preview = useMemo(() => (open ? toolPreview(it.name, it.input) : null), [open, it.name, it.input]);
  const raw = open && !preview ? JSON.stringify(it.input, null, 2) : "";
  return (
    <div className="tool" data-error={it.isError || undefined}>
      <div className="step-head" title={it.name} onClick={() => setOpen(!open)}>
        <span className="tool-caret caret" data-open={open || undefined}><CaretIcon /></span>
        <span className="step-word">{stepKind(it) === "other" ? it.name : STEP_WORD[stepKind(it)]}</span>
        <span className="step-target ellipsis">{stepTarget(it)}</span>
        {stepLive(it) && <Spinner />}
      </div>
      {open && preview && <ToolPreviewView p={preview} rows={40} hidePath />}
      {open && (!preview || it.result !== undefined) && (
        <pre className="tool-body">
          {raw}
          {it.result !== undefined && `${raw ? "\n\n" : ""}— 결과 —\n${it.result.length > 4000 ? it.result.slice(0, 4000) + "\n…" : it.result}`}
        </pre>
      )}
    </div>
  );
}

// Links can't navigate: a click would replace the whole app in the webview. Show the URL instead.
const MD_COMPONENTS: Components = {
  a: ({ href, children }) => <span className="md-link" title={href}>{children}</span>,
};

// HTML inside a Markdown file (<details>, <kbd>, <img>, <br>…) read, then cut to what GitHub would show: no scripts,
// no styles, no event handlers (rehype-sanitize's default schema is GitHub's)
const HTML_PLUGINS = [rehypeRaw, rehypeSanitize];

/**
 * Agent replies are Markdown (GitHub flavor: tables, task lists, strikethrough). The editor's preview uses it too, with
 * `html` on: the HTML in the file is drawn as well (replies leave it as text).
 */
export function RichText({ text, className = "msg-text", html = false }: { text: string; className?: string; html?: boolean }) {
  return (
    <div className={`${className} md`}>
      <Markdown remarkPlugins={[remarkGfm]} rehypePlugins={html ? HTML_PLUGINS : undefined} components={MD_COMPONENTS}>{text}</Markdown>
    </div>
  );
}

/**
 * Over the terminal of an agent seen on the terminal for now (its exception, the app's 에이전트 보기 being the
 * chat): says so, and goes back to the chat (the same switch as the header's icon).
 */

/**
 * The agent's terminal waits for an answer only the CLI view can give (a permission handed to the CLI or out of time,
 * a picker on screen): says so, and offers the CLI view. The composer is locked meanwhile (`Composer`).
 */
function TuiWaitBand({ path, onOpenCli }: { path: string; onOpenCli?: () => void }) {
  const wait = useTuiWait(path);
  const adapterId = useWorktree(path)?.adapterId;
  if (!wait) return null;
  const why = wait.source === "timeout" ? "승인 요청에 시간 안에 답이 없어서 " : "";
  return (
    <div className="tui-wait-band nodrag" role="status">
      <span className="approval-badge">승인 대기</span>
      <span className="tui-wait-text">
        {why}
        {agentLabel(adapterId)}이(가) 터미널에서 답을 기다려요{wait.toolName ? ` · ${wait.toolName}` : ""}
      </span>
      {onOpenCli && <button className="primary" onClick={onOpenCli}>터미널에서 답하기</button>}
    </div>
  );
}

/** what the `/` list says a playbook is */
const BOOK = "런북";

/** acp: the chat runtime runs the conversation (no `!` shell lines; unsupported `/` commands say "터미널에서") */
/** The user's messages waiting for the turn to end (the chat runtime's own queue), kept in step with the backend. */
function useQueued(path: string, acp: boolean): QueuedPrompt[] {
  const [items, setItems] = useState<QueuedPrompt[]>([]);
  useEffect(() => {
    setItems([]);
    if (!acp) return;
    let gone = false;
    // a telling that came while the first read was on its way is newer than that read: the read is dropped then
    let heard = false;
    ipc.queuedPrompts(path).then((q) => !gone && !heard && setItems(q)).catch(() => {});
    const un = listen<QueuePayload>("agent://queue", (e) => {
      if (!samePath(e.payload.worktreePath, path)) return;
      heard = true;
      setItems(e.payload.items);
    });
    return () => {
      gone = true;
      un.then((f) => f());
    };
  }, [path, acp]);
  return items;
}

/**
 * Cards above the composer, one per waiting message (as Orca's queue): its text, then 끼워 넣기 (into the running turn
 * now; only when the runtime can, `steer`), 수정 (back into the box) and 삭제.
 */
function QueueCards({ path, items, onEdit }: { path: string; items: QueuedPrompt[]; onEdit: (q: QueuedPrompt) => void }) {
  const setError = useStore((s) => s.setError);
  if (!items.length) return null;
  const take = (n: number) => ipc.unqueuePrompt(path, n).catch((e) => (setError(e), null));
  return (
    <div className="queue-cards nodrag">
      {items.map((q) => (
        <div key={q.n} className="queue-card">
          <span className="queue-text" title={q.text}>{q.text}</span>
          {!!q.files.length && <span className="muted small">+{q.files.length}</span>}
          {q.steer && (
            <button className="icon" title={keys("지금 끼워 넣기 (Ctrl+Shift+Enter)")} aria-label="지금 끼워 넣기" onClick={() => ipc.steerPrompt(path, q.n).catch(setError)}>
              <CornerDownRight size={14} />
            </button>
          )}
          <button className="icon" title="수정" aria-label="수정" onClick={() => void take(q.n).then((got) => got && onEdit(got))}>
            <Pencil size={14} />
          </button>
          <button className="icon" title="삭제" aria-label="삭제" onClick={() => void take(q.n)}>
            <X size={14} />
          </button>
        </div>
      ))}
    </div>
  );
}

/** What the `@` menu shows on the right of a worker's row (mention.ts). Shown only: a row is told apart by its `kind`. */
const WORKER = "에이전트";
/** And of another agent of the worktree (the same word commands.rs gives a command only the runtime reports). */
const MATE = "에이전트";
/** An agent as `@` names it. */
const nm = (w: Worktree) => ({ name: w.name, path: w.path });

function Composer({ root, path, running, acp = false, prefix, chat }: { root: string; path: string; running: boolean; acp?: boolean; prefix?: string; chat?: ChatState }) {
  // the terminal waits for an answer: anything sent would land in its question (the backend refuses it too); the
  // draft stays
  const tui = !!useTuiWait(path);
  // the new agent dialog's 할 일 starts the box (not sent: Enter sends it), focused; taken once it's in
  const [seed] = useState(() => useStore.getState().peekSeed(path));
  // what was left unsent here comes back (closing the tab or the app doesn't lose it)
  const [text, setText] = useState(() => seed ?? loadDraft(path));
  useEffect(() => saveDraft(path, text), [path, text]);
  // ↑ / ↓ through what was sent (Claude Code's and Orca's prompt history): `at` the place in it, null the draft
  const [at, setAt] = useState<number | null>(null);
  const stash = useRef("");
  const history = useMemo(() => (chat ? promptHistory([...chat.turns.flat(), ...chat.tail], sentOf(path)) : [...sentOf(path)]), [chat, path, at]);
  const browse = (dir: -1 | 1) => {
    const next = recall(history, at, dir);
    if (next === at) return false;
    if (at === null) stash.current = text;
    setAt(next);
    setText(next === null ? stash.current : history[next]);
    return true;
  };
  const box = useRef<HTMLTextAreaElement>(null);
  // 음성 입력: dictated phrases go in at the caret (voice/dictation.ts); never sent by themselves
  const shell = useRef<HTMLDivElement>(null);
  const voiceWait = useRef(false);
  const voiceOn = useVoice((v) => v.enabled);
  const listening = useDictation((d) => d.state !== "idle" && !!d.for && !!shell.current?.contains(d.for));
  useDictationTarget(shell, (phrase) => {
    const el = box.current;
    const cur = el?.value ?? "";
    const r = insertPhrase(cur, el?.selectionStart ?? cur.length, el?.selectionEnd ?? cur.length, phrase);
    setText(r.value);
    setAt(null);
    requestAnimationFrame(() => box.current?.setSelectionRange(r.caret, r.caret));
  });
  useEffect(() => {
    if (seed === undefined) return;
    useStore.getState().dropSeed(path);
    const el = box.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, []);
  const [files, setFiles] = useState<string[]>([]);
  const [over, setOver] = useState(false);
  const setError = useStore((s) => s.setError);
  // the `/` menu and `/model` list are this agent's own (catalog): Antigravity doesn't get Claude's
  const wt = useWorktree(path);
  const adapterId = wt?.adapterId ?? "";
  const perm = wt?.permissionMode ? permissionOf(wt.permissionMode) : null;
  // the tool row's chips open these: the model with its reasoning level (a panel), the permission mode (a menu)
  const run = useRunMenus(wt, true);
  const modelCommand = !!agentDef(adapterId)?.features.modelCommand;
  const [cmds, setCmds] = useState<SlashCmd[]>([]);
  const [models, setModels] = useState<SlashCmd[]>([]);
  const [hi, setHi] = useState(0);
  const [menuClosed, setMenuClosed] = useState(false); // Esc hides the menu until the text changes

  // asked again when the runtime changes: under ACP the adapter's own list marks what only the CLI view runs. That
  // list comes after the session is up (and changes as MCP servers connect): "agent://commands" says when.
  useEffect(() => {
    setCmds([]);
    if (!adapterId) return;
    let gone = false;
    const load = () => ipc.slashCommands(path, adapterId).then((c) => !gone && setCmds(c)).catch(() => {});
    load();
    const un = listen<{ worktreePath: string }>("agent://commands", (e) => e.payload.worktreePath.toLowerCase() === path.toLowerCase() && load());
    return () => {
      gone = true;
      un.then((f) => f());
    };
  }, [path, adapterId, acp]);
  useEffect(() => {
    setModels([]);
    if (modelCommand) ipc.agentModels(adapterId).then((m) => setModels(m.filter((x) => x.listed).map((x) => ({ name: x.id, description: x.label, source: "모델" })))).catch(() => {});
  }, [adapterId, modelCommand]);

  // the playbook picked for this agent, and every playbook (named in the `/` list like a skill)
  const book = usePicked((s) => pickedBook(s, path));
  const [books, setBooks] = useState<DocFile[]>([]);
  useEffect(() => void playbooks().then(setBooks).catch(() => {}), [path]);
  // Like the TUI: `/` at the start opens the command menu, `!` runs a shell command.
  // `/model ` lists models here, since the TUI's own model picker isn't visible from chat.
  const slash = /^\/(\S*)$/.exec(text);
  const modelArg = modelCommand ? /^\/model\s+(\S*)$/.exec(text) : null;
  const matches: MenuRow[] = menuClosed
    ? []
    : modelArg
      ? rowsOf("model", matchCommands(models, modelArg[1]))
      : slash
        ? [...rowsOf("command", matchCommands(cmds, slash[1])), ...rowsOf("book", matchCommands(books.map((b) => ({ name: b.title, description: "", source: BOOK })), slash[1]))].slice(0, 8)
        : [];
  // `@` at the start: this agent's workers and the other agents of its worktree, and `@name …` goes to that one
  // (mention.ts); a worker's name wins over the same name beside it
  const workers = useWorkers(path);
  const mates = useMates(path);
  const named = useMemo(() => mentionTargets(workers.map(nm), mates.map(nm)), [workers, mates]);
  const ats = menuClosed || matches.length ? null : mentionChoices(text, named);
  const mateRow = (w: { path: string }) => mates.some((m) => samePath(m.path, w.path));
  const menu: MenuRow[] = ats ? ats.map((w) => ({ name: w.name, description: "", source: mateRow(w) ? MATE : WORKER, kind: mateRow(w) ? "mate" : "worker" })) : matches;
  const [sentTo, setSentTo] = useState<string | null>(null);
  useEffect(() => {
    if (!sentTo) return;
    const t = setTimeout(() => setSentTo(null), 1500);
    return () => clearTimeout(t);
  }, [sentTo]);
  const mention = (name: string) => {
    setText((cur) => `@${name} ${(mentionOf(cur, named)?.text ?? cur).replace(/^@\S*\s*/, "")}`);
    setMenuClosed(false);
    box.current?.focus();
  };
  const bash = text.startsWith("!");
  const pick = (c: MenuRow) => {
    setHi(0);
    if (isMention(c)) return setText(`@${c.name} `);
    if (c.kind === "model") return send(`/model ${c.name}`, false, true);
    // a playbook, named like a skill: it is picked (a chip over the message), and the message is written after it
    if (c.kind === "book") {
      pickBook(path, books.find((b) => b.title === c.name) ?? null);
      return setText("");
    }
    setText(`/${c.name} `);
  };

  // + : attach files (a picker that starts in this agent's folder; a file inside it goes as its path from there, any
  // other as its full path), or start a `/` command or a `!` shell line
  const attach = async () => {
    // (the folder it works in, not its key: an agent beside its folder's first is keyed `<folder>|<slug>`)
    const folder = wt?.folder ?? path;
    const picked = await openFiles({ multiple: true, title: "첨부할 파일", defaultPath: folder }).catch(() => null);
    const list = (Array.isArray(picked) ? picked : picked ? [picked] : []).map((f) => {
      const p = f.replace(/\\/g, "/");
      const base = folder.replace(/\\/g, "/").replace(/\/+$/, "") + "/";
      return p.toLowerCase().startsWith(base.toLowerCase()) ? p.slice(base.length) : p;
    });
    setFiles((cur) => [...cur, ...list.filter((p) => !cur.includes(p))]);
    box.current?.focus();
  };
  const begin = (t: string) => {
    setText(t);
    setMenuClosed(false);
    box.current?.focus();
  };
  const plusMenu = (at: Element) =>
    openMenu(at, [
      { label: "파일 첨부…", icon: <Paperclip size={14} />, onSelect: () => void attach() },
      { label: "명령어 (/)", icon: <Slash size={14} />, onSelect: () => begin("/") },
      ...(acp ? [] : [{ label: "셸 명령 (!)", icon: <SquareTerminal size={14} />, onSelect: () => begin("!") }]),
    ]);

  // The playbook picked for this agent (the canvas's 런북 panel, `/` here, or 플레이 만들기): its line goes ahead
  // of each message. Naming one is saying yes to what it does, so for that turn what the agent shows on its canvas
  // comes in without a press (canvasGate.ts `loosen`); the turn's end takes that back.
  const ran = useRef(false);
  useEffect(() => {
    if (running) ran.current = true;
    else if (ran.current) {
      ran.current = false;
      gate.loosen(path, false);
    }
  }, [running]);
  const [sending, setSending] = useState(false); // a send in flight: Enter and 보내기 wait for it
  // elements picked in the worktree's 웹 page (webPicks.ts): chips here, their text ahead of the next message
  const picks = usePicks((s) => picksOf(s, path));
  // a terminal's output (termRefs.ts, a card's 에이전트에게): the same, as chips
  const termRefs = useTermRefs((s) => termRefsOf(s, path));
  const queued = useQueued(path, acp);
  // `apart`: `t` is not the box's words (a picked `/model X`); otherwise it is, however it was read (state or, after
  // an IME Enter, the box itself)
  const send = async (t = text, steer = false, apart = false): Promise<void> => {
    // dictating: the last words first, then what the box holds by then
    // (a second Enter or 보내기 while waiting does nothing: one send, not two)
    if (voiceWait.current) return;
    if (dictating() && useDictation.getState().for && shell.current?.contains(useDictation.getState().for)) {
      voiceWait.current = true;
      try {
        await finishAndWait();
      } finally {
        voiceWait.current = false;
      }
      // the box's words as they are now (the last phrase came in meanwhile); a message apart from the box as it was
      return send(apart ? t : (box.current?.value ?? t), steer, apart);
    }
    // `@name …`: to that worker (or agent beside this one), as typed into its own chat (a closed one starts again);
    // nothing of this agent's goes along (its runbook line, its canvas selection), and its own terminal waiting
    // doesn't hold it
    const to = mentionOf(t, named);
    if (to) {
      if (!to.text || sending) return;
      setSending(true);
      try {
        await ipc.send(root, to.to.path, to.text, files);
        rememberSent(path, t);
        setSentTo(to.to.path);
        setText("");
        setAt(null);
        setFiles([]);
      } catch (e) {
        setError(e);
      }
      setSending(false);
      return;
    }
    if (!t.trim() || tui || sending) return;
    if (modelCommand && t.trim() === "/model") return setText("/model "); // open the model list instead of the TUI picker
    setSending(true);
    try {
      // what's selected on the canvas goes in front of a message (not of a slash command or a shell line)
      const plain = !/^[/!]/.test(t);
      // each in its envelope (refEnvelope.ts): the agent reads it, the chat shows it as a chip, not as typed text
      const ahead = plain
        ? [
            book && wrapRef("runbook", book.title, bookLine(book)),
            ...termRefs.map((r) => wrapRef("terminal", r.code !== null ? `${r.name} · 코드 ${r.code}` : r.name, termRefLine(r))),
            ...picks.map((p) => wrapRef("web", p.tag, pickLine(p))),
            prefix && wrapRef("canvas", "캔버스 선택", prefix),
          ]
            .filter(Boolean)
            .join("\n\n")
        : "";
      if (plain && book) gate.loosen(path, true);
      await ipc.send(root, path, ahead ? `${ahead}\n\n${t}` : t, files, steer);
      useStore.getState().pinTab({ kind: "wt", path }); // worked in, so its tab stays (no longer a preview)
      rememberSent(path, t);
      setText("");
      setAt(null);
      setFiles([]);
      if (plain) {
        clearPicks(path);
        clearTermRefs(path);
      }
    } catch (e) {
      setError(e);
    }
    setSending(false);
  };

  return (
    <div
      ref={shell}
      className="composer"
      data-over={over || undefined}
      data-mode={bash ? "bash" : undefined}
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes(DRAG_MIME)) return;
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && setOver(false)} // not when crossing into a child
      onDrop={(e) => {
        setOver(false);
        const rel = e.dataTransfer.getData(DRAG_MIME);
        if (rel && !files.includes(rel)) setFiles([...files, rel]);
      }}
    >
      {!!menu.length && (
        <div className="slash-menu nowheel" role="listbox">
          {menu.map((c, i) => (
            <div
              key={`${c.kind}:${c.source}:${c.name}`}
              role="option"
              aria-selected={i === hi}
              className="slash-item"
              onMouseEnter={() => setHi(i)}
              onMouseDown={(e) => {
                e.preventDefault(); // keep focus in the textarea
                pick(c);
              }}
            >
              <b>{rowLabel(c)}</b>
              <span className="ellipsis muted">{c.description}</span>
              <span className="spacer" />
              {c.note ? <span className="slash-note">{c.note}</span> : <span className="muted small">{c.source}</span>}
            </div>
          ))}
        </div>
      )}
      <QueueCards
        path={path}
        items={queued}
        onEdit={(q) => {
          setText((cur) => (cur.trim() ? `${cur}\n${q.text}` : q.text));
          setFiles((cur) => [...cur, ...q.files.filter((f) => !cur.includes(f))]);
          setAt(null);
          box.current?.focus();
        }}
      />
      {bash && (
        <div className="bash-hint small">
          {acp ? "채팅에서는 셸 명령(!)을 쓸 수 없어요 · 터미널에서 실행" : "! Bash 모드 · 에이전트 터미널에서 이 명령을 바로 실행해요"}
        </div>
      )}
      {/* one rounded box: attached files on top, then the message (grows with its lines), then the tool row: + · the
          … the model with its reasoning level · the permission mode (each opens its popup) · stop while it works · send.
          A click on the box's empty parts puts the caret in the message */}
      <div className="composer-box" onMouseDown={(e) => !(e.target as HTMLElement).closest("button, textarea") && (e.preventDefault(), box.current?.focus())}>
      {(book || !!files.length || !!picks.length || !!termRefs.length) && (
        <div className="chips">
          {book && (
            <span className="chip" title={`런북 · ${book.title}`}>
              <BookOpen size={12} />
              {book.title}
              <button title="빼기" aria-label="런북 빼기" onClick={() => pickBook(path, null)}><X size={12} /></button>
            </span>
          )}
          {termRefs.map((r) => (
            <span key={`term${r.id}`} className="chip" title={r.command ?? r.name}>
              <SquareTerminal size={12} />
              {r.name}
              {r.code !== null && <span className="err">&nbsp;{r.code}</span>}
              <button title="빼기" aria-label={`${r.name} 빼기`} onClick={() => dropTermRef(path, r.id)}><X size={12} /></button>
            </span>
          ))}
          {picks.map((p) => (
            <span key={`pick${p.id}`} className="chip" title={`${p.selector}\n${p.url}`}>
              <SquareDashedMousePointer size={12} />
              {p.tag}
              <button title="빼기" aria-label={`${p.tag} 빼기`} onClick={() => dropPick(path, p.id)}><X size={12} /></button>
            </span>
          ))}
          {files.map((p) => (
            <span key={p} className="chip" title={p}>
              {p.split("/").pop()}
              <button title="빼기" aria-label={`${p.split("/").pop()} 빼기`} onClick={() => setFiles(files.filter((x) => x !== p))}><X size={12} /></button>
            </span>
          ))}
        </div>
      )}
      <textarea
        ref={box}
        className="nodrag nowheel"
        rows={1}
        value={text}
        placeholder={tui ? "터미널에서 먼저 답해 주세요 · 지금 보내면 그 선택지에 들어가요" : mates.length ? "메시지 입력 · /로 명령어 · @로 에이전트" : named.length ? "메시지 입력 · /로 명령어 · @로 에이전트" : "메시지 입력 · /로 명령어"}
        onChange={(e) => {
          setText(e.target.value);
          setAt(null); // an edited recalled prompt is the draft now
          setHi(0);
          setMenuClosed(false);
        }}
        // a pasted image (a screenshot: no text beside it) is saved and attached like a picked file, as Orca does
        onPaste={(e) => {
          const dt = e.clipboardData;
          if (dt.getData("text/plain")) return;
          const images = [...dt.files].filter((f) => IMAGE_EXT[f.type]);
          if (!images.length) return;
          e.preventDefault();
          void (async () => {
            for (const f of images) {
              const p = (await ipc.savePasteImage(await fileB64(f), IMAGE_EXT[f.type])).replace(/\\/g, "/");
              setFiles((cur) => (cur.includes(p) ? cur : [...cur, p]));
            }
          })().catch(setError);
        }}
        onKeyDown={(e) => {
          // don't act while a Korean syllable is still being composed (ime.ts). The Enter that comes right after the
          // syllable ends (Windows' IME passes the key on once it has committed) is still a send: no line break, and
          // it goes once the last syllable has landed in the box (its value, not the state, which may lag a render)
          if (isImeComposing(e)) {
            const ev = e.nativeEvent;
            if (e.key === "Enter" && !e.shiftKey && !ev.isComposing && ev.keyCode !== 229 && !menu.length) {
              e.preventDefault();
              setTimeout(() => void send(box.current?.value ?? text), 0);
            }
            return;
          }
          if (menu.length) {
            const n = menu.length;
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              setHi((hi + (e.key === "ArrowDown" ? 1 : n - 1)) % n);
              return;
            }
            if (e.key === "Escape") return setMenuClosed(true);
            const cur = menu[Math.min(hi, n - 1)];
            // Tab completes; Enter completes (or, for a model, sends), or sends when the command is already fully typed;
            // a worker's or another agent's name is always completed (`@name ` and then the message)
            if (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey && enterCompletes(cur, text))) {
              e.preventDefault();
              return pick(cur);
            }
          }
          if ((e.key === "ArrowUp" || e.key === "ArrowDown") && !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey) {
            const dir = e.key === "ArrowUp" ? -1 : 1;
            const el = e.currentTarget;
            if (atEdge(el.value, el.selectionStart, el.selectionEnd, dir) && browse(dir)) e.preventDefault();
            return;
          }
          // Ctrl+Enter: into the running turn (Orca's steer); Ctrl+Shift+Enter: the first waiting card goes in
          if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && running && acp) {
            e.preventDefault();
            if (e.shiftKey) {
              if (queued[0]?.steer) ipc.steerPrompt(path, queued[0].n).catch(setError);
            } else send(text, true);
            return;
          }
          if (e.key === "Escape" && listening) {
            e.preventDefault();
            return cancelDictation();
          }
          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            send();
          }
        }}
      />
      <div className="composer-row">
        {/* 받아쓰기 while it listens: the row becomes its wave, 취소 and 끝내기 (voice/DictationBar.tsx) */}
        {listening ? <DictationBar /> : <>
        <button className="composer-btn plain" data-kind="plus" title="파일 첨부 · 명령어(/) · 셸 명령(!)" aria-label="더하기" aria-haspopup="menu" onClick={(e) => plusMenu(e.currentTarget)}>
          <Plus size={18} />
        </button>
        <span className="spacer" />
        {wt?.adapterId && (
          <span className="composer-chips" data-due={run.due || undefined} title={run.due ? "지금 하는 일이 끝나면 바뀐 설정으로 다시 시작해요" : undefined}>
            <button
              className="composer-chip"
              data-kind="model"
              title={run.levels ? "모델 · 추론 수준" : "모델"}
              aria-label={`모델 · ${run.modelName}${run.effortName ? ` · 추론 수준 ${run.effortName}` : ""}`}
              aria-haspopup="menu"
              onClick={(e) => run.model(e.currentTarget)}
            >
              <span className="composer-chip-label">{run.modelName}</span>
              {run.effortName && <span className="composer-chip-sub">{run.effortName}</span>}
              <ChevronDown size={12} />
            </button>
            {run.panel}
            {/* 권한 / 정보량 / auto: the agent's own permission mode, then Maestro's 정보량 and auto, one panel (like the model's) */}
            <button
              className="composer-chip"
              data-kind="perm"
              title="권한 · 정보량 · auto"
              aria-label={`권한 · ${perm?.label ?? "알 수 없음"} · 정보량 · ${INFO_NAMES[run.infoNow]}${run.autoNow ? " · auto" : ""}`}
              aria-haspopup="dialog"
              onClick={(e) => run.perm(e.currentTarget)}
            >
              {perm && <span className="composer-chip-label" data-warn={perm.warn || undefined}>{perm.short}</span>}
              <span className="composer-chip-sub">{INFO_NAMES[run.infoNow]}{run.autoNow ? " · auto" : ""}</span>
              <ChevronDown size={12} />
            </button>
          </span>
        )}
        {/* this agent's own usage (its CLI's rate limits): a ring filled as far as it is used, before stop and send */}
        {wt?.adapterId && <AgentUsage agent={wt.adapterId} running={running} />}
        {voiceOn && (
          <button
            className="composer-btn plain"
            data-kind="mic"
            title={`받아쓰기 (${keys(VOICE_KEYS)})`}
            aria-label="받아쓰기"
            onClick={() => toggleDictation(box.current ?? undefined)}
          >
            <Mic size={16} />
          </button>
        )}
        </>}
        {/* one button in one place: 중단 while it works and nothing is typed, else 보내기 */}
        {running && !text.trim() ? (
          <button className="composer-btn send" data-stop title={acp ? "중단 · 지금 작업을 멈춰요" : "중단 · 지금 작업을 멈춰요 (터미널의 Esc)"} aria-label="중단" onClick={() => ipc.stop(path).catch(setError)}>
            <Square size={11} fill="currentColor" />
          </button>
        ) : (
          <button
            className="composer-btn send"
            disabled={(!text.trim() && !listening) || tui || sending}
            title={tui ? "터미널의 질문에 먼저 답해 주세요" : sending ? "보내는 중…" : "보내기 (Enter)"}
            aria-label="보내기"
            aria-busy={sending || undefined}
            onClick={() => send()}
          >
            <ArrowUp size={16} />
          </button>
        )}
      </div>
      </div>
    </div>
  );
}
