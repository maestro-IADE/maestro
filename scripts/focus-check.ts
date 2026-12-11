// Where the canvas looks after its agent changed it (src/canvasFocus.ts; docs/features/canvas/canvas-controls.md
// "화면이 따라가기"). Run: `npm test`.
import { deepStrictEqual, equal, ok } from "node:assert/strict";
import { boundsOf, changed, focusPlan, inView, planFor, shows, structure, toward, viewFor, worthMoving, type FEdge, type Sheet } from "../src/canvasFocus.ts";
import { holdMs, stepsOf } from "../src/canvasGuide.ts";
import { fitText, miniOf } from "../src/canvasMini.ts";
import { arrowOrder, autoTitled, boundarySenders, closeOpen, closesPlay, dedupeNear, FLOW_GAP, FLOWS_MAX, flowsFrom, hasPlayItem, isBoundaryItem, isNearDuplicate, normBy, normTitle, phaseStep, playPlan, playSteps, record, retitle, revealedBy, sameSender, syncFlows, untitled, without, withoutTitle } from "../src/canvasFlows.ts";
import { applyNote, edits, revertEdits, snapshot, targetsOf } from "../src/playEdits.ts";
import { brings, chatView, namesOf, visualOf, type Gate, type Queued } from "../src/visualSteps.ts";
import type { ZNode } from "../src/zones.ts";

const zone = (id: string, x: number, y: number, width: number, height: number, parentId?: string): ZNode => ({ id, type: "zone", parentId, position: { x, y }, width, height, data: { title: id } });
const block = (id: string, parentId: string | undefined, x: number, y: number): ZNode => ({ id, type: "struct_block", parentId, position: { x, y }, width: 240, height: 72, data: { title: id } });
const line = (id: string, source: string, target: string, kind = "arrow"): FEdge => ({ id, source, target, data: { kind } });
const size = (n: ZNode) => ({ w: n.width ?? 240, h: n.height ?? 72 });

// two areas joined by an arrow between their blocks, an area on its own, and a document with a reference line
const base: Sheet = {
  nodes: [zone("A", 0, 0, 600, 300), block("a1", "A", 24, 48), zone("B", 700, 0, 600, 300), block("b1", "B", 24, 48), zone("C", 0, 1000, 400, 300), block("c1", "C", 24, 48), block("doc", undefined, 2000, 0)],
  edges: [line("e1", "a1", "b1"), line("r1", "doc", "a1", "reference")],
};
const withNodes = (...more: ZNode[]): Sheet => ({ nodes: [...base.nodes, ...more], edges: base.edges });

// ---- what a change brought
deepStrictEqual(changed(base, base), { fresh: [], touched: [] });
deepStrictEqual(changed(base, withNodes(block("a2", "A", 288, 48))), { fresh: ["a2"], touched: [] });
// a block whose notes changed (its data is another object), a new line between things that were there
const edited: Sheet = { nodes: base.nodes.map((n) => (n.id === "a1" ? { ...n, data: { ...n.data, body: "새 메모" } } : n)), edges: base.edges };
deepStrictEqual(changed(base, edited), { fresh: [], touched: ["a1"] });
const joined: Sheet = { nodes: base.nodes, edges: [...base.edges, line("e2", "c1", "doc")] };
deepStrictEqual(changed(base, joined), { fresh: [], touched: ["c1", "doc"] });
// something erased: nothing to look at
const erased: Sheet = { nodes: base.nodes.filter((n) => n.id !== "c1"), edges: base.edges };
deepStrictEqual(changed(base, erased), { fresh: [], touched: [] });
equal(focusPlan(base, erased, size), null);
equal(focusPlan(base, base, size), null);

// ---- the structure things belong to: the outermost areas they are in, and what arrows join to those
deepStrictEqual([...structure(base, ["a1"])].sort(), ["A", "B"]);
deepStrictEqual([...structure(base, ["c1"])], ["C"]);
// a line that isn't an arrow (a document an agent refers to) joins nothing
deepStrictEqual([...structure(base, ["doc"])], ["doc"]);
// arrows are followed however far
const chain: Sheet = { nodes: base.nodes, edges: [...base.edges, line("e3", "b1", "c1")] };
deepStrictEqual([...structure(chain, ["a1"])].sort(), ["A", "B", "C"]);
deepStrictEqual([...structure(base, ["nope"])], []);

// ---- boxes on the canvas: places summed up through the areas
deepStrictEqual(boundsOf(base.nodes, ["a1"], size), { x: 24, y: 48, w: 240, h: 72 });
deepStrictEqual(boundsOf(base.nodes, ["A", "B"], size), { x: 0, y: 0, w: 1300, h: 300 });
equal(boundsOf(base.nodes, [], size), null);

