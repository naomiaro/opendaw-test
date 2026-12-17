// Plain Node must load this file: no SDK value imports.
/**
 * Delay compensation (`source`). One sine at 1/4 (240 bpm) drives A and B; each unit carries the rig's latent device,
 * a real delay ring declaring the delay it makes (`latencyScript`, `PDC_LATENCY_MS`): on A AHEAD of the probe, so the
 * probe hears audio that late; on B AFTER it, so B's readings themselves are delayed by the ring. Both units report the
 * same latency, so the engine adds no delay of its own and the offline render trims that latency from its start.
 * - B lands on the model only when the declared latency was compensated (an uncompensated ring leaves B late by it):
 *   the proof the latency is in effect, without which A's reading proves nothing.
 * - A lands on the model only when its modulation follows its delayed audio (a probe given the modulation of the
 *   moment it runs leads by the latency).
 * Where the latency is a whole number of quanta (48 kHz: 384 frames) A is judged exactly; where it is not (44.1 kHz:
 * 353 frames) the engine keeps a modulator's history per quantum (crates/engine/src/modulation.rs:300-318), so A is
 * allowed anything between the model's values of its own quantum and the one either side. The figure carries A's exact-fit error either way.
 */
import type { MrStatus, MrVerdict } from "../mixerRoutingJudges";
import { judgeBracketed, requireFinite, requireMotion } from "../modulationJudges";
import { QUANTUM_FRAMES } from "../modulationGrid";
import { latencyFrames } from "../modulationProbeScripts";
import type { TransportRender } from "../modulationTransport";
import { allOf, fitProbe, lfoSpec, requireRenders } from "./fit";
import { MODEL_TOL, modelTicks } from "./model";
import { renderRow, type ModAnyRow, type ModContext, type ModRender } from "./types";

const PDC: ModRender = {
  label: "sine 1/4 at 240 bpm on A (behind the latent device) and B (ahead of it), both at 0.5, depth 0.4",
  scene: {
    bpm: 240, probeBase: { A: 0.5, B: 0.5 }, modulators: [lfoSpec("lfo")],
    assignments: [{ from: "lfo", to: { probe: "A" }, depth: 0.4 }, { from: "lfo", to: { probe: "B" }, depth: 0.4 }],
    latency: [{ probe: "A", at: "before" }, { probe: "B", at: "after" }],
  },
  probes: ["A", "B"],
};

const judge = (holds: MrStatus) => (renders: readonly TransportRender[], ctx: ModContext): MrVerdict => {
  requireRenders("modulation-follows-delayed-audio", renders, 1);
  const b = fitProbe(holds, renders[0], PDC, "B", ctx);
  const a = fitProbe(holds, renders[0], PDC, "A", ctx);
  const lag = latencyFrames(ctx.rate);
  const whole = lag % QUANTUM_FRAMES === 0;
  let aVerdict = a.verdict;
  if (!whole) {
    const grid = { rate: ctx.rate, bpm: PDC.scene.bpm, startPulse: 0 };
    const shifted = (by: number) => modelTicks(PDC.scene, "A", a.ticks.map((tick) => ({ ...tick, frame: tick.frame + by })), grid);
    const [lo, hi] = [shifted(-QUANTUM_FRAMES), shifted(QUANTUM_FRAMES)];
    const got: number[] = [], los: number[] = [], his: number[] = [];
    a.ticks.forEach((tick, i) => {
      if (a.model[i].ambiguous || lo[i].ambiguous || hi[i].ambiguous) return;
      const near = [lo[i].value, a.model[i].value, hi[i].value];
      got.push(tick.value); los.push(Math.min(...near)); his.push(Math.max(...near));
    });
    requireFinite(got, "probe A");
    requireMotion(got, "probe A");
    const bracket = judgeBracketed(holds, got, los, his, MODEL_TOL);
    aVerdict = { ...bracket, figure: `A within one quantum of the model: ${bracket.figure}; exact fit ${a.verdict.figure}`, values: { ...bracket.values, exactWorst: a.verdict.values.worstError } };
  }
  return allOf(holds, [
    { label: "B (latency compensated)", verdict: b.verdict },
    { label: `A (follows audio ${lag} frames late${whole ? "" : ", not whole quanta"})`, verdict: aVerdict },
  ]);
};

export const PDC_ROWS: readonly ModAnyRow[] = [
  renderRow({
    id: "modulation-follows-delayed-audio", family: "pdc", label: "Modulation after a latent device follows the delayed audio",
    claim: "source: crates/engine/src/modulation.rs:300-318 (`record` / `value_lagged`), :493-509 (`modulation_sum_lagged`), crates/engine/src/lib.rs:1500-1507; Werkstatt manual §4: \"Automation and modulation on devices after Werkstatt follow the delayed audio\" (a probe behind an 8 ms latent device reads the modulator where its audio was rendered; a probe ahead of one, delayed by it, proves the latency was compensated)",
    authority: "source", renders: [PDC], judge,
  }),
];
