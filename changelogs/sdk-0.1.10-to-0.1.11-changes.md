# OpenDAW SDK Changelog: 0.1.10 → 0.1.11

One release: 0.1.11 (2026-12-23 07:12 UTC), two days after 0.1.10. 53 commits tag-to-tag (5 merges; 31 touch
`packages/app`), 95 files under `packages/lib`, the studio sub-packages and `crates` (+1750 / −301 lines, tests and
`package.json` / `CHANGELOG` files included). No breaking change for this repo: `npm run typecheck` and the whole test suite pass on
the bump with no edit. **The engine wasm changed.** The release answers both issues this repo had open (openDAW#652, #656).
What matters for this repo:

1. **A sounding region or clip follows an edit of where it reads its sample (`12402bc8a`, openDAW#656).** An edited
   `waveformOffset` with no play mode or under Signalsmith, and a moved Signalsmith warp marker, are heard at once, with a 5 ms
   crossfade, where they waited for the next jump. An edit that does not move the place leaves the stream alone (read from the code,
   `crates/engine/src/audio_region_player.rs`, `crates/signalsmith/src/stretch.rs`). Audio **clips** now watch their play mode, warp
   markers and transients. A place before the start of the file is silent. **Measured:** `source-position-edit-debug-demo.html` reads
   FIXED at both page rates; the live edit parity audit reads 85 of 85 (82 on 0.1.10); on clips an offset, a marker (varispeed and
   Signalsmith) and a transpose are followed, none of which 0.1.10 did except the offset under varispeed; an offset of −1.5 s is
   silent until the file begins, on a region and on a clip. In this repo the clip looping demo is the one that
   writes an offset while it may be playing: a preset picked there is now heard at once (read from its code). Time stretch on a clip was not measured here.
2. **`cpuLoad` no longer reads the length of the pause (`998768369`, openDAW#652).** One clock worker is kept and paused through a
   shared flag, and writes 0 itself before it sleeps; it was terminated and remade, and Chrome let the old one write for two more
   seconds. **Measured:** the long-off probe reads SLOT FRESH, the slot at 0 in 11 of 11 toggles and no block over 2.11 ms; the same
   judge on 0.1.10 reads STALE BLOCK (5 of 10). The standing restart page reads FIXED.
3. **A recording that never got a frame is removed (`2a93b00b0`).** At the stop the take goes with its file, `RuntimeNotifier.info`
   says "Recording Not Saved", and the loader goes to `error` with `No recording data available`; before, finalizing threw ahead of any
   cleanup. `RingBuffer.reader` logs a failing worker. Read from the code and its upstream tests; not provoked here (every sweep's input
   delivers frames). A DAWproject export whose file cannot be written no longer throws again after the user was told.
4. **MIDI files with SysEx decode (`d22458bc8`, openDAW#648).** `lib-midi` skips a SysEx by its length and adds its delta time; the
   second one in a track used to abort the import. A truncated one, or a status byte F1–F6, throws. Read from the code; no demo
   imports MIDI files.
5. **Smaller ones, read from the code.** `toTimeStretch` on several regions of one sample detects and writes its transients once
   (`344196f70`; `ensureTransientMarkers` here has its own guard). A saved sample's WAV is held by the storage worker instead of being
   copied back and forth (`a0a83f339`: `OpfsProtocol` `hold` / `writeHeld` / `release`); the recording sweep below saves every take
   through it.

New surface, used by no demo: `BoxEditing.history` with `EditingModification` (`4dd99ab7b`), `BrowserMidiInput.borrow(deviceId,
observer)` (`05e687b08`, `364074b04`), `Clipboard.tryWriteText`, `PluginPackages.tryInstall` and the `Installation` type.
`PluginStorage.install` returns an `Installation`, and `Storage.saveEntry` takes `Storage.EntryFile` objects; neither is called here.

## Sub-package versions

| package | 0.1.10 | 0.1.11 | dist |
|---|---|---|---|
| `lib-box` | 0.0.111 | 0.0.112 | 3 files differ (`editing`: `history`) |
| `lib-dom` | 0.0.100 | 0.0.101 | 3 files differ (`Clipboard.tryWriteText`) |
| `lib-fusion` | 0.0.121 | 0.0.122 | 5 files differ (the OPFS protocol and worker) |
| `lib-jsx` | 0.0.102 | 0.0.103 | byte-identical (version bump only) |
| `lib-midi` | 0.0.87 | 0.0.88 | 4 files differ (`MidiFileDecoder`, `MidiTrack`) |
| `stock-plugins` | 0.0.9 | 0.0.10 | 2 files differ (Vaporisateur's editor; no device wasm) |
| `studio-adapters` | 0.7.6 | 0.7.7 | 2 files differ (`RingBuffer`) |
| `studio-boxes` | 0.0.131 | 0.0.132 | byte-identical (version bump only) |
| `studio-core` | 0.5.11 | 0.5.12 | 55 files differ (`HRClockWorker`, `RecordAudio`, `RecordingWorklet`, storage, plugin packages, MIDI input, tests) |
| `studio-core-wasm` | 0.3.11 | 0.3.12 | 5 files differ (`engine.wasm`, the worklet bundles) |
| `studio-sdk` | 0.1.10 | 0.1.11 | 2 files differ (`OPENDAW_SDK_VERSION`) |
| every other `@opendaw` package | | | unchanged (same version, dist byte-identical) |

No new runtime dependency, no schema change. **WASM:** only `engine.wasm`, 1 044 473 → 1 048 031 bytes.

## Studio-app only

Interactive tutorials (a player, a format and community tutorials on the dashboard); community odPlugs listed and installed from
the device browser and the odPlug tab; the Device Browser's piano; a MIDI Mapping manual page; an agent's `get_history`; error triage
notes.

## opendaw-headless follow-ups shipped with this upgrade

- **Two judges changed with the answers, each run against 0.1.10 as its control.**
  - Live edit parity: no Signalsmith row had got through its onset comparison with a moved marker before, and the comparison was wrong
    in two ways (a burst cut by the start of the span; a threshold set by the unstretched second region). The first 0.1.11 runs read
    84 and 83 of 85 for that reason. Now 85 of 85; 0.1.10 under the new judge still fails the marker and offset rows. The three
    `knownFinding` labels are gone. What sounds before the first compared onset is held to its level and pitch as well, so a dropout or
    a wrong burst right after the edit fails the row.
  - The long-off probe required a new clock worker per toggle and an 8-byte buffer, so it read INCONCLUSIVE; it now asks that the clock wrote again
    and that the engine measured its blocks again, takes a slot at 0 as "no clock", and reads SLOT FRESH only when no long arm was stale.
- **Sweeps:** the full hardware-free set, since `engine.wasm` changed. Chrome 159, the Playwright browser, the tab visible, **the Mac's
  output device at 44.1 kHz**; every row read against its register:
  - sample-rate **240 of 240**, every family maximum as on 0.1.10 (the dip −3.1 dB);
  - recording alignment: 48 kHz and 44.1 kHz **10 of 10** cells `aligned` each, multi-mic both `aligned` at +1.167 ms, three
    graph-churn runs `aligned`, one-quantum events **0 in 76**; at 44.1 kHz two tails of 0.05 and 0.11 ms, the intermittent ones the
    register carries;
  - both page rates: live edit parity 85 of 85, mixer routing 67 of 67, modulation 82 of 82, audio effects 197 of 197, instrument
    contract 259 of 259, instrument claims FIXED, FX containers 14 of 17 (the three known `empty-frequency-split-*` rows), Freeze vs
    Bounce 13 of 13, MIDI effect placement 15 of 15 `as-predicted`, MIDI effect semantics 357 rules holding and 23 `no rule`, all 380 `as-registered`,
    Nano (11) and stretch placement (12) all `as-expected`, render-section no frames lost on 12 rows, export regression **308 of 308**
    `identical` (251 clean, 57 known);
  - #656 FIXED at both rates; DSP-load clock, engine sleep, #459 parameter write, monitoring mono return (restart `kept`), monitor pan
    law and capture-armed FIXED; delay compensation lag 0 on every row;
  - MIDI input **36 of 36** `aligned` (18 cells), loop-wrap ×5 `aligned`. Both effect arms first read `investigate` on repeat 1 (8.33 and
    7.82 ms early): the page read `getOutputTimestamp()` before the fresh context's first frame was out. With the page fixed (below),
    `aligned` in four runs of four, 48 of 48 notes;
  - hidden-page `modal`: `start` and `mid` both takes `intact`; `stop` read +3.17 ms on both takes, the control included, in one run and
    `intact` at +1.17 ms in the two after it, where Chrome reported 23 ms of output latency. Inferred to be Chrome's report stepping by
    2 ms, as in the recording register (that run did not store the figure);
  - loudness meter **28 of 28** `pass` at both rates, every judged figure as on 0.1.10;
  - skill templates `PASS`, and with `?frames=off` `PASS (control: no frame loop, view frozen, audio plays)`;
  - in the user's Chrome: MIDI output timing, every page cell `bus-true` and every engine cell `on-time`, janked cells included;
    combined MIDI + audio, calibrated `together` and default `matches-known-defect` in every scenario, 144 of 144 clicks per cell;
  - not run: the hidden-page `cover` row (it needs a hand), the 48 kHz device pass, and the vendor rows
    (`chromium-watched-issues-debug-demo.html`, not part of an SDK upgrade).
- **The MIDI audits wait for a usable clock pair** (`readOutputStampPair`, `src/lib/audit/midiClockMap.ts`). This also explains the early
  repeat 1 left open on 0.1.10: every stored run on 0.1.10 and 0.1.11 fits, and the long-running dev server was not the cause.
- **Docs:** chapters 05 (an offset edit while playing), 14, 15, internals 01, 03 (the clock worker), 08 (transients once per file); the
  vendor register's "a worker in an endless loop runs for two more seconds" (no longer bites here). Root `CLAUDE.md` and the
  `/sdk-upgrade` skill: parity `85,0,0,0`, the source-position page and the long-off probe expect the fixed reading. The skill moves to the
  0.1.11 stamp (plugin 0.10.0): `playback.md`, `clips.md`, `engine.md`, `export.md`, `recording.md`, `midi.md`, `core.md`, `upgrades.md`.
- **API claims verified against the tarballs:** `history: ReadonlyArray<ReadonlyArray<EditingModification>>` in
  `lib-box/dist/editing.d.ts`; `borrow(deviceId: Option<string>, observer: Procedure<MidiInputMessage>): Subscription` in
  `studio-core/dist/io/browser/BrowserMidiInput.d.ts`; `MidiFile.decoder(buffer).decode()` in `lib-midi/dist`. No new
  `RuntimeNotifier.approve`; one new `info` (item 3). No MIDI effect crate or manual changed.
