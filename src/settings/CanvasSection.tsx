import { BAR_BLUR_MAX, BAR_LAYOUTS, BAR_PARTS, CANVAS_BGS, CANVAS_GAPS, EDGE_SHAPES, GUIDE_MODES, LINE_LABELS, useSettings, type BarPart } from "../settings";
import { useLayoutEffect, useRef, useState } from "react";
import { shapeOf } from "../edgePath";
import { AgentLogo } from "../agents";
import { ArrowUp, ChevronDown, ChevronUp, Maximize2, Plus, X } from "../icons";
import { Group, Row, Seg, Switch } from "./parts";

/** A Seg's options from one of the settings' step tables (id → { label }). */
const opts = <K extends string>(table: Record<K, { label: string }>) => (Object.keys(table) as K[]).map((id) => [id, table[id].label] as const);

/**
 * 캔버스: what only the canvases have. How what an agent puts on its canvas comes in (shown at once or let in by
 * hand, how long its line stays, whether the view follows), the lines, the pattern behind everything, and last the
 * chat box at the bottom (layout, what it shows, background, place), its preview closing the section as 채팅's does (what it shows, width, background, place; width and place are also dragged on the box).
 * (docs/features/ui/settings-dialog.md; the look shared by the whole app is 모양.)
 */
export function CanvasSection() {
  const s = useSettings();
  return (
    <>
      <Group title="에이전트의 시각화">
        <Row label="추천 그림" desc={(GUIDE_MODES[s.guideMode] ?? GUIDE_MODES.auto).hint}>
          <Seg value={s.guideMode ?? "auto"} options={opts(GUIDE_MODES)} onChange={(v) => s.set({ guideMode: v })} />
        </Row>
        <Row label="화면 따라가기">
          <Switch on={s.canvasFollow ?? true} label="화면 따라가기" onChange={(on) => s.set({ canvasFollow: on })} />
        </Row>
      </Group>

      <Group title="선">
        <Row label="연결선">
          <Seg
            value={shapeOf(s.edgeShape)}
            options={Object.entries(EDGE_SHAPES).map(([id, e]) => [id as keyof typeof EDGE_SHAPES, e.label] as const)}
            onChange={(v) => s.set({ edgeShape: v })}
          />
        </Row>
        <Row label="선 라벨">
          <Seg
            value={s.lineLabels ?? "always"}
            options={Object.entries(LINE_LABELS).map(([id, l]) => [id as keyof typeof LINE_LABELS, l.label] as const)}
            onChange={(v) => s.set({ lineLabels: v })}
          />
        </Row>
      </Group>

      <Group title="바탕">
        <Row label="무늬">
          <Seg
            value={s.canvasBg ?? "lines"}
            options={Object.entries(CANVAS_BGS).map(([id, b]) => [id as keyof typeof CANVAS_BGS, b.label] as const)}
            onChange={(v) => s.set({ canvasBg: v })}
          />
        </Row>
        <Row label="간격">
          <div className="seg">
            {CANVAS_GAPS.map((g) => (
              <button key={g.px} disabled={s.canvasBg === "none"} data-on={g.px === (s.canvasGap ?? 24) || undefined} title={`${g.px}px`} onClick={() => s.set({ canvasGap: g.px })}>{g.label}</button>
            ))}
          </div>
        </Row>
        <Row label="진하기">
          <div className="set-range">
            <input
              type="range"
              aria-label="무늬 진하기"
              min={10}
              max={100}
              step={5}
              disabled={s.canvasBg === "none"}
              value={s.canvasAlpha ?? 100}
              onChange={(e) => s.set({ canvasAlpha: Number(e.target.value) })}
            />
            <span className="muted small">{s.canvasAlpha ?? 100}%</span>
          </div>
        </Row>
      </Group>

      <Group title="아래 입력창">
        <Row label="레이아웃">
          <Seg value={s.barLayout ?? "default"} options={opts(BAR_LAYOUTS)} onChange={(v) => s.set({ barLayout: v })} />
        </Row>
        {(s.barLayout ?? "default") !== "simple" && (
        <Row label="표시">
          <div className="seg">
            {(Object.keys(BAR_PARTS) as BarPart[]).map((p) => {
              const shown = !(s.barHide ?? []).includes(p);
              return (
                <button
                  key={p}
                  data-on={shown || undefined}
                  aria-pressed={shown}
                  onClick={() => s.set({ barHide: shown ? [...(s.barHide ?? []), p] : (s.barHide ?? []).filter((x) => x !== p) })}
                >
                  {BAR_PARTS[p]}
                </button>
              );
            })}
          </div>
        </Row>
        )}
        {/* 투명도: how much shows through, the other way round from the stored background strength */}
        <Row label="투명도">
          <div className="set-range">
            <input
              type="range"
              aria-label="입력창 투명도"
              min={0}
              max={100}
              step={5}
              value={100 - (s.barAlpha ?? 100)}
              onChange={(e) => s.set({ barAlpha: 100 - Number(e.target.value) })}
            />
            <span className="muted small">{100 - (s.barAlpha ?? 100)}%</span>
          </div>
        </Row>
        <Row label="블러">
          <div className="set-range">
            <input
              type="range"
              aria-label="입력창 뒤 블러"
              min={0}
              max={100}
              step={5}
              disabled={(s.barAlpha ?? 100) >= 100}
              value={s.barBlur ?? 100}
              onChange={(e) => s.set({ barBlur: Number(e.target.value) })}
            />
            <span className="muted small">{s.barBlur ?? 100}%</span>
          </div>
        </Row>
        <Row label="위치" desc="머리줄을 끌어 옮겨요">
          <button disabled={!s.barAt} onClick={() => s.set({ barAt: null })}>처음 자리로</button>
        </Row>
        <BarPreview />
      </Group>
    </>
  );
}

