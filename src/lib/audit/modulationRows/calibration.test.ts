import { describe, expect, it } from "vitest";
import type { TransportRender } from "../modulationTransport";
import { MotionFloorError } from "../modulationJudges";
import { MODULATOR_EDGE, pulseToFrame, QUANTUM_FRAMES, quantumStartFrame } from "../modulationGrid";
import { LfoModulatorBoxAdapter, LfoShape } from "@opendaw/studio-adapters";
import { PPQN } from "@opendaw/lib-dsp";
import { CALIBRATION_ROWS, EDGE_SAW, LFO_RATE_ONE_BAR, LFO_SAW_UP, PROBE_REFERENCE_VALUES } from "./calibration";
import { stemOf } from "./read";
import { RATES } from "./testSynth";
import type { ModRow } from "./types";

const rowOf = (id: string): ModRow => {
  const row = CALIBRATION_ROWS.find((candidate) => candidate.id === id);
  if (row === undefined || row.kind !== "render") throw new Error(`no render row ${id}`);
  return row;
};

/** Channels for `probes`, each stem's left and right equal to `values[k]` throughout */
const constantStems = (values: readonly number[], frames: number): TransportRender => ({
  channels: values.flatMap((value) => [new Float32Array(frames).fill(value), new Float32Array(frames).fill(value)]),
  marks: [],
});

describe("probe-reference", () => {
  const row = rowOf("probe-reference");
  const frames = (seconds: number, rate: number) => Math.ceil(seconds * rate);

  it("is a gate row of the calibration family, renders A and B at each stored value", () => {
    expect([row.family, row.authority, row.expected, row.gate]).toEqual(["calibration", "source", "as-source", true]);
    const stored = row.renders.flatMap((render) => render.probes.map((key) => render.scene.probeBase[key]));
    for (const value of PROBE_REFERENCE_VALUES) expect(stored).toContain(value);
    for (const render of row.renders) {
      expect(render.probes).toEqual(["A", "B"]);
      expect(render.scene.modulators).toEqual([]);
    }
  });

  for (const rate of RATES) {
    it(`holds on stems that hold the stored values at ${rate} Hz`, () => {
      const renders = row.renders.map((render) =>
        constantStems(render.probes.map((key) => Math.fround(render.scene.probeBase[key] ?? NaN)), frames(render.seconds ?? 1, rate)));
      expect(row.judge(renders, { rate }).status).toBe("as-source");
    });

    it(`differs when A and B come back swapped at ${rate} Hz`, () => {
      const renders = row.renders.map((render) =>
        constantStems([...render.probes].reverse().map((key) => render.scene.probeBase[key] ?? NaN), frames(render.seconds ?? 1, rate)));
      expect(row.judge(renders, { rate }).status).toBe("differs");
    });

    it(`throws MotionFloorError on zeros (a probe that never ran) at ${rate} Hz`, () => {
      const renders = row.renders.map((render) => constantStems([0, 0], frames(render.seconds ?? 1, rate)));
      expect(() => row.judge(renders, { rate })).toThrow(MotionFloorError);
    });
  }
});

describe("edge-saw", () => {
  const row = rowOf("edge-saw");

  /** A stem that holds, from each tick on, the bipolar Saw ↑ value at `edge` of the tick's quantum */
  const sawStem = (rate: number, edge: "start" | "end"): TransportRender => {
    const render = row.renders[0];
    const spec = { rate, bpm: render.scene.bpm, startPulse: 0, frames: Math.ceil((render.seconds ?? 1) * rate) };
    const framesPerBar = pulseToFrame(spec, 4 * 960);
    const out = new Float32Array(spec.frames);
    for (let pulse = 0; pulseToFrame(spec, pulse) < spec.frames; pulse += 10) {
      const frame = pulseToFrame(spec, pulse);
      const t = quantumStartFrame(frame) + (edge === "end" ? QUANTUM_FRAMES : 0);
      const raw = 2 * ((t / framesPerBar) % 1) - 1;
      out.fill(EDGE_SAW.base + EDGE_SAW.depth * raw, Math.ceil(frame));
    }
    return { channels: [out, out.slice()], marks: [] };
  };

  it("pins Saw ↑ and the one-bar rate against the installed adapter", () => {
    expect(LFO_SAW_UP).toBe(LfoShape.SawUp);
    expect(LfoModulatorBoxAdapter.RatePPQNs[LFO_RATE_ONE_BAR]).toBe(PPQN.Bar);
  });

  it("is a source gate row of the calibration family on probe A", () => {
    expect([row.family, row.authority, row.expected, row.gate, row.renders[0].probes])
      .toEqual(["calibration", "source", "as-source", true, ["A"]]);
  });

  const other = MODULATOR_EDGE === "start" ? "end" : "start";
  for (const rate of [48000, 44100]) {
    it(`holds on a stem built on MODULATOR_EDGE (${MODULATOR_EDGE}) at ${rate} Hz`, () => {
      const verdict = row.judge([sawStem(rate, MODULATOR_EDGE)], { rate });
      expect(verdict.status).toBe("as-source");
      expect(verdict.figure).toContain(`engine matches the ${MODULATOR_EDGE} edge`);
    });
    it(`differs on a stem built on the other edge (${other}) at ${rate} Hz, naming both edges`, () => {
      const verdict = row.judge([sawStem(rate, other)], { rate });
      expect(verdict.status).toBe("differs");
      expect(verdict.figure).toContain(`engine matches the ${other} edge, the judges' model (MODULATOR_EDGE) is ${MODULATOR_EDGE}`);
    });
  }

  it("reads differs when neither edge matches (a saw a whole quantum late on the end edge)", () => {
    const render = sawStem(48000, "end");
    const shifted = new Float32Array(render.channels[0].length);
    shifted.set(render.channels[0].subarray(0, shifted.length - 3 * QUANTUM_FRAMES), 3 * QUANTUM_FRAMES);
    shifted.fill(render.channels[0][0], 0, 3 * QUANTUM_FRAMES);
    expect(row.judge([{ channels: [shifted, shifted.slice()], marks: [] }], { rate: 48000 }).status).toBe("differs");
  });

  it("throws MotionFloorError on a still probe", () => {
    const frames = Math.ceil((row.renders[0].seconds ?? 1) * 48000);
    expect(() => row.judge([constantStems([0.5], frames)], { rate: 48000 })).toThrow(MotionFloorError);
  });
});

describe("stemOf", () => {
  const render: TransportRender = constantStems([0.25, 0.75], 4);
  it("reads probe k's stem from channels 2k / 2k+1 in the order named", () => {
    expect(Array.from(stemOf(render, ["A", "B"], "A"))).toEqual([0.25, 0.25, 0.25, 0.25]);
    expect(Array.from(stemOf(render, ["A", "B"], "B"))).toEqual([0.75, 0.75, 0.75, 0.75]);
  });
  it("throws for a probe not named, a missing stem, or a right channel unlike the left", () => {
    expect(() => stemOf(render, ["A", "B"], "S")).toThrow(/not named/);
    expect(() => stemOf(render, ["A", "B", "INT"], "INT")).toThrow(/channels/);
    const lopsided: TransportRender = { channels: [new Float32Array([1, 1]), new Float32Array([1, 0])], marks: [] };
    expect(() => stemOf(lopsided, ["A"], "A")).toThrow(/right/);
  });
});
