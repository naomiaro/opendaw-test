# OpenDAW SDK Changelog: 0.1.9 → 0.1.10

One release: 0.1.10 (2026-12-21 12:44 UTC), three days after 0.1.9. 20 commits tag-to-tag (4 merges; 7 touch
`packages/app`), 59 files under `packages/lib`, the studio sub-packages and `crates` (+1659 / −126 lines, tests and
`package.json` / `CHANGELOG` files included). No breaking change: `npm run typecheck` passes on the bump with no edit; the
test suite failed in one file, `warpMarkerRejectedEdit.test.ts`, whose five "flips when fixed" tests assert openDAW#642 as
measured. **The engine wasm changed.** The release answers every issue this repo filed on 2026-12-18 (openDAW#641–#645).
What matters for this repo:

1. **A rejected warp-marker edit rolls back whole (`74ae6fc5a`, `0c55f789a`, openDAW#642).** `lib-box` gets
   `BoxGraph.subscribeValidation(validator)`: a read-only check that runs inside `endTransaction` once the pointers are
   resolved, and whose error rolls the transaction back before any listener hears of it (as the mandatory-edge check
   does; read from the code, `lib-box` `graph.ts`). `WarpMarkerGuard` is now such a validator. A field written during validation throws
   (`BoxGraph.assertWritable`, called from `PrimitiveField.setValue` and `PointerField`). In a live room
   `deterministicReconcile` keeps the lowest uuid where two peers each moved a marker onto one position (not provoked
   here). **Measured, Node:** the five tests failed as predicted and are inverted (below); with the 0.1.9 `graph.js`,
   `primitive.js`, `pointer.js` and `WarpMarkerGuard.js` swapped back in, the inverted tests fail.
2. **A soloed bus keeps its members' FX returns (`2ff444681`, openDAW#643).** The units routed into a soloed bus, at any
   depth, start the output walk like a soloed unit, in `Engine::update_solo` and in the main-thread `Mixer`. A unit that
   only sends into the bus stays audible through it and loses its other FX returns. `mixer.md` §1.9 says so. **Measured:**
   the mixer audit's row turned (A at +3.53 dB with g soloed, where it read 0.00), rewritten to the manual and joined by a
   row for the sender's side; 67 of 67 at both page rates. No demo solos a bus whose members send elsewhere (the Mixer
   Groups demo has no sends; read from its code), so no demo sounds different.
3. **Tubular follows a changed project A4 (`bae5e355b`, openDAW#641).** The device reads `abi::base_frequency()` at each
   note-on where it stored it once at init. **Measured, live:** `tubular-live-tuning-debug-demo.html` reads FIXED at both
   page rates, both Tubulars +0.9999 semitones up and 0.0000 back.
4. **A sleeping engine reports a stopped transport (`833cbd1fe`, openDAW#645).** The engine writes its state bytes right
   after `pause`, `stop`, `stop_faded` and `stop_recording`, so `engine.isPlaying` reads false after `engine.sleep()` and
   after an overload, and a play/stop toggle plays on the next press. **Measured:** `engine-sleep-is-playing-debug-demo.html`
   reads FIXED; `isPlaying` reads false at once, true again for one update about 13–15 ms later (one state already in
   flight, inferred from its timing), then false from about 32 ms on.
5. **`cpuLoad` reads sensibly when the DSP-load clock restarts (`055ec2caa`, openDAW#644).** The clock worker writes
   `performance.timeOrigin + performance.now()`, one time base in every worker, so a block no longer starts on one worker's
   clock and ends on another's. **Measured:** `dsp-load-clock-restart-debug-demo.html` reads FIXED in three runs, every
   restart within two seconds clean. **A new candidate:** in one run of three the page's 3-second-off arm, clean on 0.1.9,
   read one block of 1006 ms (`cpuLoad` 34 652 %); the mechanism read from the source is the slot's stale epoch time after
   the old worker stops (`debug/2026-12-21-cpuload-stale-clock-after-long-off/note.md`, not filed).
6. **Signalsmith reads past a sample's end as silence (`5c0914447`; "live error 1445" is the commit's own name for it).**
   Read from the code: `resample_read` checked the range
   after casting the position to `usize`, so a position at or past 2^32 frames saturated and read out of bounds, and NaN read
   the first sample. Both now return 0. Not provoked here (no row plays a region that far past its file); the stretch
   placement audit reads every row `as-expected` on the new crate.

## Sub-package versions

| package | 0.1.9 | 0.1.10 | dist |
|---|---|---|---|
| `lib-box` | 0.0.110 | 0.0.111 | 7 files differ (`graph`, `pointer`, `primitive`: `subscribeValidation`, `assertWritable`) |
| `lib-fusion` | 0.0.120 | 0.0.121 | byte-identical (version bump only) |
| `stock-plugins` | 0.0.8 | 0.0.9 | 2 files differ (`device_tubular.wasm` and its `.odplug`) |
| `studio-adapters` | 0.7.5 | 0.7.6 | byte-identical (version bump only) |
| `studio-boxes` | 0.0.130 | 0.0.131 | byte-identical (version bump only) |
| `studio-core` | 0.5.10 | 0.5.11 | 15 files differ (`HRClockWorker`, `Mixer`, `WarpMarkerGuard`, `ysync/Reconcile`, the bundled `processors.js`, tests) |
| `studio-core-wasm` | 0.3.10 | 0.3.11 | 5 files differ (both worklet bundles, `engine.wasm`) |
| `studio-sdk` | 0.1.9 | 0.1.10 | 3 files differ (`OPENDAW_SDK_VERSION`) |
| every other `@opendaw` package | | | unchanged (same version, dist byte-identical) |

No new runtime dependency. **WASM:** `engine.wasm` 1 043 311 → 1 044 473 bytes; `stretch_wasm.wasm` is byte-identical
(the Signalsmith fix is in the engine's own copy of the crate).

## Studio-app only

The group clip launcher's track updates with a member deleted in the same transaction (live error 1444; the launcher is
`packages/app` UI code); dashboard community picks and labels; bundle download progress; Changelog 1.2 entries; error
triage notes.

## opendaw-headless follow-ups shipped with this upgrade

- **Tests and rows follow the answers.** `src/lib/warpMarkerRejectedEdit.test.ts` is inverted to pin the rollback (the
  "cleared by moving or deleting" test is gone: nothing stays to clear). The mixer audit goes from 66 to 67 rows. The
  instrument contract's Tubular profile and five modulation rows cite the moved source lines (`device-tubular/src/lib.rs`,
  `engine/src/lib.rs` +5 after line 2433).
- **Sweeps:** the full hardware-free set, since `engine.wasm` changed. Chrome, the Playwright browser, the tab visible,
  **the Mac's output device at 44.1 kHz**; every row read against its register:
  - sample-rate **240 of 240**, every family maximum as on 0.1.9 (metronome 0.08, loop-wrap 0.54, seam 0.2,
    region-fencepost 0.03, note-onsets 0.48, automation 0.94, tempo-ramp 2.67, signature 0.07, transport-pos 0.07,
    audio-wrap-click 0.39 / -onsets 0.05 / -dip 0.02 ms; the dip −3.1 dB, the wrapped hit −2.8 dB / +1.07 ms);
  - recording alignment: 48 kHz and 44.1 kHz **10 of 10** cells `aligned` each (the 0.1.9 tallies bucket for bucket),
    multi-mic both `aligned` at +1.167 ms, three graph-churn runs `aligned`, one-quantum events **0 in 92**; at 44.1 kHz two
    tails of 0.07 and 0.04 ms, the intermittent ones the register carries. One `multitrack-all` run read +3.167 ms on every
    row with the context reporting `outputLatency` 0.025 s instead of 0.023; its repeat read 0.023 s and +1.167 (the browser's
    report stepping, as on 0.0.180; the register's "Standing sweep on 0.1.10");
  - both page rates: mixer routing 67 of 67, modulation 82 of 82, audio effects 197 of 197, instrument contract 259 of 259,
    instrument claims FIXED, FX containers 14 of 17 (the three known `empty-frequency-split-*` rows), Freeze vs Bounce 13 of
    13, MIDI effect placement 15 of 15 `as-predicted`, MIDI effect semantics 357 `as-registered` and 23 `no rule`, Nano
    (11) and stretch placement (12) all `as-expected`, render-section no frames lost on 12 rows, export regression
    **308 of 308** `identical` (251 clean, 57 known);
  - the five issue pages FIXED (#641 at both rates, #644 three runs, #645; #642 in Node, #643 in the mixer audit); #459
    parameter write, monitoring mono return (restart `kept`, #528 rows ok), monitor pan law and capture-armed FIXED; delay
    compensation lag 0 on all five rows; hidden-page `modal` ×3 both takes `intact`;
  - MIDI input **36 of 36** `aligned` (18 cells), loop-wrap ×5 `aligned`, both effect arms `aligned` (48 of 48 notes).
    Before that, on the dev server that had served the whole session, repeat 1 of an effect arm recorded every note a
    whole number of pulses early (up to 21, −10.94 ms) in most runs. On the same origin, 0.1.9 and 0.1.10 each served by a
    freshly started server read 0.00 on 4 of 4 runs, so the origin's stored data is ruled out. That it went with the old
    server process is inferred: 0.1.9 was never served by that process, so 0.1.10 together with it (a pre-bundle from
    before the upgrade, say) is not ruled out. Open, in the MIDI input register's "SDK 0.1.10";
  - loudness meter **28 of 28** `pass` at 48 kHz and at 44.1 kHz, every judged figure as on 0.1.9 (`loudness-audit-1797880279548`, `-1797880979272`);
  - skill templates `PASS`, and with `?frames=off` `PASS (control: no frame loop, view frozen, audio plays)`.
  - run on 2026-12-22, after the merge, in the user's Chrome: MIDI output timing, every page cell `bus-true` and every engine
    cell `on-time` (one 90 bpm `investigate` on a −6.00 ms pair drift, `on-time` when repeated); combined MIDI + audio,
    calibrated `together` and default `matches-known-defect` in every scenario, 144 of 144 clicks per cell;
  - not run: the hidden-page `cover` row (it needs a hand), the 48 kHz device pass, and the vendor rows
    (`chromium-watched-issues-debug-demo.html`, not part of an SDK upgrade).
- **Docs:** chapter 07 and internals 05 (a soloed bus's members), 18 (Tubular follows A4). Root `CLAUDE.md`: the
  DSP-load and engine-sleep pages now expect FIXED; the mixer audit's count. The skill moves to the 0.1.10 stamp (plugin
  0.9.0): `time-pitch.md` (the rollback, Tubular), `playback.md` (`changeSpeed`), `engine.md` (sleep, the clock),
  `core.md` (solo), `upgrades.md`.
- **API claims verified against the tarballs:** `BoxGraph.subscribeValidation(validator: Provider<Option<Error>>):
  Subscription` and `assertWritable(): void` in `lib-box/dist/graph.d.ts`; no other declaration changed. No new
  `RuntimeNotifier` question, no schema change, no MIDI effect crate or manual changed (the MIDI effect semantics rules
  cite unchanged lines).
