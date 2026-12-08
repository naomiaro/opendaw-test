# MIDI Demo — OpenDAW SDK Reference

### MIDI Devices & Recording
```typescript
import { MidiDevices } from "@opendaw/studio-core";
import { NoteSignal } from "@opendaw/studio-adapters";  // NoteSignalOn, NoteSignalOff
import { Errors } from "@opendaw/lib-std";

// requestPermission() REJECTS: Errors.Warning ("This browser does not support MIDI",
// "Could not request MIDI"), or Errors.AbortError after the "MIDI Blocked" approve
// (measured, skill-claims-debug-demo.html?row=midi-permission-refused). Errors.AbortError is
// new DOMException("AbortError"): its name is "Error", so test Errors.isAbort(reason), not .name. Catch it:
try {
  await MidiDevices.requestPermission();
} catch (reason) {
  if (!Errors.isAbort(reason)) console.warn(String(reason)); // the user saw "MIDI Blocked" on abort
  return;
}
const devices = MidiDevices.inputDevices(); // includes Software Keyboard

// Software keyboard for on-screen note input
MidiDevices.softwareMIDIInput.sendNoteOn(60, 0.8); // note, velocity (0-1)
MidiDevices.softwareMIDIInput.sendNoteOff(60);

// Subscribe to MIDI events
const sub = MidiDevices.subscribeMessageEvents(event => { ... }, channel?);

// IMPORTANT: CaptureMidi must be explicitly armed for MIDI to produce sound.
// Unlike CaptureAudio (which auto-arms when monitoringMode is set), CaptureMidi
// has no implicit arming. Without arming, softwareMIDIInput notes never reach
// the synth (no live monitoring) and Recording.start() skips the capture (no recording).
// armed.setValue() is the deterministic arm/disarm; setArm() TOGGLES
// (second param = exclusivity only) — see src/demos/recording/CLAUDE.md.
const capture = project.captureDevices.get(audioUnitBox.address.uuid).unwrap();
capture.armed.setValue(true);

// MIDI capture channel filter: set on CaptureMidiBox
captureMidiBox.channel.setValue(-1); // -1=all, 0-15=specific channel
```

### MIDI Recording Requires a Synth Instrument
`startRecording()` records only ARMED captures — with zero armed captures the engine
enters recording state but records nothing and creates no instrument. Tape can't play
MIDI notes. For MIDI recording, pre-create a synth instrument and arm its capture:
```typescript
// editing.modify() returns the callback's value as Option<R>
const { audioUnitBox } = project.editing
  .modify(() => project.api.createInstrument(InstrumentFactories.Vaporisateur)) // built-in synth, no files
  .unwrap("instrument not created");
// Then arm its capture, after the creating transaction has committed (armed is
// runtime-only — no transaction).
project.captureDevices.get(audioUnitBox.address.uuid).unwrap().armed.setValue(true);
```
Available MIDI instruments: `Vaporisateur` (synth), `Soundfont` (sf2 player), `Nano` (sampler), `Playfield` (drums), `Apparat` (scriptable DSP).

### NoteRegionBoxAdapter (MIDI Region)
After recording or creating MIDI regions, access via the adapter layer:
```typescript
import { NoteRegionBoxAdapter, NoteEventCollectionBoxAdapter } from "@opendaw/studio-adapters";

// Properties
region.offset         // content offset (PPQN)
region.loopOffset     // loop start offset (PPQN)
region.loopDuration   // loop duration (PPQN)
region.hasCollection  // boolean — true if an event collection is attached
region.optCollection  // Option<NoteEventCollectionBoxAdapter> — guarded access

// Methods
region.moveContentStart(delta)           // shift content start position (consolidates a mirrored
                                         // region first; each event moves once; delta 0 is a no-op)
region.resolveLoopDuration(ppqn)         // compute duration at position
region.copyTo({ target, position?, duration?, loopOffset?, loopDuration?, consolidate? })
region.consolidate()                     // bake loop into single region
region.resetLoopOffset(truncateNotesAtRegionEnd) // loop starts at the region start, same playback;
                                         // pass engine.preferences.settings.playback.truncateNotesAtRegionEnd
region.flatten(regions, truncateNotesAtRegionEnd?) // Option<NoteRegionBox>; None unless EVERY region
                                         // is a selected note region on one track (headless code must
                                         // project.selection.select() them first). KEEPS the region it
                                         // is called on when it is among `regions` (else the first of
                                         // them), deletes every other region of the track in the range
region.iterateActiveNotesAt(position)    // IterableIterator<NoteEvent> at a PPQN
```
Read events via `region.optCollection.unwrap().events` (or guard with `hasCollection`).
`NoteEventBoxAdapter.copyTo` copies every field and the note's feature boxes (repeat, chance; a group
through `groups`, a `NoteEventFeatures.GroupMapping`: without one each copy of a grouped note gets a group of its own,
so copies meant to share a group pass one mapping to every `copyTo`), so a copied or duplicated note keeps fine tune,
chance, play count and curve. `NoteEventBox.chance` / `.playCount` / `.playCurve` are deprecated: a write throws. Write
through `NoteEventFeatures.writeChance` / `writePlayCount` / `writePlayCurve` (`@opendaw/studio-adapters`),
which create or remove `NoteEventChanceBox` / `NoteEventRepeatBox`; `createEvent({…, chance: 100, playCount: 1})`
writes nothing for the defaults.

### Programmatic Note Regions Need loopDuration (or they play silently)
A hand-built `NoteRegionBox` schedules events within `[loopOffset, loopOffset+loopDuration]`;
with the default `loopDuration:0` the engine plays ZERO notes (silent) even though the events,
collection, note track and output routing all look correct and `iterateActiveNotesAt` yields
nothing. Setting `box.duration` + the timeline `loopArea` is NOT enough. Set
`box.loopOffset.setValue(0)` + `box.loopDuration.setValue(contentLenPPQN)`, or use
`project.api.createNoteRegion(...)`, which defaults `loopDuration` to `duration` and
`loopOffset` to 0 when omitted and writes both (only raw `NoteRegionBox.create` leaves
`loopDuration` at 0). `StepRecordingSection` omits loopDuration (its regions are
recording-driven), so don't copy it as a playing-region template.

