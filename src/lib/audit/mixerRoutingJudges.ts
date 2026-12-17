// Plain Node must load this file: no SDK value imports.
import type { Stereo } from "./audioEffectSemanticsSignals";
import { peakDb, toneDb } from "./audioEffectSemanticsReaders";
import { fmt, LEVEL_FLOOR_DB, LevelFloorError, num, requireLevel } from "./audioEffectSemanticsJudges";
import { impulseOnsets } from "./mixerRoutingSignals";

export type MrStatus = "as-claimed" | "as-source" | "differs" | "reported";
export interface MrVerdict {
  status: MrStatus;
  figure: string;
  values: Record<string, number | null>;
}

export const SILENCE_DB = -120;
export const LEVEL_TOLERANCE_DB = 0.1;
export const LAG_TOLERANCE_FRAMES = 1;
export const SUM_TOLERANCE_ABS = 1e-6;
export const PEAK_AMPLITUDE_TOLERANCE_REL = 1e-3;

const pick = (holds: MrStatus, ok: boolean): MrStatus => (ok ? holds : "differs");

export function judgeGainDb(
  holds: MrStatus,
  out: Float32Array,
  input: Float32Array,
  expectedDb: number,
  window: [number, number]
): MrVerdict {
  const [from, to] = window;
  requireLevel(out, from, to, "output");
  requireLevel(input, from, to, "input");
  const gainDb = peakDb(out, from, to) - peakDb(input, from, to);
  return {
    status: pick(holds, Math.abs(gainDb - expectedDb) <= LEVEL_TOLERANCE_DB),
    figure: `${fmt(gainDb)} dB, expected ${fmt(expectedDb)} dB`,
    values: { gainDb: num(gainDb), expectedDb }
  };
}

export function judgeSilent(
  holds: MrStatus,
  out: Float32Array,
  companion: Float32Array,
  window: [number, number]
): MrVerdict {
  const [from, to] = window;
  requireLevel(companion, from, to, "companion");
  const outDb = peakDb(out, from, to);
  return {
    status: pick(holds, outDb < SILENCE_DB),
    figure: `${fmt(outDb)} dBFS against the ${fmt(SILENCE_DB)} dBFS silence line`,
    values: { outDb: num(outDb), companionDb: num(peakDb(companion, from, to)) }
  };
}

/**
 * The `hz` component of `out` against the same component of `input`, in dB, over a window holding whole cycles of
 * every tone present (the DFT bins are then orthogonal, so the other tones do not leak in). The input is floored; the
 * output is not: a tone the engine removed reads its gain as −inf, `differs`, which is the reading a solo row needs.
 */
export function judgeToneGainDb(
  holds: MrStatus,
  out: Float32Array,
  input: Float32Array,
  hz: number,
  expectedDb: number,
  window: [number, number],
  rate: number
): MrVerdict {
  const [from, to] = window;
  const inDb = toneDb(input, from, to, hz, rate);
  if (!(inDb >= LEVEL_FLOOR_DB)) {
    throw new LevelFloorError(`input ${hz} Hz reads ${fmt(inDb)} dBFS, under the ${LEVEL_FLOOR_DB} dBFS floor`);
  }
  const gainDb = toneDb(out, from, to, hz, rate) - inDb;
  return {
    status: pick(holds, Math.abs(gainDb - expectedDb) <= LEVEL_TOLERANCE_DB),
    figure: `${hz} Hz ${fmt(gainDb)} dB, expected ${fmt(expectedDb)} dB`,
    values: { gainDb: num(gainDb), expectedDb }
  };
}

/**
 * The `hz` component of `out` under the silence line, floored on the loudest of `floorHz` in `floorOut` — the same
 * channel by default, or the same channel of a companion render (a render that carried nothing throws instead of
 * reading every tone as silent).
 */
