// Plain Node must load this file: no SDK value imports.
/**
 * Positive controls: each renders a real scene through the engine and reads it with the same reader a real row uses,
 * with the expectation or the scene broken on purpose (a wrong period, sign, landmark, seed, stillness, depth, order).
 * A control is OK when it reads `differs`: the reader can fail on an engine render. Each figure names what it broke.
 */
import type { MrStatus, MrVerdict } from "../mixerRoutingJudges";
import { judgeIdentical, requireMotion } from "../modulationJudges";
import type { ModScene, ModulatorSpec } from "../modulationScene";
import type { TransportRender } from "../modulationTransport";
import { fitProbe, lfoSpec, requireRenders } from "./fit";
import { LFO_SHAPE, RATE } from "./model";
import { randomSpec, SEED } from "./random";
import { stemOf, ticksOf } from "./read";
import { fitSteps, stepsSpec } from "./steps";
import { STEP_DIRECTION } from "./stepModel";
import { invertsJudgeOf, NOTHING_RENDERS } from "./sum";
import { heldAfterStopJudge, MACRO, macroHeldValue } from "./transport";
import { renderRow, type ModAnyRow, type ModContext, type ModRender } from "./types";

const BPM = 240;
const BASE = 0.5;
const DEPTH = 0.4;

const onA = (label: string, modulator: ModulatorSpec, extra: Partial<ModRender> = {}): ModRender => ({
  label,
  scene: { bpm: BPM, probeBase: { A: BASE }, modulators: [modulator], assignments: [{ from: modulator.key, to: { probe: "A" }, depth: DEPTH }] },
  probes: ["A"],
  ...extra,
});

/** `spec` with its scene changed: the expectation a control judges against, never rendered */
const judgedAs = (spec: ModRender, label: string, change: (scene: ModScene) => void): ModRender => {
  const scene = structuredClone(spec.scene);
  change(scene);
  return { ...spec, label, scene };
};

const modulatorOf = (scene: ModScene, key: string): ModulatorSpec => {
  const spec = scene.modulators.find((candidate) => candidate.key === key);
  if (spec === undefined) throw new Error(`no modulator ${key}`);
  return spec;
};

/** One render fitted to the model of another scene (the `sync-rate-period` / shape rows' reader) */
const fitAgainst = (rendered: ModRender, judged: ModRender, what: string) => (holds: MrStatus) =>
  (renders: readonly TransportRender[], ctx: ModContext): MrVerdict => {
    requireRenders(rendered.label, renders, 1);
    const verdict = fitProbe(holds, renders[0], judged, "A", ctx).verdict;
    return { ...verdict, figure: `${what}: ${verdict.figure}` };
  };

// control-wrong-period
const PERIOD = onA("sine 1/4 on A at 240 bpm", lfoSpec("lfo"));
const PERIOD_JUDGED = judgedAs(PERIOD, "the same judged as Sync 1/8", (scene) => { modulatorOf(scene, "lfo").settings.rateSync = RATE.eighth; });

// control-wrong-sign: B at the same sign as A, read by the negative-depth mirror reader
const SIGN = {
  label: "Saw ↑ 1/4 at depth +0.3 on A and +0.3 on B, both at 0.5",
  scene: {
    bpm: BPM, probeBase: { A: BASE, B: BASE }, modulators: [lfoSpec("saw", { shape: LFO_SHAPE.sawUp })],
    assignments: [{ from: "saw", to: { probe: "A" }, depth: 0.3 }, { from: "saw", to: { probe: "B" }, depth: 0.3 }],
  },
  probes: ["A", "B"],
} satisfies ModRender;
const signJudge = (holds: MrStatus) => {
  const inner = invertsJudgeOf(SIGN, BASE)(holds);
  return (renders: readonly TransportRender[], ctx: ModContext): MrVerdict => {
    const verdict = inner(renders, ctx);
    return { ...verdict, figure: `B rendered at depth +0.3, judged as the −0.3 mirror of A: ${verdict.figure}` };
  };
};

