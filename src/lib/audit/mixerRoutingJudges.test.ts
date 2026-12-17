import { describe, expect, it } from "vitest";
import { dbToGain, sineSignal } from "./audioEffectSemanticsSignals";
import { LevelFloorError } from "./audioEffectSemanticsJudges";
import {
  judgeAll, judgeGainDb, judgeLagFrames, judgeNearestLag, judgeOnsetFrame, judgePeakRange, judgeSilent, judgeSinglePeak, judgeSum, judgeToneGainDb,
  judgeToneSilent, MissingOnsetError, SUM_TOLERANCE_ABS,
} from "./mixerRoutingJudges";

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
  it("floors every addend: a silent part throws instead of reading as zero", () => {
    const silent: [Float32Array, Float32Array] = [new Float32Array(sine.length), new Float32Array(sine.length)];
    expect(() => judgeSum("as-claimed", [a[0].slice(), a[1].slice()], [a, silent], window)).toThrow(LevelFloorError);
  });
  it("takes a wider tolerance when given one", () => {
    expect(judgeSum("as-claimed", sum(5e-6), [a, b], window).status).toBe("differs");
    expect(judgeSum("as-claimed", sum(5e-6), [a, b], window, SUM_TOLERANCE_ABS * 10).status).toBe("as-claimed");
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
  it("throws when the reference or the candidate has no onset above the threshold", () => {
    expect(() => judgeLagFrames("as-claimed", ref, cand, 2400, 0.9)).toThrow(/reference/);
    expect(() => judgeLagFrames("as-claimed", ref, impulseAt(20000, 3400, 0.05), 2400, 0.1)).toThrow(MissingOnsetError);
    expect(() => judgeLagFrames("as-claimed", ref, impulseAt(20000, 3400, 0.05), 2400, 0.1)).toThrow(/candidate/);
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

describe("judgeAll", () => {
  const holds = { status: "as-source", figure: "x", values: { a: 1 } } as const;
  const off = { status: "differs", figure: "y", values: { a: 2 } } as const;
  it("holds only when every part holds, and keeps each part's figure and values by name", () => {
    const both = judgeAll("as-source", { left: holds, right: holds });
    expect(both.status).toBe("as-source");
    expect(both.figure).toBe("left: x; right: x");
    expect(both.values).toEqual({ "left.a": 1, "right.a": 1 });
    expect(judgeAll("as-source", { left: holds, right: off }).status).toBe("differs");
  });
  it("throws on no parts", () => {
    expect(() => judgeAll("as-source", {})).toThrow(/at least one part/);
  });
});

describe("judgeToneGainDb and judgeToneSilent", () => {
  const RATE_T = 44100;
  const window_t: [number, number] = [Math.round(0.25 * RATE_T), Math.round(0.75 * RATE_T)];
  const a = sineSignal(440, -20, 1).make(RATE_T)[0];
  const b = sineSignal(660, -20, 1).make(RATE_T)[0];
  const mixOf = (dbA: number, dbB: number): Float32Array => a.map((v, i) => v * dbToGain(dbA) + b[i] * dbToGain(dbB));
  it("reads one tone's gain beside another", () => {
    expect(judgeToneGainDb("as-source", mixOf(-6, 0), a, 440, -6, window_t, RATE_T).status).toBe("as-source");
    expect(judgeToneGainDb("as-source", mixOf(0, 0), a, 440, -6, window_t, RATE_T).status).toBe("differs");
  });
  it("reads a missing tone as differs, not as an error", () => {
    const verdict = judgeToneGainDb("as-source", mixOf(-Infinity, 0), a, 440, 0, window_t, RATE_T);
    expect(verdict.status).toBe("differs");
    expect(verdict.values.gainDb ?? -Infinity).toBeLessThan(-100);
  });
  it("refuses an input tone under the floor", () => {
    expect(() => judgeToneGainDb("as-source", mixOf(0, 0), new Float32Array(a.length), 440, 0, window_t, RATE_T)).toThrow(LevelFloorError);
  });
  it("holds on a removed tone beside a present one, and differs when the tone is there", () => {
    expect(judgeToneSilent("as-source", mixOf(-Infinity, 0), 440, [660], window_t, RATE_T).status).toBe("as-source");
    expect(judgeToneSilent("as-source", mixOf(-90, 0), 440, [660], window_t, RATE_T).status).toBe("differs");
  });
  it("refuses a silence whose floor tone is under −60 dBFS", () => {
    expect(() => judgeToneSilent("as-source", mixOf(-Infinity, -Infinity), 440, [660], window_t, RATE_T)).toThrow(LevelFloorError);
    expect(() => judgeToneSilent("as-source", mixOf(-Infinity, 0), 440, [], window_t, RATE_T)).toThrow(LevelFloorError);
  });
});

describe("judgeOnsetFrame", () => {
  it("holds within one frame of the expected frame and differs further off", () => {
    expect(judgeOnsetFrame("as-source", impulseAt(24000, 12000, 0.5), 12000, 0.25).status).toBe("as-source");
    expect(judgeOnsetFrame("as-source", impulseAt(24000, 12001, 0.5), 12000, 0.25).status).toBe("as-source");
    expect(judgeOnsetFrame("as-source", impulseAt(24000, 12002, 0.5), 12000, 0.25).status).toBe("differs");
    expect(judgeOnsetFrame("as-source", impulseAt(24000, 12000 - 3840, 0.5), 12000, 0.25).values.onsetFrame).toBe(8160);
  });
  it("refuses a silent channel", () => {
    expect(() => judgeOnsetFrame("as-source", new Float32Array(24000), 12000, 0.25)).toThrow(LevelFloorError);
  });
  it("throws when nothing crosses the threshold", () => {
    expect(() => judgeOnsetFrame("as-source", impulseAt(24000, 12000, 0.1), 12000, 0.25)).toThrow(MissingOnsetError);
  });
});

describe("judgeNearestLag", () => {
  const clicks = (length: number, at: readonly number[]): Float32Array => {
    const out = new Float32Array(length);
    for (const frame of at) out[frame] = 0.5;
    return out;
  };
  it("reads the candidate onset nearest the reference's first onset", () => {
    const reference = impulseAt(96000, 24000, 0.5);
    expect(judgeNearestLag("as-claimed", reference, clicks(96000, [0, 24000, 48000]), 0, 0.25).status).toBe("as-claimed");
    const early = judgeNearestLag("as-claimed", reference, clicks(96000, [0, 24000 - 3840, 48000 - 3840]), 0, 0.25);
    expect([early.status, early.values.lagFrames]).toEqual(["differs", -3840]);
    const late = judgeNearestLag("as-claimed", reference, clicks(96000, [2400, 26400, 50400]), 0, 0.25);
    expect([late.status, late.values.lagFrames]).toEqual(["differs", 2400]);
  });
  it("refuses a silent side", () => {
    expect(() => judgeNearestLag("as-claimed", new Float32Array(96000), clicks(96000, [0]), 0, 0.25)).toThrow(LevelFloorError);
    expect(() => judgeNearestLag("as-claimed", impulseAt(96000, 24000, 0.5), new Float32Array(96000), 0, 0.25)).toThrow(LevelFloorError);
  });
  it("throws when either side has level but no onset above the threshold", () => {
    expect(() => judgeNearestLag("as-claimed", impulseAt(96000, 24000, 0.1), clicks(96000, [0]), 0, 0.25)).toThrow(MissingOnsetError);
    expect(() => judgeNearestLag("as-claimed", impulseAt(96000, 24000, 0.5), clicks(96000, [0]).map((v) => v / 5), 0, 0.25)).toThrow(MissingOnsetError);
  });
});
