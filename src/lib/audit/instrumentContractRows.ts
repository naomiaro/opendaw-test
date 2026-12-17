// Plain Node must load this file: no SDK value imports.
/**
 * The instrument contract audit's rows: each profile (`instrumentContractProfiles/`) expanded into scenes and a judge
 * per check, then the Composite identity row, then the positive controls (`control-*`, each must read `differs`).
 * Rows name scenes, never renders: the page renders each scene through `SceneCache`, so identical scenes (the
 * default note serves onset, release, determinism's first render, pitch 60, tuning 440 and velocity 1) render once.
 *
 * Scene timing: 120 bpm, one note of one beat (960 pulses) at bar 2 (pulse 3840, frame 96 000 at 48 kHz, on the
 * 10-pulse grid), velocity 1 (a profile's `pitchVelocity` in its pitch, tune and tuning scenes), A4 440; the
 * off-grid onset row at 130 bpm, pulse 3847 (a fractional frame at both page rates). Every scene of a profile at one
 * bpm lasts as long as its default scene: the note-on, then the note (sustaining profiles) and the release limit, or
 * the pitch window if it ends later, then TAIL_SECONDS. Every A/B render holds one note, first and alone (the note's
 * Design, Seeding: per-note variation is seeded by a note counter); `varies` holds two, and a profile's `pitchHits`
 * (the clap: its hits reseeded from the hit counter, so both renders hear the same seeds) its pitch, tune and tuning
 * scenes hold that many, each lasting to the last hit's pitch window.
 */
import { fmt, LEVEL_FLOOR_DB, LevelFloorError, num } from "./audioEffectSemanticsJudges";
import type { MrStatus } from "./mixerRoutingJudges";
import {
  DIFFERS_WITHIN_DB,
  judgeDiffers,
  judgeIdentical,
  judgeIdle,
  judgeIdleUnder,
  judgeOnset,
  judgeOnsetOverFloor,
  judgePitchRule,
  judgeQuieter,
  judgeRelease,
  judgeRepeats,
  judgeShift,
  ONSET_OVER_FLOOR_DB,
  ReaderRefusedError,
  REPEAT_FLOOR_DB,
  reportExactZero,
  reportRatio,
  TUNING_SHIFT_SEMITONES,
  type IcVerdict,
  type PitchReader,
  type Window,
  type Windows,
} from "./instrumentContractJudges";
import { PROFILES, type Authority, type InstrumentProfile } from "./instrumentContractProfiles";
import { C4_HZ, source } from "./instrumentContractProfiles/types";
import { PITCH_TOLERANCE_CENTS, readF0WithClarity, windowPeakDb } from "./instrumentContractReaders";
import {
  INSTRUMENT_IDS,
  noteFrame,
  sceneKey,
  type InstrumentId,
  type Override,
  type Scene,
  type SceneNote,
  type StereoRender,
} from "./instrumentContractTypes";

export const CHECKS = [
  "idle", "onset", "onset-offgrid", "pitch", "tune", "tuning", "velocity", "release", "release-zero", "determinism",
  "determinism-twin", "varies", "composite-identity", "control",
] as const;

export type Check = (typeof CHECKS)[number];

export interface ContractRow {
  id: string;
  check: Check;
  instrument: InstrumentId;
  claim: string;
  authority: Authority;
  expected: MrStatus;
  scenes: readonly Scene[];
  judge: (renders: readonly StereoRender[], rate: number) => IcVerdict | Promise<IcVerdict>;
  gate?: true;
}

export const BPM = 120;
export const A4_HZ = 440;
/** The tuning row's moved A4 (inside BaseFrequencyRange) */
export const TUNED_A4_HZ = 466.16;
/** Bar 2 at 4/4 */
export const NOTE_PULSE = 3840;
/** One beat */
export const NOTE_PULSES = 960;
export const OFFGRID_BPM = 130;
/** Off the 10-pulse grid; its frame is fractional at 48 and 44.1 kHz (the engine floors it, ppqn.rs:50-52) */
export const OFFGRID_PULSE = 3847;
/** Every scene runs this long past the last window a judge reads, so a tail window is never empty */
export const TAIL_SECONDS = 0.25;
/** The rig's note region (`CONTRACT_REGION_PULSES` in `instrumentContractBuilders.ts`, which imports the SDK; the
 *  rows' test asserts the two agree) */
export const REGION_PULSES = 16 * 4 * 960;
/** One render quantum, the onset control's shift */
const QUANTUM_FRAMES = 128;
const PULSES_PER_BEAT = 960;

const IDLE_AUTHORITY = source(
  "no note, no output: the audit's gate (debug/2026-12-17-instrument-contract/note.md, Design); a running sequencer or " +
    "a constant in a filter path (crates/stock-devices/device-tubular/src/fx.rs:94,115-117: +1e-8 on the filter's " +
    "output, bypassed while Cutoff is 1) would make it non-zero",
);
const DETERMINISM_AUTHORITY = source(
  "the SDK's determinism design (note chance from a hash of TimelineBox.seed, \"the same project always keeps the " +
    "same notes\", openDAW 81e26f3c9) and the export regression audit's byte-identical renders across runs",
);
const TWIN_AUTHORITY = source(
  "a second unit of the same factory (new UUIDs) is not claimed identical: UUID order sets the summing order " +
    "(src/demos/export/CLAUDE.md); reported only",
);
const COMPOSITE_IDENTITY_AUTHORITY = source(
  "crates/engine/src/composite.rs:136-151: the layer's strip (SlotStrip, a ChannelStripProcessor) between the layer's " +
    "instrument and the sum. crates/engine-env/src/channel_strip.rs:118-124: at 0 dB and centre the balance law gives " +
    "(1 - max(pan, 0)) x gain = 1 and (1 + min(pan, 0)) x gain = 1, gain = db_to_gain(0) = powf(10, 0) = 1 " +
    "(crates/math/src/lib.rs:130-132); the targets jump on the first chunk (processing false until then, :90, " +
    "set(…, self.processing), :120-123, true after the first apply, :172), so the settled path multiplies each sample " +
    "by 1 x 1 (:163-170): identity expected",
);

