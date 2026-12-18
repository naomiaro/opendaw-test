# MIDI Deep Dive

> **Skip if:** your app doesn't deal with MIDI input, MIDI editing, or virtual instruments. Audio-only DAWs can ignore this chapter.
>
> **Prerequisites:** [Ch. 04 (Box System)](./04-box-system-and-reactivity.md), [Ch. 08 (Recording)](./08-recording.md) for capture, [Ch. 11 (Effects)](./11-effects.md) for the MIDI-effect API surface.

MIDI surfaces in openDAW are split across several layers: the box-graph data model (notes are boxes), the live engine (hardware capture and instrument routing), and the studio adapters (typed accessors). This chapter consolidates them into one reference, plus walks through the patterns for programmatic note creation, hardware capture, and the seven MIDI effects that ship with the SDK.

**Honest about gaps:** the SDK is strong on programmatic note creation and hardware *input*, with a working MIDI-effects pipeline. MIDI *output* to external gear and standalone MIDI Clock configuration exist in the codebase but don't have a documented consumer API yet — flagged inline where they come up.

## The data model

Three boxes carry every MIDI note in an openDAW project.

### `NoteRegionBox`

A region on a track that contains MIDI notes. Symmetric to `AudioRegionBox` but holds notes instead of an audio file.

| Field | Type | Meaning |
|---|---|---|
| `regions` | `PointerField<RegionCollection>` | Parent track's `regions` field |
| `events` | `PointerField<NoteEventCollection>` | The note collection it plays |
| `position` | `Int32Field` | Timeline position in PPQN |
| `duration` | `Int32Field` | Length in PPQN |
| `loopOffset` / `loopDuration` | `Int32Field` | Looping bounds (PPQN) |
| `eventOffset` | `Int32Field` | **Deprecated.** Still on the box so stored documents read, but `createNoteRegion` no longer writes it and the engine ignores it — playback always starts at the collection's origin |
| `mute` | `BooleanField` | |
| `label`, `hue` | `StringField`, `Int32Field` | UI labelling |

A `NoteRegionBox` doesn't own its notes — it *points* at a `NoteEventCollectionBox`. That indirection means two regions can share the same notes (loop a phrase across multiple bars, link two takes), and copy-on-write is explicit.

### `NoteEventCollectionBox`

The container for notes. Two pointer fields, no scalar data of its own:

| Field | Type | Meaning |
|---|---|---|
| `events` | `Field<NoteEvents>` | Points at the individual `NoteEventBox`es |
| `owners` | `Field<NoteEventCollection>` | Points at the `NoteRegionBox`es using this collection |

The `events` field is the "downward" side — individual notes register themselves here. The `owners` field is the "upward" side — when a region wants to use this collection, it refers `box.events.refer(collection.owners)`.

### `NoteEventBox`

The actual MIDI note. Fields:

| Field | Type | Default | Meaning |
|---|---|---|---|
| `events` | `PointerField<NoteEvents>` | — | Back-reference to the collection |
| `position` | `Int32Field` | 0 | Position within the region, in PPQN |
| `duration` | `Int32Field` | 240 | Length in PPQN (240 = one 16th note) |
| `pitch` | `Int32Field` | 60 | MIDI pitch (0–127, 60 = C3 in the SDK's names, `MidiKeys.toFullString`) |
| `velocity` | `Float32Field` | ≈0.787 | 0.0–1.0 |
| `cent` | `Float32Field` | 0 | Fine-tune in cents (±50) |

`NoteEventBox` still carries `playCount`, `playCurve` and `chance`, but they are deprecated: a project saved before
the feature boxes existed is migrated out of them on load, and a write throws ("… is deprecated, a write would not be
saved"). Repeats and chance live in optional boxes: a repeat box and a chance box point at their note, and a grouped
note points at its group box (`NoteEventBox.group`):

| Box | Fields | Meaning |
|---|---|---|
| `NoteEventRepeatBox` | `count` (1–128), `curve` (−1…1), `length` (0…1), `velocityFade` (−1…1) | The note plays `count` times across its `duration`; `curve` bends the spacing, `length` sets each part's length, `velocityFade` walks the velocity across the parts |
| `NoteEventChanceBox` | `chance` (0–100) | Probability the note plays at all; the decision is seeded by the timeline (`TimelineBox.seed`), the note and its position, so a pass is repeatable |
| `NoteEventGroupBox` | `chance`, `mode` (`NoteEventFeatures.GroupMode.PlayAll` / `.PlayOne`) | Several notes that share one chance; Play One sounds one of them per pass. A grouped note's own chance box is removed |

Read and write them through `NoteEventFeatures` (`@opendaw/studio-adapters`) — `readChance` / `writeChance`,
`readPlayCount` / `writePlayCount`, `readPlayCurve` / `writePlayCurve`, `readRepeatLength` / `writeRepeatLength`,
`readVelocityFade` / `writeVelocityFade`, `group(notes, mode)`, `clearRandom(note)` — inside `editing.modify()`. A
write that leaves a box at its defaults removes it rather than storing it (chance 100 on an ungrouped note; one play,
curve 0, length 1 and fade 0 for a repeat). The adapter reads them too:
`.chance`, `.playCount`, `.playCurve`, `.repeatLength`, `.velocityFade`, `.group`, and `.parts()` lists the parts a
repeated note plays.

Note positions are **region-local** (PPQN from the region's `position`, not from the timeline origin). A note at `position: 0` plays when the region itself starts. A repeat box is how openDAW expresses things like "ratcheted hi-hat" without inflating the note list — one note plays `count` times within its `duration`, with velocity walked along `velocityFade`.

## Creating notes programmatically

The transaction pattern for placing a region with notes on it. Inside one `editing.modify()`:

```typescript
import { UUID } from "@opendaw/lib-std";
import { PPQN } from "@opendaw/lib-dsp";
import {
  NoteEventBox,
  NoteEventCollectionBox,
  NoteRegionBox,
} from "@opendaw/studio-boxes";

const { Quarter } = PPQN;

project.editing.modify(() => {
  // 1. Create the collection that will hold the notes.
  const collection = NoteEventCollectionBox.create(
    project.boxGraph,
    UUID.generate(),
  );

  // 2. Create the region that plays this collection.
  NoteRegionBox.create(project.boxGraph, UUID.generate(), (box) => {
    box.regions.refer(trackBox.regions);
    box.events.refer(collection.owners);
    box.position.setValue(0);          // beat 1
    box.duration.setValue(Quarter * 4); // one bar in 4/4
    box.label.setValue("Bassline");
  });

  // 3. Add notes — each `events.refer(collection.events)` registers it.
  for (let beat = 0; beat < 4; beat++) {
    NoteEventBox.create(project.boxGraph, UUID.generate(), (box) => {
      box.events.refer(collection.events);
      box.position.setValue(beat * Quarter); // 0, 960, 1920, 2880
      box.duration.setValue(Quarter / 2);     // eighth note
      box.pitch.setValue(48 + beat);          // C2, C#2, D2, D#2
      box.velocity.setValue(0.8);
    });
  }
});
```

A few patterns worth knowing:

- **Two-step or one-step?** You can either create the region and notes in one `editing.modify()` (one undo step that adds everything) or split them across multiple transactions (each step undoable independently). For programmatic patterns where the user thinks of "this whole bar" as one operation, one transaction is right.
- **The region's `events.refer(collection.owners)`** — note the `.owners` on the right-hand side. The region points at the collection's *owners* slot; symmetrically, individual notes point at the collection's *events* slot via `box.events.refer(collection.events)`. The asymmetry is the box-system's way of expressing the "one collection, many regions, many notes" topology.
- **Position is region-local.** When a region moves on the timeline, every note moves with it because positions are stored relative to the region.

### Using the adapter helper

If you have an `NoteEventCollectionBoxAdapter` rather than the raw box, you can use its `createEvent` shortcut instead of constructing `NoteEventBox`es by hand:

```typescript
import { NoteEventCollectionBoxAdapter } from "@opendaw/studio-adapters";

const adapter = project.boxAdapters.adapterFor(
  collection,
  NoteEventCollectionBoxAdapter,
);

project.editing.modify(() => {
  adapter.createEvent({
    position: Quarter,
    duration: Quarter / 2,
    pitch: 64,
    velocity: 0.7,
    chance: 100,
    playCount: 1,
    cent: 0,
  });
});
```

The adapter builds the box and wires the `events.refer` for you.

## Reading notes from a region

The reverse: iterate the notes in an existing region for piano-roll rendering, statistics, etc.

```typescript
// Get the region adapter (e.g. from a track's region list).
// isNoteRegion() is a type guard — narrows to NoteRegionBoxAdapter, no cast needed.
const regionAdapter = trackAdapter.regions.adapters.values()[0];
if (regionAdapter.isNoteRegion() && regionAdapter.hasCollection) {
  const collection = regionAdapter.optCollection.unwrap(); // NoteEventCollectionBoxAdapter

  // Iterate notes — adapters expose typed getters, no .getValue() needed
  for (const noteAdapter of collection.selectable()) {
    const { pitch, velocity, position, duration } = noteAdapter;
    console.log({ pitch, velocity, position, duration });
  }

  // React to changes (note added / removed / mutated)
  collection.subscribeChange(() => {
    // re-draw the piano roll
  });
}
```

For UI render loops, the typical pattern is one subscription at the region level that redraws on any change to the underlying collection.

## MIDI input from hardware

This part is already covered in [Ch. 08 — Recording](./08-recording.md#midi-input-configuration); the summary here is for context.

The entry point is the `MidiDevices` class from `@opendaw/studio-core`:

```typescript
import { MidiDevices } from "@opendaw/studio-core";

// Probe browser support and request access.
if (MidiDevices.canRequestMidiAccess()) {
  await MidiDevices.requestPermission();
}

// List external inputs.
const devices = MidiDevices.inputDevices(); // ReadonlyArray<MIDIInput>

// Find a specific device by ID (returns Option<MIDIInput>).
const found = MidiDevices.findInputDeviceById(someId);

// The software keyboard is always available, useful for on-screen UIs:
const kb = MidiDevices.softwareMIDIInput;
kb.sendNoteOn(60, 0.8);    // pitch, velocity (0–1)
kb.sendNoteOff(60);
kb.releaseAllNotes();
kb.channel = 0;            // 0–15

// Subscribe to raw MIDI input across all (or one) channel:
const sub = MidiDevices.subscribeMessageEvents(
  (event: MIDIMessageEvent) => {
    const [status, note, velocity] = event.data;
    const channel = status & 0x0f;
    const type = status & 0xf0; // 0x90 note-on, 0x80 note-off, ...
  },
  /* channelFilter */ undefined,
);

// Emergency:
MidiDevices.panic(); // note-off everything on every channel
```

### Recording from a device into a track

Per-track MIDI capture is handled by `CaptureMidi`, retrieved through the project's `captureDevices`:

```typescript
import { CaptureMidi } from "@opendaw/studio-core";

const cap = project.captureDevices.get(audioUnitBox.address.uuid).unwrap() as CaptureMidi;

project.editing.modify(() => {
  cap.captureBox.channel.setValue(-1); // -1 = any channel; 0–15 = specific
});

// armed is a runtime observable — set it directly, outside editing.modify().
// (captureDevices.setArm() TOGGLES the armed state; its second parameter only
// controls whether other captures are disarmed — see Ch. 08.)
cap.armed.setValue(true);
```

When armed and the engine is recording, notes received from the matching channel land in a new `NoteRegionBox` on the track. The full lifecycle (count-in, takes, comp lanes) is detailed in [Ch. 08](./08-recording.md).

## MIDI output to external gear

The codebase contains a `MIDIOutputDeviceBox` and the engine has a `MIDISender` (in the audio-thread internals; see [internals/05](./internals/05-devices-and-effects.md#midi-plumbing)) that routes notes through a ring buffer back to the main thread, which forwards to a Web MIDI output port. **However, the consumer-facing surface to wire a track's output to a physical MIDI port is not yet documented in the public SDK.**

What you can do today:

- **Capture from a hardware keyboard** — fully supported, see above.
- **Trigger virtual instruments inside openDAW** — fully supported.
- **Send the audio output of your project to any audio output device** — `audioContext.destination` plus the standard Web Audio routing, with `audioContext.setSinkId(...)` for non-default outputs in Chromium-based browsers.

What you cannot do as cleanly today:

- Drive a hardware synth or external module from a `NoteRegionBox` over a Web MIDI output. The plumbing exists but the public API to attach a `MIDIOutputDeviceBox` to a track's output and stream notes through it is not yet surfaced.

If your app needs this, file an issue upstream or work around it by listening to the project's note events at the main-thread level and dispatching to a `MIDIOutput` yourself (you can read note positions from `NoteEventCollectionBoxAdapter` and use the engine's playback position to schedule MIDI messages — outside the SDK's recommended path, but feasible).

## MIDI Clock to external gear

The engine has a MIDI transport clock that, when active, sends standard MIDI Clock pulses at 24 PPQ (24 pulses per quarter note) to any registered MIDI output, plus Start / Stop / Song Position messages on transport state changes. Same caveat as MIDI output: **the consumer-facing toggle isn't currently part of the documented SDK surface.** It works internally; the API to enable it from your app isn't exposed in the public API surface yet.

If you need to slave external gear to openDAW's transport today, the practical workaround is to derive timing on the consumer side: subscribe to `project.engine.isPlaying` and `project.engine.position`, compute clock pulses yourself, send them via a Web MIDI `MIDIOutput` you manage independently of the SDK.

## MIDI effects

Seven MIDI effects ship with the SDK, inserted into a track's MIDI device chain (before the instrument). Use `EffectFactories` from `@opendaw/studio-core` (the MIDI factories live in `EffectFactories.MidiNamed`, which also holds `WclapMidi`, the WebCLAP MIDI host, covered in [Ch. 11](./11-effects.md)) to add them in a transaction — resolve the chain field via the adapter layer (`audioUnitAdapter.midiEffectsField.unwrap()`; the `DeviceHost` chain getters are `Option`-wrapped) and pass it to `project.api.insertEffect(field, EffectFactories.Arpeggio)` — same pattern as audio effects, see [Ch. 11](./11-effects.md#adding-an-effect).

Every stock MIDI effect is a plugin. `insertEffect` returns an `EffectDeviceSchemaBox` (`@opendaw/lib-box`) whose
`name` is the device's box name (`box.name === "ArpeggioDeviceBox"` tells the devices apart); the fields in the tables
below are reached by name, `DeviceFields.typed(box, "numOctaves", Int32Field)`, or by a dotted path into an array with
`PluginBoxes.fieldAt(box, "stepGates.3")` (`@opendaw/studio-adapters`). The automatable ones are parameters of the
device's `PluginMidiEffectAdapter`, looked up by the same field name:

```typescript
import { DeviceFields, Int32Field } from "@opendaw/lib-box";
import { PluginMidiEffectAdapter, SchemaParameters } from "@opendaw/studio-adapters";

// field: the unit's MIDI chain, audioUnitAdapter.midiEffectsField.unwrap(), resolved outside the transaction
const box = project.editing
  .modify(() => project.api.insertEffect(field, EffectFactories.Arpeggio))
  .unwrap("insertEffect");
const { parameters } = project.boxAdapters.adapterFor(box, PluginMidiEffectAdapter);
project.editing.modify(() => {
  SchemaParameters.knob(parameters, "numOctaves").setValue(2); // automatable parameter
  DeviceFields.typed(box, "seed", Int32Field).setValue(7);     // plain field
});
```

### Arpeggio

Plays notes in patterns over a configurable rate and number of octaves. It also runs while the transport is stopped: keys held live are arpeggiated on the free-running clock, and the steps end when the keys go up. When the transport starts or stops, the notes it is sounding end at once; keys still held stay, and a Hold latch is cleared.

| Field | Type | Range | Meaning |
|---|---|---|---|
| `modeIndex` | `Int32Field` | 0–17 | The walk, an index into the Mode parameter's labels: Up, Down, UpDown, DownUp, Up & Down, Down & Up, Converge, Diverge, Con & Diverge, Pinky Up, Pinky UpDown, Thumb Up, Thumb UpDown, Random, Random Other, Shuffle, Random Once, Walk |
| `order` | `Int32Field` | 0–1 | Which note counts as the first: Played (by start, then pitch) or Pitch |
| `numOctaves` | `Int32Field` | 1–5 | The held notes repeat one octave higher per extra octave; the walk runs over all of them as one row |
| `hold` | `BooleanField` | — | Keep playing the last notes after the keys are released |
| `rateIndex` | `Int32Field` | 0–16 | Step rate, an index into the Rate parameter's labels, 1/1 to 1/128 (3/16, 1/6, 3/32 among them) |
| `repeat` | `Int32Field` | 1–16 | Grid steps per walk step |
| `retrigger` | `Int32Field` | 0–3 | When the pattern restarts: Off (follows the song position), Note, Bar, Beat |
| `offset` | `Int32Field` | 0–15 | Starts the walk later by this many notes |
| `gate` | `Float32Field` | 0–2 | Note length as a fraction of the step; the held note's end does not cut it |
| `velocity` | `Float32Field` | −1.0 to 1.0 | One fixed velocity from silent at −1 to full at 0, then a blend from full toward the note's own at +1 |
| `followChords` | `BooleanField` | — | While the transport runs, the chord on the project's chord track at the step's position replaces the held keys: its notes ascending as voiced (inversion included), in the octave of the lowest held key, or from C3 (MIDI 60) with no key held, at the loudest held key's velocity (0.8 with none). Where no chord sits the held keys play as usual. Default off |
| `seed` | `Int32Field` | 0–999999 | The seed of every random decision; a step plays the same note whatever played before it |
| `patternLength` | `Int32Field` | 1–64 | How many of the 64 sequencer steps play (default 16) |
| `stepKinds` | `ArrayField<Int32Field>` | 64 × 0–3 | Note, Rest, Tie, Chord. Every step moves the walk on, rests and ties included |
| `stepVelocities`, `stepChances` | `ArrayField<Int32Field>` | 64 × 0–100 | Percent: scales the velocity; how likely the step plays (follows the seed) |
| `stepGates` | `ArrayField<Int32Field>` | 64 × 0–200 | Percent, multiplies `gate` |
| `stepTransposes`, `stepOctaves` | `ArrayField<Int32Field>` | 64 × ±12, ±2 | Semitones and octaves added to the step |
| `stepRatchets` | `ArrayField<Int32Field>` | 64 × 1–7 | Equal hits within the step |

The device's adapter is the MIDI effect kind's `PluginMidiEffectAdapter`; its automatable parameters (`modeIndex`, `numOctaves`, `rateIndex`, `gate`, `repeat`, `velocity`, `order`, `hold`, `retrigger`, `offset`, `followChords`) are looked up by field name, `SchemaParameters.knob(adapter.parameters, "rateIndex")` (a boolean one with `.toggle`); `seed` and the lanes are plain box fields, reached with `DeviceFields.typed(box, "seed", Int32Field)` or `PluginBoxes.fieldAt(box, "stepGates.3")`. The labels of an index parameter (the walks, the rates) come from the device's schema: the parameter's `stringMapping.x(index).value` prints one, and `PluginCatalogue.byBoxType("ArpeggioDeviceBox")` returns the manifest whose `schema` holds the whole list. With `modeIndex` at 0–2 and everything but `modeIndex`, `numOctaves`, `rateIndex`, `gate`, `repeat` and `velocity` at its default, the walk is plain Up, Down or UpDown. Every played note keeps the cents of the held note it comes from.

### Note Filter

Passes only the notes in a key range, then transposes them or plays them all as one key. A keyboard split is one Note Filter per layer; a single drum pulled from a loop is a one-key range.

| Field | Type | Range | Meaning |
|---|---|---|---|
| `min` | `Int32Field` | 0–127 | Lowest key that passes, included |
| `max` | `Int32Field` | 0–127 | Highest key that passes, included (Min above Max passes nothing) |
| `set` | `BooleanField` | — | Off: add `transpose`; on: play every passing note as `key` |
| `transpose` | `Int32Field` | −127 to +127 | Semitones added when `set` is off; a result outside 0–127 is dropped, not clamped |
| `key` | `Int32Field` | 0–127 | The key every passing note plays as when `set` is on |

Velocity and cents pass through. A note ends on the key it started with, even if the parameters change while it sounds. The adapter's parameters (`SchemaParameters.knob(adapter.parameters, "min")`, likewise `max` and `key`) print as key names.

### Pitch

Transpose notes by semitones / cents / octaves before they reach the instrument.

| Field | Type | Range | Meaning |
|---|---|---|---|
| `semiTones` | `Int32Field` | −36 to +36 | Semitone shift |
| `cents` | `Float32Field` | −50 to +50 | Fine-tune in cents |
| `octaves` | `Int32Field` | −7 to +7 | Octave shift |

### Scale Matrix

Moves every note onto the nearest key of a scale (`EffectFactories.ScaleMatrix`). A note in the scale passes unchanged; any other moves to the closest scale key, and a note exactly between two keys moves down.

| Field | Type | Range | Meaning |
|---|---|---|---|
| `root` | `Int32Field` | 0–11 | Root pitch class (0 = C) |
| `scale` | `Int32Field` | 0–15 | An index into `MidiKeys.StockScales` (from `@opendaw/lib-dsp`: Major, Natural Minor, … Augmented, 15 scales); the index after them (15) is Custom. The names are the Scale parameter's labels in the device's schema |
| `follow` | `BooleanField` | — | Use the project key at the note's position (the [key track](./02-timing-and-tempo.md#advanced-key-and-chord-tracks), else the project key) instead of `root` and `scale`; with Custom only that key's root is used |
| `custom` | `ArrayField<Int32Field>` | 12 × −6 to +12 | The Custom mapping, per pitch class counted from the root: semitones added; 12 drops the note. A result outside 0–127 is moved back by an octave |

`root`, `scale` and `follow` are the automatable parameters (`SchemaParameters.knob(adapter.parameters, "scale")`, `.toggle(..., "follow")`); `custom` is a plain box field (`PluginBoxes.fieldAt(box, "custom.4")`). Velocity and cents pass through. A note ends on the key it started with, even if the parameters change while it sounds, and two notes that land on one key share it: only the first note-on and the last note-off go out. The mapping from an input pitch class to the one it plays as is the device's own and is not exported; derive it from `root`, `scale` (`MidiKeys.StockScales`) and `custom` as described above.

### Velocity

Reshape velocity — humanise, scale, randomise.

| Field | Type | Range | Meaning |
|---|---|---|---|
| `magnetPosition` | `Float32Field` | 0.0–1.0 | Target velocity for "magnet" pull |
| `magnetStrength` | `Float32Field` | 0.0–1.0 | How strongly velocities snap to the target |
| `randomSeed` | `Int32Field` | int | RNG seed |
| `randomAmount` | `Float32Field` | 0.0–1.0 | Random velocity variation |
| `offset` | `Float32Field` | −1.0 to 1.0 | Constant offset added before clamp |
| `mix` | `Float32Field` | 0.0–1.0 | Dry/wet between original and processed |

### Zeitgeist

Moves notes in time through a groove of the project's groove list (`project.rootBoxAdapter.grooves`): Shuffle, Power, S-Curve, Random, Offset or a Stack of others. Note-ons and note-offs both move, so a note's length changes with its place in the groove's cell.

| Field | Type | Meaning |
|---|---|---|
| `groove` | `PointerField<Groove>` | The groove to play through; none passes the notes through unchanged |

`EffectFactories.Zeitgeist` points a new device at the **Global Shuffle** (`project.rootBoxAdapter.groove`, amount 0.6, duration 1/8), which every new Zeitgeist of the project shares and which stays, with its settings, when a device is deleted. Point the device at a box from `Grooves.create(...)` to give it a groove of its own. The device's `groove` pointer (`DeviceFields.typed(box, "groove", PointerField).targetVertex`, an `Option`) names the groove box, and `Grooves.adapterOf(project, Grooves.asGrooveBox(vertex.box))` gives its `GrooveAdapter` (a `Project` is a `BoxAdaptersContext`); `GrooveAdapter.amount` and `.duration` are themselves `Option`s (an Offset or a Stack has neither), and a `GrooveShuffleBoxAdapter` also has them on its `namedParameter`. While the transport loops, every pass plays as if it started at the loop start: a note the groove moves across the loop end, or before the loop start, is not played in that pass. Cells count from position 0, so a groove longer than the loop, or as long as a loop that does not start on its grid, can lose notes; one whose cells fit does not.

### Spielwerk

User-written JavaScript MIDI processor. The full programming model is covered in [Ch. 11 — Spielwerk](./11-effects.md); the box-level fields:

| Field | Type | Meaning |
|---|---|---|
| `code` | `StringField` | The script source |
| `parameters` | `Field<Parameter>` | Declared parameters (registered automatically when the script is compiled) |
| `samples` | `Field<Sample>` | Declared samples (likewise) |

Spielwerk is the right tool when none of the six built-in effects above match your need — algorithmic patterns, generative sequences, custom mappings.

## How notes reach the instrument

When a `NoteRegionBox` plays, the engine walks an internal pipeline (see [internals/01 — NoteSequencer](./internals/01-engine-processor.md#notesequencer)) that converts the static note data into a stream of *note-on* / *note-off* events delivered to the instrument's input. From a consumer perspective, what you need to know:

- **You don't route notes manually.** Place a `NoteRegionBox` on a track whose `AudioUnit` has an instrument (`Tape`, `Vaporisateur`, `Soundfont`, `Apparat`, etc.). Playback "just works".
- **MIDI effects insert before the instrument.** They transform note events between source (the region) and sink (the instrument). The order is `region → midi effects → instrument`.
- **`Tape` doesn't respond to MIDI input.** Tape plays audio files, not notes. If you want a sample-based instrument that responds to MIDI, use `Soundfont` or `Playfield`.
- **The audio thread runs everything sample-accurately.** A note that should start at position `P` starts at `P` regardless of when in a render block it lands; the engine schedules it within the 128-sample quantum.
- **Synth tuning follows `project.rootBox.baseFrequency`.** Synth instruments like `Vaporisateur` compute oscillator frequency as `midiToHz(event.pitch + event.cent / 100, baseFrequency)` per note. Set the project's reference pitch (default 440 Hz, range 400–480 Hz, see `BaseFrequencyRange` in `@opendaw/studio-adapters`) once and the pitched instruments retune; the samplers (Nano, Playfield, Sampler, Soundfont) and audio files do not — see [Ch. 18 → Reference Pitch](./18-time-and-pitch.md#reference-pitch-concert-tuning).

## Note auditioning

For "click a piano key to preview a note without recording", the SDK uses `NoteSignal`:

```typescript
import { NoteSignal } from "@opendaw/studio-adapters";

const signal = NoteSignal.audition(
  audioUnitBox.address.uuid,
  /* pitch */ 60,
  /* duration */ PPQN.Quarter,
  /* velocity */ 0.9,
);

project.engine.noteSignal(signal);
```

The engine plays the note immediately on the addressed unit's instrument, releases it after `duration`, and does *not* persist anything to the box graph. This is what an on-screen keyboard or piano-roll preview should call when you click a key.

`NoteSignal` also has `.on(uuid, pitch, velocity)` and `.off(uuid, pitch)` constructors for held notes (e.g. mouse-down / mouse-up); together with `NoteSignal.fromEvent(messageEvent, uuid)` they make it possible to forward Web MIDI input straight to a specific unit's instrument without recording.

## MIDI in offline export

**MIDI does not export.** Offline render writes the audio output of the project. Notes in a `NoteRegionBox` feed the track's instrument, the instrument produces audio, and the audio gets exported. The MIDI itself is not written to a file.

If you need a `.mid` file from your project, that's a separate workflow — read the regions yourself and emit a Standard MIDI File via `@opendaw/lib-midi`. There's no built-in "export project to MIDI" command.

## What lives where

A quick map of the SDK surfaces this chapter touches:

| Concept | Surface | Where |
|---|---|---|
| Note data | `NoteEventBox`, `NoteEventCollectionBox`, `NoteRegionBox` | `@opendaw/studio-boxes` |
| Note iteration | `NoteEventCollectionBoxAdapter`, `NoteRegionBoxAdapter` | `@opendaw/studio-adapters` |
| Hardware input | `MidiDevices` | `@opendaw/studio-core` |
| Recording | `CaptureMidi`, `project.captureDevices` | `@opendaw/studio-core` |
| Note signals (audition) | `NoteSignal` | `@opendaw/studio-adapters` |
| Engine note input | `project.engine.noteSignal(signal)` | `@opendaw/studio-core` |
| MIDI effects | Stock devices are plugins: an `EffectDeviceSchemaBox` named `"ArpeggioDeviceBox"`, `"NoteFilterDeviceBox"`, `"PitchDeviceBox"`, `"ScaleMatrixDeviceBox"`, `"VelocityDeviceBox"`, `"ZeitgeistDeviceBox"`, …, fields by name with `DeviceFields.typed` / `PluginBoxes.fieldAt`, parameters through `PluginMidiEffectAdapter` + `SchemaParameters`; `SpielwerkDeviceBox` keeps its own class | `@opendaw/lib-box`, `@opendaw/studio-adapters`, `@opendaw/studio-boxes` |
| Key and chords (followed by Scale Matrix, Arpeggio, Autotune, scripts) | `project.timelineBoxAdapter.keyTrack` / `.chordTrack`, `KeyEventBox`, `ChordEventBox` | `@opendaw/studio-adapters`, `@opendaw/studio-boxes` |
| Add an effect | `EffectFactories.MidiNamed`, `project.api.insertEffect` | `@opendaw/studio-core` |
| MIDI output to hardware | `InstrumentFactories.MIDIOutput` (`MIDIOutputBox`), sent through `Project.sendMIDIFromEngine` on the audio clock | `@opendaw/studio-core`, `@opendaw/studio-boxes` |
| MIDI Clock | Not yet exposed publicly | (internals only) |

## Further reading

- [Ch. 08 — Recording](./08-recording.md) for the full MIDI capture / takes / count-in / monitoring lifecycle.
- [Ch. 11 — Effects](./11-effects.md) for adding effects to a track and the Spielwerk programming model.
- [internals/01 — Engine Processor](./internals/01-engine-processor.md#notesequencer) for how the engine actually schedules notes per render quantum.
- [internals/05 — Devices and Effects](./internals/05-devices-and-effects.md#midi-plumbing) for the MIDI output / clock / `MIDISender` plumbing if you're trying to extend the SDK in that direction.
- [`src/demos/midi/midi-recording-demo.tsx`](https://github.com/naomiaro/opendaw-test/tree/main/src/demos/midi) — the canonical end-to-end MIDI demo in this repo.