// ---- what to look at
// a block drawn into an area that is part of a structure: the block first, then the whole structure
deepStrictEqual(focusPlan(base, withNodes(block("a2", "A", 288, 48)), size), { first: { x: 288, y: 48, w: 240, h: 72 }, then: { x: 0, y: 0, w: 1300, h: 300 }, marks: ["a2"], fresh: true });
// into an area on its own: the block, then that area
deepStrictEqual(focusPlan(base, withNodes(block("c2", "C", 24, 144)), size), { first: { x: 24, y: 1144, w: 240, h: 72 }, then: { x: 0, y: 1000, w: 400, h: 300 }, marks: ["c2"], fresh: true });
// a new drawing of its own (an area with its blocks): the drawing, and nothing after it: not the whole canvas
const fresh: Sheet = { nodes: [...base.nodes, zone("N", 3000, 0, 600, 300), block("n1", "N", 24, 48), block("n2", "N", 336, 48)], edges: [...base.edges, line("e9", "n1", "n2")] };
// (what is pointed out is the new area, not each block in it)
deepStrictEqual(focusPlan(base, fresh, size), { first: { x: 3000, y: 0, w: 600, h: 300 }, then: null, marks: ["N"], fresh: true });
// a question (or a view block) alone at the top level: just that
deepStrictEqual(focusPlan(base, withNodes({ ...block("q", undefined, 1500, 600), type: "question_block" }), size), { first: { x: 1500, y: 600, w: 240, h: 72 }, then: null, marks: ["q"], fresh: true });
// nothing new, but something changed: that, then its structure
deepStrictEqual(focusPlan(base, edited, size), { first: { x: 24, y: 48, w: 240, h: 72 }, then: { x: 0, y: 0, w: 1300, h: 300 }, marks: ["a1"], fresh: false });
// new things win over changed ones
const both: Sheet = { nodes: [...edited.nodes, block("c2", "C", 24, 144)], edges: edited.edges };
deepStrictEqual(focusPlan(base, both, size)?.first, { x: 24, y: 1144, w: 240, h: 72 });
// what doesn't show (drawn into a folded area) is looked at through what stands for it
const folded = withNodes(block("c2", "C", 24, 144));
deepStrictEqual(focusPlan(base, folded, size, new Set(["c1", "c2"])), { first: { x: 0, y: 1000, w: 400, h: 300 }, then: null, marks: ["C"], fresh: true });

// ---- the view for a box
const pane = { w: 1000, h: 800 }, opts = { padding: 0.15, minZoom: 0.15, maxZoom: 1 };
// a small block isn't blown up: 100%, in the middle
deepStrictEqual(viewFor({ x: 0, y: 0, w: 240, h: 72 }, pane, opts), { x: 380, y: 364, zoom: 1 });
// something that fits at 50%: as large as fits with the padding kept free
deepStrictEqual(viewFor({ x: 0, y: 0, w: 1400, h: 400 }, pane, opts), { x: 150, y: 300, zoom: 0.5 });
// something huge: no further out than the canvas goes
deepStrictEqual(viewFor({ x: 0, y: 0, w: 7000, h: 2800 }, pane, opts), { x: -25, y: 190, zoom: 0.15 });

// ---- whether it is in view, and whether moving is worth it
const at = { x: 0, y: 0, zoom: 1 };
ok(shows(at, pane, { x: 100, y: 100, w: 200, h: 100 }));
ok(!shows(at, pane, { x: 900, y: 100, w: 200, h: 100 }));
ok(shows({ x: 0, y: 0, zoom: 0.5 }, pane, { x: 900, y: 100, w: 200, h: 100 }));
const small = { x: 100, y: 100, w: 240, h: 72 };
// in view at a size like the one the move would give: nothing moves
ok(!worthMoving(at, viewFor(small, pane, opts), pane, small));
ok(!worthMoving({ x: 0, y: 0, zoom: 0.8 }, viewFor(small, pane, opts), pane, small));
// in view but far out: it comes in; out of view: it goes there
ok(worthMoving({ x: 0, y: 0, zoom: 0.3 }, viewFor(small, pane, opts), pane, small));
ok(worthMoving({ x: -5000, y: 0, zoom: 1 }, viewFor(small, pane, opts), pane, small));

// ---- how much of a box is in view (for telling what the user hasn't seen yet), and which way it lies
equal(inView(at, pane, { x: 100, y: 100, w: 200, h: 100 }), 1);
equal(inView(at, pane, { x: 2000, y: 100, w: 200, h: 100 }), 0);
equal(inView(at, pane, { x: 900, y: 100, w: 200, h: 100 }), 0.5);
// something bigger than the view that fills it counts as seen
equal(inView(at, pane, { x: -1000, y: -1000, w: 5000, h: 5000 }), 1);
equal(toward(at, pane, { x: 3000, y: 350, w: 100, h: 100 }), 0);
equal(toward(at, pane, { x: 450, y: 3000, w: 100, h: 100 }), 90);
equal(toward(at, pane, { x: -3000, y: 350, w: 100, h: 100 }), 180);
equal(toward(at, pane, { x: 450, y: -3000, w: 100, h: 100 }), 270);

// ---- nodes that are named (a step's, or `maestro focus`), and what leads among them
deepStrictEqual(planFor(base, ["c1"], size), { first: { x: 24, y: 1048, w: 240, h: 72 }, then: { x: 0, y: 1000, w: 400, h: 300 }, marks: ["c1"] });
equal(planFor(base, ["nope"], size), null);
equal(planFor(base, [], size), null);
// a question among what came is looked at first; the rest of it comes with the wider look
const asked = withNodes(block("c2", "C", 24, 144), { ...block("q", undefined, 1500, 1000), type: "question_block" });
deepStrictEqual(planFor(asked, ["c2", "q"], size, new Set(), (n) => n.type === "question_block"), { first: { x: 1500, y: 1000, w: 240, h: 72 }, then: { x: 0, y: 1000, w: 1740, h: 300 }, marks: ["c2", "q"] });
// only questions: nothing to put them before
deepStrictEqual(planFor(asked, ["q"], size, new Set(), (n) => n.type === "question_block")?.first, { x: 1500, y: 1000, w: 240, h: 72 });

