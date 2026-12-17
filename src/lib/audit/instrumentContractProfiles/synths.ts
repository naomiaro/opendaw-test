// Plain Node must load this file: no SDK value imports.
/**
 * The synth profiles: Vaporisateur, Neon, Tubular, Korpus, Apparat (the audit's test script), Guitar (Keys mode), Cubed
 * (its pattern empty) and Surgeon (its pattern selector Off). Source paths are in the openDAW checkout pinned to the
 * installed release (`crates/stock-devices/…`); manual paths under `packages/app/manual/public/devices/instruments/`.
 */
import { PITCH_TOLERANCE_CENTS } from "../instrumentContractReaders";
import type { Override } from "../instrumentContractTypes";
import {
  C4_HZ, ONSET_ONE_FRAME, ONSET_ONE_FRAME_REASON, RISES_MARGIN_DB, manual, source, type InstrumentProfile,
} from "./types";

const VAPORISATEUR_PITCH = source(
  "crates/stock-devices/device-vaporisateur/src/lib.rs:166: the note's frequency is midi_to_hz_base(key + cent, " +
    "abi::base_frequency()), equal temperament against the project's A4",
);

/** Shared with the Composite profile, whose one layer is a Vaporisateur */
export const VAPORISATEUR_RELEASE = {
  seconds: 0.55,
  authority: source(
    "box default Release 0.5 s (plugin.json create: release 0.5, sustain 0.5) falls linearly to 0 in its time " +
      "(crates/stock-devices/device-vaporisateur/src/adsr.rs:1-4,75, the rate sustain / release); the voice ends once its envelope is " +
      "complete and its smoothed gain is under SILENCE_THRESHOLD 1e-4 (voice.rs:25,165-166), the gain smoother's " +
      "3 ms time constant (voice.rs:26) taking ln(1e4) x 3 ms = 28 ms from any level to that threshold: " +
      "0.5 + 0.028 s, rounded up to 0.55 s",
  ),
};

export const vaporisateur: InstrumentProfile = {
  id: "vaporisateur",
  label: "Vaporisateur",
  factory: "Vaporisateur",
  overrides: {},
  pitch: { kind: "tracked", reader: "f0", hzAtKey60: C4_HZ, authority: VAPORISATEUR_PITCH },
  pitchWindowMs: [100, 450],
  tuneControl: {
    path: "oscillators.0.tune",
    value: 100,
    expectedSemitones: 1,
    authority: manual("vaporisateur.md:94", "Fine pitch adjustment in cents (-100 to +100)."),
  },
  projectTuning: { kind: "follows", authority: VAPORISATEUR_PITCH },
  velocity: {
    kind: "rises",
    marginDb: RISES_MARGIN_DB,
    velocities: [1, 0.5],
    authority: source(
      "crates/stock-devices/device-vaporisateur/src/voice.rs:127: the voice gain is velocity_to_gain(velocity), " +
        "the identity (crates/dsp/src/lib.rs:75-79)",
    ),
  },
  sustains: true,
  onsetLimitFrames: ONSET_ONE_FRAME,
  onsetReason: ONSET_ONE_FRAME_REASON,
  releaseLimitSeconds: VAPORISATEUR_RELEASE.seconds,
  releaseAuthority: VAPORISATEUR_RELEASE.authority,
  exactZero: {
    judged: true,
    authority: source(
      "crates/stock-devices/device-vaporisateur/src/voice.rs:165-166: the voice returns ended once its envelope is " +
        "complete and its gain under 1e-4; an ended voice adds nothing to the output",
    ),
  },
  variesPerNote: null,
};

