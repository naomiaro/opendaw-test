// Plain Node must load this file: no SDK value imports (the scene types are type-only).
/**
 * Signals, windows, judge shapes and scene shapes the strip, flow and bus rows share.
 *
 * A level row reads peaks over a settled window (0.25 s to 0.75 s of a 1 s render: past every parameter glide at the
 * start, before the region's end) and compares output with the input signal channel by channel, so no alignment is
 * assumed. A "read alone" row reads an FX return without the dry path: the sender's own output goes into a muted bus
 * (`dry`), which takes it out of the master without touching the sender's strip, where the send taps.
 */
import { dbToGain, sineSignal, type AesSignal, type Stereo } from "../audioEffectSemanticsSignals";
import { impulseTrainSignal } from "../mixerRoutingSignals";
import { rmsDb } from "../audioEffectSemanticsReaders";
import {
  judgeAll, judgeGainDb, judgeSilent, judgeSum, type MrStatus, type MrVerdict,
} from "../mixerRoutingJudges";
import type { BusSpec, SceneSpec, SendSpec, StripSettings } from "../mixerRoutingScene";
import type { MrContext, MrJudge } from "./types";

// ---- signals ----------------------------------------------------------------------------------------------------

/** The level check's and the lag rows' signal: impulses 0.5 s apart from 0.25 s, further apart than twice the largest lag a row reads (150 ms) */
export const TRAIN_SECONDS = 2;
export const TRAIN_DBFS = -6;
export const TRAIN = impulseTrainSignal(0.25, 0.5, 3, TRAIN_DBFS, TRAIN_SECONDS);
/** An onset is a sample above half the impulse's amplitude */
export const TRAIN_ONSET = dbToGain(TRAIN_DBFS) / 2;

export const TONE_SECONDS = 1;
const TONE_DBFS = -12;
/** Unit A's signal in the level rows: 1 kHz at −12 dBFS on both channels, room for +6 dB and for a sum of two */
export const TONE = sineSignal(1000, TONE_DBFS, TONE_SECONDS);
/** The second member of a bus: 440 Hz, so a sum of the two is not a scaled copy of either */
export const TONE_B = sineSignal(440, TONE_DBFS, TONE_SECONDS);

/** TONE + TONE_B summed sample by sample in one float32 rounding: the bus's own sum, carried by one unit */
export const TONE_SUM: AesSignal = {
  key: `sum:${TONE.key}+${TONE_B.key}`,
  seconds: TONE_SECONDS,
  make: (rate): Stereo => {
    const [a, b] = [TONE.make(rate), TONE_B.make(rate)];
    return [a[0].map((v, i) => v + b[0][i]), a[1].map((v, i) => v + b[1][i])];
  },
};

export const LEVEL_SIGNALS: readonly AesSignal[] = [TONE, TONE_B, TONE_SUM];

/** 20·log10(0.5): the balance law's half-way channel */
export const HALF_DB = 20 * Math.log10(0.5);

// ---- windows ----------------------------------------------------------------------------------------------------

/** 0.25 s to 0.75 s: past every glide at the start, inside the region */
export const settled = (rate: number): [number, number] => [Math.round(0.25 * rate), Math.round(0.75 * rate)];

/** The whole render except its last 10 ms, where a region ending exactly at the render's end could fade */
export const wholeRender = (rate: number): [number, number] => [0, Math.round((TONE_SECONDS - 0.01) * rate)];

// ---- judge shapes -----------------------------------------------------------------------------------------------

/** The input signal `key` of the context, or a throw */
export const inputOf = (ctx: MrContext, key: string): Stereo => {
  const input = ctx.inputs.get(key);
  if (input === undefined) throw new Error(`no input signal "${key}" in the context`);
  return input;
};

export const CHANNELS = ["left", "right"] as const;

/** Render `index`'s channels against the input signal, left at `dbL` and right at `dbR` */
export const gainsDb = (index: number, signal: AesSignal, dbL: number, dbR: number = dbL) =>
  (holds: MrStatus): MrJudge =>
    (renders, ctx) => {
      const input = inputOf(ctx, signal.key);
      const window = settled(ctx.rate);
      return judgeAll(holds, {
        left: judgeGainDb(holds, renders[index][0], input[0], dbL, window),
        right: judgeGainDb(holds, renders[index][1], input[1], dbR, window),
      });
    };

