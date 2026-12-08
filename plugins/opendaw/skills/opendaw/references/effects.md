# Effects

Audio and MIDI effect chains: inserting, ordering and removing devices, the `EffectBox` union, the
parameter ranges of the stock devices, the Convolver's impulse file, scriptable devices (Werkstatt,
Spielwerk, Apparat) compiled with `ScriptCompiler`, MIDI effects as pull links, and Zeitgeist's groove.
Parameter adapters, unit values and automation: see automation.md. Transactions, `Option`, typed
adapters: see core.md. The groove list itself: see midi.md.

Contents: Insert an effect · Walk, reorder, remove · Device parameters · Stock audio effects ·
Convolver · Scriptable devices · Write a Werkstatt script · Modular · MIDI effects · Zeitgeist and grooves ·
Live meters

## Insert an effect

`project.api.insertEffect(field, factory, insertIndex?)` takes the chain FIELD and an `EffectFactories.X`
(`@opendaw/studio-core`). Get the field from the adapter layer, unwrapped, OUTSIDE the transaction:

- `AudioUnitBoxAdapter.audioEffectsField` / `.midiEffectsField` → `Option<Field<…>>`; `None` means the
  host has no such chain (an effect-composite branch has no MIDI chain). Unwrap with a message.
- Generic over any `DeviceHost` (unit, composite cell): `DeviceHost.chainFieldOf(host, "audio" | "midi")`.

```typescript
import { asInstanceOf } from "@opendaw/lib-std";
import { AudioUnitBox, ReverbDeviceBox } from "@opendaw/studio-boxes";
import { AudioUnitBoxAdapter, ReverbDeviceBoxAdapter } from "@opendaw/studio-adapters";
import { EffectFactories } from "@opendaw/studio-core";

function addReverb(project: Project, audioUnitBox: AudioUnitBox): ReverbDeviceBox {
  const field = project.boxAdapters.adapterFor(audioUnitBox, AudioUnitBoxAdapter)
    .audioEffectsField.unwrap("unit has no audio-effect chain");
  const box = project.editing.modify(() =>
    asInstanceOf(project.api.insertEffect(field, EffectFactories.Reverb, 0), ReverbDeviceBox)).unwrap();
  const reverb = project.boxAdapters.adapterFor(box, ReverbDeviceBoxAdapter);
  project.editing.modify(() => {
    reverb.namedParameter.wet.setValue(-18);           // raw dB
    reverb.namedParameter.preDelay.setUnitValue(0.3);  // mapped into 0.001..0.5 s
  });
  return box;
}
```

- `insertEffect` returns `EffectBox`, a UNION of the concrete device boxes (not a wrapper). Narrow with
  `asInstanceOf(box, XDeviceBox)` (throws on a mismatch) or a plain cast.
- Omit `insertIndex` to append. With an index, existing devices at or after it are renumbered. Writing
  `box.index` yourself leaves two devices on one index and an ambiguous order.
- Inserting several devices in one transaction is fine: the index is read from the chain field's
  `pointerHub`, which is current inside the transaction.
- Factories (`EffectFactories`): audio `StereoTool, Delay, Convolver, DattorroReverb, Maximizer,
  Compressor, Gate, Reverb, Tuner, Autotune, Crusher, Corrode, Fold, Waveshaper, Tidal, Revamp, NeuralAmp,
  Wclap, Vocoder, Werkstatt, Sink, Modular, AudioEffectComposite, StereoComposite, MidSideComposite,
  FrequencySplit`; MIDI `Arpeggio, NoteFilter, ScaleMatrix, ChordKeys, Euclid, Pitch, Velocity, Zeitgeist,
  Spielwerk, WclapMidi`; `MidiNamed` / `AudioNamed` for menus (`AudioNamed` lists the composites first, then the effects by display name, Sink last; upstream: packages/studio/core/src/EffectFactories.ts at the 0.0.192 tag). Instruments (Apparat included) come from
  `InstrumentFactories` through `project.api.createInstrument` (see instruments.md).
- Every new project's output unit already carries a Maximizer (see export.md before reading levels).

## Walk, reorder, remove

- `unitAdapter.audioEffects` / `.midiEffects` → `Option<IndexedBoxAdapterCollection<…>>`;
  `.adapters()` is sorted by index; `catchupAndSubscribe({onAdd, onRemove, onReorder})` follows changes.
