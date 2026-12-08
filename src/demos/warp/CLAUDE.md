# Warp Demos — Repo Map

SDK rules (play modes and their swaps, warp and transient markers, the engine's silence outside the warp
range, live controls, Signalsmith transient smear, tempo map and tempo events, conforming a tempo map to a
file, `loopArea`): `plugins/opendaw/skills/opendaw/references/time-pitch.md`. Below is what this repo adds.

### Beat Maps → SDK Machinery
- `.beats` parsing and beat-map math live in `src/lib/beats/` (pure, no SDK imports, vitest-covered).
  Demos only create boxes from the results — keep new beat-map math there, not in demo files.
- Warp anchors are engine-agnostic: `buildWarpAnchors()` output feeds AudioPitchStretchBox,
  AudioTimeStretchBox, and AudioSignalsmithBox identically — only the box type changes between
  varispeed, time-stretch, and signalsmith. Scenario builders: `applyVarispeed` /
  `applyTimeStretch` / `applySignalsmith` in `warpScenarios.ts` share one `applyWarpToGrid` body.
  `buildWarpAnchors` always adds lead-in and outro anchors (the engine plays silence outside the warp
  range); it leaves the outro out only when the file ends under half a pulse after the last beat, where
  it would share that beat's tick.
- The Signalsmith transpose control clamps ±24 st at the UI (the adapter does not).
- Transient detection for TimeStretch: `src/lib/transientDetection.ts` (writes TransientMarkerBoxes onto
  the AudioFileBox). Reader-facing version of "the SDK never derives warp markers": warp overview
  `#two-kinds-of-markers`.

### Signalsmith Transient Placement
- Never read one transient's position off a Signalsmith render as a timing figure; use many and a median,
  or `stretch-placement-debug-demo.html` (`debug/2026-11-23-stretch-grid-placement/note.md`).

### Tempo-Event Density
- Use `barsToTempoEvents()` (per-downbeat, ~130 events, ~110-160 ms) for tempo-track conforms.
  `beatsToTempoEvents()` (per-beat, 510 events: 594 ms create / 743 ms delete, ~1.2 / ~1.5 ms per box)
  is the exact reference conversion — use it only for precomputed/static projects, never behind a UI toggle.
- The pickup rule (two lead-in tempo events) was found on Otherside: one constant lead-in BPM put the
  audio 90 ms off the grid, and per-bar residual readouts that compared the tempo map with itself did
  not catch it. Verify `tempoMap.ppqnToSeconds(firstBeatTick) === clipStartSeconds(markers)`.

### Demo UI
- Set `loopArea.to` to the full timeline length in setup AND in every mode-switch transaction that
  changes the timeline length.
- `pointer-events: none` on a wrapper div is mouse-only and blocks ALL descendants (children
  cannot re-enable). Disabled-state wrappers for sibling controls with different conditions must
  be siblings, and keyboard activation (Tab + Enter fires onValueChange) needs an explicit
  state guard in the handler.
- Post-swap `setPosition` is a convenience reposition for the stopped state only — gate it on
  `!isPlaying` (`debug/2026-06-09-time-pitch-start-position-pop/note.md`, playback CLAUDE.md).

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
