// Plain Node must load this file: no SDK value imports.
/**
 * The instrument contract audit's signal readers: pure functions over a stereo render. Frame finders (first or last
 * sample past a level), a window's peak, the render's hash, a harmonic tone's fundamental, and two pitch-shift readers
 * for tones that have no usable fundamental: aligned spectral peaks (inharmonic partials that scale with the key) and
 * aligned band energy (noise whose filter moves with the key).
 */
import type { StereoRender } from "./instrumentContractTypes";

/**
 * Pitch agreement allowed between a read fundamental and the expected one. readF0's measured error on 1 s tones at both
 * rates: 0.002 cents on the C4 and C5 sines, 0.32 at the worst sine (C8, 4186 Hz: few frames a period), 0.30 at the
 * worst band-limited sawtooth (55..220 Hz). 2 cents is six times the worst, and under what a wrong tuning formula moves
 * (an A4 1 Hz off is 3.9 cents). On a decaying hit NSDF reads sharp (the window's energy normalisation weighs the
 * louder early periods): the bias grows as (decay rate / f0)^2 and with how early the window starts, so it is not
 * covered by this tolerance and must be derived per instrument for any f0 row on a hit that decays fast against a low
 * f0. Modelled on a sine decaying exponentially to −60 dB (the profiles' test): the perc at its default Decay 0.2 s,
 * 120 Hz over 10..250 ms, +6.4 cents (so its pitch scenes play Decay 4 s, under 0.05); the kick (1.137 s, 51.43 Hz,
 * 50..450 ms) +0.22, the tom (0.62 s, 88 Hz) +0.48, Korpus (1.72 s, 261.63 Hz) +0.03.
 */
export const PITCH_TOLERANCE_CENTS = 2;

/** The fundamental's search range */
const F0_MIN_HZ = 25;
const F0_MAX_HZ = 5000;
/** McLeod's key-maximum threshold: the first key maximum at this share of the highest is the period */
const NSDF_PEAK_SHARE = 0.9;
/**
 * Clarity floor: the highest NSDF key maximum must reach this, or the window has no pitch. Measured on 1 s windows at
 * both rates (seeds 1, 7, 42, 99): white noise 0.014..0.019, 50 ms of it ≤ 0.101, noise through one RBJ band-pass at
 * Q=2 ≤ 0.256, at Q=8 ≤ 0.705, through four Q=2 stages ≤ 0.811; sines, sawtooth and plucked tone 1.000; a 220 Hz sine
 * at about 8 dB over white noise 0.86 (refused).
 */
export const MIN_F0_CLARITY = 0.9;

/** Spectral peaks: how many of a's strongest are matched, how far under the strongest a peak may sit */
const PARTIAL_COUNT = 12;
const PARTIAL_FLOOR_DB = -60;
/**
 * Tonality gate: a peak must stand this far above the median of the spectrum around it (±PROMINENCE_SPAN resolution
 * bins). Measured at both rates (seeds 1, 7, 42, 99): the most prominent peak of white noise, of band-passed noise (one
 * or four stages) and of 50 ms of noise 13.1 dB at most; a sine's, a sawtooth's or an inharmonic partial's 106 dB and
 * up, a sine 8 dB over white noise 46 dB.
 */
const MIN_PROMINENCE_DB = 20;
const PROMINENCE_SPAN = 32;
/**
 * A match lies within this many cents of the shift. It must exceed the shift tolerance (PITCH_TOLERANCE_CENTS), so a
 * shift that is off by more than the tolerance still matches and reads as off instead of refusing; and it must stay
 * narrow, because a dense comb of partials in a fixed band (six squares' odd harmonics through a high-pass, the hat
 * and cymbal) lets a wide match accept nearly any shift: at 50 cents six squares through the cymbal's band read an
 * octave as 5.20 semitones with 10 of 12 peaks matched (an additive model of crates/stock-devices/opendrum/opendrum/src/cymbal.rs:15-25). The
 * readers' own peak error stays inside the match: the tests bound it under 0.05 semitones (5 cents, the match width
 * itself) on steady and decaying partials, and simulated snare bodies and skins read within 0.4 cents.
 */
