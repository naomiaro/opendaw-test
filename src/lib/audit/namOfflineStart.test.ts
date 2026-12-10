import { describe, expect, it } from "vitest";
import { readWindows, strongestCorrelation, summarize, verdictOf, type RenderSummary } from "./namOfflineStart";

const RATE = 1000;
const tone = (seconds: number): Float32Array =>
  Float32Array.from({ length: seconds * RATE }, (_, index) => 0.5 * Math.sin(index / 3));

// The "processed" signal: the source with its sign flipped, far from the source in every window.
const renderedWith = (source: Float32Array, drySeconds: number): Float32Array =>
  source.map((value, index) => (index < drySeconds * RATE ? value : -value));

describe("namOfflineStart", () => {
  it("reads a render that passes through its first second, then processes, as starts-dry", () => {
    const source = tone(3);
    const summary = summarize(readWindows(renderedWith(source, 1), source, RATE));
    expect(summary.shape).toBe("starts-dry");
    expect(summary.firstWetSec).toBeCloseTo(1, 6);
    expect(summary.dryWindows).toBe(10);
    expect(summary.wetWindows).toBe(20);
  });

  it("reads a render processed from the start as wet-throughout and one never processed as all-dry", () => {
    const source = tone(2);
    expect(summarize(readWindows(renderedWith(source, 0), source, RATE)).shape).toBe("wet-throughout");
    expect(summarize(readWindows(source.slice(), source, RATE)).shape).toBe("all-dry");
  });

  it("does not read silent windows, and reads silence throughout as no-signal", () => {
    const source = new Float32Array(2 * RATE);
    source.set(tone(1), RATE);
    const summary = summarize(readWindows(renderedWith(source, 0), source, RATE));
    expect(summary.readWindows).toBe(10);
    expect(summarize(readWindows(new Float32Array(RATE), new Float32Array(RATE), RATE)).shape).toBe("no-signal");
  });

  it("reads a passed-through window after a processed one as mixed", () => {
    const source = tone(2);
    const rendered = source.map((value, index) => (index >= RATE / 2 && index < RATE ? -value : value));
    expect(summarize(readWindows(rendered, source, RATE)).shape).toBe("mixed");
  });

  const summary = (shape: RenderSummary["shape"], wetWindows: number): RenderSummary => ({
    shape, wetWindows, drySeconds: 0, firstWetSec: null, dryWindows: 0, unclearWindows: 0, readWindows: 1,
  });

  it("finds the bug only with a dry start AND processed windows on the page", () => {
    expect(verdictOf([summary("starts-dry", 5), summary("wet-throughout", 9)])).toBe("BUG PRESENT");
    expect(verdictOf([summary("all-dry", 0), summary("starts-dry", 3)])).toBe("BUG PRESENT");
    expect(verdictOf([summary("all-dry", 0), summary("all-dry", 0)])).toBe("INCONCLUSIVE");
    expect(verdictOf([summary("wet-throughout", 9), summary("wet-throughout", 9)])).toBe("FIXED");
    expect(verdictOf([summary("starts-dry", 5), summary("mixed", 3)])).toBe("INCONCLUSIVE");
    expect(verdictOf([])).toBe("INCONCLUSIVE");
  });
});

describe("strongestCorrelation", () => {
  const noise = (length: number, seed: number): Float32Array => {
    let state = seed;
    return Float32Array.from({ length }, () => {
      state = (state * 1664525 + 1013904223) >>> 0;
      return state / 2 ** 31 - 1;
    });
  };

  it("finds a copy shifted by a quantum at its lag, correlation 1", () => {
    const source = noise(4000, 7);
    const shifted = new Float32Array(source.length);
    shifted.set(source.subarray(0, source.length - 128), 128);
    const found = strongestCorrelation(shifted, source, 256, 3000);
    expect(found.lag).toBe(128);
    expect(found.correlation).toBeGreaterThan(0.999);
  });

  it("reads an unrelated signal low at every lag", () => {
    const found = strongestCorrelation(noise(4000, 7), noise(4000, 99), 256, 3000);
    expect(Math.abs(found.correlation)).toBeLessThan(0.2);
  });
});
