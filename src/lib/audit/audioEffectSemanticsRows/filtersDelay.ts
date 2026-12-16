/**
 * Revamp and Delay rows of the audio effect semantics audit. Every prediction is the manual's
 * (packages/app/manual/public/devices/audio/{revamp,delay}.md in the openDAW checkout); where the manual gives no
 * number the row is `reported`.
 *
 * Revamp: one band enabled at a time (the build disables the rest), levels read by one DFT bin at each probe tone over
 * 1..1.9 s (whole cycles of every probe, all multiples of 10 Hz, at both rates). Delay: an impulse at −20 dBFS, 1 s in
 * (past the delay's 0.5 s interpolation), read as echo clusters or as the peak in a slot where an echo is due.
 *
 * The judges built here are exported: the positive controls (controls.ts) build their rows from the same factories.
 */
import { Int32Field } from "@opendaw/lib-box";
import type { AudioUnitBox } from "@opendaw/studio-boxes";
import { PluginBoxes } from "@opendaw/studio-adapters";
import { EffectFactories, type EffectBox, type EffectFactory, type Project } from "@opendaw/studio-core";
import { boolField, floatField, intField, schemaBoxOf, stringField } from "@/lib/deviceFields";
import { impulsePeaks, peakDb, sampleExact, toDb, toneDb } from "../audioEffectSemanticsReaders";
import {
  LEVEL_FLOOR_DB, LevelFloorError, fmt, judge, judgeBitIdentical, judgeRenderEqual, judgeRendersDiffer, num, reported,
  requireLevel, type AesContext, type AesJudge, type AesStatus,
} from "../audioEffectSemanticsJudges";
import { dbToGain, impulseSignal, stereoProbeSignal, tonesSignal } from "../audioEffectSemanticsSignals";
import type { AesBuild, AesRenderRow } from "../audioEffectSemanticsRows";
import { SILENT_DBFS } from "./dynamics";
import { insertDevice } from "./insertDevice";

const { Revamp, Delay } = EffectFactories.AudioNamed;

const LEVEL_TOLERANCE_DB = 0.1;

// ---------------------------------------------------------------------------------------------------------------
// Formulas (the manual's)

/**
 * Revamp §2.4 / §5: a pass filter is `biquads` cascaded Butterworth biquads (§2.3 "Q = 0.707: Butterworth"), each
 * |H|² = 1 / (1 + x⁴) at `x` (> 1) into the stop band: f/fc for the low-pass, fc/f for the high-pass. In dB.
 */
export function butterworthStopDb(biquads: number, x: number): number {
  return -biquads * 10 * Math.log10(1 + x ** 4);
}

/** Delay §2: a musical fraction ("3/64") of a whole note at `bpm`, in seconds (a whole note = 4 beats) */
export function delayFractionSeconds(label: string, bpm: number): number {
  const match = /^(\d+)\/(\d+)$/.exec(label);
  if (match === null) throw new Error(`'${label}' is not a musical fraction`);
  return (Number(match[1]) / Number(match[2])) * 4 * (60 / bpm);
}

/** The Delay manual's fractions, ascending (§2 Delay Time, its table read column by column); index + 1 in the schema
 *  after "Off" */
export const DELAY_FRACTIONS = [
  "1/128", "1/96", "1/64", "1/48", "1/32", "1/24", "3/64",
  "1/16", "1/12", "3/32", "1/8", "1/6", "3/16",
  "1/4", "5/16", "1/3", "3/8", "7/16", "1/2", "1/1",
] as const;

/** The `delayMusical` / `preSync…` index of a manual fraction: the manual's ascending order after "Off" (the range row
 *  `range-delay-fractions` checks the schema's labels against that order) */
const fractionIndex = (label: string): number => {
  const index = (DELAY_FRACTIONS as readonly string[]).indexOf(label);
  if (index < 0) throw new Error(`'${label}' is not in the Delay manual's table`);
  return index + 1;
};

// ---------------------------------------------------------------------------------------------------------------
// Builds

/** Device settings by schema path (camel cased, dotted through a band): booleans, strings, ints (by the field's own
 *  type) and floats */
export type DeviceSettings = Readonly<Record<string, number | boolean | string>>;

export const applySettings = (box: EffectBox, settings: DeviceSettings): void => {
  for (const [path, value] of Object.entries(settings)) {
    if (typeof value === "boolean") boolField(box, path).setValue(value);
    else if (typeof value === "string") stringField(box, path).setValue(value);
    else if (PluginBoxes.fieldAt(schemaBoxOf(box), path) instanceof Int32Field) intField(box, path).setValue(value);
    else floatField(box, path).setValue(value);
  }
};

/** Revamp §1's seven bands, left to right, by schema name */
export const REVAMP_BANDS = ["highPass", "lowShelf", "lowBell", "midBell", "highBell", "highShelf", "lowPass"] as const;

/** Every band disabled: a row enables the one it reads */
export const REVAMP_BASELINE: DeviceSettings = Object.fromEntries(REVAMP_BANDS.map(band => [`${band}.enabled`, false]));

