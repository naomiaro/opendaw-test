// Plain Node must load this file: no SDK value imports.
/**
 * Depth and modulator parameters (manual §3, §10). A depth is a parameter: a lane on it sets the reach, and a second
 * modulator on it opens and closes the movement. Both are judged by property, not by a summed model: the depth folds
 * through its own bipolar mapping in unit space (`ValueMapping.bipolar()`,
 * packages/studio/adapters/src/modulation/ModulationBoxAdapter.ts:24, so a lane unit u is the depth 2u − 1), and when
 * the engine reads a depth's automation is not stated. A modulator's own controls take a lane but not a modulator, and the
 * pattern controls take neither: those two are graph rows, each edit tried on its own throwaway copy, a refusal being
 * the schema's ("does not satisfy any of the allowed types"); any other throw errors the row.
 */
import type { MrStatus, MrVerdict } from "../mixerRoutingJudges";
import { judgePeriod, requireFinite, requireMotion } from "../modulationJudges";
import type { TickReading } from "../modulationGrid";
import type { ModScene, ModulatorKind } from "../modulationScene";
import type { TransportRender } from "../modulationTransport";
import { allOf, condition, lfoSpec, requireRenders } from "./fit";
import { laneValueAt, MODEL_TOL, RATE } from "./model";
import { ticksOf } from "./read";
import { graphRow, renderRow, type ModAnyRow, type ModContext, type ModGraphIO, type ModRender } from "./types";

const BPM = 240;
const BASE = 0.5;
const CYCLE = 960;
const BAR = 3840;

// depth-automated: a sine at 1/4 on A, its depth stored at 0.4 and automated from 0 (unit 0.5) to 0.4 (unit 0.7)
// over the second; each cycle's reach must sit between the depth at its start and at its end
const DEPTH_LANE = [{ pulse: 0, value: 0.5 }, { pulse: BAR, value: 0.7 }];
const depthOfLane = (pulse: number): number => 2 * laneValueAt(DEPTH_LANE, pulse) - 1;
/** How far below the cycle's starting depth a sampled peak may read: the ticks and quanta miss the peak by < 6 pulses */
const PEAK_SAMPLING = 0.98;

const DEPTH_AUTOMATED: ModRender = {
  label: "sine 1/4 on A at 0.5, the depth (stored 0.4) automated 0 → 0.4 over a bar",
  scene: {
    bpm: BPM, probeBase: { A: BASE }, modulators: [lfoSpec("lfo")],
    assignments: [{ from: "lfo", to: { probe: "A" }, depth: 0.4, key: "a" }],
    lanes: [{ target: { depthOf: "a" }, points: DEPTH_LANE }],
  },
  probes: ["A"],
};

const reachOf = (ticks: readonly TickReading[]): number => {
  requireFinite(ticks.map((tick) => tick.value), "probe A");
  return ticks.reduce((reach, tick) => Math.max(reach, Math.abs(tick.value - BASE)), 0);
};
const within = (ticks: readonly TickReading[], from: number, to: number) => ticks.filter((tick) => tick.pulse >= from && tick.pulse < to);

const automatedJudge = (holds: MrStatus) => (renders: readonly TransportRender[], ctx: ModContext): MrVerdict => {
  requireRenders("depth-automated", renders, 1);
  const ticks = ticksOf(renders[0], DEPTH_AUTOMATED, "A", ctx);
  return allOf(holds, [0, 1, 2, 3].map((k) => {
    const reach = reachOf(within(ticks, k * CYCLE, (k + 1) * CYCLE));
    const lo = PEAK_SAMPLING * depthOfLane(k * CYCLE);
    const hi = depthOfLane((k + 1) * CYCLE) + MODEL_TOL;
    return { label: `cycle ${k + 1}`, verdict: condition(holds, reach >= lo && reach <= hi, `reach ${reach.toFixed(4)} in ${lo.toFixed(4)}..${hi.toFixed(4)}`, { reach, lo, hi }) };
  }));
};

// depth-modulated: a fast sine (1/16) on A at depth 0 and on B at 0.3; a slow sine (1 bar) on the depth of the A
// assignment. A must reach far at the slow sine's peaks, close at its neutral (half a bar), and follow the fast LFO's
// sign on the positive peak and invert it on the negative one; B proves the fast LFO reaches the probes.
const FAST = RATE.sixteenth;
const DEPTH_MODULATED: ModRender = {
  label: "sine 1/16 on A at depth 0 and on B at 0.3; a 1-bar sine on the A depth at 0.2",
  scene: {
    bpm: BPM, probeBase: { A: BASE, B: BASE },
    modulators: [lfoSpec("fast", { rateSync: FAST }), lfoSpec("slow", { rateSync: RATE.oneBar })],
    assignments: [
      { from: "fast", to: { probe: "A" }, depth: 0, key: "fa" },
      { from: "fast", to: { probe: "B" }, depth: 0.3, key: "fb" },
      { from: "slow", to: { depthOf: "fa" }, depth: 0.2 },
    ],
  },
  probes: ["A", "B"],
};
/** One fast cycle (240 pulses) centred on each landmark of the slow sine */
const WINDOW = 120;
const POSITIVE_PEAK = BAR / 4, NEUTRAL = BAR / 2, NEGATIVE_PEAK = (3 * BAR) / 4;
/** A reach that counts as open: ten motion floors */
const OPEN_FLOOR = 0.1;
/** The neutral window's reach may be at most this share of the peaks' (the slow sine is ≤ 0.2 of its peak there) */
const CLOSED_SHARE = 0.25;

