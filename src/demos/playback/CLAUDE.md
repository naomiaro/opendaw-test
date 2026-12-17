# Playback Demos

SDK rules: read the opendaw skill first — `plugins/opendaw/skills/opendaw/references/playback.md` (Transport,
Loop area, Region geometry incl. `waveformOffset` vs `loopOffset` and the `AudioRegionBoxAdapter` /
`AudioFileBoxAdapter` surface, Fades and `FadingAdapter`, Cut/copy, How region edges sound, Overlapping
regions, Draw a waveform, Buses and groups) and `references/time-pitch.md` (play modes, `AudioContentModifier`
swaps, transients and the TimeStretch fallback, live controls and `engine.position`). This file keeps what is
specific to this repo.

### Loading and playing
- `loadTracksFromFiles` (`src/lib/trackLoading.ts`) awaits `engine.queryLoadingComplete()` before it returns;
  call it yourself only for recordings or hand-built tracks. Peaks can still be `None` then (measured here as a
  ~120 ms gap to the SamplePeaks worker): read `adapter.file.peaks` per paint, or wait on `sampleLoader` "loaded".
- `localAudioBuffers` must be passed to `initializeOpenDAW`: the sample manager's fetch callback reads that map,
  so create it BEFORE init and pass the same map to `loadTracksFromFiles`. Without it the provider throws
  `"Sample not found locally"` — this repo's provider deliberately hits no remote API.
  ```typescript
  const localAudioBuffers = new Map<string, AudioBuffer>();
  const { project, audioContext } = await initializeOpenDAW({ localAudioBuffers, bpm: 124 });
  const tracks = await loadTracksFromFiles(project, audioContext, files, localAudioBuffers);
  ```

### Regions in these demos
- `loopOffset` (PPQN) positions audio within regions in `RegionEditing.cut()`, `clip-fades-demo` and
  `comp-lanes-debug-demo`; `waveformOffset` (seconds) skips count-in audio at recording finalization and the
  Dark Ride lead-in. For drawing, the peaks frame range comes from both: `loopOffset` (converted to seconds) plus
  `waveformOffset` (skill: playback.md, Region geometry).
- Clip fades demo: fades only sound on regions trimmed to short clips (`position`, `duration`, `loopOffset`;
  `loopDuration` stays at the full audio length), set in the same transaction as the trim.
- `moveContentStart` for note / value regions: `src/demos/midi/CLAUDE.md`.
- Regions at the same position: the demos sort by label (`labelIndex(a) - labelIndex(b)`), labels set with
  `adapter.box.label.setValue("name")`.
- Peaks amplitude range: every call site uses `v0: -1.001, v1: 1.001` (the minimum that absorbs the Float16
  unpack). The studio's own code uses ±1.1 (`SlotUtils.ts`) or `±dbToGain(-gain)` (`studio/core/src/ui/renderer/audio.ts`);
  the demos want full canvas height, hence the tighter value.
- TimeStretch transients: `src/lib/transientDetection.ts` — `ensureTransientMarkers` throws when detection
  returns fewer than 2 positions, so a caller cannot end up with a silently unstretched region (measured
  fallback: `skill-claims-debug-demo.html?row=timestretch-no-transients`, `debug/2026-12-08-skill-claims/note.md`).
- Live cents / `playbackRate` / `transientPlayMode` controls need no `!isPlaying` gate: a live `playbackRate`
  write while playing left `engine.position` advancing monotonically (measured here, audited with the source).
  Post-swap `setPosition` is gated on `!isPlaying` in the time-pitch demo (`debug/2026-06-09-time-pitch-start-position-pop/note.md`).
  Chapter: `documentation/18-time-and-pitch.md`.

### Region edges, seams and crossfades (measurement history)
- Cut seams no longer pop (engine 20 ms self-crossfade) — don't recommend volume automation as a necessity.
  Multi-track volume-automation crossfades (`comp-lanes-debug-demo.tsx`, unlisted) remain the technique for a
  crossfade longer than 20 ms (musical comp transitions).
- `shared-source-double-process-debug-demo.html`'s seam scan (seam-Δ/pre-Δ = 1.00, all 4 cells) sees sample-step
  discontinuities, not the ~20 ms level dip; it is a no-regression check for openDAW#311 (fixed on the WASM engine), not proof of the
  self-crossfade summation (which rests on the upstream implementation and its tests).
- openDAW#312 (voice fade × clip fade): fixed; authored linear crossfades between distinct sources sum to
  −0.05 dB of the pure-Web-Audio target (was −1.21 dB). Regression page `pure-webaudio-target-debug-demo.html`.
  Both repro pages boot the WASM engine and scan offline through `src/lib/offlineScan.ts`.