export function judgeToneSilent(
  holds: MrStatus,
  out: Float32Array,
  hz: number,
  floorHz: readonly number[],
  window: [number, number],
  rate: number,
  floorOut: Float32Array = out
): MrVerdict {
  const [from, to] = window;
  const floorDb = Math.max(-Infinity, ...floorHz.map((f) => toneDb(floorOut, from, to, f, rate)));
  if (!(floorDb >= LEVEL_FLOOR_DB)) {
    throw new LevelFloorError(`the floor tones (${floorHz.join(", ") || "none"} Hz) read ${fmt(floorDb)} dBFS, under the ${LEVEL_FLOOR_DB} dBFS floor`);
  }
  const outDb = toneDb(out, from, to, hz, rate);
  return {
    status: pick(holds, outDb < SILENCE_DB),
    figure: `${hz} Hz ${fmt(outDb)} dBFS against the ${fmt(SILENCE_DB)} dBFS silence line`,
    values: { outDb: num(outDb), floorDb: num(floorDb) }
  };
}

/**
 * The whole equals the sample-wise sum of the parts within `tolerance` (summing order follows UUID order, so never
 * bit-exact). The whole and every addend are floored: a part that rendered nothing throws, never adds zero.
 */
export function judgeSum(
  holds: MrStatus,
  whole: Stereo,
  parts: readonly Stereo[],
  window: [number, number],
  tolerance: number = SUM_TOLERANCE_ABS
): MrVerdict {
  const [from, to] = window;
  for (const [what, stereo] of [["whole", whole], ...parts.map((p, i) => [`part ${i}`, p] as const)] as const) {
    if (stereo[0].length < to || stereo[1].length < to) {
      throw new RangeError(`${what} is shorter than the window end ${to}`);
    }
  }
  whole.forEach((channel, c) => requireLevel(channel, from, to, `whole, channel ${c}`));
  parts.forEach((part, p) => part.forEach((channel, c) => requireLevel(channel, from, to, `part ${p}, channel ${c}`)));
  let worst = 0;
  for (let c = 0; c < 2; c++) {
    for (let i = from; i < to; i++) {
      let sum = 0;
      for (const part of parts) sum += part[c][i];
      worst = Math.max(worst, Math.abs(whole[c][i] - sum));
    }
  }
  return {
    status: pick(holds, worst <= tolerance),
    figure: `largest difference ${worst.toExponential(2)} against ${tolerance.toExponential(0)}`,
    values: { maxDiff: num(worst) }
  };
}

/**
 * A side with level but no sample above the onset threshold: the instrument measured nothing, so the row errors
 * rather than reading `differs` (a positive control must never pass on a reader that saw nothing).
 */
export class MissingOnsetError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MissingOnsetError";
  }
}

const firstOnset = (channel: Float32Array, threshold: number, what: string): number => {
  const onset = impulseOnsets(channel, threshold, 1)[0];
  if (onset === undefined) throw new MissingOnsetError(`no onset above ${threshold} in the ${what}`);
  return onset;
};

/**
 * The lag scaffolding both lag judges share: both sides floored, the reference's first onset, the candidate onset
 * `choose` picks from all of the candidate's onsets, a missing onset on either side thrown (no row expects one
 * absent: a lag must be measured to read `differs`), the lag judged ± one frame.
 */
function judgeLag(
  holds: MrStatus,
  reference: Float32Array,
  candidate: Float32Array,
  expectedFrames: number,
  threshold: number,
  choose: (onsets: readonly number[], ref: number) => number,
  figureOf: (lag: number, ref: number) => string
): MrVerdict {
  requireLevel(reference, 0, reference.length, "reference");
  requireLevel(candidate, 0, candidate.length, "candidate");
  const ref = firstOnset(reference, threshold, "reference");
  firstOnset(candidate, threshold, "candidate");
  const lag = choose(impulseOnsets(candidate, threshold, 1), ref) - ref;
  return {
    status: pick(holds, Math.abs(lag - expectedFrames) <= LAG_TOLERANCE_FRAMES),
    figure: `${figureOf(lag, ref)}, expected ${expectedFrames}`,
    values: { lagFrames: lag, expectedFrames, referenceFrame: ref }
  };
}

/** The candidate's first onset behind the reference's first onset, in frames, against `expectedFrames` ± one */
export function judgeLagFrames(
  holds: MrStatus,
  reference: Float32Array,
  candidate: Float32Array,
  expectedFrames: number,
  threshold: number
): MrVerdict {
  return judgeLag(holds, reference, candidate, expectedFrames, threshold, (onsets) => onsets[0], (lag) => `${lag} frames`);
}

