// Plain Node must load this file: no SDK value imports (the Random adapter is read structurally, its type only).
/**
 * Random (manual §5, §8) and Macro (§9). Random is judged by properties only, never against a port of its hash: a
 * Random modulator at 1/16 (240 pulses a step) at 240 bpm on A (base 0.5, depth 0.4, bipolar), its value held per step
 * (Smooth 0) and read as the draw (value − base) / depth. The seed rows compare two modulators in one render; Loop and
 * Levels are read off the drawn series (a period, a count of distinct values, the even grid); Smooth by the glide
 * reader the Steps rows use ("exactly as on the Steps modulator"); Phase against a twin at Phase 0. Bias and Focus are
 * a `source` cross-check against the SDK's own TypeScript mirror. The Macro row sits in this family as the plan
 * grouped it: a fader with no time base, read against its stored value and its automated one.
 */
import type { RandomModulatorBoxAdapter } from "@opendaw/studio-adapters";
import type { MrStatus, MrVerdict } from "../mixerRoutingJudges";
import { judgeConstant, judgeIdentical, judgeLevels, judgeSeries, MOTION_FLOOR, requireMotion } from "../modulationJudges";
import { modelTimeOfTick } from "../modulationGrid";
import type { ModScene, ModulatorSpec, ProbeKey } from "../modulationScene";
import type { TransportRender } from "../modulationTransport";
import { allOf, condition, requireRenders } from "./fit";
import { laneValueAt, MODEL_TOL, pulseOfFrame, RATE } from "./model";
import { ticksOf } from "./read";
import { assignmentOf, heldSteps, judgeGlide, stepPulsesOf, stepTicksOf, type HeldStep } from "./stepModel";
import { graphRow, renderRow, type ModAnyRow, type ModContext, type ModGraphIO, type ModRender } from "./types";

const BPM = 240;
const BASE = 0.5;
const DEPTH = 0.4;
export const SEED = 4242;
/** Three seconds at 240 bpm: 48 steps of 1/16 */
const SECONDS = 3;
/** A draw's float budget: the probe's MODEL_TOL over the depth */
const DRAW_TOL = MODEL_TOL / DEPTH;

const RANDOM_CLAIM = "manual §8: \"Noise on a rate grid, drawn from the Seed rather than a running generator, so the same seed always gives the same sequence and an offline render matches what you heard.";
const LOOP_CLAIM = "manual §8: \"Loop repeats the sequence after that many steps. At 0 it never repeats\"";
const LEVELS_CLAIM = "manual §8: \"Levels quantises the output to that many values. At 0 it stays continuous\"";

type RandomSettings = Partial<Record<"loop" | "rateSync" | "phase" | "smooth" | "seed" | "levels" | "bias" | "focus", number>>;

export function randomSpec(key: string, settings: RandomSettings = {}): ModulatorSpec {
  return {
    key, kind: "random", bipolar: true, amount: 1,
    settings: { loop: 0, rateSync: RATE.sixteenth, rateAbsolute: 0, phase: 0, smooth: 0, seed: SEED, levels: 0, bias: 0, focus: 0, ...settings },
  };
}

const sceneOf = (parts: readonly { spec: ModulatorSpec; probe: "A" | "B" }[]): ModScene => ({
  bpm: BPM,
  probeBase: Object.fromEntries(parts.map(({ probe }) => [probe, BASE])),
  modulators: parts.map(({ spec }) => spec),
  assignments: parts.map(({ spec, probe }) => ({ from: spec.key, to: { probe }, depth: DEPTH })),
});

const renderOf = (label: string, parts: readonly { spec: ModulatorSpec; probe: "A" | "B" }[]): ModRender =>
  ({ label, scene: sceneOf(parts), probes: parts.map(({ probe }) => probe), seconds: SECONDS });

const gridOf = (spec: Pick<ModRender, "startPulse"> & { scene: Pick<ModScene, "bpm"> }, ctx: ModContext) =>
  ({ rate: ctx.rate, bpm: spec.scene.bpm, startPulse: spec.startPulse ?? 0 });