export const neon: InstrumentProfile = {
  id: "neon",
  label: "Neon",
  factory: "Neon",
  overrides: {},
  pitch: {
    kind: "tracked",
    reader: "f0",
    hzAtKey60: C4_HZ,
    authority: source(
      "crates/stock-devices/device-neon/src/lib.rs:255: midi_to_hz_base(key + cent, abi::base_frequency()); " +
        "vibrato depth 0 and detune 0 are the box defaults",
    ),
  },
  pitchWindowMs: [100, 450],
  tuneControl: {
    path: "octave",
    value: 1,
    expectedSemitones: 12,
    authority: manual("neon.md:66", "Transposes the whole instrument in octaves."),
  },
  projectTuning: {
    kind: "follows",
    authority: source("crates/stock-devices/device-neon/src/lib.rs:255: midi_to_hz_base(…, abi::base_frequency())"),
  },
  velocity: {
    kind: "rises",
    marginDb: RISES_MARGIN_DB,
    velocities: [1, 0.5],
    authority: source(
      "crates/stock-devices/device-neon/src/voice.rs:231,359: each sample is scaled by velocity_to_gain(velocity), " +
        "the identity",
    ),
  },
  sustains: true,
  onsetLimitFrames: ONSET_ONE_FRAME,
  onsetReason: ONSET_ONE_FRAME_REASON,
  releaseLimitSeconds: 0.15,
  releaseAuthority: source(
    "the factory's DCA envelopes sustain at step 1 and release at rate 70 (device-neon/plugin.json create: " +
      "envelopes.2.rate2 / envelopes.5.rate2 = 70), a full 99 → 0 swing at rate 70 taking 0.064 s " +
      "(crates/stock-devices/device-neon/src/envelope.rs:23-31, the measured ladder); the voice ends when its DCA envelopes finish " +
      "(voice.rs:274,336), after which the voice adds nothing. No manual figure. The stage runs from the current " +
      "level, so a full swing is the longest: 0.064 s; padded to 0.15 s because the factory's other DCA envelope " +
      "(envelopes.5, line 2) releases at the same rate and the probe's tail is not exactly 0 (an unread stage after " +
      "the voices, so the limit is a derivation with a stated margin, not a figure read off the source)",
  ),
  exactZero: { judged: false },
  variesPerNote: null,
};

export const tubular: InstrumentProfile = {
  id: "tubular",
  label: "Tubular",
  factory: "Tubular",
  overrides: {
    velocity: [
      {
        path: "operators.0.velocitySens",
        value: 7,
        reason:
          "the factory sets every operator's Velocity sensitivity to 0, so velocity moves nothing; the manual gives " +
          "it 0 to 7 (tubular.md:86); 7 on the only sounding operator (operators.0, output level 99) lets velocity " +
          "reach the level",
      },
    ],
  },
  pitch: {
    kind: "tracked",
    reader: "f0",
    hzAtKey60: C4_HZ,
    authority: source(
      "crates/stock-devices/device-tubular/src/lib.rs:106,118-120: the project A4 read at init and each key " +
        "offset against it; the factory sounds operator 0 alone at ratio 1 (coarse 1, detune 7 = centre)",
    ),
  },
  pitchWindowMs: [100, 450],
  tuneControl: {
    path: "transpose",
    value: 31,
    expectedSemitones: 7,
    // the field's 24 is C3, unchanged (crates/stock-devices/device-tubular/src/synth.rs:14, TRANSPOSE_CENTRE = 24): 31 is 7 up
    authority: manual("tubular.md:29", "**Transpose** (in semitones, C3 = unchanged)"),
  },
  projectTuning: {
    kind: "follows",
    authority: source(
      "crates/stock-devices/device-tubular/src/lib.rs:106: state.base_frequency = abi::base_frequency() at init; " +
        "the render copy's A4 is set before its renderer is created",
    ),
  },
  velocity: {
    kind: "rises",
    marginDb: RISES_MARGIN_DB,
    // velocity is quantised to 1..127 (lib.rs:119): 127 and 64 sit on that grid
    velocities: [1, 64 / 127],
    authority: manual(
      "tubular.md:86",
      "**SENS**: **AMS** (amplitude modulation sensitivity 0 to 3 for the LFO), **Velocity** (0 to 7)",
    ),
  },
  sustains: true,
  onsetLimitFrames: 63,
  onsetReason:
    "Tubular renders fixed blocks of N = 64 frames (crates/stock-devices/device-tubular/src/lib.rs:36-37, render_frame every N frames " +
    "at 127-137), so a note waits for the next block: at most N - 1 = 63 frames",
  releaseLimitSeconds: 0.25,
  releaseAuthority: source(
    "no manual figure. The operator's release stage is Rate 4 = 99 (schema default), the DX7 envelope's fastest: " +
      "its decrement at qrate 63 is (4 + 3) << (2 + LG_N + 15) per 64-frame block (crates/stock-devices/device-tubular/src/env.rs:107-123, " +
      "qrate = 99 x 41 >> 6 = 63, in Q24 log units per doubling), 3.5 doublings (21 dB) per block, so the 96 dB envelope range takes under 5 blocks " +
      "(7 ms at 44.1 kHz); the output DC blocker always runs (fx.rs:70,101-108, pole 1 − 126 / rate, a 7.9 ms time " +
      "constant, 1 / 126 s), and ln(10^6) ≈ 13.8 time constants (109 ms) take a full-scale sample to −120 dBFS. " +
      "7 + 109 ms ≈ 0.12 s; doubled for the sample-rate multiplier (env.rs:123) and rounding: 0.25 s after the note-off",
  ),
  exactZero: { judged: false },
  variesPerNote: null,
};