/**
 * The spec's Delay baseline: dry at the knob's bottom (the decibel mapping's y(0) = −∞; fields do not clamp; −72 is
 * the lowest finite value, a different setting), wet 0 dB, no feedback, cross, filter or LFO depth, both pre-delays
 * Off at 0 ms, sync Off and 0 ms (a row sets the one it reads: `delayMillis` is "additional" per the schema).
 */
export const DELAY_BASELINE: DeviceSettings = {
  dry: Number.NEGATIVE_INFINITY, wet: 0, feedback: 0, cross: 0, filter: 0, lfoDepth: 0,
  preSyncTimeLeft: 0, preSyncTimeRight: 0, preMillisTimeLeft: 0, preMillisTimeRight: 0, delayMusical: 0, delayMillis: 0,
};

/** A build of one `factory` device at `baseline`, a row's own settings on top */
export const deviceBuild = (factory: EffectFactory, baseline: DeviceSettings) =>
  (settings: DeviceSettings = {}): AesBuild => (project: Project, unit: AudioUnitBox) => {
    insertDevice(project, unit, factory, box => applySettings(box, { ...baseline, ...settings }));
  };

export const revamp = deviceBuild(Revamp, REVAMP_BASELINE);
export const delay = deviceBuild(Delay, DELAY_BASELINE);

/** One band on, with its settings (`gain`, `q`, `order`, `frequency` under the band's name) */
const band = (name: (typeof REVAMP_BANDS)[number], settings: Readonly<Record<string, number>>): DeviceSettings => ({
  [`${name}.enabled`]: true,
  ...Object.fromEntries(Object.entries(settings).map(([key, value]) => [`${name}.${key}`, value])),
});

// ---------------------------------------------------------------------------------------------------------------
// Judges

export interface Window {
  readonly fromSeconds: number;
  readonly toSeconds: number;
}

export const framesOf = (window: Window, rate: number, length: number): [number, number] =>
  [Math.round(window.fromSeconds * rate), Math.min(Math.round(window.toSeconds * rate), length)];

const FLOOR_GAIN = dbToGain(LEVEL_FLOOR_DB);

export const floorAll = (channels: readonly Float32Array[], window: Window, rate: number, what: string): void =>
  channels.forEach((channel, index) => {
    const [from, to] = framesOf(window, rate, channel.length);
    requireLevel(channel, from, to, `${what}, channel ${index}`);
  });

/** Whether error `b` is further from 0 than `a` (a NaN counts as furthest, so it is the one shown) */
const furthest = (b: number, a: number): boolean => Number.isNaN(b) || Math.abs(b) > Math.abs(a);

export interface ToneExpectation {
  readonly hz: number;
  readonly expectedDb: number;
  readonly toleranceDb: number;
}

/**
 * Render i's level at each probe tone against the reference's, every channel, within the probe's tolerance —
 * `expectations[i]` lists render i's probes. The reference and each render must carry signal in the window.
 */
export function judgeTones(expectations: readonly (readonly ToneExpectation[])[], window: Window): AesJudge {
  return judge("level", (reference, renders, ctx) => {
    floorAll(reference, window, ctx.rate, "reference");
    const [from, to] = framesOf(window, ctx.rate, reference[0].length);
    const read = expectations.flatMap((probes, index) => {
      const render = renders[index];
      if (render === undefined) throw new Error(`render ${index} is missing`);
      floorAll(render, window, ctx.rate, `render ${index}`);
      return probes.map(probe => {
        const changes = render.map((channel, c) =>
          toneDb(channel, from, to, probe.hz, ctx.rate) - toneDb(reference[c], from, to, probe.hz, ctx.rate));
        const change = changes.reduce((a, b) => (furthest(b - probe.expectedDb, a - probe.expectedDb) ? b : a));
        return { index, probe, change, error: change - probe.expectedDb };
      });
    });
    const bad = read.filter(entry => !(Math.abs(entry.error) <= entry.probe.toleranceDb));
    const worst = read.reduce((a, b) => (furthest(b.error, a.error) ? b : a));
    const shown = bad[0] ?? worst;
    return {
      status: bad.length === 0 ? "as-claimed" : "differs",
      figure: read.map(entry => `${expectations.length > 1 ? `render ${entry.index} ` : ""}${entry.probe.hz} Hz`
        + ` ${fmt(entry.change)} dB (expected ${fmt(entry.probe.expectedDb)} ± ${entry.probe.toleranceDb})`).join("; "),
      values: {
        hz: shown.probe.hz, changeDb: num(shown.change), expectedDb: shown.probe.expectedDb,
        toleranceDb: shown.probe.toleranceDb, errorDb: num(worst.error),
      },
    };
  });
}

/** Revamp §5 "matched left/right channels": on an input equal on both channels, render 0's L and R are bit-identical */
export const judgeChannelsIdentical = judge("custom", (reference, renders, ctx) => {
  const whole: Window = { fromSeconds: 0, toSeconds: reference[0].length / ctx.rate };
  floorAll(reference, whole, ctx.rate, "reference");
  floorAll(renders[0], whole, ctx.rate, "render 0");
  const read = sampleExact([renders[0][0]], [renders[0][1]]);
  return {
    status: read.equal ? "as-claimed" : "differs",
    figure: read.equal ? "L and R bit-identical"
      : `L and R differ from frame ${read.firstDiffFrame}, max |L − R| ${read.maxAbs.toExponential(2)}`,
    values: { firstDiffFrame: read.firstDiffFrame, maxAbs: num(read.maxAbs) },
  };
});