// ---- the queue cut into steps: a thing with a line starts one, what follows without a line belongs to it
deepStrictEqual(stepsOf([]), []);
deepStrictEqual(stepsOf([{ a: 1 }, { a: 2 }]), [{ say: undefined, items: [{ a: 1 }, { a: 2 }] }]);
deepStrictEqual(
  stepsOf([{ a: 1 }, { a: 2, say: " 첫 화면 " }, { a: 3 }, { a: 4, say: "둘째" }, { a: 5, say: "  " }]),
  [{ say: undefined, items: [{ a: 1 }] }, { say: "첫 화면", items: [{ a: 2, say: " 첫 화면 " }, { a: 3 }] }, { say: "둘째", items: [{ a: 4, say: "둘째" }, { a: 5, say: "  " }] }],
);
// a step keeps the canvas for its line's time; things nothing was said about don't hold anything up
equal(holdMs({ say: "설명" }, 4), 4000);
equal(holdMs({}, 4), 0);

// ---- a small picture of a piece of the canvas (for the chat): boxes where they are, lines between their edges
{
  const pic = miniOf(base.nodes.filter((n) => ["A", "a1", "B", "b1"].includes(n.id)), base.edges, size);
  // moved so the whole starts 12 from the corner, areas first
  deepStrictEqual(pic.boxes.map((b) => [b.id, b.kind, b.x, b.y, b.depth]), [["A", "area", 12, 12, 0], ["B", "area", 712, 12, 0], ["a1", "block", 36, 60, 1], ["b1", "block", 736, 60, 1]]);
  deepStrictEqual([pic.w, pic.h], [1324, 324]);
  // the arrow a1 → b1 runs between the facing edges of the two blocks; the line to a document that isn't in the picture is left out
  deepStrictEqual(pic.lines, [{ x1: 276, y1: 96, x2: 736, y2: 96 }]);
  // what doesn't show isn't drawn, and nothing at all gives an empty picture
  deepStrictEqual(miniOf(base.nodes.filter((n) => n.id === "A" || n.id === "a1"), [], size, new Set(["a1"])).boxes.map((b) => b.id), ["A"]);
  deepStrictEqual(miniOf([], [], size), { w: 0, h: 0, boxes: [], lines: [] });
  // a picture of some of them only: still placed by the area they sit in (b1 is right of a1 by the gap between A and B)
  deepStrictEqual(miniOf(base.nodes, base.edges, size, new Set(), 12, new Set(["a1", "b1"])).boxes.map((b) => [b.id, b.x, b.y]), [["a1", 12, 12], ["b1", 712, 12]]);
  // a view block carries its file and what it is (said by the block, else by the file's name), so the picture can show it
  const views = miniOf(
    [
      { id: "v1", type: "view_block", position: { x: 0, y: 0 }, data: { path: "C:/w/out/chart.png", kind: "image", title: "응답 시간" } },
      { id: "v2", type: "view_block", position: { x: 400, y: 0 }, data: { path: "C:/w/out/page.HTML" } },
      { id: "v3", type: "view_block", position: { x: 800, y: 0 }, data: { path: "C:/w/out/notes.md" } },
      { id: "b", type: "struct_block", position: { x: 0, y: 400 }, data: { title: "블록", path: "x.png" } },
    ],
    [],
    size,
  ).boxes;
  deepStrictEqual(views.map((b) => b.view), [{ path: "C:/w/out/chart.png", kind: "image" }, { path: "C:/w/out/page.HTML", kind: "html" }, undefined, undefined]);
  ok(!("view" in views[3]));
  // a view block is named by its file
  equal(miniOf([{ id: "v", type: "view_block", position: { x: 0, y: 0 }, data: { path: "C:/w/out/chart.png" } }], [], size).boxes[0].title, "chart.png");
  // names cut to the width: Latin letters narrow, Korean ones wide
  equal(fitText("API", 100, 12), "API");
  equal(fitText("a long block name", 60, 12), "a long …");
  equal(fitText("배포 전에 확인할 점검표", 60, 12), "배포 전…");
  equal(fitText("x", 2, 12), "");
}