export const MATCH_CENTS = 5;
/** Band reader: 1/6-octave bands from this frequency, bands this far under the strongest band left out */
const BAND_START_HZ = 40;
const BANDS_PER_OCTAVE = 6;
const BAND_FLOOR_DB = -30;

function clampRange(r: StereoRender, from: number, to: number): [number, number] {
  if (r.left.length !== r.right.length) {
    throw new Error(`render channels differ in length: left ${r.left.length}, right ${r.right.length}`);
  }
  const length = r.left.length;
  return [Math.max(0, Math.floor(from)), Math.min(length, Math.ceil(to))];
}

function frameMagnitude(r: StereoRender, i: number): number {
  return Math.max(Math.abs(r.left[i]), Math.abs(r.right[i]));
}

/** First frame at or after `from` where either channel is not exactly zero */
export function firstNonZeroFrame(r: StereoRender, from = 0): number | null {
  const [start, end] = clampRange(r, from, Infinity);
  for (let i = start; i < end; i++) if (r.left[i] !== 0 || r.right[i] !== 0) return i;
  return null;
}

/** First frame at or after `from` where either channel's magnitude reaches `amplitude` */
export function firstAboveFrame(r: StereoRender, amplitude: number, from = 0): number | null {
  const [start, end] = clampRange(r, from, Infinity);
  for (let i = start; i < end; i++) if (frameMagnitude(r, i) >= amplitude) return i;
  return null;
}

/** Last frame where either channel is not exactly zero */
export function lastNonZeroFrame(r: StereoRender): number | null {
  const [, end] = clampRange(r, 0, Infinity);
  for (let i = end - 1; i >= 0; i--) if (r.left[i] !== 0 || r.right[i] !== 0) return i;
  return null;
}

/** Last frame where either channel's magnitude reaches `db` dBFS */
export function lastAboveDbFrame(r: StereoRender, db: number): number | null {
  const amplitude = 10 ** (db / 20);
  const [, end] = clampRange(r, 0, Infinity);
  for (let i = end - 1; i >= 0; i--) if (frameMagnitude(r, i) >= amplitude) return i;
  return null;
}

/** Peak of either channel over frames [from, to), in dBFS; -Infinity when the window is silent or empty */
export function windowPeakDb(r: StereoRender, from: number, to: number): number {
  const [start, end] = clampRange(r, from, to);
  let peak = 0;
  for (let i = start; i < end; i++) peak = Math.max(peak, frameMagnitude(r, i));
  return 20 * Math.log10(peak);
}

/** SHA-256 (hex) of the render's frames as interleaved little-endian Float32 (L0 R0 L1 R1 …) */
export async function renderSha256(r: StereoRender): Promise<string> {
  const [, length] = clampRange(r, 0, Infinity);
  const bytes = new Uint8Array(length * 8);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < length; i++) {
    view.setFloat32(i * 8, r.left[i], true);
    view.setFloat32(i * 8 + 4, r.right[i], true);
  }
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("");
}

function mono(r: StereoRender, from: number, to: number): Float64Array {
  const [start, end] = clampRange(r, from, to);
  const out = new Float64Array(Math.max(0, end - start));
  for (let i = 0; i < out.length; i++) out[i] = (r.left[start + i] + r.right[start + i]) / 2;
  return out;
}

function nextPow2(n: number): number {
  let size = 1;
  while (size < n) size *= 2;
  return size;
}

