import { describe, expect, it } from "vitest";
import { MotionFloorError } from "../modulationJudges";
import { MOD_FAMILIES } from "./types";
import { EXP_RANGE } from "./model";
import { SUM_ROWS } from "./sum";
import { describeModelRows, framesOf, lfoOf, RATES, renderRowOf, synthRender, synthStem } from "./testSynth";

const SUM_IDS = [
  "offset-around-stored-value", "offset-around-automation", "depths-add", "negative-depth-inverts", "assignment-enable-off",
  "modulator-enable-off", "nothing-contributes-bit-identical", "bipolar-both-ways", "unipolar-only-adds",
  "range-zero-silence-bipolar", "range-zero-silence-unipolar", "range-automated", "clamp-to-unit", "integer-steps",
  "switch-flips", "offset-in-unit-space",
];

describe("SUM_ROWS", () => {
  it("lists the spec's rows in order, in the sum family, each quoting the manual or citing source", () => {
    expect(SUM_ROWS.map((row) => row.id)).toEqual(SUM_IDS);
    for (const row of SUM_ROWS) {
      expect(row.family).toBe("sum");
      expect(MOD_FAMILIES).toContain(row.family);
      expect(row.expected).toBe(row.authority === "manual" ? "as-claimed" : "as-source");
      if (row.authority === "manual") expect(row.claim).toMatch(/^manual §\d+: ".+"/);
      else expect(row.claim).toMatch(/^source: \S+:\d+/);
    }
  });
});

describeModelRows(SUM_ROWS, {
  "offset-around-stored-value": (scene) => { scene.probeBase.A = 0.35; },
  "offset-around-automation": (scene) => { scene.lanes = []; },
  "depths-add": (scene) => { scene.assignments = scene.assignments.slice(0, 1); },
  "negative-depth-inverts": (scene) => { scene.assignments[1].depth = -scene.assignments[1].depth; },
  "assignment-enable-off": (scene, i) => { if (i === 0) scene.assignments[0].enabled = true; },
  "modulator-enable-off": (scene, i) => { if (i === 0) scene.modulators[0].enabled = true; },
  "bipolar-both-ways": (scene) => { scene.modulators[0].bipolar = false; },
  "unipolar-only-adds": (scene) => { scene.modulators[0].bipolar = true; },
  "range-zero-silence-bipolar": (scene, i) => { if (i === 0) scene.modulators[0].amount = 0.5; },
  "range-zero-silence-unipolar": (scene, i) => { if (i === 0) scene.modulators[0].amount = 0.5; },
  "range-automated": (scene) => { scene.lanes = []; },
  "clamp-to-unit": (scene) => { scene.assignments[0].depth = 0.7; },
  "integer-steps": (scene) => { scene.probeBase.INT = 4 / 7; },
  "switch-flips": (scene) => { scene.assignments[0].depth = 0.8; },
  "offset-in-unit-space": (scene) => { lfoOf(scene, scene.modulators[0].key).settings.phase = 0.1; },
});

describe("negative-depth-inverts", () => {
  it("throws MotionFloorError on still probes", () => {
    const row = renderRowOf(SUM_ROWS, "negative-depth-inverts");
    const still = row.renders.map((spec) => ({ channels: spec.probes.flatMap(() => [new Float32Array(framesOf(spec, 48000)).fill(0.5), new Float32Array(framesOf(spec, 48000)).fill(0.5)]), marks: [] }));
    expect(() => row.judge(still, { rate: 48000 })).toThrow(MotionFloorError);
  });
});

describe("offset-in-unit-space", () => {
  const row = renderRowOf(SUM_ROWS, "offset-in-unit-space");
  for (const rate of RATES) {
    it(`differs when the offset is linear in the parameter's value instead (10..1000 Hz) at ${rate} Hz`, () => {
      const spec = row.renders[0];
      const unitStem = synthStem(spec, "EXP", rate);
      // the same modulation applied linearly in Hz: value = min + unit × (max − min)
      const linear = unitStem.map((value) => {
        const unit = Math.log(value / EXP_RANGE.min) / Math.log(EXP_RANGE.max / EXP_RANGE.min);
        return EXP_RANGE.min + unit * (EXP_RANGE.max - EXP_RANGE.min);
      });
      expect(row.judge([synthRender(spec, rate, { EXP: linear })], { rate }).status).toBe("differs");
    });
  }
});

describe("nothing-contributes-bit-identical", () => {
  const row = renderRowOf(SUM_ROWS, "nothing-contributes-bit-identical");
  const labels = row.renders.map((spec) => spec.label);

  it("renders S with no assignment, an assignment disabled, and one enabled", () => {
    expect(row.renders.map((spec) => spec.probes)).toEqual([["S"], ["S"], ["S"]]);
    expect(row.renders[0].scene.assignments).toEqual([]);
    expect(row.renders[1].scene.assignments.map((a) => a.enabled)).toEqual([false]);
    expect(row.renders[2].scene.assignments.map((a) => a.enabled ?? true)).toEqual([true]);
    expect(labels.length).toBe(3);
  });

  const stems = (rate: number, disabled: (stem: Float32Array) => void) => {
    const frames = framesOf(row.renders[0], rate);
    const none = new Float32Array(frames).fill(0.07);
    const off = none.slice();
    disabled(off);
    const on = Float32Array.from({ length: frames }, (_, i) => 0.07 + 0.05 * Math.sin(i / 500));
    return [none, off, on].map((stem, i) => synthRender(row.renders[i], rate, { S: stem }));
  };

  for (const rate of RATES) {
    it(`holds when the disabled render is bit-identical to no assignment at ${rate} Hz`, () => {
      expect(row.judge(stems(rate, () => {}), { rate }).status).toBe("as-source");
    });
    it(`differs on one float ulp, and on −0 against +0, at ${rate} Hz`, () => {
      expect(row.judge(stems(rate, (stem) => { stem[100] = Math.fround(0.07 + 2 ** -27); }), { rate }).status).toBe("differs");
      const zeros = stems(rate, (stem) => { stem[5] = -0; });
      zeros[0].channels[0][5] = 0;
      zeros[0].channels[1][5] = 0;
      zeros[1].channels[1][5] = -0;
      expect(row.judge(zeros, { rate }).status).toBe("differs");
    });
  }

  for (const rate of RATES) {
    it(`errors when no assignment and the disabled one are both silent at ${rate} Hz (the floor)`, () => {
      const frames = framesOf(row.renders[0], rate);
      const silent = new Float32Array(frames);
      const on = Float32Array.from({ length: frames }, (_, i) => 0.05 * Math.sin(i / 500));
      const rendered = [silent, silent.slice(), on].map((stem, i) => synthRender(row.renders[i], rate, { S: stem }));
      expect(() => row.judge(rendered, { rate })).toThrow(/at or below the floor/);
    });
  }

  it("throws MotionFloorError when the enabled assignment does not move S (the path is not proven)", () => {
    const rendered = stems(48000, () => {});
    rendered[2] = rendered[0];
    expect(() => row.judge(rendered, { rate: 48000 })).toThrow(MotionFloorError);
  });
});
