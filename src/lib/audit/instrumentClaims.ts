// Plain Node must load this file: no SDK value imports.
/**
 * Two instrument manual claims the instrument contract audit's set-up ran into, measured on their own
 * (`instrument-claims-debug-demo.html`, rows `cubed-env-mod` and `clap-room`). Each row renders scenes of one
 * instrument offline (the audit's scene machinery, `instrumentContractScene.ts`), reads them here and settles its own
 * verdict from the whole signature, with its controls.
 *
 * - `cubed-env-mod` (debug/2026-12-17-cubed-env-mod-residual/note.md): cubed.md:61 says "At 0% a small sweep remains, as on
 *   the original unit: the filter opens a little on every note and closes as the envelope falls". A held key-36 note at velocity 0.5 (no accent, cubed.md:185), Resonance 0,
 *   Cutoff 0; the ratio of harmonic 5 to harmonic 1 is read in steps over the note. A static filter keeps it constant;
 *   a cutoff that moves with the envelope moves it.
 * - `clap-room` (debug/2026-12-17-clap-room-ignores-key/note.md): opendrum-clap.md:17 says "On a track, key 60 plays at
 *   Tone, every key above or below moves Tone by a semitone". Key 48 at Tone 1000 Hz is set against key 60 at Tone
 *   500 Hz (and key 72 against Tone 2000 Hz), with the room off and with it on.
 */
import type { Override, Scene, SceneNote, StereoRender } from "./instrumentContractTypes";
import { readBandCentroids } from "./instrumentContractReaders.ts";
import { isMissingSink } from "./exportRegressionArtifacts.ts";
import { DeadlineError } from "../deadline.ts";

export type ClaimVerdict = "BUG PRESENT" | "FIXED" | "INCONCLUSIVE";
export type ClaimRowId = "cubed-env-mod" | "clap-room";
export const CLAIM_ROW_IDS: readonly ClaimRowId[] = ["cubed-env-mod", "clap-room"];

export interface ClaimJudgement {
  verdict: ClaimVerdict;
  reason: string;
  /** The controls that did not hold (an INCONCLUSIVE row names them) */
  failedControls: string[];
}

/** `?row=` → the rows to run; null or "all" runs both */
export function resolveClaimRows(param: string | null): ClaimRowId[] {
  if (param === null || param === "all") return [...CLAIM_ROW_IDS];
  if ((CLAIM_ROW_IDS as readonly string[]).includes(param)) return [param as ClaimRowId];
  throw new Error(`unknown row '${param}': one of ${CLAIM_ROW_IDS.join(", ")} or all`);
}

/** The run's verdict over its rows: the first of HUNG, THREW, INCONCLUSIVE, BUG PRESENT, FIXED any row reads */
export function runVerdict(rows: readonly (ClaimVerdict | "HUNG" | "THREW")[]): ClaimVerdict | "HUNG" | "THREW" {
  for (const v of ["HUNG", "THREW", "INCONCLUSIVE", "BUG PRESENT", "FIXED"] as const) if (rows.includes(v)) return v;
  return "INCONCLUSIVE";
}

/** A row that threw: HUNG when its render passed its deadline (a `DeadlineError`), THREW otherwise */
export const claimErrorVerdict = (error: unknown): "HUNG" | "THREW" => (error instanceof DeadlineError ? "HUNG" : "THREW");

/** A hung render may still hold the offline renderer, so no later row's render can be trusted: the run stops there */
export const stopsRun = (verdict: ClaimVerdict | "HUNG" | "THREW"): boolean => verdict === "HUNG";

/** The summary upload's outcome on #verdict[data-upload]: `null` for no error; the dev server's sink only exists there */
export function claimUploadState(error: unknown): "uploaded" | "no-sink" | "failed" {
  if (error === null) return "uploaded";
  return isMissingSink(error instanceof Error ? error.message : String(error)) ? "no-sink" : "failed";
}

const BPM = 120;
/** Bar 2 at 120 bpm: 2 s into the render */
export const CLAIM_NOTE_PULSE = 3840;
const A4 = 440;

const scene = (instrument: Scene["instrument"], notes: SceneNote[], overrides: Override[], seconds: number): Scene =>
  ({ instrument, notes, bpm: BPM, baseFrequency: A4, overrides, seconds, variant: "main" });

