// Readers for `nam-offline-export-debug-demo.html` (debug/2026-12-10-nam-offline-export-dry-start/note.md).
//
// A render through a NeuralAmp device is compared with a render of the same project with the device bypassed,
// window by window. A window where the two are the same is one the device passed through; a window far from the
// bypassed render is one the model processed.

export const WINDOW_SECONDS = 0.1;
/** A window quieter than this in the bypassed render is not read: silence in and out says nothing. */
export const MIN_SOURCE_DBFS = -50;
/** Difference from the bypassed render, relative to it, at or below which a window counts as passed through. */
export const DRY_AT_OR_BELOW_DB = -80;
/** Difference at or above which a window counts as processed. Between the two a window is "unclear". */
export const WET_AT_OR_ABOVE_DB = -20;

export type WindowClass = "dry" | "wet" | "unclear" | "quiet";

export interface WindowReading {
  startSec: number;
  sourceDbfs: number;
  diffDb: number;
  kind: WindowClass;
}

const rms = (values: Float32Array, from: number, to: number): number => {
  let sum = 0;
  for (let index = from; index < to; index++) sum += values[index] * values[index];
  return Math.sqrt(sum / Math.max(1, to - from));
};

const db = (gain: number): number => (gain > 0 ? 20 * Math.log10(gain) : -Infinity);

/** Reads `rendered` against `bypassed` (both one channel at `sampleRate`) over their common length. */
export function readWindows(rendered: Float32Array, bypassed: Float32Array, sampleRate: number): WindowReading[] {
  const size = Math.round(WINDOW_SECONDS * sampleRate);
  const length = Math.min(rendered.length, bypassed.length);
  const difference = new Float32Array(length);
  for (let index = 0; index < length; index++) difference[index] = rendered[index] - bypassed[index];
  const readings: WindowReading[] = [];
  for (let from = 0; from + size <= length; from += size) {
    const source = rms(bypassed, from, from + size);
    const sourceDbfs = db(source);
    const diffDb = db(rms(difference, from, from + size)) - sourceDbfs;
    const kind: WindowClass =
      sourceDbfs < MIN_SOURCE_DBFS ? "quiet"
        : diffDb <= DRY_AT_OR_BELOW_DB ? "dry"
          : diffDb >= WET_AT_OR_ABOVE_DB ? "wet"
            : "unclear";
    readings.push({ startSec: from / sampleRate, sourceDbfs, diffDb, kind });
  }
  return readings;
}

export type RenderShape = "starts-dry" | "all-dry" | "wet-throughout" | "mixed" | "no-signal";

export interface RenderSummary {
  shape: RenderShape;
  /** Seconds of read windows before the first processed one (the whole read span when none is processed). */
  drySeconds: number;
  /** Start of the first processed window, null when none. */
  firstWetSec: number | null;
  dryWindows: number;
  wetWindows: number;
  unclearWindows: number;
  readWindows: number;
}

/**
 * The shapes: "starts-dry" = one or more passed-through windows, then processed ones only; "all-dry" = every read
 * window passed through; "wet-throughout" = every read window processed; "mixed" = anything else (a passed-through
 * window after a processed one, or an unclear window), which no verdict is drawn from.
 */
export function summarize(readings: WindowReading[]): RenderSummary {
  const read = readings.filter((reading) => reading.kind !== "quiet");
  const dryWindows = read.filter((reading) => reading.kind === "dry").length;
  const wetWindows = read.filter((reading) => reading.kind === "wet").length;
  const unclearWindows = read.filter((reading) => reading.kind === "unclear").length;
  const firstWet = read.findIndex((reading) => reading.kind === "wet");
  const firstWetSec = firstWet < 0 ? null : read[firstWet].startSec;
  const lastDry = read.map((reading) => reading.kind).lastIndexOf("dry");
  const drySeconds = firstWetSec ?? (read.length === 0 ? 0 : read[read.length - 1].startSec + WINDOW_SECONDS);
  const shape: RenderShape =
    read.length === 0 ? "no-signal"
      : unclearWindows > 0 ? "mixed"
        : wetWindows === 0 ? "all-dry"
          : dryWindows === 0 ? "wet-throughout"
            : lastDry < firstWet ? "starts-dry"
              : "mixed";
  return { shape, drySeconds, firstWetSec, dryWindows, wetWindows, unclearWindows, readWindows: read.length };
}

export type Verdict = "BUG PRESENT" | "FIXED" | "INCONCLUSIVE";

/**
 * BUG PRESENT needs the whole signature: some render passed through at its start or throughout, AND some render
 * on the page processed windows (the model does run offline, so a passed-through window is not a dead device).
 * FIXED: every render processed from its first read window on. Anything else is INCONCLUSIVE.
 */
export function verdictOf(summaries: RenderSummary[]): Verdict {
  if (summaries.length === 0) return "INCONCLUSIVE";
  const anyProcessed = summaries.some((summary) => summary.wetWindows > 0);
  if (summaries.every((summary) => summary.shape === "wet-throughout")) return "FIXED";
  const anyDryStart = summaries.some((summary) => summary.shape === "starts-dry" || summary.shape === "all-dry");
  const anyUnreadable = summaries.some((summary) => summary.shape === "mixed" || summary.shape === "no-signal");
  if (anyDryStart && anyProcessed && !anyUnreadable) return "BUG PRESENT";
  return "INCONCLUSIVE";
}

/** The normalized correlation of `a` with `b` shifted by up to `maxLag` frames, the strongest found, over `span` frames. */
export function strongestCorrelation(a: Float32Array, b: Float32Array, maxLag: number, span: number): { lag: number; correlation: number } {
  let best = { lag: 0, correlation: 0 };
  const end = Math.min(span, a.length - maxLag, b.length - maxLag);
  for (let lag = -maxLag; lag <= maxLag; lag++) {
    let ab = 0;
    let aa = 0;
    let bb = 0;
    for (let index = maxLag; index < end; index++) {
      const x = a[index];
      const y = b[index - lag];
      ab += x * y;
      aa += x * x;
      bb += y * y;
    }
    const correlation = aa > 0 && bb > 0 ? ab / Math.sqrt(aa * bb) : 0;
    if (Math.abs(correlation) > Math.abs(best.correlation)) best = { lag, correlation };
  }
  return best;
}
