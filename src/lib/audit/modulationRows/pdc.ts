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
 * A is judged exactly at both rates, whether or not the latency is whole quanta (48 kHz: 384 frames, 3 quanta; 44.1
 * kHz: 353 frames, 2.76). In words: the engine keeps each modulator's value per quantum (`record`, crates/engine/src/
 * modulation.rs:300-308), and a reader behind latency takes the value of the quantum its audio was rendered in
 * (`value_lagged` with `quanta_back` from the playhead record holding the frame `lag` back, crates/engine/src/
 * playhead_history.rs:82-104), with its update ticks moved to where that audio arrives (`lead`, :108-125). After the
 * trim, a tick of A sits at the frame its audio was rendered at and reads that frame's quantum: the model's value.
 * Measured: exact fit 6.33e-8 at 44.1 kHz (the one-quantum bracket the first build allowed is gone).
 */
import type { MrStatus, MrVerdict } from "../mixerRoutingJudges";
import { latencyFrames } from "../modulationProbeScripts";
import type { TransportRender } from "../modulationTransport";
import { allOf, fitProbe, lfoSpec, requireRenders } from "./fit";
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
  const lag = latencyFrames(ctx.rate);
  return allOf(holds, [
    { label: "B (latency compensated)", verdict: fitProbe(holds, renders[0], PDC, "B", ctx).verdict },
    { label: `A (follows audio ${lag} frames late)`, verdict: fitProbe(holds, renders[0], PDC, "A", ctx).verdict },
  ]);
};

export const PDC_ROWS: readonly ModAnyRow[] = [
  renderRow({
    id: "modulation-follows-delayed-audio", family: "pdc", label: "Modulation after a latent device follows the delayed audio",
    claim: "source: crates/engine/src/modulation.rs:300-318 (`record` / `value_lagged`), :493-509 (`modulation_sum_lagged`), crates/engine/src/lib.rs:1500-1507; Werkstatt manual §4: \"Automation and modulation on devices after Werkstatt follow the delayed audio\" (a probe behind an 8 ms latent device reads the modulator where its audio was rendered; a probe ahead of one, delayed by it, proves the latency was compensated)",
    authority: "source", renders: [PDC], judge,
  }),
];
