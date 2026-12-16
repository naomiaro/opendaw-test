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

// ---- live rows: the engine output recorded from a Play, read back against offline references ----

/**
 * An onset: the first sample over `SOUNDED_PEAK` at least `LIVE_GAP_SECONDS` after the last one over it. Longer than a
 * click's own dips under the level (a 1 kHz sine's, well under a millisecond), shorter than the quiet between a cut
 * pass's last click and the restarted pass's first (8 ms in the run that failed: a 50 ms gap merged the two). A cut click
 * that starts under 45 ms before slot 0 still merges with it; the envelope's `onsetsNearSlotZero` shows one.
 */
export const LIVE_GAP_SECONDS = 0.005;

/** Onset times in seconds from the recording's first sample. A click is a 40 ms sine; a slot is 150 ms. */
export function liveOnsets(samples: Float32Array, rate: number): number[] {
  const gap = Math.round(LIVE_GAP_SECONDS * rate);
  const out: number[] = [];
  let lastLoud = -Infinity;
  for (let i = 0; i < samples.length; i++) {
    if (Math.abs(samples[i]) < SOUNDED_PEAK) continue;
    if (i - lastLoud > gap) out.push(i / rate);
    lastLoud = i;
  }
  return out;
}

export interface LiveMatch {
  /** the seconds slot 0 of the read pass sits at in the recording */
  slotZeroSeconds: number;
  /** the pass read off the onsets on that grid */
  slots: boolean[];
  /** onsets inside the pass that sit off the grid by more than `LIVE_GRID_TOLERANCE_SECONDS` */
  offGrid: number;
}

export const LIVE_GRID_TOLERANCE_SECONDS = 0.005;

/**
 * Reads one pass off live onsets: slot 0 is the first onset at or after `fromSeconds` moved back by whole slots so that
 * it falls in [fromSeconds, fromSeconds + one slot) — the caller passes a `fromSeconds` that lies before the pass's
 * first slot by less than a slot, and the pass's slot positions are then fixed by that one onset. Onsets before
 * `notBefore` are left out: after a jump or a restart they are the cut pass's, which can sound within half a slot of
 * the new pass's slot 0.
 */
export function livePassAt(onsets: readonly number[], fromSeconds: number, notBefore: number = -Infinity): LiveMatch | null {
  const slot = PPQN.pulsesToSeconds(SLOT_PPQN, ROLLS_BPM);
  onsets = onsets.filter((t) => t >= notBefore);
  const first = onsets.find((t) => t >= fromSeconds);
  if (first === undefined) return null;
  const slotZeroSeconds = first - Math.floor((first - fromSeconds) / slot) * slot;
  const end = slotZeroSeconds + SLOTS * slot;
  const slots = new Array<boolean>(SLOTS).fill(false);
  let offGrid = 0;
  for (const t of onsets) {
    if (t < slotZeroSeconds - slot / 2 || t >= end - slot / 2) continue;
    const index = Math.round((t - slotZeroSeconds) / slot);
    if (Math.abs(t - (slotZeroSeconds + index * slot)) > LIVE_GRID_TOLERANCE_SECONDS || index < 0 || index >= SLOTS) offGrid++;
    else slots[index] = true;
  }
  return { slotZeroSeconds, slots, offGrid };
}

/**
 * Which reference a live pass equals: its name when exactly one equals it, "neither" when none does,
 * "inconclusive:references-agree" when the references cannot tell apart, "inconclusive:a+b" when several equal it.
 */
export function liveVerdict(live: readonly boolean[], references: Readonly<Record<string, readonly boolean[]>>): string {
  const names = Object.keys(references);
  const equal = names.filter((name) => samePasses(live, references[name]));
  if (names.length > 1 && names.every((name) => samePasses(references[names[0]], references[name]))) return "inconclusive:references-agree";
  return equal.length === 1 ? equal[0] : equal.length === 0 ? "neither" : "inconclusive:" + equal.join("+");
}
