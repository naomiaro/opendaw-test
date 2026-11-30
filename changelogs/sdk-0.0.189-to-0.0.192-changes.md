# OpenDAW SDK Changelog: 0.0.189 → 0.0.192

Three releases on one day: 0.0.190 (2026-11-30 12:47 UTC), 0.0.191 (12:55) and 0.0.192 (12:57), ten days after 0.0.189.
470 commits tag-to-tag (43 merges; 306 touch `packages/app`), 735 files under `packages/lib`, the studio sub-packages and
`crates` (+61 263 / −3 954 lines). Most of the range is new devices (Guitar, Surgeon, Sampler, ten openDrum devices, Euclid,
Chord Keys, Tuner, Corrode, Mid/Side Split) and their studio editors. **Six issues filed from this repo are fixed in one
commit** (`8a6c874d3`: openDAW#574 to #579). What matters for this repo:

1. **Writing a deprecated box field throws (breaking, `4048da458`).** `PrimitiveField.setValue` on a field flagged `deprecated`
   (or a field inside a deprecated object) throws "`<Box>:<field>` is deprecated, a write would not be saved". Loading still reads
   a stored value; migrations write with the new `writeDeprecated(value)`, and undo, redo and sync replay a recorded value through
   `replayValue(value)` (`c08778991`, `b02cc5e27`), so an old log still replays. The rule covers every field deprecated
   earlier (`AudioUnitBox.isGroup` / `groupCollapsed`, `AudioClipBox.playback`, …) and the ones this range deprecates:
   `NoteEventBox.playCount` / `playCurve` / `chance` (item 3). **What the demos read of it:** no
   demo writes a deprecated field (grep of `src/`); `createEvent({…, chance: 100, playCount: 1})`, which seven demos call, writes
   the feature boxes only for non-default values. `src/lib/busIsGroup.test.ts` wrote `AudioUnitBox.isGroup` to show the retired
   flag is not read and failed on the bump; it now puts the flag there with `writeDeprecated` (the path an old project's value
   takes) and pins that a write throws.
2. **The six monitoring and capture issues this repo filed are fixed (`8a6c874d3`).**
   - openDAW#575: every effects-monitoring source takes two engine channels, a mono input on both, so the strip's stereo output
     returns (monitoring channels 8 → 16, `MAX_MONITORING_CHANNELS`, eight sources of any kind).
   - openDAW#576: `EngineFacade` keeps the monitoring sources and registers them with every new worklet.
   - openDAW#577: the monitor pan applies the channel strip's balance after an explicit two-channel upmix; the
     `StereoPannerNode` stays at pan 0 as the public output node.
   - openDAW#578: direct monitoring taps the monitoring mixdown, the same signal as the take before the recording gain.
   - openDAW#579: a refused input disarms the capture; met while arming or opening for monitoring, it is reported once through
     `RuntimeNotifier.info`, and the monitoring mode is kept; met at a recording start, the record call rejects with an
     `Errors.Warning` (read from `CaptureAudio` / `RecordingSession` at the tag).
   - openDAW#574: `RuntimeNotifier.installed` (new). Without a notifier the unstored-recording offer, `approvedRetry` and the
     cloud-sync retry make one attempt: `UnstoredRecording.offerDownload` tries one save, `console.warn`s a refusal and resolves
     `false`.
   **Measured here:** see "The monitoring fixes, measured" below. The flips-when-fixed test
   `src/lib/unstoredRecordingPrompt.test.ts` failed on the bump (1 picker where it pinned 51) and is inverted: it pins one
   picker, a warning and `false`, and fails against the 0.0.189 `UnstoredRecording.js` (both rows time out on the parked loop).
3. **Note chance, repeats and groups live in their own boxes (`a365327a4`, `81e26f3c9`, `9af6b374f`, `16c850c58`).**
   `NoteEventChanceBox {event, chance}`, `NoteEventGroupBox {chance, mode}` (Play All / Play One) and `NoteEventRepeatBox {event,
   count, curve, length, velocityFade}` hold what were `NoteEventBox` fields; old projects are migrated on load. Read and write
   through `NoteEventFeatures` (`readChance` / `writeChance`, `readPlayCount` / `writePlayCount`, `readPlayCurve` /
   `writePlayCurve`, `readRepeatLength`, `readVelocityFade`, `group(notes, mode)`, `clearRandom`); a write that leaves a box at its
   defaults deletes it. The adapter keeps `.chance` / `.playCount` / `.playCurve` as reads and adds `.repeatLength`,
   `.velocityFade`, `.group`, `.parts()`; `copyTo` takes `playCurve`, `velocity`, `split`, `groups`. Chance is decided by a hash of
   the new `TimelineBox.seed`, the note and its position. Repeated notes play every part once whatever the block size
   (`3906bb23d`). No demo uses chance or repeats; docs corrected (below).
4. **Nano has a Tail switch (`b7bbf0c86`).** `NanoDeviceBox.tail` (key 32, default `false`) and `namedParameter.tail`. It
   decides what the end of the sample's played part does (`sampleEnd`, `sampleStart` when reversed; the manual's "region"): off, a
   note stops dead there, as before; on, a one-shot starts its release there and plays on into the rest of the sample, and with the
   loop off a held note fades out over the last 5 ms before it (`voice.rs:182-183`; Playfield pads have it on). The Nano demo's parameter set
   (`nanoPresets.ts`, `applyParams`) covers every adapter parameter and its test failed on the bump; Tail is added, default off,
   with a switch beside Mode / One-shot / Fixed pitch.