interface Draw extends HeldStep {
  /** The held value as the draw: (value − base) / (depth × amount) */
  raw: number;
}

/** `probe`'s held value per step on the grid of its modulator's Sync, offset by `phaseSteps`, read as draws */
function drawsOf(render: TransportRender, spec: ModRender, probe: ProbeKey, ctx: ModContext, phaseSteps = 0): Draw[] {
  const ticks = ticksOf(render, spec, probe, ctx);
  requireMotion(ticks.map((tick) => tick.value), `probe ${probe}`);
  return drawsOfTicks(ticks, spec, probe, ctx, phaseSteps);
}

function drawsOfTicks(ticks: ReturnType<typeof ticksOf>, spec: Pick<ModRender, "startPulse" | "scene">, probe: ProbeKey, ctx: ModContext, phaseSteps = 0): Draw[] {
  const { spec: random, depth, base } = assignmentOf(spec.scene, probe);
  const scale = depth * Math.fround(random.amount!);
  return heldSteps(stepTicksOf(ticks, gridOf(spec, ctx), stepPulsesOf(random), phaseSteps)).map((step) => ({ ...step, raw: (step.value - base) / scale }));
}

const heldPart = (holds: MrStatus, draws: readonly Draw[], what: string) => {
  const unheld = draws.filter((draw) => !draw.held).map((draw) => draw.index);
  return {
    label: `${what} held`,
    verdict: condition(holds, unheld.length === 0, unheld.length === 0 ? `all ${draws.length} steps held` : `steps ${unheld.slice(0, 8).join(", ")} not held`, { unheld: unheld.length }),
  };
};

/** The shortest d in 1..maxPeriod with raw[k] === raw[k + d] for every k, or null */
function shortestPeriod(raws: readonly number[], maxPeriod: number): number | null {
  for (let d = 1; d <= maxPeriod; d++) {
    let pairs = 0, same = true;
    for (let k = 0; k + d < raws.length; k++) { pairs++; if (!Object.is(raws[k], raws[k + d])) { same = false; break; } }
    if (same && pairs > 0) return d;
  }
  return null;
}

/**
 * Distinct held values, compared bit for bit: a quantiser's levels are one computation each and land on the same f32,
 * while two continuous draws apart by a few ulp are distinct (seed 4242 draws steps 18 and 45 1.6e-6 apart, which a
 * tolerance of 4 × DRAW_TOL merged)
 */
const distinctOf = (draws: readonly Draw[]): number => new Set(draws.map((draw) => draw.value)).size;

/** Steps sharing a held value bit for bit, and the two nearest values that are not shared */
function collisionsOf(draws: readonly Draw[]): string {
  const byValue = new Map<number, number[]>();
  for (const draw of draws) byValue.set(draw.value, [...(byValue.get(draw.value) ?? []), draw.index]);
  const shared = [...byValue].filter(([, steps]) => steps.length > 1).map(([value, steps]) => `steps ${steps.join(", ")} at ${value}`);
  const sorted = [...byValue.keys()].sort((a, b) => a - b);
  let nearest = { gap: Infinity, a: NaN, b: NaN };
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i] - sorted[i - 1] < nearest.gap) nearest = { gap: sorted[i] - sorted[i - 1], a: sorted[i - 1], b: sorted[i] };
  }
  const near = Number.isFinite(nearest.gap)
    ? `nearest distinct values: steps ${byValue.get(nearest.a)!.join(", ")} and ${byValue.get(nearest.b)!.join(", ")}, ${nearest.gap.toExponential(2)} apart`
    : "one value";
  return `${shared.length > 0 ? `shared: ${shared.join("; ")}` : "no value shared"}; ${near}`;
}

// random-seed-deterministic / random-seed-changes: two modulators in one render
const SAME_SEED = renderOf("two Random modulators, both seed 4242, on A and B", [
  { spec: randomSpec("one"), probe: "A" }, { spec: randomSpec("two"), probe: "B" },
]);
const OTHER_SEED = renderOf("Random seed 4242 on A, seed 4243 on B", [
  { spec: randomSpec("one"), probe: "A" }, { spec: randomSpec("two", { seed: SEED + 1 }), probe: "B" },
]);

