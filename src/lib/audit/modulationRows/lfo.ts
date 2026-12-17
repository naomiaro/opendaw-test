// Plain Node must load this file: no SDK value imports.
/**
 * LFO (manual §6). Each shape on A (base 0.5, depth 0.4, bipolar, 1/4 at 240 bpm: four cycles) fitted at every update
 * tick to its textbook shape, the ticks on a saw's wrap or a square's edge left out; the quarter-turn landmarks are
 * among the fitted ticks. Pow is judged without a model of the bend: at its centre by identity with Pow stored at 0
 * (automated to the centre over a stored Pow off it, so a lane that did nothing reads as a difference), turned down
 * and up by the manual's direction against an unbent twin in the same render, and its sign preservation by mirrored
 * points of a Saw ↑ (at 187.5 bpm a bar is a whole number of quanta at both rates, so quantum k and quantum K − k
 * sit at mirrored turns exactly).
 */
import type { MrStatus, MrVerdict } from "../mixerRoutingJudges";
import { judgeIdentical, MOTION_FLOOR, requireMotion } from "../modulationJudges";
import { modelTimeOfTick, QUANTUM_FRAMES } from "../modulationGrid";
import type { ModScene, ModulatorSpec } from "../modulationScene";
import type { TransportRender } from "../modulationTransport";
import { allOf, condition, fitProbe, lfoSpec, requireRenders, type ModelProbe } from "./fit";
import { bend, LFO_SHAPE, MODEL_TOL, RATE } from "./model";
import { ticksOf } from "./read";
import { renderRow, type ModAnyRow, type ModContext, type ModRender } from "./types";

const BPM = 240;
const BASE = 0.5;
const DEPTH = 0.4;
const SHAPES_CLAIM = "manual §6: \"A repeating shape: Sine, Triangle, Saw ↑, Saw ↓ or Square.\"";

const sceneOf = (bpm: number, lfos: readonly { lfo: ModulatorSpec; probe: ModelProbe }[], lanes?: ModScene["lanes"]): ModScene => ({
  bpm,
  probeBase: Object.fromEntries(lfos.map(({ probe }) => [probe, BASE])),
  modulators: lfos.map(({ lfo }) => lfo),
  assignments: lfos.map(({ lfo, probe }) => ({ from: lfo.key, to: { probe }, depth: DEPTH })),
  ...(lanes === undefined ? {} : { lanes }),
});

const shapeRender = (name: string, shape: number): ModRender =>
  ({ label: `${name} 1/4 on A at 240 bpm`, scene: sceneOf(BPM, [{ lfo: lfoSpec("lfo", { shape }), probe: "A" }]), probes: ["A"] });

const shapeRow = (id: string, name: string, shape: number) => {
  const spec = shapeRender(name, shape);
  return renderRow({
    id, family: "lfo", label: `${name} has its textbook shape`,
    claim: `${SHAPES_CLAIM} (${name}: every tick on the textbook ${name} at the quantum's turn${shape === LFO_SHAPE.square ? ", read off its edges" : ""})`,
    authority: "manual", renders: [spec],
    judge: (holds: MrStatus) => (renders: readonly TransportRender[], ctx: ModContext): MrVerdict => {
      requireRenders(id, renders, 1);
      return fitProbe(holds, renders[0], spec, "A", ctx).verdict;
    },
  });
};

// pow-centre-identity
const POW_STORED_OFF_CENTRE = 0.5;
const CENTRE_RENDERS: readonly ModRender[] = [
  {
    label: "sine 1/4 on A, Pow stored 0.5 and automated to its centre (unit 0.5)",
    scene: sceneOf(BPM, [{ lfo: lfoSpec("lfo", { exponent: POW_STORED_OFF_CENTRE }), probe: "A" }],
      [{ target: { modulator: { key: "lfo", field: "exponent" } }, points: [{ pulse: 0, value: 0.5 }] }]),
    probes: ["A"],
  },
  { label: "sine 1/4 on A, Pow stored 0", scene: sceneOf(BPM, [{ lfo: lfoSpec("lfo"), probe: "A" }]), probes: ["A"] },
];

const centreJudge = (holds: MrStatus) => (renders: readonly TransportRender[], ctx: ModContext): MrVerdict => {
  requireRenders("pow-centre-identity", renders, 2);
  const [automated, stored] = renders.map((r, i) => Float32Array.from(ticksOf(r, CENTRE_RENDERS[i], "A", ctx), (tick) => tick.value));
  const verdict = judgeIdentical(holds, automated, stored, { bitwise: true });
  return { ...verdict, figure: `Pow automated to the centre against Pow stored 0: ${verdict.figure}` };
};

// pow-down-swells / pow-up-flattens: A unbent, B bent, the same sine
const bendRender = (pow: number): ModRender => ({
  label: `sine 1/4: A at Pow 0, B at Pow ${pow}`,
  scene: sceneOf(BPM, [{ lfo: lfoSpec("flat"), probe: "A" }, { lfo: lfoSpec("bent", { exponent: pow }), probe: "B" }]),
  probes: ["A", "B"],
});
const SWELL = bendRender(-0.5);
const FLATTEN = bendRender(0.5);

