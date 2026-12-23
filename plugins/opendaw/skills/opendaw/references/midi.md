# MIDI

MIDI with the openDAW SDK: Web MIDI access and the software keyboard, `CaptureMidi` (arming, device and channel
filter), recording notes and where they land, after-the-fact capture, building note regions and events in code, MIDI
output to hardware (`MIDIOutputBox`), and grooves as they move notes. Audio recording, takes settings and the
stop rule are in recording.md; `Option`, transactions and the in-transaction staleness of collections are in core.md;
the MIDI effect devices themselves are in effects.md; instruments in instruments.md.

Contents: Access and the software keyboard · Arm a MIDI capture · Record notes · Where a recorded note lands ·
Capture without recording · Build note regions in code · Read and edit notes · MIDI effect devices · MIDI output ·
Grooves and notes

## Access and the software keyboard

- `MidiDevices` (`@opendaw/studio-core`) is static. `await MidiDevices.requestPermission()` REJECTS when the
  browser has no Web MIDI (an `Errors.Warning`), when access fails, or when the site blocks MIDI (after asking
  "MIDI Blocked" through `RuntimeNotifier.approve`; its yes-button opens `/manuals/permissions`, a page of the openDAW
  studio — an app with its own notifier answers that question itself). Wrap it in `try`. After "MIDI Blocked" it
  rejects with `Errors.AbortError`, a `new DOMException("AbortError")` whose `name` is `"Error"`: test it with
  `Errors.isAbort(reason)` (`@opendaw/lib-std`), not `reason.name` (measured, for NotAllowedError and
  SecurityError; a TypeError from the browser rejects with `Errors.Warning` and asks nothing).
  `MidiDevices.canRequestMidiAccess()` tests support first.
- `MidiDevices.get()` is an `ObservableOption<MIDIAccess>`; `MidiDevices.available()` an observable boolean.
- `MidiDevices.softwareMIDIInput` is a `MIDIInput` that is ALWAYS present: `inputDevices()` lists it after the
  external inputs, and lists only it without access. Notes from it reach armed captures with no permission at all.
- `softwareMIDIInput.sendNoteOn(note, velocity = 1.0)` takes velocity 0–1 (clamped, sent as 0–127);
  `sendNoteOff(note)`, `releaseAllNotes()`. Setting `softwareMIDIInput.channel` releases held notes first.
- `MidiDevices.subscribeMessageEvents(observer, channel?)` gives raw `MIDIMessageEvent`s; it waits for access if
  none yet. `findInputDeviceById(id)` / `findOutputDeviceById(id)` return `Option`s.
- `BrowserMidiInput.instance.borrow(deviceId, observer)` (`@opendaw/studio-core`) gives one observer the note-ons (for a
  preview or a learn mode): until its subscription ends, armed captures and other `BrowserMidiInput.subscribe` listeners get everything
  except note-ons, so a key held before still goes up; `MidiDevices.subscribeMessageEvents` is not affected. `deviceId` is an
  `Option<string>`, `Option.None` for every input; an unknown id falls back to every input with a console warning (read from the code:
  packages/studio/core/src/io/browser/BrowserMidiInput.ts).
- Note names: `MidiKeys.toFullString(60)` is `"C3"` (`@opendaw/lib-dsp`; octave = `floor(note / 12) − 2`). Print
  names with it so labels agree with the SDK's.

```typescript
const openMidi = async () => {
  try {
    await MidiDevices.requestPermission();
  } catch (reason) {
    console.warn("no Web MIDI: software keyboard only", reason);
  }
  MidiDevices.softwareMIDIInput.sendNoteOn(60, 0.8); // reaches armed captures either way
  MidiDevices.softwareMIDIInput.sendNoteOff(60);
  return MidiDevices.inputDevices().map(device => device.name);
};
```

## Arm a MIDI capture

- A note instrument (`InstrumentFactories.Vaporisateur`, `Nano`, `Soundfont`, `Playfield`, `Apparat`, `Tubular`,
  `Korpus`, `MIDIOutput`, …) gets a `CaptureMidiBox`; `project.captureDevices.get(uuid)` returns a `CaptureMidi`.
  `Tape` takes audio, not notes: MIDI recording needs a note instrument.
