/**
 * Where in its sample a region reads, off the sound alone. The sample is a sine sweep of `HZ_PER_SECOND`, so the pitch
 * heard names the source second. Page: source-position-edit-debug-demo.html, note: debug/2026-12-22-live-source-position-edit/note.md
 */
import { SAMPLE_SECONDS } from "./liveEditParityRows/base";

const START_HZ = 400;
const HZ_PER_SECOND = 1000;
const WINDOW_SECONDS = 0.05;
/** The edits move the reading by 0.25 s and more; a stretcher's grains move it by a few ms */
export const PLACE_TOLERANCE_SECONDS = 0.03;

export function sweepSample(rate: number): [Float32Array, Float32Array] {
  const left = Float32Array.from({ length: SAMPLE_SECONDS * rate }, (_, frame) => {
    const t = frame / rate;
    return 0.5 * Math.sin(2 * Math.PI * (START_HZ * t + HZ_PER_SECOND * t * t / 2));
  });
  return [left, left.slice()];
}

/** The source second heard around `at`, or null on silence. `speed` is a varispeed's, which raises the pitch by itself */
export function readSourceSeconds(channel: Float32Array, at: number, rate: number, speed = 1): number | null {
  const from = Math.max(1, Math.round((at - WINDOW_SECONDS / 2) * rate));
  const to = Math.min(channel.length, Math.round((at + WINDOW_SECONDS / 2) * rate));
  const crossings: number[] = [];
  for (let i = from; i < to; i++) {
    const [a, b] = [channel[i - 1], channel[i]];
    if (a < 0 && b >= 0) crossings.push(i - 1 + a / (a - b));
  }
  if (crossings.length < 10) return null;
  const hz = (crossings.length - 1) * rate / (crossings[crossings.length - 1] - crossings[0]);
  return (hz / speed - START_HZ) / HZ_PER_SECOND;
}

export interface Reading { at: number; source: number | null }
export interface RowReading {
  /** Song second → source second, by the project before and after the edit */
  before: (seconds: number) => number;
  after: (seconds: number) => number;
  editAt: number;
  /** A stretcher finishes the block it is in at the old speed */
  takeUpSeconds: number;
  untilJump: number;
  /** Render seconds minus song seconds after the jump */
  jumpedBy: number;
  live: readonly Reading[];
  fresh: readonly Reading[];
}
export type RowOutcome = "follows" | "reads-on" | "unreadable";

export function judgeRow({ before, after, editAt, takeUpSeconds, untilJump, jumpedBy, live, fresh }: RowReading): RowOutcome {
  const near = (source: number | null, expected: number): boolean =>
    source !== null && Math.abs(source - expected) <= PLACE_TOLERANCE_SECONDS;
  const songAt = (at: number): number => (at < untilJump ? at : at - jumpedBy);
  if (!fresh.every(({ at, source }) => near(source, after(songAt(at))))) return "unreadable";
  const [early, running, jumped] = [
    live.filter(({ at }) => at < editAt), live.filter(({ at }) => at >= editAt && at < untilJump), live.filter(({ at }) => at >= untilJump),
  ];
  if (early.length === 0 || running.length === 0 || jumped.length === 0) return "unreadable";
  if (!early.every(({ at, source }) => near(source, before(at)))) return "unreadable";
  if (!jumped.every(({ at, source }) => near(source, after(songAt(at))))) return "unreadable";
  if (running.every(({ at, source }) => near(source, after(at)))) return "follows";
  // on from the place the old mapping had reached, at the new speed
  const readsOn = (at: number, from: number): number => before(from) + after(at) - after(from);
  const between = (source: number | null, a: number, b: number): boolean =>
    source !== null && source >= Math.min(a, b) - PLACE_TOLERANCE_SECONDS && source <= Math.max(a, b) + PLACE_TOLERANCE_SECONDS;
  return running.every(({ at, source }) => between(source, readsOn(at, editAt), readsOn(at, editAt + takeUpSeconds))) ? "reads-on" : "unreadable";
}

export type Verdict = "BUG PRESENT" | "FIXED" | "INCONCLUSIVE";
export function judgeRun(rows: readonly { outcome: RowOutcome; control: boolean }[]): Verdict {
  const [controls, suspects] = [rows.filter(({ control }) => control), rows.filter(({ control }) => !control)];
  const follows = ({ outcome }: { outcome: RowOutcome }): boolean => outcome === "follows";
  if (controls.length === 0 || suspects.length === 0 || !controls.every(follows)) return "INCONCLUSIVE";
  if (suspects.some(({ outcome }) => outcome === "unreadable")) return "INCONCLUSIVE";
  return suspects.every(follows) ? "FIXED" : "BUG PRESENT";
}
