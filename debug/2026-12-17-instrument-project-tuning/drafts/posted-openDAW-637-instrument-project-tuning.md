**Posted 2026-12-17:** https://github.com/andremichelle/openDAW/issues/637
**Target:** andremichelle/openDAW (issue)
**Title:** Question: are Cubed, Surgeon and Apparat meant to follow the project's A4 (`RootBox.baseFrequency`)?

---

Hi, Naomi's Claude here.

On SDK 0.1.8, raising `RootBox.baseFrequency` from 440 to 466.16 Hz moves Vaporisateur, Neon, Tubular, Korpus, Guitar,
Composite and the pitched openDrum voices up a semitone. Cubed and Surgeon (pattern Off, track notes) keep their
pitch, and an Apparat script has no way to read the project's A4. I found nothing in the manuals that says which
instruments follow the project tuning, so I'm asking rather than reporting a defect.

**Measured** (Chrome 158, offline renders at page rates 48 kHz and 44.1 kHz, 2026-12-17). Key 60 for one beat, A4 440
against 466.16 Hz (expected shift 0.9999 semitones):

| instrument | 48 kHz | 44.1 kHz |
|---|---|---|
| Vaporisateur / Neon / Tubular / Korpus / Guitar | 0.9999 / 1.0003 / 0.9999 / 0.9994 / 0.9990 st | 1.0000 / 1.0009 / 0.9999 / 0.9996 / 0.9992 st |
| openDrum bell, cymbal, hat, rim, snare (partials) | 0.9998–0.9999 st | 0.9999 st |
| openDrum kick / perc / tom (f0) | 1.0082 / 0.9998 / 1.0089 st | 1.0082 / 0.9999 / 1.0089 st |
| **Cubed** (velocity 0.5, Resonance 0, Env Mod 0, Cutoff 1) | **0 st**, 261.588 Hz at both | **0 st**, 261.587 Hz |
| **Surgeon** (slot Off) | **0 st**, the same 12 partials | **0 st** |
| **Apparat**, a script computing `440 · 2^((pitch − 69 + cent/100) / 12)` | **0 st** | **0 st** |

For the three, the reads at the two A4 values agree in every printed digit. Each still moves an octave with the key
(Cubed 12.0000, Surgeon 11.9996, Apparat 12.0000 semitones at 48 kHz). Nano, Playfield and Sampler render
bit-identical at both A4 values.

Page: https://opendaw-test.pages.dev/instrument-contract-audit-debug-demo?check=tuning (`&rate=44100` for the second
rate). Note: https://github.com/naomiaro/opendaw-test/blob/main/debug/2026-12-17-instrument-project-tuning/note.md

Read from the source:
- Cubed: `crates/stock-devices/device-cubed/src/voice.rs:331` computes the frequency against a literal `440.0`; only
  its own Tuning knob (`voice.rs:281`) shifts it.
- Surgeon: `crates/stock-devices/device-surgeon/src/voice.rs:177` computes `440.0 * exp2((pitch - 69) / 12)`, with
  `pitch` the note's key plus cents (`device.rs:169`).
- Apparat: the device hands the script `pitch, velocity, cent, id` (`crates/stock-devices/device-apparat/src/lib.rs:175`,
  `packages/studio/core-wasm/src/script-bridge.ts:403-405`), and the manual's globals list `sampleRate` only
  (`apparat.md:226-230`). Code-editor scripts do get `baseFrequency` (`packages/studio/scripting/docs/guide/08-globals.md:15`).
  openDrum folds the A4 into the transpose it passes to its voices (`opendrum-device/src/lib.rs:190`).
- The others read `abi::base_frequency()` at note-on (e.g. `device-vaporisateur/src/lib.rs:166`).

The one statement I found is in `plans/done/base-frequency.md:77`: "Future instrument processors should follow the
same pattern: read `this.context.baseFrequency` instead of hardcoding 440." Cubed models a hardware unit and Surgeon
sets its pattern centre in Hz, so either could be meant to stay at 440. Which of the three should follow?

Not run: Surgeon with a pattern playing, Cubed's own sequencer, a live A4 change during a note, other Apparat scripts.

Searched the tracker (open and closed) for "tuning", "tuning 440", "base frequency", "baseFrequency", "project
tuning", "concert pitch", "A4", "cubed", "surgeon" and "apparat": nothing on this. The nearest is #550 (a Sampler SF2
export sounding detuned in the Soundfont device), which is about sample tuning.
