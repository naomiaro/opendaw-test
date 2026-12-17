# Modulation: the manual's claims and the engine's modulation rules, measured offline

**Status:** in progress. The calibration family is measured; the claim families are being built.
**Date:** 2026-12-17.
**SDK:** `@opendaw/studio-sdk@0.1.8` (openDAW checkout at `e3585b67a`).
**Branch:** `feat/modulation-audit`.
**Page:** [`modulation-audit-debug-demo.html`](../../modulation-audit-debug-demo.html)
`[?rate=48000|44100][&row=<id>][&family=<family>]`, a real click on Run audit once "Ready" shows.
**Code:** rows `src/lib/audit/modulationRows.ts` and `src/lib/audit/modulationRows/`, judges `modulationJudges.ts`,
update grid `modulationGrid.ts`, probe scripts `modulationProbeScripts.ts`, rig and scenes `modulationScene.ts`,
transport renders `modulationTransport.ts` (Node tests beside each), page
`src/demos/modulation/modulation-audit-debug-demo.tsx`.

## Scope

One row per exactly measurable claim of the modulation manual (`packages/app/manual/public/modulation.md`) and of
the engine rules it leaves out: how depth, range and polarity sum onto a parameter, rates and phase, what the
transport does to the modulators, each modulator kind, modulating a depth, delay compensation and the header menu.
Every row renders offline on a copy of the project, so the audit needs no hardware and its standing sweep is the two page rates; it runs
at 48 and 44.1 kHz.

## The instrument

A Werkstatt probe: a Werkstatt effect with one parameter `p` whose processor writes the last value `paramChanged`
gave it to every output frame, so the rendered stem is the value the device received. Each probe unit is a Tape
playing a constant 0.1 source (a Werkstatt with no input outputs zeros without running its script) into the probe,
compiled once on the live project; rows build their modulators on a copy and render the probes as stems, the master
Maximizer removed. Devices receive parameter changes on the 10-pulse update grid (250 frames at 120 bpm and 48 kHz,
229.6875 at 44.1 kHz), not once per render quantum, so the judges read each stem once per update tick, midway to the
next tick.

## Calibration

- `probe-reference`: probes A and B, unmodulated at stored 0.2, 0.5 and 0.8 (A and B mirrored, so a swapped stem
  order would read as a difference), read back with worst error 0 over 576 ticks at both page rates. The probe reads
  the stored value exactly through the unit strip; this row is the run's gate.
- `edge-saw`: a 1-bar Saw ↑ LFO, bipolar, depth 0.5 on probe A at a base of 0.5, 120 bpm, 1.5 s, fitted against two
  models of when a modulator's value is computed: the start of the render quantum holding the tick, or the frame after
  its end.

  | page rate | start-edge worst (tick) | start-edge median residual | end-edge worst (tick) | end-edge median residual | tolerance | ticks |
  |---|---|---|---|---|---|---|
  | 48 000 | 3.50e-8 (274) | 7.95e-10 | 1.33e-3 (224) | −1.33e-3 | 1.33e-4 | 288 |
  | 44 100 | 3.65e-8 (270) | 3.51e-11 | 1.45e-3 (274) | −1.45e-3 | 1.45e-4 | 288 |

  The start-edge model fits to float precision; the end-edge model is off by exactly one quantum's step of the saw.
  So a device receives, at each update tick, the modulator value of the render quantum that holds the tick, computed
  at that quantum's start. It also confirms the Saw ↑ starts at −1 at phase 0 (the start-edge model assumes it, and
  its residuals are zero). `MODULATOR_EDGE` in `modulationGrid.ts` is set to `"start"` on this reading, and the row is
  a second gate (a `source` row expecting `as-source`): it holds only while the engine's edge is `MODULATOR_EDGE`, so an
  engine that moved the edge stops the run instead of failing every timing row by a quantum.

## Deviations from the spec

- `render-start-anchors` is stricter than the spec's "within one quantum of phase". The spec allowed a quantum because
  bar 3 is not a whole number of quanta at 44.1 kHz at 120 bpm. At 187.5 bpm a bar is 1.28 s, 480 quanta at 48 kHz and
  441 at 44.1 kHz, so the two renders' quanta coincide at both rates and the row holds them to 2 float ulp. Its LFO
  runs at 4 bars, so bar 3 is half a turn in. A render that restarted the turn at 0 would read the sine inverted and
  fail the row. With a 1-bar cycle, bar 3 sat on a whole turn and that defect would have passed.
- `realign-on-pause-resume` is `realign-on-stop-play`. The offline renderer has no pause: `OfflineEngineRenderer.stop()`
  always sends stop with a rewind (`packages/studio/core/src/OfflineEngineRenderer.ts:365`), which sets both the song
  position and the free-running clock to 0 (`crates/transport/src/transport.rs:150`). The row stops, runs the
  modulators stopped for 47 quanta, then plays from the rewound 0 and fits both probes from the play against a render
  from 0. It plays without a locate: a `setPosition` before the play jumps the free-running clock and re-aligns by
  itself (that is `realign-on-locate-paused`), so it would hide a resume that does not. A pause proper (no rewind, the
  free-running clock running on from the paused position) is not measurable offline.