/** |B − base| − |A − base| per tick: outward (> 0) or inward (< 0) */
const bendJudge = (spec: ModRender, direction: "outward" | "inward") => (holds: MrStatus) =>
  (renders: readonly TransportRender[], ctx: ModContext): MrVerdict => {
    requireRenders(spec.label, renders, 1);
    const a = ticksOf(renders[0], spec, "A", ctx).map((tick) => tick.value);
    const b = ticksOf(renders[0], spec, "B", ctx).map((tick) => tick.value);
    requireMotion(a, "probe A (Pow 0)");
    requireMotion(b, "probe B (bent)");
    if (a.length !== b.length) throw new Error(`probes A and B read ${a.length} and ${b.length} ticks`);
    const signed = a.map((value, i) => (direction === "outward" ? 1 : -1) * (Math.abs(b[i] - BASE) - Math.abs(value - BASE)));
    const against = Math.min(...signed);
    const most = Math.max(...signed);
    return condition(holds, against >= -MODEL_TOL && most > MOTION_FLOOR,
      `B moves ${direction} of A by up to ${most.toFixed(4)}; the most it moves the other way is ${Math.max(0, -against).toExponential(2)} (allowed ${MODEL_TOL.toExponential(2)})`,
      { most, against, ticks: a.length });
  };

// pow-sign-preserving
const MIRROR_BPM = 187.5;
const MIRROR_BAR_SECONDS = 4 * 60 / MIRROR_BPM;
const MIRROR = {
  label: "Saw ↑ 1 bar at 187.5 bpm: A at Pow +0.5, B at Pow −0.5",
  scene: sceneOf(MIRROR_BPM, [
    { lfo: lfoSpec("up", { shape: LFO_SHAPE.sawUp, rateSync: RATE.oneBar, exponent: 0.5 }), probe: "A" },
    { lfo: lfoSpec("down", { shape: LFO_SHAPE.sawUp, rateSync: RATE.oneBar, exponent: -0.5 }), probe: "B" },
  ]),
  probes: ["A", "B"],
  seconds: 2 * MIRROR_BAR_SECONDS,
} satisfies ModRender;
const MIN_PAIRS = 50;

/**
 * The float error of the raw Saw value the engine shapes: its turn is an f64 sum of one increment per quantum, each
 * add rounding by at most an ulp of the turn (≤ maxTurn · 2^-52), and raw = 2 · turn − 1 doubles it.
 */
const rawErrorBound = (quanta: number, maxTurn: number): number => 2 * quanta * maxTurn * 2 ** -52;

/**
 * Every pair of ticks in quanta k and K − k of the cycle (k ≠ 0, the wrap): their offsets from the base must cancel,
 * within 2 × MODEL_TOL plus what the raw value's float error becomes through the probe's own bend at that |raw|
 * (2 · depth · (bend(|x| + ε) − bend(|x|))). That allowance is only a sensitivity bound, never an expectation: Pow
 * below its centre is steep at 0, so a raw 1e-13 off zero shapes to ~1e-5 (at 48 kHz quantum 240 is the crossing);
 * Pow above it is flat there and keeps the plain tolerance.
 */
const mirrorOf = (holds: MrStatus, render: TransportRender, probe: ModelProbe, ctx: ModContext): MrVerdict => {
  const ticks = ticksOf(render, MIRROR, probe, ctx);
  requireMotion(ticks.map((tick) => tick.value), `probe ${probe}`);
  const cycleQuanta = MIRROR_BAR_SECONDS * ctx.rate / QUANTUM_FRAMES;
  const K = Math.round(cycleQuanta);
  if (Math.abs(cycleQuanta - K) > 1e-9) throw new Error(`a bar is ${cycleQuanta} quanta at ${ctx.rate} Hz: mirrored turns need a whole number`);
  const assignment = MIRROR.scene.assignments.find(({ to }) => "probe" in to && to.probe === probe);
  const pow = MIRROR.scene.modulators.find(({ key }) => key === assignment?.from)?.settings.exponent;
  if (assignment === undefined || typeof pow !== "number") throw new Error(`probe ${probe} has no bent Saw assigned`);
  const depth = Math.abs(assignment.depth);
  const byPhase = new Map<number, number[]>();
  let lastQuantum = 0;
  for (const tick of ticks) {
    const quantum = Math.round(modelTimeOfTick(tick.frame) / QUANTUM_FRAMES);
    lastQuantum = Math.max(lastQuantum, quantum);
    const k = quantum % K;
    if (k === 0) continue;
    byPhase.set(k, [...(byPhase.get(k) ?? []), tick.value]);
  }
  const epsilon = rawErrorBound(lastQuantum + 1, (lastQuantum + 1) / K);
  const base = 2 * MODEL_TOL;
  let pairs = 0, widened = 0, widest = base;
  // the largest absolute miss, and separately the pair nearest to (or furthest past) its own allowance
  let worst = -1, worstAt = -1, allowedAtWorst = base;
  let margin = Infinity, marginAt = -1, allowedAtMargin = base;
  for (const [k, values] of byPhase) {
    const mirrored = byPhase.get(K - k);
    if (mirrored === undefined || K - k < k) continue;
    const x = Math.abs(2 * k / K - 1);
    const allowed = base + 2 * depth * (bend(x + epsilon, pow) - bend(x, pow));
    widest = Math.max(widest, allowed);
    for (const v of values) {
      for (const w of mirrored) {
        pairs++;
        if (allowed - base > base / 100) widened++;
        const error = Math.abs((v - BASE) + (w - BASE));
        if (error > worst) { worst = error; worstAt = k; allowedAtWorst = allowed; }
        if (allowed - error < margin) { margin = allowed - error; marginAt = k; allowedAtMargin = allowed; }
      }
    }
  }
  if (pairs < MIN_PAIRS) throw new Error(`probe ${probe}: ${pairs} mirrored tick pairs, at least ${MIN_PAIRS} needed`);
  return condition(holds, margin >= 0,
    `${pairs} mirrored pairs over ${K} quanta a cycle; largest |offset + mirrored offset| ${worst.toExponential(2)} at quantum ${worstAt} ` +
      `(allowed there ${allowedAtWorst.toExponential(2)}); smallest margin ${margin.toExponential(2)} at quantum ${marginAt} ` +
      `(allowed there ${allowedAtMargin.toExponential(2)}); ${widened} pairs widened by more than 1 % of ${base.toExponential(2)} for a raw error of ` +
      `${epsilon.toExponential(2)} through Pow ${pow}, widest ${widest.toExponential(2)}`,
    {
      pairs, worstError: worst, worstIndex: worstAt, allowed: allowedAtWorst, margin, marginIndex: marginAt,
      allowedAtMargin, widened, widest, rawError: epsilon, cycleQuanta: K,
    });
};

