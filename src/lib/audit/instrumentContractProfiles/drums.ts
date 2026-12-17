// Plain Node must load this file: no SDK value imports.
/**
 * The ten openDrum voice profiles, factory defaults. Shared facts (source paths under
 * `crates/stock-devices/opendrum/`):
 * - The device adds `12 x log2(A4 / 440)` to every note's transpose (`crates/stock-devices/opendrum/opendrum-device/src/lib.rs:190-191`), so every
 *   pitched voice follows the project tuning; the shaker ignores its transpose (`crates/stock-devices/opendrum/opendrum/src/shaker.rs:90-92`).
 * - Every box's `play` defaults to 0, Mono: a hit is not cut at its note-off, so every drum is a hit
 *   (`sustains: false`) and its release limit counts from the note-on. `velocity` (the knob) defaults to 1 (each
 *   device's `crates/stock-devices/device-opendrum-<voice>/schema.json`, field `velocity`, value 1).
 * - Hits decay by `HitEnvelope` (`crates/dsp/src/hit_envelope.rs:1-3,36-42,104`): −60 dB at the envelope's time,
 *   stopping under a floor. With the voices' ENVELOPE_FLOOR 1e-5 (−100 dB) an exponential (curve 0) or flatter
 *   (curve > 0) decay is idle within 100 / 60 = 5/3 of its time; with the default floor (−66 dB) within 1.1 of it.
 * - A voice that is not active adds nothing (`filter(|voice| voice.active)` in each engine's process), so with Drive 0
 *   the output is exactly 0 once the voices end. Drive above 0 runs a DC blocker after the voices
 *   (`crates/stock-devices/opendrum/opendrum/src/common.rs:100-105`) until the device rests one second after `is_silent`
 *   (`crates/stock-devices/opendrum/opendrum-device/src/lib.rs:168-172`), when it stops writing (the host clears the output).
 */
import type { Override } from "../instrumentContractTypes";
import {
  ONSET_ONE_FRAME, ONSET_ONE_FRAME_REASON, RISES_MARGIN_DB, manual, semitonesBetween, source, type InstrumentProfile,
  type VelocitySpec,
} from "./types";

const FOLLOWS_TUNING = source(
  "crates/stock-devices/opendrum/opendrum-device/src/lib.rs:190-191: tuning = 12 x log2(base_frequency / 440) added " +
    "to the note's transpose",
);

const VELOCITY_ROW = (file: string, line: number, quote: string): VelocitySpec => ({
  kind: "rises", marginDb: RISES_MARGIN_DB, velocities: [1, 0.5], authority: manual(`${file}:${line}`, quote),
});

const LEVEL_VELOCITY = "**Velocity**: how much the note's velocity changes the level.";
const KEY_AT_TUNE = "On a track, key 60 plays at Tune, every key above or below moves it by a semitone.";

const VOICES_END_EXACT = (engine: string) =>
  source(
    `crates/stock-devices/opendrum/opendrum/src/${engine}: only active voices are summed and Drive is 0 (or absent), ` +
      "so the output is exactly 0 once the hit's envelopes are idle",
  );

const DRIVE_ONSET_FRAMES = 15;
const DRIVE_ONSET_REASON =
  "Drive above 0 runs the hit through the 2x oversampled drive (crates/stock-devices/opendrum/opendrum/src/common.rs:68-99, ResamplerMono::new(2)), " +
  "whose up + down group delay is 15 frames (crates/dsp/src/resampler.rs:158-161): the first non-zero frame lies within it";

export const drumBell: InstrumentProfile = {
  id: "drum-bell",
  label: "openDrum Bell",
  factory: "OpenDrumBell",
  overrides: {},
  pitch: {
    kind: "tracked",
    // two pulse tones at Tune and Tune x Ratio 1.477 with their harmonics: fixed ratios that scale with the key; Color
    // is a band-pass in Hz that does not move (opendrum-bell.md:39)
    reader: "partials",
    hzAtKey60: null,
    authority: manual("opendrum-bell.md:17", KEY_AT_TUNE),
  },
  // after Strike's first 50 ms (opendrum-bell.md:41), inside Decay 0.7 s
  pitchWindowMs: [60, 400],
  tuneControl: {
    path: "tune",
    value: 836,
    expectedSemitones: semitonesBetween(558, 836),
    authority: manual("opendrum-bell.md:31", "**Tune**: the pitch of the lower tone."),
  },
  projectTuning: { kind: "follows", authority: FOLLOWS_TUNING },
  velocity: VELOCITY_ROW("opendrum-bell.md", 50, LEVEL_VELOCITY),
  sustains: false,
  onsetLimitFrames: ONSET_ONE_FRAME,
  onsetReason: ONSET_ONE_FRAME_REASON,
  releaseLimitSeconds: 1.25,
  releaseAuthority: source(
    "the ring envelope's time is Decay 0.7 s (box default; crates/stock-devices/opendrum/opendrum/src/bell.rs:77), exponential to the floor 1e-5 " +
      "(bell.rs:19,79): idle at 5/3 x 0.7 = 1.17 s; the strike envelope is shorter (STRIKE_DECAY 0.05 s, bell.rs:17,76). " +
      "No drive. Rounded up to 1.25 s from the note-on",
  ),
  exactZero: { judged: true, authority: VOICES_END_EXACT("bell.rs:100,151") },
  variesPerNote: null,
};

