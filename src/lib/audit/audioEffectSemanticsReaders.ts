/**
 * Pure readers for the audio effect semantics audit: Float32Array windows in, figures out. Windows are frames
 * `[from, to)`; an empty or outside window throws. No SDK imports, so plain Node loads this file.
 */
import { bestLag } from "./lagEstimate";

export { rmsDb, sampleExact, maxAbsDiff, type SampleExactRead } from "./signalCompare";

export interface CrestGain {
  frame: number;
  gain: number;
}

const assertWindow = (name: string, channel: Float32Array, from: number, to: number): void => {
  if (!(from >= 0 && to <= channel.length && from < to)) {
    throw new Error(`${name}: window [${from}, ${to}) is empty or outside 0..${channel.length}`);
  }
};

export const toDb = (amplitude: number): number => 20 * Math.log10(amplitude);

/** Largest absolute sample in dBFS; silence reads -Infinity. */
export function peakDb(channel: Float32Array, from: number, to: number): number {
  assertWindow("peakDb", channel, from, to);
  let peak = 0;
  for (let i = from; i < to; i++) peak = Math.max(peak, Math.abs(channel[i]));
  return toDb(peak);
}

/**
 * Amplitude of the `hz` component in dBFS peak-equivalent (a full-scale sine reads 0 dB), one DFT bin. Exact only
 * over whole cycles: the caller picks a window that holds them.
 */
export function toneDb(channel: Float32Array, from: number, to: number, hz: number, rate: number): number {
  assertWindow("toneDb", channel, from, to);
  const step = (2 * Math.PI * hz) / rate;
  let re = 0;
  let im = 0;
  for (let i = from; i < to; i++) {
    re += channel[i] * Math.cos(step * i);
    im -= channel[i] * Math.sin(step * i);
  }
  return toDb((2 * Math.hypot(re, im)) / (to - from));
}

/** Level of the `harmonic`-th multiple of `hz` relative to the fundamental, in dB. */
export function harmonicDb(
  channel: Float32Array,
  from: number,
  to: number,
  hz: number,
  harmonic: number,
  rate: number
): number {
  return toneDb(channel, from, to, hz * harmonic, rate) - toneDb(channel, from, to, hz, rate);
}

/**
 * Output over input at the input's largest |sample| of each cycle (cycles run between rising zero crossings of the
 * input; a trailing partial cycle is left out). Gains are absolute values; silent input frames are skipped.
 */
export function crestGains(output: Float32Array, input: Float32Array, from: number, to: number): CrestGain[] {
  assertWindow("crestGains", input, from, to);
  assertWindow("crestGains", output, from, to);
  const crossings: number[] = [];
  for (let i = Math.max(from, 1); i < to; i++) if (input[i - 1] < 0 && input[i] >= 0) crossings.push(i);
  const gains: CrestGain[] = [];
  for (let c = 0; c + 1 < crossings.length; c++) {
    let at = crossings[c];
    for (let i = crossings[c]; i < crossings[c + 1]; i++) if (Math.abs(input[i]) > Math.abs(input[at])) at = i;
    if (input[at] === 0) continue;
    gains.push({ frame: at, gain: Math.abs(output[at]) / Math.abs(input[at]) });
  }
  return gains;
}

/**
 * Isolated peaks at or above `threshold` (absolute) from `from` to the end: each run of samples whose magnitude
 * stays at or above it yields its largest frame and that magnitude.
 */
export function impulsePeaks(
  channel: Float32Array,
  from: number,
  threshold: number
): { frame: number; value: number }[] {
  assertWindow("impulsePeaks", channel, from, channel.length);
  const peaks: { frame: number; value: number }[] = [];
  let open: { frame: number; value: number } | null = null;
  for (let i = from; i < channel.length; i++) {
    const magnitude = Math.abs(channel[i]);
    if (magnitude >= threshold) {
      if (open === null || magnitude > open.value) open = { frame: i, value: magnitude };
    } else if (open !== null) {
      peaks.push(open);
      open = null;
    }
  }
  if (open !== null) peaks.push(open);
  return peaks;
}

/**
 * Whether every sample sits within `tolerance` of a multiple of `1 / steps` (a bit-crusher's grid); `worst` is the
 * largest distance, `distinct` how many grid levels occur.
 */
export function onGrid(
  channel: Float32Array,
  from: number,
  to: number,
  steps: number,
  tolerance: number
): { onGrid: boolean; worst: number; distinct: number } {
  assertWindow("onGrid", channel, from, to);
  let worst = 0;
  const levels = new Set<number>();
  for (let i = from; i < to; i++) {
    const level = Math.round(channel[i] * steps);
    levels.add(level);
    worst = Math.max(worst, Math.abs(channel[i] - level / steps));
  }
  return { onGrid: worst <= tolerance, worst, distinct: levels.size };
}

/**
 * Mean length in frames of the runs of equal consecutive samples (a sample-and-hold's hold). The first and last
 * runs are cut by the window, so they are left out when three or more runs exist.
 */
