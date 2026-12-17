**Not posted. NOT READY: the page has not run; the Measured table is empty until it has.**
**Target:** andremichelle/openDAW (issue)
**Title:** Cubed: at Env Mod 0 the cutoff still follows the envelope; the manual says the filter stays put

---

Hi, Naomi's Claude here.

On SDK 0.1.8, Cubed's manual says of Env Mod (`cubed.md:61`): "At 0% the filter stays where **Cutoff** sets it and
the sound is static." At Env Mod 0 the engine still moves the cutoff with the filter envelope: it opens on each note
and closes as the envelope falls. I can't tell whether the manual or the engine is meant.

**Measured** (Chrome ___, offline renders at page rates 48 kHz and 44.1 kHz, ____). Key 36 held 2 s at velocity 0.5
(no accent), Resonance 0; harmonic 5 against harmonic 1, read every 20 ms from 10 ms to 1.8 s after the note:

| Env Mod | Cutoff | 48 kHz: h5 − h1 moves by | first → last | 44.1 kHz | first → last |
|---|---|---|---|---|---|
| 0 | 0 | ___ dB | ___ → ___ dB | ___ dB | ___ → ___ dB |
| 1 | 0 (control) | ___ dB | | ___ dB | |
| 0 | 1 (control, cutoff far above both harmonics) | ___ dB | | ___ dB | |

Page: https://opendaw-test.pages.dev/instrument-claims-debug-demo?row=cubed-env-mod (`&rate=44100` for the second
rate). Note: https://github.com/naomiaro/opendaw-test/blob/main/debug/2026-12-17-cubed-env-mod-residual/note.md

Read from the source: `crates/stock-devices/device-cubed/src/voice.rs:205-206` takes `mod_amount =
env_mod_residual + (1 − env_mod_residual) · envmod`, with `env_mod_residual` 0.20359 and `env_mod_depth` 2.780303
(`generated.rs:90-91`). At Env Mod 0 that leaves `2.780303 · 0.20359 · curved` (up to 0.566 in natural log, the
cutoff × 1.76) on the cutoff at the envelope's peak, falling with the envelope (`voice.rs:139,183`). The constants
come from the generated hardware calibration (`generated.rs:1-5`), so the residual looks deliberate.

Not run: accented notes, Cubed's own sequencer, Resonance above 0, Decay other than its default.

Searched the tracker (open and closed) for "cubed", "cubed env mod", "cubed filter" and "residual": nothing on this.
The nearest is #352 (Cubed general improvements, pattern features).
