/**
 * Compressor, Gate and Maximizer rows of the audio effect semantics audit. Every prediction is the manual's
 * (packages/app/manual/public/devices/audio/{compressor,gate,maximizer}.md in the openDAW checkout); where the manual
 * gives no number the row is `reported`. Levels of the steady sines are read by one DFT bin at 1 kHz over whole
 * cycles (windows of whole milliseconds); the Maximizer's as max |sample|, as the spec says.
 *
 * The judges built here are exported: the positive controls (controls.ts) build their rows from the same factories.
 */
import type { AudioUnitBox } from "@opendaw/studio-boxes";
import { EffectFactories, type EffectBox, type EffectFactory, type Project } from "@opendaw/studio-core";
import { boolField, floatField } from "@/lib/deviceFields";
import { crestGains, peakDb, toneDb } from "../audioEffectSemanticsReaders";
import {
  judge, judgeBitIdentical, judgeLevelChange, judgeRenderEqual, judgeRendersDiffer, reported, requireLevel,
  type AesContext, type AesJudge, type AesStatus,
} from "../audioEffectSemanticsJudges";
import {
  burstThenPilotSignal, impulseSignal, sineSignal, stepsSignal, transientSignal,
} from "../audioEffectSemanticsSignals";
import type { AesBuild, AesRenderRow } from "../audioEffectSemanticsRows";
import { insertDevice } from "./insertDevice";

const { Compressor, Gate, Maximizer, StereoTool } = EffectFactories.AudioNamed;

const HZ = 1000;
const LEVEL_TOLERANCE_DB = 0.1;

// ---------------------------------------------------------------------------------------------------------------
// Builds

/** Device settings by schema field name (camel cased): a boolean writes a boolean field, a number a float field */
export type DeviceSettings = Readonly<Record<string, number | boolean>>;

const apply = (box: EffectBox, settings: DeviceSettings): void => {
  for (const [name, value] of Object.entries(settings)) {
    if (typeof value === "boolean") boolField(box, name).setValue(value);
    else floatField(box, name).setValue(value);
  }
};

const device = (factory: EffectFactory, baseline: DeviceSettings) => (settings: DeviceSettings = {}): AesBuild =>
  (project: Project, unit: AudioUnitBox) => {
    insertDevice(project, unit, factory, box => apply(box, { ...baseline, ...settings }));
  };

/** The spec's Compressor baseline: lookahead and the auto modes off, makeup 0, attack 0, release 250 ms, hard knee,
 *  threshold −20 dB, ratio 4 (the rows that need another ratio say so) */
export const COMPRESSOR_BASELINE: DeviceSettings = {
  lookahead: false, automakeup: false, autoattack: false, autorelease: false, makeup: 0, attack: 0, release: 250,
  knee: 0, inputgain: 0, mix: 1, threshold: -20, ratio: 4,
};

/** The spec's Gate baseline: threshold −20, return 0, attack 0, hold 0, release 1 ms, floor at its minimum. The
 *  floor's mapping is decibel(−72, −12, 0), whose y(0) is −∞ (shown "−∞"): the knob at its bottom writes −∞ to the
 *  field (fields do not clamp), the manual's "−∞: Complete silence". −72 is the schema's default, a finite floor. */
export const GATE_BASELINE: DeviceSettings = {
  threshold: -20, return: 0, attack: 0, hold: 0, release: 1, floor: Number.NEGATIVE_INFINITY, inverse: false,
};
/** The Gate floor's schema default (and its mapping's lowest finite value) */
export const GATE_DEFAULT_FLOOR = -72;

/** Lookahead on (the manual's default), threshold 0 */
export const MAXIMIZER_BASELINE: DeviceSettings = { lookahead: true, threshold: 0 };

export const compressor = device(Compressor, COMPRESSOR_BASELINE);
export const gate = device(Gate, GATE_BASELINE);
export const maximizer = device(Maximizer, MAXIMIZER_BASELINE);

/** A Stereo Tool at `db` in front of the build: the input hotter than the signal itself may be (signals stay ±1) */
export const driveOnly = (db: number): AesBuild => device(StereoTool, {})({ volume: db });
export const driven = (db: number, build: AesBuild): AesBuild => (project, unit) => {
  driveOnly(db)(project, unit);
  build(project, unit);
};

// ---------------------------------------------------------------------------------------------------------------
// Judges

export interface Window {
  readonly fromSeconds: number;
  readonly toSeconds: number;
}

const framesOf = (window: Window, rate: number, length: number): [number, number] =>
  [Math.round(window.fromSeconds * rate), Math.min(Math.round(window.toSeconds * rate), length)];

const fmt = (db: number): string => (Number.isFinite(db) ? db.toFixed(2) : db > 0 ? "+inf" : "−inf");
const num = (value: number): number | null => (Number.isFinite(value) ? value : null);
const toDb = (gain: number): number => 20 * Math.log10(gain);

const floorAll = (channels: readonly Float32Array[], window: Window, rate: number, what: string): void =>
  channels.forEach((channel, index) => {
    const [from, to] = framesOf(window, rate, channel.length);
    requireLevel(channel, from, to, `${what}, channel ${index}`);
  });

const toneIn = (channel: Float32Array, window: Window, rate: number): number => {
  const [from, to] = framesOf(window, rate, channel.length);
  return toneDb(channel, from, to, HZ, rate);
};

const peakIn = (channel: Float32Array, window: Window, rate: number): number => {
  const [from, to] = framesOf(window, rate, channel.length);
  return peakDb(channel, from, to);
};

/** The channel whose figure sits furthest from `target` */
const worstOf = (figures: readonly number[], target: number): number =>
  figures.reduce((a, b) => (Math.abs(b - target) > Math.abs(a - target) ? b : a));

/**
 * The drive stage of a driven row must raise the level by `db` (0.1 dB) — `drive` is the render of the Stereo Tool
 * alone. Otherwise the row cannot say what the device was fed: it throws, and the page records `error`.
 */
export function requireDrive(reference: readonly Float32Array[], drive: readonly Float32Array[] | undefined, db: number, rate: number): void {
  if (drive === undefined) throw new Error("the drive-only render is missing");
  const whole: Window = { fromSeconds: 0, toSeconds: reference[0].length / rate };
  drive.forEach((channel, index) => {
    const change = peakIn(channel, whole, rate) - peakIn(reference[index], whole, rate);
    if (!(Math.abs(change - db) <= LEVEL_TOLERANCE_DB)) {
      throw new Error(`the drive stage raised channel ${index} by ${fmt(change)} dB, not ${db} dB`);
    }
  });
}

