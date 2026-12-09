import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { useAgentMenu } from "./agentMenu";
import { Spinner } from "./LogoMotion";
import { DocIcon, Network, PersonaIcon, Plus } from "./icons";
import { createPortal } from "react-dom";
import { ipc } from "./ipc";
import { BaseEdge, EdgeLabelRenderer, Handle, Panel, Position, ReactFlow, useEdgesState, useNodesState, useReactFlow, useStore as useFlowStore, type Edge, type EdgeProps, type Node, type NodeProps } from "@xyflow/react";
import { useShallow } from "zustand/react/shallow";
import { ARROW, CanvasControls, EDGE_COLOR, Guide, MENU_LINES, MIN_ZOOM, ToolStrip, treeLayout } from "./Canvas";
import { edgePath, useEdgeShape } from "./edgePath";
import { allOf, colorVar, relationOfLine, useRelFile } from "./relations";
import type { CanvasStateSchema, LineNote } from "./types";
import { CanvasBackground } from "./nodes/AgentNode";
import { AgentLogo, agentLabel } from "./agents";
import { AgentGlyph, WorkerDots } from "./status";
import { selectAttention, useStore, useWaiting, useWorktree, type Worktree } from "./store";
import { waitsAt } from "./attention";
import { cardsOf, cardTree, orchLines } from "./worktreeModel";
import { AgentRows, useCardAgents } from "./nodes/AgentRows";
import { isLightTheme, useSettings } from "./settings";

// 11 × 7 grid cells
const STRUCT_SIZE = { width: 14 * 24, height: 7 * 24 }; // 14 × 7 grid cells: as wide as a worker card
type StructNode = Node<{ worktreePath: string }, "structure_card">;
type Folder = Awaited<ReturnType<typeof ipc.libraryList>>[number];
const SHOWN = 3; // reference chips on a card before "+N"

/**
 * One worktree on the project map: who its first agent is and what it refers to, and, once the folder has more than
 * one open agent, a row per agent (AgentRows.tsx). Double-click goes into the first agent; a row opens its own.
 */
/** Where each project's map was left, for this window's session (a visit comes back to it). */
const mapViews = new Map<string, { x: number; y: number; zoom: number }>();

function StructureCard({ data }: NodeProps<StructNode>) {
  const wt = useWorktree(data.worktreePath);
  const repoDefault = useStore((s) => s.repos.find((r) => r.root === wt?.root)?.defaultBranch);
  const [picking, setPicking] = useState(false);
  const waiting = useWaiting(data.worktreePath);
  const rows = useCardAgents(data.worktreePath);
  // (the card says so while any agent in it waits for the user)
  const rowWaiting = useStore((s) => rows.some((a) => waitsAt(selectAttention(s), a.path)));
  // the card stands for the worktree: its menu is the worktree's (with one agent in the folder, the one menu it
  // always had; each row opens its own agent's). An agent beside nobody listed has a card, and a menu, of its own
  const agentMenu = useAgentMenu(wt, wt?.here ? "agent" : "worktree");
  if (!wt) return null;
  const chips = [...wt.personas.map((title) => ({ title, persona: true })), ...wt.docs.map((title) => ({ title, persona: false }))];
  return (
    <div
      className="node struct-card"
      data-maestro={wt.isMaestro || undefined}
      data-waiting={waiting || rowWaiting || undefined}
      title="더블클릭해서 들어가기 · 우클릭하면 메뉴"
      onContextMenu={(e) => {
        e.preventDefault();
        agentMenu.open({ x: e.clientX, y: e.clientY }, e.currentTarget);
      }}
    >
      <Handle type="target" id="top" position={Position.Top} className="struct-handle" isConnectable={false} />
      <header>
        <AgentGlyph w={wt} />
        <b className="ellipsis" title={wt.name}>{wt.name}</b>
        <span className="spacer" />
        {wt.external && <span className="ext-badge">외부</span>}
        <span title={agentLabel(wt.adapterId)}><AgentLogo id={wt.adapterId} size={14} /></span>
      </header>
      <div className="struct-desc small">
        {wt.description || <span className="muted">{wt.isMaestro ? "프로젝트 폴더에서 일해요" : "설명 없음"}</span>}
      </div>
      <div className="struct-refs">
        {chips.slice(0, SHOWN).map((c) => (
          <span key={c.title} className={c.persona ? "persona-badge" : "doc-badge"} title={c.persona ? "페르소나" : "참조 문서"}>
            {c.persona ? <PersonaIcon /> : <DocIcon />}
            {c.title}
          </span>
        ))}
        <button
          className="ref-more nodrag"
          title="참조 문서 전체 보기 · 선택"
          onClick={() => setPicking(true)}
          onDoubleClick={(e) => e.stopPropagation()}
        >
          {chips.length > SHOWN ? `+${chips.length - SHOWN}` : "+"}
        </button>
      </div>
      {picking && createPortal(<RefPicker wt={wt} onClose={() => setPicking(false)} />, document.body)}
      <AgentRows agents={rows} />
      <div className="struct-foot muted small">
        <span className="ellipsis" title={wt.isMaestro ? undefined : wt.branch}>
          {wt.isMaestro ? `기준 ${wt.baseBranch ?? repoDefault}${wt.mergeMode === "pr" ? " · PR" : ""}` : wt.branch}
          {wt.workers.length ? ` · 에이전트 ${wt.workers.length}` : ""}
        </span>
        {/* the Maestro's workers at a glance: their rows aren't on the map */}
        {wt.isMaestro && wt.workers.length > 0 && <WorkerDots paths={wt.workers} />}
      </div>
      <Handle type="source" id="bottom" position={Position.Bottom} className="struct-handle" isConnectable={false} />
    </div>
  );
}