// ---------------------------------------------------------------------------------------------------------------
// Cubed: Env Mod 0

export const CUBED_KEY = 36;
/** Cubed's oscillator: A4 · 2^((key − 69 + tuning) / 12), A4 440, Tuning 0 (crates/stock-devices/device-cubed/src/voice.rs:284,334) */
export const CUBED_F0_HZ = 440 * 2 ** ((CUBED_KEY - 69) / 12);
/** Four beats at 120 bpm: 2 s held */
const CUBED_NOTE_PULSES = 3840;
const CUBED_SECONDS = 4.5;
/** The read runs from this long after the note frame (past the attack) ... */
export const CUBED_READ_FROM_SEC = 0.01;
/** ... to this long after it (the note is held for 2 s) */
export const CUBED_READ_TO_SEC = 1.8;
/** One read every 20 ms */
export const CUBED_HOP_SEC = 0.02;
/** Each read spans six periods of the fundamental under a Hann window: neighbouring harmonics lie six bins apart */
export const CUBED_WINDOW_PERIODS = 6;
/** The harmonic read against the fundamental: the fifth, 327 Hz, above the ladder's lower poles at Cutoff 0 (its poles
 *  spread by 1.89 from the cutoff, crates/stock-devices/device-cubed/src/generated.rs:75, voice.rs:422), so it moves more
 *  with the cutoff than the third does */
export const CUBED_UPPER_HARMONIC = 5;

export type CubedSceneId = "env-mod-0" | "control-swept" | "control-static";

const cubedOverride = (path: string, value: number, reason: string): Override => ({ path, value, reason });
const RESONANCE_0 = cubedOverride("resonance", 0,
  "\"Low values give a plain, rounded filter\" (cubed.md:55-56): no resonant peak (the loop gain is 0 at Resonance 0, crates/stock-devices/device-cubed/src/voice.rs:228,234)");

/** The three Cubed scenes: the claim (Env Mod 0, Cutoff 0), a sweep the reader must see (Env Mod 1, Cutoff 0) and a
 *  cutoff far above the harmonics read (Env Mod 0, Cutoff 1), where the reader must see next to nothing move */
export const CUBED_SCENES: Readonly<Record<CubedSceneId, Scene>> = (() => {
  const note: SceneNote = { positionPpqn: CLAIM_NOTE_PULSE, durationPpqn: CUBED_NOTE_PULSES, key: CUBED_KEY, velocity: 0.5 };
  const make = (envMod: number, cutoff: number): Scene => scene("cubed", [note], [
    RESONANCE_0,
    cubedOverride("envMod", envMod, envMod === 0 ? "\"At 0% a small sweep remains, as on the original unit\" (cubed.md:61)" : "Env Mod at its maximum: the sweep the reader must see"),
    cubedOverride("cutoff", cutoff, cutoff === 0 ? "the cutoff's resting point at its lowest (cubed.md:51), under the harmonics read" : "the cutoff's resting point at its highest (cubed.md:51), far above the harmonics read"),
  ], CUBED_SECONDS);
  return { "env-mod-0": make(0, 0), "control-swept": make(1, 0), "control-static": make(0, 1) };
})();

export interface HarmonicFrame {
  /** Window centre, seconds after the note frame */
  timeSec: number;
  h1Db: number;
  /** The upper harmonic (CUBED_UPPER_HARMONIC) */
  upperDb: number;
  /** upperDb − h1Db */
  ratioDb: number;
}

/** Amplitude (dB re full scale) of the component at `hz` in the mono mix over [start, start + length), Hann window */
function componentDb(r: StereoRender, start: number, length: number, hz: number): number {
  const w = (2 * Math.PI * hz) / r.rate;
  let re = 0, im = 0, sumW = 0;
  for (let i = 0; i < length; i++) {
    const hann = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (length - 1));
    const x = ((r.left[start + i] + r.right[start + i]) / 2) * hann;
    re += x * Math.cos(w * i);
    im -= x * Math.sin(w * i);
    sumW += hann;
  }
  return 20 * Math.log10((2 * Math.hypot(re, im)) / sumW);
}

/**
 * Harmonic 1 and harmonic `upper` of `f0Hz` read every `hopSec` from `fromSec` to `toSec` after `noteFrame` (window starts), each
 * over `periods` periods of f0. Throws when a window runs past the render.
 */