export const korpus: InstrumentProfile = {
  id: "korpus",
  label: "Korpus",
  factory: "Korpus",
  overrides: {},
  pitch: {
    kind: "tracked",
    reader: "f0",
    hzAtKey60: C4_HZ,
    authority: source(
      "crates/stock-devices/device-korpus/src/device.rs:77: midi_to_hz_base(key + cent, abi::base_frequency()); " +
        "the default object A is Marimba, its first mode at ratio 1 (crates/stock-devices/device-korpus/src/engine/tables.rs:36)",
    ),
  },
  pitchWindowMs: [50, 450],
  tuneControl: {
    path: "tuneA",
    value: 7,
    expectedSemitones: 7,
    authority: manual("korpus.md:149", "Transposes the object in semitones (±24)."),
  },
  projectTuning: {
    kind: "follows",
    authority: source("crates/stock-devices/device-korpus/src/device.rs:77: midi_to_hz_base(…, abi::base_frequency())"),
  },
  velocity: {
    kind: "rises",
    marginDb: RISES_MARGIN_DB,
    velocities: [1, 0.5],
    authority: manual("korpus.md:224", "Velocity morphs the exciter, not just the level"),
  },
  // the default exciter is Strike: the struck object rings by its own decay, the note-off does not end it
  sustains: false,
  onsetLimitFrames: ONSET_ONE_FRAME,
  onsetReason: `the default exciter is Strike, "a raised-cosine force pulse" (korpus.md:43), which starts at 0: ${ONSET_ONE_FRAME_REASON}`,
  releaseLimitSeconds: 3.5,
  releaseAuthority: source(
    "a struck Marimba (object A default) rings by its modes' T60: the first mode's 1.4 s (crates/stock-devices/device-korpus/src/engine/tables.rs:36) x " +
      "t60_scale(Damping 0.5) = 0.12 + 3.4 x 0.25 = 0.97 (crates/stock-devices/device-korpus/src/engine/driven.rs:29-31) x sqrt(1.6) (driven.rs:47) = " +
      "1.72 s to −60 dB. From full scale to −120 dBFS is twice that, 3.44 s, rounded up to 3.5 s from the note-on. " +
      "No manual figure (korpus.md:141 'Overall decay time'). Longer than the probe's 2 s after the note: the render " +
      "is sized from this limit",
  ),
  exactZero: { judged: false },
  variesPerNote: null,
};

