import { useEffect, useId, useRef } from "react";

// The Maestro mark as the website draws it (maestro-web components/Logo.tsx, copied as is: keep the two the same), for
// the empty stage's app-icon tile (StageHome.tsx). Moving (ported from the app's logo-hover-preview.html): two players and the conductor gather
// into one turning, lit ball and spread back into the logo. On load it plays that loop once; hovering keeps it
// turning while the pointer stays, and leaving lets it settle back. At rest each ball breathes a little.
const SLOTS = [[[16, 13, 5.2], [7, 23, 5.2]], [[32, 13, 5.2], [41, 23, 5.2]], [[24, 30.5, 4.2], [24, 30.5, 4.2]]];
const COLORS = [["#ff7a9c", "#ffbe6a"], ["#6fd8ff", "#8492ff"], ["#86ffb5", "#86ffb5"]];
const O = [24, 22], TAU = Math.PI * 2, PERIOD = 6300, HOLD = 0.18, IN = 0.18, OUT = 0.2, TURNS = 1, GATHER = 0.75, SWELL = 0.06;
const WIGGLES = 3, WIGGLE = 0.6, PULSES = 4, PULSE = 0.45, CPULSE = 0.8;
const MOVE = PERIOD * (1 - HOLD);
// first load joins the loop half way through its turning (one turn left), and lasts this long
const INTRO_U = 0.7 * IN + 0.5 * (1 - 0.7 * (IN + OUT));
export const INTRO_MS = (1 - INTRO_U) * MOVE;
const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const c01 = (x: number) => Math.min(1, Math.max(0, x));
const polar = ([x, y]: number[]) => [Math.atan2(y - O[1], x - O[0]), Math.hypot(x - O[0], y - O[1])];
const turnAt = (u: number) => (TAU + TURNS * TAU) * c01((u - 0.7 * IN) / (1 - 0.7 * (IN + OUT)));
const TURN_MS = (MOVE * (1 - 0.7 * (IN + OUT))) / 2;
const MERGED_MS = MOVE * (1 - IN - OUT);
const SPIN = TAU / TURN_MS;
const spinAt = (now: number) => SPIN * (1 + 0.35 * Math.sin(now * 0.0011) + 0.2 * Math.sin(now * 0.00063 + 1));
const pullAt = (u: number) => (u < IN ? ease(u / IN) : u > 1 - OUT ? 1 - ease((u - (1 - OUT)) / OUT) : 1);
const RIDS = [0, 1, 2, 3, 4, 4];

type Q = { wf: number; pf: number; wp: number; pp: number; mf: number; mp: number };

