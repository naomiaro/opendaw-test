# Automation

Automation lanes (value tracks, value regions and their events), parameter adapters and unit values,
live (latch) automation recording, the suspension a manual write causes during playback, and the
signature and tempo tracks. Transactions, `Option` and box-graph basics: see core.md. Modulators:
see modulation.md. Device parameter ranges: see effects.md.

Contents: Parameters and unit values · Write a parameter · Create a lane with a region and events ·
Event rules · Curves · Read automation back · Record automation live · Manual writes during playback ·
Follow the heard value in a UI · Signature track · Tempo track

## Parameters and unit values

Every automatable field is wrapped by an `AutomatableParameterFieldAdapter<T>`
(`@opendaw/studio-adapters`). Reach it through the owning adapter, never by constructing one:

- channel strip: `adapterFor(audioUnitBox, AudioUnitBoxAdapter).namedParameter.volume / .panning / .mute / .solo`
- a stock device (every stock effect and instrument is a plugin): `SchemaParameters.knob(adapterFor(box,
  PluginAudioEffectAdapter).parameters, "wet")` (`PluginMidiEffectAdapter`, `PluginInstrumentAdapter`; `.toggle`
  for a boolean; by schema FIELD name; effects.md). `parameters.knobs` / `.switches` list them all.
- a device with a class of its own (Werkstatt, Spielwerk, Apparat, WebCLAP, Mastering, Sink, the composites):
  its `namedParameter`, or `deviceAdapter.parameters.parameters()` / `.parameterAt(address)` (`ParameterAdapterSet`;
  lookup is by `Address`, not by index)
- by address: `project.parameterFieldAdapters.opt(address)` returns `Option<…>`; it holds only parameters
  whose owning adapter has been created (adapters are created lazily by `boxAdapters.adapterFor`)

Two value spaces:
- **raw** (`getValue` / `setValue`): the field's own unit (dB, seconds, Hz, an index). This is what the
  box stores.
- **unit** (`getUnitValue` / `setUnitValue`, 0..1): raw mapped through `parameter.valueMapping`
  (`x(raw) → unit`, `y(unit) → raw`). Automation events, modulation depth and the engine's controlled
  value all live in unit space.

Rules:
- `setValue` does not clamp: box fields store any number, schema ranges are not enforced (see core.md).
  Clamp yourself, or write through `setUnitValue`, whose mappings clamp a unit value outside 0..1 to the
  range ends. Both pass `NaN` straight through: guard non-finite input first.
- A decibel mapping maps unit 0 to `-Infinity`, not to its declared minimum.
- `setValue` with the value already stored is a no-op: no write event, nothing recorded.
- Writing `parameter.field.setValue(...)` directly bypasses the adapter: no write event, so no automation
  recording and no suspension (see below). Use it only when that is what you want.
- dB ↔ unit for the channel strip: `AudioUnitBoxAdapter.VolumeMapper` (`decibel(-96, -9, +6)`; unit 0.5 ≈ −9 dB,
  0 dB ≈ unit 0.73). Most device dB fields (reverb/convolver wet and dry, sink pass) use
  `ValueMapping.DefaultDecibel` from `@opendaw/lib-std` (`decibel(-72, -12, 0)`).
  (upstream: packages/lib/std/src/value-mapping.ts at the 0.1.1 tag)
- `parameter.valueMapping.floating()` is true for continuous parameters; stepped ones (booleans, indices)
  automate with `Interpolation.None` and are never simplified (see recording).
- `parameter.resetValue` / `reset()`: the adapter's reset value, else the field's `initValue`.
- `parameter.setPrintValue(text)` parses display text ("−6 dB", "250 ms") and writes it clamped.

