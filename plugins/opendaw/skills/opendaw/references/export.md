# Export and offline rendering

Rendering a project to audio without the live engine: `OfflineEngineRenderer` (step-by-step, `start`, `render`,
`renderSection`), `MixdownSection`, export configurations (mixdown, stems, metronome), changing only the render's
copy, level-true renders without the master Maximizer, encoding WAV, comparing renders bit for bit, and moving
audio units between projects with presets and transfers. Booting the engine that every render needs: setup.md.

Contents: The one render path · Render an exact range · start / render / renderSection · Change only the render ·
Level-true renders · Export configuration · Accuracy and edges · Freeze vs Bounce · Encode WAV · Bit-identical
comparisons · Presets and transfers

## The one render path

- Every offline render runs the WASM engine in a dedicated worker, registered by `WasmEngine.install({ …,
  offlineWorkerUrl })` (setup.md). Without it `OfflineEngineRenderer.create` throws "No engine worker installed".
  `WasmEngine.install` does it by calling `OfflineEngineRenderer.install(offlineWorkerUrl, {wasmUrl, extraDevices,
  jobWorkerUrl})`
  (upstream: packages/studio/core-wasm/src/WasmEngine.ts at the 0.1.4 tag); call that directly only for a custom
  worker. `OfflineEngineRenderer.isInstalled()` tells. There is no engine-selection parameter and no other offline engine.