// ---- what the chat shows of what an agent puts up for its canvas (chat-visuals.md)
{
  const draw = (seq: number, title: string, say?: string): Queued => ({ seq, say, areas: [{ title }], blocks: [{ title: `${title} 블록`, area: title }] });
  // a step as the chat shows it: its number, whether it brings something, what it points at, what it is in a few words
  const v1 = visualOf("q4", { say: "설계 흐름이에요", items: [draw(4, "설계", "설계 흐름이에요"), { seq: 5, focus: { title: " 설계 " } }] });
  deepStrictEqual([v1.id, v1.brings, v1.points, v1.seqs, v1.what], ["q4", true, ["설계"], [4, 5], "설계 흐름이에요"]);
  // without a line it is named by what it brings (three names, then how many more)
  equal(visualOf("q1", { items: [draw(1, "설계")] }).what, "'설계', '설계 블록'");
  equal(namesOf([draw(1, "가"), draw(2, "나")]), "'가', '가 블록', '나' 외 1개");
  equal(namesOf([{ ask: { id: "q", title: "어느 DB?", choices: [], multi: false, other: false } }, { show: { id: "v", path: "C:/w/out/chart.png", kind: "image" } }, { ask_set: { id: "s", questions: [] } }]), "'어느 DB?', 'chart.png', '질문 0개'");
  // a line on its own, a tidy, a pointer, an erase bring nothing
  deepStrictEqual([{ say: "말" }, { tidy: {} }, { focus: { title: "x" } }, { erase: { all: true } }, { phase: { area: "a", to: 2 } }].map((d) => brings(d as Queued)), [false, false, false, false, false]);
  ok(brings({ arrows: [] }) && brings({ show: { id: "v", path: "a.png", kind: "image" } }));

  const A = "C:\\w\\api";
  const none: Gate = { open: {}, waiting: {}, queued: {}, passes: {}, closed: {}, loose: {} };
  const k = "c:/w/api";
  const s1 = visualOf("s1", { say: "하나", items: [draw(1, "가", "하나")] }), s2 = visualOf("s2", { say: "둘", items: [draw(2, "나", "둘")] });
  const q1 = visualOf("q1", { say: "하나", items: [draw(1, "가", "하나")] }), q2 = visualOf("q2", { say: "말만", items: [{ seq: 2, say: "말만" }] }), q3 = visualOf("q3", { say: "셋", items: [draw(3, "다", "셋")] });
  // nothing waits: nothing shown, whatever the mode
  deepStrictEqual(chatView(none, A, true), { v: null, mode: "ask", more: 0, posted: 0, open: false });
  deepStrictEqual(chatView(none, A, false), { v: null, mode: "record", more: 0, posted: 0, open: false });
  // the canvas open, by hand: the next step it holds back, and how many wait behind it
  const open: Gate = { ...none, open: { [k]: true }, waiting: { [k]: [s1, s2] } };
  deepStrictEqual(chatView(open, A, true), { v: s1, mode: "ask", more: 1, posted: 0, open: true });
  // on its own with the canvas open: the canvas shows it, the chat nothing
  equal(chatView(open, A, false).v, null);
  // the canvas closed, by hand: the first step not let in yet; those let in are counted as put up
  const closed: Gate = { ...none, queued: { [k]: [q1, q2, q3] } };
  deepStrictEqual(chatView(closed, A, true), { v: q1, mode: "ask", more: 2, posted: 0, open: false });
  deepStrictEqual(chatView({ ...closed, passes: { [k]: 2 } }, A, true), { v: q3, mode: "ask", more: 0, posted: 2, open: false });
  deepStrictEqual(chatView({ ...closed, passes: { [k]: 9 } }, A, true), { v: null, mode: "ask", more: 0, posted: 3, open: false });
  // the canvas closed, on its own: the newest thing with a picture (a line on its own has none), as what goes up
  deepStrictEqual(chatView(closed, A, false), { v: q3, mode: "record", more: 1, posted: 0, open: false });
  // closed in the chat without a decision: not shown again, but a thing that comes later is
  equal(chatView({ ...closed, closed: { [k]: 3 } }, A, false).v, null);
  deepStrictEqual(chatView({ ...closed, closed: { [k]: 1 } }, A, false), { v: q3, mode: "record", more: 0, posted: 0, open: false });
  // a playbook the user named: nothing waits for a yes (as on its own), by hand or not
  equal(chatView({ ...open, loose: { [k]: true } }, A, true).v, null);
  equal(chatView({ ...closed, loose: { [k]: true } }, A, true).mode, "record");
  // another agent's chat shows none of it
  equal(chatView(closed, "C:/w/web", true).v, null);
}

