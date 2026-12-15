import { describe, expect, it } from "vitest";
import type { LaidOutRecording } from "@/lib/audit/nodeTap";
import { anchorFrame, comparePasses, readComparison, type PassComparison } from "./soundCheck";

const RATE = 48000;

/** A deterministic pad: a few sines under a slow envelope that starts at full level, plus seeded noise. */
function pad(length: number): Float32Array {
  const out = new Float32Array(length);
  let seed = 12345;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 0xffffffff - 0.5;
  };
  for (let i = 0; i < length; i++) {
    const t = i / RATE;
    const env = 0.5 * Math.exp(-t * 1.5) + 0.1;
    out[i] =
      env * (Math.sin(2 * Math.PI * 220 * t) + 0.6 * Math.sin(2 * Math.PI * 330 * t) + 0.3 * Math.sin(2 * Math.PI * 551 * t)) * 0.4 +
      0.02 * rand();
  }
  return out;
}

const pass = (samples: Float32Array, missingQuanta = 0): LaidOutRecording => ({ firstFrame: 0, samples, missingQuanta });

const shifted = (source: Float32Array, frames: number): Float32Array => {
  const out = new Float32Array(source.length);
  out.set(source.subarray(0, source.length - frames), frames);
  return out;
};

describe("anchorFrame", () => {
  it("finds the first sample that clears the floor", () => {
    const samples = new Float32Array(100);
    samples[40] = 0.0005;
    samples[60] = 0.01;
    expect(anchorFrame(samples)).toBe(60);
  });
  it("is null for silence", () => {
    expect(anchorFrame(new Float32Array(100))).toBeNull();
  });
});

describe("comparePasses", () => {
  const reference = pad(RATE);

  it("reads a pad delayed by 37 frames as offset 0 (the anchor absorbs the delay) with a null residual", () => {
    const result = comparePasses(pass(reference), pass(shifted(reference, 37)), RATE);
    if (result.kind !== "measured") throw new Error(result.reason);
    expect(result.offsetFrames).toBe(0);
    expect(result.residualDb).toBeLessThan(-120);
    expect(result.firstDifferenceMs).toBeNull();
  });

  it("finds the window where the candidate departs", () => {
    const changed = Float32Array.from(reference);
    for (let i = 0; i < 0.02 * RATE; i++) changed[i] *= 0.5;
    const result = comparePasses(pass(reference), pass(changed), RATE);
    if (result.kind !== "measured") throw new Error(result.reason);
    expect(result.firstDifferenceMs).toBe(0);
    expect(result.residualDb).toBeGreaterThan(-60);
    const control: PassComparison = { kind: "measured", offsetFrames: 0, residualDb: -150, firstDifferenceMs: null };
    expect(readComparison(result, control)).toBe("differs");
  });

  it("is not measured for a silent candidate", () => {
    const result = comparePasses(pass(reference), pass(new Float32Array(reference.length)), RATE);
    expect(result).toEqual({ kind: "not-measured", reason: expect.stringContaining("silent") });
  });

  it("is not measured when a pass lost quanta, naming the count", () => {
    const result = comparePasses(pass(reference), pass(Float32Array.from(reference), 3), RATE);
    expect(result).toEqual({ kind: "not-measured", reason: expect.stringContaining("3") });
    const withNaN = Float32Array.from(reference);
    withNaN[500] = NaN;
    expect(comparePasses(pass(reference), pass(withNaN, 1), RATE).kind).toBe("not-measured");
  });

  it("is not measured when the shapes do not correlate", () => {
    const other = new Float32Array(reference.length);
    let seed = 7;
    for (let i = 0; i < other.length; i++) {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      other[i] = (seed / 0xffffffff - 0.5) * 0.5;
    }
    const result = comparePasses(pass(reference), pass(other), RATE);
    expect(result).toEqual({ kind: "not-measured", reason: expect.stringContaining("score") });
  });
});

describe("readComparison", () => {
  const measured = (residualDb: number): PassComparison => ({ kind: "measured", offsetFrames: 0, residualDb, firstDifferenceMs: null });
  it("is same as live within the control's floor plus the margin", () => {
    expect(readComparison(measured(-94), measured(-100))).toBe("same as live");
    expect(readComparison(measured(-93), measured(-100))).toBe("differs");
  });
  it("is not measured when either side is", () => {
    const missing: PassComparison = { kind: "not-measured", reason: "silent" };
    expect(readComparison(missing, measured(-100))).toBe("not measured");
    expect(readComparison(measured(-100), missing)).toBe("not measured");
  });
});
