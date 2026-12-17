import { describe, expect, it, vi } from "vitest";
import { MotionFloorError } from "../modulationJudges";
import { modGraphIO } from "../modulationGraphIO";
import { rigFixture, standInCopy } from "../modulationSceneFixture";
import type { TransportRender } from "../modulationTransport";
import { cycleAt, DEPTH_ROWS, depthModel, depthOfLane, quantumPulseOf, RATE_SECONDS, RATE_STEP, rateModel } from "./depth";
import { lfoRaw, LFO_SHAPE } from "./model";
import type { TickReading } from "../modulationGrid";
import { RATES, renderOfStems, renderRowOf, synthFromPulse } from "./testSynth";
import type { ModGraphIO, ModGraphRow } from "./types";

// The package index reaches for AudioWorkletNode: the scene module gets the factories from their own file
vi.mock("@opendaw/studio-core", async () => ({
  EffectFactories: (await import("../../../../node_modules/@opendaw/studio-core/dist/EffectFactories.js")).EffectFactories,
}));

const IDS = ["depth-automated", "depth-modulated", "modulator-param-not-modulatable", "modulator-param-automated", "pattern-controls-carry-no-lane"];

const sine = (turn: number) => lfoRaw(LFO_SHAPE.sine, turn);
const frames = (seconds: number, rate: number) => Math.round(seconds * rate);
const graphRowOf = (id: string): ModGraphRow => {
  const row = DEPTH_ROWS.find((candidate) => candidate.id === id);
  if (row === undefined || row.kind !== "graph") throw new Error(`no graph row ${id}`);
  return row;
};

/** Graph IO over stand-in copies of one live stand-in; renders are not available in Node */
function nodeIO() {
  const live = rigFixture();
  const copies: ReturnType<typeof standInCopy>[] = [];
  const io = modGraphIO(() => {
    const copy = standInCopy(live.project);
    copies.push(copy);
    return { copy, rig: live.rig };
  }, () => Promise.reject(new Error("no renders in Node")), 48000);
  return { live, copies, io };
}

describe("DEPTH_ROWS", () => {
  it("lists the rows in order, in the depth family, each quoting the manual or citing source", () => {
    expect(DEPTH_ROWS.map((row) => row.id)).toEqual(IDS);
    for (const row of DEPTH_ROWS) {
      expect(row.family).toBe("depth");
      expect(row.expected).toBe(row.authority === "manual" ? "as-claimed" : "as-source");
      if (row.authority === "manual") expect(row.claim).toMatch(/^manual §\d+: ".+"/);
      else expect(row.claim).toMatch(/^source: \S+:\d+/);
    }
  });
});

describe("depth-automated", () => {
  const row = renderRowOf(DEPTH_ROWS, "depth-automated");
  const synth = (rate: number, value: (tick: TickReading) => number): TransportRender =>
    renderOfStems([synthFromPulse(rate, 240, frames(1, rate), (pulse, frame) => value({ pulse, frame, value: 0 }))]);
  for (const rate of RATES) {
    it(`reads as-claimed on its model (depth at the tick, sine at the quantum's start), at ${rate} Hz`, () => {
      const verdict = row.judge([synth(rate, (tick) => depthModel(tick, rate))], { rate });
      expect(verdict.status, verdict.figure).toBe("as-claimed");
    });
    it(`differs with the depth read at the quantum's start, with the lane ignored, at ${rate} Hz`, () => {
      const atQuantum = row.judge([synth(rate, (tick) => depthModel(tick, rate, (t) => depthOfLane(quantumPulseOf(t, rate))))], { rate });
      expect(atQuantum.status, atQuantum.figure).toBe("differs");
      expect(row.judge([synth(rate, (tick) => depthModel(tick, rate, () => 0.4))], { rate }).status).toBe("differs");
    });
  }
  it("throws MotionFloorError when A holds still", () => {
    expect(() => row.judge([synth(48000, () => 0.5)], { rate: 48000 })).toThrow(MotionFloorError);
  });
  it("ramps the depth up from zero, the stored depth elsewhere", () => {
    expect(depthOfLane(0)).toBe(0);
    expect(depthOfLane(3840)).toBeCloseTo(0.4, 6);
    expect(row.renders[0].scene.assignments[0].depth).not.toBeCloseTo(depthOfLane(0), 3);
  });
});

