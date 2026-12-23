/**
 * Reads the speaker-to-microphone round trip of every click in a long capture and finds where it steps.
 * Pure: the page half is `src/demos/recording/mic-path-step-debug-demo.ts`.
 */
export interface Arrival {
  emitFrame: number;
  /** Round trip in frames, null when the click did not stand clear of the floor. */
  roundTrip: number | null;
}
export interface Step {
  /** Index of the first click after the step. */
  click: number;
  emitFrame: number;
  frames: number;
}

const MIN_RATIO = 10;
/** Clicks each side a level is read from: a step must hold, a single stray arrival is not one. */
export const HOLD = 3;

const medianOf = (values: readonly number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};

/** Quadrature matched filter at the click's frequency; the envelope's largest value marks the arrival. */
export function arrivalsOf(
  capture: Float32Array, sampleRate: number, emitFrames: readonly number[], hz: number, clickFrames: number, searchFrames: number,
): Arrival[] {
  const cos = Float64Array.from({ length: clickFrames }, (_, k) => Math.cos((2 * Math.PI * hz * k) / sampleRate));
  const sin = Float64Array.from({ length: clickFrames }, (_, k) => Math.sin((2 * Math.PI * hz * k) / sampleRate));
  return emitFrames.map((emitFrame) => {
    const count = Math.min(searchFrames, capture.length - clickFrames - emitFrame);
    if (count <= 0) return { emitFrame, roundTrip: null };
    const envelope = new Float64Array(count);
    let best = 0;
    for (let lag = 0; lag < count; lag++) {
      let re = 0;
      let im = 0;
      for (let k = 0; k < clickFrames; k++) {
        const x = capture[emitFrame + lag + k];
        re += x * cos[k];
        im += x * sin[k];
      }
      envelope[lag] = Math.hypot(re, im);
      if (envelope[lag] > envelope[best]) best = lag;
    }
    const floor = medianOf(Array.from(envelope));
    return { emitFrame, roundTrip: envelope[best] > MIN_RATIO * Math.max(floor, 1e-9) ? best : null };
  });
}

/** Level changes of at least `minFrames` between the medians of the HOLD clicks before and after a boundary. */
export function stepsOf(arrivals: readonly Arrival[], minFrames: number): Step[] {
  const found = arrivals.flatMap((a, click) => (a.roundTrip === null ? [] : [{ click, emitFrame: a.emitFrame, value: a.roundTrip }]));
  const steps: Step[] = [];
  for (let i = HOLD; i + HOLD <= found.length; i++) {
    const before = medianOf(found.slice(i - HOLD, i).map((f) => f.value));
    const after = medianOf(found.slice(i, i + HOLD).map((f) => f.value));
    // The boundary is the first click that has itself moved.
    const moved = Math.abs(found[i].value - before) >= minFrames && Math.abs(found[i - 1].value - before) < minFrames;
    if (moved && Math.abs(after - before) >= minFrames) {
      steps.push({ click: found[i].click, emitFrame: found[i].emitFrame, frames: after - before });
    }
  }
  return steps;
}

/** The positive control: the same capture with `frames` removed at `at`, as a shortened path would leave it. */
export function shortened(capture: Float32Array, at: number, frames: number): Float32Array {
  const out = new Float32Array(capture.length);
  out.set(capture.subarray(0, at));
  out.set(capture.subarray(at + frames), at);
  return out;
}

/** Runs of exact zeros of at least `minRun` frames, after the first non-zero sample. */
export function zeroRunsOf(capture: Float32Array, minRun: number): { at: number; frames: number }[] {
  const runs: { at: number; frames: number }[] = [];
  let i = capture.findIndex((x) => x !== 0);
  if (i < 0) return runs;
  while (i < capture.length) {
    if (capture[i] !== 0) { i++; continue; }
    const at = i;
    while (i < capture.length && capture[i] === 0) i++;
    if (i - at >= minRun) runs.push({ at, frames: i - at });
  }
  return runs;
}
