// 흐름 (docs/features/canvas/canvas-flows.md): what an agent showed on a canvas with its lines, kept so it can be
// looked at again. A flow is the steps shown one after another (each a line and what it showed); the canvas saves
// them with its file. Pure, so scripts/focus-check.ts runs it in Node.

/** One step: the line said, what it showed (node ids, to go back there) and by what names (for an agent reading it). */
/** `at`: the step or state it put areas at (area id → step/state id), when it moved one (`maestro step`/`state`). */
export type FlowStep = { say: string; ids: string[]; names: string[]; at?: Record<string, string> };
/** `at`: when it began, `end`: when its last step was shown (ms). `summary`: a line about it, when someone gave one. */
/**
 * `named`: its title was given (the agent's `--play`, or the user renamed it), so nothing names it again. `titled`:
 * how many steps it had when the assistant model last named it from its lines (named again once it has more).
 * `open`: still accepting follow-up `--say` steps from the current walk-through (saved so tab switches and split
 * saves don't drop it; restored on load while within `FLOW_GAP` of `end`).
 */
export type Flow = {
  id: string;
  title: string;
  summary?: string;
  at: number;
  end: number;
  steps: FlowStep[];
  source?: string[];
  named?: true;
  titled?: number;
  /** its steps went the way the arrows between what they show go, when that was first seen (`syncFlows`): then a
   *  change of the arrows' order changes its order too */
  follows?: boolean;
  /** true while a `--play` walk-through is still open for follow-up `--say` steps; stripped once closed */
  open?: true;
  /** normalized sender key of the agent/helper that opened this play (control.rs `sender_key`), kept while `open` */
  by?: string;
};

export type RecordOpts = {
  /** Explicitly close this play right after recording this step (`--play-end true` or a trailing boundary item). */
  end?: boolean;
  /** Sender key (`control.rs` `sender_key`: agent key, or `helper:<key>` for a drawing helper). */
  by?: string;
};

/** Normalizes a sender key to match Rust `util::path_key` / `control::sender_key`. */
export const normBy = (by?: string): string | undefined => {
  const s = by?.trim().replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
  return s || undefined;
};

/** Whether two sender keys identify the same agent/helper (both undefined also match, e.g. dev-tools/tests). */
export const sameSender = (a?: string, b?: string): boolean => normBy(a) === normBy(b);

/** Steps within this long of an open play's last step join it; after a longer quiet the open play closes. */
export const FLOW_GAP = 3 * 60_000;
/** The canvas keeps this many flows (the oldest go). */
export const FLOWS_MAX = 20;
const TITLE_MAX = 40;
/** Near-duplicate thresholds: target-set Jaccard, step-count ratio, and ordered-step LCS ratio. */
const DUP_TARGET_JACCARD = 0.8;
const DUP_ORDER_RATIO = 0.75;

/** Normalized play title for duplicate matching and `maestro erase --play`. */
export const normTitle = (t: string): string => t.trim().replace(/\s+/g, " ").toLowerCase();

// (until it has a better one: its first line, without the number an agent puts in front, "1. ")
const titleOf = (line: string) => {
  const say = line.replace(/^\s*\d+\s*[.)]\s*/, "").trim() || line.trim();
  return say.length > TITLE_MAX ? `${say.slice(0, TITLE_MAX - 1).trimEnd()}…` : say;
};

/** The flows the assistant model should name now: not given a name, and grown since it last named them. */
export const untitled = (flows: readonly Flow[]): Flow[] => flows.filter((f) => !f.named && f.titled !== f.steps.length);

/** A flow named from its lines by the assistant model, with how many steps it had then. */
export const autoTitled = (flows: readonly Flow[], id: string, title: string, steps: number): Flow[] =>
  flows.map((f) => (f.id === id && !f.named ? { ...f, title: title.trim().slice(0, TITLE_MAX) || f.title, titled: steps } : f));

/** Whether a queued canvas item ends a play rather than being a walk-through step (questions, layout tidy, erases). */
type StepItemLike = { ask?: unknown; ask_set?: unknown; tidy?: unknown; erase?: unknown; playEnd?: unknown; by?: string };
export const isBoundaryItem = (d: StepItemLike): boolean => !!(d.ask || d.ask_set || d.tidy || d.erase);
/** Whether a scene holds at least one walk-through item from `by` (when given, else any sender). */
export const hasPlayItem = (items: readonly StepItemLike[], by?: string): boolean =>
  items.some((d) => !isBoundaryItem(d) && (by === undefined || sameSender(d.by, by)));