const CLAP_PITCH_OVERRIDES: readonly Override[] = [
  {
    path: "hands",
    value: 8,
    reason:
      "\"Hands: how many hands clap, 1 to 8.\" (opendrum-clap.md:31): the most noise per hit, so the band read over it " +
      "varies the least",
  },
  {
    path: "gap",
    value: 0.04,
    reason:
      "\"Gap: the time between two hands, up to 40 ms.\" (opendrum-clap.md:32): the widest gap, which also stretches " +
      "each hand's fade by (Gap / 0.0116)^2 (crates/stock-devices/opendrum/opendrum/src/clap.rs:21,159-161)",
  },
  {
    path: "decay",
    value: 0.2,
    reason:
      "\"Decay: how long each hand lasts.\" (opendrum-clap.md:41): the longest, 0.2 s, stretched x 11.9 by the gap to " +
      "2.38 s to −60 dB: the noise rings through the 1.2 s window",
  },
  {
    path: "tone",
    value: 500,
    reason:
      "\"Tone: the pitch of the band the clap sounds in\" (opendrum-clap.md:49): 500 Hz puts key 60's band at " +
      "0.5 kHz and key 72's at 1 kHz, where the band-shift reader reads within 10 cents (its default 1055 Hz puts " +
      "key 72 above 2 kHz, where it reads 30 to 75 cents off)",
  },
  {
    path: "snap",
    value: 0,
    reason:
      "\"Snap: a bright crack on every hand\" (opendrum-clap.md:42): high-passed at a fixed 2 kHz " +
      "(crates/stock-devices/opendrum/opendrum/src/clap.rs:34-35), it does not move with the key and would pull the band's centre",
  },
  {
    path: "room",
    value: -48,
    reason:
      "\"Level: the level of the room after the last hand\" (opendrum-clap.md:56); −48 dB is LEVEL_OFF, the room off " +
      "(crates/stock-devices/opendrum/opendrum/src/clap.rs:16-17): the room's high-pass sits at a fixed share of Tone without the key " +
      "(clap.rs:270), so only half of its band moves",
  },
];

