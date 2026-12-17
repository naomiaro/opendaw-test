import { describe, expect, it } from "vitest";
import { MotionFloorError } from "../modulationJudges";
import type { ModScene, ProbeKey } from "../modulationScene";
import type { TransportRender } from "../modulationTransport";
import { CONTROL_ROWS } from "./control";
import { LFO_SHAPE, RATE } from "./model";
import { STEP_DIRECTION, stepsModel } from "./stepModel";
import { framesOf, lfoOf, marksOf, RATES, renderOfStems, renderRowOf, synthFromTicks, synthRender, withScene } from "./testSynth";
import { MACRO, macroHeldValue } from "./transport";
import type { ModRender } from "./types";

const IDS = [
  "control-wrong-period", "control-wrong-sign", "control-wrong-landmark", "control-different-seed-identical",
  "control-still-probe-moving", "control-depth-zero-enabled", "control-steps-order-wrong",
];

const holdsOf = (authority: "manual" | "source") => (authority === "manual" ? "as-claimed" : "as-source");

describe("CONTROL_ROWS", () => {
  it("lists the controls in order, each in the control family expecting differs and naming what it broke", () => {
    expect(CONTROL_ROWS.map((row) => row.id)).toEqual(IDS);
    for (const row of CONTROL_ROWS) {
      expect(row.family).toBe("control");
      expect(row.expected).toBe("differs");
      expect(row.claim).toMatch(/^control: .+ must read differs/);
    }
  });
});

/**
 * Each LFO control at both rates: the render synthesised from its own scene reads differs (the control holds), and a
 * render synthesised from the broken expectation reads the claim's status (the reader fails only on the break)
 */
const lfoControls: Record<string, { broken: (scene: ModScene) => void; figure: RegExp }> = {
  "control-wrong-period": { broken: (scene) => { lfoOf(scene, "lfo").settings.rateSync = RATE.eighth; }, figure: /rendered at Sync 1\/4, judged against Sync 1\/8/ },
  "control-wrong-sign": { broken: (scene) => { scene.assignments[1].depth = -scene.assignments[1].depth; }, figure: /B rendered at depth \+0\.3, judged as the −0\.3 mirror/ },
  "control-wrong-landmark": { broken: (scene) => { lfoOf(scene, "lfo").settings.phase = 0.25; }, figure: /rendered at Phase 0 .*judged as starting at its peak/ },
};

for (const [id, { broken, figure }] of Object.entries(lfoControls)) {
  describe(id, () => {
    const row = renderRowOf(CONTROL_ROWS, id);
    for (const rate of RATES) {
      it(`reads differs on its own render at ${rate} Hz, naming the break`, () => {
        const verdict = row.judge(row.renders.map((spec) => synthRender(spec, rate)), { rate });
        expect(verdict.status, verdict.figure).toBe("differs");
        expect(verdict.figure).toMatch(figure);
      });
      it(`reads the claim's status on a render of the broken expectation at ${rate} Hz`, () => {
        const verdict = row.judge(row.renders.map((spec) => synthRender(withScene(spec, broken), rate)), { rate });
        expect(verdict.status, verdict.figure).toBe(holdsOf(row.authority));
      });
    }
  });
}

/** A piecewise-constant stem per probe: step k of `stepPulses` holds `valueOf(probe, k)` */
const stepped = (spec: ModRender, rate: number, stepPulses: number, valueOf: (probe: ProbeKey, step: number) => number): TransportRender =>
  synthFromTicks(spec, rate, (probe, ticks) => ticks.map((tick) => valueOf(probe, Math.floor(tick.pulse / stepPulses))));