/** Whether a scene closes an open play belonging to `by` (explicit `--play-end true`, or tidy/ask/erase from `by`). */
export const closesPlay = (items: readonly StepItemLike[], by?: string): boolean =>
  items.some((d) => (d.playEnd === true || isBoundaryItem(d)) && (by === undefined || sameSender(d.by, by)));
/** Distinct senders (`normBy` or `null` when untagged) that emitted a closing item (`--play-end`, tidy, ask, erase). */
export function boundarySenders(items: readonly StepItemLike[]): Array<string | null> {
  const seen = new Set<string | null>();
  for (const d of items) if (d.playEnd === true || isBoundaryItem(d)) seen.add(normBy(d.by) ?? null);
  return [...seen];
}

// Target tokens of one step: shown node ids plus any area@phase moves so different states stay distinct.
function stepTokens(st: FlowStep): { ids: Set<string>; phases: Set<string>; all: Set<string> } {
  const ids = new Set(st.ids);
  const phases = new Set(Object.entries(st.at ?? {}).map(([z, p]) => `${z}@${p}`));
  return { ids, phases, all: new Set([...ids, ...phases]) };
}

function sharesAny(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  for (const x of a) if (b.has(x)) return true;
  return false;
}

/**
 * Whether an older play `old` is a near-duplicate of a newly finished play `cur`: same normalized title, or both are
 * multi-step plays visiting nearly the same targets/phases (Jaccard >= 0.8) in nearly the same length and order
 * (LCS >= 0.75). Different states (`at`), reverse orders, or divergent branches stay separate.
 */
export function isNearDuplicate(old: Flow, cur: Flow): boolean {
  if (normTitle(old.title) === normTitle(cur.title)) return true;
  const aSteps = old.steps.map(stepTokens).filter((s) => s.all.size > 0);
  const bSteps = cur.steps.map(stepTokens).filter((s) => s.all.size > 0);
  if (aSteps.length < 2 || bSteps.length < 2) return false;
  const aAll = new Set<string>(), bAll = new Set<string>();
  for (const s of aSteps) for (const t of s.all) aAll.add(t);
  for (const s of bSteps) for (const t of s.all) bAll.add(t);
  if (aAll.size < 2 || bAll.size < 2) return false;
  let inter = 0;
  for (const t of aAll) if (bAll.has(t)) inter++;
  const union = aAll.size + bAll.size - inter;
  if (union === 0 || inter / union < DUP_TARGET_JACCARD) return false;
  const maxLen = Math.max(aSteps.length, bSteps.length);
  if (Math.min(aSteps.length, bSteps.length) / maxLen < DUP_ORDER_RATIO) return false;
  // Longest common subsequence of matching steps (matching = shared target, and compatible phases when phased)
  const dp = new Array<number>(bSteps.length + 1).fill(0);
  for (let i = 1; i <= aSteps.length; i++) {
    let prev = 0;
    for (let j = 1; j <= bSteps.length; j++) {
      const save = dp[j];
      const a = aSteps[i - 1], b = bSteps[j - 1];
      const phaseOk = a.phases.size === 0 && b.phases.size === 0 ? true : a.phases.size > 0 && b.phases.size > 0 && sharesAny(a.phases, b.phases);
      const match = phaseOk && sharesAny(a.all, b.all);
      dp[j] = match ? prev + 1 : Math.max(dp[j], dp[j - 1]);
      prev = save;
    }
  }
  return dp[bSteps.length] / maxLen >= DUP_ORDER_RATIO;
}

/** Removes any older flow that is a near-duplicate of the flow `keepId`. */
export function dedupeNear(flows: readonly Flow[], keepId: string): Flow[] {
  const cur = flows.find((f) => f.id === keepId);
  if (!cur) return flows as Flow[];
  let changed = false;
  const out = flows.filter((f) => {
    if (f.id === keepId) return true;
    if (isNearDuplicate(f, cur)) {
      changed = true;
      return false;
    }
    return true;
  });
  return changed ? out : (flows as Flow[]);
}

/** A play needs steps (canvas-flows.md, criterion ②): one closed with a single step is dropped, not kept. */
const tooShort = (f: Flow | undefined) => !!f && f.steps.length < 2;

