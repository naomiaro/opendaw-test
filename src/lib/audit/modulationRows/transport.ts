// Plain Node must load this file: no SDK value imports.
/**
 * Transport (manual §0, §5): what a modulator does while the transport is stopped, on a resume, a locate, a loop jump
 * and a marker repeat, and under tempo automation. The script rows drive the offline engine's own transport
 * (`renderTransportScript`): it has no pause, `stop` rewinds to 0 (`OfflineEngineRenderer.stop` sends stop(true)), so
 * "pause and resume" is measured as stop, run stopped, play. A sine at 1/4 on A and a 2 Hz Free sine on B (base 0.5,
 * depth 0.4, 240 bpm) are fitted to the textbook model from the position each segment re-aligns to; the step counts put
 * that position's phase well away from where a modulator that kept its phase would be, at both rates.
 *
 * The loop and marker rows compare each pass with the first, tick for tick. At 187.5 bpm a bar is 1.28 s, 480 quanta
 * at 48 kHz and 441 at 44.1 kHz, so every pass starts on a quantum. At 48 kHz the wrap lands exactly on it; at 44.1 kHz
 * the transport adds a quantum's pulses (8.7075…, not exact in float) 441 times a pass, and the accumulated error can
 * reach the loop end one quantum late, that quantum keeping its pre-wrap value: there the first quantum of every pass
 * is left out.
 */
import type { MrStatus, MrVerdict } from "../mixerRoutingJudges";
import { readTicks, QUANTUM_FRAMES, modelTimeOfTick, UPDATE_PULSES, PPQN_QUARTER, type TickReading } from "../modulationGrid";
import { F32_ULP_TOL, judgeConstant, judgeDiffers, judgeSeries, MOTION_FLOOR, requireMotion } from "../modulationJudges";
import type { ModScene } from "../modulationScene";
import type { TransportRender, TransportStep } from "../modulationTransport";
import { allOf, condition, fitProbe, lfoSpec, requireRenders, type ModelProbe } from "./fit";
import { laneValueAt, lfoRaw, LFO_SHAPE, MODEL_TOL, RATE } from "./model";
import { markFrame, sliceRender, stemOf } from "./read";
import { renderRow, type ModAnyRow, type ModContext, type ModRender } from "./types";

const BPM = 240;
const BASE = 0.5;
const DEPTH = 0.4;
const BAR = 4 * PPQN_QUARTER;

/** `n` render quanta */
export const quanta = (n: number): TransportStep => ({ op: "step", frames: n * QUANTUM_FRAMES });

const SCENE_AB: ModScene = {
  bpm: BPM, probeBase: { A: BASE, B: BASE },
  modulators: [lfoSpec("sync"), lfoSpec("free", { rateSync: RATE.off, rateAbsolute: 2 })],
  assignments: [{ from: "sync", to: { probe: "A" }, depth: DEPTH }, { from: "free", to: { probe: "B" }, depth: DEPTH }],
};

const scripted = (label: string, script: TransportStep[], scene: ModScene = SCENE_AB, probes: ModelProbe[] = ["A", "B"]): ModRender =>
  ({ label, scene, probes, script });

const spanOf = (values: ArrayLike<number>): number => {
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < values.length; i++) { lo = Math.min(lo, values[i]); hi = Math.max(hi, values[i]); }
  return values.length === 0 ? 0 : hi - lo;
};

/** Every probe of `spec`, from frame `from` on, fitted to the model of a render starting at `startPulse` */
function fitFrom(holds: MrStatus, render: TransportRender, spec: ModRender, from: number, startPulse: number, ctx: ModContext): MrVerdict {
  const segment = sliceRender(render, from);
  const asSlice: ModRender = { label: spec.label, scene: spec.scene, probes: spec.probes, startPulse };
  return allOf(holds, (spec.probes as ModelProbe[]).map((probe) => {
    const fit = fitProbe(holds, segment, asSlice, probe, ctx);
    if (fit.verdict.status === holds) return { label: probe, verdict: fit.verdict };
    const off = offTicks(fit);
    return {
      label: probe,
      verdict: { ...fit.verdict, figure: `${fit.verdict.figure}; ${describeOff(off, fit.got.length)}`, values: { ...fit.verdict.values, offTicks: off.length } },
    };
  }));
}

export interface OffTick { index: number; frame: number; quantum: number; got: number; expected: number }

