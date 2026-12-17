// Plain Node must load this file: no SDK value imports.
/**
 * The instrument contract audit's judges: pure functions from renders and the row's expected values to a verdict.
 * They hold no instrument knowledge; every expectation is an argument. A judge never returns its `holds` status on a
 * render whose window is under LEVEL_FLOOR_DB: it throws LevelFloorError. Excepted: judgeIdle and judgeIdleUnder (the
 * gate reads no note), reportExactZero and the rows' reportLevels (they judge nothing); reportRatio takes the floor as
 * a judged shift does.
 * A pitch reader that refuses (no pitch, too few matched peaks, no band energy) throws ReaderRefusedError. The page
 * records either throw as `error`, read by a person. Every verdict's `values` carries the raw figures read, so a row
 * can be re-judged from the summary without rendering again.
 */
import { fmt, LEVEL_FLOOR_DB, LevelFloorError, num } from "./audioEffectSemanticsJudges";
import type { MrStatus } from "./mixerRoutingJudges";
import { SILENCE_DB } from "./mixerRoutingJudges";
import {
  firstAboveFrame,
  firstNonZeroFrame,
  lastAboveDbFrame,
  lastNonZeroFrame,
  peaksText,
  PITCH_TOLERANCE_CENTS,
  readBandCentroidsOver,
  readF0WithClarity,
  readPartialShiftSemitones,
  renderSha256,
  windowPeakDb,
} from "./instrumentContractReaders";
import type { StereoRender } from "./instrumentContractTypes";

/** MrVerdict with room for the SHA prefixes the hash judges report */
export interface IcVerdict {
  status: MrStatus;
  figure: string;
  values: Record<string, number | string | null>;
}

export type PitchReader = "f0" | "partials" | "band-shift";
export type Window = readonly [number, number];
/**
 * One window, or one per note of a multi-note scene (a profile's `pitchHits`): the band-shift reader sums the bands
 * over every window; the other readers read one window
 */
export type Windows = Window | readonly Window[];

const isWindowList = (windows: Windows): windows is readonly Window[] => Array.isArray(windows[0]);
const windowList = (windows: Windows): readonly Window[] => (isWindowList(windows) ? windows : [windows as Window]);

/** The project tuning row's shift: A4 moved from 440 to 466.16 Hz (not 2^(1/12): 466.16 is not exactly a semitone) */
export const TUNING_SHIFT_SEMITONES = 12 * Math.log2(466.16 / 440);

/** The partials reader's reading counts only with at least this many matched peaks */
export const MIN_MATCHED_PARTIALS = 3;

/**
 * The band-shift reader is coarse: on the same noise through one RBJ band-pass (Q 2) at f and 2f it read −10, +5, −30
 * and −63 cents at 48 kHz (f = 0.5, 1, 1.5, 3 kHz) and −3, −2, −34, −76 at 44.1 kHz: within 10 cents near 0.5..1 kHz,
 * 30..76 cents at 1.5..3 kHz. 50 cents keeps an 11-semitone pair (100 cents off) well outside. A profile judged by this
 * reader must place its band where the reader is accurate (the clap's pitch rows set Tone for it); that is the
 * profile's job, not the judge's.
 */
export const BAND_SHIFT_TOLERANCE_CENTS = 50;

/** Allowed disagreement of a shift read by each reader with the expected shift */
export const SHIFT_TOLERANCE_CENTS: Record<PitchReader, number> = {
  "f0": PITCH_TOLERANCE_CENTS,
  "partials": PITCH_TOLERANCE_CENTS,
  "band-shift": BAND_SHIFT_TOLERANCE_CENTS,
};

/**
 * `judgeDiffers` reads two renders as different only when their difference peaks within this many dB of the louder
 * render's peak over the window: one differing bit is not a different note. 40 dB is 1 % of the note's amplitude, a
 * difference a listener could hear as another hit; float residue and filter state carried from one hit to the next sit
 * a hundred dB and more under it (REPEAT_FLOOR_DB).
 */
export const DIFFERS_WITHIN_DB = 40;

