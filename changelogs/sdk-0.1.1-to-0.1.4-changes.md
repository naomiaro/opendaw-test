# OpenDAW SDK Changelog: 0.1.1 → 0.1.4

Three releases: 0.1.2 (2026-12-10 20:45 UTC), 0.1.3 (2026-12-10 22:06) and 0.1.4 (2026-12-11 17:11), two days after 0.1.1.
77 commits tag-to-tag (14 merges; 44 touch `packages/app`), 164 files under `packages/lib`, the studio sub-packages and
`crates` (+2 547 / −513 lines). No breaking change: `npm run typecheck` and the full test suite pass on the bump with no
edit to the repo's code. What matters for this repo:

1. **openDAW#605, filed from here, is fixed (`0434836dd`, in 0.1.2): a NeuralAmp device processes an offline render from
   its first sample.** The offline worker hands the lazy NAM module load to its resource tracker (`NamBridges` takes a
   `track` callback, `instantiateWasmEngine` a `trackNamLoad` argument), and the worker's `render` and `step` handlers (so
   `start`, `renderSection`, `render` and `step`) wait for pending loads again after the settle quanta that may deliver the model. The live worklet still passes through while the module
   loads (read from the code). **Measured:** `nam-offline-export-debug-demo.html` reads **FIXED** on both sources (below);
   on 0.1.1 it read BUG PRESENT (`debug/2026-12-10-nam-offline-export-dry-start/note.md`, "Fixed").
2. **`engine.wasm` is compiled at `opt-level = "s"` (`66794c4a0`, in 0.1.2): 1 591 174 → 1 041 916 bytes.** The commit
   says the fixture projects render bit-identical. **Measured here:** the export regression audit reads 308 of 308
   `identical` at both page rates against the register accepted on 0.0.184, and every other offline audit reads as
   registered (below).
3. **An effect linked after the project opened is built inside a container (`4cf020876`, in 0.1.4).** `devices_linked`
   now makes every effect composite (Frequency Split, FX, Stereo and Mid/Side Composite) and every FX Bundler rebuild its
   chains once; before, a surviving container kept its chain without the late effect and passed the signal dry. And an
   effect composite no longer asks the host for a device module of its own type (`e820bd32e`, 0.1.3). Upstream test
   `late-device-in-container.test.ts`. **Not provoked:** no demo builds a composite or a bundler.
4. **Monitoring survives an output device that fails to play (`126a52227`, 0.1.4).** `BrowserMonitor` remembers the node
   its output is connected to and rewires from it, a failed `setSinkId` / `play` falls back to `audioContext.destination`
   with the same "Output device error." notice, and of two quick `setMonitorOutputDevice` calls the later one wins
   (upstream tests in `BrowserMonitor.test.ts`). **Measured unchanged where the sweeps go:** the monitoring and pan-law
   pages read as on 0.1.1 (they leave the output device alone). The failure path is not provoked.
5. **Box graph (`lib-box`): two fixes (read from the code).** An object field's or pointer field's `subscribe` no longer calls its observer after
   `terminate()` for a change queued in the same transaction; and a pointer that names a box not yet staged (a remote
   batch, a load) resolves to it when the box is staged (both in `ff619edae`, upstream test `unresolvable-pointers.test.ts`). The
   repo's box-graph tests (stale box writes, constructor pointer order, undo) pass unchanged; they exercise neither fix.
6. **New options.** `GlobalSampleLoaderManager` and `GlobalSoundfontLoaderManager` take `{ store: false }`: samples (or
   soundfonts) fetched and kept in memory only, OPFS never read or written (`b44e20cf2`, 0.1.3; default `true`, so the
   demos and the page-load sweep are unchanged). `SampleMetaData` has an optional `key` (`204ba6016`). `Messenger.for(port,
   name?)`: a port that cannot decode a message throws "messageerror on <name>", and every SDK port is named
   (`b6a3b7075`). `Errors.isNetwork(error)` (`60b7e84d4`). `AudioDevices.available`; without `navigator.mediaDevices` a
   permission or stream request rejects with an `Errors.Warning` "This browser offers no audio inputs." instead of a
   `TypeError`
   (`ecd363fcb`). `WasmEngine.probe` returns a verdict (`"options-lost"` when the probe worklet receives none of its `processorOptions`,
   seen on Chrome 144 on ChromeOS; else `"unknown"`).
   `StudioPreferences` has `"region-style"` (`"classic" | "modern"`, a studio timeline look).