/**
 * Echoes from `from` on: the isolated peaks at or above `threshold`, with peaks closer than `mergeFrames` taken as one
 * echo at its largest sample (an echo at a fractional delay is spread over neighbouring frames by the interpolation,
 * and may ring across the threshold).
 */
export function echoClusters(channel: Float32Array, from: number, threshold: number, mergeFrames = 8):
  { frame: number; value: number }[] {
  const merged: { frame: number; value: number }[] = [];
  for (const peak of impulsePeaks(channel, from, threshold)) {
    const last = merged[merged.length - 1];
    if (last !== undefined && peak.frame - last.frame <= mergeFrames) {
      if (peak.value > last.value) merged[merged.length - 1] = peak;
    } else merged.push(peak);
  }
  return merged;
}

/** The frame of the largest |sample| */
const argMax = (channel: Float32Array): number => {
  let at = 0;
  for (let i = 1; i < channel.length; i++) if (Math.abs(channel[i]) > Math.abs(channel[at])) at = i;
  return at;
};

/** The input impulse's frame on the reference channel, which must carry it; the output must carry signal after it */
const impulseAndFloor = (reference: Float32Array, output: Float32Array, what: string): number => {
  const at = argMax(reference);
  requireLevel(reference, at, reference.length, `reference ${what}`);
  requireLevel(output, Math.min(at + 1, output.length - 1), output.length, `render 0 ${what} after the input`);
  return at;
};

/** The first echo after the input impulse (frames after it), on a channel already floored */
const firstEcho = (output: Float32Array, at: number): { lag: number; value: number } => {
  const [first] = echoClusters(output, at + 1, FLOOR_GAIN);
  if (first === undefined) throw new LevelFloorError(`no echo over ${LEVEL_FLOOR_DB} dBFS after the input`);
  return { lag: first.frame - at, value: first.value };
};

/** Render 0's first echo lags the input impulse by `seconds(ctx)`, at its rounded frame (one frame), every channel */
function judgeEchoLag(seconds: (ctx: AesContext) => number, what: string): AesJudge {
  return judge("lag", (reference, renders, ctx) => {
    const expectedSeconds = seconds(ctx);
    const expected = Math.round(expectedSeconds * ctx.rate);
    const lags = renders[0].map((channel, c) => firstEcho(channel, impulseAndFloor(reference[c], channel, `channel ${c}`)).lag);
    const worst = lags.reduce((a, b) => (Math.abs(b - expected) > Math.abs(a - expected) ? b : a));
    return {
      status: Math.abs(worst - expected) <= 1 ? "as-claimed" : "differs",
      figure: `echo ${worst} frames (${((worst / ctx.rate) * 1000).toFixed(3)} ms) after the input; expected ${expected}`
        + ` ± 1 (${what}, ${(expectedSeconds * 1000).toFixed(3)} ms)`,
      values: { lagFrames: worst, expectedFrames: expected, expectedSeconds },
    };
  });
}

/** Delay §2 / §9 "recalculated when tempo changes": the echo at the fraction's time at `bpm`; a render at another
 *  tempo throws (the row and its context must agree) */
export function judgeFractionEcho(label: string, bpm: number): AesJudge {
  return judgeEchoLag(ctx => {
    if (ctx.bpm !== bpm) throw new Error(`the row is judged at ${bpm} bpm, the render ran at ${ctx.bpm} bpm`);
    return delayFractionSeconds(label, bpm);
  }, `${label} at ${bpm} bpm`);
}

/** The echo `seconds` after the input (sync Off) */
export const judgeEchoAt = (seconds: number): AesJudge => judgeEchoLag(() => seconds, `${seconds * 1000} ms`);

/** Render 0's first left echo comes `seconds` after its first right echo (one frame) */
export function judgeEchoOffset(seconds: number): AesJudge {
  return judge("lag", (reference, renders, ctx) => {
    const [left, right] = renders[0].map((channel, c) =>
      firstEcho(channel, impulseAndFloor(reference[c], channel, `channel ${c}`)).lag);
    const expected = Math.round(seconds * ctx.rate);
    const offset = left - right;
    return {
      status: Math.abs(offset - expected) <= 1 ? "as-claimed" : "differs",
      figure: `left echo ${left}, right echo ${right} frames after the input: left − right ${offset} (expected`
        + ` ${expected} ± 1)`,
      values: { offsetFrames: offset, expectedFrames: expected, leftFrames: left, rightFrames: right },
    };
  });
}

