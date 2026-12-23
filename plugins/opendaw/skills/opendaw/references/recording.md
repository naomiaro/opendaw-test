# Recording

Audio recording with the openDAW SDK: capture devices (`CaptureAudio`), arming, starting and stopping, takes and
loop takes, count-in, latency compensation and the measured round trip, input monitoring, live peaks, waiting for a
take to be saved, unstored recordings and hidden pages. MIDI recording is in midi.md; the `Option`, transaction and
subscription rules are in core.md; `ProjectEnv` (a `SampleService` is required for recording) is in setup.md.

Contents: Create and configure a Tape · Arm and monitor · Start and stop · Takes · Count-in · Latency ·
Wait for the saved take · Live peaks · Unstored recordings · Hidden pages and timing

## Create and configure a Tape

- An audio recording target is an instrument unit whose instrument is `InstrumentFactories.Tape`; its capture box is a
  `CaptureAudioBox`, and `project.captureDevices.audio(uuid)` returns it as `Option<CaptureAudio>` (`get(uuid)` returns
  the base `Capture`). `uuid` is the audio unit's `address.uuid`.
- The capture registry fills from a box-graph subscription, so resolve the capture and write its fields in a SECOND
  transaction after `createInstrument` committed. Inside the creating transaction `audio(uuid)` can still be `None`.
- `deviceId`, `gainDb`, `inputLatency`, `requestChannels`, `leftInputs`/`rightInputs` are box fields: write them inside
  `editing.modify()`. The setters `capture.requestChannels = 1 | 2` and `capture.channelMapping = …` write box fields
  too (the first also zeroes `leftInputs`/`rightInputs`), so they need the transaction as well. `capture.gainDb` and
  `capture.requestChannels` (an `Option<1 | 2>`) are read-only views of what the capture applied.
- `requestChannels = 1` records mono with inputs 1+2 mixed; `ChannelMapping.mono(i)` / `.stereo(i)` pick inputs by
  0-based index (`ChannelMapping` from `@opendaw/studio-core`). The mapping is stored as two bit masks,
  `captureBox.leftInputs` / `rightInputs`: bit n set = input channel n (0-based, so bit 0 is input 1) feeds that side;
  a mono mapping has `rightInputs` 0, and 0 on both sides means "follow `requestChannels`" (upstream:
  packages/studio/core/src/io/ChannelMapping.ts, packages/studio/forge-boxes/src/schema/std/CaptureBox.ts at the
  0.1.4 tag).
- An empty `deviceId` means the default input. A device that is gone (unplugged, swapped) falls back to the default
  input with a console warning instead of failing (upstream: packages/studio/core/src/io/browser/BrowserAudioInput.ts).
- The SDK opens the input with `echoCancellation`, `noiseSuppression` and `autoGainControl` off.
- `captureBox.recordMode` (`"normal" | "replace" | "punch"`, on `CaptureAudioBox` and `CaptureMidiBox`) is in the
  schema, but nothing in the SDK or the engine reads it: do not build on it (upstream: no reader in packages/studio or
  crates at the 0.1.9 tag).
- `AudioDevices` (studio-core) lists INPUTS only: `await AudioDevices.requestPermission()`, `await
  AudioDevices.updateInputList()`, then `AudioDevices.inputs`. Outputs come from
  `navigator.mediaDevices.enumerateDevices()` filtered on `kind === "audiooutput"` and a non-empty `deviceId`.

```typescript
import { InstrumentFactories } from "@opendaw/studio-adapters";
import { CaptureAudio, Project } from "@opendaw/studio-core";

const addTape = (project: Project, deviceId: string): CaptureAudio => {
  const { audioUnitBox } = project.editing
    .modify(() => project.api.createInstrument(InstrumentFactories.Tape))
    .unwrap("no Tape");
  const capture = project.captureDevices.audio(audioUnitBox.address.uuid).unwrap("no audio capture");
  project.editing.modify(() => {           // second transaction: the capture exists now
    capture.captureBox.deviceId.setValue(deviceId);
    capture.requestChannels = 1;           // a box write: inside the transaction
    capture.captureBox.gainDb.setValue(0);
  });
  return capture;
};
```

## Arm and monitor

- `capture.armed` is a runtime `MutableObservableValue<boolean>`, not a box field: `capture.armed.setValue(true)`,
  outside any transaction. (It is mirrored into `captureBox.armed` only when `ProjectEnv.storeArmed` is true and the
  project is not in a live room; upstream: packages/studio/core/src/capture/Capture.ts at the 0.1.9 tag.)
  Arming opens the input stream; disarming closes it.
