import { describe, expect, it } from "vitest";
import { MotionFloorError } from "../modulationJudges";
import { LFO_SHAPE } from "./model";
import { LFO_ROWS } from "./lfo";
import { describeModelRows, framesOf, renderRowOf, synthRender } from "./testSynth";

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
  it("throws MotionFloorError on still probes", () => {
    const row = renderRowOf(LFO_ROWS, "pow-sign-preserving");
    const spec = row.renders[0];
    const still = new Float32Array(framesOf(spec, 48000)).fill(0.5);
    expect(() => row.judge([synthRender(spec, 48000, { A: still, B: still })], { rate: 48000 })).toThrow(MotionFloorError);
  });
});