/** In-place iterative radix-2 FFT; `inverse` leaves the result unscaled */
function fft(re: Float64Array, im: Float64Array, inverse: boolean): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let len = 2; len <= n; len *= 2) {
    const angle = ((inverse ? 2 : -2) * Math.PI) / len;
    const wr = Math.cos(angle), wi = Math.sin(angle);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k, b = a + len / 2;
        const tr = re[b] * cr - im[b] * ci;
        const ti = re[b] * ci + im[b] * cr;
        re[b] = re[a] - tr; im[b] = im[a] - ti;
        re[a] += tr; im[a] += ti;
        const next = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = next;
      }
    }
  }
}

/** Vertex offset (−0.5..0.5) of the parabola through three equally spaced values */
function parabolicOffset(left: number, centre: number, right: number): number {
  const denominator = left - 2 * centre + right;
  return denominator === 0 ? 0 : (0.5 * (left - right)) / denominator;
}

/**
 * Fundamental in Hz of the mono mix (L+R)/2 over frames [from, to), with its clarity: McLeod's normalised square
 * difference function (autocorrelation through an FFT, normalised by the window's energy at each lag), the first key
 * maximum within NSDF_PEAK_SHARE of the highest, refined by a parabola. A harmonic tone reads its period even when a
 * harmonic is louder than the fundamental. `clarity` is the highest key maximum (1 for a steady periodic tone); `hz`
 * is NaN when clarity is under MIN_F0_CLARITY (noise, narrow-band noise included) or the window is too short for 25 Hz.
 * NSDF does not see level: a −140 dBFS sine reads its pitch at clarity 1. The caller gates level (windowPeakDb).
 * An inharmonic tone can read a confident wrong period (bell-like partials 300/471/822/1290 Hz: 59 Hz at 0.965);
 * use readPartialShiftSemitones for those.
 */
export function readF0WithClarity(r: StereoRender, from: number, to: number): { hz: number; clarity: number } {
  const x = mono(r, from, to);
  const n = x.length;
  const minLag = Math.max(2, Math.floor(r.rate / F0_MAX_HZ));
  const maxLag = Math.min(Math.ceil(r.rate / F0_MIN_HZ), Math.floor(n / 2));
  if (maxLag <= minLag + 2) return { hz: NaN, clarity: 0 };
  let mean = 0;
  for (let i = 0; i < n; i++) mean += x[i];
  mean /= n;
  for (let i = 0; i < n; i++) x[i] -= mean;

  const size = nextPow2(2 * n);
  const re = new Float64Array(size), im = new Float64Array(size);
  re.set(x);
  fft(re, im, false);
  for (let i = 0; i < size; i++) {
    re[i] = re[i] * re[i] + im[i] * im[i];
    im[i] = 0;
  }
  fft(re, im, true);

  const squares = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) squares[i + 1] = squares[i] + x[i] * x[i];
  const nsdf = new Float64Array(maxLag + 2);
  for (let lag = 0; lag <= maxLag + 1; lag++) {
    const energy = squares[n - lag] + (squares[n] - squares[lag]);
    nsdf[lag] = energy > 0 ? (2 * (re[lag] / size)) / energy : 0;
  }

  // Key maxima: the highest point of each positive lobe after the first negative-going zero crossing.
  const keys: number[] = [];
  let lag = 1;
  while (lag <= maxLag && nsdf[lag] > 0) lag++;
  let best = -1;
  for (; lag <= maxLag; lag++) {
    if (nsdf[lag] > 0 && nsdf[lag - 1] <= 0) best = lag;
    if (best >= 0 && nsdf[lag] > nsdf[best]) best = lag;
    if (best >= 0 && nsdf[lag] <= 0 && nsdf[lag - 1] > 0) {
      keys.push(best);
      best = -1;
    }
  }
  if (best >= 0) keys.push(best);
  const candidates = keys.filter(k => k >= minLag && k < maxLag + 1);
  if (candidates.length === 0) return { hz: NaN, clarity: 0 };
  const highest = candidates.reduce((max, k) => Math.max(max, nsdf[k]), -Infinity);
  if (highest < MIN_F0_CLARITY) return { hz: NaN, clarity: Math.max(0, highest) };
  const period = candidates.find(k => nsdf[k] >= NSDF_PEAK_SHARE * highest) as number;
  return { hz: r.rate / (period + parabolicOffset(nsdf[period - 1], nsdf[period], nsdf[period + 1])), clarity: highest };
}

