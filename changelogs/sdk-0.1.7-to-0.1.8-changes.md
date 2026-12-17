# OpenDAW SDK Changelog: 0.1.7 → 0.1.8

One release: 0.1.8 (2026-12-17 06:29 UTC), fourteen hours after 0.1.7. 9 commits tag-to-tag (2 merges; 1 touches
`packages/app`), 12 files under `packages/lib`, the studio sub-packages and `crates` (+142 / −23 lines, tests and
`package.json` / `CHANGELOG` files included). No breaking change: `npm run typecheck` and the full test suite pass on the
bump with no edit to the repo's code. The engine wasm is byte-identical. What matters for this repo:

1. **A key pressed just before the first downbeat is heard, and held past it, is recorded (`d5fe6a31d`, PR #621 by
   an5rag).** `RecordMidi` flushed its pending keys only in `openFirstTake`, which runs when the engine reports the
   recording start. The engine reports it while it renders the downbeat, about one output latency (plus any plugin delay
   compensation) before the speakers play it. A key pressed in that window had no lap yet, so it stayed in `pendingNotes`
   until its key-up deleted it, even when it was held well into the take. Read from the code
   (`packages/studio/core/src/capture/RecordMidi.ts`): the new `flushHeldPendingNotes(time)` runs first in `handleSignal`
   and in the position update. Once `time` reaches the first lap's `from` (the heard downbeat), it writes the pending
   keys into the first take at the take's start, as `openFirstTake` does. A pending key released before that is dropped,
   as a count-in key released before the start report is. Neither the flush nor a key-down writes into a take whose region or collection is detached.
   **Measured, Node:** the four tests the commit adds to `RecordMidi.test.ts` ship in the tarball
   (`studio-core/dist/capture/RecordMidi.test.js`). All 27 pass against 0.1.8. With the 0.1.7 `RecordMidi.js` swapped in,
   three fail: written at 0 a quarter long, shown at 0 after the first position update, and no write into a removed take.
   "Drops a key pressed and released inside the window" passes on both, as the commit's plan predicts. **Not provoked in the
   browser:** no MIDI input scenario presses a key inside that window. `countin-start`'s held note goes down at 0.75 of the
   count-in bar, long before the start report, and still goes through `openFirstTake`; it read as before (below).
   openDAW#493 (filed from here: should count-in keys be kept as pickups?) stays open; the commit keeps the drop rule and
   applies it to the new window.
2. **A large soundfont is written straight into wasm memory (`bbb761c91`).** `drainResourceRequests` (`core-wasm/boot.ts`)
   used to build a Float32 copy of every sample plus the concatenated blob on the worklet heap, then copy that blob into
   wasm memory. Now it sizes the blob (`soundfontByteLength`), allocates it in the engine and writes it in place
   (`writeSoundfont`), normalising Int16 as it goes. The commit says the bytes are bit-identical. A blob of 4 GiB or more (a new guard), or one
   that cannot be allocated, takes the existing "soundfont not loaded" log. New exports in
   `core-wasm/dist/soundfont-simplify.d.ts`: `soundfontByteLength`, `writeSoundfont`, `describeSoundfont`;
   `SimpleSample.pcm` is `Float32Array | Int16Array`. **Not provoked:** no demo loads a soundfont (`soundfontService` is a
   throwing guard in `initializeOpenDAW`).

## Sub-package versions

| package | 0.1.7 | 0.1.8 | dist |
|---|---|---|---|
| `studio-core` | 0.5.8 | 0.5.9 | 3 files differ (`RecordMidi.js`, its test, a map) |
| `studio-core-wasm` | 0.3.8 | 0.3.9 | 9 files differ (`boot.js`, `soundfont-simplify.js` / `.d.ts`, and both worklet bundles, `wasm-processor.js` and `wasm-offline-worker.js`, which inline the loader) |
| `studio-sdk` | 0.1.7 | 0.1.8 | 2 files differ (`OPENDAW_SDK_VERSION`) |
| every other `@opendaw` package | | | unchanged (same version, dist byte-identical) |

No new runtime dependency. **WASM:** `engine.wasm` (1 042 068 bytes) and `stretch_wasm.wasm` are byte-identical to 0.1.7.

## Studio-app only

Changelog 1.2 entries (loading large soundfonts, copying an automated effect) and triage notes in `docs/error-triage.md`.

## opendaw-headless follow-ups shipped with this upgrade

- **Sweeps:** a reduced set, since the engine wasm is unchanged and only `RecordMidi` and the soundfont loader moved.
  Chrome, the Playwright browser, the tab visible, **the Mac's output device at 44.1 kHz**; every row read against its
  register:
  - sample-rate **240 of 240**, every family maximum identical to 0.1.7 (metronome 0.08, loop-wrap 0.54, seam 0.2,
    region-fencepost 0.03, note-onsets 0.48, automation 0.94, tempo-ramp 2.67, signature 0.07, transport-pos 0.07,
    audio-wrap-click 0.39 / -onsets 0.05 / -dip 0.02 ms; the dip −3.1 dB, the wrapped hit −2.8 to −2.9 dB / +1.00 to
    +1.08 ms). It is a smoke test of the rebuilt worklet bundle;
  - recording alignment 48 kHz **10 of 10** `aligned`, 0 error / tail / head rows, tally 1.17 ×27 / 1.15 ×15 / 1.16 ×12 /
    1.10 ×6, 0.1.7's bucket for bucket;
  - MIDI input alignment over the IAC bus **36 of 36** rows `aligned` (medians 0.00 ms; 0 missing, extra, stuck or
    collapsed; count-in 2 of 6 pickups as on 0.1.7, #493). It is the only sweep that goes through `RecordMidi` (register:
    `debug/2026-10-20-midi-input-alignment/note.md`, "SDK 0.1.8");
  - skill templates `PASS`, and `?frames=off` `PASS (control: no frame loop, view frozen, audio plays)`;
  - not run, because nothing they cover changed (identical engine wasm, no change to the adapters, the boxes or the
    audio capture; the user chose a reduced sweep for a two-commit release): recording alignment at 44.1 kHz, multi-mic and graph churn; MIDI input loop-wrap ×5 and the effect arms; #459; delay compensation; MIDI effect
    placement and semantics (no crate or manual change in the range, so their line citations stand); render-section;
    export regression; Nano play modes; stretch placement; audio effect semantics; mixer routing; FX containers; Freeze
    vs Bounce; the monitoring pages; loudness; MIDI output timing; combined MIDI + audio; hidden-page recording; the 48 kHz
    device pass; and the vendor rows (`chromium-watched-issues-debug-demo.html`, not part of an SDK upgrade).
- **Docs:** the skill moves to the 0.1.8 stamp (plugin 0.6.0). `midi.md` splits the count-in rule at the start report
  and covers the window between the report and the heard downbeat; `upgrades.md` has 0.1.8.
  `src/demos/midi/CLAUDE.md` gets the same rule. The chapter docs name no identifier the range changed.
