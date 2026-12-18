// Plain Node must load this file: no SDK value imports (the Steps adapter is read structurally, its type only).
/**
 * Steps (manual §4, §5, §7). A Steps modulator at 1/16 (240 pulses a step) at 240 bpm, an 8-step pattern of distinct
 * values so the order is readable, depth 0.4 on A (base 0.5, bipolar) or B (base 0.3, unipolar). The rows with a
 * fixed order are fitted at every update tick to the step model (`stepModel.ts`); Smooth is judged by property (the
 * manual names no curve); Random by the steps it plays: read cycle by cycle, at least one must repeat a
 * step (each position picks its own), not in a fixed Mode's order nor one order every cycle, and a later render must play what the first played at the same
 * position. The `emitted` row checks the engine against the SDK's own TypeScript mirror of a step's output.
 */
import type { StepsModulatorBoxAdapter } from "@opendaw/studio-adapters";
import type { MrStatus, MrVerdict } from "../mixerRoutingJudges";
import { judgeSeries, MOTION_FLOOR, requireFinite, requireMotion } from "../modulationJudges";
import type { ModScene, ModulatorSpec, ProbeKey } from "../modulationScene";
import type { TransportRender } from "../modulationTransport";
import { allOf, condition, requireRenders } from "./fit";
import { MODEL_TOL, RATE } from "./model";
import { ticksOf } from "./read";
import {
  assignmentOf, emittedOf, heldSteps, judgeGlide, STEP_DIRECTION, stepOrder, stepPulsesOf, stepsModel, stepTicksOf,
} from "./stepModel";
import { graphRow, renderRow, type ModAnyRow, type ModContext, type ModGraphIO, type ModRender } from "./types";

const BPM = 240;
const BASE = 0.5;
const UNIPOLAR_BASE = 0.3;
const DEPTH = 0.4;
/** Eight distinct step values */
export const PATTERN: readonly number[] = [0.1, 0.85, 0.3, 0.65, 0.2, 0.95, 0.45, 0.7];
const COUNT = PATTERN.length;
/** Two seconds at 240 bpm: 32 steps of 1/16, four 8-step cycles */
const SECONDS = 2;

const STEPS_CLAIM = "manual §7: \"Mode folds the step order: Forward, Backward, Ping-Pong, Alternate or Random\"";
const PICK_CLAIM = "manual §7: \"Random picks a step at random for every position, so a step can repeat within a cycle and another can be left out.\"";
const REPLAY_CLAIM = "manual §7: \"The pick depends only on the position, so it replays identically.\"";
const SMOOTH_CLAIM = "manual §7: \"Smooth is the fraction of a step spent gliding from the previous one, so 0 steps hard and 1 ramps the whole way\"";

export function stepsSpec(key: string, settings: Partial<Record<"count" | "rateSync" | "phase" | "smooth" | "direction", number>> = {},
  bipolar = true): ModulatorSpec {
  return {
    key, kind: "steps", bipolar, amount: 1, steps: [...PATTERN],
    settings: { count: COUNT, rateSync: RATE.sixteenth, rateAbsolute: 0, phase: 0, smooth: 0, direction: STEP_DIRECTION.forward, ...settings },
  };
}

const sceneOf = (parts: readonly { spec: ModulatorSpec; probe: "A" | "B" }[]): ModScene => ({
  bpm: BPM,
  probeBase: Object.fromEntries(parts.map(({ spec, probe }) => [probe, spec.bipolar === false ? UNIPOLAR_BASE : BASE])),
  modulators: parts.map(({ spec }) => spec),
  assignments: parts.map(({ spec, probe }) => ({ from: spec.key, to: { probe }, depth: DEPTH })),
});

const renderOf = (label: string, parts: readonly { spec: ModulatorSpec; probe: "A" | "B" }[], extra: Partial<ModRender> = {}): ModRender =>
  ({ label, scene: sceneOf(parts), probes: parts.map(({ probe }) => probe), seconds: SECONDS, ...extra });

const gridOf = (spec: ModRender, ctx: ModContext) => ({ rate: ctx.rate, bpm: spec.scene.bpm, startPulse: spec.startPulse ?? 0 });