const expectedFor = (authority: Authority): MrStatus => (authority.kind === "manual" ? "as-claimed" : "as-source");
const beatSeconds = (bpm: number): number => 60 / bpm;
const pulseSeconds = (pulse: number, bpm: number): number => (pulse / PULSES_PER_BEAT) * beatSeconds(bpm);
const msFrames = (ms: number, rate: number): number => Math.round((ms * rate) / 1000);
const secondsFrames = (seconds: number, rate: number): number => Math.ceil(seconds * rate);
const ceilMs = (seconds: number): number => Math.ceil(seconds * 1000) / 1000;

/** The time a profile's note needs after its note-on: the note and its release (or a hit's release from the note-on),
 *  or the pitch window if it ends later */
function afterNoteOnSeconds(profile: InstrumentProfile, bpm: number): number {
  const note = pulseSeconds(NOTE_PULSES, bpm);
  const release = profile.sustains ? note + profile.releaseLimitSeconds : profile.releaseLimitSeconds;
  return Math.max(release, note, profile.pitchWindowMs[1] / 1000);
}

/** The default scene's length for `profile` with its note at `pulse` */
export function sceneSeconds(profile: InstrumentProfile, pulse = NOTE_PULSE, bpm = BPM): number {
  return ceilMs(pulseSeconds(pulse, bpm) + afterNoteOnSeconds(profile, bpm) + TAIL_SECONDS);
}

interface SceneOptions {
  key?: number;
  velocity?: number;
  baseFrequency?: number;
  overrides?: readonly Override[];
  variant?: Scene["variant"];
  fresh?: true;
  pulse?: number;
  bpm?: number;
  /** Replaces the one note (varies: two; idle: none) */
  notes?: readonly SceneNote[];
  seconds?: number;
}

function sceneOf(profile: InstrumentProfile, options: SceneOptions = {}): Scene {
  const pulse = options.pulse ?? NOTE_PULSE;
  const bpm = options.bpm ?? BPM;
  const notes = options.notes ?? [
    { positionPpqn: pulse, durationPpqn: NOTE_PULSES, key: options.key ?? 60, velocity: options.velocity ?? 1 },
  ];
  const scene: Scene = {
    instrument: profile.id,
    notes,
    bpm,
    baseFrequency: options.baseFrequency ?? A4_HZ,
    overrides: options.overrides ?? [],
    seconds: options.seconds ?? sceneSeconds(profile, pulse, bpm),
    variant: options.variant ?? "main",
  };
  return options.fresh === true ? { ...scene, fresh: true } : scene;
}

const defaultNoteFrame = (rate: number): number => noteFrame(NOTE_PULSE, BPM, rate);
const defaultNoteOffFrame = (rate: number): number => noteFrame(NOTE_PULSE + NOTE_PULSES, BPM, rate);

function pitchWindow(profile: InstrumentProfile, rate: number): Window {
  const nf = defaultNoteFrame(rate);
  return [nf + msFrames(profile.pitchWindowMs[0], rate), nf + msFrames(profile.pitchWindowMs[1], rate)];
}

/** The pulses between two of a profile's pitch hits: its `pitchHits.releaseSeconds` rounded up to whole beats */
export function pitchHitSpacingPulses(profile: InstrumentProfile): number {
  const hits = profile.pitchHits;
  if (hits === undefined) throw new Error(`${profile.id} plays one pitch note, not hits`);
  return Math.ceil(hits.releaseSeconds / beatSeconds(BPM)) * PULSES_PER_BEAT;
}

const pitchHitPulse = (profile: InstrumentProfile, k: number): number => NOTE_PULSE + k * pitchHitSpacingPulses(profile);

/** A pitch, tune or tuning scene: the one default note, or the profile's `pitchHits`, the scene lasting to the last
 *  hit's pitch window (or note) and TAIL_SECONDS */
function pitchSceneOf(profile: InstrumentProfile, options: SceneOptions): Scene {
  const hits = profile.pitchHits;
  if (hits === undefined) return sceneOf(profile, options);
  const notes = Array.from({ length: hits.count }, (_, k): SceneNote => ({
    positionPpqn: pitchHitPulse(profile, k), durationPpqn: NOTE_PULSES, key: options.key ?? 60, velocity: options.velocity ?? 1,
  }));
  const last = notes[notes.length - 1].positionPpqn;
  if (last + NOTE_PULSES > REGION_PULSES) throw new Error(`${profile.id}: its last pitch hit (pulse ${last}) is past the region`);
  const afterLast = Math.max(pulseSeconds(NOTE_PULSES, BPM), profile.pitchWindowMs[1] / 1000);
  return sceneOf(profile, { ...options, notes, seconds: ceilMs(pulseSeconds(last, BPM) + afterLast + TAIL_SECONDS) });
}

/** The pitch reader's window, or one per pitch hit (each from its own note frame, all of one length) */
function pitchWindows(profile: InstrumentProfile, rate: number): Windows {
  const hits = profile.pitchHits;
  if (hits === undefined) return pitchWindow(profile, rate);
  const [fromMs, toMs] = profile.pitchWindowMs;
  return Array.from({ length: hits.count }, (_, k): Window => {
    const nf = noteFrame(pitchHitPulse(profile, k), BPM, rate);
    return [nf + msFrames(fromMs, rate), nf + msFrames(toMs, rate)];
  });
}