- Do not build an `OfflineAudioContext` + `AudioWorklets.createFor` + `createEngine` render: `WasmEngine.ensureReady`
  registers the processor module only on the FIRST context it is called with and returns `true` for every later
  one without registering, so engine creation on a second context throws
  `InvalidStateError: 'engine-wasm-processor' is not defined`. (upstream:
  packages/studio/core-wasm/src/WasmEngine.ts at the 0.1.4 tag; measured:
  https://github.com/naomiaro/opendaw-test/blob/main/debug/2026-07-15-wasm-ensure-ready-second-context/note.md)
- Engine preferences (metronome, playback) never travel into an offline render; the metronome is part of the export
  configuration (below).
- The offline renderer does not run the loudness meter (engine.md): measure a rendered file yourself.

## Render an exact range

- Pass `project.copy()`, never the live project. `create` connects the source's `liveStreamReceiver`, which a live
  engine already holds ("Already connected"), and `start` / `renderSection` write the source's loop area and
  markers for the render. The copy also isolates any mutation you make for the render.
- `create` snapshots the project bytes (`toArrayBuffer()`): edits to the source after `create` do not reach the
  render.
- `play()` and `waitForLoading()` poll `queryLoadingComplete` with no ceiling, and a wedged worker never answers
  `step`: wrap them in a deadline, or an export hangs forever without an error.
- `step(n)` returns exactly `n` frames per channel, `numberOfChannels = countStems × 2`. Validate the shape anyway.
- `create(source, config, sampleRate = 48000, abortSignal?)`. Always `stop()` + `terminate()` the renderer and
  `terminate()` the copy.
```ts
const withDeadline = <T>(work: Promise<T>, ms: number, what: string) =>
  Promise.race([work, new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`${what}: no answer in ${ms} ms`)), ms))]);

async function renderRange(project: Project, start: ppqn, frames: number, sampleRate: number,
                           mutateCopy?: (copy: Project) => void): Promise<Float32Array[]> {
  const copy = project.copy();
  try {
    copy.editing.modify(() => copy.timelineBox.loopArea.enabled.setValue(false));
    mutateCopy?.(copy);                          // changes reach the render only
    const renderer = await OfflineEngineRenderer.create(copy, Option.None, sampleRate);
    try {
      renderer.setPosition(start);
      await withDeadline(renderer.play().then(() => renderer.waitForLoading()), 30_000, "loading");
      const channels = await withDeadline(renderer.step(frames), 30_000, "step");
      if (channels.length !== renderer.numberOfChannels || channels[0].length !== frames) throw new Error("bad render shape");
      return channels;
    } finally { renderer.stop(); renderer.terminate(); }
  } finally { copy.terminate(); }
}
```
- A `step` keeps the rest of its last render quantum for the next one, so a range can be rendered in several `step`
  calls on one renderer and stays sample-exact; a `setPosition` or a stop with reset clears it. (measured:
  https://github.com/naomiaro/opendaw-test/blob/main/debug/2026-11-05-render-section-latency-gap/note.md)
- Use one renderer per render. A second `play()` on one renderer after `stop()` comes back delayed by the chain's
  plug-in compensation (the trim is spent once). (measured:
  https://github.com/naomiaro/opendaw-test/blob/main/debug/2026-11-06-export-regression/note.md)

## start / render / renderSection

- `OfflineEngineRenderer.start(source, config, progress, abortSignal?, sampleRate = 48000)` → `Promise<AudioData>`.
  `progress` is a `DefaultObservableValue<number>` (not a `Progress.Handler`). It turns the loop area off for the
  render and renders `[0, project.lastRegionAction()]`, or `config.range` (`"full"` or `{ start, end }` in PPQN).
- The range on `start` is a MINIMUM, not an end: rendering goes on past `end` until 10 s of silence (at most
  `end + 30 s`), then trims trailing silence to its first quarter second. A 0..2 s range over a 4 s region returns
  ~4.25 s. Step an exact range instead.
- `renderer.render(config, start, end, progress, abortSignal?)` takes an `OfflineEngineRenderConfig`
  (`silenceThresholdDb`, `silenceDurationSeconds`, `minDurationSeconds`, `maxDurationSeconds`), not an
  `ExportConfiguration`. It does not stop at `end` (that only drives `progress`): it stops at silence past
  `minDurationSeconds`, or at `maxDurationSeconds`. Without `minDurationSeconds` a gap of 10 s inside the music ends
  the file there. `render`, `start` and `renderSection` terminate the renderer themselves.
  (upstream: packages/studio/core/src/OfflineEngineRenderer.ts at the 0.1.4 tag)
- The silence check reads only the channels the render returns, not the master: in a single-stem export the stem's
  own silence ends the render even while other units still sound; with several stems all of theirs must be silent.
  (upstream: packages/studio/core-wasm/src/offline-worker.ts at the 0.1.4 tag; the single-stem case measured:
  https://github.com/naomiaro/opendaw-test/blob/main/debug/2026-11-06-export-regression/note.md)
- `MixdownSection.collect(project)` lists the entire song (`key: "song"`), the loop area once (`"loop"`) and twice
  (`"loop-two-passes"`, keeps the second pass) when `loopArea.to > from`, and one section per marker (key = marker
  UUID). `MixdownSection.find(sections, key)` falls back to the entire song for an unknown key.
- `OfflineEngineRenderer.renderSection(source, config, section, progress, abortSignal?, sampleRate?)` sets the loop
  area and turns the marker track off for the render, restoring them with a raw transaction (no undo entry).
  Sections with `tail: false` (loop, a marker followed by another) are sample-exact; the song and the last marker
  render to silence like `start`.
- Every offline path settles plug-in delay compensation and trims it before the first kept frame: an export starts
  aligned.

## Change only the render

`project.copy()` builds new box instances; the copy has its own `editing`. Two ways to render a variant:
- Mutate the COPY (preferred): `copy.editing.modify(() => …)` before `create` (the `mutateCopy` hook above). The live
  project and its undo history are untouched.
- Mutate-copy-restore on the live project, when the change is easier to make there: modify, `project.copy()`
  (synchronous), restore — all in one synchronous task, so no audio block runs between. It adds two undo steps.
- Never write the original's boxes inside the copy's `modify` (or the reverse): it throws "Modification only
  prohibited in transaction mode".
- `project.copy()` validates the copy: a region with a negative position or a duration ≤ 0 is deleted, an
  overlapping region is trimmed to the next one's start (both deleted when they start together), and
  `RuntimeNotifier.info` reports "Some data is corrupt". A project with overlaps renders differently from what the
  live engine plays. (upstream: packages/studio/core/src/project/ProjectValidation.ts at the 0.1.4 tag)

## Level-true renders (the master Maximizer)

`Project.new` puts a Maximizer (a plugin box named `"MaximizerDeviceBox"`, labelled "Master Maximizer", look-ahead off) on the output unit whenever the studio
preference `engine["auto-create-output-maximizer"]` is true — its default. Every project carries one, and every
offline render includes it. A render whose LEVELS matter (peaks, velocity, loudness, comparisons against a
reference) removes it from the copy and asserts it found exactly one:
```ts
function removeMasterMaximizer(copy: Project): number {
  const master = copy.rootBoxAdapter.audioUnits.adapters().find(unit => unit.isOutput);
  if (master === undefined) throw new Error("no output unit");
  const maximizers = master.audioEffects.unwrap("output hosts no audio effects").adapters()
    .map(effect => effect.box)
    .filter(box => box.name === "MaximizerDeviceBox"); // stock devices have no class of their own
  copy.editing.modify(() => maximizers.forEach(box => box.delete()));
  return maximizers.length;
}
await renderRange(project, 0, frames, 48_000, copy => {
  if (removeMasterMaximizer(copy) !== 1) throw new Error("expected one master Maximizer");
});
```
To create projects without it: `StudioPreferences.settings.engine["auto-create-output-maximizer"] = false`
(`@opendaw/studio-core`) before `Project.new`. That preference persists in `localStorage["preferences"]` for the
origin. (upstream: packages/studio/core/src/project/Project.ts, packages/studio/adapters/src/project/ProjectSkeleton.ts)
A stock Maximizer inserted by your code has look-ahead ON by default (adds latency; the Compressor's is off).
The master's look-ahead-off mode is not a brick wall: the gain is eased in over about 5 ms and nothing clamps, so an
onset passes nearly whole (a +6 dBFS sine burst read +6.00 dBFS for its first 4.8 ms, live and offline alike) while a
sustained signal is held at −0.001 dBFS. With look-ahead on, the output is delayed 5 ms and clamped to ±1. Read output
peaks against that. (upstream crate: crates/stock-devices/device-maximizer/src/lib.rs; measured in this repo's
`master-maximizer-overs-debug-demo.html`)

## Export configuration

`ExportConfiguration` (`@opendaw/studio-adapters`): `{ stems?, metronome?, range? }`. Pass `Option.None` or
`Option.wrap(config)`.
- Channel layout: `ExportConfiguration.countStems(config)` stereo pairs. `Option.None` or no `stems` → 1 (a stereo
  mixdown). With `stems`: one pair per entry, in key order, plus one pair for a metronome stem, LAST. 0 pairs →
  "Nothing to export". Name channel pairs with `ExportConfiguration.stemFileNames(config)` (it includes the click);
  `sanitizeExportNamesInPlace(config)` fixes collisions and illegal characters.
- A stem is keyed by `UUID.toString(audioUnitBox.address.uuid)`:
  `{ includeAudioEffects, includeSends, useInstrumentOutput, skipChannelStrip?, fileName }` (the first three are
  required). `useInstrumentOutput: true` takes the raw instrument output: effects, sends AND the channel strip are
  bypassed, so `includeAudioEffects` / `includeSends` do nothing — set it `false` for a normal stem.
  `skipChannelStrip: true` bypasses volume/pan/mute and also drops sends whatever `includeSends` says.
- Metronome: audible only when the configuration says so (`ExportConfiguration.isMetronomeAudible`).
  ```ts
  // click mixed into a stereo mixdown (no stems)
  const mix: ExportConfiguration = { metronome: { includeInMixdown: true, settings: { gain: -6 } } };
  // click as its own stem, after the unit stems
  const stems: ExportConfiguration = { stems: { [UUID.toString(drums.address.uuid)]:
      { includeAudioEffects: true, includeSends: false, useInstrumentOutput: false, fileName: "drums" } },
    metronome: { stem: { fileName: "Click" } } };
  // click only
  const clickOnly: ExportConfiguration = { stems: {}, metronome: { stem: { fileName: "Click" } } };
  ```
  `settings` is `Partial` of the engine's metronome settings without `enabled` (`gain`, `beatSubDivision`,
  `monophonic`; schema defaults otherwise). `clickSounds: { downbeat?, beat? }` (`AudioData`) replaces the
  synthesized 880 / 440 Hz clicks. `includeInMixdown` is ignored when `stems` is present; `stem` without `stems`.
- `range` is read only by `OfflineEngineRenderer.start`; a live engine never reads it.

## Accuracy and edges

- Inside a 128-frame block the render is frame-accurate: a metronome click, and a region or note starting on a whole
  frame, plays on that frame: each block carries the transport's anchor pulse and that pulse's frame in the quantum,
  and the engine places a pulse at `anchor_frame + floor(frames from the anchor)`, not from the block's start pulse
  (upstream crates: crates/transport/src/transport.rs `Block`, crates/dsp/src/ppqn.rs `frame_at` at the 0.1.4 tag;
  measured: https://github.com/naomiaro/opendaw-test/blob/main/debug/2026-11-06-export-regression/note.md)
- A render that starts mid-content (`setPosition`, a section start) treats the first block as a jump and fades the
  sounding material in over about 5 ms: its first frames differ from the same span of a continuous pass from 0.
  Compare against a reference rendered the same way, or start earlier and discard. (same note)
- Scripted devices (Werkstatt, Spielwerk, Apparat): the renderer re-registers each script from its stored `code`,
  and only when the code starts with the header `ScriptCompiler.compile` writes. A script stored without it is
  skipped: a Spielwerk then forwards its input, so the row renders as a pass-through, not as the script.
  (upstream: packages/studio/core/src/OfflineEngineRenderer.ts, `loadScriptDevice`)

## Freeze vs Bounce

Two ways to turn a unit into audio, with different effects on the project and the engine. Measured on a two-synth
project (identical Vaporisateur pads into a Reverb, one four-bar region each, 112 bpm, each unit's fader at −14 dB,
master Maximizer removed; the mix peaks at −4.2 dBFS and reads −18.4 dBFS RMS over the region, offline at 48 kHz), at
48 000 and 44 100 Hz. (measured: https://github.com/naomiaro/opendaw-test/blob/main/debug/2026-12-15-freeze-vs-bounce/note.md)

- **Freeze** (`project.audioUnitFreeze`) is engine-only. It renders the unit and the engine plays that audio in its
  place (`engine.setFrozenAudio`); no box changes, so it is not an undo step. A frozen unit's audio exists only in the
  live engine: an offline render of a copy plays the live chain.
  - Not saved: `project.toArrayBuffer()` into `Project.load` reopens the unit live (measured: reopened Synth A read
    unfrozen).
  - A bpm change or a tempo automation change unfreezes every frozen unit and notifies each; deleting a frozen unit
    drops its entry, and undoing the deletion brings the unit back unfrozen. A unit holding a Sink is refused through
    `RuntimeNotifier.info` ("Cannot Freeze"). (upstream: packages/studio/core/src/AudioUnitFreeze.ts)
  - A note moved on a frozen unit is not heard: the mix recorded after the move is bit-identical to the one before it,
    and after Unfreeze it differs (residual −28.8 / −28.8 dB at 48 kHz); the frozen audio keeps the old note.
- **Bounce** (`AudioBounce.bounce(project, sampleService, regions, options)`) is a box edit: one `editing.modify`, so
  one undo step. It adds a Tape unit at the source's index + 1 labelled `<source label> Bounce`, one audio region at
  the job's start, and mutes the source's regions. The Tape plays the bounced file bit for bit (max diff 0 against the
  rendered `AudioData`, measured at bar 1 and with the region moved to bar 2, which at 48 kHz falls between two frames
  and plays from the rounded one; other positions and tempo changes not measured). It survives save and reopen: the source stays muted and the Tape and its region are there.
  `collectJobs` / `assignLanes` give each job's lane (greedy, first lane free at its start); `merge` makes one job.
  (upstream: packages/studio/core/src/AudioBounce.ts)
  - With `tail: true` the file runs past the region to where the tail falls under −72 dB (`SilenceThreshold`). The
    next job's span can start inside that tail and go to the next lane.
  - Deleting the source leaves the bounced Tape in place.
  - The default tap is `"pre-fader"` (`skipChannelStrip`): the file holds the unit before its fader and pan, and the
    new Tape is created at 0 dB, centre; nothing carries the source's fader over. A source whose fader is not at 0 dB
    therefore plays at a different level once bounced: with the faders at −14 dB, Synth B came back 14 dB louder (the
    file peaks at +3.8 dBFS, float, not clipped) and the mix read a residual of +6.0 dB against the one before.
    `tap: "post-fader"` writes the fader into the file and the region matched bit for bit. (upstream:
    packages/studio/core/src/AudioBounce.ts, `stemConfiguration` and `applyEdit`)
- **Sound** (live tap on the engine output at 48 kHz, from bar 1 to 2 s past the region; two live passes as the
  control: residual −200 dB): Freeze is bit-identical to the live unit over the region and those 2 s of tail. Its
  render (`OfflineEngineRenderer.start` on the unit's stem, channel strip skipped, the engine applying the fader on
  playback) ends 2.51 s after the region (11.08 s at 48 kHz, 11.16 s at 44.1 kHz), where it trims trailing silence; the
  part it leaves out peaks at −98.8 dBFS in the mix (−84.8 before the fader). A post-fader Bounce is bit-identical over
  the region and differs from 2.00 s after it (the difference peaks at −74.8 dBFS). The default pre-fader bounce file
  ends 2.26 s after the region (10.83 s at 48 kHz, 10.91 s at 44.1 kHz), where its tail falls under −72 dB
  (`SilenceThreshold`, before the fader); the part it leaves out peaks at −86.1 dBFS in the mix. (upstream:
  packages/studio/core/src/AudioUnitFreeze.ts renders through `OfflineEngineRenderer.start`, whose render keeps the
  frames up to its silence tail's cut: packages/studio/core-wasm/src/offline-worker.ts and silence-tail.ts at the 0.1.4
  tag)
- **DSP load** (the engine's `cpuLoad`, median of reads 2–4 over 4 s, 48 kHz): both live 9–12 %, Synth A frozen
  5–6 %, Synth B bounced 7 %, both converted 1–2 %. In the measured runs Bounce saved about as much as Freeze: the
  muted source region produces no notes and the source unit adds next to nothing on silence. Measured on one machine
  and one browser (Chrome, 12 hardware threads); other hardware is not measured.
- A fresh engine reads one or more absurd `cpuLoad` figures (a block measured in seconds) when the old engine's clock
  lease is released first; start the new engine before releasing the old one (a console probe, no repro page yet,
  nothing filed).
  (measured: https://github.com/naomiaro/opendaw-test/blob/main/debug/2026-12-15-dsp-load-clock-restart/note.md)
- Audit: 13 of 13 rows read `as-source` at both page rates, among them a level row (the project rendered offline
  peaks between −20 and −1 dBFS, so the comparisons cannot pass on near-silence), a range's pre-roll cut landing on the frame, a
  range's stem sum, the bounce's edit and undo, and the freeze rules above
  (measured: https://github.com/naomiaro/opendaw-test/blob/main/debug/2026-12-15-freeze-vs-bounce/note.md).

## Encode WAV

`WavFile` is in `@opendaw/lib-dsp`: `encodeFloats` (32-bit float), `encodeInts16`, `encodeInts24` (clamp to ±1),
each taking `AudioData` or any `{ sampleRate, length, numberOfChannels, getChannelData(ch) }`, plus an optional
`maxLength`. `decodeFloats(buffer)` returns `AudioData` (`{ sampleRate, numberOfFrames, numberOfChannels, frames }`),
not `{ channels, numFrames }`; it reads 16-bit and 24-bit PCM and 32-bit float, and panics on any other format
(upstream: packages/lib/dsp/src/wav-file.ts at the 0.1.4 tag). Wrap a stem pair without copying:
```ts
const wav = WavFile.encodeFloats({ sampleRate: audio.sampleRate, length: audio.numberOfFrames, numberOfChannels: 2,
  getChannelData: (ch: number) => audio.frames[pair * 2 + ch] });
```

## Bit-identical comparisons

- An offline render loads the project from its bytes, so audio units arrive sorted by UUID, and a bus sums them in
  that order; float addition depends on order. A live engine appends units as they arrive, so its order also
  depends on edit history. (upstream crate: crates/engine/src/audio_unit/mod.rs)
- A render of `project.copy()` (same UUIDs) is bit-identical. The same content BUILT AGAIN (fresh UUIDs) differs in
  the last bits wherever several units sum (about −138 dBFS without the master Maximizer, about −113 dBFS through
  it); one soloed unit and stems stay bit-identical. A mismatch of that size between two builds is rounding, not a
  regression. (measured: https://github.com/naomiaro/opendaw-test/blob/main/debug/2026-11-06-mixdown-uuid-order/note.md)
- To compare mixdowns across builds or SDK versions, replace `UUID.generate` with an ASCENDING counter before the
  project is created (`Project.new`, `createInstrument`, `insertEffect` all use it), in test code only. Ascending, not
  a seeded stream: extra `generate()` calls between units keep their relative order. Assert the units' UUIDs read
  back as expected, so an upstream change that bypasses the replacement fails loudly.
  ```ts
  let next = 1;
  (UUID as { generate: () => UUID.Bytes }).generate = () => {
    const bytes = new Uint8Array(UUID.length);
    new DataView(bytes.buffer).setUint32(12, next++);
    bytes[6] = 0x40; bytes[8] = 0x80;
    return bytes;
  };
  ```
- Hash the AUDIO (SHA-256 of the WAV or the float frames), never `project.toArrayBuffer()`: the skeleton stamps the
  creation time, so the bytes differ on every build.

## Presets and transfers

All in `@opendaw/studio-adapters`; they create boxes, so call them inside the target project's `editing.modify()`.
- `PresetEncoder.encode(audioUnitBox, { excludeEffect?, includeTimeline? })` → bytes for one audio unit (instrument,
  effects, optionally its regions). `encodeEffects(boxes, PresetHeader.ChainKind.Audio | .Midi)` encodes a chain;
  `encodeLayerInstrument(box)` one composite layer's instrument.
- `PresetDecoder.decode(bytes, target.skeleton, insertIndex?, destination?)` → the new `AudioUnitBox`es. Bytes with a
  wrong magic header (`PresetHeader.MAGIC_HEADER_OPEN`), an unsupported version (`PresetHeader.FORMAT_VERSION`) or a
  box graph that does not parse return `[]` and only `RuntimeNotifier.notify` — check the length.
  (upstream: packages/studio/adapters/src/preset/PresetDecoder.ts at the 0.1.4 tag)
- `PresetDecoder.replaceAudioUnit(arrayBuffer, unit, { keepMIDIEffects?, keepAudioEffects?, keepTimeline? })`,
  `insertEffectChain(bytes, field, index, kind)` and `replaceLayerInstrument(bytes, cellBox)` return
  `Attempt<void, string>`: check it. `insertEffectChain` with more than one effect in the bytes inserts ONE FX
  Bundler (`AudioFxBundlerBox` / `MidiFxBundlerBox`, labelled "FX Bundler") at `index`, holding the chain, and shifts
  the later effects by one; a single effect goes in directly (upstream:
  packages/studio/adapters/src/preset/PresetDecoder.ts `insertEffectChain` at the 0.1.4 tag).
  `peekHasTimeline(arrayBuffer)` reads without decoding.
- `TransferAudioUnits.transfer(units, target.skeleton, options?)` copies whole channels (effects, routing,
  automation) across box graphs; options `insertIndex`, `deleteSource`, `includeAux`, `includeBus`,
  `excludeTimeline`, `layoutOrder`, `includeGroupDescendants`, `preserveExternalConnections` (same project only).
- `TransferRegions.transfer(region, targetTrack, insertPosition, deleteSource?)` copies one region with its
  dependencies. Both share resources (samples, grooves) already present in the target instead of duplicating them.
```ts
const bytes = PresetEncoder.encode(unitBox, { includeTimeline: true });
const units = target.editing.modify(() => PresetDecoder.decode(bytes, target.skeleton)).unwrap();
if (units.length === 0) throw new Error("preset was not decoded");
```