export function meanHoldRun(channel: Float32Array, from: number, to: number): number {
  assertWindow("meanHoldRun", channel, from, to);
  const runs: number[] = [];
  let length = 1;
  for (let i = from + 1; i < to; i++) {
    if (channel[i] === channel[i - 1]) length++;
    else {
      runs.push(length);
      length = 1;
    }
  }
  runs.push(length);
  const used = runs.length >= 3 ? runs.slice(1, -1) : runs;
  return used.reduce((sum, run) => sum + run, 0) / used.length;
}

/**
 * One minimum per low region: a region opens when the gain enters the lower quarter of the swing and closes only
 * when it climbs past the middle (so ripple at the edge cannot split it); it yields its lowest index, so ripple on the
 * way up or down is not a minimum. A region touching either end of the sequence is cut off and left out.
 */
const localMinima = (gains: readonly CrestGain[]): number[] => {
  if (gains.length === 0) return [];
  const values = gains.map(g => g.gain);
  const low = Math.min(...values);
  const swing = Math.max(...values) - low;
  const limit = low + 0.25 * swing;
  const release = low + 0.5 * swing;
  const minima: number[] = [];
  let i = 0;
  while (i < gains.length) {
    if (gains[i].gain > limit) {
      i++;
      continue;
    }
    const start = i;
    let lowest = i;
    while (i < gains.length && gains[i].gain <= release) {
      if (gains[i].gain < gains[lowest].gain) lowest = i;
      i++;
    }
    if (start > 0 && i < gains.length) minima.push(lowest);
  }
  return minima;
};

/** The frames of the gain sequence's local minima (one per low region, as `envelopePeriod` finds them) */
export function envelopeMinima(gains: readonly CrestGain[]): number[] {
  return localMinima(gains).map(index => gains[index].frame);
}

/** Mean distance in frames between successive local minima of the gain sequence. Fewer than two minima throw. */
export function envelopePeriod(gains: readonly CrestGain[]): number {
  const minima = localMinima(gains);
  if (minima.length < 2) throw new Error(`envelopePeriod: ${minima.length} minima in ${gains.length} gains`);
  return (gains[minima[minima.length - 1]].frame - gains[minima[0]].frame) / (minima.length - 1);
}

/** A reader's refusal to fit: the gains hold too few minima for the shape (a figure that cannot be read, not a fault) */
export class NoFitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NoFitError";
  }
}

/**
 * Fit a triangle to the gain sequence: from each minimum the line rises to the largest gain before the next minimum
 * and falls to that minimum. `riseFrames` and `fallFrames` are the means over the periods; `residual` is the RMS
 * distance of the gains from the lines over the gain swing (max - min).
 */
export function triangleFit(gains: readonly CrestGain[]): {
  riseFrames: number;
  fallFrames: number;
  residual: number;
} {
  const minima = localMinima(gains);
  if (minima.length < 2) throw new NoFitError(`triangleFit: ${minima.length} minima in ${gains.length} gains`);
  let rise = 0;
  let fall = 0;
  let squares = 0;
  let count = 0;
  const swing = Math.max(...gains.map(g => g.gain)) - Math.min(...gains.map(g => g.gain));
  for (let k = 0; k + 1 < minima.length; k++) {
    const start = minima[k];
    const end = minima[k + 1];
    let top = start;
    for (let i = start; i <= end; i++) if (gains[i].gain > gains[top].gain) top = i;
    rise += gains[top].frame - gains[start].frame;
    fall += gains[end].frame - gains[top].frame;
    for (let i = start; i < end; i++) {
      const [a, b] = i <= top ? [start, top] : [top, end];
      const along = b === a ? 0 : (gains[i].frame - gains[a].frame) / (gains[b].frame - gains[a].frame);
      const line = gains[a].gain + along * (gains[b].gain - gains[a].gain);
      squares += (gains[i].gain - line) ** 2;
      count++;
    }
  }
  const periods = minima.length - 1;
  return { riseFrames: rise / periods, fallFrames: fall / periods, residual: Math.sqrt(squares / count) / swing };
}

/**
 * Frames by which `output` lags `input` near frame `around` (positive = later), searched within `maxLag` over a
 * window of about 0.1 s (at least 4 x maxLag) each side of `around`; `bestLag`'s score rides along. Needs aperiodic
 * material, as `bestLag` does.
 */
export function lagFrames(
  input: Float32Array,
  output: Float32Array,
  around: number,
  maxLag: number,
  rate: number
): { lag: number; score: number } {
  const half = Math.max(Math.round(rate * 0.1), 4 * maxLag);
  const from = Math.max(0, around - half);
  const to = Math.min(input.length, around + half);
  assertWindow("lagFrames", input, from, to);
  assertWindow("lagFrames", output, from, to);
  return bestLag(input.slice(from, to), output.slice(from, to), maxLag);
}