/** From the note frame to the render's end */
const noteWindow = (r: StereoRender): Window => [defaultNoteFrame(r.rate), r.left.length];

/** The frame from which the release row expects silence: the release limit after the note-off (sustains) or the note-on */
function releaseFromFrame(profile: InstrumentProfile, rate: number): number {
  const from = profile.sustains ? defaultNoteOffFrame(rate) : defaultNoteFrame(rate);
  return from + secondsFrames(profile.releaseLimitSeconds, rate);
}

function readerOf(profile: InstrumentProfile, what: string): PitchReader {
  if (profile.pitch.kind !== "tracked") throw new Error(`${what} of ${profile.id} needs a pitch reader; its pitch is untracked`);
  return profile.pitch.reader;
}

function two(renders: readonly StereoRender[], id: string): [StereoRender, StereoRender] {
  if (renders.length !== 2) throw new Error(`${id} takes two renders, given ${renders.length}`);
  return [renders[0], renders[1]];
}

function one(renders: readonly StereoRender[], id: string): StereoRender {
  if (renders.length !== 1) throw new Error(`${id} takes one render, given ${renders.length}`);
  return renders[0];
}

function requireNoteLevel(r: StereoRender, [from, to]: Window, what: string): number {
  const peak = windowPeakDb(r, from, to);
  if (!(peak >= LEVEL_FLOOR_DB)) {
    throw new LevelFloorError(`${what} peaks at ${fmt(peak)} dBFS over frames ${from}..${to}, under the ${LEVEL_FLOOR_DB} dBFS floor`);
  }
  return peak;
}

/** Playfield: key 60's f0 within PITCH_TOLERANCE_CENTS of `expectedHz`, and key 72 (another pad's note) exactly silent */
export function judgeSingleKeyPitch(
  holds: MrStatus,
  r60: StereoRender,
  r72: StereoRender,
  window: Window,
  expectedHz: number,
): IcVerdict {
  const [from, to] = window;
  if (!(from >= 0 && from < to && to <= r60.left.length)) {
    throw new Error(`key 60: frames ${from}..${to} lie outside the render's 0..${r60.left.length}`);
  }
  const peak = requireNoteLevel(r60, window, "key 60");
  const { hz, clarity } = readF0WithClarity(r60, from, to);
  if (Number.isNaN(hz)) throw new ReaderRefusedError(`f0 refused over frames ${from}..${to}: clarity ${clarity.toFixed(3)}`);
  const off = 1200 * Math.log2(hz / expectedHz);
  const idle72 = judgeIdle(holds, r72);
  const ok = Math.abs(off) <= PITCH_TOLERANCE_CENTS && idle72.status === holds;
  return {
    status: ok ? holds : "differs",
    figure:
      `key 60 ${hz.toFixed(3)} Hz against ${expectedHz.toFixed(3)} (${off >= 0 ? "+" : ""}${off.toFixed(2)} cents, ` +
      `tolerance ${PITCH_TOLERANCE_CENTS}); key 72: ${idle72.figure}`,
    values: {
      hz60: hz,
      clarity60: clarity,
      expectedHz60: expectedHz,
      centsOff60: num(off),
      toleranceCents: PITCH_TOLERANCE_CENTS,
      peakDb60: num(peak),
      key72FirstNonZeroFrame: idle72.values.firstNonZeroFrame,
      key72PeakDb: idle72.values.peakDb,
    },
  };
}

/** Every sample exactly 0 from `fromFrame` to the end, on a note that clears the level floor from `noteFrame` on */
export function judgeExactZeroFrom(holds: MrStatus, r: StereoRender, noteFrame: number, fromFrame: number): IcVerdict {
  if (!(fromFrame >= 0 && fromFrame < r.left.length)) {
    throw new Error(`the exact-zero span from frame ${fromFrame} lies outside the render's 0..${r.left.length}`);
  }
  requireNoteLevel(r, [noteFrame, r.left.length], "the note");
  const report = reportExactZero(r, fromFrame);
  const zeroFrom = report.values.zeroFromFrame;
  const ok = typeof zeroFrom === "number" && zeroFrom <= fromFrame;
  return {
    status: ok ? holds : "differs",
    figure: `${report.figure}; judged exactly 0 from frame ${fromFrame}`,
    values: { ...report.values, judgedFromFrame: fromFrame },
  };
}

/** Both renders' peaks over the note, and the step between them (no judgement) */
function reportLevels(a: StereoRender, b: StereoRender): IcVerdict {
  const [from, to] = noteWindow(a);
  const peakA = windowPeakDb(a, from, to), peakB = windowPeakDb(b, from, to);
  return {
    status: "reported",
    figure: `${fmt(peakA)} against ${fmt(peakB)} dBFS (step ${fmt(peakA - peakB)} dB)`,
    values: { peakDbA: num(peakA), peakDbB: num(peakB), stepDb: num(peakA - peakB), windowFrom: from, windowTo: to },
  };
}

/** Two same-length slices of one render, from each note's own note-on */
function noteSlices(r: StereoRender, first: number, second: number): [StereoRender, StereoRender, number] {
  const span = second - first;
  if (!(first >= 0 && span > 0 && second + span <= r.left.length)) {
    throw new Error(`the two notes' windows (from ${first} and ${second}, ${span} frames each) lie outside the render's 0..${r.left.length}`);
  }
  const at = (from: number): StereoRender => ({
    left: r.left.subarray(from, from + span), right: r.right.subarray(from, from + span), rate: r.rate,
  });
  return [at(first), at(second), span];
}

