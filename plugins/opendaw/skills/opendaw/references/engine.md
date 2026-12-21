# Engine

The realtime engine behind `project.engine`: the WASM engine and its install seam, the engine node's outputs,
transport stop semantics, plug-in delay compensation, DSP load, the loudness stream, the metronome, engine
preferences, how an audio region is read, and the live stream receiver. Installing and booting it (URLs, files,
boot order, `ensureReady`): setup.md. Offline renders: export.md.

Contents: One engine · The engine node · Stop, pause and reset · Plug-in delay compensation · DSP load ·
Live streams · Loudness · Metronome · Engine preferences · How an audio region is read

## One engine

- The WASM (Rust) engine is the SDK's only engine, live and offline. `WasmEngine` (`@opendaw/studio-core-wasm`):
  `install(urls)`, `ensureReady(context)`, `isReady()`, `probe(context)` (logs which step of a worklet start fails and resolves
  to a `WorkletProbe.Verdict`: `"options-lost"` when the worklet receives none of its `processorOptions`, else
  `"unknown"`; before the modules are loaded it only warns and resolves `"unknown"`), `recentUpdates()` (the last box-update ops sent to the
  engine: box types and field keys, no values, plus every sample request and its outcome — useful in a crash
  report). `urls.extraDevices` adds device modules the host ships itself, to the live and the offline engine.
  (.d.ts: @opendaw/studio-core-wasm/dist/WasmEngine.d.ts;
  upstream: packages/studio/core-wasm/src/WasmEngine.ts at the 0.1.9 tag)
- `install` registers an `EngineVariant` provider (the seam `studio-core` resolves when an engine node is
  CONSTRUCTED) and the offline worker. `EngineVariant.current()` has no fallback: an engine created before `install`
  throws "No engine installed …"; one created before `ensureReady` succeeded throws "WasmEngine.ensureReady must
  succeed before an engine boots". (upstream: packages/studio/core/src/EngineVariant.ts at the 0.1.9 tag)
- `ensureReady(context)` compiles the modules and calls `addModule` once, on the first context it sees; later
  contexts get `true` without the processor registered, so a second (or offline) `AudioContext` cannot host an
  engine. Render offline through `OfflineEngineRenderer` (export.md). (measured:
  https://github.com/naomiaro/opendaw-test/blob/main/debug/2026-07-15-wasm-ensure-ready-second-context/note.md)
- The engine is fed the project through a box-graph sync with a checksum round trip about once a second; a
  divergence is logged as "wasm engine checksum verification failed". An engine trap arrives as an `error` event
  on the engine node, which `startAudioWorklet(restart?)` handles (its optional `restart` callbacks reboot it).

## The engine node

- `project.startAudioWorklet()` creates the engine node, connects output 0 to `context.destination`, and returns the
  `EngineWorklet` (an `AudioWorkletNode`). It has two outputs: 0 = main mix, 1 = monitoring return (up to 16
  channels). A bare `node.connect(target)` takes output 0 (the Web Audio default); output 1 only when named.
- To tap or reroute the main mix, disconnect and reconnect the node yourself:
  ```ts
  const node = project.startAudioWorklet();
  const analyser = audioContext.createAnalyser();
  node.disconnect();
  node.connect(analyser, 0);
  analyser.connect(audioContext.destination);
  ```
  To measure in silence, route it through a node that outputs nothing instead of the destination.
- To replace the engine (e.g. a fresh meter, see Loudness): `project.engine.releaseWorklet()` then
  `project.startAudioWorklet()`. Without the release the second start throws "Already connected" (the live stream
  receiver belongs to one engine).
- `project.engine.worklet` is `Option<EngineWorklet>`; `assertWorklet()` throws "No worklet available".
- Verify audio by its OUTPUT SIGNAL (an analyser or a recorder on the node), never by `isPlaying` or UI state: the
  transport reports playing while the engine renders silence when nothing is routed or loaded.

## Stop, pause and reset

- `engine.stop()` while playing is a PAUSE: the position stays, device state (voices, delay and reverb tails) is
  kept, held notes end through note-offs.
- `engine.stop(true)`, or `stop()` while already stopped, is a RESET: after a faded quantum it rewinds to 0 and
  resets every device (voices, tails, detectors). Scriptable devices get `reset()` here too (and when
  disabled, or when their MIDI effect chain changes: instruments.md); a pause does not reset them.
  (upstream: packages/studio/core-wasm/src/processor.ts at the 0.1.9 tag, `#stop`)
- Every pause and stop clears the metronome's sounding clicks (a click cut inside its ~52 ms body — the default click is a 2 ms attack plus a 50 ms release — does not resume on
  the next play) and lifts every automation suspension. (upstream crate: crates/engine/src/lib.rs, metronome.rs)
