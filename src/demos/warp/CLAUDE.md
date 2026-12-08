# Warp Demos — OpenDAW SDK Reference

### Beat Maps → SDK Machinery
- `.beats` parsing and beat-map math live in `src/lib/beats/` (pure, no SDK imports, vitest-covered).
  Demos only create boxes from the results — keep new beat-map math there, not in demo files.
- Warp anchors are engine-agnostic: `buildWarpAnchors()` output feeds AudioPitchStretchBox,
  AudioTimeStretchBox, and AudioSignalsmithBox identically — only the box type changes between
  varispeed, time-stretch, and signalsmith. Scenario builders: `applyVarispeed` /
  `applyTimeStretch` / `applySignalsmith` in `warpScenarios.ts` share one `applyWarpToGrid` body.
- `AudioSignalsmithBoxAdapter.cents` = `transpose * 100`, NO clamp (unlike
  `AudioTimeStretchBoxAdapter.cents` which clamps rate to [0.5, 2.0] = ±1200 cents) — clamp
  ±24 st at the UI. Signalsmith needs no transient markers; TimeStretch silences below 2.
- Signalsmith `transpose` is a safe LIVE control during playback (verified: write via adapter
  mid-playback → engine.position stays monotonic, no reset; spectral centroid shifts within
  ~1 s — 400→901 Hz measured for 0→+12 st). No `!isPlaying` gate needed on transpose writes.
- ~513 WarpMarkerBox creations in one `editing.modify()` are fine. WarpMarkerBox.owner is a
  mandatory pointer — deleting the stretch box cascades to its markers; repeated mode toggles
  do not accumulate boxes.
- A transaction that ENDS with two warp markers of one play-mode box at the same `position`
  panics on commit ("Warp markers at the same position …", the `WarpMarkerGuard` every `Project`
  installs); coinciding positions in between are fine, so a shift of many markers needs no
  ordering. Project migration drops duplicates on all three play-mode boxes (Signalsmith included).
- The SDK never DERIVES warp markers from audio. Its only audio analysis is
  `Workers.Transients.detect()` (returns positions; caller writes TransientMarkerBoxes
  onto the AudioFileBox — see `src/lib/transientDetection.ts`). SDK-created warp markers
  are only trivial endpoint defaults (`AudioContentHelpers.addDefaultWarpMarkers`) or
  migration copies; beat-aligned markers always come from the beat map. Engine bails
  below TWO transient markers, not one. Reader-facing version: warp overview
  `#two-kinds-of-markers`.

### Where Signalsmith Puts a Transient
- A Signalsmith region with an identity warp map and transpose 0 puts a burst on its frame, with the source's
  width and level (measured on those three figures, not by a sample-for-sample difference).
- With a stretch or a transpose there is no constant offset, but a short event is spread across the stretcher's
  4096-frame block (one every 1024 frames, at any sample rate): a 2 ms burst comes out up to 32 ms wide (RMS), its
  centre up to 18 ms from the warp map, its peak down to about a tenth of the source's. Never read one transient's
  position off a Signalsmith render as a timing figure; use many and a median, or
  `stretch-placement-debug-demo.html` (`debug/2026-11-23-stretch-grid-placement/note.md`).
- Varispeed keeps a burst a burst (same centre, width scaled by the stretch).

### Tempo-Event Density Limit
- Box creation in `editing.modify()` costs ~1.2 ms/box, deletion ~1.5 ms/box. 510 tempo events
  in one transaction = 594 ms create / 743 ms delete — too slow for an interactive toggle.
- Use `barsToTempoEvents()` (per-downbeat, ~130 events, ~110-160 ms) for tempo-track conforms.
  `beatsToTempoEvents()` (per-beat) is the exact reference conversion — use it only for
  precomputed/static projects, never behind a UI toggle.
- A pickup needs TWO lead-in tempo events (tick-0 audio-start anchor + pickup-span event at
  firstBeatTick). One constant lead-in BPM cannot anchor both the audio start and the first
  downbeat — the audio plays offset from the grid (90 ms for Otherside) and per-bar residual
  readouts that compare the tempo map against itself will NOT catch it. Verify audio placement
  against `tempoMap.ppqnToSeconds(firstBeatTick) === clipStartSeconds(markers)`.

