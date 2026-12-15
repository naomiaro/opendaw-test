# FX containers: the manuals' claims, measured offline

**Status:** measured. 14 of 17 rows as expected at both page rates; the three empty Frequency Split rows read `differs`
by one or two float ulps (−150 / −144 dBFS), a candidate finding read as a manual overclaim (below), not filed. A
standing check after SDK upgrades (deterministic, no hardware, about three seconds per rate).
**SDK:** `@opendaw/studio-sdk@0.1.4` (openDAW checkout at `dacf5d3a1`).
**Page:** [`fx-containers-audit-debug-demo.html`](../../fx-containers-audit-debug-demo.html) `[?rate=48000|44100][&row=all|<id>]`.
**Code:** rows, builds and judges `src/lib/audit/fxContainers.ts` (Node tests beside it), page
`src/demos/effects/fx-containers-audit-debug-demo.tsx`.

## Question

The five audio container manuals (`packages/app/manual/public/devices/audio/{fx-bundler,effect-composite,
frequency-split,mid-side-composite,stereo-composite}.md` in the openDAW checkout) make claims a render can check:
bit-identical pass-throughs, "sounds exactly like", macro offset arithmetic and clamping, the composite's dry/wet sum,
solo, and latency alignment between Mid/Side layers. Does the engine keep each one?

## Method