/**
 * `judgeRepeats` reads two notes as the same when their difference stays under this level. Filter state that the next
 * hit does not reset (openDrum Rim: the Drive's 2x oversampler, crates/stock-devices/opendrum/opendrum/src/common.rs:81,93,99, and its DC blocker,
 * common.rs:100-105, at DRIVE_DC_BLOCK 30 Hz, rim.rs:25, and the Cut high-pass, rim.rs:135,176, box default 300 Hz,
 * belong to the device, not the voice, whose start, rim.rs:79-103, resets none of them) leaves a residue decaying at those corners over the second or more between the
 * hits, so the two notes need not be bit-identical.
 * −140 dBFS lies under one least significant bit of a 24-bit export (2^-23, −138.5 dBFS): nothing a file can carry.
 */
export const REPEAT_FLOOR_DB = -140;

/** The first frame above this amplitude (−120 dBFS, the audit's audibility floor) is read beside the first non-zero
 *  frame: a stray sample at the note frame must not stand for a note that sounds later */
const ONSET_REPORT_AMPLITUDE = 1e-6;
/**
 * How long after the note frame the note may take to reach ONSET_REPORT_AMPLITUDE when the row's own limit is shorter.
 * A note's first samples rise from 0 (an oscillator and an envelope both starting at 0 rise as a power of the frame
 * count), so the crossing can trail the first non-zero frame by a few frames. 1 ms is under one 128-frame render
 * quantum at both rates (2.67 ms at 48 kHz, 2.90 ms at 44.1 kHz), so a note a quantum late still reads differs.
 */
export const ONSET_RISE_SECONDS = 0.001;
/** judgeRelease's before-note-off window */
const SOUNDING_WINDOW_SECONDS = 0.01;
const SHA_PREFIX = 16;

export class ReaderRefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ReaderRefusedError";
  }
}

const pick = (holds: MrStatus, ok: boolean): MrStatus => (ok ? holds : "differs");
const span = ([from, to]: Window): string => `${from}..${to}`;
const cents = (fromHz: number, toHz: number): number => 1200 * Math.log2(toHz / fromHz);

/** Throws unless 0 <= from < to <= the render's length: a window outside the render reads nothing, so judges nothing */
function requireInside(r: StereoRender, [from, to]: Window, what: string): void {
  if (!(from >= 0 && from < to && to <= r.left.length)) {
    throw new Error(`${what}: frames ${from}..${to} lie outside the render's 0..${r.left.length}`);
  }
}

/** Throws LevelFloorError unless either channel peaks at LEVEL_FLOOR_DB or above in [from, to); returns the peak */
function requireStereoLevel(r: StereoRender, window: Window, what: string): number {
  requireInside(r, window, what);
  const [from, to] = window;
  const peak = windowPeakDb(r, from, to);
  if (!(peak >= LEVEL_FLOOR_DB)) {
    throw new LevelFloorError(
      `${what} peaks at ${fmt(peak)} dBFS over frames ${from}..${to}, under the ${LEVEL_FLOOR_DB} dBFS floor`,
    );
  }
  return peak;
}

/** Every sample exactly 0 (the gate row; no level floor) */
export function judgeIdle(holds: MrStatus, r: StereoRender): IcVerdict {
  const first = firstNonZeroFrame(r);
  const peakDb = windowPeakDb(r, 0, r.left.length);
  return {
    status: pick(holds, first === null),
    figure: first === null ? "exactly 0 on every frame" : `first non-zero frame ${first}, peak ${fmt(peakDb)} dBFS`,
    values: { firstNonZeroFrame: first, peakDb: num(peakDb), frames: r.left.length },
  };
}

/**
 * An instrument that is not silent with no note by its design (a profile's `idleFloor`): the idle row holds when
 * every frame peaks at or under `floorDb` (exact silence included). No level floor: the gate reads no note.
 */
export function judgeIdleUnder(holds: MrStatus, r: StereoRender, floorDb: number): IcVerdict {
  const first = firstNonZeroFrame(r);
  const peakDb = windowPeakDb(r, 0, r.left.length);
  return {
    status: pick(holds, !(peakDb > floorDb)),
    figure: `peak ${fmt(peakDb)} dBFS against the idle floor ${fmt(floorDb)}; first non-zero frame ${first ?? "none"}`,
    values: { peakDb: num(peakDb), floorDb, firstNonZeroFrame: first, frames: r.left.length },
  };
}

