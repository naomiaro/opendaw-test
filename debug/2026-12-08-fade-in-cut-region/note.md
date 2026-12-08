# Fade-in on a cut or copied region

**Question:** does a fade-in set on a region that `RegionEditing.cut()` or `copyTo()` created apply?
`src/demos/playback/CLAUDE.md` said since 2026-04-09 (the TypeScript engine) that it "may not take effect in the
audio engine, even when values read back correctly". Checked while preparing the `opendaw` skill, which
carries only claims that hold on the release it targets.

**Answer on SDK 0.0.192: it applies,** in the transaction that made the region and in a later one. Not a defect;
the CLAUDE.md entry is replaced.

## Page

`fade-in-cut-region-debug-demo.html[?rate=48000|44100][&row=all|<id>]` (unlisted). A 4 s, 0.5-amplitude 440 Hz
sine (generated in memory) plays through one Tape at 120 bpm, the master Maximizer removed. Every row leaves a
right-hand region at 2 s (one bar) with a one-beat (0.5 s) linear fade-in (slope 0.5), renders 0–4 s offline and
reads the RMS 30–50 ms into the fade (`early`) and at its midpoint, 240–260 ms (`mid`), each against the RMS
250–450 ms after the fade. A linear fade reads about 0.08 and 0.5; a fade that did not apply reads about 1. The
page refuses to render a row whose right-hand region does not hold the fade-in in the box graph.

Rows: `direct` (control: two regions built directly, the right one created with its fade), `cut-then-fade`,
`cut-and-fade` (cut and fade in one transaction), `copy-then-fade`, and `cut-no-fade` (control: a cut and no fade,
which must read unfaded, so the engine itself shows the reader telling the two apart). Each row carries the
verdict it must read; the status line names any row that does not. Reader and verdict:
`src/lib/audit/fadeInCutRegion.ts`, tests beside it (a fade, no fade, a quarter-length fade, silence).

## Run — 2026-12-08, SDK 0.0.192, Playwright Chromium, offline

| rate | direct | cut-then-fade | cut-and-fade | copy-then-fade | cut-no-fade |
|---|---|---|---|---|---|
| 48000 | applied (early 0.081, mid 0.504) | applied (same) | applied (same) | applied (same) | not-applied (early 1.003, mid 1.009) |
| 44100 | applied (early 0.081, mid 0.504) | applied (same) | applied (same) | applied (same) | not-applied (early 1.003, mid 1.009) |

"Done: every row as expected (5)" at both rates.

Reference RMS 0.3536 on every row (0.5/√2). The four fade rows agree to every printed digit at each rate; the raw
values differ between the rates in the fifth decimal, so both are real renders.