// ---- 흐름: playlist criteria (`--play` opts in, plain `--say` is shown once), boundaries, dedupe, stale cleanup
{
  const st = (say: string, ...ids: string[]) => ({ say, ids: ids.length ? ids : [say], names: (ids.length ? ids : [say]).map((x) => x.toUpperCase()) });
  // Plain `--say` with no open play is shown once, never saved to the playlist
  deepStrictEqual(record([], st("일회성 설명"), 1000, "x"), []);
  // `--play "<title>"` opens a play; subsequent `--say` steps within FLOW_GAP join it
  let fl = record([], st("하나"), 1000, "f1", "첫 플레이");
  fl = record(fl, st("둘"), 1000 + FLOW_GAP - 1, "f2");
  deepStrictEqual(fl.map((f) => [f.id, f.title, f.open, f.steps.map((s) => s.say)]), [["f1", "첫 플레이", true, ["하나", "둘"]]]);
  // A new `--play` closes the previous open play and starts a new one
  const both = record(fl, st("첫 화면"), 1001, "p", "로그인 흐름");
  deepStrictEqual(both.map((f) => [f.id, f.title, f.open]), [["f1", "첫 플레이", undefined], ["p", "로그인 흐름", true]]);
  // Once closed (via `--play-end` or `closeOpen`), a later plain `--say` is shown once and does NOT join it
  const ended = record(fl, st("셋"), 1000 + FLOW_GAP - 1, "f3", undefined, [], { end: true });
  equal(ended[0].open, undefined);
  equal(record(ended, st("따로 말"), 1000 + FLOW_GAP, "x"), ended);
  // After FLOW_GAP quiet, an open play closes and the stray `--say` is not added
  const timedOut = record(fl, st("뒤늦은 말"), fl[0].end + FLOW_GAP, "x");
  deepStrictEqual(timedOut.map((f) => [f.id, f.open, f.steps.length]), [["f1", undefined, 2]]);
  // Normalized title matching (whitespace / case): same title replaces the older play
  const rep = record(record([], st("옛"), 0, "p1", "Auth  Flow"), st("새"), 9e9, "p2", "auth flow");
  deepStrictEqual(rep.map((f) => [f.id, f.steps[0].say]), [["p2", "새"]]);
  equal(normTitle("  로그인   흐름 "), "로그인 흐름");
  // Numbering stripped if present; `--play` titles are named; legacy untitled plays still work with autoTitled
  equal(record([], st("첫 화면"), 0, "n", "1. 내비: 흰색 로고")[0].title, "내비: 흰색 로고");
  equal(untitled(record([], st("첫 화면"), 0, "p", "로그인 흐름")).length, 0);
  let legacy = [{ id: "a", title: "내비", at: 0, end: 0, steps: [st("1. 내비")] }];
  equal(untitled(legacy).length, 1);
  legacy = autoTitled(legacy, "a", "랜딩 페이지 구성", 1);
  deepStrictEqual([legacy[0].title, untitled(legacy).length], ["랜딩 페이지 구성", 0]);
  equal(untitled(retitle(legacy, "a", "내 이름")).length, 0);
  equal(untitled(retitle(retitle(legacy, "a", "내 이름"), "a", "")).length, 1);
  // `open` persists in saved JSON and survives reload/split sync while within FLOW_GAP of `end`, so follow-up `--say`
  // steps still join the open play across tab switches or split edits; past FLOW_GAP (or closed plays) load closed
  const rawOpen = JSON.parse(JSON.stringify(fl));
  const reloadedLive = flowsFrom(rawOpen, fl[0].end + FLOW_GAP - 1);
  equal(reloadedLive[0].open, true);
  deepStrictEqual(record(reloadedLive, st("이어서"), fl[0].end + FLOW_GAP - 1, "x")[0].steps.map((s) => s.say), ["하나", "둘", "이어서"]);
  const reloadedStale = flowsFrom(rawOpen, fl[0].end + FLOW_GAP);
  equal(reloadedStale[0].open, undefined);
  equal(record(reloadedStale, st("안 붙음"), fl[0].end + FLOW_GAP, "x"), reloadedStale);
  equal(flowsFrom(JSON.parse(JSON.stringify(ended)), ended[0].end + 1)[0].open, undefined);
  // what a play explains (`--source`) is kept with it, and read back from the file
  const src = record([], st("첫 화면"), 0, "s", "로그인 흐름", ["src/auth.ts"]);
  deepStrictEqual(record(src, st("다음"), 1, "t", undefined, ["docs/login.md", "src/auth.ts"])[0].source, ["src/auth.ts", "docs/login.md"]);
  deepStrictEqual(flowsFrom(JSON.parse(JSON.stringify(src)))[0].source, ["src/auth.ts"]);
  // empty say is ignored; long title cut; rename, empty-rename, without, withoutTitle
  equal(record(fl, st("  "), 9e9, "x"), fl);
  equal(record([], st("가"), 0, "l", "가".repeat(60))[0].title.length, 40);
  const two = closeOpen(record(both, st("다음 화면"), 1002, "x"));
  // a play needs steps (criterion ②): one that closes with a single step is dropped, by any close
  equal(closeOpen(record([], st("하나뿐"), 0, "one", "한 걸음")).length, 0);
  deepStrictEqual(record([], st("하나뿐"), 0, "one", "한 걸음", [], { end: true }), []);
  deepStrictEqual(record(record([], st("하나뿐"), 0, "one", "한 걸음"), st("늦음"), FLOW_GAP, "x"), []);
  deepStrictEqual(record(record([], st("하나뿐"), 0, "one", "한 걸음"), st("새"), 1, "n", "다른 플레이").map((f) => f.id), ["n"]);
  equal(retitle(two, "p", " 배포 흐름 ")[1].title, "배포 흐름");
  equal(retitle(retitle(two, "p", "x"), "p", "")[1].title, "첫 화면");
  deepStrictEqual(without(two, "f1").map((f) => f.id), ["p"]);
  deepStrictEqual(withoutTitle(two, " 로그인  흐름 ").map((f) => f.id), ["f1"]);
  // boundary item helpers: ask/tidy/erase close a play and are not play steps; trailing tidy in a draw scene keeps the draw and closes
  ok(isBoundaryItem({ tidy: {} }) && isBoundaryItem({ ask: {} }) && isBoundaryItem({ erase: {} }) && !isBoundaryItem({ focus: { title: "A" } }));
  ok(!hasPlayItem([{ ask: {} }]) && !hasPlayItem([{ tidy: {} }]) && hasPlayItem([{ focus: { title: "A" } }, { tidy: {} }]));
  ok(closesPlay([{ focus: { title: "A" } }, { tidy: {} }]) && closesPlay([{ focus: { title: "A" }, playEnd: true }]) && !closesPlay([{ focus: { title: "A" } }]));
  // sender isolation (`by`): a drawing helper or same-folder peer cannot append to or close another agent's open play
  const A = "C:\\w\\wt\\", B = "C:/w/wt|리뷰", H = "helper:c:/w/wt";
  equal(normBy(A), "c:/w/wt");
  ok(sameSender(A, "c:/w/wt") && !sameSender(A, H) && !sameSender(A, B) && !sameSender(A, undefined));
  let owned = record([], st("1단계", "a"), 1000, "pA", "로그인 흐름", [], { by: A });
  // helper's plain `--say` and peer's plain `--say` do NOT join A's open play
  equal(record(owned, st("도우미 그림", "h"), 1010, "x", undefined, [], { by: H }), owned);
  equal(record(owned, st("리뷰어 말", "r"), 1020, "x", undefined, [], { by: B }), owned);
  // helper's trailing `tidy` in a scene does NOT close A's open play, nor does peer's `closeOpen`
  ok(!closesPlay([{ focus: { title: "a" }, by: A }, { tidy: {}, by: H }], A));
  deepStrictEqual(boundarySenders([{ focus: { title: "a" }, by: A }, { tidy: {}, by: H }]), [H]);
  equal(closeOpen(owned, H), owned);
  equal(closeOpen(owned, B), owned);
  equal(closeOpen(owned, null), owned);
  // A's own follow-up `--say` still attaches cleanly; peer B can open and close its own play independently
  owned = record(owned, st("2단계", "b"), 1030, "x", undefined, [], { by: "c:/w/wt" });
  owned = record(owned, st("리뷰1", "r1"), 1040, "pB", "리뷰 요약", [], { by: B });
  owned = record(owned, st("리뷰2", "r2"), 1045, "x", undefined, [], { by: B });
  deepStrictEqual(owned.map((f) => [f.id, f.open, f.by, f.steps.length]), [["pA", true, "c:/w/wt", 2], ["pB", true, "c:/w/wt|리뷰", 2]]);
  // closing B's play (e.g. B's turn ends) closes ONLY B, leaving A open; `by` survives reload while open
  const afterB = closeOpen(owned, B);
  deepStrictEqual(afterB.map((f) => [f.id, f.open, f.by]), [["pA", true, "c:/w/wt"], ["pB", undefined, undefined]]);
  const reloadedOwned = flowsFrom(JSON.parse(JSON.stringify(afterB)), 1030 + FLOW_GAP - 1);
  deepStrictEqual(reloadedOwned.map((f) => [f.id, f.open, f.by]), [["pA", true, "c:/w/wt"], ["pB", undefined, undefined]]);
  equal(record(reloadedOwned, st("도우미 끼어들기", "h"), 1050, "x", undefined, [], { by: H }), reloadedOwned);
  equal(record(reloadedOwned, st("3단계", "c"), 1060, "x", undefined, [], { by: A })[0].steps.length, 3);
  // near-duplicate detection on close: same targets in same order under a slightly different title replaces the old play
  let dup = record([], st("화면", "a"), 1, "old", "로그인 흐름");
  dup = record(dup, st("API", "b"), 2, "x");
  dup = record(dup, st("토큰", "c"), 3, "x");
  dup = record(dup, st("DB", "d"), 4, "x", undefined, [], { end: true });
  // re-explained under a slightly different title with the same targets and order: replaces old on close
  let dup2 = record(dup, st("로그인 UI", "a"), 10, "new", "로그인 처리 흐름");
  dup2 = record(dup2, st("인증 API", "b"), 11, "x");
  dup2 = record(dup2, st("JWT", "c"), 12, "x");
  dup2 = record(dup2, st("사용자 DB", "d"), 13, "x", undefined, [], { end: true });
  deepStrictEqual(dup2.map((f) => f.id), ["new"]);
  // reverse order or divergent branch or different states are NOT near-duplicates (both kept)
  let rev = record(dup, st("DB부터", "d"), 20, "rev", "역순 흐름");
  rev = record(rev, st("토큰", "c"), 21, "x");
  rev = record(rev, st("API", "b"), 22, "x");
  rev = record(rev, st("화면", "a"), 23, "x", undefined, [], { end: true });
  deepStrictEqual(rev.map((f) => f.id), ["old", "rev"]);
  let branch = record(dup, st("화면", "a"), 30, "br", "로그인 실패 흐름");
  branch = record(branch, st("API", "b"), 31, "x");
  branch = record(branch, st("실패", "e"), 32, "x");
  branch = record(branch, st("알림", "f"), 33, "x", undefined, [], { end: true });
  deepStrictEqual(branch.map((f) => f.id), ["old", "br"]);
  // different area states on the same blocks stay distinct
  const stPhase = (say: string, id: string, phase: string) => ({ say, ids: [id], names: [id], at: { z: phase } });
  let sOk = record([], stPhase("1", "a", "ok"), 1, "s1", "정상 상태");
  sOk = record(sOk, stPhase("2", "b", "ok"), 2, "x", undefined, [], { end: true });
  let sErr = record(sOk, stPhase("1", "a", "err"), 10, "s2", "장애 상태");
  sErr = record(sErr, stPhase("2", "b", "err"), 11, "x", undefined, [], { end: true });
  deepStrictEqual(sErr.map((f) => f.id), ["s1", "s2"]);
  ok(!isNearDuplicate(sOk[0], sErr[1]));
  equal(dedupeNear(sErr, "s2"), sErr);
  // the oldest go past the most kept
  let many: ReturnType<typeof record> = [];
  for (let i = 0; i < FLOWS_MAX + 3; i++) {
    many = record(many, st(`s${i}`), i * FLOW_GAP * 2, `f${i}`, `플레이 ${i}`);
    many = record(many, st(`t${i}`), i * FLOW_GAP * 2 + 1, "x", undefined, [], { end: true });
  }
  deepStrictEqual([many.length, many[0].id], [FLOWS_MAX, "f3"]);
  // read back from a file: what isn't a flow is left out
  deepStrictEqual(flowsFrom(JSON.parse(JSON.stringify(two))), two);
  deepStrictEqual(flowsFrom([{ id: "a" }, { id: "b", steps: [{ say: " " }] }, null, 3]), []);
  deepStrictEqual(flowsFrom(undefined), []);
}