export function harmonicTrack(
  r: StereoRender, noteFrame: number, f0Hz: number, fromSec: number, toSec: number, hopSec: number, periods: number,
  upper: number = CUBED_UPPER_HARMONIC,
): HarmonicFrame[] {
  if (r.left.length !== r.right.length) throw new Error(`render channels differ in length: ${r.left.length}, ${r.right.length}`);
  const length = Math.round((periods * r.rate) / f0Hz);
  const hop = Math.round(hopSec * r.rate);
  const first = noteFrame + Math.round(fromSec * r.rate);
  const last = noteFrame + Math.round(toSec * r.rate);
  if (last + length > r.left.length) throw new Error(`the read runs to frame ${last + length}, past the render's ${r.left.length}`);
  const frames: HarmonicFrame[] = [];
  for (let start = first; start <= last; start += hop) {
    const h1Db = componentDb(r, start, length, f0Hz);
    const upperDb = componentDb(r, start, length, upper * f0Hz);
    frames.push({ timeSec: (start + length / 2 - noteFrame) / r.rate, h1Db, upperDb, ratioDb: upperDb - h1Db });
  }
  return frames;
}

export interface RatioSpan {
  frames: number;
  firstDb: number;
  lastDb: number;
  minDb: number;
  maxDb: number;
  /** maxDb − minDb */
  spanDb: number;
  /** The quietest harmonic 1 read in any window (dBFS): the read must stand on the note, not on the idle leak */
  minH1Db: number;
}

export function ratioSpan(track: readonly HarmonicFrame[]): RatioSpan {
  if (track.length === 0) throw new Error("no harmonic frames");
  const ratios = track.map((f) => f.ratioDb);
  const minDb = Math.min(...ratios), maxDb = Math.max(...ratios);
  return {
    frames: track.length, firstDb: ratios[0], lastDb: ratios[ratios.length - 1], minDb, maxDb, spanDb: maxDb - minDb,
    minH1Db: Math.min(...track.map((f) => f.h1Db)),
  };
}

/** A ratio that moves by this much or more over the note: the cutoff moves */
export const CUBED_SWEEP_DB = 3;
/** A ratio that moves by less than this: a static filter */
export const CUBED_STATIC_DB = 1;
/** Harmonic 1 must stay above this in every window (the idle leak peaks near −88 dBFS) */
export const CUBED_MIN_H1_DB = -60;

/** Env Mod 0 may move the ratio by at most this share of what Env Mod 1 does and still count as the manual's "small sweep" */
export const CUBED_SMALL_SHARE = 0.5;

/**
 * FIXED (the device does what the manual says): with both controls holding (the swept control moves the ratio by
 * CUBED_SWEEP_DB or more, the static control by under CUBED_STATIC_DB), Env Mod 0 moves it by CUBED_SWEEP_DB or more,
 * falling (the first read above the last by CUBED_SWEEP_DB: a cutoff closing as the envelope falls), and by under
 * CUBED_SMALL_SHARE of what Env Mod 1 does (the sweep is small). BUG PRESENT: Env Mod 0 moves it by under CUBED_STATIC_DB, the manual's small
 * sweep gone, or by that share or more. Anything else, or a control that does not hold, or a quiet harmonic 1: INCONCLUSIVE.
 */
export function judgeCubedEnvMod(spans: Readonly<Record<CubedSceneId, RatioSpan>>): ClaimJudgement {
  const failedControls: string[] = [];
  const { "env-mod-0": target, "control-swept": swept, "control-static": steady } = spans;
  for (const [id, span] of Object.entries(spans)) {
    if (!(span.minH1Db > CUBED_MIN_H1_DB)) failedControls.push(`${id}: harmonic 1 fell to ${span.minH1Db.toFixed(1)} dBFS`);
  }
  if (!(swept.spanDb >= CUBED_SWEEP_DB)) failedControls.push(`control-swept moved the ratio ${swept.spanDb.toFixed(2)} dB, under ${CUBED_SWEEP_DB}`);
  if (!(steady.spanDb < CUBED_STATIC_DB)) failedControls.push(`control-static moved the ratio ${steady.spanDb.toFixed(2)} dB, not under ${CUBED_STATIC_DB}`);
  const figures = `Env Mod 0: span ${target.spanDb.toFixed(2)} dB, first ${target.firstDb.toFixed(2)}, last ${target.lastDb.toFixed(2)}`;
  if (failedControls.length > 0) return { verdict: "INCONCLUSIVE", reason: `a control did not hold (${figures})`, failedControls };
  if (target.spanDb < CUBED_STATIC_DB) return { verdict: "BUG PRESENT", reason: `${figures}: no sweep remains at Env Mod 0`, failedControls };
  if (target.spanDb >= CUBED_SMALL_SHARE * swept.spanDb) return { verdict: "BUG PRESENT", reason: `${figures}: not small against Env Mod 1's ${swept.spanDb.toFixed(2)} dB`, failedControls };
  if (target.spanDb >= CUBED_SWEEP_DB && target.firstDb - target.lastDb >= CUBED_SWEEP_DB) {
    return { verdict: "FIXED", reason: `${figures}: a small sweep remains at Env Mod 0`, failedControls };
  }
  return { verdict: "INCONCLUSIVE", reason: `${figures}: between static and swept`, failedControls };
}