/** Delay §3 "0%: Single echo": after the first echo nothing over 60 dB under it, every channel */
export const judgeSingleEcho = judge("custom", (reference, renders) => {
  const read = renders[0].map((channel, c) => {
    const at = impulseAndFloor(reference[c], channel, `channel ${c}`);
    const first = firstEcho(channel, at);
    return echoClusters(channel, at + 1, first.value * dbToGain(-60)).length;
  });
  const most = Math.max(...read);
  return {
    status: most === 1 ? "as-claimed" : "differs",
    figure: `${most} echo${most === 1 ? "" : "es"} over 60 dB under the first`,
    values: { echoes: most },
  };
});

/** Peak in dBFS of the slot where echo `k` (1 = first) is due, `period` apart from the input, ±2 frames */
const slotPeakDb = (channel: Float32Array, at: number, k: number, period: number, rate: number): number => {
  const due = at + Math.round(k * period * rate);
  return peakDb(channel, Math.max(0, due - 2), Math.min(channel.length, due + 3));
};

/**
 * Successive echoes `period` apart each `ratio` of the one before (`count` ratios from the first echo on,
 * `toleranceDb` on each), every channel; each echo read must clear the level floor.
 */
export function judgeEchoRatio(period: number, ratio: number, count: number, toleranceDb: number): AesJudge {
  const expectedDb = toDb(ratio);
  return judge("level", (reference, renders, ctx) => {
    const steps = renders[0].flatMap((channel, c) => {
      const at = impulseAndFloor(reference[c], channel, `channel ${c}`);
      const peaks = Array.from({ length: count + 1 }, (_, k) => {
        const peak = slotPeakDb(channel, at, k + 1, period, ctx.rate);
        if (!(peak >= LEVEL_FLOOR_DB)) {
          throw new LevelFloorError(`echo ${k + 1} on channel ${c} peaks at ${fmt(peak)} dBFS, under the floor`);
        }
        return peak;
      });
      return peaks.slice(1).map((peak, k) => peak - peaks[k]);
    });
    const worst = steps.reduce((a, b) => (Math.abs(b - expectedDb) > Math.abs(a - expectedDb) ? b : a));
    return {
      status: Math.abs(worst - expectedDb) <= toleranceDb ? "as-claimed" : "differs",
      figure: `each repeat ${fmt(worst)} dB from the last at worst (expected ${fmt(expectedDb)} = ×${ratio} ± ${toleranceDb})`,
      values: { stepDb: num(worst), expectedDb, toleranceDb },
    };
  });
}

/** The first echo, `period` after the input, sits `expectedDb` against the input impulse, every channel */
export function judgeFirstEchoLevel(period: number, expectedDb: number, toleranceDb: number): AesJudge {
  return judge("level", (reference, renders, ctx) => {
    const changes = renders[0].map((channel, c) => {
      const at = impulseAndFloor(reference[c], channel, `channel ${c}`);
      return slotPeakDb(channel, at, 1, period, ctx.rate) - toDb(Math.abs(reference[c][at]));
    });
    const worst = changes.reduce((a, b) => (Math.abs(b - expectedDb) > Math.abs(a - expectedDb) ? b : a));
    return {
      status: Math.abs(worst - expectedDb) <= toleranceDb ? "as-claimed" : "differs",
      figure: `first echo ${fmt(worst)} dB against the input (expected ${fmt(expectedDb)} ± ${toleranceDb})`,
      values: { changeDb: num(worst), expectedDb, toleranceDb },
    };
  });
}

/** An impulse on channel `side` only: render 0 carries echoes on that side and the other side is silent throughout */
export function judgeOneSided(side: 0 | 1): AesJudge {
  return judge("custom", (reference, renders) => {
    impulseAndFloor(reference[side], renders[0][side], `channel ${side}`);
    const other = renders[0][1 - side];
    const otherPeak = peakDb(other, 0, other.length);
    return {
      status: otherPeak < SILENT_DBFS ? "as-claimed" : "differs",
      figure: `${side === 0 ? "right" : "left"} channel peak ${fmt(otherPeak)} dBFS (silent: under ${SILENT_DBFS})`,
      values: { otherPeakDbfs: num(otherPeak), silentDbfs: SILENT_DBFS },
    };
  });
}

/**
 * Delay §4 "echoes alternate between left and right": an impulse on the left; in each of `slots` echo slots `period`
 * apart one side is louder by at least `dominanceDb`, and the louder side changes every slot. Which side comes first
 * is reported in the figure (`firstSide` 0 = left, 1 = right).
 */
export function judgePingPong(period: number, slots: number, dominanceDb: number): AesJudge {
  return judge("custom", (reference, renders, ctx) => {
    const at = argMax(reference[0]);
    requireLevel(reference[0], at, reference[0].length, "reference channel 0");
    const read = Array.from({ length: slots }, (_, k) => {
      const [left, right] = renders[0].map(channel => slotPeakDb(channel, at, k + 1, period, ctx.rate));
      const louder = Math.max(left, right);
      if (!(louder >= LEVEL_FLOOR_DB)) {
        throw new LevelFloorError(`echo slot ${k + 1} peaks at ${fmt(louder)} dBFS on both sides, under the floor`);
      }
      return { side: left >= right ? 0 : 1, dominance: Math.abs(left - right) };
    });
    const flips = read.slice(1).filter((entry, k) => entry.side !== read[k].side).length;
    const least = Math.min(...read.map(entry => entry.dominance));
    const ok = flips === slots - 1 && least >= dominanceDb;
    return {
      status: ok ? "as-claimed" : "differs",
      figure: `sides ${read.map(entry => (entry.side === 0 ? "L" : "R")).join(" ")}; the quieter side at least`
        + ` ${fmt(least)} dB down (expected alternation, ${dominanceDb} dB); first echo on the`
        + ` ${read[0].side === 0 ? "left" : "right"}`,
      values: { firstSide: read[0].side, flips, slots, leastDominanceDb: num(least), dominanceDb },
    };
  });
}

