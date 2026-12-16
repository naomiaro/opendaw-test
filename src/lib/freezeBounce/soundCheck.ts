import { bestLag } from "@/lib/audit/lagEstimate";
import type { LaidOutRecording } from "@/lib/audit/nodeTap";

export type PassComparison =
  | { kind: "measured"; offsetFrames: number; residualDb: number; firstDifferenceMs: number | null }
  | { kind: "not-measured"; reason: string };

const MAX_LAG_FRAMES = 256;
const MIN_SCORE = 0.9;
const MIN_FRAMES = 2048;
const WINDOW_MS = 10;
/** A window differs when its residual, against the whole reference's RMS, is above this. */
const WINDOW_DIFFERENCE_DB = -60;
const RESIDUAL_FLOOR_DB = -200;

const toDb = (ratio: number): number => (ratio <= 0 ? RESIDUAL_FLOOR_DB : Math.max(RESIDUAL_FLOOR_DB, 20 * Math.log10(ratio)));

/** A reference pass whose peak is under this is too quiet for a residual to mean anything (dBFS). */
export const QUIET_REFERENCE_DB = -30;
export const TOO_QUIET = "too quiet to judge";

/** The peak of a recorded pass over all its channels, in dBFS (undelivered NaN samples skipped; silence reads -200). */
export function passPeakDb(channels: readonly LaidOutRecording[]): number {
  let peak = 0;
  for (const channel of channels) {
    for (let i = 0; i < channel.samples.length; i++) {
      const value = Math.abs(channel.samples[i]);
      if (value > peak) peak = value;
    }
  }
  return toDb(peak);
}

/**
 * A reading stands only when the reference pass it was judged against is loud enough: under `QUIET_REFERENCE_DB` it
 * reads "too quiet to judge", since two quiet passes agree to within any margin whatever either one contains.
 */
export function guardLevel<R extends string>(reading: R, referencePeakDb: number): R | typeof TOO_QUIET {
  return referencePeakDb < QUIET_REFERENCE_DB ? TOO_QUIET : reading;
}

export function anchorFrame(samples: Float32Array, floorDb = -60): number | null {
  const floor = Math.pow(10, floorDb / 20);
  for (let i = 0; i < samples.length; i++) if (Math.abs(samples[i]) > floor) return i;
  return null;
}

const notMeasured = (reason: string): PassComparison => ({ kind: "not-measured", reason });

const hasNaN = (samples: Float32Array): boolean => {
  for (let i = 0; i < samples.length; i++) if (Number.isNaN(samples[i])) return true;
  return false;
};

/**
 * Compares two recorded passes of the same material. Each pass is anchored on its first sample above -60 dB and both
 * are cut to the shorter remaining length, so a pass that starts at a different frame is not read as a difference:
 * each recording starts at an arbitrary frame after Play, so the gap between the anchors is start jitter, not
 * placement. `offsetFrames` is only the `bestLag` lag (+-256 frames) found after anchoring. A pass with lost quanta
 * or undelivered samples, a silent pass, a pass under 2048 frames after anchoring, or a correlation score under 0.9
 * reads `not-measured`. `firstDifferenceMs` is the start of the first 10 ms window whose RMS difference is above
 * -60 dB of the whole reference RMS (a fixed rule: this function has no control to take a floor from), else null.
 */
export function comparePasses(reference: LaidOutRecording, candidate: LaidOutRecording, sampleRate: number): PassComparison {
  for (const [name, pass] of [["reference", reference], ["candidate", candidate]] as const) {
    if (pass.missingQuanta > 0) return notMeasured(`${name} pass lost ${pass.missingQuanta} quanta`);
    if (hasNaN(pass.samples)) return notMeasured(`${name} pass has undelivered samples`);
  }
  const refAnchor = anchorFrame(reference.samples);
  if (refAnchor === null) return notMeasured("reference pass is silent");
  const candAnchor = anchorFrame(candidate.samples);
  if (candAnchor === null) return notMeasured("candidate pass is silent");
  const length = Math.min(reference.samples.length - refAnchor, candidate.samples.length - candAnchor);
  if (length < MIN_FRAMES) return notMeasured(`passes are too short after anchoring (${length} frames)`);
  const ref = reference.samples.subarray(refAnchor, refAnchor + length);
  const cand = candidate.samples.subarray(candAnchor, candAnchor + length);
  const { lag, score } = bestLag(ref, cand, MAX_LAG_FRAMES);
  if (score < MIN_SCORE) return notMeasured(`passes do not correlate (score ${score.toFixed(3)})`);

  const from = Math.max(0, -lag);
  const to = Math.min(length, length - lag);
  let refEnergy = 0;
  let diffEnergy = 0;
  for (let i = from; i < to; i++) {
    const r = ref[i];
    const d = cand[i + lag] - r;
    refEnergy += r * r;
    diffEnergy += d * d;
  }
  const count = to - from;
  const refRms = Math.sqrt(refEnergy / count);
  const residualDb = toDb(Math.sqrt(diffEnergy / count) / refRms);

  const windowFrames = Math.max(1, Math.round((sampleRate * WINDOW_MS) / 1000));
  const threshold = refRms * Math.pow(10, WINDOW_DIFFERENCE_DB / 20);
  let firstDifferenceMs: number | null = null;
  for (let start = from; start < to; start += windowFrames) {
    const end = Math.min(to, start + windowFrames);
    let energy = 0;
    for (let i = start; i < end; i++) {
      const d = cand[i + lag] - ref[i];
      energy += d * d;
    }
    if (Math.sqrt(energy / (end - start)) > threshold) {
      firstDifferenceMs = ((start - from) / sampleRate) * 1000;
      break;
    }
  }
  return { kind: "measured", offsetFrames: lag, residualDb, firstDifferenceMs };
}