console.log("ok focus");

// ---- 플레이 중 수정: what the user changed while a play went, by content (not where things sit)
{
  const b = (id: string, title: string, extra: Record<string, unknown> = {}) => ({ id, type: "struct_block", data: { title, ...extra } });
  const md = { id: "m", type: "markdown_block", data: { title: "login.md", path: "docs/login.md" } };
  const line = (id: string, source: string, target: string, label = "") => ({ id, source, target, data: { kind: "arrow", relation: "flow", label } });
  const before = snapshot([b("a", "화면"), b("c", "API"), md, { id: "w", type: "worktree_card", data: { title: "에이전트" } }], [line("e1", "a", "c"), { id: "o", source: "w", target: "a", data: { kind: "orchestrates" } }]);
  // moved or resized: no change
  deepStrictEqual(edits(before, snapshot([{ ...b("a", "화면"), position: { x: 9, y: 9 } } as any, b("c", "API"), md], [line("e1", "a", "c")])), []);
  // renamed, a note, a line relabelled, one added, one gone
  const after = snapshot([b("a", "첫 화면"), b("c", "API", { body: "인증" }), md, b("d", "DB")], [line("e1", "a", "c", "REST"), line("e2", "d", "m")]);
  const got = edits(before, after);
  deepStrictEqual(got.map((e) => `${e.kind}:${e.name}:${e.how}`).sort(), ["관계:DB → login.md:추가", "관계:첫 화면 → API:수정", "블록:API:수정", "블록:DB:추가", "블록:첫 화면:수정"].sort());
  // the block joined to a document goes with it; what the agent put there meanwhile is left out
  equal(got.find((e) => e.name === "DB")?.doc, "docs/login.md");
  deepStrictEqual(edits(before, after, new Set(["d", "e2"])).length, 3);
  deepStrictEqual(targetsOf(got, ["src/auth.ts"]), ["src/auth.ts", "docs/login.md"]);
  equal(targetsOf(edits(before, snapshot([b("a", "x"), b("c", "API"), md], [line("e1", "a", "c")]))).length, 0);
  // the agent's note has each change's before and after, the files, and the play's title to show it again
  const note = applyNote("로그인 흐름", got, ["src/auth.ts"]);
  ok(note.includes("- 블록 추가: 'DB'") && note.includes("- 블록 수정: 'API' → 'API': 인증") && note.includes("src/auth.ts") && note.includes('--play "로그인 흐름"'));
  // 되돌리기: what was added goes, what was changed gets its content back, what the user left alone stays
  const bNodes = [b("a", "화면"), b("c", "API"), md];
  const bEdges = [line("e1", "a", "c")];
  const nNodes = [b("a", "첫 화면"), b("c", "API", { body: "인증" }), md, b("d", "DB")];
  const nEdges = [line("e1", "a", "c", "REST"), line("e2", "d", "m")];
  const back = revertEdits(got, { nodes: nNodes, edges: nEdges }, { nodes: bNodes, edges: bEdges });
  deepStrictEqual(edits(snapshot(bNodes, bEdges), snapshot(back.nodes, back.edges)), []);
  // something gone comes back
  const gone = edits(snapshot(bNodes, bEdges), snapshot([b("a", "화면"), md], []));
  deepStrictEqual(edits(snapshot(bNodes, bEdges), (() => { const r = revertEdits(gone, { nodes: [b("a", "화면"), md], edges: [] }, { nodes: bNodes, edges: bEdges }); return snapshot(r.nodes, r.edges); })()), []);
  console.log("ok play edits");
}