describe("depth-modulated", () => {
  const row = renderRowOf(DEPTH_ROWS, "depth-modulated");
  const synth = (rate: number, a: (pulse: number) => number, b: (pulse: number) => number = (pulse) => 0.5 + 0.3 * sine(pulse / 240)) =>
    renderOfStems([synthFromPulse(rate, 240, frames(1, rate), a), synthFromPulse(rate, 240, frames(1, rate), b)]);
  const opens = (pulse: number) => 0.5 + 0.4 * sine(pulse / 3840) * sine(pulse / 240);
  for (const rate of RATES) {
    it(`reads as-claimed when the slow LFO opens and closes the reach, at ${rate} Hz`, () => {
      const verdict = row.judge([synth(rate, opens)], { rate });
      expect(verdict.status, verdict.figure).toBe("as-claimed");
    });
    it(`differs when the depth is not modulated, when A holds, and when the driver's sign is lost, at ${rate} Hz`, () => {
      expect(row.judge([synth(rate, (pulse) => 0.5 + 0.2 * sine(pulse / 240))], { rate }).status).toBe("differs");
      expect(row.judge([synth(rate, () => 0.5)], { rate }).status).toBe("differs");
      expect(row.judge([synth(rate, (pulse) => 0.5 + 0.4 * Math.abs(sine(pulse / 3840)) * sine(pulse / 240))], { rate }).status).toBe("differs");
    });
  }
  it("throws MotionFloorError when B, the fast LFO at a fixed depth, does not move", () => {
    expect(() => row.judge([synth(48000, opens, () => 0.5)], { rate: 48000 })).toThrow(MotionFloorError);
  });
  it("stores the depth-modulated assignment at depth 0 (the driver's neutral reaches nowhere)", () => {
    expect(row.renders[0].scene.assignments.find((a) => a.key === "fa")!.depth).toBe(0);
  });
});

describe("modulator-param-automated", () => {
  const row = renderRowOf(DEPTH_ROWS, "modulator-param-automated");
  const synth = (rate: number, value: (tick: TickReading) => number) =>
    renderOfStems([synthFromPulse(rate, 240, frames(RATE_SECONDS, rate), (pulse, frame) => value({ pulse, frame, value: 0 }))]);
  const atQuantumStart = (tick: TickReading, rate: number) => Math.floor(tick.frame / 128) * 128 * 240 * 960 / (60 * rate);
  for (const rate of RATES) {
    it(`reads as-claimed on the phase integrated per quantum, at ${rate} Hz`, () => {
      const verdict = row.judge([synth(rate, (tick) => rateModel(tick, rate))], { rate });
      expect(verdict.status, verdict.figure).toBe("as-claimed");
    });
    it(`differs on the continuous integral (the step taken mid-quantum), and with the lane ignored, at ${rate} Hz`, () => {
      const continuous = (tick: TickReading) => {
        const p = atQuantumStart(tick, rate);
        return 0.5 + 0.4 * sine(p <= RATE_STEP ? p / 960 : RATE_STEP / 960 + (p - RATE_STEP) / 480);
      };
      const verdict = row.judge([synth(rate, continuous)], { rate });
      expect(verdict.status, verdict.figure).toBe("differs");
      expect(row.judge([synth(rate, (tick) => 0.5 + 0.4 * sine(atQuantumStart(tick, rate) / 960))], { rate }).status).toBe("differs");
    });
  }
  for (const rate of RATES) {
    it(`differs when the quantum holding the step advances at the new rate already, at ${rate} Hz`, () => {
      const quantumPulses = 128 * 240 * 960 / (60 * rate);
      const early = (tick: TickReading) => {
        let turn = 0;
        for (let k = 0; k < Math.floor(tick.frame / 128); k++) turn += quantumPulses / cycleAt((k + 1) * quantumPulses);
        return 0.5 + 0.4 * sine(turn);
      };
      expect(row.judge([synth(rate, early)], { rate }).status).toBe("differs");
    });
  }
  it("puts the step inside a quantum at both rates and steps the lane 6 → 8 as linearInteger(0, 12)", () => {
    for (const rate of RATES) expect((RATE_STEP * 60 * rate / (240 * 960)) % 128).not.toBe(0);
    expect(row.renders[0].scene.lanes![0].points.map((p) => Math.round(Math.fround(p.value) * 12))).toEqual([6, 8]);
    expect([cycleAt(0), cycleAt(RATE_STEP)]).toEqual([960, 480]);
  });
});

describe("graph rows on a Node box graph", () => {
  for (const id of ["modulator-param-not-modulatable", "pattern-controls-carry-no-lane"]) {
    it(`${id} reads as-claimed against the installed schema, every copy terminated, the live graph untouched`, async () => {
      const { live, copies, io } = nodeIO();
      const before = live.project.boxGraph.boxes().length;
      const verdict = await graphRowOf(id).check(io);
      expect(verdict.status, verdict.figure).toBe("as-claimed");
      expect(copies.length).toBeGreaterThan(1);
      for (const copy of copies) expect(copy.terminated).toBe(1);
      expect(live.project.boxGraph.boxes().length).toBe(before);
      expect(live.project.api.modulation.adapters().length).toBe(0);
    });

    it(`${id} differs when every edit is accepted`, async () => {
      const { io } = nodeIO();
      const accepting: ModGraphIO = { ...io, withScene: async (_scene, use) => use(undefined as never, undefined as never, undefined as never) };
      expect((await graphRowOf(id).check(accepting)).status).toBe("differs");
    });

    it(`${id} differs when every edit is refused by the schema`, async () => {
      const refusing: ModGraphIO = {
        ...nodeIO().io,
        withScene: () => Promise.reject(new Error("9 does not satisfy any of the allowed types ().")),
      };
      expect((await graphRowOf(id).check(refusing)).status).toBe("differs");
    });

    it(`${id} errors on a throw that is not the schema's refusal`, async () => {
      const broken: ModGraphIO = { ...nodeIO().io, withScene: () => Promise.reject(new Error("harness broke")) };
      await expect(graphRowOf(id).check(broken)).rejects.toThrow(/harness broke/);
    });
  }
});
