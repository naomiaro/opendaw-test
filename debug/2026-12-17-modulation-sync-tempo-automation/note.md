# Modulation: under tempo automation a Sync LFO advances at the stored bpm, not the automated tempo

**Status:** measured on `@opendaw/studio-sdk@0.1.8`, filed as [openDAW#632](https://github.com/andremichelle/openDAW/issues/632) (2026-12-17). Posted text: [`drafts/posted-openDAW-632-modulation-sync-tempo-automation.md`](./drafts/posted-openDAW-632-modulation-sync-tempo-automation.md).
**Answer (0.1.9, 2026-12-18):** **fixed**; `sync-under-tempo-automation` reads as-claimed at both page rates, the issue is closed.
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

### The stored bpm, separated from the first tempo

187.5 is both the stored bpm and the first bar's tempo in the audit's scene, so two more runs changed only the stored
bpm (a local edit of the `TEMPO` scene's `bpm` in `src/lib/audit/modulationRows/transport.ts`, reverted after; the
lane unchanged, 187.5 → 240), 48 kHz, `?row=sync-under-tempo-automation`, 2026-12-17. In both the tick-spacing premise
held (the row read `differs`, not an error), so the transport followed the lane.

| stored bpm | summary | ticks off | first four off (quantum), got against expected | read back as pulses since pulse 0 |
|---|---|---|---|---|
| 170 | `modulation-summary-1797534921008.json` | 767 of 768, from tick 1 (quantum 1) | 0.518982 / 0.520934, 0.537921 / 0.541811, 0.556775 / 0.562574, 0.594057 / 0.603528 (quanta 1, 2, 3, 5) | 7.253, 14.507, 21.760, 36.267 = 7.2533 a quantum (170 bpm; 187.5 bpm is 8.000) |
| 150 | `modulation-summary-1797534954939.json` | 383 of 768, bar 1 only | 0.516750 / 0.520934, 0.533471 / 0.541811, 0.550133 / 0.562574, 0.583165 / 0.603528 (quanta 1, 2, 3, 5) | 6.4, 12.8, 19.2, 32.0 = 6.4 a quantum (150 bpm) |

At 170 the modulator advances by the stored bpm's pulses in both bars. At 150 it does in bar 1, and bar 2 is on the
model: there a quantum is 10.24 pulses against the modulator's 6.4, more than half a quantum apart, so the engine
re-anchors to the song position every quantum (below). A first 150 attempt ran a stale cached module and returned the
170 figures; it is discarded.

## Not measured

Live playback; a ramped (linear) tempo lane; Free (it advances by seconds, not pulses); the 44.1 kHz rate for the
stored-bpm runs.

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

## Answer on 0.1.9 (2026-12-18)

A Sync modulator advances by the distance the song position moved in the quantum (`f4e353e3d`, `TempoMap::is_automated`
and `pulses_after`), not by the stored bpm. Measured: through the step 187.5 → 240 bpm the Sync sine stays on the model,
worst 5.9e-8 at 48 kHz (`modulation-summary-1797620300623.json` (48 kHz), `modulation-summary-1797620301640.json` (44.1 kHz)). The one-off runs with other stored bpms were not repeated.