/** The judged ticks off the model past its tolerance, with the segment frame and quantum each sits in */
export function offTicks(fit: Pick<ReturnType<typeof fitProbe>, "ticks" | "model" | "got" | "expected">): OffTick[] {
  const judged = fit.ticks.filter((_, i) => !fit.model[i].ambiguous);
  return judged.flatMap((tick, i) => Math.abs(fit.got[i] - fit.expected[i]) > MODEL_TOL
    ? [{ index: i, frame: tick.frame, quantum: Math.floor(tick.frame / QUANTUM_FRAMES), got: fit.got[i], expected: fit.expected[i] }]
    : []);
}

/** "n of m ticks off" and the first few, so a stale first quantum reads apart from a lasting phase error */
export function describeOff(off: readonly OffTick[], judged: number, shown = 4): string {
  const first = off.slice(0, shown).map((tick) =>
    `tick ${tick.index} (frame ${tick.frame.toFixed(1)}, quantum ${tick.quantum}): got ${tick.got.toFixed(6)}, expected ${tick.expected.toFixed(6)}`);
  return `${off.length} of ${judged} ticks off${first.length > 0 ? `, first ${first.join("; ")}` : ""}`;
}

// runs-while-stopped: 64 quanta playing, then 256 stopped; the second half of the stopped part must still move
export const RUNS = scripted("play 64 quanta, stop, run 256 quanta stopped", [{ op: "play" }, quanta(64), { op: "stop" }, quanta(256)]);

const runsJudge = (holds: MrStatus) => (renders: readonly TransportRender[]): MrVerdict => {
  requireRenders("runs-while-stopped", renders, 1);
  const [render] = renders;
  const stop = markFrame(render, "stop");
  return allOf(holds, (RUNS.probes as ModelProbe[]).map((probe) => {
    const stem = stemOf(render, RUNS.probes, probe);
    requireMotion(Array.from(stem.subarray(0, stop)), `probe ${probe} while playing`);
    const late = stem.subarray(stop + Math.floor((stem.length - stop) / 2));
    if (late.length === 0) throw new Error("runs-while-stopped rendered nothing after the stop");
    const span = spanOf(late);
    return { label: probe, verdict: condition(holds, span >= MOTION_FLOOR, `spans ${span.toFixed(4)} over the second half of the stopped part`, { span }) };
  }));
};

// macro-holds-while-stopped: a Macro whose value lane ramps 0 → 1 over a bar moves A while playing; once stopped it
// holds (the first quanta after the stop may carry the one change to the stopped position's value)
export const MACRO_SETTLE_QUANTA = 2;
export const MACRO = scripted("Macro, its value automated 0 → 1 over a bar: play 128 quanta, stop, run 128 quanta stopped",
  [{ op: "play" }, quanta(128), { op: "stop" }, quanta(128)],
  {
    bpm: BPM, probeBase: { A: BASE },
    modulators: [{ key: "macro", kind: "macro", settings: {}, bipolar: true, amount: 1 }],
    assignments: [{ from: "macro", to: { probe: "A" }, depth: DEPTH }],
    lanes: [{ target: { modulator: { key: "macro", field: "value" } }, points: [{ pulse: 0, value: 0 }, { pulse: BAR, value: 1 }] }],
  },
  ["A"]);

/** The Macro's output on A while stopped: its lane at the stopped position (pulse 0: the offline stop rewinds) */
export const macroHeldValue = (): number =>
  BASE + Math.fround(DEPTH) * (2 * laneValueAt(MACRO.scene.lanes![0].points, 0) - 1);

/**
 * `spec`'s probe A must move while playing, then, from the (settle + 1). quantum after the stop, hold still within
 * 2.4e-7 (2 ulp at 1.0) AND sit at `heldValue` within MODEL_TOL (a probe gone silent on the stop is still, too)
 */
export const heldAfterStopJudge = (spec: ModRender, heldValue: number, what: string) =>
  (holds: MrStatus) => (renders: readonly TransportRender[]): MrVerdict => {
    requireRenders(spec.label, renders, 1);
    const [render] = renders;
    const stop = markFrame(render, "stop");
    const stem = stemOf(render, spec.probes, "A");
    requireMotion(Array.from(stem.subarray(0, stop)), "probe A while playing");
    const held = Array.from(stem.subarray(stop + MACRO_SETTLE_QUANTA * QUANTUM_FRAMES));
    if (held.length === 0) throw new Error(`${spec.label} rendered nothing after the stop`);
    const still = judgeConstant(holds, held, F32_ULP_TOL);
    const off = held.reduce((most, value) => Math.max(most, Math.abs(value - heldValue)), 0);
    return allOf(holds, [
      { label: "still", verdict: { ...still, figure: `${what}, from the ${MACRO_SETTLE_QUANTA + 1}. quantum after the stop: ${still.figure}` } },
      {
        label: "at the stopped position's value", verdict: condition(holds, off <= MODEL_TOL,
          `held ${held[0].toFixed(6)}, expected ${heldValue.toFixed(6)} (the lane at pulse 0, where the stop rewinds); worst ${off.toExponential(2)}`,
          { held: held[0], expected: heldValue, worstError: off }),
      },
    ]);
  };