/** An idle floor's onset threshold lies this far over the floor (judgeOnsetOverFloor) */
export const ONSET_OVER_FLOOR_DB = 20;

/**
 * The onset over an idle floor: before `noteFrame` every frame at or under `floorDb`, and the first frame at or over
 * `floorDb` + ONSET_OVER_FLOOR_DB in [noteFrame, noteFrame + limitFrames]. 20 dB keeps the threshold clear of the
 * background whatever its phase, so the first frame over it is the note's, not the background's.
 */
export function judgeOnsetOverFloor(
  holds: MrStatus,
  r: StereoRender,
  noteFrame: number,
  limitFrames: number,
  floorDb: number,
): IcVerdict {
  const peakDb = requireStereoLevel(r, [noteFrame, r.left.length], "the note");
  const beforeDb = noteFrame > 0 ? windowPeakDb(r, 0, noteFrame) : -Infinity;
  const thresholdDb = floorDb + ONSET_OVER_FLOOR_DB;
  const first = firstAboveFrame(r, 10 ** (thresholdDb / 20));
  const quiet = !(beforeDb > floorDb);
  const ok = quiet && first !== null && first >= noteFrame && first <= noteFrame + limitFrames;
  const lag = first === null ? null : first - noteFrame;
  return {
    status: pick(holds, ok),
    figure:
      `before the note frame peaks at ${fmt(beforeDb)} dBFS against the idle floor ${fmt(floorDb)}; first frame over ` +
      `${fmt(thresholdDb)} dBFS ${first} (${lag === null ? "none" : `${lag >= 0 ? "+" : ""}${lag}`} against note frame ` +
      `${noteFrame}, limit +${limitFrames})`,
    values: {
      beforeNotePeakDb: num(beforeDb),
      floorDb,
      thresholdDb,
      firstOverThresholdFrame: first,
      noteFrame,
      limitFrames,
      lagFrames: lag,
      peakDb: num(peakDb),
    },
  };
}

/**
 * Exactly 0 before `noteFrame`; the first non-zero frame in [noteFrame, noteFrame + limitFrames]; and the first frame
 * above ONSET_REPORT_AMPLITUDE in [noteFrame, noteFrame + riseLimit], riseLimit the larger of `limitFrames` and
 * ONSET_RISE_SECONDS. The second test keeps a tiny stray sample at the note frame from standing for the note.
 *
 * Why not the 1e-6 crossing within `limitFrames` alone: the rows' limits are the first non-zero frame's (each cites
 * its source), and a soft attack crosses 1e-6 a few frames later (an oscillator and an envelope both rising from 0 rise
 * as a power of the frame count; the runs: the note's First runs). Why not a threshold relative to the peak: such a
 * rise's first frame lies under 1e-6 with the peak near full scale, over 110 dB down, so a relative threshold that
 * passes it sits close to float32's 144 dB resolution of the peak and reads next to nothing.
 */
export function judgeOnset(holds: MrStatus, r: StereoRender, noteFrame: number, limitFrames: number): IcVerdict {
  const peakDb = requireStereoLevel(r, [noteFrame, r.left.length], "the note");
  const first = firstNonZeroFrame(r);
  const above = firstAboveFrame(r, ONSET_REPORT_AMPLITUDE);
  const riseLimitFrames = Math.max(limitFrames, Math.round(ONSET_RISE_SECONDS * r.rate));
  const ok =
    first !== null && first >= noteFrame && first <= noteFrame + limitFrames &&
    above !== null && above <= noteFrame + riseLimitFrames;
  const lag = first === null ? null : first - noteFrame;
  return {
    status: pick(holds, ok),
    figure:
      `first non-zero frame ${first} (${lag === null ? "none" : `${lag >= 0 ? "+" : ""}${lag}`} against note frame ` +
      `${noteFrame}, limit +${limitFrames}), first above 1e-6 ${above} ` +
      `(${above === null ? "none" : `+${above - noteFrame}`}, limit +${riseLimitFrames})`,
    values: {
      firstNonZeroFrame: first,
      firstAbove1e6Frame: above,
      noteFrame,
      limitFrames,
      riseLimitFrames,
      lagFrames: lag,
      peakDb: num(peakDb),
    },
  };
}