- A `CaptureMidi` must be ARMED to hear anything: the input stream is opened only while armed. Unarmed, notes from any
  input (the software keyboard included) never reach the instrument and a recording skips the capture. There is no
  implicit arming (unlike audio monitoring). `capture.armed.setValue(true)`, no transaction; `setArm` toggles
  (recording.md).
- Resolve the capture in a transaction AFTER the one that created the instrument (the registry fills on commit).
- `captureBox.channel` (Int32): −1 = all channels, 0–15 = one channel. `captureBox.deviceId` (string): `""` = every
  input; an id that matches no input listens to ALL inputs with a console warning. Both are box fields: write them in
  `editing.modify()`. The stream is rebuilt when the device list changes (hot plug, access granted later).
- `capture.captureNoteOnCount` (`ObservableValue<int>`) counts note-ons an armed capture received while NOT recording
  (reset when the transport starts or recording begins). Read it before and after a key press: if it rises but the
  output is silent, the fault is rendering, not MIDI routing.
- Only note-on and note-off reach an instrument so far (sustain is planned upstream, openDAW#498; per-note expression is
  requested, openDAW#597: check both before building a workaround). `CaptureMidi` drops every other channel message without a warning
  (sustain pedal and all other CC, pitch bend, channel and key pressure, program change), and `NoteSignal` has no type
  for them (note-on, note-off, audition; `NoteSignal.fromEvent` panics on anything else). So a held pedal does not
  sustain, a bend does not bend, and a take holds notes alone. What an app can do: bind a CC to a parameter with
  `project.midiLearning` (`learnMIDIControls(field)`, or `createMapping(field, init)` in code; controllers only, and only
  after `project.follow(…)` has named the user who owns the mappings), or read the raw events with
  `MidiDevices.subscribeMessageEvents` and act on them itself: write a parameter for a bend, hold back note-offs while
  the pedal is down. (read from the source, not measured: upstream packages/studio/core/src/capture/CaptureMidi.ts
  `#updateStream`, packages/studio/adapters/src/NoteSignal.ts, packages/studio/core/src/midi/MIDILearning.ts)
- Push notes in code: `capture.notify(NoteSignal.on(capture.uuid, pitch, velocity))` / `NoteSignal.off(…)` goes through
  the capture exactly like a key; `engine.noteSignal(signal)` plays without the capture (`NoteSignal` from
  `@opendaw/studio-adapters`).

```typescript
const addSynth = (project: Project) => {
  const { audioUnitBox, trackBox } = project.editing
    .modify(() => project.api.createInstrument(InstrumentFactories.Vaporisateur))
    .unwrap("no synth");
  const capture = project.captureDevices.get(audioUnitBox.address.uuid).unwrap("no capture");
  if (!(capture instanceof CaptureMidi)) throw new Error("not a MIDI capture");
  project.editing.modify(() => {
    capture.captureBox.channel.setValue(-1);  // all channels
    capture.captureBox.deviceId.setValue(""); // every input
  });
  capture.armed.setValue(true);               // runtime, no transaction
  return { audioUnitBox, trackBox, capture };
};
```

## Record notes

- `project.startRecording(countIn)` records armed MIDI captures alongside audio ones; the start, stop, count-in,
  `allowTakes` / loop-area and older-take rules are the audio rules (recording.md).
- Each take is a `NoteRegionBox` labelled `"Take N"` (numbering continues from the unit's highest), selected, on the
  unit's first empty Notes track or a new one; loop takes go to separate tracks.
- The region starts at the recording start floored to a beat (1 / signature denominator) and its length grows in
  whole beats, capped at the loop end while takes wrap.
- The engine does not play the take being recorded (`engine.ignoreNoteRegion`): you hear the live input, not a
  doubled region.
- A note is written with a minimum length of a 1/128 note and extended until its release; a note more than a 1/16
  before the region start is dropped, one within a 1/16 is clamped to position 0.
- Count-in: a key pressed AND released before the engine reports the recording start is dropped; one held across the
  report is written at position 0 with only its post-downbeat length (a minimum-length 1/128 note at 0 if it is
  released before the downbeat is heard). The engine reports the start while it renders the downbeat, about one output
  latency (plus any plugin delay compensation) before it is heard. A key pressed inside that window waits: released
  before the downbeat is heard, it is dropped; still held then, it is written at position 0 once the next key event or
  position update finds the downbeat heard (upstream: packages/studio/core/src/capture/RecordMidi.ts at the 0.1.9 tag,
  `openFirstTake`, `flushHeldPendingNotes`).
- The recorder reads the capture's raw note signals BEFORE the unit's MIDI effects: an Arpeggio or Pitch on the unit
  changes what you hear, not what is recorded (upstream: packages/studio/core/src/capture/RecordMidi.ts; measured
  unchanged with effects inserted:
  https://github.com/naomiaro/opendaw-test/blob/main/debug/2026-10-20-midi-input-alignment/note.md).

## Where a recorded note lands

- A note is placed at the HEARD context time of its MIDI event's `timeStamp` (`NoteSignalOn.timeStamp`; a stamp in the
  future counts as now): the stamp is mapped through `audioContext.getOutputTimestamp()` (or `currentTime −
  outputLatency` while that reads zero), minus `engine.compensationLatency`, then onto the transport through the log
  of the engine's transport anchors (start, jumps, stop). A release is written from its own stamp.
- Consequence: a late handler (GC, a long task) moves neither a note nor its length. Measured within 0.01 ms of the
  heard beat at 90–140 bpm, release lengths exact under 150 ms main-thread blocks (same note as above).
- A key heard past the loop end before the wrap's anchor arrived waits and is written into the new take.
- Firefox stamps MIDI events on a clock of its own; the SDK converts it. A signal without a stamp (a hand-built
  `NoteSignal`, an audition) is placed at `performance.now()` — timestamp your own signals if timing matters.
- `engine.recordingStart` (`ObservableOption<{contextTime, position}>`) is stamped at the END of the first recording
  quantum; with nothing armed it is still stamped, so a recording with no captures is a clean way to anchor a timing
  measurement on the transport.

## Capture without recording

- An armed `CaptureMidi` buffers what is played while not recording. `project.commitMidiCapture()` turns that buffer
  into a `NoteRegionBox` labelled `"Captured"` (one undo step, overlaps resolved): on the focused track if it belongs
  to an armed MIDI capture, else on the first armed capture's first Notes track. While the transport played, positions
  follow the transport; while stopped, the region goes at the playhead with timing from the bpm at the first note.
- `project.subscribeMidiCaptureAvailable(observer)` says whether any armed capture holds notes to commit.
  `capture.resolveCapture()` / `resetCapture()` are the per-capture parts.

## Build note regions in code

- `project.api.createNoteRegion({trackBox, position, duration, loopOffset?, loopDuration?, eventCollection?, mute?,
  name?, hue?})` sets `loopOffset` 0 and `loopDuration = duration` when omitted. It does NOT resolve overlaps with
  existing regions (`createTrackRegion` does; see automation.md / core.md for its seeding and overlap rules). It warns
  if the track is not a Notes track.
- A raw `NoteRegionBox.create` leaves `loopDuration` at 0 and the region plays NOTHING — events, collection, track and
  routing all look right, `iterateActiveNotesAt` yields nothing. Always set `loopDuration` (and `loopOffset`).
  Setting the region's `duration` and the timeline `loopArea` does not help: the note sequencer takes a region's
  cycles from its own `position` / `duration` / `loopOffset` / `loopDuration` alone, and a `loopDuration` that is not
  positive yields no cycle (upstream: crates/engine/src/audio_unit/tracks/note.rs `read_note_region`,
  crates/value/src/region.rs `locate_loops`, at the 0.1.9 tag).
- `project.api.createNoteEvent({owner, position, duration, pitch, velocity?, cent?, chance?})`: `owner` is the
  region (anything with an `events` pointer to a collection); `velocity` defaults to 1.0 (0–1 float), `cent` to 0,
  a `chance` other than 100 is written as a feature box. Positions are REGION-LOCAL.
- `NoteRegionBox` `position` / `duration` / `loopOffset` / `loopDuration` and `NoteEventBox` `position` / `duration`
  are Int32 PPQN: round computed values. `PPQN.Quarter` is 960; `PPQN.fromSignature(4, 4)` is a 4/4 bar.
- Both calls write boxes and do not open a transaction: call them inside `editing.modify()`.
- To replace a region's notes, delete in one `editing.modify()` and create in a following `editing.append()` (one
  undo step): a collection does not see its own changes inside the transaction (core.md).

```typescript
const writeBar = (project: Project, trackBox: TrackBox) =>
  project.editing.modify(() => {
    const region = project.api.createNoteRegion({ trackBox, position: 0, duration: PPQN.fromSignature(4, 4), name: "Riff" });
    [60, 64, 67].forEach((pitch, i) =>
      project.api.createNoteEvent({ owner: region, position: i * PPQN.Quarter, duration: PPQN.Quarter, pitch, velocity: 0.8 }));
    return region;
  }).unwrap();
```

## MIDI files

`MidiFile.decoder(buffer).decode()` (`@opendaw/lib-midi`) skips SysEx messages by their length and keeps the time of the events
after them. A truncated SysEx or an invalid status byte throws, so wrap a user's file in `try` (read from the code:
packages/lib/midi/src/MidiFileDecoder.ts).

