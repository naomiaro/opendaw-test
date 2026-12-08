import { describe, expect, it } from "vitest";
import { UUID } from "@opendaw/lib-std";
import { BoxEditing } from "@opendaw/lib-box";
import { Interpolation } from "@opendaw/lib-dsp";
import { TrackBox, ValueEventBox, ValueEventCollectionBox, ValueRegionBox } from "@opendaw/studio-boxes";
import { Option } from "@opendaw/lib-std";
import { AudioUnitType } from "@opendaw/studio-enums";
import { AudioUnitFactory, TrackType, BoxAdapters, ParameterFieldAdapters, ProjectSkeleton, ValueEventCollectionBoxAdapter, type BoxAdaptersContext } from "@opendaw/studio-adapters";

// An adapter's event collection lists a new event only once its transaction commits, even one made through
// the adapter's own createEvent; the collection box's pointerHub has it at once. So a clear-then-repopulate
// inside one transaction misses events created in it.
describe("a value event created inside a transaction", () => {
  it("is in the collection box's pointerHub at once, and in the adapter's events only after the commit", () => {
    const skeleton = ProjectSkeleton.empty({ createOutputMaximizer: false, createDefaultUser: false });
    const { boxGraph } = skeleton;
    const context = { boxGraph, parameterFieldAdapters: new ParameterFieldAdapters(), isMainThread: false } as any;
    context.boxAdapters = new BoxAdapters(context as BoxAdaptersContext);
    const editing = new BoxEditing(boxGraph);
    const col = editing.modify(() => {
      const unit = AudioUnitFactory.create(skeleton, AudioUnitType.Instrument, Option.None);
      const track = TrackBox.create(boxGraph, UUID.generate(), b => { b.tracks.refer(unit.tracks); b.target.refer(unit.volume); b.type.setValue(TrackType.Value); });
      const c = ValueEventCollectionBox.create(boxGraph, UUID.generate());
      ValueRegionBox.create(boxGraph, UUID.generate(), r => { r.regions.refer(track.regions); r.events.refer(c.owners); r.duration.setValue(3840); r.loopDuration.setValue(3840); });
      return c;
    }).unwrap();
    const adapter = context.boxAdapters.adapterFor(col, ValueEventCollectionBoxAdapter) as ValueEventCollectionBoxAdapter;
    let insideAfterCreate = -1, insideRaw = -1, insideViaAdapter = -1;
    editing.modify(() => {
      ValueEventBox.create(boxGraph, UUID.generate(), b => { b.events.refer(col.events); b.position.setValue(0); b.value.setValue(0.5); });
      insideAfterCreate = adapter.events.asArray().length;
      insideRaw = col.events.pointerHub.size();
      adapter.createEvent({ position: 960, index: 0, value: 1, interpolation: Interpolation.Linear });
      insideViaAdapter = adapter.events.asArray().length;
    });
    const after = adapter.events.asArray().length;
    expect(insideAfterCreate).toBe(0);
    expect(insideRaw).toBe(1);
    expect(insideViaAdapter).toBe(0);
    expect(after).toBe(2);
  });
});
