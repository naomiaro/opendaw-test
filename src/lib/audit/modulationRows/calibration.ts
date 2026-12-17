// Plain Node must load this file: no SDK value imports.
/**
 * The calibration family: what every other row stands on.
 * - `probe-reference` fixes the read path: unmodulated probes A and B at known stored values must read those values
 *   back through the unit strip (stems, master Maximizer removed). A Tape at its default strip is unity; if it is not,
 *   or a probe is unbound on the copy, or a Werkstatt has no input, this row fails and the page runs nothing after it.
 * - `edge-saw` measures which edge of its render quantum a modulator's value is computed for and holds only when it is
 *   `MODULATOR_EDGE` (`modulationGrid.ts`), which every timing judge assumes; a second gate row: a 1-bar Saw ↑ at depth 0.5, bipolar, on a base of 0.5 rises 0..1 across the bar, one quantum
 *   moving it by 128 / frames-per-bar, and the two edge models sit a quantum apart.
 */
import { judgeSeries, F32_ULP_TOL, requireFinite, requireMotion } from "../modulationJudges";
import { MODULATOR_EDGE, QUANTUM_FRAMES, quantumStartFrame } from "../modulationGrid";
import type { MrStatus, MrVerdict } from "../mixerRoutingJudges";
import type { ModScene } from "../modulationScene";
import type { TransportRender } from "../modulationTransport";
import { ticksOf } from "./read";
import { renderRow, type ModAnyRow, type ModContext, type ModRender } from "./types";

const BPM = 120;

/** Stored unit values of the reference probes */
export const PROBE_REFERENCE_VALUES = [0.2, 0.5, 0.8] as const;
const REFERENCE_SECONDS = 0.5;

const still = (probeBase: ModScene["probeBase"]): ModScene => ({ probeBase, modulators: [], assignments: [], bpm: BPM });

/** A at each stored value with B at its mirror, so a swapped stem order reads as a difference */
const REFERENCE_RENDERS: readonly ModRender[] = PROBE_REFERENCE_VALUES.map((value, i) => {
  const mirror = PROBE_REFERENCE_VALUES[PROBE_REFERENCE_VALUES.length - 1 - i];
  return { label: `A ${value}, B ${mirror}`, scene: still({ A: value, B: mirror }), probes: ["A", "B"], seconds: REFERENCE_SECONDS };
});

const probeReferenceJudge = (holds: MrStatus) => (renders: readonly TransportRender[],
  ctx: ModContext): MrVerdict => {
  if (renders.length !== REFERENCE_RENDERS.length) throw new Error(`probe-reference got ${renders.length} renders, expected ${REFERENCE_RENDERS.length}`);
  const got: number[] = [];
  const expected: number[] = [];
  REFERENCE_RENDERS.forEach((spec, i) => {
    for (const key of spec.probes) {
      const stored = spec.scene.probeBase[key];
      if (stored === undefined) throw new Error(`probe-reference render "${spec.label}" stores no value on ${key}`);
      for (const tick of ticksOf(renders[i], spec, key, ctx)) {
        got.push(tick.value);
        expected.push(Math.fround(stored));
      }
    }
  });
  requireMotion(got, "the reference probes across their stored values");
  return judgeSeries(holds, got, expected, F32_ULP_TOL);
};

/** `LfoShape.SawUp` and the `RatePPQNs` index of one bar (`LfoModulatorBoxAdapter`; pinned by the test) */
export const LFO_SAW_UP = 2;
export const LFO_RATE_ONE_BAR = 4;

export const EDGE_SAW = { base: 0.5, depth: 0.5, seconds: 1.5 } as const;

const EDGE_SAW_RENDER: ModRender = {
  label: "Saw ↑, 1 bar, bipolar, depth 0.5 on A at 0.5",
  scene: {
    bpm: BPM,
    probeBase: { A: EDGE_SAW.base },
    modulators: [{
      key: "saw", kind: "lfo", bipolar: true, amount: 1,
      settings: { shape: LFO_SAW_UP, rateSync: LFO_RATE_ONE_BAR, rateAbsolute: 0, phase: 0, exponent: 0 },
    }],
    assignments: [{ from: "saw", to: { probe: "A" }, depth: EDGE_SAW.depth }],
  },
  probes: ["A"],
  // under one bar: the saw never wraps inside the render
  seconds: EDGE_SAW.seconds,
};

