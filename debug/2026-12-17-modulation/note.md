# Modulation: the manual's claims and the engine's modulation rules, measured offline

**On 0.1.9 (2026-12-18):** all six findings are answered (two fixed in the engine, four in the manual) and the rows follow;
82 of 82 rows OK at both page rates. See [SDK 0.1.9](#sdk-019-2026-12-18). The sections before it are the 0.1.8 record.
**Status:** measured on 0.1.8: 84 rows (77 claims, 7 positive controls); 77 OK, 7 not OK, 0 errored at both page
rates. The seven not-OK rows are six findings, each in its own folder, posted as openDAW#630–#635 (table below).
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
  441 at 44.1 kHz, so the two renders' quanta coincide at both rates and the row holds them to 2.4e-7 (2 ulp at 1.0). Its LFO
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
  within 2.4e-7 (2 ulp at 1.0); at 44.1 kHz the wrap can land a quantum late in float, so the first quantum of each pass is left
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
- `control-depth-zero-enabled` differs from the spec's pairing. The spec let it decide `nothing-contributes`'s status
  (`reported` if depth 0 did not differ from no assignment either). As built, the control reads `differs` on its own
  break (depth 0 judged as moving like depth 0.25, the nothing-contributes reader), and reports depth 0 against no
  assignment beside it (`depthZeroBitIdentical`). It read bit-identical at both rates; `nothing-contributes` stays
  `as-source` with its claim unchanged, its limit stated under Coverage limits.
- The controls are seven, the spec's six plus `control-steps-order-wrong` (Forward judged as Backward), so the Steps
  Mode reader, which no other control reaches, is proven able to fail.

## Expected

A full run (`modulation-audit-debug-demo.html`, then `?rate=44100`) leaves `#audit-state` at
`data-audit-state="done"` with `data-counts="77,7,0"` (ok, not ok, errored) over 84 rows, its summary in
`.verify-output/modulation-summary-<token>.json`. The seven not-OK rows are the findings below; all seven `control-*`
rows read `differs` (OK). Any other row not OK, or an errored row, is the finding; a finding row turning OK is a fix
landing (or a manual change: re-read the row's claim against the manual).

## Findings

| row | reads | figure (48 kHz; 44.1 kHz where it differs) | folder | kind |
|---|---|---|---|---|
| `loop-does-not-rephase-sync` | differs | probe A, pass 2 against pass 1: no tick differs by more than 2.38e-7 | [modulation-loop-rephase](../2026-12-17-modulation-loop-rephase/note.md) | manual says both; engine re-anchors at the wrap |
| `loop-does-not-rephase-free` | differs | probe B, pass 2 against pass 1: no tick differs by more than 2.38e-7 | same | same |
| `realign-on-stop-play` | differs | A holds (worst 5.52e-8); B: 2 of 131 ticks off, both in quantum 0, 0.899997 against 0.500000 (44.1 kHz: 2 of 143, 0.895890) | [modulation-free-resume-quantum](../2026-12-17-modulation-free-resume-quantum/note.md) | engine: Free anchored to the free-running clock for one quantum |
| `sync-under-tempo-automation` | differs | 382 of 768 ticks off, all after the step 187.5 → 240; each quantum advances 187.5 bpm's pulses (8.000 at 48 kHz, 8.7075 at 44.1 kHz) | [modulation-sync-tempo-automation](../2026-12-17-modulation-sync-tempo-automation/note.md) | engine: Sync advances at the stored bpm |
| `steps-random-reorders` | differs | cycle 0 repeats or misses a value; the pattern steps each cycle plays, in order: 1-3-3-6-3-6-1-5, 7-6-0-3-6-3-4-3, 3-7-2-4-7-1-3-7, 1-7-7-3-2-7-0-7, 5-6-1-7-0-4-5-2, 3-0-3-2-5-6-2-4 (table in the finding's note) | [steps-random-repeats](../2026-12-17-steps-random-repeats/note.md) | manual wording: steps drawn per step, not a permutation |
| `random-levels-one` | differs | Levels 1: 48 distinct values in 48 steps, one expected | [random-levels-one](../2026-12-17-random-levels-one/note.md) | manual wording: Levels < 2 is continuous |
| `random-phase` | differs | A held on the grid offset 0.25 step, not 2 steps on (Phase 0.25 × Loop 8) | [random-phase-unit](../2026-12-17-random-phase-unit/note.md) | question: Phase is a share of a step |

Identical at both rates except where the 44.1 kHz figure is given. The loop rows, `steps-random-reorders`,
`random-levels-one` and `random-phase` are manual questions; `realign-on-stop-play` and `sync-under-tempo-automation` are engine behaviours. Each was posted
as its own issue: loop re-phase openDAW#631, Free resume #630, Sync under tempo automation #632, Random Levels 1 #633,
Random Phase #634, Steps Random #635.

## Positive controls

Each control renders a real scene and reads it with a real row's reader against a broken expectation; OK means it
read `differs`. All seven read `differs` at both rates:

| control | reader it controls | what it breaks | figure (48 kHz) |
|---|---|---|---|
| `control-wrong-period` | `fitProbe` (sync-rate-period, the shape rows) | a 1/4 sine judged as 1/8 | worst error 7.04e-1 |
| `control-wrong-sign` | negative-depth-inverts' mirror reader | B at +0.3 judged as the −0.3 mirror | worst error 6.00e-1 at tick 0 |
| `control-wrong-landmark` | `fitProbe` | a Phase-0 sine judged as starting at its peak (Phase 0.25) | worst error 5.66e-1 |
| `control-different-seed-identical` | random-seed-deterministic's bitwise identity | seeds 4242 and 4243 judged as one | first difference at tick 0 |
| `control-still-probe-moving` | macro-holds-while-stopped's own reader (`heldAfterStopJudge`: still, and at the stopped position's value) | its script with a 1/4 sine also on A, which runs while stopped | still: span 2.00e-1 over 16128 ticks; held 0.106697 against 0.100000 (44.1 kHz: 0.107288) (…536192027, …536209112) |
| `control-depth-zero-enabled` | nothing-contributes-bit-identical's bitwise identity | depth 0 enabled judged as moving like depth 0.25 | first difference at frame 250; depth 0 against no assignment: 48000 values bit-identical (reported) |
| `control-steps-order-wrong` | `fitSteps` (the Mode rows) | Forward judged as Backward | worst error 5.20e-1 |

The landmark control uses a Phase shift, not Saw ↑ judged as Saw ↓: Saw ↓ is Saw ↑ negated, which is the sign
control again.

## Coverage limits

- **No offline pause.** `OfflineEngineRenderer.stop()` always rewinds, so pause/resume is measured as stop, run
  stopped, play (`realign-on-stop-play`). A pause without a rewind is not measured.
- **`nothing-contributes-bit-identical` cannot tell a skipped assignment from a zero sum on S.** The depth-0 control
  renders an enabled depth-0 assignment (sum 0.0, which takes the modulated path: `crates/abi/src/lib.rs:631`, a
  non-NaN sum builds `ParamValue::Modulated`) bit-identical to no assignment at both rates (48000 and 44100 values).
  So on S "the disabled assignment was skipped" and "it went through with a zero sum" render the same, and the row
  cannot say which the engine did. The claim (a disabled assignment changes nothing) does not need that distinction:
  the row stays `as-source` with its pass condition unchanged, and `depthZeroBitIdentical` is reported by the control,
  not a pass condition.
- **Random is judged by properties**, never by its draws: the hash is not ported (AGPL, and a port would only test the
  port). Determinism, Loop, Levels, Smooth, Phase and the macro are read as properties of the render; Bias and Focus
  against the SDK's public `RandomModulatorBoxAdapter.draw`.
- Live playback, MIDI on modulator controls, and the header menu's UI are not measured; every row is an offline render
  or a box-graph check.
- `sync-under-tempo-automation` runs with the stored bpm equal to the lane's first value (187.5); the finding's note
  holds the two runs that separate them (stored 170 and 150).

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

- 2026-12-17, the full page, every family including the controls (SDK 0.1.8, Chrome 159 through Playwright, a real
  click on Run audit), 84 rows:
  - `?rate=48000`: counts 77, 7, 0 in 9.0 s. Summary `modulation-summary-1797534381315.json`.
  - `?rate=44100`: counts 77, 7, 0 in 8.9 s. Summary `modulation-summary-1797534401423.json`.
  The seven not-OK rows are the findings above, the same at both rates; every control reads `differs`.
- 2026-12-17, `modulation-follows-delayed-audio` (pdc family), judged exactly after the one-quantum bracket of the
  first build was removed: worst 5.52e-8 at 48 kHz (latency 384 frames, 3 quanta; `modulation-summary-1797533714003.json`)
  and 6.33e-8 at 44.1 kHz (353 frames, 2.76 quanta; `modulation-summary-1797533728440.json`).
- 2026-12-17, after the PR review's fixes (level floor on `nothing-contributes-bit-identical`, held value on
  `macro-holds-while-stopped`, the rebuilt `control-still-probe-moving`), full page:
  - `?rate=48000`: counts 77, 7, 0 in 9.0 s. Summary `modulation-summary-1797536192027.json`.
  - `?rate=44100`: counts 77, 7, 0 in 8.9 s. Summary `modulation-summary-1797536209112.json`.
  The Macro held 0.100000 after the stop at both rates, the lane at pulse 0 where the offline stop rewinds; S's
  unassigned render peaks at 2.09e-1.

## Reading a later run

Compare the counts with the Expected line, then the not-OK rows with the Findings table. A finding row that reads OK
is a fix or a manual change landing: read the row's claim against the current manual, then retire the row from the
table and from the CLAUDE.md bullet. A control that reads anything but `differs` means its reader can no longer fail:
fix the reader before reading any other row.

## SDK 0.1.9 (2026-12-18)

openDAW#630–#635 are closed. #630 and #632 are engine fixes: `realign-on-stop-play` (worst 5.5e-8) and
`sync-under-tempo-automation` (worst 5.9e-8) turned OK with the rows untouched, the other five still read not OK
(79, 5, 0; `modulation-summary-1797615175627.json`, 48 kHz). Those five quoted sentences the manual has since corrected, so
the rows follow the new text: `loop-does-not-rephase-sync` and `-free` are removed (`realign-at-loop-jump` covers the new
sentence), `steps-random-reorders` is `steps-random-picks-per-position`, `random-levels-one` is
`random-levels-one-continuous`, `random-phase` expects a share of one step.

**Expected from 0.1.9 on:** 82 rows (75 claims, 7 controls), `data-counts="82,0,0"` at both page rates. Measured so:
`modulation-summary-1797620300623.json` (48 kHz), `modulation-summary-1797620301640.json` (44.1 kHz), Chrome through Playwright, the Mac's output device at 44.1 kHz. A row not OK is the finding.