5. **An offline render that reaches its length limit fades out (`fdde1269f`).** A render that reaches `maxDurationSeconds` (range
   plus 30 s) without ending in silence fades linearly over its last second (`FadeOut.apply`) instead of stopping hard; one that
   ends in silence is untouched. `documentation/10-export.md` corrected.
6. **A cut keeps an audio region's fades on its outer edges (`be1618dbb`, `d7f341d90`).** `RegionEditing.cut` and `.clip`: the left
   piece keeps its fade-in and gets no fade-out, the right piece gets no fade-in and keeps the fade-out, each clamped to its
   duration (before, both pieces copied both fades). The track-editing demo and the export harness's `bounce-merge` cut regions
   that carry no fades.
7. **OPFS opens time out and retry (`9d6c7f9ab`).** `createSyncAccessHandle` gives up after 10 s with a `TimeoutError` and retries
   three times (`[OPFS] '<path>' did not open within 10s, retry n of 3`); `Errors.isTimeout`. This is the step of the export
   harness's known OPFS stall (`debug/2026-11-06-export-regression/note.md`); not provoked here.
8. **Samples can be stored as 16-bit (`ee7431eac` and six review rounds).** The engine reads 16-bit or float frames through one
   view; `SampleStorage.format` `"float32"` (default) or `"smallest"` (16-bit when exact); `GlobalSampleLoaderManager(provider,
   {retain: "always" | "while-used"})`, default `"always"`; `SampleLoader.info` / `acquire` / `pcm` (optional members) and the
   `SampleLoader` helpers; `EngineToClient.fetchSample?`; lib-dsp `AudioInfo`, `PcmData`, `WavFile.encodePcm` / `decodePcm`. The
   demos construct the manager with its defaults (`projectSetup.ts`), so they store float32 and keep their loaders' data.