export const drumClap: InstrumentProfile = {
  id: "drum-clap",
  label: "openDrum Clap",
  factory: "OpenDrumClap",
  overrides: { pitch: CLAP_PITCH_OVERRIDES, tune: CLAP_PITCH_OVERRIDES, tuning: CLAP_PITCH_OVERRIDES },
  pitch: {
    kind: "tracked",
    // noise through a filter at Tone x key (crates/stock-devices/opendrum/opendrum/src/clap.rs:197-201): the fine structure is the same noise in
    // both renders, so the band's centre is read, not the peaks
    reader: "band-shift",
    hzAtKey60: null,
    authority: manual(
      "opendrum-clap.md:17",
      "On a track, key 60 plays at Tone, every key above or below moves Tone by a semitone.",
    ),
  },
  // eight hands 40 ms apart, each fading over 2.38 s: the first 1.2 s of every hit
  pitchWindowMs: [0, 1200],
  pitchHits: {
    count: 8,
    releaseSeconds: 3.5,
    authority: source(
      "one hit's band read varies with its noise: a model of the burst path (Hands 8, Gap 0.04 s, Decay 0.2 s, Snap 0, " +
        "room off) reads the octave with a standard deviation of 35 cents over 40 noise seeds at 48 kHz; eight hits " +
        "summed, 14 cents over 30 (3 x 14 = 43, under the reader's 50; +1 semitone 6, the tune 13; 10, 6 and 11 at " +
        "44.1 kHz), and an 11-semitone pair reads 98 cents off on average, never under 68. " +
        "Eight hits are not one note alone, and that holds here only because each hit's noise is reseeded from the " +
        "device's hit counter (crates/stock-devices/opendrum/opendrum/src/clap.rs:139-141,257,264): the two renders of a row hear the same seed " +
        "sequence. Each hit starts on an idle voice (clap.rs:133,163) once the last one is over: its last hand starts " +
        "6 x Gap + Last 0.71 x Gap = 0.268 s after the note-on (clap.rs:142-157, Spread 0), its burst falls 60 dB per " +
        "Decay 0.2 x (0.04 / 0.0116)^2 = 2.38 s (clap.rs:159-161) and the voice ends under SILENT 1e-4, −80 dB " +
        "(clap.rs:52,231,234-235): 0.268 + 4/3 x 2.38 = 3.44 s, the room off adding nothing (clap.rs:204,269); " +
        "rounded up to 3.5 s",
    ),
  },
  tuneControl: {
    path: "tone",
    value: 750,
    expectedSemitones: semitonesBetween(500, 750),
    authority: manual("opendrum-clap.md:49", "**Tone**: the pitch of the band the clap sounds in."),
  },
  projectTuning: { kind: "follows", authority: FOLLOWS_TUNING },
  velocity: VELOCITY_ROW(
    "opendrum-clap.md",
    66,
    "**Velocity**: how much the note's velocity changes the level. Soft notes also bring fewer hands.",
  ),
  sustains: false,
  onsetLimitFrames: ONSET_ONE_FRAME,
  onsetReason: ONSET_ONE_FRAME_REASON,
  releaseLimitSeconds: 3.4,
  releaseAuthority: source(
    "the room's second stage lasts Room Decay 0.41 s x ROOM_TAIL_TIME 6 = 2.46 s to −60 dB (crates/stock-devices/opendrum/opendrum/src/clap.rs:" +
      "50,175), exponential to its floor 1e-4 (clap.rs:176): idle 4/3 x 2.46 = 3.28 s after the last hand, which " +
      "starts within 3 x Gap 11.5 ms (attack 1 ms, hold 8 ms, clap.rs:42-43). Drive 0. Rounded up to 3.4 s from the " +
      "note-on; longer than the probe's 2 s after the note: the render is sized from this limit",
  ),
  exactZero: { judged: true, authority: VOICES_END_EXACT("clap.rs:233-235,277") },
  variesPerNote: {
    kind: "varies",
    authority: source(
      "crates/stock-devices/opendrum/opendrum/src/clap.rs:139-141,264: each hit's noise is reseeded from the device's " +
        "hit counter",
    ),
  },
};

export const drumCymbal: InstrumentProfile = {
  id: "drum-cymbal",
  label: "openDrum Cymbal",
  factory: "OpenDrumCymbal",
  overrides: {},
  pitch: {
    kind: "tracked",
    // six squares at fixed inharmonic frequencies x Tune x key (crates/stock-devices/opendrum/opendrum/src/cymbal.rs:15,112)
    reader: "partials",
    hzAtKey60: null,
    authority: manual("opendrum-cymbal.md:17", KEY_AT_TUNE),
  },
  // after the body's 40 ms swell (cymbal.rs:20,98), inside Decay 0.75 s
  pitchWindowMs: [50, 500],
  tuneControl: {
    path: "tune",
    value: 1.5,
    expectedSemitones: semitonesBetween(1, 1.5),
    authority: manual("opendrum-cymbal.md:31", "**Tune**: the pitch of all six oscillators, as a factor of the classic tuning."),
  },
  projectTuning: { kind: "follows", authority: FOLLOWS_TUNING },
  velocity: VELOCITY_ROW("opendrum-cymbal.md", 42, LEVEL_VELOCITY),
  sustains: false,
  onsetLimitFrames: 30,
  onsetReason:
    "\"Every hit starts the oscillators somewhere else\" (opendrum-cymbal.md:4): six squares (crates/stock-devices/opendrum/opendrum/src/cymbal.rs:" +
    "15) sum to exactly 0 while three sit high and three low, until the first square's edge, within half a period of " +
    "the fastest (800 Hz x Tune 1: 0.625 ms, 30 frames at 48 kHz, 27.6 at 44.1 kHz)",
  releaseLimitSeconds: 1.25,
  releaseAuthority: source(
    "the top and sizzle fade over TOP_TIME 0.85 x Decay^0.6 = 0.715 s at Decay 0.75 (crates/stock-devices/opendrum/opendrum/src/cymbal.rs:26-28," +
      "100-102), exponential to the floor 1e-5 (cymbal.rs:34,104): idle 5/3 x 0.715 = 1.19 s; the body is linear " +
      "(BODY_CURVE 1, cymbal.rs:21,99), ending at its attack + Decay, 0.79 s. No drive. Rounded up to 1.25 s from the " +
      "note-on",
  ),
  exactZero: { judged: true, authority: VOICES_END_EXACT("cymbal.rs:130,169") },
  variesPerNote: {
    kind: "varies",
    authority: manual("opendrum-cymbal.md:4", "Every hit starts the oscillators somewhere else."),
  },
};

