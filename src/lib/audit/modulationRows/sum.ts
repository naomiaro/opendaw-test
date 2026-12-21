// Plain Node must load this file: no SDK value imports.
/**
 * Sum, depth and polarity (manual §0, §2, §4): each probe is fitted at every update tick to the textbook model
 * (`model.ts`): base + Σ depth × folded × amount, clamped to 0..1, through the probe's mapping. 240 bpm, an LFO at 1/4
 * (four cycles a second) unless a row says otherwise. A row whose claim is that something contributes nothing renders
 * it twice, off and on, so the "on" render proves the assignment reaches the probe; the bit-identity row reads the
 * stock StereoTool's audio on S, where the engine's NaN-not-zero rule applies.
 */
import type { MrStatus, MrVerdict } from "../mixerRoutingJudges";
import { judgeIdentical, judgeSeries, MOTION_FLOOR, requireMotion } from "../modulationJudges";
import type { AssignmentSpec, ModScene, ModulatorSpec } from "../modulationScene";
import type { TransportRender } from "../modulationTransport";
import { allOf, condition, fitProbe, lfoSpec, requireRenders, type ModelProbe } from "./fit";
import { LFO_SHAPE, MODEL_TOL, RATE } from "./model";
import { stemOf, ticksOf } from "./read";
import { renderRow, type ModAnyRow, type ModContext, type ModRender } from "./types";

const BPM = 240;
/** One second at 240 bpm */
const SECOND_PULSES = 3840;

const scene = (probeBase: ModScene["probeBase"], modulators: ModulatorSpec[], assignments: AssignmentSpec[], lanes?: ModScene["lanes"]): ModScene =>
  ({ bpm: BPM, probeBase, modulators, assignments, ...(lanes === undefined ? {} : { lanes }) });

const render = (label: string, s: ModScene, probes: ModelProbe[] | ["S"]): ModRender => ({ label, scene: s, probes });

/** A row with one render whose probes are each fitted to the model, plus optional conditions on the fits */
function fitRow(spec: ModRender, extra?: (holds: MrStatus, fits: Map<ModelProbe, ReturnType<typeof fitProbe>>) => { label: string; verdict: MrVerdict }[],
  opts: { unitSpace?: boolean } = {}) {
  return (holds: MrStatus) => (renders: readonly TransportRender[], ctx: ModContext): MrVerdict => {
    requireRenders(spec.label, renders, 1);
    const fits = new Map<ModelProbe, ReturnType<typeof fitProbe>>();
    for (const probe of spec.probes as ModelProbe[]) fits.set(probe, fitProbe(holds, renders[0], spec, probe, ctx, opts));
    return allOf(holds, [
      ...[...fits].map(([probe, fit]) => ({ label: probe, verdict: fit.verdict })),
      ...(extra?.(holds, fits) ?? []),
    ]);
  };
}

/** Two renders of probe A: the first holds still at its model (nothing contributes), the second moves on its model */
function offOnRow(off: ModRender, on: ModRender) {
  return (holds: MrStatus) => (renders: readonly TransportRender[], ctx: ModContext): MrVerdict => {
    requireRenders(off.label, renders, 2);
    return allOf(holds, [
      { label: "off", verdict: fitProbe(holds, renders[0], off, "A", ctx, { still: true }).verdict },
      { label: "on", verdict: fitProbe(holds, renders[1], on, "A", ctx).verdict },
    ]);
  };
}

// offset-around-stored-value
const STORED = render("sine 1/4, depth 0.25 on A stored at 0.3", scene({ A: 0.3 }, [lfoSpec("lfo")], [{ from: "lfo", to: { probe: "A" }, depth: 0.25 }]), ["A"]);