9. **Soundfonts are read by `spessasynth_core` (`0424f2573`).** `soundfont2` is gone: `SoundfontBank.Bank` / `.Preset` replace
   `SoundFont2` / `Preset` in the loader and adapter types and `EngineToClient.fetchSoundfont`; SF3 and DLS are accepted. The
   Soundfont device applies a zone's coarse tune, fine tune and the sample's pitch correction (`e1f565f58`, #550). No demo uses a
   soundfont.
10. **Smaller SDK changes.**
    - MIDI output and MIDI file export clamp note-on velocity to 1…127 (`f24c173a0`); the MIDI output timing audit plays
      fixed-velocity notes well inside that range.
    - Region and clip `gain` range is −∞…+24 dB (was ≤ 0) and the Grain (time-stretch) path applies it (`ad2abc74c`); no demo sets
      a region gain.
    - Instruments that generate their own events (Guitar, Cubed) split their blocks at the engine's update positions and read the
      automation in charge there (`2bb9efdeb`, `339884ea4`, `7351d0fdd`, ABI `Instrument::GENERATES`); every instrument keeps its
      one-shot block flags until a part renders audio.
    - Automation recording: region edits update the bound curve in place instead of re-binding every parameter (#567,
      `b506ac1e4`); a take deleted while recording opens a new one on the next write, an undo-restored take keeps recording
      (`e74d02044`). `AutomatableParameterFieldAdapter.setValueAt(value, position)` and a write position in `subscribeWrites`
      (`09f462a51`).
    - `EffectFactories.NoteFilter`'s default name is "Filter" (was "Note Filter"); the demos name it themselves.
    - Spielwerk ends the notes its script holds on transport stop (#573, `e45069535`).
    - Random modulator `bias` and `focus` (`1dfe62784`, `a9de40979`), at their defaults the output is unchanged.
    - Tubular writes no NaN below 44.1 kHz (`e63085881`); spectrum analysers add L−R power (`a661db930`).
    - `RuntimeNotifier.progress({delayed: true})` (`d4a36db08`); `EngineFacade.worklet: Option<EngineWorklet>`;
      `AudioBounce.bounceRange` / `renderRange` (`6db935b66`, #460); a Playfield pad's `ProjectApi` (`createPlayfieldPad`,
      `movePadToUnit`, `pasteAudioUnitAsPad`, `copyPlayfieldPad`); `TrackBox.valueSteps` (automation steps, #38); lib-midi
      MIDI 2.0 Clip File import (#580); lib-xml's DOM-free reader and writer and lib-dawproject's XSD schema (#563);
      `AssetService.importGroups`; `MIDIControllerBox` `min` / `max` / `takeover` / `encoding` / `filterDeviceId` (MIDI
      mapping, #571 / #572).
11. **Playfield pads are cells (`b7bbf0c86`, `d7417ce3b`, `13e731ec7`).** Each pad is an `InstrumentCompositeCellBox` under
    `PlayfieldDeviceBox.pads` with its own MIDI effects, an instrument (a Nano for a sample pad) and audio effects, and a strip on
    the cell (gain, pan, mute, solo, exclude); old slots are migrated, `PlayfieldDeviceBoxAdapter.cells` lists the pads and the
    old slots' `samples` is deprecated (empty once a project has loaded). No demo
    builds a Playfield.

## Sub-package versions

| package | 0.0.189 | 0.0.192 | dist |
|---|---|---|---|
| `studio-core` | 0.3.5 | 0.4.1 | 340 files differ |
| `studio-adapters` | 0.4.3 | 0.5.1 | 178 files differ (`NoteEventFeatures`, Playfield pads, sample loaders, soundfont types) |
| `studio-boxes` | 0.0.124 | 0.0.126 | 140 files differ (note feature boxes, new devices, `NanoDeviceBox.tail`) |
| `studio-core-wasm` | 0.1.5 | 0.2.1 | 73 files differ; wasm below |
| `studio-enums` | 0.1.14 | 0.1.16 | 7 files differ (`Pointers` 71–78, icons) |
| `lib-dsp` | 0.0.102 | 0.0.103 | 27 files differ (`AudioInfo`, `PcmData`, chord shapes) |
| `lib-dawproject` | 0.0.87 | 0.0.88 | 24 files differ (schema from the official XSDs) |
| `lib-xml` | 0.0.75 | 0.0.76 | 15 files differ (DOM-free reader and writer) |
| `lib-midi` | 0.0.83 | 0.0.84 | 11 files differ (MIDI 2.0 Clip Files) |
| `lib-box` | 0.0.105 | 0.0.107 | 10 files differ (`writeDeprecated`, `replayValue`, `isUnsaved`) |
| `lib-std` | 0.0.89 | 0.0.90 | 8 files differ (`RuntimeNotifier.installed`, `Errors.isTimeout`) |
| `lib-dom` | 0.0.96 | 0.0.97 | 5 files differ (`Events.subscribeDblDwn` / `subscribeDblUp` count a second press only on the same spot, listener `Procedure<PointerEvent>`) |
| `lib-fusion` | 0.0.115 | 0.0.117 | 2 files differ (OPFS open timeout) |
| `lib-runtime` | 0.0.90 | 0.0.91 | 1 file differs (`approvedRetry` without a notifier) |
| `studio-sdk` | 0.0.189 | 0.0.192 | `version.js` / `.d.ts` |
| `lib-jsx` | 0.0.98 | 0.0.99 | version bump only, dist byte-identical |
| `nam-wasm` | 1.2.0 | 1.2.0 | unchanged |

Licences unchanged (AGPL-3.0-or-later; `nam-wasm` MIT). Dependencies: `soundfont2` is gone; `spessasynth_core` 4.4.10 (Apache-2.0)
is new in `studio-adapters` and `studio-core` and brings `fflate` 0.8.3 (MIT) and `stb-vorbis` 0.0.8 (Apache-2.0). No new `@types`
package; the typecheck passed on the bare bump. Wasm binaries (`studio-core-wasm/dist/wasm`, `cmp` against the installed 0.0.189):
56 (was 38); 18 new (`opendrum_wasm.wasm` and 17 device plug-ins: Guitar, Surgeon, Sampler, Euclid, Chord Keys, Tuner, Corrode
and the ten openDrum devices), 18 changed (`engine.wasm` 1 413 773 → 1 562 069 bytes; Nano 21 542 → 19 409, Cubed 61 328 → 56 588,
Vaporisateur 53 158 → 48 484, and Arpeggio, Autotune, Convolver, Dattorro, Korpus, Maximizer, Neon, Neural Amp, Playfield sample,
Revamp, Soundfont, Tubular, Vocoder, WebCLAP instrument), 20 byte-identical. `OPENDAW_SDK_VERSION` reads `"0.0.192"`. Of the MIDI
effect crates and manuals the semantics audit cites, the device crates (`device-arpeggio`, `-pitch`, `-velocity`, `-zeitgeist`,
`-note-filter`) are unchanged and `crates/abi`'s `EventRecord` (lines 39–51) did not move; in `audio_unit/wiring.rs` the chain fold
moved from 1061–1066 to 1066–1071 (a Playfield pad route was added before it) and the three citations are updated.

## The monitoring fixes, measured (`8a6c874d3`)

The three repro pages this repo built for the six issues, run once each on a fresh load, the Playwright browser, the Mac's output
device at 44.1 kHz, the installed 0.0.192 (2026-11-30):

| page | 0.0.189 | 0.0.192 |
|---|---|---|
| `monitoring-mono-return-debug-demo.html` (#575, #576, #577 through `CaptureAudio`) | BUG PRESENT; `data-restart` `lost`; `data-capture-mono` `left-only`; `data-monitor-pan(-mono)` `doubles` | **FIXED** (pan +1: L 0.0000, R 0.1770); **`kept`**; **`follows`**; **`unity`**; the #528 main-output rows ok |
| `monitor-pan-law-debug-demo.html` (#577, #578) | BUG PRESENT; monitor law `doubles`; `data-mono-direct` `not-mixed-down` | **FIXED**; monitor law **`unity`** at requestChannels 2 and 1 (centre ×1, hard ×1 on the near side, 0 on the far); **`mixed-down`** (×0.50 on both sides) |
| `capture-armed-without-input-debug-demo.html` (#579) | BUG PRESENT; `armed-no-stream`, `unhandled-rejection-only` | **FIXED**; **`disarmed`**, **`notice`** ("Warning. NotAllowedError: Permission denied"), no unhandled rejection |

The pan-law page's two descriptive labels (`data-stack`, `data-one-sided`) had names only for the 0.0.189 shapes and read `other`
on the first run; the page now names the fixed shapes (`balance-in-series`, `both-remove`), so a later change reads as `other`
again. Each issue's debug note carries a "Fixed in 0.0.192" section, the README index rows and the pages' link bars say fixed,
and root `CLAUDE.md` expects FIXED. All six issues were closed upstream on 2026-11-24 / 25.

## Studio-app only

The new devices' editors and manual pages (Guitar, Surgeon, Sampler with its zone window and SFZ / SF2 import, ten openDrum devices,
Euclid, Chord Keys, Tuner, Corrode, Mid/Side Split), Time Selection and Insert / Delete Time, the MIDI Mapping view and Map Mode,
folder import with its approval dialog, the Custom Server backup provider, opendaw-commons stock presets and the auto-load size
limit, Record Studio (an MP4 of the studio tab), the "machine cannot run the audio engine" dialog, clip colour swatches, arrangement
fade handles, mixer strips listing their devices, the note editor's Chance tab and groups, All Layers in composites, Playfield pads
dragged to the timeline, the removed "new instrument gets a note region" preference, and the maintainer's triage notes (306 commits
touch `packages/app`).

## opendaw-headless follow-ups shipped with this upgrade

- **Forced by the bump** (typecheck clean; 4 of 2605 tests failed on the bare bump, all four from the release):
  `src/lib/busIsGroup.test.ts` (a write of the deprecated `isGroup` throws: the flag is now set through `writeDeprecated`, and a
  new test pins that `setValue` throws); `src/lib/unstoredRecordingPrompt.test.ts` (openDAW#574 fixed: inverted, flip proven
  against the 0.0.189 dist); `src/demos/instruments/nano/nanoContent.test.ts` (Nano's `tail`: added to `NanoParams`,
  `applyParams`, the presets' defaults and a switch on the Nano demo with a line of help, checked in the browser: the switch
  reads Off → On → Off and `aria-checked` follows). 2605 of 2605 afterwards (the PR review merged two of the unstored-offer tests and pinned the warning each logs, the Tail write and the refused `isGroup` write).
- **Found by reading the release:** the `wiring.rs` citations of the MIDI effect semantics audit (moved five lines); the
  `stretch.rs` citation of the stretch placement note (moved one); the docs below.
- **The monitor pan-law page names the fixed shapes** (`data-stack` `balance-in-series`, `data-one-sided` `both-remove`) instead
  of reading `other`, so a later change to either reads as `other`.
- **Standing sweeps** (Chrome, the Playwright browser, the tab visible, **the Mac's output device at 44.1 kHz**; every row read
  against its register):
  - sample-rate **240 of 240**, every family maximum unchanged (metronome 0.08, loop-wrap 0.54, seam 0.2, region-fencepost 0.03,
    note-onsets 0.48, automation 0.94, tempo-ramp 2.67, signature 0.07, transport-pos 0.07, audio-wrap-click 0.39 / -onsets 0.05 /
    -dip 0.02 ms; the dip −3.1 dB, the wrapped loop-start hit −2.8…−2.9 dB / +1.03…+1.08 ms);
  - recording alignment 48 kHz **10 of 10** `aligned`, tally 1.17 ×27 / 1.15 ×15 / 1.16 ×12 / 1.10 ×6 (0.0.189's, bucket for
    bucket), 0 tail and head deficits (run 1796059530524); 44.1 kHz **10 of 10**, +1.09…+1.19, 0 head deficits, one repeat
    (`janked-start/120` r2) with a 0.01 ms tail, under a frame (1796059941490); multi-mic **+1.167 on all 32 rows** (1796060354362);
    forced 48 of 48 at 0 / 0 in three runs; the one-quantum tally **0 in 76**;
  - #459 page **FIXED**; delay compensation **lag 0** on all five rows; render-section **no frames lost** on 12 rows at both page
    rates; MIDI effect placement **15 of 15** `as-predicted` at both rates; Nano play modes **11 of 11** at both rates; stretch
    placement **12 of 12** `as-expected` at both rates (the region player and the stretcher's input were rewritten for 16-bit
    frames);
  - MIDI effect semantics holds 357 / deviation 0 / broken 0 / no rule 23, **380 of 380 as registered, 0 changed** at both rates
    (runs 1796060770934, 1796060845591); the registers stay as accepted;
  - export regression **308 of 308 `identical`** to the register at both page rates, clean 251 / known 57 / failing 0 / errored 0
    (runs 1796060999434, 1796061138627; engine `ea1ccd81a175`, a new engine binary rendering the same bytes); no row reaches the
    render length limit (the fade-out would have changed its bytes), and no OPFS open retried (the stall was not provoked);
  - the three monitoring pages: **FIXED** on each (table above);
  - loudness **28 of 28** at both rates, every judged metric the 0.0.189 value to the hundredth (runs 1796062183093,
    1796062925415; the unjudged after-the-end range moves by its usual 0.1 LU steps);
  - **IAC rows** (the IAC Driver online, the Playwright browser): MIDI input sweep **36 of 36** `aligned`, every median 0.00 ms,
    max deviation 0.01 ms, 0 missing / extra / stuck, count-in 2 of 6 pickups per cell (#493 open) (run 1796062955862); loop-wrap
    five repeats `aligned` (1796063347451); effect arms `arpeggio` and `pitch` `aligned` (1796063405784, 1796063423252);
  - hidden-page recording, the three `modal` rows (`hideAt=start|mid|stop`, the dialog handler answering after five seconds; measured spans 4919, 3033 and
    5003 ms): both takes **`intact`** on each, 31 of 31 beats, median 1.17 ms;
  - **in the user's Chrome** (Chrome 158, claude-in-chrome, real clicks, the tab visible and focused): the MIDI output timing
    audit, Runs A / B / C (`1796064526423`, `1796064606951`, `1796064691475`): every PAGE cell `bus-true`, every engine cell
    `on-time` on the 10 ms delay (live medians 9.96–10.02 ms), the janked cells too (inside-block medians 9.97 and 10.04 ms),
    0 missing / extra / stuck / velocity (the velocity clamp moves nothing the audit plays); the combined MIDI + audio sweep
    (`1796064840985`, built-in microphone and speakers): calibrated `together` in all three scenarios (within 0.01 ms), default
    `matches-known-defect` at −63.58 ms, 144 of 144 clicks per cell, round trip 86.58 ms with spread 0.00.
- **Not run, the user's rule:** the vendor rows (`chromium-watched-issues-debug-demo.html`) and the vendor tracker re-read.
- **The 48 kHz device pass** (the Mac's output device switched to 48 kHz, the user's Chrome 158 through claude-in-chrome): the
  sample-rate audit **240 of 240**, the family maxima as on the 44.1 kHz device but `audio-wrap-onsets` 0.06 ms (0.05) and the
  wrapped hit −2.7…−2.9 dB; recording alignment at 48 000 **10 of 10**, the tally bucket for bucket, and at 44 100 (resampled)
  **10 of 10** with 43 of 60 rows carrying sub-millisecond tail deficits (up to 1.06 ms), the resampled-context shape the register
  recorded on 0.0.179 / 0.0.180; multi-mic +1.167 on all 32 rows; loudness **28 of 28** at both context rates, every judged metric
  identical to the 44.1 kHz device; MIDI input **36 of 36** `aligned`; MIDI output Runs A / B / C every page cell `bus-true` and
  every engine cell `on-time`; combined calibrated `together`, default −47.60 ms (the mic round trip 69.60 ms on this device
  against 86.58 on 44.1 kHz). The offline-only audits need no device pass (their note's one-time proof).
- **Not run (hardware or a hand):** the hidden-page `cover` row, the monitoring pages' `?input=mic` rows, and the `audio-verify`
  scenarios.
- **Not provoked:** the OPFS open timeout and retry, the render length-limit fade-out, Tail on (no audit renders it), the
  16-bit sample path (the demos store float32), the Playfield pad migration.
- **Docs:** `documentation/16-midi.md` and `08-recording.md` (note feature boxes; monitoring: what both modes carry, the monitor
  pan law, a refused input), `09-editing-fades-and-automation.md` (a cut keeps outer fades; region gain range), `10-export.md`
  (the length-limit fade), `07-building-a-complete-app.md` (a deprecated write throws),
  `internals/03-cross-thread-protocols.md` (`fetchSample?`, `SoundfontBank.Bank`), `internals/04-sample-loading.md` (the unstored
  offer without a notifier), `internals/05-devices-and-effects.md` (Playfield pads); root `CLAUDE.md` (RuntimeNotifier, region
  gain, the three monitoring pages' expectations), `src/demos/recording/CLAUDE.md` (the monitor chain, a refused input, the
  unstored offer), `src/demos/midi/CLAUDE.md` (note feature boxes), `src/demos/playback/CLAUDE.md` (`isGroup`),
  `src/demos/instruments/CLAUDE.md` (Tail); the MIDI overview's note-fields prose; the `sdk-upgrade` skill (the three monitoring
  pages in its sweep table). Every new signature checked against the installed `.d.ts`; the behaviour claims read from the
  installed `.js` or the tag's source, as each says.