describe("control-different-seed-identical", () => {
  const row = renderRowOf(CONTROL_ROWS, "control-different-seed-identical");
  const draw = (seed: number, k: number) => 0.5 + 0.4 * Math.sin(seed * 12.9898 + k * 78.233);
  it("renders two Random modulators of different seeds on A and B", () => {
    const [a, b] = row.renders[0].scene.modulators;
    expect(row.renders[0].probes).toEqual(["A", "B"]);
    expect([a.kind, b.kind]).toEqual(["random", "random"]);
    expect(a.settings.seed).not.toBe(b.settings.seed);
  });
  for (const rate of RATES) {
    it(`reads differs when the seeds draw differently at ${rate} Hz`, () => {
      const verdict = row.judge([stepped(row.renders[0], rate, 240, (probe, k) => draw(probe === "A" ? 1 : 2, k))], { rate });
      expect(verdict.status, verdict.figure).toBe("differs");
      expect(verdict.figure).toMatch(/seeds 4242 and 4243 judged as one seed/);
    });
    it(`reads the claim's status when both probes draw alike at ${rate} Hz`, () => {
      const verdict = row.judge([stepped(row.renders[0], rate, 240, (_, k) => draw(1, k))], { rate });
      expect(verdict.status, verdict.figure).toBe(holdsOf(row.authority));
    });
  }
});

describe("control-still-probe-moving", () => {
  const row = renderRowOf(CONTROL_ROWS, "control-still-probe-moving");
  const spec = row.renders[0];
  /** A moving before the stop; after it, `after(frame)` (a script render's frames are the same at either rate) */
  const render = (after: (frame: number) => number): TransportRender => {
    const marks = marksOf(spec);
    const stop = marks.find((mark) => mark.op === "stop")!.frame;
    const frames = spec.script!.reduce((sum, step) => sum + (step.op === "step" ? step.frames : 0), 0);
    const stem = Float32Array.from({ length: frames }, (_, i) => (i < stop ? 0.3 + 0.2 * Math.sin(i / 300) : after(i)));
    return renderOfStems([stem], marks);
  };
  it("is macro-holds-while-stopped's script with an LFO added on A", () => {
    expect(spec.script).toEqual(MACRO.script);
    expect(spec.scene.modulators.map((m) => m.kind)).toEqual(["macro", "lfo"]);
  });
  for (const rate of RATES) {
    it(`reads differs when A moves after the stop at ${rate} Hz`, () => {
      const verdict = row.judge([render((i) => macroHeldValue() + 0.1 * Math.sin(i / 300))], { rate });
      expect(verdict.status, verdict.figure).toBe("differs");
      expect(verdict.figure).toMatch(/moved by an LFO that runs while stopped, judged still/);
    });
    it(`reads the claim's status when A holds the stopped position's value after the stop at ${rate} Hz`, () => {
      const verdict = row.judge([render(() => Math.fround(macroHeldValue()))], { rate });
      expect(verdict.status, verdict.figure).toBe(holdsOf(row.authority));
    });
    it(`refuses a probe that did not move before the stop at ${rate} Hz`, () => {
      const still = render(() => 0.3);
      still.channels.forEach((channel) => channel.fill(0.3));
      expect(() => row.judge([still], { rate })).toThrow(MotionFloorError);
    });
  }
});