/** Render 0's left channel against its right, at 0 dB: the two sides equal, whatever the law's level */
export const sidesEqual = (holds: MrStatus): MrJudge =>
  (renders, ctx) => judgeGainDb(holds, renders[0][0], renders[0][1], 0, settled(ctx.rate));

/** Render 0's left channel silent, floored on its right; the right at `rightDb` against the input when given */
export const leftSilent = (signal: AesSignal, rightDb?: number) =>
  (holds: MrStatus): MrJudge =>
    (renders, ctx) => {
      const window = settled(ctx.rate);
      const silence = judgeSilent(holds, renders[0][0], renders[0][1], window);
      if (rightDb === undefined) return silence;
      return judgeAll(holds, {
        "left silent": silence,
        right: judgeGainDb(holds, renders[0][1], inputOf(ctx, signal.key)[1], rightDb, window),
      });
    };

/** Render 0 silent on both channels, each floored on the same channel of render 1 (the same scene, audible) */
export const silentAgainstCompanion = (holds: MrStatus): MrJudge =>
  (renders, ctx) => {
    const window = settled(ctx.rate);
    return judgeAll(holds, Object.fromEntries(CHANNELS.map((name, c) =>
      [name, judgeSilent(holds, renders[0][c], renders[1][c], window)])));
  };

const stereo = (channels: readonly Float32Array[], what: string): Stereo => {
  if (channels.length < 2) throw new Error(`${what} has ${channels.length} channel(s), not two`);
  return [channels[0], channels[1]];
};

/** Render 0 equals the sum of renders 1.. sample by sample, every addend floored */
export const sumOfRenders = (tolerance?: number) =>
  (holds: MrStatus): MrJudge =>
    (renders, ctx) => judgeSum(holds, stereo(renders[0], "the whole"),
      renders.slice(1).map((render, i) => stereo(render, `part ${i}`)), wholeRender(ctx.rate), tolerance);

/** RMS of the parts' sum over RMS of the whole, in dB, on the left channel over the whole render */
export function rmsDiffDb(renders: readonly Float32Array[][], rate: number): number {
  const [from, to] = wholeRender(rate);
  const parts = renders[0][0].map((_, i) => renders.slice(1).reduce((sum, render) => sum + render[0][i], 0));
  return rmsDb(parts, from, to) - rmsDb(renders[0][0], from, to);
}

/** Adds a value to a verdict without changing its status */
export const withValue = (verdict: MrVerdict, key: string, value: number, note: string): MrVerdict => ({
  ...verdict, figure: `${verdict.figure}; ${note}`, values: { ...verdict.values, [key]: value },
});

// ---- scene shapes -----------------------------------------------------------------------------------------------

/** The FX bus a return is read from, and the muted bus a sender's own output is put into */
export const FX: BusSpec = { key: "fx", kind: "aux" };
export const DRY: BusSpec = { key: "dry", kind: "bus" };
/** The group bus `g` the bus, solo and delay compensation rows route into */
export const G = { key: "g", kind: "bus" } as const satisfies BusSpec;

/**
 * Unit A plays TONE with one send to `fx`; A's own output goes into the muted `dry` bus, so the master holds the
 * return alone.
 */
export const returnAlone = (strip: StripSettings = {}, send: Omit<SendSpec, "from" | "to"> = {}): SceneSpec => ({
  regions: { A: TONE.key },
  buses: [FX, DRY],
  routes: { A: DRY.key },
  strips: { A: strip, [DRY.key]: { mute: true } },
  sends: [{ from: "A", to: FX.key, ...send }],
});

/** Unit A plays TONE straight to the master with these strip settings */
export const unitA = (strip: StripSettings = {}): SceneSpec => ({ regions: { A: TONE.key }, strips: { A: strip } });

/** Unit A plays TONE straight to the master beside the FX bus, with a send to it when `send` is given */
export const directWithSend = (send?: Omit<SendSpec, "from" | "to">): SceneSpec => ({
  regions: { A: TONE.key },
  buses: [FX],
  ...(send === undefined ? {} : { sends: [{ from: "A", to: FX.key, ...send }] }),
});
