# Versions and upgrading

This skill is verified against **`@opendaw/studio-sdk` 0.1.11**. `scripts/check-sdk.sh` compares the installed
version with that stamp.

## On a different SDK version

- Newer than the stamp: the rules are a good first guess, not a fact. Before relying on one, confirm its names in
  `node_modules/@opendaw/*/dist/**/*.d.ts`; for behaviour, read the SDK source at the installed release's tag
  (`@opendaw/studio-sdk@<version>` in the openDAW repository). The sub-packages' own CHANGELOGs carry the real
  changes; the `studio-sdk` meta-package's says only "Version bump only".
- Older than the stamp: entries below list what changed after each older release this skill knows about.
- Upgrading an app: bump `@opendaw/studio-sdk` only, regenerate the lockfile, clear the bundler's dependency cache
  (Vite: `node_modules/.vite`). The installed tarball is the authority: a release tag can contain commits its
  npm publish was built without, so diff `dist/` folders (`npm pack @opendaw/<pkg>@<old>`) rather than trusting
  the git diff.

## Per release

### 0.1.11 (the stamp)

Nothing that stops compiling, unless the app extends `Storage` (`saveEntry` takes `Storage.EntryFile` objects, not
`[name, bytes]` pairs) or calls `PluginStorage.install` (it returns an `Installation`, not the package; `PluginPackages.install`
is unchanged). Behaviour an app may rely on changed:
- A sounding region follows a `waveformOffset` edit and a moved Signalsmith warp marker at once, no longer at the next jump, and a
  playing clip follows its warp markers, transpose and play mode (playback.md, clips.md). A workaround that jumps the transport
  to make the edit heard can go.
- A place before the start of the file is silent (playback.md).
- `cpuLoad` no longer reads one block as long as the pause when the measurement comes back on (engine.md).
- A recording that never received a frame is removed with its file, with a notice (recording.md).
- MIDI files with SysEx messages decode, and the events after one keep their time (midi.md).