/**
 * Closes open play(s), drops the ones that closed with a single step, and replaces older near-duplicates once closed. Same array back when nothing matched.
 * - `by` omitted (`undefined`): closes every open play.
 * - `by` given (a sender key, or `null` for untagged plays): closes only open plays owned by that sender.
 */
export function closeOpen(flows: readonly Flow[], by?: string | null): Flow[] {
  const matches = (f: Flow) => !!f.open && (by === undefined ? true : by === null ? !f.by : sameSender(f.by, by));
  const openIds = flows.filter(matches).map((f) => f.id);
  if (!openIds.length) return flows as Flow[];
  let out: Flow[] = flows.map((f) => {
    if (!matches(f)) return f;
    const { open: _o, by: _b, ...rest } = f;
    return rest;
  });
  out = out.filter((f) => !(openIds.includes(f.id) && tooShort(f)));
  for (const id of openIds) out = dedupeNear(out, id);
  return out;
}

/**
 * A step just shown, recorded into the playlist according to the playlist criteria (canvas-flows.md):
 * - A step with `--play "<title>"` closes any open play of the same sender (`opts.by`), replaces any existing play
 *   with the same normalized title, and opens a new play under that title (tagged with `by`).
 * - A plain `--say` step (without `--play`) attaches only to an `open` play of the same sender within `FLOW_GAP`;
 *   another agent's or drawing helper's `--say` is shown once and never attaches to or closes someone else's play.
 * - `opts.end` (`--play-end true` or a trailing boundary item from the same sender) closes the play right after
 *   recording this step and prunes any older near-duplicate play.
 */
export function record(
  flows: readonly Flow[],
  step: FlowStep,
  now: number,
  id: string,
  play?: string,
  source: readonly string[] = [],
  opts?: RecordOpts,
): Flow[] {
  const say = step.say.trim();
  if (!say) return flows as Flow[];
  const one: FlowStep = { say, ids: [...step.ids], names: [...step.names], ...(step.at && Object.keys(step.at).length ? { at: { ...step.at } } : {}) };
  const name = play?.trim();
  const end = opts?.end === true;
  const sender = normBy(opts?.by);
  // (`source`: what the play explains, `--source`; added to what it already had)
  const withSource = (f: Flow): Flow => (source.length ? { ...f, source: [...new Set([...(f.source ?? []), ...source])] } : f);
  if (name) {
    const settled = closeOpen(flows, sender ?? null);
    const title = titleOf(name);
    // (a play started under a title one already has replaces that one: shown again after it changed)
    const rest = settled.filter((f) => normTitle(f.title) !== normTitle(title));
    const fresh: Flow = withSource({
      id,
      title,
      at: now,
      end: now,
      steps: [one],
      named: true as const,
      ...(end ? {} : { open: true as const, ...(sender ? { by: sender } : {}) }),
    });
    // (started and ended on one step: a single step is not a play)
    if (end) return rest;
    return [...rest, fresh].slice(-FLOWS_MAX);
  }
  let idx = -1;
  for (let i = flows.length - 1; i >= 0; i--) {
    if (flows[i].open && sameSender(flows[i].by, sender)) {
      idx = i;
      break;
    }
  }
  if (idx < 0) return flows as Flow[];
  const target = flows[idx];
  if (now - target.end >= FLOW_GAP) return closeOpen(flows, sender ?? null);
  const nextStep: Flow = withSource({ ...target, end: now, steps: [...target.steps, one] });
  if (end) {
    const { open: _o, by: _b, ...closed } = nextStep;
    const replaced = [...flows.slice(0, idx), closed, ...flows.slice(idx + 1)];
    return dedupeNear(replaced, closed.id);
  }
  return [...flows.slice(0, idx), nextStep, ...flows.slice(idx + 1)];
}

type SN = { id: string; parentId?: string; data: Record<string, unknown> };
type SE = { source: string; target: string; data?: { kind?: string } };
const nameOf = (n: SN | undefined) => (typeof n?.data.title === "string" ? n.data.title.trim() : "");
const same = (a: readonly number[]) => a.every((v, i) => v === i);

/**
 * The one order the arrows give a flow's steps (their indices), or null when they don't give exactly one. A step
 * owns what it shows and what sits inside that; step a comes before b when an arrow or relation line goes from
 * something of a's to something of b's. One order only when every step is on one way through them all (a unique
 * topological order, which is a path through every step).
 */