- Discriminators (`Devices` from `@opendaw/studio-adapters`) narrow a device adapter without
  `instanceof`: `isAudioEffect`, `isMidiEffect`, `isInstrument`, `isEffect`, `isHost`, `isAny`.
- From a device back up: `device.deviceHost()` (immediate host: a unit or a composite cell) and
  `device.audioUnitBoxAdapter()` (the owning unit).
- Every effect adapter has `indexField`, `labelField`, `enabledField`, `minimizedField`, `host`.
  Bypass = `enabledField.setValue(false)` in a transaction.
- Move: `project.api.moveEffects(targetField, boxes, insertIndex)`; copy: `copyEffects(…)`.
- Remove with `Devices.deleteEffectDevices(adapters)` (same host only): it renumbers the remaining
  devices, then deletes. A bare `box.delete()` leaves a gap in the indices.

## Device parameters

Three layers: the box field stores the value in the parameter's own unit (dB, ms, Hz, an index); the
adapter's `namedParameter.<name>` wraps it with a `ValueMapping` (unit ↔ raw) and a `StringMapping`
(text); automation and modulation work in unit space and are mapped through that same mapping before
the engine uses them. To check a range, read all three: the box schema
(`@opendaw/studio-boxes/dist/<X>DeviceBox.d.ts`), the adapter's `createParameter` mapping
(upstream: packages/studio/adapters/src/devices/), and the device crate (upstream crate:
crates/stock-devices/device-<name>/src/lib.rs).

- `setValue` stores whatever it gets (no clamping); `setUnitValue` maps and clamps. Prefer
  `setUnitValue` for anything with a non-obvious unit.
- `ValueMapping.DefaultDecibel` = `decibel(-72, -12, 0)`: unit 0 → −∞ dB, 0.5 → −12 dB, 1 → 0 dB. The
  channel strip's volume uses `AudioUnitBoxAdapter.VolumeMapper` = `decibel(-96, -9, +6)` instead.
- `ValueMapping.bipolar()` is −1..1 with 0 at unit 0.5 (pan, StereoTool width, Reverb filter).
- Index parameters (`values(...)` / `linearInteger`) store an index into the adapter's static table.

## Stock audio effects

Ranges are the adapter mappings (raw units). (upstream: packages/studio/adapters/src/devices/audio-effects/)

| Device | Parameters |
|---|---|
| Compressor | `lookahead`, `automakeup`, `autoattack`, `autorelease` (bool); `inputgain` −30..30 dB; `threshold` −60..0 dB; `ratio` 1..24 (exponential); `knee` 0..24 dB; `attack` 0..100 ms; `release` 5..1500 ms; `makeup` −40..40 dB (the field is `makeup`, not `gain`); `mix` 0..1 |
| Reverb ("Free Reverb") | `decay` (labelled "Room-Size"), `damp` 0..1; `preDelay` 0.001..0.5 **seconds** (exponential); `filter` bipolar; `dry`, `wet` DefaultDecibel |
| DattorroReverb | `preDelay` 0..1000 **milliseconds** (linear); `bandwidth`, diffusions, `decay`, `damping`, excursion 0..1; `wet`, `dry` DefaultDecibel |
| Convolver | `wet` (default −3 dB), `dry` (0 dB) DefaultDecibel; `preDelay` 0..0.5 **seconds** (power curve centred on 0.05, prints in ms); `normalize`, `reverse` plain booleans, not automatable |
| StereoTool | `volume` decibel(−72, 0, +12); `panning` and `stereo` (width) **bipolar** −1..1, 0 = unchanged; `invertL`, `invertR`, `swap` |
| Crusher | `crush` 0..1, **higher = more crushing** (the engine receives `1 − crush`; it is also the sample-rate reduction); `bits` 1..16; `boost` 0..24 dB; `mix` 0..1, 0 = dry |
| Delay | timing fields index `DelayDeviceBoxAdapter.Fractions` (21 entries ascending: index 0 = Off, then 1/128 up to 1/1) |
| Gate | `inverse` (bool); `threshold` −80..0 dB; `return` 0..24 dB; `attack` 0..1000 ms; `hold` 0..500 ms; `release` 1..2000 ms (all linear); `floor` decibel(−72, −12, 0) |
| Tidal | rate indexes `TidalDeviceBoxAdapter.RateFractions` (17 entries, 1/1 down to 1/128) — a different table from Delay's |
| Maximizer | `threshold` −24..0 dB (adapter and box schema agree), `lookahead` |
| NeuralAmp ("Tone3000") | runs a Neural Amp Modeler capture (a NAM model file) |
| Sink | `box.targetBus` (optional `AudioOutput` pointer) receives the full signal at the Sink's chain position; `namedParameter.pass` (DefaultDecibel, default −∞) is the level the chain continues at. A unit holding a Sink cannot be frozen: `project.audioUnitFreeze.hasSink(unitAdapter)` tells, and `freeze` shows a notice and returns (upstream: packages/studio/core/src/AudioUnitFreeze.ts at the 0.0.192 tag) |
| WebCLAP (`Wclap`) | `adapter.urlField` (a `.wclap.tar.gz` bundle) + `clapIdField` pick the plugin; the plugin's state is `box.pluginState` (bytes), and `box.state` is a legacy base64 copy read only while `pluginState` is empty. `WclapStates.store` (studio-core) writes `pluginState` and clears `state` when the plugin pushes a save: a change the plugin made on its own is an undo step of its own, a save after its parameter edits joins their step, any other save (a load) joins the next step (upstream: packages/studio/core/src/wclap/WclapStates.ts, packages/studio/forge-boxes/src/schema/devices/audio-effects/WclapDeviceBox.ts at the 0.0.192 tag). Parameter boxes are created by the running engine worklet from the plugin's report (non-undoable; `WclapParameters.reconcile` in studio-core keeps one `WclapParameterBox` per parameter that is neither hidden nor read-only), exposed via `adapter.parameters` in the plugin's own units, mapped linear or, for a CLAP stepped parameter, `linearInteger` (upstream: packages/studio/core/src/wclap/WclapParameters.ts, packages/studio/adapters/src/devices/WclapParameterAdapters.ts at the 0.0.192 tag); an offline render never creates them. Audio passes through until the plugin is up or if it failed to load |

