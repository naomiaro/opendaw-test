// Plain Node must load this file: no SDK value imports.
/**
 * The instrument contract audit's judges: pure functions from renders and the row's expected values to a verdict.
 * They hold no instrument knowledge; every expectation is an argument. A judge never returns its `holds` status on a
 * render whose window is under LEVEL_FLOOR_DB: it throws LevelFloorError (judgeIdle and the report* functions excepted).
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
  PITCH_TOLERANCE_CENTS,
  readBandCentroids,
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

/** The project tuning row's shift: A4 moved from 440 to 466.16 Hz (not 2^(1/12): 466.16 is not exactly a semitone) */
export const TUNING_SHIFT_SEMITONES = 12 * Math.log2(466.16 / 440);

/** The partials reader's reading counts only with at least this many matched peaks */
export const MIN_MATCHED_PARTIALS = 3;

/**
 * The band-shift reader is coarse: on the same noise through one RBJ band-pass (Q 2) at f and 2f it read −10, +5, −30
 * and −63 cents at 48 kHz (f = 0.5, 1, 1.5, 3 kHz) and −3, −2, −34, −76 at 44.1 kHz: within 10 cents near 0.5..1 kHz,
 * 30..75 cents at 1.5..3 kHz. 50 cents keeps an 11-semitone pair (100 cents off) well outside. A profile judged by this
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

/** The first frame above this amplitude is reported beside the first non-zero frame */
const ONSET_REPORT_AMPLITUDE = 1e-6;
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

/** Exactly 0 before `noteFrame`; the first non-zero frame in [noteFrame, noteFrame + limitFrames] */
export function judgeOnset(holds: MrStatus, r: StereoRender, noteFrame: number, limitFrames: number): IcVerdict {
  const peakDb = requireStereoLevel(r, [noteFrame, r.left.length], "the note");
  const first = firstNonZeroFrame(r);
  const above = firstAboveFrame(r, ONSET_REPORT_AMPLITUDE);
  const ok = first !== null && first >= noteFrame && first <= noteFrame + limitFrames;
  const lag = first === null ? null : first - noteFrame;
  return {
    status: pick(holds, ok),
    figure:
      `first non-zero frame ${first} (${lag === null ? "none" : `${lag >= 0 ? "+" : ""}${lag}`} against note frame ` +
      `${noteFrame}, limit +${limitFrames}), first above 1e-6 ${above}`,
    values: {
      firstNonZeroFrame: first,
      firstAbove1e6Frame: above,
      noteFrame,
      limitFrames,
      lagFrames: lag,
      peakDb: num(peakDb),
    },
  };
}

interface ShiftReading {
  semitones: number;
  values: Record<string, number | string | null>;
}

