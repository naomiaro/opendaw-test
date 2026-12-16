# Effects Demos

SDK rules: `plugins/opendaw/skills/opendaw/references/effects.md` (inserting, ordering and removing effects, the
`EffectBox` union, stock-device parameter ranges, Convolver IR swap/remove, `ScriptCompiler` and the script
declarations and runtime contract for Werkstatt / Spielwerk / Apparat, Modular, MIDI effects, Zeitgeist, live
meters); Apparat creation and `reset()` rules in `references/instruments.md` (Apparat); parameter mappings in
`references/automation.md`; `WavFile` (`@opendaw/lib-dsp`) in `references/export.md`. What follows is this repo's.

### Inserting effects here
- Reach the chain through the adapter layer: `audioEffectsFieldOf(project, audioUnitBox)` /
  `midiEffectsFieldOf(...)` from `src/lib/adapterUtils.ts`, resolved OUTSIDE `editing.modify()`, passed to
  `project.api.insertEffect(field, factory, insertIndex?)`. Never write `box.index` yourself.
- Scriptable devices: insert in one transaction, then `await compiler.compile(audioContext, project.editing, box,
  code)` outside it. Scripts live in `src/lib/werkstattScripts.ts` and `src/lib/apparatScripts.ts`.
- Recompiling keeps a parameter's box and value only when its `@param` line is unchanged since this page last
  compiled or loaded that box (measured: `skill-claims-debug-demo.html?row=script-recompile-params`,
  `debug/2026-12-08-skill-claims/note.md`).
- Apparat `reset()` runs on a MIDI-effect-chain change, not on an audio-effect insert (measured:
  `skill-claims-debug-demo.html?row=apparat-reset-on-chain`, same note).
- The stock audio effects' manual claims (ten devices, 197 rows: levels, ranges, echo times, grids, harmonics) are
  checked offline by the unlisted `audio-effect-semantics-audit-debug-demo.html` (standing sweep in root CLAUDE.md);
  the four rows that read not OK, each a finding (the Gate's Threshold and Attack ranges, Fold's oversampling
  description, the Delay's Wet level), the manual-only Crusher level counts and every `reported` figure (pan laws,
  the Maximizer's fixed makeup, the Gate's default floor) in
  `debug/2026-12-16-audio-effect-semantics/note.md`.

### Convolver demo (`convolver-demo.tsx`)
- IRs are synthesized in `src/lib/impulseResponses.ts` and served through `localAudioBuffers` under their UUID,
  registered BEFORE the `AudioFileBox` is created or referred.
- Swap mirrors the SDK's replace path (`refer(newFile)`, then delete the old file box if it has no other pointer);
  Remove is `filePointer.defer()` + delete the orphan, so the DEVICE stays with an empty slot (verified: no IR =
  dry path only, output tail exactly 0 after stop).
- Per-page-load UUIDs per gallery IR (memoized `UUID.generate()`, not derived from the slug) let re-selection
  reuse the cached sample loader within a session.