## Read and edit notes

- `NoteRegionBoxAdapter` (`project.boxAdapters.adapterFor(box, NoteRegionBoxAdapter)` or a track's
  `regions.adapters`): `position`, `duration`, `loopOffset`, `loopDuration`, `offset`, `mute`, `label`,
  `hasCollection`, `optCollection` (`Option<NoteEventCollectionBoxAdapter>`), `iterateActiveNotesAt(ppqn)`,
  `moveContentStart(delta)`, `copyTo({target, …})`, `consolidate()`, `resetLoopOffset(truncate)`,
  `flatten(regions, truncate?)` (`None` unless every region is a selected note region on one track — select them
  through `project.selection` first). Pass `engine.preferences.settings.playback.truncateNotesAtRegionEnd` as
  `truncate`. `flatten` KEEPS the region it is called on when it is among `regions` (else the earliest of them) and
  deletes every other region of the track in the range. `consolidate()` gives a MIRRORED region (one sharing its event
  collection with another) its own copy of the events and does nothing otherwise; it does not bake a loop.
  `moveContentStart(delta)` consolidates first, moves each event once, and is a no-op for `delta` 0. `resolveLoopDuration(ppqn)` gives the loop length
  at a position. (upstream: packages/studio/adapters/src/timeline/region/NoteRegionBoxAdapter.ts at the 0.1.9 tag)