/** readF0WithClarity's `hz`: the fundamental, NaN when the window has no pitch */
export function readF0(r: StereoRender, from: number, to: number): number {
  return readF0WithClarity(r, from, to).hz;
}

interface Spectrum {
  /** Power per bin, 0..size/2 */
  power: Float64Array;
  /** Hz per bin */
  binHz: number;
  /** Hz per bin of the unpadded window (the resolution) */
  resolutionHz: number;
}

/** Blackman–Harris (4-term, sidelobes about −92 dB) windowed power spectrum of the mono mix, zero-padded ×4 */
function powerSpectrum(r: StereoRender, from: number, to: number): Spectrum {
  const x = mono(r, from, to);
  const n = x.length;
  const size = nextPow2(Math.max(2, n)) * 4;
  const re = new Float64Array(size), im = new Float64Array(size);
  for (let i = 0; i < n; i++) {
    const p = (2 * Math.PI * i) / Math.max(1, n - 1);
    re[i] = x[i] * (0.35875 - 0.48829 * Math.cos(p) + 0.14128 * Math.cos(2 * p) - 0.01168 * Math.cos(3 * p));
  }
  fft(re, im, false);
  const power = new Float64Array(size / 2 + 1);
  for (let i = 0; i <= size / 2; i++) power[i] = re[i] * re[i] + im[i] * im[i];
  return { power, binHz: r.rate / size, resolutionHz: r.rate / Math.max(1, n) };
}

interface Peak {
  hz: number;
  db: number;
  /** dB above the local median spectrum */
  prominence: number;
}

/**
 * The `count` strongest local maxima within PARTIAL_FLOOR_DB of the strongest and MIN_PROMINENCE_DB over their local
 * median, none within 5 resolution bins of a stronger one
 */
function spectralPeaks(spectrum: Spectrum, count: number): Peak[] {
  const { power, binHz, resolutionHz } = spectrum;
  const db = Float64Array.from(power, p => 10 * Math.log10(p + 1e-300));
  let top = -Infinity;
  for (let i = 1; i < db.length; i++) top = Math.max(top, db[i]);
  const maxima: { bin: number; hz: number; db: number }[] = [];
  for (let i = 2; i < db.length - 1; i++) {
    if (db[i] > db[i - 1] && db[i] >= db[i + 1] && db[i] > top + PARTIAL_FLOOR_DB) {
      const offset = parabolicOffset(db[i - 1], db[i], db[i + 1]);
      maxima.push({ bin: i, hz: (i + offset) * binHz, db: db[i] });
    }
  }
  maxima.sort((a, b) => b.db - a.db);
  // The local median: one value per resolution bin over ±PROMINENCE_SPAN resolution bins
  const step = Math.max(1, Math.round(resolutionHz / binHz));
  const kept: Peak[] = [];
  for (const peak of maxima) {
    if (kept.some(k => Math.abs(k.hz - peak.hz) < 5 * resolutionHz)) continue;
    const around: number[] = [];
    for (let k = -PROMINENCE_SPAN; k <= PROMINENCE_SPAN; k++) {
      const bin = peak.bin + k * step;
      if (bin > 0 && bin < db.length) around.push(db[bin]);
    }
    const prominence = peak.db - median(around);
    if (prominence < MIN_PROMINENCE_DB) continue;
    kept.push({ hz: peak.hz, db: peak.db, prominence });
    if (kept.length === count) break;
  }
  return kept;
}

function centsBetween(fromHz: number, toHz: number): number {
  return 1200 * Math.log2(toHz / fromHz);
}

