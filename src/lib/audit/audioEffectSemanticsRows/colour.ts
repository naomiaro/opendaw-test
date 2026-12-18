/**
 * Crusher, Stereo Tool, Tidal, Fold and Waveshaper rows of the audio effect semantics audit. Every prediction is the
 * manual's (packages/app/manual/public/devices/audio/{crusher,stereotool,tidal,fold,waveshaper}.md in the openDAW
 * checkout); where the manual gives no number the row is `reported`. Windows start 1 s in (past parameter smoothing);
 * where a tone is read by one bin or on a grid, the window is whole seconds so it holds whole cycles at both rates.
 *
 * What controls.ts reuses (judges, signals, builds) is exported.
 */
import { Mixing } from "@opendaw/lib-dsp";
import { EffectFactories } from "@opendaw/studio-core";
import {
  crestGains, envelopeMinima, envelopePeriod, lagFrames, meanHoldRun, onGrid, peakDb, toDb, toneDb, triangleFit,
  harmonicDb, NoFitError, type CrestGain,
} from "../audioEffectSemanticsReaders";
import {
  LevelFloorError, fmt, judge, judgeLevelChange, num, reported, requireLevel, type AesContext,
  type AesJudge, type AesStatus,
} from "../audioEffectSemanticsJudges";
import { sineSignal, stereoProbeSignal, type AesSignal } from "../audioEffectSemanticsSignals";
import type { AesRenderRow } from "../audioEffectSemanticsRows";
import { SILENT_DBFS, deviceBuild, floorAll, framesOf, type DeviceSettings, type Window } from "./common";
import { delayFractionSeconds, fractionSlug, judgeChannelsIdentical } from "./filtersDelay";

const { Crusher, StereoTool, Tidal, Fold, Waveshaper } = EffectFactories.AudioNamed;

const LEVEL_TOLERANCE_DB = 0.1;
/** Judged from 1 s (past the 20 ms smoothing and any ramp from the defaults) over one whole second */
const SECOND: Window = { fromSeconds: 1, toSeconds: 2 };
const SECONDS = 2;
/** From 1 s to the end of the render: where an "unchanged" claim is judged, past the devices' start-up smoothing */
const SETTLED: Window = { fromSeconds: 1, toSeconds: Number.POSITIVE_INFINITY };

// ---------------------------------------------------------------------------------------------------------------
// Tables and builds

/** The Tidal manual's rates (§1 Rate, its table read column by column): the schema's `rate` index order (the range
 *  row `range-tidal-rate` checks the schema's labels against it) */
export const TIDAL_FRACTIONS = [
  "1/1", "1/2", "1/3", "1/4", "3/16",
  "1/6", "1/8", "3/32", "1/12", "1/16", "3/64", "1/24",
  "1/32", "1/48", "1/64", "1/96", "1/128",
] as const;

/** Tidal §1: one cycle of the modulation lasts the fraction of a whole note at `bpm`, in seconds */
export function tidalFractionSeconds(label: string, bpm: number): number {
  if (!(TIDAL_FRACTIONS as readonly string[]).includes(label)) throw new Error(`'${label}' is not in the Tidal manual's table`);
  return delayFractionSeconds(label, bpm);
}

export const rateIndex = (label: string): number => {
  const index = (TIDAL_FRACTIONS as readonly string[]).indexOf(label);
  if (index < 0) throw new Error(`'${label}' is not in the Tidal manual's table`);
  return index;
};

/** The Waveshaper manual's six equations (§1) as the schema spells them (its `equation` field's `values`) */
export const WAVESHAPER_EQUATIONS = ["hardclip", "cubicSoft", "tanh", "sigmoid", "arctan", "asymmetric"] as const;

export const CRUSHER_BASELINE: DeviceSettings = { crush: 0, bits: 16, boost: 0, mix: 1 };
/** Neutral, with the panning law at its schema default, Linear (lib-dsp `Mixing`) */
export const STEREO_TOOL_BASELINE: DeviceSettings = {
  volume: 0, panning: 0, stereo: 0, invertL: false, invertR: false, swap: false, panningMixing: Mixing.Linear,
};
/** Depth 100 %, slope 0 (the schema's default is −25 %), symmetry 0 % (the field's 0.5: §5 "internally 0 to 1"),
 *  offsets 0, rate 1/4 */
export const TIDAL_BASELINE: DeviceSettings = {
  depth: 1, slope: 0, symmetry: 0.5, offset: 0, channelOffset: 0, rate: rateIndex("1/4"),
};
export const FOLD_BASELINE: DeviceSettings = { drive: 0, overSampling: 0, volume: 0 };
export const WAVESHAPER_BASELINE: DeviceSettings = { equation: "hardclip", inputGain: 0, outputGain: 0, mix: 1 };

export const crusher = deviceBuild(Crusher, CRUSHER_BASELINE);
export const stereoTool = deviceBuild(StereoTool, STEREO_TOOL_BASELINE);
export const tidal = deviceBuild(Tidal, TIDAL_BASELINE);
export const fold = deviceBuild(Fold, FOLD_BASELINE);
export const waveshaper = deviceBuild(Waveshaper, WAVESHAPER_BASELINE);

// ---------------------------------------------------------------------------------------------------------------
// Judges

const requireRender = (renders: readonly Float32Array[][], index: number): Float32Array[] => {
  const render = renders[index];
  if (render === undefined) throw new Error(`render ${index} is missing`);
  return render;
};

/** Crusher §5 "round(sample × (2^bits − 1)) / (2^bits − 1)": every sample of render 0 on that grid (1e-6) */
export function judgeOnGrid(bits: number, window: Window = SECOND, tolerance = 1e-6): AesJudge {
  const steps = 2 ** bits - 1;
  return judge("grid", (reference, renders, ctx) => {
    floorAll(reference, window, ctx.rate, "reference");
    floorAll(requireRender(renders, 0), window, ctx.rate, "render 0");
    const read = renders[0].map(channel => onGrid(channel, ...framesOf(window, ctx.rate, channel.length), steps, tolerance));
    const worst = read.reduce((a, b) => (b.worst > a.worst ? b : a));
    return {
      status: read.every(entry => entry.onGrid) ? "as-claimed" : "differs",
      figure: `largest distance from the ${bits}-bit grid (1/${steps}) ${worst.worst.toExponential(2)} (tolerance`
        + ` ${tolerance.toExponential(0)}); ${worst.distinct} distinct values`,
      values: { worst: worst.worst, distinct: worst.distinct, steps, tolerance },
    };
  });
}

/** Render 0's mean sample-and-hold run is `expected(rate)` frames, within `share` of it, every channel */
function judgeMeanHold(expected: (rate: number) => number, share: number, what: string, window: Window): AesJudge {
  return judge("custom", (reference, renders, ctx) => {
    floorAll(reference, window, ctx.rate, "reference");
    floorAll(requireRender(renders, 0), window, ctx.rate, "render 0");
    const target = expected(ctx.rate);
    const runs = renders[0].map(channel => meanHoldRun(channel, ...framesOf(window, ctx.rate, channel.length)));
    const worst = runs.reduce((a, b) => (Math.abs(b - target) > Math.abs(a - target) ? b : a));
    return {
      status: Math.abs(worst / target - 1) <= share ? "as-claimed" : "differs",
      figure: `mean hold ${worst.toFixed(1)} frames (${what}: ${target.toFixed(1)} ± ${share * 100} %)`,
      values: { meanHoldFrames: worst, expectedFrames: target, share },
    };
  });
}

