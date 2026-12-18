# Effects

> **Skip if:** you're not implementing audio effects
> **Prerequisites:** Chapter 07 (Building a Complete App)

## Table of Contents

- [Architecture Overview](#architecture-overview)
- [Available Effect Types](#available-effect-types)
- [Creating and Adding Effects](#creating-and-adding-effects)
- [Track Integration](#track-integration)
- [Master Bus Integration](#master-bus-integration)
- [Delay Compensation](#delay-compensation)
- [UI Controls](#ui-controls)
- [Code Examples](#code-examples)
- [Built-in Effect Reference](#built-in-effect-reference)
  - [Werkstatt](#werkstatt)
  - [Spielwerk](#spielwerk)
  - [Tone3000](#tone3000)

---

## Architecture Overview

OpenDAW provides a comprehensive audio effects system with both **MIDI Effects** and **Audio Effects**. The system is built on a flexible architecture using a **Box Graph** pattern for data representation and **Adapter Pattern** for providing reactive UI bindings.

### Available Effect Types

#### Audio Effects (Process and transform audio signals)

1. **Compressor** - Dynamic range reduction
   - Reduces signal level above threshold
   - Configurable attack, release, ratio, knee
   - Optional lookahead and makeup gain

2. **Delay** - Echo/time-based effects
   - Adjustable delay time with note-based fractions
   - Feedback control for repeating echoes
   - Stereo cross-feedback capability

3. **Reverb** - Spatial/space simulation
   - Room size, damping, pre-delay controls
   - Simulates acoustic reflections
   - Essential for spatial effects

4. **Revamp** - Parametric EQ
   - High-pass filter with variable order
   - Low and high shelves
   - Three bell curves for mid-range shaping
   - Low-pass filter with variable order

5. **Crusher** - Bit reduction/distortion
   - Bit depth reduction
   - Crush amount and boost controls
   - Creates digital artifacts and gritty tones

6. **Fold** - Waveshaping/saturation
   - Drive control for input signal
   - Oversampling for quality
   - Volume compensation

7. **Stereo Tool** - Stereo manipulation
   - Volume, panning, stereo width
   - Phase inversion per channel
   - Stereo mixing algorithm selection

8. **Dattorro Reverb** - High-quality algorithmic reverb
   - Based on Jon Dattorro's plate reverb algorithm
   - Modulation for lush, animated tails
   - Extensive diffusion controls

9. **Tidal** - LFO modulator/tremolo
   - Variable waveform shape (sine to square)
   - Stereo phase offset for auto-pan
   - Wide rate range for tremolo effects

10. **Maximizer** - Brick-wall limiter
    - True peak limiting
    - Lookahead mode for transparency
    - Essential for mastering chains

11. **Gate** - Noise gate / ducker
    - Attenuates signals below a threshold
    - Side-chain input support
    - Inverse (ducking) mode

12. **Tone3000** (NeuralAmp) - Amp / pedal / cab modeling
    - Runs Neural Amp Modeler (NAM) `.nam` models in the AudioWorklet
    - Loadable from local files or the Tone 3000 online marketplace
    - Mono or stereo processing

13. **Vocoder** - Analysis / synthesis vocoder
    - Independent carrier and modulator inputs
    - Classic "talking instrument" cross-synthesis

14. **Waveshaper** - Nonlinear distortion
    - Selectable transfer functions (hardclip, soft, sine, …)
    - Drive (input gain) and output level compensation
    - Dry/wet mix

15. **Modular** - Custom audio effect designer
   - Visual modular environment
   - Connect modules together
   - Create custom signal processors

16. **WebCLAP** - Hosts a CLAP plugin compiled to WebAssembly
    - `WclapDeviceBox` holds the bundle url (`.wclap.tar.gz`), the plugin id and the
      plugin's own state blob; every automatable parameter is a `WclapParameterBox` child
      created from the parameter list the plugin reports once it loads
      (`EffectFactories.Wclap`; the same plugin format hosts instruments through
      `InstrumentFactories.Wclap`)
    - Runs as its own WebAssembly instance beside the engine; passes audio through until
      the plugin is up, and on a failed load

17. **Werkstatt** - Scriptable audio effect
    - User-written JavaScript DSP code
    - Uses `// @param` and `// @sample` comment declarations for parameters
    - Custom audio signal processing

#### MIDI Effects (Process and transform MIDI note data)

1. **Arpeggio** - Rhythmic note sequence generation (optionally following the project's chord track)
2. **Note Filter** - Key-range filter, transpose or single key
3. **Pitch** - MIDI note pitch shifting
4. **Scale Matrix** - Moves every note onto the nearest key of a scale (its own or the project key)
5. **Velocity** - MIDI velocity manipulation
6. **Zeitgeist** - Time/groove distortion
7. **Spielwerk** - Scriptable MIDI effect
   - User-written JavaScript MIDI processing
   - Uses `// @param` comment declarations for parameters

### Data Model - Box-based Storage

Effects are defined using the **Box Graph** pattern:

- **Effect Box** - Data container for effect parameters
  - Every stock effect is a plugin: its box is an `EffectDeviceSchemaBox` (`@opendaw/lib-box`), built from the
    device's `schema.json`, with no generated class of its own
  - Its `name` is the device's box name: `box.name === "CompressorDeviceBox"` tells the devices apart
  - Contains Fields for parameters (float32, int32, boolean, objects), reached by their schema name:
    `DeviceFields.typed(box, "threshold", Float32Field)` (`@opendaw/lib-box`), or a dotted path into nested
    objects and arrays with `PluginBoxes.fieldAt(box, "lowBell.gain")` (`@opendaw/studio-adapters`)
  - The common fields (`host`, `index`, `label`, `enabled`, `minimized`) are getters of the box class
  - The script devices (Werkstatt, Spielwerk), Modular and the WebCLAP host keep box classes of their own in
    `@opendaw/studio-boxes`

- **Effect Factory** - Creates effect instances
  - Located in: `@opendaw/studio-core` (EffectFactories.ts)
  - Defines default properties (name, icon, description)
  - Handles effect instantiation and initialization

### Adapter Pattern - Reactive Bindings

Effects use the Adapter pattern to provide reactive properties:

- **Device Adapter** - Wraps effect boxes with observable properties
  - Located in: `@opendaw/studio-adapters`
  - One adapter per kind for every stock device: `PluginAudioEffectAdapter`, `PluginMidiEffectAdapter`
    (and `PluginInstrumentAdapter` for instruments), from `project.boxAdapters.adapterFor(box, PluginAudioEffectAdapter)`
  - Its `parameters` hold the schema's parameters; look one up by field name with
    `SchemaParameters.knob(adapter.parameters, "threshold")` (a number) or `SchemaParameters.toggle(...)` (a boolean)
  - Each parameter includes ValueMapping and StringMapping for conversion
  - Exposes state fields: enabled, minimized, label, index

- **Parameter Adapter** - Individual parameter wrappers
  - Converts between different value ranges (linear, exponential, unipolar, bipolar)
  - Provides string representations (dB, %, Hz, etc.)
  - Supports automation and MIDI learning

### Integration - Effect Chain Processing

The runtime side lives in the WASM engine (`@opendaw/studio-core-wasm`): it links one wasm
module per device box type, orders each chain by the boxes' `index` fields, routes audio
through the enabled effects, and rewires when effects are added/removed. The box graph and
the adapters above are the only surface an application touches — the engine mirrors them.

### Key Concepts

#### Observable Pattern

All state changes use the Observable pattern for reactivity:

```typescript
// Subscribe to changes
const subscription = effectParameter.subscribe((value) => {
  console.log("Value changed to:", value);
});

// Get current value
const currentValue = effectParameter.getValue();

// Modify within transaction
project.editing.modify(() => {
  effectParameter.setValue(newValue);
});
```

#### Parameter Wrapping

Each effect parameter is wrapped with:
- **ValueMapping** - Converts between storage and display ranges
  - `linear(min, max)` - Linear scaling
  - `exponential(min, max)` - Exponential scaling for frequency/time
  - `unipolar()` - 0 to 1 range
  - `bipolar()` - -1 to 1 range
  - `DefaultDecibel` - Decibel scaling

- **StringMapping** - Converts values to display strings
  - `decible` - "dB" suffix
  - `percent()` - "%" suffix
  - `numeric({unit, fractionDigits})` - Formatted numbers
  - Custom mapping for indexed values

#### Device Host Pattern

Effects are contained within a Device Host, which can be:
- **AudioUnitBox** - Instrument with effects chain
- **AudioBusBox** - Master or auxiliary bus with effects

Each effect has a `host` pointer field that references its container.

### Package Organization

| Layer | Package | What it provides |
|-------|---------|-----------------|
| **Box (data)** | `@opendaw/lib-box` | `EffectDeviceSchemaBox` for every stock effect (told apart by `box.name`), fields by name through `DeviceFields.typed`; `PluginBoxes.fieldAt` (`@opendaw/studio-adapters`) for dotted paths |
| **Factory** | `@opendaw/studio-core` | `EffectFactories`, `EffectBox` (union type) — creation and defaults |
| **Adapter (UI)** | `@opendaw/studio-adapters` | `PluginAudioEffectAdapter` / `PluginMidiEffectAdapter`, parameters through `SchemaParameters` — reactive bindings, ValueMapping |
| **Processor (DSP)** | Internal (not directly imported) | Audio processing in the AudioWorklet thread |

### Flow Diagram

```
User creates effect via UI
         ↓
EffectFactory.create() instantiated
         ↓
Effect Box created in BoxGraph
         ↓
Box Adapter wraps box with reactive properties
         ↓
Your UI renders parameter controls
         ↓
User adjusts parameters in editing.modify() transaction
         ↓
Observable updates propagate changes
         ↓
DSP Processor updates in audio thread
         ↓
Audio processed through effect chain
         ↓
Output generated
```

### Integration Points

1. **Track Integration** - Effects are added to tracks via AudioUnitBox
2. **Master Integration** - Master effects via AudioBusBox for main output
3. **Automation** - Effects support parameter automation via Value Tracks
4. **MIDI Learning** - Effects support MIDI CC mapping
5. **Presets** - Full state serializable via Box Graph

### Performance Considerations

- Effects are processed in order within the audio unit's effect chain (ordered by the boxes' `index` fields)
- Disabled effects are automatically bypassed (not wired into chain)
- Effect state synchronization uses subscription-based updates
- Real-time processors run in audio thread with proper synchronization

---

## Available Effect Types

### Compressor

**Purpose:** Reduces the dynamic range of audio by attenuating signals above a threshold.

**Factory Reference:** `EffectFactories.AudioNamed.Compressor`

**Parameters:**

| Parameter | Type | Range | Default | Unit | Automatable | Description |
|-----------|------|-------|---------|------|-------------|-------------|
| lookahead | boolean | - | false | - | yes | Enable lookahead mode for pre-processing. Toggling crossfades over 15 ms, click-free |
| automakeup | boolean | - | true | - | yes | Automatically adjust makeup gain |
| autoattack | boolean | - | false | - | yes | Automatically adjust attack time |
| autorelease | boolean | - | false | - | yes | Automatically adjust release time |
| inputgain | float32 | -30.0 to 30.0 | 0.0 | dB | yes | Input signal level adjustment |
| threshold | float32 | -60.0 to 0.0 | -10.0 | dB | yes | Level above which compression applies |
| ratio | float32 | 1.0 to 24.0 | 2.0 | ratio | yes | Compression ratio (1:1 to infinity:1) |
| knee | float32 | 0.0 to 24.0 | 0.0 | dB | yes | Soft knee width |
| attack | float32 | 0.0 to 100.0 | 0.0 | ms | yes | Time to reach compression |
| release | float32 | 5.0 to 1500.0 | 25.0 | ms | yes | Time to release compression |
| makeup | float32 | -40.0 to 40.0 | 0.0 | dB | yes | Makeup gain to compensate for reduction |
| mix | float32 | 0.0 to 1.0 | 1.0 | % | yes | Dry/Wet mix percentage |
| side-chain | pointer | - | (none) | - | - | External side-chain input (Pointers.SideChain) |

**Side-chain:** When connected, the compressor uses the side-chain signal for level detection instead of the input. The main input is still what gets compressed. Connect via `DeviceFields.typed(compressorBox, "sideChain", PointerField).refer(otherAudioOutput)`.

**Box and adapter:** an `EffectDeviceSchemaBox` named `"CompressorDeviceBox"` (fields by name with `DeviceFields.typed` from `@opendaw/lib-box`), adapter `PluginAudioEffectAdapter` from `@opendaw/studio-adapters`

**Features:**
- Visual compression curve display
- Real-time metering (input, output, gain reduction)
- Toggle buttons for automatic parameter adjustment
- External side-chain input
- Based on CTAG DRC algorithm

---

### Delay

**Purpose:** Creates echoing effects by repeating the input signal at specific time intervals. Features a two-stage architecture: per-channel pre-delay, followed by a shared ping-pong delay line with feedback.

**Factory Reference:** `EffectFactories.AudioNamed.Delay`

**Main Delay Parameters:**

| Parameter | Type | Range | Default | Unit | Automatable | Description |
|-----------|------|-------|---------|------|-------------|-------------|
| delayMusical | float32 | 0 to 20 | 13 | index | yes | Delay time as an index into the fractions below (the parameter's labels in the schema) |
| delayMillis | float32 | 0.0 to 1000.0 | 0.0 | ms | yes | Free-running delay time added to synced time |
| feedback | float32 | 0.0 to 1.0 | 0.5 | % | yes | Amount of output fed back to input |
| cross | float32 | 0.0 to 1.0 | 1.0 | % | yes | Cross-channel feedback (0=independent L/R, 1=full ping-pong) |
| filter | float32 | -1.0 to 1.0 | 0.0 | % | yes | Filter on feedback loop (negative=low-pass, positive=high-pass, 0=bypass) |
| dry | float32 | -60.0 to 0.0 | 0.0 | dB | yes | Dry signal level |
| wet | float32 | -60.0 to 0.0 | -6.0 | dB | yes | Wet signal level |

**Per-Channel Pre-Delay Parameters:**

| Parameter | Type | Range | Default | Unit | Automatable | Description |
|-----------|------|-------|---------|------|-------------|-------------|
| preSyncTimeLeft | float32 | 0 to 20 | 8 | index | yes | Left pre-delay synced time (Fractions index, default 8 = 1/16 note) |
| preMillisTimeLeft | float32 | 0.0 to 1000.0 | 0.0 | ms | yes | Left pre-delay free-running time added to synced |
| preSyncTimeRight | float32 | 0 to 20 | 0 | index | yes | Right pre-delay synced time (default 0 = Off) |
| preMillisTimeRight | float32 | 0.0 to 1000.0 | 0.0 | ms | yes | Right pre-delay free-running time added to synced |

**LFO Modulation Parameters:**

| Parameter | Type | Range | Default | Unit | Automatable | Description |
|-----------|------|-------|---------|------|-------------|-------------|
| lfoSpeed | float32 | 0.1 to 5.0 | 0.1 | Hz | yes | LFO rate (exponential mapping) |
| lfoDepth | float32 | 0.0 to 50.0 | 0.0 | ms | yes | LFO modulation depth (power-4 mapping, 0=no modulation) |

The LFO is a triangle wave that modulates the delay line read position, creating chorus/vibrato effects on the delayed signal.

**Architecture:** The total delay per channel is: `preDelay(synced + millis) → main delay line(synced + millis)`. Pre-delays are independent per channel, enabling asymmetric stereo delays. The main delay line processes both channels with shared feedback/cross settings.

**Safety:** The feedback loop includes a built-in soft limiter (50ms attack, 250ms release) and each iteration is multiplied by 0.96 (~-0.35dB) to prevent runaway feedback.

**Delay Fractions Array (21 entries, indices 0-20):**

| Index | Fraction | Index | Fraction | Index | Fraction |
|-------|----------|-------|----------|-------|----------|
| 0 | Off | 7 | 3/64 | 14 | 1/4 |
| 1 | 1/128 | 8 | 1/16 | 15 | 5/16 |
| 2 | 1/96 | 9 | 1/12 | 16 | 1/3 |
| 3 | 1/64 | 10 | 3/32 | 17 | 3/8 |
| 4 | 1/48 | 11 | 1/8 | 18 | 7/16 |
| 5 | 1/32 | 12 | 1/6 | 19 | 1/2 |
| 6 | 1/24 | 13 | 3/16 | 20 | 1/1 |

**Important:** This is a different list from Tidal's rate fractions (17 entries, largest-to-smallest). The Delay Fractions go smallest-to-largest and include "Off" at index 0. Box default 13 = 3/16 (dotted eighth).

**Box and adapter:** an `EffectDeviceSchemaBox` named `"DelayDeviceBox"` (fields by name with `DeviceFields.typed` from `@opendaw/lib-box`), adapter `PluginAudioEffectAdapter` from `@opendaw/studio-adapters`

---

### Gate

**Purpose:** Attenuates signals below a threshold to reduce noise. Supports external side-chain input and inverse (ducking) mode.

**Factory Reference:** `EffectFactories.AudioNamed.Gate`

**Parameters:**

| Parameter | Type | Range | Default | Unit | Automatable | Description |
|-----------|------|-------|---------|------|-------------|-------------|
| threshold | float32 | -80.0 to 0.0 | -6.0 | dB | yes | Level above which the gate opens |
| return | float32 | 0.0 to 24.0 | 0.0 | dB | yes | Hysteresis — gate closes at `threshold - return` dB |
| attack | float32 | 0.0 to 1000.0 | 1.0 | ms | yes | Time for gate to fully open |
| hold | float32 | 0.0 to 500.0 | 50.0 | ms | yes | Time gate stays open after signal drops below threshold |
| release | float32 | 1.0 to 2000.0 | 100.0 | ms | yes | Time for gate to fully close |
| floor | float32 | -72.0 to 0.0 | -72.0 | dB | yes | Minimum gain when gate is closed (-72dB ≈ silence, 0dB = no attenuation) |
| inverse | boolean | - | false | - | yes | Invert gate: pass signal BELOW threshold, attenuate above (ducking mode) |
| side-chain | pointer | - | (none) | - | - | External side-chain input (Pointers.SideChain) |

**Adapter Value Mappings:**

| Parameter | Mapping | Notes |
|-----------|---------|-------|
| threshold | `linear(-80, 0)` | |
| return | `linear(0, 24)` | |
| attack | `linear(0, 1000)` | |
| hold | `linear(0, 500)` | |
| release | `linear(1, 2000)` | |
| floor | `decibel(-72, -12, 0)` | 3-point: unitValue 0.0=-inf, 0.5=-12dB, 1.0=0dB |

**How Gating Works:**
1. Level detection uses peak-hold with exponential decay (10ms time constant) on the side-chain signal (or input if no side-chain)
2. Gate opens when level >= threshold
3. Hold phase keeps gate open for `hold` ms after signal drops
4. Gate closes when level < `threshold - return` (hysteresis prevents chattering)
5. Envelope smoothing: attack/release are first-order IIR filters
6. Output gain = `floor + (1 - floor) * envelope`

**Inverse Mode:** Swaps open/closed logic — passes signal when level is BELOW threshold, attenuates when ABOVE. Useful for ducking (e.g., duck music when voice is present).

**Side-Chain:** When connected, uses the external signal for level detection while gating the main input.

**Box and adapter:** an `EffectDeviceSchemaBox` named `"GateDeviceBox"` (fields by name with `DeviceFields.typed` from `@opendaw/lib-box`), adapter `PluginAudioEffectAdapter` from `@opendaw/studio-adapters`

---

### Reverb (Free Reverb)

**Purpose:** Simulates acoustic spaces by creating reflections and decay. Display name is "Free Reverb".

**Factory Reference:** `EffectFactories.AudioNamed.Reverb`

**Parameters:**

| Parameter | Type | Range | Default | Unit | Automatable | Description |
|-----------|------|-------|---------|------|-------------|-------------|
| decay | float32 | 0.0 to 1.0 | 0.5 | % | yes | Room size / reverb decay time |
| preDelay | float32 | 0.001 to 0.5 | 0.001 | s | yes | Time before first reflection |
| damp | float32 | 0.0 to 1.0 | 0.5 | % | yes | Damping of high frequencies |
| filter | float32 | -1.0 to 1.0 | 0.0 | % | yes | Additional filtering |
| dry | float32 | -72.0 to 0.0 | 0.0 | dB | yes | Dry signal level (DefaultDecibel mapping) |
| wet | float32 | -72.0 to 0.0 | -3.0 | dB | yes | Wet signal level (DefaultDecibel mapping) |

**Box and adapter:** an `EffectDeviceSchemaBox` named `"ReverbDeviceBox"` (fields by name with `DeviceFields.typed` from `@opendaw/lib-box`), adapter `PluginAudioEffectAdapter` from `@opendaw/studio-adapters`

---

### Revamp (Parametric EQ)

**Purpose:** Shapes frequency balance with multiple filter types and curves.

**Factory Reference:** `EffectFactories.AudioNamed.Revamp`

**Filter Sections:**

Schema defaults: `order` 1 and `q` √½ (0.707) on both passes, `gain` +6 dB on the shelves and bells, `q` √½ on the bells. `EffectFactories.Revamp` also sets the band frequencies (high-pass 40 Hz, low shelf 80 Hz, low bell 120 Hz, mid bell 640 Hz, high bell 3600 Hz, high shelf 10 kHz, low-pass 15 kHz) and enables the high-pass; each parameter's `resetValue` (what `reset()` writes) matches these. The engine's low- and high-pass biquads raise a `q` below 1e-6 (a `setValue(0)`, which the box does not clamp) to 1e-6, so the output stays finite.

#### High-Pass Filter
- **enabled** (boolean)
- **frequency** (float32): 0.0 to ∞
- **order** (int32): 1-4 (filter steepness)
- **q** (float32): Resonance

#### Low Shelf
- **enabled** (boolean)
- **frequency** (float32): Low shelf center frequency
- **gain** (float32): Boost/cut amount

#### Low Bell (Peaking EQ)
- **enabled** (boolean)
- **frequency** (float32): Center frequency
- **gain** (float32): Boost/cut amount
- **q** (float32): Bandwidth

#### Mid Bell (Peaking EQ)
- **enabled** (boolean)
- **frequency** (float32): Center frequency
- **gain** (float32): Boost/cut amount
- **q** (float32): Bandwidth

#### High Bell (Peaking EQ)
- **enabled** (boolean)
- **frequency** (float32): Center frequency
- **gain** (float32): Boost/cut amount
- **q** (float32): Bandwidth

#### High Shelf
- **enabled** (boolean)
- **frequency** (float32): High shelf center frequency
- **gain** (float32): Boost/cut amount

#### Low-Pass Filter
- **enabled** (boolean)
- **frequency** (float32): 0.0 to ∞
- **order** (int32): 1-4 (filter steepness)
- **q** (float32): Resonance

#### Global
- ~~**gain** (float32): Output level adjustment (-18 to 18 dB)~~ — removed (deprecated in schema)

**Box and adapter:** an `EffectDeviceSchemaBox` named `"RevampDeviceBox"`, adapter `PluginAudioEffectAdapter` from `@opendaw/studio-adapters`. Each band is a nested object (`highPass`, `lowShelf`, `lowBell`, `midBell`, `highBell`, `highShelf`, `lowPass`), so a field takes a dotted path, `PluginBoxes.fieldAt(box, "lowBell.gain")`, and a band parameter is looked up by that field, `SchemaParameters.knobOf(adapter.parameters, PluginBoxes.fieldAt(box, "lowBell.gain"))` (`knob(parameters, "gain")` throws: every band has a `gain`)

---

### Crusher

**Purpose:** Reduces bit depth and resolution for degradation/distortion effects.

**Factory Reference:** `EffectFactories.AudioNamed.Crusher`

**Parameters:**

| Parameter | Type | Range | Default | Unit | Automatable | Description |
|-----------|------|-------|---------|------|-------------|-------------|
| crush | float32 | 0.0 to 1.0 | 0.0 | unipolar | yes | Sample rate reduction (0=clean, 1=max crush) |
| bits | int32 | 1 to 16 | 16 | bits | yes | Target bit depth for reduction |
| boost | float32 | 0.0 to 24.0 | 0.0 | dB | yes | Pre-emphasis gain before quantization |
| mix | float32 | 0.0 to 1.0 | 1.0 | % | yes | Dry/Wet mix, linear (0 = fully dry) |

**Important — Crush inversion:** The processor inverts the crush value internally (`setCrush(1.0 - value)`) before applying exponential mapping to compute the crushed sample rate: `exponential(20, 20000, invertedValue)`. This means small box values produce subtle effects and large values produce extreme crushing:

| Box value | Effective crushed SR | Character |
|-----------|---------------------|-----------|
| 0.0 | 20,000 Hz | Clean (no crushing) |
| 0.05 | ~14,000 Hz | Very subtle warmth |
| 0.15 | ~8,000 Hz | Retro, lo-fi character |
| 0.25 | ~3,500 Hz | AM radio / telephone |
| 0.35 | ~2,000 Hz | Heavy lo-fi |
| 0.55 | ~500 Hz | Glitchy artifacts |
| 0.65 | ~200 Hz | Extreme destruction |
| 1.0 | 20 Hz | Inaudible |

**Box and adapter:** an `EffectDeviceSchemaBox` named `"CrusherDeviceBox"` (fields by name with `DeviceFields.typed` from `@opendaw/lib-box`), adapter `PluginAudioEffectAdapter` from `@opendaw/studio-adapters`

---

### Fold

**Purpose:** Waveshaping effect that folds signals back into audio range when overdriven.

**Factory Reference:** `EffectFactories.AudioNamed.Fold`

**Parameters:**

| Parameter | Type | Range | Default | Unit | Automatable | Description |
|-----------|------|-------|---------|------|-------------|-------------|
| drive | float32 | 0.0 to 30.0 | 0.0 | dB | yes | Input drive amount |
| overSampling | int32 | - | 0 | - | **no** | Oversampling factor for quality (not automatable) |
| volume | float32 | -18.0 to 0.0 | 0.0 | dB | yes | Output volume compensation |

**Box and adapter:** an `EffectDeviceSchemaBox` named `"FoldDeviceBox"` (fields by name with `DeviceFields.typed` from `@opendaw/lib-box`), adapter `PluginAudioEffectAdapter` from `@opendaw/studio-adapters`

---

### Waveshaper

**Purpose:** Applies nonlinear waveshaping distortion with selectable transfer functions.

**Factory Reference:** `EffectFactories.AudioNamed.Waveshaper`

**Parameters:**

| Parameter | Type | Range | Default | Unit | Automatable | Description |
|-----------|------|-------|---------|------|-------------|-------------|
| equation | string | see table | "hardclip" | - | no | Waveshaping transfer function (set via dropdown, not automatable) |
| inputGain | float32 | 0.0 to 40.0 | 0.0 | dB | yes | Drive — boosts signal BEFORE waveshaping |
| outputGain | float32 | -24.0 to 24.0 | 0.0 | dB | yes | Level compensation AFTER waveshaping |
| mix | float32 | 0.0 to 1.0 | 1.0 | % | yes | Dry/Wet mix |

**Signal chain:** Input → inputGain (drive) → waveshaping equation → outputGain × wet + input × dry

**Available Equations:**

| Equation | Formula | Character |
|----------|---------|-----------|
| `"hardclip"` | `clamp(x, -1, 1)` | Harsh digital clipping |
| `"cubicSoft"` | `(3x - x³) × 0.5` (clamped) | Warm soft clipping, odd harmonics |
| `"tanh"` | `tanh(x)` | Classic smooth saturation |
| `"sigmoid"` | `sign(x) × (1 - e^(-|x|))` | Exponential saturation |
| `"arctan"` | `(2/π) × atan(x)` | Gentlest symmetric saturation |
| `"asymmetric"` | Piecewise: soft sat (x≥0), linear (-⅔≤x<0), cubic (-1≤x<-⅔), clip (x<-1) | Tube-like, even harmonics from asymmetry |

**Input-gain vs Output-gain:** Input-gain controls distortion amount (0-40dB boost only, drives signal harder into the waveshaper). Output-gain compensates for volume changes after shaping (-24 to +24dB). Output-gain scales only the wet (shaped) signal in the mix.

**Box and adapter:** an `EffectDeviceSchemaBox` named `"WaveshaperDeviceBox"` (fields by name with `DeviceFields.typed` from `@opendaw/lib-box`), adapter `PluginAudioEffectAdapter` from `@opendaw/studio-adapters`

---

### Stereo Tool

**Purpose:** Manipulates stereo imaging, panning, and phase relationships.

**Factory Reference:** `EffectFactories.AudioNamed.StereoTool`

**Parameters:**

| Parameter | Type | Range | Default | Unit | Automatable | Description |
|-----------|------|-------|---------|------|-------------|-------------|
| volume | float32 | -72.0 to 12.0 | (default) | dB | yes | Master volume level (decibel mapping) |
| panning | float32 | -1.0 to 1.0 | 0.0 | bipolar | yes | Left/right panning (-1=left, 1=right) |
| stereo | float32 | -1.0 to 1.0 | 0.0 | bipolar | yes | Stereo width (-1=mono, 0=normal, 1=max wide) |
| invertL | boolean | - | false | - | yes | Invert left channel phase |
| invertR | boolean | - | false | - | yes | Invert right channel phase |
| swap | boolean | - | false | - | yes | Swap left and right channels |
| panningMixing | int32 | - | EqualPower | enum | yes | Panning algorithm (EqualPower mode) |

**Box and adapter:** an `EffectDeviceSchemaBox` named `"StereoToolDeviceBox"` (fields by name with `DeviceFields.typed` from `@opendaw/lib-box`), adapter `PluginAudioEffectAdapter` from `@opendaw/studio-adapters`

---

### Dattorro Reverb

**Purpose:** High-quality algorithmic reverb based on the Dattorro plate reverb algorithm with modulation.

**Factory Reference:** `EffectFactories.AudioNamed.DattorroReverb`

**Parameters:**

| Parameter | Type | Range | Default | Unit | Automatable | Description |
|-----------|------|-------|---------|------|-------------|-------------|
| preDelay | float32 | 0.0 to 1000.0 | 0.0 | ms | yes | Time before first reflection (NOTE: milliseconds, not seconds) |
| bandwidth | float32 | 0.0 to 1.0 | 0.9999 | % | yes | Input bandwidth filter |
| inputDiffusion1 | float32 | 0.0 to 1.0 | 0.75 | % | yes | First input diffusion stage |
| inputDiffusion2 | float32 | 0.0 to 1.0 | 0.625 | % | yes | Second input diffusion stage |
| decay | float32 | 0.0 to 1.0 | 0.75 | % | yes | Reverb decay time |
| decayDiffusion1 | float32 | 0.0 to 1.0 | 0.7 | % | yes | First decay diffusion stage |
| decayDiffusion2 | float32 | 0.0 to 1.0 | 0.5 | % | yes | Second decay diffusion stage |
| damping | float32 | 0.0 to 1.0 | 0.005 | % | yes | High frequency damping (inverted internally: dp = 1.0 - damping) |
| excursionRate | float32 | 0.0 to 1.0 | 0.5 | % | yes | Modulation LFO rate (scaled ×2 internally) |
| excursionDepth | float32 | 0.0 to 1.0 | 0.7 | % | yes | Modulation depth (scaled ×2 internally) |
| wet | float32 | -72.0 to 0.0 | -6.0 | dB | yes | Wet signal level (DefaultDecibel mapping, additionally scaled ×0.6 in DSP) |
| dry | float32 | -72.0 to 0.0 | 0.0 | dB | yes | Dry signal level (DefaultDecibel mapping) |

---

### Tidal (LFO Modulator)

**Purpose:** Low-frequency oscillator for amplitude modulation, tremolo, and auto-pan effects.

**Factory Reference:** `EffectFactories.AudioNamed.Tidal`

**Parameters:**

| Parameter | Type | Range | Default | Unit | Automatable | Description |
|-----------|------|-------|---------|------|-------------|-------------|
| slope | float32 | -1.0 to 1.0 | -0.25 | bipolar | yes | Waveform slope (-1=ramp down, 0=triangle/sine, 1=square) |
| symmetry | float32 | 0.0 to 1.0 | 0.5 | % | yes | Waveform symmetry (0.5=symmetric) |
| rate | float32 | 0 to 16 | 3 | index | yes | Rate fraction index (see table below; the Rate parameter's labels in the schema) |
| depth | float32 | 0.0 to 1.0 | 1.0 | % | yes | Modulation depth |
| offset | float32 | -180.0 to 180.0 | 0.0 | degrees | yes | Phase offset |
| channelOffset | float32 | -180.0 to 180.0 | 0.0 | degrees | yes | Stereo phase offset for auto-pan |

**Rate Fraction Index Mapping:**

| Index | Fraction | Index | Fraction |
|-------|----------|-------|----------|
| 0 | 1/1 (whole) | 9 | 1/16 |
| 1 | 1/2 (half) | 10 | 3/64 |
| 2 | 1/3 (triplet) | 11 | 1/24 |
| 3 | 1/4 (quarter) | 12 | 1/32 |
| 4 | 3/16 (dotted eighth) | 13 | 1/48 |
| 5 | 1/6 | 14 | 1/64 |
| 6 | 1/8 (eighth) | 15 | 1/96 |
| 7 | 3/32 | 16 | 1/128 |
| 8 | 1/12 | | |

**Important:** The `rate` parameter is an integer index into the rate fractions — NOT a frequency in Hz; the parameter's `stringMapping` prints the fraction. Setting rate to 3 selects the 1/4 note fraction. Note: This is a different array from the Delay `Fractions` (17 entries, largest-to-smallest vs 21 entries, smallest-to-largest).

---

### Vocoder

**Purpose:** Classic analysis/synthesis vocoder. Splits the carrier signal into a bank of band-pass filters and modulates each band's amplitude with the envelope of the modulator in the corresponding band — the classic "talking instrument" cross-synthesis. Carrier and modulator have independent frequency ranges, and the modulator source can be built-in coloured noise, the carrier itself (multi-band gate), or an external side-chain.

**Factory Reference:** `EffectFactories.AudioNamed.Vocoder`

**Parameters:**

| Parameter | Type | Range | Default | Unit | Automatable | Description |
|-----------|------|-------|---------|------|-------------|-------------|
| carrier-min-freq | float32 | 20.0 to 20000.0 | 100.0 | Hz | yes | Lowest carrier band center frequency |
| carrier-max-freq | float32 | 20.0 to 20000.0 | 12000.0 | Hz | yes | Highest carrier band center frequency |
| modulator-min-freq | float32 | 20.0 to 20000.0 | 100.0 | Hz | yes | Lowest modulator band center frequency |
| modulator-max-freq | float32 | 20.0 to 20000.0 | 12000.0 | Hz | yes | Highest modulator band center frequency |
| q-end | float32 | 1.0 to 60.0 | 2.0 | - | yes | Q applied at the highest band (top of the spectrum) |
| q-start | float32 | 1.0 to 60.0 | 20.0 | - | yes | Q applied at the lowest band (bottom of the spectrum) |
| env-attack | float32 | 0.1 to 100.0 | 5.0 | ms | yes | Envelope follower attack time |
| env-release | float32 | 1.0 to 1000.0 | 30.0 | ms | yes | Envelope follower release time |
| gain | float32 | -20.0 to 20.0 | 0.0 | dB | yes | Output level trim |
| mix | float32 | 0.0 to 1.0 | 1.0 | % | yes | Dry/wet blend (equal-power crossfade) |
| band-count | int32 | 8, 12, 16 | 16 | - | no | Number of analysis/synthesis bands (other values are rejected by the DSP) |
| modulator-source | string | see notes | "noise-pink" | - | no | Modulator signal source (see Modulator Sources) |
| side-chain | pointer | - | (none) | - | - | External modulator input (`Pointers.SideChain`) |

**Adapter Value Mappings:**

| Parameter | Mapping | Notes |
|-----------|---------|-------|
| carrier-min-freq | `exponential(20, 20000)` | Display label "Carrier Min" |
| carrier-max-freq | `exponential(20, 20000)` | Display label "Carrier Max" |
| modulator-min-freq | `exponential(20, 20000)` | Display label "Mod Min" |
| modulator-max-freq | `exponential(20, 20000)` | Display label "Mod Max" |
| q-end | `exponential(1, 60)` | Display label "Q End" |
| q-start | `exponential(1, 60)` | Display label "Q Start" |
| env-attack | `exponential(0.1, 100)` | Display label "Attack" |
| env-release | `exponential(1, 1000)` | Display label "Release" |
| gain | `linear(-20, 20)` | Display label "Gain" |
| mix | `unipolar` | Display label "Mix" |

`band-count`, `modulator-source`, and `side-chain` are not parameters of the adapter — they're configuration fields, not part of the automatable parameter set.

**How Vocoding Works:**
1. The carrier passes through `band-count` band-pass filters spread geometrically (log-spaced) between `carrier-min-freq` and `carrier-max-freq`
2. The modulator passes through a parallel filter bank spread geometrically between `modulator-min-freq` and `modulator-max-freq` — independent of the carrier range, so the analysis spectrum can differ from the resynthesis spectrum
3. Each modulator band drives a peak-following envelope detector with `env-attack` / `env-release` time constants
4. The corresponding carrier band is multiplied by its modulator band's envelope; all bands are summed into the wet output
5. Q values interpolate exponentially from `q-start` at the lowest band to `q-end` at the highest band. With defaults (q-start=20, q-end=2), bands are narrow at low frequencies and progressively wider at high frequencies — the typical natural-sounding vocoder layout
6. Dry/wet uses an equal-power crossfade: `mix = 0` → 100% dry carrier, `mix = 1` → 100% wet vocoded signal, `mix = 0.5` → both at -3dB

**Modulator Sources (`modulator-source` field):**

| Value | Behaviour |
|-------|-----------|
| `"noise-white"` | Built-in white noise generator |
| `"noise-pink"` | Built-in pink noise (default) — `1/f` spectrum |
| `"noise-brown"` | Built-in brown noise — `1/f²` spectrum |
| `"self"` | Carrier modulates itself — turns the device into a multi-band gate |
| `"external"` | Uses the connected side-chain as the modulator (classic vocoder routing) |

When `modulator-source` is `"external"`, connect a side-chain via the `side-chain` pointer (`Pointers.SideChain`) — typically a voice or drum loop. The connection is optional; without a side-chain the DSP falls back to the configured noise source.

**Band-Count Changes:** Switching between 8 / 12 / 16 bands is click-free. Bands fade in or out over ~3 ms, and newly-activated bands snap their filter state to the target frequency layout before the fade begins.

**Coefficient Smoothing:** All band-pass coefficients interpolate geometrically every 64 samples (≈ 4.6 ms time constant at 48 kHz), so automating any of the frequency or Q parameters produces smooth sweeps rather than zipper artefacts.

**Box and adapter:** an `EffectDeviceSchemaBox` named `"VocoderDeviceBox"` (fields by name with `DeviceFields.typed` from `@opendaw/lib-box`; `modulatorSource` is a `StringField` holding one of the values above, which no exported type lists), adapter `PluginAudioEffectAdapter` from `@opendaw/studio-adapters`

---

### Maximizer (Limiter)

**Purpose:** Brick-wall limiter for loudness maximization and peak control.

**Factory Reference:** `EffectFactories.AudioNamed.Maximizer`

**Parameters:**

| Parameter | Type | Range | Default | Unit | Automatable | Description |
|-----------|------|-------|---------|------|-------------|-------------|
| threshold | float32 | -24.0 to 0.0 | 0.0 | dB | yes | Limiting threshold |
| lookahead | boolean | - | true | - | **no** | Enable lookahead for transparent limiting (not automatable). Toggling crossfades over 15 ms, click-free |

---

### Effect Type Reference in Code

All available audio effects can be accessed via:

```typescript
import { EffectFactories } from "@opendaw/studio-core";

// Audio effects (alphabetical order in AudioNamed)
EffectFactories.AudioNamed.Compressor
EffectFactories.AudioNamed.Crusher
EffectFactories.AudioNamed.DattorroReverb
EffectFactories.AudioNamed.Delay
EffectFactories.AudioNamed.Fold
EffectFactories.AudioNamed.Gate
EffectFactories.AudioNamed.Maximizer
EffectFactories.AudioNamed.NeuralAmp    // display name: "Tone3000"
EffectFactories.AudioNamed.Revamp
EffectFactories.AudioNamed.Reverb       // display name: "Free Reverb"
EffectFactories.AudioNamed.StereoTool
EffectFactories.AudioNamed.Tidal
EffectFactories.AudioNamed.Vocoder
EffectFactories.AudioNamed.Waveshaper
EffectFactories.AudioNamed.Werkstatt    // scriptable audio effect

// As list
EffectFactories.AudioList // Array of all audio effects
```

**Note:** `Modular` is a standalone factory (`EffectFactories.Modular`) but is NOT included in `AudioNamed` or `AudioList`. Tone3000 (`NeuralAmp`) is the only effect with `external: true` (see [Tone3000](#tone3000)). Werkstatt is a scriptable effect (see [Werkstatt](#werkstatt)).

### Common Parameter Patterns

#### Dry/Wet Mix
Most effects include `dry` and `wet` parameters for blend control:
- **dry**: -60 to 6 dB
- **wet**: -60 to 6 dB
- Set `wet` lower than `dry` for subtle effect
- Set `wet` higher for pronounced effect

#### Filter Parameters
Effects with filtering support these common patterns:
- **frequency**: Center or cutoff frequency
- **q**: Quality factor / resonance (higher = narrower)
- **order**: Filter slope (higher = steeper)

#### Time-Based Parameters
Delay and Reverb use:
- **Milliseconds** for delay time: 0.001 to 0.5 seconds (Reverb) or 0-1000ms (Delay, DattorroReverb)
- **Fractions** for tempo-synced delays: 1/1, 1/2, 1/4, etc. (index into Fractions array)
- **Percentages** for decay/decay time: 0-100%

#### Side-Chain
Compressor and Gate support external side-chain inputs via `Pointers.SideChain` pointer fields. The side-chain signal is used for detection only — the main input is what gets processed.

---

## Device Type Discriminators

When working with effects at the adapter level, use type-safe discriminator functions instead of `instanceof` checks:

```typescript
import { Devices } from "@opendaw/studio-adapters";

// Type-safe narrowing for device adapters
if (Devices.isAudioEffect(adapter)) {
  // adapter is AudioEffectDeviceAdapter — has audio effect parameters
}
if (Devices.isMidiEffect(adapter)) {
  // adapter is MidiEffectDeviceAdapter — processes MIDI
}
if (Devices.isInstrument(adapter)) {
  // adapter is InstrumentDeviceBoxAdapter — generates audio from MIDI
}
if (Devices.isHost(adapter)) {
  // adapter is DeviceHost (AudioUnitBoxAdapter or ModularAdapter)
}
```

Navigate from a device back to its parent channel:

```typescript
const host = deviceAdapter.deviceHost();           // DeviceHost
const unit = deviceAdapter.audioUnitBoxAdapter();   // AudioUnitBoxAdapter
```

All device adapters share a common interface:

| Property | Type | Description |
|----------|------|-------------|
| `.type` | string | Device type identifier |
| `.labelField` | Field | Editable display name |
| `.enabledField` | Field | Effect bypass toggle |
| `.minimizedField` | Field | UI collapsed state |
| `.host` | pointer | Reference to parent device host |
| `.manualUrl` | string? | Link to documentation |
| `.terminate()` | method | Cleanup resources |

---

## Creating and Adding Effects

Effects are created through the **EffectFactory** pattern, which provides:
1. Standardized creation process
2. Default parameters and naming
3. Box Graph integration
4. Optional initialization hooks

### Factory Pattern

#### EffectFactory Interface

```typescript
interface EffectFactory {
    readonly defaultName: string
    readonly defaultIcon: IconSymbol
    readonly description: string
    readonly briefDescription: string
    readonly manualPage: string
    readonly separatorBefore: boolean
    readonly external: boolean
    readonly type: "audio" | "midi"

    create(project: Project, host: Field<EffectPointerType>, index: int): EffectBox
}
```

#### Accessing Effect Factories

```typescript
import { EffectFactories } from "@opendaw/studio-core";

// Get a specific effect factory
const compressorFactory = EffectFactories.AudioNamed.Compressor;
const delayFactory = EffectFactories.AudioNamed.Delay;
const reverbFactory = EffectFactories.AudioNamed.Reverb;

// Get all audio effects as array
const allAudioEffects = EffectFactories.AudioList;

// Get all MIDI effects as array
const allMidiEffects = EffectFactories.MidiList;

// Access by key
const effectsByName = EffectFactories.MergedNamed;
```

### Creating Effects

#### Method 1: Using ProjectApi.insertEffect()

The recommended approach using the ProjectAPI:

```typescript
import { Project, EffectFactories } from "@opendaw/studio-core";
import { AudioUnitBoxAdapter } from "@opendaw/studio-adapters";

// Assuming you have a project and audioUnitBox
const project: Project = /* ... */;
const audioUnitBox = /* ... */;

// Resolve the chain's host field through the adapter. An audio unit always hosts
// an audio-effect chain, so unwrapping the Option is safe here.
const audioEffectsField = project.boxAdapters
    .adapterFor(audioUnitBox, AudioUnitBoxAdapter)
    .audioEffectsField.unwrap("audio unit hosts an audio chain");

// Add an effect to the audio unit's effect chain
project.editing.modify(() => {
    const effectBox = project.api.insertEffect(
        audioEffectsField,  // Field<EffectPointerType>
        EffectFactories.AudioNamed.Delay,
        0  // Insert at beginning (optional, defaults to end)
    );
    
    // Access the effect box if needed
    console.log("Created effect:", effectBox);
});
```

#### Method 2: Direct Factory Call

For more control over parameters during creation (`float` is the field helper from
[Effect Box Types](#effect-box-types) below):

```typescript
const factory = EffectFactories.AudioNamed.Compressor;

project.editing.modify(() => {
    const effectBox = factory.create(project, audioEffectsField, 0);
    
    // Customize after creation
    effectBox.label.setValue("My Compressor");
    float(effectBox, "threshold").setValue(-15.0);
    float(effectBox, "ratio").setValue(4.0);
});
```

### Effect Box Creation Process

When `factory.create()` is called, the following happens:

1. **Box Creation** - Factory creates a new effect box
2. **Box Wiring** - Box is connected to the Box Graph
3. **Default Values** - Parameters are set to factory defaults
4. **Host Reference** - Effect is linked to its device host
5. **Index Assignment** - Effect is assigned position in chain

#### Example Factory Implementation (Delay)

A stock effect's factory is a catalogue entry: `EffectFactories.Delay` comes from the stock plugins' catalogue, its
`boxName` is the device's box name (`"DelayDeviceBox"`), and its `create` builds the device's schema box from the
catalogue. The lower-level call it rests on is public too, in `@opendaw/studio-adapters`:

```typescript
import { PluginDevices } from "@opendaw/studio-adapters";

project.editing.modify(() => {
    const delay = PluginDevices.createStockEffect(
        project.boxGraph,
        "DelayDeviceBox",             // the box name
        audioEffectsField,            // host
        0,                            // index in the chain
        "Delay",                      // label
        PluginDevices.projectTargets(project.boxGraph)  // boxes a device may point at on creation (the groove, …)
    );
});
```

The catalogue must be installed first: `SdkAssets.install()` does it in a page, `PluginCatalogue.install(json)` in a
test or a worker of your own.

### Parameter Initialization

Every parameter starts at its schema default (the tables above). Set others after creation.

#### Manual Parameter Setting

```typescript
project.editing.modify(() => {
    const compressorBox = EffectFactories.AudioNamed.Compressor
        .create(project, audioEffectsField, 0);
    
    // Customize parameters
    float(compressorBox, "threshold").setInitValue(-20.0);
    float(compressorBox, "ratio").setInitValue(4.0);
    float(compressorBox, "attack").setInitValue(10.0);
    float(compressorBox, "release").setInitValue(100.0);
    float(compressorBox, "makeup").setInitValue(12.0);
});
```

### Effect Box Types

A stock effect has no box class of its own. `insertEffect` and `factory.create` return the `EffectBox` union, which
holds `EffectDeviceSchemaBox` (`@opendaw/lib-box`) for every stock effect, and the boxes that keep classes of their own
(`WerkstattDeviceBox`, `SpielwerkDeviceBox`, `ModularDeviceBox`, `WclapDeviceBox`, … from `@opendaw/studio-boxes`).
Tell stock devices apart by name:

```typescript
if (box.name === "CompressorDeviceBox") { /* ... */ }
```

`PluginCatalogue.byBoxType(box.name)` (`@opendaw/studio-adapters`) returns the device's manifest: its key, name, kind,
icon, manual and schema.

Each box contains:
- **Common Fields** (on all devices, getters of the box class)
  - `label` (StringField) - Display name
  - `index` (Int32Field) - Position in chain
  - `enabled` (BooleanField) - Active/bypass state
  - `minimized` (BooleanField) - UI collapsed state
  - `host` (PointerField) - Reference to device host

- **Effect-Specific Fields**
  - Named by the device's `schema.json`, a hyphenated name camel cased (`side-chain` is `sideChain`)
  - Float32, Int32, Boolean, String, Pointer, or nested Object and Array fields
  - Default values defined in the schema

Reach a field by name with `DeviceFields.typed(box, name, FieldClass)`; it throws for a wrong name or type. A dotted
path reaches into nested objects and arrays: `PluginBoxes.fieldAt(box, "lowBell.gain")`. The samples in this chapter
use a small helper for the float fields:

```typescript
import { asInstanceOf } from "@opendaw/lib-std";
import { DeviceFields, EffectDeviceSchemaBox, Float32Field } from "@opendaw/lib-box";
import type { EffectBox } from "@opendaw/studio-core";

// A stock effect's float field by its schema name
const float = (box: EffectBox, name: string): Float32Field =>
    DeviceFields.typed(asInstanceOf(box, EffectDeviceSchemaBox), name, Float32Field);

float(reverb, "decay").setValue(0.8);
```

### Complete Example: Creating an Effect Chain

```typescript
import { Project, EffectFactories } from "@opendaw/studio-core";
import { AudioUnitBoxAdapter, InstrumentFactories } from "@opendaw/studio-adapters";

async function createInstrumentWithEffects(project: Project) {
    project.editing.modify(() => {
        // Create instrument
        const { audioUnitBox } = project.api.createInstrument(
            InstrumentFactories.Tape
        );

        // Resolve the chain field once, then reuse it for every insertion
        const audioEffectsField = project.boxAdapters
            .adapterFor(audioUnitBox, AudioUnitBoxAdapter)
            .audioEffectsField.unwrap("audio unit hosts an audio chain");
        
        // Add reverb (3rd position)
        const reverb = project.api.insertEffect(
            audioEffectsField,
            EffectFactories.AudioNamed.Reverb,
            2
        );
        float(reverb, "wet").setValue(-3.0);  // Subtle wet signal
        
        // Add delay (2nd position)
        const delay = project.api.insertEffect(
            audioEffectsField,
            EffectFactories.AudioNamed.Delay,
            1
        );
        float(delay, "wet").setValue(-12.0);
        float(delay, "feedback").setValue(0.4);
        
        // Add compressor (1st position)
        const compressor = project.api.insertEffect(
            audioEffectsField,
            EffectFactories.AudioNamed.Compressor,
            0
        );
        float(compressor, "threshold").setValue(-15.0);
        float(compressor, "ratio").setValue(4.0);
        
        // Chain order: Compressor -> Delay -> Reverb -> Output
    });
}
```

---

## Track Integration

In OpenDAW, effects are added to tracks by attaching them to the track's **AudioUnitBox**. The chain of audio effects is stored on the box's `audioEffects` field, but reach it through the adapter layer: `AudioUnitBoxAdapter.audioEffectsField` (and `midiEffectsField` for the MIDI chain) returns the same field with the host's typing applied.

Both are `Option`s, because not every device host has both chains. An audio unit always has both, so `.unwrap()` is safe there — but the `Option` is what stops you handing the wrong chain to `insertEffect` on a host that doesn't have one.

### Track Structure

When you create a track with an instrument, you get:

```typescript
type InstrumentProduct = {
    audioUnitBox: AudioUnitBox;  // The audio unit (contains effect chain)
    instrumentBox: any;           // The instrument (Tape, Soundfont, etc.)
    trackBox: TrackBox;           // The UI track representation
};
```

The **AudioUnitBox** is where effects are added.

### Basic Example

```typescript
import { Project, EffectFactories } from "@opendaw/studio-core";
import { AudioUnitBoxAdapter, InstrumentFactories } from "@opendaw/studio-adapters";

const project = /* ... */;

project.editing.modify(() => {
    // Create a track with an instrument
    const { audioUnitBox, trackBox } = project.api.createInstrument(
        InstrumentFactories.Tape
    );

    const audioEffectsField = project.boxAdapters
        .adapterFor(audioUnitBox, AudioUnitBoxAdapter)
        .audioEffectsField.unwrap("audio unit hosts an audio chain");
    
    // Add a reverb effect to the track
    const reverb = project.api.insertEffect(
        audioEffectsField,
        EffectFactories.AudioNamed.Reverb
    );

    // The effect is now in the track's effect chain
});
```

### Effect Chain Ordering

Effects are processed in index order, from 0 to N. You can control insertion position:

```typescript
const audioEffectsField = project.boxAdapters
    .adapterFor(audioUnitBox, AudioUnitBoxAdapter)
    .audioEffectsField.unwrap("audio unit hosts an audio chain");

project.editing.modify(() => {
    // Add effects in specific order
    const compressor = project.api.insertEffect(
        audioEffectsField,
        EffectFactories.AudioNamed.Compressor,
        0  // First position
    );

    const delay = project.api.insertEffect(
        audioEffectsField,
        EffectFactories.AudioNamed.Delay,
        1  // Second position
    );

    const reverb = project.api.insertEffect(
        audioEffectsField,
        EffectFactories.AudioNamed.Reverb,
        2  // Third position
    );

    // Chain order: Compressor -> Delay -> Reverb -> Output
});
```

### Accessing Track Effects

```typescript
import { AudioUnitBoxAdapter } from "@opendaw/studio-adapters";

// Get the adapter for the audio unit
const audioUnitAdapter = project.boxAdapters.adapterFor(
    audioUnitBox,
    AudioUnitBoxAdapter
);

// `audioEffects` is an Option — unwrap it, then .adapters() for the array.
// An audio unit always hosts an audio chain, so this never throws.
const effectAdapters = audioUnitAdapter.audioEffects
    .unwrap("audio unit hosts an audio chain")
    .adapters();

effectAdapters.forEach(effectAdapter => {
    console.log("Effect:", effectAdapter.labelField.getValue());
    console.log("Type:", effectAdapter.type);
    console.log("Enabled:", effectAdapter.enabledField.getValue());
});
```

### Modifying Track Effects

```typescript
project.editing.modify(() => {
    // Enable/Disable effects
    reverb.enabled.setValue(false);  // bypass
    reverb.enabled.setValue(true);   // re-enable
    
    // Rename effects
    reverb.label.setValue("Plate Reverb");
    
    // Reorder effects (change indices)
    compressor.index.setValue(1);  // Move to second position
    delay.index.setValue(0);       // Move to first position
});
```

### Observable Pattern for Track Effects

```typescript
const { audioUnitBox } = /* ... */;

// Subscribe to effect chain changes
const subscription = project.boxAdapters
    .adapterFor(audioUnitBox, AudioUnitBoxAdapter)
    .audioEffects.unwrap("audio unit hosts an audio chain")
    .catchupAndSubscribe({
        onAdd: (effectAdapter) => {
            console.log("Effect added:", effectAdapter.labelField.getValue());
        },
        onRemove: (effectAdapter) => {
            console.log("Effect removed:", effectAdapter.labelField.getValue());
        },
        onReorder: (effectAdapter) => {
            console.log("Effect reordered:", effectAdapter.labelField.getValue());
        }
    });

// Later, cleanup
subscription.terminate();
```

### Effect Chain Signal Flow

```
Audio Input from Instrument
         ↓
Compressor (enabled? no → bypass)
         ↓
Delay (enabled? no → bypass)
         ↓
Reverb (enabled? no → bypass)
         ↓
Volume control (audioUnitBox.volume)
         ↓
Mute check (audioUnitBox.mute)
         ↓
Solo check (audioUnitBox.solo)
         ↓
Audio Output
```

### Removing Effects

```typescript
project.editing.modify(() => {
    // Remove effect by setting enabled to false (soft remove/bypass)
    effectBox.enabled.setValue(false);

    // Or actually remove from chain (hard remove)
    effectBox.delete();
});
```

---

## Master Bus Integration

Master effects are global effects applied to the entire mix after all tracks have been combined. In OpenDAW, these are added to the root audio bus or master channel.

### Master Bus Structure

The master is the one audio unit whose `isOutput` flag is set. Find it through the root adapter rather than by walking the root box's output pointer:

```typescript
// The master audio unit adapter — typed, no cast, no pointer-hub walk
const masterUnit = project.rootBoxAdapter.audioUnits
    .adapters()
    .find(unit => unit.isOutput);

if (!masterUnit) {
    console.error("Could not find master audio unit");
}
```

`masterUnit.box` gives you the underlying `AudioUnitBox` when you need it (for `volume`, `mute`, and so on), and `masterUnit.audioEffectsField` gives you the master effect chain.

### Adding Effects to Master

```typescript
import { Project, EffectFactories } from "@opendaw/studio-core";

const masterUnit = project.rootBoxAdapter.audioUnits
    .adapters()
    .find(unit => unit.isOutput);

if (!masterUnit) {
    console.error("Could not find master audio unit");
    return;
}

const masterEffectsField = masterUnit.audioEffectsField
    .unwrap("audio unit hosts an audio chain");

project.editing.modify(() => {
    // Add a reverb effect to the master
    const masterReverb = project.api.insertEffect(
        masterEffectsField,  // Master effect chain
        EffectFactories.AudioNamed.Reverb
    );

    masterReverb.label.setValue("Master Reverb");
    float(masterReverb, "wet").setValue(-12.0);  // Subtle master reverb
});
```

### Master Volume Control

```typescript
const masterUnit = project.rootBoxAdapter.audioUnits
    .adapters()
    .find(unit => unit.isOutput)!;

project.editing.modify(() => {
    // Set master volume
    masterUnit.box.volume.setValue(-3.0);  // -3dB

    // Mute master (mutes entire mix)
    masterUnit.box.mute.setValue(true);
});
```

### Complete Master Bus Example

```typescript
import { Project, EffectFactories } from "@opendaw/studio-core";

async function setupMasterBus(project: Project) {
    const masterUnit = project.rootBoxAdapter.audioUnits
        .adapters()
        .find(unit => unit.isOutput);

    if (!masterUnit) {
        console.error("Could not find master audio unit");
        return;
    }

    const masterEffectsField = masterUnit.audioEffectsField
        .unwrap("audio unit hosts an audio chain");

    project.editing.modify(() => {
        // Set overall master volume
        masterUnit.box.volume.setValue(-6.0);

        // 1. Parametric EQ for tone shaping
        const eq = project.api.insertEffect(
            masterEffectsField,
            EffectFactories.AudioNamed.Revamp,
            0
        );
        eq.label.setValue("Master EQ");

        // 2. Compressor for glue
        const compressor = project.api.insertEffect(
            masterEffectsField,
            EffectFactories.AudioNamed.Compressor,
            1
        );
        compressor.label.setValue("Master Glue");
        float(compressor, "threshold").setValue(-12.0);
        float(compressor, "ratio").setValue(2.0);
        float(compressor, "attack").setValue(20.0);
        float(compressor, "release").setValue(200.0);
        float(compressor, "makeup").setValue(2.0);

        // 3. Limiter for peak protection
        const limiter = project.api.insertEffect(
            masterEffectsField,
            EffectFactories.AudioNamed.Compressor,
            2
        );
        limiter.label.setValue("Master Limiter");
        float(limiter, "threshold").setValue(-1.0);  // Just below 0dB
        float(limiter, "ratio").setValue(20.0);      // Hard limiting
        float(limiter, "attack").setValue(1.0);      // Fast attack
        float(limiter, "release").setValue(100.0);

        // 4. Stereo enhancement
        const stereoTool = project.api.insertEffect(
            masterEffectsField,
            EffectFactories.AudioNamed.StereoTool,
            3
        );
        stereoTool.label.setValue("Master Stereo");
    });
}
```

### Common Master Effect Settings

#### Safety Limiter
```typescript
float(limiter, "threshold").setValue(-0.5);  // Just below maximum
float(limiter, "ratio").setValue(20.0);      // Hard limiting
float(limiter, "attack").setValue(0.5);      // Very fast
float(limiter, "release").setValue(100.0);   // Natural release
```

#### Glue Compressor
```typescript
float(compressor, "threshold").setValue(-12.0);  // Moderate threshold
float(compressor, "ratio").setValue(2.0);        // Subtle compression
float(compressor, "attack").setValue(30.0);      // Musical attack
float(compressor, "release").setValue(300.0);    // Slow release
```

#### Room Reverb
```typescript
float(reverb, "wet").setValue(-12.0);   // Subtle blend
float(reverb, "decay").setValue(0.5);   // Medium room
float(reverb, "damp").setValue(0.5);    // Natural damping
```

### Master Bus Signal Flow

```
All Track Outputs (summed)
         ↓
Master EQ
         ↓
Master Compressor
         ↓
Master Limiter
         ↓
Master Volume Control
         ↓
Master Mute Check
         ↓
Audio Interface Output
```

---

## Delay Compensation

A device that delays its signal (Compressor or Maximizer look-ahead, Fold oversampling, Autotune, a script that declares [`// @latency`](#latency-declaration-latency)) reports that latency, and the engine delays the parallel paths so everything stays aligned. `project.engine.compensationLatency` holds the project's total in seconds, and all live output is that much later. Offline renders trim it from the start.

- **Mute and solo do not change it.** A device on a muted track still holds the whole project back. Removing the device removes the delay.
- **The delay is capped at 0.1 s per stage.** `compensationLatency` reports the delay the mix actually gets, and `project.engine.compensationExceeded` (an `ObservableValue<boolean>`) turns true when a path needs more than the cap. A script declaring `// @latency 150` beside a parallel track reads 0.100 and exceeded: the other paths get 100 ms and stay 50 ms short of alignment. With nothing parallel to delay, the same script reads 0.150 and not exceeded, since that is simply the mix's delay. The signal graph names the paths:

```typescript
const graph = await project.engine.querySignalGraph();
const overLimit = graph.edges.filter(edge => edge.delay > graph.maxCompensation);
```

`edge.delay` is the delay a path needs and `graph.maxCompensation` is the cap, both in frames.

---

## UI Controls

OpenDAW effects expose a reactive binding surface you can drive any UI from:
1. **Device Adapters** wrap effect boxes with typed, observable parameters
2. **Parameter adapters** carry value/string mappings for storage and display formatting
3. **Live metering** streams per-device meter data through `project.liveStreamReceiver`

### Device Adapter Pattern

A Device Adapter wraps an effect box with reactive properties. Every stock device has the adapter of its kind
(`PluginAudioEffectAdapter`, `PluginMidiEffectAdapter`, `PluginInstrumentAdapter`, all in `@opendaw/studio-adapters`):

```typescript
// PluginAudioEffectAdapter (shape)
class PluginAudioEffectAdapter implements AudioEffectDeviceAdapter {
    readonly type = "audio-effect"
    readonly accepts = "audio"
    readonly manualUrl: string
    readonly parameters: SchemaParameters.Parameters  // { knobs, switches }

    get box(): PluginBox { /* ... */ }
    get uuid(): UUID.Bytes { /* ... */ }
    get address(): Address { /* ... */ }
    get indexField(): Int32Field { /* ... */ }
    get labelField(): StringField { /* ... */ }
    get enabledField(): BooleanField { /* ... */ }
    get minimizedField(): BooleanField { /* ... */ }
}
```

Its parameters come from the device's schema. Look one up by the field name:

```typescript
import { PluginAudioEffectAdapter, SchemaParameters } from "@opendaw/studio-adapters";

const adapter = project.boxAdapters.adapterFor(compressorBox, PluginAudioEffectAdapter);
const threshold = SchemaParameters.knob(adapter.parameters, "threshold");    // AutomatableParameterFieldAdapter<number>
const lookahead = SchemaParameters.toggle(adapter.parameters, "lookahead");  // AutomatableParameterFieldAdapter<boolean>
```

`knob` returns a number parameter, `toggle` a boolean one; both throw for a name the device does not have as a
parameter, and for a name nested objects share (each Revamp band has a `gain`). The lookup is by the schema's field
name, which is not always the parameter's display name (the Delay's `delayMusical` displays as "Delay").
`SchemaParameters.knobOf(adapter.parameters, field)` looks one up by the field itself, which is how a nested one is
reached: `SchemaParameters.knobOf(adapter.parameters, PluginBoxes.fieldAt(box, "lowBell.gain"))`.
`SchemaParameters.describe(box)` lists every parameter of a schema box with its mappings.

Read and write a parameter through its adapter: `SchemaParameters.knob(adapter.parameters, "threshold").setValue(...)`
inside an `editing.modify()` transaction, and subscribe for reactive updates. Each parameter
carries the value/string mappings below, which define its storage range and display formatting.

### Parameter Value Mapping

A stock device's mappings come from its schema: a field's `constraints` (`min`, `max`, `scaling`, or `length` for an
index) give the `ValueMapping`, and the parameter's `unit`, `fractionDigits` and `labels` give the `StringMapping`.
Read them from the parameter:

```typescript
const delay = SchemaParameters.knob(adapter.parameters, "delayMusical");
delay.valueMapping;                                     // ValueMapping<number>, from the schema's constraints
delay.stringMapping.x(delay.getValue()).value;          // "3/16": the index printed through the schema's labels
delay.getPrintValue();                                  // the same, value and unit
```

#### Common Value Mappings

```typescript
ValueMapping.linear(min, max)          // Linear scaling
ValueMapping.linearInteger(min, max)   // Integer linear
ValueMapping.exponential(min, max)     // Exponential (for frequency)
ValueMapping.unipolar()                // 0 to 1
ValueMapping.bipolar()                 // -1 to 1
ValueMapping.DefaultDecibel            // Decibel scaling
```

#### Common String Mappings

```typescript
StringMapping.decible                  // "dB" suffix
StringMapping.percent()                // "%" suffix
StringMapping.numeric({               // Custom formatting
    unit: "ms",
    fractionDigits: 1,
    unitPrefix: true  // μ, m, k prefixes
})
StringMapping.indices(                 // Indexed values
    "",
    ["1/1", "1/2", "1/4", "1/8", ...]
)
```

### Real-Time Metering

Per-device meter data streams through `project.liveStreamReceiver` (a `LiveStreamReceiver`
from `@opendaw/lib-fusion`), addressed by the device `adapter.address`. Subscribe to drive
your own meter UI; `subscribeFloats` returns a `Subscription` — call `.terminate()` on unmount:

```typescript
import type { Address } from "@opendaw/lib-box";

const subscription = project.liveStreamReceiver.subscribeFloats(
    adapter.address,
    (data: Float32Array) => {
        // data carries the device's live meter values (per channel)
        updateMeter(data);
    }
);

// later
subscription.terminate();
```

---

## Code Examples

### Example 1: Simple Single Effect on a Track

```typescript
import { Project, EffectFactories } from "@opendaw/studio-core";
import { AudioUnitBoxAdapter, InstrumentFactories } from "@opendaw/studio-adapters";

async function addReverbToTrack(project: Project) {
    project.editing.modify(() => {
        // Create a track with an instrument
        const { audioUnitBox } = project.api.createInstrument(
            InstrumentFactories.Tape
        );

        const audioEffectsField = project.boxAdapters
            .adapterFor(audioUnitBox, AudioUnitBoxAdapter)
            .audioEffectsField.unwrap("audio unit hosts an audio chain");
        
        // Add reverb to the track
        const reverb = project.api.insertEffect(
            audioEffectsField,
            EffectFactories.AudioNamed.Reverb
        );

        // Customize the reverb
        reverb.label.setValue("Room Reverb");
        float(reverb, "wet").setValue(-6.0);  // Subtle effect
        float(reverb, "decay").setValue(0.5);
    });
}
```

### Example 2: Effect Chain on Single Track

```typescript
async function createTrackWithEffectChain(project: Project) {
    project.editing.modify(() => {
        const { audioUnitBox } = project.api.createInstrument(
            InstrumentFactories.Tape
        );

        const audioEffectsField = project.boxAdapters
            .adapterFor(audioUnitBox, AudioUnitBoxAdapter)
            .audioEffectsField.unwrap("audio unit hosts an audio chain");
        
        const compressor = project.api.insertEffect(
            audioEffectsField,
            EffectFactories.AudioNamed.Compressor,
            0
        );
        compressor.label.setValue("Compressor");
        float(compressor, "threshold").setValue(-15.0);
        float(compressor, "ratio").setValue(4.0);

        const delay = project.api.insertEffect(
            audioEffectsField,
            EffectFactories.AudioNamed.Delay,
            1
        );
        delay.label.setValue("Delay");
        float(delay, "wet").setValue(-12.0);
        float(delay, "feedback").setValue(0.4);

        const reverb = project.api.insertEffect(
            audioEffectsField,
            EffectFactories.AudioNamed.Reverb,
            2
        );
        reverb.label.setValue("Reverb");
        float(reverb, "wet").setValue(-6.0);
        
        console.log("Effect chain created: Compressor -> Delay -> Reverb");
    });
}
```

### Example 3: Master Bus Effects

```typescript
async function setupMasterEffects(project: Project) {
    const masterUnit = project.rootBoxAdapter.audioUnits
        .adapters()
        .find(unit => unit.isOutput);

    if (!masterUnit) {
        console.error("Could not find master audio unit");
        return;
    }

    const masterEffectsField = masterUnit.audioEffectsField
        .unwrap("audio unit hosts an audio chain");

    project.editing.modify(() => {
        masterUnit.box.volume.setValue(-6.0);

        const eq = project.api.insertEffect(
            masterEffectsField,
            EffectFactories.AudioNamed.Revamp,
            0
        );
        eq.label.setValue("Master EQ");

        const compressor = project.api.insertEffect(
            masterEffectsField,
            EffectFactories.AudioNamed.Compressor,
            1
        );
        compressor.label.setValue("Master Glue");
        float(compressor, "threshold").setValue(-12.0);
        float(compressor, "ratio").setValue(2.0);
        float(compressor, "attack").setValue(20.0);
        float(compressor, "release").setValue(200.0);

        const limiter = project.api.insertEffect(
            masterEffectsField,
            EffectFactories.AudioNamed.Compressor,
            2
        );
        limiter.label.setValue("Master Limiter");
        float(limiter, "threshold").setValue(-0.5);
        float(limiter, "ratio").setValue(20.0);
        float(limiter, "attack").setValue(0.5);
    });
}
```

### Example 4: Multiple Tracks with Different Effects

```typescript
async function createMultiTrackSetup(project: Project) {
    project.editing.modify(() => {
        // Each unit has its own chain, so resolve a field per unit as it is created
        // Track 1: Drums with compression and reverb
        const { audioUnitBox: drumsUnit } = project.api.createInstrument(
            InstrumentFactories.Tape
        );
        drumsUnit.volume.setValue(-3.0);
        const drumsEffects = project.boxAdapters
            .adapterFor(drumsUnit, AudioUnitBoxAdapter)
            .audioEffectsField.unwrap("audio unit hosts an audio chain");
        
        const drumsCompressor = project.api.insertEffect(
            drumsEffects,
            EffectFactories.AudioNamed.Compressor,
            0
        );
        drumsCompressor.label.setValue("Drums Compressor");
        float(drumsCompressor, "threshold").setValue(-20.0);
        float(drumsCompressor, "ratio").setValue(6.0);

        const drumsReverb = project.api.insertEffect(
            drumsEffects,
            EffectFactories.AudioNamed.Reverb,
            1
        );
        drumsReverb.label.setValue("Drums Reverb");
        float(drumsReverb, "wet").setValue(-12.0);

        // Track 2: Bass with compression only
        const { audioUnitBox: bassUnit } = project.api.createInstrument(
            InstrumentFactories.Tape
        );
        bassUnit.volume.setValue(-6.0);
        const bassEffects = project.boxAdapters
            .adapterFor(bassUnit, AudioUnitBoxAdapter)
            .audioEffectsField.unwrap("audio unit hosts an audio chain");

        const bassCompressor = project.api.insertEffect(
            bassEffects,
            EffectFactories.AudioNamed.Compressor,
            0
        );
        bassCompressor.label.setValue("Bass Compressor");
        float(bassCompressor, "threshold").setValue(-12.0);
        float(bassCompressor, "ratio").setValue(4.0);

        // Track 3: Vocals with delay and reverb
        const { audioUnitBox: vocalsUnit } = project.api.createInstrument(
            InstrumentFactories.Tape
        );
        vocalsUnit.volume.setValue(-3.0);
        const vocalsEffects = project.boxAdapters
            .adapterFor(vocalsUnit, AudioUnitBoxAdapter)
            .audioEffectsField.unwrap("audio unit hosts an audio chain");

        const vocalsDelay = project.api.insertEffect(
            vocalsEffects,
            EffectFactories.AudioNamed.Delay,
            0
        );
        vocalsDelay.label.setValue("Vocals Delay");
        float(vocalsDelay, "wet").setValue(-18.0);
        float(vocalsDelay, "feedback").setValue(0.3);

        const vocalsReverb = project.api.insertEffect(
            vocalsEffects,
            EffectFactories.AudioNamed.Reverb,
            1
        );
        vocalsReverb.label.setValue("Vocals Reverb");
        float(vocalsReverb, "wet").setValue(-6.0);
        float(vocalsReverb, "decay").setValue(0.7);
    });
}
```

### Example 5: Interactive Effect Control with Subscriptions

```typescript
async function createInteractiveEffects(
    project: Project,
    onEffectAdded?: (name: string) => void
) {
    let audioUnitBox: any = null;
    project.editing.modify(() => {
        const result = project.api.createInstrument(InstrumentFactories.Tape);
        audioUnitBox = result.audioUnitBox;
    });

    const audioUnitAdapter = project.boxAdapters
        .adapterFor(audioUnitBox, AudioUnitBoxAdapter);
    const audioEffectsField = audioUnitAdapter.audioEffectsField
        .unwrap("audio unit hosts an audio chain");
    
    // Subscribe to effect chain changes
    const effectAdapters = audioUnitAdapter.audioEffects
        .unwrap("audio unit hosts an audio chain");
    const chainSubscription = effectAdapters.catchupAndSubscribe({
        onAdd: (effectAdapter) => {
            const effectName = effectAdapter.labelField.getValue();
            console.log("Effect added to track:", effectName);
            onEffectAdded?.(effectName);
            
            // Subscribe to this effect's enable state
            const enableSubscription = effectAdapter.enabledField.catchupAndSubscribe(obs => {
                console.log(`${effectName} ${obs.getValue() ? "enabled" : "disabled"}`);
            });
        },
        onRemove: (effectAdapter) => {
            console.log("Effect removed:", effectAdapter.labelField.getValue());
        }
    });
    
    // Add an effect
    project.editing.modify(() => {
        const delay = project.api.insertEffect(
            audioEffectsField,
            EffectFactories.AudioNamed.Delay
        );
        delay.label.setValue("Interactive Delay");
    });
    
    return {
        audioUnitBox,
        cleanup: () => chainSubscription.terminate()
    };
}
```

### Example 6: Dynamic Effect Creation

```typescript
async function addEffectByName(
    project: Project,
    audioUnitBox: any,
    effectType: string,
    position: number = -1
): Promise<boolean> {
    const factoryMap = {
        "compressor": EffectFactories.AudioNamed.Compressor,
        "delay": EffectFactories.AudioNamed.Delay,
        "reverb": EffectFactories.AudioNamed.Reverb,
        "eq": EffectFactories.AudioNamed.Revamp,
        "crusher": EffectFactories.AudioNamed.Crusher,
        "fold": EffectFactories.AudioNamed.Fold,
        "stereo": EffectFactories.AudioNamed.StereoTool
    };
    
    const factory = factoryMap[effectType.toLowerCase()];
    if (!factory) {
        console.error(`Unknown effect type: ${effectType}`);
        return false;
    }
    
    const audioEffectsField = project.boxAdapters
        .adapterFor(audioUnitBox, AudioUnitBoxAdapter)
        .audioEffectsField.unwrap("audio unit hosts an audio chain");

    let success = false;
    project.editing.modify(() => {
        try {
            const effect = position >= 0
                ? project.api.insertEffect(audioEffectsField, factory, position)
                : project.api.insertEffect(audioEffectsField, factory);
            
            effect.label.setValue(`${factory.defaultName}`);
            success = true;
        } catch (error) {
            console.error(`Failed to add effect: ${error}`);
        }
    });
    
    return success;
}
```

### Example 7: Effect Chain Analysis

```typescript
function analyzeEffectChain(project: Project, audioUnitBox: any) {
    const effectAdapters = project.boxAdapters
        .adapterFor(audioUnitBox, AudioUnitBoxAdapter)
        .audioEffects.unwrap("audio unit hosts an audio chain")
        .adapters();
    
    console.log("=== Effect Chain Analysis ===");
    console.log(`Total effects: ${effectAdapters.length}`);
    
    effectAdapters.forEach((adapter, index) => {
        const label = adapter.labelField.getValue();
        const enabled = adapter.enabledField.getValue();
        const type = adapter.type;
        
        console.log(`[${index}] ${label} (${type}) - ${enabled ? "ON" : "OFF"}`);
    });
}

function disableAllEffects(project: Project, audioUnitBox: any) {
    const effectAdapters = project.boxAdapters
        .adapterFor(audioUnitBox, AudioUnitBoxAdapter)
        .audioEffects.unwrap("audio unit hosts an audio chain")
        .adapters();
    
    project.editing.modify(() => {
        effectAdapters.forEach(adapter => {
            adapter.enabledField.setValue(false);
        });
    });
}

function reorderEffectChain(
    project: Project,
    audioUnitBox: any,
    newOrder: number[]  // Array of current indices in new order
) {
    const effectAdapters = project.boxAdapters
        .adapterFor(audioUnitBox, AudioUnitBoxAdapter)
        .audioEffects.unwrap("audio unit hosts an audio chain")
        .adapters();
    
    project.editing.modify(() => {
        newOrder.forEach((currentIndex, newIndex) => {
            const adapter = effectAdapters[currentIndex];
            adapter.indexField.setValue(newIndex);
        });
    });
}
```

### Common Patterns

#### Getting Current Parameter Value
```typescript
const compressor = /* ... */;
const currentThreshold = float(compressor, "threshold").getValue();
```

#### Changing Parameter with Bound Checking
```typescript
project.editing.modify(() => {
    const min = -60.0, max = 0.0;
    const newValue = Math.max(min, Math.min(max, userValue));
    float(compressor, "threshold").setValue(newValue);
});
```

#### Getting All Effects of Specific Type
```typescript
const effectAdapters = project.boxAdapters
    .adapterFor(audioUnitBox, AudioUnitBoxAdapter)
    .audioEffects.unwrap("audio unit hosts an audio chain")
    .adapters();
const compressors = effectAdapters.filter(
    a => a.box.name === "CompressorDeviceBox"
);
```

### Best Practices

1. Always wrap changes in `project.editing.modify()` transaction
2. Use factory references instead of hardcoding effect creation
3. Subscribe to changes for real-time updates
4. Unsubscribe/terminate when done
5. Use adapter pattern for UI binding
6. Keep effect chain order logical (EQ -> Compression -> Reverb)
7. Test with actual audio for parameter ranges
8. Document custom effect presets

---

## Built-in Effect Reference

### Werkstatt

> **See also:** [Ch. 17 — Modular Devices](./17-modular-devices.md) is the cross-cutting overview that covers Werkstatt alongside Apparat (scriptable instrument, deep dive in [Ch. 20](./20-apparat.md)) and Spielwerk (scriptable MIDI effect). Read that chapter first if you're choosing between modular devices.

Werkstatt is a scriptable audio effect that lets users write custom DSP code in plain JavaScript. The code runs inside an AudioWorklet. Users define a `Processor` class with a `process()` method that receives stereo audio buffers and outputs processed audio sample by sample.

**WASM is not supported.** The SDK design doc states WASM compilation is a future possibility but is not implemented. Werkstatt is JavaScript only.

#### Factory Reference

```typescript
import { EffectFactories } from "@opendaw/studio-core";
import { AudioUnitBoxAdapter } from "@opendaw/studio-adapters";

const audioEffectsField = project.boxAdapters
    .adapterFor(audioUnitBox, AudioUnitBoxAdapter)
    .audioEffectsField.unwrap("audio unit hosts an audio chain");

const effectBox = project.api.insertEffect(audioEffectsField, EffectFactories.Werkstatt);
const werkstattBox = effectBox as WerkstattDeviceBox;
```

- `defaultName`: "Werkstatt"
- `defaultIcon`: `IconSymbol.Code`
- `briefDescription`: "Scriptable FX"
- `external`: false
- `type`: "audio"

#### Box Fields

| Field | Type | Description |
|-------|------|-------------|
| code | string | JavaScript source code (with compiled header prepended) |
| parameters | pointer collection | `WerkstattParameterBox` instances from `// @param` declarations |
| samples | pointer collection | `WerkstattSampleBox` instances from `// @sample` declarations |

Parameters are fully automatable (same automation system as built-in effects).

#### User Processor API

The user must define a `class Processor` with a `process(io, block)` method:

```javascript
class Processor {
    // REQUIRED: Called every audio block
    process({src, out}, {s0, s1}) {
        const [srcL, srcR] = src
        const [outL, outR] = out
        for (let i = s0; i < s1; i++) {
            outL[i] = srcL[i]
            outR[i] = srcR[i]
        }
    }

    // OPTIONAL: Called when a @param knob changes
    paramChanged(label, value) { }

    // OPTIONAL: Called on a transport reset — clear delay lines and tails here
    reset() { }
}
```

A transport reset — a stop that rewinds, `engine.stop(true)`; a pause keeps all device state — reaches the script: with a `reset()` method the engine calls it; without one the `Processor` is rebuilt on the next block (parameters and samples are replayed), so state held in class fields starts fresh and a feedback delay does not keep sounding after Stop.

**`io` Object:**

| Property | Type | Description |
|----------|------|-------------|
| `src` | `ReadonlyArray<Float32Array>` | `[leftInput, rightInput]` |
| `out` | `ReadonlyArray<Float32Array>` | `[leftOutput, rightOutput]` |

**`block` Object:**

| Property | Type | Description |
|----------|------|-------------|
| `s0` | number | First sample index (inclusive) |
| `s1` | number | Last sample index (exclusive) |
| `index` | number | Block counter |
| `bpm` | number | Current tempo |
| `p0` | number | Start position in PPQN (960 ppqn per quarter note) |
| `p1` | number | End position in PPQN |
| `flags` | number | Bitmask (see below) |

**`block.flags` Bitmask:**

| Bit | Value | Name | Description |
|-----|-------|------|-------------|
| 0 | 1 | transporting | Engine is running (play or record) |
| 1 | 2 | discontinuous | Position jumped (loop wrap, seek) — use to reset delay lines, filters |
| 2 | 4 | playing | Transport is actively playing audio |
| 3 | 8 | bpmChanged | Tempo changed this block — recalculate tempo-dependent values |

Check with bitwise AND: `if (block.flags & 4)` = "is playing". Generator scripts that produce audio (ignoring `src`) **must** check `!(block.flags & 4)` and silence the output, otherwise they produce continuous output after Stop.

**Output buffers are NOT zeroed between blocks.** The SDK reuses the same `out` buffer across calls. A bare `return` from `process()` leaves the previous block's samples in the buffer, producing a frozen/held signal instead of silence. Always zero the output explicitly:

```javascript
process({src, out}, block) {
    const [, ] = src
    const [outL, outR] = out
    if (!(block.flags & 4)) {
        for (let i = block.s0; i < block.s1; i++) { outL[i] = 0; outR[i] = 0 }
        return
    }
    // ... generate audio
}
```

**Globals Available:** `sampleRate` — the AudioContext sample rate; `baseFrequency` — the project's A4 in Hz

#### Parameter Declarations (`// @param`)

Declare parameters with comments at the top of the script. Each declaration creates an automatable knob on the device panel.

**Syntax:**
```
// @param <name> [default] [min max type [unit]]
```

**Forms:**

| Declaration | Result |
|---|---|
| `// @param gain` | Unipolar 0-1, default 0 |
| `// @param gain 0.5` | Unipolar 0-1, default 0.5 |
| `// @param gain 0.5 0 1 linear` | Linear 0-1, default 0.5 |
| `// @param time 500 1 2000` | Linear 1-2000, default 500 (auto-linear with 4 tokens) |
| `// @param cutoff 1000 20 20000 exp Hz` | Exponential 20-20000, default 1000, unit "Hz" |
| `// @param steps 4 1 16 int` | Integer 1-16, default 4 |
| `// @param bypass false` | Boolean, default Off |
| `// @param bypass true` | Boolean, default On |
| `// @param bypass bool` | Boolean, default Off |

**Mapping Types:**

| Type | `paramChanged` receives | UI Display |
|------|------------------------|------------|
| *(none/unipolar)* | 0.0-1.0 | percent |
| `linear` | min-max | 2 decimal places |
| `exp` | min-max | 2 decimal places |
| `int` | integer min-max | 0 decimal places |
| `bool` | 0 or 1 | "On"/"Off" |

#### Label Directive (`// @label`)

```
// @label My Custom Filter
```

Sets the device label automatically when the script is compiled. Parsed with `ScriptDeclaration.parseLabel(code): Option<string>`.

#### Parameter Groups (`// @group`)

Organize parameters into visual groups on the device panel with optional colors:

```javascript
// @group Envelope blue
// @param attack 10 1 1000 exp ms
// @param release 100 10 2000 exp ms

// @group Filter
// @param cutoff 1000 20 20000 exp Hz
// @param resonance 0.707 0.1 20 exp
```

Parsed with `ScriptDeclaration.parseGroups(code): ReadonlyArray<DeclarationSection>`.

#### Sample Declarations (`// @sample`)

```
// @sample <name>
```

Creates a file picker drop zone on the device panel. The script reads the loaded audio as `this.samples.<name>` — `null` until it loads, then an `AudioData` (`frames`, `sampleRate`, `numberOfFrames`, `numberOfChannels`), the same contract as Apparat. The slots are re-resolved every block, so a sample dropped while the transport runs appears without a recompile.

#### Sidechain Declarations (`// @sidechain`)

```
// @sidechain <name>
```

Each declaration adds a sidechain input to the device: a `WerkstattSidechainBox` under the device's `side-chains` field (the box accessor is `sideChains`; `label`, `index`, `source` → the tapped unit or device, like the Compressor's `sideChain` pointer). The script reads `this.sidechains.<name>` inside `process()` as `[left, right]` `Float32Array`s — silence while the source is unconnected. Names keep their sources when the lines are reordered; a removed line deletes its box. Reading a name that no line declares throws a named error (the device goes silent and reports it); `this.sidechains` without any declaration is a `TypeError` with a hint appended. A unit tapped by a script sidechain cannot be frozen (`AudioUnitFreeze.hasSidechainDependents`). `ScriptDeclaration.parseSidechains(code)` returns the declarations; `ScriptCompiler.compile` keeps the boxes in step (`ScriptCompiler.reconcileSidechainBoxes`).

#### Latency Declaration (`// @latency`)

```
// @latency <milliseconds>
```

A script whose output lags its input (a look-ahead, an FFT frame) declares the delay so the engine's delay compensation aligns every other path to it: the parallel tracks, the dry path of an effects stack, a bus the track feeds, the metronome and recorded takes. A positive `this.latency = frames` set at runtime overrides the declaration (zero or unset falls back to it). A malformed or negative value fails the compile (`ScriptDeclaration.parseLatency`). Compensation is capped at 0.1 s per stage: see [Delay Compensation](#delay-compensation).

**A failing script renders silence.** A `process()` that throws (or writes a non-finite sample) mutes the device and keeps it muted until the script is compiled again; a device whose script has not loaded yet mutes each block until it does. The engine keeps a device's output between quanta, so leaving it untouched would loop the last quantum. The error reaches the device's status.

#### Code Compilation (ScriptCompiler)

**CRITICAL:** `werkstattBox.code.setValue(script)` does NOT execute the script. You must use `ScriptCompiler.compile()`.

The compilation pipeline:
1. Parses `// @param` declarations from user code
2. Wraps user code into `globalThis.openDAW.werkstattProcessors[uuid]`
3. Registers via `audioContext.audioWorklet.addModule(blob)`
4. Writes back to `werkstattBox.code` with header: `// @werkstatt js 1 <update-number>\n`
5. The processor subscribes to `box.code`, parses the update number, and loads from the global registry

Without compilation, the processor sees `update === 0` and stays silent.

```typescript
import { ScriptCompiler } from "@opendaw/studio-adapters";

const compiler = ScriptCompiler.create({
    headerTag: "werkstatt",
    registryName: "werkstattProcessors",
    functionName: "werkstatt",
});

// 1. Insert effect inside editing.modify()
const audioEffectsField = project.boxAdapters
    .adapterFor(audioBox, AudioUnitBoxAdapter)
    .audioEffectsField.unwrap("audio unit hosts an audio chain");

let werkstattBox: WerkstattDeviceBox;
project.editing.modify(() => {
    const effectBox = project.api.insertEffect(audioEffectsField, EffectFactories.Werkstatt);
    werkstattBox = effectBox as WerkstattDeviceBox;
    werkstattBox.label.setValue("My Effect");
});

// 2. Compile OUTSIDE the transaction (async)
await compiler.compile(audioContext, project.editing, werkstattBox, userCode);

// 3. Parameters are now available
const paramPointers = werkstattBox.parameters.pointerHub.incoming();
```

Other compiler methods:
- `compiler.stripHeader(code)` — removes `// @werkstatt ...` header to recover user code
- `compiler.load(audioContext, deviceBox)` — reloads already-compiled code (e.g., on page load)

#### Accessing Parameters from Host Code

After `compile()`, the SDK creates `WerkstattParameterBox` instances for each `// @param` declaration:

```typescript
import { WerkstattParameterBox } from "@opendaw/studio-boxes";

const paramPointers = werkstattBox.parameters.pointerHub.incoming();
for (const pointer of paramPointers) {
    const paramBox = pointer.box as WerkstattParameterBox;
    const name = paramBox.label.getValue();        // "cutoff"
    const current = paramBox.value.getValue();      // 1000
    const def = paramBox.defaultValue.getValue();   // 1000

    // Update a parameter value
    project.editing.modify(() => {
        paramBox.value.setValue(500);
    });
    // The SDK automatically calls paramChanged("cutoff", 500) on the processor
}
```

`paramBox.value` is a `Float32Field` that supports `Pointers.Automation` and `Pointers.Modulation` — parameters are fully automatable just like built-in effect fields.

#### Safety Constraints

- Code runs in an AudioWorklet thread — no DOM, no fetch, no setTimeout, no imports
- Only `sampleRate` and `baseFrequency` (the project's A4 in Hz, 440 by default) are available as globals
- Must only read/write sample indices from `s0` to `s1` (exclusive)
- **Never allocate memory inside `process()`** — no `new`, no array/object literals, no closures, no string concatenation (causes GC pauses)
- Output validated every block: NaN or amplitude > 1000 (~60dB) silences the processor

#### Examples

**Default — Simple Gain:**

```javascript
// @param gain 1.0

class Processor {
    gain = 1
    paramChanged(label, value) {
        if (label === "gain") this.gain = value
    }
    process({src, out}, {s0, s1}) {
        const [srcL, srcR] = src
        const [outL, outR] = out
        for (let i = s0; i < s1; i++) {
            outL[i] = srcL[i] * this.gain
            outR[i] = srcR[i] * this.gain
        }
    }
}
```

**Ring Modulator:**

```javascript
// @param frequency 440 20 20000 exp Hz
// @param mix 0.5

class Processor {
    frequency = 440
    mix = 0.5
    phase = 0

    paramChanged(label, value) {
        if (label === "frequency") this.frequency = value
        if (label === "mix") this.mix = value
    }

    process({src, out}, {s0, s1}) {
        const [srcL, srcR] = src
        const [outL, outR] = out
        const phaseInc = this.frequency / sampleRate
        for (let i = s0; i < s1; i++) {
            const mod = Math.sin(this.phase * 2 * Math.PI)
            this.phase = (this.phase + phaseInc) % 1.0
            const wet = this.mix
            const dry = 1 - wet
            outL[i] = srcL[i] * dry + srcL[i] * mod * wet
            outR[i] = srcR[i] * dry + srcR[i] * mod * wet
        }
    }
}
```

**Biquad Lowpass Filter:**

```javascript
// @param cutoff 1000 20 20000 exp Hz
// @param resonance 0.707 0.1 20 exp

class Processor {
    cutoff = 1000
    resonance = 0.707
    b0 = 0; b1 = 0; b2 = 0; a1 = 0; a2 = 0
    xL1 = 0; xL2 = 0; yL1 = 0; yL2 = 0
    xR1 = 0; xR2 = 0; yR1 = 0; yR2 = 0

    constructor() { this.recalc() }

    paramChanged(label, value) {
        if (label === "cutoff") this.cutoff = value
        if (label === "resonance") this.resonance = value
        this.recalc()
    }

    recalc() {
        const w0 = 2 * Math.PI * this.cutoff / sampleRate
        const alpha = Math.sin(w0) / (2 * this.resonance)
        const cosw0 = Math.cos(w0)
        const a0 = 1 + alpha
        this.b0 = ((1 - cosw0) / 2) / a0
        this.b1 = (1 - cosw0) / a0
        this.b2 = this.b0
        this.a1 = (-2 * cosw0) / a0
        this.a2 = (1 - alpha) / a0
    }

    process({src, out}, {s0, s1}) {
        const [srcL, srcR] = src
        const [outL, outR] = out
        for (let i = s0; i < s1; i++) {
            const xL = srcL[i]
            outL[i] = this.b0*xL + this.b1*this.xL1 + this.b2*this.xL2 - this.a1*this.yL1 - this.a2*this.yL2
            this.xL2 = this.xL1; this.xL1 = xL; this.yL2 = this.yL1; this.yL1 = outL[i]
            const xR = srcR[i]
            outR[i] = this.b0*xR + this.b1*this.xR1 + this.b2*this.xR2 - this.a1*this.yR1 - this.a2*this.yR2
            this.xR2 = this.xR1; this.xR1 = xR; this.yR2 = this.yR1; this.yR1 = outR[i]
        }
    }
}
```

#### Built-in Example Scripts (in SDK app)

1. **Hard Clipper** — hard/soft clipping with threshold
2. **Ring Modulator** — frequency-controlled ring modulation
3. **Simple Delay** — time/feedback delay with pre-allocated buffers
4. **Biquad Lowpass** — biquad filter with coefficient recalculation
5. **Alienator** — multi-stage: chaos feedback, wavefolder, bitcrusher, decimator, ring mod
6. **Beautifier** — mastering enhancer: warmth, air, punch, width, output gain

#### Imports

- `WerkstattDeviceBox`, `WerkstattParameterBox`, `WerkstattSampleBox` from `@opendaw/studio-boxes`
- `WerkstattDeviceBoxAdapter`, `ScriptCompiler`, `ScriptDeclaration` from `@opendaw/studio-adapters`

---

### Spielwerk

> **See also:** [Ch. 17 — Modular Devices](./17-modular-devices.md) covers Spielwerk in the context of the other two scriptable devices (Apparat instrument, Werkstatt audio effect). Read that chapter first if you want the cross-cutting picture before diving into MIDI-specific Spielwerk patterns.

Spielwerk is a scriptable MIDI effect where users write a JavaScript `Processor` class that receives incoming note events and yields notes. It sits in the MIDI effect chain before the instrument (e.g., Vaporisateur). Parameters declared via `// @param` comments appear as automatable knobs.

By default Spielwerk **passes every incoming note through unchanged**, and the notes the generator yields are **added on top**. A device with no script, an empty `process`, or a script that failed to compile is therefore transparent — it never swallows the notes of the track it sits on. Declare `// @no-pass` to suppress the incoming notes so the device emits **only** what the generator yields (see [Note Routing](#note-routing--no-pass) below).

#### Factory Reference

```typescript
import { EffectFactories } from "@opendaw/studio-core";
import { AudioUnitBoxAdapter } from "@opendaw/studio-adapters";

// The MIDI chain, not the audio one — Spielwerk sits before the instrument
const midiEffectsField = project.boxAdapters
    .adapterFor(audioUnitBox, AudioUnitBoxAdapter)
    .midiEffectsField.unwrap("audio unit hosts a midi chain");

const effectBox = project.api.insertEffect(midiEffectsField, EffectFactories.Spielwerk);
const spielwerkBox = effectBox as SpielwerkDeviceBox;
```

- `defaultName`: "Spielwerk"
- `defaultIcon`: `IconSymbol.Code`
- `briefDescription`: "Scriptable FX"
- `external`: false
- `type`: "midi"

Listed in `EffectFactories.MidiNamed` alongside Arpeggio, Note Filter, Pitch, Scale Matrix, Velocity, Zeitgeist, and WclapMidi.

#### Box Fields

| Field | Type | Description |
|-------|------|-------------|
| code | string | JavaScript source code (with compiled header prepended) |
| parameters | pointer collection | `WerkstattParameterBox` instances from `// @param` declarations |
| samples | pointer collection | `WerkstattSampleBox` instances from `// @sample` declarations |

Parameters are fully automatable (same automation system as built-in effects).

#### User Processor API

The user must define a `class Processor` with a generator `* process()` method:

```javascript
class Processor {
    // REQUIRED: Generator function called every audio block.
    // Incoming notes pass through automatically (unless // @no-pass);
    // everything yielded here is ADDED on top of them.
    * process(block, events) {
        for (const event of events) {
            if (event.gate) {
                yield { ...event, pitch: event.pitch + 12 }  // add an octave layer
            }
        }
    }

    // OPTIONAL: Called when a @param knob changes
    paramChanged(label, value) { }

    // OPTIONAL: Called on transport jump or play->pause
    reset() { }
}
```

**`block` Object:**

| Property | Type | Description |
|----------|------|-------------|
| `from` | number | Start position in ppqn (inclusive), 480 ppqn = 1 quarter note |
| `to` | number | End position in ppqn (exclusive) |
| `bpm` | number | Current tempo |
| `flags` | number | Bitmask: 1=transporting, 2=discontinuous, 4=playing |

**`events` Iterator** — A unified stream of note-ons and note-offs:

**Note-on** (`gate: true`):

| Property | Type | Description |
|----------|------|-------------|
| `gate` | true | Note-on indicator |
| `id` | number | Unique note instance identifier |
| `position` | number | Position in ppqn |
| `duration` | number | Duration in ppqn |
| `pitch` | number | MIDI pitch 0-127 |
| `velocity` | number | 0.0-1.0 |
| `cent` | number | Fine pitch offset in cents |

**Note-off** (`gate: false`):

| Property | Type | Description |
|----------|------|-------------|
| `gate` | false | Note-off indicator |
| `id` | number | Matches the note-on id |
| `position` | number | Position in ppqn |
| `pitch` | number | MIDI pitch 0-127 |

**Yielded Output Notes:**

Output notes do not need `gate` or `id` — the engine manages note lifecycle:

```javascript
yield { position, duration, pitch, velocity, cent }
```

**Position rules:**
- `position >= block.from` and `< block.to` — emitted immediately
- `position >= block.to` — held in internal scheduler, emitted in future block
- `position < block.from` — **ERROR**, processor silenced

#### Note Routing (`// @no-pass`)

Incoming notes are forwarded verbatim and the generator's yields are added on top. A
`// @no-pass` line (exact form — trailing text throws at compile) suppresses the input
so the script owns the output alone. Which one you want follows from what the
processor does:

| Processor | Directive |
|---|---|
| Transform (velocity, pitch, timing) | `// @no-pass`, otherwise the original note sounds alongside your version |
| Filter (probability gate, range filter) | `// @no-pass`, otherwise the rejected notes still pass |
| Replace (sequencer, arpeggiator) | `// @no-pass` |
| Add (harmonizer, echo tail, ghost notes) | no directive — the original is kept for you |

Passed-through notes keep their identity: position, duration, pitch, velocity, cent and
their note-off arrive downstream exactly as they came in.

#### Parameter Declarations (`// @param`)

Same syntax as Werkstatt. See the [Werkstatt parameter declarations section](#parameter-declarations--param) for full reference.

**Quick Reference:**

```
// @param <name> [default] [min max type [unit]]
```

| Declaration | Result |
|---|---|
| `// @param amount` | Unipolar 0-1, default 0 |
| `// @param amount 0.5` | Unipolar 0-1, default 0.5 |
| `// @param delay 120 24 480 int ppqn` | Integer 24-480, default 120, unit "ppqn" |
| `// @param freq 440 20 20000 exp Hz` | Exponential 20-20000, default 440 |
| `// @param bypass false` | Boolean, default Off |

Types: `linear`, `exp`, `int`, `bool` (or omit for unipolar 0-1).

#### Safety Constraints

- Code runs in the AudioWorklet thread — no DOM, no fetch, no setTimeout, no imports
- `MAX_NOTES_PER_BLOCK = 128` — silences processor if exceeded
- `MAX_SCHEDULED_NOTES = 128` — silences if scheduler queue overflows
- All yielded notes validated: pitch 0-127, velocity 0.0-1.0, positive duration, position not in past, NaN detection
- Runtime errors caught and reported via `engine.subscribeDeviceMessage(uuid, listener)`
- When silenced, the incoming notes keep flowing through the device until the next
  successful compile, so a broken script never mutes the track. A processor that
  declared `// @no-pass` stays silent instead — suppressing the input is what its
  author asked for.
- On transport discontinuity or play-to-pause: all retained notes released, scheduler cleared, `reset()` called

#### Examples

**Passthrough is the default** — a script that yields nothing (or no script at all) is
transparent. There is no need to re-yield incoming events; doing so plays each note
twice.

**Chord Generator** (`// @no-pass` — the root is yielded as interval 0, so the
forwarded original would double it):

```javascript
// @no-pass
// @param mode 0 0 3 int

class Processor {
    mode = 0

    paramChanged(label, value) {
        if (label === "mode") this.mode = value
    }

    * process(block, events) {
        for (const event of events) {
            if (event.gate) {
                const intervals = [
                    [0, 4, 7],       // major
                    [0, 3, 7],       // minor
                    [0, 4, 7, 11],   // major 7th
                    [0, 3, 7, 10],   // minor 7th
                ][this.mode]
                for (const interval of intervals) {
                    yield {
                        position: event.position,
                        duration: event.duration,
                        pitch: event.pitch + interval,
                        velocity: interval === 0 ? event.velocity : event.velocity * 0.8,
                        cent: 0
                    }
                }
            }
        }
    }
}
```

**Probability Gate** (`// @no-pass` — a filter must own the output, or the rejected
notes still pass):

```javascript
// @no-pass
// @param chance 0.5

class Processor {
    chance = 0.5

    paramChanged(label, value) {
        if (label === "chance") this.chance = value
    }

    * process(block, events) {
        for (const event of events) {
            if (event.gate && Math.random() < this.chance) {
                yield event
            }
        }
    }
}
```

**Echo / Note Delay** (no directive — the dry note passes through automatically; the
script yields only the repeats):

```javascript
// @param repeats 3 1 8 int
// @param delay 240 60 960 int ppqn
// @param decay 0.7

class Processor {
    repeats = 3
    delay = 240
    decay = 0.7

    paramChanged(label, value) {
        if (label === "repeats") this.repeats = value
        if (label === "delay") this.delay = value
        if (label === "decay") this.decay = value
    }

    * process(block, events) {
        for (const event of events) {
            if (event.gate) {
                let vel = event.velocity
                for (let r = 1; r <= this.repeats; r++) {
                    vel *= this.decay
                    if (vel < 0.01) break
                    yield {
                        position: event.position + this.delay * r,
                        duration: event.duration,
                        pitch: event.pitch,
                        velocity: vel,
                        cent: 0
                    }
                }
            }
        }
    }
}
```

#### Built-in Example Scripts (in SDK app)

1. **Chord Generator** — generates major/minor/7th chords from single notes
2. **Velocity** — target-based velocity mapping with strength, random, offset, dry/wet
3. **Pitch** — transpose by octaves, semitones, and cents
4. **Random Humanizer** — random timing jitter and velocity variation
5. **Probability Gate** — randomly filters notes based on chance parameter
6. **Echo / Note Delay** — repeated delayed copies with decaying velocity
7. **Pitch Range Filter** — only passes notes within a pitch range
8. **303 Sequencer** — autonomous step sequencer with deterministic pseudo-random patterns

#### Imports

- `SpielwerkDeviceBox` from `@opendaw/studio-boxes`
- `SpielwerkDeviceBoxAdapter`, `ScriptCompiler`, `ScriptDeclaration` from `@opendaw/studio-adapters` (shared with Werkstatt)

---

### Tone3000

Tone3000 (internally `NeuralAmp`, formerly "Neural Amp") is an AI-powered amplifier/pedal/cab modeling effect that runs Neural Amp Modeler (NAM) models via WebAssembly inside the AudioWorklet. It supports multiple independent instances, mono/stereo processing, and loading models from local `.nam` files or the Tone 3000 online marketplace.

#### Factory Reference

```typescript
import { EffectFactories } from "@opendaw/studio-core";
import { AudioUnitBoxAdapter } from "@opendaw/studio-adapters";

const audioEffectsField = project.boxAdapters
    .adapterFor(audioUnitBox, AudioUnitBoxAdapter)
    .audioEffectsField.unwrap("audio unit hosts an audio chain");

const neuralAmpBox = project.editing
    .modify(() => project.api.insertEffect(audioEffectsField, EffectFactories.NeuralAmp))
    .unwrap("insertEffect");  // an EffectDeviceSchemaBox named "NeuralAmpDeviceBox"
```

- `defaultName`: "Tone3000"
- `defaultIcon`: `IconSymbol.Tone3000` (changed from `IconSymbol.NeuralAmp`)
- `briefDescription`: "Amp Modeler"
- `external`: true (only effect with this flag — UI displays it with a logo instead of standard icon)
- `type`: "audio"

#### Parameters

| Parameter | Type | Box Default | Adapter Mapping | Range | Description |
|-----------|------|-------------|-----------------|-------|-------------|
| inputGain | float32 | 0.0 dB | `decibel(-72, 0, 12)` | -inf to +12 dB | Input drive level |
| outputGain | float32 | 0.0 dB | `decibel(-72, 0, 12)` | -inf to +12 dB | Output level compensation |
| mix | float32 | 1.0 | `linear(0, 1)` | 0-100% | Dry/wet blend |
| mono | boolean | true | boolean | true/false | Sum L+R to mono for processing |

`inputGain`, `outputGain`, and `mix` are automatable.

The decibel mapping `decibel(-72, 0, 12)` means:
- unitValue 0.0 = -inf (silence)
- unitValue 0.5 = 0 dB (unity)
- unitValue 1.0 = +12 dB

#### Box Fields

| Field ID | Name | Type | Description |
|----------|------|------|-------------|
| 11 | input-gain | float32 | Input gain in dB, automatable |
| 12 | output-gain | float32 | Output gain in dB, automatable |
| 13 | mono | boolean | Mono processing mode |
| 14 | mix | float32 | Dry/wet mix 0.0-1.0, automatable |
| 20 | model | pointer | Points to a `NeuralAmpModelBox` |

#### NeuralAmpModelBox

Models are stored in separate boxes with content-addressable UUIDs (SHA256 of model JSON):

| Field | Type | Description |
|-------|------|-------------|
| label | string | Display name (e.g., "Fender Twin — standard") |
| model | string | Full NAM JSON (uncompressed, 40KB-400KB) |

Multiple Tone3000 devices (`"NeuralAmpDeviceBox"`) can share the same model box (deduplication via SHA256).

#### Processing

**Mono Mode (default):**
1. Sum L+R to mono: `(inL + inR) * 0.5 * inputGain`
2. Run through WASM NAM instance
3. Apply output gain and mix: `out = dry * in + wet * processed`

**Stereo Mode:**
1. Apply input gain to each channel independently
2. Run L through instance 0, R through instance 1 (two WASM instances)
3. Apply output gain and mix per channel

**Passthrough:** When no model is loaded or WASM is not ready, audio passes through unchanged.

#### NAM Model File Format

`.nam` files are JSON with this structure:

```typescript
interface NamModel {
    version: string;                    // Semantic version
    architecture: string;               // "WaveNet", "LSTM", "ConvNet"
    config: NamModelConfig;             // Layer configs
    weights: number[];                  // All model weights as flat array
    metadata?: {
        name?: string;                  // Display name
        modeled_by?: string;            // Author
        gear_type?: string;             // "amp"|"pedal"|"pedal_amp"|"amp_cab"|...
        gear_make?: string;             // "Fender", "Marshall", etc.
        gear_model?: string;            // "Deluxe Reverb", "JCM800", etc.
        tone_type?: string;             // "clean"|"overdrive"|"crunch"|"hi_gain"|"fuzz"
        loudness?: number;              // dB
    };
}
```

Model sizes by architecture variant:
- **Standard**: ~400KB, ~8% CPU
- **Lite**: ~200KB, ~5-6% CPU
- **Feather**: ~80KB, ~4-5% CPU
- **Nano**: ~40KB, ~3% CPU

#### Loading Models

**From Local `.nam` File:**

```typescript
import { UUID } from "@opendaw/lib-std";
import { DeviceFields, PointerField } from "@opendaw/lib-box";
import { NeuralAmpModelBox } from "@opendaw/studio-boxes";

const modelJson = await fetch("/path/to/model.nam").then(r => r.text());
const jsonBuffer = new TextEncoder().encode(modelJson);
const uuid = await UUID.sha256(jsonBuffer.buffer as ArrayBuffer);

project.editing.modify(() => {
    const modelBox = NeuralAmpModelBox.create(project.boxGraph, uuid, box => {
        box.label.setValue("My Amp Model");
        box.model.setValue(modelJson);
    });
    DeviceFields.typed(neuralAmpBox, "model", PointerField).refer(modelBox);
});
```

**From Tone 3000 Marketplace:** The SDK app opens a popup to `https://www.tone3000.com/api/v1/select` where users browse and select tones. The selected model is downloaded and stored via the same SHA256/dedup flow.

#### WASM Runtime (`@opendaw/nam-wasm`)

The `@opendaw/nam-wasm` package (v1.0.3) provides the WASM-based NAM inference engine:

- Compiled from NeuralAmpModelerCore C++ via Emscripten
- Singleton WASM module shared across all Tone3000 instances
- Each processor creates 1-2 WASM instances (1 for mono, 2 for stereo)
- Binary loaded lazily on first use via `engineToClient.fetchNamWasm()`
- `nam.wasm` is one of the SDK's runtime files: served at `/opendaw/nam.wasm` (the `openDAW()` Vite plugin from `@opendaw/studio-sdk/vite` serves and emits it) and installed by `SdkAssets.install()`

**Key WASM API:**

| Method | Description |
|--------|-------------|
| `createInstance()` | Create NAM instance, returns ID |
| `destroyInstance(id)` | Free instance resources |
| `loadModel(id, jsonString)` | Load .nam JSON into instance |
| `process(id, input, output)` | Process mono audio through model |
| `setSampleRate(rate)` | Set sample rate for all instances |
| `reset(id)` | Reset instance state (call on transport stop) |

#### The `external` Flag

`external: true` is a UI-only concern. In the SDK's DevicesBrowser:
- External effects are separated by a divider
- Displayed with Tone3000 logo instead of standard icon
- Tone3000 is the **only** effect with `external: true`

This flag does NOT affect processing, box creation, or any runtime behavior.

#### Imports

- `NeuralAmpModelBox` from `@opendaw/studio-boxes`; the device itself is an `EffectDeviceSchemaBox` named `"NeuralAmpDeviceBox"` (fields by name with `DeviceFields.typed` from `@opendaw/lib-box`)
- `PluginAudioEffectAdapter`, `SchemaParameters` from `@opendaw/studio-adapters` for its parameters (`inputGain`, `outputGain`, `mix`)
- WASM runtime: `@opendaw/nam-wasm` (npm package)
