# Effects Demos — OpenDAW SDK Reference

### EffectBox Is a Union Type
`project.api.insertEffect(field, factory, insertIndex?: int)` returns `EffectBox` which is a union of device box types
(`ReverbDeviceBox | CompressorDeviceBox | WerkstattDeviceBox | SpielwerkDeviceBox | ...`), not a wrapper. Cast directly:
`const reverbBox = effectBox as ReverbDeviceBox;`
Automatable fields: `reverbBox.wet`, `reverbBox.dry`, etc.
Pass `insertIndex` to position the effect — it renumbers existing devices via
`IndexedBox.insertOrder`. Raw `box.index.setValue(0)` leaves an already-loaded effect ALSO
at index 0 (duplicate index, ambiguous order in `audioEffects.adapters()`).

### WavFile Moved to lib-dsp (SDK 0.0.129+)
`WavFile` was removed from `@opendaw/studio-core` and moved to `@opendaw/lib-dsp`.
```typescript
// Before (0.0.128)
import { WavFile } from "@opendaw/studio-core";
// After (0.0.129)
import { WavFile } from "@opendaw/lib-dsp";
```
Now supports 24-bit PCM WAV decoding in addition to 16-bit PCM and 32-bit float.

### Scriptable Devices (SDK 0.0.129+)
Three new scriptable device types powered by `ScriptCompiler`:
- **Apparat** — scriptable instrument (`InstrumentFactories.Apparat`), accepts MIDI, runs JS DSP
- **Werkstatt** — scriptable audio effect (`EffectFactories.Werkstatt`), runs JS audio DSP
- **Spielwerk** — scriptable MIDI effect (`EffectFactories.Spielwerk`), processes MIDI via JS
All use `// @param` and `// @sample` comment declarations in code for parameters/samples (Werkstatt
reads `this.samples.<name>` like Apparat). Werkstatt and Apparat also take `// @sidechain <name>`
(a `WerkstattSidechainBox` per name under the device's `side-chains` field; the script reads
`this.sidechains.<name>` as `[L, R]`; box accessor `sideChains`) and `// @latency <ms>` (the
engine's delay compensation aligns the mix to it; a positive `this.latency = frames` overrides
it at runtime). A script that throws in `process()` is muted until it is compiled again, not
left looping its previous block.
All three read the song's harmony inside `process` (not the constructor): `this.keyAt(ppqn)` →
`{root, steps}` and `this.chordAt(ppqn)` → `{root, notes}` or `null` (frozen, shared objects; a chord
note is `60 + root + note`) — from the timeline's key and chord tracks.
Box types: `ApparatDeviceBox`, `WerkstattDeviceBox`, `SpielwerkDeviceBox`.
SDK 0.0.132 adds `// @label <name>` (auto-sets device label) and `// @group <name> [color]` (groups params visually).
`ScriptParamDeclaration` was renamed to `ScriptDeclaration` in 0.0.132.

### Scriptable Device Code: Must Use ScriptCompiler.compile()
**CRITICAL:** `deviceBox.code.setValue(script)` does NOT execute the script. You must use
`ScriptCompiler.compile()` which wraps the code, registers it via `audioWorklet.addModule()`,
and writes back a header (`// @werkstatt js 1 <update-number>`) that the processor detects.
Without compilation, headerless code stays silent — the processor's `parseUpdate` yields `-1`
and gates on `newUpdate > 0`; the compiler-side `parseHeader` yields `0` and `load()` early-returns.
```typescript
import { ScriptCompiler } from "@opendaw/studio-adapters";

const compiler = ScriptCompiler.create({
  headerTag: "werkstatt",       // or "apparat" or "spielwerk"
  registryName: "werkstattProcessors",  // or "apparatProcessors" or "spielwerkProcessors"
  functionName: "werkstatt",    // or "apparat" or "spielwerk"
});

// Insert the effect first (in editing.modify), then compile OUTSIDE the transaction.
// Chain field via the adapter layer (audioEffectsFieldOf from src/lib/adapterUtils.ts):
const field = audioEffectsFieldOf(project, audioBox);
let werkstattBox: WerkstattDeviceBox;
project.editing.modify(() => {
  const effectBox = project.api.insertEffect(field, EffectFactories.Werkstatt);
  werkstattBox = effectBox as WerkstattDeviceBox;
  werkstattBox.label.setValue("My Effect");
});
await compiler.compile(audioContext, project.editing, werkstattBox, userCode);
// Parameters are now available via werkstattBox.parameters.pointerHub.incoming()
```
`compile(audioContext, editing, deviceBox, source, append?: boolean)` — `append: true` writes the
code and the reconciled boxes through `editing.append` instead of `editing.modify`, so the compile
folds into the previous undo step; it has nothing to do with the worklet registry.
A recompile keeps a parameter's box, and so its value, only when its `@param` line is identical to the
declaration cached for that box at its last compile or `load` in this page; a changed line, or a box
this page never compiled or loaded (the cache is in memory), deletes the parameter box and creates it
again at the declared default (measured: `skill-claims-debug-demo.html?row=script-recompile-params`, `debug/2026-12-08-skill-claims/note.md`; read from
the code, `packages/studio/adapters/src/ScriptCompiler.ts` `compileInto`, `reconcileParameters`).
`compiler.stripHeader(code)` removes the `// @werkstatt ...` header to recover user code.
`compiler.load(audioContext, deviceBox)` reloads already-compiled code (e.g., on page load).
`compiler.replace(audioContext, editing, deviceBox, source, create)` swaps `deviceBox` for the fresh device
`create()` builds (in one `editing.modify`, the old box deleted) and compiles `source` into it — one undo step;
returns the new box. The rest of the surface serves the script UI, which no demo here uses: `// @view` /
`// @window` classes run in an iframe realm (`ScriptCompiler.wrapView`), `// @collection` / `// @field` /
`// @record` declare data records (the optional `records` field on a script device box), `// @buffer <name>
<length>` declares floats the view writes and the processor reads as `this.data.<name>` (the optional `buffers`
field). Declarations: `ScriptDeclaration.parseViews` / `parseWindows` / `parseCollections` / `parseBuffers`.

