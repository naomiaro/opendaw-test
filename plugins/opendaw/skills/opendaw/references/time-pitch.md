# Time and pitch

Play modes of audio regions and clips (NoStretch, PitchStretch, TimeStretch, Signalsmith), swapping
between them, warp and transient markers, the tempo map and tempo events, the signature track, Musical vs
Seconds time base, and project tuning. Region geometry, fades and peaks are in playback.md; box-graph,
`Option` and transaction rules in core.md.

Contents: Time base · Play modes · Swap play modes · Warp markers · Transients and TimeStretch ·
Live controls while playing · Tempo map · Tempo events · Conform a tempo map to a file · Signature track ·
Project tuning

## Time base

`region.timeBase` (`TimeBase` from `@opendaw/lib-dsp`) is `Musical` (the schema default) or `Seconds`.

- **Musical**: `duration` / `loopDuration` are PPQN; the region follows tempo changes.
- **Seconds**: `duration` / `loopDuration` are seconds; the region keeps its real-time length and its end
  moves on the timeline with the tempo. `loopOffset` is PPQN in both (playback.md).
- Read through the adapter: `adapter.duration` / `loopDuration` return PPQN in both time bases (converted
  through the tempo map at the region's position), and the adapter's setters convert back.
- Comparing a file against a grid (does the audio sit on the beat?): keep the region **Seconds**. A Musical
  region stretches under a changed tempo map and hides the very offset you are measuring.

## Play modes

`AudioRegionBox.playMode` (also on `AudioClipBox`) is an optional pointer
(.d.ts: @opendaw/studio-adapters/dist/audio/AudioPlayMode.d.ts):

| Pointer target | Mode | Pitch | Needs |
|---|---|---|---|
| empty | NoStretch | source | nothing; plays at source speed |
| `AudioPitchStretchBox` | varispeed | follows the stretch | warp markers |
| `AudioTimeStretchBox` | granular, transient-segmented | independent (`playbackRate`) | warp markers + ≥ 2 transient markers on the FILE |
| `AudioSignalsmithBox` | phase-vocoder | independent (`transpose`, ±24 st) | warp markers |

The names mislead: PitchStretch is the simple varispeed mode; TimeStretch is the sophisticated one.

Adapter reads: `isPlayModeNoStretch`, `asPlayModePitchStretch`, `asPlayModeTimeStretch`,
`asPlayModeSignalsmith` (each `Option<…Adapter>`), `optWarpMarkers`, `observableOptPlayMode`
(`ObservableOption<AudioPlayMode>`; its callback receives the `Option` itself, see core.md).

- `AudioTimeStretchBoxAdapter.cents` is set as `playbackRate = 2^(cents/1200)` clamped to [0.5, 2.0]
  (±1200 cents); the raw `playbackRate` field takes any positive value. `transientPlayMode`
  (`TransientPlayMode.Once | Repeat | Pingpong` from `@opendaw/studio-enums`, default Pingpong) decides how a
  segment is replayed when stretched.
- `AudioSignalsmithBoxAdapter.transpose` (semitones) and `.cents` (`transpose × 100`) are NOT clamped;
  clamp to ±24 st yourself (upstream: packages/studio/adapters/src/audio/AudioSignalsmithBoxAdapter.ts).
- TimeStretch at rate 1.0 plays transient-bounded segments. Measured: a steady sine with four transients rendered
  bit-identical to NoStretch. Material whose segments the transient play mode (Pingpong by default) would reorder
  may differ (read from the code; not provoked). For a sample-accurate A/B baseline use NoStretch.
- Signalsmith with an identity warp map and transpose 0 places a transient on its frame, with the source's
  width and level. With any stretch or transpose there is no constant offset, but a short event is smeared
  across the stretcher's 4096-frame block (one block every 1024 frames, at any sample rate): a 2 ms burst comes
  out up to ~32 ms wide (RMS), its centre up to ~18 ms from the warp map, its peak down to about a tenth of the
  source's. Never time a single transient off a Signalsmith render; take the median of many. Varispeed keeps a burst a burst (measured:
  https://github.com/naomiaro/opendaw-test/blob/main/debug/2026-11-23-stretch-grid-placement/note.md).

## Swap play modes

Use `AudioContentModifier` (`@opendaw/studio-core`): `toNotStretched`, `toPitchStretch`, `toTimeStretch`,
`toSignalsmith`. Each takes `ReadonlyArray<AudioContentBoxAdapter>` (region or clip adapters) and returns
`Promise<Exec>`; run the exec inside a transaction. They carry the user's warp markers to the new box (or
seed default markers from the sample's bpm when coming from NoStretch), delete the old play-mode box when
nothing else uses it, and flip the time base (stretched → Musical, NoStretch → Seconds, resizing so the
region keeps its place). `toTimeStretch` also detects transients when the file has none
(upstream: packages/studio/core/src/project/audio/AudioContentModifier.ts).

```ts
const adapter = project.boxAdapters.adapterFor(regionBox, AudioRegionBoxAdapter);
const exec = await AudioContentModifier.toSignalsmith([adapter]);
project.editing.modify(exec);
```

By hand, in ONE transaction: create the new stretch box, `region.playMode.refer(newBox)` (it replaces the old
target atomically, no `defer()` first), move or copy the warp markers to `newBox.warpMarkers`, `delete()` the
old box if nothing points at it, set `timeBase` and the durations. A play-mode box's incoming pointer is
mandatory, and so is its `warpMarkers` field: a box with no region pointing at it, or no warp markers, does
not survive the commit (upstream: packages/studio/forge-boxes/src/schema/std/timeline/AudioPitchStretchBox.ts).
`AudioContentFactory.create{PitchStretched,TimeStretched,Signalsmith,NotStretched}Region` build new regions
with default markers.

The NoStretch baseline by hand (an A/B check that an artifact belongs to a stretch mode): in one transaction
`region.playMode.defer()`, `timeBase` to `TimeBase.Seconds`, and `duration` / `loopDuration` in SECONDS (the
audible length); then delete the old play-mode box if nothing else points at it. `AudioContentModifier.toNotStretched`
does the same and also moves a non-zero loop offset (through the warp map) into `waveformOffset` (upstream: packages/studio/core/src/project/audio/AudioContentModifier.ts at the 0.1.9 tag).

A swap does not move `engine.position` (only `play`, `stop`, `setPosition` do). A swap mid-playback can be
heard as a restart because the new granular voice starts at the enclosing transient segment's onset. Do not
follow a swap with `setPosition` while playing — that causes an audible jump; reposition only when
stopped (measured: https://github.com/naomiaro/opendaw-test/blob/main/debug/2026-06-09-time-pitch-start-position-pop/note.md).

## Warp markers

`WarpMarkerBox`: `owner` (mandatory → the play-mode box's `warpMarkers`), `position` (Int32 PPQN, relative to
the region's content start), `seconds` (position in the file). Read through `adapter.optWarpMarkers` or
`playModeAdapter.warpMarkers` (`EventCollection<WarpMarkerBoxAdapter>`).

- A transaction that ENDS with two markers of one play-mode box at the same `position` panics on commit
  (`WarpMarkerGuard`, installed by every `Project`). Equal positions mid-transaction are fine, so shifting
  many markers needs no ordering (upstream: packages/studio/core/src/project/audio/WarpMarkerGuard.ts).
  The panic does NOT roll the edit back: the two markers stay on one position, the edit has no undo step, and every
  later marker edit in that region throws until one of the two is moved away or deleted. Check that positions stay distinct, after rounding, before the edit
  (measured: https://github.com/naomiaro/opendaw-test/blob/main/debug/2026-12-18-rejected-marker-edit-stays/note.md).
  Loading a project drops duplicate-position markers on all three play-mode boxes, Signalsmith included
  (upstream: packages/studio/core/src/project/migration/MigrateWarpMarkers.ts at the 0.1.9 tag).
- Outside `[first.position, last.position)` the engine plays SILENCE — no extrapolation (varispeed releases
  its voice with the 20 ms fade; granular and Signalsmith stop rendering). Add a lead-in anchor at or before
  the content start and an outro anchor after the last audible beat; the range is half-open, so the last
  marker's own tick is already outside (upstream crate: crates/engine/src/audio_region_player.rs,
  crates/engine/src/time_stretch.rs).
- The SDK never derives warp markers from audio: it only seeds endpoint defaults
  (`AudioContentHelpers.addDefaultWarpMarkers`) or copies existing ones. Beat-aligned markers come from your
  own beat map.
- Deleting a play-mode box cascades to its markers (mandatory `owner`), so repeated mode toggles do not
  accumulate boxes. Hundreds of markers in one transaction are fine.

```ts
project.editing.modify(() => {
  const stretch = AudioPitchStretchBox.create(project.boxGraph, UUID.generate());
  anchors.forEach(([position, seconds]) =>
    WarpMarkerBox.create(project.boxGraph, UUID.generate(), box => {
      box.owner.refer(stretch.warpMarkers);
      box.position.setValue(Math.round(position));
      box.seconds.setValue(seconds);
    }));
  regionBox.playMode.refer(stretch);
  regionBox.timeBase.setValue(TimeBase.Musical);
});
```

## Transients and TimeStretch

`TransientMarkerBox` lives on the **file** (`owner` → `audioFileBox.transientMarkers`, `position` in
seconds), not on the region. With fewer than two, the engine does not run the granular stretcher for that
region: it plays as NoStretch, bit-identical, with `playbackRate` ignored — not silence (measured:
https://github.com/naomiaro/opendaw-test/blob/main/debug/2026-12-08-skill-claims/note.md, row
`timestretch-no-transients`; upstream crate: crates/engine/src/audio_region_player.rs, the `transients.len() >= 2` branch).
Detect with `Workers.Transients.detect(audioData): Promise<number[]>` (`@opendaw/studio-core`, worker,
needs `SdkAssets.install()` first, setup.md) or `TransientDetector.detect(audioData): number[]` (`@opendaw/lib-dsp`, main
thread). Check the count yourself: detection can return fewer than two.

```ts
const file = adapter.file;
if (file.transients.length() < 2) {
  const positions = await Workers.Transients.detect(await file.audioData);
  if (positions.length < 2) throw new Error("too few transients for TimeStretch");
  project.editing.modify(() => positions.forEach(seconds =>
    TransientMarkerBox.create(project.boxGraph, UUID.generate(), box => {
      box.owner.refer(file.box.transientMarkers);
      box.position.setValue(seconds);
    })));
}
```

## Live controls while playing

Read per render block, no playhead reset, no `isPlaying` gate needed: `AudioTimeStretchBox.playbackRate`
(and adapter `cents`), `transientPlayMode`, Signalsmith `transpose` (upstream crate:
crates/engine/src/time_stretch.rs). Write them through the adapter inside `editing.modify`. Measured for
Signalsmith `transpose` written mid-playback: `engine.position` stays monotonic and the spectral centroid moves
within about a second (400 → 901 Hz for 0 → +12 st).

## Tempo map

`project.tempoMap` (`TempoMap`, implemented by `VaryingTempoMap` in `@opendaw/studio-adapters`):
`getTempoAt(ppqn)`, `ppqnToSeconds(ppqn)`, `secondsToPPQN(s)`, `intervalToSeconds(from, to)`,
`intervalToPPQN(fromS, toS)`, `subscribe(observer)`.

- With tempo events present, `timelineBox.bpm` is ignored; it applies only when the tempo collection is
  empty. Before the first event, the FIRST event's value extends backwards
  (upstream: packages/studio/adapters/src/VaryingTempoMap.ts).
- Tempo values are exact at any position, curve segments included; PPQN↔seconds integration steps on an
  80-pulse grid (`TempoChangeGrid` = `PPQN.fromSignature(1, 48)`), so seconds conversions are stepwise
  between grid points.
- `engine.bpm` is an `ObservableValue<bpm>` of the playing tempo.

## Tempo events

`project.timelineBoxAdapter.tempoTrackEvents` is `ObservableOption<ValueEventCollectionBoxAdapter>`; a new
project already has the collection. `createEvent({ position, index, value, interpolation })` with
`Interpolation.None | Linear | Curve(slope)` from `@opendaw/lib-dsp`; `value` is BPM. `(position, index)` is
the event key: two events with the same pair panic, so give coinciding events increasing `index`.
Deleting and creating tempo events in one transaction is safe.

```ts
project.timelineBoxAdapter.tempoTrackEvents.ifSome(collection =>
  project.editing.modify(() => {
    collection.events.asArray().forEach(event => event.box.delete());
    collection.createEvent({ position: 0, index: 0, value: 100, interpolation: Interpolation.Linear });
    collection.createEvent({ position: 8 * PPQN.Bar, index: 0, value: 140, interpolation: Interpolation.None });
  }));
```

## Conform a tempo map to a file

To make the grid follow a recorded performance, keep the audio region Seconds (it then plays untouched)
and write tempo events from the beat map.

- One event per downbeat is enough for an interactive toggle; one per beat is exact but costs one box per
  beat, and box creation and deletion are not free — keep per-beat maps for precomputed projects (measured on
  the opendaw-test warp demos: about 1.2 ms per box created and 1.5 ms per box deleted, so 510 per-beat events took
  594 ms to create and 743 ms to delete, against 110–160 ms for about 130 per-downbeat events;
  https://github.com/naomiaro/opendaw-test/blob/main/src/demos/warp/CLAUDE.md).
- A pickup needs TWO lead-in events: one at tick 0 anchoring the audio start, one at the first downbeat
  spanning the pickup. One constant lead-in tempo cannot place both, and a check that compares the tempo map
  with itself will not notice. Verify with `tempoMap.ppqnToSeconds(firstBeatTick)` against the file's first
  beat time.
- `waveformOffset` trims the file's lead-in without touching `loopOffset`.
- `timelineBox.loopArea` is PPQN, so a loop end stays musically aligned under a rigid and a conformed map
  alike. Its default `to` is 15360 (`PPQN.fromSignature(4, 1)`, four bars of 4/4; upstream:
  packages/studio/forge-boxes/src/schema/std/timeline/TimelineBox.ts at the 0.1.9 tag): set it from the
  conformed map in setup AND in every transaction that changes the timeline length (the warped end in ticks
  is not the raw end in seconds).

## Signature track

`project.timelineBoxAdapter.signatureTrack` (`SignatureTrackAdapter`): `createEvent(position, nominator,
denominator)`, `adapterAt(index)` → `Option`, `deleteAdapter(adapter)`, `moveEvent`, `changeSignature(n, d)`
(the storage signature, also `timelineBox.signature.nominator/denominator`), `signatureAt(ppqn)`,
`barLengthAt`, `floorToBar` / `ceilToBar` / `roundToBar`, `toParts(ppqn)` → `{bars, beats, semiquavers, ticks}`.

- `iterateAll()` yields `{index, accumulatedPpqn, accumulatedBars, nominator, denominator}` per section;
  index −1 is the storage signature. Expand sections into bars from it instead of accumulating PPQN by hand.
- Run ONE `editing.modify` per `createEvent` and per delete: the adapter computes from `iterateAll()`, whose
  collection is not updated until the transaction commits, so a second call in the same transaction works
  from stale sections.
- Bar length: `PPQN.fromSignature(n, d)` = `floor(3840 / d) × n`.

```ts
const track = project.timelineBoxAdapter.signatureTrack;
project.editing.modify(() => track.createEvent(4 * PPQN.Bar, 3, 4));
project.editing.modify(() => track.createEvent(7 * PPQN.Bar, 7, 8));
const sections = Array.from(track.iterateAll());
```

## Project tuning

`project.rootBox.baseFrequency`: A4 in Hz, default 440, range `BaseFrequencyRange` (400–480) with
`Validator.clampBaseFrequency(hz)` from `@opendaw/studio-adapters`. The instruments that read it at note-on:
Vaporisateur, Neon, Korpus, Guitar, Cubed (its own Tuning knob applies on top), Surgeon, every pitched
OpenDrum voice, and a Composite through its layers. Tubular reads it once, when the engine creates the device: a later
change does not reach an existing Tubular (measured live at 48 and 44.1 kHz; upstream crate:
crates/stock-devices/device-tubular/src/lib.rs). An offline render creates the device anew, so it can sound at another
pitch than live playback (inferred, not compared). An Apparat or
Werkstatt script reads it as the global `baseFrequency`, beside `sampleRate`; a script that computes against a literal 440 ignores the project tuning. The samplers
(Nano, Playfield, Sampler, Soundfont), audio regions, clips and sample playback are unaffected (upstream crate:
crates/engine/src/lib.rs `host_base_frequency`, crates/stock-devices/device-*/src,
crates/stock-devices/opendrum/opendrum-device/src/lib.rs; Cubed crates/stock-devices/device-cubed/src/voice.rs,
Surgeon crates/stock-devices/device-surgeon/src/voice.rs; upstream: packages/studio/core-wasm/src/script-bridge.ts;
measured, offline at 48 and 44.1 kHz: 440 → 466.16 Hz
moves Vaporisateur, Neon, Korpus, Tubular, Guitar, Cubed, Surgeon with its pattern Off, an Apparat script computing
against `baseFrequency`, Composite and the pitched OpenDrum voices but the clap 0.999 to 1.009 semitones, and the clap
(read off its noise bands, not a pitch) 0.98 to 1.04 across the two rates; Nano, Playfield
and Sampler render bit-identical). To make audio follow the project tuning, derive cents and apply them through a play
mode with independent pitch:

```ts
const baselineHz = project.rootBox.baseFrequency.getValue(); // capture once, at load
// later, after the user changes the tuning:
const cents = 1200 * Math.log2(project.rootBox.baseFrequency.getValue() / baselineHz);
adapter.asPlayModeTimeStretch.ifSome(mode => project.editing.modify(() => { mode.cents = cents; }));
```

Use the value the project loaded with as the baseline, not 440, so audio plays at source pitch while the
tuning sits where the project was authored.