/**
 * The second note's pulse: an even number of beats, at least the first note's sound (a hit's release from its
 * note-on, a held note's duration plus its release) after the first. Even: one beat at 120 bpm is 24 000 frames at
 * 48 kHz, 187.5 render quanta of 128, so two beats put the second note on the same place in its quantum as the first,
 * and a per-quantum difference cannot read as per-note variation. At 44.1 kHz one beat is 22 050 frames (172.27
 * quanta) and no spacing under 64 beats aligns quanta, so a 44.1 kHz `varies` reading also carries the quantum phase.
 */
export function variesSecondPulse(profile: InstrumentProfile): number {
  const needSeconds = (profile.sustains ? pulseSeconds(NOTE_PULSES, BPM) : 0) + profile.releaseLimitSeconds;
  const atLeast = Math.ceil(needSeconds / beatSeconds(BPM));
  const beats = atLeast + (atLeast % 2);
  const pulse = NOTE_PULSE + beats * PULSES_PER_BEAT;
  if (pulse + NOTE_PULSES > REGION_PULSES) throw new Error(`${profile.id}: the varies row's second note (pulse ${pulse}) is past the region`);
  return pulse;
}

function variesScene(profile: InstrumentProfile): Scene {
  const second = variesSecondPulse(profile);
  const note = (positionPpqn: number): SceneNote => ({ positionPpqn, durationPpqn: NOTE_PULSES, key: 60, velocity: 1 });
  const span = pulseSeconds(second - NOTE_PULSE, BPM);
  return sceneOf(profile, {
    notes: [note(NOTE_PULSE), note(second)],
    seconds: ceilMs(pulseSeconds(second, BPM) + span + TAIL_SECONDS),
  });
}

/** Judges the varies scene's two notes as differing audibly (`varies`) or the same under the repeat floor (`repeats`) */
function judgeVaries(holds: MrStatus, kind: "varies" | "repeats", profile: InstrumentProfile) {
  const second = variesSecondPulse(profile);
  return async (renders: readonly StereoRender[], rate: number): Promise<IcVerdict> => {
    const r = one(renders, `varies-${profile.id}`);
    const [a, b, span] = noteSlices(r, noteFrame(NOTE_PULSE, BPM, rate), noteFrame(second, BPM, rate));
    return kind === "varies" ? judgeDiffers(holds, a, b, [0, span]) : judgeRepeats(holds, a, b);
  };
}

