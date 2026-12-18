# Random modulator: Levels 1 stays continuous

**Status:** measured on `@opendaw/studio-sdk@0.1.8`, filed as [openDAW#633](https://github.com/andremichelle/openDAW/issues/633) (2026-12-17). A manual-wording question. Posted text: [`drafts/posted-openDAW-633-random-levels-one.md`](./drafts/posted-openDAW-633-random-levels-one.md).
**Answer (0.1.9, 2026-12-18):** **the engine is meant**; the manual is corrected, the issue is closed.
**Found by:** the modulation audit ([note](../2026-12-17-modulation/note.md)), row `random-levels-one`.
**SDK source read at:** openDAW checkout `e3585b67a` (the 0.1.8 release).

## Repro

`modulation-audit-debug-demo.html?row=random-levels-one-continuous` (or `?family=random`), a real click on Run audit once
"Ready" shows; then `&rate=44100`. Offline, silent, no hardware.

## What happens

The manual (§8, Random): "Levels quantises the output to that many values. At 0 it stays continuous". The field
accepts 1 (`levels` is an int32 with `constraints: {min: 0, max: 32}`). At Levels 1 the output is not one value: it is
continuous, exactly as at 0.

## Measured

Chrome 159 (Playwright, real click), macOS, page rates 48 000 and 44 100 Hz, 2026-12-17, one full run each
(summaries `modulation-summary-1797534381315.json`, `modulation-summary-1797534401423.json`). Random at 1/16, 240 bpm,
seed 4242, Levels 1 on A and its Levels-0 twin (the same seed) on B, 3 s (48 steps); identical at both rates.

| | Levels 1 (A) | Levels 0 (B) |
|---|---|---|
| distinct held values (bit for bit) | 48 of 48 | 48 of 48 |
| nearest two values | steps 18 and 45, 6.26e-7 apart | (the twin) |
| a step at the unmodulated base | none | — |

`random-levels-quantise` (Levels 5: at most five values on an even grid) and `random-levels-zero-continuous` hold in
the same runs, so the quantiser works from 2 up.

## Not measured

Live playback; Levels 1 with Bias or Focus.

## Mechanism (read from the source, not measured)

`quantize` (`crates/engine/src/modulation.rs:183-189`) returns the value unchanged when `levels < 2`; its TypeScript
mirror `RandomModulatorBoxAdapter.#quantize` (`packages/studio/adapters/src/modulation/RandomModulatorBoxAdapter.ts:60-65`)
does the same. The schema comment on the field says only "0 stays continuous"
(`packages/studio/forge-boxes/src/schema/std/modulators/RandomModulatorBox.ts:26`). One value on a −1..+1 grid has no
even place to sit, so continuous at 1 may well be the intent; the manual does not say.

## After a fix

If the manual says "At 0 or 1 it stays continuous", the row's claim is rewritten to it and reads `as-claimed`. If
Levels 1 becomes one value, the row reads `as-claimed` as written.

## Internal (never in the issue)

Possibly one manual issue with the loop, Steps Random and Random Phase questions; the grouping is the user's.

## Answer on 0.1.9 (2026-12-18)

§8 now says "At 0 and 1 it stays continuous". The row is `random-levels-one-continuous` now: 48 distinct values in 48
steps is the claim, one value reads `differs`. As-claimed at both page rates (`modulation-summary-1797620300623.json` (48 kHz), `modulation-summary-1797620301640.json` (44.1 kHz)).