### NoteEventCollectionBoxAdapter (Event Container)
Container for MIDI note events within a region:
```typescript
const collection = region.optCollection.unwrap(); // or: if (!region.hasCollection) return
collection.events         // EventCollection<NoteEventBoxAdapter>

// All seven params are REQUIRED; call inside editing.modify() (createEvent
// does not open a transaction itself). Returns NoteEventBoxAdapter.
collection.createEvent({
  position: 0 as ppqn,    // region-local
  duration: 960 as ppqn,  // quarter note (PPQN.Quarter = 960)
  pitch: 60,              // MIDI note number (60 = middle C)
  cent: 0,                // microtuning offset, -50..+50 cents
  velocity: 0.8,          // float, 0-1
  chance: 100,            // playback probability (0-100)
  playCount: 1,           // note-repeat count
});
collection.copy()                              // copy all events into a new collection
collection.overlapping(from, to, pitch)        // events touching a PPQN range at a pitch
collection.selectableAt({ u: ppqn, v: pitch }) // events at a (position, pitch) coordinate — Coordinates<U, V> is { u, v }
```
`createEvent` is the prescribed creation path — manual `NoteEventBox.create` +
`box.events.refer(collection.events)` mirrors the SDK internals but adds a box-class
import and pointer wiring for no gain. Remove events via `adapter.box.delete()`
(cascade-deletes mandatory dependents), not bare `unstageBox`. Query position-bound
events via `collection.overlapping()` or `region.iterateActiveNotesAt(position)`.

### NoteEventBoxAdapter (Individual Note)
Each MIDI note event:
- `.position` — PPQN position (region-local)
- `.duration` — note length (PPQN)
- `.pitch` — MIDI note number (`int`, 0-127)
- `.cent` — microtuning offset (-50..+50 cents)
- `.velocity` — note velocity (`float`, 0-1)
- `.chance` — playback probability (`int`, 0-100), read from the note's chance or group box
- `.playCount` — note-repeat count (`int`, 1-128), from its `NoteEventRepeatBox`
- `.playCurve` — repeat spacing curve
- `.repeatLength` / `.velocityFade` — each part's length, the velocity walk across parts
- `.group` — `Option<NoteEventGroupBox>`; `.parts()` — the parts a repeated note plays
- `.collection` — `Option<NoteEventCollectionBoxAdapter>` (back-reference)
- `.isSelected` — selection state
- `.type` — event type discriminator (`"note-event"`)
- `.copyTo({ position?, duration?, pitch?, playCount?, playCurve?, velocity?, split?, groups?, events? })` — copy with overrides
- `.normalizedPitch()` — `pitch / 127` as a `unitValue` (for UI lanes)
- `.computeCurveValue(ratio)` — a part's position ratio inside `duration` (the spacing curve); velocity across parts comes from `NoteEventFeatures.velocityGain`
- `.canConsolidate()` / `.consolidate()` — fold repeat events into separate adapters

Move via `box.position.setValue()` in `editing.modify()`. Delete via
`adapter.box.delete()` — a `NoteEventBox`'s feature boxes (`NoteEventRepeatBox`, `NoteEventChanceBox`)
are mandatory dependents, which bare `unstageBox` would orphan.