- The loop and marker rows run at 187.5 bpm, not one bar at 120. A bar is then 480 quanta at 48 kHz and 441 at 44.1 kHz,
  whole at both rates, where 120 bpm gives a whole number at 48 kHz only. At 48 kHz every pass is held to the first
  within 2 float ulp; at 44.1 kHz the wrap can land a quantum late in float, so the first quantum of each pass is left
  out there (the spec's one quantum of anchor granularity).
- Graph rows take a `ModGraphIO` (`modulationGraphIO.ts`) instead of one copy: `applyModScene` runs once per copy, and
  the not-modulatable and pattern rows try each edit on a fresh copy, a refusal being the schema's "does not satisfy any
  of the allowed types" (any other throw errors the row). Replace also renders its copy afterwards through it.
- `modulator-param-automated` automates Sync (an index, stepped 1/4 → 1/8), not Free: the period then halves exactly,
  where Free's `powerByCenter` mapping would put the expectation on a mapping the manual does not state. It is judged
  tick by tick on the phase integrated one quantum at a time, each quantum at the cycle its own start reads (the rate
  integrates, crates/engine/src/modulation.rs:338); the step sits at pulse 3850, inside a quantum at both rates, so
  integrating the step mid-quantum or one quantum early reads `differs`. `depth-automated` is judged tick by tick too:
  the depth's lane read at the tick, the sine at the quantum's start; its figure also gives the worst error with the
  depth read at the quantum's start.
- `sync-under-tempo-automation` first measures each bar's tick spacing in the stem (ticks are 10 pulses apart) and
  errors unless both bars ran at the tempo the lane wrote, so a `differs` there is the modulator, not the reader.
- The textbook model reads Free at the song position (song seconds × Hz) instead of refusing a render that starts past
  pulse 0, so the locate rows fit the Free probe from where they land.
- `modulation-follows-delayed-audio` puts the latent device on B too, AFTER B's probe, where the plan left B without
  one. A probe writes its parameter, not its input, so a perfect compensation is invisible: with B bare, A and B read
  the same series whether the latency was compensated and A's modulation lagged, or the latency was never in effect at
  all (a lost `// @latency`), and the row would pass on the second. Behind B's probe the ring really delays B's
  readings, and only a compensated, trimmed latency puts B back on the model; A lands on it only when its modulation
  follows its delayed audio. Both units then report the same latency, so the engine adds no delay of its own. The rig
  compiles the latent device (the mixer audit's `delayScript`, 8 ms declared) once on a holder Tape it deletes.
- `random-bias-focus` is judged against the public `RandomModulatorBoxAdapter.draw` (which applies the adapter's
  private `focus`): `focus` itself is not public in the installed SDK. Its property half (Focus never pushes a draw away
  from Bias or across it) needs no mirror. `steps-values-emitted` and `random-bias-focus` are graph rows: the adapter
  exists only on the copy, so they build the scene, read the adapter and render the copy through `ModGraphIO`, which
  now carries the page's `rate`.
- `steps-random-reorders` also requires that some cycle is not the forward order: a forward pass every cycle is a
  permutation per cycle, but not a reordering.
- Phase on Steps and Random is read as a share of the shape's cycle, the reading the LFO rows use: a Steps pattern of
  `count` steps, a Random Loop of `loop` steps (so `random-phase` runs at Loop 8, where a shape exists).
- Smooth is judged by property, not by a curve (the manual names none): between the previous step and its own, one
  way, nearer the previous value in the glide's first half, not arrived before the glide's last tenth, on its value
  from `smooth` of the step on. A linear and an eased glide both hold in the tests.
- The Levels rows count distinct held values bit for bit, not within a tolerance: a quantiser's levels land on the same
  f32, while seed 4242's continuous draws at steps 18 and 45 sit 1.6e-6 apart (the SDK's `draw` mirror), which the
  first build's 4 × MODEL_TOL / depth merged into a false repeat (47 of 48 at both rates).
- `random-phase` reads A on B's step grid, as the claim puts it (Phase 0.25 × Loop 8 = 2 whole steps); when A is not
  held there, its figure scans grid offsets in 1/32 step and shifts 0..7 for the reading the engine does give.
- `macro-no-time-base` is in the `random` family (the plan grouped it with Random). Its automated Macro is judged
  against the lane read at each quantum's start, where the engine refreshes a modulator's own parameters; the figure
  also gives the worst error with the lane read at the tick.

## Runs

- 2026-12-17, `?family=calibration&rate=48000`: counts 2, 0, 0. Summary `modulation-summary-1797528862156.json`.
- 2026-12-17, `?family=calibration&rate=44100`: counts 2, 0, 0. Summary `modulation-summary-1797528962622.json`.

- 2026-12-17, after edge-saw became a `source` gate (holds only on `MODULATOR_EDGE`): `?family=calibration&rate=48000`
  counts 2, 0, 0, edge-saw `as-source`, matching the "start" edge.
- 2026-12-17, sum, rate and LFO rows (SDK 0.1.8), 48 kHz: `?family=sum` 16, 0, 0; `?family=rate` 6, 0, 0
  (`render-start-anchors` within 2 ulp); `?family=lfo` 8, 1, 0. The one not-OK row was `pow-sign-preserving` on B
  (Pow −0.5): worst |offset + mirrored offset| 1.51e-5 at quantum 240 against an allowance of 1.91e-6. A (Pow +0.5)
  held at 2.98e-8. This was the judge, not the engine. At 48 kHz quantum 240 is the Saw's zero crossing; the raw value
  there carries the f64 turn's accumulated error (~1e-13); Pow −0.5 bends it by |x|^0.354, which is steep at 0, and
  that turns 1e-13 into ~1e-5. No tick lands on the crossing at 44.1 kHz. Fix: the judge now allows, per pair,
  2 · depth · (bend(|x| + ε) − bend(|x|)) on top of 2 × MODEL_TOL, with ε the turn's worst f64 error (8.5e-13 at
  48 kHz). Only B's pairs near the crossing widen (at most 4.5e-5); A keeps the plain tolerance.
- 2026-12-17, the full page at 44.1 kHz, every family registered so far (calibration, sum, rate, lfo): counts 33, 0, 0.
  Summary `modulation-summary-1797530081228.json`.

All of these went through Playwright with a real click on Run audit, dev server on port 5180.
