# Instruments Demos

SDK rules: `plugins/opendaw/skills/opendaw/references/instruments.md` (createInstrument and attachments, safe
parameter writes, integer parameters, note names; Nano parameters, voice / loop / play-mode / tail rules, read
heads, `queryLoadingComplete` on a failed sample, file-box swap and loader lifetime; Cubed pattern data,
operations, step and pattern-switch rules, randomize and ABL import (editor-internal, not exported), playhead
stream; Neon fields, Line Select and detune, envelope rate table, CZ SysEx tones and presets (editor-internal, not
exported)). Synced-LFO phase: `references/modulation.md`.
Two-commit pattern replace (`modify` + `append`): `references/core.md`. What follows is this repo's.

### Cubed demo
- Grid refresh: one `project.editing.subscribe(() => setVersion(v => v + 1))` in the parent + synchronous box reads
  during render covers every write path (step toggles, presets, randomize, rotate, JSON/ABL import, pattern
  switch) — no per-field subs. The grid renders the TARGET pattern at once (matches the studio editor) and reads
  all 64 steps with `currentPattern().step(i)` (`cubed/cubedDevice.ts`, the repo's view over the schema box's
  `patterns.N.steps.i` fields; pack / unpack, JSON, randomize and ABL parsing live in `cubed/cubedPatternData.ts`).
- The demo's Loop switch (`useTimelineLoop`, on at load) shows both wrap behaviours (cut short at a 4-bar loop wrap
  vs. cycling on its own length).
- Playhead: toggle DOM classes directly in the `subscribeIntegers` callback (no setState per packet).
- Note-cell drag: commit the FIRST change of a gesture with `editing.modify()` and every further change with
  `editing.append()` — one undo entry per drag. Clear the drag ref in `onPointerCancel`/`onLostPointerCapture` too,
  not just `onPointerUp` — a stale anchor makes later hovers transpose notes.
- `writeCurrentPattern` truncates >64-step input silently — the demo reports the applied count.
- `--mc-faint` is strokes-only (fails AA). Dim beyond-length cells with a darker ground (`--mc-bg`) + `--mc-label`
  text, NOT `opacity` on the live buttons — 0.35 over `--mc-text` blends to ≈2.6:1.
- Verified end-to-end 2026-08-26 (SDK 0.0.170): pattern plays on transport Play (master RMS 0.064/peak 0.52 via
  analyser tap), ABL fixture round-trips (pitch/gate/slide/accent/length), JSON export→apply round-trips, LFO on
  `cutoff.modulationTarget` sweeps (scope on `getControlledUnitValue()`).

### Nano demo
- Create with the sample attached (file box + instrument in ONE transaction); arm the unit's CaptureMidi AFTER
  that transaction or keys are silent.
- In-memory samples: the decoded `AudioBuffer` goes in the `localAudioBuffers` map passed to `initializeOpenDAW`,
  keyed by `UUID.toString(uuid)`, BEFORE the file box exists. Swap with `referSampleFile()` from
  `src/lib/sampleFiles.ts` (inside a transaction; deletes the old file box when the sampler was its only pointer)
  and watch the load with `watchSampleLoad()`; invalidate the waveform painter from its `onLoaded`.
- Gallery buffers STAY in `localAudioBuffers` for the page's lifetime (a reselected sample builds a new loader that
  asks again); only a dropped file's buffer is removed when its file box goes. Taking a buffer away while a load
  for it runs fails that load.
- After `queryLoadingComplete()` the page reads the loader state, or a failed first sample gives a page that looks
  ready and makes no sound.
