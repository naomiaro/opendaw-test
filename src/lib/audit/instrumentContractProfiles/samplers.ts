// Plain Node must load this file: no SDK value imports.
/**
 * The sampler profiles: Nano, Playfield (one pad at key 60) and Sampler (one zone over the keyboard), each playing the
 * rig's one second of a 440 Hz sine at root key 60 (`CONTRACT_SAMPLE` in `instrumentContractBuilders.ts`).
 */
import { ONSET_ONE_FRAME, ONSET_ONE_FRAME_REASON, RISES_MARGIN_DB, manual, source, type InstrumentProfile } from "./types";

/** The rig's sample: a 440 Hz sine, played at its own pitch on the root key 60 */
const SAMPLE_HZ = 440;
/** The rig's sample length in seconds */
const SAMPLE_SECONDS = 1;

const SAMPLERS_IGNORE_TUNING = source(
  "no base_frequency read in crates/stock-devices/device-nano/src or device-sampler/src (debug/2026-12-17-" +
    "instrument-contract/note.md, Citations re-read); plugins/opendaw/skills/opendaw/references/time-pitch.md, " +
    "Project tuning: the samplers are unaffected",
);

const NANO_ONSET_REASON =
  `the sample is a sine starting at phase 0 and the Attack ramp starts at 0: ${ONSET_ONE_FRAME_REASON}`;

export const nano: InstrumentProfile = {
  id: "nano",
  label: "Nano",
  factory: "Nano",
  overrides: {},
  pitch: {
    kind: "tracked",
    reader: "f0",
    hzAtKey60: SAMPLE_HZ,
    authority: manual(
      "nano.md:41",
      "The note that plays the sample at its original pitch. Every other note transposes relative to it.",
    ),
  },
  pitchWindowMs: [100, 450],
  tuneControl: {
    path: "tune",
    value: 700,
    expectedSemitones: 7,
    authority: manual("nano.md:53", "Fine tuning in cents, up to an octave in either direction. 100 cents equal one semitone."),
  },
  projectTuning: { kind: "ignores", authority: SAMPLERS_IGNORE_TUNING },
  velocity: {
    kind: "rises",
    marginDb: RISES_MARGIN_DB,
    velocities: [1, 0.5],
    authority: source("crates/stock-devices/device-nano/src/voice.rs:95,181: gain = playback gain x velocity"),
  },
  sustains: true,
  onsetLimitFrames: ONSET_ONE_FRAME,
  onsetReason: NANO_ONSET_REASON,
  releaseLimitSeconds: 0.11,
  releaseAuthority: source(
    "box default Release 0.1 s, \"Fade-out time after note-off\" (nano.md:69), a fade to silence; 10 ms more for " +
      "the fade's last frames and the note-off's place in its render quantum: 0.11 s after the note-off",
  ),
  exactZero: {
    judged: true,
    authority: source(
      "crates/stock-devices/device-nano/src/voice.rs:207,247-248: the release falls linearly to 0 (clamped) and the " +
        "voice reports itself finished once the release time has elapsed; lib.rs:227 then stops it, and a stopped " +
        "voice adds nothing"
    ),
  },
  variesPerNote: null,
};

export const playfield: InstrumentProfile = {
  id: "playfield",
  label: "Playfield (one pad)",
  factory: "Playfield",
  overrides: {},
  pitch: {
    kind: "tracked",
    reader: "f0",
    hzAtKey60: SAMPLE_HZ,
    singleKey: true,
    authority: manual(
      "playfield.md:73",
      "A pad only hears its own note and plays it at the Nano's root key, so the sample keeps its original pitch.",
    ),
  },
  pitchWindowMs: [100, 450],
  tuneControl: {
    path: "padDevice.tune",
    value: 700,
    expectedSemitones: 7,
    authority: manual("playfield.md:80", "Every other control works as described in the [Nano](nano) manual."),
  },
  projectTuning: { kind: "ignores", authority: SAMPLERS_IGNORE_TUNING },
  velocity: {
    kind: "rises",
    marginDb: RISES_MARGIN_DB,
    velocities: [1, 0.5],
    authority: source("crates/stock-devices/device-nano/src/voice.rs:95,181 (the pad's Nano): gain x velocity"),
  },
  // a new pad's Shot is on: the sample plays to its end whatever the note length
  sustains: false,
  onsetLimitFrames: ONSET_ONE_FRAME,
  onsetReason: NANO_ONSET_REASON,
  releaseLimitSeconds: SAMPLE_SECONDS + 0.11,
  releaseAuthority: source(
    "Shot on, \"the sample plays to the end of its region whatever the note length\" (playfield.md:75): the rig's " +
      "sample is 1 s; Tail on, \"the release rings on past the region end\" (playfield.md:76): the pad's Nano " +
      "Release 0.1 s (nano.md:69); 10 ms more as for Nano: 1.11 s from the note-on",
  ),
  exactZero: {
    judged: true,
    // a pad's instrument is a Nano (the padDevice.* paths are NanoDeviceBox fields): the same voice ends the sound
    authority: source(
      "crates/stock-devices/device-nano/src/voice.rs:142,196-202,207,247-248: a one-shot voice reports itself " +
        "finished when the sample runs out (past its region and tail) or its release has elapsed, the release " +
        "falling linearly to 0; lib.rs:227 then stops it, and a stopped voice adds nothing",
    ),
  },
  variesPerNote: null,
};

export const sampler: InstrumentProfile = {
  id: "sampler",
  label: "Sampler (one zone)",
  factory: "Sampler",
  overrides: {},
  pitch: {
    kind: "tracked",
    reader: "f0",
    hzAtKey60: SAMPLE_HZ,
    authority: manual("sampler.md:162", "key that plays the sample at its own pitch"),
  },
  pitchWindowMs: [100, 450],
  tuneControl: {
    path: "transpose",
    value: 7,
    expectedSemitones: 7,
    authority: manual("sampler.md:40", "Shift the whole instrument by octaves, semitones and cents."),
  },
  projectTuning: { kind: "ignores", authority: SAMPLERS_IGNORE_TUNING },
  velocity: {
    kind: "rises",
    marginDb: RISES_MARGIN_DB,
    velocities: [1, 0.5],
    authority: manual("sampler.md:95", "A new Sampler starts with one connection: Velocity to Gain at 100%."),
  },
  sustains: true,
  onsetLimitFrames: ONSET_ONE_FRAME,
  onsetReason: `the sample is a sine starting at phase 0: ${ONSET_ONE_FRAME_REASON}`,
  releaseLimitSeconds: 0.35,
  releaseAuthority: source(
    "box default amp Release 0.25 s, a per-frame factor reaching −60 dB in that time; the voice ends when the level " +
      "falls under SILENCE 1e-4 (−80 dB) (crates/stock-devices/device-sampler/src/voice.rs:9,12,96-99): 80 / 60 x " +
      "0.25 s = 0.33 s, rounded up to 0.35 s after the note-off",
  ),
  exactZero: {
    judged: true,
    authority: source(
      "crates/stock-devices/device-sampler/src/voice.rs:96-99: under SILENCE the release sets the level to exactly 0",
    ),
  },
  variesPerNote: null,
};