Notes:
- Crusher in the crate: (upstream crate: crates/stock-devices/device-crusher/src/lib.rs).
- Gate, Delay, Reverb labels and the NeuralAmp display name: (upstream: packages/studio/adapters/src/devices/audio-effects/GateDeviceBoxAdapter.ts,
  DelayDeviceBoxAdapter.ts, ReverbDeviceBoxAdapter.ts and packages/studio/core/src/EffectFactories.ts at the 0.0.192 tag).
- Autotune's `follow` (boolean) replaces its own key and scale with the project key at the block's position
  (`timelineBox.keyTrack`, core.md) (upstream: crates/stock-devices/device-autotune/src/lib.rs at the 0.0.192 tag).
- A Convolver's wet at −3 dB sums on top of dry at 0 dB, so a full-scale source clips the master: leave
  headroom.

## Convolver

The impulse response is `ConvolverDeviceBox.file`, a pointer to an `AudioFileBox` resolved by uuid through
the sample manager (see setup.md for providing samples). `ConvolverDeviceBoxAdapter.MAX_IR_FRAMES`
(770048 frames at the engine rate after resampling, ≈16 s at 48 kHz) caps the length; longer IRs are
truncated by the engine — warn the user.

- Provide the IR's audio to your sample provider under the uuid BEFORE creating or pointing at the
  `AudioFileBox`.
- An `AudioFileBox` must have a pointer to it in the transaction that creates it (mandatory edge), and
  deferring its last pointer throws. So swap by `refer`, then delete the orphan, in one transaction:

```typescript
function setImpulse(project: Project, convolver: ConvolverDeviceBox, uuid: UUID.Bytes, make: () => AudioFileBox) {
  project.editing.modify(() => {
    const next = project.boxGraph.findBox<AudioFileBox>(uuid).unwrapOrElse(make);
    const current = convolver.file.targetVertex;
    convolver.file.refer(next); // replaces the old target atomically
    current.ifSome(vertex => {
      if (vertex.box !== next && vertex.box.pointerHub.size() === 0) vertex.box.delete();
    });
  });
}
```

- To empty the slot (device stays, dry only): `convolver.file.defer()` and delete the orphan file box only
  if nothing else points at it. Deleting the device instead removes the effect.
- Confirm the IR actually loaded: `project.sampleManager.getOrCreate(uuid)` and read `loader.state`
  (`"error"` carries `state.reason`); a failed fetch plays dry while a UI shows the IR as loaded
  (see core.md for the SampleLoader subscribe rules).

## Scriptable devices

