import { describe, expect, it } from "vitest";
import { maxAbsDiff, sampleExact } from "./signalCompare";

const stereo = (...values: number[]): Float32Array[] => [Float32Array.from(values), Float32Array.from(values)];

describe("sampleExact and maxAbsDiff", () => {
  it("read identical renders as equal and a changed sample by its frame and size", () => {
    expect(sampleExact(stereo(0.1, 0.2, 0.3), stereo(0.1, 0.2, 0.3))).toEqual({ equal: true, firstDiffFrame: null, maxAbs: 0 });
    const changed = stereo(0.1, 0.2, 0.3);
    changed[1][2] = 0.5;
    const read = sampleExact(stereo(0.1, 0.2, 0.3), changed);
    expect(read.equal).toBe(false);
    expect(read.firstDiffFrame).toBe(2);
    expect(read.maxAbs).toBeCloseTo(0.2, 6);
  });

  it("throw on a shorter channel", () => {
    const short = [Float32Array.from([0.1, 0.2, 0.3]), Float32Array.from([0.1, 0.2])];
    expect(() => sampleExact(stereo(0.1, 0.2, 0.3), short)).toThrow(/channel 1 differs in length \(3 vs 2\)/);
    expect(() => maxAbsDiff(stereo(0.1, 0.2, 0.3), short)).toThrow(/channel 1 differs in length/);
  });

  it("throw on a channel-count mismatch", () => {
    const mono = [Float32Array.from([0.1, 0.2, 0.3])];
    expect(() => sampleExact(stereo(0.1, 0.2, 0.3), mono)).toThrow(/renders differ in channels \(2 vs 1\)/);
    expect(() => maxAbsDiff(mono, stereo(0.1, 0.2, 0.3))).toThrow(/renders differ in channels \(1 vs 2\)/);
  });

  it("read NaN against NaN as not equal, the difference as infinity", () => {
    const read = sampleExact(stereo(0.1, Number.NaN), stereo(0.1, Number.NaN));
    expect(read.equal).toBe(false);
    expect(read.firstDiffFrame).toBe(1);
    expect(read.maxAbs).toBe(Number.POSITIVE_INFINITY);
    expect(maxAbsDiff(stereo(Number.NaN), stereo(0))).toBe(Number.POSITIVE_INFINITY);
  });
});
