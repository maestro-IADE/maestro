import { BAR_PARTS, BAR_WIDTH, BAR_WIDTHS, CANVAS_BGS, CANVAS_GAPS, EDGE_SHAPES, GUIDE_MODES, LINE_LABELS, useSettings, type BarPart } from "../settings";
import { shapeOf } from "../edgePath";
import { Group, Row, Seg, Switch } from "./parts";

/** A Seg's options from one of the settings' step tables (id → { label }). */
const opts = <K extends string>(table: Record<K, { label: string }>) => (Object.keys(table) as K[]).map((id) => [id, table[id].label] as const);

/**
 * 캔버스: what only the canvases have. How what an agent puts on its canvas comes in (shown at once or let in by
 * hand, how long its line stays, whether the view follows), the lines, the pattern behind everything, and the chat
 * box at the bottom (what it shows, width, background, place; width and place are also dragged on the box).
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

      <Group title="아래 입력창">
        <Row label="보이는 것">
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
        <Row label="폭" desc="양옆 가장자리를 끌어도 돼요">
          <div className="seg">
            {BAR_WIDTHS.map((w) => (
              <button key={w.px} data-on={w.px === (s.barWidth ?? BAR_WIDTH) || undefined} title={w.px ? `${w.px}px` : undefined} onClick={() => s.set({ barWidth: w.px })}>{w.label}</button>
            ))}
          </div>
        </Row>
        <Row label="배경 진하기">
          <div className="set-range">
            <input
              type="range"
              aria-label="입력창 배경 진하기"
              min={40}
              max={100}
              step={5}
              value={s.barAlpha ?? 100}
              onChange={(e) => s.set({ barAlpha: Number(e.target.value) })}
            />
            <span className="muted small">{s.barAlpha ?? 100}%</span>
          </div>
        </Row>
        <Row label="위치" desc="머리줄을 끌어 옮겨요">
          <button disabled={!s.barAt} onClick={() => s.set({ barAt: null })}>처음 자리로</button>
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
    </>
  );
}