Three device kinds run user JavaScript, all compiled through `ScriptCompiler` (`@opendaw/studio-adapters`):

| Device | Created by | Config `{headerTag, registryName, functionName}` |
|---|---|---|
| Werkstatt (audio effect) | `insertEffect(field, EffectFactories.Werkstatt)` | `werkstatt`, `werkstattProcessors`, `werkstatt` |
| Spielwerk (MIDI effect) | `insertEffect(midiField, EffectFactories.Spielwerk)` | `spielwerk`, `spielwerkProcessors`, `spielwerk` |
| Apparat (instrument) | `createInstrument(InstrumentFactories.Apparat)` | `apparat`, `apparatProcessors`, `apparat` |

**`box.code.setValue(script)` does not run anything.** `compile(audioContext, editing, deviceBox, source,
append?)` parses the declarations, validates the code, writes `code` with a header
(`// @werkstatt js 1 <update>`) plus the parameter / sample / sidechain / record / buffer boxes in its OWN
transaction, then registers the module with `audioWorklet.addModule`. Headerless code is never loaded:
the device renders silence (a Spielwerk without a loaded Processor forwards its input instead, unless
`// @no-pass`). (upstream: packages/studio/adapters/src/ScriptCompiler.ts at the 0.0.192 tag)

- Call `compile` OUTSIDE `editing.modify()`, after the transaction that created the device committed.
  `append: true` writes with `editing.append` (folds the compile into the previous undo step);
  it does not change how the module is registered.
- Failure order: a declaration or syntax error throws BEFORE the box is touched (the old script keeps
  running). An `addModule` failure rejects AFTER `code` and the parameters were written, and the device
  is silenced. Recover by compiling the last good script again; `editing.undo()` restores the old code
  text but not a loaded module.
- A script whose module throws at load still compiles (Chrome resolves `addModule`); the error arrives
  through `project.engine.subscribeDeviceMessage(UUID.toString(box.address.uuid), msg => …)` as
  "Failed to instantiate Processor: …" and the device is silenced. Runtime errors (`process` throwing,
  NaN or |sample| > 1000 in the output) also silence the device and arrive there. Subscribe before
  compiling. (measured:
  https://github.com/naomiaro/opendaw-test/blob/main/debug/2026-11-03-spielwerk-addmodule-resolves/note.md)
- A Spielwerk's own runtime failures arrive the same way and silence it: a yielded note positioned before the block
  start ("… is in the past"), an invalid pitch (outside 0..127), velocity (outside 0..1) or a non-positive duration,
  more than 128 notes in one block ("Note flood") or more than 128 notes waiting in its scheduler ("Scheduler full")
  (upstream: packages/studio/core-wasm/src/script-spielwerk.ts, script-bridge.ts at the 0.0.192 tag).
- A silenced device stays silent until the next successful compile.
- Already-compiled scripts load by themselves: `project.startAudioWorklet()` calls
  `project.loadScriptDevices()`, which loads every script device's stored code. `compiler.load(context,
  box)` does the same for one box; `compiler.stripHeader(code)` recovers the user code.
- `compiler.replace(context, editing, box, source, create)` swaps `box` for the device `create()` builds,
  deletes the old one and compiles `source` into the new one — one undo step; returns the new box.
- An offline render re-registers scripts from their stored header; a Spielwerk the renderer finds
  without a header is not registered and forwards its input (it renders as a pass-through).

### Declarations (comment lines at the top level of the script)

| Line | Effect |
|---|---|
| `// @param <name> [default] [min max mapping [unit]] [omit-default-ui]` | an automatable parameter box; mapping `linear`, `exp`, `int`, `bool`; one token = unipolar 0..1; `<name> true/false/bool` = boolean. A unit needs an explicit mapping before it (`… 0 50 linear ct`, not `… 0 50 ct`) |
| `// @sample <name>` | a sample slot, read as `this.samples.<name>` |
| `// @sidechain <name>` | Werkstatt/Apparat: a sidechain input, `this.sidechains.<name>` = `[L, R]`; one `WerkstattSidechainBox` per name under the box's `sideChains` field |
| `// @latency <ms>` | reported latency, compensated by the engine; `this.latency = frames` at runtime overrides it |
| `// @label <name>` | sets the device label on compile |
| `// @group <name> [color]` | groups the following params for a UI |
| `// @no-pass` | Spielwerk: drop incoming notes; emit only what the script yields (default: pass every note through and add yields) |
| `// @view`, `// @window` | classes for a custom editor running in a sandboxed iframe realm (`ScriptCompiler.wrapView`) |
| `// @collection <name> [count]`, `// @field`, `// @record` | persisted, undoable records (`records` field on the box), `this.data.<name>` |
| `// @buffer <name> <length>` | floats a view writes and the processor reads (`buffers` field), `this.data.<name>` |
| `// @stream <name> <length> [value\|ring\|fft]` | processor → view telemetry, never saved |