/** `probe`'s ticks fitted to the Smooth-0 step model, the ticks whose quantum starts on a step edge left out */
export function fitSteps(holds: MrStatus, render: TransportRender, spec: ModRender, probe: ProbeKey, ctx: ModContext): MrVerdict {
  const ticks = ticksOf(render, spec, probe, ctx);
  const model = stepsModel(spec.scene, probe, ticks, gridOf(spec, ctx));
  const got: number[] = [], expected: number[] = [];
  ticks.forEach((tick, i) => { if (!model[i].ambiguous) { got.push(tick.value); expected.push(model[i].value); } });
  requireFinite(got, `probe ${probe}`);
  if (got.length < ticks.length / 2) throw new Error(`probe ${probe}: only ${got.length} of ${ticks.length} ticks are off a step edge`);
  requireMotion(got, `probe ${probe}`);
  const verdict = judgeSeries(holds, got, expected, MODEL_TOL);
  return { ...verdict, figure: `${probe}: ${verdict.figure}${got.length < ticks.length ? ` (${ticks.length - got.length} ticks on a step edge left out)` : ""}` };
}

const fitRow = (spec: ModRender) => (holds: MrStatus) => (renders: readonly TransportRender[], ctx: ModContext): MrVerdict => {
  requireRenders(spec.label, renders, 1);
  return allOf(holds, spec.probes.map((probe) => ({ label: probe, verdict: fitSteps(holds, renders[0], spec, probe, ctx) })));
};

// steps-values (and its source twin): A bipolar, B unipolar, the same pattern forward
const VALUES = renderOf("8 steps at 1/16: A bipolar at 0.5, B unipolar at 0.3", [
  { spec: stepsSpec("bi"), probe: "A" }, { spec: stepsSpec("uni", {}, false), probe: "B" },
]);

/** The modulator adapters on a copy, matched to the scene's keys by their box's uuid */
const sameBytes = (a: ArrayLike<number>, b: ArrayLike<number>): boolean => a.length === b.length && Array.from(a).every((x, i) => x === b[i]);

const emittedCheck = (holds: MrStatus) => (io: ModGraphIO): Promise<MrVerdict> =>
  io.withScene(VALUES.scene, async (copy, rig, applied) => {
    const render = await io.render(copy, rig, VALUES.probes, VALUES.seconds ?? SECONDS);
    const ctx = { rate: io.rate };
    return allOf(holds, VALUES.probes.map((probe) => {
      const { spec, depth, base } = assignmentOf(VALUES.scene, probe);
      const uuid = applied.modulators.get(spec.key);
      const adapter = copy.api.modulation.adapters().find((candidate) => uuid !== undefined && sameBytes(candidate.box.address.uuid, uuid));
      if (adapter === undefined || adapter.box.name !== "StepsModulatorBox") throw new Error(`no Steps adapter for "${spec.key}" on the copy`);
      const mirror = adapter as unknown as StepsModulatorBoxAdapter;
      const ticks = ticksOf(render, VALUES, probe, ctx);
      const placed = stepTicksOf(ticks, gridOf(VALUES, ctx), stepPulsesOf(spec), 0);
      const got: number[] = [], expected: number[] = [];
      for (const { tick, index, ambiguous } of placed) {
        if (ambiguous) continue;
        got.push(tick.value);
        expected.push(base + depth * Math.fround(spec.amount!) * mirror.emitted(mirror.steps[stepOrder(STEP_DIRECTION.forward, index, COUNT)].getValue()));
      }
      requireMotion(got, `probe ${probe}`);
      const verdict = judgeSeries(holds, got, expected, MODEL_TOL);
      return { label: probe, verdict: { ...verdict, figure: `against emitted(stored): ${verdict.figure}` } };
    }));
  });

// steps-rate-is-one-step: the same Sync, 8 steps on A and 5 on B
const RATE_ONE_STEP = renderOf("1/16 on A with 8 steps and on B with 5", [
  { spec: stepsSpec("eight"), probe: "A" }, { spec: stepsSpec("five", { count: 5 }), probe: "B" },
]);

