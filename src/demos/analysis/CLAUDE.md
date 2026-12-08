# Analysis Demos — Repo Notes

SDK rules: `plugins/opendaw/skills/opendaw/references/analysis.md` — wiring `WasmBpmDetector`, serving
`stretch_wasm.wasm`, `AudioData` input, `Option` result (`None` is a first-class answer), the one-call progress,
the algorithm's limits (first 60 s, one number, period only, 70–200 BPM, bar snap on the full duration — never
slice), and using a detected tempo (bpm in its own transaction first, metronome + loop to verify by ear, what a
unit delete leaves behind).

## How this repo wires it
- URL: `new WasmBpmDetector("/wasm-engine/wasm/stretch_wasm.wasm")` — the repo's `wasm-engine-assets` Vite plugin
  serves the whole `@opendaw/studio-core-wasm/dist/wasm/` folder under `/wasm-engine/wasm/`. `Workers.install` is
  already done by `initializeOpenDAW`.
- `AudioBuffer` → `AudioData`: `audioBufferToAudioData()` from `src/lib/audioUtils.ts`.
- Metronome verification in the demo: Tape instrument + `AudioFileBox` + `AudioRegionBox` created exactly as
  `loadTracksFromFiles` does; on replace, `audioUnitBox.delete()` cascades to the track lane and region, the
  `AudioFileBox` and `ValueEventCollectionBox` are deleted explicitly, and the `localAudioBuffers` map entry is
  dropped.

## Reference Files
- BPM detect demo: `src/demos/analysis/bpm-detect-demo.tsx`
- AudioBuffer → AudioData conversion: `src/lib/audioUtils.ts` (`audioBufferToAudioData`)
- Transient detection (same worker family): `src/lib/transientDetection.ts`