// control-wrong-landmark: a Phase-0 sine (0 rising at the start) judged as starting at its peak
const LANDMARK = onA("sine 1/4 on A, Phase 0", lfoSpec("lfo"));
const LANDMARK_JUDGED = judgedAs(LANDMARK, "the same judged at Phase 0.25", (scene) => { modulatorOf(scene, "lfo").settings.phase = 0.25; });

// control-different-seed-identical: the identity reader of random-seed-deterministic on two seeds
const SEEDS: ModRender = {
  label: `Random seed ${SEED} on A, seed ${SEED + 1} on B`,
  scene: {
    bpm: BPM, probeBase: { A: BASE, B: BASE }, modulators: [randomSpec("one"), randomSpec("two", { seed: SEED + 1 })],
    assignments: [{ from: "one", to: { probe: "A" }, depth: DEPTH }, { from: "two", to: { probe: "B" }, depth: DEPTH }],
  },
  probes: ["A", "B"],
  seconds: 3,
};
const seedJudge = (holds: MrStatus) => (renders: readonly TransportRender[], ctx: ModContext): MrVerdict => {
  requireRenders(SEEDS.label, renders, 1);
  const [a, b] = (["A", "B"] as const).map((probe) => Float32Array.from(ticksOf(renders[0], SEEDS, probe, ctx), (tick) => tick.value));
  requireMotion(Array.from(b), "probe B");
  const verdict = judgeIdentical(holds, a, b, { bitwise: true });
  return { ...verdict, figure: `seeds ${SEED} and ${SEED + 1} judged as one seed, tick by tick: ${verdict.figure}` };
};

// control-still-probe-moving: macro-holds-while-stopped's own reader on its own script, with an LFO added on A that
// keeps running while stopped, so A moves after the stop
const MOVING: ModRender = {
  ...MACRO,
  label: "the macro-holds-while-stopped script with a 1/4 sine at depth 0.1 also on A (it runs while stopped)",
  scene: {
    ...MACRO.scene,
    modulators: [...MACRO.scene.modulators, lfoSpec("lfo")],
    assignments: [...MACRO.scene.assignments, { from: "lfo", to: { probe: "A" }, depth: 0.1 }],
  },
};
const stillJudge = heldAfterStopJudge(MOVING, macroHeldValue(), "A, moved by an LFO that runs while stopped, judged still");

// control-depth-zero-enabled: S with an enabled assignment at depth 0 (sum 0.0, not NaN), read by the bit-identity
// reader of nothing-contributes-bit-identical against the moving depth-0.25 render; the depth-0 render against no
// assignment is reported beside it, the same reader, to say whether S tells a zero sum from no sum at all
const [S_NONE, , S_ON] = NOTHING_RENDERS;
const S_ZERO = judgedAs(S_ON, "S, sine 1/4 assigned at depth 0, enabled", (scene) => { scene.assignments[0].depth = 0; });
const DEPTH_ZERO_RENDERS: readonly ModRender[] = [S_NONE, S_ZERO, S_ON];
const depthZeroJudge = (holds: MrStatus) => (renders: readonly TransportRender[]): MrVerdict => {
  requireRenders("control-depth-zero-enabled", renders, 3);
  const [none, zero, on] = renders.map((r, i) => stemOf(r, DEPTH_ZERO_RENDERS[i].probes, "S"));
  requireMotion(Array.from(on), "S with the assignment enabled at depth 0.25");
  const moving = judgeIdentical(holds, zero, on, { allowStill: true, bitwise: true });
  const base = judgeIdentical(holds, none, zero, { allowStill: true, bitwise: true });
  const identical = base.status === holds;
  return {
    status: moving.status,
    figure: `depth 0 enabled judged as moving like depth 0.25: ${moving.figure}; depth 0 enabled against no assignment: ${base.figure}`,
    values: { ...moving.values, depthZeroBitIdentical: identical ? 1 : 0, depthZeroFirstDifference: base.values.worstIndex ?? null },
  };
};