// offset-around-automation: A stored at 0.9, its lane ramping 0.2 → 0.6 over the second
const AUTOMATED = render("A automated 0.2 → 0.6, sine 1/4 depth 0.15",
  scene({ A: 0.9 }, [lfoSpec("lfo")], [{ from: "lfo", to: { probe: "A" }, depth: 0.15 }],
    [{ target: { probe: "A" }, points: [{ pulse: 0, value: 0.2 }, { pulse: SECOND_PULSES, value: 0.6 }] }]),
  ["A"]);

const DEPTHS_ADD = render("sine 1/4 depth 0.2 + triangle 1/8 depth 0.15 on A at 0.5",
  scene({ A: 0.5 }, [lfoSpec("sine"), lfoSpec("tri", { shape: LFO_SHAPE.triangle, rateSync: RATE.eighth })],
    [{ from: "sine", to: { probe: "A" }, depth: 0.2 }, { from: "tri", to: { probe: "A" }, depth: 0.15 }]),
  ["A"]);

const INVERT_BASE = 0.5;
const INVERTS = render("Saw ↑ 1/4 at depth +0.3 on A, −0.3 on B, both at 0.5",
  scene({ A: INVERT_BASE, B: INVERT_BASE }, [lfoSpec("saw", { shape: LFO_SHAPE.sawUp })],
    [{ from: "saw", to: { probe: "A" }, depth: 0.3 }, { from: "saw", to: { probe: "B" }, depth: -0.3 }]),
  ["A", "B"]);

/** The mirror reader of a one-render spec with A and B at `base`: A + B must sit at twice the base on every tick */
export const invertsJudgeOf = (spec: ModRender, base: number) => (holds: MrStatus) => (renders: readonly TransportRender[], ctx: ModContext): MrVerdict => {
  requireRenders(spec.label, renders, 1);
  const a = ticksOf(renders[0], spec, "A", ctx).map((tick) => tick.value);
  const b = ticksOf(renders[0], spec, "B", ctx).map((tick) => tick.value);
  requireMotion(a, "probe A");
  requireMotion(b, "probe B");
  const verdict = judgeSeries(holds, a.map((value, i) => value + (b[i] ?? NaN)), a.map(() => 2 * base), 2 * MODEL_TOL);
  return { ...verdict, figure: `A + B against twice the base: ${verdict.figure}` };
};
const invertsJudge = invertsJudgeOf(INVERTS, INVERT_BASE);

const offOn = (label: string, base: ModScene, off: (s: ModScene) => void): [ModRender, ModRender] => {
  const offScene = structuredClone(base);
  off(offScene);
  return [render(`${label}: off`, offScene, ["A"]), render(`${label}: on`, base, ["A"])];
};

const ONE_ON_A = (common: Partial<Pick<ModulatorSpec, "bipolar" | "amount" | "enabled">> = {}, assignment: Partial<AssignmentSpec> = {}) =>
  scene({ A: 0.3 }, [lfoSpec("lfo", {}, common)], [{ from: "lfo", to: { probe: "A" }, depth: 0.25, ...assignment }]);

const ASSIGNMENT_OFF = offOn("assignment enabled false", ONE_ON_A(), (s) => { s.assignments[0].enabled = false; });
const MODULATOR_OFF = offOn("modulator enabled false", ONE_ON_A(), (s) => { s.modulators[0].enabled = false; });
const RANGE_ZERO_BIPOLAR = offOn("bipolar, Range 0", ONE_ON_A({ bipolar: true }), (s) => { s.modulators[0].amount = 0; });
const RANGE_ZERO_UNIPOLAR = offOn("unipolar, Range 0", ONE_ON_A({ bipolar: false }), (s) => { s.modulators[0].amount = 0; });

// nothing-contributes-bit-identical: S (StereoTool volume, a Rust f32 dB mapping) off its default
const S_BASE = 0.7;
const S_SCENE = (assignments: AssignmentSpec[], modulators: ModulatorSpec[] = [lfoSpec("lfo")]): ModScene =>
  scene({ S: S_BASE }, modulators, assignments);