/** The 1 kHz level of render 0 falls by between `minDb` and `maxDb` against the reference, every channel */
export function judgeReductionBetween(minDb: number, maxDb: number, window: Window): AesJudge {
  return judge("level", (reference, renders, ctx) => {
    floorAll(reference, window, ctx.rate, "reference");
    floorAll(renders[0], window, ctx.rate, "render 0");
    const reductions = renders[0].map((channel, index) =>
      toneIn(reference[index], window, ctx.rate) - toneIn(channel, window, ctx.rate));
    const outside = reductions.find(r => !(r >= minDb && r <= maxDb));
    const shown = outside ?? reductions[0];
    return {
      status: outside === undefined ? "as-claimed" : "differs",
      figure: `reduced by ${fmt(shown)} dB (expected ${fmt(minDb)}..${fmt(maxDb)})`,
      values: { reductionDb: num(shown), minDb, maxDb },
    };
  });
}

/**
 * Render 0's level rises by `slope` dB per input dB between two windows of a stepped input (`toleranceDb` on the
 * output's rise). The input's rise is read on the reference.
 */
export function judgeSlope(slope: number, toleranceDb: number, low: Window, high: Window): AesJudge {
  return judge("level", (reference, renders, ctx) => {
    for (const window of [low, high]) {
      floorAll(reference, window, ctx.rate, "reference");
      floorAll(renders[0], window, ctx.rate, "render 0");
    }
    const read = renders[0].map((channel, index) => {
      const inRise = toneIn(reference[index], high, ctx.rate) - toneIn(reference[index], low, ctx.rate);
      const outRise = toneIn(channel, high, ctx.rate) - toneIn(channel, low, ctx.rate);
      return { inRise, outRise, error: outRise - slope * inRise };
    });
    const worst = read.reduce((a, b) => (Math.abs(b.error) > Math.abs(a.error) ? b : a));
    return {
      status: Math.abs(worst.error) <= toleranceDb ? "as-claimed" : "differs",
      figure: `output rose ${fmt(worst.outRise)} dB for ${fmt(worst.inRise)} dB in (${(worst.outRise / worst.inRise).toFixed(4)}`
        + ` dB/dB; expected ${slope.toFixed(4)}, ±${toleranceDb} dB on the rise)`,
      values: { outRiseDb: num(worst.outRise), inRiseDb: num(worst.inRise), slope, errorDb: num(worst.error) },
    };
  });
}

/** Render `index`'s 1 kHz level against render `against`'s, 0 dB (0.1) every channel */
export function judgeRendersLevelEqual(index: number, against: number, window: Window): AesJudge {
  return judge("level", (_reference, renders, ctx) => {
    floorAll(renders[index], window, ctx.rate, `render ${index}`);
    floorAll(renders[against], window, ctx.rate, `render ${against}`);
    const changes = renders[index].map((channel, c) =>
      toneIn(channel, window, ctx.rate) - toneIn(renders[against][c], window, ctx.rate));
    const worst = worstOf(changes, 0);
    return {
      status: Math.abs(worst) <= LEVEL_TOLERANCE_DB ? "as-claimed" : "differs",
      figure: `${fmt(worst)} dB apart (expected 0 ± ${LEVEL_TOLERANCE_DB})`,
      values: { differenceDb: num(worst), toleranceDb: LEVEL_TOLERANCE_DB },
    };
  });
}

/** Compressor input gain against a drive stage: renders [drive only, driven device, device with input gain] */
export function judgeInputGainEqualsDrive(db: number, window: Window): AesJudge {
  const equal = judgeRendersLevelEqual(2, 1, window);
  return judge("level", (reference, renders, ctx) => {
    requireDrive(reference, renders[0], db, ctx.rate);
    return equal(reference, renders, ctx);
  });
}

/** Render 0's 1 kHz change against the reference in each window, each with its own expected change */
export function judgeLevelWindows(windows: readonly (Window & { expectedDb: number })[], toleranceDb: number): AesJudge {
  return judge("level", (reference, renders, ctx) => {
    const read = windows.map(window => {
      floorAll(reference, window, ctx.rate, "reference");
      floorAll(renders[0], window, ctx.rate, "render 0");
      const changes = renders[0].map((channel, index) =>
        toneIn(channel, window, ctx.rate) - toneIn(reference[index], window, ctx.rate));
      return { window, change: worstOf(changes, window.expectedDb) };
    });
    const bad = read.filter(entry => Math.abs(entry.change - entry.window.expectedDb) > toleranceDb);
    const shown = bad[0] ?? read[0];
    return {
      status: bad.length === 0 ? "as-claimed" : "differs",
      figure: read.map(entry => `${entry.window.fromSeconds}–${entry.window.toSeconds} s ${fmt(entry.change)} dB`
        + ` (expected ${fmt(entry.window.expectedDb)})`).join("; "),
      values: { changeDb: num(shown.change), expectedDb: shown.window.expectedDb, toleranceDb },
    };
  });
}

/** Silent means a peak under this (the spec's reading of a manual "complete silence") */
export const SILENT_DBFS = -100;

/**
 * Render 0 is silent (every sample under SILENT_DBFS) in `silent`; it must carry signal in `open`, so a dead output
 * cannot pass.
 */
export function judgeSilent(open: Window, silent: Window): AesJudge {
  return judge("level", (reference, renders, ctx) => {
    floorAll(reference, silent, ctx.rate, "reference");
    floorAll(renders[0], open, ctx.rate, "render 0 while open");
    const peaks = renders[0].map(channel => peakIn(channel, silent, ctx.rate));
    const loudest = Math.max(...peaks);
    const attenuation = loudest - Math.max(...reference.map(channel => peakIn(channel, silent, ctx.rate)));
    return {
      status: loudest < SILENT_DBFS ? "as-claimed" : "differs",
      figure: `peak ${fmt(loudest)} dBFS while closed, ${fmt(attenuation)} dB against the input`
        + ` (silent: under ${SILENT_DBFS} dBFS)`,
      values: { peakDbfs: num(loudest), attenuationDb: num(attenuation), silentDbfs: SILENT_DBFS },
    };
  });
}

