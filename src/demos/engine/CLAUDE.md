# Engine Demos — Repo Notes

Demos about the audio engine backend itself (as opposed to musical content).

SDK rules: `plugins/opendaw/skills/opendaw/references/engine.md` (one engine and `WasmEngine`, the engine node,
stop / pause / reset, plug-in delay compensation and `querySignalGraph`, DSP load, live streams, loudness,
metronome), `references/setup.md` (install URLs, `wasmUrl` layout, boot order, `ensureReady`),
`references/export.md` (offline rendering through `OfflineEngineRenderer`, never a second or offline
`AudioContext`), `references/midi.md` ("Build note regions in code": a hand-built `NoteRegionBox` needs
`loopDuration` or it plays nothing).

## WASM engine wiring in this repo
- `src/lib/wasmEngine.ts` wraps the `WasmEngine` façade. `initializeOpenDAW()` (`src/lib/projectSetup.ts`) awaits
  `SdkAssets.install()` (which installs the workers, the engine and the stock plugins' catalogue), then calls
  `ensureWasmReady(audioContext)` BEFORE the first `startAudioWorklet()` and THROWS if it resolves false — there is no fallback engine anywhere (the old `opendaw-wasm-engine` localStorage flag,
  `setEnabled` / `useForExports` and `installVariant` are gone from the SDK).
- Serving the binaries: the SDK's Vite plugin `openDAW()` (`@opendaw/studio-sdk/vite`, in `vite.config.ts`) serves
  the runtime files under `/opendaw` in dev and emits them into the build: the `.wasm` files of
  `@opendaw/studio-core-wasm/dist/wasm/` land under `/opendaw/engine/wasm/` (`engine.wasm`, `stretch_wasm.wasm`,
  the host device modules under `plugins/`), the stock plugins under `/opendaw/plugins/` — nothing binary is committed.
  `loadEngineModules` uses `fetch` + `WebAssembly.compile`, so no `Content-Type` is required.
- The second-context `ensureReady` trap: repro `wasm-ensure-ready-second-context-debug-demo.html`, write-up
  `debug/2026-07-15-wasm-ensure-ready-second-context/note.md`. A first-boot wasm render on an
  `OfflineAudioContext` would work but is unreachable here: `initializeOpenDAW`'s live boot always takes the
  first-context registration. Offline renders: `src/lib/rangeExport.ts`, `src/demos/export/CLAUDE.md`.
- Live transport quirk observed on the debug repro pages at 0.0.159 (position taking 20–30 s+ to advance after
  `engine.play()` while `isPlaying` flipped at once) did not reproduce at 0.0.160 (2026-07-16, ~3.3 s). Offline
  renders do not depend on the live transport — prefer them for measurements.

## Regression pages and measurement recipes
- Plug-in delay compensation: `plugin-delay-compensation-debug-demo.html` (every row lag 0). It compares SEPARATE
  offline renders, and the offline worker trims the reported latency from each render's start, so it guards that a
  device's reported latency equals its real delay (the look-ahead Compressor and Maximizer), not junction alignment.
  Junction alignment across routing is the mixer routing audit's `pdc-*` rows, read inside one render
  (`debug/2026-12-16-mixer-routing/note.md`).
- Metronome clicks cleared at pause / stop (openDAW#419, fixed): `metronome-stale-click-debug-demo.html`
  (self-classifying: control vs. stale step, restart head ratio — both read 0.14, verdict FIXED); history in
  `debug/2026-09-28-metronome-click-survives-pause/note.md`. Recipe reusable for any "what does the engine output
  around a transport edge" question: `initializeOpenDAW`'s `engineTap` + an AudioWorklet recorder posting quanta
  stamped with `currentTime`, sliced by context time (`OutputRecorder` in
  `src/demos/engine/metronome-stale-click-debug-demo.tsx`); helpers in `src/lib/audit/clickHead.ts`.
- Note regions built by hand: `patternContent.ts` step 3 sets `loopOffset` / `loopDuration` (setting `box.duration`
  and the timeline `loopArea` is not enough: the timeline loop does not drive note scheduling). Verify audio demos by
  the output signal, never by `isPlaying` or a disabled Play button.

## Loudness harness (`loudness-meter-audit-debug-demo.html`)
- The harness skips an all-zero packet that arrives before the first reading (`isLeadingUnfilled` in
  `src/lib/audit/loudnessTap.ts`); the SDK's receiver never sends that packet, and the skip is harmless.
- It restarts the worklet between cases (`freshMeter` in `loudnessSession.ts`: `project.engine.releaseWorklet()`,
  then `project.startAudioWorklet()`), and measures in silence by routing the engine through its tap worklet.
- It is the regression test for the weighting, the true peak, the reset and the first packet (openDAW#426–#429):
  28 of 28 rows pass at both rates; a row that changes on a later release is the finding. Readings for signals of
  known loudness, per SDK version: `debug/2026-10-02-loudness-meter/note.md`.

## Reference Files
- WASM wiring: `src/lib/wasmEngine.ts`
- Content builder: `src/demos/engine/patternContent.ts`
- Demo: `src/demos/engine/wasm-engine-demo.tsx`
