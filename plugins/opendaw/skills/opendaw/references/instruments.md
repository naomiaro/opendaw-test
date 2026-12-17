# Instruments

Creating instruments and driving the stock ones from code: `createInstrument` and `InstrumentFactories`, Tape,
Vaporisateur, Nano (sampler), Cubed (303-style sequencer), Neon (CZ phase distortion), Apparat (scriptable),
stock instruments as plugins (fields by name, parameters by schema), and writing parameter values safely. Transactions, Option and adapter rules
are in core.md; arming a capture so keys play is in midi.md / recording.md.

Contents: Create an instrument · Instrument adapters and parameters · Write parameter values safely · Tape ·
Vaporisateur · Nano · Cubed · Neon · Apparat · Tubular · Korpus · Playfield · Composite layers · WebCLAP instrument

## Create an instrument

- `project.api.createInstrument(factory, options?)` returns `{ audioUnitBox, instrumentBox, trackBox }` directly
  (no Option). Call it inside `editing.modify()`; `modify` forwards the return value as `Option<R>`.
  `options`: `name`, `icon`, `index`, `attachment`, `destination` (an `AudioBusBox` to route to instead of master).
  (.d.ts: @opendaw/studio-adapters/dist/factories/InstrumentOptions.d.ts)
- Factories live in `InstrumentFactories` (`@opendaw/studio-adapters`): `Tape`, `Nano`, `Playfield`, `Vaporisateur`,
  `Neon`, `Cubed`, `Tubular`, `Korpus`, `Guitar`, `Surgeon`, `Sampler`, `Soundfont`, `Apparat`, `MIDIOutput`, `Wclap`,
  `InstrumentComposite`, the `OpenDrum*` voices. `InstrumentFactories.Named` is the subset for a device menu,
  `InstrumentFactories.sorted()` its entries in menu order (a function, not a constant).
- Only `Nano` (an `AudioFileBox`), `Soundfont` (a `SoundfontFileBox`) and `Playfield` (a pad list) take an
  attachment; every other factory's attachment type is `void`.