Parse them yourself with `ScriptDeclaration` (`parseParams`, `parseSamples`, `parseSidechains`,
`parseLabel`, `parseLatency`, `parsePassThrough`, `parseGroups` → `DeclarationSection[]`,
`parseViews`, `parseWindows`, `parseCollections`, `parseBuffers`, `parseStreams`); a malformed line throws.

Parameters after compile: `box.parameters.pointerHub.incoming()` → `pointer.box` is a
`WerkstattParameterBox` (`label`, `value` automatable, `defaultValue`). On recompile a parameter keeps its
box and value only when its `@param` line is unchanged since the last compile or load of that device in
this page; a changed declaration (or none cached yet) deletes the box and creates a new one at the
default value. Removed names are deleted.

### Runtime contract

- `class Processor` with `process(io, block)`; optional `paramChanged(name, value)` (value already mapped),
  `reset()`. `block.s0..s1` is the frame range; `block.p0/p1` ppqn; `block.bpm`; `block.flags` bits:
  1 transporting, 2 discontinuous, 4 playing, 8 bpm changed.
- Buffers are not cleared between blocks: write every output frame, zeros included.
- A generator (ignores its input) must check `block.flags & 4` and write zeros when not playing, or it
  sounds after Stop.
- `process` blocks are split at event boundaries and can be a few frames or empty: never decide on one
  block's content.
- Stop vs pause: a reset stop (`engine.stop(true)`) resets every device; a pause (`stop(false)`) keeps
  device state. On a reset a Werkstatt's `reset()` runs; a Werkstatt without `reset()` is rebuilt on the
  next block (cached params and samples replayed), so class-field tails start fresh. A Spielwerk's
  `reset()` runs on a discontinuous block (a loop wrap or a seek) and when the transport stops, after its held
  notes are released, and also when the engine makes it release its notes (a chain change, see MIDI effects).
  (upstream crate: crates/engine/src/lib.rs `stop` / `pause`; upstream: packages/studio/core-wasm/src/script-bridge.ts
  and script-spielwerk.ts at the 0.0.192 tag)
- `this.keyAt(ppqn)` → `{root, steps}` and `this.chordAt(ppqn)` → `{root, notes}` or `null` read the
  timeline's key and chord tracks; call them in `process`, not the constructor; the objects are frozen
  and shared (a chord note plays as `60 + root + note`).
- The device manuals in the upstream repo (packages/app/manual/public/devices/<kind>/<device>.md) document
  each device's intent and the script API in full.

## Write a Werkstatt script

```typescript
import { asInstanceOf } from "@opendaw/lib-std";
import { WerkstattDeviceBox } from "@opendaw/studio-boxes";
import { ScriptCompiler } from "@opendaw/studio-adapters";

const werkstatt = ScriptCompiler.create({
  headerTag: "werkstatt", registryName: "werkstattProcessors", functionName: "werkstatt" });

const GAIN = `// @param gain 0.5
class Processor {
  gain = 0.5
  paramChanged(name, value) { if (name === "gain") this.gain = value }
  process({src, out}, block) {
    const [inL, inR] = src, [outL, outR] = out
    for (let i = block.s0; i < block.s1; i++) { outL[i] = inL[i] * this.gain; outR[i] = inR[i] * this.gain }
  }
}`;

async function addWerkstatt(project: Project, unit: AudioUnitBox, context: AudioContext) {
  const field = project.boxAdapters.adapterFor(unit, AudioUnitBoxAdapter).audioEffectsField.unwrap();
  const box = project.editing.modify(() =>
    asInstanceOf(project.api.insertEffect(field, EffectFactories.Werkstatt), WerkstattDeviceBox)).unwrap();
  await werkstatt.compile(context, project.editing, box, GAIN); // outside modify
  return box;
}
```

## Modular