### MIDI Effect Adapters (Pre-Instrument Processing)
MIDI effects sit between capture and instrument in the signal chain.
Access via `audioUnitBoxAdapter.midiEffects` — an
`Option<IndexedBoxAdapterCollection>` (unwrap first; `None` means the host has no
midi chain, e.g. an effect-composite branch):
- **ArpeggioDeviceBoxAdapter** — 18 walks (`ArpeggioDeviceBoxAdapter.Modes`; 0..2 Up, Down, UpDown), `order` (Played / Pitch), `hold`, `retrigger` (Off / Note / Bar / Beat), `offset` 0–15, `followChords` (while the transport runs, the chord-track chord at the step replaces the held keys, voiced in the lowest held key's octave or from C3 with none; no chord → the held keys); plain box fields `seed` (0–999999) and the 64-step lanes (`stepKinds`, `stepVelocities`, `stepGates`, `stepTransposes`, `stepOctaves`, `stepChances`, `stepRatchets`, `patternLength`, default 16). A control over `modeIndex` needs `Modes.length` positions. A played note keeps the cents of the held note it comes from. The notes it sounds end at once when the transport starts or stops
- **NoteFilterDeviceBoxAdapter** — key range (`min` / `max`, both included; a note outside it is dropped) then `transpose` semitones or one `key` (`set`); a transposed note outside 0..127 is dropped, velocity and cent pass through, a note ends on the key it started with; `EffectFactories.NoteFilter`
- **PitchDeviceBoxAdapter** — pitch transpose/shift
- **ScaleMatrixDeviceBoxAdapter** — every note onto the nearest key of a scale, ties down (`root` 0–11, `scale` an index into `MidiKeys.StockScales`, the next index `CustomScale` = Custom, `follow` = the project key at the note's position; plain box field `custom`: 12 per-pitch-class offsets from the root, −6..12, 12 = `Mute`); notes landing on one key share it (first note-on, last note-off); `EffectFactories.ScaleMatrix`
- **VelocityDeviceBoxAdapter** — velocity curve mapping
- **SpielwerkDeviceBoxAdapter** — scriptable MIDI effect (JavaScript)
- **ZeitgeistDeviceBoxAdapter** — note timing through a groove of the project's list (a new device points at the shared Global Shuffle, which stays when the device goes; `groove()` is `Option<GrooveAdapter>`, `None` passes the notes through; unwrap, then `instanceof GrooveShuffleBoxAdapter` for `namedParameter.amount` / `duration`). See "Grooves Are Project Resources" in the root CLAUDE.md

Insert via the adapter layer: `project.api.insertEffect(midiEffectsFieldOf(project,
audioUnitBox), EffectFactories.Arpeggio)` (`midiEffectsFieldOf` from
`src/lib/adapterUtils.ts` unwraps `AudioUnitBoxAdapter.midiEffectsField`)

### Instrument Adapters
Available instrument adapters (each implements `InstrumentDeviceBoxAdapter`):
- `VaporisateurDeviceBoxAdapter` — built-in synth (no external files)
- `SoundfontDeviceBoxAdapter` — SF2 soundfont player
- `TapeDeviceBoxAdapter` — audio sample playback (default for audio recording)
- `NanoDeviceBoxAdapter` — polyphonic sampler (region, crossfade loop, root key); see `src/demos/instruments/CLAUDE.md`
- `TubularDeviceBoxAdapter` — six-operator FM synth, DX7 compatible (`InstrumentFactories.Tubular`;
  a voice is a 155-byte `Uint8Array` loaded with `TubularPreset.apply(box, voice)`;
  `Dx7Sysex.decode(bytes)` parses a cartridge into `{name, data}` voices — pass `data`; the
  device always runs the msfa "Modern" operator kernel — the box's `engine` field is deprecated
  and ignored)
- `InstrumentCompositeBoxAdapter` — layered instruments (`InstrumentFactories.InstrumentComposite`);
  each layer is an `InstrumentCompositeCellBoxAdapter` with its own instrument, MIDI and audio
  chains and a gain / pan / mute / solo strip. Layers are managed through `project.api`
  (`createCompositeLayer`, `setLayerInstrument`, `moveCompositeLayer`, `duplicateCompositeLayer`,
  `deleteCompositeLayer`, `wrapInstrumentIntoComposite`, which moves the unit's MIDI and audio
  effects into the new layer). Any notes instrument can be a layer, `MIDIOutput` included (a
  layer sends its notes and CCs exactly as a MIDI Output unit does, through the track's MIDI
  effects and its own); Tape cannot. `project.api.wrapEffectsIntoComposite(effects)` puts
  audio effects of one chain into the first entry of a new `AudioEffectCompositeBox` at the
  lowest index among them (`Attempt<AudioEffectCompositeBox, string>`)
- `PlayfieldDeviceBoxAdapter` — drum pad sampler with `Gate` triggers
- `WclapInstrumentBoxAdapter` — a CLAP plugin compiled to WebAssembly (`InstrumentFactories.Wclap`;
  the factory writes label, icon and host only — a headless consumer sets `box.url` (the
  `.wclap.tar.gz` bundle) and `box.clapId` itself, through `adapter.urlField` /
  `adapter.clapIdField`; the worklet reports the plugin's parameter list and state, and
  `EngineWorklet` writes them on the main thread — `WclapParameters.reconcile` creates one
  `WclapParameterBox` per automatable parameter, `WclapStates.store` fills `box.state` —
  exposed through `adapter.parameters`)
- `ApparatDeviceBoxAdapter` — scriptable instrument (JavaScript DSP)
- `MIDIOutputDeviceBoxAdapter` — routes to external MIDI hardware
- `KorpusDeviceBoxAdapter` — physical-modelling instrument (`InstrumentFactories.Korpus`:
  an `exciter` — Strike, Breath, Bow, Pick, Wind — playing a modelled object A (Marimba,
  Vibraphone, Bell, Membrane, Plate, Piano Wire; under Pick or Wind a string or a pipe), and an
  optional object B (the same, or Off, the default) routed parallel or serial with a `couple`
  amount that defaults to 0; 16 voices; no built-in presets — the SDK's preset system saves
  and loads them)

### Diagnosing "keyboard plays but no sound"
`capture.captureNoteOnCount` (observable) increments when an armed capture receives a note-on outside recording — read it before/after a key press to prove MIDI reached the capture without any audio tap. If it increments but output RMS is 0, the fault is engine-side rendering, not MIDI routing.

### Where a Recorded Note Lands
`RecordMidi` places a key at the HEARD context time of its MIDI event's `timeStamp`
(carried on `NoteSignalOn` / `NoteSignalOff`; a stamp in the future counts as now):
`CaptureMidi`'s clock maps the stamp through `audioContext.getOutputTimestamp()`
(`BrowserContextClock.audibleTimeAt`; `currentTime − outputLatency` while the output stamp still
reads zero), `RecordMidi` subtracts `engine.compensationLatency`, and the position is what a `TransportLog` of the engine's transport anchors (start, every jump, stop,
in context time) extrapolates for that time. A release is written from its own stamp
(`transport.advance(on, off)`, jumps excluded), so a late handler (GC, main-thread jank)
moves neither the note nor its length. A key heard past the loop end before the wrap's anchor
arrived waits and is replayed into the new take. Firefox stamps on a clock of its own
(`MidiClock` converts it). An audition signal, or a hand-built `noteSignal` without a stamp,
is placed at `performance.now()`.

### Loop Switch on the MIDI Recording Demo
`useTimelineLoop(project, { from: 0, to: 4 bars, enabled: false })`. Off: a recording is one
take however long it runs. On: `RecordMidi` finalizes the take at every wrap, starts a new
one at the loop start and applies the older-take preference to the pass before it (defaults
`olderTakeAction: "mute-region"`, `olderTakeScope: "previous-only"`), so after Stop only the
last pass is unmuted. A recording made earlier stays in the project and plays along.

### MIDI Input Alignment Audit (unlisted)
`midi-input-alignment-audit-debug-demo.html?scenario=<name|all>&bpm=<n|all>[&repeats=<n>][&bus=<substring>][&audible=1][&effect=none|pitch|arpeggio]`
measures where `RecordMidi` places a note against the HEARD beat. The loopback is the macOS
IAC Driver bus: the page sends a pattern on the IAC output with future Web MIDI timestamps
(two bars of eighths, one bar of 1/32 notes, each held half its step, 48 distinct pitches),
the SDK's capture, pinned to the IAC input by `CaptureMidiBox.deviceId` (a `StringField`;
a connected keyboard stays out), records it, and the page reads the note regions off the
box graph. The page refuses to run without an input/output pair named `*IAC*` (`?bus=`
picks another). Register: `debug/2026-10-20-midi-input-alignment/note.md`.

- **Reference frame.** `engine.recordingStart` is `ObservableOption<{contextTime, position}>`:
  the first recording quantum's END on the context clock and the position at that instant.
  `AudioContext.getOutputTimestamp()` maps a performance stamp to the HEARD context time.
  A note's expected position is the heard position at its Web MIDI receipt stamp; nothing is
  netted out. The SDK's own term (`audioContext.outputLatency + engine.compensationLatency`,
  what the recorder ADDS to a write position) rides on every row as `sdkLatencyTermMs`.
