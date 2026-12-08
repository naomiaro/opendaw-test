# Engine Demos — OpenDAW SDK Reference

Demos about the audio engine backend itself (as opposed to musical content).

## WASM (Rust) engine — EngineVariant / WasmEngine

The WASM engine is the SDK's ONLY engine (the TypeScript engine was removed upstream in
SDK 0.0.161). `EngineVariant` is the injection seam — studio-core cannot import
studio-core-wasm (circular), so `WasmEngine.install` registers a provider and
`EngineWorklet` resolves it at **construction time**. `EngineVariant.current()` is
non-nullable: a missing provider is a boot error ("No engine installed"), not a fallback.

Wire it via the `WasmEngine` façade from `@opendaw/studio-core-wasm` (see `src/lib/wasmEngine.ts`):
- `WasmEngine.install({ processorUrl, offlineWorkerUrl, wasmUrl, extraDevices? })` — registers the EngineVariant
  provider AND the offline engine worker (`OfflineEngineRenderer.install(offlineWorkerUrl,
  {wasmUrl})`). `wasmUrl` is a base dir; `loadEngineModules` fetches `${wasmUrl}/wasm/engine.wasm`
  + `${wasmUrl}/wasm/plugins/device_*.wasm`. `extraDevices` (`{url, boxType}[]`, type `ExtraDevice`)
  adds device plugins served from elsewhere, to the realtime and the offline engine alike.
- `WasmEngine.ensureReady(ctx)` — `ctx.audioWorklet.addModule(processorUrl)` + compile; returns
  `false` when artifacts are missing. `initializeOpenDAW()` (`src/lib/projectSetup.ts`) calls
  `installWasmEngine()` then `ensureWasmReady(audioContext)` BEFORE the first
  `startAudioWorklet()` and THROWS if `ensureWasmReady` resolves false — there is no
  fallback engine anywhere.