One Tape unit plays an in-memory source at the page rate, generated per run (no assets): `sweep`, a 20 Hz–20 kHz log
sweep at 0.4 on both channels, for the spectrum rows; `probe`, a 997 Hz sine at 0.5 on the left and 0.9 impulses on
the right, for the level, stereo and alignment rows. Every render is `renderOfflineSlice(project, 0, 4 s, rate,
{ mutateCopy })`: the copy gets the row's source region (one file, one region from 0 for 4 s, 120 bpm), its master
Maximizer is removed (exactly one, or the row errors), and the row's build runs on the copy's own Tape unit, found by
uuid (`prepareRenderCopy`; `findBox` on `Project.copy()` resolves the live uuids, proven by every row rendering). Each
row has a reference render (the bare unit, or the row's reference build) and one or more renders, and a judge:

- **pass-through** (sample-exact): every sample equal; else the first differing frame and the largest |Δ|.
- **transparent** (Mid/Side only, whose manual says "transparent", not "bit-identical"): every sample within 1e-6.
- **macro rows**: a Stereo Tool's `volume` (−72..+12 dB, decibel mapping) inside a bundler, the level change on the
  probe's sine (left channel, 0.25 s trimmed at both ends) against `volume.y(clamp(knob + min + (max − min) · macro))`,
  within 0.1 dB; the switch row reads which channel carries the sine (Stereo Tool `swap` mapped, ±20 dB margin).
- **dry/wet**: two empty layers at −6 and −12 dB, dry −6 dB, wet 0 dB, so out = in · 1.2536 within 1e-5.
- **alignment**: a look-ahead Maximizer (threshold 0 dB) in Mid with Side empty, and the same Maximizer directly on the
  unit; the lag of each against the input (`bestLag` around an impulse) and the residual after delaying the input by it.
- **crossover-out-of-order**: no claim; what the engine gives is reported.

A silent reference makes a pass-through row read `differs` (a silent unit would read bit-identical); the positive
control (`control-differs`, a Crusher in band 2 of a 4-band split) throws on a silent reference and must read `differs`.
A row is OK when its status is the one it expects.

## Runs

2026-12-15, Playwright's Chrome, the Mac's output device at 44.1 kHz (offline-only: the device rate is not part of the
footing). Summaries in `.verify-output/`: `fx-containers-summary-1797367166619.json` (48 kHz),
`fx-containers-summary-1797367177842.json` (44.1 kHz). Counts (ok / not ok / errored): **14 / 3 / 0** at both rates.

| row | expected | 48 kHz | 44.1 kHz |
| --- | --- | --- | --- |
| empty-frequency-split-2 | as-claimed | **differs**: first at frame 111, max \|Δ\| 2.98e-8 (−150.51 dBFS) | **differs**: frame 37, 2.98e-8 (−150.51 dBFS) |
| empty-frequency-split-3 | as-claimed | **differs**: frame 2, 5.96e-8 (−144.49 dBFS) | **differs**: frame 16, 5.96e-8 (−144.49 dBFS) |
| empty-frequency-split-4 | as-claimed | **differs**: frame 2, 5.96e-8 (−144.49 dBFS) | **differs**: frame 3, 5.96e-8 (−144.49 dBFS) |
| empty-stereo-split | as-claimed | bit-identical | bit-identical |
| empty-mid-side | as-claimed | max \|Δ\| 2.98e-8 (−150.51 dBFS), within 1e-6 | the same |
| empty-fx-composite | as-claimed | bit-identical | bit-identical |
| empty-bundler | as-claimed | bit-identical | bit-identical |
| bundler-equals-chain | as-claimed | bit-identical | bit-identical |
| macro-offset | as-claimed | 0 %: −11.52 dB, 50 %: 0.00 dB, 100 %: +6.40 dB (each as predicted) | the same |
| macro-clamp | as-claimed | +12.00 dB at 100 % (the maximum) | the same |
| macro-reversed | as-claimed | falls 17.92 dB from 0 % to 100 % (predicted 17.92) | the same |
| macro-switch | as-claimed | 49 %: unswapped, 51 %: swapped | the same |
| composite-dry-wet | as-claimed | max \|out − 1.2536·in\| 1.13e-7 | 1.12e-7 |
| solo-across-layers | as-claimed | bit-identical | bit-identical |
| mid-side-latency-aligned | as-claimed | lag 0 (score 1.000), direct 0, look-ahead 240; residual −81.8 dB | lag 0, direct 0, look-ahead 221; −81.8 dB |
| crossover-out-of-order | reported | sum-equals-input (within 1e-6) | sum-equals-input |
| control-differs | differs | first at frame 1, max \|Δ\| 1.05 | first at frame 1, max \|Δ\| 1.06 |

Readings:

- **mid-side-latency-aligned**: the direct Maximizer lags 0 frames, not its 5 ms look-ahead: the offline render takes
  the unit's latency off, so the row cannot see the delay itself. It still sees the alignment: with Mid delayed by the
  look-ahead and Side not, the probe's left sine and right impulses (Mid and Side both carry signal) would not
  recombine, and the residual would sit near the signal; it reads −81.8 dB, about the −78.8 dB that the Maximizer's
  −0.001 dB headroom alone leaves. The residual is finite, so the Maximizer processed.
- **crossover-out-of-order**: with crossover 2 (300 Hz) below crossover 1 (2 kHz) on a 3-band split, the bands still sum
  back to the input within 1e-6: no NaN, no silence. The crossover order is a UI rule only; the engine tolerates
  either order for an empty split. (What each band holds in that state is not measured.)
- **control-differs** reads `differs` at both rates: the instrument sees a change.

## Candidate finding: an empty Frequency Split is not bit-identical

`frequency-split.md:107-108`: "so the bands sum back to the exact input. That makes an unprocessed split a
bit-identical pass-through … With empty bands the summed output is bit-identical to the input." Measured: the sum
differs from the input by one ulp of the 0.4 sweep (2.98e-8 = 2⁻²⁵) with two bands and two ulps (5.96e-8) with three
and four, from the first frames on, at both rates. The engine's own test holds the subtractive split to the input
within `1.0e-4`, not bit for bit (`crates/engine-env/tests/frequency_split.rs:42-58`,
`bands_sum_back_to_the_exact_input`, whose comment says "sample-for-sample").

Read: **a manual overclaim, not an SDK defect.** A subtractive crossover in 32-bit float computes `lp` and
`x − lp` and adds them back; `(x − lp) + lp` is not `x` in float arithmetic whenever the subtraction rounds, so
bit-identity cannot hold for a split that filters at all. −144 dBFS is far below audibility and below 24-bit
resolution. Not a harness error: the same judge reads Stereo Split, FX Composite, Bundler and solo bit-identical, and
the reference is the same unit rendered without the device. Not drafted or filed (the decision is the user's); if it
is raised, the ask is the manual's wording, and the audit's row would become a tolerance row (`TRANSPARENT_ABS`).

## API gaps (no defect; what the SDK does not offer for these containers)

- **No SDK call adds a layer to an FX Composite.** `ProjectApi` has `wrapEffectsIntoComposite` and the
  instrument-composite layer calls (`createCompositeLayer`, `moveCompositeLayer`, …), nothing for an
  `AudioEffectCompositeCellBox`; a host creates the cell box itself (this repo: `addCompositeLayer` in
  `src/lib/fxContainers.ts`).
- **No SDK call sets a Frequency Split's band count.** The band count is the number of entry cells (2..
  `FrequencySplitBoxAdapter.MAX_BANDS` = 4; the factory makes 4); a host adds or deletes cells itself (this repo:
  `setBandCount`).
- **Crossover order is not enforced in the SDK.** The three crossovers are independent float fields; nothing in the
  adapter or the boxes keeps them ordered or apart (this repo clamps with a 0.06 unit gap, `clampCrossoverUnit`). The
  engine tolerates the wrong order for an empty split (row above).
- **A macro's effective value exists in the engine only.** The main thread holds the knob's field value and the
  mapping's min/max offsets; the clamped sum the engine applies is not observable from the SDK (this repo computes it
  for display, `effectiveUnit` in `src/lib/fxBundlerMacros.ts`, and the macro rows measure that it matches).