const macroJudge = heldAfterStopJudge(MACRO, macroHeldValue(), "A");

/** Fits every probe after the `nth` mark of `op` to the model from `startPulse` */
const fitAfter = (spec: ModRender, op: TransportStep["op"], nth: number, startPulse: number, what: string) =>
  (holds: MrStatus) => (renders: readonly TransportRender[], ctx: ModContext): MrVerdict => {
    requireRenders(spec.label, renders, 1);
    const verdict = fitFrom(holds, renders[0], spec, markFrame(renders[0], op, nth), startPulse, ctx);
    return { ...verdict, figure: `${what}: ${verdict.figure}` };
  };

/** A locate target half a turn into A's 1/4 cycle and a quarter turn into B's 2 Hz cycle (2400 pulses = 0.625 s) */
export const LOCATE_PULSE = 2400;

export const STOP_PLAY = scripted("play 64 quanta, stop, run 47 quanta stopped, play 128 quanta",
  [{ op: "play" }, quanta(64), { op: "stop" }, quanta(47), { op: "play" }, quanta(128)]);
export const LOCATE_PLAYING = scripted(`play 64 quanta, locate to ${LOCATE_PULSE} while playing, 128 quanta`,
  [{ op: "play" }, quanta(64), { op: "setPosition", pulse: LOCATE_PULSE }, quanta(128)]);
export const LOCATE_PAUSED = scripted(`play 64 quanta, stop, run 32 quanta stopped, locate to ${LOCATE_PULSE}, run 128 quanta stopped`,
  [{ op: "play" }, quanta(64), { op: "stop" }, quanta(32), { op: "setPosition", pulse: LOCATE_PULSE }, quanta(128)]);

// loops and marker repeats: a bar at 187.5 bpm, three passes; A a 2-bar sine (half a turn a pass), B 0.25 Hz Free
// (0.32 turn a pass), so a modulator that kept its phase across the wrap reads each pass differently
export const LOOP_BPM = 187.5;
export const PASSES = 3;
const LOOP_MODULATORS = [lfoSpec("sync", { rateSync: RATE.twoBars }), lfoSpec("free", { rateSync: RATE.off, rateAbsolute: 0.25 })];
const LOOP_ASSIGNMENTS = [{ from: "sync", to: { probe: "A" as const }, depth: DEPTH }, { from: "free", to: { probe: "B" as const }, depth: DEPTH }];
const PASS_SECONDS = BAR * 60 / (LOOP_BPM * PPQN_QUARTER);

export const LOOP: ModRender = {
  label: `a 1-bar loop at ${LOOP_BPM} bpm, ${PASSES} passes`,
  scene: { bpm: LOOP_BPM, probeBase: { A: BASE, B: BASE }, modulators: LOOP_MODULATORS, assignments: LOOP_ASSIGNMENTS, loop: { from: 0, to: BAR } },
  probes: ["A", "B"], seconds: PASSES * PASS_SECONDS, keepLoop: true,
};
export const MARKER_REPEAT: ModRender = {
  label: `a marker at 0 playing ${PASSES} times, the next at bar 2, ${LOOP_BPM} bpm`,
  scene: {
    bpm: LOOP_BPM, probeBase: { A: BASE, B: BASE }, modulators: LOOP_MODULATORS, assignments: LOOP_ASSIGNMENTS,
    markers: [{ pulse: 0, repeat: PASSES }, { pulse: BAR, repeat: 1 }],
  },
  probes: ["A", "B"], seconds: PASSES * PASS_SECONDS,
};

/** A pass's length in frames: a whole number at both rates */
export function passFrames(rate: number): number {
  const frames = PASS_SECONDS * rate;
  if (Math.abs(frames - Math.round(frames)) > 1e-6) throw new Error(`a pass is ${frames} frames at ${rate} Hz, not a whole number`);
  return Math.round(frames);
}