- `NoteEventCollectionBoxAdapter`: `events` (`EventCollection`, `.asArray()`), `createEvent({position, duration,
  pitch, cent, velocity, chance, playCount})` — all seven REQUIRED, inside `editing.modify()`, returns the adapter;
  `overlapping(from, to, pitch)`, `selectableAt({u: ppqn, v: pitch})`, `copy()`. Create notes through
  `createEvent` (or `project.api.createNoteEvent`), not a hand-made `NoteEventBox.create` plus
  `box.events.refer(collection.events)`: that repeats what `createEvent` does and skips its feature-box handling.
- `NoteEventBoxAdapter`: `position` (region-local), `duration`, `pitch` (0–127), `cent` (−50…50), `velocity`
  (0–1), `chance` (0–100), `playCount` (1–128), `playCurve`, `repeatLength` / `velocityFade` (a repeated note's part
  length and velocity walk), `group` (`Option<NoteEventGroupBox>`), `parts()` (the notes a repeated note plays),
  `collection`, `isSelected`, `normalizedPitch()` (`pitch / 127`), `computeCurveValue(ratio)`,
  `canConsolidate()` / `consolidate()` (repeats into separate notes), `type` (the discriminator, `"note-event"`),
  `copyTo({position?, duration?, pitch?, playCount?, playCurve?, velocity?, split?, groups?, events?})` (each an
  override; `events` is the target collection's field). `copyTo` copies every field and
  the feature boxes (chance, repeat); a grouped note's copy gets a NEW group unless you pass a
  `NoteEventFeatures.GroupMapping` as `groups`: pass ONE mapping to every `copyTo` whose copies must share a group.
- `createEvent` writes no feature box for the defaults (`chance` 100, `playCount` 1).
  (.d.ts: @opendaw/studio-adapters/dist/timeline/event/NoteEventBoxAdapter.d.ts; upstream:
  packages/studio/adapters/src/timeline/event/NoteEventBoxAdapter.ts,
  packages/studio/adapters/src/timeline/collection/NoteEventCollectionBoxAdapter.ts at the 0.1.9 tag)
- `NoteEventBox.chance`, `.playCount`, `.playCurve` are DEPRECATED fields: a write THROWS. Write through
  `NoteEventFeatures.writeChance(box, v)` / `writePlayCount` / `writePlayCurve` (`@opendaw/studio-adapters`), which
  create or remove the `NoteEventChanceBox` / `NoteEventRepeatBox`.
- A chance roll is keyed by the timeline seed (`timelineBox.seed`, int 0–999999, default 0), the note box's UUID,
  the note's GLOBAL timeline position and the transport's pass count (`hash_cycle_unit(seed, position, key, salt,
  cycle)`, crates/engine-env/src/host_random.rs; the key is the folded box UUID, crates/bindings/src/note_events.rs).
  The pass count is the number of jumps back since Play (a loop-area wrap, a marker repeat, a `setPosition` to an
  earlier position while playing); it starts over at 0 when playback stops, and count 0 hashes as the plain
  `hash_unit` (`NoteSequencer`, crates/engine-env/src/note_sequencer.rs). An ungrouped note rolls at its own start; a
  group (`NoteEventGroupBox`: `chance`, `mode` Play All / Play One) rolls once at the pass start on the GROUP box's
  UUID, and Play One picks its winner there too (`plays` in crates/engine-env/src/note_sequencer.rs). A repeated note
  (`playCount` > 1) rolls once for all its parts. Consequences:
  - Under a transport loop area every pass rolls anew: each wrap is a jump back. Measured (this repo's
    `note-chance-loop-rolls-debug-demo.html`, both page rates): two passes of an offline render with the loop area on
    differ, and the first equals the same pass with no loop area. A collection looping INSIDE a long region
    (`loopDuration` one pass, `duration` many) also varies per pass, by position, with no jump back.
  - An offline render starts at count 0, so it reads what live playback plays only up to the live transport's first
    jump back. Rendered alone, passes 5–12 equal the same passes inside a render of 1–12 (no jump back in either;
    `debug/2026-12-15-note-chance-loop-area-rolls/note.md`). Live, recorded off the engine output: the first pass
    under a loop area equals a render at count 0, the pass after the wrap a render at count 1, and a `setPosition`
    back half way through a pass plays count 1 from there (measured). To read ahead what a loop plays, play no jump back
    (a long region, stopped and restarted to repeat). Rendering through the same jumps (the offline renderer has
    `setPosition` and `step`) is read from the code, not measured.
  - Stop and Play in one task do not reliably start the count over: the reset needs a block rendered while stopped,
    and whether one falls between the two varies (measured in Chrome: 5 of 8 such restarts went on counting). Stop, wait until
    `engine.isPlaying` reads false, then seek and play: that read count 0 on every run measured, with 0 ms (7 runs)
    and 100 ms (5 runs) after the read (Chrome only; Firefox and Safari not measured).
  - The same seed plays the same variation only while the box UUIDs stay. `createEvent`, `NoteEventFeatures.group`
    and `copyTo` make RANDOM UUIDs, so a project rebuilt in code rolls differently on every load. For a reproducible
    seed, create the note boxes (`NoteEventBox.create(graph, uuid, …)` plus `events.refer`) and the group box
    (`NoteEventGroupBox.create`, then per member `NoteEventFeatures.clearRandom(note)` and `note.group.refer(group)`,
    as `group()` does) under fixed UUIDs. The chance and repeat feature boxes do not enter the roll.
  - A project loaded from storage keeps its UUIDs, so by the keying above it replays its seed (read, not measured).
- Delete a note with `adapter.box.delete()`: its feature boxes are mandatory dependents a bare `unstageBox` orphans.
- Velocity 0 is silent on Nano (its voice gain is `gain × velocity`; upstream crate:
  crates/stock-devices/device-nano/src/voice.rs).

```typescript
const notesOf = (region: NoteRegionBoxAdapter) =>
  region.optCollection.match({
    none: () => [],
    some: c => c.events.asArray().map(e => `${MidiKeys.toFullString(e.pitch)} @ ${region.position + e.position}`),
  });
```

## MIDI effect devices

The chain mechanics (pull links, what a chain change does to sounding notes, the recorder reading before the chain)
are in effects.md. Reach a unit's chain through `audioUnitAdapter.midiEffects` (`Option`; `None` for a host with no
MIDI chain) and insert with `project.api.insertEffect(midiField, EffectFactories.<Device>)`. Every stock MIDI effect
is a plugin: a schema box (`box.name === "ArpeggioDeviceBox"`), the `PluginMidiEffectAdapter`, parameters by schema
FIELD name with `SchemaParameters.knob(adapter.parameters, "numOctaves")` / `.toggle(…)` (effects.md, Stock devices
are plugins). A field name can differ from the label the device shows: Arpeggio's rate is `rateIndex`, Pitch's cents
are `cents`. Index parameters print their schema labels through `stringMapping`; a control's position count is
`valueMapping.y(1) - valueMapping.y(0) + 1`. What each stock device does (upstream: the schemas and crates under
crates/stock-devices/device-<name>/ and the manuals under packages/app/manual/public/devices/midi/):

