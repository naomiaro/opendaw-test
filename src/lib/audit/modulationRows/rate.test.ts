import { describe, expect, it } from "vitest";
import { QUANTUM_FRAMES } from "../modulationGrid";
import { RATE } from "./model";
import { RATE_ROWS } from "./rate";
import { describeModelRows, RATES, renderRowOf } from "./testSynth";

const RATE_IDS = ["sync-rate-period", "sync-off-stops", "free-rate-hz", "sync-and-free-add", "phase-offsets-start", "render-start-anchors"];

describe("RATE_ROWS", () => {
  it("lists the spec's rows in order, in the rate family, each quoting the manual or citing source", () => {
    expect(RATE_ROWS.map((row) => row.id)).toEqual(RATE_IDS);
    for (const row of RATE_ROWS) {
      expect(row.family).toBe("rate");
      expect(row.expected).toBe(row.authority === "manual" ? "as-claimed" : "as-source");
      if (row.authority === "manual") expect(row.claim).toMatch(/^manual §\d+: ".+"/);
      else expect(row.claim).toMatch(/^source: \S+:\d+/);
    }
  });

  it("samples 1 bar, 1/4 and 1/16 at 240 bpm or more for sync-rate-period", () => {
    const row = renderRowOf(RATE_ROWS, "sync-rate-period");
    expect(row.renders.map((spec) => spec.scene.modulators[0].settings.rateSync)).toEqual([RATE.oneBar, RATE.quarter, RATE.sixteenth]);
    for (const spec of row.renders) expect(spec.scene.bpm).toBeGreaterThanOrEqual(240);
  });

  it("runs free-rate-hz at 2 Hz, Sync Off, under 90 and 150 bpm", () => {
    const row = renderRowOf(RATE_ROWS, "free-rate-hz");
    expect(row.renders.map((spec) => spec.scene.bpm)).toEqual([90, 150]);
    for (const spec of row.renders) expect(spec.scene.modulators[0].settings).toMatchObject({ rateSync: RATE.off, rateAbsolute: 2 });
  });

  it("starts render-start-anchors' second render at bar 3, on a whole quantum at both rates", () => {
    const row = renderRowOf(RATE_ROWS, "render-start-anchors");
    const [whole, late] = row.renders;
    expect(whole.startPulse ?? 0).toBe(0);
    expect(late.startPulse).toBe(2 * 3840);
    for (const rate of RATES) {
      const frames = (late.startPulse! / 960) * (60 / late.scene.bpm) * rate;
      expect(Math.abs(frames / QUANTUM_FRAMES - Math.round(frames / QUANTUM_FRAMES))).toBeLessThan(1e-9);
    }
  });
});

describeModelRows(RATE_ROWS, {
  // each period doubled
  "sync-rate-period": (scene) => { const s = scene.modulators[0].settings; s.rateSync = ({ 4: 3, 6: 5, 10: 8 } as Record<number, number>)[s.rateSync as number]; },
  "sync-off-stops": (scene) => { scene.modulators[0].settings.rateSync = RATE.quarter; },
  "free-rate-hz": (scene) => { scene.modulators[0].settings.rateAbsolute = 1; },
  "sync-and-free-add": (scene) => { scene.modulators[0].settings.rateAbsolute = 0; },
  "phase-offsets-start": (scene) => { scene.modulators[0].settings.phase = 0; },
  "render-start-anchors": (scene, i) => { if (i === 1) scene.modulators[0].settings.phase = 0.01; },
});