- `engine.lockTransport()` returns a `TransportLock` (`play`, `stop(reset?)`, `setPosition`, `terminate`); while it
  is held every other transport call is ignored silently, and a second lock panics.

## Plug-in delay compensation

- A device that buffers reports its latency: Compressor / Maximizer with look-ahead (5 ms, 240 frames at 48 kHz;
  upstream crates: crates/stock-devices/device-compressor/src/lib.rs, device-maximizer/src/lib.rs at the 0.1.4
  tag), Fold oversampling, Autotune, a
  CLAP plug-in's `clap.latency`, a Werkstatt `// @latency`. The engine delays every other input at each junction
  (bus, aux return, composite sum, effects-stack dry path, sidechain) to the latest one, so a latent device does not
  shift its track against the mix.
- `engine.compensationLatency` (`ObservableValue<number>`, SECONDS) is how far the heard output lags the timeline.
  The metronome, take placement and MIDI output follow it; automation behind a latent device reads where its audio
  was rendered.
- Cap: 0.1 s per stage. A path that needs more stays unaligned and `engine.compensationExceeded` reads `true`. A
  change of compensation crossfades over 10 ms.
  (upstream crate: crates/engine-env/src/compensation.rs)
- `await engine.querySignalGraph()` (live engine) → `SignalGraph { sampleRate, maxCompensation, nodes: { id, label,
  owner, latency, arrival }[], edges: { source, target, data, delay }[] }` in frames. The offline worker answers an
  empty graph (`sampleRate` 0, no nodes).
  (upstream: packages/studio/core-wasm/src/offline-worker.ts at the 0.1.9 tag)