const isUnity = (gain: number): boolean => Math.abs(toDb(gain)) <= LEVEL_TOLERANCE_DB;

/**
 * When the gate opened (the first crest at unity from `fromSeconds`) and when it stopped being at unity (the first
 * crest after that which is not), in frames; `null` when it never opened. Crest resolution: one cycle of the tone.
 */
export function openSpan(output: Float32Array, input: Float32Array, fromSeconds: number, rate: number):
  { open: number; close: number | null } | null {
  const gains = crestGains(output, input, Math.round(fromSeconds * rate), input.length);
  const opened = gains.findIndex(gain => isUnity(gain.gain));
  if (opened < 0) return null;
  const closed = gains.slice(opened).find(gain => !isUnity(gain.gain));
  return { open: gains[opened].frame, close: closed === undefined ? null : closed.frame };
}

/**
 * Gate §2.2 Hold, "stays open for at least the specified duration after opening": opened by a burst at
 * `burstAtSeconds`, the pilot after it stays at unity until at least `holdMs` after the opening, and in `tail` it sits
 * at the floor (`floorDb` against the input, 0.1 dB; any deeper attenuation passes). A floor of −∞ means silence:
 * the tail must peak under SILENT_DBFS.
 */
export function judgeHoldOpen(holdMs: number, burstAtSeconds: number, burstSeconds: number, tail: Window, floorDb: number): AesJudge {
  return judge("custom", (reference, renders, ctx) => {
    floorAll(reference, tail, ctx.rate, "reference");
    floorAll(renders[0], { fromSeconds: burstAtSeconds, toSeconds: burstAtSeconds + burstSeconds }, ctx.rate,
      "render 0 in the burst");
    const holdFrames = (holdMs / 1000) * ctx.rate;
    const read = renders[0].map((channel, index) => {
      const span = openSpan(channel, ctx.input[index], burstAtSeconds, ctx.rate);
      const openMs = span === null ? 0 : (((span.close ?? channel.length) - span.open) / ctx.rate) * 1000;
      const tailPeak = peakIn(channel, tail, ctx.rate);
      const tailDb = tailPeak - peakIn(reference[index], tail, ctx.rate);
      const held = span !== null && (span.close ?? channel.length) - span.open >= holdFrames;
      const atFloor = floorDb === Number.NEGATIVE_INFINITY ? tailPeak < SILENT_DBFS : tailDb <= floorDb + LEVEL_TOLERANCE_DB;
      return { span, openMs, tailDb, tailPeak, ok: held && atFloor };
    });
    const shown = read.find(entry => !entry.ok) ?? read[0];
    return {
      status: read.every(entry => entry.ok) ? "as-claimed" : "differs",
      figure: shown.span === null ? "the gate never opened"
        : `at unity for ${shown.openMs.toFixed(1)} ms after opening (at least ${holdMs} expected, one-cycle resolution);`
          + ` tail ${fmt(shown.tailDb)} dB, peak ${fmt(shown.tailPeak)} dBFS (floor ${fmt(floorDb)}`
          + `${floorDb === Number.NEGATIVE_INFINITY ? `: silent under ${SILENT_DBFS} dBFS` : ""})`,
      values: { openMs: shown.openMs, holdMs, tailDb: num(shown.tailDb), tailPeakDbfs: num(shown.tailPeak), floorDb: num(floorDb) },
    };
  });
}

/** Render 0's largest |sample| in `window` is `dbfs` (`toleranceDb`) */
export function judgePeakAt(dbfs: number, toleranceDb: number, window: Window): AesJudge {
  return judge("level", (reference, renders, ctx) => {
    floorAll(reference, window, ctx.rate, "reference");
    floorAll(renders[0], window, ctx.rate, "render 0");
    const peak = worstOf(renders[0].map(channel => peakIn(channel, window, ctx.rate)), dbfs);
    return {
      status: Math.abs(peak - dbfs) <= toleranceDb ? "as-claimed" : "differs",
      figure: `peak ${fmt(peak)} dBFS (expected ${fmt(dbfs)} ± ${toleranceDb})`,
      values: { peakDbfs: num(peak), expectedDbfs: dbfs, toleranceDb },
    };
  });
}

/** Renders [drive only, driven device]: no sample of the device's output over `ceilingDbfs` */
export function judgeCeiling(ceilingDbfs: number, driveDb: number): AesJudge {
  return judge("level", (reference, renders, ctx) => {
    requireDrive(reference, renders[0], driveDb, ctx.rate);
    const whole: Window = { fromSeconds: 0, toSeconds: renders[1][0].length / ctx.rate };
    floorAll(renders[1], whole, ctx.rate, "render 1");
    const peak = Math.max(...renders[1].map(channel => peakIn(channel, whole, ctx.rate)));
    const drivenPeak = Math.max(...renders[0].map(channel => peakIn(channel, whole, ctx.rate)));
    return {
      status: peak <= ceilingDbfs ? "as-claimed" : "differs",
      figure: `input peak ${fmt(drivenPeak)} dBFS, output peak ${fmt(peak)} dBFS (ceiling ${fmt(ceilingDbfs)})`,
      values: { peakDbfs: num(peak), inputPeakDbfs: num(drivenPeak), ceilingDbfs },
    };
  });
}

/** The frame of the largest |sample| */
const argMax = (channel: Float32Array): number => {
  let at = 0;
  for (let i = 1; i < channel.length; i++) if (Math.abs(channel[i]) > Math.abs(channel[at])) at = i;
  return at;
};

/** Render 0's impulse lags the input's by `expectedFrames` (one frame), every channel (an impulse signal) */
export function judgeImpulseLag(expectedFrames: number): AesJudge {
  return judge("lag", (reference, renders, ctx) => {
    const whole: Window = { fromSeconds: 0, toSeconds: reference[0].length / ctx.rate };
    floorAll(reference, whole, ctx.rate, "reference");
    floorAll(renders[0], whole, ctx.rate, "render 0");
    const lags = renders[0].map((channel, index) => argMax(channel) - argMax(ctx.input[index]));
    const worst = lags.reduce((a, b) => (Math.abs(b - expectedFrames) > Math.abs(a - expectedFrames) ? b : a));
    return {
      status: Math.abs(worst - expectedFrames) <= 1 ? "as-claimed" : "differs",
      figure: `lag ${worst} frames (expected ${expectedFrames} ± 1)`,
      values: { lagFrames: worst, expectedFrames },
    };
  });
}

