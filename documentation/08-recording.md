# Recording

> **Skip if:** you're not implementing recording, MIDI capture, or take management
> **Prerequisites:** Chapter 04 (Box System), Chapter 05 (Samples & Peaks)

This comprehensive guide covers OpenDAW's recording system: audio and MIDI capture, capture arming, input configuration, monitoring, loop recording with takes, step recording, and live waveform peaks.

## Table of Contents
- [Recording Pipeline Overview](#recording-pipeline-overview)
  - [AudioUnit, Tape, and Track: The Recording Hierarchy](#audiounit-tape-and-track-the-recording-hierarchy)
  - [TrackBox.index: What It Controls (and What It Doesn't)](#trackboxindex-what-it-controls-and-what-it-doesnt)
  - [Creating TrackBoxes Manually](#creating-trackboxes-manually)
  - [Multi-Lane Tape Semantics](#multi-lane-tape-semantics)
- [Capture Arming](#capture-arming)
- [Audio Input Configuration](#audio-input-configuration)
- [MIDI Input Configuration](#midi-input-configuration)
- [Input Monitoring](#input-monitoring)
- [Loop Recording & Takes](#loop-recording--takes)
- [Step Recording](#step-recording)
- [Recording Preferences Reference](#recording-preferences-reference)
- [Multi-Track Recording](#multi-track-recording)
  - [Adding Recording Tracks Dynamically](#adding-recording-tracks-dynamically)
  - [Recording Multiple Devices Simultaneously](#recording-multiple-devices-simultaneously)
  - [Multi-Track Finalization (Counting Barrier)](#multi-track-finalization-counting-barrier)
- [Accessing Live Recording Peaks](#accessing-live-recording-peaks)
  - [Production Pattern (Timeline UI)](#production-pattern-timeline-ui)
  - [Demo Pattern (Preferred: Adapter Layer)](#demo-pattern-preferred-adapter-layer)
- [Smooth 60fps Rendering](#smooth-60fps-rendering)
  - [Single-Region Recording (No Takes)](#single-region-recording-no-takes)
  - [Loop Recording Takes: Use Duration, Not dataIndex](#loop-recording-takes-use-duration-not-dataindex)

## Recording Pipeline Overview

OpenDAW's recording pipeline follows this flow:

```
project.startRecording(countIn)
  → Recording.start(project, countIn)  // facade over project.recordingSession
    → project.recordingSession.start(countIn)
      → captureDevices.filterArmed()   // find all armed capture devices
      → for each armed capture:
          → capture.prepareRecording() // set up media stream / MIDI listener
          → capture.startRecording()   // begin capturing data
      → engine starts playback (with optional count-in)
      → finishes on the engine's stop anchor (no animation frame needed)
```

Key classes in the pipeline:
- **`RecordingSession`** — `project.recordingSession`, one per project: prepares and records the armed captures, drives the engine and finalizes when the engine reports its stop (`engine.subscribeTransportAnchors`), so a recording on a hidden page still finishes. `isRecording`, `wasCountingIn`, `startPosition`
- **`Recording`** — Static facade kept for SDK consumers (`Recording.start`, `Recording.isRecording` = any project records)
- **`CaptureDevices`** — Manages collection of capture devices on the project
- **`CaptureAudio`** — Audio-specific capture (microphone, line input)
- **`CaptureMidi`** — MIDI-specific capture (controllers, software keyboard)
- **`RecordAudio`** / **`RecordMidi`** — Internal workers that create region boxes
- **`RecordTrack`** — Finds or creates tracks for recording onto

The high-level `project.startRecording(countIn)` is a convenience wrapper. Under the hood, it calls `Recording.start()`, which:
1. Queries `captureDevices.filterArmed()` to get all armed captures
2. Calls `prepareRecording()` on each capture (sets up streams)
3. Calls `startRecording()` on each capture (begins data capture)
4. Starts the engine (with count-in if requested)

Recording records only armed captures — with zero armed captures the engine enters recording state but nothing is recorded and no instrument is created (see [Capture Arming](#capture-arming)).

### AudioUnit, Tape, and Track: The Recording Hierarchy

Before diving into recording behavior, it helps to understand how these boxes relate:

- **AudioUnitBox** — The instrument channel (the "channel strip" in mixer terms). Owns volume, pan, effects, and a collection of **tracks**.
- **Tape** — A type of instrument device (`TapeDeviceBox`) hosted by an AudioUnitBox. When you call `createInstrument(InstrumentFactories.Tape)`, you get back an `audioUnitBox` (the channel) and one initial `trackBox`.
- **TrackBox** — A lane within the AudioUnitBox that holds regions. A single AudioUnitBox can have **multiple TrackBoxes**.

```
AudioUnitBox (channel strip: volume, pan, effects)
  ├─ input → TapeDeviceBox (the Tape instrument)
  └─ tracks
       ├─ TrackBox 0 ── AudioRegionBox, AudioRegionBox, ...
       ├─ TrackBox 1 ── AudioRegionBox (created by recording)
       └─ TrackBox 2 ── AudioRegionBox (created by loop take)
```

The key insight: **a Tape is not a track — it's a channel that contains tracks.** One Tape AudioUnit can hold many tracks, and the recording system creates new ones automatically.

### Recording on Tracks with Existing Content

OpenDAW's recording is non-destructive at the box graph level. When `startRecording()` runs on an armed Tape that already has audio regions, `RecordTrack.findOrCreate()` handles track selection:

1. Searches the audio unit's tracks for one with **no regions** (`trackBox.regions.pointerHub.isEmpty()`)
2. If an empty track is found, reuses it
3. If no empty track exists, **creates a new TrackBox** within the same AudioUnitBox

This means existing audio regions are never trimmed, split, or deleted by the recording system. The new recording always goes onto a separate, empty track within the audio unit.

```
audioUnitBox (Tape "Lead Vocal")
  +-- trackBox 0 ── existing audio regions (untouched)
  +-- trackBox 1 ── new recording region ("Take N", one past the highest take already on the unit)
```

This applies to both loop and non-loop recording. For loop recording with `allowTakes`, each loop iteration creates additional TrackBoxes via the same `findOrCreate()` mechanism:

```
audioUnitBox (Tape "Lead Vocal") — loop recording with 3 takes
  +-- trackBox 0 ── AudioRegionBox "Take 1" (muted by olderTakeAction)
  +-- trackBox 1 ── AudioRegionBox "Take 2" (muted by olderTakeAction)
  +-- trackBox 2 ── AudioRegionBox "Take 3" (active — latest take)
```

All TrackBoxes share the same AudioUnitBox, so they all route through the same volume/pan/effects chain.

**Implication for DAW integrations:** A single Tape audio unit can serve as both the playback source (existing clips) and the recording target (new takes) simultaneously. There is no need to create a separate temporary Tape instrument to isolate recording from existing content — `RecordTrack.findOrCreate()` guarantees isolation at the track level within the audio unit.

**Note:** This behavior is based on the `RecordTrack.findOrCreate()` implementation in the SDK source (`RecordTrack.ts`). It is not currently exposed as a configurable option.

### TrackBox.index: What It Controls (and What It Doesn't)

Every TrackBox inside an AudioUnitBox carries a numeric `index` field. The naming suggests "lane order," but the contract is narrower:

**What `index` does:**
- Acts as a **slot identifier** for `RecordTrack.findOrCreate()`'s reuse logic. When recording starts, `findOrCreate()` walks existing TrackBoxes sorted by ascending `index` and reuses the first empty one whose `type` matches. Lower indexes get reused first.
- Is computed as `max(existingIndexes) + 1` when a new TrackBox is created.

**What `index` does NOT do:**
- Does NOT drive lane render order. The engine's Tape device keys its lanes by TrackBox UUID, then iterates them in UUID-encounter order — not index order.
- Does NOT participate in mute/solo masking or take selection (those work off `regionBox.mute` and `olderTakeAction` directly).
- Is NOT an array position. After deletions, gaps are normal: a Tape with three lanes deleted in the middle can have indexes `1, 2, 4` permanently. The next `findOrCreate` will assign `5`, not `3`.

Treat `index` as opaque metadata the SDK maintains for its own reuse heuristic. Don't rewrite it to "compact" gaps after deletion — that would interfere with `findOrCreate`'s next-slot calculation if a recording is in progress on a parallel armed Tape.

### Creating TrackBoxes Manually

`project.api.createInstrument()` creates *both* an AudioUnitBox and an initial TrackBox in one call. To add additional lanes inside an existing Tape without going through the recording pipeline, use `TrackBox.create` directly and apply the same `max(existingIndexes) + 1` pattern that `RecordTrack.findOrCreate` uses internally:

```typescript
import { TrackType } from "@opendaw/studio-adapters";
import { TrackBox } from "@opendaw/studio-boxes";
import { UUID } from "@opendaw/lib-std";

// Compute next index from existing TrackBoxes in this AudioUnit.
let maxIndex = 0;
for (const tb of audioUnitBox.tracks.pointerHub.incoming().map(({ box }) => box as TrackBox)) {
  maxIndex = Math.max(maxIndex, tb.index.getValue());
}

project.editing.modify(() => {
  TrackBox.create(project.boxGraph, UUID.generate(), (box) => {
    box.type.setValue(TrackType.Audio);
    box.index.setValue(maxIndex + 1);
    box.tracks.refer(audioUnitBox.tracks);  // membership pointer (lane belongs to this unit)
    box.target.refer(audioUnitBox);          // routing pointer (lane plays through this unit)
  });
});
```

Both the membership pointer (`tracks`) and the routing pointer (`target`) are required — the box graph rejects insertion otherwise.

**Don't update `index` after creation.** The SDK reads `index` only at `findOrCreate` time during recording. Mutating it doesn't change rendering and risks confusing `findOrCreate`'s next-slot calculation.

### Multi-Lane Tape Semantics

Once a Tape AudioUnitBox holds multiple TrackBoxes, a few invariants apply:

**Shared at the AudioUnit, per-lane on the TrackBox:**
- AudioUnitBox owns `volume`, `panning`, the effects chain, and `mute` (silences all lanes).
- TrackBox owns `regions`, `index`, `type`, and `enabled` (per-lane silence).
- Per-lane volume/effects aren't possible inside one Tape — use separate Tapes if you need that.

**Two ways to silence a lane:**
- `trackBox.enabled.setValue(false)` — disables the whole lane. The engine's Tape device skips it (the same path `olderTakeAction: "disable-track"` uses).
- `regionBox.mute.setValue(true)` — mutes individual regions on a lane (the path `olderTakeAction: "mute-region"` uses, which is the default).

`audioUnitBox.mute` mutes the entire Tape (every lane) — don't reach for it for per-lane control.

**TrackBox.type must match the region types you'll add** — `TrackType.Audio` for `AudioRegionBox`, `TrackType.Notes` for note regions. Mismatched type silently fails to render.

**Deleting a TrackBox requires clearing pointer edges first, inside a transaction:**

```typescript
project.editing.modify(() => {
  trackBox.tracks.defer();  // clear membership pointer
  trackBox.target.defer();  // clear routing pointer
  trackBox.delete();
});
```

Like all box-graph mutations, both `defer()` and `delete()` must run inside `editing.modify()`. Skipping `defer()` causes the box graph to reject deletion (orphan-pointer error).

### Stopping Recording

Every stop path keeps the take: `engine.stopRecording()` alone, `stopRecording()` followed at once by `engine.stop(true)` (what the SDK's own `Project.restartRecording` does), and `engine.stop(true)` alone each leave the take loaded, at its full length and level (measured, `debug/2026-12-08-stop-paths/note.md`). The take ends on the engine's stop stamp, not on the playhead. The paths differ in where the playhead goes: `stopRecording()` pauses where it is; `stop(false)` ending a recording returns to where playback started (`playback.timestampEnabled`) or 0; `stop(true)` rewinds to 0 and resets every device.

Finalization (storing the sample, peaks) completes asynchronously on the main thread whichever path stopped it. To play the take back once it is ready:

```typescript
// 1. Stop recording — stops transport without resetting position/processors;
//    finalization completes asynchronously on the main thread
project.engine.stopRecording();

// 2. Wait for finalization, then rewind for playback.
//    The sampleLoader is the RecordingWorklet during recording — get it via
//    project.sampleManager.getOrCreate(audioFileBox.address.uuid).
//    When #finalize() completes, it sets state to "loaded" and notifies.
//    Pre-check loader.state before subscribing: subscribe() fires the callback
//    SYNCHRONOUSLY for terminal states, so sub.terminate() inside that callback
//    would hit the `const sub` binding in its TDZ.
if (sampleLoader.state.type === "loaded") {
  // Short recording — already finalized
  project.engine.stop(true);
} else {
  const sub = sampleLoader.subscribe((state) => {
    if (state.type === "loaded") {
      sub.terminate();
      // Audio data is now available — rewind for playback
      project.engine.stop(true);
    }
  });
}
```

**Important notes**:
- Subscribe during recording (when the sampleLoader is first discovered) for most reliable results.
- Pair the wait with a safety timeout — a `RecordingWorklet` finalization failure produces no terminal state (the loader stays in `"record"` forever).
- `queryLoadingComplete()` resolves before `sampleLoader.data` is set — do NOT use it to detect recording data availability.
- Do NOT call `setPosition(0)` after `engine.stop(true)` — `stop(true)` already resets position and calling `setPosition` separately can interfere with OpenDAW's internal finalization chain.

## Capture Arming

Before recording, you arm one or more **captures**. A capture is associated with an **AudioUnitBox** (a Tape, an instrument) — not with individual TrackBox lanes within it. A Tape with multiple lanes has one shared capture; arming the Tape arms recording for that whole instrument, and `RecordTrack.findOrCreate` decides which lane each new region lands on.

`project.captureDevices` is keyed by `audioUnitBox.address.uuid`. The same `setArm()` API works for audio (`CaptureAudio`) and MIDI (`CaptureMidi`) captures alike — both extend the same `Capture` base class.

```typescript
import { CaptureAudio, CaptureDevices } from "@opendaw/studio-core";

// Get the capture associated with an instrument's AudioUnitBox
const captureOpt = project.captureDevices.get(audioUnitBox.address.uuid);
if (captureOpt.nonEmpty()) {
  const capture = captureOpt.unwrap();

  // Arm or disarm deterministically — armed is a runtime observable. It is written to the
  // capture box (`captureBox.armed`, outside undo) only when the ProjectEnv sets `storeArmed: true`.
  // The SDK never reads the field back: every capture starts disarmed, so an app that wants its
  // tracks armed again after a load reads `capture.captureBox.armed` and sets `capture.armed` itself.
  capture.armed.setValue(true);
  capture.armed.setValue(false);

  // setArm() TOGGLES the armed state (arming = !armed.getValue()). The second
  // parameter controls exclusivity only: when the toggle lands on armed and
  // exclusive is true, all other captures are disarmed. Calling setArm on an
  // already-armed capture disarms it — use it for radio-button arm UX, not
  // as a setter.
  project.captureDevices.setArm(capture, true);

  // Check armed state
  const isArmed = capture.armed.getValue();
}

// List all armed captures
const armedCaptures = project.captureDevices.filterArmed();
```

**No captures armed**: When you call `project.startRecording()` with no captures armed, the engine enters recording state but nothing is recorded and no instrument is created. Arm at least one capture first.

## Audio Input Configuration

### Device Enumeration

```typescript
import { AudioDevices } from "@opendaw/studio-core";

// Request microphone permission (triggers browser prompt)
await AudioDevices.requestPermission();

// Refresh device list after permission grant
await AudioDevices.updateInputList();

// Get all available audio inputs
const inputs = AudioDevices.inputs; // ReadonlyArray<MediaDeviceInfo>

// Get default input device
const defaultInput = AudioDevices.defaultInput; // Optional<MediaDeviceInfo>
```

### Device Selection and Channels

```typescript
import { CaptureAudio, ChannelMapping } from "@opendaw/studio-core";

// After getting a CaptureAudio instance:
const capture = project.captureDevices.get(uuid).unwrap() as CaptureAudio;

// deviceId, requestChannels, gainDb are box graph fields — require editing.modify()
project.editing.modify(() => {
  // Select input device
  capture.captureBox.deviceId.setValue(deviceId); // string from MediaDeviceInfo.deviceId

  // Mono vs Stereo
  capture.requestChannels = 1; // mono: inputs 1 and 2 mixed
  capture.requestChannels = 2; // stereo (default)
  // One input of an interface on its own, or any pair: a ChannelMapping (bit n = input n+1, bit 0 is input 1)
  capture.channelMapping = ChannelMapping.mono(1);   // Mono 2
  capture.channelMapping = ChannelMapping.stereo(2); // Stereo 3/4 once a browser delivers more than two inputs;
  // on a two-input stream the undelivered inputs drop out and an empty left side takes input 1 (ChannelMapping.fit)
  // Stereo and MonoMixed are stored as the channel count; requestChannels = n clears the masks

  // Input gain (dB)
  capture.captureBox.gainDb.setValue(0);  // 0 dB = unity gain
  capture.captureBox.gainDb.setValue(-6); // -6 dB attenuation
  capture.captureBox.gainDb.setValue(6);  // +6 dB boost
});
```

## MIDI Input Configuration

> **See also:** [Ch. 16 — MIDI Deep Dive](./16-midi.md) is the dedicated reference for the MIDI data model, programmatic note creation, MIDI effects, and note auditioning. This chapter covers MIDI specifically in the context of recording.

Arming a MIDI instrument's capture uses the **same** arm/disarm surface as audio: `capture.armed.setValue(true)` for deterministic arming (see [Capture Arming](#capture-arming) — `setArm()` is a toggle). `project.captureDevices.get(audioUnitBox.address.uuid)` returns a `CaptureMidi` for MIDI instruments and a `CaptureAudio` for Tape — both extend the same `Capture` base class. Channel filtering and software-keyboard input are MIDI-specific and configured below.

### Device Enumeration

`MidiDevices.requestPermission()` must be called explicitly before `CaptureMidi.prepareRecording()` or before subscribing a `MIDILearning` instance to its controllers field — those paths do not auto-request. (`MIDILearning.learnMIDIControls()` is the exception: it self-handles permission since it's invoked from a user gesture.) Call it once at app startup or on the user gesture that initiates MIDI usage.

An armed `CaptureMidi` follows device availability: when MIDI access is granted after arming, or an input device is hot-plugged (a `statechange` on the `MIDIAccess`), the capture rebuilds its input stream automatically — arming before granting permission or before connecting the controller still records.

```typescript
import { MidiDevices } from "@opendaw/studio-core";

// Check if WebMIDI is available
if (MidiDevices.canRequestMidiAccess()) {
  await MidiDevices.requestPermission();
}

// Get all MIDI input devices (includes Software Keyboard)
const devices = MidiDevices.inputDevices(); // ReadonlyArray<MIDIInput>

// The Software Keyboard is always available
const softwareKb = MidiDevices.softwareMIDIInput;
console.log(softwareKb.name); // "Software Keyboard"
console.log(softwareKb.id);   // "software-midi-input"
```

### Software Keyboard

```typescript
// Send note events programmatically (on-screen keyboard)
MidiDevices.softwareMIDIInput.sendNoteOn(60, 0.8);  // note 60 (C3), velocity 0.8
MidiDevices.softwareMIDIInput.sendNoteOff(60);

// Set MIDI channel (0-15)
MidiDevices.softwareMIDIInput.channel = 0;

// Release all active notes
MidiDevices.softwareMIDIInput.releaseAllNotes();

// Emergency: send note-off for all notes on all channels
MidiDevices.panic();
```

### Channel Filtering

```typescript
// On the CaptureMidiBox:
captureMidiBox.channel.setValue(-1);  // -1 = listen to all channels
captureMidiBox.channel.setValue(0);   // channel 1 only (0-indexed)
captureMidiBox.channel.setValue(9);   // channel 10 (drums)

// Subscribe to filtered note events
const subscription = captureMidi.subscribeNotes((signal) => {
  if (NoteSignal.isOn(signal)) {
    console.log(`Note On: ${signal.pitch} vel:${signal.velocity}`);
  } else if (NoteSignal.isOff(signal)) {
    console.log(`Note Off: ${signal.pitch}`);
  }
});
```

## Input Monitoring

Input monitoring lets performers hear themselves while recording. OpenDAW supports three modes:

```typescript
import type { MonitoringMode } from "@opendaw/studio-core";

// MonitoringMode = "off" | "direct" | "effects"

const capture = project.captureDevices.get(uuid).unwrap() as CaptureAudio;

// Off: no monitoring (default)
capture.monitoringMode = "off";

// Direct: lowest latency, audio goes directly to output
// Bypasses all track effects and processing
capture.monitoringMode = "direct";

// Effects: audio passes through the track's effect chain
// Higher latency but lets performer hear effects (reverb, etc.)
capture.monitoringMode = "effects";

// Check current state
const isMonitoring = capture.isMonitoring; // boolean
```

**Important**: Enabling monitoring automatically arms the capture if it isn't already armed.

**Where "effects" is heard**: only through the engine's monitor output. While a track is monitored this way it feeds neither its output bus, nor its aux sends, nor an audio sink, so nothing of it reaches the main mix or the master meters; a frozen track keeps its routes, and when monitoring ends everything is routed as before.

**What both modes carry**: the input after its channel mapping, mixed down to the capture's channel count, the same signal the take records before the recording gain, so a mono request (`requestChannels = 1`) is heard mono in both modes. In "effects" mode a one-channel source reaches the engine on both of its two monitoring channels, so the track's pan works on it as on any stereo signal. A monitored source keeps monitoring when the engine's worklet is replaced (`engine.releaseWorklet()` then `project.startAudioWorklet()`).

**The monitor's own controls** — `capture.monitorVolumeDb`, `capture.monitorPan` (−1…1) and `capture.monitorMuted` — are plain setters, no transaction. `monitorPan` follows the channel strip's balance law: the far side is turned down linearly and the near side keeps its level, so a mono input reads the same level at the centre and at hard left or right. `capture.monitorPanNode` is the chain's output node and stays at pan 0; pan through `monitorPan`.

**A refused input**: when the browser refuses the input (`getUserMedia` rejects), the capture disarms again, the refusal is reported once through the `RuntimeNotifier` (`info`, headline "Warning") and the monitoring mode is kept; a refusal met at a recording start disarms the capture, and `project.recordingSession.start` / `Recording.start` reject with an `Errors.Warning`, which `project.startRecording` (it returns `void`) catches and shows through `RuntimeNotifier.info`. `capture.armed` falling back to `false` once the open fails is how an app learns of it (subscribe to it).

**Note**: Unlike `captureBox.deviceId`/`gainDb`/`requestChannels`, `monitoringMode` is not a box graph field — it manipulates Web Audio nodes directly. Do **not** set it inside `editing.modify()`.

## Loop Recording & Takes

When loop mode is enabled and `allowTakes` is `true`, each loop iteration creates a new take on a separate track. This is useful for recording multiple performances and comparing them later.

### Setup

```typescript
const settings = project.engine.preferences.settings;

// Enable takes (defaults to true)
settings.recording.allowTakes = true;

// What to do with older takes when a new one is created
settings.recording.olderTakeAction = "mute-region";  // mutes the region
// OR
settings.recording.olderTakeAction = "disable-track"; // disables the entire track

// Scope of the action on older takes
settings.recording.olderTakeScope = "previous-only"; // only the immediately previous take
// OR
settings.recording.olderTakeScope = "all";           // all previous takes
// OR
settings.recording.olderTakeScope = "none";          // skip older-take muting/disabling
```

### Loop Area Configuration

```typescript
// Set up a 4-bar loop
const barsToLoop = 4;
const loopEnd = PPQN.Quarter * 4 * barsToLoop; // 4/4 time

project.editing.modify(() => {
  project.timelineBox.loopArea.from.setValue(0);
  project.timelineBox.loopArea.to.setValue(loopEnd);
  project.timelineBox.loopArea.enabled.setValue(true);
});
```

### Recording and Finding Takes

```typescript
// Start recording (loop must be enabled)
project.startRecording(useCountIn);

// After recording, find all takes via the adapter layer (typed — no casts)
const takes = project.rootBoxAdapter.audioUnits.adapters()
  .flatMap(unit => unit.tracks.values())
  .flatMap(track => [...track.regions.adapters.values()])
  .filter(region => region.isAudioRegion() && region.label.startsWith("Take "));

// Toggle mute on a take to compare performances
project.editing.modify(() => {
  const takeRegionBox = takes[0].box; // AudioRegionBox — already typed
  takeRegionBox.mute.setValue(!takeRegionBox.mute.getValue());
});
```

### How Takes Work Internally

1. `RecordAudio.start()` creates the first take region on an empty track (see "Recording on
   Tracks with Existing Content" above for how the track is selected). It is labeled "Take 1" on
   an audio unit without takes; a later recording on the same unit continues after the highest
   "Take N" among its regions (`RecordTrack.lastTakeNumber`, read once at record start; regions
   renamed by the user drop out of the count), so three recordings give Take 1, Take 2, Take 3,
   not three regions called "Take 1". `RecordMidi` numbers the same way.
2. When the engine wraps at the loop end, a new take is created. The engine reports the wrap
   itself (a `"jump"` anchor from `engine.subscribeTransportAnchors`, stamped in context time
   at the sample it rendered), so every lap becomes a take even when no animation frame runs.
   Any jump while recording with takes allowed does the same — a seek or a marker jump mid-take
   ends the take, and the next begins at the jump's target:
   - `RecordTrack.findOrCreate()` finds an empty track or creates a new one
   - A new `AudioRegionBox` is created (labeled "Take 2", "Take 3", etc.)
   - The previous take is muted/disabled based on preferences
3. All takes share the same underlying `AudioFileBox` (the continuous recording buffer)
4. Each take's `position` is where its lap began (the loop start after a wrap), and its
   `duration` is the time the engine rendered between that lap's start and the next wrap — not
   the loop length converted to seconds, so a later take does not drift against the buffer
   where the rendered lap and the musical loop length differ by a fraction of a millisecond
5. Each take's `waveformOffset` (seconds) indicates where its audio starts in the shared buffer:
   - Take 1: `waveformOffset` = (`engine.recordingStart.contextTime` − the recording worklet's first-quantum time) + `outputLatency` + `inputLatency` + `engine.compensationLatency`, less the fraction of a pulse the integer region `position` drops. The take waits for both stamps; there is no estimate in their place
   - Take 2: `waveformOffset` = Take 1's offset + Take 1 duration
   - Take N: `waveformOffset` = previous take's offset + previous take's duration

   Consumers should always read `regionBox.waveformOffset.getValue()` directly rather than recomputing — the SDK accounts for output latency, input latency, plug-in delay compensation (`engine.compensationLatency`) and worklet startup gap.
6. The last take ends where the engine stopped recording, netted by the same latencies as the start: the worklet stamps the stop's context time into the engine state (`engine.recordingStop`), and `RecordAudio` keeps the source connected until the input still in flight at that moment has arrived (if the tail has not fully arrived within the shortfall plus one second, the take is trimmed to what did arrive). Input captured before the stop request is in the take.

### Rendering Take Peaks

Since all takes share one recording buffer, you must use `waveformOffset` and `duration` to render only the correct slice for each take.

**Note on units:** The recording system sets `timeBase` to `TimeBase.Seconds` on recorded regions, so `duration` and `loopOffset`/`loopDuration` are in **seconds** (not PPQN pulses as in manually-placed clips where `timeBase` is `TimeBase.Musical`).

```typescript
const waveformOffsetSec = regionBox.waveformOffset.getValue(); // seconds
const durationSec = regionBox.duration.getValue();             // seconds (timeBase is Seconds)
const sampleRate = audioContext.sampleRate;

const u0 = Math.round(waveformOffsetSec * sampleRate); // start of this take in buffer
const u1 = u0 + Math.round(durationSec * sampleRate);  // end of this take in buffer

PeaksPainter.renderPixelStrips(context, peaks, channel, {
  x0: 0, x1: canvas.width,
  y0, y1,
  u0, u1,  // render only this take's slice
  v0: -1, v1: 1,
});
```

**Without this**, Take 1 shows count-in silence and all other takes render the wrong portion of the buffer (appearing silent).

## Step Recording

Step recording allows entering notes one at a time at the current playhead position, without requiring real-time performance. This is the headless equivalent of the note editor's step recording mode.

### Headless Step Recording Pattern

```typescript
import { NoteEventBox, NoteEventCollectionBox, NoteRegionBox } from "@opendaw/studio-boxes";
import { UUID } from "@opendaw/lib-std";
import { PPQN } from "@opendaw/lib-dsp";

// 1. Create a note region on a track (if one doesn't exist).
//    Hoist `collection` so step 2 (a separate transaction) can reference it.
let collection!: NoteEventCollectionBox;
project.editing.modify(() => {
  collection = NoteEventCollectionBox.create(boxGraph, UUID.generate());
  NoteRegionBox.create(boxGraph, UUID.generate(), box => {
    box.regions.refer(trackBox.regions);
    box.events.refer(collection.owners);
    box.position.setValue(0);
    box.label.setValue("Step Recording");
  });
});

// 2. Create notes at specific positions
const position = engine.position.getValue();
const duration = PPQN.Quarter; // quarter note

project.editing.modify(() => {
  NoteEventBox.create(boxGraph, UUID.generate(), box => {
    box.events.refer(collection.events);
    box.position.setValue(position);
    box.duration.setValue(duration);
    box.pitch.setValue(60);        // Middle C
    box.velocity.setValue(0.8);    // 0.0-1.0
  });
});

// 3. Advance playhead
engine.setPosition(position + duration);
```

### NoteEventBox Properties

| Property | Type | Description |
|----------|------|-------------|
| `position` | Int32 | PPQN position within the region |
| `duration` | Int32 | Note length in PPQN |
| `pitch` | Int32 | MIDI note number (0-127) |
| `velocity` | Float32 | Note velocity (0.0-1.0) |
| `cent` | Float32 | Fine tuning (-50 to +50 cents) |

Repeats and chance are not fields of the recorded note: they live in optional `NoteEventRepeatBox`,
`NoteEventChanceBox` and `NoteEventGroupBox`es written through `NoteEventFeatures`
([MIDI](./16-midi.md)). The note's own `playCount`, `playCurve` and `chance` fields are deprecated, and a write throws.

## Recording Preferences Reference

All recording preferences are accessed via `project.engine.preferences.settings.recording`:

| Setting | Type | Default | Description |
|---------|------|---------|-------------|
| `countInBars` | 1-8 | 1 | Number of count-in bars before recording |
| `allowTakes` | boolean | `true` | Enable loop-based take recording |
| `olderTakeAction` | `"mute-region"` \| `"disable-track"` | `"mute-region"` | Action on older takes when new take created |
| `olderTakeScope` | `"none"` \| `"all"` \| `"previous-only"` | `"previous-only"` | Which older takes are affected (`"none"` skips older-take management entirely) |
| `inputLatency` | number (seconds, ≥ -1) | `0` | Compensation added to `outputLatency` for the mic→engine delay. `-1` = use the engine's measured output latency (doubles compensation). Override per track via `captureBox.inputLatency` (`-2` = inherit this preference) |

Other related preferences:

| Setting | Path | Type | Description |
|---------|------|------|-------------|
| Metronome enabled | `metronome.enabled` | boolean | Enable click track |
| Metronome gain | `metronome.gain` | number (dB) | Click volume |
| Metronome subdivision | `metronome.beatSubDivision` | 1\|2\|4\|8 | Click subdivision |

## Measuring and Applying Input Latency

`audioContext.outputLatency` (engine→speaker) is compensated automatically by `RecordAudio`. The mic→engine portion is *not* — `MediaStreamTrack.getSettings().latency` is reported by the browser at recording start (logged as `inputLatencyReported` in `[CaptureAudio] latency report`), but the SDK does not auto-apply it. You set the compensation explicitly via the engine preference or a per-tape override — or let the SDK measure the whole round trip of the devices in use ([below](#measuring-the-round-trip-with-the-sdk)), which replaces both reported figures.

### Measuring the round trip with the SDK

`CaptureAudio.measureRoundTrip()` plays three short noise bursts (a maximum-length sequence, the paper's method below) out of the context's destination, finds them in what the input captured and returns a `RoundTrip.Result`: `verdict` (`"ok"` when every burst was heard within 1.5 ms of each other, `"unsteady"`, `"no-signal"`), `seconds` (the median round trip), `spreadSeconds`, `heard` / `bursts`. It rejects while the transport plays or records, and arms the capture if it is not armed. A silent input (a disabled or stopped track) reads `"no-signal"`, and a round trip under `RoundTrip.MinSeconds` (1 ms) is not counted as heard. One measurement runs at a time: a second call on the same capture returns the running one, a call on another capture rejects with "Another latency measurement is running.", and a measurement that has not finished after 30 s rejects. An `"ok"` result is stored in the browser's `localStorage` under `opendaw:round-trips`, one entry per output device name, input label and sample rate:

```typescript
const capture = project.captureDevices.audio(audioUnitBox.address.uuid).unwrap(); // Option<CaptureAudio>
const result = await capture.measureRoundTrip();
if (result.verdict === "ok") {
  console.log(`round trip ${(result.seconds * 1000).toFixed(1)} ms`);
}
capture.roundTrip;          // Option<RoundTrip.Entry> for the devices in use
capture.forgetRoundTrip();  // drop it: recordings fall back to the reported latencies
const sub = capture.subscribeRoundTrip(() => { /* an entry was stored or dropped */ });
```

To show the figure before keeping it, measure without storing and store the accepted result afterwards:

```typescript
const measured = await capture.measureRoundTrip({ store: false });
// ... the user confirms
const stored = capture.storeRoundTrip(measured); // false unless it is the last measured result and "ok"
```

While an entry exists for the devices in use, every take on a capture whose `captureBox.inputLatency` is `InputLatency.Inherit` records with `outputLatency = roundTrip.seconds` and `inputLatency = 0`; the engine preference `recording.inputLatency` is not read. A per-tape value (any value other than Inherit, `0` included) wins over the entry. The entry is shared by every page on the origin. Bluetooth outputs, whose reported `outputLatency` is far off, are the case it is for; the measurement needs the output audible to the input (speakers, or an earbud held to the mic).

The measurement listens for `RoundTrip.MaxSeconds` (0.6 s) after each burst, so a longer round trip is not found: that burst does not count as heard, and with none heard the verdict is `"no-signal"`. This is separate from the 0.1 s cap on [delay compensation](./11-effects.md#delay-compensation), because a round trip moves where a take is placed and delays no audio.

### Why measurement matters

Gil&nbsp;Panal, Richard & David (Web Audio Conference 2025, [zenodo:17642262](https://zenodo.org/records/17642262)) show that browser DAW roundtrip latency varies from ~39 ms to ~105 ms across Firefox / Chrome / Safari × Ubuntu / Windows / macOS, with std. dev. up to ~8 ms on Chromium and ~0 ms on Firefox. The paper makes two practical points:

- `outputLatency` alone is not enough — "[these properties] can never be used as reference to compensate the undergoing round-trip latency in the recording, requiring [...] real audio measurements."
- Roundtrip decomposes as `roundtrip = input + output`, so once you measure roundtrip you can derive input latency by subtracting `audioContext.outputLatency`.

Their reference numbers from the paper (mean roundtrip, 100 consecutive runs, built-in mic + wired headphones, all browser audio constraints disabled):

| Device | Browser | Mean RT | Std |
|---|---|---|---|
| MacBook Pro 2021 | Firefox | 38.9 ms | 0.0 ms |
| MacBook Pro 2021 | Chrome | 52.3 ms | 1.1 ms |
| MacBook Pro 2021 | Safari | 100.0 ms | 0.0 ms |
| HP Ubuntu 22.04 | Firefox | 65.7 ms | 0.0 ms |
| HP Ubuntu 22.04 | Chrome | 64.5 ms | 7.9 ms |
| Lenovo Win10 | Firefox | 104.7 ms | 0.0 ms |
| Lenovo Win10 | Chrome | 62.8 ms | 2.4 ms |
| Lenovo Win10 | Edge | 60.8 ms | 6.1 ms |

Use these as a *starting point* — your own hardware will differ. Open-source measurement tool: [gilpanal/weblatencytest](https://github.com/gilpanal/weblatencytest) (MLS-based, the same method the paper validates).

### Browser constraints required for accurate measurement

If you build your own measurement, the `getUserMedia` constraints must disable echo cancellation, noise suppression, and AGC — otherwise the test signal is filtered before it reaches your cross-correlation:

```typescript
// From Gil Panal et al., Section 3
const stream = await navigator.mediaDevices.getUserMedia({
  audio: {
    echoCancellation: false,
    noiseSuppression: false,
    autoGainControl: false,
    latency: 0,         // hint to browser: minimize buffer
    channelCount: 1     // mono is simpler and more compatible
  }
});
const ctx = new AudioContext({ latencyHint: 0 });
```

Bluetooth headsets do not work for measurement (lossy codecs distort the test signal). Wired headphones only.

### Applying a measured value at the engine level

Once you have a measured input latency (in seconds), set it on the engine preference. All future recordings on this project inherit it:

```typescript
// Apply a measured 5.4 ms input latency to all captures in this project.
const measuredInputLatencyMs = 5.4;
project.engine.preferences.settings.recording.inputLatency = measuredInputLatencyMs / 1000;

// Or derive from a measured roundtrip — subtract whatever audioContext.outputLatency
// reports at the moment of measurement (use the same AudioContext you passed to the SDK):
const measuredRoundtripMs = 52.3;
const outputLatencyMs = audioContext.outputLatency * 1000;
const inputLatencyMs = Math.max(0, measuredRoundtripMs - outputLatencyMs);
project.engine.preferences.settings.recording.inputLatency = inputLatencyMs / 1000;
```

Sentinel `-1` means "use the engine's own `outputLatency` as the input latency too" — a rough starting guess when input and output paths share the driver, but the paper's reference numbers show this is rarely the actual ratio. Prefer a real measurement.

The engine-preference schema clamps to `>= -1` (see `EngineSettingsSchema` in `@opendaw/studio-adapters`). Setting `inputLatency = -2` (the per-tape "inherit" sentinel) fails Zod validation at write time — `-2` only makes sense on the per-tape `CaptureAudioBox.inputLatency` field documented below.

### Per-mic override via `CaptureAudioBox.inputLatency`

Different inputs on the same machine often have different latencies (USB interface vs. built-in mic vs. virtual loopback). Override per tape via the box graph field:

```typescript
import { InputLatency } from "@opendaw/studio-core";
//   InputLatency.Inherit       = -2.0   (default — fall through to engine preference)
//   InputLatency.EqualsOutput  = -1.0   (mirror audioContext.outputLatency)
//   value >= 0                            explicit seconds added to outputLatency

// captureBox.inputLatency is a Float32 box field — wrap in editing.modify().
const captureAudio = project.captureDevices.get(audioUnitBox.address.uuid).unwrap();
project.editing.modify(() => {
  captureAudio.captureBox.inputLatency.setValue(measuredInputLatencyMs / 1000);
});
```

Resolution at recording start, in `RecordAudio`:

```typescript
// InputLatency.resolve() — applied per-capture in CaptureAudio.startRecording()
const value = localOverride <= InputLatency.Inherit
  ? engineRecordingPreference.inputLatency
  : localOverride;
const inputLatency = value === InputLatency.EqualsOutput
  ? audioContext.outputLatency
  : Math.max(0, value);
```

This becomes the `inputLatency` the recorder reads (a stored round trip, when it applies, replaces both figures) and feeds the take-1 `waveformOffset` formula:

```
waveformOffset = (recordingStart.contextTime − firstQuantumTime)
               + outputLatency + inputLatency + compensationLatency
               − tempoMap.intervalToSeconds(floor(position), position)
```

The last term moves the fraction of a pulse the integer region `position` drops into the
offset; when the sum comes out negative (the first captured frame postdates the start), the
take begins instead at the first whole pulse the audio covers.

`outputLatency` is read when the take is placed; a zero read (the output not running yet) keeps the last non-zero one.

### Verifying

After starting a recording, the `[CaptureAudio] latency report` debug line in the browser console shows everything that fed the offset:

```
[CaptureAudio] latency report {
  outputLatency:        0.0107,         // browser-reported engine→speaker
  baseLatency:          0.0058,
  inputLatencyReported: 0.005,          // browser-reported per-track (not applied automatically)
  inputLatencyApplied:  0.0054,         // resolved from per-tape override or engine pref (0 under a round trip)
  roundTrip:            null,           // the stored round trip applied, in seconds, or null
  output:               "MacBook Pro Speakers",
  deviceId:             "...",
  deviceLabel:          "MacBook Pro Microphone"
}
```

If `inputLatencyApplied` doesn't match what you set, either the per-tape `captureBox.inputLatency` is overriding the engine preference (set it to `InputLatency.Inherit`, `-2`, to fall through) or `roundTrip` is not null and a stored measurement replaced both figures (`capture.forgetRoundTrip()`).

### Try it in the demo

The [Recording API Demo](https://opendaw-test.pages.dev/recording-api-react-demo.html) surfaces both controls live: the **Input Latency Compensation** card shows current `outputLatency` / `baseLatency`, lets you set the engine preference in milliseconds, and provides a "measured roundtrip → input latency" helper that subtracts `outputLatency` for you. Each tape card adds a per-mic override (`inherit` / `equals outputLatency` / explicit ms) plus a one-click "Use this value" button that copies the browser-reported `MediaStreamTrack.latency` into the override.

### Reference

> Gil Panal, J. M., Richard, G., & David, A. (2025). *A Maximum Length Sequence–Based Method for Robust Round-Trip Latency Estimation in online Digital Audio Workstations.* In *Proceedings of the Web Audio Conference (WAC 2025)*, Paris, France, November 19–21, 2025. Zenodo. <https://zenodo.org/records/17642262>

Reference implementation (open-source MLS measurement, runs in any browser): <https://github.com/gilpanal/weblatencytest>. The browser DAW under study, **Hi-Audio**: <https://hiaudio.fr>.

## Multi-Track Recording

OpenDAW supports recording multiple instruments simultaneously. Each armed capture (one per AudioUnitBox) records independently with its own `MediaStream`, `RecordingWorklet`, and `SharedArrayBuffer`.

### Adding Recording Tracks Dynamically

```typescript
import { InstrumentFactories } from "@opendaw/studio-adapters";

// 1. Create a Tape instrument (auto-routes to master)
//    editing.modify() returns the callback's value as Option<R>
const { audioUnitBox } = project.editing
  .modify(() => project.api.createInstrument(InstrumentFactories.Tape))
  .unwrap("instrument not created");

// 2. Resolve the capture and configure it in a SEPARATE transaction —
//    captureDevices.get() on a unit created in the same transaction returns stale data
const captureOpt = project.captureDevices.get(audioUnitBox.address.uuid);
if (captureOpt.isEmpty()) return;
const capture = captureOpt.unwrap();
project.editing.modify(() => {
  capture.captureBox.deviceId.setValue(deviceId);
  capture.requestChannels = 1; // 1 = mono, 2 = stereo
});

// 3. Arm (armed is a runtime observable — deterministic, keeps other captures armed)
capture.armed.setValue(true);
```

### Recording Multiple Devices Simultaneously

```typescript
// Arm multiple captures
const audioCapture1 = project.captureDevices.get(uuid1).unwrap();
const audioCapture2 = project.captureDevices.get(uuid2).unwrap();

audioCapture1.armed.setValue(true);
audioCapture2.armed.setValue(true); // both armed

// Start recording — ALL armed captures record simultaneously
project.startRecording(useCountIn);

// Each capture creates its own region on its own track
// Audio capture → AudioRegionBox with peaks
// MIDI capture → NoteRegionBox with NoteEventBoxes
```

### Multi-Track Finalization (Counting Barrier)

When stopping a multi-track recording, wait for ALL sample loaders to finalize before playing the takes back:

```typescript
project.engine.stopRecording();

// Collect all sampleLoaders discovered during recording
const loaders: SampleLoader[] = [...allDiscoveredLoaders];
const subs: Terminable[] = [];

let finalized = 0;
const countTerminal = () => {
  finalized++;
  // Only reset engine after ALL tracks have reached a terminal state
  if (finalized === loaders.length) {
    for (const sub of subs) sub.terminate();
    project.engine.stop(true);
  }
};

for (const loader of loaders) {
  // Pre-check: handle already-terminal loaders without subscribing —
  // subscribe() fires synchronously for terminal states, and a
  // sub.terminate() inside that synchronous callback would hit the
  // `const sub` binding in its TDZ (ReferenceError).
  const state = loader.state;
  if (state.type === "loaded" || state.type === "error") {
    countTerminal();
    continue;
  }
  subs.push(
    loader.subscribe((state) => {
      if (state.type !== "loaded" && state.type !== "error") return;
      countTerminal();
    })
  );
}
```

**Why a barrier?** Not to protect the takes — `engine.stop(true)` loses none (measured, `debug/2026-12-08-stop-paths/note.md`) — but so that every take's data and peaks are there before playback or an export reads them. Pair the barrier with a safety timeout: a `RecordingWorklet` finalization failure produces no terminal state at all (the loader stays in `"record"`), so a stuck loader would otherwise block the barrier forever.

## Accessing Live Recording Peaks

### SampleLoader / RecordingWorklet

During recording, `project.sampleManager.getOrCreate(uuid)` returns the `RecordingWorklet` itself — it IS the SampleLoader. Key properties:
- `peaks` → `Option<Peaks>` — PeaksWriter during recording; after finalization the worklet
  adopts the stored sample's peaks (`SampleStorage.loadPeaks`)
- `data` → `Option<AudioData>` — set by `#finalize()` before the take is imported
- `meta` → `Option<SampleMetaData>` — `Option.None` while recording (a take in progress is
  not a stored sample yet); once `#finalize()` has imported the take through
  `importRecording` the worklet adopts the stored sample's metadata, so `meta` and `peaks`
  read what a `DefaultSampleLoader` for the same uuid would serve. The uuid is the one the
  capture generated up front — the worklet, the `AudioFileBox` and the stored sample all
  share it, nothing is re-pointed after save
- `state` → `{ type: "record" | "loaded" | ... }` — tracks lifecycle
- `subscribe(observer)` — observe state changes (fires with `{type: "loaded"}` when finalization completes)

Distinguish live vs. final peaks with `"dataIndex" in peaks`:
- **PeaksWriter** (live): has `dataIndex: Int32Array`, `data: Array<Int32Array>`
- **SamplePeaks** (final): no `dataIndex` property

### Production Pattern (Timeline UI)

This is OpenDAW's approach — iterate through regions during rendering and check loader state.

```typescript
import { AnimationFrame } from "@opendaw/lib-dom";

function renderAudioRegion(region: AudioRegionBoxAdapter) {
  const loader = region.file.getOrCreateLoader();
  const isRecording = loader.state.type === "record";

  if (isRecording) {
    const peaksOption = loader.peaks;
    if (peaksOption && !peaksOption.isEmpty()) {
      const peaks = peaksOption.unwrap();
      const isPeaksWriter = "dataIndex" in peaks;

      if (isPeaksWriter) {
        const unitsToRender = peaks.dataIndex[0] * peaks.unitsEachPeak();
        // render using PeaksPainter
      }
    }
  }
}
```

### Demo Pattern (Preferred: Adapter Layer)

For region discovery during recording, prefer the SDK adapter layer over `boxGraph.boxes()` scanning. The adapter provides typed access and automatic sampleLoader resolution:

```typescript
const allAudioUnits = project.rootBoxAdapter.audioUnits.adapters();
const audioUnitAdapter = allAudioUnits.find(au => au.box === capture.audioUnitBox);

audioUnitAdapter.tracks.catchupAndSubscribe({
  onAdd: (trackAdapter) => {
    trackAdapter.regions.catchupAndSubscribe({
      onAdded: (regionAdapter) => {
        if (!regionAdapter.isAudioRegion()) return;
        if (!regionAdapter.label.startsWith("Take ")) return;

        // Adapter resolves loader internally — no manual UUID lookup
        const loader = regionAdapter.file.getOrCreateLoader();
        const peaks = regionAdapter.file.peaks; // Option<Peaks | PeaksWriter>
      },
      onRemoved: () => {},
    });
  },
  onRemove: () => {},
  onReorder: () => {},
});
```

Note: `AudioUnitTracks` uses `onAdd`/`onRemove`/`onReorder`; `TrackRegions` uses `onAdded`/`onRemoved`.

## Smooth 60fps Rendering

The key to smooth live waveform rendering is using `dataIndex` from PeaksWriter instead of `numFrames`:
- `peaks.numFrames` jumps in 0.5-second chunks → choppy rendering
- `peaks.dataIndex[0]` updates every frame → smooth progressive waveform

### Single-Region Recording (No Takes)

When there's one region spanning the entire buffer, use `dataIndex` for `u1`:

```typescript
const isPeaksWriter = "dataIndex" in peaks;
const u0 = Math.round(waveformOffsetSec * sampleRate); // skip count-in frames

if (isPeaksWriter) {
  const u1 = peaks.dataIndex[0] * peaks.unitsEachPeak();
} else {
  const u1 = peaks.numFrames; // final peaks — render all
}

PeaksPainter.renderPixelStrips(context, peaks, channel, {
  x0: 0, x1: canvas.clientWidth,
  y0, y1, u0, u1,
  v0: -1, v1: 1,
});
```

### Loop Recording Takes: Use Duration, Not dataIndex

**Do NOT use `dataIndex` for per-take rendering.** All takes share one `AudioFileBox` and one `PeaksWriter`, so `dataIndex[0] * unitsEachPeak()` returns the total accumulated frames across **all** takes — not the current take's slice. This causes finalized takes to "bleed" into subsequent takes' audio.

Instead, use `waveformOffset` + `duration` (see [Rendering Take Peaks](#rendering-take-peaks)). The SDK updates each take's `regionBox.duration` every frame, so even the currently-recording take renders smooth 60fps growth.

## Summary

| Feature | API | Demo |
|---------|-----|------|
| Basic recording | `project.startRecording()` | `recording-api-react-demo.html` |
| Audio input selection | `AudioDevices.inputs` | `recording-api-react-demo.html` |
| Mono/stereo | `capture.requestChannels` | `recording-api-react-demo.html` |
| Channel mapping (one input, a pair) | `capture.channelMapping`, `ChannelMapping` from `@opendaw/studio-core` | — |
| Input gain | `capture.captureBox.gainDb` | `recording-api-react-demo.html` |
| Input monitoring | `capture.monitoringMode` | `recording-api-react-demo.html` |
| Multi-device recording | `capture.armed.setValue(true)` | `recording-api-react-demo.html` |
| MIDI recording | `MidiDevices`, `CaptureMidi` | `midi-recording-demo.html` |
| Software keyboard | `MidiDevices.softwareMIDIInput` | `midi-recording-demo.html` |
| Step recording | `collection.createEvent()` | `midi-recording-demo.html` |
| Loop recording | `allowTakes` preference | `loop-recording-demo.html` |
| Take management | region `.mute` field | `loop-recording-demo.html` |

**Next Steps**: See [Timeline & Rendering](./06-timeline-and-rendering.md) for rendering waveforms in a timeline context, or [Mixer Groups](./07-building-a-complete-app.md#advanced-mixer-groups-sub-mixing) for routing recorded tracks through sub-mixes.