export function readComparison(
  c: PassComparison,
  control: PassComparison,
  marginDb = 6
): "same as live" | "differs" | "not measured" {
  if (c.kind !== "measured" || control.kind !== "measured") return "not measured";
  return c.residualDb <= control.residualDb + marginDb ? "same as live" : "differs";
}

export type Reading = ReturnType<typeof readComparison>;

/**
 * The reading of a comparison made on each channel, each against the control of the same channel: "not measured" if
 * any channel is, else "differs" if any channel does, else "same as live". Throws on a channel count mismatch.
 */
export function readChannels(
  comparisons: readonly PassComparison[],
  controls: readonly PassComparison[],
  marginDb = 6
): Reading {
  if (comparisons.length === 0 || comparisons.length !== controls.length) {
    throw new Error(`readChannels: ${comparisons.length} comparison(s) against ${controls.length} control(s)`);
  }
  const readings = comparisons.map((c, channel) => readComparison(c, controls[channel], marginDb));
  if (readings.includes("not measured")) return "not measured";
  return readings.includes("differs") ? "differs" : "same as live";
}

/**
 * Cuts a pass to `frames` after its first sound, so two passes compare over the same stretch of music: each recording
 * is stopped a fixed time after Play, and the Play lands on a different frame each time, so without the cut the stop's
 * fade falls at a different place in each pass and reads as a difference at the end. A pass with no sound, or one
 * shorter than that, is returned as it is (comparePasses reads it).
 */
export function trimAfterAnchor(pass: LaidOutRecording, frames: number): LaidOutRecording {
  const anchor = anchorFrame(pass.samples);
  if (anchor === null || anchor + frames >= pass.samples.length) return pass;
  return { ...pass, samples: pass.samples.subarray(0, anchor + frames) };
}

/**
 * The peak, in dBFS, of the difference between two passes from `fromMs` after the first sound to the end of the
 * shorter one, both anchored as `comparePasses` anchors them and the candidate read `lag` frames on: how loud what
 * differs is, where a comparison first differs. Null when either pass is silent or the start is past the end.
 */
export function differencePeakDbAfter(
  reference: LaidOutRecording, candidate: LaidOutRecording, lag: number, fromMs: number, sampleRate: number
): number | null {
  const refAnchor = anchorFrame(reference.samples);
  const candAnchor = anchorFrame(candidate.samples);
  if (refAnchor === null || candAnchor === null) return null;
  const from = Math.max(0, Math.round((fromMs * sampleRate) / 1000), -lag);
  const to = Math.min(reference.samples.length - refAnchor, candidate.samples.length - candAnchor - lag);
  if (from >= to) return null;
  let peak = 0;
  for (let i = from; i < to; i++) {
    const d = Math.abs(candidate.samples[candAnchor + i + lag] - reference.samples[refAnchor + i]);
    if (d > peak) peak = d;
  }
  return toDb(peak);
}

/**
 * One line for a before/after comparison of the whole mix, per channel L / R: "bit-identical" only when every
 * channel's residual is the floor, else the residuals and where the first difference falls. "not measured" with the
 * reason when a channel could not be compared.
 */
export function soundChangeLine(channels: readonly PassComparison[]): string {
  const missing = channels.find((c) => c.kind === "not-measured");
  if (missing !== undefined && missing.kind === "not-measured") return `not measured: ${missing.reason}`;
  const measured = channels.flatMap((c) => (c.kind === "measured" ? [c] : []));
  if (measured.length === 0) return "not measured: no channel";
  if (measured.every((c) => c.residualDb <= RESIDUAL_FLOOR_DB)) return "bit-identical";
  const residuals = measured.map((c) => c.residualDb.toFixed(1)).join(" / ");
  const firsts = measured.flatMap((c) => (c.firstDifferenceMs === null ? [] : [c.firstDifferenceMs]));
  const from = firsts.length === 0 ? "" : `, first differs ${(Math.min(...firsts) / 1000).toFixed(2)} s after the first sound`;
  return `differs: residual ${residuals} dB${from}`;
}