// ---------------------------------------------------------------------------------------------------------------
// Revamp rows

const row = (spec: Omit<AesRenderRow, "kind" | "expected"> & { expected?: AesStatus }): AesRenderRow =>
  ({ kind: "render", expected: "as-claimed", ...spec });

const REVAMP_SECONDS = 2;
/** Whole cycles of every probe (multiples of 10 Hz) at both rates, 1 s after the tones start */
const REVAMP_WINDOW: Window = { fromSeconds: 1, toSeconds: 1.9 };
const BUTTERWORTH_Q = Math.SQRT1_2;
const HZ = 1000;
const BELL_GAINS = [6, -12, 24] as const;
const tone1k = tonesSignal([{ hz: HZ, dbfs: -30 }], REVAMP_SECONDS);
const tone = (hz: number, expectedDb: number, toleranceDb: number): ToneExpectation => ({ hz, expectedDb, toleranceDb });

const BELLS = [["low", "lowBell", "Low Bell (band 3)"], ["mid", "midBell", "Mid Bell (band 4)"],
  ["high", "highBell", "High Bell (band 5)"]] as const;

/** Probes one and two octaves into the stop band, and a pass-band tone that keeps the output over the level floor */
const PASS_FILTERS = [
  { id: "high-pass", name: "highPass", title: "High-pass", section: "§3.1", cutoff: 2000, probes: [1000, 500], pass: 8000,
    into: (hz: number) => 2000 / hz },
  { id: "low-pass", name: "lowPass", title: "Low-pass", section: "§3.5", cutoff: 200, probes: [400, 800], pass: 50,
    into: (hz: number) => hz / 200 },
] as const;

