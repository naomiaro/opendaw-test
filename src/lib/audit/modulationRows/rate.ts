// Plain Node must load this file: no SDK value imports.
/**
 * Rate and phase (manual §5): a sine LFO on A (base 0.5, depth 0.4, bipolar) fitted at every update tick to the
 * textbook turn: sync pulses / the rate's cycle + seconds × Free + Phase. A wrong period, rate sum or phase moves every
 * tick off the model. `render-start-anchors` compares two renders with each other instead: at 187.5 bpm a bar is
 * 1.28 s, 480 quanta at 48 kHz and 441 at 44.1 kHz, so bar 3 starts on a quantum boundary at both rates and the two
 * renders' quanta coincide; they must agree to float precision, not merely within a quantum of phase. The LFO runs at
 * 4 bars, so bar 3 sits at half a turn: a render that restarted the turn at 0 would read the sine inverted.
 */
import type { MrStatus, MrVerdict } from "../mixerRoutingJudges";
import { F32_ULP_TOL, judgeSeries, requireMotion } from "../modulationJudges";
import type { ModScene, ModulatorSpec } from "../modulationScene";
import type { TransportRender } from "../modulationTransport";
import { allOf, fitProbe, lfoSpec, requireRenders } from "./fit";
import { RATE } from "./model";
import { ticksOf } from "./read";
import { renderRow, type ModAnyRow, type ModContext, type ModRender } from "./types";

const BASE = 0.5;
const DEPTH = 0.4;

const onA = (label: string, bpm: number, lfo: ModulatorSpec, seconds: number, startPulse?: number): ModRender => {
  const scene: ModScene = { bpm, probeBase: { A: BASE }, modulators: [lfo], assignments: [{ from: lfo.key, to: { probe: "A" }, depth: DEPTH }] };
  return { label, scene, probes: ["A"], seconds, ...(startPulse === undefined ? {} : { startPulse }) };
};

/** Every render's A fitted to its own model */
const fitEach = (specs: readonly ModRender[], opts: { still?: boolean } = {}) =>
  (holds: MrStatus) => (renders: readonly TransportRender[], ctx: ModContext): MrVerdict => {
    requireRenders(specs[0].label, renders, specs.length);
    return allOf(holds, specs.map((spec, i) => ({ label: spec.label, verdict: fitProbe(holds, renders[i], spec, "A", ctx, opts).verdict })));
  };

const SYNC_RATES: readonly { index: number; name: string }[] = [
  { index: RATE.oneBar, name: "1 bar" }, { index: RATE.quarter, name: "1/4" }, { index: RATE.sixteenth, name: "1/16" },
];
const SYNC_RENDERS = SYNC_RATES.map(({ index, name }) => onA(`Sync ${name} at 240 bpm`, 240, lfoSpec("lfo", { rateSync: index }), 1.25));

const SYNC_OFF = [onA("Sync Off, Free 0, Phase 0.25", 240, lfoSpec("lfo", { rateSync: RATE.off, phase: 0.25 }), 1)];

const FREE = [90, 150].map((bpm) => onA(`Sync Off, Free 2 Hz at ${bpm} bpm`, bpm, lfoSpec("lfo", { rateSync: RATE.off, rateAbsolute: 2 }), 1.25));

const SYNC_AND_FREE = [onA("Sync 1 bar + Free 1 Hz at 120 bpm (1.5 turns a second)", 120, lfoSpec("lfo", { rateSync: RATE.oneBar, rateAbsolute: 1 }), 1.5)];

const PHASE = [onA("Sync 1/4, Phase 0.25 at 240 bpm", 240, lfoSpec("lfo", { phase: 0.25 }), 1)];