/** The anchor granularity the rows allow: none at 48 kHz, the first quantum of each pass otherwise */
export const skipsFirstQuantum = (rate: number): boolean => rate !== 48000;

/** Pass `k`'s ticks of `probe` (pass-relative frames and pulses), the first quantum left out where the rate allows */
export function passTicks(render: TransportRender, spec: ModRender, probe: ModelProbe, rate: number, k: number): TickReading[] {
  const stem = stemOf(render, spec.probes, probe);
  const frames = passFrames(rate);
  if (stem.length < (k + 1) * frames) throw new Error(`the render is ${stem.length} frames, pass ${k} ends at ${(k + 1) * frames}`);
  const ticks = readTicks(stem.subarray(k * frames, (k + 1) * frames), { rate, bpm: spec.scene.bpm, startPulse: 0, frames });
  return skipsFirstQuantum(rate) ? ticks.filter((tick) => tick.frame >= QUANTUM_FRAMES) : ticks;
}

const valuesOf = (ticks: readonly TickReading[]) => ticks.map((tick) => tick.value);

/** Every later pass equals the first, tick for tick (within 2.4e-7, 2 ulp at 1.0), for each probe */
const passesRepeat = (spec: ModRender) => (holds: MrStatus) => (renders: readonly TransportRender[], ctx: ModContext): MrVerdict => {
  requireRenders(spec.label, renders, 1);
  return allOf(holds, (spec.probes as ModelProbe[]).flatMap((probe) => {
    const first = valuesOf(passTicks(renders[0], spec, probe, ctx.rate, 0));
    requireMotion(first, `probe ${probe} in the first pass`);
    return Array.from({ length: PASSES - 1 }, (_, i) => {
      const verdict = judgeSeries(holds, valuesOf(passTicks(renders[0], spec, probe, ctx.rate, i + 1)), first, F32_ULP_TOL);
      return { label: `${probe} pass ${i + 2}`, verdict: { ...verdict, figure: `against pass 1: ${verdict.figure}` } };
    });
  }));
};

/** The second pass differs from the first (a modulator that drifts across repeats), for one probe */
const secondPassDiffers = (spec: ModRender, probe: ModelProbe) =>
  (holds: MrStatus) => (renders: readonly TransportRender[], ctx: ModContext): MrVerdict => {
    requireRenders(spec.label, renders, 1);
    const first = Float32Array.from(valuesOf(passTicks(renders[0], spec, probe, ctx.rate, 0)));
    const second = Float32Array.from(valuesOf(passTicks(renders[0], spec, probe, ctx.rate, 1)));
    const verdict = judgeDiffers(holds, second, first);
    return { ...verdict, figure: `probe ${probe}, pass 2 against pass 1: ${verdict.figure}` };
  };

// sync-under-tempo-automation: bar 1 at 187.5 bpm (480 / 441 quanta), bar 2 at 240, a step at the bar line, so the
// change lands on a quantum at both rates; A, a sine at 1/4, must turn once every 960 pulses across both tempi
export const TEMPO_FROM = 187.5;
export const TEMPO_TO = 240;
export const TEMPO: ModRender = {
  label: `sine 1/4 on A, tempo ${TEMPO_FROM} bpm for a bar then ${TEMPO_TO}`,
  scene: {
    bpm: TEMPO_FROM, probeBase: { A: BASE }, modulators: [lfoSpec("sync")], assignments: [{ from: "sync", to: { probe: "A" }, depth: DEPTH }],
    lanes: [{ target: { tempo: true }, points: [{ pulse: 0, value: TEMPO_FROM, interpolation: "step" }, { pulse: BAR, value: TEMPO_TO, interpolation: "step" }] }],
  },
  probes: ["A"],
  seconds: BAR * 60 / (TEMPO_FROM * PPQN_QUARTER) + BAR * 60 / (TEMPO_TO * PPQN_QUARTER),
};

const framesPerPulse = (bpm: number, rate: number) => 60 * rate / (bpm * PPQN_QUARTER);

/** The tempo row's frame of a pulse (the tempo steps at the bar line) */
export function tempoFrameOf(pulse: number, rate: number): number {
  const first = framesPerPulse(TEMPO_FROM, rate);
  return pulse <= BAR ? pulse * first : BAR * first + (pulse - BAR) * framesPerPulse(TEMPO_TO, rate);
}