// ---------------------------------------------------------------------------------------------------------------
// Clap: the room against the key

const CLAP_SECONDS = 3;
const CLAP_NOTE_PULSES = 960;
/** The room is read from this long after the note frame (the one hand is gone: Decay 2 ms to −60 dB) ... */
export const CLAP_ROOM_FROM_SEC = 0.01;
/** ... to this long after it (the room's Decay is 0.25 s at its default) */
export const CLAP_ROOM_TO_SEC = 0.2;

export type ClapSceneId =
  | "off-key48-tone1000" | "off-key60-tone500" | "off-key72-tone1000" | "off-key60-tone2000"
  | "on-key48-tone1000" | "on-key60-tone500" | "on-key72-tone1000" | "on-key60-tone2000" | "on-key60-tone1000";

export const CLAP_SCENE_IDS: readonly ClapSceneId[] = [
  "off-key48-tone1000", "off-key60-tone500", "off-key72-tone1000", "off-key60-tone2000",
  "on-key48-tone1000", "on-key60-tone500", "on-key72-tone1000", "on-key60-tone2000", "on-key60-tone1000",
];

const clapOverride = (path: string, value: number, reason: string): Override => ({ path, value, reason });
const CLAP_BASE: Override[] = [
  clapOverride("hands", 1, "\"Hands: how many hands clap, 1 to 8.\" (opendrum-clap.md:31): one hand, the room starts with it (crates/stock-devices/opendrum/opendrum/src/clap.rs:204-209)"),
  clapOverride("snap", 0, "\"Snap: a bright crack on every hand.\" (opendrum-clap.md:42): none"),
  clapOverride("decay", 0.002, "\"Decay: how long each hand lasts.\" (opendrum-clap.md:41): the field's minimum, 2 ms to −60 dB (clap.rs:162), so the room stands alone in the read"),
  clapOverride("resonance", 0, "\"Reso: how narrow and ringing that band is.\" (opendrum-clap.md:50): the hand's band rings least"),
];

/** The nine clap scenes: each key against the Tone that key should stand for, with the room off and on */
export const CLAP_SCENES: Readonly<Record<ClapSceneId, Scene>> = (() => {
  const out = {} as Record<ClapSceneId, Scene>;
  for (const id of CLAP_SCENE_IDS) {
    const [room, keyText, toneText] = id.split("-");
    const key = Number(keyText.slice(3)), tone = Number(toneText.slice(4));
    const roomOverride = room === "off"
      ? clapOverride("room", -48, "\"Level: the level of the room after the last hand.\" (opendrum-clap.md:56): −48 dB, LEVEL_OFF (clap.rs:17,269): no room")
      : clapOverride("room", -4, "the room's default level, −4 dB (clap.rs:86)");
    const toneOverride = clapOverride("tone", tone, `"Tone: the pitch of the band the clap sounds in." (opendrum-clap.md:49): ${tone} Hz`);
    out[id] = scene("drum-clap", [{ positionPpqn: CLAIM_NOTE_PULSE, durationPpqn: CLAP_NOTE_PULSES, key, velocity: 1 }],
      [...CLAP_BASE, roomOverride, toneOverride], CLAP_SECONDS);
  }
  return out;
})();

export interface RoomRead {
  /** RMS of the mono mix over the room window, dBFS */
  levelDb: number;
  /** The window's band centroid in Hz (`readBandCentroids`: 1/6-octave bands, log-frequency weighted) */
  centroidHz: number;
}