- Check the loader's terminal state (`project.sampleManager.getOrCreate(uuid).state`, "error" carries
  `state.reason`) — a failed fetch otherwise plays dry while the UI shows the IR as loaded. Warn when an IR
  exceeds `MAX_IR_FRAMES` (`convolverContent.ts`: the SDK no longer exports the cap; the value is the
  engine's `MAX_IR_FRAMES` in openDAW `crates/dsp/src/convolution.rs`, 770 048 frames).
- `normalize` / `reverse` are plain BooleanFields; each toggle retransforms the IR and the engine crossfades to the
  new tail without a dropout (as observed here; the crate's transform is time-distributed).
- `preDelay` is written through its parameter, `SchemaParameters.knob(adapter.parameters, "preDelay")`, with
  `setUnitValue()` for a slider position (the raw field is seconds; `setValue(250)`
  would store 250 s unclamped).
- Gain staging: wet −3 dB sums ON TOP of dry 0 dB — full-scale sources clip the master (measured peak 1.11); the
  demo gives source channels ~−6 dB headroom.
- Verified via output-analyser tap: hall IR tail rings ~2.5 s after Stop, the 0.45 s room IR is dead by 600 ms —
  the decay envelope tracks the loaded IR.

### FX Containers demo (`fx-containers-demo.tsx`)
- Five sections, one container each, one Tape per section (`SECTIONS` and `buildRecipe` in
  `src/lib/fxContainerRecipes.ts`): FX Bundler on Guitar30 (Crusher → Delay → Reverb, a "Space" macro on three
  parameters, the Crusher's mix reversed), FX Composite on the Dark Ride drums (a clean layer beside a hard
  Compressor), Frequency Split on Otherside (three bands, a Crusher at 6 bits on Mid), Mid/Side on PianoSynth30 (Side
  +3 dB with a 150 Hz low cut), Stereo Split on Vocals30 (a Delay per side at different times). The selected tab's
  unit is soloed (one transaction over all five); Bypass A/B flips the container's `enabledField`. The loop covers
  the shortest source (30 s), so every section plays through it.
- Components in `fxContainers/`: `ContainerDevice` (a row per cell: chips, peak meter, gain / pan / mute / solo,
  Add effect, `+ layer` on the FX Composite only), `EffectSidePanel` (the selected device's parameters, "Map to
  macro" inside a bundler; pass a stable `onGone`, the page clears its selection on it), `BundlerMacroList`,
  `SplitSpectrum` (spectrum, crossover lines, 2 / 3 / 4 bands). Layers and bands go through `project.api`
  (`createAudioCompositeLayer`, `deleteAudioCompositeLayer`, `setFrequencySplitBandCount`; skill `references/effects.md`,
  Containers). The Frequency Split recipe trims the factory's four bands to three with a direct `delete()` of the
  highest cell: `deleteAudioCompositeLayer` refuses a split's cell, and the band-count call cannot see a split created in
  the same transaction (read from `ProjectApi.ts`, not pinned by a test). Helpers: `src/lib/fxContainers.ts` (`clampCrossoverUnit` with `FrequencySplitBoxAdapter.CROSSOVER_GAP`,
  `insertEffectAt`), `src/lib/fxBundlerMacros.ts` (macro rows, Min/Max as offsets). The macro list prints and parses
  each end through the parameter's `stringMapping`, as the parameter prints itself (a feedback of 0.3 shows "30 %").
  Node and jsdom tests beside each; fixture `src/lib/testing/fxContainerFixture.ts`.
- Tuned by output signal (engine-output tap, Playwright Chrome, 48 kHz, 2026-12-15; figures in the debug note below):
  the Crusher's defaults (crush 0, 16 bits) are clean, so a recipe that leaves them changes nothing; Otherside is
  close to mono (Side about 35 dB under Mid), so Mid/Side uses PianoSynth30. A mono `AnalyserNode` cannot see a
  Side change: measure Mid/Side and Stereo Split with a channel splitter (M = (L+R)/2, S = (L−R)/2).
- Each section's unit carries a headroom trim (`HEADROOM_DB` in `src/lib/fxContainerRecipes.ts`, the unit's `volume`
  in dB: Frequency Split −10, Mid/Side −5, Stereo Split −9, the Bundler and Composite 0) so the engine output's sample
  peak stays under −1 dBFS on every tab with the container on and bypassed. The master Maximizer as created has
  look-ahead off, which does not clamp and lets onsets through for about 5 ms
  (`debug/2026-12-15-master-maximizer-overs/note.md`, skill `references/export.md`); the demo keeps it as created and
  trims the unit instead. The Maximizer is not linear, so a trim lowers the peak by less than its size: re-measure
  every tab at the engine output over a full loop after changing one (figures in
  `debug/2026-12-15-fx-containers/note.md`).
- What the SDK lacks for these (no call adds a composite cell or sets a band count, crossover order is not
  enforced, the macro's effective value is engine-side) and the manuals' claims measured offline:
  `debug/2026-12-15-fx-containers/note.md`. Two unlisted pages: `fx-containers-audit-debug-demo.html` (the standing
  offline check, root CLAUDE.md) and `fx-late-insert-debug-demo.html` (an effect inserted into a cell while playing
  is heard; run once).
- The audit's expectations are the five device manuals' claims, so it has no register to accept and no table
  script; each claim is a row, judged against the same render without the container, a positive control
  (`control-differs`) must read `differs`, and every audit render removes the master Maximizer (the demo keeps it).
  A row that differs is a candidate for `/sdk-issue`. The demo does not wait for a fix: a recipe a filed finding
  touches gets a short visible note naming the issue; only a defect that defeats a recipe's point (an insert after
  load never heard) moves that recipe's editing back to build-at-load.
- Scope: the audio containers only (no MIDI FX Bundler), no nested bundlers, no drag-and-drop between cells, no
  presets. The macro list draws no effective-value tick (the effective value is engine-side; a tick would be an
  estimate) and its Min / Max take typed values and arrow keys, not a pointer drag. The side panel labels a nested
  parameter by its group when its name does not already say it ("High Pass · Enabled", `src/lib/parameterLabel.ts`).

### Apparat demo
- `src/demos/effects/apparat-demo.tsx`, scripts in `src/lib/apparatScripts.ts`, deep dive in
  `documentation/20-apparat.md`.

## Reference Files
- Effects demo: `src/demos/effects/effects-demo.tsx`
- Convolver demo: `src/demos/effects/convolver-demo.tsx` (content: `convolverContent.ts`,
  IR synthesis: `src/lib/impulseResponses.ts`)
- Werkstatt demo: `src/demos/effects/werkstatt-demo.tsx`
- Apparat demo: `src/demos/effects/apparat-demo.tsx`
- FX Containers demo: `src/demos/effects/fx-containers-demo.tsx` (components `src/demos/effects/fxContainers/`,
  recipes `src/lib/fxContainerRecipes.ts`)
- Effect hook: `src/hooks/useDynamicEffect.ts`
- Effect chain hook: `src/hooks/useEffectChain.ts`
- Effect presets: `src/lib/effectPresets.ts`
- Werkstatt DSP scripts: `src/lib/werkstattScripts.ts`
- Apparat DSP scripts: `src/lib/apparatScripts.ts`
- Effects docs: `documentation/11-effects.md`, `documentation/20-apparat.md`