/**
 * Renders [lookahead on, lookahead off] on a step up at `stepSeconds`: in the `aheadMs` before the step the on
 * render is quieter than the off render (0.1 dB at least, every channel), so its gain reduction began early.
 */
export function judgeReductionBeforeStep(stepSeconds: number, aheadMs: number): AesJudge {
  return judge("level", (_reference, renders, ctx) => {
    const before: Window = { fromSeconds: stepSeconds - aheadMs / 1000, toSeconds: stepSeconds };
    floorAll(renders[0], before, ctx.rate, "render 0 before the step");
    floorAll(renders[1], before, ctx.rate, "render 1 before the step");
    const drops = renders[0].map((channel, index) =>
      peakIn(renders[1][index], before, ctx.rate) - peakIn(channel, before, ctx.rate));
    const least = Math.min(...drops);
    return {
      status: least >= LEVEL_TOLERANCE_DB ? "as-claimed" : "differs",
      figure: `${fmt(least)} dB quieter with lookahead in the ${aheadMs} ms before the step`,
      values: { dropDb: num(least), aheadMs },
    };
  });
}

// ---------------------------------------------------------------------------------------------------------------
// Rows

const STEADY = sineSignal(HZ, -10, 3);
const SETTLED: Window = { fromSeconds: 1, toSeconds: 2.75 };

const row = (spec: Omit<AesRenderRow, "kind" | "expected"> & { expected?: AesStatus }): AesRenderRow =>
  ({ kind: "render", expected: "as-claimed", ...spec });

const reportedLevel = (what: string, read: (reference: Float32Array[], renders: readonly Float32Array[][], ctx: AesContext) =>
  { figure: string; values: Record<string, number | null> }): AesJudge =>
  reported((reference, renders, ctx) => {
    renders.forEach((render, index) =>
      floorAll(render, { fromSeconds: 0, toSeconds: render[0].length / ctx.rate }, ctx.rate, `${what}, render ${index}`));
    return read(reference, renders, ctx);
  });

const THRESHOLD = -20;
const RATIOS = [2, 4, 24] as const;