export function arrowOrder(targets: readonly (readonly string[])[], nodes: readonly SN[], edges: readonly SE[]): number[] | null {
  if (targets.length < 2 || targets.some((t) => !t.length)) return null;
  const kids = new Map<string, string[]>();
  for (const n of nodes) if (n.parentId) kids.set(n.parentId, [...(kids.get(n.parentId) ?? []), n.id]);
  const own = targets.map((t) => {
    const s = new Set<string>();
    const walk = (id: string) => {
      if (s.has(id)) return;
      s.add(id);
      for (const c of kids.get(id) ?? []) walk(c);
    };
    t.forEach(walk);
    return s;
  });
  const owners = (id: string) => own.flatMap((s, i) => (s.has(id) ? [i] : []));
  const next = targets.map(() => new Set<number>());
  for (const e of edges) {
    const k = e.data?.kind;
    if (k === "orchestrates" || k === "command_pipe" || k === "reference") continue;
    for (const a of owners(e.source)) for (const b of owners(e.target)) if (a !== b) next[a].add(b);
  }
  const indeg = targets.map((_, i) => next.reduce((c, s) => c + (s.has(i) ? 1 : 0), 0));
  const order: number[] = [];
  let ready = indeg.flatMap((d, i) => (d === 0 ? [i] : []));
  while (ready.length === 1) {
    const i = ready[0];
    order.push(i);
    ready = [];
    for (const b of next[i]) if (--indeg[b] === 0) ready.push(b);
  }
  return order.length === targets.length ? order : null;
}

/**
 * The flows kept up with the canvas as it is now: a step shows what is there by its current name (one that was
 * drawn anew under the same name is found by it), what is gone is left out (a step left with nothing to show goes,
 * and a flow left with no steps), and a flow that went the way its arrows go follows them when they change order.
 * The same array back when nothing changed.
 */
export function syncFlows(flows: readonly Flow[], nodes: readonly SN[], edges: readonly SE[]): Flow[] {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  let changed = false;
  const out = flows.flatMap((f): Flow[] => {
    const hadVisual = f.steps.some((s) => s.ids.length > 0);
    let steps = f.steps.flatMap((st): FlowStep[] => {
      if (!st.ids.length) return [st]; // (a line on its own, or one whose names were never found)
      const kept = st.ids.filter((id) => byId.has(id));
      const keptNames = new Set(kept.map((id) => nameOf(byId.get(id))));
      const found = kept.length < st.ids.length
        ? st.names.filter((nm) => nm && !keptNames.has(nm)).flatMap((nm) => {
            const m = nodes.find((n) => nameOf(n) === nm && !kept.includes(n.id));
            return m ? [m.id] : [];
          })
        : [];
      const ids = [...new Set([...kept, ...found])];
      if (!ids.length) return [];
      const at = st.at ? Object.fromEntries(Object.entries(st.at).filter(([z]) => byId.has(z))) : undefined;
      return [{ say: st.say, ids, names: ids.map((id) => nameOf(byId.get(id))).filter(Boolean), ...(at && Object.keys(at).length ? { at } : {}) }];
    });
    // Stale play cleanup: nothing left, all visual targets erased (leaving only text-only steps), or a multi-step
    // closed play eroded down to a single remnant step.
    if (!steps.length || (hadVisual && !steps.some((s) => s.ids.length > 0)) || (!f.open && f.steps.length >= 2 && steps.length < 2)) {
      changed = true;
      return [];
    }
    const now = arrowOrder(steps.map((s) => s.ids), nodes, edges);
    let follows = f.follows;
    if (follows === undefined && now) follows = same(now);
    else if (follows && now && !same(now)) steps = now.map((i) => steps[i]);
    const next: Flow = { ...f, steps, ...(follows === undefined ? {} : { follows }) };
    if (JSON.stringify(next) === JSON.stringify(f)) return [f];
    changed = true;
    return [next];
  });
  return changed ? out : (flows as Flow[]);
}

// ---- areas with steps or states (zones.ts; kept to plain data here so this file has no imports)
type PN = { id: string; type?: string; parentId?: string; data: Record<string, unknown> };
const phasesIn = (z: PN | undefined): string[] =>
  z?.type === "zone" && z.data.mode && Array.isArray(z.data.phases) ? (z.data.phases as { id?: unknown }[]).flatMap((p) => (typeof p?.id === "string" ? [p.id] : [])) : [];