### Grid-Follows-File Regions
- Keep the region `TimeBase.Seconds` — a Musical region stretches under the conformed tempo
  map, silently defeating the raw-audio comparison.
- `region.waveformOffset.setValue(s0)` trims the file's pre-beat lead-in (raw seconds shift on
  the engine read position) without touching loopOffset.
- `timelineBox.loopArea` is PPQN — a loop end set in ticks stays musically aligned under both
  rigid and conformed tempo maps.

### Demo UI
- Default `loopArea.to` is 15360 PPQN — set it to the full timeline length in setup AND in every
  mode-switch transaction that changes the timeline length (warped tick end ≠ raw seconds end).
- `pointer-events: none` on a wrapper div is mouse-only and blocks ALL descendants (children
  cannot re-enable). Disabled-state wrappers for sibling controls with different conditions must
  be siblings, and keyboard activation (Tab + Enter fires onValueChange) needs an explicit
  state guard in the handler.
- `transientPlayMode` AND `playbackRate` are read live per render block (the engine's
  time-stretch sequencer — Rust `TimeStretchSequencer`, upstream
  `crates/engine/src/time_stretch.rs`; originally audited at core 0.0.152) — neither
  resets engine.position; both are safe live controls during playback.
- Post-swap `setPosition` (after a full mode-swap transaction) is a convenience
  reposition for the stopped state only — gate it on `!isPlaying`. Mode swaps do not
  reset engine.position; calling setPosition mid-playback causes the jump, not the swap.
  See `debug/2026-06-09-time-pitch-start-position-pop/note.md` and playback CLAUDE.md.
- TimeStretch with FEWER THAN 2 transient markers skips the granular path and plays
  through the plain reader, unstretched — not silence (read from the code,
  `crates/engine/src/audio_region_player.rs`, guard `region.transients.len() >= 2`; measured:
  `skill-claims-debug-demo.html?row=timestretch-no-transients` renders bit-identical to NoStretch and ignores
  `playbackRate`, `debug/2026-12-08-skill-claims/note.md`). `AudioContentModifier.toTimeStretch` detects transients when the file has none.
- Outside the warp-marker range `[first.position, last.position)` the engine plays
  silence — PitchStretch evicts its voice with a 20 ms fade; TimeStretch stops
  rendering outright. No extrapolation: the engine gates out-of-range blocks before
  the mapping's endpoint clamp (internals ch08) is consulted. Lead-in and outro
  anchors are required, and the range is half-open: the last marker's tick is
  already outside. `buildWarpAnchors` leaves the outro out only when the file ends
  under half a pulse after the last beat, where it would share that beat's tick.
- Before the first tempo event, the FIRST event's value back-extends;
  `timelineBox.bpm` applies only when the tempo collection is empty.

### Audio Verification (audio-verify skill)
- Run `/audio-verify` after changes to the beat math, warp scenarios, or engine behavior —
  it renders all seven scenarios offline and asserts beat alignment numerically. Thresholds
  and the full workflow live in `.claude/skills/audio-verify/SKILL.md`.
- Full-song offline render ≈ 15–30 s (much faster than realtime). One render fits in
  ~99 MB float32 WAV at 48 kHz.
- Onset-median floor on rendered audio is ~30–40 ms; nearest-distance misalignment
  saturates at half the beat period (~244 ms at 123 BPM). Pick analysis windows that are
  musically dense (tracker stability ≥ 0.8) and away from file-vs-grid divergence
  zero-crossings — the drift is non-monotonic and re-converges where the song crosses
  its average tempo.
- Beat trackers follow the music's pulse, not metronome clicks mixed into a render —
  assert click alignment against the click list explicitly, never via "union fits better".

## Reference Files
- Beat math: `src/lib/beats/beatMapConversions.ts` (anchors, tempo events, integration invariant tests)
- Expected verify times: `src/lib/beats/expectedTimes.ts`; comparison: `scripts/compare-beats.py`
- Scenario builders: `src/demos/warp/lib/warpScenarios.ts` (shared by demos + verify harness)
- Shared setup: `src/demos/warp/lib/setupWarpDemo.ts`; waveform: `src/demos/warp/lib/WarpWaveform.tsx`
- Source tutorial: warp-markers repo (chapters 07-09 + in-the-wild appendix), local checkout path in `.claude/local.md` if present
