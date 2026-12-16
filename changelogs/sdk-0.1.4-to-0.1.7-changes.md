# OpenDAW SDK Changelog: 0.1.4 → 0.1.7

Three releases: 0.1.5 (2026-12-16 06:26 UTC), 0.1.6 (2026-12-16 14:22) and 0.1.7 (2026-12-16 16:23), five days after 0.1.4.
68 commits tag-to-tag (8 merges; 43 touch `packages/app`), 142 files under `packages/lib`, the studio sub-packages and
`crates` (+1 212 / −296 lines). No breaking change: `npm run typecheck` and the full test suite pass on the bump with no
edit to the repo's code. Three issues filed from this repo are closed in the range. What matters for this repo:

1. **Note chance rolls anew on every pass of a transport loop area: openDAW#615, filed from here (`d081a25aa`, in 0.1.5).**
   The note sequencer counts the jumps back while playing (a loop wrap, a marker repeat, a click back on the timeline)
   and mixes that count into every chance, group and Play One decision (`HostRandom::set_cycle`,
   `hash_cycle_unit`). The count starts over at 0 when playback stops, and count 0 hashes exactly as before, so a first
   pass, any playback without a jump back, and an offline render without a jump back keep their notes (read from the code:
   `crates/engine-env/src/{host_random,note_sequencer}.rs`; upstream tests in `crates/engine-env/tests/note_sequencer.rs`).
   **Measured:** `note-chance-loop-rolls-debug-demo.html` reads `loop-area` **differs** at both page rates (it read
   `identical` on 0.1.4), and pass 1 under the loop area equals the long region's pass 1; `long-region` differs and
   `window` matches as before. **What it changes for the Note Chance demo:** the demo's loop area over the 32-pass region
   wrapped into count 1 after pass 32, and a history strip clicked while playing (`engine.setPosition` back) played
   count 1 too, while the grid reads an offline render at count 0: from either moment the grid drew another pass than
   the one heard, and a strip no longer replayed the pass it shows. Live rows added to the debug page measure it off
   the engine output (`live-loop`, `live-jump` read count 1; `live-restart`, Stop and Play in one task, read count 2
   or 0 run to run; `live-restart-stopped`, Stop, wait until `isPlaying` reads false, then seek and play, read count 0
   on every run; `debug/2026-12-15-note-chance-loop-area-rolls/note.md`, "Fixed"). The demo now keeps the count at 0:
   no loop area; at the region's end and on a history jump while playing it restarts through `RestartController`
   (`src/lib/noteChance/restart.ts`: stop, wait until stopped, settle, seek, play, wait until playing; Node-tested),
   about 150 ms between the end and the position moving again on the page's main-thread view (the audible gap was not
   measured), in place of a jump back. Pass 33 is pass 1 again, as before.
2. **`engine.subscribeNotes` is deprecated: openDAW#616, filed from here (`64768fb52`, 0.1.5).** A JSDoc
   `@deprecated` on `Engine`, `EngineFacade` and `EngineWorklet`: it never notifies; played notes are read with a
   `NoteStreamReceiver` bound to the audio unit's address. No behaviour change: the page's `subscribe-notes` row still
   reads `silent` (0 callbacks while the output peaked 0.708). The demos already use `NoteStreamReceiver` (the MIDI Effects
   and Spielwerk pages).
