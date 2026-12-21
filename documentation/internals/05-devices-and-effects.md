# Devices and Effects

> **Audience:** contributors to openDAW. This chapter is the device layer — instruments, audio effects, MIDI effects — and how they wire into the audio graph established in [Ch. 01](./01-engine-processor.md).
>
> **Prereqs:** [`01-engine-processor`](./01-engine-processor.md) for the `AudioUnit` / device chain frame, [`02-box-system`](./02-box-system.md) for box generation and adapters, [`03-cross-thread-protocols`](./03-cross-thread-protocols.md) for the engine's RPC and the engine's linear memory. Chapter 04 is helpful but not required.

A "device" in openDAW is anything that processes audio or MIDI inside an `AudioUnit`: instruments (Vaporisateur, Nano, Soundfont, …), audio effects (Compressor, Reverb, Delay, …), and MIDI effects (Arpeggio, Pitch, Velocity, …). Every stock device is a **plugin**: a folder `crates/stock-devices/device-<name>/` holding

1. **`plugin.json`** — the manifest: `id`, `key`, `kind` (`instrument`, `audio-effect`, `midi-effect`), name, icon, description, manual, `boxType`, the DSP `module` and the `editor`.
2. **`schema.json`** — the device's box type (and any other box types it owns): field keys, types, names, defaults, constraints, and per field a `parameter` block (`name`, `unit`, `fractionDigits`, `labels`, `anchor`, …). The box is a *schema box* (`SchemaBox` from `lib-box`; `EffectDeviceSchemaBox` / `InstrumentDeviceSchemaBox` for the two device shapes) built from this file at runtime — there is no generated class per device.
3. **The DSP crate** (`Cargo.toml`, `src/`) — Rust compiled to a position-independent WebAssembly side module, linked into the engine and run on the audio thread.
4. **`editor/`** — the device's controls, written against `PluginEditorContext` only.

The main thread needs no per-device TypeScript either: every device of a kind shares one generic adapter (`PluginAudioEffectAdapter`, `PluginMidiEffectAdapter`, `PluginInstrumentAdapter`), which builds the automatable parameters from the schema's `parameter` facts (`SchemaParameters.create`). On the audio thread the engine loads the device's module as a side module against its own linear memory (one memory, common to the engine and every plugin); a box type reaches its module through the plugin catalogue, not through a visitor.

`@opendaw/stock-plugins` builds every folder (`npm run build -w @opendaw/stock-plugins`) into `dist/plugins/<id>/` (the module, `editor.js`, `types.d.ts`) plus one `dist/plugins/catalogue.json` listing every manifest and schema. A host serves that folder and installs the catalogue (`PluginCatalogue.install`, done by `SdkAssets.install()` in an SDK page). The rest of the system — wiring, automation, save/load, undo — just works because every device follows the same shape.

## How a track's audio chain wires up

Before diving into the plugin ABI, it helps to see what the chain itself looks like in motion. Every `AudioUnit`'s audio side wires its devices together like this:

```mermaid
flowchart LR
    Input["Instrument"]
    E1["Effect 1"]
    Edots["..."]
    EN["Effect N"]
    Send["Aux Sends"]
    CS["Channel Strip"]
    Out["AudioUnit output"]
    Bus["Aux Bus(es)"]

    Input --> E1
    E1 --> Edots
    Edots --> EN
    EN --> Send
    Send --> CS
    CS --> Out
    Send -. "tap" .-> Bus

    classDef src fill:#fff4e6,stroke:#c98a3a,color:#000
    classDef fx fill:#fde8e8,stroke:#c25555,color:#000
    classDef cs fill:#e8f0ff,stroke:#4a6fa5,color:#000
    classDef io fill:#eef7ee,stroke:#5a9a5a,color:#000
    class Input src
    class E1,Edots,EN fx
    class Send,CS cs
    class Out,Bus io
```

The instrument is the source. Effects run in their declared order. Aux sends tap the signal after the effects — *before* the channel strip for a Pre send, *after* it for a Post send (`AuxSendBox.routing`, Post by default) — route copies to one or more aux buses, and pass the original through to the channel strip — which applies volume, pan and mute, and produces the unit's output. The MIDI device chain is symmetric but simpler: notes flow through MIDI effects directly into the instrument, with no sends and no channel strip.

The builder for all of this is `crates/engine/src/audio_unit/wiring.rs`, driven by the per-unit `AudioUnitBinding` in `crates/engine/src/audio_unit/mod.rs`. A unit's binding holds three ordered `IndexedCollection`s taken straight from the box graph — the `input` instrument, the `midi-effects` chain, and the `audio-effects` chain, each sorted by the device's `index` field — and rebuilds its processor cluster only when a chain reports dirty. Because the ordering comes from the boxes, "reorder an effect" is a box edit that arrives over the sync stream like any other; nothing in the engine tracks chain order separately.

Two wiring passes are deliberately **deferred** to the end of a reconcile — `resolve_outputs` and `resolve_sends` in `crates/engine/src/audio_unit/routing.rs`. Output routing and aux sends both name a target bus that may not have been built yet when the unit referencing it is processed, so resolving them last makes the whole reconcile order-independent. Feedback loops are rejected up front by a `would_cycle` check rather than discovered at render time. A sidechain is the exception: it may tap a unit the device itself feeds. `resolve_feedback` (same file) flags every node on such a cycle through `EngineContext::feedback_nodes` / `set_feedback` and reports each newly looped device once as a `sidechain-loop` notice; a flagged device whose output turns non-finite is silenced and reset with a `non-finite` notice (`plugin_audio_effect.rs`, `plugin_instrument.rs`) instead of failing the engine.

