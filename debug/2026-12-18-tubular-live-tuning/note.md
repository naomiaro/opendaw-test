# Tubular keeps the A4 it was created with

**Status:** FIXED in 0.1.10 (`bae5e355b`), measured 2026-12-21; see "Fixed in 0.1.10". Was measured on SDK 0.1.9. Filed 2026-12-18: [openDAW#641](https://github.com/andremichelle/openDAW/issues/641) ([as posted](./drafts/posted-openDAW-641-tubular-live-tuning.md)).

## Repro

`tubular-live-tuning-debug-demo.html` (then `?rate=44100`): a real click on Run, about 20 seconds, nothing is heard, no
hardware, the tab visible. Source read at the 0.1.9 tag. Judge and its tests: `src/lib/audit/tubularLiveTuning.ts`.

## What happens

Changing the project's A4 (`RootBox.baseFrequency`) does not reach a Tubular that already exists. Each Tubular plays at the
A4 that was set when the engine created its device, through later changes and through stopping and starting the transport.
Vaporisateur follows every change from its next note.

## Measured (2026-12-18, Chrome 159 through Playwright, macOS, the Mac's output device at 44.1 kHz)

The live engine, key 60 held 1.5 s per instrument, the pitch read off an analyser over 16 384 frames, the transport stopped
between the passes. Semitones against the same device type at A4 440; an instrument that follows reads +0.9999 and 0.

| instrument | A4 440 | A4 466.16 | A4 440 again |
|---|---|---|---|
| Vaporisateur (control), 48 kHz | 261.626 Hz | 277.183 Hz (+0.9999) | 261.626 Hz (0.0000) |
| Tubular created at 440, 48 kHz | 261.623 Hz | 261.623 Hz (0.0000) | 261.623 Hz (0.0000) |
| Tubular created at 466.16, 48 kHz | — | 277.179 Hz (+0.9999) | 277.179 Hz (+0.9999) |
| Vaporisateur (control), 44.1 kHz | 261.624 Hz | 277.182 Hz (+1.0001) | 261.624 Hz (0.0000) |
| Tubular created at 440, 44.1 kHz | 261.624 Hz | 261.624 Hz (0.0000) | 261.624 Hz (0.0000) |
| Tubular created at 466.16, 44.1 kHz | — | 277.180 Hz (+0.9999) | 277.180 Hz (+0.9999) |

Three runs, BUG PRESENT each time: `tubular-live-tuning-1797621271038.json` and `…-1797621301839.json` (48 kHz),
`…-1797621286450.json` (44.1 kHz). The table holds the last 48 kHz run; the other reads the same to 0.001 Hz.

### The other pitched instruments

`instrument-live-tuning-debug-demo.html` (then `?rate=44100`; a real click on Run, about 80 seconds, nothing is heard) plays 16
instruments one after the other on one live engine, at A4 440 and again at 466.16 on the same devices. Only Tubular kept its
pitch (0.0000 at both rates). The other 15 moved +0.9946 to +1.0032 semitones (+0.9999 asked): Vaporisateur, Neon, Korpus, Apparat (a
script that reads `baseFrequency`), Guitar, Cubed, Surgeon (slot Off), and openDrum's Bell, Cymbal, Hat, Kick, Perc, Rim,
Snare and Tom. Left out: the Clap (noise), the Shaker (no pitch), the samplers (they ignore A4) and the Composite. Files:
`instrument-live-tuning-1797621700143.json` (48 kHz), `instrument-live-tuning-1797621804316.json` (44.1 kHz).

The instrument contract audit reads Tubular as following A4 and is right about what it measures: an offline render starts a
fresh device at the A4 of its copy. So an export of the same project can sound at another pitch than its live playback
(inferred from the two measurements; no export was compared with live playback here).

## Not measured

A4 changed while the transport runs or a note sounds; a Tubular inside a Composite; the Clap live; whether reloading the project or
restarting the engine picks the new A4 up (from the code it does, the device is created again).

## Mechanism (read from the source)

- `crates/stock-devices/device-tubular/src/lib.rs:106`: `state.base_frequency = abi::base_frequency();` in `init`.
- `:120`: the note-on computes its offset from that stored value. Nothing else writes it outside the tests (`:203`).
- `crates/engine/src/lib.rs:2674-2676`: the engine follows live edits of the field; its comment says "live edits retune NEW
  notes only".
- The crate has read it in `init` since it was added (`017593cc9`).

## After a fix

`tubular-live-tuning-debug-demo.html` reads FIXED (both Tubulars follow A4 up and back) and the survey ALL FOLLOW.

## Fix idea (internal, not for the issue)

Read `abi::base_frequency()` in `handle_event`, as the other devices do.

## Fixed in 0.1.10

`bae5e355b`: the device reads `abi::base_frequency()` at each note-on (crates/stock-devices/device-tubular/src/lib.rs:118)
where it stored the value once at init.

**Measured (2026-12-21, Chrome 159 through Playwright, the Mac's output device at 44.1 kHz):** FIXED at both page rates.
Semitones against A4 440, raised / restored:

| | 48 kHz | 44.1 kHz |
|---|---|---|
| Vaporisateur (control) | +1.0000 / 0.0000 | +1.0000 / 0.0000 |
| Tubular created at 440 | +0.9999 / 0.0000 | +0.9999 / 0.0000 |
| Tubular created after A4 was raised | +0.9999 / 0.0000 | +0.9999 / 0.0000 |

Summaries `tubular-live-tuning-1797876028792.json` (48 kHz), `tubular-live-tuning-1797876050135.json` (44.1 kHz). The
instrument contract audit's offline `tuning-tubular` row cites the new line.