/**
 * The same render from two bars in: a running generator (drawing on from wherever it was started) would play its
 * first steps again there; a sequence drawn from the seed plays at each step what the render from 0 played there
 */
const SAME_SEED_LATER: ModRender = { ...SAME_SEED, label: "the same, rendered from pulse 3840 (step 16) for 1.5 s", startPulse: 3840, seconds: 1.5 };
const MIN_SHARED_STEPS = 16;

const sameSeedJudge = (holds: MrStatus) => (renders: readonly TransportRender[], ctx: ModContext): MrVerdict => {
  requireRenders("random-seed-deterministic", renders, 2);
  const [a, b] = (["A", "B"] as const).map((probe) => Float32Array.from(ticksOf(renders[0], SAME_SEED, probe, ctx), (tick) => tick.value));
  requireMotion(Array.from(b), "probe B");
  const twins = judgeIdentical(holds, a, b, { bitwise: true });
  const first = drawsOf(renders[0], SAME_SEED, "A", ctx);
  const later = drawsOf(renders[1], SAME_SEED_LATER, "A", ctx);
  const firstAt = new Map(first.map((draw) => [draw.index, draw.value]));
  const shared = later.filter((draw) => firstAt.has(draw.index));
  if (shared.length < MIN_SHARED_STEPS) throw new Error(`the renders share ${shared.length} steps, at least ${MIN_SHARED_STEPS} needed`);
  const differing = shared.filter((draw) => !Object.is(draw.value, firstAt.get(draw.index))).map((draw) => draw.index);
  return allOf(holds, [
    { label: "one seed twice", verdict: { ...twins, figure: `two modulators of seed ${SEED}, tick by tick: ${twins.figure}` } },
    heldPart(holds, first, "A from 0"),
    heldPart(holds, later, "A from 3840"),
    {
      label: "from the seed, not a running generator", verdict: condition(holds, differing.length === 0,
        differing.length === 0 ? `the render from pulse 3840 plays at each of ${shared.length} shared steps what the render from 0 played`
          : `${differing.length} of ${shared.length} shared steps differ (first at step ${differing[0]})`,
        { shared: shared.length, differing: differing.length }),
    },
  ]);
};

/** At least this share of the steps must draw differently under another seed */
const CHANGED_SHARE = 0.75;
const otherSeedJudge = (holds: MrStatus) => (renders: readonly TransportRender[], ctx: ModContext): MrVerdict => {
  requireRenders("random-seed-changes", renders, 1);
  const [a, b] = (["A", "B"] as const).map((probe) => drawsOf(renders[0], OTHER_SEED, probe, ctx));
  const bAt = new Map(b.map((draw) => [draw.index, draw.raw]));
  const shared = a.filter((draw) => bAt.has(draw.index));
  const changed = shared.filter((draw) => Math.abs(draw.raw - bAt.get(draw.index)!) > DRAW_TOL).length;
  return condition(holds, shared.length > 0 && changed >= CHANGED_SHARE * shared.length,
    `${changed} of ${shared.length} steps draw differently under seed ${SEED + 1} (at least ${CHANGED_SHARE * 100} % needed)`, { changed, steps: shared.length });
};

// random-loop-repeats / random-loop-zero-never
const LOOP = 8;
const LOOPED = renderOf(`Random on A, Loop ${LOOP}`, [{ spec: randomSpec("r", { loop: LOOP }), probe: "A" }]);
const UNLOOPED = renderOf("Random on A, Loop 0", [{ spec: randomSpec("r"), probe: "A" }]);

const loopJudge = (holds: MrStatus) => (renders: readonly TransportRender[], ctx: ModContext): MrVerdict => {
  requireRenders("random-loop-repeats", renders, 1);
  const draws = drawsOf(renders[0], LOOPED, "A", ctx);
  const raws = draws.map((draw) => draw.raw);
  if (raws.length < 3 * LOOP) throw new Error(`read ${raws.length} steps, three loops (${3 * LOOP}) needed`);
  const period = shortestPeriod(raws, LOOP);
  return allOf(holds, [
    heldPart(holds, draws, "A"),
    { label: "period", verdict: condition(holds, period === LOOP, `the ${raws.length} drawn steps repeat with period ${period ?? `none up to ${LOOP}`}, expected ${LOOP}`, { period }) },
  ]);
};