const HAT_PITCH_OVERRIDES: readonly Override[] = [
  {
    path: "decay",
    value: 0.5,
    reason:
      "\"Decay: how long the fade takes\" (opendrum-hat.md:48): 0.5 s instead of 0.13 s gives the partials reader a " +
      "window long enough to resolve six squares' harmonics; the partials' frequencies do not depend on it",
  },
  {
    path: "color",
    value: 2000,
    reason:
      "\"Color: where the high-pass cuts in, from full to thin and bright\" (opendrum-hat.md:32): the default 6300 Hz " +
      "leaves only the squares' upper harmonics, a dense comb in a fixed band (hat.rs:17-20,116-118) where even a " +
      "5-cent match aligns the wrong shift (an additive model of the six squares through this band read an octave as " +
      "5.20 semitones with 5 peaks matched); 2000 Hz lets the lower harmonics through " +
      "(the model read the octave, Tune x1.5 and 11 semitones exactly at 200, 1000 and 2000 Hz). The high-pass is in Hz, " +
      "so no partial's frequency depends on it",
  },
];

export const drumHat: InstrumentProfile = {
  id: "drum-hat",
  label: "openDrum Hat",
  factory: "OpenDrumHat",
  overrides: { pitch: HAT_PITCH_OVERRIDES, tune: HAT_PITCH_OVERRIDES, tuning: HAT_PITCH_OVERRIDES },
  pitch: {
    kind: "tracked",
    // six squares at fixed inharmonic frequencies x Tune x key (crates/stock-devices/opendrum/opendrum/src/hat.rs:16,101); Color is a high-pass in
    // Hz that does not move (hat.rs:35), so the peaks are aligned, not the spectral envelope
    reader: "partials",
    hzAtKey60: null,
    authority: manual("opendrum-hat.md:17", KEY_AT_TUNE),
  },
  pitchWindowMs: [5, 300],
  tuneControl: {
    path: "tune",
    value: 1.5,
    expectedSemitones: semitonesBetween(1, 1.5),
    authority: manual("opendrum-hat.md:31", "**Tune**: the pitch of all six oscillators, as a factor of the classic tuning."),
  },
  projectTuning: { kind: "follows", authority: FOLLOWS_TUNING },
  velocity: VELOCITY_ROW("opendrum-hat.md", 56, LEVEL_VELOCITY),
  sustains: false,
  onsetLimitFrames: 30,
  onsetReason:
    "\"Every hit starts the oscillators somewhere else\" (opendrum-hat.md:4): six squares (crates/stock-devices/opendrum/opendrum/src/hat.rs:16) sum " +
    "to exactly 0 while three sit high and three low, until the first square's edge, within half a period of the " +
    "fastest (800 Hz x Tune 1: 0.625 ms, 30 frames at 48 kHz, 27.6 at 44.1 kHz)",
  releaseLimitSeconds: 0.25,
  releaseAuthority: source(
    "Hold 0, then Decay 0.13 s (box defaults; crates/stock-devices/opendrum/opendrum/src/hat.rs:91) at Curve 0, exponential to the floor 1e-5 " +
      "(hat.rs:31,93): idle 5/3 x 0.13 = 0.22 s. No drive. Rounded up to 0.25 s from the note-on",
  ),
  exactZero: { judged: true, authority: VOICES_END_EXACT("hat.rs:121,164") },
  variesPerNote: {
    kind: "varies",
    authority: manual(
      "opendrum-hat.md:4",
      "Every hit starts the oscillators somewhere else, so no two hits sound exactly the same.",
    ),
  },
};

const KICK_PITCH_OVERRIDES: readonly Override[] = [
  {
    path: "pitch",
    value: 0,
    reason: "\"Pitch: how far above Tune the hit starts\" (opendrum-kick.md:36): 0 starts the body at Tune, no sweep",
  },
  {
    path: "drift",
    value: 0,
    reason:
      "\"Drift: a second, slow fall during the decay that sinks the pitch further\" (opendrum-kick.md:38): 0 keeps the " +
      "body at Tune",
  },
  {
    path: "skin",
    value: 0,
    reason:
      "\"Skin: the overtones of a drum skin that ring shortly after the hit\" (opendrum-kick.md:42): inharmonic " +
      "resonators (kick.rs:17) that would blur the body's period",
  },
];