/**
 * Renders [wet (mix 1), blend]: the blend is `dry × reference + (1 − dry) × wet`, sample for sample (`tolerance`).
 * A wet render that does not differ from the dry cannot show a blend: it throws.
 */
function judgeBlend(dry: number, tolerance: number, window: Window = SECOND): AesJudge {
  return judge("custom", (reference, renders, ctx) => {
    floorAll(reference, window, ctx.rate, "reference");
    const wet = requireRender(renders, 0);
    const blend = requireRender(renders, 1);
    floorAll(wet, window, ctx.rate, "wet render");
    floorAll(blend, window, ctx.rate, "blend render");
    const [from, to] = framesOf(window, ctx.rate, reference[0].length);
    let apart = 0;
    let worst = 0;
    reference.forEach((channel, c) => {
      for (let i = from; i < to; i++) {
        apart = Math.max(apart, Math.abs(wet[c][i] - channel[i]));
        worst = Math.max(worst, Math.abs(blend[c][i] - (dry * channel[i] + (1 - dry) * wet[c][i])));
      }
    });
    if (!(apart > 100 * tolerance)) {
      throw new Error(`the wet render is within ${apart.toExponential(2)} of the dry: a blend cannot be told apart`);
    }
    return {
      status: worst <= tolerance ? "as-claimed" : "differs",
      figure: `max |blend − (${dry} dry + ${1 - dry} wet)| ${worst.toExponential(2)} (tolerance ${tolerance.toExponential(0)});`
        + ` wet and dry up to ${apart.toExponential(2)} apart`,
      values: { maxAbs: worst, tolerance, wetDryApart: apart },
    };
  });
}

/** Render 0 is `expected(reference)` sample for sample within `tolerance` (0 = exactly), every channel */
function judgeMapped(
  expected: (reference: readonly Float32Array[]) => Float32Array[], tolerance: number, what: string, window: Window,
): AesJudge {
  return judge("sample-exact", (reference, renders, ctx) => {
    floorAll(reference, window, ctx.rate, "reference");
    floorAll(requireRender(renders, 0), window, ctx.rate, "render 0");
    const target = expected(reference);
    const [from, to] = framesOf(window, ctx.rate, reference[0].length);
    let worst = 0;
    let firstFrame: number | null = null;
    target.forEach((channel, c) => {
      for (let i = from; i < to; i++) {
        const diff = Math.abs(renders[0][c][i] - channel[i]);
        if (!(diff <= tolerance) && firstFrame === null) firstFrame = i;
        worst = Number.isNaN(diff) ? Number.NaN : Math.max(worst, diff);
      }
    });
    return {
      status: firstFrame === null ? "as-claimed" : "differs",
      figure: firstFrame === null ? `${what} (max |diff| ${worst.toExponential(2)})`
        : `not ${what}: from frame ${firstFrame}, max |diff| ${worst.toExponential(2)} (tolerance ${tolerance})`,
      values: { firstDiffFrame: firstFrame, maxAbs: num(worst), tolerance },
    };
  });
}

/**
 * Render 0 is the reference exactly over `window` (a settled window: a device's gain smoothing starts from its own
 * initial state at frame 0, a transition the claim does not measure). The first frame that differs before the window,
 * if any, is shown without failing the row.
 */
function judgeUnchanged(window: Window = SETTLED): AesJudge {
  return judge("sample-exact", (reference, renders, ctx) => {
    floorAll(reference, window, ctx.rate, "reference");
    const render = requireRender(renders, 0);
    floorAll(render, window, ctx.rate, "render 0");
    const [from, to] = framesOf(window, ctx.rate, reference[0].length);
    const firstDiff = (start: number, end: number): number | null => {
      for (let i = start; i < end; i++) if (reference.some((channel, c) => render[c][i] !== channel[i])) return i;
      return null;
    };
    const startup = firstDiff(0, from);
    const settled = firstDiff(from, to);
    let worst = 0;
    reference.forEach((channel, c) => {
      for (let i = from; i < to; i++) worst = Math.max(worst, Math.abs(render[c][i] - channel[i]));
    });
    const before = startup === null ? "" : `; differs before 1 s from frame ${startup} (start-up, not judged)`;
    return {
      status: settled === null ? "as-claimed" : "differs",
      figure: (settled === null ? `bit-identical from ${window.fromSeconds} s`
        : `differs from frame ${settled}, max |diff| ${worst.toExponential(2)}`) + before,
      values: { firstDiffFrame: settled, maxAbs: num(worst), startupDiffFrame: startup },
    };
  });
}

/** Stereo Tool §4 "−100%: Full mono (left and right summed to center)": render 0's L = R exactly, a multiple of
 *  L + R of the reference (relative residual `tolerance`); the multiple is reported */
function judgeSummedMono(tolerance: number, window: Window): AesJudge {
  return judge("custom", (reference, renders, ctx) => {
    floorAll(reference, window, ctx.rate, "reference");
    const [left, right] = requireRender(renders, 0);
    floorAll([left, right], window, ctx.rate, "render 0");
    const [from, to] = framesOf(window, ctx.rate, left.length);
    let unequal = 0;
    let dot = 0;
    let square = 0;
    let power = 0;
    for (let i = from; i < to; i++) {
      if (left[i] !== right[i]) unequal++;
      const sum = reference[0][i] + reference[1][i];
      dot += left[i] * sum;
      square += sum * sum;
      power += left[i] * left[i];
    }
    const gain = dot / square;
    let residual = 0;
    for (let i = from; i < to; i++) residual += (left[i] - gain * (reference[0][i] + reference[1][i])) ** 2;
    const relative = Math.sqrt(residual / power);
    return {
      status: unequal === 0 && relative <= tolerance ? "as-claimed" : "differs",
      figure: `${unequal === 0 ? "L = R" : `L ≠ R on ${unequal} frames`}; L = ${gain.toFixed(6)} × (L + R) of the input`
        + ` (${fmt(toDb(Math.abs(gain)))} dB), residual ${relative.toExponential(2)} (tolerance ${tolerance.toExponential(0)})`,
      values: { unequalFrames: unequal, gain: num(gain), residual: num(relative), tolerance },
    };
  });
}

/** In every render the `silent` channel stays under SILENT_DBFS while the other carries signal */
function judgeChannelSilent(silent: 0 | 1, window: Window): AesJudge {
  return judge("custom", (reference, renders, ctx) => {
    floorAll(reference, window, ctx.rate, "reference");
    if (renders.length === 0) throw new Error("no render");
    const peaks = renders.map((render, index) => {
      const [from, to] = framesOf(window, ctx.rate, render[0].length);
      requireLevel(render[1 - silent], from, to, `render ${index}, channel ${1 - silent}`);
      return peakDb(render[silent], from, to);
    });
    const loudest = Math.max(...peaks);
    return {
      status: loudest < SILENT_DBFS ? "as-claimed" : "differs",
      figure: `${silent === 0 ? "left" : "right"} channel peak ${peaks.map(fmt).join(" / ")} dBFS (silent: under`
        + ` ${SILENT_DBFS}); the other carries signal`,
      values: { silentPeakDbfs: num(loudest), silentDbfs: SILENT_DBFS },
    };
  });
}