const neverJudge = (holds: MrStatus) => (renders: readonly TransportRender[], ctx: ModContext): MrVerdict => {
  requireRenders("random-loop-zero-never", renders, 1);
  const draws = drawsOf(renders[0], UNLOOPED, "A", ctx);
  const raws = draws.map((draw) => draw.raw);
  const maxPeriod = Math.floor(raws.length / 2);
  const period = shortestPeriod(raws, maxPeriod);
  return allOf(holds, [
    heldPart(holds, draws, "A"),
    { label: "never", verdict: condition(holds, period === null, period === null ? `no period up to ${maxPeriod} in ${raws.length} steps` : `the steps repeat with period ${period}`, { period }) },
  ]);
};

// random-levels-*
const levelsRender = (levels: number): ModRender => renderOf(`Random on A, Levels ${levels}`, [{ spec: randomSpec("r", { levels }), probe: "A" }]);
const LEVELS_5 = levelsRender(5);
const LEVELS_0 = levelsRender(0);
const LEVELS_1: ModRender = renderOf("Random on A at Levels 1, its Levels-0 twin on B", [
  { spec: randomSpec("one", { levels: 1 }), probe: "A" }, { spec: randomSpec("zero"), probe: "B" },
]);
/** Fewer distinct values than this and Levels 5 proves nothing */
const MIN_LEVELS_SEEN = 3;

const quantiseJudge = (holds: MrStatus) => (renders: readonly TransportRender[], ctx: ModContext): MrVerdict => {
  requireRenders("random-levels-quantise", renders, 1);
  const draws = drawsOf(renders[0], LEVELS_5, "A", ctx);
  const raws = draws.map((draw) => draw.raw);
  const seen = distinctOf(draws);
  if (seen < MIN_LEVELS_SEEN) throw new Error(`only ${seen} distinct values in ${raws.length} steps: too few to judge a quantiser`);
  return allOf(holds, [heldPart(holds, draws, "A"), { label: "levels", verdict: judgeLevels(holds, raws, 5, 4 * DRAW_TOL) }]);
};

/** A quantiser of fewer levels than steps must repeat a value (pigeonhole): every step distinct is continuous */
const continuousJudge = (holds: MrStatus) => (renders: readonly TransportRender[], ctx: ModContext): MrVerdict => {
  requireRenders("random-levels-zero-continuous", renders, 1);
  const draws = drawsOf(renders[0], LEVELS_0, "A", ctx);
  const raws = draws.map((draw) => draw.raw);
  const distinct = distinctOf(draws);
  return allOf(holds, [
    heldPart(holds, draws, "A"),
    {
      label: "continuous", verdict: condition(holds, distinct === raws.length,
        `${distinct} distinct values (bit for bit) in ${raws.length} steps (a quantiser of fewer than ${raws.length} levels repeats one); ${collisionsOf(draws)}`,
        { distinct, steps: raws.length }),
    },
  ]);
};

const oneLevelJudge = (holds: MrStatus) => (renders: readonly TransportRender[], ctx: ModContext): MrVerdict => {
  requireRenders("random-levels-one", renders, 1);
  // B (Levels 0, the same seed) proves the modulator reaches the probes; A's claim is stillness, so A need not move
  requireMotion(ticksOf(renders[0], LEVELS_1, "B", ctx).map((tick) => tick.value), "probe B (Levels 0)");
  const draws = drawsOfTicks(ticksOf(renders[0], LEVELS_1, "A", ctx), LEVELS_1, "A", ctx);
  const distinct = distinctOf(draws);
  // a lost assignment holds A at its base, which is one value too: the one value must be the modulator's
  const atBase = draws.filter((draw) => Math.abs(draw.raw) <= DRAW_TOL).length;
  return allOf(holds, [
    {
      label: "one value", verdict: condition(holds, distinct === 1,
        `Levels 1 on A: ${distinct} distinct values (bit for bit) in ${draws.length} steps, one expected; ${collisionsOf(draws)}`, { distinct, steps: draws.length }),
    },
    {
      label: "connected", verdict: condition(holds, atBase === 0,
        atBase === 0 ? "no step of A sits at its unmodulated base" : `${atBase} of ${draws.length} steps of A sit at its unmodulated base ${BASE}: nothing reaches A there (or its one level is the centre)`,
        { atBase }),
    },
  ]);
};