/** the canvas a dragged place was measured on, roughly: the preview moves the box by its share of that */
const CANVAS_W = 1200;
const FRAME_H = 300;

/**
 * The chat box as these settings draw it, live (the settings window covers the real one): at its real size, so the
 * text reads, in front of blocks (so 투명도 shows) on the canvas pattern. Same classes as the real box
 * (`.agent-bar`, `.composer-box`…), so what hides and how see-through it is come from the same rules. Its width is
 * the preview's own, not the box's; a dragged place is moved by its share of a canvas and kept inside.
 */
function BarPreview() {
  const s = useSettings();
  const frame = useRef<HTMLDivElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 560, h: 180 });
  useLayoutEffect(() => {
    const el = frame.current, b = bar.current;
    if (!el || !b) return;
    const fit = () => setSize({ w: el.clientWidth, h: b.offsetHeight });
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    ro.observe(b);
    return () => ro.disconnect();
  }, []);
  const hide = s.barHide ?? [];
  const alpha = s.barAlpha ?? 100;
  const blur = ((s.barBlur ?? 100) / 100) * BAR_BLUR_MAX;
  const layout = s.barLayout ?? "default";
  const width = Math.min(560, size.w - 48);
  const at = s.barAt;
  const r = size.w / CANVAS_W;
  // the box sits 16px over the foot, above its 36px button and a 10px gap
  const x = at ? Math.max(-(size.w - width) / 2 + 8, Math.min((size.w - width) / 2 - 8, at.x * r)) : 0;
  const y = at ? Math.max(-(FRAME_H - 16 - 46 - size.h - 8), Math.min(0, at.y * r)) : 0;
  return (
    <div className="bar-preview" ref={frame} aria-label="입력창 미리보기" style={{ height: FRAME_H }}>
      <div className="bar-preview-block" style={{ left: "8%", top: 8, width: "38%" }}>
        <b>로그인 흐름</b>
        <span /><span /><span /><span /><span /><span /><span /><span />
      </div>
      <div className="bar-preview-block" style={{ right: "8%", top: 8, width: "24%" }}>
        <b>API</b>
        <span /><span />
      </div>
      <div className="bar-preview-block" style={{ right: "8%", top: 104, width: "24%" }}>
        <b>테스트</b>
        <span /><span /><span /><span /><span />
      </div>
      <div className="bar-preview-panel" style={{ width }}>
        <div
          ref={bar}
          className="agent-bar"
          data-layout={layout}
          data-hide={hide.join(" ") || undefined}
          data-glass={alpha < 100 || undefined}
          style={{ translate: at ? `${x}px ${y}px` : undefined, "--bar-bg": `${alpha}%`, "--bar-blur": `${blur}px` } as React.CSSProperties}
        >
          {/* the grip as the box has it (AgentBar): 기본 at the card's top, 아일랜드 with no ^ in a thin shut piece, else none */}
          {layout === "default" && <div className="agent-bar-grip" />}
          {layout === "island" && hide.includes("buttons") && (
            <div className="agent-bar-peek" data-shut="" style={{ height: 16 }}>
              <div className="agent-bar-grip" />
            </div>
          )}
          <div className="agent-bar-head">
            <span className="agent-bar-who">
              <span className="bar-preview-dot" />
              <b>Lead</b>
              <span className="agent-tag muted small"><AgentLogo id="claude-code" size={14} />Claude Code</span>
            </span>
            <span className="spacer" />
            <span className="agent-bar-tools">
              <span className="icon agent-bar-x"><ChevronUp size={14} /></span>
              <span className="icon agent-bar-x"><Maximize2 size={14} /></span>
              <span className="icon agent-bar-x"><X size={14} /></span>
            </span>
          </div>
          <div className="composer">
            <div className="composer-box">
              <div className="bar-preview-ph muted">메시지 입력 · /로 명령어</div>
              <div className="composer-row">
                <span className="composer-btn plain" data-kind="plus"><Plus size={18} /></span>
                <span className="spacer" />
                <span className="composer-chips">
                  <span className="composer-chip" data-kind="model"><span className="composer-chip-label">Opus 5.5</span><span className="composer-chip-sub">중간</span><ChevronDown size={12} /></span>
                  <span className="composer-chip" data-kind="perm"><span className="composer-chip-label">자동 판단</span><span className="composer-chip-sub">시각</span><ChevronDown size={12} /></span>
                </span>
                <span className="composer-btn plain" data-kind="usage"><svg className="usage-ring" width="18" height="18" viewBox="0 0 18 18" aria-hidden><circle cx="9" cy="9" r="6.5" /></svg></span>
                <span className="composer-btn send"><ArrowUp size={16} /></span>
              </div>
            </div>
          </div>
        </div>
        <span className="bar-button" data-on><AgentLogo id="claude-code" size={20} bare /></span>
      </div>
    </div>
  );
}