- `project.captureDevices.setArm(capture, exclusive)` is a TOGGLE: it arms an unarmed capture and DISARMS an armed one;
  `exclusive` only disarms the others when the toggle lands on armed. It ignores frozen units. Use `armed.setValue`
  for deterministic arming.
- `filterArmed()` returns captures that are armed, have an instrument connected to the unit's input, and whose unit is
  not frozen. That is the set a recording records.
- A refused input (`getUserMedia` rejecting) DISARMS the capture and is reported once through `RuntimeNotifier.info`
  plus `console.warn`. So `capture.armed` reading `false` right after you armed it is how you learn the microphone was
  denied (upstream: packages/studio/core/src/capture/CaptureAudio.ts). Subscribe to it.
- `capture.monitoringMode` is `"off" | "direct" | "effects"` (`MonitoringMode`). It is a plain setter on Web Audio
  nodes: never inside `editing.modify()`. Any mode other than `"off"` arms the capture. A refused input keeps the mode.
- `monitorVolumeDb`, `monitorPan` (−1…1), `monitorMuted` are plain setters, no transaction.
  `await capture.setMonitorOutputDevice(Option.wrap(id))` routes the monitor to another output: the monitor chain
  feeds a `MediaStreamAudioDestinationNode` whose stream an `HTMLAudioElement` plays through `setSinkId` (Chromium
  only), so the monitor leaves the context's own clock and output; `Option.None` returns it to
  `audioContext.destination`. A device that fails to play returns the monitor to `audioContext.destination` and notifies
  "Output device error."; of two quick calls the later one wins (upstream: packages/studio/core/src/io/browser/BrowserMonitor.ts at the 0.1.9 tag).
- Monitoring taps the input AFTER the channel mapping and BEFORE the record gain, mixed to the capture's channel count,
  so a mono request is heard mono in both modes.
- `monitorPan` is the channel strip's balance law, not an equal-power pan: left gain `1 − max(pan, 0)`, right gain
  `1 + min(pan, 0)` — centre is unity on both sides, hard pan silences the far side (upstream:
  packages/studio/core/src/io/browser/BrowserMonitor.ts). `capture.monitorPanNode` (a `StereoPannerNode`) stays at 0;
  writing its `pan` bypasses the balance.