/**
 * The candidate's onset nearest the reference's first onset, as a lag in frames against `expectedFrames`: for a
 * periodic candidate (metronome clicks on every beat) whose period is far above any lag read.
 */
export function judgeNearestLag(
  holds: MrStatus,
  reference: Float32Array,
  candidate: Float32Array,
  expectedFrames: number,
  threshold: number
): MrVerdict {
  return judgeLag(holds, reference, candidate, expectedFrames, threshold,
    (onsets, ref) => onsets.reduce((best, at) => (Math.abs(at - ref) < Math.abs(best - ref) ? at : best)),
    (lag, ref) => `${lag} frames (reference onset ${ref})`);
}

/**
 * The channel's first onset (a sample above `threshold`) at `expectedFrame` ± one frame: where on the timeline a path
 * lands. No onset at all throws (`MissingOnsetError`).
 */
export function judgeOnsetFrame(
  holds: MrStatus,
  channel: Float32Array,
  expectedFrame: number,
  threshold: number
): MrVerdict {
  requireLevel(channel, 0, channel.length, "channel");
  const onset = firstOnset(channel, threshold, "channel");
  return {
    status: pick(holds, Math.abs(onset - expectedFrame) <= LAG_TOLERANCE_FRAMES),
    figure: `onset at frame ${onset}, expected ${expectedFrame}`,
    values: { onsetFrame: onset, expectedFrame }
  };
}

/**
 * Samples above `threshold` are peaks: exactly one, of the expected amplitude, holds. The caller picks a threshold
 * below the smallest expected component (the return gain g) and judges one channel per call.
 */
export function judgeSinglePeak(
  holds: MrStatus,
  out: Float32Array,
  expectedAmplitude: number,
  threshold: number
): MrVerdict {
  requireLevel(out, 0, out.length, "output");
  let peaks = 0;
  let amplitude = 0;
  for (let i = 0; i < out.length; i++) {
    const v = Math.abs(out[i]);
    if (v > threshold) peaks++;
    amplitude = Math.max(amplitude, v);
  }
  const amplitudeOk = Math.abs(amplitude - expectedAmplitude) <= expectedAmplitude * PEAK_AMPLITUDE_TOLERANCE_REL;
  return {
    status: pick(holds, peaks === 1 && amplitudeOk),
    figure: `${peaks} peak${peaks === 1 ? "" : "s"}, amplitude ${fmt(amplitude)}, expected ${fmt(expectedAmplitude)}`,
    values: { peaks, amplitude: num(amplitude), expectedAmplitude }
  };
}

/** Every channel's peak over the whole render lies in [minDb, maxDb]: the project's own level, so no row passes on near-silence */
export function judgePeakRange(
  holds: MrStatus,
  channels: readonly Float32Array[],
  minDb: number,
  maxDb: number
): MrVerdict {
  channels.forEach((channel, c) => requireLevel(channel, 0, channel.length, `channel ${c}`));
  const peaks = channels.map((channel) => peakDb(channel, 0, channel.length));
  const ok = peaks.every((db) => db >= minDb && db <= maxDb);
  const values: Record<string, number | null> = { minDb, maxDb };
  peaks.forEach((db, c) => (values[`peakDb${c}`] = num(db)));
  return {
    status: pick(holds, ok),
    figure: `peaks ${peaks.map(fmt).join(" / ")} dBFS, expected ${fmt(minDb)} to ${fmt(maxDb)}`,
    values
  };
}

/** Every named part must hold; the figure lists each part's, the values are prefixed by the part's name */
export function judgeAll(holds: MrStatus, parts: Readonly<Record<string, MrVerdict>>): MrVerdict {
  const entries = Object.entries(parts);
  if (entries.length === 0) throw new Error("judgeAll needs at least one part: an empty conjunction would hold on nothing");
  const values: Record<string, number | null> = {};
  for (const [name, verdict] of entries) {
    for (const [key, value] of Object.entries(verdict.values)) values[`${name}.${key}`] = value;
  }
  return {
    status: pick(holds, entries.every(([, verdict]) => verdict.status === holds)),
    figure: entries.map(([name, verdict]) => `${name}: ${verdict.figure}`).join("; "),
    values
  };
}