- Play-mode fields (`polyphone`, `oneShot`, `fixedPitch`, `tail`, `panning`) are bound by the Play mode card and Pan
  slider and are part of `NanoParams`, so every preset carries them (`applyParams` writes all seventeen; the
  coverage test compares the preset's keys with the field names of the sampler's schema parameters,
  `SchemaParameters.describe(box)`). `applyParams` refuses a value that
  `parameter.valueMapping.clamp(value)` would change and throws, which aborts the transaction. The page's "Region"
  card (and the manual's "Waveform → Tail") means the sample's played part, not a timeline region. Playfield pads
  create their Nano with Tail on.
- **Play modes, measured** (`nano-play-modes-debug-demo.html`, offline renders of a 440 Hz sine, both page rates;
  rows and readers `src/lib/audit/nanoPlayModes.ts`, note `debug/2026-11-04-nano-play-modes/note.md`; no Tail row:
  it renders with Tail off): Mono 40 dB down 6.1 ms after the second note's onset, below −100 dB by 20 ms; a
  one-shot eighth sounds the whole 1 s sample, with the loop on the note-off stops it at 250.8 ms; fixed pitch:
  keys 60 and 67 both 440 Hz, 880 Hz with Octave +1; pan −1 silences the right, +0.5 leaves the left at half.
- **A tone reader's window must hold a whole number of periods of EVERY tone present.** `toneEnvelope`
  demodulates at one frequency and averages over its period; the period is a fractional frame count (100.23 at
  44.1 kHz), and rounding it to whole frames left the octave above at −47 dB, which the Mono rows then reported as
  "the level after the fade" (a review catch). The window's ends are interpolated instead, and a read at the HIGHER
  of two tones spans one period of the lower one. A relative figure (after − before) on silence is 0 dB: every
  judge needs an absolute floor on the level it compares.
- Live-read measurements: a held 220.5 Hz note moved to 441 Hz when Tune went to +1200 ct, one read head throughout
  and no gap. Reverse on a 200→2000 Hz sweep: start 1 / end 0 reads 1026 then 723 Hz (falling); start 0 / end 1
  reads 405 then 573 Hz (rising). At a 48 kHz context: 220.2 Hz, 440.4 Hz an octave up, pad 130.8 Hz, reversed
  sweep 960 → 676 Hz. A decaying 1.5 s pluck held past its end: loop on, RMS 0.008 at 2.5 s; loop off, RMS 0.
- `nanoMarkers.ts` mirrors the SDK's loop rules for drawing; `regionBounds` and `effectiveLoop` take the sample's
  frame count because "one frame" depends on it.
- **The empty-region message depends on modulation.** The markers show the STORED start; the engine reads the start
  with modulation added. With Start equal to End and the LFO on, held notes sounded on 5 of 6 tries (RMS
  0.08–0.10), so the page only claims silence while nothing modulates the start (`regionMessage` in
  `nanoMessages.ts`).
- LFO on Sample Start: measured, a "4 bars" LFO over the two-bar loop gave two alternating first read-head
  positions, 0.16 and 0.32. Every synced rate of one bar or less gives notes on bar lines the same start each time,
  so the demo defaults to "4 bars" (flat-until-first-Play caveat: `src/demos/modulation/CLAUDE.md`).
- Read-head overlay: the device broadcasts about 50 packets a second while idle; the demo also clears on a 150 ms
  stale timer and draws straight to a canvas. A three-note chord with a 0.8 s release shows 6 heads where the next
  chord starts.
- Integer parameters: `ParamSlider` takes `positions` (7 for octave, 128 for root key) and runs over whole-number
  positions; math in `src/lib/parameterSteps.ts` (without it, Octave stuck at 2, Root key stuck after one step).
- The on-screen `PianoKeyboard` prints the SDK's note names (60 = "C3").
- A themed Radix `Slider` does not forward `aria-label` to its thumb (the element with `role="slider"`). Use
  `ParamSlider`, or `useSliderThumbLabel()` for a raw Slider.

### Browser-testing gotchas (Nano page)
- The keyboard's first 21 `.pk-key` elements are the white keys from note 48 upward:
  index 0 = 48, 5 = 57, 7 = 60, 14 = 72. Scroll a key into view before a mouse gesture —
  a key below the fold receives nothing and measures RMS 0.
- The playhead overlay (`.nn-wave-overlay`) exposes `data-playheads` (count) and
  `data-positions` (shares of the sample, comma-separated).
- An `AnalyserNode` read reflects the PAST: with `fftSize` 16384 the buffer is 0.37 s
  long at 44.1 kHz, so a pitch read from its start describes audio from about 0.3 s earlier. Read a
  moving pitch at two points at least 0.4 s into the note.
- Autocorrelation pitch reads need the FIRST strong peak, not the best one: two periods
  score as high as one, and a 220 Hz note reads as 110 Hz.
- To measure at another sample rate, force it before the page loads: replace
  `window.AudioContext` in an init script with a subclass whose constructor passes
  `sampleRate`.
- A multi-file drop can be made in the page: fill a `DataTransfer` with `File`s and
  dispatch a `DragEvent("drop", { dataTransfer })` on `.mc-dropzone`. `setInputFiles`
  with several files fails on the single-file input.
- Two sliders share a parameter on this page (a waveform marker and a parameter slider).
  The markers are named "… marker"; match parameter sliders with `exact: true`.

### Neon demo
- Arm its CaptureMidi (resolved AFTER the creation transaction) or keys are silent.
- The demo dims whichever line card is out of the signal path for the current Line Select. Detune verified by
  spectrum: line "1" solo low-band ratio 0.012 vs "1+1'" detuned −4800 ct ratio 0.417.
- Envelope authoring: a stage's rate sets the time of a full 0..99 raw swing (the skill's rate table); a rate-35 DCA
  attack is within about 8 dB of full level at 2 s and reaches it at 2.51 s (measured, row 16 of
  `debug/2026-12-08-skill-claims/note.md`), so read "35 ≈ 2 s" as "nearly full", not as the swing time. Author DCA
  attack rates ≥ ~55 for click-playable patches — a mouse click holds a key ~150 ms, and a rate-35 attack reaches
  <1 % amplitude by release (reads as "keyboard doesn't work"). Decay rates ≥ ~70 collapse to an inaudible tick.
