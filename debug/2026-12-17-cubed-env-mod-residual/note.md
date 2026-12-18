# Cubed at Env Mod 0: the cutoff still moves with the envelope

**Status:** measured on `@opendaw/studio-sdk@0.1.8` (BUG PRESENT at both page rates), filed as [openDAW#638](https://github.com/andremichelle/openDAW/issues/638) (2026-12-17). A question (is the
manual or the engine meant?). Posted text: [`drafts/posted-openDAW-638-cubed-env-mod-residual.md`](./drafts/posted-openDAW-638-cubed-env-mod-residual.md).
**Answer (0.1.9, 2026-12-18):** **the device is meant**; the manual is corrected, the issue is closed.
**Found by:** the instrument contract audit's set-up ([note](../2026-12-17-instrument-contract/note.md), First runs:
Cubed's pitch scenes open the cutoff because Env Mod 0 leaves `env_mod_residual` on it).
**SDK source read at:** openDAW checkout `e3585b67a` (the 0.1.8 release).

## Repro

[`instrument-claims-debug-demo.html?row=cubed-env-mod`](../../instrument-claims-debug-demo.html), a real click on Run
once "Ready" shows; then `&rate=44100`. Offline, silent, no hardware, one run per load. Readers and judge:
`src/lib/audit/instrumentClaims.ts` (tests beside it). Outcome on `#verdict[data-cubed-env-mod]`, the figure on
`data-cubed-span-db`.

Cubed (pattern 0 selected, its 64 steps inactive) holds key 36 for 2 s at velocity 0.5 (under the accent threshold,
`cubed.md:184`), Resonance 0. Harmonic 5 (327 Hz) is read against harmonic 1 (65.4 Hz) every 20 ms from 10 ms to 1.8 s
after the note, each read over six periods under a Hann window. Three scenes:

| scene | Env Mod | Cutoff | role |
|---|---|---|---|
| `env-mod-0` | 0 | 0 | the claim |
| `control-swept` | 1 | 0 | positive control: a sweep the reader must see (span ≥ 3 dB) |
| `control-static` | 0 | 1 | the cutoff far above both harmonics: the reader must see under 1 dB move |

BUG PRESENT: both controls hold, harmonic 1 stays over −60 dBFS in every read, and at Env Mod 0 the ratio moves by
3 dB or more, falling (first read 3 dB or more above the last). FIXED: under 1 dB at Env Mod 0. Anything else
INCONCLUSIVE. The reader's own static control is in Node (`instrumentClaims.test.ts`): a fixed spectrum reads under
0.05 dB, the same under a falling level under 0.2 dB, harmonic 5 falling 6 dB reads 5..6.5 dB.

## What happens

`cubed.md:61`: "How far the envelope pushes the cutoff. At 0% the filter stays where **Cutoff** sets it and the sound
is static." Read from the source, at Env Mod 0 the envelope still pushes the cutoff up by `env_mod_residual` of its
full depth, so the filter opens on each note and closes as the envelope falls.

## Measured

Chrome 158 (the user's Chrome, a real click, a fresh load each), macOS, offline renders at page rates 48 000 and
44 100 Hz, 2026-12-17, one run each on commit `7f2da4e` (`?row=all`; summaries
`.verify-output/instrument-claims-1797548041680.json` and `-1797548085670.json`, not committed). `data-cubed-env-mod`
BUG PRESENT at both rates. 90 reads per scene.

| scene | Env Mod | Cutoff | h5 − h1 span dB | first dB | last dB | quietest h1 dBFS |
|---|---|---|---|---|---|---|
| `env-mod-0` | 0 | 0 | 5.53 / 5.53 | −25.68 / −25.68 | −31.21 / −31.21 | −52.6 / −52.6 |
| `control-swept` | 1 | 0 | 22.79 / 22.80 | −16.93 / −16.93 | −39.73 / −39.73 | −56.6 / −56.6 |
| `control-static` | 0 | 1 | 0.20 / 0.20 | −13.41 / −13.41 | −13.61 / −13.61 | −46.1 / −46.1 |

(48 kHz / 44.1 kHz.) At Env Mod 0 the ratio falls 5.53 dB over the note; the swept control moves 22.8 dB, the
far-cutoff control 0.20 dB. The figures match the model's (5.53, 22.71, 0.21; the classifier's additive model of
`voice.rs`, a band-limited saw through the ladder with the VCA left out) within 0.1 dB. The `control-static` scene is
not a held cutoff: the residual still sweeps there, far above both harmonics. A held cutoff reads 0.00 dB in the model
and under 0.05 dB on a synthesized fixed spectrum in `instrumentClaims.test.ts`.

## Not measured

Accented notes (the accent sweep, `voice.rs:213`, is a separate path); Cubed's own sequencer; Resonance above 0;
Decay other than the default 0.5.

## Mechanism (read from the source, not measured)

- `crates/stock-devices/device-cubed/src/voice.rs:205-206`: `mod_amount = env_mod_residual + (1 − env_mod_residual)
  · envmod`; `ln_env = env_mod_depth · mod_amount · curved − env_mod_floor · envmod`. At Env Mod 0: `ln_env =
  2.780303 · 0.20359 · curved`, up to 0.566 (the cutoff × 1.76, about 0.82 octave) at the envelope's peak.
- `generated.rs:90-92`: `env_mod_residual: 0.20359`, `env_mod_depth: 2.780303`, `env_mod_floor: 0.499877`.
- `voice.rs:139`: every retriggered note sets the envelope to 1; `voice.rs:183` halves it every Decay / 2
  (`voice.rs:176-179`: 238..2678 ms over the Decay knob).
- `voice.rs:217-218`: the cutoff is `exp(ln_base + ln_env + ln_accent)`.
- `generated.rs:1-5`: the constants are generated from a calibrated model of the hardware ("The frozen v3
  calibration"); the residual looks deliberate. The manual's "static" is what the question is about.

## After a fix

If the manual changes, the page keeps reading BUG PRESENT and the claim is reworded (the row then measures the new
sentence). If the engine drops the residual at 0 %, the row reads FIXED.

## Internal (never in the issue)

The audit's Cubed pitch overrides (Cutoff 1) already work around this; nothing in the audit changes either way.

## Answer on 0.1.9 (2026-12-18)

`cubed.md:61` now says "At 0% a small sweep remains, as on the original unit: the filter opens a little on every note and
closes as the envelope falls". The device did not change: the span is 5.53 dB at both page rates, as on 0.1.8. The page's
judge follows the corrected text: a small falling sweep at Env Mod 0 (3 dB or more, less than Env Mod 1's) reads FIXED,
a static filter or a sweep as large as Env Mod 1's reads BUG PRESENT. It reads FIXED at both page rates
(`instrument-claims-1797615713819.json`, `instrument-claims-1797615714814.json`).