/** The tempo row's pulse at a frame */
export function tempoPulseOf(frame: number, rate: number): number {
  const barFrames = tempoFrameOf(BAR, rate);
  return frame <= barFrames ? frame / framesPerPulse(TEMPO_FROM, rate) : BAR + (frame - barFrames) / framesPerPulse(TEMPO_TO, rate);
}

/** The tempo row's update ticks, each read halfway to the next as `readTicks` does */
export function tempoTicks(stem: Float32Array, rate: number): TickReading[] {
  const ticks: TickReading[] = [];
  for (let pulse = 0; tempoFrameOf(pulse + UPDATE_PULSES, rate) <= stem.length; pulse += UPDATE_PULSES) {
    const frame = tempoFrameOf(pulse, rate);
    ticks.push({ pulse, frame, value: stem[Math.floor((frame + tempoFrameOf(pulse + UPDATE_PULSES, rate)) / 2)] });
  }
  return ticks;
}

/** A's value at a tick: the sine at the pulse of the quantum's start holding the tick */
export const tempoModel = (tick: TickReading, rate: number): number =>
  BASE + DEPTH * lfoRaw(LFO_SHAPE.sine, tempoPulseOf(modelTimeOfTick(tick.frame), rate) / PPQN_QUARTER);

/**
 * The frames between update ticks the stem itself shows between `from` and `to`: the median spacing of the frames where
 * its value changes. Ticks arrive every 10 pulses, so this is the transport's own tempo, read without the scene's word.
 */
export function measuredTickSpacing(stem: Float32Array, from: number, to: number): number {
  const changes: number[] = [];
  for (let i = Math.max(1, Math.floor(from)); i < Math.min(stem.length, to); i++) if (stem[i] !== stem[i - 1]) changes.push(i);
  if (changes.length < 3) throw new Error(`sync-under-tempo-automation saw ${changes.length} value changes in frames ${from}..${to}`);
  const gaps = changes.slice(1).map((at, i) => at - changes[i]).sort((a, b) => a - b);
  return gaps[Math.floor(gaps.length / 2)];
}

/** The tempo the scene wrote must be the one the render ran at: each bar's tick spacing within a frame of the curve's */
export function requireTempoApplied(stem: Float32Array, rate: number): string {
  const barFrames = tempoFrameOf(BAR, rate);
  const bars = [
    { bpm: TEMPO_FROM, spacing: measuredTickSpacing(stem, 0, barFrames) },
    { bpm: TEMPO_TO, spacing: measuredTickSpacing(stem, barFrames + QUANTUM_FRAMES, stem.length) },
  ];
  for (const { bpm, spacing } of bars) {
    const expected = UPDATE_PULSES * framesPerPulse(bpm, rate);
    if (Math.abs(spacing - expected) > 1) {
      throw new Error(`the render's ticks are ${spacing} frames apart where ${bpm} bpm puts them ${expected.toFixed(2)} apart: the tempo lane did not play as written`);
    }
  }
  return bars.map(({ bpm, spacing }) => `${spacing} frames per tick at ${bpm} bpm`).join(", ");
}

const tempoJudge = (holds: MrStatus) => (renders: readonly TransportRender[], ctx: ModContext): MrVerdict => {
  requireRenders("sync-under-tempo-automation", renders, 1);
  const stem = stemOf(renders[0], TEMPO.probes, "A");
  const applied = requireTempoApplied(stem, ctx.rate);
  const ticks = tempoTicks(stem, ctx.rate);
  if (ticks.length === 0 || ticks[ticks.length - 1].pulse < 2 * BAR - 2 * UPDATE_PULSES) {
    throw new Error(`sync-under-tempo-automation read ${ticks.length} ticks, short of bar 2's end`);
  }
  const got = valuesOf(ticks);
  requireMotion(got, "probe A");
  const expected = ticks.map((tick) => tempoModel(tick, ctx.rate));
  const verdict = judgeSeries(holds, got, expected, MODEL_TOL);
  const figure = `every tick against one turn per 960 pulses (${applied}): ${verdict.figure}`;
  if (verdict.status === holds) return { ...verdict, figure };
  const off = ticks.flatMap((tick, index) => Math.abs(got[index] - expected[index]) > MODEL_TOL
    ? [{ index, frame: tick.frame, quantum: Math.floor(tick.frame / QUANTUM_FRAMES), got: got[index], expected: expected[index] }]
    : []);
  return { ...verdict, figure: `${figure}; ${describeOff(off, ticks.length)} (pulse ${ticks[off[0].index].pulse} first)`, values: { ...verdict.values, offTicks: off.length } };
};

