// Plain Node must load this file: no SDK value imports.
/**
 * What the Steps and Random rows share: where a tick sits on the step grid, which step a Steps pattern plays there,
 * what a step emits, the held value of each step read off a render, and the glide reader for Smooth. No engine code:
 * each rule is the manual's words (§4, §7, §8) or a constant the SDK publishes (pinned in `steps.test.ts`).
 * - A tick reads the modulator of the quantum holding it, at the quantum's start (`modelTimeOfTick`, the calibration
 *   row `edge-saw`); the step position there is the song pulses over one step ("The rate is the length of one step",
 *   §7), plus the Phase.
 * - Mode (§7 "Mode folds the step order: Forward, Backward, Ping-Pong, Alternate or Random"): Forward plays 0..n−1,
 *   Backward n−1..0, Ping-Pong a forward pass then a backward pass over every step (the ends twice), Alternate bounces
 *   without repeating the ends (0..n−1, then n−2..1). The two bounces are the passes the SDK's public
 *   `StepsModulatorBoxAdapter.passes` lists for them (pinned in the test).
 * - What a step emits (§4): "A Steps pattern drawn above the centre line reads as a bipolar sequence with the centre as
 *   zero, and as a unipolar one off the bottom": bipolar 2s − 1, unipolar s.
 */
import type { MrStatus, MrVerdict } from "../mixerRoutingJudges";
import { modelTimeOfTick, type TickReading } from "../modulationGrid";
import type { ModScene, ModulatorSpec, ProbeKey } from "../modulationScene";
import { condition } from "./fit";
import { EDGE_GUARD_TURNS, LFO_RATE_PULSES, MODEL_TOL, pulseOfFrame, type ModelGrid } from "./model";

/** `StepsDirection` (pinned by the test) */
export const STEP_DIRECTION = { forward: 0, backward: 1, pingPong: 2, alternate: 3, random: 4 } as const;

/**
 * One full period of a non-random Mode, written from its words: Forward is one pass up the pattern, Backward one pass
 * down, Ping-Pong a pass up then a pass down (each end met twice), Alternate a pass up then back down without meeting
 * either end again. A bounce needs three steps or more to be one: no row draws fewer, so fewer throw.
 */
export function modePeriod(direction: number, n: number): readonly number[] {
  if (!Number.isInteger(n) || n < 1) throw new Error(`a pattern of ${n} steps`);
  const up = Array.from({ length: n }, (_, k) => k);
  const down = [...up].reverse();
  const bounce = direction === STEP_DIRECTION.pingPong || direction === STEP_DIRECTION.alternate;
  if (bounce && n < 3) throw new Error(`the step model folds a bounce over three steps or more, not ${n}`);
  switch (direction) {
    case STEP_DIRECTION.forward: return up;
    case STEP_DIRECTION.backward: return down;
    case STEP_DIRECTION.pingPong: return [...up, ...down];
    case STEP_DIRECTION.alternate: return [...up, ...down.slice(1, -1)];
    default: throw new Error(`Mode ${direction} has no fixed order`);
  }
}

/** The pattern step played at step `i` of the sequence in a non-random Mode: its place in the Mode's period */
export function stepOrder(direction: number, i: number, n: number): number {
  const period = modePeriod(direction, n);
  return period[((i % period.length) + period.length) % period.length];
}

/** What a stored step value emits before Range (§4) */
export const emittedOf = (stored: number, bipolar: boolean): number => (bipolar ? 2 * stored - 1 : stored);

export interface StepTick {
  tick: TickReading;
  /** The step position at the start of the tick's quantum */
  position: number;
  index: number;
  fraction: number;
  /** The quantum starts this close to a step edge: which step it plays is not judged */
  ambiguous: boolean;
}

/** Each tick's place on a grid of `stepPulses`, offset by `phaseSteps` */
export function stepTicksOf(ticks: readonly TickReading[], grid: ModelGrid, stepPulses: number, phaseSteps: number): StepTick[] {
  if (!(stepPulses > 0)) throw new Error(`a step of ${stepPulses} pulses`);
  return ticks.map((tick) => {
    const position = pulseOfFrame(grid, modelTimeOfTick(tick.frame)) / stepPulses + phaseSteps;
    const index = Math.floor(position);
    const fraction = position - index;
    return { tick, position, index, fraction, ambiguous: Math.min(fraction, 1 - fraction) < EDGE_GUARD_TURNS };
  });
}

const required = (spec: ModulatorSpec, name: string): number => {
  const value = spec.settings[name];
  if (typeof value !== "number") throw new Error(`the step model needs "${spec.key}".${name} stated, given ${String(value)}`);
  return value;
};

/** One step's length in pulses: the Sync entry (Free must be 0 for the step model) */
export function stepPulsesOf(spec: ModulatorSpec): number {
  if (required(spec, "rateAbsolute") !== 0) throw new Error(`the step model covers Sync only, "${spec.key}" runs Free`);
  const pulses = LFO_RATE_PULSES[required(spec, "rateSync")];
  if (pulses === undefined || pulses === 0) throw new Error(`"${spec.key}" names Sync index ${spec.settings.rateSync}, which has no step length`);
  return pulses;
}

/** The probe's single assignment: the modulator, its depth and the probe's stored base */
export function assignmentOf(scene: ModScene, probe: ProbeKey): { spec: ModulatorSpec; depth: number; base: number } {
  const own = scene.assignments.filter(({ to }) => "probe" in to && to.probe === probe);
  if (own.length !== 1) throw new Error(`probe ${probe} has ${own.length} assignments, the step readers need one`);
  const spec = scene.modulators.find(({ key }) => key === own[0].from);
  const base = scene.probeBase[probe];
  if (spec === undefined || base === undefined) throw new Error(`probe ${probe}'s modulator or base is not stated`);
  if (spec.bipolar === undefined || spec.amount === undefined) throw new Error(`the step readers need "${spec.key}"'s bipolar and amount stated`);
  if ((scene.lanes ?? []).length > 0) throw new Error("the step readers cover no lane");
  return { spec, depth: Math.fround(own[0].depth), base: Math.fround(base) };
}