One behaviour worth knowing before you touch a rebuild path: a chain edit **pools** the previous chain's members by UUID, so a device that survives the edit keeps its DSP state. Reordering an effect does not reset the compressor's ballistics or flush the delay's tail. Nodes that genuinely carry no state across a rebuild — the channel strip (its parameters live in the shared `StripParams`), the audio-region player (it reads its track sets live) — are rebuilt fresh instead.

## The device plugin ABI

A device plugin is a `no_std` Rust crate that exports a handful of `extern "C"` functions and imports a fixed list of host functions from the engine. The contract lives in `crates/abi/src/lib.rs`, which describes itself as "the ONE place that holds `unsafe` in the device path" — it turns the host-assigned shared-memory descriptor into safe slices and typed state, so device DSP is written entirely in safe Rust.

Rather than implement the raw exports, a device implements one of three traits and hands it to a render template:

```rust
// crates/abi/src/lib.rs
pub trait Instrument {
    type State;
    fn process_audio(state: &mut Self::State, output: [&mut [f32]; 2], block: &Block);
    fn handle_event(state: &mut Self::State, event: &EventRecord);
    fn init(state: &mut Self::State, sample_rate: f32) {}
    fn parameter_changed(state: &mut Self::State, id: u32, value: ParamValue) {}
    fn field_changed(state: &mut Self::State, id: u32, value: FieldValue) {}
    fn sample_changed(state: &mut Self::State, id: u32, sample: Option<u32>) {}
    fn soundfont_changed(state: &mut Self::State, id: u32, soundfont: Option<u32>) {}
    fn reset(state: &mut Self::State) {}
    fn finish(state: &mut Self::State, output: [&mut [f32]; 2]) {}
}

pub trait AudioEffect {
    type State;
    fn process_audio(state: &mut Self::State, output: [&mut [f32]; 2], block: &Block);
    fn init(state: &mut Self::State, sample_rate: f32) {}
    fn parameter_changed(state: &mut Self::State, id: u32, value: ParamValue) {}
    fn reset(state: &mut Self::State) {}
}

pub trait MidiEffect {
    type State;
    fn transform(state: &mut Self::State, input: &[EventRecord], output: &mut [EventRecord]) -> usize;
    fn init(state: &mut Self::State, sample_rate: f32) {}
    fn parameter_changed(state: &mut Self::State, id: u32, value: ParamValue) {}
}
```

`abi::render_instrument`, `abi::render_effect` and `abi::render_midi_effect` are the templates that adapt each trait to the exported entry point.

The same invariants as before drop out of the shapes, now enforced by the type system rather than by interface hygiene:

- **Instruments produce audio and consume notes.** `process_audio` writes *additively* into the stereo output; `handle_event` applies one note event at its sample offset.
- **Audio effects produce *and* consume audio.** An effect's inputs are *not* in the descriptor — it resolves them by port id through `abi::resolve_input(MAIN_INPUT)` for the through-signal, and through any `bind_sidechain` port for analysis. This port mechanism is what carries sidechain routing.
- **MIDI effects have no audio surface at all.** `transform` maps input events to output events, and the relationship is explicitly not one-to-one: an effect may drop events (a transpose ignores notes falling out of MIDI range rather than clamping them) or produce more than it consumed (an arpeggiator emits a stream from a held chord).

### State, and why there is no allocator