const currentIn = (z: PN | undefined): string | undefined => {
  const ps = phasesIn(z);
  return ps.includes(z?.data.at as string) ? (z!.data.at as string) : ps[0];
};

/**
 * What a step or state of an area brings into sight: what in it shows then and not in the step before (steps), or
 * shows in only some states (states). The area itself when nothing does.
 */
export function revealedBy(nodes: readonly PN[], zoneId: string, phase: string): string[] {
  const z = nodes.find((n) => n.id === zoneId);
  const ps = phasesIn(z), i = ps.indexOf(phase);
  if (!z || i < 0) return [zoneId];
  const prev = z.data.mode === "step" && i > 0 ? ps[i - 1] : undefined;
  const out = nodes.filter((n) => {
    const w = n.parentId === zoneId && Array.isArray(n.data.when) ? (n.data.when as string[]) : null;
    return !!w && w.includes(phase) && (z.data.mode === "step" ? !prev || !w.includes(prev) : w.length < ps.length);
  });
  return out.length ? out.map((n) => n.id) : [zoneId];
}

/**
 * A step that moved areas' steps or states (`before` → `after` the move): where it put each (`at`) and what that
 * brought into sight (`ids`), to keep with the play. `areas`: the areas it named (`maestro step --area`), kept even
 * when one already was where it was put (the agent drew it at step 1, then said step 1's line with `--to 1`). Null
 * when it named or moved none.
 */
export function phaseStep(before: readonly PN[], after: readonly PN[], areas: readonly string[] = []): { at: Record<string, string>; ids: string[] } | null {
  const was = new Map(before.map((n) => [n.id, currentIn(n)]));
  const named = new Set(areas.map((a) => a.trim()));
  const at: Record<string, string> = {};
  for (const z of after) {
    const now = currentIn(z);
    if (now && phasesIn(z).length && (was.get(z.id) !== now || named.has(nameOf(z)))) at[z.id] = now;
  }
  const zs = Object.keys(at);
  return zs.length ? { at, ids: [...new Set(zs.flatMap((z) => revealedBy(after, z, at[z])))] } : null;
}

/** A step as a play goes again: what it points at, and the step or state each area is put at first. */
export type PlayStep = { say: string; ids: string[]; at?: Record<string, string> };

/**
 * A flow's steps as it goes again. A step kept with `at` puts its areas there. A run of steps kept without it (each
 * only an area with steps, one after another) is read as the agent going through that area's steps in order, each
 * showing what its step brings: the steps just before the next kept one of that area, or just after the last kept
 * one, or else its last steps.
 */
export function playSteps(f: Flow, nodes: readonly PN[]): PlayStep[] {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const lone = (st: FlowStep) => {
    const z = st.ids.length === 1 && !st.at ? byId.get(st.ids[0]) : undefined;
    return z && z.data.mode === "step" && phasesIn(z).length ? z.id : null;
  };
  const out: PlayStep[] = [];
  for (let i = 0; i < f.steps.length; ) {
    const z = lone(f.steps[i]);
    if (!z) {
      const st = f.steps[i++];
      out.push({ say: st.say, ids: st.ids, ...(st.at ? { at: st.at } : {}) });
      continue;
    }
    let j = i;
    while (j < f.steps.length && lone(f.steps[j]) === z) j++;
    const ps = phasesIn(byId.get(z)), r = j - i;
    // (where the run sits among that area's steps: by its neighbours that were kept with one)
    const keptAt = (st: FlowStep | undefined) => (st?.at?.[z] ? ps.indexOf(st.at[z]) : -1);
    const after = keptAt(f.steps.slice(j).find((st) => st.at?.[z]));
    const before = keptAt([...f.steps.slice(0, i)].reverse().find((st) => st.at?.[z]));
    const first = after >= 0 ? after - r : before >= 0 ? before + 1 : ps.length - r;
    for (let k = 0; k < r; k++) {
      const p = ps[Math.min(ps.length - 1, Math.max(0, first + k))];
      out.push({ say: f.steps[i + k].say, ids: revealedBy(nodes, z, p), at: { [z]: p } });
    }
    i = j;
  }
  return out;
}