interface ShiftReading {
  semitones: number;
  values: Record<string, number | string | null>;
}

/**
 * The shift of b against a in semitones by `reader`; throws ReaderRefusedError when the reader refuses. Several
 * windows only for band-shift (the bands summed over them, each of the same length).
 */
function readShift(a: StereoRender, b: StereoRender, windows: Windows, reader: PitchReader): ShiftReading {
  const list = windowList(windows);
  if (list.length === 0) throw new Error("no window to read");
  for (const w of list) {
    requireInside(a, w, "render a");
    requireInside(b, w, "render b");
  }
  if (reader !== "band-shift" && list.length > 1) {
    throw new Error(`the ${reader} reader reads one window, given ${list.length}`);
  }
  const window = list[0];
  const [from, to] = window;
  switch (reader) {
    case "f0": {
      const fa = readF0WithClarity(a, from, to);
      const fb = readF0WithClarity(b, from, to);
      if (Number.isNaN(fa.hz) || Number.isNaN(fb.hz)) {
        throw new ReaderRefusedError(
          `f0 refused over frames ${span(window)}: clarity ${fa.clarity.toFixed(3)} (a, peak ` +
            `${fmt(windowPeakDb(a, from, to))} dBFS), ${fb.clarity.toFixed(3)} (b, peak ${fmt(windowPeakDb(b, from, to))} ` +
            `dBFS), under the reader's floor`,
        );
      }
      return {
        semitones: cents(fa.hz, fb.hz) / 100,
        values: { hzA: fa.hz, hzB: fb.hz, clarityA: fa.clarity, clarityB: fb.clarity },
      };
    }
    case "partials": {
      const { semitones, matched, peaksA, peaksB } = readPartialShiftSemitones(a, b, from, to);
      const peaks = { peaksA: peaksText(peaksA), peaksB: peaksText(peaksB) };
      if (Number.isNaN(semitones) || matched < MIN_MATCHED_PARTIALS) {
        throw new ReaderRefusedError(
          `partials refused over frames ${span(window)}: matched ${matched} peaks (shift ${fmt(semitones)} st), ` +
            `fewer than ${MIN_MATCHED_PARTIALS}; peaks Hz@dB a: ${peaks.peaksA}; b: ${peaks.peaksB}`,
        );
      }
      return { semitones, values: { matched, ...peaks } };
    }
    case "band-shift": {
      const { centroidHzA, centroidHzB, semitones } = readBandCentroidsOver(a, b, list);
      if (!Number.isFinite(semitones)) {
        throw new ReaderRefusedError(
          `band-shift refused over frames ${list.map(span).join(", ")}: no band energy in the mono mix ` +
            `(centroids ${fmt(centroidHzA)} / ${fmt(centroidHzB)} Hz)`,
        );
      }
      return { semitones, values: { centroidHzA: num(centroidHzA), centroidHzB: num(centroidHzB) } };
    }
  }
}

function shiftVerdict(
  holds: MrStatus,
  a: StereoRender,
  b: StereoRender,
  windows: Windows,
  expectedSemitones: number,
  reader: PitchReader,
  extra: { ok: boolean; figure: string; values: Record<string, number | null> } | null,
  toleranceCents: number | null,
): IcVerdict {
  const list = windowList(windows);
  // every window must sound: the quietest window's peak is the one reported
  const peakA = Math.min(...list.map((w) => requireStereoLevel(a, w, "render a")));
  const peakB = Math.min(...list.map((w) => requireStereoLevel(b, w, "render b")));
  const window = list[0];
  const reading = readShift(a, b, list, reader);
  const errorCents = (reading.semitones - expectedSemitones) * 100;
  const tolerance = toleranceCents ?? SHIFT_TOLERANCE_CENTS[reader];
  const ok = Math.abs(errorCents) <= tolerance && (extra === null || extra.ok);
  return {
    status: pick(holds, ok),
    figure:
      `${reader}: ${reading.semitones.toFixed(4)} st, expected ${expectedSemitones.toFixed(4)} ` +
      `(${errorCents >= 0 ? "+" : ""}${errorCents.toFixed(2)} cents, tolerance ${tolerance})` +
      (extra === null ? "" : `; ${extra.figure}`),
    values: {
      reader,
      windowFrom: window[0],
      windowTo: window[1],
      windows: list.length,
      semitones: num(reading.semitones),
      expectedSemitones,
      errorCents: num(errorCents),
      toleranceCents: tolerance,
      peakDbA: num(peakA),
      peakDbB: num(peakB),
      ...reading.values,
      ...(extra?.values ?? {}),
    },
  };
}