export const apparat: InstrumentProfile = {
  id: "apparat",
  label: "Apparat (contract test script)",
  factory: "Apparat",
  overrides: {},
  pitch: {
    kind: "tracked",
    reader: "f0",
    hzAtKey60: C4_HZ,
    authority: source(
      "src/lib/audit/instrumentContractBuilders.ts CONTRACT_APPARAT_SCRIPT (this repo): a sine at " +
        "440 x 2^((key − 69 + cent / 100) / 12)",
    ),
  },
  pitchWindowMs: [100, 450],
  tuneControl: null,
  projectTuning: {
    kind: "reported",
    authority: source(
      "no base_frequency read in crates/stock-devices/device-apparat/src (debug/2026-12-17-instrument-contract/" +
        "note.md, Citations re-read); the host passes a script the key and cents only, and the test script tunes " +
        "against 440",
    ),
  },
  velocity: {
    kind: "rises",
    marginDb: RISES_MARGIN_DB,
    velocities: [1, 0.5],
    authority: source("src/lib/audit/instrumentContractBuilders.ts CONTRACT_APPARAT_SCRIPT (this repo): gain = velocity"),
  },
  sustains: true,
  onsetLimitFrames: ONSET_ONE_FRAME,
  onsetReason: `the test script's sine starts at phase 0: ${ONSET_ONE_FRAME_REASON}`,
  releaseLimitSeconds: 0.01,
  releaseAuthority: source(
    "src/lib/audit/instrumentContractBuilders.ts CONTRACT_APPARAT_SCRIPT (this repo): a 5 ms linear release to " +
      "exactly 0, then the voice is removed; 5 ms more for the note-off's place inside its 128-frame render quantum " +
      "(2.7 ms at 48 kHz, 2.9 ms at 44.1 kHz): 0.01 s",
  ),
  exactZero: {
    judged: true,
    authority: source(
      "src/lib/audit/instrumentContractBuilders.ts CONTRACT_APPARAT_SCRIPT (this repo): gain falls to 0 and the voice " +
        "is spliced out, so nothing is added after it",
    ),
  },
  variesPerNote: null,
};

const GUITAR_PITCH_OVERRIDES: readonly Override[] = [
  { path: "body", value: 0, reason: "Body Off, \"the bare strings\" (guitar.md:217): no body resonances under the string's period" },
  {
    path: "pluckVariation",
    value: 0,
    reason: "Pluck's variation \"gives every pick its own color\" (guitar.md:196); 0 keeps the two keys' picks alike",
  },
  {
    path: "dampingVariation",
    value: 0,
    reason:
      "Damping's variation \"lets some picks ring a little longer and brighter\" (guitar.md:204-205); 0 keeps the " +
      "two keys' strings alike",
  },
];

/** The guitar string's model constants (crates/stock-devices/device-guitar/src/string.rs) */
const GUITAR_DETUNE = 1.0007; // string.rs:9, the horizontal polarisation's frequency factor
const GUITAR_STIFFNESS_LOW_E = 2.3e-5; // string.rs:14
const GUITAR_STIFFNESS_SLOPE = 0.63; // string.rs:15
/** The highest partial whose stretch the tolerance allows for */
const GUITAR_STRETCH_PARTIAL = 4;
/** Stiffness B at `hz` with the bare string (Body Off: stiffness factor 1.0, body.rs:30), string.rs:373 */
const guitarStiffness = (hz: number): number => GUITAR_STIFFNESS_LOW_E * (hz / 82.4) ** GUITAR_STIFFNESS_SLOPE;
/** A stiff string's partial n sits at n x f x sqrt(1 + B n^2): its stretch in cents */
const stretchCents = (hz: number, n: number): number => 600 * Math.log2(1 + guitarStiffness(hz) * n * n);

/**
 * Guitar's pitch tolerance: the reader's 2 cents, plus DETUNE 1.0007 (+1.21 cents: the string sums its vertical
 * polarisation at f and its horizontal one at f x DETUNE, string.rs:376-377, HORIZONTAL_MIX 0.35 at string.rs:11,492, so
 * the period read lies between the two), plus the stretch of partial 4 at key 72 (+1.02 cents: the loop is tuned at
 * the fundamental, tuned_delay subtracts the dispersion's delay there, string.rs:238-241, but stiffness stretches the
 * partials above it, string.rs:165-187,373, and NSDF reads a period that leans toward the partials' power). 4.23
 * cents. Partial 4 is an assumption, not read off the crate: the reading leans toward partials 5 and up only as far as
 * they carry the window's power (partial 5 at key 72 would add 0.57 more). DETUNE cancels in the octave; the stretch
 * grows with the key (key 60's partial 4: 0.66 cents).
 */
