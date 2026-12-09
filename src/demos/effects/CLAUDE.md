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

### Apparat demo
- `src/demos/effects/apparat-demo.tsx`, scripts in `src/lib/apparatScripts.ts`, deep dive in
  `documentation/20-apparat.md`.

## Reference Files
- Effects demo: `src/demos/effects/effects-demo.tsx`
- Convolver demo: `src/demos/effects/convolver-demo.tsx` (content: `convolverContent.ts`,
  IR synthesis: `src/lib/impulseResponses.ts`)
- Werkstatt demo: `src/demos/effects/werkstatt-demo.tsx`
- Apparat demo: `src/demos/effects/apparat-demo.tsx`
- Effect hook: `src/hooks/useDynamicEffect.ts`
- Effect chain hook: `src/hooks/useEffectChain.ts`
- Effect presets: `src/lib/effectPresets.ts`
- Werkstatt DSP scripts: `src/lib/werkstattScripts.ts`
- Apparat DSP scripts: `src/lib/apparatScripts.ts`
- Effects docs: `documentation/11-effects.md`, `documentation/20-apparat.md`
