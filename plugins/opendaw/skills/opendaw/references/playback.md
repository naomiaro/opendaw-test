# Playback

Transport, loop area, audio regions on the timeline (placement, offsets, fades, cut/copy), how the engine
plays region edges, overlap rules, waveform peaks, markers, and mixer buses/groups. Box-graph, `Option` and
transaction rules are in core.md; play modes and tempo are in time-pitch.md; the clip launcher is in clips.md.

Contents: Transport · Loop area · Put audio on a track · Region geometry · Fades · Cut, copy, consolidate ·
How region edges sound · Overlapping regions · Draw a waveform · Markers · Buses and groups · Master

## Transport

`project.engine` is the `EngineFacade` (.d.ts: @opendaw/studio-core/dist/EngineFacade.d.ts).

- `setPosition(ppqn)`, `play()`, `stop(reset?: boolean)`. `stop()` while playing is a **pause**: the
  playhead stays, launcher clips stay marked playing. `stop(true)`, or any `stop()` while already stopped,
  rewinds to 0, resets every device (voices, tails) after one faded quantum and clears the clip sequencer
  (upstream: packages/studio/core-wasm/src/processor.ts `#stop`).
- Position is `engine.position` (`ObservableValue<ppqn>`); `isPlaying` is an `ObservableValue<boolean>`.
  Both refresh once per animation frame. For a moving playhead read `position.getValue()` inside
  `AnimationFrame.add` (`@opendaw/lib-dom`) and write the DOM directly; a React `setState` per frame
  re-runs every effect that depends on it.