- Offline renders settle the compensation and trim it from the start (export.md). (measured:
  https://github.com/naomiaro/opendaw-test/blob/main/debug/2026-10-19-plugin-delay-compensation/note.md)

## DSP load

- Measuring perturbs the audio thread, so it is OFF by default: `preferences.settings.debug.dspLoadMeasurement`.
  While on, the engine node leases a high-resolution clock worker (a worker spinning `performance.now()` into shared
  memory, one core busy); with fewer than four hardware threads the lease is empty and the meter reads nothing.
- `engine.cpuLoad` (`ObservableValue<number>`) is already an integer percent of the block budget — the worst block
  of the last second, updated once a second, above 100 on an overrun. Do not multiply by 100. `project.engine` is a
  facade that re-subscribes to each new engine node, so a subscription to its `cpuLoad` survives a worklet restart
  (upstream: packages/studio/core/src/EngineFacade.ts at the 0.1.10 tag). `engine.perfBuffer` /
  `perfIndex` hold the per-block milliseconds.
- The DSP-load clock is a worker that writes epoch time into shared memory while any engine holds a lease; releasing
  the last lease and taking one again (preference off and on, `releaseWorklet()` then `startAudioWorklet()`) starts a
  new worker, and `cpuLoad` reads normally across it (measured:
  https://github.com/naomiaro/opendaw-test/blob/main/debug/2026-12-15-dsp-load-clock-restart/note.md). After a pause
  longer than about two seconds one of three runs read a single block about a second long (one `cpuLoad` update in the
  tens of thousands of percent): treat one absurd reading right after the measurement comes back on as noise (measured
  once: https://github.com/naomiaro/opendaw-test/blob/main/debug/2026-12-21-cpuload-stale-clock-after-long-off/note.md).
- With measurement on, 30 consecutive overrunning blocks put the engine to sleep (playback stops, a notice through
  `RuntimeNotifier.notify`) while the studio preference `engine["stop-playback-when-overloading"]` is true, its
  default. (upstream: packages/studio/core/src/EngineWorklet.ts, project/Project.ts `handleCpuOverload`)
- After that sleep `engine.isPlaying` reads `false` at once, then `true` again for one update about 13–15 ms later, then
  `false` from about 32 ms on (the late `true` is inferred to be a state already in flight, not traced), so a toggle wired as `isPlaying ? stop() : play()` plays on the next press; `play()`
  wakes the engine. (measured:
  https://github.com/naomiaro/opendaw-test/blob/main/debug/2026-12-18-engine-sleep-is-playing/note.md)
- Dropout counts come from the browser: `audioContext.playbackStats.underrunEvents` (Chromium only; feature-check
  it). The SDK's `BufferUnderrunDetector` (studio-core) has no public getter and writes nothing to the console;
  `Project` does not construct it — an app that does gets, while playing, a once-a-second poll that after ten
  rising readings in a row sleeps the engine and notifies "Audio dropout" (when `stop-playback-when-overloading` is
  true) (upstream: packages/studio/core/src/BufferUnderrunDetector.ts at the 0.1.9 tag).
```ts
project.engine.preferences.settings.debug.dspLoadMeasurement = true;
const sub = project.engine.cpuLoad.catchupAndSubscribe(obs => showPercent(obs.getValue()));
```

## Live streams

`project.liveStreamReceiver` (`LiveStreamReceiver`, `@opendaw/lib-fusion`) carries engine telemetry by box
`Address`: `subscribeFloat` / `subscribeInteger` (one value), `subscribeFloats` / `subscribeIntegers` (arrays),
`subscribeByteArray`. Each returns a `Subscription` — terminate it.
- The array is REUSED between packets: copy numbers out inside the callback.
- A packet written while nobody subscribed is not delivered; the first packet after subscribing is current.
- Packets arrive on animation frames; draw straight to a canvas or the DOM in the callback, no framework state per
  packet.
- Addresses: `EngineAddresses.PEAKS`, `SPECTRUM`, `SPECTRUM_LOW`, `WAVEFORM`, `STEREO`, `GONIO`, `LOUDNESS`, `HEAP`
  (`@opendaw/studio-adapters`); device streams on the device's address (Nano read heads at
  `adapter.positionsAddress`, Cubed's step at `adapter.address.append(0)`: instruments.md).
- Played notes: `new NoteStreamReceiver(project.liveStreamReceiver, audioUnitBox.address)` (`@opendaw/studio-adapters`)
  reads the notes a unit plays (regions, MIDI effects, live keys): `isNoteOn(pitch)`, `isAnyNoteOn()`, `subscribe`;
  `terminate()` it. `engine.subscribeNotes` is deprecated and never calls its observer (measured: 0 callbacks while a
  region played, this repo's `note-chance-loop-rolls-debug-demo.html`).

## Loudness

- `liveStreamReceiver.subscribeFloats(EngineAddresses.LOUDNESS, v => …)`: `v[0]` momentary, `v[1]` short-term,
  `v[2]` integrated (LUFS), `v[3]` loudness range (LU), `v[4]` true peak (dBTP, 4× oversampled). BS.1770 weighting
  at the running rate. (upstream: packages/studio/core-wasm/src/analysis-dsp.ts at the 0.1.9 tag)
- It measures the engine's main output WITHOUT the metronome (the analysis copy is taken before the click is added);
  the peak meter, spectrum, waveform, stereo and goniometer streams read the same copy. To meter the click, tap the
  node's output yourself.
- The meter runs only while `LOUDNESS` has a subscriber and resets when it gains its first one: integrated and range
  start over per subscription and accumulate across play and stop within it.
- Offline renders do not run it, and the class is not exported. (measured:
  https://github.com/naomiaro/opendaw-test/blob/main/debug/2026-10-02-loudness-meter/note.md)
```ts
const sub = project.liveStreamReceiver.subscribeFloats(EngineAddresses.LOUDNESS, values => {
  const [momentary, shortTerm, integrated, range, truePeak] = values; // copy out: the array is reused
  show({ momentary, shortTerm, integrated, range, truePeak });
});
```

## Metronome

- Live: `settings.metronome.enabled`, `gain` (dB, ≤ 0, default −6), `beatSubDivision` (1 = quarter, 2, 4, 8),
  `monophonic` (default true: a new click fades the sounding one over 5 ms). Clicks follow the signature track.
  Default sounds are synthesized 880 Hz (downbeat) / 440 Hz; `engine.loadClickSound(0 | 1, audioData)` replaces one
  (0 = downbeat), resampled from the sound's own rate. (upstream crate: crates/engine/src/metronome.rs)
- The click is mixed after the master analysis tap and does not appear in meters or loudness. It is delayed with the
  plug-in compensation.
- Offline: never from preferences — set it in the export configuration (export.md).
- Count-in length: `settings.recording.countInBars` (1–8), read when a recording starts (recording.md).

## Engine preferences

`project.engine.preferences` is a `Preferences<EngineSettings>` (`@opendaw/lib-fusion`); persistence across the
origin: setup.md. Paths and defaults:

| Path | Default | Notes |
|---|---|---|
| `metronome.enabled` / `gain` / `beatSubDivision` / `monophonic` | false / −6 / 1 / true | `EngineSettings.BeatSubDivisionOptions` |
| `playback.timestampEnabled` | true | stopping a recording returns to where playback started (else 0) |
| `playback.pauseOnLoopDisabled` | false | |
| `playback.truncateNotesAtRegionEnd` | false | |
| `debug.dspLoadMeasurement` | false | |
| `recording.countInBars` | 1 | `EngineSettings.RecordingCountInBars` |
| `recording.allowTakes` / `automationEnabled` | true / true | |
| `recording.olderTakeAction` / `olderTakeScope` | `"mute-region"` / `"previous-only"` | `OlderTakeActionOptions`, `OlderTakeScopeOptions` |
| `recording.inputLatency` | 0 | seconds, ≥ −1 (recording.md) |

(upstream: packages/studio/adapters/src/engine/EnginePreferencesSchema.ts at the 0.1.9 tag)
- Write by assignment: `preferences.settings.metronome.enabled = true` (no transaction; not a box field, no undo).
- Observe a path: `preferences.catchupAndSubscribe(value => …, "metronome", "enabled")` — the observer receives the
  VALUE itself, not an observable wrapper (unlike box fields).

## How an audio region is read

For a region without warp markers the engine reseats its read position only at a discontinuity (region entry,
loop wrap, transport jump):
`readFrame = (tempoMap.intervalToSeconds(cycle.rawStart, cycle.resultStart) + waveformOffset) × sourceSampleRate`
and from there reads forward at the native rate, frame after frame, with linear interpolation (the integer part of
the read position picks the frame). Within one loop cycle the read free-runs, locked to the output clock, so tempo
automation does not jitter it. With warp markers (pitch/time-stretch play modes) the warp map gives the source
seconds instead (time-pitch.md). A cycle entered past the region's start fades in over 5 ms; a region starting
with an offset fades in over the 20 ms declick (playback.md).
(upstream crate: crates/engine/src/audio_region_player.rs; measured offline at 44.1 kHz with a 48 kHz file: read
rate 1.0884354, no drift over 8 s, a mid-region entry and each loop wrap on the predicted frame within 0.06 frames —
the wrap reseats to the loop window's start, `loopOffset` only sets the phase on entry:
https://github.com/naomiaro/opendaw-test/blob/main/debug/2026-12-08-skill-claims/note.md)