// random-smooth-glides: Smooth 1 on A, its Smooth-0 twin (the same seed) on B gives the steps' values
const SMOOTH = renderOf("Random Smooth 1 on A, its Smooth-0 twin on B", [
  { spec: randomSpec("glide", { smooth: 1 }), probe: "A" }, { spec: randomSpec("hard"), probe: "B" },
]);

const smoothJudge = (holds: MrStatus) => (renders: readonly TransportRender[], ctx: ModContext): MrVerdict => {
  requireRenders("random-smooth-glides", renders, 1);
  const b = drawsOf(renders[0], SMOOTH, "B", ctx);
  const at = new Map(b.map((draw) => [draw.index, draw.value]));
  const ticks = ticksOf(renders[0], SMOOTH, "A", ctx);
  requireMotion(ticks.map((tick) => tick.value), "probe A");
  const placed = stepTicksOf(ticks, gridOf(SMOOTH, ctx), stepPulsesOf(SMOOTH.scene.modulators[0]), 0);
  return allOf(holds, [
    heldPart(holds, b, "B (Smooth 0)"),
    { label: "glide", verdict: judgeGlide(holds, placed, 1, (index) => at.get(index - 1), (index) => at.get(index), MOTION_FLOOR) },
  ]);
};

// random-phase: Loop 8, Phase 0.25 on A against Phase 0 on B
const PHASE_SHIFT_STEPS = 0.25 * LOOP;
const PHASE = renderOf("Random Loop 8: Phase 0.25 on A, Phase 0 on B, the same seed", [
  { spec: randomSpec("shifted", { loop: LOOP, phase: 0.25 }), probe: "A" }, { spec: randomSpec("plain", { loop: LOOP }), probe: "B" },
]);
const MIN_PHASE_STEPS = 16;

/** Grid offsets (in steps) the figure tries when A does not hold on the claim's grid: every 1/32 of a step */
const OFFSET_SCAN = 32;

/**
 * Where A is held and on B's sequence, if anywhere: the first grid offset c (j/32 of a step) on which every step of A
 * is held, and the shift s (0..Loop−1) with A's step k on that grid playing B's step k + s. For the figure only.
 */
function engineReading(render: TransportRender, ctx: ModContext, bAt: ReadonlyMap<number, number>): string {
  const ticks = ticksOf(render, PHASE, "A", ctx);
  for (let j = 0; j < OFFSET_SCAN; j++) {
    const c = j / OFFSET_SCAN;
    const a = drawsOfTicks(ticks, PHASE, "A", ctx, c);
    if (a.some((draw) => !draw.held)) continue;
    for (let shift = 0; shift < LOOP; shift++) {
      const pairs = a.filter((draw) => bAt.has(draw.index + shift));
      if (pairs.length >= MIN_PHASE_STEPS && pairs.every((draw) => Object.is(draw.raw, bAt.get(draw.index + shift)))) {
        return `A is held on the grid offset ${c} step and plays at its step k what B plays at step k + ${shift} (${pairs.length} steps): moved ${c + shift} steps against B`;
      }
    }
    return `A is held on the grid offset ${c} step but plays no shift of B's sequence`;
  }
  return `A is held on no grid offset by a multiple of 1/${OFFSET_SCAN} step`;
}

/**
 * The claim's arithmetic: Phase offsets where the shape starts; a Loop-8 sequence's shape is its 8 steps, so Phase 0.25
 * is 0.25 × 8 = 2 whole steps: A keeps B's step grid (2 is whole), held on it, and plays at step k what B plays at k + 2.
 * A is read on the unshifted grid because the claim puts its boundaries there; when it does not hold, the figure scans
 * for the grid and shift the engine does use.
 */