function profileRows(profile: InstrumentProfile): ContractRow[] {
  const id = profile.id;
  const rows: ContractRow[] = [];
  const base = sceneOf(profile);
  const add = (row: Omit<ContractRow, "instrument">) => rows.push({ ...row, instrument: id });

  /** The instrument's idle floor in dBFS; null: exact silence */
  const floor = profile.idleFloor?.peakDb ?? null;
  add({
    id: `idle-${id}`, check: "idle", gate: true, authority: profile.idleFloor?.authority ?? IDLE_AUTHORITY,
    expected: "as-source",
    claim:
      floor === null
        ? "with no note the output is exactly 0 on every frame and channel"
        : `with no note every frame peaks at or under the idle floor, ${floor} dBFS (not silent by design)`,
    scenes: [sceneOf(profile, { notes: [] })],
    judge: (renders) =>
      floor === null ? judgeIdle("as-source", one(renders, `idle-${id}`)) : judgeIdleUnder("as-source", one(renders, `idle-${id}`), floor),
  });

  const onsetAuthority = source(`crates/dsp/src/ppqn.rs:50-52 (the note frame, floored); ${profile.onsetReason}`);
  const onsetAt = (r: StereoRender, nf: number): IcVerdict =>
    floor === null
      ? judgeOnset("as-source", r, nf, profile.onsetLimitFrames)
      : judgeOnsetOverFloor("as-source", r, nf, profile.onsetLimitFrames, floor);
  add({
    id: `onset-${id}`, check: "onset", authority: onsetAuthority, expected: "as-source",
    claim:
      floor === null
        ? `exactly 0 before the note frame; the first non-zero frame within +${profile.onsetLimitFrames} of it`
        : `at or under the idle floor (${floor} dBFS) before the note frame; the first frame over ` +
          `${floor + ONSET_OVER_FLOOR_DB} dBFS within +${profile.onsetLimitFrames} of it`,
    scenes: [base],
    judge: (renders, rate) => onsetAt(one(renders, `onset-${id}`), defaultNoteFrame(rate)),
  });
  add({
    id: `onset-offgrid-${id}`, check: "onset-offgrid", authority: onsetAuthority, expected: "as-source",
    claim: `off the grid (pulse ${OFFGRID_PULSE} at ${OFFGRID_BPM} bpm, a fractional frame floored): as the onset row`,
    scenes: [sceneOf(profile, { pulse: OFFGRID_PULSE, bpm: OFFGRID_BPM })],
    judge: (renders, rate) => onsetAt(one(renders, `onset-offgrid-${id}`), noteFrame(OFFGRID_PULSE, OFFGRID_BPM, rate)),
  });

  /** The profile's own pitch tolerance for the pitch and tune rows; null: the reader's */
  const tolerance = profile.pitchToleranceCents?.cents ?? null;
  /** The pitch, tune and tuning scenes' velocity */
  const pitchVelocity = profile.pitchVelocity?.velocity ?? 1;
  const pitch = profile.pitch;
  if (pitch.kind === "tracked") {
    const overrides = profile.overrides.pitch ?? [];
    const holds = expectedFor(pitch.authority);
    if (pitch.singleKey === true) {
      if (pitch.hzAtKey60 === null) throw new Error(`${id}: a single-key pitch row needs an absolute Hz`);
      const hz = pitch.hzAtKey60;
      add({
        id: `pitch-${id}`, check: "pitch", authority: pitch.authority, expected: holds,
        claim: `key 60 sounds at ${hz.toFixed(3)} Hz (f0); key 72 is another pad's note and stays silent`,
        scenes: [
          sceneOf(profile, { overrides, velocity: pitchVelocity }),
          sceneOf(profile, { key: 72, overrides, velocity: pitchVelocity }),
        ],
        judge: (renders, rate) => {
          const [r60, r72] = two(renders, `pitch-${id}`);
          return judgeSingleKeyPitch(holds, r60, r72, pitchWindow(profile, rate), hz);
        },
      });
    } else {
      add({
        id: `pitch-${id}`, check: "pitch", authority: pitch.authority, expected: holds,
        claim:
          `keys 60 and 72 an octave apart (${pitch.reader})` +
          (pitch.hzAtKey60 === null ? "" : `, key 60 at ${pitch.hzAtKey60.toFixed(3)} Hz`) +
          (tolerance === null ? "" : `, within the profile's ${tolerance.toFixed(2)} cents`),
        scenes: [
          pitchSceneOf(profile, { overrides, velocity: pitchVelocity }),
          pitchSceneOf(profile, { key: 72, overrides, velocity: pitchVelocity }),
        ],
        judge: (renders, rate) => {
          const [r60, r72] = two(renders, `pitch-${id}`);
          return judgePitchRule(holds, r60, r72, pitchWindows(profile, rate), pitch.hzAtKey60, pitch.reader, tolerance);
        },
      });
    }
  }

  const tune = profile.tuneControl;
  if (tune !== null) {
    const reader = readerOf(profile, "the tune row");
    const overrides = profile.overrides.tune ?? [];
    const write: Override = { path: tune.path, value: tune.value, reason: `the tune control's test value` };
    const holds = expectedFor(tune.authority);
    add({
      id: `tune-${id}`, check: "tune", authority: tune.authority, expected: holds,
      claim: `'${tune.path}' = ${tune.value} moves the pitch by ${tune.expectedSemitones} semitones (${reader})`,
      // an override on the tune path itself is dropped from the second scene: the engine reads each write back, and
      // a path written twice fails the first read-back
      scenes: [
        pitchSceneOf(profile, { overrides, velocity: pitchVelocity }),
        pitchSceneOf(profile, {
          overrides: [...overrides.filter((override) => override.path !== tune.path), write],
          velocity: pitchVelocity,
        }),
      ],
      judge: (renders, rate) => {
        const [a, b] = two(renders, `tune-${id}`);
        return judgeShift(holds, a, b, pitchWindows(profile, rate), tune.expectedSemitones, reader, tolerance);
      },
    });
  }

  {
    const tuning = profile.projectTuning;
    const overrides = profile.overrides.tuning ?? [];
    const scenes = [
      pitchSceneOf(profile, { overrides, velocity: pitchVelocity }),
      pitchSceneOf(profile, { overrides, baseFrequency: TUNED_A4_HZ, velocity: pitchVelocity }),
    ];
    const rowId = `tuning-${id}`;
    if (tuning.kind === "ignores") {
      const holds = expectedFor(tuning.authority);
      add({
        id: rowId, check: "tuning", authority: tuning.authority, expected: holds, scenes,
        claim: `ignores the project's A4: A4 ${A4_HZ} and ${TUNED_A4_HZ} Hz render byte-identical`,
        // the level floor on the note's own windows: a sound elsewhere in the render must not stand for the note
        judge: (renders, rate) => judgeIdentical(holds, ...two(renders, rowId), pitchWindows(profile, rate)),
      });
    } else {
      const reader = readerOf(profile, "the tuning row");
      if (tuning.kind === "follows") {
        const holds = expectedFor(tuning.authority);
        add({
          id: rowId, check: "tuning", authority: tuning.authority, expected: holds, scenes,
          claim: `follows the project's A4: ${A4_HZ} → ${TUNED_A4_HZ} Hz moves the pitch by ${TUNING_SHIFT_SEMITONES.toFixed(4)} semitones (${reader})`,
          judge: (renders, rate) => {
            const [a, b] = two(renders, rowId);
            return judgeShift(holds, a, b, pitchWindows(profile, rate), TUNING_SHIFT_SEMITONES, reader);
          },
        });
      } else {
        add({
          id: rowId, check: "tuning", authority: tuning.authority, expected: "reported", scenes,
          claim: `no claim on the project's A4: the shift read with A4 ${A4_HZ} → ${TUNED_A4_HZ} Hz (${reader})`,
          judge: (renders, rate) => {
            const [a, b] = two(renders, rowId);
            return reportRatio(a, b, pitchWindows(profile, rate), reader);
          },
        });
      }
    }
  }

  {
    const velocity = profile.velocity;
    const overrides = profile.overrides.velocity ?? [];
    const at = (v: number) => sceneOf(profile, { velocity: v, overrides });
    if (velocity.kind === "rises") {
      const [loud, quiet] = velocity.velocities;
      const holds = expectedFor(velocity.authority);
      add({
        id: `velocity-${id}`, check: "velocity", authority: velocity.authority, expected: holds,
        claim: `velocity ${fmt(quiet)} peaks at least ${velocity.marginDb} dB under velocity ${fmt(loud)}`,
        scenes: [at(loud), at(quiet)],
        judge: (renders) => {
          const [a, b] = two(renders, `velocity-${id}`);
          return judgeQuieter(holds, a, b, noteWindow(a), velocity.marginDb);
        },
      });
    } else if (velocity.kind === "accent") {
      const holds = expectedFor(velocity.authority);
      add({
        id: `velocity-below-${id}`, check: "velocity", authority: velocity.authority, expected: holds,
        claim: `velocities ${fmt(velocity.below[0])} and ${fmt(velocity.below[1])}, both under the accent threshold, render byte-identical`,
        scenes: [at(velocity.below[0]), at(velocity.below[1])],
        judge: (renders) => judgeIdentical(holds, ...two(renders, `velocity-below-${id}`)),
      });
      add({
        id: `velocity-across-${id}`, check: "velocity", authority: velocity.authority, expected: holds,
        claim: `velocities ${fmt(velocity.across[0])} and ${fmt(velocity.across[1])}, across the accent threshold, differ over the note`,
        scenes: [at(velocity.across[0]), at(velocity.across[1])],
        judge: (renders) => {
          const [a, b] = two(renders, `velocity-across-${id}`);
          return judgeDiffers(holds, a, b, noteWindow(a));
        },
      });
    } else {
      add({
        id: `velocity-${id}`, check: "velocity", authority: velocity.authority, expected: "reported",
        claim: "no level claim: the peaks at velocity 1 and 0.5 are shown",
        scenes: [at(1), at(0.5)],
        judge: (renders) => reportLevels(...two(renders, `velocity-${id}`)),
      });
    }
  }

  {
    const holds = expectedFor(profile.releaseAuthority);
    const from = profile.sustains ? "note-off" : "note-on";
    add({
      id: `release-${id}`, check: "release", authority: profile.releaseAuthority, expected: holds,
      claim:
        (profile.sustains ? "still sounding in the 10 ms before the note-off; " : "") +
        `under ${floor === null ? "−120 dBFS" : `the idle floor, ${floor} dBFS,`} from ${profile.releaseLimitSeconds} s ` +
        `after the ${from} to the render's end`,
      scenes: [base],
      judge: (renders, rate) =>
        judgeRelease(
          holds, one(renders, `release-${id}`), defaultNoteFrame(rate),
          profile.sustains ? defaultNoteOffFrame(rate) : null, releaseFromFrame(profile, rate), floor ?? undefined,
        ),
    });
    const zero = profile.exactZero;
    if (zero.judged) {
      const zeroHolds = expectedFor(zero.authority);
      add({
        id: `release-zero-${id}`, check: "release-zero", authority: zero.authority, expected: zeroHolds,
        claim: `exactly 0 from ${profile.releaseLimitSeconds} s after the ${from} to the render's end`,
        scenes: [base],
        judge: (renders, rate) =>
          judgeExactZeroFrom(zeroHolds, one(renders, `release-zero-${id}`), defaultNoteFrame(rate), releaseFromFrame(profile, rate)),
      });
    } else {
      add({
        id: `release-zero-${id}`, check: "release-zero", authority: profile.releaseAuthority, expected: "reported",
        claim:
          floor === null
            ? `the frame from which the output is exactly 0 (no source constant sets it; counted from the release limit)`
            : "never exactly 0: the idle floor's leak runs on after the note (reported, counted from the release limit)",
        scenes: [base],
        judge: (renders, rate) => reportExactZero(one(renders, `release-zero-${id}`), releaseFromFrame(profile, rate)),
      });
    }
  }

  add({
    id: `determinism-${id}`, check: "determinism", authority: DETERMINISM_AUTHORITY, expected: "as-source",
    claim: "the same scene rendered twice is byte-identical (SHA-256 of the interleaved output)",
    scenes: [base, sceneOf(profile, { fresh: true })],
    judge: (renders) => judgeIdentical("as-source", ...two(renders, `determinism-${id}`)),
  });
  add({
    id: `determinism-twin-${id}`, check: "determinism-twin", authority: TWIN_AUTHORITY, expected: "reported",
    claim: "a second unit of the same instrument (new UUIDs) on the same note: both SHA-256 and whether they agree",
    scenes: [base, sceneOf(profile, { variant: "twin" })],
    judge: async (renders) => {
      const verdict = await judgeIdentical("as-source", ...two(renders, `determinism-twin-${id}`));
      return {
        status: "reported",
        figure: verdict.figure,
        values: { ...verdict.values, equal: verdict.status === "as-source" ? "yes" : "no" },
      };
    },
  });

  const varies = profile.variesPerNote;
  if (varies !== null) {
    const holds = expectedFor(varies.authority);
    add({
      id: `varies-${id}`, check: "varies", authority: varies.authority, expected: holds,
      claim:
        (varies.kind === "varies"
          ? `two identical notes in one render differ, the difference within ${DIFFERS_WITHIN_DB} dB of the note's peak`
          : `two identical notes in one render are the same, the difference under ${REPEAT_FLOOR_DB} dBFS (bit-identity ` +
            "reported)") +
        " (each read from its own note-on over the same span, an even number of beats apart: the same quantum phase " +
        "at 48 kHz; at 44.1 kHz no beat spacing aligns quanta)",
      scenes: [variesScene(profile)],
      judge: judgeVaries(holds, varies.kind, profile),
    });
  }
  return rows;
}

