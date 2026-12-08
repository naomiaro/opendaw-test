# Instruments

Creating instruments and driving the stock ones from code: `createInstrument` and `InstrumentFactories`, Tape,
Vaporisateur, Nano (sampler), Cubed (303-style sequencer), Neon (CZ phase distortion), Apparat (scriptable),
instrument adapters' `namedParameter`, and writing parameter values safely. Transactions, Option and adapter rules
are in core.md; arming a capture so keys play is in midi.md / recording.md.

Contents: Create an instrument · Instrument adapters and parameters · Write parameter values safely · Tape ·
Vaporisateur · Nano · Cubed · Neon · Apparat

## Create an instrument

- `project.api.createInstrument(factory, options?)` returns `{ audioUnitBox, instrumentBox, trackBox }` directly
  (no Option). Call it inside `editing.modify()`; `modify` forwards the return value as `Option<R>`.
  `options`: `name`, `icon`, `index`, `attachment`, `destination` (an `AudioBusBox` to route to instead of master).
  (.d.ts: @opendaw/studio-adapters/dist/factories/InstrumentOptions.d.ts)
- Factories live in `InstrumentFactories` (`@opendaw/studio-adapters`): `Tape`, `Nano`, `Playfield`, `Vaporisateur`,
  `Neon`, `Cubed`, `Tubular`, `Korpus`, `Guitar`, `Surgeon`, `Sampler`, `Soundfont`, `Apparat`, `MIDIOutput`, `Wclap`,
  `InstrumentComposite`, the `OpenDrum*` voices. `InstrumentFactories.Named` is the subset for a device menu.
- Only `Nano` (an `AudioFileBox`), `Soundfont` (a `SoundfontFileBox`) and `Playfield` (a pad list) take an
  attachment; every other factory's attachment type is `void`.