7. **Plugins travel with project bundles (`7b551b314`).** `ProjectBundle.encode` writes the `.odplug` of every installed
   plugin the project uses; `ProjectBundle.decode` and `SharedFolderSync` ask once (`RuntimeNotifier.approve`, "Install" /
   "Cancel") to install the ones missing, and Cancel rejects the call with `Errors.AbortError` (`PluginTravel`,
   `CloudBackupPlugins`, `TimedCatalog`). Read from the code: that is the one new `approve` in the range. With no notifier
   installed the default answers yes, so the plugins install without a question. No demo encodes or decodes a bundle or
   syncs a shared folder, so no sweep reaches it.
8. **zod is imported as a namespace** (`import * as z from "zod"`) across the declarations; the schema types are the same
   (`7f66a3926`). Nothing in the repo reads them.

## Sub-package versions

| package | 0.1.1 | 0.1.4 | dist |
|---|---|---|---|
| `studio-core` | 0.5.2 | 0.5.5 | 94 files differ (`PluginTravel`, `CloudBackupPlugins`, `TimedCatalog`, `BrowserMonitor`, `AudioDevices`, the sample and soundfont managers' `store`, named ports) |
| `studio-core-wasm` | 0.3.2 | 0.3.5 | 17 files differ (`nam-bridge`, `boot`, the offline worker, `WorkletProbe`, named ports); wasm below |
| `studio-adapters` | 0.7.0 | 0.7.2 | 15 files differ (`SampleMetaData.key`, the zod namespace import) |
| `lib-box` | 0.0.108 | 0.0.109 | 6 files differ (the two fixes in item 5) |
| `studio-enums` | 0.2.0 | 0.2.1 | 3 files differ (an icon) |
| `lib-runtime` | 0.0.92 | 0.0.93 | 3 files differ (`Messenger.for(port, name?)`) |
| `lib-std` | 0.0.91 | 0.0.92 | 3 files differ (`Errors.isNetwork`) |
| `lib-fusion` | 0.0.118 | 0.0.119 | 2 files differ (zod import) |
| `stock-plugins` | 0.0.3 | 0.0.5 | 2 files differ (the Sampler's editor and its `.odplug`, #607); every device wasm byte-identical |
| `studio-sdk` | 0.1.1 | 0.1.4 | 2 files differ (`OPENDAW_SDK_VERSION`) |
| `studio-boxes`, `lib-dawproject`, `lib-dom`, `lib-dsp`, `lib-jsx`, `lib-midi`, `lib-wasm-worker`, `lib-xml` | | | version bump only, dist byte-identical |
| `nam-wasm` | 1.2.0 | 1.2.0 | unchanged |

No new runtime dependency. **WASM.** `engine.wasm` changed (1 591 174 → 1 041 916 bytes, item 2); `stretch_wasm.wasm`
and the host-side device modules in `studio-core-wasm` are byte-identical, and so is every device module in
`stock-plugins`.

## Studio-app only

Community presets, scripts and samples on the openDAW Community, the community footer item, the Modern region style (now
the studio's default), plugin editor Retry, WebCLAP "last touched" parameters (#601), tooltip timing (#598), the Sampler
zone editor layout (#607), plugins shared in live rooms and in Nextcloud shared folders, live-room undo, boot size phases
2–4 (lazy-loaded studio modules), the engine-start dialog for ChromeOS, network errors shown as warnings, and the
licence: openDAW is AGPL v3 only, the commercial licence removed from the READMEs.

## opendaw-headless follow-ups shipped with this upgrade

- **openDAW#605 closed here:** `nam-offline-export-debug-demo.html` reads **FIXED** on the guitar take (every render, both
  passes of `start`, one-second `step`s and one `step`, 0 dry / 176 processed windows; the control the same) and on the
  synthetic source (0 / 60). Note, `debug/README.md` row and memory updated.
- **Standing sweeps** (Chrome, the Playwright browser, the tab visible, **the Mac's output device at 44.1 kHz**; every row
  read against its register):
  - sample-rate **240 of 240**, every family maximum unchanged (metronome 0.08, loop-wrap 0.54, seam 0.2, region-fencepost
    0.03, note-onsets 0.48, automation 0.94, tempo-ramp 2.67, signature 0.07, transport-pos 0.07, audio-wrap-click 0.39 /
    -onsets 0.05 / -dip 0.02 ms; the dip −3.1 dB, the wrapped hit −2.8 to −2.9 dB / +1.03 to +1.08 ms);
  - recording alignment 48 kHz **10 of 10** `aligned` (tally 1.17 ×27 / 1.15 ×15 / 1.16 ×12 / 1.10 ×6, 0.1.1's bucket for
    bucket), 44.1 kHz **10 of 10** (three sub-millisecond tail repeats, 0.06, 0.04 and 0.14 ms: the register's intermittent
    44.1 kHz kind), multi-mic both cells `aligned` at +1.167, three graph-churn runs 48 of 48 rows at 0 / 0 quanta, the
    one-quantum event 0 in 76 (register: `debug/2026-09-02-recording-start-alignment/note.md`, "Standing sweep on 0.1.4");
  - param write next to an enabled flip (#459) **FIXED**; delay compensation lag 0 frames on every step;
  - MIDI effect placement **15 of 15** `as-predicted` at both rates;
  - MIDI effect semantics **380 of 380** `as-registered` at both rates (357 holds, 23 `no rule`, 0 `changed`, 0 error rows);
    the crates and manuals its rules cite are unchanged in the range;
  - render-section latency `Done: no frames lost on any of 12 rows` at both rates;
  - export regression **308 of 308 `identical`** at both rates (clean 251, known 57), the engine rebuilt at `opt-level = "s"`
    rendering bit for bit as before;
  - Nano play modes 11 of 11 and stretch placement 12 of 12 `as-expected` at both rates;
  - monitoring mono return FIXED, `kept`, `follows`, `unity`, the #528 main-output rows ok; monitor pan law FIXED, `unity`,
    `balance-in-series`, `both-remove`, `mixed-down`; capture refused input FIXED, `disarmed`, `notice`;
  - loudness meter **28 of 28** `pass` at both rates, every judged figure as on 0.1.1 (register:
    `debug/2026-10-02-loudness-meter/note.md`, "SDK 0.1.4");
  - MIDI input alignment over the IAC bus **36 of 36** rows `aligned` (medians 0.00 ms, 0 missing / collapsed, count-in 2 of 6
    pickups as before, #493), loop-wrap ×5 `aligned`, the Pitch and Arpeggio effect arms `aligned` with 0 missing / extra (an
    earlier Arpeggio run read 48 extra notes, left on the bus by a loop-wrap run the harness had navigated away from; the run on a
    fresh page read clean) (register: `debug/2026-10-20-midi-input-alignment/note.md`, "SDK 0.1.4");
  - hidden-page recording, the three `modal` rows: both takes `intact` (31 of 31 beats) on each (register:
    `debug/2026-10-21-hidden-page-recording/note.md`);
  - skill templates `PASS`, `?frames=off` `PASS (control: no frame loop, view frozen, audio plays)`;
  - MIDI output timing, the user's Chrome with the output device at 48 kHz (Runs A, B, C and the transport-off cells repeated):
    every PAGE cell `bus-true`, every live median within 0.07 ms of the 10 ms delay, 0 missing / extra / stuck / velocity; the
    transport-off engine cell read `investigate` in three of five runs on a live spread just past the quantum during −8 to
    −14 ms pair-drift excursions, `on-time` when repeated (register: `debug/2026-10-23-midi-output-timing/note.md`, "SDK 0.1.4");
  - combined MIDI + audio, the user's Chrome, built-in microphone and speakers at 48 kHz: calibrated `together` and default
    `matches-known-defect` in all three scenarios, 144 / 0 / 0 clicks each; the round trip measured 64.77 ms (69.94 on 0.1.1),
    which each cell's band follows (register: `debug/2026-10-20-midi-audio-combined/note.md`, "SDK 0.1.4");
  - not run: the 48 kHz device pass of the other sweeps, the MIDI output timing and combined audits on the 44.1 kHz device, and
    the hidden-page `cover` row (a hand);
  - not run: the vendor (Chromium probe) rows, which are not part of an SDK upgrade.
- **Tests:** `npm run typecheck` clean; `npx vitest run` 161 files, 2643 tests; `npm run build` and `npm ci` pass.
- **Docs:** `documentation/05-samples-peaks-and-looping.md` (`store: false`, `SampleMetaData.key`),
  `documentation/internals/03-cross-thread-protocols.md` (`Messenger.for(port, name?)`),
  `documentation/internals/05-devices-and-effects.md` (the NAM load in an offline render); the `opendaw` skill (`setup.md`
  `store` and `key`, `recording.md` the monitor's device fallback, `upgrades.md` 0.1.4, every upstream citation moved to
  the 0.1.4 tag after checking that the cited files the range changed still say what the skill states, stamp 0.1.4,
  plugin version 0.4.0). Every API named was checked against the installed `.d.ts`.