- Fade-in on cut/copied regions applies: `fade-in-cut-region-debug-demo.html` (offline, self-classifying, 48 and
  44.1 kHz; `debug/2026-12-08-fade-in-cut-region/note.md`). The older contrary note dated from the TS engine.
- Non-overlapping fade-out + fade-in dips at the splice: `documentation/09-editing-fades-and-automation.md#advanced-region-splicing--comp-lanes`.
- Overlapping Musical regions on one lane are disallowed by design (confirmed by the maintainer 2026-05-21). The
  repair logs `Overlapping regions` → `Deleting 0 invalid boxes, trimming 1 overlapping regions`. A Seconds
  region's tail past the next region's start is cut and does not come back in a later gap. Overlap crossfades
  use one Tape track per region: `pure-webaudio-target-debug-demo.tsx`,
  `voice-fadein-clip-fadein-product-debug-demo.tsx`; full context and the sub-PPQN footgun:
  `debug/2026-05-19-project-copy-deletes-overlapping-regions/note.md`.

### Phase-correlate shifts: don't double-compensate source delay
When a phase-correlation result moves `loopOffset` to align two regions reading different `AudioBuffer`s, the
integer-sample shift is measured on the raw resampled buffers and already contains every delay between them
(including an authored offset in the original WAV that survives `decodeAudioData`'s resample). Set
`loopOffset = (seam − halfFade) + N / sampleRate` for the incoming region and nothing else; adding a
`sourceDelaySeconds` term double-counts it (measured −13.92 dB at the seam instead of ~−1.16 dB in
`pure-webaudio-target-debug-demo.tsx` until fixed).

### Mixer groups demo
Buses are built by hand with `AudioBusFactory.create` and units routed with `output.refer(bus.input)`, in the
creating transaction or a later one (regression test `src/lib/constructorPointerOrder.test.ts`). Deleting a bus
unit deletes its members (`src/lib/busIsGroup.test.ts`); no demo deletes a bus. Chapter:
`documentation/07-building-a-complete-app.md`, "The SDK's Own Group Buses".

### Mixer and routing audit
`mixer-routing-audit-debug-demo.html` (unlisted, offline, both page rates) renders one row per claim of the mixer
manuals and per solo / send rule of the engine's source, built on project copies with the same bus and send recipe as
the mixer groups demo (`AudioBusFactory.create`, `AuxSendBox.create`). Delay compensation is judged inside one render
(dry and latent paths panned apart), since every offline render is trimmed by the reported latency. Standing sweep in
root `CLAUDE.md`; note `debug/2026-12-16-mixer-routing/note.md`.

### Dark Ride audio
- BPM: 124 (`initializeOpenDAW({ bpm: 124 })`)
- Stems: `public/audio/DarkRide/01_Intro` through `07_EffectReturns` (.opus + .m4a)
- Full song ~235 s, ~117 bars at 124 BPM; every stem starts with silence (intro/buildup)
- Guitar: audible from bar 17+; Drums: full pattern from bar 25+ (sparse before)
- Skip silence with `regionBox.waveformOffset.setValue(seconds)`; the peaks frame range adds that offset to the converted `loopOffset`

### Demo UI rules
- GitHubCorner, BackLink, content and MoisesLogo all go *inside* `<Container>`, not as siblings
  (reference: `src/demos/playback/looping-demo.tsx`).
- Controls that trigger heavy async work (transient detection, mode switch, sample load) sit in a div keyed on
  the demo's `switching` state — `style={{ opacity: switching ? 0.5 : 1, pointerEvents: switching ? "none" : "auto" }}` —
  so rapid input does not silently bail through a re-entry guard. Reference: the Play Mode and Reference Pitch
  cards in `time-pitch-demo.tsx`.

## Reference Files
- Comp lanes debug demo (unlisted): `src/demos/playback/comp-lanes-debug-demo.tsx`
- Looping demo: `src/demos/playback/looping-demo.tsx`
- Clip looping demo: `src/demos/playback/clip-looping-demo.tsx`
- Clip fades demo: `src/demos/playback/clip-fades-demo.tsx`
- Track editing demo: `src/demos/playback/track-editing-demo.tsx`
- TimeBase demo: `src/demos/playback/timebase-demo.tsx`
- Mixer groups demo: `src/demos/playback/mixer-groups-demo.tsx`
- Mixer and routing audit (unlisted): `src/demos/playback/mixer-routing-audit-debug-demo.tsx`, rows in
  `src/lib/audit/mixerRoutingRows/`
- Drum scheduling demo: `src/demos/playback/drum-scheduling-demo.tsx`
- Time & pitch demo: `src/demos/playback/time-pitch-demo.tsx`
- Track loading: `src/lib/trackLoading.ts`
- Group track loading: `src/lib/groupTrackLoading.ts`
- Audio utilities: `src/lib/audioUtils.ts`
- Transient detection: `src/lib/transientDetection.ts`