`ModularDeviceBoxAdapter.modular()` returns the device's `ModularAdapter` (`@opendaw/studio-adapters`): `modules`
(`ReadonlyArray<ModuleAdapter>`: `ModuleGainAdapter`, `ModuleDelayAdapter`, `ModuleMultiplierAdapter`,
`ModularAudioInputAdapter`, `ModularAudioOutputAdapter`), `connections` (`ReadonlyArray<ModuleConnectionAdapter>`,
an output linked to an input), and `catchupAndSubscribe(listener)` with the optional `onModuleAdded`,
`onModuleRemoved`, `onConnectionAdded`, `onConnectionRemoved` (`ModularSystemListener`); terminate the returned
subscription. (.d.ts: @opendaw/studio-adapters/dist/modular/modular.d.ts)

## MIDI effects

A MIDI effect is a pull link, not an audio node: the instrument pulls events for a pulse range, each
effect pulls its upstream and returns transformed events, and the instrument resolves pulses to sample
offsets (floored). Live keys enter the same sequencer that plays regions, so an offline render covers both.
(measured: https://github.com/naomiaro/opendaw-test/blob/main/debug/2026-10-21-midi-effect-placement/note.md)

- A disabled MIDI effect is left out of the chain (no pass-through cost, no timing change).
- **Changing an instrument's MIDI chain** (bypass, remove, add, reorder a MIDI effect) drops the
  instrument's sounding voices; each effect that left the chain ends the notes it started (its
  `release_all`); a MIDI Output sends note-offs for what it holds. No note hangs. Arpeggio, and a Spielwerk
  that defines `reset`, start clean when re-enabled. Adding an AUDIO effect leaves the MIDI chain and
  its voices alone. (upstream crate: crates/engine/src/plugin_midi_effect.rs)
- The effects with a `release_all` export (the ones that end their notes on leaving): Arpeggio, Chord Keys, Euclid,
  Note Filter, Scale Matrix, Spielwerk, WebCLAP MIDI; Pitch, Velocity and Zeitgeist have none. The released
  note-offs are handed out at the start of the instrument's NEXT pull, after the chain change has already reset
  its voices — so they end the notes on the unit's note indicator and downstream (a MIDI Output, a layer), not on
  a sounding voice. (upstream crate: crates/stock-devices/device-*/src/lib.rs `release_all`;
  crates/engine/src/plugin_instrument.rs `set_pull_chain`; crates/engine/src/lib.rs `release_leavers`,
  `host_pull_events` at the 0.0.192 tag)
- The MIDI recorder reads the capture's notes BEFORE the MIDI effect chain: a recorded take holds what
  was played, not what the arpeggiator made of it. (measured:
  https://github.com/naomiaro/opendaw-test/blob/main/debug/2026-10-20-midi-input-alignment/note.md)
- Devices: Arpeggio, NoteFilter, ScaleMatrix, ChordKeys, Euclid, Pitch, Velocity, Zeitgeist, Spielwerk,
  WclapMidi. Each one's parameters and behaviour: the adapter's `namedParameter` and the device manual;
  musical details (Arpeggio modes, Scale Matrix scales, follow-chords) are in midi.md.

## Zeitgeist and grooves

Zeitgeist moves note timing through a groove from the project's groove list. A new Zeitgeist points at the
shared Global Shuffle (`rootBoxAdapter.groove`), so every new Zeitgeist in a project shares one groove
and editing it changes them all; deleting the device leaves the groove and its settings.

```typescript
import { GrooveShuffleBoxAdapter, ZeitgeistDeviceBoxAdapter } from "@opendaw/studio-adapters";

const zeit = project.boxAdapters.adapterFor(zeitgeistBox, ZeitgeistDeviceBoxAdapter);
const groove = zeit.groove(); // Option<GrooveAdapter>; None = notes pass through
if (groove.nonEmpty()) {
  const shuffle = groove.unwrap();
  if (shuffle instanceof GrooveShuffleBoxAdapter) { // namedParameter lives on the subclass
    project.editing.modify(() => shuffle.namedParameter.amount.setValue(0.6));
  }
}
```

- `zeit.catchupAndSubscribeGroove(observer)` follows the pointer.
- To give one device its own groove, `Grooves.makeUnique(context, groove, user)` /
  `Grooves.create(context, kind)`; the groove list, kinds and while-looping behaviour: see midi.md.

## Live meters

`project.liveStreamReceiver.subscribeFloats(deviceAdapter.address, (values: Float32Array) => …)` streams a
device's meter values; terminate the returned subscription on teardown.