const COMPRESSOR_ROWS: readonly AesRenderRow[] = [
  row({
    id: "compressor-ratio-1", device: "compressor", label: "Ratio 1:1",
    claim: "Compressor §2.2 Ratio: 1:1 \"No compression\" (a −10 dBFS sine, threshold −20)",
    signal: STEADY, reference: null, renders: [{ label: "ratio 1", build: compressor({ ratio: 1 }) }],
    judge: judgeLevelChange(0, LEVEL_TOLERANCE_DB, "tone", HZ, SETTLED),
  }),
  ...RATIOS.map(ratio => row({
    id: `compressor-below-threshold-r${ratio}`, device: "compressor", label: `Under the threshold, ${ratio}:1`,
    claim: `Compressor §2.1 Threshold: "Signals below the threshold pass unaffected" (hard knee, threshold −20, ratio`
      + ` ${ratio}, a −24 dBFS peak sine: under the threshold whether the detector reads peak or RMS)`,
    signal: sineSignal(HZ, -24, 3), reference: null, renders: [{ label: `ratio ${ratio}`, build: compressor({ ratio }) }],
    judge: judgeLevelChange(0, LEVEL_TOLERANCE_DB, "tone", HZ, SETTLED),
  })),
  ...RATIOS.map(ratio => {
    const per = 1 - 1 / ratio;
    return row({
      id: `compressor-above-threshold-r${ratio}`, device: "compressor", label: `Just over the threshold, ${ratio}:1`,
      claim: `Compressor §2.1/§2.2: over the threshold the signal is compressed by the ratio (hard knee, threshold −20,`
        + ` ratio ${ratio}, a −16 dBFS peak / −19 RMS sine: 1 to 4 dB over, whichever the detector, so reduced by`
        + ` 1·(1 − 1/R) to 4·(1 − 1/R) dB)`,
      signal: sineSignal(HZ, -16, 3), reference: null, renders: [{ label: `ratio ${ratio}`, build: compressor({ ratio }) }],
      judge: judgeReductionBetween(per, 4 * per, SETTLED),
    });
  }),
  ...RATIOS.map(ratio => row({
    id: `compressor-slope-r${ratio}`, device: "compressor", label: `Slope over the threshold, ${ratio}:1`,
    claim: `Compressor §2.2 Ratio: "signal 10 dB over threshold becomes 5 dB over" at 2:1 — well over the threshold the`
      + ` output rises 1/R dB per input dB (ratio ${ratio}, a sine stepping −10 → −5 dBFS, each step read after 1 s,`
      + ` 0.1 dB on the rise)${ratio === 24 ? "; at 0.1 dB this ratio cannot tell 1/R from 1/(R+1) (5/24 against 5/25"
        + " dB, 0.008 apart)" : ""}`,
    signal: stepsSignal(HZ, [{ seconds: 2, dbfs: -10 }, { seconds: 2, dbfs: -5 }]),
    reference: null, renders: [{ label: `ratio ${ratio}`, build: compressor({ ratio }) }],
    judge: judgeSlope(1 / ratio, LEVEL_TOLERANCE_DB, { fromSeconds: 1, toSeconds: 1.95 }, { fromSeconds: 3, toSeconds: 3.95 }),
  })),
  row({
    id: "compressor-offset-reported", device: "compressor", label: "Level against T + (in − T)/R",
    claim: "Compressor §2.2 Ratio (design call): the absolute output against T + (in − T)/R depends on the detector the"
      + " manual does not name (ratio 4, a −10 dBFS sine)",
    expected: "reported", signal: STEADY, reference: null, renders: [{ label: "ratio 4", build: compressor() }],
    judge: reportedLevel("compressor", (reference, renders, ctx) => {
      const input = toneIn(reference[0], SETTLED, ctx.rate);
      const output = toneIn(renders[0][0], SETTLED, ctx.rate);
      const predicted = THRESHOLD + (input - THRESHOLD) / 4;
      return {
        figure: `in ${fmt(input)} dBFS, out ${fmt(output)} dBFS, ${fmt(output - predicted)} dB from T + (in − T)/R (peak)`,
        values: { inputDbfs: num(input), outputDbfs: num(output), offsetDb: num(output - predicted) },
      };
    }),
  }),
  row({
    id: "compressor-makeup", device: "compressor", label: "Makeup +6 dB",
    claim: "Compressor §2.4 Makeup Gain: output gain compensation (+6 dB against 0, ratio 4, a −10 dBFS sine)",
    signal: STEADY, reference: compressor(), renders: [{ label: "makeup +6", build: compressor({ makeup: 6 }) }],
    judge: judgeLevelChange(6, LEVEL_TOLERANCE_DB, "tone", HZ, SETTLED),
  }),
  row({
    id: "compressor-auto-makeup-adds", device: "compressor", label: "Makeup adds to Auto Makeup",
    claim: "Compressor §2.4 Makeup Gain: \"With Auto Makeup enabled, this adds to the automatic compensation\""
      + " (Auto Makeup on, makeup +6 against 0)",
    signal: STEADY, reference: compressor({ automakeup: true }),
    renders: [{ label: "auto makeup, makeup +6", build: compressor({ automakeup: true, makeup: 6 }) }],
    judge: judgeLevelChange(6, LEVEL_TOLERANCE_DB, "tone", HZ, SETTLED),
  }),
  row({
    id: "compressor-input-gain", device: "compressor", label: "Input gain +10 dB",
    claim: "Compressor §4.1 Input Gain: \"Gain applied before compression\" — +10 dB equals feeding the input 10 dB"
      + " hotter (a Stereo Tool at +10 in front; a −20 dBFS sine, ratio 4)",
    signal: sineSignal(HZ, -20, 3), reference: null,
    renders: [
      { label: "drive only (Stereo Tool +10)", build: driveOnly(10) },
      { label: "driven +10, input gain 0", build: driven(10, compressor()) },
      { label: "input gain +10", build: compressor({ inputgain: 10 }) },
    ],
    judge: judgeInputGainEqualsDrive(10, SETTLED),
  }),
  row({
    id: "compressor-mix-0", device: "compressor", label: "Dry/Wet 0 %",
    claim: "Compressor §4.2 Dry/Wet: \"0%: Fully dry (no compression)\", bit-identical (ratio 4, a −10 dBFS sine)",
    signal: STEADY, reference: null, renders: [{ label: "mix 0", build: compressor({ mix: 0 }) }],
    judge: judgeBitIdentical,
  }),
  ...autoTimingRows("attack", "autoattack", 0, 100,
    "Compressor §1.2 Auto Attack: \"When enabled, the Attack Time control is bypassed\"",
    // A jump from under the threshold to 20 dB over it
    stepsSignal(HZ, [{ seconds: 1, dbfs: -30 }, { seconds: 1.5, dbfs: 0 }])),
  ...autoTimingRows("release", "autorelease", 5, 1500,
    "Compressor §1.3 Auto Release: \"When enabled, the Release Time control is bypassed\"",
    stepsSignal(HZ, [{ seconds: 1.5, dbfs: 0 }, { seconds: 1.5, dbfs: -30 }])),
  row({
    id: "compressor-lookahead-lag", device: "compressor", label: "Lookahead compensated",
    claim: "Compressor §1.4 Lookahead: \"Introduces 5ms latency. Automatically compensated in the mix\" — the output's"
      + " lag is 0 (an impulse at −30 dBFS, 1 s in, under the threshold)",
    signal: impulseSignal(1, -30, 2), reference: null,
    renders: [{ label: "lookahead on", build: compressor({ lookahead: true }) }],
    judge: judgeImpulseLag(0),
  }),
  row({
    id: "compressor-lookahead-early", device: "compressor", label: "Lookahead reduces early",
    claim: "Compressor §1.4 Lookahead: \"allowing gain reduction to begin early\" — in the 4 ms before a step from"
      + " −40 to −6 dBFS the lookahead render is quieter than the render without",
    signal: stepsSignal(HZ, [{ seconds: 1, dbfs: -40 }, { seconds: 1, dbfs: -6 }]), reference: null,
    renders: [
      { label: "lookahead on", build: compressor({ lookahead: true }) },
      { label: "lookahead off", build: compressor() },
    ],
    judge: judgeReductionBeforeStep(1, 4),
  }),
  row({
    id: "compressor-knee-reported", device: "compressor", label: "Soft knee at the threshold",
    claim: "Compressor §2.3 Knee: \"gradual transition\" — no figure; the reduction at the threshold with knee 0 and 12"
      + " dB is reported (a −20 dBFS sine, ratio 4)",
    expected: "reported", signal: sineSignal(HZ, -20, 3), reference: null,
    renders: [{ label: "knee 0", build: compressor() }, { label: "knee 12", build: compressor({ knee: 12 }) }],
    judge: reportedLevel("compressor", (reference, renders, ctx) => {
      const input = toneIn(reference[0], SETTLED, ctx.rate);
      const [hard, soft] = renders.map(render => input - toneIn(render[0], SETTLED, ctx.rate));
      return {
        figure: `reduction at the threshold: knee 0 ${fmt(hard)} dB, knee 12 ${fmt(soft)} dB`,
        values: { hardKneeReductionDb: num(hard), softKneeReductionDb: num(soft) },
      };
    }),
  }),
  row({
    id: "compressor-mix-50-reported", device: "compressor", label: "Dry/Wet 50 % blend",
    claim: "Compressor §4.2 Dry/Wet: \"Intermediate: Blends compressed and original signal\" — no law; the 50 % level is"
      + " reported against a linear amplitude blend (ratio 4, a −10 dBFS sine)",
    expected: "reported", signal: STEADY, reference: null,
    renders: [{ label: "mix 1", build: compressor() }, { label: "mix 0.5", build: compressor({ mix: 0.5 }) }],
    judge: reportedLevel("compressor", (reference, renders, ctx) => {
      const amplitude = (channel: Float32Array) => 10 ** (toneIn(channel, SETTLED, ctx.rate) / 20);
      const linear = toDb(0.5 * amplitude(reference[0]) + 0.5 * amplitude(renders[0][0]));
      const blend = toneIn(renders[1][0], SETTLED, ctx.rate);
      return {
        figure: `dry ${fmt(toDb(amplitude(reference[0])))}, wet ${fmt(toDb(amplitude(renders[0][0])))}, 50 % ${fmt(blend)} dBFS`
          + ` (${fmt(blend - linear)} dB from a linear amplitude blend)`,
        values: { blendDbfs: num(blend), fromLinearDb: num(blend - linear) },
      };
    }),
  }),
];