export const drumKick: InstrumentProfile = {
  id: "drum-kick",
  label: "openDrum Kick",
  factory: "OpenDrumKick",
  overrides: { pitch: KICK_PITCH_OVERRIDES, tune: KICK_PITCH_OVERRIDES, tuning: KICK_PITCH_OVERRIDES },
  pitch: {
    kind: "tracked",
    reader: "f0",
    // the box default Tune
    hzAtKey60: 51.43,
    authority: manual(
      "opendrum-kick.md:18",
      "On a track, the key sets the pitch: key 60 plays at Tune, every key above or below moves it by a semitone.",
    ),
  },
  // after the click (CLICK_LENGTH 0.03 s, crates/stock-devices/opendrum/opendrum/src/common.rs:9), inside Decay 1.137 s
  pitchWindowMs: [50, 450],
  tuneControl: {
    path: "tune",
    value: 77.05,
    expectedSemitones: semitonesBetween(51.43, 77.05),
    authority: manual("opendrum-kick.md:35", "**Tune**: the pitch the body settles on, 30 to 120 Hz."),
  },
  projectTuning: { kind: "follows", authority: FOLLOWS_TUNING },
  velocity: VELOCITY_ROW(
    "opendrum-kick.md",
    72,
    "**Velocity**: how much the note's velocity changes the level and how far the pitch falls.",
  ),
  sustains: false,
  onsetLimitFrames: DRIVE_ONSET_FRAMES,
  onsetReason: `box default Drive 0.82 dB. ${DRIVE_ONSET_REASON}`,
  releaseLimitSeconds: 2.3,
  releaseAuthority: source(
    "Decay 1.137 s (box default) on the amp envelope with its default floor (−66 dB) and Punch 0.078 (flatter than " +
      "exponential): idle within 1.1 x 1.137 = 1.25 s (crates/stock-devices/opendrum/opendrum/src/kick.rs:118-119, hit_envelope.rs:45,104); Drive " +
      "0.82 dB keeps its DC blocker (5 Hz, kick.rs:38) running until the device rests 1 s after the voices end " +
      "(crates/stock-devices/opendrum/opendrum-device/src/lib.rs:168-172): 2.25 s, rounded up to 2.3 s from the note-on",
  ),
  exactZero: {
    judged: true,
    authority: source(
      "crates/stock-devices/opendrum/opendrum-device/src/lib.rs:168-172: one second after is_silent the device " +
        "returns without writing, and the host clears every instrument's output before process",
    ),
  },
  variesPerNote: null,
};

const PERC_PITCH_OVERRIDES: readonly Override[] = [
  {
    path: "pitch",
    value: 0,
    reason:
      "\"Pitch: where the hit starts against Tune, from four octaves below to four above\" (opendrum-perc.md:40): 0 " +
      "starts at Tune, no sweep (the default 48 falls four octaves over Sweep)",
  },
  {
    path: "decay",
    value: 4,
    reason:
      "\"Decay: how long the hit lasts\" (opendrum-perc.md:42): 4 s, the field's maximum. NSDF reads a decaying sine " +
      "sharp, more so the faster it decays against its frequency: at the default 0.2 s a 120 Hz sine read over " +
      "10..250 ms reads +6.4 cents (+0.6 at 240 Hz, an octave read 5.8 cents short; the first run read +5.89 and " +
      "−4.97), at 4 s under 0.05 cents (a model: a sine decaying exponentially to −60 dB at Decay; the profiles' test " +
      "pins it)",
  },
];

export const drumPerc: InstrumentProfile = {
  id: "drum-perc",
  label: "openDrum Perc",
  factory: "OpenDrumPerc",
  overrides: { pitch: PERC_PITCH_OVERRIDES, tune: PERC_PITCH_OVERRIDES, tuning: PERC_PITCH_OVERRIDES },
  pitch: {
    kind: "tracked",
    // a sine carrier at Tune phase modulated by a sine at Tune x Ratio (perc.rs:100-105). Ratio's box default 1 is
    // whole ("Whole numbers sound tonal", opendrum-perc.md:32): the carrier and its sidebands are harmonics of Tune,
    // and the Index falls by 60 dB over Bite 0.03 s (box default; perc.rs:90,103-104) to a lone sine at Tune, so the
    // window is periodic at Tune throughout: f0 reads it. Expected: the box default Tune, 120 Hz, at key 60
    reader: "f0",
    hzAtKey60: 120,
    authority: manual("opendrum-perc.md:17", KEY_AT_TUNE),
  },
  pitchWindowMs: [10, 250],
  tuneControl: {
    path: "tune",
    value: 180,
    expectedSemitones: semitonesBetween(120, 180),
    authority: manual("opendrum-perc.md:31", "**Tune**: the pitch the hit settles on."),
  },
  projectTuning: { kind: "follows", authority: FOLLOWS_TUNING },
  velocity: VELOCITY_ROW(
    "opendrum-perc.md",
    58,
    "**Velocity**: how much the note's velocity changes the level and the Index.",
  ),
  sustains: false,
  onsetLimitFrames: ONSET_ONE_FRAME,
  onsetReason: ONSET_ONE_FRAME_REASON,
  releaseLimitSeconds: 0.4,
  releaseAuthority: source(
    "Decay 0.2 s at Curve 0 (box defaults; crates/stock-devices/opendrum/opendrum/src/perc.rs:88-89), exponential to the floor 1e-5 (perc.rs:21,92): " +
      "idle 5/3 x 0.2 = 0.33 s. Drive 0. Rounded up to 0.4 s from the note-on",
  ),
  exactZero: { judged: true, authority: VOICES_END_EXACT("perc.rs:113,154") },
  variesPerNote: null,
};