### Werkstatt Parameter Access
Parameters are created by `ScriptCompiler.compile()`. Access via:
`werkstattBox.parameters.pointerHub.incoming()` → `pointer.box` as `WerkstattParameterBox`
Fields: `.label` (StringField), `.value` (Float32Field, automatable), `.defaultValue` (Float32Field).

### Werkstatt Scripts and Transport Reset
A transport reset (`engine.stop(true)`; a pause, `stop(false)`, keeps all device state)
reaches a Werkstatt script: an optional `reset()` method on the
`Processor` is called; a script WITHOUT one has its `Processor` rebuilt on the next block
(cached params and samples replayed), so class-field state — delay lines, feedback tails —
starts fresh instead of sounding on after Stop. A Spielwerk script's `reset()` runs on a
discontinuous block.

### Werkstatt Generator Scripts Must Check Transport
Scripts that generate audio (ignoring `src`) must check `block.flags & 4` (playing flag)
and return early when stopped, otherwise they produce continuous output after Stop is pressed:
```javascript
process({src, out}, block) {
  const [, ] = src
  const [outL, outR] = out
  if (!(block.flags & 4)) {
    // Must zero output — the SDK does NOT clear buffers between blocks
    for (let i = block.s0; i < block.s1; i++) { outL[i] = 0; outR[i] = 0 }
    return
  }
  // ... generate audio
}
```
The SDK validates output each block: a NaN or `|sample| > 1000` (~60 dB) silences the device
and posts a `deviceMessage` to the client.

### Parsing Werkstatt Script Declarations (SDK 0.0.132+)
Use `ScriptDeclaration.parseGroups(code)` from `@opendaw/studio-adapters` to get structured
param metadata (min, max, mapping, unit, defaultValue) grouped by `// @group` directives.
Prefer this over manual `// @param` string parsing. Returns `DeclarationSection[]` with
`group: { label, color } | null` and `items: DeclarationItem[]`.

### Device Type Discriminators
Use type-safe checks instead of `instanceof` for effect/device adapters:
```typescript
import { Devices } from "@opendaw/studio-adapters";

Devices.isAudioEffect(adapter)  // → AudioEffectDeviceAdapter
Devices.isMidiEffect(adapter)   // → MidiEffectDeviceAdapter
Devices.isInstrument(adapter)   // → InstrumentDeviceBoxAdapter
Devices.isHost(adapter)         // → DeviceHost (AudioUnitBoxAdapter or ModularAdapter)
```
Navigate from device back to parent — sibling methods (not chained):
- `device.deviceHost()` → immediate host (audio unit or modular)
- `device.audioUnitBoxAdapter()` → owning `AudioUnitBoxAdapter`

### Built-In Audio Effect Adapters
All adapters implement `DeviceBoxAdapter` with `.type`, `.labelField`, `.enabledField`,
`.minimizedField`, `.host`, and `.terminate()`.

**CompressorDeviceBoxAdapter** parameters:
| Parameter | Type | Range |
|-----------|------|-------|
| `lookahead` | boolean | on/off |
| `automakeup` | boolean | on/off |
| `autoattack` | boolean | on/off |
| `autorelease` | boolean | on/off |
| `inputgain` | dB | -30 to +30 |
| `threshold` | dB | -60 to 0 |
| `ratio` | exponential | 1 to 24 |
| `knee` | dB | 0 to 24 |
| `attack` | ms | 0 to 100 |
| `release` | ms | 5 to 1500 |
| `makeup` | dB | -40 to +40 |
| `mix` | unitValue | 0-1 (wet/dry) |