/** Auto on: the two settings of the bypassed control render bit-identical; the control row: auto off, they differ */
function autoTimingRows(name: "attack" | "release", auto: string, low: number, high: number, claim: string,
  signal: AesRenderRow["signal"]): AesRenderRow[] {
  const renders = (on: boolean) => [
    { label: `auto ${name} ${on ? "on" : "off"}, ${name} ${low}`, build: compressor({ [auto]: on, [name]: low }) },
    { label: `auto ${name} ${on ? "on" : "off"}, ${name} ${high}`, build: compressor({ [auto]: on, [name]: high }) },
  ];
  return [
    row({
      id: `compressor-auto-${name}`, device: "compressor", label: `Auto ${name} bypasses ${name} time`,
      claim: `${claim} (${name} ${low} and ${high} ms render bit-identical)`,
      signal, reference: null, renders: renders(true), judge: judgeRenderEqual([0, 1]),
    }),
    row({
      id: `compressor-auto-${name}-off-control`, device: "compressor", label: `Auto ${name} off: ${name} time acts`,
      claim: `${claim} — its control: with Auto ${name === "attack" ? "Attack" : "Release"} off, ${name} ${low} and`
        + ` ${high} ms differ (the signal provokes the ${name})`,
      signal, reference: null, renders: renders(false), judge: judgeRendersDiffer([0, 1]),
    }),
  ];
}

// Gate: open on a −10 dBFS tone, then below the threshold
const GATE_OPEN: Window = { fromSeconds: 0.25, toSeconds: 0.95 };
/** 1 s after the drop */
const GATE_CLOSED: Window = { fromSeconds: 2, toSeconds: 3.4 };
/** −22 dBFS under a −72 dB floor would read −94 dBFS: above SILENT_DBFS, so a −72 floor cannot pass as −∞ */
const OPEN_THEN_UNDER = stepsSignal(HZ, [{ seconds: 1, dbfs: -10 }, { seconds: 2.5, dbfs: -22 }]);
const HYSTERESIS = stepsSignal(HZ, [{ seconds: 1.5, dbfs: -10 }, { seconds: 2, dbfs: -24 }]);
const HYSTERESIS_LOW: Window = { fromSeconds: 2.5, toSeconds: 3.4 };
/** A measurable closed level for the rows that read one: the minimum would put a −24 dBFS tone under the level
 *  floor (−60 dBFS), and so would −40 */
const MEASURABLE_FLOOR = -30;
const HOLD_MS = 200;
const HOLD_BURST = { atSeconds: 1, seconds: 0.05, dbfs: -10 };

/** Reported gate timing: on a pilot −40 → tone −10 at 1 s → pilot at 2 s, when the gate opens and stops passing at unity */
const gateTiming = (reference: Float32Array[], renders: readonly Float32Array[][], ctx: AesContext) => {
  const opened = openSpan(renders[0][0], ctx.input[0], 1, ctx.rate);
  const closedAt = crestGains(renders[0][0], ctx.input[0], Math.round(2 * ctx.rate), reference[0].length)
    .find(gain => !isUnity(gain.gain));
  const openDelayMs = opened === null ? null : (opened.open / ctx.rate - 1) * 1000;
  const unityAfterDropMs = closedAt === undefined ? null : (closedAt.frame / ctx.rate - 2) * 1000;
  return {
    figure: `opens ${openDelayMs === null ? "never" : `${openDelayMs.toFixed(1)} ms`} after the rise; at unity for`
      + ` ${unityAfterDropMs === null ? "the rest of the render" : `${unityAfterDropMs.toFixed(1)} ms`} after the drop`,
    values: { openDelayMs, unityAfterDropMs },
  };
};
const GATE_TIMING_SIGNAL = stepsSignal(HZ, [{ seconds: 1, dbfs: -40 }, { seconds: 1, dbfs: -10 }, { seconds: 1, dbfs: -40 }]);

