# Modulation: a Free LFO plays its first quantum after a resume at the free-running clock's phase

**Status:** measured on `@opendaw/studio-sdk@0.1.8`, filed as [openDAW#630](https://github.com/andremichelle/openDAW/issues/630) (2026-12-17). Posted text: [`drafts/posted-openDAW-630-modulation-free-resume-quantum.md`](./drafts/posted-openDAW-630-modulation-free-resume-quantum.md).
**Answer (0.1.9, 2026-12-18):** **fixed**; `realign-on-stop-play` reads as-claimed at both page rates, the issue is closed.
**Found by:** the modulation audit ([note](../2026-12-17-modulation/note.md)), row `realign-on-stop-play`.
**SDK source read at:** openDAW checkout `e3585b67a` (the 0.1.8 release).

## Repro

`modulation-audit-debug-demo.html?row=realign-on-stop-play` (or `?family=transport`), a real click on Run audit once
"Ready" shows; then `&rate=44100`. Offline, silent, no hardware. The row fits both probes from the second play against
a render from 0 and names every tick off the model.

## What happens

The manual (§5) says Sync and Free "re-align to the song position when you pause, resume, locate or hit a loop jump".
After a stop and a play, a Sync LFO is on the song position's phase from the first quantum. A Free LFO is not for one
render quantum (128 frames): that quantum carries the phase the free-running clock reached while the transport was
stopped. From the second quantum on it is on the song position's phase.

## Measured

Chrome 159 (Playwright, real click), macOS, page rates 48 000 and 44 100 Hz, 2026-12-17, one full run each
(summaries `modulation-summary-1797534381315.json`, `modulation-summary-1797534401423.json`). The offline renderer has
no pause: its stop rewinds to 0. Script: play 64 quanta, stop (rewind to 0), run 47 quanta stopped, play 128 quanta.
A: a 1/4 Sync sine; B: a 2 Hz Free sine (Sync Off); each base 0.5, depth 0.4, 240 bpm. Expected after the play: both
at the phase of song position 0, so 0.5 rising.

| page rate | A (Sync) from the play | B (Free) from the play | B's ticks off | B in quantum 0 |
|---|---|---|---|---|
| 48 000 | on the model, worst 5.52e-8 (131 ticks) | 2 of 131 off | ticks 0 and 1, both in quantum 0 | 0.899997 against 0.500000 |
| 44 100 | on the model, worst 5.35e-8 (143 ticks) | 2 of 143 off | ticks 0 and 1, both in quantum 0 | 0.895890 against 0.500000 |

The values in quantum 0 are a 2 Hz sine 47 quanta in: 47 × 128 frames is 0.1253 s at 48 kHz (0.2507 turn, sine 1.000,
0.5 + 0.4 = 0.9) and 0.1364 s at 44.1 kHz (0.2728 turn, sine 0.990, 0.896). So B's first quantum after the play reads
the phase of the time spent stopped, not of the song position.

## Not measured

- A real pause (stop without a rewind) and a live resume: the offline renderer cannot pause
  (`OfflineEngineRenderer.stop()` always rewinds). Read from code below, a live resume goes the same way.
- Steps and Random on Free: only the LFO is measured; they share `anchor` (read from code).

## Mechanism (read from the source, not measured)

- While stopped, the transport's free-running pulse keeps advancing one quantum per rendered quantum
  (`crates/transport/src/transport.rs:187-189`, `render_paused`); a stop with a rewind first sets it to 0 (`:150-157`).
- On the first quantum after `play`, `advance_modulation` (`crates/engine/src/lib.rs:2754-2781`) sees `playing`
  flip, so it is not `continuous` and calls `modulators.anchor(tempo_map.ppqn_to_seconds(free_running), position)`
  (`:2770`). `anchor` (`crates/engine/src/modulation.rs:357-359`) sets the turn to `seconds × Free + position / Sync
  cycle`: the Sync part from the song position (0), the Free part from the free-running pulse, which is the 47 stopped
  quanta.
- That quantum's `render_quantum` sets the free-running pulse to the song position (`transport.rs:369`). At the next
  quantum the free-running pulse is more than half a quantum from where the modulators expected it, so they are
  anchored again, now with the free-running pulse equal to the song position: B is on the model from quantum 1.

## After a fix

`realign-on-stop-play` reads `as-claimed` at both rates (B on the model from tick 0).

## Internal (never in the issue)

The size is one quantum (2.7 ms at 48 kHz) per resume; small, but a discontinuity on every resume of a Free LFO.

## Answer on 0.1.9 (2026-12-18)

The free-running clock is set to the song position before the first quantum after Play is resolved (`f4e353e3d`,
`advance_modulation` in `crates/engine/src/lib.rs`). Measured: every tick after the resume is on the model, worst 5.5e-8
at 48 kHz (`modulation-summary-1797615551519.json` (48 kHz), `modulation-summary-1797615551769.json` (44.1 kHz)).