export const NOTHING_RENDERS: readonly ModRender[] = [
  render("S, no modulator", S_SCENE([], []), ["S"]),
  render("S, sine 1/4 assigned at depth 0.25, the assignment disabled", S_SCENE([{ from: "lfo", to: { probe: "S" }, depth: 0.25, enabled: false }]), ["S"]),
  render("S, sine 1/4 assigned at depth 0.25, enabled", S_SCENE([{ from: "lfo", to: { probe: "S" }, depth: 0.25 }]), ["S"]),
];

/** S's unmodulated render must peak above this (the 0.1 source through the StereoTool at unit 0.7 read 0.209 on the page) */
export const S_LEVEL_FLOOR = 1e-3;

const nothingJudge = (holds: MrStatus) => (renders: readonly TransportRender[]): MrVerdict => {
  requireRenders("nothing-contributes-bit-identical", renders, 3);
  const [none, disabled, enabled] = renders.map((r, i) => stemOf(r, NOTHING_RENDERS[i].probes, "S"));
  // an absolute floor: two silent renders are bit-identical too, and prove nothing
  if (none.length === 0) throw new Error("S with no modulator rendered no frames");
  const peak = none.reduce((most, sample) => Math.max(most, Math.abs(sample)), 0);
  if (!(peak > S_LEVEL_FLOOR)) throw new Error(`S with no modulator peaks at ${peak}, at or below the floor ${S_LEVEL_FLOOR}: the source did not reach S`);
  // the enabled render proves the modulation reaches S's audio, so the identity below is not vacuous
  requireMotion(Array.from(enabled), "S with the assignment enabled");
  const verdict = judgeIdentical(holds, none, disabled, { allowStill: true, bitwise: true });
  return { ...verdict, figure: `disabled against no assignment, every frame (no assignment peaks at ${peak.toExponential(2)}): ${verdict.figure}` };
};

const POLARITY_BASE = 0.5;
const BIPOLAR = render("bipolar sine 1/4 depth 0.3 on A at 0.5", scene({ A: POLARITY_BASE }, [lfoSpec("lfo")], [{ from: "lfo", to: { probe: "A" }, depth: 0.3 }]), ["A"]);
const UNIPOLAR = render("unipolar sine 1/4 depth 0.3 on A at 0.5",
  scene({ A: POLARITY_BASE }, [lfoSpec("lfo", {}, { bipolar: false })], [{ from: "lfo", to: { probe: "A" }, depth: 0.3 }]), ["A"]);

const extent = (values: readonly number[]) => ({ min: Math.min(...values), max: Math.max(...values) });

const RANGE_AUTOMATED = render("sine 1/4 depth 0.3 on A at 0.5, Range automated 1 → 0",
  scene({ A: 0.5 }, [lfoSpec("lfo")], [{ from: "lfo", to: { probe: "A" }, depth: 0.3 }],
    [{ target: { modulator: { key: "lfo", field: "amount" } }, points: [{ pulse: 0, value: 1 }, { pulse: SECOND_PULSES, value: 0 }] }]),
  ["A"]);

const CLAMP = render("sine 1/4 depth 0.8 on A at 0.5 (reaches −0.3 and 1.3)", scene({ A: 0.5 }, [lfoSpec("lfo")], [{ from: "lfo", to: { probe: "A" }, depth: 0.8 }]), ["A"]);

const INTEGER = render("sine 1/4 depth 0.4 on INT (0..7) at 3", scene({ INT: 3 / 7 }, [lfoSpec("lfo")], [{ from: "lfo", to: { probe: "INT" }, depth: 0.4 }]), ["INT"]);
const SWITCH = render("sine 1/4 depth 1 on BOOL at false", scene({ BOOL: 0 }, [lfoSpec("lfo")], [{ from: "lfo", to: { probe: "BOOL" }, depth: 1 }]), ["BOOL"]);
const EXPONENTIAL = render("sine 1/4 depth 0.3 on EXP (10..1000 Hz, exp) at 100 Hz", scene({ EXP: 0.5 }, [lfoSpec("lfo")], [{ from: "lfo", to: { probe: "EXP" }, depth: 0.3 }]), ["EXP"]);