const GATE_ROWS: readonly AesRenderRow[] = [
  row({
    id: "gate-above-threshold", device: "gate", label: "Above the threshold: unity",
    claim: "Gate §1 How It Works: over the Threshold the gate opens — the signal passes at unity (a −10 dBFS sine,"
      + " threshold −20)",
    signal: STEADY, reference: null, renders: [{ label: "gate", build: gate() }],
    judge: judgeLevelChange(0, LEVEL_TOLERANCE_DB, "tone", HZ, SETTLED),
  }),
  row({
    id: "gate-floor-minimum-silent", device: "gate", label: "Floor at its minimum: silence",
    claim: "Gate §3.3 Floor: \"−∞: Complete silence when closed\" — with the floor at its minimum (−∞, the knob's"
      + " bottom) a −22 dBFS tone under the threshold is under −100 dBFS",
    signal: OPEN_THEN_UNDER, reference: null, renders: [{ label: "floor −∞", build: gate() }],
    judge: judgeSilent(GATE_OPEN, GATE_CLOSED),
  }),
  row({
    id: "gate-floor-default-reported", device: "gate", label: "Floor at its default (−72)",
    claim: "Gate §3.3 Floor: the schema's default floor −72 dB (its mapping's lowest finite value) — the attenuation of"
      + " a −22 dBFS tone under the threshold is reported",
    expected: "reported", signal: OPEN_THEN_UNDER, reference: null,
    renders: [{ label: "floor −72", build: gate({ floor: GATE_DEFAULT_FLOOR }) }],
    judge: reportedLevel("gate", (reference, renders, ctx) => {
      const peak = Math.max(...renders[0].map(channel => peakIn(channel, GATE_CLOSED, ctx.rate)));
      const attenuation = peak - Math.max(...reference.map(channel => peakIn(channel, GATE_CLOSED, ctx.rate)));
      return {
        figure: `closed: peak ${fmt(peak)} dBFS, ${fmt(attenuation)} dB against the input`,
        values: { peakDbfs: num(peak), attenuationDb: num(attenuation) },
      };
    }),
  }),
  row({
    id: "gate-floor-0-bypass", device: "gate", label: "Floor 0 dB: bypass",
    claim: "Gate §3.3 Floor: \"0 dB: Gate has no effect (bypass)\" — bit-identical, the gate opening and closing",
    signal: OPEN_THEN_UNDER, reference: null, renders: [{ label: "floor 0", build: gate({ floor: 0 }) }],
    judge: judgeBitIdentical,
  }),
  row({
    id: "gate-floor-minus-20", device: "gate", label: "Floor −20 dB",
    claim: "Gate §3.3 Floor: \"The attenuation level when the gate is closed\" — floor −20 attenuates a closed gate by"
      + " 20 dB",
    signal: OPEN_THEN_UNDER, reference: null, renders: [{ label: "floor −20", build: gate({ floor: -20 }) }],
    judge: judgeLevelChange(-20, LEVEL_TOLERANCE_DB, "tone", HZ, GATE_CLOSED),
  }),
  row({
    id: "gate-hysteresis-return-6", device: "gate", label: "Return 6: stays open 4 dB under",
    claim: "Gate §1 / §3.2 Return: \"The gate remains open as long as the level stays above (Threshold − Return)\" —"
      + " opened at −10 dBFS, a fall to −24 (over −26) stays at unity (floor −30 so a closed gate is measurable)",
    signal: HYSTERESIS, reference: null,
    renders: [{ label: "return 6", build: gate({ return: 6, floor: MEASURABLE_FLOOR }) }],
    judge: judgeLevelChange(0, LEVEL_TOLERANCE_DB, "tone", HZ, HYSTERESIS_LOW),
  }),
  row({
    id: "gate-hysteresis-return-0", device: "gate", label: "Return 0: closes 4 dB under",
    claim: "Gate §1 / §3.2 Return: \"0 dB: No hysteresis (gate closes at same level it opened)\" — opened at −10 dBFS,"
      + " a fall to −24 is attenuated to the floor (−30 here, so the closed level is measurable)",
    signal: HYSTERESIS, reference: null,
    renders: [{ label: "return 0", build: gate({ floor: MEASURABLE_FLOOR }) }],
    judge: judgeLevelChange(MEASURABLE_FLOOR, LEVEL_TOLERANCE_DB, "tone", HZ, HYSTERESIS_LOW),
  }),
  row({
    id: "gate-hold", device: "gate", label: `Hold ${HOLD_MS} ms`,
    claim: `Gate §2.2 Hold: "It ensures the gate stays open for at least the specified duration after opening" — a`
      + ` 50 ms burst at −10 dBFS, then a −40 dBFS pilot (under Threshold − Return): the pilot passes at unity until at`
      + ` least ${HOLD_MS} ms after the opening, then sits at the floor (−∞: silent under −100 dBFS from 1 s after the`
      + ` burst)`,
    signal: burstThenPilotSignal(HZ, HOLD_BURST, -40, 3), reference: null,
    renders: [{ label: `hold ${HOLD_MS}`, build: gate({ hold: HOLD_MS }) }],
    judge: judgeHoldOpen(HOLD_MS, HOLD_BURST.atSeconds, HOLD_BURST.seconds, { fromSeconds: 2.05, toSeconds: 2.95 },
      GATE_BASELINE.floor as number),
  }),
  row({
    id: "gate-hold-after-long-tone-reported", device: "gate", label: `Hold ${HOLD_MS} ms after a long tone`,
    claim: "Gate §2.2 Hold (design call): \"prevents the gate from closing during brief dips\" — how long the gate"
      + ` holds after a drop that follows a 1 s tone (hold ${HOLD_MS}) is reported`,
    expected: "reported", signal: GATE_TIMING_SIGNAL, reference: null,
    renders: [{ label: `hold ${HOLD_MS}`, build: gate({ hold: HOLD_MS }) }],
    judge: reportedLevel("gate", gateTiming),
  }),
  row({
    id: "gate-inverse", device: "gate", label: "Inverse",
    claim: "Gate §4 Inverse: \"Gate opens when signal is below threshold\" — a −10 dBFS tone is attenuated to the floor"
      + " (−30 here), a −30 dBFS tone passes at unity",
    signal: stepsSignal(HZ, [{ seconds: 2, dbfs: -10 }, { seconds: 2, dbfs: -30 }]), reference: null,
    renders: [{ label: "inverse", build: gate({ inverse: true, floor: MEASURABLE_FLOOR }) }],
    judge: judgeLevelWindows([
      { fromSeconds: 1, toSeconds: 1.95, expectedDb: MEASURABLE_FLOOR },
      { fromSeconds: 3, toSeconds: 3.95, expectedDb: 0 },
    ], LEVEL_TOLERANCE_DB),
  }),
  row({
    id: "gate-detector-reported", device: "gate", label: "Detector attack and decay",
    claim: "Gate §1 Detection Envelope: \"Instant attack\", \"10ms decay\" — reported: when the gate opens after a rise"
      + " to −10 dBFS and how long it passes at unity after the drop (hold 0, release 1)",
    expected: "reported", signal: GATE_TIMING_SIGNAL, reference: null,
    renders: [{ label: "hold 0", build: gate() }],
    judge: reportedLevel("gate", gateTiming),
  }),
];

const MAXIMIZER_DRIVE_DB = 12;
const MAXIMIZER_TRANSIENTS = transientSignal(-6, 3);

/** The output peak of the driven render, against the input's */
const drivenPeak = (reference: Float32Array[], renders: readonly Float32Array[][], ctx: AesContext) => {
  requireDrive(reference, renders[0], MAXIMIZER_DRIVE_DB, ctx.rate);
  const whole: Window = { fromSeconds: 0, toSeconds: renders[1][0].length / ctx.rate };
  const peak = Math.max(...renders[1].map(channel => peakIn(channel, whole, ctx.rate)));
  return { figure: `output peak ${fmt(peak)} dBFS (input peak +6 dBFS)`, values: { peakDbfs: num(peak) } };
};

/** Gain in dB at each crest from `fromSeconds` to `toSeconds` */
const gainTrack = (output: Float32Array, input: Float32Array, fromSeconds: number, toSeconds: number, rate: number) =>
  crestGains(output, input, Math.round(fromSeconds * rate), Math.round(toSeconds * rate))
    .map(gain => ({ seconds: gain.frame / rate, db: toDb(gain.gain) }));