- **Reading a row.** Median = the constant term; max dev and p5–p95 = jitter;
  missing / no receipt / extra / stuck / velocity = integrity (any of them fails the cell);
  `collapsed` = a release written at less than half its sent length (a band may allow it);
  `durationErrorMaxMs` = the release side without the collapsed ones; `heardLagMs` = the
  output lag the clock pair implies, the figure the latency attribution rests on; count-in
  notes = recorded / sent, reported only. `aligned` needs every figure inside the
  tolerances in `midiInputCalibration.ts` (derived from a render quantum, not fitted);
  `matches-known-defect` needs every repeat inside one band of `MIDI_KNOWN_DEFECTS` — a list
  that is EMPTY since the recorder's defects were fixed (openDAW#491 / #492): a cell off the
  tolerances reads `investigate` naming the first failing figure, a regression included. The old
  recorder's shape (median within ±5 ms of `2 × (output + compensation latency) − (frame −
  quantum)`, jitter and duration within a frame plus a quantum, computed from the row's own
  figures) lives on as `LEGACY_LATE_BANDS`, exercised by the tests only. Expect `aligned`
  (measured: 36 of 36 rows, medians 0.00–0.01 ms, release lengths exact under the 150 ms blocks).
- **Scenarios.** `nominal-start`, `janked-start` (the audio harness's 150 ms block on the
  `isRecording` flip), `janked-mid` (the same block fired from a timer task in the middle of
  the pattern's bar two, between frames), `countin-start` (one-bar count-in; three unanchored
  notes inside it are reported, not judged: two short ones the SDK drops, one held across
  the downbeat the SDK writes at position 0), `midtimeline-start` (record from bar
  three), `loop-wrap` (two-bar loop, takes allowed; the notes span two passes and the stop
  lead opens a third take; the note ON the loop end is
  `wrapAdjacent` and reported, not judged — the recorder holds a key heard past the loop end
  until the wrap's anchor arrives and writes it into the new take; measured matched there,
  0.007 ms off, on every repeat).
- **What the recorder does now, as measured** (the IAC sweep after the capture rewrite, 36 rows):
  every note within 0.01 ms of the heard beat at 90 / 120 / 140 bpm, nothing missing, no release
  shortened by a 150 ms main-thread block (duration error 0.00 ms), the note on the loop end
  matched in the new take. Count-in pickups are still dropped or snapped (2 of 6 kept,
  openDAW#493). **What it did before** (openDAW#491 / #492, closed by the rewrite): `RecordMidi` wrote the extrapolated RENDERED
  position plus the output latency, from a per-frame position read that is a frame old
  (single-slot handoff refilled after each read), so every note lands about
  `2 × outputLatency − (frame − quantum)` past the heard beat, the same at every tempo;
  `RecordAudio` adds the same latencies plus the input latency to the buffer head it skips,
  which by its arithmetic lands at the heard beat, so the two recorders should disagree by
  about twice the output latency (inferred; the combined MIDI + audio cell is the measurement). A key whose stamp
  precedes the last frame read is clamped to that read (up to a frame early, releases too).
  The first frame after a main-thread block reads a position as old as the block, so a key
  released inside the block or within the frame after it is written far too short, down to
  the minimum length. A key pressed and released inside the count-in is dropped; one still
  held at the downbeat is written at position 0 with its post-downbeat part, where the audio
  recorder keeps the whole pickup in the file behind the region's waveform offset.
- **`&effect=`** inserts a Pitch (zero shift) or an Arpeggio (factory values) on the recorded
  unit after the capture is pinned, the insert in one transaction and the settings in the
  next. The recorder reads the capture's raw note signals before the chain, so every figure
  is expected unchanged (measured: 48 of 48 notes, same medians, same band); the row and the
  summary carry `effect`, the table prefixes the cell label with it.
- **On an IAC bus `loopbackDelayMs` is 0.000:** Chrome stamps the message with its scheduled
  CoreMIDI time, so the receipt stamp IS the schedule.
- Edits under `src/` reload the page and lose a run; edit `debug/*.md` instead while one runs.
  Keep the Chrome window uncovered for the whole run: a partly covered window stalled the
  animation frames in one sweep (two repeats hung on frame-driven waits) while
  `document.visibilityState` stayed `visible`; a row's `frameGapMaxMs` is the figure to check
  before reading a hang as an SDK finding.

### MIDI Output Timing Audit (unlisted)
`midi-output-timing-audit-debug-demo.html[?arm=both|engine|page][&bpm=<n|all>][&density=32nd|8th|both][&bars=<1-8>][&repeats=<1-10>][&delay=<0-500>][&jank=none|mid|both][&jankMs=<10-500>][&transport=1|0|both][&origin=<2-8>][&bus=<substring>]`
measures WHEN the SDK asks a hardware MIDI output to deliver each note, on the AudioContext
clock, over the IAC Driver. The engine plays a note region (default the openDAW#356 case: 1/32
notes at 140 bpm, three bars) on a unit whose instrument is `InstrumentFactories.MIDIOutput`,
its `MIDIOutputBox` (under `rootBox.outputMidiDevices`) naming the IAC output port with the
schema's `delayInMs` 10 and `sendTransportMessages` on; the page listens on the IAC input.
Library `src/lib/audit/midiOutput*.ts`; table `node scripts/audit/midi-output-timing/table.ts`;
register `debug/2026-10-23-midi-output-timing/note.md`. Chrome only; a real click on Run.

- **What the figure is.** Per note, `errorMs` = the receipt stamp mapped to the heard context
  clock minus the heard context time of the note's position, raw. On the IAC bus Chrome stamps
  a receipt with the time the sender ASKED for, so the figure is what the SDK requested; it says
  nothing about physical delivery (a hardware session with audio capture would).
- **What the SDK does.** The engine times a note as its offset inside the quantum being
  rendered plus `delayInMs`; the worklet drains that into a ring as a context time in ms
  (`quantumStartMs + offset`, a `Float64` beside the packed message) and posts a wake-up; the main
  thread maps each time through one `getOutputTimestamp()` pair per ring read plus the
  compensation latency (`MIDIReceiver.outputClock`) and hands it to `MIDIOutput.send` as the
  timestamp (`Project.sendMIDIFromEngine`). The base is the audio clock, so a late handler no
  longer moves a note. Before openDAW#356 was fixed the base was the moment the main thread read the
  ring plus the reported output latency, truncated to whole ms: a late handler landed on the note,
  in one direction, and `delayInMs` absorbed none of it. That old base is the band
  figures the verdict test pins as `investigate`; on the audio-clock base a janked engine cell reads
  `on-time` (measured, run 1793814094848: inside-block medians 10.32 / 9.97 / 9.82 / 12.78 ms against
  about 60 before, no off-before-on inversion), pinned in the same test.
- **The clock rule.** The anchor is `engine.recordingStart` from a recording with NOTHING armed
  (`Recording.start` reaches `prepareRecordingState` with zero captures; the engine stamps the
  start and records nothing). ONE `getOutputTimestamp` pair per repeat bridges to the Web MIDI
  clock both ways (`midiClockMap.ts`); `heardLagMs` on every row checks it. The page arm sends
  the identical pattern at those heard times through `MIDIOutput.send` and must read zero.
- **Two arms, one tuple.** The page arm runs first in each repeat, then the engine arm, over
  the same (bpm, density, jank, transport) tuple. The page arm is made by emptying the output
  box's `id` (the engine interns `""` to device −1 and queues nothing); the engine arm names the
  port again, so its timing path is the installed one. `?arm=engine` alone reads `not-judged`
  (`no-control`): a debugging mode, never a figure for a note.
- **Origin.** The region starts at `&origin` (default bar 2, one bar in; bar 1 is refused) for
  both arms: the anchor reaches the page a frame or two after the first quantum, and a note at
  position 0 would be scheduled in the past. A repeat whose anchor arrives under 300 ms before the origin
  is an error row `anchor-too-late`, never a late control. The notes right after a transport
  start are therefore not judged by this page.
- **Jank.** `&jank=mid` blocks the main thread synchronously for `jankMs` from the pattern's
  midpoint and every 500 ms until its end; each block's measured span is on the row, and every
  note is labelled `clear` / `inside` / `first-after` by its RENDER time (heard perf time minus
  the output latency). `medianErrorInsideBlocksMs` is the inside notes' own median.
- **The drift witness.** Every frame from the record request to the measurement the runner reads
  `getOutputTimestamp()` and `outputLatency`; each note is read a second time against the live
  pair nearest before its receipt (`errorLiveMs`), and the row carries `pairDrift` (the
  relation's range against the repeat's pair) and the live median / spread. Measured: the
  relation moves by ±3 ms (6 ms peak to peak) within a 10 s repeat at 44.1 kHz, `outputLatency`
  constant. The ENGINE cell is therefore judged on the live pair when every repeat sampled one
  (the engine stamps with Chrome's live relation); the PAGE cell stays on the one pair its sends
  were built from (it is the bus check).
- **Verdicts** (`midiOutputVerdict.ts`). Page: `bus-true` when every repeat is clean (no
  missing / extra / stuck / velocity mismatch, a byte either way is a match) with the median
  and the spread within 1 ms of the one pair. Engine: `not-judged` (`bus` or `no-control`);
  `on-time` when clean, the live median within half a quantum of `delayInMs` and the live
  spread within a quantum; `matches-known-defect` when a band in `MIDI_OUT_KNOWN_DEFECTS`
  explains every repeat — the list is empty since the main-thread base (openDAW#356) was fixed, the
  machinery stays for a defect yet to be filed; else `investigate` naming the first
  failing figure. The repeat deadline is derived from the tuple (`repeatDeadlineMs`), so no allowed
  cell is cut off. A band is
  tried on any failure, integrity included. Transport messages (Clock / Start / Stop /
  SongPosition) are counted per repeat, never paired or judged.
- **Run it with `&frameDriver=hidden-safe`** (any demo URL takes it): the anchor and stop waits
  are frame-driven, and a covered window lost repeats on the SDK's own driver
  (`[the page was hidden during this repeat]`); the envelope is `midiout-summary-<runToken>.json`
  under `.verify-output/` (schema 3; older files read with the later fields null). Edits under
  `src/` reload the page and lose a run.

### MIDI Effect Placement Audit (unlisted)
`midi-effect-placement-audit-debug-demo.html[?rate=48000|44100][&bpm=<n>][&device=all|pitch|velocity|note-filter|arpeggio|zeitgeist|spielwerk][&sampleMs=<n>][&importMs=<n>]`
renders a Nano burst pattern offline dry and through each stock MIDI effect, enabled and
disabled, and reads each row against what the device's own rule predicts. Register:
`debug/2026-10-21-midi-effect-placement/note.md`; library `src/lib/audit/midiEffect*.ts`;
table `node scripts/audit/midi-effect-placement/table.ts`.

- **A MIDI effect is a pull link, not an audio node.** The instrument pulls events for a pulse
  range and each effect pulls its upstream and returns transformed events; everything is in
  pulses, and the instrument resolves them to sample offsets. A live key is pushed into the
  same sequencer that plays the regions, so one offline render covers live playing and
  playback. A disabled effect is left out of the chain. A change to an instrument's MIDI
  chain (an effect bypassed, removed, added or reordered) drops the instrument's sounding voices, every
  effect that left the chain ends the notes it started (its `release_all` export, Arpeggio / Spielwerk /
  Note Filter / WebCLAP MIDI; the note-offs are handed out first on the instrument's next pull, after the
  chain change has already reset the instrument's voices, so they end the notes on the note indicator and
  on anything downstream, not on a sounding voice), and a MIDI Output discards them and sends its own
  note offs for the notes it holds, so no note hangs; Arpeggio, and a Spielwerk whose script defines
  `reset`, start clean when enabled again. A change that leaves the MIDI
  effects as they were (an audio effect added) keeps them. The audit sets `enabled` before it
  renders, so a row never sees the drop or the release.
- **Two judgements.** A device meant to pass timing through (Pitch, Velocity, the Note Filter, a Spielwerk
  that forwards or re-yields, every device disabled) is read by cross-correlation against the dry
  render of the same run: expected lag 0. A device meant to move notes (Arpeggio, Zeitgeist,
  a Spielwerk echo) is read by its onsets against the frames its rule predicts, with the dry
  row's first onset as the sampler's own offset: expected within one frame. The engine splits
  the quantum at each event's sample offset (floor), the rule rounds, so a one-frame delta is
  the mechanism, not a finding; nothing in the pull chain quantizes an event to the quantum.
  Zeitgeist's expected positions are read through the device adapter's `groove()` and kept
  as float pulses.
- **Sample length.** A sample of 1200 frames or fewer used to never load (the peaks fit returned
  no stage, the peak worker threw), on the fetch path and on the recording import path alike:
  openDAW#494, fixed (a short sample gets one peak stage; re-measured: a 20 ms sample loads and
  a 20 ms take imports). The burst still sits at the head of a one-second sample so the register's
  frames stay comparable. `?sampleMs=20` now loads and renders; `?importMs=20` runs a synthetic
  take of that length through `sampleService.importRecording` first and reports it (`ok`).
- **A script that throws at module load still "compiles", and is now reported.** Chrome's `addModule`
  resolves for a module whose top level throws (a misnamed `Processor`, a bare `throw`), so
  `ScriptCompiler.compile` resolves after writing `code` and the parameter boxes; the SDK's wrapper now
  catches the load error, registers the version anyway and rethrows it from the processor's constructor,
  so the device is silenced and the error arrives through `subscribeDeviceMessage` ("Failed to
  instantiate Processor: …") about half a second after Compile (openDAW#523, filed from
  `debug/2026-11-03-spielwerk-addmodule-resolves/`, fixed and re-measured). Before the fix the worklet kept
  the previous script behind the new parameters and nothing was reported.
  Build and construct the Processor on the main thread first (`preflightScript`,
  `src/lib/midiEffects/spielwerkCompile.ts`); runtime failures (a yield in the past, the 128-note
  scheduler) do arrive through `engine.subscribeDeviceMessage(uuid, …)` and silence the device until
  the next successful compile.
- **Spielwerk offline.** `ScriptCompiler.compile` on the live context writes the header the
  offline renderer re-registers from. A script the renderer finds without a header is not
  registered, and an unregistered Spielwerk forwards its input, so such a row reads as a
  pass-through, not as the script.

### MIDI Effect Semantics Audit (unlisted)
`midi-effect-semantics-audit-debug-demo.html[?rate=48000|44100][&rows=all|quick|<id,id,…>][&device=all|arpeggio|pitch|velocity|zeitgeist|note-filter|order|disabled][&pattern=<id>]`
renders 380 rows offline (a Nano playing a 440 Hz sine, root key 69, 1 ms attack and release), each
with a chain of stock MIDI effects at one setting, reads the left channel back as notes and judges
them against what the devices DOCUMENT (the placement audit asks when; this one asks what). Register:
`debug/2026-11-03-midi-effect-semantics/note.md` and `register/<rate>.json`; library
`src/lib/audit/midiEffectSemantics*.ts`; table `node scripts/audit/midi-effect-semantics/table.ts
[runToken] [--accept] [--force]`. `&rows=quick` is a 53-row subset; the dry rows always run and
`dry-sixteenths` calibrates (reference peak, instrument offset; 32 notes and a positive finite peak,
or the run aborts; a run whose calibration row did not render ends in `error:` too). `#audit-state`
reads `done` with `data-error-rows="<n>"` counting the rows that failed on their own (0 on a clean
run). The register is fetched first: only a 404 or the dev server's HTML fallback means none; any
other answer, a corrupt register, or one of another rate or bpm ends the run in `error:`.

- **Verdicts.** The rule judgement (`rule holds`, `matches-known-deviation <names>`, `rule broken`,
  `no rule`) joined with the register judgement (`as-registered`, `changed`, `unregistered`):
  `as-registered`, `as-registered, matches-known-deviation …`, `changed, <rule>`, `<rule>,
  unregistered`, `no rule`, `error`; a `no rule` row still reads the register (`changed, no rule`,
  `no rule, unregistered`) and still catches an extra note (a read note outside every predicted span
  of every variant reads `rule broken`). `error` is a failed render, or a silent one (peak 0) where
  every variant predicts a judgeable note. A `rule broken` row is first a reader, rule or row fault on this
  side: read its first mismatch and the envelope's predicted and read notes, then the crate. The
  badge is green only for `as-registered`; red for `error` and any `rule broken`; amber for the rest,
  `<rule>, unregistered` included (a row the register has never seen deserves a look). A mismatch names
  the list its index counts in: `read note <i>` (the row's read notes), `predicted note <i>` (an
  abutting note in the intent's prediction), `register note <i>`; a figure that is not a number never
  sits inside a tolerance.
- **The rule** is the crate's and the manual's, intent first; each subset of the row's known
  deviations is tried after it, smallest first. Deviations (`DEVIATIONS` in the rules module, with
  crate lines): none today; the last one, `arpeggio-drops-cent`, was retired when openDAW#526 was fixed, so the machinery waits empty. The Arpeggio's rule covers its 18 walks (`src/lib/audit/arpeggioWalk.ts`, the seeded ones included), Order, Octaves, Rate, Gate, Repeat, Velocity, Offset and Seed; Hold, Retrigger and the step lanes stay at their defaults, in the rows and on the demos' cards, so nothing here judges them yet. A step runs its full
  gate length past the held note's release by the rule (the manual: note length as a percentage of
  the step; `arpeggio-uncapped-note-off` retired 2026-11-04 on that). Two more were retired the same
  day when openDAW#524 and #525 closed with the MANUALS corrected:
  the Arpeggio's velocity (parameter −1..+1, the knob prints 0–100 %: one fixed velocity rising from
  silent at −100 % to full at 0 %, then a blend from full toward the note's own at +100 %) and the Zeitgeist's warped note-off (the groove
  moves note-offs too, so durations change) are the rule. The Arpeggio walks the ABSOLUTE grid:
  `walk_step = effective / repeat + offset` (`device-arpeggio/src/lib.rs:636`), `effective` the absolute grid index while Retrigger is Off, so a hold from bar 1 at 1/16 starts at
  index 16. Questioned behaviour (`QUESTIONS`): the Pitch drops a note shifted outside 0..127; a row
  that shows it carries `questioned: <name>`.
- **Readability** (a monophonic reader): `overlap` and `polyphonic` are not judged; `too-short` is a
  note whose duration less three attacks holds fewer than four periods (18.3 ms at key 60; the reader's
  pitch window starts two attacks in, stops one before the end and needs four rising crossings);
  `too-quiet` is velocity above 0 and under 0.01; a velocity of exactly 0 is silence (the Nano's gain is
  `gain × velocity`, `device-nano/src/voice.rs:177`) and leaves the prediction, so a row whose every
  note is at 0 (`vel-offset-1-*`, `vel-magnet0x1-*`) is predicted silent and judged: it holds on
  silence and breaks if anything sounds; `abutting` notes (touching within the release or under the
  reader's 2 ms gap apart, the legato melody, Arpeggio gate 1) are read at their PREDICTED span for
  pitch, cents and velocity only. Precedence overlap > polyphonic > too-short > too-quiet > abutting.
  `no rule` means no judgeable note in any variant (gate 2, steps under the floor, notes squeezed
  onto one another).
- **The rules' range is the render's span** (`renderRange`: region start to the render's end, the
  region plus a quarter second). The region's end cuts nothing a device emits: a Zeitgeist on a long
  cell moves notes past it and they sound in the tail.
- **Reading a table line:** verdict, the first mismatch (or `questioned:`), `read / readable
  (unreadable)` of the INTENT variant (a deviation row's readable count is the intent's), the
  largest deltas where read and readable pair one to one (dashes otherwise), render ms. The cents
  delta compares the residual alone, so a ±50-cent row prints 100 on the half-semitone tie while the
  judge, comparing pitch and cents together, holds. The run line counts both axes: `holds / deviation /
  broken / none / error`, then `as-registered / changed / unregistered`.
- **`--accept`** writes `register/<rate>.json` and prints the diff against the previous one first;
  only after a person has read every row that is not `as-registered`. A run with a broken or errored
  row is refused without `--force`, and a forced accept names the row in the note. Forced, a broken
  row is accepted (it was read); an errored row never is: it keeps the register's entry when the
  register on disk has the run's SDK, bpm and rate, and is left out otherwise, and the accept prints
  `errored, kept as registered: …` / `errored, left out: …`. A partial run (`rows`, `device` or
  `pattern` not `all`) is refused too: forced, its rows merge into the register on disk (the diff
  says `merged into <path>`) instead of replacing it, and the merge is refused outright when that
  register has another SDK, bpm or rate. The script refuses an unknown flag, and its run line carries
  the run's date. Offline renders are deterministic: a `changed` row on an unchanged SDK is a
  non-determinism finding.

### The Zeitgeist's guide (both MIDI Effects pages)
A groove leaves its cell boundaries where they are, so a note that starts on one does not move. On most patterns at the default
Duration (1/8) that is every note, and the device looks broken: on the Effects page Chords at 90 % moves nothing, Melody moves nothing at 1/24, 1/16 or 1/8. The Rendered page's notes are gapped, so their ends move there and it says so: the guide reads the notes in the region.
`stillnessOf` (`src/lib/midiEffects/zeitgeistGuide.ts`) says which it is, with cells counted from position 0, and `ZeitgeistGuide.tsx` shows the sentence
under the controls of a single card (not a stack's compact one) with three tries at 75 %, each Duration twice its pattern's spacing: Sixteenths 1/8, Eighths 1/4,
Quarters 1/2, the off-beat 61, 122 and 245 ms late. Eighths and Quarters are one pitch with a gap between the hits: legato would hide the timing, and repeated legato
notes do not even read as separate on the emitted lane. That lane samples once per frame, so a pushed off-beat ending less than a frame before the next downbeat can draw as one long
note (Sixteenths at 1/8: 32 bars of 32 up to 80 %, 31 at 85 %, 25 at 90 %, 17 at 95 %; the Rendered page reads 32 at 90 %). A note the groove moves across the
loop end is not played (Sixteenths at 75 % on this two-bar loop: 25 of 32 at 2 bars, 3 at 16 bars).

### MIDI Effects Rendered page
`src/demos/midi/midi-effects-rendered-demo.tsx` (hook `useRenderedNotes.ts`; pure modules
`src/lib/midiEffects/renderedNotes.ts`, `renderScheduler.ts`, `velocityColor.ts`) draws what the
engine DID: the chain is rendered offline and the left channel read back as notes, laid over the
rule's prediction. The overview page is `midi-overview.tsx` (`midi-demos.html`; piano-roll primer `PianoRollExplainer.tsx`). In page text a note's rectangle is a "block" and a "bar" is only ever a musical bar; the overview also avoids "block" for an audio block.
- **Sample.** The audit's Nano sine (root key 69, 1 ms attack/release) with a 20 s sample (the
  audit's is 4 s). The bootstrap sets `nanoBox.loop` false, so a note far above the root runs out of
  the sample: a gapped Bass quarter at +84 st needs 8.6 s. At 20 s a gapped Chords note holds to
  pitch 122 and every Bass, Melody and Sixteenths note to 127. A slow Arpeggio step is longer than
  any pattern note (4 s at 1/1 and gate 200 %) and runs out above pitch 96. Beyond that the engine
  ends the note when the sample ends and the reader reads that end as measured; the page does not
  detect it.
- **Maximizer.** The live project KEEPS the master Maximizer (a Chords triad at 0.8 would clip
  without it). The render copy drops it through `renderOfflineSlice`'s `mutateCopy` option
  (`src/lib/offlineScan.ts`); `renderChannel` throws unless exactly one was removed.
- **Gapped patterns.** `withGaps(pattern, 0.9)` (`src/lib/midiEffects/patterns.ts`) shortens notes to
  90 % so the reader finds the gap (Melody 25 ms, Bass 50 ms); the shared patterns and the audit's
  register are untouched. Two abutting cases are left: an Arpeggio at gate 100 %, and a Zeitgeist near
  100 %, which moves a gapped note's note-off to within the reader's 2 ms gap of the next onset. An
  abutting note's onset AND end come from the device rule (drawn dashed, `dashedEdges`). Above 100 %
  the Arpeggio's steps overlap and read unreadable; the lane shades unreadable spans
  (`NoteLane`'s `shadedSpans`).
- **Prediction.** Windows and readability marks use the variant with EVERY known deviation applied
  (the engine's; the same as the audit's intent variant while `DEVIATIONS` is empty) (`settingsOf` in
  `src/lib/audit/midiEffectSemanticsRows.ts`). A disabled device is left out. The rule supplies two
  placements and nothing else drawn: an abutting note's dashed edges, and its velocity stem, which
  sits at its PREDICTED onset (the strip marks it no differently). Hollow outlines (silent, too
  short, too quiet, no pitch, unreadable) sit at the predicted span and pitch. A read figure inside a
  non-readable predicted note's span (±1 ms) is that note's counterpart, never an extra. Velocity-0 notes draw as hollow outlines
  labelled "silent".
- **Render on settle.** `RenderScheduler`: 300 ms settle, one follow-up at most. The hook subscribes
  to every device parameter through the adapters AND to the Velocity `randomSeed` field, which
  `DeviceSetting` excludes, so Reseed re-renders. Calibration (dry gapped Sixteenths,
  `calibrationFrom`) runs once at boot BEFORE the hook activates, so no two offline renders overlap.
- **Measured** (2026-11-03, Chrome via Playwright, SDK 0.0.180, an M-series Mac; a
  `requestAnimationFrame` gap probe and the `AudioContext` playback stats). While Sixteenths played,
  swinging Velocity's Random between 0 and 100 % for ten seconds ran about fifteen offline renders of
  about 150 ms each. The longest frame gap was 10.4 ms
  against a 10.3 ms idle baseline, and Chrome's playback stats counted no underruns. Not assessed by
  ear, so no defer-while-playing fallback was built.
- **Failures.** Every failure is a sentence on the page and a string console line: the boot, the
  chain reconcile, a pattern write, an enable toggle and the calibration in the red callout; a failed
  render or a device whose parameters cannot be subscribed as the hook's `status: "error"` (the
  rows stay dimmed). `RenderedState` is a union on `status`; read the last render through
  `lastRenderOf`. A figure that is not a number draws hollow, labelled "unreadable", with no stem.
- **Cards.** The device cards carry a per-page `laneNote` (`DeviceSpec.laneNote.effects` /
  `.rendered`), because the shared `listenFor` must not describe either page's lane. The registry
  (`src/lib/midiEffects/devices.ts`, `DEVICE_IDS` in the SDK's `MidiNamed` order) holds all five
  stock devices; a `DeviceParameter` names its control (`control: "switch"` renders a `ParamSwitch`,
  `src/components/ParamSwitch.tsx`, else a `ParamSlider`) and `dimWhen: { key, on }` dims it, still
  operable, while the named switch reads on / off (Note Filter: Semitones under Set on, Key under
  Set off). Key readouts print the SDK's names (`MidiKeys.toFullString`, middle C as C3, as every demo prints it). The Rendered page predicts a Note Filter through `noteFilterRule`
  in the semantics rule layer; the audit's `note-filter` group samples it (range windows on the melody,
  inclusive ends on the chromatic run, transposes, set).
- **Lane.** `velocityColor` squares the velocity (openDAW's `PitchPainter` does) from a dim tint to
  the amber accent. `NoteLane` (`src/components/NoteLane.tsx`) labels a note only where the bar fits
  the label; `VelocityStrip.tsx` is the strip. Both lanes on the Rendered page are 224 px so the
  dashed edges show.
- **Region position.** The region starts one bar in, at `BAR_PPQN`, on BOTH the MIDI Effects and
  Rendered pages (`REGION_START_PPQN`, the audit's `REGION_POSITION_PPQN`) because the Arpeggio
  walks the absolute grid. Play seeks to the region start when the transport is below it. Lane positions are
  region-local and clamped at 0 (the `EmittedBars.sample` call keeps the raw value for its wrap
  reset).

### Combined MIDI + Audio Audit (unlisted)
`midi-audio-combined-audit-debug-demo.html?scenario=<nominal-start|countin-start|janked-mid|all>&bpm=<n>[&repeats=<n>][&state=<default|calibrated|both>][&bus=][&input=][&output=][&audible=1]`
sends each note of the MIDI sweep's pattern on the IAC bus AND plays a 6 kHz click out of the
speakers at the same heard instant (one `AudioBufferSourceNode` carrying the whole click
train, started at the render context time of the first note's position, straight to the
destination, so the harness makes no graph change during the measured span), records the keys through the Vaporisateur's
MIDI capture and the clicks through a Tape pinned to the microphone, and reports
`partsApartMs` = where the key landed − where the sound landed. Register:
`debug/2026-10-20-midi-audio-combined/note.md`.

- **Calibration per run.** Before the first repeat a worklet fed from `CaptureAudio.outputNode`
  (the node the take is recorded from, `Option<AudioNode>`, present once the chain is armed)
  emits three clicks and records its input; the round trip is a difference of its own
  process-call frame counter, never a `currentTime` / `currentFrame` read (Chromium
  442866743). The output latency is read AFTER the clicks have played (Chrome's figure before
  output starts is not the running one). Every row carries the run's value; the register
  holds the history.
- **Two states** on `CaptureAudioBox.inputLatency` (a `Float32Field` in seconds; `-2` inherits
  the preference, `-1` means equal to the output latency): `0`, or the run's input part.
  The engine preference `recording.inputLatency` is NEVER written (localStorage, shared by
  every page on the origin); the page refuses to run if it is not 0.
- **Metronome off** in every scenario: the engine mixes it after the master, so a −96 dB
  master leaves it in the microphone's take. The count-in forces it on, so `countin-start`
  sets `settings.metronome.gain` to a finite floor (`METRONOME_SILENT_DB`, −120 dB; −Infinity
  would serialise as `null` in the persisted preferences and void the section on a crash)
  and the MIDI runner restores both the flag and the gain it found (preferences persist).
- **Matching** anchors on the eighth bars (a 1/32 step is 62 ms at 120 bpm; an uncalibrated
  audio side reads 64 ms late, a whole step), re-matches the eighths around the anchor so a
  stray onset cannot take a pair, then matches the 1/32 bar around it and reports every error
  raw; a lost click stays lost.
- **What it measures now:** calibrated, the key and the sound land together, both on the heard
  beat (0.00 ms apart, max deviation 0.01 ms); uncalibrated, the key is on the beat and the sound
  late by exactly the input part (63.80 ms on the built-in microphone). Before the capture
  rewrite the key landed 33 ms after the sound calibrated and 31 ms before it uncalibrated, with
  7–10 ms of MIDI jitter. The parts-apart figure is safe against a constant the chain hides (key
  and click share one clock pair); the audio side's 0.00 is a consistency check through one
  chain, not an absolute truth (a cable loopback is that).
- `together` is the player's wish (within a quantum). The band (`matches-known-defect`) follows the
  build: `CombinedContext.midiPlacesAtHeardTime` (the served engine reports transport anchors —
  deliberately not a `buildFeatures` entry, whose exact shape the one-quantum tally keys on) sets
  the MIDI term to 0, so an uncalibrated cell reads the band as "audio late by the microphone
  latency the SDK was not told"; on the earlier recorder the term is `expectedLateMedianMs`.

## Cross-References
- For recording preferences (takes, count-in), see `src/demos/recording/CLAUDE.md`
- For general recording flow (startRecording, stopRecording), see `src/demos/recording/CLAUDE.md`

## Reference Files
- MIDI recording demo: `src/demos/midi/midi-recording-demo.tsx`
- On-screen keyboard: `src/demos/midi/PianoKeyboard.tsx`
- Step recording (createEvent path): `src/demos/midi/StepRecordingSection.tsx`
