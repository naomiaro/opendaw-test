# Core: Option, the box graph, transactions, observables, adapters

The model every other topic builds on. A project is a **box graph** (`project.boxGraph`): typed boxes with fields
and pointers, changed only inside transactions (`project.editing`). **Adapters** (`project.boxAdapters`,
`project.rootBoxAdapter`) are typed, cached views over boxes and the preferred way to read the project.

Contents: Option · Transactions · Pointers and reads inside a transaction · Boxes: find, delete, undo ·
Fields and numbers · Observables and subscriptions · Adapters and traversal · Collections · Regions ·
Devices · Time and PPQN · Labels as metadata · Imports

## Option

`Option<T>` (`@opendaw/lib-std`) is an object, so it is **always truthy**, `Option.None` included.

```ts
const peaks = region.file.peaks;            // Option<Peaks>
if (peaks.isEmpty()) return;                // NOT: if (!peaks), peaks?.x, peaks ?? fallback
draw(peaks.unwrap());
```

- API: `isEmpty()`, `nonEmpty()`, `unwrap(message?)`, `unwrapOrNull()`, `unwrapOrUndefined()`, `unwrapOrElse(fn)`,
  `map`, `flatMap`, `mapOr`, `ifSome`, `match`. There is no `isSome()` / `isNone()`.
- `?.` / `??` on an Option silently read `undefined` (`opt?.numberOfFrames` is `undefined` even when loaded).
- Many getters return Options: `boxGraph.findBox(uuid)`, `pointer.targetVertex`, `region.optFile`,
  `fileAdapter.peaks` / `.data`, `audioUnit.audioEffects`, `editing.modify(...)`'s result.

## Transactions

Every box write goes inside `project.editing.modify(() => …)`. A write outside one throws or is lost.

```ts
const { audioUnitBox, trackBox } = project.editing
  .modify(() => project.api.createInstrument(InstrumentFactories.Tape))
  .unwrap("instrument not created");          // modify returns Option<R> of the callback's value
```

- The callback must be synchronous (`SyncProvider`): an `async` callback is a type error, and anything after an
  `await` would run outside the transaction.
- One `modify` = one undo step. Several writes that the user undoes together go in one `modify`.
- An early `return` inside the callback still **commits** what was written so far. Only a **throw** aborts and
  rolls the whole transaction back — throw on a failed precondition mid-build.