/** The crest gains of channel `c` of `render` against the reference over `window` */
const gainsOf = (render: readonly Float32Array[], reference: readonly Float32Array[], c: number, window: Window, rate: number):
  CrestGain[] => crestGains(render[c], reference[c], ...framesOf(window, rate, reference[c].length));

/** Tidal §4 "100%: ... signal drops to silence at wave troughs": the lowest crest gain of render 0 under `boundDb` */
function judgeTroughBelow(boundDb: number, window: Window): AesJudge {
  return judge("level", (reference, renders, ctx) => {
    floorAll(reference, window, ctx.rate, "reference");
    floorAll(requireRender(renders, 0), window, ctx.rate, "render 0");
    const troughs = renders[0].map((_, c) => toDb(Math.min(...gainsOf(renders[0], reference, c, window, ctx.rate).map(g => g.gain))));
    const worst = Math.max(...troughs);
    return {
      status: worst < boundDb ? "as-claimed" : "differs",
      figure: `trough gain ${fmt(worst)} dB (expected under ${boundDb} dB)`,
      values: { troughDb: num(worst), boundDb },
    };
  });
}

/** Tidal §1: render 0's gain envelope repeats every `label` at `bpm` (`share`), every channel; a render at another
 *  tempo throws */
export function judgeTidalPeriod(label: string, bpm: number, share = 0.01, window?: Window): AesJudge {
  return judge("period", (reference, renders, ctx) => {
    if (ctx.bpm !== bpm) throw new Error(`the row is judged at ${bpm} bpm, the render ran at ${ctx.bpm} bpm`);
    const judged = window ?? { fromSeconds: 1, toSeconds: reference[0].length / ctx.rate };
    floorAll(reference, judged, ctx.rate, "reference");
    floorAll(requireRender(renders, 0), judged, ctx.rate, "render 0");
    const expected = tidalFractionSeconds(label, bpm) * ctx.rate;
    const periods = renders[0].map((_, c) => envelopePeriod(gainsOf(renders[0], reference, c, judged, ctx.rate)));
    const worst = periods.reduce((a, b) => (Math.abs(b - expected) > Math.abs(a - expected) ? b : a));
    return {
      status: Math.abs(worst / expected - 1) <= share ? "as-claimed" : "differs",
      figure: `envelope period ${((worst / ctx.rate) * 1000).toFixed(2)} ms (${label} at ${bpm} bpm:`
        + ` ${((expected / ctx.rate) * 1000).toFixed(2)} ms ± ${share * 100} %)`,
      values: { periodFrames: worst, expectedFrames: expected, share },
    };
  });
}

/** Tidal §2 "0%: Linear ramps" and §5 "0%: Equal rise and fall times": |rise − fall| within `share` of the period and
 *  a straight-line residual under `residual` of the swing, every channel */
function judgeTriangle(share: number, residual: number, window: Window): AesJudge {
  return judge("custom", (reference, renders, ctx) => {
    floorAll(reference, window, ctx.rate, "reference");
    floorAll(requireRender(renders, 0), window, ctx.rate, "render 0");
    const fits = renders[0].map((_, c) => triangleFit(gainsOf(renders[0], reference, c, window, ctx.rate)));
    const read = fits.map((fit, c) => ({
      c, fit, skew: Math.abs(fit.riseFrames - fit.fallFrames) / (fit.riseFrames + fit.fallFrames),
    }));
    // The channel furthest past its bounds (as a share of each bound) is the one shown and judged
    const excess = (entry: (typeof read)[number]) => Math.max(entry.skew / share, entry.fit.residual / residual);
    const worst = read.reduce((a, b) => (excess(b) > excess(a) ? b : a));
    const ms = (frames: number) => ((frames / ctx.rate) * 1000).toFixed(1);
    return {
      status: read.every(entry => entry.skew <= share && entry.fit.residual <= residual) ? "as-claimed" : "differs",
      figure: `${worst.c === 0 ? "left" : "right"}: rise ${ms(worst.fit.riseFrames)} ms, fall ${ms(worst.fit.fallFrames)}`
        + ` ms: |rise − fall| ${(worst.skew * 100).toFixed(2)} % of the period (≤ ${share * 100} %); residual`
        + ` ${(worst.fit.residual * 100).toFixed(2)} % of the swing (≤ ${residual * 100} %)`,
      values: { skewShare: worst.skew, residualShare: worst.fit.residual, share, residual, channel: worst.c },
    };
  });
}

/**
 * Where `b`'s troughs sit in `a`'s cycle, as a share of the period: the circular mean over `b`'s troughs of the
 * distance from the latest trough of `a` at or before it (so troughs either side of a cycle boundary agree).
 */
const troughShift = (a: readonly CrestGain[], b: readonly CrestGain[]): number => {
  const period = envelopePeriod(a);
  const from = envelopeMinima(a);
  let sin = 0;
  let cos = 0;
  for (const frame of envelopeMinima(b)) {
    const before = from.filter(at => at <= frame);
    if (before.length === 0) continue;
    const angle = (2 * Math.PI * (frame - before[before.length - 1])) / period;
    sin += Math.sin(angle);
    cos += Math.cos(angle);
  }
  if (sin === 0 && cos === 0) throw new Error("no trough of the second envelope follows one of the first");
  return ((Math.atan2(sin, cos) / (2 * Math.PI)) % 1 + 1) % 1;
};

/**
 * The gain envelope of `b` ([render, channel]) shifted against `a`'s by `expected` of a period (`share`), judged by
 * magnitude; `direction` reports which way (+1: `b` later, −1: earlier, 0: half a period, either)
 */
function judgeEnvelopeShift(
  a: readonly [number, 0 | 1], b: readonly [number, 0 | 1], expected: number, share: number, window: Window,
): AesJudge {
  return judge("custom", (reference, renders, ctx) => {
    floorAll(reference, window, ctx.rate, "reference");
    const [ra, rb] = [requireRender(renders, a[0]), requireRender(renders, b[0])];
    floorAll([ra[a[1]]], window, ctx.rate, `render ${a[0]} channel ${a[1]}`);
    floorAll([rb[b[1]]], window, ctx.rate, `render ${b[0]} channel ${b[1]}`);
    const shift = troughShift(gainsOf(ra, reference, a[1], window, ctx.rate), gainsOf(rb, reference, b[1], window, ctx.rate));
    const magnitude = Math.min(shift, 1 - shift);
    const direction = Math.abs(shift - 0.5) < share ? 0 : shift < 0.5 ? 1 : -1;
    return {
      status: Math.abs(magnitude - expected) <= share ? "as-claimed" : "differs",
      figure: `shifted ${(magnitude * 100).toFixed(2)} % of a period (expected ${expected * 100} ± ${share * 100} %),`
        + ` ${direction === 0 ? "half a period" : direction > 0 ? "later" : "earlier"}`,
      values: { shiftShare: magnitude, expectedShare: expected, share, direction },
    };
  });
}

/**
 * Fold §5 "signal folds back at ±1.0 boundaries instead of clipping", renders [the device undriven, driven]: no
 * sample of the driven render past `ceiling`, and at the input's crests — read through the device's latency, measured
 * on the undriven render (within a quarter period of `hz`) — its magnitude under `crestMax` (a clipper reads 1 there)
 */