/**
 * Keys 60 (`r60`) and 72 (`r72`) an octave apart; with `expectedHz60`, each also within the tolerance of its absolute
 * frequency (f0 only: the other readers read a shift, no Hz). The tolerance is the reader's (SHIFT_TOLERANCE_CENTS)
 * unless `toleranceCents` gives the profile's own, for both the shift and the absolute pitch.
 */
export function judgePitchRule(
  holds: MrStatus,
  r60: StereoRender,
  r72: StereoRender,
  windows: Windows,
  expectedHz60: number | null,
  reader: PitchReader,
  toleranceCents: number | null = null,
): IcVerdict {
  if (expectedHz60 !== null && reader !== "f0") {
    throw new Error(`an absolute Hz needs the f0 reader, not ${reader}`);
  }
  let extra: Parameters<typeof shiftVerdict>[6] = null;
  if (expectedHz60 !== null) {
    const window = windowList(windows)[0];
    requireStereoLevel(r60, window, "key 60");
    requireStereoLevel(r72, window, "key 72");
    const reading = readShift(r60, r72, windows, "f0");
    const hz60 = reading.values.hzA as number, hz72 = reading.values.hzB as number;
    const off60 = cents(expectedHz60, hz60), off72 = cents(2 * expectedHz60, hz72);
    const absolute = toleranceCents ?? PITCH_TOLERANCE_CENTS;
    extra = {
      ok: Math.abs(off60) <= absolute && Math.abs(off72) <= absolute,
      figure: `key 60 ${hz60.toFixed(3)} Hz (${off60.toFixed(2)} c), key 72 ${hz72.toFixed(3)} Hz (${off72.toFixed(2)} c) against ${expectedHz60.toFixed(3)} / ${(2 * expectedHz60).toFixed(3)} Hz`,
      values: { expectedHz60, centsOff60: num(off60), centsOff72: num(off72) },
    };
  }
  return shiftVerdict(holds, r60, r72, windows, 12, reader, extra, toleranceCents);
}

/** b shifted against a by `expectedSemitones` (tune and tuning rows); `toleranceCents` as judgePitchRule's */
export function judgeShift(
  holds: MrStatus,
  a: StereoRender,
  b: StereoRender,
  windows: Windows,
  expectedSemitones: number,
  reader: PitchReader,
  toleranceCents: number | null = null,
): IcVerdict {
  return shiftVerdict(holds, a, b, windows, expectedSemitones, reader, null, toleranceCents);
}

function firstDifferingFrame(a: StereoRender, b: StereoRender): number | null {
  const length = Math.min(a.left.length, b.left.length);
  for (let i = 0; i < length; i++) {
    if (!Object.is(a.left[i], b.left[i]) || !Object.is(a.right[i], b.right[i])) return i;
  }
  return a.left.length === b.left.length ? null : length;
}

/**
 * Peak |a − b| over both channels in dBFS (−Infinity when every frame is equal) and the count of frames where either
 * channel differs, over the frames both renders hold (frames only one holds count as differing)
 */
interface Difference {
  diffPeakDb: number;
  differingFrames: number;
  /** null when both renders have the same length; a judge reads unequal lengths as differs, a silent tail or not */
  lengths: { a: number; b: number } | null;
}