- `await engine.queryLoadingComplete()` resolves when the engine has every sample it was asked for (it
  waits on the processor's pending resources). Call it before `play()` after adding regions, or the first
  bars play silent while samples stream in. It does NOT wait for waveform peaks: `file.peaks` can still
  be `None` (see "Draw a waveform").
- `play()` resumes a `"suspended"` `AudioContext` itself, but no other non-running state: resume the context first
  (see setup.md, AudioContext).
- PPQN: `PPQN.Quarter` = 960, `PPQN.Bar` = 3840 (a 4/4 bar), `PPQN.fromSignature(n, d)` for other bars
  (.d.ts: @opendaw/lib-dsp/dist/ppqn.d.ts). `PPQN.secondsToPulses()` returns a float; `Math.round` it before
  writing an Int32 field (`position`) or passing it to `RegionEditing.cut()` / `createTrackRegion()`.

```ts
project.editing.modify(() => project.timelineBox.bpm.setValue(120));
await project.engine.queryLoadingComplete();
project.engine.setPosition(4 * PPQN.Bar);
project.engine.play();
```

## Loop area

`timelineBox.loopArea` has `enabled` (default **false**), `from` (default 0) and `to` (default 15360 =
four 4/4 bars), all PPQN Int32 (upstream: packages/studio/forge-boxes/src/schema/std/timeline/TimelineBox.ts).
A project longer than four bars that enables looping without setting `to` loops the first four bars. Set
`to` again in every transaction that changes the arrangement length. Because the area is PPQN it stays on
the same bars when the tempo changes.

```ts
project.editing.modify(() => {
  const { loopArea } = project.timelineBox;
  loopArea.from.setValue(0);
  loopArea.to.setValue(8 * PPQN.Bar);
  loopArea.enabled.setValue(true);
});
```

## Put audio on a track

`AudioRegionBox` has three mandatory pointers: `regions` (→ `trackBox.regions`), `file` (→ an
`AudioFileBox`) and `events` (→ a `ValueEventCollectionBox`'s `owners`, even if you never automate the
region). Missing one fails the transaction. The SDK's own builders are `AudioContentFactory.create…Region`
(`@opendaw/studio-core`): NotStretched makes a Seconds region, the three stretched variants a Musical
region with default warp markers (time-pitch.md).

```ts
const region = project.editing.modify(() => {
  const events = ValueEventCollectionBox.create(project.boxGraph, UUID.generate());
  return AudioRegionBox.create(project.boxGraph, UUID.generate(), box => {
    box.regions.refer(trackBox.regions);
    box.file.refer(audioFileBox);
    box.events.refer(events.owners);
    box.timeBase.setValue(TimeBase.Seconds);   // plays at source speed; duration in seconds
    box.position.setValue(Math.round(position)); // Int32 PPQN
    box.duration.setValue(seconds);
    box.loopDuration.setValue(seconds);
  });
}).unwrap("region not created");
```

A file the user drops: give your loader a blob URL (`URL.createObjectURL(file)`) or decode
`await file.arrayBuffer()` directly; revoke the URL only after loading completes.

## Region geometry

| Field | Unit | Meaning |
|---|---|---|
| `position` | Int32 PPQN | timeline start |
| `duration` | PPQN (Musical) or seconds (Seconds) | length on the timeline |
| `loopDuration` | same as `duration` | length of one loop cycle of content |
| `loopOffset` | **always PPQN**, both time bases | where in the loop cycle the region starts |
| `waveformOffset` | seconds | raw shift of the read position into the file |
| `gain` | dB, 0 = unity, −∞…+24 | NOT `volume`, NOT 0..1 |

- `loopOffset` is labelled "mixed" in the schema, but the engine treats it as PPQN in both time bases
  (`AudioRegionBoxAdapter.loopOffset` reads it raw, no conversion). Writing seconds there on a Seconds
  region shifts the content by the wrong amount, silently.
- `waveformOffset` is added after the PPQN→seconds conversion: `frame = (elapsedSeconds + waveformOffset) ×
  sampleRate` (upstream crate: crates/engine/src/audio_region_player.rs `render_region`). Use it to skip a
  silent lead-in or a count-in; use `loopOffset` to move content within the region. For drawing, the peaks
  frame range comes from both: `loopOffset` (converted to seconds) plus `waveformOffset`.
- An edit of `waveformOffset`, `loopOffset` or a warp marker is heard at once on a region that is SOUNDING, in every play mode, and
  plays what a copy or an export of the edited project plays. (measured:
  https://github.com/naomiaro/opendaw-test/blob/main/debug/2026-12-22-live-source-position-edit/note.md) With no play mode and
  under Signalsmith the old place fades into the new one over 5 ms (upstream crate: crates/engine/src/audio_region_player.rs).
- A `waveformOffset` that puts the place before the start of the file is silent until the file begins (measured with no play
  mode: the same note).
- Prefer the adapter's setters (`project.boxAdapters.adapterFor(box, AudioRegionBoxAdapter)`): `position`,
  `duration`, `loopOffset`, `loopDuration` are settable on the adapter and convert PPQN → seconds for a
  Seconds region; `duration =` also scales the fades down when they no longer fit; `loopOffset =` wraps the
  value modulo `loopDuration`. Raw `box.x.setValue` does none of that. `offset`, `complete`, `mute`,
  `label`, `hue` are read-only getters (.d.ts: @opendaw/studio-adapters/dist/timeline/region/AudioRegionBoxAdapter.d.ts):
  `offset` is `position − loopOffset` (where loop cycle 0 would start), `complete` is `position + duration`.
- `resolveDuration(at)` / `resolveLoopDuration(at)` give the region's length / loop length in PPQN as if it started
  at timeline position `at` (a Seconds region's PPQN length depends on the tempo there), and `resolveComplete(at)` is
  `at + resolveDuration(at)`; `copyTo` uses them to size a copy at its new position (upstream:
  packages/studio/adapters/src/timeline/region/AudioRegionBoxAdapter.ts at the 0.1.9 tag).
- Adapter reads: `file` (throws if unresolved) / `optFile`, `gain` and `waveformOffset`
  (`MutableObservableValue`), `timeBase`, `trackBoxAdapter`, `optCollection` (region automation),
  `isMirrowed` (event collection shared with another region), `canMirror`, `canResize`, `isSelected`.
- `moveContentStart(delta)` trims the front: moves `position` by `delta`, shortens `duration` and
  `loopDuration`, and keeps the audio in place (Seconds: moves `waveformOffset`; Musical: shifts warp markers).
- `file` is an `AudioFileBoxAdapter`: `audioData` (`Promise<AudioData>`), `data` / `peaks`
  (`Option`, sync), `transients`, `startInSeconds` / `endInSeconds`. Prefer these over holding an
  `AudioBuffer` of your own.
- Two regions at the same position sort in no defined order; break ties yourself (e.g. by label).

## Fades

`adapter.fading` is a `FadingAdapter` (.d.ts: @opendaw/studio-adapters/dist/timeline/region/FadingAdapter.d.ts):
`inField` / `outField` (PPQN), `inSlopeField` / `outSlopeField` (0..1) to write; `in`, `out`, `inSlope`,
`outSlope`, `hasFading` to read; `copyTo(target: Fading)`; `reset()`.

- Fades are measured from the region's own start and end, not the timeline. A region spanning a whole file
  while you listen mid-file never reaches its fades; trim the region (`position`, `duration`, `loopOffset`)
  to hear them. Fades and trims can share one transaction.
- Slope = curve height at the fade's midpoint; 0.5 is linear. Out-gain is `1 − Curve.normalizedAt(t,
  outSlope)`, so pair by direction: natural/log = in 0.75 / out 0.25 (the defaults), exponential = in 0.25 /
  out 0.75. Draw curves with `Curve.normalizedAt` (`@opendaw/lib-std`), not a bezier.
- `reset()` zeroes `in`/`out` and sets the slopes back to 0.75 / 0.25 — NOT to zero.
- `copyTo` takes the raw `Fading` object of a box, not an adapter: `src.fading.copyTo(dst.box.fading)`.
- Fade-in and fade-out combine by **min**, never by product (upstream crate:
  crates/engine/src/audio_region_player.rs `fade_gain`).
- A fade set on a region that `RegionEditing.cut()` or `copyTo()` created applies like any other, in the
  creating transaction or a later one (measured: https://github.com/naomiaro/opendaw-test/blob/main/debug/2026-12-08-fade-in-cut-region/note.md).
- Two consecutive regions reading continuous audio from the same file need no fades: a fade-out then a
  fade-in that do not overlap make a V-shaped dip at the seam.

```ts
const adapter = project.boxAdapters.adapterFor(regionBox, AudioRegionBoxAdapter);
project.editing.modify(() => {
  adapter.duration = 4 * PPQN.Bar;
  adapter.fading.inField.setValue(PPQN.Quarter);
  adapter.fading.outField.setValue(PPQN.Quarter);
  adapter.fading.inSlopeField.setValue(0.5);
  adapter.fading.outSlopeField.setValue(0.5);
});
```

## Cut, copy, consolidate

- `RegionEditing.cut(region, at, consolidate)` (`@opendaw/studio-adapters`) shortens the region to `at`
  and returns the right half as `Option<REGION>`; `None` when `at` is not strictly inside. The left half
  keeps the fade-in, the right half the fade-out, inner fades become 0. `RegionEditing.clip(region, begin,
  end)` removes the middle. Run both inside `editing.modify`.
- `RegionEditing.changeSpeed(region, factor): boolean` re-times a region: factor 2 plays it twice as fast in half the
  length. It scales the notes (after `consolidate()`, so a mirrored region stops sharing its events) or the warp
  markers and fades, with `duration`, `loopDuration` and `loopOffset`; the position stays. It works on note regions and
  on audio regions with warp markers; any other region returns `false` and is untouched (`canChangeSpeed(region)` asks
  first). A factor that is not finite and positive throws. A factor below 1 lengthens the region with no overlap
  check: test the range from its current end to its new end with `RegionOverlap.hasSpace` first; a copy
  (export, offline render) trims an overlapping region back. Warp markers are rounded to whole pulses: two that round
  onto one pulse make the edit throw, and the whole transaction rolls back (time-pitch.md, Warp markers). Run it inside
  `editing.modify` (upstream:
  packages/studio/adapters/src/timeline/RegionEditing.ts at the 0.1.10 tag).
- `adapter.copyTo({ target?, position?, duration?, loopOffset?, loopDuration?, consolidate? })` creates a
  copy (fades, gain, `waveformOffset`, a clone of the play mode included). `target` is the destination
  track's `regions` field (not a track). Without `consolidate: true` the copy SHARES the region's
  automation event collection (a mirror: editing one edits both); with it, the copy gets its own.
- `AudioRegionBoxAdapter.consolidate()` and `flatten()` do nothing for audio regions (flatten returns
  `None`); there is no SDK call that bakes a looped audio region into one file
  (upstream: packages/studio/adapters/src/timeline/region/AudioRegionBoxAdapter.ts).

```ts
const right = project.editing
  .modify(() => RegionEditing.cut(adapter, Math.round(cutAt), false))
  .unwrap(); // Option<AudioRegionBoxAdapter>
```

## How region edges sound

The engine gives every region its own voice and (upstream crate: crates/engine/src/audio_region_player.rs):

- plays it to its end, then releases over **20 ms** (`VOICE_FADE_DURATION`), continuing to read past the
  end in that play mode's own way: no play mode and varispeed read on past the end (`ReleaseTail`), TimeStretch
  rings its granular voices out (`render_release`), Signalsmith continues its stream with the parameters frozen
  at the end so the pitch stays right;
- fades in over 20 ms when the region starts partway into its source (`loopOffset > 0` or
  `waveformOffset > 0`);
- at a cut seam the tail and the fade-in read the same source frames with complementary ramps, so they
  sum to the original — cuts do not click, and no volume-automation workaround is needed;
- an authored fade replaces the 20 ms declick on that edge (authored OR declick, never multiplied);
- a transport stop releases every live voice the same way; a loop wrap or a jump releases over 5 ms
  (`JUMP_FADE_DURATION`) and fades a region entered mid-way in over 5 ms.

For a crossfade longer than 20 ms, put the two regions on separate tracks and fade or automate each.

## Overlapping regions

Overlapping **Musical** regions on one track are disallowed by design. The live engine tolerates them, but
`ProjectValidation` runs on every `Project.load`, and `project.copy()` is a save-and-load: the earlier
region's `duration` is trimmed to end where the later one starts, and two regions at the same position are
both DELETED, with a "Some data is corrupt" notice through the `RuntimeNotifier`
(upstream: packages/studio/core/src/project/ProjectValidation.ts). Export and offline rendering go through
`copy()`, so an authored overlap (and any crossfade inside it) silently disappears from the render.

- A **Seconds** region is the exception: its end moves with the tempo, so it may reach over the next
  region; nothing flags, trims or deletes it, and it plays only until the next region starts
  (`RegionOverlap.endsAtSuccessor`, upstream: packages/studio/adapters/src/timeline/RegionOverlap.ts).
- Tolerance is `|position| × 2⁻²³ + 0.001` pulses (`RegionOverlap.boundaryTolerance`). An Int32 `position`
  plus a Float32 `duration` computed at a non-integer PPQN can overlap by half a pulse and trigger the repair.
- Every overlap check in the SDK — `RegionClipResolver.validateTrack`, `ProjectValidation`, `Project.invalid()`
  (`Validator.hasOverlappingRegions`), `compactTracks`, the push- and keep-existing resolvers — goes through the
  `RegionOverlap` namespace, so they agree on what an overlap is and on the Seconds exception
  (upstream: packages/studio/core/src/project/RegionOverlapSites.test.ts at the 0.1.9 tag).
- Use `RegionOverlap.hasSpace(project.boxAdapters, trackBox, position, complete)` before placing a region;
  any UI that lets a user drop one region over another on a lane is the bug, not the repair.
- For an overlap crossfade, put each region on its own track: the crossfade happens in the mix.

(measured: https://github.com/naomiaro/opendaw-test/blob/main/debug/2026-05-19-project-copy-deletes-overlapping-regions/note.md)

## Draw a waveform

Read `adapter.file.peaks` (`Option<Peaks>`) each paint; it fills in once the sample's peaks are computed,
which can be after `queryLoadingComplete()` resolves. Repaint when it changes (e.g. on a frame loop while
it is `None`). Draw with `PeaksPainter.renderPixelStrips(ctx, peaks, channel, layout)` from `@opendaw/lib-fusion`:

- it fills with the current `ctx.fillStyle` and takes no colour; set `fillStyle` first or nothing shows;
- `u0`/`u1` are sample frames in the file, `x0`/`x1` and `y0`/`y1` canvas pixels, `v0`/`v1` the amplitude range;
- use `v0: -1.001, v1: 1.001`, not ±1: peaks are stored as Float16 and a full-scale ±1.0 unpacks to
  ±1.0001219511032104 (measured: `Float16.intBitsToFloat(Float16.floatToIntBits(1))` from `@opendaw/lib-std`),
  which with ±1 draws full-scale audio as flat-topped blocks. Audio that really goes past ±1.001 still draws
  clipped, so ±1.001 hides no real over-range
  (upstream: packages/lib/std/src/numeric.ts `Float16`, packages/lib/fusion/src/peaks/PeaksPainter.ts).

```ts
const peaksOpt = adapter.file.peaks;
if (peaksOpt.nonEmpty()) {
  const peaks = peaksOpt.unwrap();
  ctx.fillStyle = "#8cf";
  for (let ch = 0; ch < peaks.numChannels; ch++) {
    const rowH = height / peaks.numChannels;
    PeaksPainter.renderPixelStrips(ctx, peaks, ch, {
      x0: 0, x1: width, y0: ch * rowH, y1: (ch + 1) * rowH,
      u0: firstFrame, u1: lastFrame, v0: -1.001, v1: 1.001,
    });
  }
}
```

## Markers

`project.timelineBoxAdapter.markerTrack` (`MarkerTrackAdapter`): `events` (an `EventCollection` of
`MarkerBoxAdapter` with `position`, `label`, `hue`, `plays`), `enabled`, `subscribe()`. `enabled` decides whether
the engine acts on the markers: on, a section repeats its `plays` times; off, playback runs past them, as an offline
section render sets it (upstream crate: crates/engine/src/marker_track.rs). Create a
`MarkerBox` whose mandatory `track` pointer refers to `timelineBox.markerTrack.markers`:

```ts
project.editing.modify(() => {
  MarkerBox.create(project.boxGraph, UUID.generate(), box => {
    box.track.refer(project.timelineBox.markerTrack.markers);
    box.position.setValue(16 * PPQN.Bar);
    box.label.setValue("Chorus");
  });
});
```

## Buses and groups

- `project.grouping.create(units)` (inside `editing.modify`) makes a group bus at unity gain and routes the
  units into it; returns `Option<AudioUnitBox>` (the group's unit). `ungroup(group)` keeps the members,
  `deleteGroup(group)` deletes them (.d.ts: @opendaw/studio-core/dist/project/AudioUnitGrouping.d.ts).
- By hand: `AudioBusFactory.create(project.skeleton, name, IconSymbol.AudioBus, AudioUnitType.Bus,
  Colors.blue, destination?)` returns an `AudioBusBox` (routed to master unless `destination` is given);
  its channel strip is `bus.output.targetVertex.unwrap().box`. Route a unit with
  `unit.output.refer(bus.input)` — in the transaction that created the unit or a later one; `refer`
  replaces the master routing atomically (see core.md).
- Every `AudioUnitType.Bus` unit IS a group to the SDK (`AudioUnitGroups.isGroup`), and a unit whose
  output points at its bus is a member (`AudioUnitGroups.parent`). So `project.api.deleteAudioUnit(busUnit)`
  deletes the bus AND every unit routed into it; call `project.grouping.ungroup` first to keep them
  (upstream: packages/studio/core/src/project/ProjectApi.ts `deleteAudioUnit`).
- The unit box's `isGroup` field is deprecated and throws when written. Folded state and track heights are
  per-user view state, not unit fields: `project.userEditingManager.viewStates` — `groupCollapsed(unitBox)` and
  `height(unitOrTrackBox)`, each a `MutableObservableValue` (.d.ts:
  @opendaw/studio-adapters/dist/editing/ViewStates.d.ts, UserEditingManager.d.ts).
- A bus unit hosts no MIDI effect chain (`midiEffects` is `None`).

## Master

```ts
const master = project.rootBoxAdapter.audioUnits.adapters().find(u => u.isOutput);
```

Typed, no cast — prefer it to `rootBox.outputDevice.pointerHub.incoming()`. The master carries a
Maximizer by default; see export.md ("Level-true renders") before measuring output levels.
