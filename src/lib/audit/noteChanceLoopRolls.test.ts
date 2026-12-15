import { describe, expect, it } from "vitest";
import { PPQN } from "@opendaw/lib-dsp";
import { PASS_PPQN, ROLLS_BPM, SLOT_PPQN, SLOTS, passPattern, readPasses, readProblem, samePasses } from "./noteChanceLoopRolls";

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