The rest of the adapter's surface: `name`, `address`, `anchor` (unit rest position), `type`
(`PrimitiveType`), `field`, `track` (`Option<TrackBoxAdapter>`), `modulationTarget`, `modulations`;
`subscribe` / `catchupAndSubscribe` (the observer receives the adapter), `catchupAndSubscribeName`,
`catchupAndSubscribeControlSources`; `registerMidiControl()` and `registerTracks(tracks)` return a
`Terminable`; `optTracks()` (registered lane owner, else the audio unit); `updateMappings(valueMapping,
stringMapping)`; `terminate()`. (upstream: packages/studio/adapters/src/AutomatableParameterFieldAdapter.ts
at the 0.1.1 tag)

## Write a parameter

Every write goes inside `project.editing.modify()` (see core.md). For a fader drag, write each tick
without an undo mark and seal the gesture once:

```typescript
import { AudioUnitBoxAdapter, type AutomatableParameterFieldAdapter } from "@opendaw/studio-adapters";

function setVolumeDb(project: Project, audioUnitBox: AudioUnitBox, db: number): void {
  const volume = project.boxAdapters.adapterFor(audioUnitBox, AudioUnitBoxAdapter).namedParameter.volume;
  const unit = AudioUnitBoxAdapter.VolumeMapper.x(db);
  if (!Number.isFinite(unit)) return;
  project.editing.modify(() => volume.setUnitValue(unit));
}

// pointer-move: no undo entry per tick
const dragTick = (project: Project, p: AutomatableParameterFieldAdapter<number>, unit: number) =>
  project.editing.modify(() => p.setUnitValue(unit), false);
// pointer-up: seal the accumulated writes as ONE undo step
// project.editing.mark();
```

Unmarked writes left pending are folded into the next marked `modify` if you never call `mark()`, so the
drag would silently merge into whatever edit comes next. (upstream: packages/lib/box/src/editing.ts at the
0.1.1 tag)

`setValueAt(value, position: Option<ppqn>)` writes now but tells a running recording the write belongs at
`position` (a device that applies the value later, e.g. at the next bar).

## Create a lane with a region and events

An automation lane is a `TrackBox` of type Value whose `target` points at the parameter field.

```typescript
import { Interpolation, type ppqn } from "@opendaw/lib-dsp";
import { AudioUnitBox, ValueRegionBox } from "@opendaw/studio-boxes";
import { AudioUnitBoxAdapter, ValueRegionBoxAdapter } from "@opendaw/studio-adapters";

function automateVolume(project: Project, audioUnitBox: AudioUnitBox, position: ppqn, duration: ppqn) {
  // parameter.field is typed as an automation target; the raw box field needs a cast
  const volume = project.boxAdapters.adapterFor(audioUnitBox, AudioUnitBoxAdapter).namedParameter.volume;
  const regionBox = project.editing.modify(() => {
    const trackBox = project.api.createAutomationTrack(audioUnitBox, volume.field);
    return project.api.createTrackRegion(trackBox, position, duration).unwrap("no region") as ValueRegionBox;
  }).unwrap();
  // second commit, folded into the same undo step
  project.editing.append(() => {
    const events = project.boxAdapters.adapterFor(regionBox, ValueRegionBoxAdapter)
      .optCollection.unwrap("region has no event collection");
    // (0, index 0) is the seed event now: createEvent updates it in place
    events.createEvent({ position: 0, index: 0, value: 0.2, interpolation: Interpolation.Curve(0.25) });
    events.createEvent({ position: duration, index: 0, value: 0.8, interpolation: Interpolation.Linear });
  });
  return regionBox;
}
```

What `createTrackRegion` does, and why the shape above:
- Returns `Option<AnyRegionBox>`: `None` for a duration ≤ 0 and for track types other than Notes and Value
  (audio regions have their own factories). A negative position is clamped to 0.
- **Overlap resolution.** It resolves the new range against the track's existing regions per the studio
  preference `overlapping-regions-behaviour` (default `"clip"`): fully covered regions are DELETED,
  partly covered ones trimmed, then the track is validated and a remaining overlap panics. Do not delete
  "replaced" regions yourself afterwards without checking `project.boxGraph.findBox(uuid).nonEmpty()`.
  (upstream: packages/studio/core/src/project/ProjectApi.ts and
  packages/studio/core/src/ui/timeline/RegionOverlapResolver.ts at the 0.1.1 tag)
