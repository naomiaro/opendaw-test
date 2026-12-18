# Cubed, Surgeon and Apparat do not follow the project's A4

**Status:** measured on `@opendaw/studio-sdk@0.1.8`, filed as [openDAW#637](https://github.com/andremichelle/openDAW/issues/637) (2026-12-17). A question (is the project tuning meant to reach these
instruments?), not a defect report: nothing user-facing says which instruments follow it. Posted text: [`drafts/posted-openDAW-637-instrument-project-tuning.md`](./drafts/posted-openDAW-637-instrument-project-tuning.md).
**Answer (0.1.9, 2026-12-18):** **fixed**: all three follow the project tuning; the issue is closed.
**Found by:** the instrument contract audit ([note](../2026-12-17-instrument-contract/note.md)), rows `tuning-*`.
**SDK source read at:** openDAW checkout `e3585b67a` (the 0.1.8 release).

## Repro

`instrument-contract-audit-debug-demo.html?check=tuning` (then `&rate=44100`), a real click on Run once "Ready" shows.
Offline, silent, no hardware. Each `tuning-<instrument>` row renders key 60 twice, with `rootBox.baseFrequency` at
440 and at 466.16 Hz (one semitone up, 0.9999 st), and reads the shift with the instrument's own reader (f0, spectral
partials, noise band or the render's hash). No page of its own: the audit's rows are the measurement.

## What happens

Every synthesizing instrument moves up a semitone with A4 at 466.16 Hz except three: Cubed and Surgeon (slot Off,
track notes) read the same pitch at both A4 values, and so does Apparat running a script that computes its frequency
against 440. The samplers (Nano, Playfield, Sampler) and the shaker render bit-identical, as the audit expects.

## What is documented (searched before drafting)