/** The peak |a − b| and the frames that differ; the longer render's extra frames count as differing, read against 0 */
function difference(a: StereoRender, b: StereoRender): Difference {
  const length = Math.min(a.left.length, b.left.length);
  let peak = 0, frames = 0;
  for (let i = 0; i < length; i++) {
    const dl = Math.abs(a.left[i] - b.left[i]), dr = Math.abs(a.right[i] - b.right[i]);
    if (!Object.is(a.left[i], b.left[i]) || !Object.is(a.right[i], b.right[i])) frames++;
    peak = Math.max(peak, dl, dr);
  }
  const longer = a.left.length > length ? a : b;
  for (let i = length; i < longer.left.length; i++) {
    frames++;
    peak = Math.max(peak, Math.abs(longer.left[i]), Math.abs(longer.right[i]));
  }
  const lengths = a.left.length === b.left.length ? null : { a: a.left.length, b: b.left.length };
  return { diffPeakDb: 20 * Math.log10(peak), differingFrames: frames, lengths };
}

const differenceText = (d: Difference): string =>
  (d.lengths === null ? "" : `lengths differ (a ${d.lengths.a}, b ${d.lengths.b} frames); `) +
  `peak |a − b| ${fmt(d.diffPeakDb)} dBFS on ${d.differingFrames} differing frames`;

async function hashes(a: StereoRender, b: StereoRender) {
  const [shaA, shaB] = await Promise.all([renderSha256(a), renderSha256(b)]);
  return { shaA, shaB, equal: shaA === shaB };
}

/**
 * Byte-identical renders (the SHA-256 decides), and `a` clears the level floor over `levelWindows` (every one of them;
 * the whole render by default, the note's windows where a row compares a note); the difference is reported beside
 */
export async function judgeIdentical(
  holds: MrStatus,
  a: StereoRender,
  b: StereoRender,
  levelWindows: Windows = [0, a.left.length],
): Promise<IcVerdict> {
  const peakA = Math.min(...windowList(levelWindows).map((w) => requireStereoLevel(a, w, "render a")));
  const { shaA, shaB, equal } = await hashes(a, b);
  const differing = firstDifferingFrame(a, b);
  const d = difference(a, b);
  return {
    status: pick(holds, equal && d.lengths === null),
    figure: equal
      ? `identical (SHA-256 ${shaA.slice(0, SHA_PREFIX)})`
      : `differ from frame ${differing}, ${differenceText(d)} (SHA-256 ${shaA.slice(0, SHA_PREFIX)} against ` +
        `${shaB.slice(0, SHA_PREFIX)})`,
    values: {
      shaA: shaA.slice(0, SHA_PREFIX),
      shaB: shaB.slice(0, SHA_PREFIX),
      firstDifferingFrame: differing,
      diffPeakDb: num(d.diffPeakDb),
      differingFrames: d.differingFrames,
      peakDbA: num(peakA),
    },
  };
}

/**
 * The same note twice: the difference peaks under `floorDb` (REPEAT_FLOOR_DB) over the renders, and `a` clears the
 * level floor. Whether the two are also bit-identical is reported beside, not judged.
 */
export async function judgeRepeats(
  holds: MrStatus,
  a: StereoRender,
  b: StereoRender,
  floorDb: number = REPEAT_FLOOR_DB,
): Promise<IcVerdict> {
  const peakA = requireStereoLevel(a, [0, a.left.length], "render a");
  const { shaA, shaB, equal } = await hashes(a, b);
  const d = difference(a, b);
  return {
    status: pick(holds, d.lengths === null && d.diffPeakDb < floorDb),
    figure:
      `${differenceText(d)}, judged under ${fmt(floorDb)} dBFS; ` +
      (equal ? `bit-identical (SHA-256 ${shaA.slice(0, SHA_PREFIX)})` : `not bit-identical (SHA-256 ${shaA.slice(0, SHA_PREFIX)} against ${shaB.slice(0, SHA_PREFIX)})`),
    values: {
      diffPeakDb: num(d.diffPeakDb),
      differingFrames: d.differingFrames,
      floorDb,
      bitIdentical: equal ? "yes" : "no",
      shaA: shaA.slice(0, SHA_PREFIX),
      shaB: shaB.slice(0, SHA_PREFIX),
      peakDbA: num(peakA),
    },
  };
}

