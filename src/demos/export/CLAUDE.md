# Export Demo — OpenDAW SDK Reference

### Offline Rendering: One Path (decision table retired at SDK 0.0.160)
`src/lib/rangeExport.ts` renders EVERYTHING through `OfflineEngineRenderer`
(`create → setPosition → play → waitForLoading → step(numSamples)`). The metronome —
formerly the reason for a legacy `EngineWorklet` path — travels in the export
configuration since 0.0.160 (openDAW#316, filed by this repo):

```ts
// click mixed into a (no-stems) stereo mixdown
{ metronome: { includeInMixdown: true, settings: { gain: -6 } } }
// click as its own stem, appended AFTER the unit stems (countStems counts the extra pair)
{ stems, metronome: { stem: { fileName: "Metronome" }, settings: { gain: -6 } } }
// metronome-ONLY stem render (every unit deselected)
{ stems: {}, metronome: { stem: { fileName: "Metronome" } } }
```

Key facts:
- **Enabled is implied by presence** — `ExportConfiguration.isMetronomeAudible(config)`:
  `includeInMixdown === true` (no stems) or `metronome.stem` defined (with stems). No
  metronome key = silent. `settings` is `Partial<Omit<EngineSettings["metronome"],
  "enabled">>` (gain/beatSubDivision/monophonic, schema defaults otherwise);
  `clickSounds: {downbeat?, beat?}` replaces the synthesized 880/440 Hz defaults.
- **`config.metronome` is consumed by the WASM offline worker** — the only offline
  render path the SDK ships (the TS engine and its offline worker were removed in
  0.0.161; `OfflineEngineRenderer` has no engine-selection parameter anymore).
- **Metronome stem channel order**: unit stems in `stems` key order, click pair LAST —
  matches `ExportConfiguration.stemFileNames`; `sanitizeExportNamesInPlace` renames the
  click (not a project stem) on filename collision.
- **`renderer.render(config, start, end, progress)` does NOT stop at `end`** — the worker
  loop runs until silence detection or `config.maxDurationSeconds`; `endPosition` only
  drives the progress observable. For exact ranges always use `step(numSamples)`.
- **`render` stops at 10 s of silence, judged on the channels it returns, but only past
  `config.minDurationSeconds`.** `start` and `renderSection` with a tail pass the range's length
  there (and that plus 30 s as `maxDurationSeconds`), so a region after a long gap inside the range
  stays in the file; a direct `render` call without `minDurationSeconds` ends at the
  first 10 s gap (openDAW#534, `debug/2026-11-06-export-regression/note.md` Finding 2). In a
  single-stem export the stem's own silence is what counts (with several, all must be silent:
  read, not measured). `step` does not go through `render`. The trailing silence after the last
  sound is trimmed to its first quarter second (`sampleRate / 4` frames).
- **`ExportConfiguration.range` on `start` sets a minimum, not an end.** The timeline plays on past
  `end` until 10 s of silence (at most 30 s): a range of 0..2 s on a 4 s region returns all 4 s and a
  quarter second (harness row `range-none-start-ends-in-sound`). Upstream records it in
  `plans/issues/434-mixdown-sections.md` and answers with `renderSection` (sample-exact except Entire song
  and the last marker). No studio caller passes a range; the demos step exact ranges.
- **A section or `setPosition` start fades in over about 5 ms**, the engine treating the first
  block as a jump; the first frames of such a render differ from a continuous pass. A second
  `play` on one renderer after a stop with reset is not trimmed of its plug-in compensation: on a chain with a reported latency the
  render comes back delayed by it. No SDK export path replays on one renderer (inferred, not checked across every caller), so it
  concerns a demo driving a renderer directly.
- **`step(numSamples)` returns exactly numSamples frames** per channel
  (`numChannels = countStems × 2`). Validate `channels.length` and `channels[0].length`
  anyway — a wedged worker returns garbage.
- **Pass a `project.copy()`, never the live project** — `create()` connects the source's
  `liveStreamReceiver` (throws "Already connected" against a live engine). The copy also
  isolates loopArea/mute mutations.
- **`play()` + `waitForLoading()` poll with no ceiling** — wrap them (and `step`) in a
  deadline (`src/lib/deadline.ts` `withDeadline`) or a wedged worker hangs the export
  forever with no error.
- **`AudioOfflineRenderer` no longer exists** — deleted in SDK 0.0.161 together with the
  whole TypeScript engine (the openDAW#315 closing comment made good on "The Typescript
  audio-engine will be removed soon"). Before deletion it was already non-functional here
  (threw `InvalidStateError` once any WASM engine booted). `audioExport.ts` now renders
  through `OfflineEngineRenderer.start` — from a `project.copy()`, because unlike the old
  API it does NOT copy internally.
- **Every offline render runs the WASM offline worker** — the only engine in the SDK;
  `create`/`start` take no engine-selection (`variant`) parameter. audio-verify was
  re-run and recalibrated on the WASM worker — see `.claude/skills/audio-verify/SKILL.md`
  (2026-07-16 entry) for the medians.
- Verified at 0.0.160: new-API metronome mixdown is metric-identical to the 0.0.159
  preferences-path render; metronome stem is a pure click track (project-BPM lock,
  stability 0.989); audio-verify grid scenarios (metronome → WASM worker) match every
  calibrated median exactly.

### Offline Audio Rendering (Export)
With `Option.None`, `ExportConfiguration.countStems(config)` returns 1 (not 0), so the
mixdown branch is selected (empty stems list inside the engine) and the metronome is
mixed in only when the export configuration asks for it (`metronome.includeInMixdown` —
see above; engine preferences never travel into an offline render). Provide a non-empty
`ExportConfiguration.stems` map to take the stem branch (click stem only via
`metronome.stem`).

**Higher-level shortcut** (when you don't need step-by-step control):
- `OfflineEngineRenderer.start(source, optConfig, progress, abortSignal?, sampleRate?)` →
  `Promise<AudioData>` — renders `[0, lastRegionAction()]` (or `config.range`). `progress`
  is a `DefaultObservableValue<number>` (NOT a `Progress.Handler`). Also exposes
  `.create(source, optConfig, sampleRate?, abortSignal?)` for step-by-step
  (`play(): Promise<void>`, `step(samples)`, `setPosition`, `waitForLoading`, etc.) and
  `.render(config, start, end, progress, abortSignal?)` for arbitrary ranges (config is
  `OfflineEngineRenderConfig`, not `ExportConfiguration`).

Pass a copy (not the live project) — the renderer connects the source's
`liveStreamReceiver`, which conflicts with a live engine.

**A `step` keeps the rest of its last quantum for the next one**, so an exact range can be rendered in several
`step`s on one renderer, whatever the latency; a `setPosition` or a reset clears it. `renderSection` with `tail: false`
relies on this (regression page `render-section-latency-debug-demo.html`, openDAW#530,
`debug/2026-11-05-render-section-latency-gap/note.md`).
A stock Maximizer's look-ahead is on by default (the Compressor's is off), and the one `Project.new` puts on
the master has it off.

### Sections: `MixdownSection` + `renderSection`

`MixdownSection.collect(project)` lists the entire song, the loop area (once / two passes) and
every marker section; `OfflineEngineRenderer.renderSection(source, optConfig, section,
progress, abortSignal?, sampleRate?)` renders one, setting the loop area and marker track for
the render and restoring them via raw `beginTransaction` / `endTransaction` (no undo entry).
A two-pass loop keeps the second pass. Every offline path settles plug-in delay compensation
and trims it from the start before the first frame is kept.

### Audio Unit UUIDs Set the Summing Order, So They Reach a Mixdown's Bits
The engine does not sort units by mixer order ("order is not audible",
`crates/engine/src/audio_unit/mod.rs` `observe_audio_units`). An offline render boots from the
project's bytes, so its units arrive sorted by UUID and the bus sums them in that order
(`AudioBusProcessor::process`), and 32-bit float addition depends on order. A running engine appends a
unit that arrives later, and a re-route moves a source to the end (`mod.rs` `reconcile_units`,
`routing.rs` `add_audio_source`), so live order also depends on the edit history. Measured offline,
five units, both page rates; run and figures in `debug/2026-11-06-mixdown-uuid-order/note.md`:
- A mixdown of the same project through `project.copy()` is bit-identical: a copy keeps its UUIDs.
- The same content BUILT AGAIN gets fresh UUIDs: every mix row differs, about 40 % of samples, at most
  1.19e-7 (−138.5 dBFS) without the master Maximizer, up to 2.1e-6 (−113 dBFS) through it. A
  mismatch of this size between two builds is rounding, not a regression.
- One unit soloed by muting the others, and the stems, stay bit-identical on fresh UUIDs.

To compare a mixdown across builds or SDK versions, replace `UUID.generate` with an ascending counter
BEFORE `initializeOpenDAW` (`Project.new`, `createInstrument` and `insertEffect` all reach it; code in
`documentation/10-export.md`, "Bit-Exact Renders and Audio Unit UUIDs"). Ascending, not seeded: the
hashes held with 0, 3 and 17 extra `generate()` calls per unit, where a seeded stream changes every
later UUID after one extra call. Descending gives a different, equally stable hash, the positive
control that order is the cause. Assert the units' UUIDs read back as expected, so a change upstream
that stops the replacement reaching them fails loudly.

Hash the audio, never `project.toArrayBuffer()`: `ProjectSkeleton` stamps the creation time, so those
bytes differ on every build. Not measured: other machines and browsers, buses and aux sends in the
mix.

### Export Regression Harness (Standing Sweep)
`export-regression-audit-debug-demo.html` (`?rate=48000|44100`, `&fill=1`, `&rows=<id,id>` or `&group=<group>`,
`&uuid=descending` for the positive control) renders 308 rows through every SDK export path (`step`, `start`,
`renderSection`, stems, bounce, positions, latent and effect chains, markers played twice, loop wraps on and beside a block's end,
regions starting inside a block, a gap inside an export range and a range that ends inside sound) from sources generated in memory, with ascending UUIDs so
a mixdown's bits are reproducible. Each render is hashed against an accepted register (`register/<rate>.json` beside the
note); a row is `identical`, `changed` or `failing` (an invariant broke), and a `failing` row whose signature matches a label in
`exportRegressionFindings.ts` reads `known-finding`, which is not a pass. The page uploads a WAV only for a row that is not
`identical`. Read a run with `node scripts/audit/export-regression/table.ts <token> [--library <clone>] [--diff <rowId>]`; `--accept`
writes the register and copies the WAVs into the library clone only after a person's read, never on a failing, errored or
descending run. The WAV library is the private LFS repo `naomiaro/opendaw-export-wavs`, cloned at `~/Code/opendaw-export-wavs`
(or `$EXPORT_WAV_LIBRARY`); `&fill=1` uploads every row's WAV; every download counts against its bandwidth. Hash the audio, never the project bytes (above).
A metronome click, and a region or note starting on a whole frame inside a 128-frame block, plays on that frame: each block
carries the transport's anchor pulse and frame, and the engine places a pulse from it (openDAW#536, filed by this harness, fixed).
The in-block rows (`group=in-block`) and the metronome stems hold that to the frame with no label: a frame early reads `failing`.
The rows pick their starts with the old arithmetic (`src/lib/audit/exportRegressionInBlock.ts`), one start it put early and one on
time. The run, its findings and the reading recipe: `debug/2026-11-06-export-regression/note.md`.

### Mutate-Copy-Restore Pattern for Offline Rendering
`project.copy()` creates new box instances — you cannot modify the original project's
boxes through the copy's `editing.modify()` (throws "Modification only prohibited in
transaction mode"). To capture muted state in a copy:
```typescript
// 1. Save state, 2. Mutate original, 3. Copy (synchronous), 4. Restore original
const saved = track.audioUnitBox.mute.getValue();
project.editing.modify(() => track.audioUnitBox.mute.setValue(true));
const projectCopy = project.copy(); // synchronous — captures muted state
project.editing.modify(() => track.audioUnitBox.mute.setValue(saved)); // restore immediately
// 5. Use projectCopy for async rendering — original is already restored
```
The mute window is a single synchronous JS task — no audio blocks process in between.

### WavFile.encodeFloats Accepts Duck-Typed Input
`WavFile.encodeFloats` takes any `{sampleRate, length, numberOfChannels, getChannelData}`
— wrap `ExportResult.channels` directly instead of copying through `channelsToAudioBuffer`
when encoding render output for upload/download.
Encoders: `encodeFloats` (32-bit float), `encodeInts16` (16-bit PCM, clamps to [-1,1]) and
`encodeInts24` (24-bit PCM, same clamping). `decodeFloats(buffer)` returns `AudioData`
(`{sampleRate, numberOfFrames, numberOfChannels, frames: Float32Array[]}`), NOT `{channels, numFrames}`.

### Transfer APIs (Cross-Project Copy)
`@opendaw/studio-adapters` provides namespace utilities for copying content between
projects. Both work across `BoxGraph`s — shared resources already present in the
target graph are reused rather than duplicated.

**TransferRegions** — copy a single region (with dependencies) to a target track:
```typescript
import { TransferRegions } from "@opendaw/studio-adapters";

const newRegion = TransferRegions.transfer(
  sourceRegion,     // AnyRegionBox
  targetTrack,      // TrackBox
  insertPosition,   // ppqn
  deleteSource = false,
);
```

**TransferAudioUnits** — copy whole mixer channels (effects, routing, automation):
```typescript
import { TransferAudioUnits } from "@opendaw/studio-adapters";

const newUnits = TransferAudioUnits.transfer(
  [sourceAudioUnitBox, ...],
  targetProject.skeleton, // ProjectSkeleton
  {
    insertIndex?: int,
    layoutOrder?: boolean,
    includeGroupDescendants?: boolean,
    preserveExternalConnections?: boolean, // same-project duplication: keep external output refs
    deleteSource?: boolean,
    includeAux?: boolean,
    includeBus?: boolean,
    excludeTimeline?: boolean,
  },
);
```

### Preset Encode/Decode (Audio Unit State)
Encode/decode preset is per `AudioUnitBox` (a mixer channel), not per device:
```typescript
import { PresetEncoder, PresetDecoder } from "@opendaw/studio-adapters";
import type { PresetHeader } from "@opendaw/studio-adapters";

// Encode an audio unit (instrument + effects + optional timeline)
const bytes = PresetEncoder.encode(audioUnitBox, {
  excludeEffect?: (box) => boolean, // skip specific effect boxes
  includeTimeline?: boolean,        // include track regions/events
});

// Decode into a target project — returns the new audio unit boxes. A bad header, an
// unsupported version or an unreadable graph returns [] after a RuntimeNotifier.notify.
const newUnits = PresetDecoder.decode(bytes, targetProject.skeleton, insertIndex?, destinationBus?);

// Replace an existing audio unit's contents (preserving the box identity); takes an ArrayBuffer
PresetDecoder.replaceAudioUnit(arrayBuffer, existingAudioUnitBox, {
  keepMIDIEffects?: boolean,
  keepAudioEffects?: boolean,
  keepTimeline?: boolean,
}); // returns Attempt<void, string>

// Encode just an effect chain (no audio unit)
const chainBytes = PresetEncoder.encodeEffects(effectBoxes, PresetHeader.ChainKind.Audio);
PresetDecoder.insertEffectChain(chainBytes, audioEffectsField, insertIndex, PresetHeader.ChainKind.Audio);
// (the target is the chain's Field — audioEffectsFieldOf(project, unitBox) in src/lib/adapterUtils.ts)

// One instrument-composite layer's instrument
const layerBytes = PresetEncoder.encodeLayerInstrument(instrumentBox);
PresetDecoder.replaceLayerInstrument(layerBytes, cellBox /* InstrumentCompositeCellBox */); // Attempt<void, string>
```
These decoders and `TransferAudioUnits.transfer` create and delete boxes without opening a
transaction of their own: call them inside `project.editing.modify(() => …)` (read from the code,
`packages/studio/adapters/src/preset/PresetDecoder.ts`, `…/transfer/TransferAudioUnits.ts`; signatures
from the installed `dist/preset/*.d.ts`).
`PresetHeader.ChainKind` is `{ Midi, Audio }`. `PresetHeader` also exposes
`MAGIC_HEADER_OPEN` and `FORMAT_VERSION` constants. `PresetDecoder.peekHasTimeline(buffer)`
checks whether a preset includes timeline content without fully decoding.

### Stem Export Configuration
When exporting individual stems (vs full mixdown), `ExportConfiguration.stems` is a
record keyed by audio unit UUID:
```typescript
import type { ExportConfiguration } from "@opendaw/studio-adapters";

const stemConfig: ExportConfiguration = {
  stems: {
    [UUID.toString(drumUnit.address.uuid)]: {
      includeAudioEffects: true,   // render with effects
      includeSends: false,         // exclude aux sends
      useInstrumentOutput: false,  // see below — true bypasses effects/sends/strip
      skipChannelStrip: false,     // optional: bypass channel-strip volume/pan (and drops sends)
      fileName: "drums",
    },
    [UUID.toString(bassUnit.address.uuid)]: {
      includeAudioEffects: true,
      includeSends: true,          // include reverb/delay sends
      useInstrumentOutput: false,
      fileName: "bass",
    },
  },
  // range is honored ONLY by OfflineEngineRenderer.start/create — see below
};

// Pass to worklets.createEngine({ project: copy, exportConfiguration: stemConfig })
// Each stem renders to a stereo pair in the output buffer (interleaved by stem order)
```
`useInstrumentOutput: true` wires the raw instrument output directly to the bus and returns
early — audio effects, aux sends, AND the channel strip are all bypassed, so
`includeAudioEffects` / `includeSends` are dead. Set it `false` (or omit) for an
effects-inclusive stem; openDAW's own export dialog omits the flag.
`skipChannelStrip: true` also drops aux sends regardless of `includeSends` (same
early-return-before-sends mechanism) — it bypasses the channel-strip volume/pan/mute.
`ExportConfiguration.range` is read ONLY by `OfflineEngineRenderer`; the manual
`worklets.createEngine` path (live `EngineWorklet`) never reads it.
- Mixdown path (`exportConfiguration` = undefined): all audio mixed; click only via
  `metronome.includeInMixdown` in a config
- Stem path (`exportConfiguration` provided): per-track isolation; click only as its own
  stem via `metronome.stem` (appended LAST)

## Reference Files
- Export demo: `src/demos/export/export-demo.tsx`
- Range export utility: `src/lib/rangeExport.ts`
- Audio export hook: `src/hooks/useAudioExport.ts`