The engine allocates each device instance's state block, zeroed, sized by the device's own `state_size(sample_rate)` export. The device interprets that block as its `State` type. There is no `new` per voice and no allocator in the device path — polyphony is const-generic over fixed storage (see [Voicing](#voicing)).

`init` receives the sample rate once and stashes it; there is no per-call sample-rate argument and no global. This is why a device can be linked once and reused across engine reboots without carrying stale rate assumptions.

### Pull, don't push

The engine does not hand a device a pre-resolved event array. A device **pulls** its own input event stream for a pulse range through the `host_pull_events` import, into a scratch buffer the descriptor points at, and times its own sub-blocks over the quantum's `Block` list. That inversion is what lets a MIDI effect with automated parameters be pulled once per update sub-range rather than once per quantum.

### Linking

`packages/studio/core-wasm/src/device-linker.ts` owns the whole linking ritual — the `dylink.0` parse, the allocator base and stack, relocations, table installation, registration, and the box-type mapping — along with the single authoritative list of host imports a device may use. [Chapter 01 — Devices](./01-engine-processor.md#devices) walks through that mechanism and the raw export surface the linker looks for; this chapter picks up at the trait layer above it.

## Box type → plugin: data, not a visitor

When the box graph says "there's a new effect in this chain," the engine needs a module for that box type. That mapping is **data**, and it has two sources (`packages/studio/core-wasm/src/engine-modules.ts`):

- **Stock plugins** — every manifest in the served catalogue carries its `boxType` and `module`; `PluginPackages.moduleUrl(boxType)` resolves where the module is served (`<plugins folder>/<id>/<module>`, e.g. `/opendaw/plugins/opendaw.compressor/device_compressor.wasm` under the SDK's default folder).
- **Host devices** — the devices that are not schema plugins (the script devices Apparat, Spielwerk and Werkstatt, the WebCLAP bridges, the old Playfield sample slot) sit in the package's own `DEVICES` table of `{url, boxType}` rows, built with the engine.

`loadEngineModules` compiles `engine.wasm` and the host devices at boot. A stock plugin's module loads **when the engine first meets its box**: the worklet asks the main thread for the box type (`fetchDevice` in `WasmEngine.ts`, through `fetchDeviceModule`), which fetches, compiles and caches the module and links it with `linkDevice`, passing the box type so the engine can look it up. **Load order is irrelevant** — the engine reads each unit's chains from the box graph, ordered by the device `index` field.

Three things follow from this being data rather than a dispatch function:

- **An unknown box type falls through to silence, not to a crash.** `Engine::device_for_type` returns `Option`, and the instrument reconcile in `wiring.rs` ends with `_ => self.teardown_unit_wired(unit)`. A box type the catalogue names but no served module realizes is rejected loudly on the main thread (`No module is served for the stock plugin '<boxType>'`); a box type nothing names presents as a track that simply makes no sound.
- **Not every instrument box is a plugin.** Before consulting the modules, the reconcile checks four box types it handles itself: `AudioBusBox` (a submix bus), the registered composites, `TapeDeviceBox`, and `MIDIOutputBox`. Tape is the notable one — audio-region playback is engine-side, handled by `crates/engine/src/audio_region_player.rs` (the audio-track analog of the note sequencer), so `TapeDeviceBox` has no module.
- **The `boxType` strings are a cross-language contract.** They are matched against the box graph's box names (`box.name`, e.g. `"CompressorDeviceBox"`). A schema's class name, its manifest's `boxType` and the projects that store it must agree.

## Two factory layers (don't conflate)

There are still *two* things called "factory" in the device code, and they now sit on opposite sides of a language boundary:

| Layer | Lives in | Role |
|---|---|---|
| **Catalogue / `DEVICES` table** | the plugin's `plugin.json`; `packages/studio/core-wasm/src/engine-modules.ts` for host devices | Box type → wasm module (audio thread) |
| **`EffectFactory` / `InstrumentFactory`** | `core` (effects), `adapters` (instruments) | Adds the device to the project (main thread) |

The main-thread factories are what the UI calls when the user clicks "+ Add Effect"; their job is to construct a new box, set its initial state, and wire its `host` pointer to the device chain. Neither one knows anything about DSP.

### `EffectFactory`

```typescript
// packages/studio/core/src/EffectFactory.ts
export interface EffectFactory extends DeviceFactory {
    readonly separatorBefore: boolean
    readonly external: boolean
    readonly type: "audio" | "midi"

    create(project: Project, host: Field<EffectPointerType>, index: int): EffectBox
}
```

Concrete factories are in `packages/studio/core/src/EffectFactories.ts`. A stock entry takes its menu facts (name, icon, descriptions, manual) from the plugin's manifest through `PluginCatalogue.stockFactory(key, rest)`, and creates its box through the schema. In outline, the Compressor entry is:

```typescript
export const Compressor: EffectFactory = PluginCatalogue.stockFactory("Compressor", {
    separatorBefore: false,
    external: false,
    type: "audio",
    boxName: "CompressorDeviceBox",
    create: ({boxGraph, rootBoxAdapter}, hostField, index): EffectDeviceSchemaBox =>
        PluginDevices.createStockEffect(boxGraph, "CompressorDeviceBox", hostField, index, "Compressor",
            {groove: rootBoxAdapter.groove.box})
})
```

`PluginDevices.createStockEffect` creates the schema box with the schema's defaults, sets `label` and `index`, refers `host` to `hostField`, and applies the manifest's create rules (the last argument names the project boxes those rules may point at, such as the project groove). `hostField` is the chain's "slot" the box should point to ([chapter 02 — pointers and PointerHub](./02-box-system.md#pointers-and-pointerhub)) — that's how the chain knows the new box belongs to it. `EffectFactories.ts` exposes 20+ such factories grouped into `MidiNamed` / `AudioNamed` / etc. for the menu.

### `InstrumentFactory`

```typescript
// packages/studio/adapters/src/factories/InstrumentFactory.ts
export interface InstrumentFactory<A = any, INST extends InstrumentBox = InstrumentBox>
    extends DeviceFactory {

    trackType: TrackType
    create: (boxGraph: BoxGraph<BoxIO.TypeMap>,
             host: Field<Pointers.InstrumentHost | Pointers.AudioOutput>,
             name: string,
             icon: IconSymbol,
             attachment?: A) => INST
}
```

Slightly different because instruments are *track roots* — you create a track around them, not an effect into an existing track. The `trackType` tells the project what kind of track to create (audio, MIDI, etc.), and `attachment` carries any extra payload like a SoundFont file pointer.

## Worked example: Compressor end to end

Four artifacts in one folder, `crates/stock-devices/device-compressor/`. The pattern is identical for every audio effect.

**1. Manifest** (`plugin.json`): `key: "Compressor"`, `kind: "audio-effect"`, `boxType: "CompressorDeviceBox"`, `module: "device_compressor.wasm"`, `editor: "editor.js"`, plus the name, icon, descriptions and manual path the menu shows.

**2. Schema** (`schema.json`): the box class `CompressorDeviceBox` with the common effect fields at keys 1–5 (`host`, `index`, `label`, `enabled`, `minimized`), the DSP parameters (`lookahead`, `automakeup`, `autoattack`, `autorelease`, `inputgain`, `threshold`, `ratio`, `knee`, `attack`, `release`, `makeup`, `mix`) and a `sideChain` pointer. Each parameter field carries its range and its display:

```json
"15": {
    "type": "float32", "name": "threshold", "value": -10,
    "constraints": {"min": -60, "max": 0, "scaling": "linear"}, "unit": "dB",
    "parameter": {"name": "Threshold", "unit": "db", "fractionDigits": 2}
}
```

(Field numbers are stable forever — see [chapter 02 critical invariants](./02-box-system.md#critical-invariants).)

**3. Parameters** — no device code. `PluginAudioEffectAdapter` hands the box to `SchemaParameters.create`, which turns every `parameter` field into an `AutomatableParameterFieldAdapter` with a `ValueMapping` built from `constraints` (range and scaling) and a `StringMapping` built from `parameter` (unit, fraction digits, labels). Code reaches one by its field name:

```typescript
const adapter = project.boxAdapters.adapterFor(box, PluginAudioEffectAdapter)
const threshold = SchemaParameters.knob(adapter.parameters, "threshold") // a number parameter
const lookahead = SchemaParameters.toggle(adapter.parameters, "lookahead") // a boolean one
```

The `StringMapping` is what the UI uses for "+0.0 dB" vs "-12.4 dB" formatting. A field that is not a parameter is read by name too: `DeviceFields.typed(box, "threshold", Float32Field)` (`lib-box`), or `PluginBoxes.fieldAt(box, "a.b.3")` for a path through nested objects and arrays.

**4. DSP** (`crates/stock-devices/device-compressor/src/lib.rs`):

A faithful port of the CTAGDRC compressor, implementing `AudioEffect`. Note that the *field keys* and the *value mappings* appear here too, in Rust:

```rust
const THRESHOLD_FIELD: [u16; 1] = [15];
const RATIO_FIELD: [u16; 1] = [16];
const SIDE_CHAIN_FIELD: [u16; 1] = [30];

const THRESHOLD_MAPPING: Linear = Linear {min: -60.0, max: 0.0};
const RATIO_MAPPING: Exponential = Exponential {min: 1.0, max: 24.0};
```

Parameters are bound once, in `init`, by field path — the device asks the host for an id and stores it:

```rust
fn init(state: &mut CompressorState, sample_rate: f32) {
    state.ballistics = LevelDetector::new(sample_rate);
    state.gain_computer = GainComputer::default();
    // ...
    state.threshold_id = abi::bind_parameter(&THRESHOLD_FIELD);
    state.ratio_id = abi::bind_parameter(&RATIO_FIELD);
    state.sidechain_id = abi::bind_sidechain(&SIDE_CHAIN_FIELD);
    state.editor_id = abi::bind_broadcast(&EDITOR_FIELD, 3);
}
```

`abi::bind_parameter(path)` subscribes the device to that box field's automation and returns an id. `abi::bind_sidechain` registers an *audio input port* the device later resolves. `abi::bind_broadcast` allocates a telemetry slot — that's how the compressor's live gain-reduction meter reaches the UI, over the `engine-live-data` channel from [Ch. 03](./03-cross-thread-protocols.md#the-engines-rpc-channels).

Derived state is recomputed in `parameter_changed`, dispatched on the stored ids:

```rust
fn parameter_changed(state: &mut CompressorState, id: u32, value: ParamValue) {
    if id == state.threshold_id {
        state.gain_computer.set_threshold(float_value(value, &THRESHOLD_MAPPING));
    } else if id == state.ratio_id {
        state.gain_computer.set_ratio(float_value(value, &RATIO_MAPPING));
    } else if id == state.attack_id {
        state.attack_ms = float_value(value, &ATTACK_MAPPING);
        if !state.autoattack { state.ballistics.set_attack(state.attack_ms * 0.001); }
    }
    // ...
}
```

This is the **performance contract** ([chapter 01 — performance constraints](./01-engine-processor.md#performance-constraints-read-these-before-you-write-dsp)): heavy work (filter coefficient recomputation) lives in `parameter_changed`, called only when something actually changes. `process_audio` is a tight sample loop.

`ParamValue` carries the distinction that used to be implicit: `Unit` is the uniform `0..1` automation value the device maps through its own `ValueMapping`, while `Int` / `Float` / `Bool` are a box field's already-real value to use directly. `float_value(value, &MAPPING)` handles both.

`process_audio` resolves its inputs by port and works in absolute quantum coordinates:

```rust
fn process_audio(state: &mut CompressorState, output: [&mut [f32]; 2], block: &Block) {
    let Some(input) = abi::resolve_input(MAIN_INPUT) else {return};
    let sidechain = abi::resolve_input(state.sidechain_id);
    // ... block.s0 .. block.s1
}
```

DSP helpers come from the `dsp` crate — `dsp::ctagdrc` supplies `LevelDetector`, `GainComputer`, `DelayLine`, `LookAhead` and `SmoothingFilter`, mirroring the helper set the TypeScript implementation used.

**Registration**: the folder itself. `@opendaw/stock-plugins` builds `device_compressor.wasm` and `editor.js` into `dist/plugins/opendaw.compressor/` and lists the manifest and schema in `catalogue.json`; nothing is registered by hand for the engine. The one entry outside the folder is **`EffectFactories.Compressor`** (shown above) — the "Add Effect → Compressor" menu entry and the factory SDK code passes to `project.api.insertEffect`.

That's the entire surface. Save/load, undo/redo, automation, parameter UI rendering, drag-to-reorder — all handled by the generic infrastructure because the device follows the standard shape.

### The duplication is the contract

Field key `15` appears in `schema.json` and again in the Rust crate as `THRESHOLD_FIELD`. The threshold's `-60..0` range appears in the schema's `constraints` (from which the TypeScript parameter's `ValueMapping` is built) and again in Rust as `THRESHOLD_MAPPING`. Nothing checks that these agree.

That is worth knowing before you change either side. A mismatched field key binds the wrong parameter; a mismatched range makes an automation lane's displayed value disagree with what the DSP hears. Change them together.

## Channel strip and aux sends

`ChannelStripProcessor` (`crates/engine-env/src/channel_strip.rs`) sits at the end of every unit's audio chain and applies volume, panning and mute. It is deliberately a dumb DSP node: it holds no box knowledge and reads a shared `StripParams` the engine keeps in sync with the `AudioUnitBox`.

```rust
fn retarget(&mut self, volume_db: f32, panning: f32, muted: bool) {
    let gain = db_to_gain(volume_db);
    self.gain_left.set((1.0 - panning.max(0.0)) * gain, self.processing);
    self.gain_right.set((1.0 + panning.min(0.0)) * gain, self.processing);
    let silent = muted || self.params.forced_silent.get();
    self.mute_gain.set(if silent {0.0} else {1.0}, self.processing);
}
```

Four things to notice:

- **Pan is a linear balance law, not constant power.** `gain_left = (1 - max(0, pan)) * volume` reduces one side as the pan moves toward the other; centre is unity on both channels. Mean energy isn't preserved across the field, but it's cheap and predictable.
- **Mute, solo and automation collapse to one ramp.** Rather than branch per sample, the strip precomputes a single `silent` boolean into `mute_gain`. All three gains are `LinearRamp`s so parameter moves de-click, and `set` no-ops on an unchanged target.
- **Automation is a closure, not a poll.** `StripAutomation` holds an optional `Rc<dyn Fn(f64) -> f32>` per parameter, swapped in by the engine binding when a Value track attaches. `None` means "not automated, use the static field."
- **A paused transport holds, it doesn't re-read — except right after a locate.** The update clock is gated on the transporting flag, so an automated parameter keeps its last resolved value rather than sampling the free-running paused position. Static edits (a mute click) still apply. `retarget_held` is that path. A `set_position` on a stopped transport opens the clock for exactly one quantum (`paused_locate`, fired at the block start), so automated parameters take their value at the new position without playing.

The strip does **not** decide solo. Solo is a cross-unit fact — it silences *other* strips — so the strip only reads a `forced_silent` flag that the engine resolves for it.

`AuxSendProcessor` (`crates/engine-env/src/aux_send.rs`) is structurally the same node with a smaller surface: send gain (dB) plus send pan, no mute or solo of its own (the engine silences it with its unit under solo), the same linear balance law and the same `LinearRamp` de-clicking. It taps the unit's post-effects buffer before the strip (`routing` Pre) or the strip's output (`routing` Post, the box default), and its output is summed into the target bus.

### Solo resolution

The global solo coordinator is `Engine::update_solo` in `crates/engine/src/audio_unit/mod.rs`. It runs off-render, when a `solo_dirty` flag is set by a field edit or by routing having changed, and it is O(units + routing edges).

The rule is not simply "silence everything unsoloed" — it's a graph walk in both directions:

- **Outputs.** A soloed unit keeps everything it feeds audible, recursively: its output-bus chain, the buses it aux-sends into, and its Sinks' targets. Solo a track and you still hear it through its submix bus, with its reverb return.
- **Inputs.** A soloed *bus* keeps its feeders audible, recursively — both units routed to it and units aux-sending into it. Solo a reverb return and you still hear what's feeding it.
- **Members.** The units routed into a soloed bus, at any depth, also start the output walk, so they keep their FX returns. A unit that only aux-sends into the bus does not: it is heard through the bus, its other sends' targets and a bus its own output feeds stay silent unless the walk reaches them (`update_solo` in `crates/engine/src/audio_unit/mod.rs`; the main-thread `Mixer` follows the same rule).

Units kept audible this way are marked `virtual_solo`. The final assignment:

```rust
let silent = has_solo && !(entry.solo || virtual_solo[index] || entry.is_output);
entry.params.forced_silent.set(silent);
```

The terminal output unit is always exempt, and its own solo field does not count toward `has_solo`.

`forced_silent` covers the strip only, so a silenced unit's taps are silenced beside it: its Pre and Post aux sends and its Sinks feed nothing, de-clicked by the same ramps. A Pre send taps the buffer before the strip and would otherwise still reach a bus the solo keeps open. Automated solo is handled separately by `resolve_automated_solo`, called once per playing quantum, because solo can't resolve inside a single strip the way volume and mute can.

> Note for anyone grepping: `packages/studio/core/src/Mixer.ts` is a *different* `Mixer` — a main-thread registry that mirrors resolved silence into the mixer UI. It does not participate in rendering.

## AudioBus

`AudioBusProcessor` (`crates/engine-env/src/audio_bus_processor.rs`) is a summing node. It owns an output buffer and a list of shared source buffers added via `add_audio_source`; each render it clears its output and sums the sources into it. Topological ordering guarantees the sources are rendered before the bus runs.

Buses are how aux sends route: every send writes into a bus, the bus has its own device chain (effects + channel strip), and the bus output is routed onward. A bus can also be disabled, in which case it outputs silence while its children keep their state — that's how a composite device is bypassed.

This is also why an `AudioBusBox` shows up as a unit's *input* device alongside the real instruments: a bus *is* the source from the audio unit's perspective. It just happens to receive from sends and routed units instead of generating from notes.

## MIDI device chain

Symmetric to the audio chain but simpler — no sends, no channel strip, no buses. The note path is built by the same `wiring.rs` reconcile, from the unit's `midi-effects` collection ordered by device `index`.

The pieces live in `crates/engine-env/`:

- `note_sequencer.rs` — the unit's note source, reading the bound note regions. [Chapter 01 — Note scheduling](./01-engine-processor.md#notesequencer) covers how it resolves regions into events.
- `note_event_source.rs` / `note_event_instrument.rs` — the source/target glue between a note producer and an instrument.
- `clip_sequencer.rs` — clip-launch sequencing.

MIDI effect plugins sit between them, wired through `crates/engine/src/plugin_midi_effect.rs`. As described in the ABI section, the chain is **pull**-based: a downstream node asks its upstream for events over a pulse range, rather than the sequencer pushing a resolved array forward. An effect with automated parameters is therefore pulled once per update sub-range, which is what makes automated arpeggiator settings sample-accurate rather than quantum-accurate.

## Voicing

Polyphonic instruments need to manage multiple simultaneous voices. `crates/voicing/src/lib.rs` is a heap-free port of the voicing framework, const-generic over the polyphony so each device picks its own voice and stack counts:

| Item | Role |
|---|---|
| `Voice` (trait) | A single voice's per-note DSP — `start`, `stop`, `force_stop`, `start_glide`, `process` |
| `VoicingStrategy` (trait) | The allocation policy |
| `PolyphonicStrategy<V, VOICES>` | Fixed pool with free-slot search, voice stealing, and glide-from-released |
| `MonophonicStrategy<V, STACK>` | One voice plus a held-note stack with legato glide |
| `VoiceUnison<V, U>` | N detuned/spread sub-voices played as one note — itself a `Voice`, so it nests into either strategy |
| `Voicing<V, VOICES, STACK>` | The runtime dispatcher that switches strategies by `VoicingMode` |

The framework owns **fixed** voice storage inside the device's zeroed state block and allocates, steals and frees by index. There is no `new` per note and no allocator — which is the whole reason it can run in a `no_std` device.

`process` returns `true` once a voice has fully decayed, and the strategy uses that return to reclaim the slot. `start_glide` / `current_frequency` carry portamento across both legato and voice reuse.

`Voicing::set_mode` is what makes a mono ↔ poly switch possible without tearing down the instrument.

## Composites

A composite is a device box that hosts a *collection* of child devices rather than mapping to a single plugin. The engine learns these **as data** — no engine code is composite-specific, and no plugin exists for the container itself.

`CompositeSpec` (`packages/studio/core-wasm/src/engine-modules.ts`) describes an instrument composite: the child collection's host field, the child field its order and routing read, and optional per-child `enabled` / `mute` / `solo` keys. Two are registered:

- **`PlayfieldDeviceBox`** — its pads are cells (`InstrumentCompositeCellBox` at field 11, `PlayfieldDeviceBox.pads`), each holding its own MIDI effects, an instrument (a Nano when created as a sample pad, any instrument otherwise) and its own audio effects, with a strip on the cell (gain, pan, mute, solo, exclude). A pad receives its `index` note as its `key` and plays only that note; exclude pads choke each other. The old self-hosting slots (`PlayfieldSampleBox` → `device_playfield_sample.wasm`, still registered) are migrated into pads on load: the adapter's `cells` lists the pads, and its deprecated `samples` (the old slots) reads empty once a project has loaded.
- **`InstrumentCompositeBox`** — a generic instrument bundle whose children are cells (`InstrumentCompositeCellBox`), each wrapping one instrument plus its own MIDI and audio effect chains and a strip (gain, pan, mute, solo — mute and solo silence at the strip, the layer keeps running). Layers read launched clips through a shared, non-advancing read; the engine advances the clip machine once per block.

`EffectCompositeSpec` describes an effect composite: an audio or MIDI effect hosting entries that each run their own chain **in parallel**, mixed back against the dry signal. The `distributor` field selects how the input reaches the entries, and three are registered:

| Box type | Distributor | Behaviour |
|---|---|---|
| `AudioEffectCompositeBox` | `Broadcast` | Input goes to every entry; outputs sum into the wet mix |
| `StereoCompositeBox` | `Stereo` | Entry 0 gets left, entry 1 gets right |
| `FrequencySplitBox` | `Frequency` | Linkwitz-Riley crossovers split into one band per entry, low to high |

The implementations are `crates/engine/src/composite.rs` and `crates/engine/src/effect_composite.rs`. Entries carry their own gain, pan, mute and solo, resolved across siblings by the same `forced_silent` mechanism the channel strip uses.

The payoff of the data-driven design: **a new parallel container is a registration, not engine code.** Adding one means a forge schema plus a spec entry — the engine hardcodes no box name and no field key.

## Script devices

Three devices — **Werkstatt** (audio effect), **Apparat** (instrument), **Spielwerk** (MIDI effect) — let the user write the DSP or note-sequencing code inside the box.

**Their box structure** carries the standard device fields plus:

- **`code`** — a `StringField` holding the user's script.
- **`parameters`** (key 11) and **`samples`** (key 12) — pointer hubs that child boxes (`WerkstattParameterBox`, `WerkstattSampleBox`, …) attach to, one per name the script declares.

`ScriptCompiler` (`packages/studio/adapters/src/ScriptCompiler.ts`) parses the script's header to extract declared parameter and sample names, then reconciles the box graph: adds missing parameter boxes, removes orphaned ones, ensures pointer links are correct. It does not execute the code.

`crates/engine/src/script_device.rs` is the engine's side of the dynamic declaration. It enumerates each hub's children and binds them through the *ordinary* parameter and sample machinery, keyed by declaration index — so automation, value mappings and sample residency behave identically to a fixed device. The only difference is the binding source: child boxes rather than the device's own field paths.

Execution is the interesting part. The three Rust device crates do **no DSP**. Per block they call `host_script_*` env imports implemented by `packages/studio/core-wasm/src/script-bridge.ts`, which runs the user's `Processor` — registered by the app at `globalThis.openDAW.<registry>[uuid]` — directly over the engine's linear memory. The bridge hot-swaps on the registry's `update` counter and validates output (NaN or overflow becomes silence).

This is the one place the engine's zero-JS-in-render rule is relaxed, and it is contained entirely to the bridge plus three thin device crates. If you are adding anything else that wants to call into JavaScript from the render path, this is the precedent to argue against, not the one to copy.

## NAM (Neural Amp Modeler)

`crates/stock-devices/device-neural-amp/src/lib.rs` does the wrapper DSP — input/output gains, mono downmix, dry/wet mix — and calls `host_nam_*` imports implemented by `packages/studio/core-wasm/src/nam-bridge.ts`. The bridge runs `@opendaw/nam-wasm` (NeuralAmpModelerCore) as its **own** WebAssembly instance beside the engine, because an Emscripten build cannot link against the engine's own linear memory. Per chunk it copies at most 128 samples per channel between the two memories — negligible against the inference cost.

WebCLAP is the second device built this way: `crates/stock-devices/device-wclap` and `device-wclap-instrument` (shared `crates/wclap-common`) do no DSP and call `host_wclap_*` imports implemented by `packages/studio/core-wasm/src/wclap/wclap-bridge.ts`, which instantiates a CLAP plugin compiled to wasm32 as its own instance per device box (a WASI preview1 shim in `wasi-shim.ts`, the CLAP struct layout for ILP32 in `clap-abi.ts`, host callbacks entered through the funcref trampoline in `trampoline.ts`). The first three patterns apply (one instance per device box uuid, the module fetched on the first load for a url, pass-through until loaded); the fourth does not — the url, the clap id and the base64 state blob are decoded to JavaScript strings in the bridge. The bridge, not the engine, resolves parameter values: the engine hands it the raw kind, value and modulation sum, a unit value is mapped into the reported `[min, max]`, and the modulation goes out as a separate `PARAM_MOD` event for parameters flagged modulatable and is folded into the value (clamped) for the rest.

Four patterns worth copying if you integrate other heavy WASM:

1. **Identity is the device box UUID.** `host_nam_create(uuidPtr)` returns a handle keyed by UUID, so a rebind reuses the existing instance and its already-prewarmed model rather than reloading.
2. **The module loads lazily, on first use.** Nothing is fetched until a model is actually delivered.
3. **Passthrough while loading, live only.** Until the module is ready, `host_nam_process` reports not-loaded and the device passes audio through unchanged. Silence is not acceptable for an effect; passthrough is. An offline render must not pass through, so the offline worker hands the module load to its resource tracker (`NamBridges`' `track` callback, passed by `instantiateWasmEngine`) and the worker's `render` and `step` handlers (behind `start`, `renderSection`, `render` and `step`) wait for pending loads again after the settle quanta that may deliver the model (`packages/studio/core-wasm/src/offline-worker.ts`): an export is processed from its first sample.
4. **Model JSON never becomes a JavaScript string.** It arrives as raw UTF-8 bytes out of the engine's memory (via `observe_target_string` on the device's model pointer) and is copied straight into the NAM heap — the worklet scope has no `TextDecoder`. Byte-identical redeliveries are skipped.

## Special processors

A few nodes don't fit the "device in a chain" model but are worth knowing:

**Frozen playback** (`crates/engine/src/frozen.rs`). A frozen unit plays pre-rendered PCM instead of running its instrument and effects. The freeze itself is a one-stem offline render with `skipChannelStrip`, so the unit's *live* channel strip still applies afterwards — you can keep riding the fader on a frozen track. The read position re-seats from the tempo map on any discontinuity, so seeks, loops and tempo automation stay sample-exact. The PCM is delivered via the `setFrozenAudio` engine command described in [Ch. 03](./03-cross-thread-protocols.md#the-engines-rpc-channels) and copied into the wasm heap worklet-side.

**Input monitoring** (`crates/engine/src/monitor.rs`). The worklet stages up to 8 live input channels into a shared buffer before each render. A unit in the monitoring map carries a `MonitorMix` node that adds its mapped channels into the unit's chain-*start* buffer — post-instrument, pre-effects — so the monitored input runs through the unit's own effect chain and strip. After the render the engine copies each mapped unit's strip output into a monitor output buffer, which the worklet forwards on its **second** output back to the main thread's `MonitoringRouter`. A unit monitored this way is unwired from its output bus, aux sends and audio sinks for as long as it is (`returns_through_monitor` in `crates/engine/src/lib.rs`), so the input reaches the speakers once; a frozen unit keeps its routes.

A bare `engineWorklet.connect(destination)` takes output 0 only (Web Audio's default output index), so the monitor return reaches nothing unless output 1 is connected by name. `connect(destination, 0)` says the same thing explicitly.

**MIDI output** (`crates/engine/src/midi_output.rs`). Engine-side like the tape, producing no audio: it pulls the unit's note stream per block, converts note lifecycle events to raw MIDI messages, and queues them for the worklet to drain (`midi_out_count` / `midi_out_take`). From there they go into `packages/studio/core-processors/src/MIDISender.ts` — a single-producer, single-consumer ring over a `SharedArrayBuffer` — unchanged by the engine rewrite, because it only ever dealt in packed MIDI bytes.

The same Rust file carries the transport clock: scheduled Start / Stop / SongPosition on the engine's play, stop and seek paths, plus 24-PPQ clock ticks over transporting blocks, gated on the `MIDIOutputBox`es connected to `RootBox.outputMidiDevices` with `sendTransportMessages` set and a non-empty `id`.

## How to add a new effect (full walkthrough)

Adding `SidechainCompressor` as a stock audio effect. The upstream recipe for this is `packages/studio/stock-plugins/docs/moving-a-stock-device.md`; read it alongside.

1. **Add pointer types if needed.** If your effect introduces new addressable surfaces, declare them in `packages/studio/enums/`'s `Pointers` enum. Existing pointer types (`AudioEffectHost`, `SideChain`, `Automation`) cover most cases; `schema.json` names them as strings.

2. **The folder** — `crates/stock-devices/device-sidechain-compressor/`. Copy `device-compressor` as the starting point. The Cargo workspace picks the crate up automatically (`crates/Cargo.toml` lists `stock-devices/*` as a glob).

3. **`plugin.json`** — `id` (`opendaw.sidechain-compressor`), `key` (`SidechainCompressor`), `version`, `kind: "audio-effect"`, `name`, `icon`, `brief`, `description`, `manual`, `tags`, `boxType: "SidechainCompressorDeviceBox"`, `module: "device_sidechain_compressor.wasm"` (the crate name with `-` replaced by `_`), `editor: "editor.js"`.

4. **`schema.json`** — one box class, `SidechainCompressorDeviceBox`. Keys 1–5 are the common effect fields (`host` as a mandatory `AudioEffectHost` pointer, `index`, `label`, `enabled`, `minimized`); copy them from Compressor's schema. The DSP fields follow, each automatable one with `pointerRules` accepting `Modulation`, `Automation`, `MIDIControl` and `MacroMapping`, a `value`, `constraints` (`min`, `max`, `scaling`) and a `parameter` block (`name`, `unit`, `fractionDigits`, `labels` for an indexed choice). The sidechain is a `pointer` field with `pointerType: "SideChain"`, not mandatory. The `boxType` in the manifest must match the class name exactly.

5. **DSP** — in `src/lib.rs`, declare the field-key constants and value mappings to match the schema, implement `abi::AudioEffect`, and export the entry points via `abi::render_effect`. Bind parameters in `init` with `abi::bind_parameter` and the sidechain input with `abi::bind_sidechain`; recompute coefficients in `parameter_changed`; resolve inputs by port and run the DSP in `process_audio`.

    Device crates are built as position-independent side modules and need the **nightly** toolchain (`-Zbuild-std=core` rebuilds `core` as PIC); the engine itself stays on stable.

6. **Editor** — `editor/SidechainCompressorEditor.tsx`, a default export `(context: PluginEditorContext) => HTMLElement` for the controls area, using only the context (`ui.knob`, `ui.toggle`, parameters and fields by name) and the shared libraries. Without an `editor` entry the studio shows generic controls.

7. **Build** — `npm run build -w @opendaw/stock-plugins` writes `dist/plugins/opendaw.sidechain-compressor/` and adds the plugin to `catalogue.json`. If your device is missing at runtime and everything else looks right, check that the module is in that folder and the catalogue lists it.

8. **Register the menu entry** in `packages/studio/core/src/EffectFactories.ts`:

    ```typescript
    export const SidechainCompressor: EffectFactory = stockEffect("SidechainCompressor", {
        separatorBefore: false,
        external: false,
        type: "audio",
        boxName: "SidechainCompressorDeviceBox",
        create: ({boxGraph, rootBoxAdapter}, hostField, index): EffectDeviceSchemaBox =>
            PluginDevices.createStockEffect(boxGraph, "SidechainCompressorDeviceBox", hostField, index,
                "Sidechain Compressor", {groove: rootBoxAdapter.groove.box})
    })
    ```

    (`stockEffect` is the file's local wrapper around `PluginCatalogue.stockFactory`.) Add it to the `AudioNamed` export so it appears in the "Add Effect" menu.

No adapter class, no generated box and no engine table entry: the generic `PluginAudioEffectAdapter` reads the parameters from the schema, and the engine finds the module through the catalogue. Save/load, undo, automation, drag-to-reorder and project export all work after step 8 — they're handled by the generic infrastructure that operates on the box graph, not on per-effect code.

## Critical invariants

1. **The plugin folder is the only contract.** Manifest, schema, DSP crate and editor travel together; the generic adapters and the catalogue do the rest. If you find yourself writing a per-device adapter or box class, you have an architecture mistake.
2. **Field keys and value mappings are duplicated across the language boundary, and nothing checks them.** `schema.json` and the Rust crate must agree. Change them together.
3. **`boxType` strings are matched against box names.** The manifest's `boxType`, the schema's class name and the box names stored in projects must agree; a renamed class orphans every project that stored the old name.
4. **Parameter recomputation belongs in `parameter_changed`, not `process_audio`.** Audio threads have ~2.9 ms per quantum. Recomputing IIR coefficients per sample is a great way to burn it.
5. **Devices don't allocate.** State is one engine-allocated, zeroed block sized by `state_size(sample_rate)`; polyphony uses fixed const-generic storage. There is no allocator in the device path.
6. **Effects resolve inputs by port, never from the descriptor.** `abi::resolve_input(MAIN_INPUT)` for the through-signal, a `bind_sidechain` port for analysis. Return early when the input doesn't resolve.
7. **WASM-loaded processors must pass through until ready.** The NAM device passes audio through while its module loads. Silence isn't acceptable for an effect; passthrough is.
8. **Reset clears sounding state, not bindings.** `reset` on a transport stop drops voices, tails, filter history and detectors — but keeps parameter ids, resolved values and the sample rate.
9. **Solo is resolved by the engine, not by the strip.** A strip only reads `forced_silent`. Any new routing that can affect audibility must arm `solo_dirty` so the walk re-runs.
10. **Channel-strip and aux-send pan are a linear balance law.** If a contributor expects equal-power pan, it doesn't behave that way. Document any exceptions explicitly.
11. **MIDI effects have no audio surface.** `MidiEffect::transform` maps events to events; it's structurally a different chain, and the count relationship is not one-to-one.
12. **A new stock device is a folder plus a menu factory.** Miss the stock-plugins build and the module is never served (the engine reports `No module is served for the stock plugin`); miss the factory and nothing can create the box.

## Further reading

- **`crates/abi/src/lib.rs`** — the device boundary. The header comment documents the full descriptor layout; read it before writing any plugin.
- **`crates/stock-devices/device-compressor/src/lib.rs`** — the most thoroughly-implemented effect; the best reference for parameter binding, `parameter_changed` structure, and sidechain resolution.
- **`crates/engine/src/audio_unit/wiring.rs`** and **`routing.rs`** — how chains, sends, outputs and sidechains are actually built, plus the deferred-resolve ordering.
- **`crates/engine/src/audio_unit/tests.rs`** — a large whitebox suite over the wiring, solo walk and routing. The fastest way to confirm what the engine actually does in a corner case.
- **`packages/studio/core-wasm/src/device-linker.ts`** — the linking ritual and the host-import contract.
- **`packages/studio/adapters/src/devices/plugins/SchemaParameters.ts`**, **`ParameterAdapterSet.ts`** and **`ValueMapping`** / **`StringMapping`** — how a schema's `parameter` facts become automatable parameters; understanding these unlocks a lot of UI code too.
- **`packages/studio/stock-plugins/docs/moving-a-stock-device.md`** — the upstream recipe for a stock plugin folder, including devices that own extra box types (Euclid) and MIDI effects.
- **[Ch. 01 — Engine Processor](./01-engine-processor.md)** — for how the chains, phases and topological sort actually run the device graph.
- **[Ch. 11 — Effects](../11-effects.md)** — the same device layer from an SDK consumer's point of view.