/** The frames of `window`, both channels */
function slice(r: StereoRender, [from, to]: Window): StereoRender {
  return { left: r.left.subarray(from, to), right: r.right.subarray(from, to), rate: r.rate };
}

/**
 * Renders that differ audibly within `window`, both clearing the level floor there: the difference peaks within
 * DIFFERS_WITHIN_DB of the louder render's peak over the window. The window's SHA-256 is reported beside.
 */
export async function judgeDiffers(holds: MrStatus, a: StereoRender, b: StereoRender, window: Window): Promise<IcVerdict> {
  const peakA = requireStereoLevel(a, window, "render a");
  const peakB = requireStereoLevel(b, window, "render b");
  const wa = slice(a, window), wb = slice(b, window);
  const { shaA, shaB, equal } = await hashes(wa, wb);
  const offset = firstDifferingFrame(wa, wb);
  const differing = offset === null ? null : window[0] + offset;
  const d = difference(wa, wb);
  const thresholdDb = Math.max(peakA, peakB) - DIFFERS_WITHIN_DB;
  return {
    status: pick(holds, d.diffPeakDb >= thresholdDb),
    figure:
      (equal ? `identical over frames ${span(window)}` : `differ from frame ${differing}, ${differenceText(d)}`) +
      `, judged from ${fmt(thresholdDb)} dBFS (${DIFFERS_WITHIN_DB} dB under the louder peak)` +
      ` (window SHA-256 ${shaA.slice(0, SHA_PREFIX)}${equal ? "" : ` against ${shaB.slice(0, SHA_PREFIX)}`})`,
    values: {
      shaA: shaA.slice(0, SHA_PREFIX),
      shaB: shaB.slice(0, SHA_PREFIX),
      firstDifferingFrame: differing,
      diffPeakDb: num(d.diffPeakDb),
      differingFrames: d.differingFrames,
      thresholdDb: num(thresholdDb),
      windowFrom: window[0],
      windowTo: window[1],
      peakDbA: num(peakA),
      peakDbB: num(peakB),
    },
  };
}

/** `quiet` peaks at least `marginDb` below `loud` in `window`, both above the level floor */
export function judgeQuieter(
  holds: MrStatus,
  loud: StereoRender,
  quiet: StereoRender,
  window: Window,
  marginDb: number,
): IcVerdict {
  const loudDb = requireStereoLevel(loud, window, "the louder render");
  const quietDb = requireStereoLevel(quiet, window, "the quieter render");
  const dropDb = loudDb - quietDb;
  return {
    status: pick(holds, dropDb >= marginDb),
    figure: `${fmt(dropDb)} dB quieter (${fmt(loudDb)} against ${fmt(quietDb)} dBFS), margin ${fmt(marginDb)} dB`,
    values: { loudDb: num(loudDb), quietDb: num(quietDb), dropDb: num(dropDb), marginDb, windowFrom: window[0], windowTo: window[1] },
  };
}

/**
 * The release: a sustaining note (`soundUntilFrame` its note-off) is still sounding, above the level floor, in the
 * 10 ms before its note-off, and the output is under `silenceDb` (SILENCE_DB, or a profile's idle floor) from
 * `silentFromFrame` to the end. A hit
 * (`soundUntilFrame` null) is judged on the tail only. The level gate is the note's own: the render must clear the
 * floor somewhere from `noteFrame` on, or LevelFloorError; a note that went silent before its note-off reads `differs`.
 * Throws when the tail starts at or past the render's end (no tail frame to judge), or when the 10 ms before the
 * note-off lie outside the render or start before `noteFrame`.
 */