const phaseJudge = (holds: MrStatus) => (renders: readonly TransportRender[], ctx: ModContext): MrVerdict => {
  requireRenders("random-phase", renders, 1);
  const a = drawsOf(renders[0], PHASE, "A", ctx);
  const b = drawsOf(renders[0], PHASE, "B", ctx);
  const bAt = new Map(b.map((draw) => [draw.index, draw.raw]));
  const pairs = a.filter((draw) => bAt.has(draw.index + PHASE_SHIFT_STEPS));
  if (pairs.length < MIN_PHASE_STEPS) throw new Error(`${pairs.length} steps of A have a twin step on B, at least ${MIN_PHASE_STEPS} needed`);
  const off = pairs.filter((draw) => !Object.is(draw.raw, bAt.get(draw.index + PHASE_SHIFT_STEPS))).map((draw) => draw.index);
  const ok = off.length === 0 && a.every((draw) => draw.held);
  return allOf(holds, [
    heldPart(holds, a, "A on B's grid"),
    heldPart(holds, b, "B"),
    {
      label: "shifted", verdict: condition(holds, off.length === 0,
        off.length === 0 ? `A plays at step k what B plays at step k + ${PHASE_SHIFT_STEPS}, at ${pairs.length} steps`
          : `${off.length} of ${pairs.length} steps of A differ from B ${PHASE_SHIFT_STEPS} steps on (first at step ${off[0]})`,
        { pairs: pairs.length, off: off.length }),
    },
    ...(ok ? [] : [{ label: "instead", verdict: condition(holds, false, engineReading(renders[0], ctx, bAt)) }]),
  ]);
};

// random-bias-focus: Bias 0.3 and Focus 0.5 on A, the same seed and Bias at Focus 0 on B
const BIAS = 0.3;
const FOCUS = renderOf("Random Bias 0.3: Focus 0.5 on A, Focus 0 on B, the same seed", [
  { spec: randomSpec("focused", { bias: BIAS, focus: 0.5 }), probe: "A" }, { spec: randomSpec("loose", { bias: BIAS }), probe: "B" },
]);
/** At least this share of the steps must be pulled in by a motion floor */
const PULLED_SHARE = 0.5;

const sameBytes = (a: ArrayLike<number>, b: ArrayLike<number>): boolean => a.length === b.length && Array.from(a).every((x, i) => x === b[i]);

const focusCheck = (holds: MrStatus) => (io: ModGraphIO): Promise<MrVerdict> =>
  io.withScene(FOCUS.scene, async (copy, rig, applied) => {
    const render = await io.render(copy, rig, FOCUS.probes, FOCUS.seconds ?? SECONDS);
    const ctx = { rate: io.rate };
    const draws = new Map(FOCUS.probes.map((probe) => [probe, drawsOf(render, FOCUS, probe, ctx)]));
    const mirrorParts = FOCUS.probes.map((probe) => {
      const { spec } = assignmentOf(FOCUS.scene, probe);
      const uuid = applied.modulators.get(spec.key);
      const adapter = copy.api.modulation.adapters().find((candidate) => uuid !== undefined && sameBytes(candidate.box.address.uuid, uuid));
      if (adapter === undefined || adapter.box.name !== "RandomModulatorBox") throw new Error(`no Random adapter for "${spec.key}" on the copy`);
      const mirror = adapter as unknown as RandomModulatorBoxAdapter;
      const own = draws.get(probe)!;
      const verdict = judgeSeries(holds, own.map((draw) => draw.raw), own.map((draw) => mirror.draw(draw.index)), 4 * DRAW_TOL);
      return { label: `${probe} against draw()`, verdict };
    });
    const a = draws.get("A")!, bAt = new Map(draws.get("B")!.map((draw) => [draw.index, draw.raw]));
    const pairs = a.filter((draw) => bAt.has(draw.index));
    const crossed = pairs.filter((draw) => (draw.raw - BIAS) * (bAt.get(draw.index)! - BIAS) < 0).length;
    const farther = pairs.filter((draw) => Math.abs(draw.raw - BIAS) > Math.abs(bAt.get(draw.index)! - BIAS) + 4 * DRAW_TOL).length;
    const pulled = pairs.filter((draw) => Math.abs(bAt.get(draw.index)! - BIAS) - Math.abs(draw.raw - BIAS) > MOTION_FLOOR).length;
    return allOf(holds, [
      ...mirrorParts,
      ...[...draws].map(([probe, own]) => heldPart(holds, own, probe)),
      {
        label: "towards the bias", verdict: condition(holds, pairs.length > 0 && crossed === 0 && farther === 0 && pulled >= PULLED_SHARE * pairs.length,
          `of ${pairs.length} steps, Focus 0.5 pulls ${pulled} towards Bias ${BIAS} by more than ${MOTION_FLOOR}; ${farther} farther, ${crossed} across it`,
          { steps: pairs.length, pulled, farther, crossed }),
      },
    ]);
  });