- **Seed event.** A new Value region gets one event at local position 0, index 0: the preceding region's
  outgoing value, else the following region's incoming value, else the parameter's current controlled
  value; `Linear` for a floating parameter, `None` for a stepped one. No seed is written when the track's
  target does not resolve through `project.parameterFieldAdapters.opt(address)` (its adapter not yet
  created). (upstream: packages/studio/core/src/project/ProjectApi.ts `#automationSeed` at the 0.1.1 tag)
- **Adapter collections lag the transaction.** An adapter's event collection lists events created in the
  current transaction only after it commits — including events made through the adapter's own
  `createEvent` — while the collection box's `events.pointerHub` sees them at once. Inside the creating
  transaction `events.asArray()` does not contain the seed, so a "clear then add" there silently keeps the
  seed and a second event at (0, 0) panics on commit ("identical in terms of comparison"). Clear or
  overwrite in a follow-up `editing.append()`: it commits separately but undoes together with the
  previous step (two `modify` calls would be two undo steps).
- In a delete-then-recreate rebuild done in one transaction, throw on a creation failure: an early
  `return` commits the deletions with no replacement; only a throw rolls back (see core.md).

Clearing every event, seed included:

```typescript
project.editing.append(() => {
  project.boxAdapters.adapterFor(regionBox, ValueRegionBoxAdapter).optCollection
    .ifSome(collection => collection.events.asArray().forEach(event => event.box.delete()));
});
```

## Event rules

- **Positions are region-local.** `ValueRegionBoxAdapter.valueAt(ppqn, fallback)` takes a global position
  and converts it with `mod(ppqn − region.position + loopOffset, loopDuration)` before reading events. An
  event written at an absolute timeline position falls outside the region and never plays.
