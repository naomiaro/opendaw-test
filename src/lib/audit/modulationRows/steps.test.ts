import { describe, expect, it, vi } from "vitest";
import { StepsDirection, StepsModulatorBoxAdapter, type ModulatorBox } from "@opendaw/studio-adapters";
import type { Project } from "@opendaw/studio-core";
import { MotionFloorError } from "../modulationJudges";
import { modGraphIO } from "../modulationGraphIO";
import type { ModRig, ModScene, ProbeKey } from "../modulationScene";
import { rigFixture, standInCopy, standInProject } from "../modulationSceneFixture";
import type { TransportRender } from "../modulationTransport";
import { pulseOfFrame } from "./model";
import { emittedOf, STEP_DIRECTION, stepOrder, stepsModel, stepTicksOf, type StepsModelOptions } from "./stepModel";
import { PATTERN, STEPS_ROWS } from "./steps";
import { RATES, renderOfStems, renderRowOf, synthFromTicks, withScene } from "./testSynth";
import type { ModGraphRow, ModRender } from "./types";

vi.mock("@opendaw/studio-core", async () => ({
  EffectFactories: (await import("../../../../node_modules/@opendaw/studio-core/dist/EffectFactories.js")).EffectFactories,
}));

const IDS = [
  "steps-values", "steps-values-emitted", "steps-rate-is-one-step", "steps-smooth-0-steps", "steps-smooth-1-ramps",
  "steps-smooth-half", "steps-mode-forward", "steps-mode-backward", "steps-mode-ping-pong", "steps-mode-alternate",
  "steps-random-picks-per-position", "steps-random-replays", "steps-polarity-same-shape", "steps-phase",
];

const gridOf = (spec: ModRender, rate: number) => ({ rate, bpm: spec.scene.bpm, startPulse: spec.startPulse ?? 0 });

/** Every probe of `spec` from the Smooth-0 step model, `opts` per probe standing in for a defect */
const synthSteps = (spec: ModRender, rate: number, opts: Partial<Record<ProbeKey, StepsModelOptions>> = {}): TransportRender =>
  synthFromTicks(spec, rate, (probe, ticks) => stepsModel(spec.scene, probe, ticks, gridOf(spec, rate), opts[probe]).map((m) => m.value));

const stepsOf = (scene: ModScene, probe: ProbeKey) => {
  const assignment = scene.assignments.find(({ to }) => "probe" in to && to.probe === probe)!;
  const spec = scene.modulators.find(({ key }) => key === assignment.from)!;
  const value = (order: number) => scene.probeBase[probe]! + assignment.depth * spec.amount! * emittedOf(Math.fround(spec.steps![order]), spec.bipolar!);
  return { spec, value };
};

/** A stem gliding into each forward step over `smooth` of it along `curve` */
const synthGlide = (spec: ModRender, rate: number, smooth: number, curve: (r: number) => number): TransportRender =>
  synthFromTicks(spec, rate, (probe, ticks) => {
    const { spec: steps, value } = stepsOf(spec.scene, probe);
    const n = steps.settings.count as number;
    return stepTicksOf(ticks, gridOf(spec, rate), 240, 0).map(({ index, fraction }) => {
      const p = value(stepOrder(STEP_DIRECTION.forward, index - 1, n)), c = value(stepOrder(STEP_DIRECTION.forward, index, n));
      const r = smooth <= 0 ? 1 : Math.min(1, fraction / smooth);
      return p + (c - p) * curve(r);
    });
  });
const linear = (r: number) => r;
const smoothstep = (r: number) => r * r * (3 - 2 * r);
const hard = () => 1;

/** A Random-mode stem whose step i plays `orderAt(i)` */
const synthOrder = (spec: ModRender, rate: number, orderAt: (index: number) => number): TransportRender =>
  synthFromTicks(spec, rate, (probe, ticks) => {
    const { value } = stepsOf(spec.scene, probe);
    return stepTicksOf(ticks, gridOf(spec, rate), 240, 0).map(({ index }) => value(orderAt(index)));
  });

/** A deterministic shuffle of 0..7 per cycle (a test's own, not the engine's) */
const shuffled = (cycle: number): number[] => {
  const order = [0, 1, 2, 3, 4, 5, 6, 7];
  let state = (cycle + 11) * 2654435761 >>> 0;
  for (let i = order.length - 1; i > 0; i--) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    const j = state % (i + 1);
    [order[i], order[j]] = [order[j], order[i]];
  }
  return order;
};
const perCycle = (index: number) => shuffled(Math.floor(index / 8))[((index % 8) + 8) % 8];
/** With replacement: cycle 0 plays step 3 twice */
const withReplacement = (index: number) => (index === 1 ? perCycle(0) : perCycle(index));