// control-steps-order-wrong: the Forward render fitted to the Backward order
const ORDER: ModRender = {
  label: "8 steps Forward on A",
  scene: {
    bpm: BPM, probeBase: { A: BASE }, modulators: [stepsSpec("steps", { direction: STEP_DIRECTION.forward })],
    assignments: [{ from: "steps", to: { probe: "A" }, depth: DEPTH }],
  },
  probes: ["A"],
  seconds: 2,
};
const ORDER_JUDGED = judgedAs(ORDER, "the same judged as Backward", (scene) => { modulatorOf(scene, "steps").settings.direction = STEP_DIRECTION.backward; });
const orderJudge = (holds: MrStatus) => (renders: readonly TransportRender[], ctx: ModContext): MrVerdict => {
  requireRenders(ORDER.label, renders, 1);
  const verdict = fitSteps(holds, renders[0], ORDER_JUDGED, "A", ctx);
  return { ...verdict, figure: `rendered Forward, judged as Backward: ${verdict.figure}` };
};

const controlRow = (spec: Omit<Parameters<typeof renderRow>[0], "family">) => renderRow({ ...spec, family: "control" });

export const CONTROL_ROWS: readonly ModAnyRow[] = [
  controlRow({
    id: "control-wrong-period", label: "Control: a 1/4 sine judged as 1/8",
    claim: "control: the sync-rate-period reader (every tick on the model) on a 1/4 sine judged against Sync 1/8 must read differs",
    authority: "manual", renders: [PERIOD], judge: fitAgainst(PERIOD, PERIOD_JUDGED, "rendered at Sync 1/4, judged against Sync 1/8"),
  }),
  controlRow({
    id: "control-wrong-sign", label: "Control: two equal depths judged as mirrored",
    claim: "control: the negative-depth-inverts reader (A + B at twice the base) on B at +0.3 instead of −0.3 must read differs",
    authority: "manual", renders: [SIGN], judge: signJudge,
  }),
  controlRow({
    id: "control-wrong-landmark", label: "Control: a sine starting at 0 judged as starting at its peak",
    claim: "control: the shape reader (every tick on the model) on a Phase-0 sine judged as Phase 0.25 must read differs",
    authority: "manual", renders: [LANDMARK],
    judge: fitAgainst(LANDMARK, LANDMARK_JUDGED, "rendered at Phase 0 (0 rising at the start), judged as starting at its peak (Phase 0.25)"),
  }),
  controlRow({
    id: "control-different-seed-identical", label: "Control: two seeds judged as one",
    claim: `control: the random-seed-deterministic identity reader (tick by tick, bit for bit) on seeds ${SEED} and ${SEED + 1} must read differs`,
    authority: "manual", renders: [SEEDS], judge: seedJudge,
  }),
  controlRow({
    id: "control-still-probe-moving", label: "Control: an LFO-moved probe judged still after the stop",
    claim: "control: the macro-holds-while-stopped reader (still within 2.4e-7 and at the stopped position's value) on its own script with a 1/4 sine also on A, which keeps moving A after the stop, must read differs",
    authority: "manual", renders: [MOVING], judge: stillJudge,
  }),
  controlRow({
    id: "control-depth-zero-enabled", label: "Control: depth 0 enabled judged as moving like depth 0.25",
    claim: "control: the nothing-contributes-bit-identical reader (frame for frame, by bit pattern) on S with an enabled assignment at depth 0 judged against depth 0.25 must read differs; the depth-0 render against no assignment is reported (source: crates/engine/src/modulation.rs:482, a zero sum takes the modulated path)",
    authority: "source", renders: DEPTH_ZERO_RENDERS, judge: depthZeroJudge,
  }),
  controlRow({
    id: "control-steps-order-wrong", label: "Control: Forward steps judged as Backward",
    claim: "control: the Steps Mode reader (every tick on the step model) on Forward judged as Backward must read differs",
    authority: "manual", renders: [ORDER], judge: orderJudge,
  }),
];