/** Pow must have bent something: A (+0.5) and B (−0.5) differ by more than MOTION_FLOOR on some tick */
const bentOf = (holds: MrStatus, render: TransportRender, ctx: ModContext): MrVerdict => {
  const a = ticksOf(render, MIRROR, "A", ctx).map((tick) => tick.value);
  const b = ticksOf(render, MIRROR, "B", ctx).map((tick) => tick.value);
  if (a.length !== b.length) throw new Error(`probes A and B read ${a.length} and ${b.length} ticks`);
  const apart = Math.max(...a.map((value, i) => Math.abs(value - b[i])));
  return condition(holds, apart > MOTION_FLOOR,
    apart > MOTION_FLOOR ? `A and B differ by up to ${apart.toFixed(4)}` : `Pow had no effect: A and B differ by at most ${apart.toExponential(2)}`,
    { apart });
};

const mirrorJudge = (holds: MrStatus) => (renders: readonly TransportRender[], ctx: ModContext): MrVerdict => {
  requireRenders("pow-sign-preserving", renders, 1);
  return allOf(holds, [
    { label: "A (Pow +0.5)", verdict: mirrorOf(holds, renders[0], "A", ctx) },
    { label: "B (Pow −0.5)", verdict: mirrorOf(holds, renders[0], "B", ctx) },
    { label: "bent", verdict: bentOf(holds, renders[0], ctx) },
  ]);
};

export const LFO_ROWS: readonly ModAnyRow[] = [
  shapeRow("lfo-shape-sine", "Sine", LFO_SHAPE.sine),
  shapeRow("lfo-shape-triangle", "Triangle", LFO_SHAPE.triangle),
  shapeRow("lfo-shape-saw-up", "Saw ↑", LFO_SHAPE.sawUp),
  shapeRow("lfo-shape-saw-down", "Saw ↓", LFO_SHAPE.sawDown),
  shapeRow("lfo-shape-square", "Square", LFO_SHAPE.square),
  renderRow({
    id: "pow-centre-identity", family: "lfo", label: "Pow at its centre does nothing",
    claim: "manual §6: \"At the centre it does nothing.\" (Pow automated to the centre over a stored 0.5, against Pow stored 0, by bit pattern)",
    authority: "manual", renders: CENTRE_RENDERS, judge: centreJudge,
  }),
  renderRow({
    id: "pow-down-swells", family: "lfo", label: "Pow turned down swells towards the extremes",
    claim: "manual §6: \"Turned down, the shape swells towards its extremes.\" (Pow −0.5: no tick nearer the base than the unbent twin)",
    authority: "manual", renders: [SWELL], judge: bendJudge(SWELL, "outward"),
  }),
  renderRow({
    id: "pow-up-flattens", family: "lfo", label: "Pow turned up flattens through the middle",
    claim: "manual §6: \"Turned up, it flattens through the middle and sharpens the peaks.\" (Pow +0.5: no tick farther from the base than the unbent twin)",
    authority: "manual", renders: [FLATTEN], judge: bendJudge(FLATTEN, "inward"),
  }),
  renderRow({
    id: "pow-sign-preserving", family: "lfo", label: "Pow bends both halves alike",
    claim: "manual §6: \"It is sign preserving, so both halves bend by the same amount.\" (Saw ↑ at Pow ±0.5: mirrored turns cancel about the base)",
    authority: "manual", renders: [MIRROR], judge: mirrorJudge,
  }),
];