- `"effects"` routes the input through the unit's chain in the engine and back. Each source takes two of the engine's
  16 monitoring channels, and a mono input goes into both of them, so the strip's stereo output (its pan included)
  returns (upstream: packages/studio/core/src/MonitoringRouter.ts at the 0.1.9 tag); eight sources at most; a ninth gets no effects monitoring (console warning). The sources
  survive an engine worklet restart (`engine.releaseWorklet()` + `project.startAudioWorklet()`; measured:
  https://github.com/naomiaro/opendaw-test/blob/main/debug/2026-11-23-fx-monitor-lost-on-engine-restart/note.md).
- The source node also feeds a zero-gain node connected to `audioContext.destination`, so the input is pulled even
  with monitoring off (upstream: packages/studio/core/src/io/browser/BrowserAudioInput.ts at the 0.1.9 tag).
- The SDK rebuilds the input's source node 250 ms after another stream opens or closes, the device list changes or the
  context resumes (deferred while a take records from it). An `AudioNode` you tapped from the chain
  (`capture.outputNode`, `Option<AudioNode>`) can therefore be replaced without a re-arm: use
  `capture.subscribeOutputNode(observer)` instead of holding the node.

```typescript
const arm = async (capture: CaptureAudio) => {
  capture.monitoringMode = "direct";      // arms too; no transaction
  capture.monitorVolumeDb = -6;
  return capture.armed.subscribe(owner => {
    if (!owner.getValue()) console.warn("input refused or disarmed");
  });
};
```

## Start and stop

- `project.startRecording(countIn = true)` (note the default) records every capture `filterArmed()` returns. It needs
  a running engine worklet (it throws "No worklet available" otherwise) and returns `void`: preparation is async.
- Preparation resumes the `AudioContext` and REJECTS if it is not `running`, so start from a user gesture. Any failure
  in preparation (a refused input, a suspended context) is caught by `startRecording`, logged and shown through
  `RuntimeNotifier.info`; the transport never starts. Check `engine.isRecording` / `project.isRecording()` instead of
  assuming. `project.recordingSession.start(countIn)` returns the `Promise` if you need the rejection.
- Only an `Errors.Warning` reaches the notifier: `RecordingSession.start` turns any non-abort preparation failure
  into one. An abort (the user declining the missing-`outputLatency` question) is dropped silently. A start while
  `engine.transportLocked` is true is ignored like a start while recording (upstream:
  packages/studio/core/src/project/Project.ts and packages/studio/core/src/capture/RecordingSession.ts at the 0.1.4
  tag).
- With ZERO armed captures the engine still enters recording, stamps `engine.recordingStart`, and records nothing.
- Only one recording per project (`project.recordingSession`); a second `startRecording` while recording is ignored.
- Stop with `project.stopRecording()` (same as `engine.stopRecording()`): it ends recording and PAUSES the transport
  where it is. The takes finish on the engine's stop anchor; saving continues asynchronously.
- `engine.stop(false)` and `engine.stop(true)` while recording also finish the recording (the stop anchor is sent
  before the playhead moves), but they MOVE THE PLAYHEAD: `stop(false)` returns it to where playback started (with
  `playback.timestampEnabled`) or to 0; `stop(true)` rewinds to 0 and resets every device after a faded quantum
  (upstream: packages/studio/core-wasm/src/processor.ts). `stopRecording()`, `stop(true)` alone, and `stopRecording()`
  then `stop(true)` at once each left the take loaded at its full length and level (`stop(false)` alone was not
  measured; measured:
  https://github.com/naomiaro/opendaw-test/blob/main/debug/2026-12-08-stop-paths/note.md). On a transport that is not
  transporting, `stop(false)` resets like `stop(true)`. The SDK's own `project.restartRecording()` calls
  `stopRecording()` then `stop(true)` straight away, deletes the takes it just made, and records again from the start
  position.
- What waits for the save is reading the take's audio or final peaks, not the transport: see "Wait for the saved take".

```typescript
const { engine } = project;
const subs = [ // terminate all of them on teardown
  engine.isRecording.catchupAndSubscribe(o => console.debug("recording", o.getValue())),
  engine.countInBeatsRemaining.catchupAndSubscribe(o => console.debug("beats", Math.ceil(o.getValue()))),
  engine.recordingStart.catchupAndSubscribe(start =>     // ObservableOption: the callback gets the Option
    start.ifSome(({ contextTime, position }) => console.debug(contextTime, position))),
  engine.subscribeTransportAnchors(anchors => anchors.forEach(a => console.debug(a.kind, a.recording))),
];
```

The engine observables (`isRecording`, `isPlaying`, `isCountingIn`, `countInBeatsRemaining`, `position`) refresh once
per animation frame, with the FIRST quantum the engine wrote after the previous read: the engine writes its state
only into a consumed slot, so a reading is never older than a frame but not the latest quantum either (upstream:
packages/lib/std/src/sync-stream.ts, packages/studio/core/src/EngineWorklet.ts at the 0.1.9 tag). The recorders themselves do not wait for frames: `engine.subscribeTransportAnchors` reports every
`"start"`, `"jump"` (loop wrap, seek) and `"stop"` as `{kind, contextTime, position, recording}` in context time, as
rendered. `engine.recordingStart` is an `ObservableOption<{contextTime, position}>` stamped at the END of the first
recording quantum; `engine.recordingStop` is an `Option<{contextTime}>` (.d.ts:
@opendaw/studio-core/dist/Engine.d.ts).

## Takes

- Every audio take is an `AudioRegionBox` labelled `"Take N"`, `timeBase` Seconds (its `duration`, `loopDuration`
  and `waveformOffset` are in SECONDS), selected, pointing at one `AudioFileBox` per recording. N continues after the
  highest `"Take N"` already on the unit, so "Take 1" is not "the first take of this recording".
- `capture.recordedRegions()` lists the region boxes the current/last recording made on that capture. It is CLEARED
  when the next recording starts — copy it before then. Prefer it to scanning labels.
- A take goes on the unit's first track of the right type that holds no regions; otherwise a new track is created
  below. Each loop take avoids the previous take's track, so loop takes stack on separate tracks (take lanes).
  Unit of a take: `project.boxAdapters.adapterFor(box, AudioRegionBoxAdapter).trackBoxAdapter.map(t => t.audioUnit)`.
- Loop takes need `settings.recording.allowTakes` (default true) AND `timelineBox.loopArea.enabled`. With either off a
  recording is one continuous region. Each recorded `"jump"` anchor ends a take and starts the next at the anchor's
  position: a loop wrap, but also a seek or marker jump during recording. A seek flagged in the recording's first
  quantum does not.
- The first take's file and region are made once BOTH `engine.recordingStart` and the recording worklet's
  first-quantum time are in (checked on `recordingStart`, on every transport anchor and on every `engine.position`
  update while recording). Neither is estimated: a recording whose engine never reports a start makes no take
  (upstream: packages/studio/core/src/capture/RecordAudio.ts at the 0.1.9 tag).
- The first take's region appears as soon as `recordingStart` arrives and grows every frame; it runs from the start
  position to the first wrap (recording may start before the loop), later takes span the loop. A recording stopped
  before the first wrap is one take. A take of zero or negative length is deleted.
- At each wrap the finished take is treated per `olderTakeAction` (`"mute-region"` default, or `"disable-track"`) and
  `olderTakeScope` (`"previous-only"` default: the take that just ended; `"all"`: every other non-automation track of
  the unit, earlier recordings included; `"none"`). The last take is left alone, so after Stop only it is audible.
  Literal lists: `EngineSettings.OlderTakeActionOptions`, `.OlderTakeScopeOptions`, `.RecordingCountInBars`
  (`@opendaw/studio-adapters`).
- All takes of one recording share ONE file. Take 1's `waveformOffset` skips the count-in and the latency; each later
  take's offset is the previous offset plus the previous take's duration (set once, never changed). A take's duration
  is what the engine rendered between its start and the wrap, not the loop's musical length.
- A take region deleted while recording ends recording for that capture.
- The regions are written through `project.recordingSession.editing` without undo marks; one undo step lands when the
  file is saved.

```typescript
const settings = project.engine.preferences.settings;
settings.recording.allowTakes = true;
settings.recording.olderTakeAction = "mute-region";
settings.recording.olderTakeScope = "previous-only";
project.editing.modify(() => {
  const { loopArea } = project.timelineBox;
  loopArea.from.setValue(0);
  loopArea.to.setValue(PPQN.fromSignature(8, 4)); // two bars of 4/4
  loopArea.enabled.setValue(true);
});
project.startRecording(true);
```

## Count-in

- `settings.recording.countInBars` (1–8, default 1). The count-in runs only when the transport is NOT already
  playing: the engine seeks back by that many bars of the signature in effect at the start and plays. The metronome
  is forced on while counting in, whatever `metronome.enabled` says (upstream crate: crates/engine/src/lib.rs).
- The audio captured during the count-in is in the file; take 1's `waveformOffset` skips it.
- The metronome is mixed after the master, so turning the master down does not keep it out of a microphone take
  (measured: https://github.com/naomiaro/opendaw-test/blob/main/debug/2026-10-20-midi-audio-combined/note.md).

## Latency

- A take is placed at `recordingStart.contextTime + outputLatency + inputLatency + engine.compensationLatency` into
  the file, minus the file's first-quantum time. `outputLatency` is `audioContext.outputLatency`; a zero read keeps
  the last non-zero one. The region's `position` is an integer: take 1 sits at `floor(start position)` and the
  dropped pulse fraction (in seconds) comes off its `waveformOffset`. If that leaves the offset negative (the first
  captured frame postdates the start), the take starts at the first whole pulse the audio covers instead (upstream:
  packages/studio/core/src/capture/RecordAudio.ts at the 0.1.9 tag).
- Input latency (seconds): `captureBox.inputLatency` per capture, defaulting to `InputLatency.Inherit` (−2; any
  value ≤ −2 inherits), which uses the preference `settings.recording.inputLatency` (default 0, ≥ −1).
  `InputLatency.EqualsOutput` (−1) means "equal to the output latency"; any other negative resolves to 0.
  `InputLatency.resolve(local, preference, outputLatency)` gives the result (.d.ts:
  @opendaw/studio-core/dist/capture/InputLatency.d.ts; upstream: packages/studio/core/src/capture/InputLatency.ts at
  the 0.1.4 tag).
- A browser without `AudioContext.outputLatency` asks through `RuntimeNotifier.approve` before each recording;
  without a notifier installed the default answer is yes (see setup.md).
- Measured round trip: `capture.measureRoundTrip()` plays three noise bursts and finds them in the input. It rejects
  while the transport plays or records, and arms the capture. The result is `{verdict: "ok" | "unsteady" |
  "no-signal", seconds, spreadSeconds, heard, bursts}`. With the default options an `"ok"` result is stored; pass
  `{store: false}` and call `capture.storeRoundTrip(result)` to store only on the user's acceptance; it stores only
  the LAST measured result and only an `"ok"` one, returning `false` otherwise. One measurement runs at a time per
  page: the same input asking again shares the running one, another input is rejected; a measurement gives up after
  30 s (upstream: packages/studio/core/src/io/browser/BrowserRoundTrips.ts at the 0.1.9 tag).
- A stored entry is keyed by output device NAME + input label + sample rate, kept in `localStorage`
  (`"opendaw:round-trips"`), shared by every page of the origin. While one matches and the capture's
  `inputLatency` is Inherit, takes use the entry as the output latency and 0 as the input latency — the
  `recording.inputLatency` preference is NOT read. A capture's own value (0 included) wins over the entry.
  `capture.roundTrip` (`Option<RoundTrip.Entry>`), `forgetRoundTrip()`, `subscribeRoundTrip(exec)`
  (upstream: packages/studio/core/src/io/browser/BrowserAudioInput.ts).
- Consequence: a test or measurement that leaves captures on Inherit must refuse to run while any entry is stored,
  or its figures move by the stored amount.

```typescript
const calibrate = async (capture: CaptureAudio) => {
  const result = await capture.measureRoundTrip({ store: false });
  if (result.verdict !== "ok") return result.verdict;   // "unsteady" | "no-signal"
  return capture.storeRoundTrip(result) ? result.seconds : "not stored";
};
```

## Wait for the saved take

- During recording the file's loader is a recording loader (`sampleManager.getOrCreate(fileUuid)` returns it). After
  the stop it imports the audio through `SampleService.importRecording(uuid, audioData, bpm, name?)` — under the
  capture's own file uuid, with the capture bpm (so no BPM detector runs), the `AudioFileBox` kept, not swapped — and
  goes to `"loaded"`, or to `"error"` (`reason`, `cause`) when the file cannot be stored (upstream:
  packages/studio/core/src/samples/SampleService.ts, packages/studio/core/src/RecordingWorklet.ts).
- `loader.state.type` is `"idle" | "record" | "progress" | "loaded" | "error"`; a take's loader is also reachable
  from its region as `regionAdapter.file.getOrCreateLoader()` (.d.ts:
  @opendaw/studio-adapters/dist/sample/SampleLoaderState.d.ts, …/audio/AudioFileBoxAdapter.d.ts).
- `SampleLoader.loaded(loader)` (`@opendaw/studio-adapters`) resolves on `"loaded"` and rejects on `"error"`. The
  recording loader replays only `"loaded"` to a late subscriber — a loader already in `"error"` never notifies — so
  check `loader.state.type` first, and keep a timeout (measured with a refused save: a subscriber attached while
  recording hears `"error"`, a late one nothing).
- Resolve the loaders BEFORE or right at the stop: a failed take's loader is removed from the manager, and a later
  `getOrCreate` makes a new loader that looks for a file that is not there.
- `engine.queryLoadingComplete()` waits for the engine's own resource loads, NOT for the recording loader: it is no
  signal that the take's audio is available.

```typescript
import { AudioRegionBox } from "@opendaw/studio-boxes";
import { SampleLoader } from "@opendaw/studio-adapters";

const settled = (loader: SampleLoader, ms: number): Promise<"loaded" | "error" | "timeout"> => {
  const { type } = loader.state;
  if (type === "loaded" || type === "error") return Promise.resolve(type);
  return Promise.race([
    SampleLoader.loaded(loader).then(() => "loaded" as const, () => "error" as const),
    new Promise<"timeout">(resolve => setTimeout(() => resolve("timeout"), ms)),
  ]);
};

const stopAndWait = (project: Project, captures: ReadonlyArray<CaptureAudio>) => {
  const loaders = captures.flatMap(c => c.recordedRegions())
    .filter((box): box is AudioRegionBox => box instanceof AudioRegionBox)
    .flatMap(box => box.file.targetVertex.match({
      none: () => [],
      some: v => [project.sampleManager.getOrCreate(v.box.address.uuid)],
    }));
  project.stopRecording();
  const unique = [...new Map(loaders.map(l => [UUID.toString(l.uuid), l])).values()]; // takes share a file
  return Promise.all(unique.map(l => settled(l, 30_000)));
};
```

## Live peaks

- While recording, `loader.peaks` / `regionAdapter.file.peaks` is `Option.wrap(peaksWriter)`: a `PeaksWriter`
  (exported from studio-core) with ONE stage, one peak per 128 frames. After the save it is the stored peaks. Test with
  `peaks instanceof PeaksWriter`.
- `writer.dataIndex[0] * writer.unitsEachPeak()` is the frames written so far for the WHOLE file — every take of a
  loop recording, plus the count-in. Using it as a take's end draws later takes' audio into earlier ones.
- Bound each take by its own region: `u0 = waveformOffset * sampleRate`, `u1 = u0 + duration * sampleRate` (both
  seconds). The live take's `duration` grows every frame; fall back to the written count only while it is 0.
- Pass `u0`/`u1` to `PeaksPainter.renderPixelStrips(ctx, peaks, channel, {x0, x1, y0, y1, u0, u1, v0: -1, v1: 1})`
  (`@opendaw/lib-fusion`).
- Peaks change without box-graph events: repaint from an animation-frame loop (`AnimationFrame` from
  `@opendaw/lib-dom`) for as long as the view lives; an idle frame is cheap. Do not gate the loop on recording state
  derived from UI state — a batched update can skip the state you gate on (react.md).

```typescript
const paintTake = (ctx: CanvasRenderingContext2D, region: AudioRegionBoxAdapter, sampleRate: number) => {
  const peaksOption = region.file.peaks;
  if (peaksOption.isEmpty()) return;
  const peaks = peaksOption.unwrap();
  const u0 = region.box.waveformOffset.getValue() * sampleRate;
  const takeFrames = region.box.duration.getValue() * sampleRate;
  const written = peaks instanceof PeaksWriter ? peaks.dataIndex[0] * peaks.unitsEachPeak() : peaks.numFrames;
  const u1 = takeFrames > 0 ? u0 + takeFrames : written;
  const { width, height } = ctx.canvas;
  const lane = height / peaks.numChannels;
  for (let ch = 0; ch < peaks.numChannels; ch++) {
    PeaksPainter.renderPixelStrips(ctx, peaks, ch, { x0: 0, x1: width, y0: ch * lane, y1: (ch + 1) * lane, u0, u1, v0: -1, v1: 1 });
  }
};
```

## Unstored recordings

- When a take cannot be stored (storage full, OPFS failure) the loader goes to `"error"`, the SDK deletes the take's
  `AudioFileBox` with its regions in the same call, and offers the audio as a WAV download through
  `UnstoredRecording.offerDownload` → `RuntimeNotifier.approve`. Inside the `"error"` callback the box is still
  attached; once it returns it is gone — do not expect the region afterwards.
- A take whose input never delivered a frame is removed with its file at the stop, with one `RuntimeNotifier.info` ("Recording
  Not Saved"); its loader goes to `"error"` with the reason `No recording data available`, and there is no WAV to offer
  (read from the code: packages/studio/core/src/capture/RecordAudio.ts, RecordingWorklet.ts).
- With no `RuntimeNotifier` installed the offer tries one save and resolves `false` after a refusal. With one
  installed it asks again after every refused save until the user discards. Install one (setup.md) so the user is
  asked at all.

## Hidden pages and timing

- On a hidden page the recorder keeps working: the file and first region are made when `recordingStart` arrives, loop
  takes split on the wrap anchors, and the take finishes on the stop anchor, none of which waits for a frame. What
  freezes is the main-thread VIEW: `position`, the flags, and the live region length update on animation frames,
  which the browser stops for a hidden document (measured:
  https://github.com/naomiaro/opendaw-test/blob/main/debug/2026-10-21-hidden-page-recording/note.md). A stop driven
  from a position wait lands late there; drive deadlines from anchors, not from `position`.
- `alert()` / `confirm()` block frames and worker messages alike: finalization waits for the dialog.
- The stop is the engine's stamp (`engine.recordingStop`) netted by the start's latencies. The recorder keeps the
  source connected until those frames have arrived; if they have not arrived after the shortfall plus one second, the
  take is trimmed to what arrived (upstream: packages/studio/core/src/capture/RecordAudio.ts).
- Load every AudioWorklet module your page uses before the first take: a module still loading when a take starts
  delays that take's first frame (117 ms measured:
  https://github.com/naomiaro/opendaw-test/blob/main/debug/2026-09-02-recording-start-alignment/note.md).
- Several inputs recorded together are placed independently. Raw skew between them is the browser's: each
  `MediaStreamAudioSourceNode` delivers its stream with a delay of its own (0–4 render quanta, up to 12 ms between
  nodes started at different moments). Do not report raw multi-input skew as an SDK fault (same note).
