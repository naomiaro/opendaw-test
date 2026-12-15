import { describe, expect, it } from "vitest";
import { HOT_DB, COLD_DB, judge, readPeaks, sourceSignal, toDb, type PeakRead, type Reads } from "./masterMaximizerOvers";

const RATE = 48000;

const scaled = (signal: Float32Array, db: number, delay = 0): Float32Array => {
  const gain = 10 ** (db / 20);
  const out = new Float32Array(signal.length + delay);
  signal.forEach((v, i) => { out[i + delay] = v * gain; });
  return out;
};

describe("readPeaks", () => {
  it("reads the source's level, its onset windows and its sustain, through a delay", () => {
    const signal = scaled(sourceSignal(RATE), HOT_DB, 240);
    const read = readPeaks([signal, signal], RATE)!;
    expect(read.offsetFrames).toBe(240);
    expect(read.overallDb).toBeCloseTo(HOT_DB, 1);
    expect(read.onsetDb).toBeCloseTo(HOT_DB, 1);
    expect(read.steadyDb).toBeCloseTo(HOT_DB, 1);
  });

  it("tells an onset over from a sustain under", () => {
    const signal = scaled(sourceSignal(RATE), 0);
    // what a slow limiter does to a +6 dB source: the first 2 ms of each burst pass, the rest is held under 0 dBFS
    const hot = signal.map((v, i) => {
      const inBurstHead = [0.25, 0.75, 1.25, 1.75, 2.25, 2.75].some((s) => i >= s * RATE && i < (s + 0.002) * RATE);
      return v * (inBurstHead ? 2 : 0.99);
    });
    const read = readPeaks([hot], RATE)!;
    expect(read.onsetDb).toBeGreaterThan(5);
    expect(read.steadyDb).toBeLessThan(0);
    expect(read.firstBurstOverMs).toBeGreaterThan(1.5);
    expect(read.firstBurstOverMs).toBeLessThanOrEqual(2);
  });

  it("is null on a silent capture", () => {
    expect(readPeaks([new Float32Array(RATE * 5)], RATE)).toBeNull();
  });
});

describe("judge", () => {
  const level = (db: number): PeakRead => ({ offsetFrames: 0, overallDb: db, onsetDb: db, steadyDb: db, firstBurstOverMs: 0 });
  const arm = (overrides: Record<string, PeakRead | null> = {}) => ({
    "as-created-cold": level(COLD_DB),
    "as-created-hot": { offsetFrames: 0, overallDb: 5.8, onsetDb: 5.8, steadyDb: toDb(0.9999), firstBurstOverMs: 2 },
    "lookahead-hot": level(toDb(0.9999)),
    "removed-hot": level(HOT_DB),
    "removed-cold": level(COLD_DB),
    ...overrides,
  });

  it("reads OVERS-AS-CREATED on the whole signature", () => {
    expect(judge({ offline: arm(), live: arm() }).verdict).toBe("OVERS-AS-CREATED");
  });

  it("reads NO-OVERS when the master as created keeps under 0 dBFS", () => {
    const held = { "as-created-hot": level(toDb(0.9999)) };
    expect(judge({ offline: arm(held), live: arm(held) }).verdict).toBe("NO-OVERS");
  });

  it("reads INCONCLUSIVE when a control fails or a row was not read", () => {
    expect(judge({ offline: arm({ "removed-hot": level(0) }), live: arm() }).verdict).toBe("INCONCLUSIVE");
    const reads: Reads = { offline: arm(), live: arm({ "lookahead-hot": null }) };
    const judgement = judge(reads);
    expect(judgement.verdict).toBe("INCONCLUSIVE");
    expect(judgement.failedControls).toContain("live lookahead-hot: nothing read");
  });

  it("does not read OVERS-AS-CREATED when look-ahead on also passes overs", () => {
    expect(judge({ offline: arm({ "lookahead-hot": level(2) }), live: arm() }).verdict).toBe("INCONCLUSIVE");
  });
});
