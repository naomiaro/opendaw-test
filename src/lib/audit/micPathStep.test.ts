import { describe, expect, it } from "vitest";
import { arrivalsOf, shortened, stepsOf, zeroRunsOf } from "./micPathStep";

const RATE = 44_100;
const HZ = 6000;
const CLICK = Math.round(0.008 * RATE);
const GAP = 22_050;
const DELAY = 3800;
const emits = Array.from({ length: 12 }, (_, i) => 10_000 + i * GAP);

function capture(): Float32Array {
  const out = new Float32Array(emits[11] + GAP);
  for (let i = 0; i < out.length; i++) out[i] = 0.0005 * Math.sin(i * 12.9898) * Math.cos(i * 78.233) + 1e-7;
  for (const emit of emits) for (let k = 0; k < CLICK; k++) out[emit + DELAY + k] += 0.05 * Math.sin((2 * Math.PI * HZ * k) / RATE);
  return out;
}
const read = (x: Float32Array) => arrivalsOf(x, RATE, emits, HZ, CLICK, 8000);

describe("mic path step", () => {
  it("reads every click at its delay and no step on a steady path", () => {
    const arrivals = read(capture());
    for (const a of arrivals) expect(Math.abs((a.roundTrip as number) - DELAY)).toBeLessThanOrEqual(2);
    expect(stepsOf(arrivals, 32)).toEqual([]);
  });
  it("finds a path shortened by 117 frames at the click after it", () => {
    const steps = stepsOf(read(shortened(capture(), emits[6] - 2000, 117)), 32);
    expect(steps).toHaveLength(1);
    expect(steps[0].click).toBe(6);
    expect(Math.abs(steps[0].frames + 117)).toBeLessThanOrEqual(2);
  });
  it("does not call one stray arrival a step", () => {
    const arrivals = read(capture());
    arrivals[5] = { ...arrivals[5], roundTrip: DELAY - 117 };
    expect(stepsOf(arrivals, 32)).toEqual([]);
  });
  it("reports a click that never arrived as null", () => {
    const x = capture();
    x.fill(0.0001, emits[3], emits[3] + GAP);
    expect(read(x)[3].roundTrip).toBeNull();
  });
  it("counts zero runs only after the signal has begun", () => {
    const x = new Float32Array(1000).fill(0.1);
    x.fill(0, 0, 100);
    x.fill(0, 400, 528);
    expect(zeroRunsOf(x, 64)).toEqual([{ at: 400, frames: 128 }]);
  });
});