const RIM_PITCH_OVERRIDES: readonly Override[] = [
  {
    path: "decay",
    value: 0.3,
    reason:
      "\"Decay: how long the hit lasts\" (opendrum-rim.md:49): 0.3 s instead of 0.012 s lets the tones ring (Ring " +
      "0.17 s) long enough for the partials reader to resolve them; their frequencies do not depend on it",
  },
  {
    path: "ringHigh",
    value: 0.17,
    reason:
      "\"Ring: how long the second tone rings, the third rings half as long\" (opendrum-rim.md:42): 0.17 s, the first " +
      "tone's Ring, instead of 0.035 s (rim.rs:96-97) keeps the second tone in the window, so the Drive's products of " +
      "the two (each m x first ± n x second, scaling with the key) stand out: an additive model of the two tones " +
      "through the Drive matched 4 peaks at 0.035 s and 12 at 0.17 s; the tones' frequencies do not depend on it",
  },
  {
    path: "click",
    value: 0,
    reason:
      "\"Click: the level of the click at the start, at the pitch of the third tone\" (opendrum-rim.md:58): its band " +
      "sits at Tune x High Ratio without the key or the project tuning (crates/stock-devices/opendrum/opendrum/src/rim.rs:161) and it is half noise " +
      "(rim.rs:120-121), so it would move no peak with the key in the first 30 ms",
  },
];

export const drumRim: InstrumentProfile = {
  id: "drum-rim",
  label: "openDrum Rim",
  factory: "OpenDrumRim",
  overrides: { pitch: RIM_PITCH_OVERRIDES, tune: RIM_PITCH_OVERRIDES, tuning: RIM_PITCH_OVERRIDES },
  pitch: {
    kind: "tracked",
    // tones at Tune x key and Tune x key x Ratio 3.6 (rim.rs:110-116; High 0 leaves the third silent): two sines, too
    // few peaks alone. Drive (box default 12 dB) runs their sum through a 2x oversampler (linear filters, with state,
    // common.rs:93,99) around a tanh curve applied per sample (common.rs:97-98): the curve makes the products
    // m x first ± n x second, and linear filtering moves none of them, so all scale with the key and give the reader
    // its peaks. The click does not (its
    // band is Tune x High Ratio without the key, rim.rs:161; the pitch overrides set it to 0); Cut is a high-pass in
    // Hz that does not move
    reader: "partials",
    hzAtKey60: null,
    authority: manual("opendrum-rim.md:17", KEY_AT_TUNE),
  },
  pitchWindowMs: [5, 150],
  tuneControl: {
    path: "tune",
    value: 714,
    expectedSemitones: semitonesBetween(476, 714),
    authority: manual("opendrum-rim.md:31", "**Tune**: the pitch of the first tone."),
  },
  projectTuning: { kind: "follows", authority: FOLLOWS_TUNING },
  velocity: VELOCITY_ROW("opendrum-rim.md", 69, LEVEL_VELOCITY),
  sustains: false,
  onsetLimitFrames: DRIVE_ONSET_FRAMES,
  onsetReason: `box default Drive 12 dB. ${DRIVE_ONSET_REASON}`,
  releaseLimitSeconds: 1.1,
  releaseAuthority: source(
    "the hit ends with its amp envelope (Decay 0.012 s, Punch 0.7: idle within 5/3 x 0.012 s, floor 1e-5, " +
      "crates/stock-devices/opendrum/opendrum/src/rim.rs:24,99-101) and the click (CLICK_LENGTH 0.03 s, rim.rs:124); Drive 12 dB keeps its DC blocker " +
      "(30 Hz, rim.rs:25) running until the device rests 1 s after the voices end (crates/stock-devices/opendrum/opendrum-device/src/lib.rs:" +
      "168-172): 1.03 s, rounded up to 1.1 s from the note-on",
  ),
  exactZero: {
    judged: true,
    authority: source(
      "crates/stock-devices/opendrum/opendrum-device/src/lib.rs:168-172: one second after is_silent the device " +
        "returns without writing, and the host clears every instrument's output before process",
    ),
  },
  variesPerNote: {
    kind: "repeats",
    // Restart is On by default (box default 1): the tones start at phase 0 on every hit (rim.rs:88-89) and the click
    // has one seed for every hit (rim.rs:22-23); with Restart Off the phases are reseeded per hit (rim.rs:90-93)
    authority: manual(
      "opendrum-rim.md:60",
      "**Restart**: On: every hit starts the tones at the same point and sounds the same.",
    ),
  },
};