const ANCHOR_BPM = 187.5;
const BAR_PULSES = 3840;
const BAR_SECONDS = 4 * 60 / ANCHOR_BPM;
const ANCHOR_LFO = lfoSpec("lfo", { rateSync: RATE.fourBars });
const ANCHOR_RENDERS: readonly ModRender[] = [
  onA("Sync 4 bars at 187.5 bpm, from bar 1", ANCHOR_BPM, ANCHOR_LFO, 3 * BAR_SECONDS),
  onA("the same from bar 3 (half a turn in)", ANCHOR_BPM, ANCHOR_LFO, BAR_SECONDS, 2 * BAR_PULSES),
];

const anchorJudge = (holds: MrStatus) => (renders: readonly TransportRender[], ctx: ModContext): MrVerdict => {
  requireRenders("render-start-anchors", renders, 2);
  const whole = new Map(ticksOf(renders[0], ANCHOR_RENDERS[0], "A", ctx).map((tick) => [tick.pulse, tick.value]));
  const late = ticksOf(renders[1], ANCHOR_RENDERS[1], "A", ctx);
  const got: number[] = [];
  const expected: number[] = [];
  for (const tick of late) {
    const value = whole.get(tick.pulse);
    if (value === undefined) continue;
    got.push(tick.value);
    expected.push(value);
  }
  if (got.length < late.length / 2) throw new Error(`render-start-anchors matched ${got.length} of ${late.length} bar-3 ticks in the whole render`);
  requireMotion(got, "probe A from bar 3");
  const verdict = judgeSeries(holds, got, expected, F32_ULP_TOL);
  return { ...verdict, figure: `bar 3 rendered from bar 3 against bar 3 of the render from bar 1: ${verdict.figure}` };
};

export const RATE_ROWS: readonly ModAnyRow[] = [
  renderRow({
    id: "sync-rate-period", family: "rate", label: "A synced rate has its named period",
    claim: "manual §5: \"Sync locks to the tempo, from 8 bars down to 1/32.\" (1 bar, 1/4 and 1/16 at 240 bpm, every tick on the named period)",
    authority: "manual", renders: SYNC_RENDERS, judge: fitEach(SYNC_RENDERS),
  }),
  renderRow({
    id: "sync-off-stops", family: "rate", label: "Sync Off with Free 0 holds still",
    claim: "manual §5: \"Its first entry, Off, stops the synced motion\" (Free 0, Phase 0.25: A holds base + depth)",
    authority: "manual", renders: SYNC_OFF, judge: fitEach(SYNC_OFF, { still: true }),
  }),
  renderRow({
    id: "free-rate-hz", family: "rate", label: "Free runs in Hz, whatever the tempo",
    claim: "manual §5: \"Free runs in Hz, independent of the tempo\" (2 Hz at 90 and at 150 bpm)",
    authority: "manual", renders: FREE, judge: fitEach(FREE),
  }),
  renderRow({
    id: "sync-and-free-add", family: "rate", label: "Sync and Free add",
    claim: "manual §5: \"The timed kinds all share the same pair of rate controls, and they add together.\"",
    authority: "manual", renders: SYNC_AND_FREE, judge: fitEach(SYNC_AND_FREE),
  }),
  renderRow({
    id: "phase-offsets-start", family: "rate", label: "Phase offsets where the shape starts",
    claim: "manual §5: \"Phase offsets where the shape starts: on an LFO by a share of its cycle, on Steps by a share of the pattern, on Random by a share of one step.\" (LFO, Phase 0.25: the sine starts at its peak)",
    authority: "manual", renders: PHASE, judge: fitEach(PHASE),
  }),
  renderRow({
    id: "render-start-anchors", family: "rate", label: "A render from bar 3 equals bar 3 of a render from bar 1",
    claim: "source: crates/engine/src/modulation.rs:359 — a transport start anchors the turn to the song position (crates/engine/src/lib.rs:2780); a 4-bar sine, so bar 3 is half a turn in; at 187.5 bpm bar 3 is a whole number of quanta at both rates, so within 2.4e-7 (2 ulp at 1.0)",
    authority: "source", renders: ANCHOR_RENDERS, judge: anchorJudge,
  }),
];