describe("control-depth-zero-enabled", () => {
  const row = renderRowOf(CONTROL_ROWS, "control-depth-zero-enabled");
  it("renders S with no assignment, an enabled assignment at depth 0, and one at depth 0.25", () => {
    expect(row.renders.map((spec) => spec.probes)).toEqual([["S"], ["S"], ["S"]]);
    expect(row.renders[0].scene.assignments).toEqual([]);
    expect(row.renders[1].scene.assignments.map((a) => [a.enabled ?? true, a.depth])).toEqual([[true, 0]]);
    expect(row.renders[2].scene.assignments.map((a) => [a.enabled ?? true, a.depth])).toEqual([[true, 0.25]]);
  });
  const stems = (rate: number, depthZero: (none: Float32Array) => Float32Array, moving?: Float32Array) => {
    const frames = framesOf(row.renders[0], rate);
    const none = new Float32Array(frames).fill(0.07);
    const on = moving ?? Float32Array.from({ length: frames }, (_, i) => 0.07 + 0.05 * Math.sin(i / 500));
    return [none, depthZero(none), on].map((stem, i) => synthRender(row.renders[i], rate, { S: stem }));
  };
  for (const rate of RATES) {
    it(`reads differs and reports depth 0 bit-identical to no assignment at ${rate} Hz`, () => {
      const verdict = row.judge(stems(rate, (none) => none.slice()), { rate });
      expect(verdict.status, verdict.figure).toBe("differs");
      expect(verdict.values.depthZeroBitIdentical).toBe(1);
      expect(verdict.figure).toMatch(/depth 0 enabled judged as moving like depth 0\.25/);
      expect(verdict.figure).toMatch(/depth 0 enabled against no assignment: .*bit-identical/);
    });
    it(`reports a depth-0 render that is not bit-identical to no assignment at ${rate} Hz`, () => {
      const verdict = row.judge(stems(rate, (none) => { const shifted = none.slice(); shifted[7] = Math.fround(0.07 + 2 ** -26); return shifted; }), { rate });
      expect(verdict.status, verdict.figure).toBe("differs");
      expect(verdict.values.depthZeroBitIdentical).toBe(0);
      expect(verdict.figure).toMatch(/first difference at index 7/);
    });
    it(`reads the claim's status when the depth-0 render moves like the depth-0.25 one at ${rate} Hz`, () => {
      const frames = framesOf(row.renders[0], rate);
      const moving = Float32Array.from({ length: frames }, (_, i) => 0.07 + 0.05 * Math.sin(i / 500));
      const verdict = row.judge(stems(rate, () => moving.slice(), moving), { rate });
      expect(verdict.status, verdict.figure).toBe(holdsOf(row.authority));
    });
    it(`refuses a depth-0.25 render that did not move at ${rate} Hz`, () => {
      const frames = framesOf(row.renders[0], rate);
      expect(() => row.judge(stems(rate, (none) => none.slice(), new Float32Array(frames).fill(0.07)), { rate })).toThrow(MotionFloorError);
    });
  }
});

describe("control-steps-order-wrong", () => {
  const row = renderRowOf(CONTROL_ROWS, "control-steps-order-wrong");
  const gridOf = (spec: ModRender, rate: number) => ({ rate, bpm: spec.scene.bpm, startPulse: spec.startPulse ?? 0 });
  const synthSteps = (spec: ModRender, rate: number) =>
    synthFromTicks(spec, rate, (probe, ticks) => stepsModel(spec.scene, probe, ticks, gridOf(spec, rate)).map((m) => m.value));
  const backward = (scene: ModScene) => { lfoOf(scene, "steps").settings.direction = STEP_DIRECTION.backward; };
  it("renders Forward", () => {
    expect(lfoOf(row.renders[0].scene, "steps").settings.direction).toBe(STEP_DIRECTION.forward);
  });
  for (const rate of RATES) {
    it(`reads differs on the Forward render at ${rate} Hz, naming the break`, () => {
      const verdict = row.judge(row.renders.map((spec) => synthSteps(spec, rate)), { rate });
      expect(verdict.status, verdict.figure).toBe("differs");
      expect(verdict.figure).toMatch(/rendered Forward, judged as Backward/);
    });
    it(`reads the claim's status on a Backward render at ${rate} Hz`, () => {
      const verdict = row.judge(row.renders.map((spec) => synthSteps(withScene(spec, backward), rate)), { rate });
      expect(verdict.status, verdict.figure).toBe(holdsOf(row.authority));
    });
  }
});

it("uses a shape the landmark control states", () => {
  expect(lfoOf(renderRowOf(CONTROL_ROWS, "control-wrong-landmark").renders[0].scene, "lfo").settings.shape).toBe(LFO_SHAPE.sine);
});