const MAXIMIZER_ROWS: readonly AesRenderRow[] = [
  row({
    id: "maximizer-lookahead-ceiling", device: "maximizer", label: "Lookahead: nothing over 0 dBFS",
    claim: "Maximizer §0 / §3 Lookahead: \"prevents audio from exceeding 0 dB (with lookahead enabled)\", \"No"
      + " overshoots\" — transients peaking at +6 dBFS (a Stereo Tool at +12 in front), threshold 0; the comparison is"
      + " exact: one sample over 1.0 differs",
    signal: MAXIMIZER_TRANSIENTS, reference: null,
    renders: [
      { label: "drive only (Stereo Tool +12)", build: driveOnly(MAXIMIZER_DRIVE_DB) },
      { label: "driven, lookahead on", build: driven(MAXIMIZER_DRIVE_DB, maximizer()) },
    ],
    judge: judgeCeiling(0, MAXIMIZER_DRIVE_DB),
  }),
  row({
    id: "maximizer-no-lookahead-overshoot-reported", device: "maximizer", label: "No lookahead: overshoot",
    claim: "Maximizer §3 Lookahead: \"Disabled: ... Fast transients may briefly exceed the ceiling\" — the overshoot on"
      + " the same +6 dBFS transients is reported",
    expected: "reported", signal: MAXIMIZER_TRANSIENTS, reference: null,
    renders: [
      { label: "drive only (Stereo Tool +12)", build: driveOnly(MAXIMIZER_DRIVE_DB) },
      { label: "driven, lookahead off", build: driven(MAXIMIZER_DRIVE_DB, maximizer({ lookahead: false })) },
    ],
    judge: reportedLevel("maximizer", drivenPeak),
  }),
  row({
    id: "maximizer-threshold-boost", device: "maximizer", label: "Threshold −12: output at the ceiling",
    claim: "Maximizer §0 / §2 Threshold: \"automatically boosts the output to reach the ceiling\" — threshold −12 on a"
      + " −6 dBFS sine, the output peak at 0 dBFS (0.2 dB)",
    signal: sineSignal(HZ, -6, 3), reference: null,
    renders: [{ label: "threshold −12", build: maximizer({ threshold: -12 }) }],
    judge: judgePeakAt(0, 0.2, SETTLED),
  }),
  row({
    id: "maximizer-under-threshold-reported", device: "maximizer", label: "Under the threshold",
    claim: "Maximizer §2 Threshold (design call): a −18 dBFS sine under a −12 threshold — whether the makeup adds a"
      + " fixed 12 dB or normalises; the output peak is reported",
    expected: "reported", signal: sineSignal(HZ, -18, 3), reference: null,
    renders: [{ label: "threshold −12", build: maximizer({ threshold: -12 }) }],
    judge: reportedLevel("maximizer", (_reference, renders, ctx) => {
      const peak = Math.max(...renders[0].map(channel => peakIn(channel, SETTLED, ctx.rate)));
      return { figure: `output peak ${fmt(peak)} dBFS (input −18)`, values: { peakDbfs: num(peak) } };
    }),
  }),
  ...[true, false].map(lookahead => row({
    id: `maximizer-lag-lookahead-${lookahead ? "on" : "off"}`, device: "maximizer",
    label: `Lag, lookahead ${lookahead ? "on" : "off"}`,
    claim: lookahead
      ? "Maximizer §3 Lookahead: \"Introduces 5ms latency (automatically compensated)\" — the output's lag is 0"
        + " (an impulse at −20 dBFS, 1 s in, threshold 0)"
      : "Maximizer §3 Lookahead: \"Disabled: Zero latency\" — the output's lag is 0 (an impulse at −20 dBFS, 1 s in)",
    signal: impulseSignal(1, -20, 2), reference: null,
    renders: [{ label: `lookahead ${lookahead ? "on" : "off"}`, build: maximizer({ lookahead }) }],
    judge: judgeImpulseLag(0),
  })),
  row({
    id: "maximizer-timing-reported", device: "maximizer", label: "Attack and release",
    claim: "Maximizer §6 Technical Notes: \"Attack time: 5ms linear ramp\", \"Release time: 200ms exponential decay\" —"
      + " reported: on a sine stepping −20 → −6 → −20 dBFS (threshold −12), the time to settle after the rise and the"
      + " 1/e time of the recovery after the fall",
    expected: "reported", signal: stepsSignal(HZ, [{ seconds: 1, dbfs: -20 }, { seconds: 1, dbfs: -6 }, { seconds: 1.5, dbfs: -20 }]),
    reference: null, renders: [{ label: "threshold −12", build: maximizer({ threshold: -12 }) }],
    judge: reportedLevel("maximizer", (_reference, renders, ctx) => {
      const [output, input] = [renders[0][0], ctx.input[0]];
      const rise = gainTrack(output, input, 1, 2, ctx.rate);
      const settledRise = rise.filter(gain => gain.seconds >= 1.8).reduce((sum, gain) => sum + gain.db, 0)
        / Math.max(1, rise.filter(gain => gain.seconds >= 1.8).length);
      const settledAt = rise.find(gain => Math.abs(gain.db - settledRise) <= LEVEL_TOLERANCE_DB);
      const fall = gainTrack(output, input, 2, 3.5, ctx.rate);
      const settledFall = fall.filter(gain => gain.seconds >= 3.3).reduce((sum, gain) => sum + gain.db, 0)
        / Math.max(1, fall.filter(gain => gain.seconds >= 3.3).length);
      const start = fall[0]?.db ?? settledFall;
      const recovered = fall.find(gain => Math.abs(gain.db - settledFall) <= Math.abs(start - settledFall) / Math.E);
      const attack = settledAt === undefined ? null : (settledAt.seconds - 1) * 1000;
      const release = recovered === undefined ? null : (recovered.seconds - 2) * 1000;
      return {
        figure: `settled ${attack === null ? "never" : `${attack.toFixed(1)} ms`} after the rise; recovered to 1/e`
          + ` ${release === null ? "never" : `${release.toFixed(1)} ms`} after the fall`,
        values: { attackMs: attack, releaseOneOverEMs: release },
      };
    }),
  }),
];

export const DYNAMICS_ROWS: readonly AesRenderRow[] = [...COMPRESSOR_ROWS, ...GATE_ROWS, ...MAXIMIZER_ROWS];