/** RMS of the mono mix over [from, to), in dBFS */
export function windowRmsDb(r: StereoRender, from: number, to: number): number {
  if (!(to > from) || from < 0 || to > r.left.length) throw new Error(`window ${from}..${to} is not inside the render (${r.left.length})`);
  let sum = 0;
  for (let i = from; i < to; i++) {
    const x = (r.left[i] + r.right[i]) / 2;
    sum += x * x;
  }
  return 10 * Math.log10(sum / (to - from));
}

/** The dry hit's level: RMS from the note to CLAP_ROOM_FROM_SEC after it, dBFS (−∞ on silence) */
export function readHitDb(r: StereoRender, noteFrame: number): number {
  return windowRmsDb(r, noteFrame, noteFrame + Math.round(CLAP_ROOM_FROM_SEC * r.rate));
}

export function readRoom(r: StereoRender, noteFrame: number): RoomRead {
  const from = noteFrame + Math.round(CLAP_ROOM_FROM_SEC * r.rate);
  const to = noteFrame + Math.round(CLAP_ROOM_TO_SEC * r.rate);
  const levelDb = windowRmsDb(r, from, to);
  const { centroidHzA } = readBandCentroids(r, r, from, to);
  return { levelDb, centroidHz: centroidHzA };
}

const semitones = (fromHz: number, toHz: number): number => 12 * Math.log2(toHz / fromHz);

/** Each pair: the key's render against the Tone it should stand for */
export const CLAP_PAIRS = [
  { label: "key 48 vs Tone 500", key: "48", off: ["off-key48-tone1000", "off-key60-tone500"], on: ["on-key48-tone1000", "on-key60-tone500"] },
  { label: "key 72 vs Tone 2000", key: "72", off: ["off-key72-tone1000", "off-key60-tone2000"], on: ["on-key72-tone1000", "on-key60-tone2000"] },
] as const satisfies readonly { label: string; key: string; off: readonly [ClapSceneId, ClapSceneId]; on: readonly [ClapSceneId, ClapSceneId] }[];

export interface ClapReads {
  /** SHA-256 of each render (`renderSha256`) */
  hashes: Readonly<Record<ClapSceneId, string>>;
  /** The dry hit's level of each render (`readHitDb`): a pair of silent renders is identical too, so each must sound */
  hits: Readonly<Partial<Record<ClapSceneId, number>>>;
  /** The room read of each room-on render */
  rooms: Readonly<Partial<Record<ClapSceneId, RoomRead>>>;
}

/** The room must stand this far over silence */
export const CLAP_MIN_ROOM_DB = -70;
/** Each render's dry hit must stand this far over silence (the room's floor: both say "something sounded") */
export const CLAP_MIN_HIT_DB = CLAP_MIN_ROOM_DB;
/** The band reader must read a Tone moved an octave as an octave, within this */
export const CLAP_READER_TOLERANCE_ST = 3;
/** A key's room this far (semitones) from its Tone's in the source's direction: the room does not follow the key */
export const CLAP_KEY48_MIN_ST = 3;
export const CLAP_KEY72_MAX_ST = -2;
/** Within these the room follows the key */
export const CLAP_FOLLOWS_ST = 0.5;
export const CLAP_FOLLOWS_DB = 0.5;

export interface ClapPairRead {
  label: string;
  /** The key the pair reads ("48", "72") */
  key: (typeof CLAP_PAIRS)[number]["key"];
  offIdentical: boolean;
  onIdentical: boolean;
  /** The key's room centroid against the Tone's, semitones */
  centroidSt: number;
  /** The key's room level against the Tone's, dB */
  levelDb: number;
}

export function clapPairReads(reads: ClapReads): ClapPairRead[] {
  return CLAP_PAIRS.map((pair) => {
    const [keyOn, toneOn] = pair.on;
    const a = reads.rooms[keyOn], b = reads.rooms[toneOn];
    if (a === undefined || b === undefined) throw new Error(`no room read for ${keyOn} or ${toneOn}`);
    return {
      label: pair.label,
      key: pair.key,
      offIdentical: reads.hashes[pair.off[0]] === reads.hashes[pair.off[1]],
      onIdentical: reads.hashes[keyOn] === reads.hashes[toneOn],
      centroidSt: semitones(b.centroidHz, a.centroidHz),
      levelDb: a.levelDb - b.levelDb,
    };
  });
}