const modulatedJudge = (holds: MrStatus) => (renders: readonly TransportRender[], ctx: ModContext): MrVerdict => {
  requireRenders("depth-modulated", renders, 1);
  const a = ticksOf(renders[0], DEPTH_MODULATED, "A", ctx);
  const b = ticksOf(renders[0], DEPTH_MODULATED, "B", ctx);
  requireMotion(b.map((tick) => tick.value), "probe B (the fast LFO at a fixed depth)");
  const bAt = new Map(b.map((tick) => [tick.pulse, tick.value]));
  const around = (centre: number) => within(a, centre - WINDOW, centre + WINDOW);
  const correlation = (centre: number) => around(centre).reduce((sum, tick) => sum + (tick.value - BASE) * ((bAt.get(tick.pulse) ?? BASE) - BASE), 0);
  const positive = reachOf(around(POSITIVE_PEAK));
  const negative = reachOf(around(NEGATIVE_PEAK));
  const neutral = reachOf(around(NEUTRAL));
  const [inPhase, inverted] = [correlation(POSITIVE_PEAK), correlation(NEGATIVE_PEAK)];
  return allOf(holds, [
    { label: "opens", verdict: condition(holds, positive >= OPEN_FLOOR && negative >= OPEN_FLOOR, `reach ${positive.toFixed(4)} and ${negative.toFixed(4)} at the driver's peaks`, { positive, negative }) },
    { label: "closes", verdict: condition(holds, neutral <= CLOSED_SHARE * Math.min(positive, negative), `reach ${neutral.toFixed(4)} at the driver's neutral`, { neutral }) },
    { label: "signed", verdict: condition(holds, inPhase > 0 && inverted < 0, `A against B: ${inPhase.toExponential(2)} at the positive peak, ${inverted.toExponential(2)} at the negative`, { inPhase, inverted }) },
  ]);
};

// modulator-param-automated: Sync stepped from 1/4 (index 6, unit 6/12) to 1/8 (index 8, unit 8/12) at bar 2, the
// field's `ValueMapping.linearInteger(0, 12)`; the period halves from 960 to 480 pulses
const RATE_LANE = [{ pulse: 0, value: 6 / 12, interpolation: "step" as const }, { pulse: BAR, value: 8 / 12, interpolation: "step" as const }];
const RATE_AUTOMATED: ModRender = {
  label: "sine on A at 0.5 depth 0.4, Sync automated 1/4 → 1/8 at bar 2",
  scene: {
    bpm: BPM, probeBase: { A: BASE }, modulators: [lfoSpec("lfo")], assignments: [{ from: "lfo", to: { probe: "A" }, depth: 0.4 }],
    lanes: [{ target: { modulator: { key: "lfo", field: "rateSync" } }, points: RATE_LANE }],
  },
  probes: ["A"], seconds: 2,
};
/** A crossing found between ticks moves by up to a tick and a quantum (10 + 10.24 pulses at 240 bpm) */
const PERIOD_TOL = 21;

const rateJudge = (holds: MrStatus) => (renders: readonly TransportRender[], ctx: ModContext): MrVerdict => {
  requireRenders("modulator-param-automated", renders, 1);
  const ticks = ticksOf(renders[0], RATE_AUTOMATED, "A", ctx);
  requireMotion(ticks.map((tick) => tick.value), "probe A");
  const half = (from: number, to: number, expected: number) => {
    const part = within(ticks, from, to);
    return judgePeriod(holds, part.map((tick) => tick.value), part.map((tick) => tick.pulse), expected, PERIOD_TOL);
  };
  return allOf(holds, [
    { label: "bar 1 at 1/4", verdict: half(0, BAR, CYCLE) },
    { label: "bar 2 at 1/8", verdict: half(BAR + 10, 2 * BAR, CYCLE / 2) },
  ]);
};

/** The schema's refusal of a pointer to a field that does not accept it */
export const REFUSAL = /does not satisfy any of the allowed types/;

/** Whether `scene` applies on a fresh copy: "refused" on the schema's refusal; any other throw propagates */
export async function attempt(io: ModGraphIO, scene: ModScene): Promise<"accepted" | "refused"> {
  try {
    await io.withScene(scene, () => undefined);
    return "accepted";
  } catch (error) {
    if (error instanceof Error && REFUSAL.test(error.message)) return "refused";
    throw error;
  }
}