## Not covered

- **No row exercises a non-empty Stereo Split** (an effect in the L or R layer); only its empty pass-through is checked.
- The late-insert behaviour is not part of the offline page; it has its own live page, below.

## Reading a later run

Expect every row OK except the three `empty-frequency-split-*` rows, which read `differs` at 1–2 ulps (this note's
candidate). A Frequency Split figure that grows past ~1e-6, any other row not OK, or an errored row is the finding. The
expectations are the manuals' claims, not a register of a previous run, so there is nothing to accept.

## Late insert into a composite cell, live (`fx-late-insert-debug-demo.html`)

Claim: an effect inserted into an FX Composite cell after the project opened is heard. Rig: one Tape looping a 997 Hz
sine at 0.25 on both channels (1 s source, 997 whole cycles), an FX Composite with one empty layer on the unit at
load, the master Maximizer left in (0.25 is far under its threshold; the base reads -15.05 dB mean-square, exactly a
0.25 sine, so it did not limit). Tap: an `AnalyserNode` on output 0 of the engine worklet (`engineTap`), mean square
over a 1 s window after a 0.5 s settle, in the Playwright Chrome, a real click on Run, tab visible. The edits go through
`project.editing.modify` while the transport plays.

Prediction from the composite's own values (dry -inf dB, wet 0 dB, layer gains 0 dB, read off the adapter): level =
|dry + wet * sum of layer gains|. Phase 1: layer 1 at -12 dB, 0.251 against 1, so -12.0 dB. Phase 2: layer 2 holds a
Stereo Tool with invert-l and invert-r on at unity, summed with the attenuated layer 1: |0.251 - 1| = 0.749, so
-2.51 dB against the base.

| Page rate | Bypass (control) | Phase 1 (predicted -12.00) | Phase 2 (predicted -2.51) | Verdict |
|---|---|---|---|---|
| 48 000 Hz | +0.001 dB (restored +0.000) | -12.000 dB | -2.512 dB | heard |
| 44 100 Hz | -0.003 dB (restored -0.005) | -12.001 dB | -2.512 dB | heard |

Positive control: bypassing the empty composite leaves the level unchanged within 0.5 dB (pass-through); the phase-1
drop is the instrument firing. SDK 0.1.4: a Stereo Tool inserted into a cell, and a new layer holding one, while
playing are both heard, to within 0.01 dB of the arithmetic. The output device was not recorded (an engine-output tap,
independent of it).
