import { describe, expect, it, vi } from "vitest";
import { MotionFloorError } from "../modulationJudges";
import { modGraphIO } from "../modulationGraphIO";
import { rigFixture, standInCopy } from "../modulationSceneFixture";
import type { TransportRender } from "../modulationTransport";
import { DEPTH_ROWS } from "./depth";
import { laneValueAt, lfoRaw, LFO_SHAPE } from "./model";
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
  }, () => Promise.reject(new Error("no renders in Node")));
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
  const lane = row.renders[0].scene.lanes![0].points;
  const depthAt = (pulse: number) => 2 * laneValueAt(lane, pulse) - 1;
  const synth = (rate: number, depth: (pulse: number) => number): TransportRender =>
    renderOfStems([synthFromPulse(rate, 240, frames(1, rate), (pulse) => 0.5 + depth(pulse) * sine(pulse / 960))]);
  for (const rate of RATES) {
    it(`reads as-claimed when the reach follows the lane, at ${rate} Hz`, () => {
      const verdict = row.judge([synth(rate, depthAt)], { rate });
      expect(verdict.status, verdict.figure).toBe("as-claimed");
    });
    it(`differs when the lane is ignored (the stored depth), and when A holds still, at ${rate} Hz`, () => {
      expect(row.judge([synth(rate, () => 0.4)], { rate }).status).toBe("differs");
      expect(row.judge([synth(rate, () => 0)], { rate }).status).toBe("differs");
    });
  }
  it("ramps the depth up from zero, the stored depth elsewhere", () => {
    expect(depthAt(0)).toBe(0);
    expect(depthAt(3840)).toBeCloseTo(0.4, 6);
    expect(row.renders[0].scene.assignments[0].depth).not.toBeCloseTo(depthAt(0), 3);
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
  const synth = (rate: number, turn: (pulse: number) => number) =>
    renderOfStems([synthFromPulse(rate, 240, frames(2, rate), (pulse) => 0.5 + 0.4 * sine(turn(pulse)))]);
  for (const rate of RATES) {
    it(`reads as-claimed when the period halves at the lane's step, at ${rate} Hz`, () => {
      const verdict = row.judge([synth(rate, (p) => (p < 3840 ? p / 960 : 4 + (p - 3840) / 480))], { rate });
      expect(verdict.status, verdict.figure).toBe("as-claimed");
    });
    it(`differs when the automation is ignored, at ${rate} Hz`, () => {
      expect(row.judge([synth(rate, (p) => p / 960)], { rate }).status).toBe("differs");
    });
  }
  it("steps the lane from 1/4 (index 6) to 1/8 (index 8) as rateSync's linearInteger(0, 12) unit values", () => {
    const points = row.renders[0].scene.lanes![0].points;
    expect(points.map((p) => Math.round(Math.fround(p.value) * 12))).toEqual([6, 8]);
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
