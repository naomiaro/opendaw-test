// Plain Node must load this file: no SDK value imports.
/**
 * The instrument contract audit's data profile: per instrument, what its manual (or a cited source constant) says
 * about pitch, tuning, velocity, onset and release, and which field writes isolate each claim. The rows
 * (`instrumentContractRows.ts`) expand a profile into scenes and judges; nothing here imports the SDK.
 *
 * Conventions the rows rely on:
 * - Every time is counted from the note-on (`pitchWindowMs`) or as stated (`releaseLimitSeconds`).
 * - `overrides.pitch` applies to both renders of the pitch row (keys 60 and 72), `overrides.tune` to both renders of
 *   the tune row, `overrides.tuning` to both renders of the tuning row (A4 440 and 466.16), `overrides.velocity` to
 *   both renders of the velocity row. Onset, release, determinism and varies read the factory default sound.
 * - The tune row's second render applies `overrides.tune` without any override on the control's own path, then the
 *   control's write (each path is written once: the engine reads every write back); `expectedSemitones` is the shift
 *   from the first render.
 * - A manual quote is copied verbatim from `packages/app/manual/public/devices/instruments/<file>` in the openDAW
 *   checkout pinned to the installed release; `where` is `<file>:<line>` or `<file>:<first>-<last>`.
 */
import type { InstrumentId, Override } from "../instrumentContractTypes";

export type Authority = { kind: "manual"; quote: string; where: string } | { kind: "source"; where: string };

export type PitchSpec =
  | {
      kind: "tracked";
      reader: "f0" | "partials" | "band-shift";
      /** The fundamental at key 60 with A4 = 440 and the pitch overrides applied; null where the reader reads only a shift */
      hzAtKey60: number | null;
      /** Only key 60 sounds (a Playfield pad hears its own note): the pitch row reads key 60 and expects key 72 silent */
      singleKey?: true;
      authority: Authority;
    }
  | { kind: "none"; authority: Authority };

export type VelocitySpec =
  | { kind: "rises"; marginDb: number; velocities: [number, number]; authority: Authority }
  /** `below`: two velocities under the accent threshold, byte-identical; `across`: one under, one over, differing */
  | { kind: "accent"; below: [number, number]; across: [number, number]; authority: Authority }
  | { kind: "reported"; authority: Authority };

export interface InstrumentProfile {
  id: InstrumentId;
  label: string;
  /** The `InstrumentFactories` key */
  factory: string;
  overrides: Partial<Record<"pitch" | "tune" | "tuning" | "velocity", readonly Override[]>>;
  pitch: PitchSpec;
  /** Where the pitch, tune and tuning rows read, in ms from the note-on */
  pitchWindowMs: [number, number];
  /**
   * The pitch and tune rows' tolerance in cents where the instrument's own model sits further from equal temperament
   * than the reader's tolerance allows (derived from cited constants, never fitted); absent: the reader's tolerance
   */
  pitchToleranceCents?: { cents: number; authority: Authority };
  /**
   * The pitch, tune and tuning scenes (and the band-shift control) hold `count` identical notes instead of one, each
   * note-on `releaseSeconds` or more (whole beats) after the previous one's, so each starts on an idle voice; the reader
   * sums its bands over every note's window (`pitchWindowMs` from each note-on). For a noise instrument whose read
   * varies with the noise: the summed read varies about 1/sqrt(count) as much. Band-shift only. An exception to one
   * note alone per A/B render, which holds only where each hit's noise is seeded from the hit counter, so both renders
   * hear the same seed sequence.
   */
  pitchHits?: { count: number; releaseSeconds: number; authority: Authority };
  /** The velocity the pitch, tune and tuning rows play, where velocity 1 changes the sound under the read (Cubed's
   *  accent); absent: 1 */
  pitchVelocity?: { velocity: number; authority: Authority };
  tuneControl: { path: string; value: number; expectedSemitones: number; authority: Authority } | null;
  projectTuning: { kind: "follows" | "ignores" | "reported"; authority: Authority };
  velocity: VelocitySpec;
  /** True: a held note sounds until its note-off and `releaseLimitSeconds` counts from the note-off. False: a hit
   *  that ends by itself, `releaseLimitSeconds` counts from the note-on. */
  sustains: boolean;
  /**
   * An instrument that is not silent with no note by its design: its idle row holds when every frame peaks at or
   * under `peakDb`, and passes the gate; its onset rows judge the first frame over `peakDb` + ONSET_OVER_FLOOR_DB
   * (instrumentContractJudges.ts) with the background before the note under `peakDb`; its release row the tail under
   * `peakDb`; release-zero is reported (never exactly 0). Absent: exact silence (every instrument but Cubed).
   */
  idleFloor?: { peakDb: number; authority: Authority };
  /** The first non-zero frame (over the idle floor + 20 dB with an `idleFloor`) lies in [noteFrame, noteFrame +
   *  onsetLimitFrames] at either page rate */
  onsetLimitFrames: number;
  onsetReason: string;
  /** Under −120 dBFS (under `idleFloor.peakDb` where given) from this many seconds after the note-off (sustains) or
   *  the note-on (hits) to the render's end */
  releaseLimitSeconds: number;
  releaseAuthority: Authority;
  /** Judged: exactly 0 from the same frame as the release limit to the render's end, by the cited authority */
  exactZero: { judged: false } | { judged: true; authority: Authority };
  /**
   * Two identical notes in one render: "varies" differ, "repeats" are identical; null: no claim, no row. The two notes
   * are compared over equal windows from their own note-ons, so the second must start only once the first is over:
   * a hit's second note-on lies at least `releaseLimitSeconds` after the first's (drums play Mono, a new hit cuts the
   * ringing one, crates/stock-devices/opendrum/opendrum/src/common.rs:13; the rim keeps its click filter and drive state while a voice is active,
   * rim.rs:80, and its `rest()` is a no-op, crates/stock-devices/opendrum/opendrum-device/src/lib.rs:89); a sustaining profile's second note-on lies
   * at least `releaseLimitSeconds` after the first's note-off. Each note's compared window is its own note-on plus
   * the same span, inside that spacing.
   */
  variesPerNote: { kind: "varies" | "repeats"; authority: Authority } | null;
}

/**
 * The velocity rows judge direction only ("level rises with velocity"); a ratio is the family audits' claim. 1 dB
 * keeps a level that does not move (0 dB) or moves by float noise well outside, and is under every step the manuals
 * or sources imply for velocity 1 → 0.5 (the identity laws give 6.02 dB).
 */
export const RISES_MARGIN_DB = 1;

/** C4 against A4 = 440 in equal temperament: key 60 is nine semitones under key 69 */
export const C4_HZ = 440 * 2 ** (-9 / 12);

/** The default onset limit and its reason, for a sound whose first sample at the note frame is 0 */
export const ONSET_ONE_FRAME = 1;
export const ONSET_ONE_FRAME_REASON =
  "a waveform starting at phase 0, or a gain ramp starting at 0, is 0 on the note frame itself and first non-zero " +
  "on the frame after it (noteFrame + 1); a sound that is non-zero on the note frame reads + 0";

export const manual = (where: string, quote: string): Authority => ({ kind: "manual", quote, where });
export const source = (where: string): Authority => ({ kind: "source", where });

/** The semitones between two values of a control that scales a frequency (Hz, or a factor) */
export const semitonesBetween = (from: number, to: number): number => 12 * Math.log2(to / from);