// ---- 플레이가 캔버스를 따라가요: names, what is gone, the order the arrows give
{
  const n = (id: string, title: string, parentId?: string) => ({ id, data: { title }, ...(parentId ? { parentId } : {}) });
  const ar = (source: string, target: string) => ({ source, target, data: { kind: "arrow" } });
  const step = (say: string, ...ids: string[]) => ({ say, ids, names: ids.map((i) => i.toUpperCase()) });
  const flow = (steps: ReturnType<typeof step>[], extra = {}) => [{ id: "f", title: "t", at: 0, end: 0, steps, ...extra }];
  const nodes = [n("a", "A"), n("b", "B"), n("c", "C")];
  // the order: one way through all the steps, or none
  deepStrictEqual(arrowOrder([["a"], ["b"], ["c"]], nodes, [ar("a", "b"), ar("b", "c")]), [0, 1, 2]);
  deepStrictEqual(arrowOrder([["a"], ["b"], ["c"]], nodes, [ar("a", "c"), ar("c", "b")]), [0, 2, 1]);
  equal(arrowOrder([["a"], ["b"], ["c"]], nodes, [ar("a", "b")]), null);
  equal(arrowOrder([["a"], ["b"]], nodes, [ar("a", "b"), ar("b", "a")]), null);
  // an area's step owns what sits in it
  deepStrictEqual(arrowOrder([["z"], ["c"]], [n("z", "Z"), n("a", "A", "z"), n("c", "C")], [ar("a", "c")]), [0, 1]);
  // nothing changed: the same array; first seen following the arrows: remembered
  const fl = flow([step("1", "a"), step("2", "b"), step("3", "c")]);
  const s1 = syncFlows(fl, nodes, [ar("a", "b"), ar("b", "c")]);
  equal(s1[0].follows, true);
  equal(syncFlows(s1, nodes, [ar("a", "b"), ar("b", "c")]), s1);
  // the arrows change order: the play follows
  deepStrictEqual(syncFlows(s1, nodes, [ar("a", "c"), ar("c", "b")])[0].steps.map((x) => x.say), ["1", "3", "2"]);
  // a play that didn't follow its arrows keeps its own order
  const back = syncFlows(flow([step("3", "c"), step("2", "b"), step("1", "a")]), nodes, [ar("a", "b"), ar("b", "c")]);
  deepStrictEqual([back[0].follows, back[0].steps.map((x) => x.say)], [false, ["3", "2", "1"]]);
  // renamed: the new name; gone: left out, its step too; drawn anew under its name: found by it
  const r = syncFlows(fl, [n("a", "A2"), n("c2", "C")], []);
  deepStrictEqual(r[0].steps.map((x) => [x.say, x.ids, x.names]), [["1", ["a"], ["A2"]], ["3", ["c2"], ["C"]]]);
  // nothing left, or a multi-step play eroded down to 1 step, or all visual targets gone: the play goes; a text-only play stays
  deepStrictEqual(syncFlows(fl, [], []), []);
  deepStrictEqual(syncFlows(fl, [n("a", "A")], []), []);
  deepStrictEqual(syncFlows(flow([{ say: "소개", ids: [], names: [] }, step("1", "a"), step("2", "b")]), [], []), []);
  deepStrictEqual(syncFlows(flow([{ say: "말", ids: [], names: [] }]), [], [])[0].steps.length, 1);
  deepStrictEqual(flowsFrom(JSON.parse(JSON.stringify(s1)))[0].follows, true);
  console.log("ok flows sync");
}

