# Modulation: a loop jump re-phases Sync and Free, where the manual says it does not

**Status:** measured on `@opendaw/studio-sdk@0.1.8`, filed as [openDAW#631](https://github.com/andremichelle/openDAW/issues/631) (2026-12-17). Posted text: [`drafts/posted-openDAW-631-modulation-loop-rephase.md`](./drafts/posted-openDAW-631-modulation-loop-rephase.md).
**Answer (0.1.9, 2026-12-18):** **the engine is meant**; the manual is corrected, the issue is closed.
**Found by:** the modulation audit ([note](../2026-12-17-modulation/note.md)), rows `loop-does-not-rephase-sync` and
`loop-does-not-rephase-free`.
**SDK source read at:** openDAW checkout `e3585b67a` (the 0.1.8 release).

## Repro

`modulation-audit-debug-demo.html?row=realign-at-loop-jump` (or `?family=transport`), a real click on Run audit once
"Ready" shows; then `&rate=44100`. Offline, silent, no hardware. The row is self-classifying: `as-claimed` when the passes
are identical. On 0.1.8 the finding was read on two rows since removed, `loop-does-not-rephase-sync` and `-free`, which
held the manual's old sentence and read `differs` on identical passes.

## What happens

The manual (`modulation.md` §5, Rate) says two things about a loop jump in one paragraph: "both re-align to the song
position when you pause, resume, locate or hit a loop jump", then "Between those they free-run, so a loop does not
re-phase them and a long modulator drifts across repeats instead of repeating with them." The engine does the first:
at each loop wrap both a Sync and a Free LFO land back on the phase of the loop start, so a modulator longer than the
loop repeats with every pass instead of drifting across them.

## Measured

Chrome 159 (Playwright, real click), macOS, page rates 48 000 and 44 100 Hz, 2026-12-17, one full run each
(summaries `modulation-summary-1797534381315.json`, `modulation-summary-1797534401423.json`). Scene: a 1-bar loop at
187.5 bpm (a bar is 480 quanta at 48 kHz, 441 at 44.1 kHz), three passes; A a 2-bar Sync sine (half a turn a pass), B
a 0.25 Hz Free sine (0.32 turn a pass), each base 0.5, depth 0.4.

| row | 48 kHz | 44.1 kHz |
|---|---|---|
| `loop-does-not-rephase-sync` (A, pass 2 against pass 1, must differ) | differs: no tick differs by more than 2.38e-7 | same |
| `loop-does-not-rephase-free` (B, pass 2 against pass 1, must differ) | differs: no tick differs by more than 2.38e-7 | same |
| `realign-at-loop-jump` (every pass equals the first) | as-claimed | as-claimed |

A drifting 2-bar sine would read the sine inverted on pass 2 (half a turn on); the passes are identical to float
precision. The judge's own positive controls (`control-*` rows) all read `differs` in the same runs.

## Not measured

Live playback (offline renders only). A loop whose length is not a whole number of quanta at 48 kHz is measured at
44.1 kHz only through the 187.5 bpm bar (the first quantum of each pass is left out there, the audit's anchor
granularity).

## Mechanism (read from the source, not measured)

- `crates/engine/src/lib.rs:2754-2781` `advance_modulation`: each quantum compares the transport's position with the
  position the modulators expected (`modulation_position`); a jump of more than half a quantum is not `continuous`,
  and the modulators are re-anchored with `modulators.anchor(…, position)` instead of advanced. The comment at
  `:2760-2761` names the loop jump: "a loop jump moves only the song position, so the phase re-anchors on all four".
- `crates/engine/src/modulation.rs:357-366` `anchor`: the turn is set to `seconds × Free + position / Sync cycle`,
  i.e. the song position's phase, so after a wrap to the loop start the phase is the loop start's.

So the engine and the manual's first sentence agree, and the manual's second sentence describes the opposite. Which
one is meant is the maintainer's call.

## After a fix

If the manual's second sentence is dropped, the audit's two rows invert (they then claim the passes are identical,
which `realign-at-loop-jump` already reads). If the engine changes to free-run across loops, both rows read
`as-claimed` and `realign-at-loop-jump` reads `differs`.

## Internal (never in the issue)

Possibly one manual issue with the other wording questions from the same audit (Steps Random, Random Levels 1,
Random Phase); the grouping is the user's.

## Answer on 0.1.9 (2026-12-18)

§5 now says "So every pass of a loop starts on the same phase, and a modulator longer than the loop repeats with it."
The rows `loop-does-not-rephase-sync` and `-free` quoted the removed sentence and are gone; `realign-at-loop-jump`, which
always read the engine's rule, carries the new sentence and reads as-claimed at both page rates (`modulation-summary-1797620300623.json` (48 kHz), `modulation-summary-1797620301640.json` (44.1 kHz)).