- To draw a region's events on a timeline, invert that mapping: `global = position − loopOffset + local +
  k·loopDuration` for each loop cycle `k`, clipped to `[position, position + duration]`. Do not assume
  `position + local`: an overdub trim leaves `loopOffset` non-zero.
- **(position, index) is the key.** Two events at one position need different `index` values (0, 1, …);
  equal keys panic on commit. Two events at one position draw a vertical step; keep collection order
  (index) when sorting.
- `createEvent` on a committed (position, index) updates that event's value and interpolation instead of
  adding one. Positions are truncated to integers.
- Event `value` is a unit value (0..1), not the raw field value.
- Delete an event with `event.box.delete()`. A `Curve` interpolation is stored in a separate curve box
  with a mandatory pointer back; `delete()` cascades to it, bare `boxGraph.unstageBox` strands it.
- Move an event by writing `event.box.position` inside a transaction; `adapter.interpolation = …` is a
  setter.
- `ValueEventBoxAdapter` also has `isSelected`, `collection` (`Option<ValueEventCollectionBoxAdapter>`),
  `type` (`"value-event"`), and `copyTo(params)` / `copyFrom(params)` with optional `{position, index,
  value, interpolation, events}` overrides (`events` is the target collection's field). (upstream:
  packages/studio/adapters/src/timeline/event/ValueEventBoxAdapter.ts at the 0.1.1 tag)
- Deleting and recreating value or tempo events in one transaction is safe (`createEvent` checks
  `isAttached()` on what it finds). A box held across an undo is stale: re-resolve it with
  `boxGraph.findBox(uuid)` (see core.md).

## Curves

`Interpolation` lives in `@opendaw/lib-dsp`: `Interpolation.None` (hold until the next event),
`.Linear`, `.Curve(slope)`. `Curve(0.5)` returns `Linear`. The curve is the Möbius ease from
`Curve.normalizedAt(x, slope)` in `@opendaw/lib-std`; `slope` is the curve's height at its midpoint:
0.75 rises fast then flattens, 0.25 starts flat then rises. A round swell is 0.75 rising and 0.25
falling. A canvas must draw with `Curve.normalizedAt`; a quadratic Bézier visibly disagrees with what
plays. (upstream: packages/lib/std/src/curve.ts at the 0.1.1 tag)

## Read automation back

- `ValueRegionBoxAdapter`: `.events` (`Option<EventCollection<ValueEventBoxAdapter>>`), `.hasCollection`,
  `.optCollection`, `.valueAt(globalPpqn, fallback)`, `.incomingValue(fallback)`,
  `.outgoingValue(fallback)`; `fallback` is returned when the region has no events.
- `parameter.valueAt(ppqn)` reads the automated raw value at a position; `parameter.track` is
  `Option<TrackBoxAdapter>` (the lane, if any).
- Find lanes through the adapters: `unitAdapter.tracks.values()` filtered on `track.type` (Value) and
  `track.target` (see core.md for `.values()` vs collections).

## Record automation live

Recording is latch-only. While `engine.isRecording` reads true, ANY adapter write (UI, MIDI learn, a
checkbox) opens or extends that parameter's take; only Stop or a loop wrap closes it. There is no touch
gate. `parameterFieldAdapters.setMode(address, "read" | "touch" | "latch")` / `getMode` store a value
that the recorder never reads (default `"read"`); keep a UI's mode display in step with it yourself.
(upstream: packages/studio/core/src/capture/RecordAutomation.ts at the 0.1.1 tag)

What a take writes:
- **Lane on demand.** The first write creates the Value track and region if none exists; the lane owner is
  `parameter.optTracks()` (registered owner, else the parameter's audio unit). A parameter with no owner
  logs a warning and records nothing.
- The region starts at the write's position floored to a 16th; its end is ceiled to a 16th at finalize.
  Each lane's region starts at that lane's own first write.
- When the written value differs from the one before it, the region opens with two events at local 0:
  the previous value (index 0) and the new one (index 1).
- A write more than 100 ms (wall clock) after the previous one, on a floating parameter, with a different
  value, writes a hold-then-step pair at its position (old value index 0, new value index 1). Faster
  writes and stepped parameters write one event; a write on the same tick updates the last event.
- **Simplification on finalize.** On Stop AND on every loop wrap, floating lanes are thinned by
  Ramer–Douglas–Peucker with ε = 0.01 unit; non-linear events and events sharing a position are kept.
  A take's event count drops sharply; that is by design. (measured:
  https://github.com/naomiaro/opendaw-test/blob/main/debug/2026-08-26-automation-simplifier-flattening/note.md)
- **Loop wrap.** The take is finalized at the loop end (the region ends exactly at `loopArea.to`) and a new
  region opens at the loop start holding the last value, growing with the playhead even with no further
  writes. Growing, it front-trims the previous pass's region: a hands-off pass overwrites the performed
  curve with a flat hold. That is latch behaviour, not a rendering bug: keeping the earlier pass would take a touch
  mode, and the recorder implements none (the stored mode above is never read).
- The recorder never writes `loopOffset`; a non-zero one comes from a later pass trimming an older region
  (`position += d`, `duration −= d`, `loopOffset = (loopOffset + d) mod loopDuration`).
- A fresh project's loop area is disabled (`timelineBox.loopArea.enabled` defaults to false, 0..15360):
  enable it if the take should cycle.
- To report "events kept in this take", snapshot the lane's region uuids at record start and count only
  regions created after it; summing the whole lane counts earlier passes.

## Manual writes during playback

While `engine.isPlaying` reads true (recording included), an adapter write to a parameter that has a lane
suspends that lane: the engine plays the field's value instead of the curve until the transport pauses
or stops (`engine.suspendAutomation(uuid)`, sent once per lane by the project's `AutomationSuspension`).
Nothing is written to the box graph; modulation still applies. There is no preference to turn it off,
no observable for it, and turning the lane off and on does not clear it. A host that wants to override a
value without suspending writes `parameter.field` directly (no write event). (upstream:
packages/studio/core/src/project/AutomationSuspension.ts at the 0.1.1 tag; upstream crate:
crates/engine/src/param_automation.rs)

`project.parameterFieldAdapters.subscribeWrites(observer)` reports every adapter write as
`{ adapter, previousUnitValue, position: Option<ppqn> }`; adapters are cached per address, so compare by
reference. To show an "overridden" badge, infer it: a write while playing on a lane that has a track,
cleared on the transport's falling edge.

```typescript
const sub = project.parameterFieldAdapters.subscribeWrites(({ adapter, previousUnitValue, position }) => {
  const at = position.isEmpty() ? "now" : String(position.unwrap());
  console.debug(`${adapter.name}: ${previousUnitValue} -> ${adapter.getUnitValue()} at ${at}`);
});
// sub.terminate() on teardown
```

## Follow the heard value in a UI

During playback the stored field does not move; the heard value does. `getControlledUnitValue()` is the
automated value streamed from the engine (else the stored value) plus the modulation sum, clamped to
0..1. The engine streams it only while an automation, modulation or MIDI pointer targets the field.
`getControlledValue()` / `getControlledPrintValue()` map it to raw / text. The adapter's
`subscribe` fires on these engine updates too, but a frame loop is simpler for a moving fader:

```typescript
import { AnimationFrame } from "@opendaw/lib-dom";

