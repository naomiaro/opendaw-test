/**
 * Judges for the audio effect semantics audit: reference and renders in, a verdict out. Every judge is built through
 * `judge(kind, fn)` so a row can tell what its judge claims. A silent signal never passes: a judged channel under
 * LEVEL_FLOOR_DB throws, and the page records `error`. No SDK imports, so plain Node loads this file.
 */
import { peakDb, sampleExact, toneDb } from "./audioEffectSemanticsReaders";
import type { Stereo } from "./audioEffectSemanticsSignals";

export type AesStatus = "as-claimed" | "differs" | "reported";
export interface AesVerdict {
  status: AesStatus;
  figure: string;
  values: Record<string, number | null>;
}
export interface AesContext {
  rate: number;
  bpm: number;
  input: Stereo;
}
type AesJudgeKind =
  | "sample-exact"
  | "level"
  | "lag"
  | "grid"
  | "harmonic"
  | "period"
  | "render-equal"
  | "renders-differ"
  | "reported"
  | "custom";
type JudgeFn = (reference: Float32Array[], renders: readonly Float32Array[][], ctx: AesContext) => AesVerdict;
export type AesJudge = JudgeFn & { readonly kind: AesJudgeKind };

export function judge(kind: AesJudgeKind, fn: JudgeFn): AesJudge {
  return Object.assign(
    (reference: Float32Array[], renders: readonly Float32Array[][], ctx: AesContext) => fn(reference, renders, ctx),
    {
      kind
    }
  );
}

/** Any judged channel peaking under this is treated as silence */
export const LEVEL_FLOOR_DB = -60;

export class LevelFloorError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LevelFloorError";
  }
}

/** A figure for a row's text: two decimals, infinities and NaN spelled out */
export const fmt = (value: number): string =>
  Number.isNaN(value) ? "NaN" : Number.isFinite(value) ? value.toFixed(2) : value > 0 ? "+inf" : "−inf";
/** A figure for a row's values: a non-finite number is `null` (JSON has no infinity) */
export const num = (value: number): number | null => (Number.isFinite(value) ? value : null);

export function requireLevel(channel: Float32Array, from: number, to: number, what: string): void {
  const peak = peakDb(channel, from, to);
  if (!(peak >= LEVEL_FLOOR_DB)) {
    throw new LevelFloorError(`${what} peaks at ${fmt(peak)} dBFS, under the ${LEVEL_FLOOR_DB} dBFS floor`);
  }
}

const requireAll = (channels: readonly Float32Array[], from: number, to: number, what: string): void =>
  channels.forEach((channel, index) => requireLevel(channel, from, to, `${what}, channel ${index}`));

export function within(value: number, expected: number, tolerance: number): AesStatus {
  return Math.abs(value - expected) <= tolerance ? "as-claimed" : "differs";
}

export const judgeBitIdentical = judge("sample-exact", (reference, renders) => {
  requireAll(reference, 0, reference[0].length, "reference");
  const read = sampleExact(reference, renders[0]);
  return {
    status: read.equal ? "as-claimed" : "differs",
    figure: read.equal
      ? "bit-identical"
      : `first differing frame ${read.firstDiffFrame}, max |diff| ${read.maxAbs.toExponential(2)}`,
    values: { firstDiffFrame: read.firstDiffFrame, maxAbs: num(read.maxAbs) }
  };
});

/** A judged window, in seconds from the start of the render */
export interface Window {
  readonly fromSeconds: number;
  readonly toSeconds: number;
}

export function judgeLevelChange(
  expectedDb: number,
  toleranceDb: number,
  read: "tone" | "peak" = "peak",
  hz?: number,
  window?: Window
): AesJudge {
  if (read === "tone" && hz === undefined) throw new Error('judgeLevelChange: read "tone" needs hz');
  return judge("level", (reference, renders, ctx) => {
    const seconds = reference[0].length / ctx.rate;
    const fromSeconds = window?.fromSeconds ?? (seconds < 2 ? 0.25 : 1);
    const toSeconds = window?.toSeconds ?? seconds - 0.25;
    const from = Math.round(fromSeconds * ctx.rate);
    const to = Math.min(Math.round(toSeconds * ctx.rate), reference[0].length);
    requireChannels(reference, renders[0], "render 0");
    requireAll(reference, from, to, "reference");
    requireAll(renders[0], from, to, "render 0");
    const level = (channel: Float32Array): number =>
      read === "tone" ? toneDb(channel, from, to, hz as number, ctx.rate) : peakDb(channel, from, to);
    const changes = renders[0].map((channel, index) => level(channel) - level(reference[index]));
    const worst = changes.reduce((a, b) => (Math.abs(b - expectedDb) > Math.abs(a - expectedDb) ? b : a));
    return {
      status: within(worst, expectedDb, toleranceDb),
      figure: `${fmt(worst)} dB (expected ${fmt(expectedDb)} ± ${toleranceDb.toFixed(2)})`,
      values: { changeDb: num(worst), expectedDb, toleranceDb }
    };
  });
}

/** A render judged against the reference must have its channels: a missing channel would go unjudged */
const requireChannels = (reference: readonly Float32Array[], render: readonly Float32Array[], what: string): void => {
  if (render.length !== reference.length) {
    throw new Error(`${what} has ${render.length} channel(s), the reference ${reference.length}`);
  }
};

const pairFloor = (renders: readonly Float32Array[][], [a, b]: [number, number]): void => {
  for (const index of [a, b]) {
    if (renders[index] === undefined) throw new Error(`render ${index} is missing`);
    requireAll(renders[index], 0, renders[index][0].length, `render ${index}`);
  }
};

export function judgeRenderEqual(index: [number, number]): AesJudge {
  return judge("render-equal", (_reference, renders) => {
    pairFloor(renders, index);
    const read = sampleExact(renders[index[0]], renders[index[1]]);
    return {
      status: read.equal ? "as-claimed" : "differs",
      figure: read.equal
        ? "bit-identical"
        : `first differing frame ${read.firstDiffFrame}, max |diff| ${read.maxAbs.toExponential(2)}`,
      values: { firstDiffFrame: read.firstDiffFrame, maxAbs: num(read.maxAbs) }
    };
  });
}

export function judgeRendersDiffer(index: [number, number]): AesJudge {
  return judge("renders-differ", (_reference, renders) => {
    pairFloor(renders, index);
    const read = sampleExact(renders[index[0]], renders[index[1]]);
    return {
      status: read.equal ? "differs" : "as-claimed",
      figure: read.equal
        ? "bit-identical (expected to differ)"
        : `differ from frame ${read.firstDiffFrame}, max |diff| ${read.maxAbs.toExponential(2)}`,
      values: { firstDiffFrame: read.firstDiffFrame, maxAbs: num(read.maxAbs) }
    };
  });
}

/** Reports a figure and claims nothing; the reference must still carry a signal */
export function reported(
  read: (
    reference: Float32Array[],
    renders: readonly Float32Array[][],
    ctx: AesContext
  ) => { figure: string; values: Record<string, number | null> }
): AesJudge {
  return judge("reported", (reference, renders, ctx) => {
    requireAll(reference, 0, reference[0].length, "reference");
    renders.forEach((render, index) => requireChannels(reference, render, `render ${index}`));
    return { status: "reported", ...read(reference, renders, ctx) };
  });
}