- **Arpeggio**: parameters `modeIndex` (18 walks: Up, Down, UpDown, … — the labels are the schema's), `numOctaves`,
  `rateIndex` (17 rates, 1/1 to 1/128), `gate` (0–200 % of the step; a step plays its full gate even when the key is
  released), `repeat`, `velocity`, `order` (Played / Pitch), `hold`, `retrigger` (Off / Note / Bar / Beat), `offset`
  (0–15 notes), `followChords` (while the transport runs, the chord-track chord replaces the held keys,
  in the held keys' octave or from C3 with none; where no chord sits the held keys play). Plain box fields: `seed`
  (0–999999) and 64-step lanes (`stepKinds`, `stepVelocities`, `stepGates`, `stepTransposes`, `stepOctaves`,
  `stepChances`, `stepRatchets`) with `patternLength` (1–64, default 16). With Retrigger Off the walk follows the
  ABSOLUTE grid, so a region starting mid-song starts mid-pattern. A played note keeps the cents of the held note it
  comes from. The notes it sounds end when the transport starts or stops.
- **NoteFilter** (`EffectFactories.NoteFilter`): passes keys `min`..`max` (both
  included; none if min > max), then adds `transpose` semitones or, with `set` on, plays every passing note as `key`.
  A transposed note outside 0..127 is dropped; velocity and cents pass; a note ends on the key it started with.
- **ScaleMatrix** (`EffectFactories.ScaleMatrix`): moves every note onto the nearest
  key of a scale, ties down. `root` 0–11, `scale` an index into `MidiKeys.StockScales` with the next index (15, the
  last schema label) = Custom, `follow` = the project key at the note's position. Plain box field `custom`
  (`PluginBoxes.fieldAt(box, "custom.4")`): 12 per-pitch-class offsets from the root, −6..12, where 12 mutes that
  class. Two notes landing on one key share it; it ends when the last is released.
- **Pitch** (`octaves`, `semiTones`, `cents`), **Velocity**: transpose / velocity mapping. **Zeitgeist**: groove timing (below). **Spielwerk**:
  scriptable (effects.md). **ChordKeys**, **Euclid**, **WclapMidi**: see their adapters and manuals.

## MIDI output

- A unit whose instrument is `InstrumentFactories.MIDIOutput` (a `MIDIOutputDeviceBox`, `channel` Int32) sends its
  track's notes (after its MIDI effects) and its parameters' CCs to a port described by a `MIDIOutputBox`.
- `MIDIOutputBox` lives under `rootBox.outputMidiDevices` (its `root` pointer, mandatory) and must be pointed at by a
  device (`deviceBox.device.refer(outputBox.device)`, a mandatory edge): create both in ONE transaction. Fields: `id`
  (the Web MIDI port id), `label`, `delayInMs` (Int32, 0–500, default 10), `sendTransportMessages` (default true:
  Clock / Start / Stop / Song Position).
- An empty `id` maps to no device: the engine queues nothing for it (upstream crate: crates/engine/src/midi_output.rs).
- The engine times each message on the audio clock (its offset in the quantum plus `delayInMs`); the main thread maps
  that through `getOutputTimestamp()` plus the compensation latency and calls `MIDIOutput.send(data, timestamp)`, so
  a busy main thread does not move notes (measured:
  https://github.com/naomiaro/opendaw-test/blob/main/debug/2026-10-23-midi-output-timing/note.md). `delayInMs` is the
  headroom for that hand-off.
- Hardware ports need MIDI access (`requestPermission`). `MidiDevices.createSoftwareMIDIOutput(procedure, name, id?)`
  registers an in-page output listed by `outputDevices()`; `project.subscribeMIDIOut(observer)` sees every message
  the engine sends (`{deviceId, data}`).

```typescript
const addMidiOut = (project: Project, portId: string, label: string) =>
  project.editing.modify(() => {
    const { audioUnitBox, instrumentBox } = project.api.createInstrument(InstrumentFactories.MIDIOutput);
    const output = MIDIOutputBox.create(project.boxGraph, UUID.generate(), box => {
      box.id.setValue(portId);
      box.label.setValue(label);
      box.root.refer(project.rootBox.outputMidiDevices);
    });
    instrumentBox.device.refer(output.device); // same transaction: both edges are mandatory
    instrumentBox.channel.setValue(0);
    return audioUnitBox;
  }).unwrap();
```

## Grooves and notes

- Grooves are project resources: `project.rootBoxAdapter.grooves` (the list) and `.groove` (the Global Shuffle, always
  present, amount 0.6, cell 1/8). A new Zeitgeist MIDI effect points at the Global Shuffle, so every new Zeitgeist of
  a project SHARES it and changing one changes all; deleting the device leaves the groove.
- A Zeitgeist's groove is its `groove` pointer field (`DeviceFields.typed(box, "groove", PointerField)`; empty:
  notes pass through); `Grooves.adapterOf(context, grooveBox)` gives its `GrooveAdapter`. `GrooveAdapter` has
  `kind`, `warp(ppqn)` / `unwarp(ppqn)`, `cellDuration()`, `users()`, and `amount` / `duration` as
  `Option<AutomatableParameterFieldAdapter>` (`None` for an offset or stack groove). Durations:
  `GrooveDurations.PPQNs` / `.Labels`, 19 values from 1/24 to 16 bars, the same arrays as
  `GrooveShuffleBoxAdapter.DurationPPQNs` / `.DurationStrings` (upstream:
  packages/studio/adapters/src/grooves/GrooveDurations.ts, GrooveShuffleBoxAdapter.ts at the 0.1.9 tag).
- A cell groove (shuffle, power, s-curve, random) bends positions INSIDE each cell, cells counted from position 0, and
  leaves cell boundaries where they are: a note that starts on a boundary does not move. On straight patterns at the
  default 1/8 cell that is every note, and the device looks broken — pick a cell twice the note spacing (upstream:
  packages/lib/dsp/src/grooves.ts). Note-offs are warped too, so durations change.
- While the transport loops, a Zeitgeist (and a Cubed pattern, through the same groove follower) plays every pass as
  if it started at the loop start: a note the groove moves across the loop end (or before the loop start) is not
  played in that pass; a groove whose cells fit the loop loses none (upstream: crates/abi/src/lib.rs `GrooveFollower`,
  crates/stock-devices/device-cubed/src/device.rs at the 0.1.9 tag). Mind the grid: cells count from position 0, so
  a 2-bar groove on a 2-bar loop that starts at bar 1 straddles a cell and loses notes (measured on the MIDI Effects
  page: https://github.com/naomiaro/opendaw-test/blob/main/debug/2026-11-03-midi-effect-semantics/note.md). Keep
  cells inside the loop and aligned to its start. An offline render without a loop area is unaffected.
- Note and value regions (and clips) carry an optional `groove` pointer of their own; a region's groove starts at the
  region's loop start and runs on across its cycles.
- Other MIDI effects (Arpeggio walking the absolute grid, a chain change dropping voices) are in effects.md.

```typescript
const setSwing = (project: Project, zeitgeistBox: EffectDeviceSchemaBox, amount: number) => {
  const target = DeviceFields.typed(zeitgeistBox, "groove", PointerField).targetVertex;
  if (target.isEmpty()) return;
  const groove = Grooves.adapterOf(project, Grooves.asGrooveBox(target.unwrap().box));
  const param = groove.amount;                 // Option: an offset or stack groove has none
  if (param.isEmpty()) return;
  project.editing.modify(() => param.unwrap().setValue(amount)); // shared: moves every Zeitgeist on this groove
};
```