// macro-no-time-base: a stored Macro on A, an automated one on B (held, ramped, held)
const MACRO_VALUE = 0.8;
const MACRO_LANE = [{ pulse: 0, value: 0.25 }, { pulse: 1280, value: 0.25 }, { pulse: 2560, value: 0.75 }];
const MACRO: ModRender = {
  label: "a Macro stored at 0.8 on A; a Macro automated 0.25, ramped to 0.75 over pulses 1280..2560, on B; 1 s",
  scene: {
    bpm: BPM, probeBase: { A: BASE, B: BASE },
    modulators: [
      { key: "still", kind: "macro", settings: { value: MACRO_VALUE }, bipolar: true, amount: 1 },
      { key: "moved", kind: "macro", settings: {}, bipolar: true, amount: 1 },
    ],
    assignments: [{ from: "still", to: { probe: "A" }, depth: DEPTH }, { from: "moved", to: { probe: "B" }, depth: DEPTH }],
    lanes: [{ target: { modulator: { key: "moved", field: "value" } }, points: MACRO_LANE }],
  },
  probes: ["A", "B"],
};
/** A Macro at value v sends 2v − 1 bipolar (§4: the centre is zero), times depth */
const macroOut = (v: number): number => BASE + Math.fround(DEPTH) * (2 * v - 1);

const macroJudge = (holds: MrStatus) => (renders: readonly TransportRender[], ctx: ModContext): MrVerdict => {
  requireRenders("macro-no-time-base", renders, 1);
  const a = ticksOf(renders[0], MACRO, "A", ctx).map((tick) => tick.value);
  const bTicks = ticksOf(renders[0], MACRO, "B", ctx);
  const b = bTicks.map((tick) => tick.value);
  requireMotion(b, "probe B (automated)");
  const grid = gridOf(MACRO, ctx);
  // the lane read at the start of the tick's quantum, where the engine refreshes a modulator's own parameters
  // (crates/engine/src/lib.rs:2772); the reading at the tick itself goes in the figure only
  const atQuantum = bTicks.map((tick) => macroOut(laneValueAt(MACRO_LANE, pulseOfFrame(grid, modelTimeOfTick(tick.frame)))));
  const atTick = bTicks.map((tick) => macroOut(laneValueAt(MACRO_LANE, tick.pulse)));
  const moved = judgeSeries(holds, b, atQuantum, MODEL_TOL);
  const ifAtTick = judgeSeries(holds, b, atTick, MODEL_TOL);
  return allOf(holds, [
    { label: "A still", verdict: judgeConstant(holds, a, 0) },
    { label: "A at its value", verdict: judgeSeries(holds, a, a.map(() => macroOut(Math.fround(MACRO_VALUE))), MODEL_TOL) },
    { label: "B on its lane", verdict: { ...moved, figure: `${moved.figure} (the lane at the tick instead: worst ${ifAtTick.values.worstError})` } },
  ]);
};

