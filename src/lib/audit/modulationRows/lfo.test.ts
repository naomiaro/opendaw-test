import { describe, expect, it } from "vitest";
import { MotionFloorError } from "../modulationJudges";
import { pulseToFrame, QUANTUM_FRAMES, tickPulses } from "../modulationGrid";
import { bend, LFO_SHAPE } from "./model";
import { LFO_ROWS } from "./lfo";
import { describeModelRows, framesOf, renderRowOf, synthRender, synthStem, withScene } from "./testSynth";

const LFO_IDS = [
  "lfo-shape-sine", "lfo-shape-triangle", "lfo-shape-saw-up", "lfo-shape-saw-down", "lfo-shape-square",
  "pow-centre-identity", "pow-down-swells", "pow-up-flattens", "pow-sign-preserving",
];

describe("LFO_ROWS", () => {
  it("lists the spec's rows in order, in the lfo family, each quoting the manual", () => {
    expect(LFO_ROWS.map((row) => row.id)).toEqual(LFO_IDS);
    for (const row of LFO_ROWS) {
      expect([row.family, row.authority, row.expected]).toEqual(["lfo", "manual", "as-claimed"]);
      expect(row.claim).toMatch(/^manual §6: ".+"/);
    }
  });

  it("automates Pow to its centre over a stored Pow off the centre in pow-centre-identity", () => {
    const [automated, stored] = renderRowOf(LFO_ROWS, "pow-centre-identity").renders;
    expect(automated.scene.modulators[0].settings.exponent).not.toBe(0);
    expect(automated.scene.lanes?.[0]).toMatchObject({ target: { modulator: { field: "exponent" } }, points: [{ value: 0.5 }] });
    expect(stored.scene.modulators[0].settings.exponent).toBe(0);
  });

  it("bends Saw ↑ by Pow +0.5 and −0.5 in pow-sign-preserving", () => {
    const [render] = renderRowOf(LFO_ROWS, "pow-sign-preserving").renders;
    expect(render.scene.modulators.map((m) => [m.settings.shape, m.settings.exponent])).toEqual([[LFO_SHAPE.sawUp, 0.5], [LFO_SHAPE.sawUp, -0.5]]);
  });
});

const nextShape = (shape: number) => (shape + 1) % 5;

describeModelRows(LFO_ROWS, {
  "lfo-shape-sine": (scene) => { scene.modulators[0].settings.shape = nextShape(LFO_SHAPE.sine); },
  "lfo-shape-triangle": (scene) => { scene.modulators[0].settings.shape = nextShape(LFO_SHAPE.triangle); },
  "lfo-shape-saw-up": (scene) => { scene.modulators[0].settings.shape = nextShape(LFO_SHAPE.sawUp); },
  "lfo-shape-saw-down": (scene) => { scene.modulators[0].settings.shape = nextShape(LFO_SHAPE.sawDown); },
  "lfo-shape-square": (scene) => { scene.modulators[0].settings.shape = nextShape(LFO_SHAPE.square); },
  "pow-centre-identity": (scene, i) => { if (i === 0) scene.lanes![0].points[0].value = 0.6; },
  "pow-down-swells": (scene) => { scene.modulators[1].settings.exponent = 0.5; },
  "pow-up-flattens": (scene) => { scene.modulators[1].settings.exponent = -0.5; },
  "pow-sign-preserving": (scene) => { for (const m of scene.modulators) m.settings.phase = 0.01; },
});

describe("pow-sign-preserving", () => {
  it("differs when Pow had no effect (both probes an unbent saw), though every mirror holds", () => {
    const row = renderRowOf(LFO_ROWS, "pow-sign-preserving");
    const spec = row.renders[0];
    const unbent = withScene(spec, (scene) => { for (const m of scene.modulators) m.settings.exponent = 0; });
    for (const rate of [48000, 44100]) {
      const verdict = row.judge([synthRender(unbent, rate)], { rate });
      expect(verdict.status, verdict.figure).toBe("differs");
      expect(verdict.figure).toContain("Pow had no effect");
      expect(verdict.figure).toContain("A (Pow +0.5) holds");
    }
  });

  it("reports the largest absolute miss and the smallest margin separately", () => {
    const row = renderRowOf(LFO_ROWS, "pow-sign-preserving");
    const verdict = row.judge([synthRender(row.renders[0], 48000)], { rate: 48000 });
    for (const key of ["worstError", "worstIndex", "allowed", "margin", "marginIndex"]) expect(verdict.values).toHaveProperty(`B (Pow −0.5).${key}`);
  });

  it("throws MotionFloorError on still probes", () => {
    const row = renderRowOf(LFO_ROWS, "pow-sign-preserving");
    const spec = row.renders[0];
    const still = new Float32Array(framesOf(spec, 48000)).fill(0.5);
    expect(() => row.judge([synthRender(spec, 48000, { A: still, B: still })], { rate: 48000 })).toThrow(MotionFloorError);
  });
});

describe("pow-sign-preserving at the Saw's zero crossing (48 kHz quantum 240)", () => {
  const row = renderRowOf(LFO_ROWS, "pow-sign-preserving");
  const spec = row.renders[0];
  const rate = 48000;
  /** The stem with every tick read in a quantum ≡ 240 (mod 480) set to `value` */
  const atCrossing = (stem: Float32Array, value: number): Float32Array => {
    const out = stem.slice();
    const grid = { rate, bpm: spec.scene.bpm, startPulse: 0, frames: out.length };
    const pulses = tickPulses(grid);
    pulses.forEach((pulse, i) => {
      const frame = pulseToFrame(grid, pulse);
      if (Math.floor(frame / QUANTUM_FRAMES) % 480 !== 240) return;
      const next = pulseToFrame(grid, pulses[i + 1] ?? pulse + 10);
      out[Math.floor((frame + next) / 2)] = value;
    });
    return out;
  };
  // the engine's turn carries ~1.5e-13 of accumulated f64 error there: raw 3e-13 instead of 0
  const rawError = 3e-13;

  it("holds when B (Pow −0.5) carries the raw value's float error through its steep bend", () => {
    const b = atCrossing(synthStem(spec, "B", rate), 0.5 + 0.4 * bend(rawError, -0.5));
    const verdict = row.judge([synthRender(spec, rate, { B: b })], { rate });
    expect(verdict.status, verdict.figure).toBe("as-claimed");
    expect(verdict.values["B (Pow −0.5).widened"]).toBeGreaterThan(0);
    expect(verdict.values["A (Pow +0.5).widened"]).toBe(0);
    expect(verdict.values["B (Pow −0.5).worstIndex"]).toBe(240);
    expect(verdict.values["B (Pow −0.5).worstError"]).toBeGreaterThan(1e-5);
  });

  it("does not loosen A (Pow +0.5): 1e-5 off at the crossing differs", () => {
    const a = atCrossing(synthStem(spec, "A", rate), 0.5 + 1e-5);
    expect(row.judge([synthRender(spec, rate, { A: a })], { rate }).status).toBe("differs");
  });

  it("still differs on B when the miss is far past the raw value's float error", () => {
    const b = atCrossing(synthStem(spec, "B", rate), 0.5 + 1e-3);
    expect(row.judge([synthRender(spec, rate, { B: b })], { rate }).status).toBe("differs");
  });
});