- A capture the factory created (the unit's `CaptureMidi` / `CaptureAudio`) is resolvable only after the creating
  transaction commits: arm it and set its fields in a SECOND transaction, or keys stay silent (midi.md).

## Instrument adapters and parameters

Get the adapter with `project.boxAdapters.adapterFor(box, NanoDeviceBoxAdapter)` (same for `CubedDeviceBoxAdapter`,
`NeonDeviceBoxAdapter`, `VaporisateurDeviceBoxAdapter`, `TapeDeviceBoxAdapter`, `ApparatDeviceBoxAdapter`, …). Each
implements `InstrumentDeviceBoxAdapter` (`type = "instrument"`, `accepts` = `"midi"` or `"audio"`).

- `adapter.namedParameter.<name>` is an `AutomatableParameterFieldAdapter`: `setValue(v)` (in the parameter's own
  unit), `setUnitValue(0..1)` (through the mapping), `getValue()`, `getUnitValue()`, `valueMapping`, `stringMapping`,
  `modulationTarget`, `field`. Write through it inside `editing.modify()`.
- Some are nested: Vaporisateur `oscillators[i]`, `noise.*`; Neon `vibrato.*`, `lines[i].*`.
- Cubed's `cutoff` / `resonance` / `envMod` / `decay` / `accent` are typed `AutomatableParameterFieldAdapter<PrimitiveValues>`
  (not `<number>`): type a generic UI helper with the bare `AutomatableParameterFieldAdapter`, or TS2322 follows.
- Apparat has no `namedParameter`: its script-declared parameters are `adapter.parameters` (a `ParameterAdapterSet`).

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
  project.editing.modify(() => {
    writeChecked(nano.namedParameter.rootKey, 57);
    writeChecked(nano.namedParameter.octave, -1);
  });
  ```
  `ValueMapping.linearInteger(min, max).clamp` rounds, so a fraction fails the check too.
  (upstream: packages/lib/std/src/value-mapping.ts at the 0.0.192 tag)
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
  `box.oscillators.fields()[i].waveform` / `volume` (dB) / `octave` / `tune` explicitly (`ClassicWaveform` from
  `@opendaw/lib-dsp`).
- The box's top-level `volume`, `octave`, `tune`, `waveform` are deprecated (JSDoc `@deprecated`): `setValue` on them
  panics ("… is deprecated, a write would not be saved"). Use the oscillator fields.
  (upstream: packages/studio/forge-boxes/src/schema/devices/instruments/VaporisateurDeviceBox.ts at the 0.0.192 tag)
- Through the adapter, `namedParameter.cutoff.setUnitValue(x)` etc. stays inside each field's mapping.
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
Swap later inside a transaction: find-or-create the new `AudioFileBox`, `nano.file.refer(newFile)`, and delete the
old file box if this pointer was its only user (check `old.pointerHub.size() === 1` BEFORE the refer). Deleting a file
box unregisters the sample and ends its loader; selecting that sample again builds a new loader that asks your
provider again — so keep the provider able to answer for every sample the page can still select.

- `adapter.file()` is `Option<AudioFileBoxAdapter>`; its `peaks` and `data` are Options too. Peaks arrive after the
  loader finishes; repaint a waveform then.
- `project.engine.queryLoadingComplete()` resolves for a FAILED sample as well (the engine swallows the failure and
  plays silence). After it, read `project.sampleManager.getOrCreate(uuid).state.type` and handle `"error"`.
  (upstream: packages/studio/core-wasm/src/processor.ts at the 0.0.192 tag, `#trackResource`)

### Parameters (`namedParameter`)

`volume` (label "Gain", `ValueMapping.DefaultDecibel`: −72..0 dB, −12 at mid, −∞ at unit 0), `octave` (int −3..3),
`tune` (±1200 ct), `rootKey` (int 0..127, default 60), `attack` (0.001–5 s, exponential), `release` (0.001–8 s,
exponential), `sampleStart` / `sampleEnd` (0..1), `loop` (bool), `loopFade` (0.001–1 s, exponential), `loopStart` /
`loopEnd` (0..1), `panning` (bipolar, unit 0.5 = centre), `polyphone` (label "Mode", default Poly), `oneShot`,
`fixedPitch`, `tail` (bools, default off). All are automatable and modulatable.
(upstream: packages/studio/adapters/src/devices/instruments/NanoDeviceBoxAdapter.ts at the 0.0.192 tag)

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
  still releases it. Fixed pitch plays every key at the root key, octave and tune still applied. Pan keeps the near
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

`project.liveStreamReceiver.subscribeFloats(adapter.positionsAddress, positions => …)` delivers the positions of up to
16 sounding voices in SOURCE FRAMES. A −1 ends the list when fewer than 16 sound (entries after it are stale); with 16
there is no −1. Divide by `numberOfFrames − 1` for a share. The device keeps broadcasting while idle (first entry −1),
and a releasing voice still has a head. Draw to a canvas in the callback; no framework state per packet.
```ts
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

- Patterns live ON the device box: `box.patterns` (16 × `CubedPattern`: `length` Int32 1–64 + 64 packed Int32
  `steps`). `CubedStep.pack` / `unpack` convert `{ note, active, slide, accent }` ↔ the packed int;
  `CubedStep.DefaultNote` is the default step's note.
- The adapter's pattern operations are plain field writes — wrap each in `editing.modify()`:
  `writeCurrentPattern(data)`, `transformCurrentPattern(fn)`, `clearCurrentPattern()`,
  `randomizeCurrentPattern(options?)`, `rotateCurrentPattern(offset)`.
- What survives beyond `length`: only `rotateCurrentPattern`, `transformCurrentPattern` and length changes keep the
  steps past the length. `writeCurrentPattern` resets them to the default step (and silently ignores input past 64
  steps; it clamps `length` to 1..64), `randomizeCurrentPattern` fills up to the current length and resets the rest,
  `clearCurrentPattern` clears all 64.
  (upstream: packages/studio/adapters/src/devices/instruments/CubedDeviceBoxAdapter.ts at the 0.0.192 tag)
- `readCurrentPattern()` slices to `length`, so `CubedPatternData.toJSON` carries only `length` steps. A grid that
  shows all 64 reads `currentPattern().steps.getField(i)` directly.
- `CubedPatternData.parseNote` accepts `60`, `C3`, `C#3` (60 = C3) → `Option<int>`; `fromJSON` → `Option`.
  `CubedPatternTransform` (`transpose`, `invert` → Option; `double`, `reverse`), `CubedPatternNotes` (`toNotes`,
  `fromNotes`) and `CubedRandomize` (`Default`, `Motifs`, `Contours`) are in `@opendaw/studio-adapters`.
- `AblPattern.parse(text)` reads ABL2/ABL3 `.pat` text and does not throw on garbage: check
  `parsed.steps.length === 0`. `AblPattern.BASE_NOTE` is the file's pitch 0 — not `CubedStep.DefaultNote`.

### Playback rules

- The step is the transport position in sixteenths modulo the pattern length. A timeline loop wrap (any
  discontinuity) restarts the count and releases the held note: with a 4-bar loop a length that does not divide 64
  is cut short at the wrap; with the loop off the pattern cycles on its own length.
- `currentPattern()` reads `patternIndex` — the TARGET pattern. A plain `patternIndex` write while playing switches
  audio at the next bar line (stopped: at once; re-selecting the playing pattern disarms the pending switch). An
  automated or modulated `patternIndex` switches at once. Render the grid from the target immediately.
  (upstream crate: crates/stock-devices/device-cubed/src/pattern.rs, device.rs)
- Cubed has its own `groove` pointer (grooves: midi.md).
- Playhead: the device streams its step (−1 when idle):
  `project.liveStreamReceiver.subscribeIntegers(adapter.address.append(0), values => showStep(values[0]))`.

## Neon

CZ-101-style phase-distortion synth.
- Box fields: `lineSelect`, `modulation`, `octave`, `detune` (±4800 ct), `tune` (±1200 ct), `glideTime`,
  `voicingMode`, `vibrato.{wave,delay,rate,depth}`, `lines.fields()[i].{wave1,wave2,dcwKeyFollow,dcaKeyFollow}`,
  `envelopes.fields()[0..5]` — order line 1 pitch/DCW/DCA, line 2 pitch/DCW/DCA; or `Neon.envelopeIndex(line, kind)`
  / `adapter.envelope(line, kind)`. `NeonEnvelope`: `rate1..rate8`, `level1..level8` (0–99), `sustain` (0 = none,
  1–8 = stage), `end` (1–8).
- Line Select ("1", "2", "1+1'", "1+2'"): "1" sounds line 1, "2" line 2, "1+1'" line 1 plus a detuned COPY of line 1
  (line 2's settings unused), "1+2'" both lines with line 2 detuned. `detune` applies only to the primed line, so in
  modes "1" and "2" it is inaudible by design. Check Line Select before debugging "detune does nothing".
  (upstream crate: crates/stock-devices/device-neon/src/voice.rs, `routing`)
- Labels come from the SDK: `Neon.Waves`, `Neon.LineSelect`, `Neon.Modulation`, `Neon.VibratoWaves`.
- Envelope rate → time follows a measured hardware table, not one exponential: a full 0..99 swing takes about 2.5 s
  at rate 35, 0.43 s at 53, 64 ms at 70, 2 ms at 99. A DCA attack slower than about rate 55 barely rises during a
  short click on a key; very fast decays collapse to a tick; key follow shortens times up the keyboard.
  (upstream crate: crates/stock-devices/device-neon/src/envelope.rs, `full_swing_seconds`)
- CZ sysex: `CzSysex.isToneDump(bytes)`, `decode(bytes)` (reads the tone at the END of the buffer) → `CzTone`,
  `encode(tone, channel?, program?)`. The codec quantizes (panel 0–99 ↔ hardware bytes): `decode(encode(t))` is a
  projection, a fixpoint after one round trip, not identity. Test round trips as fixpoint plus ±1, never deep-equal.
- `NeonPreset.apply(box, tone)` writes the box: run it inside `editing.modify()`. It writes fractional cents to
  `detune`; round before showing semitones + cents.
  ```ts
  if (CzSysex.isToneDump(bytes)) {
    const tone = CzSysex.decode(bytes);
    project.editing.modify(() => NeonPreset.apply(neonBox, tone));
  }
  ```

## Apparat

Scriptable instrument (JavaScript DSP). Compile, `@param`, sample and error rules are shared with Werkstatt and
Spielwerk: effects.md.
- Create with `project.api.createInstrument(InstrumentFactories.Apparat)` (not `insertEffect`) and compile onto the
  returned `instrumentBox`.
- `@param` grammar: `// @param <name> <default> <min> <max> [mapping] [unit]`; a unit needs an explicit mapping
  before it (`linear`, `exp`, `int`, `bool`): `// @param detune 14 0 50 linear ct` compiles, `… 50 ct` fails with
  "unknown mapping 'ct'". (upstream: packages/studio/adapters/src/ScriptDeclaration.ts at the 0.0.192 tag)
- `reset()` is not called on a Stop while playing (that is a pause: voices end through `noteOff`). It is called on a
  Stop while already stopped, on `engine.stop(true)`, when the device is disabled, and when its MIDI effect chain
  changes. Honour a fast fade there. (upstream: packages/studio/core-wasm/src/processor.ts at the 0.0.192 tag,
  `#stop`; crate: crates/engine/src/plugin_instrument.rs)
- The engine splits render quanta at event boundaries: `process()` blocks can be a few samples long or empty. Never
  decide (e.g. voice removal) on one block's samples; accumulate across blocks.
- An offline render registers a script only when its stored `code` starts with the compiler's header; a script
  without it is not loaded offline (export.md).