export const GUITAR_PITCH_TOLERANCE_CENTS =
  PITCH_TOLERANCE_CENTS + 1200 * Math.log2(GUITAR_DETUNE) + stretchCents(2 * C4_HZ, GUITAR_STRETCH_PARTIAL);

export const guitar: InstrumentProfile = {
  id: "guitar",
  label: "Guitar (Keys mode)",
  factory: "Guitar",
  overrides: { pitch: GUITAR_PITCH_OVERRIDES, tuning: GUITAR_PITCH_OVERRIDES },
  pitch: {
    kind: "tracked",
    reader: "f0",
    hzAtKey60: C4_HZ,
    authority: source(
      "crates/stock-devices/device-guitar/src/device.rs:546,583: in Keys mode a note plucks a string at its own key " +
        "plus cents, against abi::base_frequency(); guitar.md:39 \"Every note you play lands on a string\"",
    ),
  },
  // guitar.md:207: "A hard pick starts a little sharp and settles on its pitch" (the twang falls over TWANG_TIME 0.04 s,
  // string.rs:12): read from 150 ms, before the note-off at 500 ms
  pitchWindowMs: [150, 450],
  pitchToleranceCents: {
    cents: GUITAR_PITCH_TOLERANCE_CENTS,
    authority: source(
      "crates/stock-devices/device-guitar/src/string.rs:9,11,14-15,373,376-377,492: the reader's 2 cents, plus DETUNE " +
        "1.0007 (+1.21 cents, the horizontal polarisation mixed with the vertical), plus a stiff string's stretch of " +
        "partial 4 at key 72 (+1.02 cents, B = 2.3e-5 x (f / 82.4)^0.63, Body Off): 4.23 cents",
    ),
  },
  tuneControl: null,
  projectTuning: {
    kind: "follows",
    authority: source(
      "crates/stock-devices/device-guitar/src/device.rs:583: the pluck reads abi::base_frequency()",
    ),
  },
  velocity: {
    kind: "rises",
    marginDb: RISES_MARGIN_DB,
    velocities: [1, 0.5],
    authority: source(
      "crates/stock-devices/device-guitar/src/device.rs:546: a Keys note plucks at velocity x (0.4 + 0.8 x Velocity) " +
        "x its variation (the variation's seed is the note's id, the same for both renders' first note)",
    ),
  },
  // Keys mode: the note's string rings until its note-off, which damps it (device.rs:702-709, string.rs:445-451)
  sustains: true,
  onsetLimitFrames: 184,
  onsetReason:
    "the stroke humanize delay (HUMANIZE 0.012 s, device.rs:26,473) is on the strum path only; in Keys mode the first " +
    "note is queued with delay 0 (device.rs:535). The string is a delay line one period long (string.rs:392, " +
    "period = rate / frequency), so the pluck reaches the output within one period of the note: key 60 at 261.63 Hz " +
    "is 183.5 frames at 48 kHz and 168.6 at 44.1 kHz. One limit serves both page rates, so it is the larger, 184; " +
    "at 44.1 kHz it allows 15 frames (0.35 ms) more than one period",
  releaseLimitSeconds: 0.25,
  releaseAuthority: source(
    "the note-off releases its string (device.rs:702-709) to RELEASE_T60 0.08 s (string.rs:27,445-451); full scale to " +
      "−120 dBFS is twice that, 0.16 s; the body's wood ring (body.rs:8, WOOD_TIME 4 ms) after it; rounded up to " +
      "0.25 s after the note-off",
  ),
  exactZero: { judged: false },
  variesPerNote: {
    kind: "varies",
    authority: manual("guitar.md:4", "Every string is a physical model, so no two strokes sound exactly the same."),
  },
};