export interface StepsModelOptions {
  /** A defect's step length, for the tests: the rows never set it */
  stepPulses?: number;
  /** A defect's phase offset in steps, for the tests: the rows read Phase × count */
  phaseSteps?: number;
}

/**
 * A Steps modulator with Smooth 0 at every tick: base + depth × amount × emitted(the step its Mode plays). Phase is a
 * share of the pattern ("Phase offsets where the shape starts", §5; a pattern's shape is its `count` steps).
 */
export function stepsModel(scene: ModScene, probe: ProbeKey, ticks: readonly TickReading[], grid: ModelGrid,
  opts: StepsModelOptions = {}): { value: number; index: number; order: number; ambiguous: boolean }[] {
  const { spec, depth, base } = assignmentOf(scene, probe);
  if (spec.kind !== "steps") throw new Error(`"${spec.key}" is a ${spec.kind}, not a Steps modulator`);
  if (required(spec, "smooth") !== 0) throw new Error(`the step model covers Smooth 0 only, "${spec.key}" glides`);
  const count = required(spec, "count");
  const direction = required(spec, "direction");
  const steps = spec.steps;
  if (steps === undefined || steps.length < count) throw new Error(`"${spec.key}" draws fewer than its ${count} steps`);
  const phaseSteps = opts.phaseSteps ?? Math.fround(required(spec, "phase")) * count;
  return stepTicksOf(ticks, grid, opts.stepPulses ?? stepPulsesOf(spec), phaseSteps).map(({ index, ambiguous }) => {
    const order = stepOrder(direction, index, count);
    const value = base + depth * Math.fround(spec.amount!) * emittedOf(Math.fround(steps[order]), spec.bipolar!);
    return { value, index, order, ambiguous };
  });
}

export interface HeldStep {
  index: number;
  values: number[];
  /** Every judged tick of the step reads the same value */
  held: boolean;
  value: number;
}

/** The ticks of each step (ambiguous ones left out), in step order */
export function heldSteps(stepTicks: readonly StepTick[]): HeldStep[] {
  const byIndex = new Map<number, number[]>();
  for (const { tick, index, ambiguous } of stepTicks) {
    if (ambiguous) continue;
    byIndex.set(index, [...(byIndex.get(index) ?? []), tick.value]);
  }
  return [...byIndex].sort((a, b) => a[0] - b[0]).map(([index, values]) => ({
    index, values, held: values.every((value) => Object.is(value, values[0])), value: values[0],
  }));
}

/** The last tenth of a glide is not judged as "still gliding": how a curve arrives there is the engine's, not the manual's */
export const GLIDE_TAIL = 0.1;

/**
 * Smooth (§7 "Smooth is the fraction of a step spent gliding from the previous one, so 0 steps hard and 1 ramps the
 * whole way"), by property only (the manual names no curve): every tick of step i lies between the previous step's
 * value and its own, moving one way; before half the glide it sits nearer the previous value; before the glide's last
 * tenth it has not arrived; from `smooth` of the step on it holds the step's value. Steps whose two values are less
 * than a motion floor apart are not judged (nothing to glide).
 */
export function judgeGlide(holds: MrStatus, stepTicks: readonly StepTick[], smooth: number,
  previous: (index: number) => number | undefined, current: (index: number) => number | undefined, minGap: number): MrVerdict {
  const failures: string[] = [];
  let judged = 0, gliding = 0, arrived = 0;
  let last: { index: number; value: number } | null = null;
  for (const { tick, index, fraction, ambiguous } of stepTicks) {
    if (ambiguous) { last = null; continue; }
    const p = previous(index), c = current(index);
    if (p === undefined || c === undefined || Math.abs(c - p) < minGap) { last = null; continue; }
    judged++;
    const v = tick.value;
    const fail = (what: string) => { if (failures.length < 3) failures.push(`step ${index} at ${fraction.toFixed(3)}: ${what}`); };
    if (v < Math.min(p, c) - MODEL_TOL || v > Math.max(p, c) + MODEL_TOL) fail(`${v} outside ${p}..${c}`);
    if (last !== null && last.index === index && (v - last.value) * Math.sign(c - p) < -MODEL_TOL) fail(`turns back (${last.value} then ${v})`);
    if (fraction >= smooth + EDGE_GUARD_TURNS) {
      arrived++;
      if (Math.abs(v - c) > MODEL_TOL) fail(`has not arrived at ${c} after the glide (${v})`);
    } else if (fraction <= smooth * (1 - GLIDE_TAIL)) {
      gliding++;
      if (Math.abs(v - c) <= MODEL_TOL) fail(`already at ${c} inside the glide`);
      if (fraction < smooth / 2 - EDGE_GUARD_TURNS && Math.abs(v - p) > Math.abs(v - c) + MODEL_TOL) fail(`nearer ${c} than ${p} in the glide's first half (${v})`);
    }
    last = { index, value: v };
  }
  if (judged === 0) throw new Error("no tick sits in a step whose neighbours differ: nothing to judge a glide on");
  if (gliding === 0) throw new Error("no tick sits inside a glide");
  return condition(holds, failures.length === 0,
    failures.length === 0 ? `${judged} ticks glide as stated (${gliding} inside a glide, ${arrived} after it)` : failures.join("; "),
    { judged, gliding, arrived });
}
