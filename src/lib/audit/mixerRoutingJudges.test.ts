import { describe, expect, it } from "vitest";
import { dbToGain, sineSignal } from "./audioEffectSemanticsSignals";
import { LevelFloorError } from "./audioEffectSemanticsJudges";
import { judgeGainDb, judgeLagFrames, judgePeakRange, judgeSilent, judgeSinglePeak, judgeSum } from "./mixerRoutingJudges";

const RATE = 48000;
const sine = sineSignal(1000, -6, 0.5).make(RATE)[0];
const scaled = (db: number): Float32Array => sine.map((v) => v * dbToGain(db));
const window: [number, number] = [4800, 19200];
const impulseAt = (length: number, at: number, amp: number): Float32Array => {
  const out = new Float32Array(length);
  out[at] = amp;
  return out;
};

describe("judgeGainDb", () => {
  it("holds at the true gain and differs at another", () => {
    expect(judgeGainDb("as-claimed", scaled(-12), sine, -12, window).status).toBe("as-claimed");
    expect(judgeGainDb("as-claimed", scaled(-12), sine, 0, window).status).toBe("differs");
    expect(judgeGainDb("as-source", scaled(-12), sine, -12, window).status).toBe("as-source");
  });
  it("refuses a silent output", () => {
    expect(() => judgeGainDb("as-claimed", new Float32Array(sine.length), sine, -12, window)).toThrow(LevelFloorError);
  });
});

describe("judgeSilent", () => {
  it("holds on zeros beside a live companion", () => {
    expect(judgeSilent("as-claimed", new Float32Array(sine.length), sine, window).status).toBe("as-claimed");
  });
  it("differs when the output carries signal", () => {
    expect(judgeSilent("as-claimed", scaled(-40), sine, window).status).toBe("differs");
  });
  it("throws when the companion is silent too", () => {
    const zeros = new Float32Array(sine.length);
    expect(() => judgeSilent("as-claimed", zeros, zeros, window)).toThrow(LevelFloorError);
  });
});

describe("judgeSum", () => {
  const a: [Float32Array, Float32Array] = [sine, sine.slice()];
  const b: [Float32Array, Float32Array] = [scaled(-6), scaled(-6)];
  const sum = (extra: number): [Float32Array, Float32Array] => [
    sine.map((v, i) => v + b[0][i] + extra),
    sine.map((v, i) => v + b[1][i] + extra)
  ];
  it("holds within 1e-7 and differs at 1e-3", () => {
    expect(judgeSum("as-claimed", sum(1e-7), [a, b], window).status).toBe("as-claimed");
    expect(judgeSum("as-claimed", sum(1e-3), [a, b], window).status).toBe("differs");
  });
  it("throws when a part or the whole is shorter than the window end", () => {
    const short: [Float32Array, Float32Array] = [sine.slice(0, 100), sine.slice(0, 100)];
    expect(() => judgeSum("as-claimed", sum(0), [a, short], window)).toThrow(RangeError);
    expect(() => judgeSum("as-claimed", short, [a, b], window)).toThrow(RangeError);
  });
});

describe("judgeLagFrames", () => {
  const ref = impulseAt(20000, 1000, 0.5);
  const cand = impulseAt(20000, 3400, 0.5);
  it("reads the shift within one frame", () => {
    expect(judgeLagFrames("as-claimed", ref, cand, 2400, 0.1).status).toBe("as-claimed");
    expect(judgeLagFrames("as-claimed", ref, cand, 0, 0.1).status).toBe("differs");
    expect(judgeLagFrames("as-claimed", ref, cand, 2401, 0.1).status).toBe("as-claimed");
    expect(judgeLagFrames("as-claimed", ref, cand, 2403, 0.1).status).toBe("differs");
  });
  it("differs when a channel has no onset above the threshold", () => {
    const v = judgeLagFrames("as-claimed", ref, cand, 2400, 0.9);
    expect(v.status).toBe("differs");
    expect(v.values.lagFrames).toBeNull();
  });
  it("throws on a silent channel", () => {
    expect(() => judgeLagFrames("as-claimed", ref, new Float32Array(20000), 2400, 0.1)).toThrow(LevelFloorError);
  });
});

describe("judgeSinglePeak", () => {
  it("holds on one impulse of the expected amplitude", () => {
    expect(judgeSinglePeak("as-claimed", impulseAt(1000, 100, 1.5), 1.5, 0.1).status).toBe("as-claimed");
  });
  it("differs on one impulse of the wrong amplitude", () => {
    const v = judgeSinglePeak("as-claimed", impulseAt(1000, 100, 1.0), 1.5, 0.1);
    expect(v.status).toBe("differs");
    expect(v.values.peaks).toBe(1);
  });
  it("differs on two impulses", () => {
    const out = impulseAt(1000, 100, 1.0);
    out[600] = 0.5;
    const v = judgeSinglePeak("as-claimed", out, 1.0, 0.1);
    expect(v.status).toBe("differs");
    expect(v.values.peaks).toBe(2);
  });
});

describe("judgePeakRange", () => {
  const at = (amp: number): Float32Array[] => [impulseAt(1000, 10, amp), impulseAt(1000, 20, amp)];
  it("holds when every channel peaks inside the range", () => {
    expect(judgePeakRange("as-source", at(0.5), -20, -1).status).toBe("as-source");
  });
  it("differs above or below the range, on either channel", () => {
    expect(judgePeakRange("as-source", at(0.99), -20, -1).status).toBe("differs");
    expect(judgePeakRange("as-source", at(0.05), -20, -1).status).toBe("differs");
    expect(judgePeakRange("as-source", [impulseAt(1000, 10, 0.5), impulseAt(1000, 10, 0.05)], -20, -1).status).toBe("differs");
  });
  it("refuses a channel under the level floor", () => {
    expect(() => judgePeakRange("as-source", [impulseAt(1000, 10, 0.5), new Float32Array(1000)], -20, -1)).toThrow(LevelFloorError);
  });
});