const CUBED_PITCH_OVERRIDES: readonly Override[] = [
  {
    path: "resonance",
    value: 0,
    reason:
      "\"Low values give a plain, rounded filter; high values give the whistling, vocal peak\" (cubed.md:55-56): at " +
      "the default 1 the filter's own peak and its growth on held notes blur the oscillator's period",
  },
  {
    path: "envMod",
    value: 0,
    reason:
      "\"At 0% the filter stays where **Cutoff** sets it and the sound is static\" (cubed.md:61): no sweep under the " +
      "pitch read",
  },
  {
    path: "cutoff",
    value: 1,
    reason:
      "\"Filter cutoff frequency. This is the resting point of the filter, the envelope moves upward from here.\" " +
      "(cubed.md:51): fully open. Env Mod 0 still leaves env_mod_residual 0.20359 of the envelope on the cutoff " +
      "(crates/stock-devices/device-cubed/src/voice.rs:205, generated.rs:90), and a cutoff moving near the fundamental moves the read f0; " +
      "opened, the ladder sits far over it (a model: key 60 −0.20, key 72 −0.21 cents at velocity 0.5, the octave " +
      "within 0.02)",
  },
];

/**
 * Cubed is not silent with no note, by design: its VCA adds a constant leak to the envelopes, output = y4 x gain x
 * (veg + accent + meg + vca_leak) x volume (crates/stock-devices/device-cubed/src/voice.rs:444), vca_leak 0.000233 (generated.rs:116), and
 * its oscillator runs ungated from the voice's start (voice.rs:331-353, at semitone 36, voice.rs:93). Its idle row is
 * judged against an idle floor, and so are the rows that read a silent background (onset, release, release-zero).
 */