New: `project.editing.history` (the applied undo steps with their updates), `Clipboard.tryWriteText` (whether it was copied),
`BrowserMidiInput.borrow` (one observer takes the keyboard's note-ons until it is terminated).

### 0.1.10

Nothing that stops compiling (`BoxGraph` gains `subscribeValidation` and `assertWritable`). Behaviour an app may rely on
changed:
- A warp-marker edit that leaves two markers on one position is rolled back whole when it throws; before, it stayed
  in the project with no undo step and blocked later marker edits (time-pitch.md).
- A soloed bus keeps its members' FX returns (core.md, Solo).
- Tubular follows a changed project A4 from its next note (time-pitch.md, Project tuning).
- `engine.isPlaying` reads false on an engine put to sleep, so a play/stop toggle works after an overload (engine.md).
- `cpuLoad` no longer reads absurd figures when the DSP-load clock restarts within two seconds (engine.md).
- A Signalsmith read far past the sample's end is silent (it could read garbage at positions past 2^32 frames).

### 0.1.9

Nothing that stops compiling. Behaviour an app may rely on changed:
- Solo: a soloed unit keeps the buses it sends to audible; a unit silenced by solo is silent in full, its sends (Pre
  included) and Sinks too; the master's own solo no longer counts (core.md, Solo).
- A Free modulator lands on the song position from the first quantum after Play, and a Sync modulator follows an
  automated tempo (modulation.md).
- Cubed and Surgeon follow the project tuning, and Apparat and Werkstatt scripts read it as the global `baseFrequency`
  (time-pitch.md). A project at A4 440 sounds the same.
- The openDrum Clap's room follows the key as Tone does.

New: `RegionEditing.changeSpeed(region, factor)` and `canChangeSpeed(region)` (playback.md). Manual corrections only (no
change to what plays): Gate ranges, Crusher level counts, the Delay's 0.96, the fader range, Random's Phase and Levels.

### 0.1.8

Nothing that stops compiling. One behaviour an app may rely on changed:
- A MIDI key pressed after the engine reports the recording start but before the downbeat is heard (about one output
  latency), and held past the heard downbeat, is written at the take's start; before, it was dropped. A key pressed and
  released inside that window is still dropped, as in the count-in (midi.md, Record notes).

What else moved: a soundfont is written straight into wasm memory while it loads (no change to what plays);
`soundfont-simplify` in studio-core-wasm exports `soundfontByteLength`, `writeSoundfont` and `describeSoundfont`.

### 0.1.7 (0.1.5 and 0.1.6 between)

Nothing that stops compiling. One behaviour an app may rely on changed:
- Note chance, a group's chance and Play One roll anew on every pass of a transport loop area: the note sequencer
  counts the jumps back since Play (a wrap, a marker repeat, an earlier `setPosition` while playing) and mixes the
  count into each roll; it starts over at 0 on a block rendered while stopped (#615). An offline render starts at 0,
  so after a live jump back a render of the same passes no longer matches what plays. An app that reads chance ahead,
  or replays a pass it heard, plays no jump back: stop, wait until `isPlaying` reads false, then seek and play (a stop
  and a play in one task do not reliably reset the count; midi.md, Read and edit notes).

What else moved:
- `ProjectApi.createAudioCompositeLayer`, `moveAudioCompositeLayer`, `deleteAudioCompositeLayer` and
  `setFrequencySplitBandCount` (#619), with `FrequencySplitBoxAdapter.MIN_BANDS` and `CROSSOVER_GAP`; replace a
  hand-built `AudioEffectCompositeCellBox` (effects.md, Containers).
- `engine.subscribeNotes` is deprecated (it never notified, #616): read played notes with `NoteStreamReceiver`.
- A curved tempo segment between two equal tempos is constant; before, `VaryingTempoMap` stepped NaN bpm there.
- `copyEffects` takes an automated effect's lane along into the target unit's tracks; before, it threw.
- WebCLAP parameter text: `engine.wclapValueToText` / `wclapTextToValue`; `WclapPluginInfo.description`.
- `migrateAutomation(boxGraph, target, map, copyId?)`; `TemplateStorage.saveAsTemplate` resolves to
  `{uuid, project, meta}`; `StudioPreferences` has `"wheel-scroll-speed"`.

### 0.1.4 (0.1.2 and 0.1.3 between)

Nothing an app on 0.1.1 must change. What moved:
- A NeuralAmp device processes an offline render from its first sample: the render waits for the NAM module load
  (#605; before, the first seconds, or all of a render taken in one `step`, came out dry).
- An effect linked after the project opened (stock effects load on demand) is built inside an effect composite or FX
  Bundler too; before, a surviving container kept its chain without it and passed the signal dry.
- `GlobalSampleLoaderManager` and `GlobalSoundfontLoaderManager` take `{ store: false }`: memory only, no OPFS.
- `SampleMetaData` has an optional `key`.
- `Messenger.for(port, name?)`: a port that cannot decode a message throws "messageerror on <name>".
- An object field's or pointer field's `subscribe` no longer calls its observer after `terminate()` for a change
  queued in the same transaction; a pointer that names a box not yet staged resolves to it when the box is staged.
- `AudioDevices.available`; without `navigator.mediaDevices`, a permission or stream request rejects with an
  `Errors.Warning` "This browser offers no audio inputs." instead of a `TypeError`.
- `ProjectBundle.decode` (and `SharedFolderSync`) ask through `RuntimeNotifier.approve` to install the plugins a
  bundle carries that are missing; Cancel rejects with `Errors.AbortError`. Without a notifier the default answers
  yes and they install silently.
- `WasmEngine.probe(context)` returns a verdict, `"options-lost" | "unknown"`.
- A monitored capture switched to an output device that fails to play falls back to the default output.
- `engine.wasm` is compiled for size (about a third smaller); the release states renders are bit-identical, and an
  export suite of 308 renders measured identical at 48 and 44.1 kHz.

### 0.1.1 (0.1.0 the same day)

Every stock device is a plugin; the maintainer's guide is `node_modules/@opendaw/studio-sdk/MIGRATION.md`. An app on
0.0.192 must:
- Boot with `await SdkAssets.install()` (serves `/opendaw/**`: workers, the engine wasm, the stock plugins) and then
  `AudioWorklets.install(<processors url>)`; add the bundler plugin (`openDAW()` from `@opendaw/studio-sdk/vite`, or the
  webpack / Next.js wrappers, or the CLI copy). A hand-served `engine.wasm` path moves to `/opendaw/engine/wasm/`.
- Replace a stock device's box class (`ReverbDeviceBox`, `NanoDeviceBox`, …) with its schema box
  (`EffectDeviceSchemaBox` / `InstrumentDeviceSchemaBox`), `instanceof` with `box.name === "ReverbDeviceBox"`, and
  `box.decay` with `DeviceFields.typed(box, "decay", Float32Field)` or `PluginBoxes.fieldAt(box, "a.b.0")`. Field names
  and types are unchanged.
- Replace its adapter class with `PluginAudioEffectAdapter` / `PluginMidiEffectAdapter` / `PluginInstrumentAdapter`, and
  `namedParameter.x` with `SchemaParameters.knob(adapter.parameters, "<field>")` / `.toggle`, which take the FIELD
  name (Pitch `cents`, Arpeggio `rateIndex`), or `.knobOf(parameters, field)` where a name occurs twice.
- Read removed statics (Arpeggio modes and rates, Velocity's `computeVelocity`, the Convolver's frame limit, Neon /
  Cubed / Tubular helpers) from the schema's parameter labels, or port them from the plugin's editor or crate.
- In Node tests, install the stock catalogue (`PluginCatalogue.install(json)`) before creating a stock device, and
  register each device's schema with a Node engine before syncing a graph that holds one.

### 0.0.192

- Writes to deprecated box fields now throw (e.g. Vaporisateur's top-level volume / octave / tune / waveform, a
  unit's `isGroup`): write the current fields.
- Nano gains a `tail` parameter.
- Fixed: a mono capture's effects-monitoring return follows the pan (openDAW#575); effects-monitoring sources survive
  an engine worklet restart (#576); the monitor pan no longer doubles the near side (#577); a mono request reaches
  direct monitoring (#578); a refused input disarms the capture and notifies once (#579); the unstored-recording
  download offer makes one attempt when no `RuntimeNotifier` is installed (#574).

### Earlier releases, for an app coming from one

Each line: the release that made the change, and what an app written against an older SDK must do.

- 0.0.184 — a parameter write in the gap after Stop no longer leaves the lane suspended into the next playback
  (openDAW#537).
- 0.0.183 / 0.0.184 — offline render fixes: no frame lost at a `renderSection` chunk boundary (#530), a render no
  longer stops at the first 10 s gap (#534), a click or region starting inside a block is no longer a frame early
  (#536).
- 0.0.182 — the OPFS worker truncates a file before removing it (#527).
- 0.0.180 — the recording/capture rewrite: takes are placed on the engine's transport anchors and the heard context
  time, end on the engine's stop stamp and wait for the input in flight (closes #479, #491, #492); the recorder no
  longer depends on animation frames (a hidden page freezes only the view). Re-read any recording code written
  before it.
- 0.0.174 — loudness meter fixes (weighting, true peak, reset, first packet: #426–#429); the recorder repairs
  Chromium's stale worklet clock on the first quantum.
- 0.0.170 — the automation touch API is gone (`touchStart` / `touchEnd`, `isTouched`, `subscribeTouchEnd`):
  automation recording is latch-only. Convolver added.
- 0.0.167 — `createTrackRegion` resolves overlaps and seeds value regions with an event at position 0;
  `new SampleService(context, detector)` takes a `BpmDetector` (`BpmDetector.Unknown` or `WasmBpmDetector`).
- 0.0.165 — every play mode plays a region to its end, then releases over ~20 ms, and fades in when starting
  mid-source; cut seams sum to the original.
- 0.0.161 — the TypeScript engine and `AudioOfflineRenderer` are removed: the WASM engine is the only engine
  (`OfflineEngineRenderer`; `WasmEngine.setEnabled` / `isEnabled` / `useForExports` are gone).
- 0.0.160 — the offline metronome moved from engine preferences to `ExportConfiguration.metronome` (#316).
- 0.0.159 — the Signalsmith play mode (`AudioSignalsmithBox`); seam and fade-product fixes on the WASM engine (#311,
  #312).
- 0.0.155 — the `OpenSampleAPI` fallback is gone: the app's `SampleProvider` is the only source.
- 0.0.133 — the engine worklet has a second output (monitoring); `monitoringMode` and the monitor setters arrive.
- 0.0.132 — `ScriptParamDeclaration` is renamed `ScriptDeclaration`; `@label` / `@group` in scripts.
- 0.0.129 — `WavFile` moved from `@opendaw/studio-core` to `@opendaw/lib-dsp`; scriptable devices (Apparat,
  Werkstatt, Spielwerk) arrive; effect display names change ("Free Reverb", "Tone3000"); `EffectFactories.AudioNamed`
  is reordered by display name and always includes NeuralAmp (the internal `includeNeuralAmp` switch that dropped it
  is gone) — a menu built from `AudioList` changes order and gains an entry. (upstream:
  packages/studio/core/src/EffectFactories.ts at the 0.0.128 and 0.0.129 tags)
- 0.0.126 — `PeaksPainter.renderBlocks` is replaced by `renderPixelStrips`.
- Open upstream at the stamp: openDAW#493 (count-in pickups of a MIDI recording dropped or snapped). Re-check on
  every upgrade.