function judgeFoldBack(hz: number, crestMax: number, ceiling: number, window: Window): AesJudge {
  return judge("custom", (reference, renders, ctx) => {
    floorAll(reference, window, ctx.rate, "reference");
    const undriven = requireRender(renders, 0);
    const driven = requireRender(renders, 1);
    floorAll(undriven, window, ctx.rate, "undriven render");
    floorAll(driven, window, ctx.rate, "driven render");
    const [from, to] = framesOf(window, ctx.rate, reference[0].length);
    const maxLag = Math.floor(ctx.rate / hz / 4);
    const read = reference.map((channel, c) => {
      const { lag, score } = lagFrames(channel, undriven[c], Math.round((from + to) / 2), maxLag, ctx.rate);
      if (!(score >= 0.9)) throw new Error(`channel ${c}: the undriven render matches the input with score ${score.toFixed(3)}`);
      const crests = crestGains(channel, channel, from, to - Math.abs(lag)).map(crest => crest.frame);
      const atCrest = Math.max(...crests.map(frame => Math.abs(driven[c][frame + lag])));
      return { lag, atCrest, peak: Math.pow(10, peakDb(driven[c], from, to) / 20) };
    });
    const atCrest = Math.max(...read.map(entry => entry.atCrest));
    const peak = Math.max(...read.map(entry => entry.peak));
    return {
      status: atCrest < crestMax && peak <= ceiling ? "as-claimed" : "differs",
      figure: `output at the input's crests up to ${atCrest.toFixed(4)} (expected under ${crestMax}); peak`
        + ` ${peak.toFixed(4)} (ceiling ${ceiling}); latency ${read.map(entry => entry.lag).join(" / ")} frames`,
      values: { atCrest, crestMax, peak, ceiling, lagFrames: read[0].lag },
    };
  });
}

/** Level of harmonic `n` of `hz` in render 0 against the fundamental: under or over `boundDb`, every channel */
export function judgeHarmonic(n: number, boundDb: number, side: "below" | "above", hz: number, window: Window = SECOND):
  AesJudge {
  return judge("harmonic", (reference, renders, ctx) => {
    floorAll(reference, window, ctx.rate, "reference");
    floorAll(requireRender(renders, 0), window, ctx.rate, "render 0");
    const levels = renders[0].map(channel => harmonicDb(channel, ...framesOf(window, ctx.rate, channel.length), hz, n, ctx.rate));
    const worst = side === "below" ? Math.max(...levels) : Math.min(...levels);
    const ok = side === "below" ? worst < boundDb : worst > boundDb;
    return {
      status: ok ? "as-claimed" : "differs",
      figure: `harmonic ${n} at ${fmt(worst)} dB against the fundamental (expected ${side === "below" ? "under" : "over"}`
        + ` ${boundDb} dB)`,
      values: { harmonicDb: num(worst), boundDb },
    };
  });
}

/** Render 0's largest sample is +`at` and its smallest −`at` (`tolerance`), every channel */
function judgePeaksAt(at: number, tolerance: number, window: Window): AesJudge {
  return judge("level", (reference, renders, ctx) => {
    floorAll(reference, window, ctx.rate, "reference");
    floorAll(requireRender(renders, 0), window, ctx.rate, "render 0");
    const [from, to] = framesOf(window, ctx.rate, reference[0].length);
    const extremes = renders[0].flatMap(channel => {
      let high = -Infinity;
      let low = Infinity;
      for (let i = from; i < to; i++) {
        high = Math.max(high, channel[i]);
        low = Math.min(low, channel[i]);
      }
      return [high, -low];
    });
    const worst = extremes.reduce((a, b) => (Math.abs(b - at) > Math.abs(a - at) ? b : a));
    return {
      status: Math.abs(worst - at) <= tolerance ? "as-claimed" : "differs",
      figure: `peaks ${extremes.map(value => value.toFixed(7)).join(" / ")} (expected ±${at}, tolerance ${tolerance.toExponential(0)})`,
      values: { peak: worst, expected: at, tolerance },
    };
  });
}

/** Waveshaper §1 Asymmetric "negative side stays linear": render 0 equals the reference wherever that is negative */
function judgeNegativeHalfLinear(tolerance: number, window: Window): AesJudge {
  return judge("custom", (reference, renders, ctx) => {
    floorAll(reference, window, ctx.rate, "reference");
    floorAll(requireRender(renders, 0), window, ctx.rate, "render 0");
    const [from, to] = framesOf(window, ctx.rate, reference[0].length);
    let worst = 0;
    let negative = 0;
    reference.forEach((channel, c) => {
      for (let i = from; i < to; i++) {
        if (channel[i] >= 0) continue;
        negative++;
        worst = Math.max(worst, Math.abs(renders[0][c][i] - channel[i]));
      }
    });
    if (negative === 0) throw new LevelFloorError("the reference has no negative half-cycle in the window");
    return {
      status: worst <= tolerance ? "as-claimed" : "differs",
      figure: `negative half-cycles: max |out − in| ${worst.toExponential(2)} (tolerance ${tolerance.toExponential(0)})`,
      values: { maxAbs: num(worst), tolerance },
    };
  });
}

// ---------------------------------------------------------------------------------------------------------------
// Rows

const row = (spec: Omit<AesRenderRow, "kind" | "expected"> & { expected?: AesStatus }): AesRenderRow =>
  ({ kind: "render", expected: "as-claimed", ...spec });

/** A reported judge whose reference and renders must all carry signal over `window` */
const reportedOver = (window: Window, read: (reference: Float32Array[], renders: readonly Float32Array[][], ctx: AesContext) =>
  { figure: string; values: Record<string, number | null> }): AesJudge =>
  reported((reference, renders, ctx) => {
    floorAll(reference, window, ctx.rate, "reference");
    renders.forEach((render, index) => floorAll(render, window, ctx.rate, `render ${index}`));
    return read(reference, renders, ctx);
  });

// Crusher ------------------------------------------------------------------------------------------------------

/** 997 Hz: not a multiple of any internal rate, so no hold lines up with the tone; whole seconds hold whole cycles */
export const CRUSHER_HZ = 997;
export const NEAR_FULL = sineSignal(CRUSHER_HZ, -1, SECONDS);
const CRUSHER_MID = sineSignal(CRUSHER_HZ, -6, SECONDS);
const CRUSH_WINDOW: Window = { fromSeconds: 1, toSeconds: 3 };
/** Crusher §2: the levels the manual names per bit depth */
const MANUAL_LEVELS: Readonly<Record<number, number>> = { 1: 3, 4: 31, 8: 511, 16: 131_071 };
const BITS = [1, 4, 8, 16] as const;