export const cubed: InstrumentProfile = {
  id: "cubed",
  label: "Cubed (pattern empty)",
  factory: "Cubed",
  overrides: { pitch: CUBED_PITCH_OVERRIDES, tune: CUBED_PITCH_OVERRIDES, tuning: CUBED_PITCH_OVERRIDES },
  pitch: {
    kind: "tracked",
    reader: "f0",
    hzAtKey60: C4_HZ,
    authority: source(
      "crates/stock-devices/device-cubed/src/voice.rs:331: 440 x 2^((key − 69 + tuning) / 12); cubed.md:179-180 " +
        "accepts notes from the piano roll into the same voice",
    ),
  },
  pitchWindowMs: [100, 450],
  pitchVelocity: {
    velocity: 0.5,
    authority: manual(
      "cubed.md:184-185",
      "a note accents at MIDI velocity 100 of 127 or above. The threshold sits at 78.7% of the velocity lane, so " +
        "anything from 79% up fires it. The pattern uses the same scale, a plain step sends 50%",
    ),
  },
  tuneControl: {
    path: "tuning",
    value: 700,
    expectedSemitones: 7,
    authority: manual("cubed.md:47", "Master tuning in cents, ±1200 (an octave either way)."),
  },
  projectTuning: {
    kind: "reported",
    authority: source(
      "crates/stock-devices/device-cubed/src/voice.rs:331: the frequency is computed against a literal 440, not the " +
        "project's A4; no manual claim either way, so the ratio is shown, not judged",
    ),
  },
  velocity: {
    kind: "accent",
    below: [0.5, 0.6],
    across: [0.6, 1],
    authority: manual("cubed.md:184", "a note accents at MIDI velocity 100 of 127 or above."),
  },
  sustains: true,
  idleFloor: {
    peakDb: -85,
    authority: source(
      "crates/stock-devices/device-cubed/src/voice.rs:444: the VCA sums the envelopes and cal.vca_leak 0.000233 " +
        "(generated.rs:116), so the free-running oscillator (voice.rs:331-353) leaks through the ladder with no note. " +
        "A model of the leak (the oscillator at semitone 36, voice.rs:93, through the ladder at the idle cutoff) peaks " +
        "at −88.2 dBFS; the floor adds 3 dB for the parts the model leaves out (the mip tables, the per-sample control " +
        "interpolation): at or under −85 dBFS (the runs: the note's First runs)",
    ),
  },
  // Velocity 1 accents (merger.rs:25-27): the VCA's accent term carries the onset
  onsetLimitFrames: 16,
  onsetReason:
    "judged over the idle floor: the first frame at or over −65 dBFS (the floor + 20 dB). The VCA's control terms move " +
    "once per block and are interpolated across it (voice.rs:412,442-443): from the note frame the accent term " +
    "approaches accent_vca_depth 1.349 (generated.rs:105; Accent 1, a full charge, voice.rs:247-257) with " +
    "accent_vca_rc_ms 2.8 (generated.rs:103) and the MEG term meg_to_vca_depth 0.19 (generated.rs:115, voice.rs:" +
    "262-266) alike, at least 0.0073 per frame at 48 kHz and 0.0077 at 44.1 kHz (a 128-frame block, the slowest " +
    "per frame). −65 dBFS lies 23 dB (x 14.5) over the leak's −88.2, so the product of the VCA and the ladder's " +
    "output must reach 14.5 x vca_leak x the idle peak: even from a zero crossing of the idle waveform (65.4 Hz, " +
    "rising 2 pi x 65.4 / rate of its peak per frame) that is frame 8 at 48 kHz and 7 at 44.1 kHz. Doubled for what " +
    "the bound leaves out (the ladder opening and the new pitch within those frames): +16",
  releaseLimitSeconds: 0.25,
  releaseAuthority: source(
    "no manual figure; the tail is judged under the idle floor (−85 dBFS), not −120: the leak never stops. The " +
      "amplitude envelope falls 60 dB per veg_fall_ms 25 ms x (1 + 0.52 x (1 − Resonance)) (crates/stock-devices/device-cubed/src/" +
      "generated.rs:101-102, voice.rs:240-242), 25 ms at the default Resonance 1, and stops (voice.rs:393-395); the " +
      "accent's tail 60 dB per accent_release_ms 98.8 ms (generated.rs:104, voice.rs:245-246,259), 0.25 s after the " +
      "note-off 152 dB under its level, 76 dB under the leak. The cutoff is back at idle (the MEG halves every " +
      "meg_decay_min_ms 238 ms / 2 on an accented note, voice.rs:176-183, generated.rs:86: 0.013 of its peak 0.75 s " +
      "after the note-on, the cutoff within 0.2 % of idle), and the oscillator stays at the note's key, 3.2 dB under " +
      "the idle level through the same ladder (a model). 0.25 s after the note-off",
  ),
  exactZero: { judged: false },
  variesPerNote: null,
};

const SURGEON_PITCH_OVERRIDES: readonly Override[] = [
  {
    path: "live.length",
    value: 1,
    reason:
      "\"Length: from a short hit to a long decay\" (surgeon.md:123): a kept setting. At 1, over 1 − Held (box default " +
      "0.08), the gate holds for the note (crates/stock-devices/device-surgeon/src/pattern.rs:246-249, voice.rs:137), so " +
      "the gate low-pass, whose cutoff follows the gate in fixed Hz (voice.rs:192), stays open over the window. It was " +
      "not the cause of the first runs' refusal: that was the lanes' amounts and Strike, which a track note takes " +
      "while the transport plays (engine.rs:191-199, pattern.rs:238-243; the overrides below and the note's First runs)",
  },
  {
    path: "live.strikeB",
    value: 0,
    reason:
      "\"The rows **A** to **D** say how much each lane adds to it\" (surgeon.md:106-107): Strike's lane B's box default 0.75, " +
      "which a track note takes while the transport plays (crates/stock-devices/device-surgeon/src/engine.rs:191-199, " +
      "pattern.rs:238-243)",
  },
  {
    path: "live.feedbackA",
    value: 0,
    reason:
      "\"The rows **A** to **D** say how much each lane adds to it\" (surgeon.md:106-107): Feedback's lane A's box default 0.8, " +
      "which a track note takes while the transport plays (crates/stock-devices/device-surgeon/src/engine.rs:191-199, " +
      "pattern.rs:238-243)",
  },
  {
    path: "live.foldC",
    value: 0,
    reason:
      "\"The rows **A** to **D** say how much each lane adds to it\" (surgeon.md:106-107): Fold's lane C's box default 0.5, " +
      "which a track note takes while the transport plays (crates/stock-devices/device-surgeon/src/engine.rs:191-199, " +
      "pattern.rs:238-243)",
  },
  {
    path: "live.lengthD",
    value: 0,
    reason:
      "\"The rows **A** to **D** say how much each lane adds to it\" (surgeon.md:106-107): Length's lane D's box default 1, " +
      "which a track note takes while the transport plays (crates/stock-devices/device-surgeon/src/engine.rs:191-199, " +
      "pattern.rs:238-243)",
  },
  {
    path: "live.strike",
    value: 0,
    reason:
      "\"Strike: extra depth at the start of every note.\" (surgeon.md:117): 0, no decaying modulation index. With the " +
      "Rectified wave's non-zero mean (crates/stock-devices/device-surgeon/src/voice.rs:22,182,187) a decaying index " +
      "adds a phase ramp that does not scale with the key and moves the carrier's sidebands by a fixed few Hz (a model " +
      "with the lanes' Strike and Feedback matched 1 partial; with both at 0, 11)",
  },
];

