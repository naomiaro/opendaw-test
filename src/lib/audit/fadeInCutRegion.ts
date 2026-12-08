// Does a fade-in apply on a region that RegionEditing.cut() or copyTo() created? Rows and the level reader for
// fade-in-cut-region-debug-demo.html (debug/2026-12-08-fade-in-cut-region/note.md).
//
// A steady 440 Hz sine plays through one Tape. Each row leaves a right-hand region starting at 2 s with a one-beat
// (0.5 s) linear fade-in, made a different way; the reader compares the level inside the fade with the level after
// it. A linear fade reads about 0.5 halfway through; a fade that did not apply reads about 1.
import { PPQN } from "@opendaw/lib-dsp";

export const FADE_BPM = 120;
export const SINE_HZ = 440;
export const SINE_AMPLITUDE = 0.5;
export const SOURCE_SECONDS = 4;
/** Where the right-hand region starts: one bar at 120 bpm, 2 s. */
export const SPLIT_PULSES = PPQN.Bar;
export const SPLIT_SECONDS = 2;
/** One beat, 0.5 s at 120 bpm. */
export const FADE_PULSES = PPQN.Quarter;
export const FADE_SECONDS = 0.5;
export const SOURCE_PULSES = 2 * PPQN.Bar;

export type FadeRowId = "direct" | "cut-then-fade" | "cut-and-fade" | "copy-then-fade" | "cut-no-fade";

export interface FadeRow {
  id: FadeRowId;
  label: string;
  /** The verdict this row must read: every fade row "applied", the no-fade control "not-applied". */
  expect: FadeStatus;
}

export const FADE_ROWS: readonly FadeRow[] = [
  { id: "direct", label: "control: two regions built directly, the right one created with its fade-in", expect: "applied" },
  { id: "cut-then-fade", label: "RegionEditing.cut in one transaction, the fade-in on the right region in a second", expect: "applied" },
  { id: "cut-and-fade", label: "RegionEditing.cut and the fade-in on the right region in the same transaction", expect: "applied" },
  { id: "copy-then-fade", label: "copyTo() in one transaction, the fade-in on the copy in a second", expect: "applied" },
  { id: "cut-no-fade", label: "control: RegionEditing.cut and no fade-in, so the reader must see none", expect: "not-applied" },
];

export type FadeStatus = "applied" | "not-applied" | "investigate" | "unreadable";

export interface FadeVerdict {
  status: FadeStatus;
  /** Level 30-50 ms into the fade, relative to the level after it (a linear fade reads about 0.08). */
  early: number;
  /** Level at the fade's midpoint (240-260 ms), relative to the level after it (a linear fade reads about 0.5). */
  mid: number;
  /** RMS after the fade, the reference. */
  reference: number;
  figure: string;
}

export function sine(sampleRate: number): Float32Array {
  const out = new Float32Array(Math.round(SOURCE_SECONDS * sampleRate));
  for (let i = 0; i < out.length; i++) out[i] = SINE_AMPLITUDE * Math.sin((2 * Math.PI * SINE_HZ * i) / sampleRate);
  return out;
}

export function rms(channel: Float32Array, sampleRate: number, fromSeconds: number, toSeconds: number): number {
  const from = Math.max(0, Math.round(fromSeconds * sampleRate));
  const to = Math.min(channel.length, Math.round(toSeconds * sampleRate));
  if (to <= from) return 0;
  let sum = 0;
  for (let i = from; i < to; i++) sum += channel[i] * channel[i];
  return Math.sqrt(sum / (to - from));
}

/** Reads the fade-in that starts at SPLIT_SECONDS. The early window skips the left region's ~20 ms release. */
export function judgeFadeIn(channel: Float32Array, sampleRate: number): FadeVerdict {
  const start = SPLIT_SECONDS;
  const reference = rms(channel, sampleRate, start + FADE_SECONDS + 0.25, start + FADE_SECONDS + 0.45);
  if (reference < 0.01) {
    return { status: "unreadable", early: 0, mid: 0, reference, figure: `no signal after the fade (rms ${reference.toFixed(4)})` };
  }
  const early = rms(channel, sampleRate, start + 0.03, start + 0.05) / reference;
  const mid = rms(channel, sampleRate, start + 0.24, start + 0.26) / reference;
  const status: FadeStatus =
    Math.abs(mid - 0.5) < 0.1 && early < 0.2 ? "applied"
    : mid > 0.85 && early > 0.85 ? "not-applied"
    : "investigate";
  return { status, early, mid, reference, figure: `early ${early.toFixed(3)} · mid ${mid.toFixed(3)} · ref rms ${reference.toFixed(4)}` };
}

export function resolveFadeRows(param: string | null): readonly FadeRow[] {
  if (param === null || param === "all") return FADE_ROWS;
  const row = FADE_ROWS.find((r) => r.id === param);
  if (row === undefined) throw new Error(`unknown row '${param}' (one of all, ${FADE_ROWS.map((r) => r.id).join(", ")})`);
  return [row];
}