const OVERVIEW = "manual §0: \"The offset is applied in the parameter's own range, so an integer or a switch steps and flips like any other value.\"";

export const SUM_ROWS: readonly ModAnyRow[] = [
  renderRow({
    id: "offset-around-stored-value", family: "sum", label: "Modulation moves around the stored value",
    claim: "manual §0: \"If it is not, the modulator moves around the value you set by hand.\"",
    authority: "manual", renders: [STORED], judge: fitRow(STORED),
  }),
  renderRow({
    id: "offset-around-automation", family: "sum", label: "On an automated parameter the curve plays and the offset rides it",
    claim: "manual §0: \"If the parameter is automated, the curve still plays and the modulator moves around it.\" (A stored at 0.9, its lane at the tick, the modulator at the quantum start)",
    authority: "manual", renders: [AUTOMATED], judge: fitRow(AUTOMATED),
  }),
  renderRow({
    id: "depths-add", family: "sum", label: "Two modulators on one parameter add",
    claim: "manual §0: \"A modulator offsets a parameter on top of whatever it already does.\" (a second modulator rides the first)",
    authority: "manual", renders: [DEPTHS_ADD], judge: fitRow(DEPTHS_ADD),
  }),
  renderRow({
    id: "negative-depth-inverts", family: "sum", label: "Depth −d mirrors depth +d about the base",
    claim: "manual §2: \"a depth, dragged like any other control, signed so a negative depth inverts the modulator\"",
    authority: "manual", renders: [INVERTS], judge: invertsJudge,
  }),
  renderRow({
    id: "assignment-enable-off", family: "sum", label: "A disabled assignment contributes nothing",
    claim: "manual §2: \"an enable toggle for that one assignment\" (off: A holds its base; on: A follows the model)",
    authority: "manual", renders: ASSIGNMENT_OFF, judge: offOnRow(...ASSIGNMENT_OFF),
  }),
  renderRow({
    id: "modulator-enable-off", family: "sum", label: "A disabled modulator contributes nothing",
    claim: "source: crates/engine/src/modulation.rs:505 — a term is skipped when its assignment or its modulator is disabled (off: A holds its base; on: A follows the model)",
    authority: "source", renders: MODULATOR_OFF, judge: offOnRow(...MODULATOR_OFF),
  }),
  renderRow({
    id: "nothing-contributes-bit-identical", family: "sum", label: "With every assignment disabled a stock parameter renders bit-identical to none",
    claim: "source: crates/engine/src/modulation.rs:482 — NaN, not 0.0, when nothing contributes, so the parameter stays on its unmodulated path; S (StereoTool volume, a Rust f32 dB mapping) at unit 0.7, compared frame for frame by bit pattern",
    authority: "source", renders: NOTHING_RENDERS, judge: nothingJudge,
  }),
  renderRow({
    id: "bipolar-both-ways", family: "sum", label: "Bipolar swings both ways",
    claim: "manual §4: \"Bipolar swings both ways around the parameter's current value\"",
    authority: "manual", renders: [BIPOLAR],
    judge: fitRow(BIPOLAR, (holds, fits) => {
      const { min, max } = extent(fits.get("A")!.got);
      return [{ label: "both ways", verdict: condition(holds, min < POLARITY_BASE - MOTION_FLOOR && max > POLARITY_BASE + MOTION_FLOOR, `A spans ${min.toFixed(4)}..${max.toFixed(4)} around ${POLARITY_BASE}`, { min, max }) }];
    }),
  }),
  renderRow({
    id: "unipolar-only-adds", family: "sum", label: "Unipolar only adds",
    claim: "manual §4: \"Unipolar only adds\" (folded = raw × 0.5 + 0.5)",
    authority: "manual", renders: [UNIPOLAR],
    judge: fitRow(UNIPOLAR, (holds, fits) => {
      const { min, max } = extent(fits.get("A")!.got);
      return [{ label: "only adds", verdict: condition(holds, min >= POLARITY_BASE - MODEL_TOL && max > POLARITY_BASE + MOTION_FLOOR, `A spans ${min.toFixed(6)}..${max.toFixed(4)} from ${POLARITY_BASE}`, { min, max }) }];
    }),
  }),
  renderRow({
    id: "range-zero-silence-bipolar", family: "sum", label: "Range 0 leaves the base (bipolar)",
    claim: "manual §4: \"A Range of zero is silence in both polarities.\" (bipolar; on: Range 1)",
    authority: "manual", renders: RANGE_ZERO_BIPOLAR, judge: offOnRow(...RANGE_ZERO_BIPOLAR),
  }),
  renderRow({
    id: "range-zero-silence-unipolar", family: "sum", label: "Range 0 leaves the base (unipolar)",
    claim: "manual §4: \"A Range of zero is silence in both polarities.\" (unipolar; on: Range 1)",
    authority: "manual", renders: RANGE_ZERO_UNIPOLAR, judge: offOnRow(...RANGE_ZERO_UNIPOLAR),
  }),
  renderRow({
    id: "range-automated", family: "sum", label: "An automated Range scales the output",
    claim: "source: crates/engine/src/modulation.rs:335 — the output is folded × amount, the amount's automation read at the quantum's position (crates/engine/src/lib.rs:2787 refresh_params)",
    authority: "source", renders: [RANGE_AUTOMATED], judge: fitRow(RANGE_AUTOMATED),
  }),
  renderRow({
    id: "clamp-to-unit", family: "sum", label: "Base + sum outside 0..1 clamps",
    claim: "source: packages/studio/core-wasm/src/script-bridge.ts:450 — mapping.y(clamp(unit + modulation, 0, 1))",
    authority: "source", renders: [CLAMP],
    judge: fitRow(CLAMP, (holds, fits) => {
      const model = fits.get("A")!.model;
      const high = model.filter((tick) => tick.sum > 1).length;
      const low = model.filter((tick) => tick.sum < 0).length;
      if (high === 0 || low === 0) throw new Error(`clamp-to-unit's scene reaches past 1 on ${high} ticks and below 0 on ${low}: it must do both`);
      return [{ label: "clamped", verdict: condition(holds, true, `${high} ticks past 1 and ${low} below 0 in the model`, { high, low }) }];
    }),
  }),
  renderRow({
    id: "integer-steps", family: "sum", label: "An integer parameter steps",
    claim: OVERVIEW, authority: "manual", renders: [INTEGER],
    judge: fitRow(INTEGER, (holds, fits) => {
      const distinct = new Set(fits.get("INT")!.got).size;
      return [{ label: "steps", verdict: condition(holds, distinct >= 3, `${distinct} distinct integers`, { distinct }) }];
    }),
  }),
  renderRow({
    id: "switch-flips", family: "sum", label: "A switch flips",
    claim: OVERVIEW, authority: "manual", renders: [SWITCH],
    judge: fitRow(SWITCH, (holds, fits) => {
      const got = fits.get("BOOL")!.got;
      const both = got.includes(0) && got.includes(1);
      return [{ label: "flips", verdict: condition(holds, both, both ? "reads both 0 and 1" : `reads only ${got[0]}`) }];
    }),
  }),
  renderRow({
    id: "offset-in-unit-space", family: "sum", label: "On an exponential parameter the offset is linear in unit space",
    claim: "source: packages/studio/core-wasm/src/script-bridge.ts:449 — unit = mapping.x(value), the sum added there, then mapping.y; EXP judged in its unit space",
    authority: "source", renders: [EXPONENTIAL], judge: fitRow(EXPONENTIAL, undefined, { unitSpace: true }),
  }),
];