const REVAMP_ROWS: readonly AesRenderRow[] = [
  row({
    id: "revamp-all-disabled", device: "revamp", label: "All bands disabled",
    claim: "Revamp §1 Band Structure: \"Disabled bands are bypassed\" — every band disabled, the output is the input"
      + " bit for bit (a different tone and level per channel)",
    signal: stereoProbeSignal(REVAMP_SECONDS), reference: null, renders: [{ label: "all off", build: revamp() }],
    judge: judgeBitIdentical,
  }),
  ...BELLS.map(([id, name, title]) => row({
    id: `revamp-${id}-bell-gain`, device: "revamp", label: `${title}: gain at its centre`,
    claim: `Revamp §3.3 Bell (Peaking): "Boosts or cuts a band of frequencies centered at the cutoff frequency" — the`
      + ` ${title} alone at 1 kHz, Q 0.707: the level at 1 kHz changes by its gain (${BELL_GAINS.join(", ")} dB;`
      + ` a −30 dBFS sine, 0.1 dB)`,
    signal: tone1k, reference: null,
    renders: BELL_GAINS.map(gain => ({
      label: `gain ${gain}`, build: revamp(band(name, { frequency: HZ, gain, q: BUTTERWORTH_Q })),
    })),
    judge: judgeTones(BELL_GAINS.map(gain => [tone(HZ, gain, LEVEL_TOLERANCE_DB)]), REVAMP_WINDOW),
  })),
  row({
    id: "revamp-bells-in-series", device: "revamp", label: "Two bells in series",
    claim: "Revamp §1 Band Structure: \"The seven bands are processed in series\" — Low and Mid Bell both at 1 kHz,"
      + " +6 dB each: +12 dB at 1 kHz (0.1 dB)",
    signal: tone1k, reference: null,
    renders: [{
      label: "low + mid bell +6", build: revamp({
        ...band("lowBell", { frequency: HZ, gain: 6, q: BUTTERWORTH_Q }),
        ...band("midBell", { frequency: HZ, gain: 6, q: BUTTERWORTH_Q }),
      }),
    }],
    judge: judgeTones([[tone(HZ, 12, LEVEL_TOLERANCE_DB)]], REVAMP_WINDOW),
  }),
  ...([["low", "lowShelf", "§3.2 Low Shelf", "below", 100, 10_000], ["high", "highShelf", "§3.4 High Shelf", "above",
    10_000, 100]] as const).map(([id, name, section, side, shelved, flat]) => row({
    id: `revamp-${id}-shelf`, device: "revamp", label: `${id === "low" ? "Low" : "High"} shelf +6 dB at 1 kHz`,
    claim: `Revamp ${section}: "Boosts or cuts all frequencies ${side} the cutoff by the specified gain amount" — at`
      + ` 1 kHz, +6 dB: +6 dB at ${shelved} Hz and 0 dB at ${flat} Hz, a decade either side (0.5 dB)`,
    signal: tonesSignal([{ hz: 100, dbfs: -20 }, { hz: 10_000, dbfs: -20 }], REVAMP_SECONDS), reference: null,
    renders: [{ label: "+6 dB at 1 kHz", build: revamp(band(name, { frequency: HZ, gain: 6 })) }],
    judge: judgeTones([[tone(shelved, 6, 0.5), tone(flat, 0, 0.5)]], REVAMP_WINDOW),
  })),
  ...PASS_FILTERS.map(filter => row({
    id: `revamp-${filter.id}-cutoff`, device: "revamp", label: `${filter.title} at its cutoff`,
    claim: `Revamp §2.3 Q: "Q = 0.707: Butterworth response" (${filter.section}) — the ${filter.title.toLowerCase()} at`
      + ` ${filter.cutoff} Hz, Q 0.707, order index 0 (12 dB/oct): −3.01 dB at the cutoff (0.2 dB)`,
    signal: tonesSignal([{ hz: filter.cutoff, dbfs: -20 }], REVAMP_SECONDS), reference: null,
    renders: [{
      label: "order 0", build: revamp(band(filter.name, { frequency: filter.cutoff, q: BUTTERWORTH_Q, order: 0 })),
    }],
    judge: judgeTones([[tone(filter.cutoff, -10 * Math.log10(2), 0.2)]], REVAMP_WINDOW),
  })),
  ...PASS_FILTERS.flatMap(filter => [12, 24, 36, 48].map((slope, order) => {
    const biquads = order + 1;
    return row({
      id: `revamp-${filter.id}-slope-${slope}`, device: "revamp", label: `${filter.title} ${slope} dB/oct slope`,
      claim: `Revamp §2.4 Order: "${slope} dB/oct" = ${biquads} ${biquads === 1 ? "biquad" : "cascaded biquads"}, §2.3`
        + ` "Q = 0.707: Butterworth" — the ${filter.title.toLowerCase()} at ${filter.cutoff} Hz, order index ${order}:`
        + ` at ${filter.probes.join(" and ")} Hz (one and two octaves in) ${biquads} × 10·log10(1 + x⁴) dB down`
        + ` (${filter.probes.map(hz => fmt(butterworthStopDb(biquads, filter.into(hz)))).join(" / ")} dB,`
        + ` ${0.5 * biquads} dB)`,
      signal: tonesSignal([...filter.probes.map(hz => ({ hz, dbfs: -12 })), { hz: filter.pass, dbfs: -20 }], REVAMP_SECONDS),
      reference: null,
      renders: [{
        label: `order ${order}`, build: revamp(band(filter.name, { frequency: filter.cutoff, q: BUTTERWORTH_Q, order })),
      }],
      judge: judgeTones([filter.probes.map(hz => tone(hz, butterworthStopDb(biquads, filter.into(hz)), 0.5 * biquads))],
        REVAMP_WINDOW),
    });
  })),
  row({
    id: "revamp-matched-channels", device: "revamp", label: "Matched left and right",
    claim: "Revamp §5 Technical Notes: \"Stereo processing with matched left/right channels\" — high-pass 100 Hz"
      + " (24 dB/oct), mid bell +6 dB at 1 kHz Q 2, low-pass 8 kHz on the same input both sides: L and R bit-identical",
    signal: tonesSignal([{ hz: 100, dbfs: -20 }, { hz: 1000, dbfs: -20 }, { hz: 5000, dbfs: -20 }], REVAMP_SECONDS),
    reference: null,
    renders: [{
      label: "three bands", build: revamp({
        ...band("highPass", { frequency: 100, q: BUTTERWORTH_Q, order: 1 }),
        ...band("midBell", { frequency: HZ, gain: 6, q: 2 }),
        ...band("lowPass", { frequency: 8000, q: BUTTERWORTH_Q, order: 0 }),
      }),
    }],
    judge: judgeChannelsIdentical,
  }),
];

// ---------------------------------------------------------------------------------------------------------------
// Delay rows

const IMPULSE_AT = 1;
const IMPULSE_DBFS = -20;
const MS_100 = 0.1;
/** Delay §3 / §9: the repeat ratio at 50 % feedback with the loop's 0.96 */
const FEEDBACK_RATIO = 0.5 * 0.96;
/** Long enough for an echo 1 s after the impulse, plus a margin */
const impulse = (echoSeconds: number, side: "both" | "left" = "both") =>
  impulseSignal(IMPULSE_AT, IMPULSE_DBFS, IMPULSE_AT + echoSeconds + 0.25, side);
const FRACTION_SIGNAL = impulse(1);
export const MS_SIGNAL = impulse(1);
const BPM = 120;
const TEMPO_ROW_BPM = 90;
const TEMPO_ROW_FRACTION = "1/8";

/** A musical fraction as an id part: "3/64" → "3-64" */
export const fractionSlug = (label: string): string => label.replace("/", "-");
const fractionId = (label: string): string => `delay-fraction-${fractionSlug(label)}`;
const sync = (label: string, extra: DeviceSettings = {}): AesBuild => delay({ delayMusical: fractionIndex(label), ...extra });
export const ms = (millis: number, extra: DeviceSettings = {}): AesBuild => delay({ delayMillis: millis, ...extra });