/**
 * Every Markdown file this agent can refer to (the project's library and the personas), ticked where it
 * already does. Ticking one links it: the agent's canvas gets a Markdown block with a reference line.
 */
function RefPicker({ wt, onClose }: { wt: Worktree; onClose: () => void }) {
  const setError = useStore((s) => s.setError);
  const [folders, setFolders] = useState<Folder[] | null>(null);
  useEffect(() => void ipc.libraryList().then(setFolders).catch(setError), []);
  const on = (path: string) => wt.refs.some((r) => r.toLowerCase() === path.toLowerCase());
  const toggle = (path: string) =>
    ipc.setRef(wt.root, wt.path, path, !on(path)).then(() => useStore.getState().refreshWorktrees(wt.root)).catch(setError);
  // references made from the file tree, outside the library folders
  const listed = new Set((folders ?? []).flatMap((f) => f.files.map((x) => x.path.toLowerCase())));
  const others = wt.refs.filter((r) => !listed.has(r.toLowerCase()));
  const row = (path: string, title: string, sub: string) => (
    <label key={path} className="ref-row" title={path}>
      <input type="checkbox" checked={on(path)} onChange={() => toggle(path)} />
      <span className="ellipsis">{title}</span>
      <span className="muted small ellipsis">{sub}</span>
    </label>
  );
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal ref-picker" onKeyDown={(e) => e.key === "Escape" && onClose()}>
        <h3>참조 문서 · {wt.name}</h3>
        <div className="ref-list">
          {!folders && <span className="muted"><Spinner /> 읽는 중…</span>}
          {folders?.map((f) => (
            <div key={f.folder}>
              <div className="ref-folder muted small">{f.persona ? "페르소나" : f.folder.split(/[\\/]/).pop()}</div>
              {f.files.map((x) => row(x.path, x.title, x.path.slice(f.folder.replace(/\\/g, "/").length + 1)))}
              {!f.files.length && <div className="muted small ref-row">마크다운 없음</div>}
            </div>
          ))}
          {others.length > 0 && (
            <div>
              <div className="ref-folder muted small">프로젝트 파일 (파일 트리에서 끌어온 것)</div>
              {others.map((p) => row(p, p.split("/").pop() ?? p, p))}
            </div>
          )}
          {folders && folders.every((f) => !f.files.length) && <p className="muted small">문서는 왼쪽 사이드바의 문서 탭에서 만들거나 가져와요</p>}
        </div>
        <div className="modal-actions">
          <button className="primary" autoFocus onClick={onClose}>닫기</button>
        </div>
      </div>
    </div>
  );
}

const nodeTypes = { structure_card: StructureCard };

type MapEdgeData = { label?: string };
/**
 * A Lead → worker line on the map: read-only, in the picked shape and its relation's look (set on the edge by the
 * map: class, `--rel`, heads), with its label when line labels show all the time (relations.md).
 */