type Edge = "start" | "end";

/** The Saw ↑ value at frame `t` from the render start (pulse 0): raw −1..+1 across the bar, folded bipolar, clamped */
const sawAt = (t: number, framesPerBar: number): number => {
  const raw = 2 * ((t / framesPerBar) % 1) - 1;
  return Math.min(1, Math.max(0, EDGE_SAW.base + EDGE_SAW.depth * raw));
};

const median = (values: readonly number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted.length === 0 ? NaN : sorted[Math.floor(sorted.length / 2)];
};

const edgeSawJudge = (holds: MrStatus) => (renders: readonly TransportRender[],
  ctx: ModContext): MrVerdict => {
  if (renders.length !== 1) throw new Error(`edge-saw got ${renders.length} renders, expected 1`);
  const ticks = ticksOf(renders[0], EDGE_SAW_RENDER, "A", ctx);
  const values = ticks.map((tick) => tick.value);
  requireFinite(values, "edge-saw's probe");
  requireMotion(values, "edge-saw's probe");
  const framesPerBar = (4 * 60 / EDGE_SAW_RENDER.scene.bpm) * ctx.rate;
  // a tenth of what one quantum moves the probe: the two models sit ten tolerances apart
  const tol = (EDGE_SAW.depth * 2 * QUANTUM_FRAMES / framesPerBar) / 10;
  const fit = (edge: Edge) => {
    const residuals = ticks.map((tick) =>
      tick.value - sawAt(quantumStartFrame(tick.frame) + (edge === "end" ? QUANTUM_FRAMES : 0), framesPerBar));
    let worst = 0, at = 0;
    residuals.forEach((r, i) => { if (Math.abs(r) > worst) { worst = Math.abs(r); at = i; } });
    return { worst, at, median: median(residuals) };
  };
  const start = fit("start");
  const end = fit("end");
  const matches: Edge[] = (["start", "end"] as const).filter((edge) => (edge === "start" ? start : end).worst <= tol);
  const both = `start edge worst ${start.worst.toExponential(2)} (tick ${start.at}, median residual ${start.median.toExponential(2)}), ` +
    `end edge worst ${end.worst.toExponential(2)} (tick ${end.at}, median residual ${end.median.toExponential(2)}), ` +
    `tolerance ${tol.toExponential(2)} over ${ticks.length} ticks`;
  return {
    status: matches.length === 1 && matches[0] === MODULATOR_EDGE ? holds : "differs",
    figure: matches.length === 1
      ? `engine matches the ${matches[0]} edge, the judges' model (MODULATOR_EDGE) is ${MODULATOR_EDGE}: ${both}`
      : `neither edge matches alone (the judges' model is ${MODULATOR_EDGE}): ${both}`,
    values: {
      startWorst: start.worst, startMedian: start.median, endWorst: end.worst, endMedian: end.median, tol, ticks: ticks.length,
      edge: matches.length === 1 ? (matches[0] === "start" ? 0 : 1) : null,
    },
  };
};

export const CALIBRATION_ROWS: readonly ModAnyRow[] = [
  renderRow({
    id: "probe-reference",
    family: "calibration",
    label: "Unmodulated probes read back their stored values",
    claim: "source: the harness — probes A and B, unmodulated at stored 0.2, 0.5 and 0.8, read those values back at every update tick through the unit strip, within 2.4e-7 (2 ulp at 1.0)",
    authority: "source",
    gate: true,
    renders: REFERENCE_RENDERS,
    judge: probeReferenceJudge,
  }),
  renderRow({
    id: "edge-saw",
    family: "calibration",
    label: "Which quantum edge a modulator's value is computed for",
    claim: "source: crates/engine/src/lib.rs advance_modulation — the modulator advances once per render quantum; a 1-bar Saw ↑ (bipolar, depth 0.5, base 0.5, 120 bpm) read at the update ticks names the edge, which must be MODULATOR_EDGE, the edge every timing judge assumes",
    authority: "source",
    gate: true,
    renders: [EDGE_SAW_RENDER],
    judge: edgeSawJudge,
  }),
];
