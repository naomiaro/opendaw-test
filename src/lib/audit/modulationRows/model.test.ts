import { describe, expect, it } from "vitest";
import { LfoModulatorBoxAdapter, LfoShape } from "@opendaw/studio-adapters";
import { probeScript } from "../modulationProbeScripts";
import type { ModScene } from "../modulationScene";
import {
  bend, EXP_RANGE, EXPONENT_RANGE, expUnitOf, INT_MAX, laneValueAt, LFO_RATE_PULSES, LFO_SHAPE, lfoOutput, lfoRaw, lfoTurn,
  mapProbe, modelTicks, nearEdge, PROBE_MAPPING, RATE,
} from "./model";

describe("model constants", () => {
  it("pins shapes, rates, the Pow range and the probe mappings against the installed SDK", () => {
    expect(LFO_SHAPE).toEqual({
      sine: LfoShape.Sine, triangle: LfoShape.Triangle, sawUp: LfoShape.SawUp, sawDown: LfoShape.SawDown, square: LfoShape.Square,
    });
    expect(LFO_RATE_PULSES).toEqual(LfoModulatorBoxAdapter.RatePPQNs);
    expect(LfoModulatorBoxAdapter.RateStrings[RATE.fourBars]).toBe("4 bars");
    expect(LfoModulatorBoxAdapter.RateStrings[RATE.oneBar]).toBe("1 bar");
    expect(LfoModulatorBoxAdapter.RateStrings[RATE.quarter]).toBe("1/4");
    expect(LfoModulatorBoxAdapter.RateStrings[RATE.eighth]).toBe("1/8");
    expect(LfoModulatorBoxAdapter.RateStrings[RATE.sixteenth]).toBe("1/16");
    expect(LfoModulatorBoxAdapter.RateStrings[RATE.off]).toBe("Off");
    expect(EXPONENT_RANGE).toBe(LfoModulatorBoxAdapter.ExponentRange);
    // pinned against PROBE_KIND_OF in modulationScene.test.ts (that module needs the SDK mocked in Node)
    expect(PROBE_MAPPING).toEqual({ A: "linear", B: "linear", INT: "int", BOOL: "bool", EXP: "exp" });
    expect(probeScript("int")).toContain(`0 0 ${INT_MAX} int`);
    expect(probeScript("exp")).toContain(`${EXP_RANGE.min} ${EXP_RANGE.max} exp`);
  });
});

describe("textbook shapes", () => {
  const at = (shape: number) => [0, 0.25, 0.5, 0.75].map((turn) => lfoRaw(shape, turn));
  it("reads each shape's quarter-turn landmarks", () => {
    const close = (got: number[], want: number[]) => got.forEach((g, i) => expect(g).toBeCloseTo(want[i], 12));
    close(at(LFO_SHAPE.sine), [0, 1, 0, -1]);
    close(at(LFO_SHAPE.triangle), [0, 1, 0, -1]);
    close(at(LFO_SHAPE.sawUp), [-1, -0.5, 0, 0.5]);
    close(at(LFO_SHAPE.sawDown), [1, 0.5, 0, -0.5]);
    expect([lfoRaw(LFO_SHAPE.square, 1 / 8), lfoRaw(LFO_SHAPE.square, 5 / 8)]).toEqual([1, -1]);
    expect(lfoRaw(LFO_SHAPE.triangle, 0.125)).toBeCloseTo(0.5, 12);
    expect(lfoRaw(LFO_SHAPE.sine, 2.25)).toBeCloseTo(1, 12);
  });
  it("marks the saws' wrap and the square's edges, nothing on the sine", () => {
    expect(nearEdge(LFO_SHAPE.sawUp, 3 + 1e-9)).toBe(true);
    expect(nearEdge(LFO_SHAPE.sawUp, 2.999_999_999)).toBe(true);
    expect(nearEdge(LFO_SHAPE.square, 0.5 + 1e-9)).toBe(true);
    expect(nearEdge(LFO_SHAPE.square, 0.25)).toBe(false);
    expect(nearEdge(LFO_SHAPE.sine, 0)).toBe(false);
  });
  it("bends sign-preservingly by EXPONENT_RANGE^control", () => {
    expect(bend(0.5, 0)).toBe(0.5);
    expect(bend(-0.25, 1 / 3)).toBeCloseTo(-0.0625, 12);
    expect(bend(0.25, -1 / 3)).toBeCloseTo(0.5, 12);
  });
});

