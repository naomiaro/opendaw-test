/**
 * The note-chance loop-roll page's constants and readers (`note-chance-loop-rolls-debug-demo.html`): which of a pass's
 * sixteen sixteenth-note slots sounded in an offline render, and the row verdicts built on that read. Pure functions
 * over Float32Arrays, tested in Node. Note: debug/2026-12-15-note-chance-loop-area-rolls/note.md.
 */
import { PPQN } from "@opendaw/lib-dsp";

export const ROLLS_BPM = 100;
/** One pass: four bars of 4/4 (3840 PPQN a bar), 9.6 s at 100 bpm. */
export const PASS_PPQN = 4 * 3840;
export const SLOT_PPQN = 240;
export const SLOTS = 16;
export const NOTE_PITCH = 60;
export const NOTE_DURATION_PPQN = SLOT_PPQN / 2;
export const CHANCE = 50;
/** The click: a 1 kHz sine this long, attack and release 1 ms. */
export const CLICK_HZ = 1000;
export const CLICK_SECONDS = 0.04;
/** A slot sounded when its peak in the first `HIT_WINDOW_SECONDS` clears this. A velocity-1 click renders near 0.7. */
export const SOUNDED_PEAK = 0.1;
/** Everywhere the click is not (the tail of each slot) must read under this, or the read is on noise. */
export const NOISE_MAX_PEAK = 0.001;
export const HIT_WINDOW_SECONDS = 0.06;
/** The tail window of each slot: after the click and its release, before the next slot (a sixteenth is 150 ms). */
export const TAIL_WINDOW_SECONDS: readonly [number, number] = [0.1, 0.145];

export const passSeconds = (): number => PPQN.pulsesToSeconds(PASS_PPQN, ROLLS_BPM);

export interface PassesRead {
  /** passes[p][s]: slot s of the p-th pass read sounded */
  passes: boolean[][];
  /** slots whose peak fell between the noise ceiling and the sounded floor */
  ambiguous: number;
  /** the loudest click read, and the loudest tail */
  maxHitPeak: number;
  maxTailPeak: number;
}

function peakOver(channels: readonly Float32Array[], from: number, to: number): number {
  let peak = 0;
  for (const channel of channels) {
    const end = Math.min(to, channel.length);
    for (let i = Math.max(0, from); i < end; i++) {
      const abs = Math.abs(channel[i]);
      if (abs > peak) peak = abs;
    }
  }
  return peak;
}

/** Reads `passCount` passes starting at global pass `firstPass` from a render that started at `renderStartPpqn`. */
export function readPasses(
  channels: readonly Float32Array[],
  rate: number,
  renderStartPpqn: number,
  firstPass: number,
  passCount: number,
): PassesRead {
  const passes: boolean[][] = [];
  let ambiguous = 0;
  let maxHitPeak = 0;
  let maxTailPeak = 0;
  for (let p = 0; p < passCount; p++) {
    const slots: boolean[] = [];
    for (let s = 0; s < SLOTS; s++) {
      const slotPpqn = (firstPass + p) * PASS_PPQN + s * SLOT_PPQN - renderStartPpqn;
      const onset = Math.round(PPQN.pulsesToSeconds(slotPpqn, ROLLS_BPM) * rate);
      const hit = peakOver(channels, onset, onset + Math.round(HIT_WINDOW_SECONDS * rate));
      const tail = peakOver(channels, onset + Math.round(TAIL_WINDOW_SECONDS[0] * rate), onset + Math.round(TAIL_WINDOW_SECONDS[1] * rate));
      maxHitPeak = Math.max(maxHitPeak, hit);
      maxTailPeak = Math.max(maxTailPeak, tail);
      if (hit > NOISE_MAX_PEAK && hit < SOUNDED_PEAK) ambiguous++;
      slots.push(hit >= SOUNDED_PEAK);
    }
    passes.push(slots);
  }
  return { passes, ambiguous, maxHitPeak, maxTailPeak };
}

/** "x" for a sounded slot, "." for a silent one, a space after each beat. */
export function passPattern(slots: readonly boolean[]): string {
  return slots.map((on, i) => (on ? "x" : ".") + (i % 4 === 3 && i < slots.length - 1 ? " " : "")).join("");
}

export const soundedCount = (slots: readonly boolean[]): number => slots.filter(Boolean).length;

/** Why a read cannot carry a verdict, or null when it can: the floor, the ambiguous slots, and, for chance-50
 *  rows, a pass that sounded all or nothing (the rolls did not act, or the instrument did not play). */
export function readProblem(read: PassesRead, expectRandom: boolean): string | null {
  if (read.maxTailPeak >= NOISE_MAX_PEAK) return `tail peak ${read.maxTailPeak.toFixed(4)} over the noise ceiling ${NOISE_MAX_PEAK}`;
  if (read.ambiguous > 0) return `${read.ambiguous} slot(s) between the noise ceiling and the sounded floor`;
  if (expectRandom) {
    const flat = read.passes.findIndex((slots) => soundedCount(slots) === 0 || soundedCount(slots) === SLOTS);
    if (flat >= 0) return `pass ${flat + 1} sounded ${soundedCount(read.passes[flat])} of ${SLOTS}: no roll acted`;
  }
  return null;
}

export const samePasses = (a: readonly boolean[], b: readonly boolean[]): boolean =>
  a.length === b.length && a.every((on, i) => on === b[i]);

/** A one-channel click: a sine at `hz`, `seconds` long. */
export function clickSample(rate: number, seconds: number = CLICK_SECONDS, hz: number = CLICK_HZ): Float32Array {
  const out = new Float32Array(Math.round(rate * seconds));
  for (let i = 0; i < out.length; i++) out[i] = Math.sin((2 * Math.PI * hz * i) / rate);
  return out;
}
