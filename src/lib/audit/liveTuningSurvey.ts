/**
 * Which instruments that follow the project's A4 offline also follow a live change of it? Plan and judgement of
 * instrument-live-tuning-debug-demo.html. Every instrument plays one key 60 in a slot of its own, once at A4 440 and
 * once at 466.16, on the same engine and the same devices; the pass is captured whole and read per slot with the
 * instrument contract audit's readers.
 */
import { PROFILES, type InstrumentProfile } from "./instrumentContractProfiles";
import { readF0WithClarity, readPartialShiftSemitones, windowPeakDb } from "./instrumentContractReaders";
import type { InstrumentId, StereoRender } from "./instrumentContractTypes";
import { EXPECTED_SHIFT_ST, SHIFT_TOLERANCE_ST } from "./tubularLiveTuning";

export const SURVEY_CONTROL: InstrumentId = "vaporisateur";
export const SLOT_SECONDS = 2;
export const SLOT_PULSES = 3840; // 120 bpm
export const SURVEY_NOTE_PULSES = 960;
/** A slot quieter than this in its read window holds nothing to read */
export const SURVEY_FLOOR_DB = -60;
const MIN_CLARITY = 0.9;
const MIN_MATCHED = 2;

/** The profiles with a readable pitch that follow A4 offline; the clap (noise, read over many hits) and the Composite
 *  (it holds a Vaporisateur) are left out */
export const SURVEY: readonly InstrumentProfile[] = PROFILES.filter((profile) =>
  profile.projectTuning.kind === "follows" && profile.pitch.kind === "tracked" && profile.pitch.reader !== "band-shift" && profile.id !== "composite");

export type LiveTuning = "follows" | "stays" | "unclear";
export interface SurveyRow { id: InstrumentId; result: LiveTuning; shift: number | null; detail: string }

export function classifyShift(shift: number): LiveTuning {
  if (Math.abs(shift - EXPECTED_SHIFT_ST) <= SHIFT_TOLERANCE_ST) return "follows";
  if (Math.abs(shift) <= SHIFT_TOLERANCE_ST) return "stays";
  return "unclear";
}

/** One instrument's slot in two captures, each starting on the first slot's note */
export function judgeSlot(profile: InstrumentProfile, slot: number, base: StereoRender, raised: StereoRender): SurveyRow {
  const { id, pitch, pitchWindowMs: [fromMs, toMs] } = profile;
  const at = (ms: number) => Math.round((slot * SLOT_SECONDS + ms / 1000) * base.rate);
  const [from, to] = [at(fromMs), at(toMs)];
  const unclear = (detail: string): SurveyRow => ({ id, result: "unclear", shift: null, detail });
  for (const [name, capture] of [["440", base], ["466.16", raised]] as const) {
    if (capture.left.length < to) return unclear(`the A4 ${name} capture ends before the slot`);
    const peak = windowPeakDb(capture, from, to);
    if (!(peak >= SURVEY_FLOOR_DB)) return unclear(`peak ${peak.toFixed(1)} dBFS at A4 ${name}, nothing to read`);
  }
  if (pitch.kind !== "tracked") return unclear("no pitch reader");
  if (pitch.reader === "f0") {
    const [a, b] = [readF0WithClarity(base, from, to), readF0WithClarity(raised, from, to)];
    if (!(a.clarity >= MIN_CLARITY && b.clarity >= MIN_CLARITY)) return unclear(`clarity ${a.clarity.toFixed(3)} / ${b.clarity.toFixed(3)}`);
    const shift = 12 * Math.log2(b.hz / a.hz);
    return { id, result: classifyShift(shift), shift, detail: `${a.hz.toFixed(3)} → ${b.hz.toFixed(3)} Hz` };
  }
  const { semitones, matched } = readPartialShiftSemitones(base, raised, from, to);
  if (!(matched >= MIN_MATCHED)) return unclear(`${matched} partials matched`);
  return { id, result: classifyShift(semitones), shift: semitones, detail: `${matched} partials matched` };
}

/** ALL FOLLOW / SOME STAY need the control to follow and every row to read; anything else is INCONCLUSIVE */
export function surveyVerdict(rows: readonly SurveyRow[]): "ALL FOLLOW" | "SOME STAY" | "INCONCLUSIVE" {
  if (rows.length !== SURVEY.length || rows.some((row) => row.result === "unclear")) return "INCONCLUSIVE";
  if (rows.find((row) => row.id === SURVEY_CONTROL)?.result !== "follows") return "INCONCLUSIVE";
  return rows.some((row) => row.result === "stays") ? "SOME STAY" : "ALL FOLLOW";
}