- `editing.append(() => …)` commits separately but folds into the previous undo step: the way to do a second
  transaction (one that must see the first one's results, below) without a second undo entry.
- `editing.history` lists the applied undo steps, oldest first, each an array of `{updates}`; undone steps are not in it
  (read from the code: packages/lib/box/src/editing.ts).
- `editing.modify(fn, false)` commits without closing an undo step: its writes stay pending and fold into the
  next marked `modify`, or into a step of their own when `editing.mark()` is called — the shape of a drag
  gesture (many unmarked writes, one `mark()` on release; see automation.md).
- A `modify` called while another runs (or inside a raw transaction) just runs its callback in the outer one.
- `editing.subscribe(fn)` fires after every commit. **Never** call `modify` inside it (infinite recursion);
  react with separate state and do the follow-up write elsewhere, guarded.
- Prefer `editing` over raw `boxGraph.beginTransaction()` / `endTransaction()`: the raw pair has no undo entry
  and skips the editing hooks. Raw is for tests and fixtures (testing.md).

## Pointers and reads inside a transaction

- A pointer set by a box's constructor reads at once, inside the creating transaction or after it:
  `targetVertex` on a new bus's `output`, a new unit's `output` or `capture` resolves before the commit, and a
  `refer()` shows in the target's `pointerHub` immediately.
  (measured: https://github.com/naomiaro/opendaw-test/blob/main/src/lib/constructorPointerOrder.test.ts)
- `pointerField.refer(target)` replaces the current target atomically — no `defer()` first. Re-routing a unit
  created by `createInstrument` (which routes to the master) with `output.refer(bus.input)` in the same
  `modify` is correct; undo/redo replay the final target.
- `defer()` disconnects (there is no `unrefer()`). `defer()` of the last pointer at a mandatory-edge target
  (e.g. an `AudioFileBox`) throws "requires an edge".
- **Adapter collections lag until the commit.** A box created inside a transaction is not yet in an adapter's
  collection: `regionAdapter.optCollection.unwrap().events.asArray()` misses an event created in the same
  transaction, even one made with the adapter's own `createEvent`. The collection box's `pointerHub` has it
  at once. So "clear then repopulate" in one transaction misses what it just created: create in `modify`,
  edit in `append`. (measured: https://github.com/naomiaro/opendaw-test/blob/main/src/lib/eventCollectionInTransaction.test.ts)
- **Project registries learn at the commit.** `project.captureDevices.get(unitUuid)` does not know a capture
  created in the running transaction. Configure a new Tape's capture (`deviceId`, `requestChannels`) in a
  second transaction after `createInstrument` commits.

## Boxes: find, delete, undo

- `boxGraph.findBox(uuid)` → `Option<Box>`. `findBox<T>(uuid)` types it.
- `box.delete()` cascades to dependents that hold a **mandatory** pointer to it (a track's regions, a stretch
  box's warp markers, a clip's event collection, the last user of an `AudioFileBox`). `boxGraph.unstageBox(box)`
  does not cascade (takes the box, not a uuid).
- `box.delete()` on a detached box returns silently. To report a failed removal check `box.isAttached()` before
  and after.
- **Undo restores a NEW instance** under the same uuid; the instance you held reads `isAttached() === false`,
  and writes to it (scalar and pointer) stay on it — nothing else sees them. Hold uuids across user actions and
  re-resolve with `findBox(uuid)` before writing.
- Never scan `boxGraph.boxes()` with `instanceof` to discover regions or units; traverse adapters (below).

## Fields and numbers

- Box numeric constraints **do not clamp**. A field declared `decibel(-96, -9, +6)` stores 12 if you write 12 and
  plays it. Clamp at your setter. `AutomatableParameterFieldAdapter.getValue()` returns the raw stored value.
- Parameter value mappings (`adapter.valueMapping`) clamp a UNIT value outside 0..1 in `y(x)`
  (`setUnitValue(1.5)` lands on the maximum) but pass **NaN** through. Guard non-finite input yourself.
- `mapping.clamp(value) !== value` is the check for "out of range / not an integer" before writing a preset.
- `position` fields are Int32 (PPQN); `duration` / `loopDuration` / `loopOffset` are Float32. Round PPQN computed
  from seconds (`Math.round(PPQN.secondsToPulses(s, bpm))`) before writing an Int32 field or passing it to an API
  that takes a position.
- Region `gain` is in dB (0 = unity, −∞…+24), not 0–1, not `volume`.
- Decibel mappings differ: `ValueMapping.DefaultDecibel` is −72…0 dB (mid −12) for effect wet/dry fields; a unit's
  volume is `decibel(-96, -9, +6)`.

## Observables and subscriptions

- `catchupAndSubscribe(fn)` calls `fn` now with the current state, then on every change — use it for state you
  render. `subscribe(fn)` is future changes only.
- Two callback shapes: `MutableObservableValue<T>` hands `fn` the observable (`obs => obs.getValue()`);
  `ObservableOption<T>` hands `fn` the `Option<T>` itself (`opt => opt.isEmpty() ? … : opt.unwrap()`).
  Calling `.getValue()` on the second is a `TypeError`.
- Every `subscribe` / `catchupAndSubscribe` returns a `Terminable`: keep it and `terminate()` it on teardown, or
  the callback keeps firing after your view is gone.
- `pointerHub.catchupAndSubscribe({ onAdded, onRemoved })` follows structure (tracks under a unit, regions under
  a track); callbacks receive the `PointerField` — the box is `pointer.box`. `pointerHub.incoming()` is a
  snapshot, not reactive. Terminate outer subscriptions before inner ones.
- Adapter collections use `onAdd` / `onRemove` (and `onReorder` on indexed ones); pointer hubs use
  `onAdded` / `onRemoved`.
- `SampleLoader` has `subscribe()` only, and it calls back **synchronously** when the loader is already
  `"loaded"` or `"error"`. Read `loader.state` first and handle terminal states directly; terminating `sub`
  inside the synchronous callback hits `const sub` in its temporal dead zone. Error text is `state.reason`
  (not `state.error`); the optional `state.cause` is the thrown value
  (.d.ts: @opendaw/studio-adapters/dist/sample/SampleLoaderState.d.ts).
- The ordinary loader (`DefaultSampleLoader`) returns `Terminable.Empty` from that synchronous terminal call: there is
  nothing to terminate. It goes to `"error"` whenever its sample cannot be had — the provider's fetch rejects (a
  network or decode failure) and no stored copy loads — so a loaded project's sample, not only a recording, can end in
  `"error"` (upstream: packages/studio/core/src/samples/DefaultSampleLoader.ts, GlobalSampleLoaderManager.ts at the
  0.1.4 tag). The recording loader differs: it replays only `"loaded"` (recording.md).

```ts
const loader = project.sampleManager.getOrCreate(uuid);
const done = (s: SampleLoaderState) => s.type === "loaded" || s.type === "error";
if (done(loader.state)) finish(loader.state);
else {
  let subscribed = false;
  const sub = loader.subscribe(s => { if (done(s)) { finish(s); if (subscribed) sub.terminate(); } });
  subscribed = true;
}
```

## Adapters and traversal

- Entry: `project.rootBoxAdapter` — `.audioUnits` (indexed), `.audioBusses`, `.timeline`, `.grooves`, `.clips`.
  `project.timelineBoxAdapter`, `project.tempoMap`, `project.boxAdapters.adapterFor(box, AdapterClass)` /
  `.optAdapter(box)`. Adapters are cached per box.
- Master unit: `project.rootBoxAdapter.audioUnits.adapters().find(u => u.isOutput)` (its `.box` is typed).
- A unit's strip parameters: `unit.namedParameter.volume` / `.panning` / `.mute` / `.solo` (there is no
  `unit.volume`). Effects: `unit.audioEffects` / `unit.midiEffects` are `Option<IndexedBoxAdapterCollection>`;
  `unit.audioEffectsField` / `midiEffectsField` are `Option<Field>` — unwrap and pass to
  `project.api.insertEffect(field, factory, index?)`. Resolve the field outside `modify`.
- `unit.tracks` is `AudioUnitTracks`: `.values()` for the array (`.adapters()` does not exist), `.collection`
  for the collection API.
- `track.regions.adapters` is a `SortedSet`: call `.values()` first. `flatMap(t => t.regions.adapters)` does NOT
  flatten a SortedSet.

```ts
const allAudioRegions = (project: Project) =>
  project.rootBoxAdapter.audioUnits.adapters()
    .flatMap(unit => unit.tracks.values())
    .flatMap(track => [...track.regions.adapters.values()])
    .filter(region => region.isAudioRegion());          // typed AudioRegionBoxAdapter[]
```

- `adapter.box` is already typed (`AudioRegionBoxAdapter.box: AudioRegionBox`) — no casts. Adapters expose
  typed setters (`regionAdapter.position = p`); use them where they exist.

### The main adapters' wider surface

(.d.ts: @opendaw/studio-adapters/dist/RootBoxAdapter.d.ts, audio-unit/AudioUnitBoxAdapter.d.ts,
timeline/TrackBoxAdapter.d.ts, BoxAdaptersContext.d.ts, DeviceAdapter.d.ts; @opendaw/studio-core/dist/project/Project.d.ts)

- `rootBoxAdapter` also has `.groove` (the Global Shuffle, midi.md), `.modulators`, `.pianoMode`,
  `.midiOutputDevices` (`MIDIOutputBox[]`) and `.labeledAudioOutputs()`. `.timeline` carries the harmony:
  `.keyTrack.keyAt(ppqn)` → `Harmony.Key`, `.chordTrack.chordAt(ppqn)` → `Option<Harmony.Chord>`; the project key
  is stored in `timelineBox.keyTrack.root` / `.scale`.
- `AudioUnitBoxAdapter`, beyond its strip parameters and effect chains: `.input`, `.output` (its routing target),
  `.auxSends` (an `IndexedBoxAdapterCollection<AuxSendBoxAdapter>`; each send's `routingField` holds
  `AudioSendRouting.Pre` (the send taps the unit before its strip) or `.Post` (the strip's output, the schema
  default) — upstream crate: crates/engine/src/audio_unit/routing.rs at the 0.1.9 tag), `.isBus` /
  `.isInstrument` / `.isOutput`, `.label`, `.move(delta)` (mixer order), `.moveTrack(track, delta)`,
  `.deleteTrack(track)`, `.labeledAudioOutputs()`.
- **Solo** (`unit.namedParameter.solo`) is resolved by the engine over the whole routing graph. A soloed unit keeps
  everything it feeds audible, through its output and its sends, recursively, so it keeps its FX returns. A soloed bus
  keeps its feeders; its members (the units routed into it, at any depth) keep their FX returns as a soloed unit does,
  while a unit that only sends into the bus stays audible through it and loses its other FX returns, and a bus its own output feeds is silent too unless the soloed walk reaches it. Every other unit is silent in full, its Pre and Post sends and Sinks included. The output unit has
  no solo: its solo field counts for nothing. (upstream crate: crates/engine/src/audio_unit/mod.rs `update_solo` at the
  0.1.10 tag; measured, Sinks included:
  https://github.com/naomiaro/opendaw-test/blob/main/debug/2026-12-16-mixer-routing/note.md)
- `asCompositeCell()` → `Option<CompositeCell>` is on every `DeviceHost`: `None` for an audio unit; an
  effect-composite entry or an instrument-composite layer returns itself, with `cellKind`
  (`"audio-effect" | "instrument"`), `namedParameter` gain / pan / mute / solo, `siblings()` and
  `compositeDevice()`.
- `TrackBoxAdapter`: `.regions`, `.clips`, `.enabled` (a `BooleanField`), `.type` (`TrackType`), `.listIndex`,
  `.target` (the automation target's pointer), `.accepts(regionOrClip)`, `.valueAt(ppqn, fallback)`,
  `.catchupAndSubscribePath(observer)`. `.audioUnit` is the parent `AudioUnitBox` — a box, not an adapter
  (`.optAudioUnit` for an `Option`).
- `Project` also exposes `project.skeleton` (`ProjectSkeleton`: what `PresetDecoder.decode`,
  `TransferAudioUnits.transfer` and `AudioBusFactory.create` take), `project.parameterFieldAdapters`
  (automation.md) and `project.editing`.
- Every adapter is built with a `BoxAdaptersContext`: `boxGraph`, `boxAdapters`, `sampleManager`,
  `soundfontManager`, `rootBoxAdapter`, `timelineBoxAdapter`, `liveStreamReceiver`, `liveStreamBroadcaster`,
  `clipSequencing`, `parameterFieldAdapters`, `tempoMap`, `isMainThread`, `isAudioContext`.

## Collections

```ts
// BoxAdapterCollection<T> (unordered) and IndexedBoxAdapterCollection<T> (ordered)
collection.adapters();                                   // T[] (sorted by index when indexed)
collection.size(); collection.isEmpty();
collection.catchupAndSubscribe({ onAdd, onRemove });     // + onReorder on indexed collections
collection.subscribe({ onAdd, onRemove });               // future changes only
// IndexedBoxAdapterCollection only
collection.getAdapterByIndex(0);                         // Option<T>, not T
collection.move(adapter, delta);                         // reorder
```
Both subscribe methods return a `Subscription`: terminate it. (.d.ts: @opendaw/studio-adapters/dist/BoxAdapterCollection.d.ts,
IndexedBoxAdapterCollection.d.ts)

## Regions

- Type guards on the base region adapter: `isAudioRegion()`, `isNoteRegion()`, `isValueRegion()` — narrow
  without casts, prefer the positive guard. A visitor (`region.accept({ visitAudioRegionBoxAdapter, … })`)
  handles all three. For an adapter of unknown kind, `UnionAdapterTypes.isRegion(adapter)` /
  `.isLoopableRegion(adapter)` (`@opendaw/studio-adapters`) narrow to the region union (.d.ts:
  @opendaw/studio-adapters/dist/UnionAdapterTypes.d.ts).
- Overlapping regions on one track are not allowed (playback.md): copies of the project repair them.

## Devices

`Devices.isAudioEffect / isMidiEffect / isInstrument / isHost(adapter)` (`@opendaw/studio-adapters`) narrow
device adapters; prefer them to `instanceof` on the union.

## Time and PPQN

- `PPQN` (`@opendaw/lib-dsp`): `Quarter` = 960, `Bar` = 3840 in 4/4, `fromSignature(n, d)`,
  `secondsToPulses(s, bpm)` (float — round it), `pulsesToSeconds`.
- Tempo-aware conversion uses `project.tempoMap` (`ppqnToSeconds`, `secondsToPPQN`, `intervalToSeconds`,
  `intervalToPPQN`) — tempo automation makes `PPQN.*` with one bpm wrong (time-pitch.md).
- `signatureTrack.iterateAll()` yields sections; expand to bars instead of accumulating PPQN by hand.

## Labels as metadata

There is no annotation system, but every box's `label` participates in transactions and undo. A prefixed JSON
string stores app state with undo for free: `box.label.setValue("myapp:" + JSON.stringify(state))`.

## Imports and identifiers

- `AnimationFrame` → `@opendaw/lib-dom`; `PeaksPainter` → `@opendaw/lib-fusion`; `AudioData`, `PPQN`,
  `WavFile` → `@opendaw/lib-dsp`; `SampleMetaData`, `InstrumentFactories`, `AudioBusFactory` →
  `@opendaw/studio-adapters`; `Project`, `Workers`, `AudioWorklets`, `PeaksWriter` → `@opendaw/studio-core`;
  `Address` (a box or field address, the key of live streams) → `@opendaw/lib-box`; `LiveStreamReceiver` →
  `@opendaw/lib-fusion` (.d.ts: @opendaw/lib-box/dist/address.d.ts).
- `box.address.uuid` is `UUID.Bytes`, not a string: `UUID.toString(uuid)` for Map keys and React keys.
- Verify an import in `node_modules/@opendaw/<pkg>/dist/**/*.d.ts` before writing it; names move between
  releases. Read SDK internals in the upstream repo at the installed release's tag
  (`@opendaw/studio-sdk@<version>`), not on its main branch.