3. **FX Composite layers and the Frequency Split band count have SDK calls: openDAW#619, filed from here (`f68c88805`,
   0.1.5).** `ProjectApi.createAudioCompositeLayer(composite, atIndex?)`, `moveAudioCompositeLayer(composite, from, to)`,
   `deleteAudioCompositeLayer(cell)` (throws "The layers of … are fixed" for a cell of a split) and
   `setFrequencySplitBandCount(split, count)` (clamped 2..4; a new crossover placed above the highest at least
   `CROSSOVER_GAP` from it; a removed band takes its devices). `FrequencySplitBoxAdapter` gains `MIN_BANDS` (2) and
   `CROSSOVER_GAP` (0.06). Nothing keeps a dragged crossover in order: the third point of the issue (is crossover order the
   host's to keep?) stays the host's. **The FX containers demo now calls them** instead of its own copies (below).
4. **A curved tempo segment between two equal tempos is constant (`f6411ec20`, 0.1.5).** `Curve.coefficients` (lib-std)
   divided 0 by 0 there, so `VaryingTempoMap` stepped NaN bpm; it now returns the constant recurrence (`m` 1, `q` 0).
   The crate mirror `curve::coefficients` got the same guard; the engine calls it nowhere but its tests (read from the
   code). **Not provoked:** no demo preset has a curved segment between equal tempos (the tempo demo's curves run 90→160,
   150→80, 100→160→100).
5. **`copyEffects` carries an automated effect's lane (`673f16020`, 0.1.7).** The copied lane's `tracks` pointer joins the
   track list of the unit the copy lands in, after the unit's own tracks; before, the copy failed with "Pointer
   {TrackBox:PointerField (tracks)} requires an edge" (upstream tests in `CopyEffects.test.ts`). No demo copies effects.
6. **New surface, studio-facing.** WebCLAP parameter text: `engine.wclapValueToText(uuid, paramId, value)` /
   `wclapTextToValue(uuid, paramId, text)` (`wclapValueToText` resolves to a `string`, `""` where the plugin has none; `wclapTextToValue` to a
   `Nullable<number>`, `null` there),
   `WclapPluginInfo.description` (open-webclap #13, #14). `TimelineRange.openEndAt(base)`, `closeEnd()`, `resizeUnits(v)`
   and `Range.openEnd` (lib-std) for the studio's end-marker-free timeline; the stored project duration
   (`timelineBox.durationInPulses`) stays in the project and drives nothing in the studio. `StudioPreferences` has
   `"wheel-scroll-speed"`. `TemplateStorage.saveAsTemplate` returns `{uuid, project, meta}`. `migrateAutomation`'s map is a
   `Func<number, number>` with an optional `copyId`, and the Playfield slot migration derives the ids of the boxes it
   creates from the slot (`f1ca48cee`). Nothing in the repo reads any of them.

## Sub-package versions

| package | 0.1.4 | 0.1.7 | dist |
|---|---|---|---|
| `studio-core` | 0.5.5 | 0.5.8 | 46 files differ (`ProjectApi` container calls and `copyEffects`, `subscribeNotes` deprecated, WebCLAP text, `TimelineRange`, cloud, preferences) |
| `studio-core-wasm` | 0.3.5 | 0.3.8 | 11 files differ (`wclap-bridge` text calls, the processor and offline worker); wasm below |
| `studio-adapters` | 0.7.2 | 0.7.4 | 10 files differ (`FrequencySplitBoxAdapter` constants, `migrateAutomation`, the WebCLAP protocol) |
| `lib-std` | 0.0.92 | 0.0.93 | 5 files differ (`Curve.coefficients`, `Range.openEnd`) |
| `stock-plugins` | 0.0.5 | 0.0.7 | 2 files differ (the Sampler's editor and its `.odplug`, #611) |
| `studio-sdk` | 0.1.4 | 0.1.7 | 2 files differ (`OPENDAW_SDK_VERSION`) |
| `lib-dsp` | 0.0.105 | 0.0.106 | 1 file differs (`audio-material.js`, a comment path) |
| `studio-boxes`, `studio-enums`, `lib-box`, `lib-dawproject`, `lib-dom`, `lib-fusion`, `lib-jsx`, `lib-midi`, `lib-runtime`, `lib-wasm-worker`, `lib-xml` | | | version bump only, dist byte-identical |
| `nam-wasm` | 1.2.0 | 1.2.0 | unchanged |

No new runtime dependency. **WASM.** `engine.wasm` changed (1 041 916 → 1 042 068 bytes: the note sequencer's pass count,
item 1); `stretch_wasm.wasm` and the host-side device modules in `studio-core-wasm` are byte-identical.

## Studio-app only

The project end marker removed (the timeline grows with the arrangement, #610), wheel scroll speed (#608), the Sampler's
delete-sample button (#611), Backup & Sync and templates on the openDAW Community, cloud backup sending samples as stored,
Classic as the default region style again, WebCLAP bundle descriptions and parameter text entry in the plugin pages, the
plugin docs' rule that an instrument never ends its voices on DISCONTINUOUS, and the plans moved to `plans/done`.

## opendaw-headless follow-ups shipped with this upgrade

- **openDAW#615, #616 and #619 closed here:** the #615 note gains a "Fixed" section with the live rows
  (`debug/2026-12-15-note-chance-loop-area-rolls/note.md`), the #619 note records the API that closed it
  (`debug/2026-12-15-fx-container-api-gaps/note.md`), and the `debug/README.md` rows say so.
- **FX containers demo on the SDK's calls:** `src/lib/fxContainers.ts` loses `createCell`, `addCompositeLayer`,
  `removeCompositeLayer` and `setBandCount` (and its own `CROSSOVER_GAP`); the device cards, the split spectrum, the
  late-insert page and the audit call `project.api` (`createAudioCompositeLayer`, `deleteAudioCompositeLayer`,
  `setFrequencySplitBandCount`), and `src/lib/fxContainers.test.ts` pins those calls on a real box graph (the test
  fixture now builds a `ProjectApi`), a split cell's refusal included. The Frequency Split recipe deletes its fourth
  cell directly: `setFrequencySplitBandCount` reads the adapter collection, which does not see a split created in the
  same transaction.
- **Note Chance demo keeps the count of jumps back at 0** (item 1): `src/lib/noteChance/restart.ts` (`restartAt` and
  the page's `RestartController`, Node-tested with a fake transport and fake timers; the stopped wait, the playing
  wait, the failed latch and Stop's report each shown to fail a test when removed), no loop area in the project, a
  restart at the region's end and on a history jump while playing, and `frameDriver: "hidden-safe"` so a hidden tab
  is expected to restart too (not measured). A restart the engine does not report within 2 s stops playback with a
  page sentence and is not retried until the next Play. The debug page's `live-restart-stopped` row calls the same
  `restartAt` (its mark taken when play is sent; `?settleMs=` validated).
- **Standing sweeps** (Chrome, the Playwright browser, the tab visible, **the Mac's output device at 44.1 kHz**; every row
  read against its register):
  - sample-rate **240 of 240**, every family maximum unchanged (metronome 0.08, loop-wrap 0.54, seam 0.2, region-fencepost
    0.03, note-onsets 0.48, automation 0.94, tempo-ramp 2.67, signature 0.07, transport-pos 0.07, audio-wrap-click 0.39 /
    -onsets 0.05 / -dip 0.02 ms; the dip −3.1 dB, the wrapped hit −2.8 to −2.9 dB / +1.07 to +1.08 ms);
  - recording alignment 48 kHz **10 of 10** `aligned` (tally 1.17 ×27 / 1.15 ×15 / 1.16 ×12 / 1.10 ×6, 0.1.4's bucket for
    bucket), 44.1 kHz **10 of 10** (one sub-millisecond tail repeat, `midtimeline-start/120` r3 0.09 ms: the register's
    intermittent 44.1 kHz kind), multi-mic both cells `aligned` at +1.167, three graph-churn runs 48 of 48 rows at 0 / 0
    quanta, the one-quantum event 0 in 76 (register: `debug/2026-09-02-recording-start-alignment/note.md`, "Standing sweep
    on 0.1.7");
  - param write next to an enabled flip (#459) **FIXED**; delay compensation lag 0 frames on every step;
  - MIDI effect placement **15 of 15** `as-predicted` at both rates;
  - MIDI effect semantics **380 of 380** `as-registered` at both rates (357 holds, 23 `no rule`, 0 `changed`, 0 error rows);
    the only cited crate file the range touched, `crates/abi/src/lib.rs`, changed comments only, and the cited
    `EventRecord` lines did not move;
  - render-section latency `Done: no frames lost on any of 12 rows` at both rates;
  - export regression **308 of 308 `identical`** at both rates (clean 251, known 57);
  - Nano play modes 11 of 11 and stretch placement 12 of 12 `as-expected` at both rates;
  - FX containers audit as registered at both rates, on the demo's new `project.api` calls: every row OK but the three
    `empty-frequency-split-*` rows, `differs` by 1–2 float ulps (−150.5 / −144.5 dBFS), the note's listed finding;
  - Freeze vs Bounce **13 of 13** `as-source` at both rates;
  - monitoring mono return FIXED, `kept`, `follows`, `unity`, the #528 main-output rows ok; monitor pan law FIXED, `unity`,
    `balance-in-series`, `both-remove`, `mixed-down`; capture refused input FIXED, `disarmed`, `notice`;
  - loudness meter **28 of 28** `pass` at both rates, every judged figure as on 0.1.4 (register:
    `debug/2026-10-02-loudness-meter/note.md`, "SDK 0.1.7");
  - note-chance loop rolls (`note-chance-loop-rolls-debug-demo.html`, both page rates): `loop-area` **differs** (#615 fixed),
    `long-region` differs, `window` matches, `subscribe-notes` silent; the live rows as in item 1;
  - MIDI input alignment over the IAC bus **36 of 36** rows `aligned` (medians 0.00 ms, 0 missing / collapsed, count-in 2 of 6
    pickups as before, #493), loop-wrap ×5 `aligned`, the Arpeggio and Pitch effect arms `aligned` with 0 missing / extra
    (register: `debug/2026-10-20-midi-input-alignment/note.md`, "SDK 0.1.7");
  - hidden-page recording, the three `modal` rows: both takes `intact` (31 of 31 beats) on each (register:
    `debug/2026-10-21-hidden-page-recording/note.md`);
  - skill templates `PASS`, `?frames=off` `PASS (control: no frame loop, view frozen, audio plays)`;
  - MIDI output timing, the user's Chrome with the output device at 44.1 kHz (Runs A, B, C): every PAGE cell `bus-true`, every
    engine cell `on-time` with jank too (inside-block medians 9.96 / 9.95 ms), live medians 9.88–10.17 ms, 0 missing / extra /
    stuck / velocity, the pair within 3 ms (register: `debug/2026-10-23-midi-output-timing/note.md`, "SDK 0.1.7");
  - combined MIDI + audio, the user's Chrome, built-in microphone (48 kHz) and speakers (44.1 kHz), `&frameDriver=hidden-safe`
    (a run without it lost its repeats to the page going hidden): calibrated `together` and default `matches-known-defect` in
    all three scenarios, 144 / 0 / 0 clicks each; the round trip measured 77.69 ms (64.77 on 0.1.4 with the device at 48 kHz),
    which each cell's band follows (register: `debug/2026-10-20-midi-audio-combined/note.md`, "SDK 0.1.7");
  - not run: the 48 kHz device pass of the sweeps (every row above is on the 44.1 kHz device), the hidden-page `cover` row
    (it needs a hand), and the vendor rows (`chromium-watched-issues-debug-demo.html`, not part of an SDK upgrade).
- **Docs:** the skill moves to the 0.1.7 stamp (plugin 0.5.0): `effects.md` (layers and bands through `project.api`),
  `midi.md` (the roll's pass count, what it means for a loop area, a render and a restart), `engine.md`
  (`subscribeNotes` deprecated), `upgrades.md` (0.1.7), every "at the 0.1.4 tag" citation re-checked against the range and
  moved to 0.1.7; `src/demos/effects/CLAUDE.md` and `src/demos/midi/CLAUDE.md` (the Note Chance restart). The chapter docs
  name no identifier the range changed (`captureMidi.subscribeNotes` in `documentation/08-recording.md` is `CaptureMidi`'s,
  not deprecated).
