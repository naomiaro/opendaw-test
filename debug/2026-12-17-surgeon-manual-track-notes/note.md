# Surgeon's manual: the overview says it takes no notes from its track

**Status:** measured on `@opendaw/studio-sdk@0.1.8`, filed as [openDAW#636](https://github.com/andremichelle/openDAW/issues/636) (2026-12-17). A manual issue. Posted text: [`drafts/posted-openDAW-636-surgeon-manual-track-notes.md`](./drafts/posted-openDAW-636-surgeon-manual-track-notes.md).
**Answer (0.1.9, 2026-12-18):** **the manual is corrected**, the issue is closed.
**Found by:** the instrument contract audit ([note](../2026-12-17-instrument-contract/note.md)), row `pitch-surgeon`.
**SDK source read at:** openDAW checkout `e3585b67a` (the 0.1.8 release).

## Repro

`instrument-contract-audit-debug-demo.html?instrument=surgeon` (or the full run), a real click on Run once "Ready"
shows; then `&rate=44100`. Offline, silent, no hardware. The rig sets Surgeon's pattern selector to Off (`slot` −1,
`src/lib/audit/instrumentContractBuilders.ts`) and plays track notes into it. No page of its own: the audit's rows are
the measurement.

## What happens

`surgeon.md:14`: "_Surgeon_ takes no notes from its track. While the transport plays, it plays its own loop:".
`surgeon.md:36-38`: "**Off** silences the loops. While **Off**, Surgeon plays the notes of its track and your keyboard
with the sound of the selected pattern, one note at a time. While a pattern plays, notes are ignored." The two
sentences disagree for the Off slot. The engine does what lines 36-38 say: with the slot Off, a track note sounds at
its key.

## Measured

Chrome 158, macOS, offline renders at page rates 48 000 and 44 100 Hz, 2026-12-17, one full audit run each (259 of
259 rows OK; summaries `.verify-output/instrument-contract-summary-1797547051191.json` and `-1797547107927.json`, not
committed). Slot Off, one track note (key 60, then key 72) for one beat at bar 2, 120 bpm; Length 1, Strike 0 and
the four lane amounts of the pattern at 0 (the audit's pitch overrides); read on spectral partials 5..100 ms after
the note.

| row | 48 kHz | 44.1 kHz |
|---|---|---|
| `pitch-surgeon` (key 60 → key 72) | as-source: 11.9996 st, 12 partials matched | as-source: 11.9990 st, 12 partials matched |
| strongest partials, key 60 | 130.7, 523.4, 1784.0 Hz | 130.7, 523.4, 1784.1 Hz |
| strongest partials, key 72 | 261.6, 1046.5, 1475.6 Hz | 261.6, 1046.5, 1475.6 Hz |
| peak, key 60 | +1.09 dBFS | +1.09 dBFS |

The probe (`?probe=1`, the same note with factory defaults, run tokens 1797539398360 and 1797539458259) read the
first non-zero frame of the key-60 render at the note frame (+0) and a peak of +1.05 dBFS (+1.22 at 44.1 kHz): a track
note into an Off Surgeon sounds. 130.7 Hz is the sub-sine an octave under key 60 (`surgeon.md:125`).

## Not measured

A pattern slot (1 to 8) with notes on the track ("While a pattern plays, notes are ignored"); a stopped transport;
the keyboard (live MIDI input); several overlapping notes (glide).

## Mechanism (read from the source, not measured)

- `crates/stock-devices/device-surgeon/src/device.rs:169`: a note-on goes to `Engine::note_on` with the key plus cents.
- `crates/stock-devices/device-surgeon/src/engine.rs:210-221`: a queued note is skipped unless the slot is Off; Off
  sets the pattern's patch and starts the voice at the note's pitch.
- `crates/stock-devices/device-surgeon/tests/notes.rs:1`: "Notes from the track: they sound while the slot is Off and
  change nothing while a pattern plays."
- History: line 14 was in the first manual page (`013bbb4fc`, "_Surgeon_ takes no notes from its track."); `85568916c`
  ("Surgeon: plays the notes of its track while the pattern is Off") rewrote §1's first line and left line 14.

## After a fix

Nothing changes on the audit: `pitch-surgeon` already reads the Off behaviour. If line 14 is reworded, the note's
quote changes; if the engine stopped taking notes, `pitch-surgeon` would refuse (no partials).

## Internal (never in the issue)

Could ride with other manual wording issues; the grouping is the user's.

## Answer on 0.1.9 (2026-12-18)

The overview no longer says Surgeon takes no notes from its track. The device did not change here: `pitch-surgeon` reads
as on 0.1.8.