**Other audio effect adapters** (each with typed parameter sets):
- `DelayDeviceBoxAdapter` — 21-entry Fractions array (Off→1/1)
- `ReverbDeviceBoxAdapter` ("Free Reverb") — decay (UI "Room-Size"), preDelay (exp, 0.001–0.5 s), damp, filter (bipolar), dry, wet (DefaultDecibel)
- `DattorroReverbDeviceBoxAdapter` — preDelay (ms, 0-1000), wet/dry use DefaultDecibel
- `GateDeviceBoxAdapter` — inverse, threshold (−80..0), return (0..24), attack (0..1000 ms), hold (0..500 ms), release (1..2000 ms), floor (decibel −72,−12,0)
- `MaximizerDeviceBoxAdapter` — threshold (adapter UI −24..0; box schema −30..0), lookahead (bool)
- `CrusherDeviceBoxAdapter` — crush (inverted: higher value = MORE crushing; sample-rate reduction IS this param), bits, boost, mix (unipolar, linear — 0 is fully dry)
- `FoldDeviceBoxAdapter` — waveshaper fold amount
- `WaveshaperDeviceBoxAdapter` — custom waveshaper curve
- `StereoToolDeviceBoxAdapter` — stereo width is bipolar (-1..1), NOT 0-2
- `VocoderDeviceBoxAdapter` — carrier/modulator routing
- `TidalDeviceBoxAdapter` — 17-entry RateFractions (1/1→1/128), different from Delay
- `NeuralAmpDeviceBoxAdapter` ("Tone3000") — neural amp modeling with NAM files
- `WclapDeviceBoxAdapter` ("WebCLAP", `EffectFactories.Wclap`) — a CLAP plugin compiled to
  WebAssembly, run as its own instance beside the engine: `box.url` (the `.wclap.tar.gz`
  bundle) and `box.clapId` select the plugin (typed path: `adapter.urlField` /
  `adapter.clapIdField`), `box.state` is its base64 state blob. The worklet reports the
  plugin's parameter list once per load and `EngineWorklet` reconciles it on the main thread
  (`WclapParameters.reconcile`, studio-core): one `WclapParameterBox` per automatable (not
  hidden, not read-only) parameter, created, refreshed or deleted in a non-undoable
  transaction; `box.state` is written the same way (`WclapStates.store`). Exposed through
  `adapter.parameters`; values in the plugin's own units, linear or stepped mapping from the
  CLAP flags. Audio passes through until the plugin is up and when its load failed. An
  offline render stubs the parameter report, so the boxes appear only while an
  `EngineWorklet` runs
- `AudioSinkDeviceBoxAdapter` ("Sink", `EffectFactories.Sink`) — routes the signal at its
  chain position into a bus: `box.targetBus` (optional `Pointers.AudioOutput` pointer) gets
  the full signal, `namedParameter.pass` (DefaultDecibel, default −∞) is the level the chain
  continues at (0 dB = a full copy carries on). A unit holding a Sink cannot be frozen
  (`AudioUnitFreeze.hasSink`)

### Convolver (SDK 0.0.170+)
`EffectFactories.Convolver` → `ConvolverDeviceBox`. Parameters: `wet` (DefaultDecibel,
default −3 dB), `dry` (DefaultDecibel, 0 dB), `preDelay` — raw field in SECONDS (0–0.5,
pow-by-center, prints as ms; `setValue(250)` would store 250 seconds unclamped — set via
`namedParameter.preDelay.setUnitValue()`) — automatable via
`ConvolverDeviceBoxAdapter.namedParameter`. `normalize` (default true) and `reverse` are
plain BooleanFields, deliberately NOT automatable (each toggle retransforms the IR; the
engine crossfades to the new tail without a dropout).
- **IR loading**: `box.file` is a `PointerField<Pointers.AudioFile>` → `AudioFileBox`.
  Headless: register the IR `AudioBuffer` in the `localAudioBuffers` map under the UUID
  BEFORE creating/referring the `AudioFileBox` (the sample manager fetches by UUID).
- **Swap semantics** (mirrors studio `SampleSelectStrategy.changePointer`'s replace
  branch): resolve `boxGraph.findBox<AudioFileBox>(uuid).unwrapOrElse(create)`, then if
  the pointer has a target and `existingFile.pointerHub.size() === 1`, `refer(newFile)` +
  `existingFile.delete()`.