export const surgeon: InstrumentProfile = {
  id: "surgeon",
  label: "Surgeon (pattern Off)",
  factory: "Surgeon",
  overrides: { pitch: SURGEON_PITCH_OVERRIDES, tuning: SURGEON_PITCH_OVERRIDES },
  pitch: {
    kind: "tracked",
    // FM with Ratio 1 at 2.41 (not whole: "metallic", surgeon.md): inharmonic partials that all scale with the key
    reader: "partials",
    hzAtKey60: null,
    authority: source(
      "crates/stock-devices/device-surgeon/src/device.rs:169 and voice.rs:177: a track note plays its key against " +
        "440 in equal temperament; surgeon.md:36-37 \"While **Off**, Surgeon plays the notes of its track\"",
    ),
  },
  // read early: the default sound (Length 0) is the shortest hit (SHORTEST 0.05 s to −60 dB, crates/stock-devices/device-surgeon/src/
  // pattern.rs:17,259). The window holds the sub-sine an octave under the key (Sine Pitch 0, "a plain sine under the
  // sound, at the pitch or an octave below", surgeon.md:125; sine_ratio 0.5, pattern.rs:265), which moves with the key
  pitchWindowMs: [5, 100],
  tuneControl: null,
  projectTuning: {
    kind: "reported",
    authority: source(
      "crates/stock-devices/device-surgeon/src/voice.rs:177: 440 x 2^((pitch − 69) / 12), a literal 440; the manual " +
        "sets the pattern's centre in Hz (surgeon.md:23) and makes no claim for track notes",
    ),
  },
  velocity: {
    kind: "reported",
    authority: manual("surgeon.md:127", "**Velocity**: how much the velocity of a note changes its strike."),
  },
  // Length 0: "from a short hit to a long decay" (surgeon.md:123), the gate envelope ends the note by itself
  sustains: false,
  onsetLimitFrames: ONSET_ONE_FRAME,
  onsetReason: ONSET_ONE_FRAME_REASON,
  releaseLimitSeconds: 1.5,
  releaseAuthority: source(
    "the gate is a hit envelope reaching −60 dB at its decay, SHORTEST 0.05 s to LONGEST 0.9 s by Length " +
      "(crates/stock-devices/device-surgeon/src/pattern.rs:17-18,259), stopping at −66 dB (hit_envelope.rs:1-6, 0.5 x SILENCE); whatever " +
      "its curve, idle within 1.43 x decay (the slowest curve's 1 / (1 + rate t)^2 at −66 dB), at most 1.29 s; " +
      "rounded up to 1.5 s from the note-on",
  ),
  exactZero: { judged: false },
  variesPerNote: null,
};