const CRUSHER_ROWS: readonly AesRenderRow[] = [
  row({
    id: "crusher-mix-0", device: "crusher", label: "Mix 0 %: dry only",
    claim: "Crusher §4 Mix: \"0%: Dry signal only\" — mix 0 at 4 bits, crush 50 %: the output is the input bit for bit",
    signal: CRUSHER_MID, reference: null, renders: [{ label: "mix 0", build: crusher({ mix: 0, bits: 4, crush: 0.5 }) }],
    judge: judgeUnchanged(),
  }),
  ...BITS.map(bits => row({
    id: `crusher-bits-${bits}-grid`, device: "crusher", label: `Bits ${bits}: on the grid`,
    claim: `Crusher §5 Technical Notes: "Quantization formula: round(sample × (2^bits - 1)) / (2^bits - 1)" — bits`
      + ` ${bits}, crush 0, a −1 dBFS ${CRUSHER_HZ} Hz sine: every sample on k/${2 ** bits - 1} (1e-6)`,
    signal: NEAR_FULL, reference: null, renders: [{ label: `bits ${bits}`, build: crusher({ bits }) }],
    judge: judgeOnGrid(bits),
  })),
  row({
    id: "crusher-bits-levels-reported", device: "crusher", label: "Distinct levels per bit depth",
    claim: "Crusher §2 Bits: \"16 bits ... (131,071 quantization levels)\", \"8 bits ... (511 levels)\", \"4 bits ... (31"
      + " levels)\", \"1 bit ... (3 levels: -1, 0 and 1)\" (design call) — the distinct values on a −1 dBFS sine are reported (a"
      + " sine under full scale does not reach the outer levels)",
    expected: "reported", signal: NEAR_FULL, reference: null,
    renders: BITS.map(bits => ({ label: `bits ${bits}`, build: crusher({ bits }) })),
    judge: reportedOver(SECOND, (_reference, renders, ctx) => {
      const counts = BITS.map((bits, index) => {
        const channel = renders[index][0];
        return onGrid(channel, ...framesOf(SECOND, ctx.rate, channel.length), 2 ** bits - 1, Infinity).distinct;
      });
      return {
        figure: BITS.map((bits, index) => `${bits} bit${bits === 1 ? "" : "s"}: ${counts[index]} (manual ${MANUAL_LEVELS[bits]})`).join("; "),
        values: Object.fromEntries(BITS.flatMap((bits, index) =>
          [[`bits${bits}Distinct`, counts[index]], [`bits${bits}Manual`, MANUAL_LEVELS[bits]]])),
      };
    }),
  }),
  row({
    id: "crusher-boost-12", device: "crusher", label: "Boost +12 dB: output +6 dB",
    claim: "Crusher §3 Boost: \"A post-gain of negative half the boost value is applied after processing (e.g., +12 dB"
      + " boost results in -6 dB post-gain)\" — boost +12 at 16 bits, crush 0, a −30 dBFS sine: the output 6 dB up"
      + " (0.1 dB)",
    signal: sineSignal(CRUSHER_HZ, -30, SECONDS), reference: null, renders: [{ label: "boost 12", build: crusher({ boost: 12 }) }],
    judge: judgeLevelChange(6, LEVEL_TOLERANCE_DB, "tone", CRUSHER_HZ, SECOND),
  }),
  row({
    id: "crusher-crush-100-hold", device: "crusher", label: "Crush 100 %: 20 Hz",
    claim: "Crusher §1 Crush: \"100%: Maximum reduction (down to 20 Hz effective sample rate)\" — crush 100 %, bits 16:"
      + " the mean sample-and-hold run is rate / 20 frames (5 %)",
    signal: sineSignal(CRUSHER_HZ, -6, 3.25), reference: null, renders: [{ label: "crush 1", build: crusher({ crush: 1 }) }],
    judge: judgeMeanHold(rate => rate / 20, 0.05, "rate / 20", CRUSH_WINDOW),
  }),
  row({
    id: "crusher-crush-50-hold", device: "crusher", label: "Crush 50 %: exponential midpoint",
    claim: "Crusher §1 Crush: \"The effective sample rate scales exponentially from Nyquist ... down to 20 Hz\" — crush"
      + " 50 %, bits 16: the mean sample-and-hold run is rate / sqrt(nyquist × 20) frames (10 %)",
    signal: CRUSHER_MID, reference: null, renders: [{ label: "crush 0.5", build: crusher({ crush: 0.5 }) }],
    judge: judgeMeanHold(rate => rate / Math.sqrt((rate / 2) * 20), 0.1, "rate / sqrt(nyquist × 20)", SECOND),
  }),
  row({
    id: "crusher-mix-50-linear", device: "crusher", label: "Mix 50 %: linear blend",
    claim: "Crusher §4 Mix: \"Range: 0% to 100% (linear)\", \"50%: Equal blend of clean and crushed\" — at 4 bits, mix"
      + " 50 % is 0.5 × dry + 0.5 × the mix-100 % render, sample for sample (1e-5)",
    signal: CRUSHER_MID, reference: null,
    renders: [
      { label: "mix 1 (wet)", build: crusher({ bits: 4 }) },
      { label: "mix 0.5", build: crusher({ bits: 4, mix: 0.5 }) },
    ],
    judge: judgeBlend(0.5, 1e-5),
  }),
];

// Stereo Tool --------------------------------------------------------------------------------------------------

const PROBE = stereoProbeSignal(SECONDS);
const PAN_LAWS = [["linear", Mixing.Linear, "Linear"], ["equalPower", Mixing.EqualPower, "Equal Power"]] as const;
const PAN_POSITIONS = [["Left50", -0.5, "−50 %"], ["Centre", 0, "0 %"], ["Right50", 0.5, "+50 %"]] as const;
/** The probe's tone per channel: L 440 Hz, R 1 kHz */
const PROBE_HZ = [440, 1000] as const;

/** The side and mid levels of render 0 against the reference, in dB */
const midSide = (reference: readonly Float32Array[], render: readonly Float32Array[], window: Window, rate: number) => {
  const [from, to] = framesOf(window, rate, reference[0].length);
  const rms = (channels: readonly Float32Array[], sign: 1 | -1): number => {
    let sum = 0;
    for (let i = from; i < to; i++) sum += (0.5 * (channels[0][i] + sign * channels[1][i])) ** 2;
    return Math.sqrt(sum / (to - from));
  };
  return { midDb: toDb(rms(render, 1) / rms(reference, 1)), sideDb: toDb(rms(render, -1) / rms(reference, -1)) };
};