describe("lanes and turns", () => {
  it("interpolates linearly, holds a step and the ends", () => {
    const points = [{ pulse: 0, value: 0.2 }, { pulse: 100, value: 0.6, interpolation: "step" as const }, { pulse: 200, value: 1 }];
    expect(laneValueAt(points, 50)).toBeCloseTo(0.4, 6);
    expect(laneValueAt(points, 150)).toBeCloseTo(0.6, 6);
    expect(laneValueAt(points, 999)).toBe(1);
    expect(laneValueAt(points, -5)).toBeCloseTo(0.2, 6);
  });
  const lfo = (settings: Record<string, number>) =>
    ({ key: "l", kind: "lfo" as const, bipolar: true, amount: 1, settings: { shape: 0, rateSync: 0, rateAbsolute: 0, phase: 0, exponent: 0, ...settings } });
  it("turns once per cycle of the synced rate, of the free rate, and adds Phase", () => {
    const grid = { rate: 48000, bpm: 240, startPulse: 0 };
    expect(lfoTurn(lfo({ rateSync: RATE.quarter }), grid, 12000)).toBeCloseTo(1, 12);
    expect(lfoTurn(lfo({ rateAbsolute: 2 }), grid, 24000)).toBeCloseTo(1, 12);
    expect(lfoTurn(lfo({ rateSync: RATE.oneBar, rateAbsolute: 1, phase: 0.25 }), grid, 48000)).toBeCloseTo(2.25, 12);
    expect(lfoTurn(lfo({ rateSync: RATE.oneBar }), { ...grid, startPulse: 7680 }, 0)).toBe(2);
    // Free re-aligns to the song position: 7680 pulses at 240 bpm are 2 s, two turns at 1 Hz, plus 0.5 s more
    expect(lfoTurn(lfo({ rateAbsolute: 1 }), { ...grid, startPulse: 7680 }, 24000)).toBeCloseTo(2.5, 12);
  });
  it("folds unipolar to raw × 0.5 + 0.5 and scales by amount", () => {
    const scene: ModScene = { bpm: 240, probeBase: {}, modulators: [], assignments: [] };
    const spec = { ...lfo({ rateAbsolute: 0, phase: 0.25 }), bipolar: false, amount: 0.5 };
    expect(lfoOutput(scene, spec, { rate: 48000, bpm: 240, startPulse: 0 }, 0).output).toBeCloseTo(0.5, 7);
    const minus = { ...spec, settings: { ...spec.settings, phase: 0.75 } };
    expect(lfoOutput(scene, minus, { rate: 48000, bpm: 240, startPulse: 0 }, 0).output).toBeCloseTo(0, 7);
  });
});

describe("modelTicks", () => {
  const tick = { pulse: 0, frame: 10, value: 0 };
  const grid = { rate: 48000, bpm: 240, startPulse: 0 };
  const scene = (probe: "A" | "INT" | "BOOL" | "EXP", base: number, depth: number, enabled = true): ModScene => ({
    bpm: 240, probeBase: { [probe]: base },
    modulators: [{ key: "l", kind: "lfo", bipolar: true, amount: 1, settings: { shape: 0, rateSync: 0, rateAbsolute: 0, phase: 0.25, exponent: 0 } }],
    assignments: [{ from: "l", to: { probe }, depth, enabled }],
  });
  it("adds depth × output to the base and clamps", () => {
    expect(modelTicks(scene("A", 0.3, 0.25), "A", [tick], grid)[0].value).toBeCloseTo(0.55, 7);
    expect(modelTicks(scene("A", 0.8, 0.5), "A", [tick], grid)[0]).toMatchObject({ unit: 1 });
    expect(modelTicks(scene("A", 0.3, 0.25, false), "A", [tick], grid)[0].value).toBeCloseTo(0.3, 7);
  });
  it("maps integer, switch and exponential probes", () => {
    expect(modelTicks(scene("INT", 3 / 7, 2 / 7), "INT", [tick], grid)[0].value).toBe(5);
    expect(modelTicks(scene("BOOL", 0, 0.75), "BOOL", [tick], grid)[0].value).toBe(1);
    const exp = modelTicks(scene("EXP", 0.5, 0.25), "EXP", [tick], grid)[0];
    expect(exp.value).toBeCloseTo(10 * 100 ** 0.75, 6);
    expect(expUnitOf(exp.value)).toBeCloseTo(0.75, 12);
    expect(mapProbe("EXP", 0)).toBe(10);
  });
  it("marks an integer probe sitting on a rounding boundary ambiguous", () => {
    expect(modelTicks(scene("INT", 3 / 7, 0.5 / 7), "INT", [tick], grid)[0].ambiguous).toBe(true);
    expect(modelTicks(scene("INT", 3 / 7, 0.3 / 7), "INT", [tick], grid)[0].ambiguous).toBe(false);
  });
});