// steps-smooth-*: the pattern forward on A
const smoothRender = (smooth: number) => renderOf(`8 steps forward on A, Smooth ${smooth}`, [{ spec: stepsSpec("s", { smooth }), probe: "A" }]);
const SMOOTH_0 = smoothRender(0);
const SMOOTH_1 = smoothRender(1);
const SMOOTH_HALF = smoothRender(0.5);

const glideJudge = (spec: ModRender, smooth: number) => (holds: MrStatus) => (renders: readonly TransportRender[], ctx: ModContext): MrVerdict => {
  requireRenders(spec.label, renders, 1);
  const ticks = ticksOf(renders[0], spec, "A", ctx);
  requireMotion(ticks.map((tick) => tick.value), "probe A");
  const { spec: steps, depth, base } = assignmentOf(spec.scene, "A");
  const value = (index: number) =>
    base + depth * Math.fround(steps.amount!) * emittedOf(Math.fround(PATTERN[stepOrder(STEP_DIRECTION.forward, index, COUNT)]), steps.bipolar!);
  const placed = stepTicksOf(ticks, gridOf(spec, ctx), stepPulsesOf(steps), 0);
  return judgeGlide(holds, placed, smooth, (index) => value(index - 1), value, MOTION_FLOOR);
};

// one row per Mode with a fixed order
const modeRender = (name: string, direction: number) => renderOf(`8 steps ${name} on A`, [{ spec: stepsSpec("m", { direction }), probe: "A" }]);
const modeRow = (id: string, name: string, direction: number, rule: string) => {
  const spec = modeRender(name, direction);
  return renderRow({
    id, family: "steps", label: `Mode ${name} plays ${rule}`,
    claim: `${STEPS_CLAIM} (${name}: ${rule}; every tick on the step that order plays)`,
    authority: "manual", renders: [spec], judge: fitRow(spec),
  });
};

// steps-random-picks-per-position / -replays: Random on A
const RANDOM_SECONDS = 3;
const RANDOM = renderOf("8 steps in Random Mode on A, 3 s (six cycles)", [{ spec: stepsSpec("r", { direction: STEP_DIRECTION.random }), probe: "A" }],
  { seconds: RANDOM_SECONDS });
const MIN_CYCLES = 4;

/** Each step's held value on `probe` as the pattern index it plays (throws on a value no step draws) */
function playedSteps(render: TransportRender, spec: ModRender, ctx: ModContext) {
  const ticks = ticksOf(render, spec, "A", ctx);
  requireMotion(ticks.map((tick) => tick.value), "probe A");
  const { spec: steps, depth, base } = assignmentOf(spec.scene, "A");
  const candidates = PATTERN.map((stored) => base + depth * Math.fround(steps.amount!) * emittedOf(Math.fround(stored), steps.bipolar!));
  return heldSteps(stepTicksOf(ticks, gridOf(spec, ctx), stepPulsesOf(steps), 0)).map((step) => {
    const k = candidates.findIndex((candidate) => Math.abs(candidate - step.value) <= MODEL_TOL);
    if (k < 0) throw new Error(`step ${step.index} reads ${step.value}, which no step of the pattern sends`);
    return { ...step, k };
  });
}

const picksJudge = (holds: MrStatus) => (renders: readonly TransportRender[], ctx: ModContext): MrVerdict => {
  requireRenders("steps-random-picks-per-position", renders, 1);
  const played = playedSteps(renders[0], RANDOM, ctx);
  const unheld = played.filter((step) => !step.held).map((step) => step.index);
  const byIndex = new Map(played.map((step) => [step.index, step.k]));
  const cycles: number[][] = [];
  for (let c = 0; ; c++) {
    const cycle = Array.from({ length: COUNT }, (_, i) => byIndex.get(c * COUNT + i));
    if (cycle.some((k) => k === undefined)) break;
    cycles.push(cycle as number[]);
  }
  if (cycles.length < MIN_CYCLES) throw new Error(`read ${cycles.length} complete cycles from step 0, at least ${MIN_CYCLES} needed`);
  const repeating = cycles.filter((cycle) => new Set(cycle).size < COUNT).length;
  // a repeat alone does not show a draw: Alternate's period of 14 repeats steps too, as does one fixed order looped
  const order = cycles.flat();
  const fixedMode = Object.entries(STEP_DIRECTION).find(([name, direction]) =>
    name !== "random" && order.every((k, i) => k === stepOrder(direction, i, COUNT)))?.[0];
  const looped = cycles.every((cycle) => cycle.join() === cycles[0].join());
  return allOf(holds, [
    { label: "held", verdict: condition(holds, unheld.length === 0, unheld.length === 0 ? `all ${played.length} steps held` : `steps ${unheld.join(", ")} not held`) },
    { label: "picked per position", verdict: condition(holds, repeating > 0,
      `${repeating} of ${cycles.length} cycles repeat a step and leave another out; cycles ${cycles.map((cycle) => cycle.join("")).join(" ")}`, { repeating }) },
    { label: "no fixed order", verdict: condition(holds, fixedMode === undefined && !looped,
      fixedMode !== undefined ? `the steps are Mode ${fixedMode}'s order` : looped ? "every cycle plays the same order" : "neither a fixed Mode's order nor one order every cycle") },
  ]);
};