const RESUME = "manual §5: \"both re-align to the song position when you pause, resume, locate or hit a loop jump.\"";
const FREE_RUN = "manual §5: \"Between those they free-run, so a loop does not re-phase them and a long modulator drifts across repeats instead of repeating with them.\"";

const transportRow = (spec: Omit<Parameters<typeof renderRow>[0], "family">) => renderRow({ ...spec, family: "transport" });

export const TRANSPORT_ROWS: readonly ModAnyRow[] = [
  transportRow({
    id: "runs-while-stopped", label: "A synced and a free LFO keep moving while stopped",
    claim: "manual §0: \"All of them except the Macro run on a clock and keep running while the transport is stopped.\" (Sync 1/4 on A, Free 2 Hz on B, stepped after stop)",
    authority: "manual", renders: [RUNS], judge: runsJudge,
  }),
  transportRow({
    id: "macro-holds-while-stopped", label: "A Macro holds while stopped",
    claim: "manual §9: \"A plain fader with no time base. It moves only when you move it\" (its value automated: it moves while playing, holds once stopped)",
    authority: "manual", renders: [MACRO], judge: macroJudge,
  }),
  transportRow({
    id: "realign-on-stop-play", label: "Playing after a stop re-aligns to the song position",
    claim: `${RESUME} (the offline renderer has no pause: stop rewinds to 0, the modulators run stopped, play resumes from 0)`,
    authority: "manual", renders: [STOP_PLAY], judge: fitAfter(STOP_PLAY, "play", 1, 0, "from the second play, against a render from 0"),
  }),
  transportRow({
    id: "realign-on-locate-playing", label: "A locate while playing re-aligns to the position",
    claim: `${RESUME} (setPosition to ${LOCATE_PULSE} while playing)`,
    authority: "manual", renders: [LOCATE_PLAYING], judge: fitAfter(LOCATE_PLAYING, "setPosition", 0, LOCATE_PULSE, `from the locate, against a render from ${LOCATE_PULSE}`),
  }),
  transportRow({
    id: "realign-on-locate-paused", label: "A locate while stopped re-aligns to the position",
    claim: `${RESUME} (setPosition to ${LOCATE_PULSE} while stopped; the modulators run on from there)`,
    authority: "manual", renders: [LOCATE_PAUSED], judge: fitAfter(LOCATE_PAUSED, "setPosition", 0, LOCATE_PULSE, `from the locate, against a render from ${LOCATE_PULSE}`),
  }),
  transportRow({
    id: "realign-at-loop-jump", label: "Each loop pass equals the first",
    claim: `${RESUME} (a 1-bar loop, 3 passes: Sync 2 bars on A, Free 0.25 Hz on B)`,
    authority: "manual", renders: [LOOP], judge: passesRepeat(LOOP),
  }),
  transportRow({
    id: "loop-does-not-rephase-sync", label: "A synced LFO drifts across loop passes",
    claim: `${FREE_RUN} (Sync 2 bars on A in a 1-bar loop: pass 2 against pass 1)`,
    authority: "manual", renders: [LOOP], judge: secondPassDiffers(LOOP, "A"),
  }),
  transportRow({
    id: "loop-does-not-rephase-free", label: "A free LFO drifts across loop passes",
    claim: `${FREE_RUN} (Free 0.25 Hz on B in a 1-bar loop: pass 2 against pass 1)`,
    authority: "manual", renders: [LOOP], judge: secondPassDiffers(LOOP, "B"),
  }),
  transportRow({
    id: "loop-via-marker-repeat", label: "A marker repeat re-aligns like a loop",
    claim: "source: crates/transport/src/transport.rs:320 — a marker repeat jumps back to the section start and re-anchors the transport; crates/engine/src/lib.rs:2760 — a position jump re-anchors the modulators (each pass equals the first)",
    authority: "source", renders: [MARKER_REPEAT], judge: passesRepeat(MARKER_REPEAT),
  }),
  transportRow({
    id: "sync-under-tempo-automation", label: "Sync follows automated tempo",
    claim: `manual §5: "Sync locks to the tempo, from 8 bars down to 1/32." (tempo automated ${TEMPO_FROM} → ${TEMPO_TO} bpm at the bar line: one turn every 960 pulses across both)`,
    authority: "manual", renders: [TEMPO], judge: tempoJudge,
  }),
];