describe("STEPS_ROWS", () => {
  it("lists the spec's rows in order, in the steps family, each quoting the manual or citing source", () => {
    expect(STEPS_ROWS.map((row) => row.id)).toEqual(IDS);
    for (const row of STEPS_ROWS) {
      expect(row.family).toBe("steps");
      expect(row.expected).toBe(row.authority === "manual" ? "as-claimed" : "as-source");
      expect(row.claim).toMatch(row.authority === "manual" ? /^manual §\d+: ".+"/ : /^source: /);
    }
  });

  it("draws a pattern of distinct values", () => {
    expect(new Set(PATTERN).size).toBe(PATTERN.length);
    for (const row of STEPS_ROWS) {
      if (row.kind !== "render") continue;
      for (const render of row.renders) for (const m of render.scene.modulators) if (m.kind === "steps") expect(m.steps).toEqual(PATTERN);
    }
  });
});

describe("the step model's constants and folds", () => {
  it("pins the Modes against StepsDirection", () => {
    expect(STEP_DIRECTION).toEqual({
      forward: StepsDirection.Forward, backward: StepsDirection.Backward, pingPong: StepsDirection.PingPong,
      alternate: StepsDirection.Alternate, random: StepsDirection.Random,
    });
  });

  it("refuses a bounce over fewer than three steps (no row draws one)", () => {
    for (const direction of [STEP_DIRECTION.pingPong, STEP_DIRECTION.alternate]) expect(() => stepOrder(direction, 0, 2)).toThrow(/three steps/);
    expect(stepOrder(STEP_DIRECTION.forward, 3, 2)).toBe(1);
  });

  it("folds Ping-Pong and Alternate as the SDK's StepsModulatorBoxAdapter.passes lists them", () => {
    const project = standInProject();
    for (const direction of [STEP_DIRECTION.forward, STEP_DIRECTION.backward, STEP_DIRECTION.pingPong, STEP_DIRECTION.alternate]) {
      const box = project.editing.modify(() => {
        const made = project.api.modulation.createSteps(`d${direction}`) as ModulatorBox & { count: { setValue(v: number): void }; direction: { setValue(v: number): void } };
        made.count.setValue(8);
        made.direction.setValue(direction);
        return made;
      }).unwrap();
      const adapter = project.api.modulation.adapters().find((candidate) => candidate.box === box) as unknown as StepsModulatorBoxAdapter;
      const fromPasses = adapter.passes.flatMap(({ ascending, from, to }) => {
        const steps = Array.from({ length: to - from }, (_, i) => from + i);
        return ascending ? steps : steps.reverse();
      });
      expect(Array.from({ length: fromPasses.length }, (_, i) => stepOrder(direction, i, 8)), `direction ${direction}`).toEqual(fromPasses);
    }
  });
});

/** Rows judged against the Smooth-0 model: each holds on its model, and differs with the defect it names */
const MODEL_DEFECTS: Record<string, { what: string; renders: (spec: ModRender, rate: number) => TransportRender }> = {
  "steps-values": { what: "a unipolar step read with the centre as zero", renders: (spec, rate) => synthSteps(withScene(spec, (s) => { s.modulators[1].bipolar = true; }), rate) },
  "steps-rate-is-one-step": { what: "the rate the length of the whole pattern", renders: (spec, rate) => synthSteps(spec, rate, { A: { stepPulses: 240 / 8 }, B: { stepPulses: 240 / 5 } }) },
  "steps-smooth-0-steps": { what: "a glide over half of each step", renders: (spec, rate) => synthGlide(spec, rate, 0.5, linear) },
  "steps-mode-forward": { what: "Backward played", renders: (spec, rate) => synthSteps(withScene(spec, (s) => { s.modulators[0].settings.direction = STEP_DIRECTION.backward; }), rate) },
  "steps-mode-backward": { what: "Forward played", renders: (spec, rate) => synthSteps(withScene(spec, (s) => { s.modulators[0].settings.direction = STEP_DIRECTION.forward; }), rate) },
  "steps-mode-ping-pong": { what: "Alternate played", renders: (spec, rate) => synthSteps(withScene(spec, (s) => { s.modulators[0].settings.direction = STEP_DIRECTION.alternate; }), rate) },
  "steps-mode-alternate": { what: "Ping-Pong played", renders: (spec, rate) => synthSteps(withScene(spec, (s) => { s.modulators[0].settings.direction = STEP_DIRECTION.pingPong; }), rate) },
  "steps-phase": { what: "Phase scaled within one step instead of the pattern", renders: (spec, rate) => synthSteps(spec, rate, { A: { phaseSteps: 0.25 } }) },
};

