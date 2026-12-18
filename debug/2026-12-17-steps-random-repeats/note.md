# Steps in Random Mode: a cycle repeats some steps and skips others

**Status:** measured on `@opendaw/studio-sdk@0.1.8`, filed as [openDAW#635](https://github.com/andremichelle/openDAW/issues/635) (2026-12-17). A manual-wording question. Posted text: [`drafts/posted-openDAW-635-steps-random-repeats.md`](./drafts/posted-openDAW-635-steps-random-repeats.md).
**Answer (0.1.9, 2026-12-18):** **the engine is meant**; the manual is corrected, the issue is closed.
**Found by:** the modulation audit ([note](../2026-12-17-modulation/note.md)), row `steps-random-reorders`.
**SDK source read at:** openDAW checkout `e3585b67a` (the 0.1.8 release).

## Repro

`modulation-audit-debug-demo.html?row=steps-random-picks-per-position` (or `?family=steps`), a real click on Run audit once
"Ready" shows; then `&rate=44100`. Offline, silent, no hardware. The row reads each step's held value, maps it to the
pattern index that sends it, and checks every 8-step cycle for each index once.

## What happens

The manual (§7, Steps): "Mode folds the step order: Forward, Backward, Ping-Pong, Alternate or Random" and "Random
reorders per cycle rather than running an endless stream, so it replays identically from the same position." "Folds
the step order" and "reorders" read as a permutation of the pattern each cycle. The engine picks each step of a cycle
independently, so a cycle can play a step several times and leave others out. It does replay identically from the
same position (`steps-random-replays` holds).

## Measured

Chrome 159 (Playwright, real click), macOS, page rates 48 000 and 44 100 Hz, 2026-12-17, one full run each
(summaries `modulation-summary-1797534381315.json`, `modulation-summary-1797534401423.json`). 8 distinct step values,
1/16 at 240 bpm, Random Mode, 3 s (six cycles); identical at both rates.

| cycle | pattern indices played | distinct | left out |
|---|---|---|---|
| 0 | 1 3 3 6 3 6 1 5 | 4 | 0, 2, 4, 7 |
| 1 | 7 6 0 3 6 3 4 3 | 5 | 1, 2, 5 |
| 2 | 3 7 2 4 7 1 3 7 | 5 | 0, 5, 6 |
| 3 | 1 7 7 3 2 7 0 7 | 5 | 4, 5, 6 |
| 4 | 5 6 1 7 0 4 5 2 | 7 | 3 |
| 5 | 3 0 3 2 5 6 2 4 | 6 | 1, 7 |

All 48 steps held a pattern value; no cycle played the forward order.

## Not measured

Counts other than 8; live playback.

## Mechanism (read from the source, not measured)

`StepsState::resolve_index` (`crates/engine/src/modulation.rs:137-146`) maps step `local` of cycle `cycle` through
`random_index(cycle, local, count)` (`:191-196`): a hash of the cycle and the step, modulo the count. Each step's
index is drawn on its own, so nothing keeps two steps of one cycle apart. The crate's own test
(`the_random_direction_is_stable_per_cycle`, `:1077-1090`) checks that a cycle replays, that a later cycle differs and
that every index stays inside the pattern; it does not check that a cycle holds each step once.

## After a fix

If Random becomes a permutation per cycle, the row reads `as-claimed`. If the manual is reworded (each step drawn
from the pattern), the row's claim is rewritten to the new words.

## Internal (never in the issue)

Possibly one manual issue with the loop, Levels 1 and Random Phase questions; the grouping is the user's.

## Answer on 0.1.9 (2026-12-18)

§7 now says "Random picks a step at random for every position, so a step can repeat within a cycle and another can be
left out. The pick depends only on the position, so it replays identically." The row is `steps-random-picks-per-position`
now: at least one of six cycles must repeat a step, the cycles must not all be the same, and the order must be no fixed Mode's. As-claimed at both page rates (`modulation-summary-1797620300623.json` (48 kHz), `modulation-summary-1797620301640.json` (44.1 kHz)).
