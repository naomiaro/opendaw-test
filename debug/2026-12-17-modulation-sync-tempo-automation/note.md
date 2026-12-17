# Modulation: under tempo automation a Sync LFO advances at the stored bpm, not the automated tempo

**Status:** measured on `@opendaw/studio-sdk@0.1.8`, not filed. Draft waiting for a read:
[`drafts/TO-REVIEW-openDAW-modulation-sync-tempo-automation.md`](./drafts/TO-REVIEW-openDAW-modulation-sync-tempo-automation.md).
One measurement is still open (below: a stored bpm that differs from both lane values).
**Found by:** the modulation audit ([note](../2026-12-17-modulation/note.md)), row `sync-under-tempo-automation`.
**SDK source read at:** openDAW checkout `e3585b67a` (the 0.1.8 release).

## Repro

`modulation-audit-debug-demo.html?row=sync-under-tempo-automation`, a real click on Run audit once "Ready" shows;
then `&rate=44100`. Offline, silent, no hardware. The row first measures each bar's tick spacing in the probe's stem
(a parameter update every 10 pulses) and errors unless both bars ran at the tempo the lane wrote, so a `differs` is the
modulator, not the reader. It then fits every tick against one turn per 960 pulses.

## What happens

The manual (§5): "Sync locks to the tempo, from 8 bars down to 1/32." A 1/4 Sync sine on a project whose tempo lane
steps from 187.5 to 240 bpm at the bar line: in the first bar it is on one turn per beat; after the step the
parameter updates come at 240 bpm (the lane plays), but the sine keeps advancing by 187.5 bpm's pulses per quantum, so
it turns at 187.5/240 of a turn per beat and falls behind the beat for the rest of the render.

## Measured

Chrome 159 (Playwright, real click), macOS, page rates 48 000 and 44 100 Hz, 2026-12-17, one full run each
(summaries `modulation-summary-1797534381315.json`, `modulation-summary-1797534401423.json`). The scene's stored
(`TimelineBox`) bpm is 187.5, the lane's first value; the lane is a step to 240 at pulse 3840.

| page rate | tick spacing, bar 1 / bar 2 (frames) | ticks off | first off | worst |
|---|---|---|---|---|
| 48 000 | 160 / 125 (187.5 / 240 bpm, as the lane wrote) | 382 of 768, all after the step | tick 386 (quantum 481, pulse 3860): 0.520934 against 0.526788 | 7.99e-1 at tick 601 |
| 44 100 | 147 / 115 (187.5 / 240 bpm) | 382 of 768, all after the step | tick 386 (quantum 442, pulse 3860): 0.522784 against 0.529153 | 7.99e-1 at tick 600 |

The first four off ticks of each run, read back through the sine (turn = asin((v − 0.5) / 0.4) / 2π, in pulses
since the bar line), sit on 8.000, 16.000, 24.000, 32.000 pulses at 48 kHz and 8.708, 17.415, 26.123, 34.830 at
44.1 kHz: whole multiples of one quantum's pulses at 187.5 bpm (128 / 48000 × 3.125 × 960 = 8.000; at 44.1 kHz
8.7075). At 240 bpm a quantum is 10.24 pulses (9.36 at 44.1 kHz). So after the step every quantum advances by 187.5
bpm's pulses, including the second one: the modulator does not take the new tempo a quantum late; it does not take it.

## Not measured yet

- 187.5 is both the stored bpm and the first bar's tempo, so the measurement does not tell "the stored bpm" from "the
  tempo the modulator started with". Run to separate them: in `src/lib/audit/modulationRows/transport.ts`, the `TEMPO`
  scene's `bpm: TEMPO_FROM` set to `bpm: 170` (a local edit, not committed), then
  `modulation-audit-debug-demo.html?row=sync-under-tempo-automation` at 48 kHz. Read from the source (below), the
  prediction is: ticks off in bar 1 as well, the first at quantum 1, each quantum advancing by 7.2533 pulses (170 bpm)
  in both bars, the spacing premise still holding (the lane drives the transport). With a stored bpm far enough off
  that a quantum's pulses differ by more than half a quantum (e.g. 150 against 240: 6.4 against 10.24 pulses), the
  engine re-anchors every quantum instead (`continuous` fails), so such a bar would read on the model.
- Live playback; a ramped (linear) tempo lane; Free (it advances by seconds, not pulses, and is not affected by
  reading).

## Mechanism (read from the source, not measured)

- Each quantum, `Engine::render` first applies the stored bpm to the transport:
  `self.transport.set_bpm(self.controls.bpm.get())` (`crates/engine/src/lib.rs:2164`); `set_bpm` sets both the live
  and the nominal bpm (`crates/transport/src/transport.rs:122`).
- Then `advance_modulation` (`lib.rs:2200`, body `:2754-2781`) takes
  `quantum_pulses = samples_to_pulses(RENDER_QUANTUM, self.transport.bpm(), sample_rate)` (`:2757-2758`): at this point
  `transport.bpm()` is the stored bpm. The modulators advance by those pulses (`:2768`).
- Only afterwards does `render_quantum` (`lib.rs:2232`) evaluate the tempo lane at the quantum's start and set the
  live bpm (`transport.rs:231`, `eval_tempo` `:389-394`), which moves the song position at the automated tempo.
- The modulators' expected position is then `position + quantum_pulses` (`lib.rs:2779`). At 187.5 against 240 the
  difference per quantum (2.24 pulses at 48 kHz) is under half a quantum (4.0), so the next quantum is `continuous`
  and the error accumulates instead of being re-anchored.

## After a fix

`sync-under-tempo-automation` reads `as-claimed` at both rates (every tick on one turn per 960 pulses).

## Internal (never in the issue)

Nothing.