const STEREO_TOOL_ROWS: readonly AesRenderRow[] = [
  row({
    id: "stereo-tool-volume-minus-6", device: "stereo-tool", label: "Volume −6 dB",
    claim: "Stereo Tool §1 Volume: \"Output gain control\" — volume −6 dB: both channels 6 dB down (0.1 dB)",
    signal: PROBE, reference: null, renders: [{ label: "volume −6", build: stereoTool({ volume: -6 }) }],
    judge: judgeLevelChange(-6, LEVEL_TOLERANCE_DB, "peak", undefined, SECOND),
  }),
  row({
    id: "stereo-tool-neutral", device: "stereo-tool", label: "All neutral: unchanged",
    claim: "Stereo Tool §3 Panning \"center at 0%\" and §4 Stereo \"0%: Original stereo width unchanged\" — volume 0,"
      + " pan 0, width 0, no invert or swap: the output is the input bit for bit",
    signal: PROBE, reference: null, renders: [{ label: "neutral", build: stereoTool() }],
    judge: judgeUnchanged(),
  }),
  row({
    id: "stereo-tool-invert-left", device: "stereo-tool", label: "L−: left negated",
    claim: "Stereo Tool §5.1 L- (Invert Left): \"Inverts the phase of the left channel (multiplies by -1)\" — the left"
      + " exactly negated, the right untouched",
    signal: PROBE, reference: null, renders: [{ label: "invert L", build: stereoTool({ invertL: true }) }],
    judge: judgeMapped(([left, right]) => [left.map(v => -v), right.slice()], 0, "L negated, R unchanged", SETTLED),
  }),
  row({
    id: "stereo-tool-invert-right", device: "stereo-tool", label: "R−: right negated",
    claim: "Stereo Tool §5.2 R- (Invert Right): \"Inverts the phase of the right channel\" — the right exactly negated,"
      + " the left untouched",
    signal: PROBE, reference: null, renders: [{ label: "invert R", build: stereoTool({ invertR: true }) }],
    judge: judgeMapped(([left, right]) => [left.slice(), right.map(v => -v)], 0, "R negated, L unchanged", SETTLED),
  }),
  row({
    id: "stereo-tool-swap", device: "stereo-tool", label: "LR: channels swapped",
    claim: "Stereo Tool §5.3 LR (Swap): \"Swaps left and right channels\" — the output's left is the input's right and"
      + " the other way, exactly",
    signal: PROBE, reference: null, renders: [{ label: "swap", build: stereoTool({ swap: true }) }],
    judge: judgeMapped(([left, right]) => [right.slice(), left.slice()], 0, "channels exchanged", SETTLED),
  }),
  row({
    id: "stereo-tool-width-minus-100", device: "stereo-tool", label: "Width −100 %: summed mono",
    claim: "Stereo Tool §4 Stereo: \"-100%: Full mono (left and right summed to center)\" — L = R exactly, a multiple of"
      + " L + R (relative residual 1e-5); the multiple is reported",
    signal: PROBE, reference: null, renders: [{ label: "width −1", build: stereoTool({ stereo: -1 }) }],
    judge: judgeSummedMono(1e-5, SECOND),
  }),
  row({
    id: "stereo-tool-width-plus-100-reported", device: "stereo-tool", label: "Width +100 %",
    claim: "Stereo Tool §4 Stereo: \"+100%: Maximum width enhancement\" — no figure: the side (L − R)/2 and mid levels"
      + " against the input are reported",
    expected: "reported", signal: PROBE, reference: null, renders: [{ label: "width +1", build: stereoTool({ stereo: 1 }) }],
    judge: reportedOver(SECOND, (reference, renders, ctx) => {
      const { midDb, sideDb } = midSide(reference, renders[0], SECOND, ctx.rate);
      return { figure: `side ${fmt(sideDb)} dB, mid ${fmt(midDb)} dB against the input`, values: { sideDb: num(sideDb), midDb: num(midDb) } };
    }),
  }),
  row({
    id: "stereo-tool-pan-right-silent-left", device: "stereo-tool", label: "Pan +100 %: left silent",
    claim: "Stereo Tool §3 Panning: \"+100% (full right)\" — pan +100 % with either law (Linear, Equal Power): the left"
      + " channel silent (under −100 dBFS), the right not",
    signal: PROBE, reference: null,
    renders: PAN_LAWS.map(([, law, name]) => ({ label: `pan +1, ${name}`, build: stereoTool({ panning: 1, panningMixing: law }) })),
    judge: judgeChannelSilent(0, SECOND),
  }),
  row({
    id: "stereo-tool-pan-law-reported", device: "stereo-tool", label: "Pan laws at −50, 0 and +50 %",
    claim: "Stereo Tool §3 Panning modes: \"Linear: Simple gain-based panning\", \"Equal Power: ... sine/cosine curves\""
      + " — no figure: each channel's gain at its own tone is reported per law at −50 %, 0 % and +50 %",
    expected: "reported", signal: PROBE, reference: null,
    renders: PAN_LAWS.flatMap(([, law, name]) => PAN_POSITIONS.map(([, panning, shown]) =>
      ({ label: `${name}, pan ${shown}`, build: stereoTool({ panning, panningMixing: law }) }))),
    judge: reportedOver(SECOND, (reference, renders, ctx) => {
      const [from, to] = framesOf(SECOND, ctx.rate, reference[0].length);
      const gains = PAN_LAWS.flatMap(([key], l) => PAN_POSITIONS.map(([position], p) => {
        const render = renders[l * PAN_POSITIONS.length + p];
        const [left, right] = [0, 1].map(c =>
          toneDb(render[c], from, to, PROBE_HZ[c], ctx.rate) - toneDb(reference[c], from, to, PROBE_HZ[c], ctx.rate));
        return { key: `${key}${position}`, left, right };
      }));
      return {
        figure: gains.map(gain => `${gain.key} L ${fmt(gain.left)} / R ${fmt(gain.right)} dB`).join("; "),
        values: Object.fromEntries(gains.flatMap(gain => [[`${gain.key}LeftDb`, num(gain.left)], [`${gain.key}RightDb`, num(gain.right)]])),
      };
    }),
  }),
];

// Tidal --------------------------------------------------------------------------------------------------------

const TIDAL_HZ = 1000;
export const tidalSine = (seconds: number): AesSignal => sineSignal(TIDAL_HZ, -6, seconds);
/** The shape and offset rows run at 1/8 (250 ms at 120 bpm): four periods in the judged second */
const SHAPE_RATE = "1/8";
const TIDAL_SHAPE = tidalSine(SECONDS);
const TIDAL_WINDOW = SECOND;
const shaped = (settings: DeviceSettings = {}) => tidal({ rate: rateIndex(SHAPE_RATE), ...settings });
/** A spread of the table, in its order, at 120 bpm */
const RATE_ROWS = ["1/2", "3/16", "1/12", "3/64", "1/32", "1/128"] as const;
const SLOW_BPM = 90;
const SLOW_FRACTION = "1/4";
/** Three and a half periods (two whole troughs inside) after the first second, 1.5 s at least, in half seconds */
export const rateSeconds = (label: string, bpm: number): number =>
  1 + Math.ceil(Math.max(1.5, 3.5 * tidalFractionSeconds(label, bpm)) * 2) / 2;
const SHAPES = [
  ["slopeMinus50", { slope: -0.5 }, "slope −50 %"], ["slopePlus50", { slope: 0.5 }, "slope +50 %"],
  ["symmetryMinus50", { symmetry: 0.25 }, "symmetry −50 %"], ["symmetryPlus50", { symmetry: 0.75 }, "symmetry +50 %"],
] as const;

const rateRow = (label: string, bpm: number): AesRenderRow => row({
  id: `tidal-rate-${fractionSlug(label)}${bpm === 120 ? "" : `-${bpm}bpm`}`, device: "tidal",
  label: `Rate ${label} at ${bpm} bpm`, ...(bpm === 120 ? {} : { bpm }),
  claim: `Tidal §1 Rate${bpm === 120 ? "" : " with §8 \"Tempo-synced via PPQN\""}: "Modulation rate as a tempo-synced`
    + ` fraction" — ${label} at ${bpm} bpm: the gain envelope repeats every`
    + ` ${(tidalFractionSeconds(label, bpm) * 1000).toFixed(2)} ms (1 %)`,
  signal: tidalSine(rateSeconds(label, bpm)), reference: null,
  renders: [{ label: `rate ${label}`, build: tidal({ rate: rateIndex(label) }) }],
  judge: judgeTidalPeriod(label, bpm),
});

