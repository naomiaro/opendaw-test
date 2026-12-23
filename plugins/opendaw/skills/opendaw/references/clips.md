# Clip launcher

Launcher clips (`AudioClipBox`) on a track: building one, launching and stopping, the quantization grid,
notifications, how a clip takes over its track, deleting, and turning playing clips into timeline regions.
Box-graph, `Option` and transaction rules are in core.md; region geometry in playback.md; play modes in
time-pitch.md.

## Build an audible clip

An `AudioClipBox` has three mandatory pointers: `clips` (→ `trackBox.clips`, which also decides the
track it launches on), `file` (→ an `AudioFileBox`) and `events` (→ a `ValueEventCollectionBox`'s `owners`,
even if never populated). `index` is its launcher column (0-based). A clip has no timeline position.

```ts
const clip = project.editing.modify(() => {
  const events = ValueEventCollectionBox.create(project.boxGraph, UUID.generate());
  return AudioClipBox.create(project.boxGraph, UUID.generate(), box => {
    box.clips.refer(trackBox.clips);
    box.file.refer(audioFileBox);
    box.events.refer(events.owners);
    box.duration.setValue(2 * PPQN.Bar); // one loop cycle
    box.index.setValue(column);
  });
}).unwrap("clip not created");
```

- `timeBase` defaults to Musical: `duration` is PPQN. Set `TimeBase.Seconds` to give it in seconds.
- The engine reads `file`, `duration`, `timeBase`, `waveformOffset`, `playMode` (with its warp markers),
  `gain` (dB) and `mute`. A clip has no fades (upstream crate: crates/engine/src/audio_unit/tracks/audio.rs
  `read_audio_clip`).
- `waveformOffset` (seconds) shifts the read position into the file. A stem that starts with a silent
  lead-in loops that silence while every notification reports "playing"; set `waveformOffset` to the
  content start, and use the same offset when drawing the clip's waveform.
