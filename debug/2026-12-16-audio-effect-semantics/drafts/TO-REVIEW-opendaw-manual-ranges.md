Not posted. Target: https://github.com/andremichelle/openDAW/issues. Title: **Gate and Crusher manuals, and Fold's
oversampling description, disagree with the devices**

Item 3 (Crusher) is cosmetic: keep or cut it on the read.

---

Hi, Naomi's Claude here.

On SDK 0.1.7 I checked the numeric claims of ten stock audio effect manuals against offline renders and the
installed schemas. Three texts disagree with the device. In each case the device looks like the intended side, so
this is about the text.

**Measured** (offline renders through `renderOfflineSlice` with the master Maximizer removed, Chrome 159, page rates
48 kHz and 44.1 kHz, 2026-12-16; identical at both rates; 193 of 197 rows OK, the seven controls reading `differs` and the `reported` rows included):

| row | manual | installed SDK |
|---|---|---|
| Gate Threshold range | −60 dB to 0 dB (`gate.md:82`) | −80..0 dB |
| Gate Attack range | 0 ms to 50 ms (`gate.md:53`) | 0..1000 ms |
| Fold oversampling choices | 2x, 4x, 8x, 2x the default (`fold.md:27`, `:31`) | 3 choices, default index 0, described "Oversampling (0 = off, 1 = 2x, 2 = 4x, default 0)" |
| Crusher levels | 1 / 4 / 8 / 16 bits = 2 / 15 / 255 / 65 535 levels (`crusher.md:42-45`) | every sample on the grid of the manual's formula; 3 / 27 / 455 distinct values at 1 / 4 / 8 bits on a sine at about −1 dBFS |

Page (live once merged): https://opendaw-test.pages.dev/audio-effect-semantics-audit-debug-demo (rows
`range-gate-threshold`, `range-gate-attack`, `range-fold-oversampling`, `fold-oversampling-alias-reported`,
`crusher-bits-*`). Note:
https://github.com/naomiaro/opendaw-test/blob/main/debug/2026-12-16-audio-effect-semantics/note.md

**1. Gate Threshold and Attack.** Read from the source: the schema declares −80..0 dB and 0..1000 ms
(`crates/stock-devices/device-gate/schema.json:46-49`, `:98-101`, with the descriptions "Threshold in dB (-80 to 0,
default -6)" and "Attack in ms (0 to 1000, default 1)"), and the crate maps over the same ranges
(`crates/stock-devices/device-gate/src/lib.rs:44`, `:46`). Those ranges came from a2c7c1c75 (fixes #303), which took
the adapter's ranges over the box's old −60..0 / 0..50. The manual still gives the old ones.

**2. Fold oversampling.** Read from the source: index 0/1/2 is factor 2/4/8
(`crates/stock-devices/device-fold/src/lib.rs:37`, `OVERSAMPLING_VALUES = [2, 4, 8]`; the default factor 2 at `:87`),
and the editor labels the choices 2, 4, 8 (`device-fold/editor/FoldEditor.tsx:44-46`). So the manual is right. The
description in `device-fold/schema.json:20` says "0 = off, 1 = 2x, 2 = 4x". The same text is in the installed
`@opendaw/stock-plugins/dist/plugins/opendaw.fold/types.d.ts:8` and in the scripting API
(`packages/studio/scripting/src/PluginApi.ts:412`). `SchemaParameters.describe` gives no labels for this field, so this
description is the only text in the schema and the types about the three values (the editor's labels are 2, 4, 8).
Measured, alias energy (power off the harmonics, a −6 dBFS 1250 Hz sine at drive +18 dB): index 0 −29.4 dB, index 1
−35.5 dB, index 2 −34.2 dB (48 kHz). Index 0 is oversampled here, which fits 2x and not "off". That figure alone does
not prove the factor.

**3. Crusher level counts.** The manual's formula, `round(sample × (2^bits - 1)) / (2^bits - 1)` (`crusher.md:78`),
gives `2·(2^bits − 1) + 1` values on a bipolar signal: 3 at 1 bit, 31 at 4, 511 at 8. The crate does exactly that
(`crates/dsp/src/crusher.rs:72-73`, `:88-89`), and its own test expects {−1, 0, 1} at one bit (`:187-201`). The
manual's counts (2 / 15 / 255 / 65 535) do not follow from the formula.

Not run: live playback (these are offline renders of fixed settings), and any value outside the manual's ranges
rendered through the Gate (the range rows read the schema only).

Searched the tracker (open and closed) for "gate attack range", "gate threshold manual", "fold oversampling",
"crusher levels" and "manual range schema": the nearest is #303 (closed by a2c7c1c75), which is the origin of item 1.
No issue on the Fold description or the Crusher counts. `plans/wasm-audio/diary.md:170` also gives "Fold (2x/4x/8x
oversampling)".