const shortFractions = DELAY_FRACTIONS.filter(label => delayFractionSeconds(label, BPM) <= 1);
const longFractions = DELAY_FRACTIONS.filter(label => delayFractionSeconds(label, BPM) > 1);

const DELAY_ROWS: readonly AesRenderRow[] = [
  ...shortFractions.map(label => row({
    id: fractionId(label), device: "delay", label: `Sync ${label} at ${BPM} bpm`,
    claim: `Delay §2 Delay Time: the musical fraction ${label} (index ${fractionIndex(label)} in the manual's ascending`
      + ` table) — the echo lands ${label} × 4 × 60/bpm = ${(delayFractionSeconds(label, BPM) * 1000).toFixed(3)} ms after`
      + ` the input at ${BPM} bpm (one frame; a non-integer frame delay at its rounded frame)`,
    signal: FRACTION_SIGNAL, reference: null, renders: [{ label: `sync ${label}`, build: sync(label) }],
    judge: judgeFractionEcho(label, BPM),
  })),
  ...longFractions.map(label => row({
    id: `${fractionId(label)}-reported`, device: "delay", label: `Sync ${label} at ${BPM} bpm`,
    claim: `Delay §2 / §9 (design call): ${label} is ${delayFractionSeconds(label, BPM)} s at ${BPM} bpm, over §9's`
      + ` "Maximum delay time is 1 second (1000 ms) or 1/1 note at current tempo" — where the echo lands is reported`,
    expected: "reported", signal: impulse(delayFractionSeconds(label, BPM)), reference: null,
    renders: [{ label: `sync ${label}`, build: sync(label) }],
    judge: reported((reference, renders, ctx) => {
      const at = argMax(reference[0]);
      const [first] = echoClusters(renders[0][0], at + 1, FLOOR_GAIN);
      const echoSeconds = first === undefined ? null : (first.frame - at) / ctx.rate;
      return {
        figure: echoSeconds === null ? `no echo over ${LEVEL_FLOOR_DB} dBFS`
          : `echo ${(echoSeconds * 1000).toFixed(3)} ms after the input (${label}: ${delayFractionSeconds(label, BPM) * 1000} ms)`,
        values: { echoSeconds, predictedSeconds: delayFractionSeconds(label, BPM) },
      };
    }),
  })),
  row({
    id: `${fractionId(TEMPO_ROW_FRACTION)}-${TEMPO_ROW_BPM}bpm`, device: "delay",
    label: `Sync ${TEMPO_ROW_FRACTION} at ${TEMPO_ROW_BPM} bpm`, bpm: TEMPO_ROW_BPM,
    claim: `Delay §9 Technical Notes: "Delay time is recalculated when tempo changes (sync mode)" — ${TEMPO_ROW_FRACTION}`
      + ` at ${TEMPO_ROW_BPM} bpm: the echo ${(delayFractionSeconds(TEMPO_ROW_FRACTION, TEMPO_ROW_BPM) * 1000).toFixed(3)} ms`
      + ` after the input, not the ${delayFractionSeconds(TEMPO_ROW_FRACTION, BPM) * 1000} ms of ${BPM} bpm`,
    signal: FRACTION_SIGNAL, reference: null,
    renders: [{ label: `sync ${TEMPO_ROW_FRACTION}`, build: sync(TEMPO_ROW_FRACTION) }],
    judge: judgeFractionEcho(TEMPO_ROW_FRACTION, TEMPO_ROW_BPM),
  }),
  row({
    id: "delay-ms-100", device: "delay", label: "Sync Off, 100 ms",
    claim: "Delay §2 Delay Time: \"Milliseconds (ms): Free-running delay time ... Only active when sync is set to Off\""
      + " — 100 ms: the echo 100 ms after the input (one frame)",
    signal: MS_SIGNAL, reference: null, renders: [{ label: "100 ms", build: ms(100) }],
    judge: judgeEchoAt(MS_100),
  }),
  row({
    id: "delay-pre-delay-left-50", device: "delay", label: "Pre-delay L 50 ms",
    claim: "Delay §1 Pre-Delay Left / Right: \"creating offset between left and right delay taps\" — pre ms L 50, R 0"
      + " (both sync Off), delay 100 ms: the left echo 50 ms after the right (one frame)",
    signal: MS_SIGNAL, reference: null,
    renders: [{ label: "pre L 50 ms, 100 ms", build: ms(100, { preMillisTimeLeft: 50 }) }],
    judge: judgeEchoOffset(0.05),
  }),
  row({
    id: "delay-feedback-0-single", device: "delay", label: "Feedback 0 %: one echo",
    claim: "Delay §3 Feedback: \"0%: Single echo, no repeats\" — at 100 ms, nothing after the first echo over 60 dB"
      + " under it",
    signal: MS_SIGNAL, reference: null, renders: [{ label: "feedback 0, 100 ms", build: ms(100) }],
    judge: judgeSingleEcho,
  }),
  row({
    id: "delay-feedback-50-ratio", device: "delay", label: "Feedback 50 %: repeats × 0.48",
    claim: "Delay §3 Feedback with §9 \"A small gain reduction (0.96x) is applied in the feedback loop\" — 50 % at"
      + " 100 ms, sync Off: each of the first five repeats is 0.5 × 0.96 of the one before (−6.38 dB, 0.1 dB)",
    signal: MS_SIGNAL, reference: null, renders: [{ label: "feedback 0.5, 100 ms", build: ms(100, { feedback: 0.5 }) }],
    judge: judgeEchoRatio(MS_100, FEEDBACK_RATIO, 4, LEVEL_TOLERANCE_DB),
  }),
  row({
    id: "delay-wet-minus-6", device: "delay", label: "Wet −6 dB",
    claim: "Delay §8 Wet: \"Level of the delayed signal\" — wet −6 dB at 100 ms, sync Off: the first echo 6 dB under the"
      + " input (0.1 dB)",
    signal: MS_SIGNAL, reference: null, renders: [{ label: "wet −6, 100 ms", build: ms(100, { wet: -6 }) }],
    judge: judgeFirstEchoLevel(MS_100, -6, LEVEL_TOLERANCE_DB),
  }),
  row({
    id: "delay-cross-0", device: "delay", label: "Cross 0 %: left stays left",
    claim: "Delay §4 Cross: \"0%: No crossfeed. Left input echoes on left, right on right\" — a left-only impulse,"
      + " 100 ms, feedback 50 % (repeats where a crossfeed could act): the right channel silent (under −100 dBFS)",
    signal: impulse(1, "left"), reference: null,
    renders: [{ label: "cross 0, feedback 0.5", build: ms(100, { feedback: 0.5 }) }],
    judge: judgeOneSided(0),
  }),
  row({
    id: "delay-cross-100-ping-pong", device: "delay", label: "Cross 100 %: ping-pong",
    claim: "Delay §4 Cross: \"100%: Full crossfeed. Classic ping-pong effect where echoes alternate between left and"
      + " right\" — a left-only impulse, 100 ms, feedback 50 %: the first four echoes alternate sides, the other side 20"
      + " dB down at least (which side comes first is reported in the figure)",
    signal: impulse(1, "left"), reference: null,
    renders: [{ label: "cross 1, feedback 0.5", build: ms(100, { feedback: 0.5, cross: 1 }) }],
    judge: judgePingPong(MS_100, 4, 20),
  }),
  row({
    id: "delay-lfo-depth-0", device: "delay", label: "LFO depth 0: no modulation",
    claim: "Delay §5 LFO: \"0 ms: No modulation, static delay time\" — depth 0, LFO speed 0.1 and 5 Hz render"
      + " bit-identical (100 ms, feedback 50 %)",
    signal: MS_SIGNAL, reference: null,
    renders: [
      { label: "speed 0.1 Hz", build: ms(100, { feedback: 0.5, lfoSpeed: 0.1 }) },
      { label: "speed 5 Hz", build: ms(100, { feedback: 0.5, lfoSpeed: 5 }) },
    ],
    judge: judgeRenderEqual([0, 1]),
  }),
  row({
    id: "delay-lfo-depth-on-control", device: "delay", label: "LFO depth 5 ms: speed acts",
    claim: "Delay §5 LFO — the control of the depth-0 row: at depth 5 ms the speeds 0.1 and 5 Hz render differently"
      + " (100 ms, feedback 50 %)",
    signal: MS_SIGNAL, reference: null,
    renders: [
      { label: "depth 5, speed 0.1 Hz", build: ms(100, { feedback: 0.5, lfoDepth: 5, lfoSpeed: 0.1 }) },
      { label: "depth 5, speed 5 Hz", build: ms(100, { feedback: 0.5, lfoDepth: 5, lfoSpeed: 5 }) },
    ],
    judge: judgeRendersDiffer([0, 1]),
  }),
  row({
    id: "delay-dry-minimum-reported", device: "delay", label: "Dry at its minimum",
    claim: "Delay §7 Dry: \"Set to -72 dB for a 100% wet signal\" (design call) — the dry level at the input's frame"
      + " with dry −72 dB and with the knob at its bottom (−∞), 100 ms delay, is reported",
    expected: "reported", signal: MS_SIGNAL, reference: null,
    renders: [
      { label: "dry −72", build: ms(100, { dry: -72 }) },
      { label: "dry at the bottom (−∞)", build: ms(100) },
    ],
    judge: reported((reference, renders) => {
      const at = argMax(reference[0]);
      const input = toDb(Math.abs(reference[0][at]));
      const [minus72, bottom] = renders.map(render =>
        Math.max(...render.map(channel => toDb(Math.abs(channel[at])))) - input);
      return {
        figure: `dry at the input's frame: −72 setting ${fmt(minus72)} dB, the bottom ${fmt(bottom)} dB against the input`,
        values: { dryAtMinus72Db: num(minus72), dryAtBottomDb: num(bottom) },
      };
    }),
  }),
];

export const FILTERS_DELAY_ROWS: readonly AesRenderRow[] = [...REVAMP_ROWS, ...DELAY_ROWS];
