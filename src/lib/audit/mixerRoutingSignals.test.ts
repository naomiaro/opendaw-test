import { describe, expect, it } from "vitest";
import { impulseOnsets, impulseTrainSignal, msToFrames } from "./mixerRoutingSignals";

describe("msToFrames", () => {
  it("rounds ms to frames", () => {
    expect(msToFrames(150, 44100)).toBe(6615);
    expect(msToFrames(100, 48000)).toBe(4800);
    expect(msToFrames(80, 44100)).toBe(3528);
  });
});

describe("impulseOnsets", () => {
  it("finds each impulse of a train", () => {
    const [left] = impulseTrainSignal(0.5, 0.25, 4, -20, 2).make(48000);
    expect(impulseOnsets(left, 0.01, 100)).toEqual([24000, 36000, 48000, 60000]);
  });
  it("keeps the first of each pair closer than the minimum gap", () => {
    const channel = new Float32Array(1000);
    for (const at of [100, 110, 500, 505]) channel[at] = 1;
    expect(impulseOnsets(channel, 0.5, 50)).toEqual([100, 500]);
  });
  it("ignores samples under the threshold", () => {
    const channel = new Float32Array(100);
    channel[10] = 0.1;
    expect(impulseOnsets(channel, 0.5, 5)).toEqual([]);
  });
});