export function LogoLive({ size = 240, className = "logo" }: { size?: number; className?: string }) {
  const ref = useRef<SVGSVGElement>(null);
  const uid = useId().replace(/:/g, "");

  useEffect(() => {
    const svg = ref.current;
    if (!svg) return;
    const id = (s: string) => `${s}-${uid}`;
    svg.innerHTML = `<defs>
<filter id="${id("p")}" x="-15%" y="-15%" width="130%" height="130%"><feGaussianBlur stdDeviation="1.6"/><feColorMatrix values="1 0 0 0 0 0 1 0 0 0 0 0 1 0 0 0 0 0 24 -11"/></filter>
<filter id="${id("g")}" x="-40%" y="-40%" width="180%" height="180%"><feGaussianBlur stdDeviation="1.6"/><feColorMatrix values="1 0 0 0 0 0 1 0 0 0 0 0 1 0 0 0 0 0 24 -11" result="shape"/><feGaussianBlur in="shape" stdDeviation="1.6"/><feComponentTransfer result="glow"><feFuncA type="linear" slope="0.45"/></feComponentTransfer><feImage href="#${id("w")}"/><feComposite in2="shape" operator="in" result="white"/><feMerge><feMergeNode in="glow"/><feMergeNode in="shape"/><feMergeNode in="white"/></feMerge></filter>
<radialGradient id="${id("f")}" gradientUnits="userSpaceOnUse" cx="24" cy="22" r="24"><stop offset="0" stop-color="#fff" stop-opacity=".85"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></radialGradient>
${COLORS.map((p, i) => p.map((c, k) => `<radialGradient id="${id(`b${i}-${k}`)}"><stop offset="0" stop-color="#fff"/><stop offset=".7" stop-color="${c}"/></radialGradient>`).join("")).join("")}
<rect id="${id("w")}" x="-4" y="-6.5" width="56" height="56" fill="url(#${id("f")})"/></defs>
<g filter="url(#${id("p")})" fill="currentColor">${COLORS.map(() => `<g><line stroke="currentColor" stroke-linecap="round"/><circle/><circle/></g>`).join("")}</g>
<g filter="url(#${id("g")})">${COLORS.map(([a], i) => `<g style="mix-blend-mode:plus-lighter"><line stroke="${a}" stroke-linecap="round"/><circle fill="url(#${id(`b${i}-0`)})"/><circle fill="url(#${id(`b${i}-1`)})"/></g>`).join("")}</g>`;
    const layers = [...svg.querySelectorAll<SVGGElement>(":scope > g")];
    const stops = COLORS.flatMap((p, i) => p.map((_, k) => svg.querySelector<SVGStopElement>(`#${id(`b${i}-${k}`)} stop:last-child`)!));
    const glowA = svg.querySelector("feFuncA")!, centre = svg.querySelector(`#${id("f")} stop`)!;

    const squirm: Q[] = SLOTS.flatMap((o) =>
      o.map(([x, y]) => {
        const [a0, d0] = polar([x, y]);
        return { wf: ((TAU * WIGGLES) / MERGED_MS) * (0.85 + Math.random() * 0.3), pf: ((TAU * PULSES) / MERGED_MS) * (0.85 + Math.random() * 0.3), wp: a0 + Math.random() * TAU, pp: a0 * 2.3 + d0 + Math.random() * TAU, mf: 0.0004 + Math.random() * 0.0003, mp: Math.random() * TAU };
      }),
    );
    const ball = ([x, y, r0]: number[], q: Q, turn: number, pull: number, E: number, pulse: number, now: number) => {
      const [a0, d0] = polar([x, y]);
      const mood = 0.75 + 0.35 * Math.sin(now * q.mf + q.mp);
      pull -= (WIGGLE * E * mood * (1 - Math.cos(now * q.wf + q.wp))) / 2;
      const d = d0 * (1 - GATHER * pull);
      const r = r0 * (1 + SWELL * pull) * (1 + pulse * E * mood * Math.sin(now * q.pf + q.pp));
      const a = a0 + turn;
      return [O[0] + d * Math.cos(a), O[1] + d * Math.sin(a), r];
    };

    // at rest: every ball breathes and drifts on its own slow rhythm, and now and then one swells with a soft tint
    const rhythm = [0, 1, 2, 3, 4].map(() => ({ f: [0.00055 + Math.random() * 0.00045, 0.00035 + Math.random() * 0.00035, 0.0004 + Math.random() * 0.0004], ph: [0, 1, 2].map(() => Math.random() * TAU) }));
    const breaths: { i: number; start: number; dur: number; amp: number }[] = [];
    const nextBreath = [0, 1, 2, 3, 4].map(() => performance.now() + 2000 + Math.random() * 1500);
    const breathe = (pose: number[][], now: number, k: number) => {
      for (let i = 0; i < 5; i++)
        if (now >= nextBreath[i]) {
          const dur = 1800 + Math.random() * 1400;
          breaths.push({ i, start: now, dur, amp: 0.11 + Math.random() * 0.05 });
          nextBreath[i] = now + dur + 400 + Math.random() * 2000;
        }
      const swell = [0, 0, 0, 0, 0];
      for (let j = breaths.length - 1; j >= 0; j--) {
        const b = breaths[j], p = (now - b.start) / b.dur;
        if (p >= 1) { breaths.splice(j, 1); continue; }
        if (p >= 0) swell[b.i] = Math.max(swell[b.i], Math.sin(Math.PI * p) ** 2 * b.amp);
      }
      pose.forEach((q, n) => {
        const rid = RIDS[n], R = rhythm[rid];
        q[2] *= 1 + k * ((0.04 * (1 + Math.sin(now * R.f[0] + R.ph[0]))) / 2 + swell[rid]);
        q[0] += k * 0.35 * Math.sin(now * R.f[1] + R.ph[1]);
        q[1] += k * 0.35 * Math.sin(now * R.f[2] + R.ph[2]);
      });
      return RIDS.map((rid) => k * 0.25 * c01(swell[rid] / 0.11));
    };

    const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
    // first load: it starts already gathered and turning, then spreads out into the logo (no gathering first);
    // it joins the loop half way through its turning, so only one turn is left
    let hover = false, phase: "rest" | "in" | "out" | "loop" | "settle" = still ? "rest" : "out", u = still ? 0 : INTRO_U, off = 0, rest = still ? 1 : 0;
    let settle: { start: number; T: number; R: number; s0: number; dur: number; pull: number; E: number; lit: number } | null = null;
    let last = performance.now(), raf = 0;
    const SPREAD_MS = OUT * MOVE;

    const enter = () => {
      hover = true;
      if (phase === "rest") { phase = "in"; u = 0; off = 0; }
    };
    // on leave it keeps turning, still gathered, to the nearest upright point ahead, then spreads
    const leave = () => {
      hover = false;
      if (phase !== "loop" && phase !== "in") return;
      const uu = phase === "loop" ? 1 - OUT : u, T = turnAt(uu) + off;
      const R = Math.ceil(T / TAU) * TAU - T;
      settle = { start: last, T, R, s0: R / SPIN, dur: SPREAD_MS, pull: phase === "loop" ? 1 : pullAt(uu), E: phase === "loop" ? 1 : pullAt(uu), lit: phase === "loop" ? 1 : c01((uu - 0.2 * IN) / (0.8 * IN)) };
      phase = "settle";
    };
    svg.addEventListener("mouseenter", enter);
    svg.addEventListener("mouseleave", leave);

    const step = (now: number) => {
      const dt = Math.min(50, now - last);
      last = now;
      let pose: number[][], lit = 0;
      const at = (turn: number, pull: number, E: number) => SLOTS.flatMap((o, j) => o.map((b, k) => ball(b, squirm[j * 2 + k], turn, pull, E, j === 2 ? CPULSE : PULSE, now)));
      if (phase === "in" || phase === "out") {
        u += dt / MOVE;
        if (phase === "in" && u >= 1 - OUT) { if (hover) { phase = "loop"; u = 1 - OUT; } else phase = "out"; }
        if (u >= 1) { phase = "rest"; u = 0; off = 0; }
      }
      if (phase === "loop") off += spinAt(now) * dt;
      if (phase === "settle" && settle) {
        const el = now - settle.start, p = c01((el - settle.s0) / settle.dur), e = 1 - ease(p);
        pose = at(settle.T + Math.min(settle.R, SPIN * el), settle.pull * e, settle.E * e);
        lit = settle.lit * c01((1 - p - 0.2) / 0.8);
        if (p >= 1) { phase = "rest"; u = 0; off = 0; settle = null; }
      } else if (phase === "loop") {
        pose = at(turnAt(1 - OUT) + off, 1, 1);
        lit = 1;
      } else {
        const uu = phase === "rest" ? 0 : u;
        pose = at(turnAt(uu) + off, pullAt(uu), phase === "rest" ? 0 : pullAt(uu));
        lit = Math.min(c01((uu - 0.2 * IN) / (0.8 * IN)), c01((1 - uu - 0.2 * OUT) / (0.8 * OUT)));
      }
      rest += ((phase === "rest" && !still ? 1 : 0) - rest) * Math.min(1, dt / 250);
      const tint = breathe(pose, now, rest);
      const tone = tint.map((v) => lit + (1 - lit) * v);
      stops.forEach((st, n) => (st.style.stopColor = `color-mix(in srgb, ${COLORS[n >> 1][n & 1]} ${Math.round(tone[n] * 100)}%, currentColor)`));
      glowA.setAttribute("slope", `${0.45 * lit}`);
      centre.setAttribute("stop-opacity", `${0.85 * lit}`);
      layers.forEach((L, j) => {
        L.setAttribute("opacity", j ? "1" : "0");
        for (let i = 0; i < 3; i++) {
          const [[x0, y0, r0], [x1, y1, r1]] = [pose[i * 2], pose[i * 2 + 1]];
          const [l, c0, c1] = Array.from(L.children[i].children) as SVGElement[];
          l.setAttribute("x1", `${x0}`); l.setAttribute("y1", `${y0}`); l.setAttribute("x2", `${x1}`); l.setAttribute("y2", `${y1}`);
          l.setAttribute("stroke-width", `${Math.min(r0, r1) * 0.7}`);
          if (j) l.style.stroke = `color-mix(in srgb, ${COLORS[i][0]} ${Math.round(tone[i * 2] * 100)}%, currentColor)`;
          c0.setAttribute("cx", `${x0}`); c0.setAttribute("cy", `${y0}`); c0.setAttribute("r", `${r0}`);
          c1.setAttribute("cx", `${x1}`); c1.setAttribute("cy", `${y1}`); c1.setAttribute("r", `${r1}`);
        }
      });
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => {
      cancelAnimationFrame(raf);
      svg.removeEventListener("mouseenter", enter);
      svg.removeEventListener("mouseleave", leave);
    };
  }, [uid]);

  // cropped top and bottom (the mark spans y ≈ 8–36), so the logo doesn't bring a band of empty space above and below
  return <svg ref={ref} className={className} width={size} height={(size * 42) / 56} viewBox="-4 1 56 42" role="img" aria-label="Maestro" />;
}
