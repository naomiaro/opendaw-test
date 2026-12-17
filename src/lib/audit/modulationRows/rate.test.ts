import { describe, expect, it } from "vitest";
import { QUANTUM_FRAMES } from "../modulationGrid";
import { LFO_RATE_PULSES, RATE } from "./model";
import { RATE_ROWS } from "./rate";
import { describeModelRows, RATES, renderRowOf, synthRender, synthStem, withScene } from "./testSynth";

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

  it("puts bar 3 off a whole turn, so a render that restarted the turn at its start differs", () => {
    const row = renderRowOf(RATE_ROWS, "render-start-anchors");
    const [whole, late] = row.renders;
    const cycle = LFO_RATE_PULSES[late.scene.modulators[0].settings.rateSync as number];
    expect((late.startPulse! / cycle) % 1).toBe(0.5);
    for (const rate of RATES) {
      // the late render's ticks sit at the same frames whatever its start, so a start of 0 gives the un-anchored turn
      const unanchored = synthStem({ ...late, startPulse: 0 }, "A", rate);
      const verdict = row.judge([synthRender(whole, rate), synthRender(late, rate, { A: unanchored })], { rate });
      expect(verdict.status, verdict.figure).toBe("differs");
    }
  });

  // pins the row's 2-ulp tolerance: bar 3's modulator one frame of phase ahead is at most ~1e-5 off (a tolerance of 1e-3
  // would pass it), one quantum ahead ~1.3e-3
  for (const rate of RATES) {
    for (const [what, frames] of [["one quantum", QUANTUM_FRAMES], ["one frame", 1]] as const) {
      it(`differs when bar 3's modulator runs ${what} of phase ahead at ${rate} Hz`, () => {
        const row = renderRowOf(RATE_ROWS, "render-start-anchors");
        const [whole, late] = row.renders;
        const cycle = LFO_RATE_PULSES[late.scene.modulators[0].settings.rateSync as number];
        const turns = frames * ((late.scene.bpm / 60) * 960 / rate) / cycle;
        const ahead = withScene(late, (scene) => { scene.modulators[0].settings.phase = turns; });
        const verdict = row.judge([synthRender(whole, rate), synthRender(late, rate, { A: synthStem(ahead, "A", rate) })], { rate });
        expect(verdict.status, verdict.figure).toBe("differs");
        expect(verdict.values.worstError as number).toBeLessThan(frames === 1 ? 1e-4 : 1e-2);
      });
    }
  }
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
