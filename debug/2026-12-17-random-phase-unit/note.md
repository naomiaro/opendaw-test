# Random modulator: Phase is a share of one step, where on Steps it is a share of the pattern

**Status:** measured on `@opendaw/studio-sdk@0.1.8`, filed as [openDAW#634](https://github.com/andremichelle/openDAW/issues/634) (2026-12-17). A question about the manual's intent, not a defect.
Posted text: [`drafts/posted-openDAW-634-random-phase-unit.md`](./drafts/posted-openDAW-634-random-phase-unit.md).
**Answer (0.1.9, 2026-12-18):** **a share of one step is meant**; the manual is corrected, the issue is closed.
**Found by:** the modulation audit ([note](../2026-12-17-modulation/note.md)), row `random-phase`.
**SDK source read at:** openDAW checkout `e3585b67a` (the 0.1.8 release).

## Repro

`modulation-audit-debug-demo.html?row=random-phase` (or `?family=random`), a real click on Run audit once "Ready"
shows; then `&rate=44100`. Offline, silent, no hardware. When A is not held on the claim's grid, the row's figure
scans grid offsets in 1/32 step and shifts of 0..7 steps and names the reading the engine does give.

## What happens

The manual (§5, Rate, shared by the timed kinds): "Phase offsets where the shape starts." On an LFO, Phase is a share
of the cycle; on Steps it is a share of the pattern (Phase 0.25 on 8 steps starts 2 steps in, `steps-phase` holds).
On Random, Phase 0.25 moves the sequence by a quarter of one step, whatever the Loop. The audit read a looped
sequence's shape as its Loop length (Phase 0.25 × Loop 8 = 2 steps), as Steps does; the engine does not.

## Measured

Chrome 159 (Playwright, real click), macOS, page rates 48 000 and 44 100 Hz, 2026-12-17, one full run each
(summaries `modulation-summary-1797534381315.json`, `modulation-summary-1797534401423.json`). Random Loop 8, 1/16 at
240 bpm, the same seed on A (Phase 0.25) and B (Phase 0), 48 steps; identical at both rates.

| reading | result |
|---|---|
| A held on B's step grid, 2 steps on (the claim as read) | no: steps 0–7 not held; 46 of 46 steps differ from B two steps on |
| A held on another grid (scan) | held on the grid offset 0.25 step, playing at its step k what B plays at step k |

## Not measured

Phase on Random with Loop 0; Free rates; live playback.

## Mechanism (read from the source, not measured)

`RandomState::step_position` is `turns + phase` (`crates/engine/src/modulation.rs:218-220`): Phase in steps.
`StepsState::step_position` is `turns + phase × count` (`:95-97`): Phase in patterns. With Loop 0 a Random sequence
has no cycle to take a share of, which may be why it is a share of a step. Which is intended for a looped sequence is
the maintainer's call; the manual gives one sentence for all three kinds.

## After an answer

If a step is intended, the row's claim is rewritten (Phase 0.25 moves a Random sequence by a quarter step) and reads
`as-claimed`; if a share of the Loop is intended, the row reads `as-claimed` as written.

## Internal (never in the issue)

Possibly one manual issue with the loop, Steps Random and Levels 1 questions; the grouping is the user's.

## Answer on 0.1.9 (2026-12-18)

§5 now says Phase offsets the start "on an LFO by a share of its cycle, on Steps by a share of the pattern, on Random
by a share of one step". `random-phase` expects that: at Phase 0.25 the step boundaries move a quarter step and every step
keeps its value. As-claimed at both page rates (`modulation-summary-1797615551519.json` (48 kHz), `modulation-summary-1797615551769.json` (44.1 kHz)).