- `applyCzTone` (`neon/neonDevice.ts`; the CZ SysEx codec is `neon/czSysex.ts`) writes fractional cents to
  `detune` (note × 100 + fine × 100/60): round before splitting into the `st + ct` readout.

### Parameter panel ↔ box graph binding
- One `useNeonField(project, field, onExternalChange?)` hook per control:
  `catchupAndSubscribe` for reads, `editing.modify(() => field.setValue(v))` for writes.
  Preset applies flow back through the same subscriptions and snap every control.
- "Custom" patch-label detection: the subscription callback fires for BOTH user writes
  and preset applies — gate with a `suppressCustomRef` (set around `applyCzTone`)
  plus a `mountedRef` so the initial catch-up doesn't mark the patch Custom.

### Envelope visualizer
- This repo's `CanvasPainter` DEBOUNCES (repaints only after `requestUpdate()`), it does
  NOT repaint every frame. Drive invalidation with
  `project.editing.subscribe(() => painter.requestUpdate())` — one subscription catches
  preset applies and every parameter write — plus an effect on selector state.
  (Never call `editing.modify` inside that callback.)

### Browser-testing gotchas (Neon page)
- Radix `SegmentedControl.Item` renders its label TWICE (hidden duplicate reserves bold
  width) — `textContent.trim() === "2"` finds nothing; match with `.includes()` or click
  by coordinates.
- Radix Slider/Switch thumbs legitimately report `scrollWidth > clientWidth` (~24>12) in
  mobile overflow scans — filter them out; they're by-design overhang, not clipping.
- Playwright locator clicks AUTO-SCROLL the page — cached piano-key coordinates go stale
  after any `getByText(...).click()`, and a stale-coordinate "tap" can land on a Radix
  Select trigger, leaving its dropdown overlay open: every later click is swallowed and
  the page reads as "engine dead" (taps measure 0 RMS in every mode). Re-fetch
  `boundingBox()` immediately before each mouse gesture; if taps suddenly measure 0,
  screenshot FIRST and look for an open dropdown before debugging audio.

### Instrument contract audit
`instrument-contract-audit-debug-demo.html` checks one shared contract on every note-playing instrument (profiles in
`src/lib/audit/instrumentContractProfiles/`; run, rows and findings: `debug/2026-12-17-instrument-contract/note.md`,
standing sweep in the root CLAUDE.md). A new instrument gets a profile there, not a page of its own.