/** For each of a's peaks, the shift in cents to the b peak nearest to it moved by `shiftCents`, if within MATCH_CENTS */
function matchesAt(pa: readonly Peak[], pb: readonly Peak[], shiftCents: number): number[] {
  const shifts: number[] = [];
  for (const a of pa) {
    let nearest = Infinity;
    for (const b of pb) {
      const shift = centsBetween(a.hz, b.hz);
      if (Math.abs(shift - shiftCents) < Math.abs(nearest - shiftCents)) nearest = shift;
    }
    if (Math.abs(nearest - shiftCents) <= MATCH_CENTS) shifts.push(nearest);
  }
  return shifts;
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

/**
 * Pitch shift of b against a in semitones, read off spectral peaks over frames [from, to): a's PARTIAL_COUNT strongest
 * peaks against twice as many of b's. Every a-peak / b-peak ratio is a candidate shift; the candidate under which the
 * most a peaks find a b peak within MATCH_CENTS (ties: the louder matched peaks) wins, then its matched pairs' median
 * shift is the reading. `matched` counts a peaks within MATCH_CENTS of that median. For inharmonic tones whose
 * partials scale with the key. Only peaks MIN_PROMINENCE_DB over their local median count, so noise yields none: NaN
 * and 0 matched when either window has no tonal peaks. `peaksA` / `peaksB` are the peaks each side was read from, in
 * falling level (dB of the windowed power spectrum, for comparing peaks within one reading only).
 */
export function readPartialShiftSemitones(
  a: StereoRender,
  b: StereoRender,
  from: number,
  to: number,
): { semitones: number; matched: number; peaksA: SpectralPeak[]; peaksB: SpectralPeak[] } {
  const pa = spectralPeaks(powerSpectrum(a, from, to), PARTIAL_COUNT);
  const pb = spectralPeaks(powerSpectrum(b, from, to), 2 * PARTIAL_COUNT);
  const peaksA = pa.map(({ hz, db }) => ({ hz, db })), peaksB = pb.map(({ hz, db }) => ({ hz, db }));
  if (pa.length === 0 || pb.length === 0) return { semitones: NaN, matched: 0, peaksA, peaksB };
  let bestShift = NaN, bestCount = 0, bestWeight = -Infinity;
  for (const pi of pa) {
    for (const pj of pb) {
      const candidate = centsBetween(pi.hz, pj.hz);
      const shifts = matchesAt(pa, pb, candidate);
      if (shifts.length === 0) continue;
      const weight = pa
        .filter(p => matchesAt([p], pb, candidate).length === 1)
        .reduce((sum, p) => sum + 10 ** (p.db / 20), 0);
      if (shifts.length > bestCount || (shifts.length === bestCount && weight > bestWeight)) {
        bestShift = candidate;
        bestCount = shifts.length;
        bestWeight = weight;
      }
    }
  }
  if (bestCount === 0) return { semitones: NaN, matched: 0, peaksA, peaksB };
  const centre = median(matchesAt(pa, pb, bestShift));
  return { semitones: centre / 100, matched: matchesAt(pa, pb, centre).length, peaksA, peaksB };
}

/** A spectral peak as the partials reader reports it */
export interface SpectralPeak {
  hz: number;
  db: number;
}

/** Peaks as one line, `hz@dB` in falling level, e.g. "440.0@-12.3, 880.1@-20.4" */
export function peaksText(peaks: readonly SpectralPeak[]): string {
  return peaks.length === 0 ? "none" : peaks.map(({ hz, db }) => `${hz.toFixed(1)}@${db.toFixed(1)}`).join(", ");
}

interface Band {
  octave: number;
  power: number;
}

/** Mean power per 1/6-octave band from BAND_START_HZ up to `nyquist` */
function bandPowers(spectrum: Spectrum, nyquist: number): Band[] {
  const { power, binHz } = spectrum;
  const bands: Band[] = [];
  for (let k = 0; ; k++) {
    const low = BAND_START_HZ * 2 ** (k / BANDS_PER_OCTAVE);
    const high = BAND_START_HZ * 2 ** ((k + 1) / BANDS_PER_OCTAVE);
    if (high > nyquist) break;
    const first = Math.ceil(low / binHz), last = Math.min(power.length - 1, Math.floor(high / binHz));
    if (last < first) continue;
    let sum = 0;
    for (let i = first; i <= last; i++) sum += power[i];
    bands.push({ octave: Math.log2(Math.sqrt(low * high)), power: sum / (last - first + 1) });
  }
  return bands;
}

/** Log2-frequency centroid of the bands within BAND_FLOOR_DB of the strongest; NaN when every band is silent */
function bandCentroidOctaves(bands: readonly Band[]): number {
  const strongest = bands.reduce((max, band) => Math.max(max, band.power), 0);
  if (!(strongest > 0)) return NaN;
  const floor = strongest * 10 ** (BAND_FLOOR_DB / 10);
  let weighted = 0, total = 0;
  for (const band of bands) {
    if (band.power < floor) continue;
    weighted += band.power * band.octave;
    total += band.power;
  }
  return weighted / total;
}

/**
 * The bands' powers summed over several windows of one render (each window's own spectrum; the band grid is in Hz,
 * so it is the same for every window of equal length). Windows of unequal length are refused: their per-bin powers
 * are not on one scale.
 */
function summedBands(r: StereoRender, windows: readonly (readonly [number, number])[]): Band[] {
  if (windows.length === 0) throw new Error("the band reader needs at least one window");
  const length = windows[0][1] - windows[0][0];
  let sum: Band[] | null = null;
  for (const [from, to] of windows) {
    if (to - from !== length) throw new Error(`the band reader's windows differ in length (${length}, ${to - from} frames)`);
    const bands = bandPowers(powerSpectrum(r, from, to), r.rate / 2);
    sum = sum === null ? bands : sum.map((band, i) => ({ octave: band.octave, power: band.power + bands[i].power }));
  }
  return sum as Band[];
}

/**
 * Pitch shift of b against a in semitones over frames [from, to), read off the spectral envelope: each power spectrum
 * averaged into 1/6-octave bands (mean power per band, so white noise reads flat), then the shift of the bands'
 * power-weighted log-frequency centroid (bands within 30 dB of the strongest). For noise through a key-tracking
 * filter, whose fine structure is identical across renders, where aligning raw spectral peaks reads no shift.
 * NaN when either window is silent.
 */
export function readBandShiftSemitones(a: StereoRender, b: StereoRender, from: number, to: number): number {
  return readBandCentroids(a, b, from, to).semitones;
}

/**
 * readBandShiftSemitones with its two readings: each render's band centroid in Hz (2 to the power of the centroid's
 * log2 frequency; NaN when that window is silent in the mono mix) and the shift between them
 */
export function readBandCentroids(
  a: StereoRender,
  b: StereoRender,
  from: number,
  to: number,
): { centroidHzA: number; centroidHzB: number; semitones: number } {
  return readBandCentroidsOver(a, b, [[from, to]]);
}

/**
 * readBandCentroids over several equal windows of each render (one per hit of a noise instrument): the band powers
 * are summed over the windows before the centroid is taken, so the centroid of N hits' noise varies about 1/sqrt(N)
 * as much as one hit's
 */
export function readBandCentroidsOver(
  a: StereoRender,
  b: StereoRender,
  windows: readonly (readonly [number, number])[],
): { centroidHzA: number; centroidHzB: number; semitones: number } {
  const ca = bandCentroidOctaves(summedBands(a, windows));
  const cb = bandCentroidOctaves(summedBands(b, windows));
  return { centroidHzA: 2 ** ca, centroidHzB: 2 ** cb, semitones: 12 * (cb - ca) };
}