export const drumShaker: InstrumentProfile = {
  id: "drum-shaker",
  label: "openDrum Shaker",
  factory: "OpenDrumShaker",
  overrides: {},
  pitch: {
    kind: "none",
    authority: manual("opendrum-shaker.md:16", "The key does not change the sound, every note plays the same shaker."),
  },
  // no pitch row reads it
  pitchWindowMs: [0, 40],
  tuneControl: null,
  projectTuning: {
    kind: "ignores",
    authority: source(
      "crates/stock-devices/opendrum/opendrum/src/shaker.rs:90-92: note_on ignores its transpose, which carries the " +
        "project tuning (crates/stock-devices/opendrum/opendrum-device/src/lib.rs:190-191)",
    ),
  },
  velocity: VELOCITY_ROW("opendrum-shaker.md", 41, LEVEL_VELOCITY),
  sustains: false,
  onsetLimitFrames: ONSET_ONE_FRAME,
  onsetReason: `the hit swells in over Attack 0.02 s from 0: ${ONSET_ONE_FRAME_REASON}`,
  releaseLimitSeconds: 0.06,
  releaseAuthority: source(
    "Attack 0.02 s, then Decay 0.012 s at Curve 0.3 (box defaults; crates/stock-devices/opendrum/opendrum/src/shaker.rs:63-64), no slower than " +
      "exponential to the floor 1e-5 (shaker.rs:17,65): idle by 0.02 + 5/3 x 0.012 = 0.04 s. No drive. 0.06 s from " +
      "the note-on",
  ),
  exactZero: { judged: true, authority: VOICES_END_EXACT("shaker.rs:76") },
  variesPerNote: {
    kind: "varies",
    authority: manual("opendrum-shaker.md:3", "Every hit has its own noise."),
  },
};

const SNARE_PITCH_OVERRIDES: readonly Override[] = [
  {
    path: "pitch",
    value: 0,
    reason: "\"Pitch: how far above Tune the hit starts\" (opendrum-snare.md:34): 0 starts the bodies at Tune, no sweep",
  },
  {
    path: "level",
    value: -48,
    reason:
      "\"Level: how loud the noise is\" (opendrum-snare.md:53); −48 dB is LEVEL_OFF, the wires off (crates/stock-devices/opendrum/opendrum/src/" +
      "snare.rs:41-42): their noise would bury the bodies' peaks",
  },
  {
    path: "decay",
    value: 1,
    reason:
      "\"Decay: how long the bodies ring\" (opendrum-snare.md:36): 1 s instead of 0.209 s. The upper body rings " +
      "Decay x (1.42 / Ratio)^4.4 = 0.25 x Decay (snare.rs:57-58,144-145) and the skins Decay / 3 to Decay / 6 " +
      "(snare.rs:289-291): at the default they are 60 dB down within 35 to 70 ms, so a window after the click held " +
      "the lower body alone. The partials' frequencies do not depend on it",
  },
  {
    path: "skin",
    value: 1,
    reason:
      "\"Skin: the overtones of a drum skin that ring shortly after the hit\" (opendrum-snare.md:46): 1 instead of " +
      "0.1612 strikes the four skins (Tune x 1.59, 2.14, 2.30, 2.65, snare.rs:18,219-221, all scaling with the key) " +
      "at 0.35 (snare.rs:19,183) instead of 0.056, so they stand clear of the bodies in the window",
  },
];