- The manuals: no instrument page mentions the project tuning (searched `packages/app/manual/public/` for "tuning",
  "440", "A4", "concert", "base frequency", "reference pitch"; the hits are Cubed's own Tuning knob, Nano's and
  Vaporisateur's fine tune, Guitar's string tunings, the Tuner effect's A3 reference and MIDI effects).
- The scripting guide (code-editor scripts, not Apparat): `packages/studio/scripting/docs/guide/08-globals.md:15`,
  "`baseFrequency` | Tuning reference of the studio in Hz".
- Apparat's manual, globals: `apparat.md:226-230` lists `sampleRate` only.
- Engine comments: `crates/engine/src/lib.rs:1328-1330`, "Host import a device calls for the project's tuning
  reference in Hz (…): the Vaporisateur reads it per note-on"; `:2672-2674` serves it "to devices via
  `host_base_frequency`".
- The done plan `plans/done/base-frequency.md:77`: "Future instrument processors should follow the same pattern: read
  `this.context.baseFrequency` instead of hardcoding 440." (written for the TS processors).
- This repo's skill, `plugins/opendaw/skills/opendaw/references/time-pitch.md` (Project tuning): listed only the
  followers when these rows ran; it now names Cubed, Surgeon and Apparat as not following, with these rows as its
  evidence.

## Measured

Chrome 158, macOS, offline renders at page rates 48 000 and 44 100 Hz, 2026-12-17, one full audit run each (259 of
259 rows OK; summaries `.verify-output/instrument-contract-summary-1797547051191.json` and `-1797547107927.json`, not
committed). Key 60 for one beat at bar 2, 120 bpm; A4 440 against 466.16 Hz; expected shift 0.9999 st.

| instrument | row status | 48 kHz | 44.1 kHz | reader |
|---|---|---|---|---|
| Vaporisateur | as-source | 0.9999 st | 1.0000 st | f0 |
| Neon | as-source | 1.0003 st | 1.0009 st | f0 |
| Tubular | as-source | 0.9999 st | 0.9999 st | f0 |
| Korpus | as-source | 0.9994 st | 0.9996 st | f0 |
| Guitar | as-source | 0.9990 st | 0.9992 st | f0 |
| OpenDrum bell, cymbal, hat, rim, snare | as-source | 0.9998–0.9999 st | 0.9999 st | partials |
| OpenDrum kick, perc, tom | as-source | 1.0082, 0.9998, 1.0089 st | 1.0082, 0.9999, 1.0089 st | f0 |
| OpenDrum clap | as-source | 0.9826 st | 1.0393 st | noise band |
| Composite (a Vaporisateur) | as-source | 0.9999 st | 1.0000 st | f0 |
| **Cubed** | reported | **0.0000 st** (261.588 Hz at both A4) | **0.0000 st** (261.587 Hz) | f0 |
| **Surgeon** (slot Off) | reported | **0.0000 st** (same 12 partials) | **0.0000 st** | partials |
| **Apparat** (the audit's script) | reported | **0.0000 st** (261.626 Hz) | **0.0000 st** (261.626 Hz) | f0 |
| Nano, Playfield, Sampler, shaker | as-source | bit-identical | bit-identical | hash |

At each rate the A4 440 and A4 466.16 reads of Cubed, Surgeon and Apparat agree in every printed digit (f0, clarity,
peak; for Surgeon the twelve strongest partials). The rows compare readings, not hashes. The same three keep their
pitch with the key: `pitch-cubed` 12.0000 st, `pitch-surgeon` 11.9996 st, `pitch-apparat` 12.0000 st (48 kHz).

Cubed's scenes: velocity 0.5 (no accent), Resonance 0, Env Mod 0, Cutoff 1. Surgeon's: slot Off, Length 1, Strike 0,
the pattern's four lane amounts 0. Apparat's script (`CONTRACT_APPARAT_SCRIPT`,
`src/lib/audit/instrumentContractBuilders.ts`) is the audit's own: `440 * 2^((pitch − 69 + cent/100) / 12)`.

## Not measured

Surgeon with a pattern playing (its Tune is set in Hz); a live A4 change while a note sounds; Cubed's own sequencer
(the rows play track notes into an empty pattern); Apparat with any other script.

## Mechanism (read from the source, not measured)

- Cubed: `crates/stock-devices/device-cubed/src/voice.rs:331` computes `440.0 * 2^((semitone − 69 + tuning_semis) /
  12)`, `tuning_semis` from its own Tuning knob (`voice.rs:281`). No `base_frequency` read in `device-cubed/src`.
- Surgeon: `crates/stock-devices/device-surgeon/src/voice.rs:177` computes `440.0 * exp2((pitch − 69) / 12)`;
  `device.rs:169` passes the note's key plus cents as `pitch`; its pattern Tune is mapped Hz → MIDI against 440
  (`device.rs:226`). No `base_frequency` read in `device-surgeon/src`.
- Apparat: `crates/stock-devices/device-apparat/src/lib.rs:175` hands the script `pitch, velocity, cent, id`
  (`packages/studio/core-wasm/src/script-bridge.ts:403-405` calls `noteOn(pitch, velocity, cent, id)`); A4 is not in
  it. OpenDrum folds A4 into the transpose it passes (`crates/stock-devices/opendrum/opendrum-device/src/lib.rs:190`);
  the Apparat device does not.
- The followers: Vaporisateur `crates/stock-devices/device-vaporisateur/src/lib.rs:166`, Neon
  `device-neon/src/lib.rs:255`, Korpus `device-korpus/src/device.rs:77`, Tubular `device-tubular/src/lib.rs:106`,
  Guitar `device-guitar/src/device.rs:583`, all through `abi::base_frequency()`.

## After a fix

A follower reads 0.9999 st on its `tuning-*` row; its profile's `projectTuning` would move from `reported` to an
`as-source` expectation (`src/lib/audit/instrumentContractProfiles/synths.ts`). If the answer is "by design", the rows
stay `reported`, as the skill's list already says.

## Internal (never in the issue)

- The skill's time-pitch.md list is corrected to the measurement; revise it again if the answer changes the engine.
- Apparat: an A4 for scripts could be a global (as code-editor scripts have) or the host folding it into `cent` as
  OpenDrum folds it into its transpose. Not ours to propose.

## Answer on 0.1.9 (2026-12-18)

Cubed and Surgeon read `abi::base_frequency()` at note-on (`device-cubed/src/voice.rs:134,334`,
`device-surgeon/src/voice.rs:128,180`); Apparat and Werkstatt scripts read the project's A4 as the global
`baseFrequency` (`5d0766fda`, `packages/studio/core-wasm/src/script-bridge.ts`, `apparat.md:231`, `werkstatt.md:235`).
Measured by the contract audit, A4 440 → 466.16 Hz, 0.9999 st expected: Cubed 1.0000 / 1.0000 st, Surgeon 0.9995 / 0.9993
st, Apparat 0.9999 / 0.9999 st (48 / 44.1 kHz). The three rows are judged now (`follows`); the audit's Apparat script
computes against `baseFrequency` where it had a literal 440. A script that keeps the literal still reads 0 st (run before
the script was changed, 48 kHz). The Werkstatt global was not provoked.