const REPLAY_LATER: ModRender = { ...RANDOM, label: "the same, rendered from pulse 3840 (two cycles in) for 1.5 s", startPulse: 3840, seconds: 1.5 };
const MIN_COMMON_STEPS = 16;

const replayJudge = (holds: MrStatus) => (renders: readonly TransportRender[], ctx: ModContext): MrVerdict => {
  requireRenders("steps-random-replays", renders, 2);
  const [first, later] = [playedSteps(renders[0], RANDOM, ctx), playedSteps(renders[1], REPLAY_LATER, ctx)];
  const unheld = [...first, ...later].filter((step) => !step.held).length;
  const firstAt = new Map(first.map((step) => [step.index, step]));
  const common = later.filter((step) => firstAt.has(step.index));
  if (common.length < MIN_COMMON_STEPS) throw new Error(`the renders share ${common.length} steps, at least ${MIN_COMMON_STEPS} needed`);
  const differing = common.filter((step) => !Object.is(step.value, firstAt.get(step.index)!.value)).map((step) => step.index);
  return condition(holds, differing.length === 0 && unheld === 0,
    differing.length === 0 && unheld === 0 ? `the later render plays the same step at each of ${common.length} shared steps`
      : `${differing.length} of ${common.length} shared steps differ (first at step ${differing[0] ?? "-"}); ${unheld} steps not held`,
    { common: common.length, differing: differing.length, unheld });
};

// steps-polarity-same-shape: the steps-values render, read without the model
const polarityJudge = (holds: MrStatus) => (renders: readonly TransportRender[], ctx: ModContext): MrVerdict => {
  requireRenders("steps-polarity-same-shape", renders, 1);
  const [a, b] = (["A", "B"] as const).map((probe) => ticksOf(renders[0], VALUES, probe, ctx).map((tick) => tick.value));
  requireMotion(a, "probe A (bipolar)");
  requireMotion(b, "probe B (unipolar)");
  if (a.length !== b.length) throw new Error(`probes A and B read ${a.length} and ${b.length} ticks`);
  const [bi, uni] = [assignmentOf(VALUES.scene, "A"), assignmentOf(VALUES.scene, "B")];
  // the stored step each reading stands for: bipolar (v − base) / depth = 2s − 1, unipolar (v − base) / depth = s
  const storedA = a.map((v) => ((v - bi.base) / bi.depth + 1) / 2);
  const storedB = b.map((v) => (v - uni.base) / uni.depth);
  const verdict = judgeSeries(holds, storedA, storedB, 4 * MODEL_TOL);
  return { ...verdict, figure: `the stored step each polarity's reading stands for, A against B: ${verdict.figure}` };
};

// steps-phase: Phase 0.25 on 8 steps
const PHASE = renderOf("8 steps forward on A, Phase 0.25", [{ spec: stepsSpec("p", { phase: 0.25 }), probe: "A" }]);