- **Remove** (diverges from the studio, whose `changePointer(Option.None)` deletes the
  pointer's OWNER box — i.e. the device): `filePointer.defer()` + delete orphan file —
  the DEVICE survives with an empty slot (verified: no IR = dry path only, output tail
  exactly 0 after stop). Matches the studio's `clearPointer`/`forDeviceFile` path.
- Per-page-load UUIDs per gallery IR (memoized `UUID.generate()`, not derived from the
  slug) let re-selection reuse the cached sample loader within a session.
- Verify IR loads actually complete: `project.sampleManager.getOrCreate(uuid)` +
  pre-check `loader.state` (terminal "error" carries `state.reason`) — a failed fetch
  otherwise plays dry while the UI shows the IR as loaded.
- `ConvolverDeviceBoxAdapter.MAX_IR_FRAMES` (770048 ≈ 16 s at 48 kHz) — IRs longer than
  that are truncated by the engine; surface a warning like the studio's device editor.
- Gain staging: wet −3 dB sums ON TOP of dry 0 dB — full-scale sources clip the master
  (measured peak 1.11); give source channels ~−6 dB headroom.
- Verified via output-analyser tap: hall IR tail rings ~2.5 s after Stop, 0.45 s room IR
  dead by 600 ms — decay envelope tracks the loaded IR.

### Live Metering (Per-Device Meter Data)
`project.liveStreamReceiver.subscribeFloats(adapter.address, (data: Float32Array) => …)` streams
a device's live meter values, keyed by the device `adapter.address`. Returns a `Subscription` —
terminate on cleanup. `LiveStreamReceiver` is from `@opendaw/lib-fusion`, `Address` from `@opendaw/lib-box`.

### Modular Synth System (ModularAdapter)
`ModularDeviceBoxAdapter` wraps a modular synth/effect graph:
```typescript
import { ModularAdapter } from "@opendaw/studio-adapters";
import type { ModularSystemListener } from "@opendaw/studio-adapters";

modularAdapter.modules        // ReadonlyArray<ModuleAdapter>
modularAdapter.connections    // ReadonlyArray<ModuleConnectionAdapter>
modularAdapter.catchupAndSubscribe(listener) // listener: ModularSystemListener
// { onModuleAdded?, onModuleRemoved?, onConnectionAdded?, onConnectionRemoved? }
```
Module types: `ModuleGainAdapter`, `ModuleDelayAdapter`, `ModuleMultiplierAdapter`,
`ModularAudioInputAdapter`, `ModularAudioOutputAdapter`.
Each module has `.box`, `.uuid`. Connections link module outputs to inputs.

### MIDI Effect Adapters
Available MIDI effect adapters (process MIDI before instruments):
- `ArpeggioDeviceBoxAdapter` — arpeggiator patterns
- `PitchDeviceBoxAdapter` — pitch transpose/shift
- `VelocityDeviceBoxAdapter` — velocity curve/mapping
- `SpielwerkDeviceBoxAdapter` — scriptable MIDI effect (JS)
- `ZeitgeistDeviceBoxAdapter` — step sequencer/pattern generator

### Effect Display Name Changes (SDK 0.0.129+)
- `EffectFactories.Reverb` display name changed from "Cheap Reverb" to "Free Reverb" (API name unchanged)
- `EffectFactories.NeuralAmp` display name changed to "Tone3000" (`IconSymbol.Tone3000`)
- `EffectFactories.AudioNamed` now alphabetically ordered; `includeNeuralAmp` flag removed

### Apparat (Scriptable Instrument) Specifics
- Create via `project.api.createInstrument(InstrumentFactories.Apparat)` (returns `{audioUnitBox, instrumentBox, trackBox}`), NOT `insertEffect`; compile onto `instrumentBox`.
- `@param` grammar trap: a unit REQUIRES an explicit mapping first — `// @param detune 14 0 50 linear ct` compiles, `... 50 ct` fails ("unknown mapping 'ct'").
- Compile failure semantics: a syntax error throws BEFORE the box is touched (old script keeps playing); an `addModule` failure rejects AFTER the code+params were written and SILENCES the device. Recover by recompiling the last-good script — `editing.undo()` bricks it (reverted update number never re-triggers the swap).
- `reset()` is NOT called on a plain transport Stop (engine gates on `reset || !wasTransporting`); held notes end via `noteOff`. `reset()` fires on stop-while-stopped (rewind), `stop(true)`, device disable, or a change to the instrument's MIDI effect chain (an effect added, removed or bypassed: `set_pull_chain` in `crates/engine/src/plugin_instrument.rs`; measured: `skill-claims-debug-demo.html?row=apparat-reset-on-chain`, `debug/2026-12-08-skill-claims/note.md`: an audio effect does not reset, each MIDI effect does) — honor the fast-fade contract there.
- The engine splits render quanta at event boundaries: `process()` blocks can be a few samples or empty. Never judge voice removal (or any decision) on one block's samples — accumulate across blocks.
- Apparat demo: `src/demos/effects/apparat-demo.tsx`, scripts in `src/lib/apparatScripts.ts`, deep-dive docs in `documentation/20-apparat.md`.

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