- A capture the factory created (the unit's `CaptureMidi` / `CaptureAudio`) is resolvable only after the creating
  transaction commits: arm it and set its fields in a SECOND transaction, or keys stay silent (midi.md).

## Instrument adapters and parameters

Every stock instrument (Nano, Vaporisateur, Neon, Cubed, Tubular, Korpus, Guitar, Surgeon, Sampler, Soundfont, the
OpenDrum voices) is a plugin: its box is an `InstrumentDeviceSchemaBox` (`@opendaw/lib-box`) whose `name` is still
"NanoDeviceBox" etc., and its adapter is `PluginInstrumentAdapter`. Fields by name, parameters by schema field name,
the catalogue and the lower-level `PluginDevices.createStockInstrument`: effects.md, Stock devices are plugins. Tape,
Playfield, MIDIOutput, Apparat, Wclap and InstrumentComposite keep box and adapter classes of their own
(`TapeDeviceBoxAdapter`, `ApparatDeviceBoxAdapter`, …). Every instrument adapter implements
`InstrumentDeviceBoxAdapter` (`type = "instrument"`, `accepts` = `"midi"` or `"audio"`).

```ts
import { DeviceFields, Float32Field } from "@opendaw/lib-box";
import { PluginInstrumentAdapter, SchemaParameters } from "@opendaw/studio-adapters";

const { parameters } = project.boxAdapters.adapterFor(instrumentBox, PluginInstrumentAdapter);
project.editing.modify(() => {
  SchemaParameters.knob(parameters, "cutoff").setUnitValue(0.4);           // through the mapping
  DeviceFields.typed(instrumentBox, "glideTime", Float32Field).setValue(0); // a raw field write
});
```

- A parameter is an `AutomatableParameterFieldAdapter`: `setValue(v)` (in the parameter's own unit),
  `setUnitValue(0..1)` (through the mapping), `getValue()`, `getUnitValue()`, `valueMapping`, `stringMapping`,
  `modulationTarget`, `field`. Write through it inside `editing.modify()`.
- Nested fields take a dotted path: Vaporisateur `oscillators.0.volume`, `noise.attack`, `lfo.rate`; Neon
  `vibrato.rate`, `lines.1.wave1`, `envelopes.2.rate1` (`PluginBoxes.fieldAt(box, path)`). `SchemaParameters.knob`
  panics on a name two nested objects share (`volume` in both oscillators): use `knobOf(parameters, field)` with
  the field from `fieldAt`. The match is on the LEAF name, so the top-level `release`, `attack`, `octave`, `tune`,
  `volume` and `waveform` throw too (they repeat under `noise.*` / `oscillators.N.*`): reach the top-level one with
  `knobOf(parameters, DeviceFields.typed(box, "release", Float32Field))`. Rule and evidence: `effects.md`, Stock
  devices are plugins. (upstream: packages/studio/adapters/src/devices/plugins/SchemaParameters.ts)
- Labels of index parameters (Neon's Line Select and waves, Korpus's exciters and objects, Nano's Mode) are the
  schema's parameter `labels`: `param.stringMapping.x(index).value`. No label table is exported.
- Apparat's script-declared parameters are `adapter.parameters` on `ApparatDeviceBoxAdapter` (a
  `ParameterAdapterSet`, not `SchemaParameters.Parameters`).

## Write parameter values safely

- `setValue` does not clamp and box fields do not enforce their schema range (core.md). A preset or a JSON import
  that carries an out-of-range value, a fraction for an integer parameter, or `NaN` is stored as given and rendered.
  Check every value against the parameter's own mapping and THROW inside the transaction, which aborts it:
  ```ts
  const writeChecked = <T extends number | boolean>(p: AutomatableParameterFieldAdapter<T>, value: T): void => {
    if (typeof value === "number" && !Number.isFinite(value)) throw new Error(`${p.name}: ${value} is not finite`);
    if (p.valueMapping.clamp(value) !== value) throw new Error(`${p.name}: ${value} out of range`);
    p.setValue(value);
  };
  const { parameters } = project.boxAdapters.adapterFor(nanoBox, PluginInstrumentAdapter);
  project.editing.modify(() => {
    writeChecked(SchemaParameters.knob(parameters, "rootKey"), 57);
    writeChecked(SchemaParameters.knob(parameters, "octave"), -1);
  });
  ```
  `ValueMapping.linearInteger(min, max).clamp` rounds, so a fraction fails the check too.
  (upstream: packages/lib/std/src/value-mapping.ts at the 0.1.8 tag)
- `setUnitValue` clamps a unit value outside 0..1 but passes `NaN` through; guard non-finite input first.
- Integer parameters (`octave` −3..3 = 7 positions, `rootKey` 0..127 = 128) sit at unit values `k / (n − 1)`, which
  are not exactly representable. A slider stepping in unit space reads back a value a hair off its step grid and its
  arrow keys stop moving. Drive integer controls in whole positions and convert with
  `valueMapping.x(int)` / `valueMapping.y(unit)`.
- Note names: the SDK prints MIDI note 60 as "C3" (`MidiKeys.toFullString`, `@opendaw/lib-dsp`), so 57 is "A2".

## Tape

- `InstrumentFactories.Tape` plays audio regions and clips (`TapeDeviceBoxAdapter`, `accepts = "audio"`); it is the
  instrument a recording unit uses.
- The factory writes `flutter` 0.2, `wow` 0.05, `noise` 0.02, `saturation` 0.5, and the adapter exposes them as
  parameters, but the engine reads none of them: they change nothing audible.
  (upstream crate: crates/engine/src — no reader of TapeDeviceBox fields 10–13)
- Disabling the Tape (`enabled` false) silences it and resets its playback state.
  (upstream crate: crates/engine/src/audio_region_player.rs)

## Vaporisateur

Subtractive synth, no external files.
- The box schema defaults both oscillators' `volume` to −∞ dB; the factory makes oscillator 1 a −6 dB saw and leaves
  oscillator 2 a silent square. A patch that must sound the same regardless of factory defaults sets
  `oscillators.<i>.waveform` / `volume` (dB) / `octave` / `tune` explicitly through `PluginBoxes.fieldAt` (`ClassicWaveform`
  from `@opendaw/lib-dsp`).
- The box's top-level `volume`, `octave`, `tune`, `waveform` are deprecated (`"deprecated": true` in the schema):
  `setValue` on them panics ("… is deprecated, a write would not be saved"). Use the oscillator fields.
  (upstream: crates/stock-devices/device-vaporisateur/schema.json; packages/lib/box/src/primitive.ts)
- Through the parameters, `SchemaParameters.knob(parameters, "cutoff").setUnitValue(x)` etc. stays inside each
  field's mapping.
- The filter divides its Q (`resonance`, the field holds Q itself, 0.01–10) by `filterOrder^1.25` before it cascades
  the sections, so the default resonance 0.1 at order 4 runs each section at Q ≈ 0.018: an overdamped lowpass that
  starts rolling off a long way below the cutoff. Measured on a five-voice unison pad at 2400 Hz: order 4 at the
  default resonance read about 40 dB quieter than order 1 (−42 against −4 dBFS RMS); order 2 at resonance 0.707
  (Q ≈ 0.30 per section) read −6 dBFS RMS. Set `resonance` with the order, not the order alone.
  (upstream: crates/dsp/src/biquad.rs, `ModulatedBiquad::process`; crates/stock-devices/device-vaporisateur/schema.json;
  measured: https://github.com/naomiaro/opendaw-test/blob/main/debug/2026-12-15-freeze-vs-bounce/note.md)
- Sustained notes make filter or volume modulation audible; a decaying arpeggio hides it.

## Nano

Polyphonic sampler: one sample, root key, start/end region, crossfaded loop, play modes. 64 voices, the oldest is
stolen. (upstream crate: crates/stock-devices/device-nano/src/lib.rs, voice.rs)

### Create with a sample, swap samples

`AudioFileBox` is a mandatory-edge target: the transaction that creates it must also point something at it. Create
the file box and the Nano in ONE transaction. The file box's UUID is the sample's UUID — the sample manager asks your
sample provider for it (setup.md).
```ts
const { instrumentBox } = project.editing.modify(() => {
  const file = AudioFileBox.create(project.boxGraph, sampleUuid, box => {
    box.fileName.setValue("pad.wav");
    box.endInSeconds.setValue(durationSeconds);
  });
  return project.api.createInstrument(InstrumentFactories.Nano, { attachment: file });
}).unwrap("Nano was not created");
```
Swap later inside a transaction: find-or-create the new `AudioFileBox`, `NanoFields.of(nanoBox).file.refer(newFile)`,
and delete the
old file box if this pointer was its only user (check `old.pointerHub.size() === 1` BEFORE the refer). Deleting a file
box unregisters the sample and ends its loader; selecting that sample again builds a new loader that asks your
provider again — so keep the provider able to answer for every sample the page can still select.

- `NanoFields` (`@opendaw/studio-adapters`) is the Nano's typed surface: `NanoFields.of(box)` gives every field typed
  (`file`, `volume`, `rootKey`, …, `tail`), `NanoFields.isNano(box)` / `asNano(box)` tell a Nano apart, and
  `NanoFields.viewOf(project.boxAdapters, box)` gives a view with `file()` (`Option<AudioFileBoxAdapter>`),
  `namedParameter.sampleStart` / `.sampleEnd` and `positionsAddress`. The file's `peaks` and `data` are Options
  too; peaks arrive after the loader finishes, repaint a waveform then.
  (.d.ts: @opendaw/studio-adapters/dist/devices/instruments/Playfield/NanoFields.d.ts)
- `project.engine.queryLoadingComplete()` resolves for a FAILED sample as well (the engine swallows the failure and
  plays silence). After it, read `project.sampleManager.getOrCreate(uuid).state.type` and handle `"error"`.
  (upstream: packages/studio/core-wasm/src/processor.ts at the 0.1.8 tag, `#trackResource`)

### Parameters (`SchemaParameters.knob` / `.toggle` by field name)

`volume` (label "Gain", `ValueMapping.DefaultDecibel`: −72..0 dB, −12 at mid, −∞ at unit 0), `octave` (int −3..3),
`tune` (±1200 ct), `rootKey` (int 0..127, default 60), `attack` (0.001–5 s, exponential), `release` (0.001–8 s,
exponential), `sampleStart` / `sampleEnd` (0..1), `loop` (bool), `loopFade` (0.001–1 s, exponential), `loopStart` /
`loopEnd` (0..1), `panning` (bipolar, unit 0.5 = centre), `polyphone` (label "Mode", default Poly), `oneShot`,
`fixedPitch`, `tail` (bools, default off). All are automatable and modulatable.
(upstream: crates/stock-devices/device-nano/schema.json)

### How a voice plays

- Output gain is `gain × velocity`, through a squared envelope: velocity 0 is silent.
- Start, end and all loop points are shares of the WHOLE sample, not of the region. Start past end plays backwards.
- A voice fixes its region (start/end, including modulation of Sample Start) on its first block: moving Start/End is
  heard on the NEXT note. Everything else is read every block and changes sounding notes: root key, octave, tune,
  loop on/off, loop points, fade, attack, release, gain, pan (pan glides over 5 ms).
- A region shorter than one source frame plays nothing. The loop points are ordered, clamped inside the region, and
  fall back to the whole region when less than one source frame lies between them — "one frame" is relative to the
  sample's length, so 0.1 % of a 60 s sample is 60 ms.
- Loop fade: capped at half the loop span, measured in SOURCE seconds (an octave up crosses it in half the time). The
  head crossfades over the last `fade` before the loop end with material `span − fade` earlier, then wraps to
  `loopStart + fade`, so the loop repeats every `span − fade`. Switching the loop off mid-note lets the voice run out.
- Play modes: Mono fades the sounding voice out over 5 ms when a new note starts (squared: about 40 dB down within
  ~6 ms). One-shot ignores the note-off and plays to the region's end — unless the loop is on, then the note-off
  still releases it (measured: a looped one-shot eighth note stops 250.8 ms after its start, the eighth plus the
  1 ms release the measurement set; `release` is 0.001..8 s, default 0.1 s — upstream:
  crates/stock-devices/device-nano/schema.json). Fixed pitch plays every key at the root key, octave and tune still applied. Pan keeps the near
  side at 1 and turns the far side down linearly. `polyphone` is read at note-on; `oneShot` at note-off and every
  block (switching it off after the note-off releases the note).
- `tail` decides what the end of the PLAYED part of the sample does (`sampleEnd`, or `sampleStart` reversed): off, the
  note stops dead there; on, a one-shot starts its release there and plays on into the rest of the sample, and a
  gated note with the loop off fades out over the last 5 ms before it.
  (upstream crate: crates/stock-devices/device-nano/src/voice.rs; measured:
  https://github.com/naomiaro/opendaw-test/blob/main/debug/2026-11-04-nano-play-modes/note.md)
- A modulated Sample Start: create the LFO unipolar (`bipolar.setValue(false)`); a bipolar LFO on a start of 0
  spends half of each cycle clamped at 0, and on a start of 1 only a negative depth does anything. A synced LFO
  re-anchors on play, locate and every loop jump (modulation.md).

### Read heads (live)

`project.liveStreamReceiver.subscribeFloats(view.positionsAddress, positions => …)` (`view` from
`NanoFields.viewOf`) delivers the positions of up to
16 sounding voices in SOURCE FRAMES. A −1 ends the list when fewer than 16 sound (entries after it are stale); with 16
there is no −1. Divide by `numberOfFrames − 1` for a share. The device keeps broadcasting while idle (first entry −1),
and a releasing voice still has a head. Draw to a canvas in the callback; no framework state per packet.
```ts
const nano = NanoFields.viewOf(project.boxAdapters, nanoBox);
const sub = project.liveStreamReceiver.subscribeFloats(nano.positionsAddress, positions => {
  const frames = nano.file().flatMap(f => f.data).match({ none: () => 0, some: d => d.numberOfFrames });
  if (frames < 2) return;
  const shares: number[] = [];
  for (const frame of positions) { if (frame < 0) break; shares.push(frame / (frames - 1)); }
  drawHeads(shares);
});
```

## Cubed

303-style monophonic bass voice with a built-in 16-pattern step sequencer. The sequencer follows the transport (it
plays while the project plays); no note region or armed capture is needed. MIDI input layers live notes on the same
mono voice.

### Pattern data

- Patterns live ON the device box: `patterns` (16 × an object of `length` Int32 1–64 + 64 packed Int32 `steps`),
  reached by path: `PluginBoxes.fieldAt(box, "patterns.3.length")`, `"patterns.3.steps.12"`. A step packs
  `{ note, active, slide, accent }` into one int: MIDI note in bits 0–6, active bit 7, slide bit 8, accent bit 9; the
  default step's note is 36. (upstream: crates/stock-devices/device-cubed/schema.json,
  crates/stock-devices/device-cubed/editor/CubedStep.ts)
- The pattern tools (write, transform, clear, randomize, rotate, ABL2/ABL3 `.pat` import, pattern ↔ notes) belong to
  the device's editor and are not exported: a host writes the `length` and `steps` fields itself, inside
  `editing.modify()`. Steps past `length` keep their values and sound again when the length grows. Read the editor
  for how its tools treat them (upstream: crates/stock-devices/device-cubed/editor/CubedActions.ts,
  CubedPatternTransform.ts, CubedRandomize.ts, AblPattern.ts — in those, randomized notes start at
  `(octave + 2) * 12 + root` and an ABL file's pitch 0 is MIDI 36).

### Playback rules

- The step is the transport position in sixteenths modulo the pattern length. A timeline loop wrap (any
  discontinuity) restarts the count and releases the held note: with a 4-bar loop a length that does not divide 64
  is cut short at the wrap; with the loop off the pattern cycles on its own length.
- `patternIndex` is the TARGET pattern. A plain `patternIndex` write while playing switches
  audio at the next bar line (stopped: at once; re-selecting the playing pattern disarms the pending switch). An
  automated or modulated `patternIndex` switches at once. Render the grid from the target immediately.
  (upstream crate: crates/stock-devices/device-cubed/src/pattern.rs, device.rs)
- Cubed has its own `groove` pointer (grooves: midi.md).
- Playhead: the device streams its step (−1 when idle):
  `project.liveStreamReceiver.subscribeIntegers(box.address.append(0), values => showStep(values[0]))`.

### Measured: idle, accents, track notes (offline, 48 and 44.1 kHz)

- Cubed is not silent with an empty pattern: the VCA sums its envelopes and a leak constant, so the free-running
  oscillator sits near −88 dBFS from frame 0 (`device-cubed/src/voice.rs:444`). Judge idle against a floor, not zero.
- A track note at velocity 1 is an accent (threshold 100/127, `cubed.md:184`) and fires the filter's cutoff sweep, and
  Env Mod 0 still leaves a residual on the cutoff (`voice.rs:205`). Read a pitch off a plain step (velocity 0.5).
- Surgeon with its pattern slot Off plays track notes at their key (`surgeon.md:36-37`; line 14 of the manual says it
  takes none, which contradicts lines 36-37). While the transport plays the note takes the pattern's lane amounts
  (`device-surgeon/src/engine.rs:191-199`): zero Feedback, Strike, Fold and Length's lanes to read a clean pitch.
- The OpenDrum voices vary per hit (hat, cymbal, rim, clap seed from a hit counter; Guitar and Neon from the note's
  event id), so two notes in one render differ with no defect: compare A/B renders with the note first and alone. A
  clap's band read needs several hits averaged (about 14 cents standard deviation on the octave over eight hits).

## Neon

CZ-101-style phase-distortion synth.
- Box fields: `lineSelect`, `modulation`, `octave`, `detune` (±4800 ct), `tune` (±1200 ct), `glideTime`,
  `voicingMode`, `vibrato.{wave,delay,rate,depth}`, `lines.fields()[i].{wave1,wave2,dcwKeyFollow,dcaKeyFollow}`,
  `envelopes.0` … `envelopes.5` — order line 1 pitch/DCW/DCA, line 2 pitch/DCW/DCA (index = line × 3 + kind). Each
  envelope: `rate1..rate8`, `level1..level8` (0–99), `sustain` (0 = none, 1–8 = stage), `end` (1–8).
  (upstream: crates/stock-devices/device-neon/schema.json)
- Line Select ("1", "2", "1+1'", "1+2'"): "1" sounds line 1, "2" line 2, "1+1'" line 1 plus a detuned COPY of line 1
  (line 2's settings unused), "1+2'" both lines with line 2 detuned. `detune` applies only to the primed line, so in
  modes "1" and "2" it is inaudible by design. Check Line Select before debugging "detune does nothing".
  (upstream crate: crates/stock-devices/device-neon/src/voice.rs, `routing`)
- `octave` and `tune` fold into one whole-instrument frequency multiplier, `2^(octave + tune/1200)`: global pitch
  for both lines, unlike `detune` (octave ±1 doubles or halves every frequency) (upstream crate:
  crates/stock-devices/device-neon/src/lib.rs at the 0.1.8 tag).
- Labels come from the schema's parameter `labels` (`lineSelect`, `modulation`, `vibrato.wave`, `lines.<i>.wave1` /
  `wave2`): read them through the parameter's `stringMapping`.
- Envelope rate → time follows a measured hardware table, not one exponential. The time is that of a FULL 0..99
  swing of the raw value, which moves linearly in raw units (a 0→70 stage takes 70/99 of it): about 2.5 s at rate
  35, 0.43 s at 53, 64 ms at 70, 2 ms at 99. The DCA maps the raw value to a gain through its own dB curve, so a
  rate-35 attack from 0 is −12 dB at 1.77 s, about −8 dB at 2 s, −1 dB at 2.43 s and at full level at 2.51 s
  (measured: [skill-claims note](https://github.com/naomiaro/opendaw-test/blob/main/debug/2026-12-08-skill-claims/note.md),
  rate 53 full at 0.43 s). A DCA attack slower than about rate 55 barely rises during a short click on a key; very
  fast decays collapse to a tick; key follow shortens times up the keyboard.
  (upstream crate: crates/stock-devices/device-neon/src/envelope.rs, `full_swing_seconds`)
- CZ sysex import and the preset writer belong to the device's editor and are not exported (upstream:
  crates/stock-devices/device-neon/editor/CzSysex.ts, NeonPreset.ts). A host that ports them: the tone dump is
  recognised by its framing (first bytes `F0 44`, last `F7`) and the tone is read from the END of the buffer; the
  codec quantizes (panel 0–99 ↔ hardware bytes), so a decode of an encode is a projection, a fixpoint after one round
  trip, not identity — test round trips as fixpoint plus ±1, never deep-equal. The preset writer stores fractional
  cents in `detune`; round before showing semitones + cents.

## Apparat

Scriptable instrument (JavaScript DSP). Compile, `@param`, sample and error rules are shared with Werkstatt and
Spielwerk: effects.md.
- Create with `project.api.createInstrument(InstrumentFactories.Apparat)` (not `insertEffect`) and compile onto the
  returned `instrumentBox`.
- `@param` grammar: `// @param <name> <default> <min> <max> [mapping] [unit]`; a unit needs an explicit mapping
  before it (`linear`, `exp`, `int`, `bool`): `// @param detune 14 0 50 linear ct` compiles, `… 50 ct` fails with
  "unknown mapping 'ct'". (upstream: packages/studio/adapters/src/ScriptDeclaration.ts at the 0.1.8 tag)
- `reset()` is not called on a Stop while playing (that is a pause: voices end through `noteOff`). It is called on a
  Stop while already stopped, on `engine.stop(true)`, when the device is disabled, and when its MIDI effect chain
  changes. Honour a fast fade there. (upstream: packages/studio/core-wasm/src/processor.ts at the 0.1.8 tag,
  `#stop`; crate: crates/engine/src/plugin_instrument.rs)
- The engine splits render quanta at event boundaries: `process()` blocks can be a few samples long or empty. Never
  decide (e.g. voice removal) on one block's samples; accumulate across blocks.
- An offline render registers a script only when its stored `code` starts with the compiler's header; a script
  without it is not loaded offline (export.md).

## Tubular

Six-operator FM synth, DX7 compatible (`InstrumentFactories.Tubular`, a plugin: `PluginInstrumentAdapter`).
- A voice is a 155-byte DX7 patch. The DX7 sysex codec (single voices and 32-voice cartridges) and the preset
  writer that maps a patch onto the box belong to the device's editor and are not exported (upstream:
  crates/stock-devices/device-tubular/editor/Dx7Sysex.ts, TubularPreset.ts); a host writes the schema's fields.
- The box's `engine` field is deprecated: the device always runs msfa's "Modern" operator kernel.
  (upstream crate: crates/stock-devices/device-tubular/src/lib.rs; upstream:
  crates/stock-devices/device-tubular/schema.json)

## Korpus

Physical-modelling instrument (`InstrumentFactories.Korpus`, 16 voices). `exciter` (Strike, Breath, Bow, Pick, Wind)
plays object A (Marimba, Vibraphone, Bell, Membrane, Plate, Piano Wire; under Pick the labels name strings, under
Wind pipes); `objectB` is the same list plus Off (the default); `routing` Parallel or Serial; `couple` 0..1, default 0.
(upstream: crates/stock-devices/device-korpus/schema.json; upstream crate:
crates/stock-devices/device-korpus/src/device.rs `POLY_VOICES`)
Korpus ships no built-in presets (no preset module in its editor, as Neon and Tubular have); save and load its
settings with the SDK's preset system, `PresetEncoder` / `PresetDecoder` (export.md) (upstream:
crates/stock-devices/device-korpus/editor/, packages/studio/adapters/src/preset/).

## Playfield

Drum pads (`InstrumentFactories.Playfield`, attachment = a pad list). Each pad is a composite cell holding its own
instrument; a pad's sample has a `gate` of Off, On or Loop (`Gate` in the Playfield adapters). Pads are managed
through `project.api.createPlayfieldPad(playfield, key, factory, attachment?)`, `copyPlayfieldPad(cell, key)`,
`pasteAudioUnitAsPad(playfield, key, data)` and `movePadToUnit(cell, insertion?)`; Nano pads are created with
`tail` on. (.d.ts: @opendaw/studio-core/dist/project/ProjectApi.d.ts; upstream:
packages/studio/forge-boxes/src/schema/devices/instruments/PlayfieldDeviceBox.ts at the 0.1.8 tag)

## Composite layers

`InstrumentFactories.InstrumentComposite` layers instruments: each layer is an `InstrumentCompositeCellBoxAdapter`
with its own instrument, MIDI and audio chains and a gain / pan / mute / solo strip (`asCompositeCell()`, core.md).
Through `project.api`: `createCompositeLayer(composite, factory, attachment?, atIndex?)`,
`setLayerInstrument(cell, factory, attachment?)`, `moveCompositeLayer(composite, from, to)`,
`duplicateCompositeLayer(cell)`, `deleteCompositeLayer(cell)`, `pasteAudioUnitAsLayer(composite, data, notes?)`,
`wrapInstrumentIntoComposite(instrumentBox)` (re-hosts the unit's MIDI and audio effects into the new layer by
pointer, so automation keeps its targets). The layer calls return an `Attempt`.
- Any notes-track instrument can be a layer, `MIDIOutput` included; Tape (an audio track) cannot, and neither can
  Playfield or InstrumentComposite itself (`InstrumentFactories.isLayerInstrument`).
- `project.api.wrapEffectsIntoComposite(effects)` moves audio effects of ONE chain into the first entry of a new
  `AudioEffectCompositeBox` placed at the lowest index among them (`Attempt<AudioEffectCompositeBox, string>`; MIDI
  effects or effects from two chains are refused).
(upstream: packages/studio/core/src/project/ProjectApi.ts, packages/studio/adapters/src/factories/InstrumentFactories.ts
at the 0.1.8 tag)

## WebCLAP instrument

`InstrumentFactories.Wclap` (`WclapInstrumentBoxAdapter`) hosts a CLAP instrument compiled to WebAssembly. The factory
writes only label, icon and host: set `box.url` (the `.wclap.tar.gz` bundle) and `box.clapId` yourself, through
`adapter.urlField` / `adapter.clapIdField`. Parameters and state come from the running worklet as for the WebCLAP
effect (effects.md, Stock audio effects): one `WclapParameterBox` per parameter that is neither hidden nor read-only,
exposed through `adapter.parameters`; `box.pluginState` (bytes) holds the plugin state, `box.state` is a legacy base64 copy read only while `pluginState` is empty (effects.md, the WebCLAP row).
(upstream: packages/studio/adapters/src/factories/InstrumentFactories.ts,
packages/studio/core/src/wclap/ at the 0.1.8 tag)