- The full façade is `install` / `ensureReady` / `isReady` / `probe(ctx)` (after a failed engine
  start, runs `WorkletProbe` and logs which step of a worklet start fails on this machine; warns and
  returns when the modules are not loaded — read from the code,
  `packages/studio/core-wasm/src/WasmEngine.ts`), plus `recentUpdates()` (the last box
  update ops sent to the realtime engine — box types and field keys, no values — kept for trap
  reports; the provider also records every sample request and its outcome there through the
  variant's optional `recordSampleLoad`) — the old
  `setEnabled`/`isEnabled` localStorage flag (`opendaw-wasm-engine`) and `useForExports()`
  are gone from the SDK (nothing to toggle to).

**Serving the binaries:** the `.wasm` files ship in `@opendaw/studio-core-wasm/dist/wasm/` and are
served under `/wasm-engine` by the `wasm-engine-assets` (dev) / `wasm-engine-emit` (build) Vite
plugins — nothing binary is committed. `loadEngineModules` uses `fetch` + `WebAssembly.compile`,
so no `Content-Type` is required.

## Offline rendering with the WASM engine

`OfflineAudioContext` + `AudioWorklets.createFor(ctx)` + `createEngine(...)` breaks with
the WASM `EngineVariant` whenever ANY wasm engine booted earlier on another context:
`WasmEngine.ensureReady(ctx)` registers the processor module only on the FIRST context it
is ever called with (`if (modules.nonEmpty()) return true` — no `addModule` for later
contexts), so `createEngine` on a second context throws
`InvalidStateError: 'engine-wasm-processor' is not defined in AudioWorkletGlobalScope`
right after `ensureReady` returned `true`. A single first-boot wasm render on an
OfflineAudioContext DOES work (unreachable here — `initializeOpenDAW`'s live boot always
consumes the first-context registration). Repro: `wasm-ensure-ready-second-context-debug-demo.html`;
write-up: `debug/2026-07-15-wasm-ensure-ready-second-context/note.md`. The immune offline path is
`OfflineEngineRenderer` from `@opendaw/studio-core`, which runs the WASM offline
**worker** (self-loads the wasm artifacts) registered by `WasmEngine.install`'s
`offlineWorkerUrl`:

```typescript
const renderer = await OfflineEngineRenderer.create(project, Option.None, sampleRate);
try {
  renderer.setPosition(startPPQN);
  await renderer.play();            // starts transport + one queryLoadingComplete
  await renderer.waitForLoading();  // loops until samples are loaded
  const channels = await renderer.step(numSamples); // Float32Array[] slice
} finally { renderer.stop(); renderer.terminate(); }
```

`Option.None` for the export configuration = 1 stereo master stem. There is no
engine-selection (`variant`) parameter — the removed TS engine took the
`installVariant`/`installVariantPolicy`/`useForExports` machinery with it. Two more
contract facts: `renderer.render(config, start, end, progress)` does NOT stop at `end`
(worker loop runs to silence/`maxDurationSeconds`; `end` only drives progress) — use
`step(numSamples)` for exact ranges; and the renderer exposes NO engine-preferences
surface — the metronome travels in `ExportConfiguration.metronome` (openDAW#316; see
`src/lib/rangeExport.ts` and `src/demos/export/CLAUDE.md`).

Live WASM transport quirk (observed on the debug repro pages at 0.0.159): after
`engine.play()` the position can take 20–30 s+ to start advancing (occasionally not at all
until a re-play) while `isPlaying` flips true immediately. Offline renders don't depend on
the live transport — prefer them for measurements. Re-tested at 0.0.160 (2026-07-16): did
not reproduce — position advanced in ~3.3 s.

## Plug-in delay compensation

A device that buffers (Compressor / Maximizer look-ahead 240 frames at 48 kHz, Fold
oversampling, Autotune, a WebCLAP plug-in with `clap.latency`, a Werkstatt `// @latency`)
reports its latency and the engine delays every other input at each junction (bus, aux
return, composite sum, effects-stack dry path, sidechain) to the latest one — a device no
longer shifts its track against the mix. `engine.compensationLatency` (seconds) is the total
the heard output lags the timeline; the metronome, take placement and MIDI out follow it,
automation behind a latent device reads where its audio was rendered. Offline renders settle
and trim it, so an export starts aligned. `engine.querySignalGraph()` (live engine only; the
offline worker answers an empty graph) returns the processor graph with every latency and
compensation delay (`sampleRate`, `maxCompensation`; nodes: `id`, `label`, `owner`, `latency`,
`arrival`; edges: `source`, `target`, `data`, `delay`). Caps: 0.1 s per stage (a path that
needs more stays unaligned and is reported), a change crossfades over 10 ms.
Regression page: `plugin-delay-compensation-debug-demo.html` (every row lag 0).

## Performance reporting is itself a cost

DSP-load measurement runs in the audio thread and perturbs the load it measures, so it is
**off by default** (`settings.debug.dspLoadMeasurement`, schema default `false`). The
engine reads it live via a preference-path subscription, and `EngineWorklet` leases the
`HRClockWorker` for as long as it is on (a worker spinning `performance.now()` into a shared
float, one core busy; with fewer than four hardware threads the lease is empty and the meter
reads nothing). Read the
result from `project.engine.cpuLoad` (`ObservableValue<number>` — already an integer
percent of the block budget, above 100 on an overrun; do NOT multiply by 100; swap-safe on the facade) and
`project.engine.perfBuffer`. Dropout counts come from the **browser**: `audioContext.playbackStats.underrunEvents`
(Chromium-only — guard with a feature check); the SDK's `BufferUnderrunDetector` exposes no public
getter and logs nothing to the console.

## Programmatic Note Regions Need loopDuration (or they play silently)
A `NoteRegionBox` schedules its events within its loop window `[loopOffset, loopOffset+loopDuration]`.
If `loopDuration` is left at its default **0**, the engine schedules **zero notes** — the region
looks correct (events present, `hasCollection` true, on the right note track, output routed) but is
completely silent, and `region.iterateActiveNotesAt(pos)` yields nothing at every position. Setting
`box.duration` and the timeline `loopArea` is **not** enough; the timeline loop does not drive note
scheduling. Always set `box.loopOffset.setValue(0)` and `box.loopDuration.setValue(contentLenPPQN)`
when building a note region by hand. `project.api.createNoteRegion({ ..., loopOffset, loopDuration })`
writes both for you (`loopOffset` defaults to 0, `loopDuration` to `duration`). See
`patternContent.ts` step 3. NB: verify audio demos by measuring actual
output signal — an `isPlaying === true` transport and a disabled Play button do NOT prove sound.

## Metronome Clicks Are Cleared at pause / stop
`Metronome::process` (crates/engine/src/metronome.rs) runs only while the transport plays
and keeps its active clicks in a list; `Engine::pause` / `stop` / `stop_recording` clear
that list (`Metronome::clear`), so a click cut inside its 52 ms body (2 ms attack + 50 ms
release) does not resume at the next play. Regression test (self-classifying, control vs.
stale step, restart head ratio — both read 0.14, verdict FIXED):
`metronome-stale-click-debug-demo.html`; history of the defect in
`debug/2026-09-28-metronome-click-survives-pause/note.md` (openDAW#419, fixed). Measurement recipe reusable for any
"what does the engine output around a transport edge" question: `initializeOpenDAW`'s
`engineTap` + an AudioWorklet recorder posting quanta stamped with `currentTime`, sliced by
context time (`src/demos/engine/metronome-stale-click-debug-demo.tsx` `OutputRecorder`);
helpers in `src/lib/audit/clickHead.ts`.

## Loudness Stream (Live Only)
- `project.liveStreamReceiver.subscribeFloats(EngineAddresses.LOUDNESS, values => …)` delivers
  `[momentary, shortTerm, integrated]` in LUFS, `loudnessRange` in LU and the true peak in dBTP, measured
  on the engine's master analysis mix — the main stereo output WITHOUT the metronome (the engine
  copies the summed bus to `analysis_ptr` before it adds the click; the peak meter, spectrum,
  waveform, stereo and gonio taps read the same copy). A click never shows in a meter; a page
  that wants to meter its own click has to tap the output node itself. `EngineAddresses` comes
  from `@opendaw/studio-adapters`.
  The array is reused: copy the numbers out inside the callback.
- The receiver delivers no packet the processor wrote while nobody subscribed, so the first
  packet after subscribing is a reading. The harness still skips an all-zero packet that
  arrives before the first reading (`isLeadingUnfilled` in `src/lib/audit/loudnessTap.ts`);
  the SDK's receiver never sends that packet, and the skip is harmless.
- The meter runs only while the address has a subscriber, and it resets when the address
  gains its first subscriber: integrated and range start over per subscription, not per
  worklet. Across play and stop within one subscription they accumulate. The harness still
  restarts the worklet between cases (`freshMeter` in `loudnessSession.ts`:
  `project.engine.releaseWorklet()`, then `project.startAudioWorklet()`), which also empties
  it; the release frees the project's live stream receiver for the next worklet, and without
  it `startAudioWorklet()` throws "Already connected".
- The pre-filter is BS.1770's (the prototypes bilinear-transformed at the running rate), and
  the fifth value is a true peak in dBTP (the Annex 2 4× interpolator). The harness is the
  regression test for the weighting, the peak, the reset and the first packet
  (openDAW#426–#429): 28 of 28 rows pass at both rates, and a row that changes on a later
  release is the finding.
- The offline renderer does not run the meter and the package does not export the class, so a
  rendered file cannot be measured through the SDK's public surface.
- `startAudioWorklet()` connects the engine to the speakers. To measure in silence, disconnect
  it and route it through a node that outputs nothing (the harness's tap worklet).
- What the readings are for signals of known loudness, per SDK version:
  `debug/2026-10-02-loudness-meter/note.md`. Harness: `loudness-meter-audit-debug-demo.html`.

## Reference Files
- WASM wiring: `src/lib/wasmEngine.ts`
- Content builder: `src/demos/engine/patternContent.ts`
- Demo: `src/demos/engine/wasm-engine-demo.tsx`