const bare = (key: string, kind: ModulatorKind) => ({ key, kind, settings: {} });
const sceneOf = (parts: Partial<ModScene>): ModScene => ({ bpm: BPM, probeBase: {}, modulators: [], assignments: [], ...parts });
const laneOn = (key: string, field: string) => ({ target: { modulator: { key, field } }, points: [{ pulse: 0, value: 0.5 }] });

const LFO_CONTROLS = ["shape", "rateSync", "rateAbsolute", "phase", "exponent", "amount"];

const notModulatable = (holds: MrStatus) => async (io: ModGraphIO): Promise<MrVerdict> => {
  const parts: { label: string; verdict: MrVerdict }[] = [];
  for (const field of LFO_CONTROLS) {
    const modulated = await attempt(io, sceneOf({
      modulators: [bare("target", "lfo"), bare("driver", "lfo")],
      assignments: [{ from: "driver", to: { modulatorParam: { key: "target", field } }, depth: 0.5 }],
    }));
    const automated = await attempt(io, sceneOf({ modulators: [bare("target", "lfo")], lanes: [laneOn("target", field)] }));
    parts.push({ label: field, verdict: condition(holds, modulated === "refused" && automated === "accepted", `a modulator ${modulated}, a lane ${automated}`) });
  }
  const depth = await attempt(io, sceneOf({
    probeBase: { A: BASE },
    modulators: [bare("target", "lfo"), bare("driver", "lfo")],
    assignments: [{ from: "target", to: { probe: "A" }, depth: 0.3, key: "t" }, { from: "driver", to: { depthOf: "t" }, depth: 0.2 }],
  }));
  parts.push({ label: "depth", verdict: condition(holds, depth === "accepted", `a modulator on a depth ${depth}`) });
  return allOf(holds, parts);
};

const PATTERN_FIELDS: readonly { kind: ModulatorKind; field: string; lane: boolean }[] = [
  { kind: "steps", field: "count", lane: false }, { kind: "steps", field: "direction", lane: false },
  { kind: "random", field: "loop", lane: false }, { kind: "random", field: "seed", lane: false }, { kind: "random", field: "levels", lane: false },
  // controls riding a curve on the same kinds: the lane path works
  { kind: "steps", field: "rateSync", lane: true }, { kind: "random", field: "smooth", lane: true },
];

const patternNoLane = (holds: MrStatus) => async (io: ModGraphIO): Promise<MrVerdict> => {
  const parts: { label: string; verdict: MrVerdict }[] = [];
  for (const { kind, field, lane } of PATTERN_FIELDS) {
    const outcome = await attempt(io, sceneOf({ modulators: [bare("m", kind)], lanes: [laneOn("m", field)] }));
    const ok = outcome === (lane ? "accepted" : "refused");
    parts.push({ label: `${kind}.${field}`, verdict: condition(holds, ok, `a lane ${outcome}${lane ? " (a control that rides a curve)" : ""}`) });
  }
  return allOf(holds, parts);
};

const depthRow = (spec: Omit<Parameters<typeof renderRow>[0], "family">) => renderRow({ ...spec, family: "depth" });

export const DEPTH_ROWS: readonly ModAnyRow[] = [
  depthRow({
    id: "depth-automated", label: "A lane on a depth drives the reach",
    claim: "manual §10: \"A modulator's own controls are parameters too, and so is every depth in its target list. Right-click one and choose Create Automation to give it a lane\" (the depth, stored 0.4, automated 0 → 0.4 over a bar: each cycle's reach between the depth at its start and its end)",
    authority: "manual", renders: [DEPTH_AUTOMATED], judge: automatedJudge,
  }),
  depthRow({
    id: "depth-modulated", label: "A slow LFO on a depth opens and closes the movement",
    claim: "manual §3: \"Because a depth takes Modulate, one modulator can set how far another reaches.\" (a 1-bar sine on the depth of a 1/16 sine: open at its peaks, closed at its neutral, inverted on its negative half)",
    authority: "manual", renders: [DEPTH_MODULATED], judge: modulatedJudge,
  }),
  graphRow({
    id: "modulator-param-not-modulatable", family: "depth", label: "A modulator's own controls take a lane, not a modulator",
    claim: "manual §3: \"Depth is the only modulator-side parameter that takes modulation. A modulator's own controls take automation and MIDI, but not another modulator.\" (LFO Shape, Sync, Free, Phase, Pow and Range; MIDI not measured)",
    authority: "manual", check: notModulatable,
  }),
  depthRow({
    id: "modulator-param-automated", label: "An automated Sync changes the period",
    claim: "manual §10: \"A modulator's own controls are parameters too\" (Sync automated 1/4 → 1/8 at bar 2: the period halves from 960 to 480 pulses)",
    authority: "manual", renders: [RATE_AUTOMATED], judge: rateJudge,
  }),
  graphRow({
    id: "pattern-controls-carry-no-lane", family: "depth", label: "Steps count and mode, Random loop, seed and levels take no lane",
    claim: "manual §10: \"The controls that shape a pattern rather than ride a curve are ordinary fields and carry no lane: the Steps count and mode, and the Random loop, seed and levels.\"",
    authority: "manual", check: patternNoLane,
  }),
];