// ---- 단계가 있는 영역을 넘기며 보여 준 플레이: kept with where each step put the area, and what it brought
{
  const zone = (at: string) => ({ id: "z", type: "zone", data: { title: "흐름", mode: "step", phases: [{ id: "p1" }, { id: "p2" }, { id: "p3" }], at } });
  const kid = (id: string, when: string[]) => ({ id, type: "struct_block", parentId: "z", data: { title: id.toUpperCase(), when } });
  const kids = [kid("a", ["p1", "p2", "p3"]), kid("b", ["p2", "p3"]), kid("c", ["p3"])];
  // what each step brings: the one new block (cumulative steps)
  deepStrictEqual([revealedBy([zone("p3"), ...kids], "z", "p1"), revealedBy([zone("p3"), ...kids], "z", "p2"), revealedBy([zone("p3"), ...kids], "z", "p3")], [["a"], ["b"], ["c"]]);
  deepStrictEqual(revealedBy([zone("p1")], "z", "p2"), ["z"]);
  // a `maestro step` move: where it put the area and what came
  deepStrictEqual(phaseStep([zone("p1"), ...kids], [zone("p2"), ...kids]), { at: { z: "p2" }, ids: ["b"] });
  equal(phaseStep([zone("p1"), ...kids], [zone("p1"), ...kids]), null);
  // named but already there (drawn at step 1, then `--to 1` with step 1's line): still that step
  deepStrictEqual(phaseStep([zone("p1"), ...kids], [zone("p1"), ...kids], ["흐름"]), { at: { z: "p1" }, ids: ["a"] });
  // an old step with only the area, just before steps kept with theirs: the step before them (not the area's last)
  const mixed = { id: "f", title: "t", at: 0, end: 0, steps: [{ say: "1", ids: ["z"], names: [] }, { say: "2", ids: ["b"], names: [], at: { z: "p2" } }] };
  deepStrictEqual(playSteps(mixed, [zone("p3"), ...kids]).map((x) => [x.say, x.ids]), [["1", ["a"]], ["2", ["b"]]]);
  // kept: goes again at that step; old plays (only the area, steps in a row) read as its last steps in order
  const ns = [zone("p3"), ...kids];
  const kept = { id: "f", title: "t", at: 0, end: 0, steps: [{ say: "둘", ids: ["b"], names: ["B"], at: { z: "p2" } }] };
  deepStrictEqual(playSteps(kept, ns), [{ say: "둘", ids: ["b"], at: { z: "p2" } }]);
  const old = { id: "f", title: "t", at: 0, end: 0, steps: [{ say: "그림", ids: ["z", "a", "b", "c"], names: [] }, { say: "1", ids: ["z"], names: [] }, { say: "2", ids: ["z"], names: [] }] };
  deepStrictEqual(playSteps(old, ns).map((x) => [x.say, x.ids, x.at]), [["그림", ["z", "a", "b", "c"], undefined], ["1", ["b"], { z: "p2" }], ["2", ["c"], { z: "p3" }]]);
  // `at` survives the file and the sync (an area gone takes its entry with it)
  deepStrictEqual(flowsFrom(JSON.parse(JSON.stringify([kept])))[0].steps[0].at, { z: "p2" });
  equal(syncFlows([kept], [kid("b", ["p2"])], [])[0].steps[0].at, undefined);
  // going again: the area put once at the furthest step (all of it there), every step only pointing
  deepStrictEqual(playPlan(old, [zone("p1"), ...kids]), { setup: { z: "p3" }, steps: [{ say: "그림", ids: ["z", "a", "b", "c"] }, { say: "1", ids: ["b"] }, { say: "2", ids: ["c"] }] });
  // steps that replace each other: a step whose things don't show at the furthest one still moves the area
  const swap = [zone("p1"), kid("a", ["p1"]), kid("b", ["p2"])];
  const two = { id: "f", title: "t", at: 0, end: 0, steps: [{ say: "1", ids: ["a"], names: [], at: { z: "p1" } }, { say: "2", ids: ["b"], names: [], at: { z: "p2" } }] };
  deepStrictEqual(playPlan(two, swap).steps, [{ say: "1", ids: ["a"], at: { z: "p1" } }, { say: "2", ids: ["b"] }]);
  console.log("ok play phases");
}