/**
 * How a play goes again: everything already there, only the view and the lit things moving from step to step. An area
 * whose steps the play went through is put once, at the start (`setup`), at the furthest of those steps, where
 * what they brought one by one is all there; its steps then only point. A step whose things don't show there
 * (steps that replace each other, or states) still moves its area when it comes.
 */
export function playPlan(f: Flow, nodes: readonly PN[]): { steps: PlayStep[]; setup: Record<string, string> } {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const raw = playSteps(f, nodes);
  const setup: Record<string, string> = {};
  for (const st of raw)
    for (const [z, p] of Object.entries(st.at ?? {})) {
      const zn = byId.get(z), ps = phasesIn(zn);
      if (zn?.data.mode === "step" && ps.includes(p) && (!setup[z] || ps.indexOf(p) > ps.indexOf(setup[z]))) setup[z] = p;
    }
  const showsAt = (id: string, z: string, p: string) => {
    const n = byId.get(id);
    if (!n || id === z || n.parentId !== z) return true;
    const w = n.data.when;
    return !Array.isArray(w) || w.includes(p);
  };
  const steps = raw.map((st): PlayStep => {
    if (!st.at) return st;
    const left = Object.fromEntries(Object.entries(st.at).filter(([z]) => !(setup[z] && st.ids.every((id) => showsAt(id, z, setup[z])))));
    // (pointing at the area itself says nothing once all of it is there: what its step brought, then)
    const { at: _at, ...rest } = st;
    return Object.keys(left).length ? { ...rest, at: left } : rest;
  });
  return { steps, setup };
}

/** A flow given another name (an empty one: named by its first line again). */
export const retitle = (flows: readonly Flow[], id: string, title: string): Flow[] =>
  flows.map((f) => {
    if (f.id !== id) return f;
    const t = title.trim().slice(0, 60);
    // (emptied: back to its first line, and to being named from its lines again)
    if (!t) {
      const { named: _n, titled: _t, ...rest } = f;
      return { ...rest, title: titleOf(f.steps[0]?.say ?? "") };
    }
    return { ...f, title: t, named: true as const };
  });

export const without = (flows: readonly Flow[], id: string): Flow[] => flows.filter((f) => f.id !== id);

/** Removes any play matching `title` (normalized: trimmed, whitespace collapsed, case-insensitive). */
export const withoutTitle = (flows: readonly Flow[], title: string): Flow[] => {
  const want = normTitle(title);
  if (!want) return flows as Flow[];
  const out = flows.filter((f) => normTitle(f.title) !== want);
  return out.length === flows.length ? (flows as Flow[]) : out;
};

/**
 * What was read from a canvas file as its flows, with anything that isn't one left out.
 * An `open` play stays open across reloads and split saves while `now - end < FLOW_GAP`; older ones load closed.
 */
export function flowsFrom(saved: unknown, now = Date.now()): Flow[] {
  if (!Array.isArray(saved)) return [];
  const text = (v: unknown) => (typeof v === "string" ? v : "");
  const list = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
  return saved
    .flatMap((f): Flow[] => {
      const atOf = (v: unknown) => {
        const e = v && typeof v === "object" ? Object.entries(v as Record<string, unknown>).filter((x): x is [string, string] => typeof x[1] === "string") : [];
        return e.length ? { at: Object.fromEntries(e) } : {};
      };
      const steps = Array.isArray(f?.steps) ? (f.steps as any[]).filter((s) => text(s?.say).trim()).map((s) => ({ say: text(s.say), ids: list(s.ids), names: list(s.names), ...atOf(s.at) })) : [];
      if (!text(f?.id) || !steps.length) return [];
      const at = Number(f.at) || 0;
      const end = Number(f.end) || at;
      const source = list(f.source);
      const open = f.open === true && now - end < FLOW_GAP;
      const by = open ? normBy(text(f.by)) : undefined;
      return [{ id: f.id, title: text(f.title) || titleOf(steps[0].say), ...(text(f.summary) ? { summary: f.summary } : {}), at, end, steps, ...(source.length ? { source } : {}), ...(f.named === true ? { named: true as const } : {}), ...(typeof f.titled === "number" ? { titled: f.titled } : {}), ...(typeof f.follows === "boolean" ? { follows: f.follows } : {}), ...(open ? { open: true as const, ...(by ? { by } : {}) } : {}) }];
    })
    .slice(-FLOWS_MAX);
}