function MapEdge({ sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, markerEnd, markerStart, style, data }: EdgeProps<Edge<MapEdgeData>>) {
  const [path, x, y] = edgePath(useEdgeShape(), { sourceX, sourceY, sourcePosition, targetX, targetY, targetPosition });
  const always = useSettings((s) => (s.lineLabels ?? "always") === "always");
  const near = useFlowStore((s) => s.transform[2] >= 0.6);
  const label = data?.label?.trim();
  return (
    <>
      <BaseEdge path={path} markerEnd={markerEnd} markerStart={markerStart} style={style} />
      {always && near && label && (
        <EdgeLabelRenderer>
          <span className="line-tag map-line-tag" style={{ transform: `translate(-50%, -50%) translate(${x}px, ${y}px)` }}>
            <span className="ellipsis">{label}</span>
          </span>
        </EdgeLabelRenderer>
      )}
    </>
  );
}
const edgeTypes = { maplink: MapEdge };

/**
 * The project canvas: only the structure, always laid out as a tree (Maestro on top). Nothing is edited
 * here; links and references are made on the Maestro canvas. Double-click a card to go into it.
 */
export function ProjectMap({ root, onNewAgent, onNewMaestro }: {
  root: string;
  onNewAgent: () => void;
  onNewMaestro: () => void;
}) {
  const worktrees = useStore(useShallow((s) => s.worktrees.filter((w) => w.root === root)));
  const repoName = useStore((s) => s.repos.find((r) => r.root === root)?.name ?? "");
  const select = useStore((s) => s.select);
  const light = useSettings((s) => isLightTheme(s.theme)); // a custom palette can turn light without its id changing
  const { fitView, setViewport } = useReactFlow();
  const framed = useRef(false);
  const [nodes, setNodes, onNodesChange] = useNodesState<StructNode>([]);
  const [edges, setEdges] = useEdgesState<Edge<MapEdgeData>>([]);
  const maestro = worktrees.find((w) => w.isMaestro);
  // each Lead → worker line's relation and label live with the Lead's canvas (`lines`, by `orch_<lead>><worker>`):
  // read from its saved file when the structure changes or the map opens
  const relFile = useRelFile(root);
  const rels = useMemo(() => allOf(relFile), [relFile]);
  const [notes, setNotes] = useState<Record<string, LineNote>>({});

  // relaid only when the structure changes; each card reads its own details from the store. One card per worktree
  // (worktreeModel.ts `cardsOf`): the agents beside a folder's first one are rows in its card, so who is open counts
  // as structure too (a helper that reports and closes leaves its row, and the card is a row shorter)
  const shape = worktrees.map((w) => `${w.path}>${w.workers.join(",")}${w.closed ? "|closed" : ""}`).join("\n");
  useEffect(() => {
    const cards = cardsOf(worktrees);
    // a card is a grid cell taller per agent row, five at most (four agents and the `+N` row)
    const tall = new Map(cards.map((c) => [c.primary.path, STRUCT_SIZE.height + Math.min(c.agents.length, 5) * 24]));
    const sizeOf = (w: { path: string }) => ({ width: STRUCT_SIZE.width, height: tall.get(w.path) ?? STRUCT_SIZE.height });
    // the tree of cards: a card's children are the workers of every agent in its folder
    const pos = treeLayout(cardTree(worktrees), sizeOf);
    setNodes(cards.map(({ primary: w }) => ({ id: `s_${w.path}`, type: "structure_card", position: pos.get(w.path)!, ...sizeOf(w), data: { worktreePath: w.path } })));
    // a line per Lead → worker pair in different cards, drawn between the cards; its id names the two agents, as on
    // the Lead's canvas (`orch_<id>`), so the label and relation kept there are still found
    setEdges(orchLines(worktrees).map((l) => ({ id: `${l.parent}>${l.child}`, source: `s_${l.from}`, target: `s_${l.to}`, sourceHandle: "bottom", targetHandle: "top", className: "orch" })));
    // the map remembers where you left it (per project, this window); only a first visit frames every card
    const seen = mapViews.get(root);
    if (seen) setViewport(seen);
    else if (!framed.current) requestAnimationFrame(() => fitView({ padding: 0.2, maxZoom: 1 }));
    framed.current = true;
  }, [shape]);
  useEffect(() => {
    let live = true;
    ipc
      .loadCanvas(root, "overview")
      .then((saved) => {
        if (!live || !saved) return;
        const state = JSON.parse(saved) as Partial<CanvasStateSchema>;
        setNotes(state.lines && typeof state.lines === "object" ? state.lines : {});
      })
      .catch(() => live && setNotes({})); // no Lead canvas yet, or unreadable: every line is plain 지휘
    return () => void (live = false);
  }, [root, shape]);

  // every line wears its relation's look, as on the canvases (Canvas.tsx `shownEdges`)
  const shown = useMemo(
    () =>
      edges.map((e) => {
        const note = notes[`orch_${e.id}`];
        const rel = relationOfLine(rels, { data: { kind: "orchestrates", relation: note?.relation } });
        const color = colorVar(rel.color);
        const head = { ...ARROW, color };
        return {
          ...e,
          type: "maplink",
          className: ["orch", `rel-${rel.pattern}`].join(" "),
          style: { "--rel": color } as CSSProperties,
          markerEnd: rel.head === "none" ? undefined : head,
          markerStart: rel.head === "both" ? head : undefined,
          data: { label: note?.label },
        };
      }),
    [edges, notes, rels],
  );
  return (
    <ReactFlow
      nodes={nodes}
      // the map's lines take the picked shape and their relation's look (MapEdge)
      edges={shown}
      nodeTypes={nodeTypes}
      edgeTypes={edgeTypes}
      // read-only lines: no hover or pointer (styles.css `.map-flow`), heads in the line colour
      className="map-flow"
      defaultMarkerColor={EDGE_COLOR}
      onNodesChange={onNodesChange}
      nodesDraggable={false}
      nodesConnectable={false}
      elementsSelectable={false}
      // a click handler, even an empty one, is what makes React Flow let the pointer reach a card that can't be
      // selected or dragged: without it the double click, the reference chip and the tooltips never fire
      onNodeClick={() => {}}
      onNodeDoubleClick={(_, n) => select(n.data.worktreePath, true)}
      onMoveEnd={(_, vp) => mapViews.set(root, vp)}
      disableKeyboardA11y
      zoomOnDoubleClick={false}
      minZoom={MIN_ZOOM}
      zoomOnScroll={false}
      panOnScroll
      panOnDrag={[0, 1]}
      onMouseDownCapture={(e) => e.button === 1 && e.preventDefault()}
      zoomActivationKeyCode="Control"
      colorMode={light ? "light" : "dark"}
      proOptions={{ hideAttribution: true }}
    >
      <CanvasBackground />
      <CanvasControls />
      <Panel position="top-left" className="canvas-dock">
        {/* the same vertical strip of icons as the canvases: 새 에이전트 · the project folder's agent (open or make) │ ? */}
        <ToolStrip>
          <button className="ct-icon" title="새 에이전트 · 따로 된 작업 폴더와 브랜치에서 일해요" aria-label="새 에이전트" onClick={onNewAgent}>
            <Plus size={16} />
          </button>
          {maestro ? (
            // its own first view (the canvas by default: settings → 일반 → 열 때 화면)
            <button className="ct-icon" title="프로젝트 폴더 에이전트 열기 · 에이전트들이 보이는 캔버스" aria-label="프로젝트 폴더 에이전트 열기" onClick={() => select(maestro.path, true)}>
              <Network size={16} />
            </button>
          ) : (
            <button className="ct-icon" title="프로젝트 폴더 에이전트 만들기 · 프로젝트 폴더에서 일하며 다른 에이전트에게 일을 나눠요" aria-label="프로젝트 폴더 에이전트 만들기" onClick={onNewMaestro}>
              <Network size={16} />
            </button>
          )}
          <span className="canvas-tools-sep" />
          <Guide
            key={root}
            lines={["프로젝트 구조만 보여 주는 지도예요", "카드를 더블클릭하면 그 에이전트로 들어가요", "카드 안의 에이전트 줄을 누르면 그 에이전트가 열려요", "누가 누구를 이끄는지는 프로젝트 폴더 에이전트의 캔버스에서, 참조는 카드의 +로 바꿔요", ...MENU_LINES]}
          />
        </ToolStrip>
      </Panel>
      {!worktrees.length && (
        <div className="canvas-empty-center">
          <div className="map-empty">
            <b>아직 에이전트가 없어요</b>
            <p>에이전트마다 따로 된 작업 폴더(워크트리)와 브랜치에서 일해요</p>
            <div className="map-empty-actions">
              <button className="primary" onClick={onNewAgent}><Plus size={14} />새 에이전트</button>
              <button onClick={onNewMaestro}>프로젝트 폴더 에이전트 만들기</button>
            </div>
          </div>
        </div>
      )}
    </ReactFlow>
  );
}