export const STEPS_ROWS: readonly ModAnyRow[] = [
  renderRow({
    id: "steps-values", family: "steps", label: "A pattern reads as drawn in both polarities",
    claim: "manual §4: \"A Steps pattern drawn above the centre line reads as a bipolar sequence with the centre as zero, and as a unipolar one off the bottom.\" (bipolar base + depth × (2s − 1), unipolar base + depth × s, every tick)",
    authority: "manual", renders: [VALUES], judge: fitRow(VALUES),
  }),
  graphRow({
    id: "steps-values-emitted", family: "steps", label: "A step sends what the SDK's mirror says it emits",
    claim: "source: packages/studio/adapters/src/modulation/StepsModulatorBoxAdapter.ts:77 `emitted(stored)`, the SDK's TypeScript mirror of what a step sends, against the engine (crates/engine/src/modulation.rs:117, :327) — a cross-check of the engine against its own twin, not a spec",
    authority: "source", check: emittedCheck,
  }),
  renderRow({
    id: "steps-rate-is-one-step", family: "steps", label: "The rate is one step's length",
    claim: "manual §7: \"The rate is the length of one step, not of the whole pattern, so changing the count keeps the grid and only changes how long the pattern takes to come round\" (8 and 5 steps at 1/16: both on a 240-pulse step grid)",
    authority: "manual", renders: [RATE_ONE_STEP], judge: fitRow(RATE_ONE_STEP),
  }),
  renderRow({
    id: "steps-smooth-0-steps", family: "steps", label: "Smooth 0 steps hard",
    claim: `${SMOOTH_CLAIM} (Smooth 0: every tick on its step's value)`,
    authority: "manual", renders: [SMOOTH_0], judge: fitRow(SMOOTH_0),
  }),
  renderRow({
    id: "steps-smooth-1-ramps", family: "steps", label: "Smooth 1 glides the whole step",
    claim: `${SMOOTH_CLAIM} (Smooth 1: every tick between the previous step and its own, still gliding until the step's last tenth)`,
    authority: "manual", renders: [SMOOTH_1], judge: glideJudge(SMOOTH_1, 1),
  }),
  renderRow({
    id: "steps-smooth-half", family: "steps", label: "Smooth 0.5 glides half the step",
    claim: `${SMOOTH_CLAIM} (Smooth 0.5: gliding over the step's first half, on the step's value from the half on)`,
    authority: "manual", renders: [SMOOTH_HALF], judge: glideJudge(SMOOTH_HALF, 0.5),
  }),
  modeRow("steps-mode-forward", "Forward", STEP_DIRECTION.forward, "0, 1, …, 7, repeated"),
  modeRow("steps-mode-backward", "Backward", STEP_DIRECTION.backward, "7, 6, …, 0, repeated"),
  modeRow("steps-mode-ping-pong", "Ping-Pong", STEP_DIRECTION.pingPong, "a forward pass then a backward pass, the ends twice (0…7 7…0)"),
  modeRow("steps-mode-alternate", "Alternate", STEP_DIRECTION.alternate, "a bounce that does not repeat the ends (0…7 6…1)"),
  renderRow({
    id: "steps-random-picks-per-position", family: "steps", label: "Random picks each position's step on its own",
    claim: `${PICK_CLAIM} (each 8-step cycle read step by step over six cycles: at least one repeats a step, the cycles are not all the same, and the order is no fixed Mode's)`,
    authority: "manual", renders: [RANDOM], judge: picksJudge,
  }),
  renderRow({
    id: "steps-random-replays", family: "steps", label: "Random replays from the same position",
    claim: `${REPLAY_CLAIM} (a render from pulse 3840 plays at each step what a render from 0 played there)`,
    authority: "manual", renders: [RANDOM, REPLAY_LATER], judge: replayJudge,
  }),
  renderRow({
    id: "steps-polarity-same-shape", family: "steps", label: "Flipping the polarity keeps the shape",
    claim: "manual §4: \"The shape you see does not change when you flip the polarity, only what it means.\" (the same pattern bipolar on A, unipolar on B: the same stored step at every tick)",
    authority: "manual", renders: [VALUES], judge: polarityJudge,
  }),
  renderRow({
    id: "steps-phase", family: "steps", label: "Phase offsets where the pattern starts",
    claim: "manual §5: \"Phase offsets where the shape starts: on an LFO by a share of its cycle, on Steps by a share of the pattern, on Random by a share of one step.\" (a Steps shape is its pattern: Phase 0.25 of 8 steps starts it 2 steps in)",
    authority: "manual", renders: [PHASE], judge: fitRow(PHASE),
  }),
];