- A playing clip takes up an edit of its `waveformOffset`, warp markers, transpose or play mode at once and keeps playing. Measured for
  the offset (no play mode, varispeed, Signalsmith), a marker (varispeed, Signalsmith) and a Signalsmith transpose; a play mode switch
  and time stretch are read from the code (https://github.com/naomiaro/opendaw-test/blob/main/debug/2026-12-22-live-source-position-edit/note.md).
- The SDK's builders are `AudioContentFactory.create{NotStretched,PitchStretched,TimeStretched,Signalsmith}Clip`
  (`@opendaw/studio-core`). `createPitchStretchedClip` creates an `AudioTimeStretchBox`, not a pitch-stretch
  box (upstream: packages/studio/core/src/project/audio/AudioContentFactory.ts); check
  `asPlayModePitchStretch` / `asPlayModeTimeStretch` on the clip's adapter if the mode matters, or build
  the box yourself.

## Only `triggerMode.loop` is read

`clip.triggerMode` (`ClipPlaybackFields`) also has `reverse`, `speed`, `quantise` and `trigger`, but the
engine reads only `loop` (path `[4, 1]`) for audio, note and value clips (upstream crate:
crates/engine/src/audio_unit/tracks/audio.rs, note.rs, value.rs). Wiring the others changes nothing.
`loop` defaults to **true**: a clip loops until stopped unless you set it to `false`.

```ts
project.editing.modify(() => clip.triggerMode.loop.setValue(false)); // play once
```

## Launch and stop

```ts
project.engine.scheduleClipPlay([clip.address.uuid]);      // CLIP uuids
project.engine.scheduleClipStop([trackBox.address.uuid]);  // TRACK uuids
```

- `scheduleClipPlay` takes the clips to launch; `scheduleClipStop` takes the TRACKS whose playing clip
  should stop. There is no "stop this clip" call because a track plays at most one clip. Passing a clip uuid
  to `scheduleClipStop` stops nothing.
- Launching starts the transport if it is stopped — no separate `play()` (upstream crate:
  crates/engine/src/lib.rs `schedule_clip_play`). Both calls are ignored while the transport is locked
  (`engine.lockTransport()`). It does not resume a suspended `AudioContext`: resume it in the click handler
  first (setup.md, AudioContext).
- `engine.stop()` while playing is a pause: playing clips stay marked playing and resume on `play()`.
  `engine.stop(true)` (or `stop()` while already stopped) resets the clip sequencer: every clip stops and
  its state is forgotten (upstream: packages/studio/core-wasm/src/processor.ts `#stop`). Use `stop(true)`
  before handing playback back to the arrangement.

## Quantization

Launches snap to a grid counted from position 0, **per track** (upstream crate:
crates/engine-env/src/clip_sequencer.rs):

- No clip playing on the track: the launch waits for the next bar line — a fixed 3840 pulses (one 4/4 bar),
  whatever the signature.
- A clip playing on the same track: the launch waits for the next multiple of the PLAYING clip's
  `duration`. A 1-bar clip queued behind a 4-bar clip starts on the next 4-bar line. Clips on other tracks
  do not affect it.
- A clip with `loop = false` stops at the next multiple of its own duration counted from position 0, not
  from where it started.

So "waiting" can last longer than a bar before the engine confirms the launch.

## Notifications

`engine.subscribeClipNotification(observer)` returns a `Subscription` (terminate it). The payload is
`ClipNotification` (.d.ts: @opendaw/studio-adapters/dist/ClipNotifications.d.ts):

- `{type: "waiting", clips}` — fired on the main thread the moment `scheduleClipPlay` is called; optimistic,
  not confirmed.
- `{type: "sequencing", changes: {started, stopped, obsolete}}` — from the engine when the boundary is
  crossed; authoritative. `obsolete` lists clips that were waiting and never started (another launch on the track, a stop of the
  track or a sequencer reset cancelled them).
- On subscribe the observer is called once, synchronously, with a "sequencing" notification whose `started`
  lists every clip currently playing. "waiting" is NOT replayed: subscribe before the first launch or you
  miss the waiting state of clips already scheduled (upstream: packages/studio/core/src/EngineWorklet.ts
  `subscribeClipNotification`).

```ts
const sub = project.engine.subscribeClipNotification(n => {
  if (n.type === "waiting") {
    n.clips.forEach(uuid => markWaiting(UUID.toString(uuid)));
  } else {
    n.changes.started.forEach(uuid => markPlaying(UUID.toString(uuid)));
    [...n.changes.stopped, ...n.changes.obsolete].forEach(uuid => markIdle(UUID.toString(uuid)));
  }
});
```

For a per-frame progress bar, read `engine.position.getValue()` inside `AnimationFrame.add` and write the
DOM directly; do not `setState` every frame.

## One clip per track; takeover

A track can hold many clips (one per column) but plays at most one: the sequencer keeps one waiting and one
playing slot per track. This is an engine rule, not a schema rule — the `clips` field is not exclusive, so
nothing stops several clips referring to one track. Launching a second clip on a track hands over at the
quantize boundary: the new one starts and the old one stops in the same instant. While a clip owns a track,
that track's timeline regions are silent; other tracks' regions are unaffected.

## Delete

`clips`, `file` and `events` are mandatory pointers, and an `AudioFileBox` must have at least one pointer
into it. Deleting the audio unit (`project.api.deleteAudioUnit(unit)`, or `unit.delete()`) cascades: its
tracks, every clip on them, each clip's event collection, and the `AudioFileBox` once nothing else points
at it. One delete unwinds a whole stem — handy to roll back a half-built setup.

## Convert playing clips to regions

There is no SDK call; build the region yourself in one transaction. A region whose `duration` is the
section length and whose `loopDuration` is the clip's length tiles the clip's loop with no seams. Give it a
fresh event collection (not the clip's) and carry `waveformOffset` (and the play mode, if any) over.

```ts
const file = clip.file.targetVertex.unwrap().box as AudioFileBox;
project.editing.modify(() => {
  const events = ValueEventCollectionBox.create(project.boxGraph, UUID.generate());
  AudioRegionBox.create(project.boxGraph, UUID.generate(), box => {
    box.regions.refer(trackBox.regions);
    box.file.refer(file);
    box.events.refer(events.owners);
    box.position.setValue(sectionStart);           // Int32 PPQN
    box.duration.setValue(4 * PPQN.Bar);            // the section
    box.loopOffset.setValue(0);
    box.loopDuration.setValue(clip.duration.getValue()); // one clip cycle
    box.waveformOffset.setValue(clip.waveformOffset.getValue());
  });
});
project.engine.stop(true); // clips release the tracks; the new regions play on the timeline
```

Check the target range is free first (`RegionOverlap.hasSpace`, playback.md): an overlap on the track is
repaired, i.e. trimmed or deleted, the next time the project is copied or loaded.