export function judgeRelease(
  holds: MrStatus,
  r: StereoRender,
  noteFrame: number,
  soundUntilFrame: number | null,
  silentFromFrame: number,
  silenceDb: number = SILENCE_DB,
): IcVerdict {
  const notePeakDb = requireStereoLevel(r, [noteFrame, r.left.length], "the note");
  requireInside(r, [silentFromFrame, r.left.length], "the tail");
  let beforeOffDb: number | null = null;
  if (soundUntilFrame !== null) {
    const beforeOff: Window = [soundUntilFrame - Math.round(SOUNDING_WINDOW_SECONDS * r.rate), soundUntilFrame];
    requireInside(r, beforeOff, "the 10 ms before the note-off");
    if (beforeOff[0] < noteFrame) {
      throw new Error(`the 10 ms before the note-off (frames ${span(beforeOff)}) start before the note frame ${noteFrame}`);
    }
    beforeOffDb = windowPeakDb(r, beforeOff[0], beforeOff[1]);
  }
  const sounding = beforeOffDb === null || beforeOffDb >= LEVEL_FLOOR_DB;
  const tailDb = windowPeakDb(r, silentFromFrame, r.left.length);
  const silent = tailDb < silenceDb;
  const last = lastAboveDbFrame(r, silenceDb);
  const belowFrom = last === null ? 0 : last + 1;
  const afterOn = (belowFrom - noteFrame) / r.rate;
  const afterOff = soundUntilFrame === null ? null : (belowFrom - soundUntilFrame) / r.rate;
  const belowWhen =
    `${afterOn.toFixed(3)} s after the note-on` + (afterOff === null ? "" : `, ${afterOff.toFixed(3)} s after the note-off`);
  return {
    status: pick(holds, sounding && silent),
    figure:
      (beforeOffDb === null
        ? ""
        : `last 10 ms before the note-off peaks at ${fmt(beforeOffDb)} dBFS against the ${LEVEL_FLOOR_DB} dBFS floor; `) +
      `tail from frame ${silentFromFrame} peaks at ${fmt(tailDb)} dBFS against ${fmt(silenceDb)}; ` +
      `below ${fmt(silenceDb)} from frame ${belowFrom} (${belowWhen})`,
    values: {
      noteFrame,
      notePeakDb: num(notePeakDb),
      soundUntilFrame,
      beforeNoteOffPeakDb: beforeOffDb === null ? null : num(beforeOffDb),
      silentFromFrame,
      tailPeakDb: num(tailDb),
      silenceDb,
      belowSilenceFromFrame: belowFrom,
      belowSilenceSecondsAfterNoteOn: afterOn,
      belowSilenceSecondsAfterNoteOff: afterOff,
    },
  };
}

/** The frame from which every sample is exactly 0 to the end of the render, counted also from `afterFrame` */
export function reportExactZero(r: StereoRender, afterFrame: number): IcVerdict {
  const last = lastNonZeroFrame(r);
  const zeroFrom = last === null ? 0 : last + 1;
  const never = zeroFrom >= r.left.length;
  return {
    status: "reported",
    figure: never
      ? `never within the render (${r.left.length} frames; last frame non-zero)`
      : `exactly 0 from frame ${zeroFrom}, ${zeroFrom - afterFrame} frames ` +
        `(${(((zeroFrom - afterFrame) / r.rate) * 1000).toFixed(1)} ms) after frame ${afterFrame}`,
    values: {
      zeroFromFrame: never ? null : zeroFrom,
      afterFrame,
      framesAfter: never ? null : zeroFrom - afterFrame,
      frames: r.left.length,
    },
  };
}

/** The shift of b against a, read by `reader` (no judgement; every window must clear the level floor, as a judged
 *  shift's must, so a figure is never read off silence) */
export function reportRatio(a: StereoRender, b: StereoRender, windows: Windows, reader: PitchReader): IcVerdict {
  const list = windowList(windows);
  const [from, to] = list[0];
  const peakA = Math.min(...list.map((w) => requireStereoLevel(a, w, "render a")));
  const peakB = Math.min(...list.map((w) => requireStereoLevel(b, w, "render b")));
  const reading = readShift(a, b, list, reader);
  return {
    status: "reported",
    figure: `${reader}: ${reading.semitones.toFixed(4)} st (ratio ${(2 ** (reading.semitones / 12)).toFixed(6)}), peaks ${fmt(peakA)} / ${fmt(peakB)} dBFS`,
    values: {
      reader,
      windowFrom: from,
      windowTo: to,
      windows: list.length,
      semitones: num(reading.semitones),
      ratio: num(2 ** (reading.semitones / 12)),
      peakDbA: num(peakA),
      peakDbB: num(peakB),
      ...reading.values,
    },
  };
}