const profileOf = (id: InstrumentId): InstrumentProfile => {
  const profile = PROFILES.find((candidate) => candidate.id === id);
  if (profile === undefined) throw new Error(`no profile for ${id}`);
  return profile;
};

function compositeIdentityRow(): ContractRow {
  const composite = profileOf("composite");
  return {
    id: "composite-identity", check: "composite-identity", instrument: "composite",
    authority: COMPOSITE_IDENTITY_AUTHORITY, expected: "as-source",
    claim: "one Composite layer holding a Vaporisateur renders byte-identical to a bare Vaporisateur on the same note",
    scenes: [sceneOf(composite), sceneOf(composite, { variant: "composite-bare" })],
    judge: (renders) => judgeIdentical("as-source", ...two(renders, "composite-identity")),
  };
}

const HOLDS: MrStatus = "as-source";
const control = (
  id: string, instrument: InstrumentId, claim: string, scenes: readonly Scene[], judge: ContractRow["judge"],
): ContractRow => ({
  id: `control-${id}`, check: "control", instrument, claim, expected: "differs", scenes, judge,
  authority: source(`positive control: ${claim}`),
});

function controlRows(): ContractRow[] {
  const vap = profileOf("vaporisateur");
  const bell = profileOf("drum-bell");
  const clap = profileOf("drum-clap");
  const nano = profileOf("nano");
  const rim = profileOf("drum-rim");
  const composite = profileOf("composite");
  const base = sceneOf(vap);
  const bellPitch = bell.overrides.pitch ?? [];
  const clapPitch = clap.overrides.pitch ?? [];
  const vapTune = vap.tuneControl;
  if (vapTune === null) throw new Error("the tune control needs Vaporisateur's tune control");
  const semitoneUp = C4_HZ * 2 ** (1 / 12);
  const late = (pulse: number, bpm: number, rate: number) => noteFrame(pulse, bpm, rate) + QUANTUM_FRAMES;

  return [
    control("pitch-rule-semitone", "vaporisateur",
      `Vaporisateur's pitch judged against a rule one semitone high (key 60 at ${semitoneUp.toFixed(3)} Hz)`,
      [base, sceneOf(vap, { key: 72 })],
      (renders, rate) => judgePitchRule(HOLDS, ...two(renders, "control-pitch-rule-semitone"), pitchWindow(vap, rate), semitoneUp, "f0")),
    control("pitch-partials-key-71", "drum-bell", "the bell's partials reader fed keys 60 and 71 must not read an octave",
      [sceneOf(bell, { overrides: bellPitch }), sceneOf(bell, { key: 71, overrides: bellPitch })],
      (renders, rate) => judgePitchRule(HOLDS, ...two(renders, "control-pitch-partials-key-71"), pitchWindow(bell, rate), null, "partials")),
    control("pitch-band-shift-key-71", "drum-clap", "the clap's band-shift reader fed keys 60 and 71 must not read an octave",
      [pitchSceneOf(clap, { overrides: clapPitch }), pitchSceneOf(clap, { key: 71, overrides: clapPitch })],
      (renders, rate) =>
        judgePitchRule(HOLDS, ...two(renders, "control-pitch-band-shift-key-71"), pitchWindows(clap, rate), null, "band-shift")),
    control("onset-quantum-late", "vaporisateur", "Vaporisateur's onset judged against the note frame plus one quantum (128 frames)",
      [base],
      (renders, rate) => judgeOnset(HOLDS, one(renders, "control-onset-quantum-late"), late(NOTE_PULSE, BPM, rate), vap.onsetLimitFrames)),
    control("onset-offgrid-quantum-late", "vaporisateur",
      "Vaporisateur's off-grid onset judged against its note frame plus one quantum (128 frames)",
      [sceneOf(vap, { pulse: OFFGRID_PULSE, bpm: OFFGRID_BPM })],
      (renders, rate) =>
        judgeOnset(HOLDS, one(renders, "control-onset-offgrid-quantum-late"), late(OFFGRID_PULSE, OFFGRID_BPM, rate), vap.onsetLimitFrames)),
    control("release-inside-note", "vaporisateur", "Vaporisateur's release judged with its silence window starting halfway through the note",
      [base],
      (renders, rate) => {
        const nf = defaultNoteFrame(rate), off = defaultNoteOffFrame(rate);
        return judgeRelease(HOLDS, one(renders, "control-release-inside-note"), nf, off, Math.floor((nf + off) / 2));
      }),
    control("determinism-velocities", "vaporisateur", "the determinism judge fed Vaporisateur at velocities 1 and 0.5",
      [base, sceneOf(vap, { velocity: 0.5 })],
      (renders) => judgeIdentical(HOLDS, ...two(renders, "control-determinism-velocities"))),
    control("tuning-ignores-keys", "nano", "the ignores-tuning judge fed Nano at keys 60 and 72",
      [sceneOf(nano), sceneOf(nano, { key: 72 })],
      (renders) => judgeIdentical(HOLDS, ...two(renders, "control-tuning-ignores-keys"))),
    control("tuning-follows-same-a4", "vaporisateur", `the follows-tuning judge fed Vaporisateur twice at A4 ${A4_HZ} Hz`,
      [base, base],
      (renders, rate) =>
        judgeShift(HOLDS, ...two(renders, "control-tuning-follows-same-a4"), pitchWindow(vap, rate), TUNING_SHIFT_SEMITONES, "f0")),
    control("tune-default", "vaporisateur",
      `Vaporisateur's tune row with '${vapTune.path}' left at its default (expected ${vapTune.expectedSemitones} semitones)`,
      [base, base],
      (renders, rate) => judgeShift(HOLDS, ...two(renders, "control-tune-default"), pitchWindow(vap, rate), vapTune.expectedSemitones, "f0")),
    control("velocity-same", "vaporisateur", "the rises judge fed Vaporisateur twice at velocity 1",
      [base, base],
      (renders) => {
        const [a, b] = two(renders, "control-velocity-same");
        return judgeQuieter(HOLDS, a, b, noteWindow(a), 1);
      }),
    control("varies-rim", "drum-rim", "the rim, whose click repeats exactly, judged as varying per note",
      [variesScene(rim)], judgeVaries(HOLDS, "varies", rim)),
    control("composite-layer-minus-6", "composite", "the Composite identity judge with the layer's strip at −6 dB",
      [sceneOf(composite, { overrides: [{ path: "layer.gain", value: -6, reason: "the identity control: the layer at −6 dB" }] }),
        sceneOf(composite, { variant: "composite-bare" })],
      (renders) => judgeIdentical(HOLDS, ...two(renders, "control-composite-layer-minus-6"))),
    control("level-floor", "vaporisateur",
      "an all-zero render (Vaporisateur's idle scene) fed to the onset judge must be refused by the level floor",
      [sceneOf(vap, { notes: [] })],
      (renders, rate) => {
        try {
          const verdict = judgeOnset(HOLDS, one(renders, "control-level-floor"), defaultNoteFrame(rate), vap.onsetLimitFrames);
          // reaching a verdict at all is the floor failing, whatever the verdict says
          return {
            status: HOLDS,
            figure: `the level floor let the render through: the onset judge read ${verdict.status} (${verdict.figure})`,
            values: { ...verdict.values, refused: "no" },
          };
        } catch (error) {
          if (!(error instanceof LevelFloorError)) throw error;
          return { status: "differs", figure: `refused by the level floor: ${error.message}`, values: { refused: "yes" } };
        }
      }),
  ];
}

