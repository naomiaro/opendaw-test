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

## Runs

- 2026-12-17, `?family=calibration&rate=48000`: counts 2, 0, 0. Summary `modulation-summary-1797528862156.json`.
- 2026-12-17, `?family=calibration&rate=44100`: counts 2, 0, 0. Summary `modulation-summary-1797528962622.json`.

Both through Playwright with a real click on Run audit, dev server on port 5180.