export const drumSnare: InstrumentProfile = {
  id: "drum-snare",
  label: "openDrum Snare",
  factory: "OpenDrumSnare",
  overrides: { pitch: SNARE_PITCH_OVERRIDES, tune: SNARE_PITCH_OVERRIDES, tuning: SNARE_PITCH_OVERRIDES },
  pitch: {
    kind: "tracked",
    // two bodies at Tune and Tune x Ratio 1.943, skin overtones at fixed ratios: every partial scales with the key.
    // An additive model of these six (the pitch overrides' Decay 1 s, Skin 1, wires off) read all six matched at
    // both rates for the octave, Tune x1.5, the tuning and 11 semitones; the default Decay and Skin matched 1 to 3
    reader: "partials",
    hzAtKey60: null,
    authority: manual("opendrum-snare.md:17", KEY_AT_TUNE),
  },
  // after the click (CLICK_LENGTH 0.03 s, common.rs:9, added only while under it, snare.rs:213-215), inside the
  // overrides' Decay 1 s
  pitchWindowMs: [35, 300],
  tuneControl: {
    path: "tune",
    value: 256.74,
    expectedSemitones: semitonesBetween(171.16, 256.74),
    authority: manual("opendrum-snare.md:31", "**Tune**: the pitch of the first body, 80 to 600 Hz."),
  },
  projectTuning: { kind: "follows", authority: FOLLOWS_TUNING },
  velocity: VELOCITY_ROW("opendrum-snare.md", 64, LEVEL_VELOCITY),
  sustains: false,
  onsetLimitFrames: ONSET_ONE_FRAME,
  onsetReason: ONSET_ONE_FRAME_REASON,
  releaseLimitSeconds: 1.4,
  releaseAuthority: source(
    "Curve −0.2745 (box default) adds the wires' second stage: Wire Decay 0.1944 s x TAIL_TIME 4 = 0.78 s " +
      "(crates/stock-devices/opendrum/opendrum/src/snare.rs:50-51,149,175), exponential to the floor 1e-5 (snare.rs:48,155): idle 5/3 x 0.78 = " +
      "1.30 s; the bodies (Decay 0.209 s, Punch −0.022) end sooner. Drive 0. Rounded up to 1.4 s from the note-on",
  ),
  exactZero: { judged: true, authority: VOICES_END_EXACT("snare.rs:226-228") },
  variesPerNote: null,
};

const TOM_PITCH_OVERRIDES: readonly Override[] = [
  {
    path: "pitch",
    value: 0,
    reason: "\"Pitch: how far above Tune the hit starts\" (opendrum-tom.md:32): 0 starts the body at Tune, no sweep",
  },
  {
    path: "noise",
    value: -48,
    reason: "\"Level: the level of the noise. At -48 dB there is none.\" (opendrum-tom.md:53): no noise under the body",
  },
];

export const drumTom: InstrumentProfile = {
  id: "drum-tom",
  label: "openDrum Tom",
  factory: "OpenDrumTom",
  overrides: { pitch: TOM_PITCH_OVERRIDES, tune: TOM_PITCH_OVERRIDES, tuning: TOM_PITCH_OVERRIDES },
  pitch: {
    kind: "tracked",
    reader: "f0",
    // the box default Tune
    hzAtKey60: 88,
    authority: manual("opendrum-tom.md:17", KEY_AT_TUNE),
  },
  pitchWindowMs: [50, 450],
  tuneControl: {
    path: "tune",
    value: 132,
    expectedSemitones: semitonesBetween(88, 132),
    authority: manual("opendrum-tom.md:31", "**Tune**: the pitch the body settles on, 40 to 800 Hz."),
  },
  projectTuning: { kind: "follows", authority: FOLLOWS_TUNING },
  velocity: VELOCITY_ROW(
    "opendrum-tom.md",
    64,
    "**Velocity**: how much the note's velocity changes the level and how far the pitch falls.",
  ),
  sustains: false,
  onsetLimitFrames: ONSET_ONE_FRAME,
  onsetReason: ONSET_ONE_FRAME_REASON,
  releaseLimitSeconds: 1.25,
  releaseAuthority: source(
    "the noise envelope (Noise Decay 0.7 s) and the body (Decay 0.62 s, Punch 0) are exponential to the floor 1e-5 " +
      "(crates/stock-devices/opendrum/opendrum/src/tom.rs:38,114-120): idle 5/3 x 0.7 = 1.17 s; the top (Length 0.2 s) and the edge (0.06 s) end " +
      "sooner. Drive 0. Rounded up to 1.25 s from the note-on",
  ),
  exactZero: { judged: true, authority: VOICES_END_EXACT("tom.rs:167") },
  variesPerNote: null,
};

export const DRUMS: readonly InstrumentProfile[] = [
  drumBell, drumClap, drumCymbal, drumHat, drumKick, drumPerc, drumRim, drumShaker, drumSnare, drumTom,
];
