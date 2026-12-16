import { describe, expect, it } from "vitest";
import { PPQN } from "@opendaw/lib-dsp";
import {
  PASS_PPQN, ROLLS_BPM, SLOT_PPQN, SLOTS, liveOnsets, livePassAt, liveVerdict, passPattern, readPasses, readProblem, samePasses,
} from "./noteChanceLoopRolls";

const RATE = 8000;

/** A render of `passes` passes from `startPpqn`, with a 0.7 burst of 40 ms at every slot `on` says. */
function render(pattern: boolean[][], startPpqn: number, firstPass: number, noise = 0): Float32Array[] {
  const frames = Math.ceil(PPQN.pulsesToSeconds(pattern.length * PASS_PPQN, ROLLS_BPM) * RATE) + RATE;
  const left = new Float32Array(frames).fill(noise);
  pattern.forEach((slots, p) => slots.forEach((on, s) => {
    if (!on) return;
    const onset = Math.round(PPQN.pulsesToSeconds((firstPass + p) * PASS_PPQN + s * SLOT_PPQN - startPpqn, ROLLS_BPM) * RATE);
    for (let i = 0; i < 0.04 * RATE; i++) left[onset + i] = 0.7;
  }));
  return [left, new Float32Array(left)];
}

const A = Array.from({ length: SLOTS }, (_, i) => i % 3 === 0);
const B = Array.from({ length: SLOTS }, (_, i) => i % 2 === 0);

describe("readPasses", () => {
  it("reads the slots of each pass back", () => {
    const read = readPasses(render([A, B], 0, 0), RATE, 0, 0, 2);
    expect(read.passes).toEqual([A, B]);
    expect(readProblem(read, true)).toBeNull();
    expect(samePasses(read.passes[0], read.passes[1])).toBe(false);
  });

  it("reads a render that starts later at its own offset", () => {
    const read = readPasses(render([B, A], 4 * PASS_PPQN, 4), RATE, 4 * PASS_PPQN, 4, 2);
    expect(read.passes).toEqual([B, A]);
  });

  it("refuses a pass with every slot sounded when rolls are expected", () => {
    const all = Array<boolean>(SLOTS).fill(true);
    expect(readProblem(readPasses(render([all], 0, 0), RATE, 0, 0, 1), true)).toMatch(/no roll acted/);
    expect(readProblem(readPasses(render([all], 0, 0), RATE, 0, 0, 1), false)).toBeNull();
  });

  it("refuses a render carrying noise", () => {
    expect(readProblem(readPasses(render([A], 0, 0, 0.01), RATE, 0, 0, 1), true)).toMatch(/noise ceiling/);
  });

  it("draws a pass as beats", () => {
    expect(passPattern(A)).toBe("x..x ..x. .x.. x..x");
  });
});

describe("live reads", () => {
  // 48 kHz: a 1 kHz sine's first samples rise through 0.001..0.1, where an 8 kHz one jumps over that range
  const LIVE_RATE = 48000;
  const slot = PPQN.pulsesToSeconds(SLOT_PPQN, ROLLS_BPM);
  /** A recording: `lead` seconds of silence, then the passes back to back, a 40 ms 1 kHz sine of 0.7 per sounded
   *  slot (a sine, as the Nano plays it: its first samples rise through the levels a step would skip). */
  const recording = (passes: boolean[][], lead: number): Float32Array => {
    const out = new Float32Array(Math.ceil((lead + passes.length * SLOTS * slot + 1) * LIVE_RATE));
    passes.forEach((slots, p) => slots.forEach((on, s) => {
      if (!on) return;
      const onset = Math.round((lead + (p * SLOTS + s) * slot) * LIVE_RATE);
      for (let i = 0; i < 0.04 * LIVE_RATE; i++) out[onset + i] = 0.7 * Math.sin((2 * Math.PI * 1000 * i) / LIVE_RATE);
    }));
    return out;
  };
  const C = Array.from({ length: SLOTS }, (_, i) => i % 4 === 1 || i === 14);

  it("finds every burst once", () => {
    const onsets = liveOnsets(recording([A], 0.3), LIVE_RATE);
    expect(onsets).toHaveLength(A.filter(Boolean).length);
    expect(onsets[0]).toBeGreaterThanOrEqual(0.3);
    expect(onsets[0]).toBeLessThan(0.3005);
  });

  it("reads a pass whose slot 0 is silent from an estimate up to half a slot early", () => {
    const onsets = liveOnsets(recording([C, B], 0.5), LIVE_RATE);
    for (const late of [0, 0.02, 0.07]) {
      const read = livePassAt(onsets, 0.5 + late - slot / 2)!;
      expect(read.slots).toEqual(C);
      expect(read.offGrid).toBe(0);
      expect(read.slotZeroSeconds).toBeCloseTo(0.5, 3);
    }
    const second = livePassAt(onsets, 0.5 + SLOTS * slot - slot / 2)!;
    expect(second.slots).toEqual(B);
  });

  it("counts an onset off the slot grid", () => {
    const samples = recording([A], 0.2);
    const stray = Math.round((0.2 + 2.5 * slot) * LIVE_RATE);
    for (let i = 0; i < 0.01 * LIVE_RATE; i++) samples[stray + i] = 0.7 * Math.sin((2 * Math.PI * 1000 * i) / LIVE_RATE);
    expect(livePassAt(liveOnsets(samples, LIVE_RATE), 0.2 - slot / 2)!.offGrid).toBe(1);
  });

  it("leaves out a cut pass's onset that sounds just before the new slot 0", () => {
    const onsets = liveOnsets(recording([C], 0.5), LIVE_RATE);
    const cut = [0.5 - 0.038, ...onsets];
    expect(livePassAt(cut, 0.5 + 0.02 - slot / 2)!.offGrid).toBeGreaterThan(0);
    const read = livePassAt(cut, 0.5 + 0.02 - slot / 2, 0.5 - 0.001)!;
    expect(read.offGrid).toBe(0);
    expect(read.slots).toEqual(C);
  });

  it("reads slot 0 when the cut pass's last click rang until a few ms before it", () => {
    // the restart rows: the cut pass's click starts 48 ms before the new slot 0, so 8 ms of quiet lie between them
    const samples = recording([A], 0.5);
    const cutAt = Math.round((0.5 - 0.048) * LIVE_RATE);
    for (let i = 0; i < 0.04 * LIVE_RATE; i++) samples[cutAt + i] = 0.7 * Math.sin((2 * Math.PI * 1000 * i) / LIVE_RATE);
    const onsets = liveOnsets(samples, LIVE_RATE);
    expect(onsets).toHaveLength(A.filter(Boolean).length + 1);
    const read = livePassAt(onsets, 0.5 + 0.02 - slot / 2, 0.5 - 0.001)!;
    expect(read.slots).toEqual(A);
    expect(read.offGrid).toBe(0);
  });

  it("names the reference a pass equals", () => {
    expect(liveVerdict(A, { "count-0": A, "count-1": B })).toBe("count-0");
    expect(liveVerdict(B, { "count-0": A, "count-1": B })).toBe("count-1");
    expect(liveVerdict(C, { "count-0": A, "count-1": B })).toBe("neither");
    expect(liveVerdict(A, { "count-0": A, "count-1": A })).toBe("inconclusive:references-agree");
  });
});