/**
 * Controls: with the room off, each key's render is bit-identical to its Tone's (everything else in the voice follows
 * the key); every render's dry hit stands over CLAP_MIN_HIT_DB (two silent renders are identical too); every room
 * read stands over CLAP_MIN_ROOM_DB; the band reader reads Tone 500 and Tone 2000 an octave
 * under and over Tone 1000 at key 60, within CLAP_READER_TOLERANCE_ST.
 * BUG PRESENT: controls hold, both room-on pairs differ, key 48's room centroid is CLAP_KEY48_MIN_ST or more over Tone
 * 500's and key 72's CLAP_KEY72_MAX_ST or more under Tone 2000's (the room's high-pass staying at Tone while its
 * low-pass follows the key; both follow it at clap.rs:225,272). FIXED: both pairs identical, or both within CLAP_FOLLOWS_ST and
 * CLAP_FOLLOWS_DB. Anything else: INCONCLUSIVE.
 */
export function judgeClapRoom(reads: ClapReads): ClaimJudgement {
  const failedControls: string[] = [];
  for (const id of CLAP_SCENE_IDS) {
    const hit = reads.hits[id];
    if (!(hit !== undefined && hit > CLAP_MIN_HIT_DB)) failedControls.push(`${id}: hit ${hit} dBFS`);
  }
  for (const [id, room] of Object.entries(reads.rooms)) {
    if (!(room !== undefined && room.levelDb > CLAP_MIN_ROOM_DB)) failedControls.push(`${id}: room ${room?.levelDb.toFixed(1)} dBFS`);
  }
  const ref = reads.rooms["on-key60-tone1000"];
  const lo = reads.rooms["on-key60-tone500"], hi = reads.rooms["on-key60-tone2000"];
  if (ref === undefined || lo === undefined || hi === undefined) throw new Error("the Tone reads are missing");
  const loSt = semitones(ref.centroidHz, lo.centroidHz), hiSt = semitones(ref.centroidHz, hi.centroidHz);
  if (!(Math.abs(loSt + 12) <= CLAP_READER_TOLERANCE_ST)) failedControls.push(`Tone 500 read ${loSt.toFixed(2)} st from Tone 1000, not −12 ± ${CLAP_READER_TOLERANCE_ST}`);
  if (!(Math.abs(hiSt - 12) <= CLAP_READER_TOLERANCE_ST)) failedControls.push(`Tone 2000 read ${hiSt.toFixed(2)} st from Tone 1000, not +12 ± ${CLAP_READER_TOLERANCE_ST}`);
  const pairs = clapPairReads(reads);
  for (const p of pairs) if (!p.offIdentical) failedControls.push(`room off, ${p.label}: the renders differ`);
  const figures = pairs.map((p) => `${p.label}: room centroid ${p.centroidSt >= 0 ? "+" : ""}${p.centroidSt.toFixed(2)} st, level ${p.levelDb >= 0 ? "+" : ""}${p.levelDb.toFixed(2)} dB`).join("; ");
  if (failedControls.length > 0) return { verdict: "INCONCLUSIVE", reason: `a control did not hold (${figures})`, failedControls };
  const byKey = (key: ClapPairRead["key"]): ClapPairRead => {
    const p = pairs.find((q) => q.key === key);
    if (p === undefined) throw new Error(`no pair for key ${key}`);
    return p;
  };
  const p48 = byKey("48"), p72 = byKey("72");
  if (!p48.onIdentical && !p72.onIdentical && p48.centroidSt >= CLAP_KEY48_MIN_ST && p72.centroidSt <= CLAP_KEY72_MAX_ST) {
    return { verdict: "BUG PRESENT", reason: `${figures}: the room does not move with the key as with Tone`, failedControls };
  }
  const follows = (p: ClapPairRead) => p.onIdentical || (Math.abs(p.centroidSt) < CLAP_FOLLOWS_ST && Math.abs(p.levelDb) < CLAP_FOLLOWS_DB);
  if (follows(p48) && follows(p72)) return { verdict: "FIXED", reason: `${figures}: the room follows the key`, failedControls };
  return { verdict: "INCONCLUSIVE", reason: `${figures}: neither signature`, failedControls };
}