const TIDAL_ROWS: readonly AesRenderRow[] = [
  row({
    id: "tidal-depth-0", device: "tidal", label: "Depth 0 %: unchanged",
    claim: "Tidal §4 Depth: \"0%: No modulation (signal passes unchanged)\" — depth 0 at 1/4: the output is the input"
      + " bit for bit",
    signal: tidalSine(SECONDS), reference: null, renders: [{ label: "depth 0", build: tidal({ depth: 0 }) }],
    judge: judgeUnchanged(),
  }),
  row({
    id: "tidal-trough-1-1", device: "tidal", label: "Depth 100 %: silent trough",
    claim: "Tidal §4 Depth: \"100%: Full modulation (signal drops to silence at wave troughs)\" — at 1/1 (2 s at 120"
      + " bpm) the lowest gain over 2.5 s is under −40 dB (the bound §8's \"3ms gain smoothing\" leaves on a 2 s cycle)",
    signal: tidalSine(3.5), reference: null, renders: [{ label: "rate 1/1", build: tidal({ rate: rateIndex("1/1") }) }],
    judge: judgeTroughBelow(-40, { fromSeconds: 1, toSeconds: 3.5 }),
  }),
  ...RATE_ROWS.map(label => rateRow(label, 120)),
  rateRow(SLOW_FRACTION, SLOW_BPM),
  row({
    id: "tidal-triangle", device: "tidal", label: "Slope 0, symmetry 0 %: triangle",
    claim: "Tidal §2 Slope \"0%: Linear ramps\" and §5 Symmetry \"0%: Equal rise and fall times\" — at 1/8: rise equal to"
      + " fall (2 % of the period) and straight ramps (residual under 2 % of the swing)",
    signal: TIDAL_SHAPE, reference: null, renders: [{ label: "slope 0, symmetry 0 %", build: shaped() }],
    judge: judgeTriangle(0.02, 0.02, TIDAL_WINDOW),
  }),
  row({
    id: "tidal-channel-offset-180", device: "tidal", label: "Ch. offset 180°: antiphase",
    claim: "Tidal §6 Ch. Offset: \"180° or -180°: Opposite phase (auto-pan effect)\" — at 1/8 the right channel's"
      + " envelope half a period from the left's (2 % of the period)",
    signal: TIDAL_SHAPE, reference: null, renders: [{ label: "ch. offset 180", build: shaped({ channelOffset: 180 }) }],
    judge: judgeEnvelopeShift([0, 0], [0, 1], 0.5, 0.02, TIDAL_WINDOW),
  }),
  row({
    id: "tidal-channel-offset-0", device: "tidal", label: "Ch. offset 0°: L = R",
    claim: "Tidal §6 Ch. Offset: \"0°: Mono tremolo (both channels identical)\" — at 1/8 the left and right outputs are"
      + " bit-identical",
    signal: TIDAL_SHAPE, reference: null, renders: [{ label: "ch. offset 0", build: shaped({ channelOffset: 0 }) }],
    judge: judgeChannelsIdentical,
  }),
  row({
    id: "tidal-offset-90", device: "tidal", label: "Offset 90°: a quarter period",
    claim: "Tidal §3 Offset: \"Shifts where in the cycle the modulation begins relative to the transport position\" —"
      + " at 1/8, offset 90° moves the envelope a quarter period against offset 0 (2 % of the period), judged by"
      + " magnitude; the direction is reported",
    signal: TIDAL_SHAPE, reference: null,
    renders: [{ label: "offset 0", build: shaped() }, { label: "offset 90", build: shaped({ offset: 90 }) }],
    judge: judgeEnvelopeShift([0, 0], [1, 0], 0.25, 0.02, TIDAL_WINDOW),
  }),
  row({
    id: "tidal-shapes-reported", device: "tidal", label: "Other slopes and symmetries",
    claim: "Tidal §2 Slope (\"Negative values: ... sharp attack, slow release\") and §5 Symmetry (\"-100%: Very short"
      + " rise, long fall\") — no figure: at 1/8 the rise share of the period and the straight-line residual are"
      + " reported for slope ±50 % and symmetry ±50 %",
    expected: "reported", signal: TIDAL_SHAPE, reference: null,
    renders: SHAPES.map(([, settings, shown]) => ({ label: shown, build: shaped(settings) })),
    judge: reportedOver(TIDAL_WINDOW, (reference, renders, ctx) => {
      const read = SHAPES.map(([key], index) => {
        try {
          const fit = triangleFit(gainsOf(renders[index], reference, 0, TIDAL_WINDOW, ctx.rate));
          return { key, rise: fit.riseFrames / (fit.riseFrames + fit.fallFrames), residual: fit.residual, why: "" };
        } catch (error) {
          // Only the fit's own refusal is a figure; anything else is a fault, and the row errors
          if (!(error instanceof NoFitError)) throw error;
          return { key, rise: null, residual: null, why: error.message };
        }
      });
      return {
        figure: read.map(entry => `${entry.key}: ${entry.rise === null ? `unreadable (${entry.why})`
          : `rise ${(entry.rise * 100).toFixed(1)} %, residual ${((entry.residual ?? 0) * 100).toFixed(1)} %`}`).join("; "),
        values: Object.fromEntries(read.flatMap(entry => [[`${entry.key}RiseShare`, entry.rise], [`${entry.key}Residual`, entry.residual]])),
      };
    }),
  }),
];

// Fold ---------------------------------------------------------------------------------------------------------

/** Low enough that a quarter period (120 frames at 48 kHz) spans any oversampling filter's latency */
const FOLD_HZ = 100;
const FOLD_ALIAS_HZ = 1250;
const FOLD_ALIAS_DRIVE = 18;
const OVERSAMPLING = [0, 1, 2] as const;

/** The power off the harmonics of `hz` (aliases), against the whole, in dB */
const aliasDb = (channel: Float32Array, window: Window, hz: number, rate: number): number => {
  const [from, to] = framesOf(window, rate, channel.length);
  let total = 0;
  for (let i = from; i < to; i++) total += channel[i] * channel[i];
  total /= to - from;
  let harmonics = 0;
  for (let k = 1; k * hz < rate / 2; k++) harmonics += Math.pow(10, toneDb(channel, from, to, k * hz, rate) / 10) / 2;
  return 10 * Math.log10(Math.max(total - harmonics, 0) / total);
};