export const RANDOM_ROWS: readonly ModAnyRow[] = [
  renderRow({
    id: "random-seed-deterministic", family: "random", label: "The same seed gives the same sequence",
    claim: `${RANDOM_CLAIM}" (two modulators of one seed, tick by tick, bit for bit)`,
    authority: "manual", renders: [SAME_SEED, SAME_SEED_LATER], judge: sameSeedJudge,
  }),
  renderRow({
    id: "random-seed-changes", family: "random", label: "Another seed gives another sequence",
    claim: `manual §8: "Reseed picks a new one." (seeds 4242 and 4243: at least ${CHANGED_SHARE * 100} % of the steps draw differently)`,
    authority: "manual", renders: [OTHER_SEED], judge: otherSeedJudge,
  }),
  renderRow({
    id: "random-loop-repeats", family: "random", label: "Loop 8 repeats after 8 steps",
    claim: `${LOOP_CLAIM} (Loop ${LOOP}: the held steps repeat with period ${LOOP} and no shorter one, over six loops)`,
    authority: "manual", renders: [LOOPED], judge: loopJudge,
  }),
  renderRow({
    id: "random-loop-zero-never", family: "random", label: "Loop 0 never repeats",
    claim: `${LOOP_CLAIM} (Loop 0: no period up to half the 48 steps)`,
    authority: "manual", renders: [UNLOOPED], judge: neverJudge,
  }),
  renderRow({
    id: "random-levels-quantise", family: "random", label: "Levels 5 gives at most five values on an even grid",
    claim: `${LEVELS_CLAIM} (Levels 5: at most five distinct draws, each on −1 + k · 2/4)`,
    authority: "manual", renders: [LEVELS_5], judge: quantiseJudge,
  }),
  renderRow({
    id: "random-levels-zero-continuous", family: "random", label: "Levels 0 stays continuous",
    claim: `${LEVELS_CLAIM} (Levels 0: all 48 steps distinct, which no quantiser of fewer than 48 levels gives)`,
    authority: "manual", renders: [LEVELS_0], judge: continuousJudge,
  }),
  renderRow({
    id: "random-levels-one", family: "random", label: "Levels 1 gives one value",
    claim: `${LEVELS_CLAIM} (Levels 1: "that many values" is one, and not A's unmodulated base; its Levels-0 twin on B must move)`,
    authority: "manual", renders: [LEVELS_1], judge: oneLevelJudge,
  }),
  renderRow({
    id: "random-smooth-glides", family: "random", label: "Smooth glides between steps as on Steps",
    claim: "manual §8: \"Smooth glides between steps, exactly as on the Steps modulator\" (Smooth 1 against its Smooth-0 twin: the Steps rows' glide reader, from each step's draw to the next over the whole step)",
    authority: "manual", renders: [SMOOTH], judge: smoothJudge,
  }),
  renderRow({
    id: "random-phase", family: "random", label: "Phase offsets where the loop starts",
    claim: `manual §5: "Phase offsets where the shape starts." (a Loop-${LOOP} sequence's shape is its ${LOOP} steps, as a Steps pattern's: Phase 0.25 starts it ${PHASE_SHIFT_STEPS} steps in)`,
    authority: "manual", renders: [PHASE], judge: phaseJudge,
  }),
  graphRow({
    id: "random-bias-focus", family: "random", label: "Focus pulls the draws towards Bias, as the SDK's mirror says",
    claim: "source: packages/studio/adapters/src/modulation/RandomModulatorBoxAdapter.ts:23 `draw` (its private `focus`, :49, the engine's WASM-contract twin, crates/engine/src/modulation.rs:169) — judged against the SDK's TypeScript mirror, not a spec; plus the property: Focus 0.5 never pushes a draw away from Bias 0.3 or across it",
    authority: "source", check: focusCheck,
  }),
  renderRow({
    id: "macro-no-time-base", family: "random", label: "A Macro moves only when its value moves",
    claim: "manual §9: \"A plain fader with no time base. It moves only when you move it\" (a stored Macro holds still over a playing second; an automated one follows its lane, flat where the lane is flat)",
    authority: "manual", renders: [MACRO], judge: macroJudge,
  }),
];