/** The shift of b against a in semitones by `reader`; throws ReaderRefusedError when the reader refuses */
function readShift(a: StereoRender, b: StereoRender, window: Window, reader: PitchReader): ShiftReading {
  requireInside(a, window, "render a");
  requireInside(b, window, "render b");
  const [from, to] = window;
  switch (reader) {
    case "f0": {
      const fa = readF0WithClarity(a, from, to);
      const fb = readF0WithClarity(b, from, to);
      if (Number.isNaN(fa.hz) || Number.isNaN(fb.hz)) {
        throw new ReaderRefusedError(
          `f0 refused over frames ${span(window)}: clarity ${fa.clarity.toFixed(3)} (a), ${fb.clarity.toFixed(3)} (b), ` +
            `under the reader's floor`,
        );
      }
      return {
        semitones: cents(fa.hz, fb.hz) / 100,
        values: { hzA: fa.hz, hzB: fb.hz, clarityA: fa.clarity, clarityB: fb.clarity },
      };
    }
    case "partials": {
      const { semitones, matched } = readPartialShiftSemitones(a, b, from, to);
      if (Number.isNaN(semitones) || matched < MIN_MATCHED_PARTIALS) {
        throw new ReaderRefusedError(
          `partials refused over frames ${span(window)}: matched ${matched} peaks (shift ${fmt(semitones)} st), ` +
            `fewer than ${MIN_MATCHED_PARTIALS}`,
        );
      }
      return { semitones, values: { matched } };
    }
    case "band-shift": {
      const { centroidHzA, centroidHzB, semitones } = readBandCentroids(a, b, from, to);
      if (!Number.isFinite(semitones)) {
        throw new ReaderRefusedError(
          `band-shift refused over frames ${span(window)}: no band energy in the mono mix ` +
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
  window: Window,
  expectedSemitones: number,
  reader: PitchReader,
  extra: { ok: boolean; figure: string; values: Record<string, number | null> } | null,
): IcVerdict {
  const peakA = requireStereoLevel(a, window, "render a");
  const peakB = requireStereoLevel(b, window, "render b");
  const reading = readShift(a, b, window, reader);
  const errorCents = (reading.semitones - expectedSemitones) * 100;
  const tolerance = SHIFT_TOLERANCE_CENTS[reader];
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
 * Keys 60 (`r60`) and 72 (`r72`) an octave apart; with `expectedHz60`, each also within PITCH_TOLERANCE_CENTS of its
 * absolute frequency (f0 only: the other readers read a shift, no Hz)
 */
export function judgePitchRule(
  holds: MrStatus,
  r60: StereoRender,
  r72: StereoRender,
  window: Window,
  expectedHz60: number | null,
  reader: PitchReader,
): IcVerdict {
  if (expectedHz60 !== null && reader !== "f0") {
    throw new Error(`an absolute Hz needs the f0 reader, not ${reader}`);
  }
  let extra: Parameters<typeof shiftVerdict>[6] = null;
  if (expectedHz60 !== null) {
    requireStereoLevel(r60, window, "key 60");
    requireStereoLevel(r72, window, "key 72");
    const reading = readShift(r60, r72, window, "f0");
    const hz60 = reading.values.hzA as number, hz72 = reading.values.hzB as number;
    const off60 = cents(expectedHz60, hz60), off72 = cents(2 * expectedHz60, hz72);
    extra = {
      ok: Math.abs(off60) <= PITCH_TOLERANCE_CENTS && Math.abs(off72) <= PITCH_TOLERANCE_CENTS,
      figure: `key 60 ${hz60.toFixed(3)} Hz (${off60.toFixed(2)} c), key 72 ${hz72.toFixed(3)} Hz (${off72.toFixed(2)} c) against ${expectedHz60.toFixed(3)} / ${(2 * expectedHz60).toFixed(3)} Hz`,
      values: { expectedHz60, centsOff60: num(off60), centsOff72: num(off72) },
    };
  }
  return shiftVerdict(holds, r60, r72, window, 12, reader, extra);
}

/** b shifted against a by `expectedSemitones` (tune and tuning rows) */
export function judgeShift(
  holds: MrStatus,
  a: StereoRender,
  b: StereoRender,
  window: Window,
  expectedSemitones: number,
  reader: PitchReader,
): IcVerdict {
  return shiftVerdict(holds, a, b, window, expectedSemitones, reader, null);
}

function firstDifferingFrame(a: StereoRender, b: StereoRender): number | null {
  const length = Math.min(a.left.length, b.left.length);
  for (let i = 0; i < length; i++) {
    if (!Object.is(a.left[i], b.left[i]) || !Object.is(a.right[i], b.right[i])) return i;
  }
  return a.left.length === b.left.length ? null : length;
}

async function hashes(a: StereoRender, b: StereoRender) {
  const [shaA, shaB] = await Promise.all([renderSha256(a), renderSha256(b)]);
  return { shaA, shaB, equal: shaA === shaB };
}

/** Byte-identical renders, and `a` clears the level floor */
export async function judgeIdentical(holds: MrStatus, a: StereoRender, b: StereoRender): Promise<IcVerdict> {
  const peakA = requireStereoLevel(a, [0, a.left.length], "render a");
  const { shaA, shaB, equal } = await hashes(a, b);
  const differing = firstDifferingFrame(a, b);
  return {
    status: pick(holds, equal),
    figure: equal
      ? `identical (SHA-256 ${shaA.slice(0, SHA_PREFIX)})`
      : `differ from frame ${differing} (SHA-256 ${shaA.slice(0, SHA_PREFIX)} against ${shaB.slice(0, SHA_PREFIX)})`,
    values: {
      shaA: shaA.slice(0, SHA_PREFIX),
      shaB: shaB.slice(0, SHA_PREFIX),
      firstDifferingFrame: differing,
      peakDbA: num(peakA),
    },
  };
}

/** The frames of `window`, both channels */
function slice(r: StereoRender, [from, to]: Window): StereoRender {
  return { left: r.left.subarray(from, to), right: r.right.subarray(from, to), rate: r.rate };
}

/** Renders that differ within `window` (hashed over the window only), both clearing the level floor there */
export async function judgeDiffers(holds: MrStatus, a: StereoRender, b: StereoRender, window: Window): Promise<IcVerdict> {
  const peakA = requireStereoLevel(a, window, "render a");
  const peakB = requireStereoLevel(b, window, "render b");
  const wa = slice(a, window), wb = slice(b, window);
  const { shaA, shaB, equal } = await hashes(wa, wb);
  const offset = firstDifferingFrame(wa, wb);
  const differing = offset === null ? null : window[0] + offset;
  return {
    status: pick(holds, !equal),
    figure:
      (equal
        ? `identical over frames ${span(window)}`
        : `differ from frame ${differing}`) +
      ` (window SHA-256 ${shaA.slice(0, SHA_PREFIX)}${equal ? "" : ` against ${shaB.slice(0, SHA_PREFIX)}`})`,
    values: {
      shaA: shaA.slice(0, SHA_PREFIX),
      shaB: shaB.slice(0, SHA_PREFIX),
      firstDifferingFrame: differing,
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
 * 10 ms before its note-off, and the output is under SILENCE_DB from `silentFromFrame` to the end. A hit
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
  const silent = tailDb < SILENCE_DB;
  const last = lastAboveDbFrame(r, SILENCE_DB);
  const belowFrom = last === null ? 0 : last + 1;
  return {
    status: pick(holds, sounding && silent),
    figure:
      (beforeOffDb === null
        ? ""
        : `last 10 ms before the note-off peaks at ${fmt(beforeOffDb)} dBFS against the ${LEVEL_FLOOR_DB} dBFS floor; `) +
      `tail from frame ${silentFromFrame} peaks at ${fmt(tailDb)} dBFS against ${fmt(SILENCE_DB)}; ` +
      `below ${fmt(SILENCE_DB)} from frame ${belowFrom}`,
    values: {
      noteFrame,
      notePeakDb: num(notePeakDb),
      soundUntilFrame,
      beforeNoteOffPeakDb: beforeOffDb === null ? null : num(beforeOffDb),
      silentFromFrame,
      tailPeakDb: num(tailDb),
      belowSilenceFromFrame: belowFrom,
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

/** The shift of b against a, read by `reader` (no judgement, no level floor; levels reported) */
export function reportRatio(a: StereoRender, b: StereoRender, window: Window, reader: PitchReader): IcVerdict {
  const [from, to] = window;
  const peakA = windowPeakDb(a, from, to), peakB = windowPeakDb(b, from, to);
  const reading = readShift(a, b, window, reader);
  return {
    status: "reported",
    figure: `${reader}: ${reading.semitones.toFixed(4)} st (ratio ${(2 ** (reading.semitones / 12)).toFixed(6)}), peaks ${fmt(peakA)} / ${fmt(peakB)} dBFS`,
    values: {
      reader,
      windowFrom: from,
      windowTo: to,
      semitones: num(reading.semitones),
      ratio: num(2 ** (reading.semitones / 12)),
      peakDbA: num(peakA),
      peakDbB: num(peakB),
      ...reading.values,
    },
  };
}