export const CONTRACT_ROWS: readonly ContractRow[] = [
  ...PROFILES.flatMap(profileRows),
  compositeIdentityRow(),
  ...controlRows(),
];

const isInstrument = (value: string): value is InstrumentId => (INSTRUMENT_IDS as readonly string[]).includes(value);
const isCheck = (value: string): value is Check => (CHECKS as readonly string[]).includes(value);

/** True when a `?check=` filter leaves out the idle gate rows and `resolveContractRows` adds them back: every check
 *  but idle and the controls (which have no gate) */
export function gateAdded(check: string | null): boolean {
  return check !== null && check !== "all" && check !== "idle" && check !== "control";
}

/**
 * The rows a page run selects: `?instrument=` and `?check=` (null or "all": every). A filter that is not
 * `check=control` leaves the controls out; `check=control` selects only them. A check filter that leaves out the idle
 * gate (`gateAdded`) adds back each selected instrument's idle row, so a filtered run is gated as a full run is, and
 * the summary records it (`filters.gateAdded`).
 */
export function resolveContractRows(instrument: string | null, check: string | null): readonly ContractRow[] {
  const allInstruments = instrument === null || instrument === "all";
  const allChecks = check === null || check === "all";
  if (!allInstruments && !isInstrument(instrument)) {
    throw new Error(`unknown instrument '${instrument}'; valid: all, ${INSTRUMENT_IDS.join(", ")}`);
  }
  if (!allChecks && !isCheck(check)) throw new Error(`unknown check '${check}'; valid: all, ${CHECKS.join(", ")}`);
  if (allInstruments && allChecks) return CONTRACT_ROWS;
  const rows = CONTRACT_ROWS.filter(
    (row) =>
      (allInstruments || row.instrument === instrument) &&
      (allChecks ? row.check !== "control" : row.check === check),
  );
  if (rows.length === 0) throw new Error(`instrument '${instrument ?? "all"}' and check '${check ?? "all"}' select nothing together`);
  if (!gateAdded(check)) return rows;
  const selected = new Set(rows.map((row) => row.instrument));
  return CONTRACT_ROWS.filter((row) => rows.includes(row) || (row.gate === true && selected.has(row.instrument)));
}