for (const [id, defect] of Object.entries(MODEL_DEFECTS)) {
  describe(id, () => {
    const row = renderRowOf(STEPS_ROWS, id);
    for (const rate of RATES) {
      it(`reads ${row.expected} on its model at ${rate} Hz`, () => {
        const verdict = row.judge(row.renders.map((spec) => synthSteps(spec, rate)), { rate });
        expect(verdict.status, verdict.figure).toBe(row.expected);
      });
      it(`differs with ${defect.what} at ${rate} Hz`, () => {
        const verdict = row.judge(row.renders.map((spec) => defect.renders(spec, rate)), { rate });
        expect(verdict.status, verdict.figure).toBe("differs");
      });
    }
    it("throws MotionFloorError on still probes", () => {
      const still = row.renders.map((spec) => renderOfStems(spec.probes.map(() => new Float32Array(Math.ceil((spec.seconds ?? 1) * 48000)).fill(0.5))));
      expect(() => row.judge(still, { rate: 48000 })).toThrow(MotionFloorError);
    });
  });
}

describe("steps-smooth-1-ramps and steps-smooth-half", () => {
  const cases: [string, number, number][] = [["steps-smooth-1-ramps", 1, 0.5], ["steps-smooth-half", 0.5, 1]];
  for (const [id, smooth, other] of cases) {
    const row = renderRowOf(STEPS_ROWS, id);
    for (const rate of RATES) {
      it(`${id} holds on a linear and on an eased glide over ${smooth} of a step at ${rate} Hz`, () => {
        for (const curve of [linear, smoothstep]) {
          const verdict = row.judge(row.renders.map((spec) => synthGlide(spec, rate, smooth, curve)), { rate });
          expect(verdict.status, verdict.figure).toBe("as-claimed");
        }
      });
      it(`${id} differs on hard steps and on a glide over ${other} of a step at ${rate} Hz`, () => {
        for (const [s, curve] of [[0, hard], [other, linear]] as const) {
          const verdict = row.judge(row.renders.map((spec) => synthGlide(spec, rate, s, curve)), { rate });
          expect(verdict.status, `${s}: ${verdict.figure}`).toBe("differs");
        }
      });
    }
  }
});

describe("steps-random-picks-per-position", () => {
  const row = renderRowOf(STEPS_ROWS, "steps-random-picks-per-position");
  it("renders at least four cycles", () => expect((row.renders[0].seconds ?? 1) * 3840 / 240 / 8).toBeGreaterThanOrEqual(4));
  for (const rate of RATES) {
    it(`holds on a draw with replacement at ${rate} Hz`, () => {
      const verdict = row.judge([synthOrder(row.renders[0], rate, withReplacement)], { rate });
      expect(verdict.status, verdict.figure).toBe("as-claimed");
    });
    it(`differs on a new order every cycle, each step once, at ${rate} Hz`, () => {
      const verdict = row.judge([synthOrder(row.renders[0], rate, perCycle)], { rate });
      expect(verdict.status, verdict.figure).toBe("differs");
    });
    it(`differs on a forward pass every cycle (no draw) at ${rate} Hz`, () => {
      const verdict = row.judge([synthOrder(row.renders[0], rate, (i) => ((i % 8) + 8) % 8)], { rate });
      expect(verdict.status, verdict.figure).toBe("differs");
      expect(verdict.figure).toContain("0 of 6 cycles repeat");
    });
  }
  it("differs on the fixed Modes that repeat steps within eight, and on one drawn order played every cycle", () => {
    const drawn = [3, 1, 3, 6, 0, 7, 5, 5];
    const orders: [string, (i: number) => number][] = [
      ["alternate", (i) => stepOrder(STEP_DIRECTION.alternate, i, 8)],
      ["pingPong", (i) => stepOrder(STEP_DIRECTION.pingPong, i, 8)],
      ["every cycle plays the same order", (i) => drawn[((i % 8) + 8) % 8]],
    ];
    for (const [name, order] of orders) {
      const verdict = row.judge([synthOrder(row.renders[0], 48000, order)], { rate: 48000 });
      expect(verdict.status, `${name}: ${verdict.figure}`).toBe("differs");
      expect(verdict.figure).toContain(name);
    }
  });
  it("differs when a step is not held", () => {
    const spec = row.renders[0];
    const render = synthFromTicks(spec, 48000, (probe, ticks) => {
      const { value } = stepsOf(spec.scene, probe);
      return stepTicksOf(ticks, gridOf(spec, 48000), 240, 0).map(({ index, fraction }) => value(withReplacement(index + (index === 3 && fraction > 0.5 ? 1 : 0))));
    });
    const verdict = row.judge([render], { rate: 48000 });
    expect(verdict.status, verdict.figure).toBe("differs");
    expect(verdict.figure).toContain("not held");
  });
});