const FOLD_ROWS: readonly AesRenderRow[] = [
  row({
    id: "fold-drive-0-unchanged", device: "fold", label: "Drive 0 dB: no fold",
    claim: "Fold §5 Technical Notes: \"signal folds back at ±1.0 boundaries\" — drive 0, a −12 dBFS 100 Hz sine never"
      + " reaches them: the level unchanged (0.1 dB)",
    signal: sineSignal(FOLD_HZ, -12, SECONDS), reference: null, renders: [{ label: "drive 0", build: fold() }],
    judge: judgeLevelChange(0, LEVEL_TOLERANCE_DB, "tone", FOLD_HZ, SECOND),
  }),
  row({
    id: "fold-folds-back", device: "fold", label: "Drive +12 dB: folds back",
    claim: "Fold §0 \"when the signal exceeds a threshold, it 'folds' back instead of clipping\" and §5 \"signal folds"
      + " back at ±1.0 boundaries instead of clipping\" — drive +12 on a −6 dBFS 100 Hz sine (driven peak about 2.0): no"
      + " sample past ±1 (0.05 margin), and at the input's crests (through the latency measured undriven) the output"
      + " under 0.5 in magnitude (a clipper reads 1 there)",
    signal: sineSignal(FOLD_HZ, -6, SECONDS), reference: null,
    renders: [{ label: "drive 0 (latency)", build: fold() }, { label: "drive 12", build: fold({ drive: 12 }) }],
    judge: judgeFoldBack(FOLD_HZ, 0.5, 1.05, SECOND),
  }),
  row({
    id: "fold-volume-minus-6", device: "fold", label: "Volume −6 dB",
    claim: "Fold §3 Volume: \"Output gain after wavefolding\" — volume −6 against volume 0 (drive 0, a −12 dBFS 100 Hz"
      + " sine): 6 dB down (0.1 dB)",
    signal: sineSignal(FOLD_HZ, -12, SECONDS), reference: fold(), renders: [{ label: "volume −6", build: fold({ volume: -6 }) }],
    judge: judgeLevelChange(-6, LEVEL_TOLERANCE_DB, "tone", FOLD_HZ, SECOND),
  }),
  row({
    id: "fold-oversampling-alias-reported", device: "fold", label: "Oversampling: alias energy",
    claim: "Fold §1 Oversampling: \"Oversampling reduces aliasing artifacts\" — no figure: the power off the harmonics"
      + ` of a −6 dBFS ${FOLD_ALIAS_HZ} Hz sine at drive +${FOLD_ALIAS_DRIVE}, against the whole, is reported per`
      + " oversampling index 0, 1, 2",
    expected: "reported", signal: sineSignal(FOLD_ALIAS_HZ, -6, SECONDS), reference: null,
    renders: OVERSAMPLING.map(index => ({ label: `index ${index}`, build: fold({ drive: FOLD_ALIAS_DRIVE, overSampling: index }) })),
    judge: reportedOver(SECOND, (_reference, renders, ctx) => {
      const read = OVERSAMPLING.map(index => aliasDb(renders[index][0], SECOND, FOLD_ALIAS_HZ, ctx.rate));
      return {
        figure: read.map((db, index) => `index ${index}: ${fmt(db)} dB`).join("; "),
        values: Object.fromEntries(read.map((db, index) => [`index${index}AliasDb`, num(db)])),
      };
    }),
  }),
];

// Waveshaper ---------------------------------------------------------------------------------------------------

export const SHAPER_HZ = 1000;
const SHAPER_QUIET = sineSignal(SHAPER_HZ, -12, SECONDS);
export const SHAPER_DRIVEN = sineSignal(SHAPER_HZ, -6, SECONDS);
export const DRIVE_DB = 12;
const SYMMETRIC = ["hardclip", "cubicSoft", "tanh", "sigmoid", "arctan"] as const;
const slugOf = (equation: string): string => equation.replace(/[A-Z]/g, letter => `-${letter.toLowerCase()}`);

const WAVESHAPER_ROWS: readonly AesRenderRow[] = [
  row({
    id: "waveshaper-mix-0", device: "waveshaper", label: "Mix 0 %: bypassed",
    claim: "Waveshaper §3 Mix: \"0%: Fully dry signal (bypassed)\" — mix 0, hardclip at input gain +12 on a −6 dBFS"
      + " sine: the output is the input bit for bit",
    signal: SHAPER_DRIVEN, reference: null, renders: [{ label: "mix 0", build: waveshaper({ mix: 0, inputGain: DRIVE_DB }) }],
    judge: judgeUnchanged(),
  }),
  row({
    id: "waveshaper-hardclip-identity", device: "waveshaper", label: "Hardclip under ±1: unchanged",
    claim: "Waveshaper §1 Hardclip: \"Simple hard clipping at ±1.0\" — input gain 0, a −12 dBFS sine (under ±1) passes"
      + " unchanged (1e-6 per sample)",
    signal: SHAPER_QUIET, reference: null, renders: [{ label: "hardclip", build: waveshaper() }],
    judge: judgeMapped(channels => channels.map(channel => channel.slice()), 1e-6, "unchanged", SETTLED),
  }),
  row({
    id: "waveshaper-hardclip-peaks", device: "waveshaper", label: "Hardclip driven: peaks ±1",
    claim: "Waveshaper §1 Hardclip: \"Simple hard clipping at ±1.0\" — input gain +12 on a −6 dBFS sine (driven peak"
      + " about 2): the output peaks at +1 and −1 (1e-6)",
    signal: SHAPER_DRIVEN, reference: null, renders: [{ label: "hardclip +12", build: waveshaper({ inputGain: DRIVE_DB }) }],
    judge: judgePeaksAt(1, 1e-6, SECOND),
  }),
  ...SYMMETRIC.map(equation => row({
    id: `waveshaper-${slugOf(equation)}-second-harmonic`, device: "waveshaper", label: `${equation}: no even harmonics`,
    claim: `Waveshaper §6 Technical Notes: "All equations map the signal symmetrically except Asymmetric" — ${equation}`
      + ` at input gain +12 on a −6 dBFS 1 kHz sine: the second harmonic under −80 dB against the fundamental`,
    signal: SHAPER_DRIVEN, reference: null,
    renders: [{ label: `${equation} +12`, build: waveshaper({ equation, inputGain: DRIVE_DB }) }],
    judge: judgeHarmonic(2, -80, "below", SHAPER_HZ),
  })),
  row({
    id: "waveshaper-asymmetric-second-harmonic", device: "waveshaper", label: "Asymmetric: even harmonics",
    claim: "Waveshaper §1 Asymmetric: \"Produces even harmonics due to the asymmetry\" — at input gain +12 on a −6 dBFS"
      + " 1 kHz sine: the second harmonic over −60 dB against the fundamental",
    signal: SHAPER_DRIVEN, reference: null,
    renders: [{ label: "asymmetric +12", build: waveshaper({ equation: "asymmetric", inputGain: DRIVE_DB }) }],
    judge: judgeHarmonic(2, -60, "above", SHAPER_HZ),
  }),
  row({
    id: "waveshaper-asymmetric-negative-linear", device: "waveshaper", label: "Asymmetric: negative side linear",
    claim: "Waveshaper §1 Asymmetric: \"negative side stays linear until a cubic soft-clip transition near -1.0\" —"
      + " input gain 0, a −12 dBFS sine: the negative half-cycles equal the input (1e-6)",
    signal: SHAPER_QUIET, reference: null, renders: [{ label: "asymmetric", build: waveshaper({ equation: "asymmetric" }) }],
    judge: judgeNegativeHalfLinear(1e-6, SECOND),
  }),
  row({
    id: "waveshaper-output-gain-minus-6", device: "waveshaper", label: "Output gain −6 dB",
    claim: "Waveshaper §4 Output Gain: \"Post-gain after waveshaping\" — −6 against 0 (hardclip, input gain 0, a −12"
      + " dBFS sine): 6 dB down (0.1 dB)",
    signal: SHAPER_QUIET, reference: waveshaper(), renders: [{ label: "output −6", build: waveshaper({ outputGain: -6 }) }],
    judge: judgeLevelChange(-6, LEVEL_TOLERANCE_DB, "tone", SHAPER_HZ, SECOND),
  }),
];

export const COLOUR_ROWS: readonly AesRenderRow[] = [
  ...CRUSHER_ROWS, ...STEREO_TOOL_ROWS, ...TIDAL_ROWS, ...FOLD_ROWS, ...WAVESHAPER_ROWS,
];