/**
 * Renders each scene once per run, keyed by `sceneKey`; a `fresh` scene always renders and is never stored. A failed
 * render stays stored: the same scene fails the same way, so every row reading it reads the same error. Given the
 * run's rows, it keeps the run's memory bounded (without rows it keeps every scene): `done(row)` after each row, and once an instrument's last row (its
 * controls left out) is done, its stored scenes are dropped (about 290 MB per page rate otherwise). A control that
 * reads a dropped scene renders it again, and its scenes are dropped after it.
 */
export class SceneCache {
  readonly #renders = new Map<string, { instrument: InstrumentId; render: Promise<StereoRender> }>();
  readonly #remaining = new Map<InstrumentId, number>();
  /** False when built without rows: nothing is counted, so `done` drops nothing */
  readonly #evicts: boolean;

  constructor(rows: readonly ContractRow[] = []) {
    this.#evicts = rows.length > 0;
    for (const row of rows) {
      if (row.check === "control") continue;
      this.#remaining.set(row.instrument, (this.#remaining.get(row.instrument) ?? 0) + 1);
    }
  }

  get(scene: Scene, render: () => Promise<StereoRender>): Promise<StereoRender> {
    if (scene.fresh === true) return render();
    const key = sceneKey(scene);
    const stored = this.#renders.get(key);
    if (stored !== undefined) return stored.render;
    const rendered = render();
    this.#renders.set(key, { instrument: scene.instrument, render: rendered });
    return rendered;
  }

  /** A row is done (run, errored or gated): drop its instrument's scenes once none of its rows is left */
  done(row: ContractRow): void {
    if (!this.#evicts) return;
    const left = (this.#remaining.get(row.instrument) ?? 0) - (row.check === "control" ? 0 : 1);
    this.#remaining.set(row.instrument, Math.max(0, left));
    if (left > 0) return;
    for (const scene of row.scenes) this.#evict(scene.instrument);
    this.#evict(row.instrument);
  }

  #evict(instrument: InstrumentId): void {
    if ((this.#remaining.get(instrument) ?? 0) > 0) return;
    for (const [key, entry] of this.#renders) if (entry.instrument === instrument) this.#renders.delete(key);
  }

  /** Scenes stored now */
  get size(): number {
    return this.#renders.size;
  }
}