describe("steps-random-replays", () => {
  const row = renderRowOf(STEPS_ROWS, "steps-random-replays");
  it("renders twice, the second from a later position", () => {
    expect(row.renders.map((spec) => spec.startPulse ?? 0)).toEqual([0, 3840]);
  });
  for (const rate of RATES) {
    it(`holds when the order is a function of the song position at ${rate} Hz`, () => {
      const verdict = row.judge(row.renders.map((spec) => synthOrder(spec, rate, perCycle)), { rate });
      expect(verdict.status, verdict.figure).toBe("as-claimed");
    });
    it(`differs when the order restarts with the render at ${rate} Hz`, () => {
      const renders = row.renders.map((spec) => synthOrder(spec, rate, (i) => perCycle(i - (spec.startPulse ?? 0) / 240)));
      const verdict = row.judge(renders, { rate });
      expect(verdict.status, verdict.figure).toBe("differs");
    });
  }
});

describe("steps-polarity-same-shape", () => {
  const row = renderRowOf(STEPS_ROWS, "steps-polarity-same-shape");
  for (const rate of RATES) {
    it(`holds on its model at ${rate} Hz`, () => {
      const verdict = row.judge(row.renders.map((spec) => synthSteps(spec, rate)), { rate });
      expect(verdict.status, verdict.figure).toBe("as-claimed");
    });
    it(`differs when the unipolar sequence plays another shape at ${rate} Hz`, () => {
      const renders = row.renders.map((spec) => synthSteps(withScene(spec, (s) => { s.modulators[1].settings.direction = STEP_DIRECTION.backward; }), rate));
      const verdict = row.judge(renders, { rate });
      expect(verdict.status, verdict.figure).toBe("differs");
    });
  }
});

describe("steps-values-emitted", () => {
  const row = STEPS_ROWS.find((candidate) => candidate.id === "steps-values-emitted") as ModGraphRow;
  const io = (rate: number, misread: boolean) => {
    const live = rigFixture();
    return modGraphIO(() => ({ copy: standInCopy(live.project), rig: live.rig }), async (project: Project, _rig: ModRig, probes: readonly ProbeKey[], seconds: number) => {
      // the stand-in's render: each probe from its own Steps adapter's emitted value, the second misread when asked
      const adapters = project.api.modulation.adapters() as unknown as StepsModulatorBoxAdapter[];
      return synthFromTicks({ probes, seconds, scene: { bpm: project.timelineBox.bpm.getValue() } }, rate, (probe, ticks) => {
        const adapter = adapters[probes.indexOf(probe)];
        const base = probe === "A" ? 0.5 : 0.3;
        return ticks.map((tick) => {
          const index = Math.floor(pulseOfFrame({ rate, bpm: 240, startPulse: 0 }, Math.floor(tick.frame / 128) * 128) / 240);
          const stored = adapter.steps[((index % 8) + 8) % 8].getValue();
          const emitted = misread && probe === "B" ? stored * 2 - 1 : adapter.emitted(stored);
          return base + Math.fround(0.4) * emitted;
        });
      });
    }, rate);
  };
  for (const rate of RATES) {
    it(`reads as-source on the adapters' emitted values at ${rate} Hz`, async () => {
      const verdict = await row.check(io(rate, false));
      expect(verdict.status, verdict.figure).toBe("as-source");
    });
    it(`differs when the engine emits another value than the mirror at ${rate} Hz`, async () => {
      const verdict = await row.check(io(rate, true));
      expect(verdict.status, verdict.figure).toBe("differs");
    });
  }
});
