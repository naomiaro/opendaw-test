import { describe, expect, it } from "vitest";
import { MotionFloorError } from "../modulationJudges";
import { latencyFrames } from "../modulationProbeScripts";
import { modelTicks } from "./model";
import { PDC_ROWS } from "./pdc";
import { RATES, renderOfStems, renderRowOf, synthFromTicks } from "./testSynth";
import type { ModRender } from "./types";

/** Every probe on the model, each read `shift[probe]` frames later than its tick (a lead when positive) */
const synth = (spec: ModRender, rate: number, shift: Partial<Record<"A" | "B", number>> = {}) =>
  synthFromTicks(spec, rate, (probe, ticks) => {
    const by = shift[probe as "A" | "B"] ?? 0;
    return modelTicks(spec.scene, probe as "A" | "B", ticks.map((tick) => ({ ...tick, frame: tick.frame + by })),
      { rate, bpm: spec.scene.bpm, startPulse: 0 }).map((m) => m.value);
  });

describe("PDC_ROWS", () => {
  const row = renderRowOf(PDC_ROWS, "modulation-follows-delayed-audio");
  const [spec] = row.renders;

  it("is one source row in the pdc family: A behind the latent device, B ahead of it", () => {
    expect(PDC_ROWS.map((candidate) => candidate.id)).toEqual(["modulation-follows-delayed-audio"]);
    expect([row.family, row.authority, row.expected]).toEqual(["pdc", "source", "as-source"]);
    expect(row.claim).toMatch(/^source: /);
    expect(spec.scene.latency).toEqual([{ probe: "A", at: "before" }, { probe: "B", at: "after" }]);
  });

  it("names latencies of whole quanta at 48 kHz and not at 44.1 kHz", () => {
    expect(latencyFrames(48000) % 128).toBe(0);
    expect(latencyFrames(44100) % 128).not.toBe(0);
  });

  for (const rate of RATES) {
    it(`reads as-source when both probes sit on the model at ${rate} Hz`, () => {
      const verdict = row.judge([synth(spec, rate)], { rate });
      expect(verdict.status, verdict.figure).toBe("as-source");
    });
    it(`differs when A's modulation runs ahead of its delayed audio by the latency at ${rate} Hz`, () => {
      const verdict = row.judge([synth(spec, rate, { A: latencyFrames(rate) })], { rate });
      expect(verdict.status, verdict.figure).toBe("differs");
    });
    it(`differs when B's delay is not compensated (B late by the latency) at ${rate} Hz`, () => {
      const verdict = row.judge([synth(spec, rate, { B: -latencyFrames(rate) })], { rate });
      expect(verdict.status, verdict.figure).toBe("differs");
    });
  }

  it("judges A exactly at both rates: one quantum off differs, the latency whole quanta or not", () => {
    for (const rate of RATES) {
      expect(row.judge([synth(spec, rate, { A: 128 })], { rate }).status, `${rate}`).toBe("differs");
      expect(row.judge([synth(spec, rate, { A: -128 })], { rate }).status, `${rate}`).toBe("differs");
    }
  });

  it("throws MotionFloorError on still probes", () => {
    const frames = Math.ceil((spec.seconds ?? 1) * 48000);
    expect(() => row.judge([renderOfStems([new Float32Array(frames).fill(0.5), new Float32Array(frames).fill(0.5)])], { rate: 48000 }))
      .toThrow(MotionFloorError);
  });
});