const follow = AnimationFrame.add(() => {
  const unit = parameter.getControlledUnitValue();
  const { value, unit: suffix } = parameter.stringMapping.x(parameter.valueMapping.y(unit));
  draw(unit, `${value}${suffix}`); // thumb and label from the same unit value
});
// follow.terminate() on teardown
```

Gate the follow per lane while the user drags, raised on the first change and cleared on commit
(pointer-up), or the loop fights the drag. `getPrintValue()` reads the stored field and goes stale
during playback.
(upstream: packages/studio/adapters/src/AutomatableParameterFieldAdapter.ts at the 0.1.1 tag)

## Signature track

`project.timelineBoxAdapter.signatureTrack` (`SignatureTrackAdapter`):
- `createEvent(position, nominator, denominator)` snaps to a whole bar of the preceding signature, at
  least one bar after it. `iterateAll()` yields `{index, accumulatedPpqn, accumulatedBars, nominator,
  denominator}`; index −1 is the storage (initial) signature, changed with `changeSignature(n, d)`.
- Delete with `adapterAt(index).ifSome(a => signatureTrack.deleteAdapter(a))`; move with
  `moveEvent(adapter, ppqn)`.
- **One transaction per `createEvent` / delete.** `createEvent` reads `iterateAll()`, which does not see
  events created earlier in the same transaction; batching several creates computes wrong indices.
- Bar math: `PPQN.fromSignature(n, d)` = `floor(3840 / d) × n` (4/4 = 3840). `floorToBar`, `ceilToBar`,
  `barLengthAt`, `toParts` are on the adapter.

```typescript
for (const [position, n, d] of changes) {
  project.editing.modify(() => project.timelineBoxAdapter.signatureTrack.createEvent(position, n, d));
}
```

## Tempo track

`project.timelineBoxAdapter.tempoTrackEvents` is `ObservableOption<ValueEventCollectionBoxAdapter>`;
event `value` is BPM (not a unit value). Same event rules as above; delete and create may share one
transaction.

```typescript
project.timelineBoxAdapter.tempoTrackEvents.ifSome(collection => project.editing.modify(() => {
  collection.events.asArray().forEach(event => event.box.delete());
  collection.createEvent({ position: 0, index: 0, value: 90, interpolation: Interpolation.Linear });
  collection.createEvent({ position: 15360, index: 0, value: 140, interpolation: Interpolation.None });
}));
```

`Interpolation.Curve` is honoured: BPM is exact at any position, while ppqn ↔ seconds integration steps
on the 80-pulse `TempoChangeGrid` (`@opendaw/lib-dsp`), so seconds-domain conversions are stepwise
between grid points. Tempo-aware conversion (`project.tempoMap`): see time-pitch.md.
