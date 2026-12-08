// Behaviour the opendaw skill (plugins/opendaw/skills/opendaw) states, measured against the installed SDK in Node
// with a real box graph. Each describe names the claim; a failure here means the skill (and the repo's CLAUDE.md
// that says the same) is wrong for this SDK.
import { describe, expect, it } from "vitest";
import { Option, UUID } from "@opendaw/lib-std";
import { BoxEditing } from "@opendaw/lib-box";
import { Interpolation, PPQN } from "@opendaw/lib-dsp";
import { VelocityDeviceBox, AudioFileBox, AudioRegionBox, TrackBox, ValueEventCollectionBox, ValueRegionBox } from "@opendaw/studio-boxes";
import {
  AudioRegionBoxAdapter, VelocityDeviceBoxAdapter, AudioUnitFactory, BoxAdapters, InstrumentFactories, ParameterFieldAdapters, PresetDecoder,
  ProjectSkeleton, TrackType, ValueEventCollectionBoxAdapter, type BoxAdaptersContext,
} from "@opendaw/studio-adapters";
// studio-core's entry needs AudioWorkletNode; this module does not
import { InputLatency } from "../../node_modules/@opendaw/studio-core/dist/capture/InputLatency.js";
import { AudioUnitType } from "@opendaw/studio-enums";

function world() {
  const skeleton = ProjectSkeleton.empty({ createOutputMaximizer: false, createDefaultUser: false });
  const { boxGraph } = skeleton;
  const context = { boxGraph, parameterFieldAdapters: new ParameterFieldAdapters(), isMainThread: false } as unknown as {
    -readonly [K in keyof BoxAdaptersContext]: BoxAdaptersContext[K];
  };
  context.boxAdapters = new BoxAdapters(context as BoxAdaptersContext);
  // a region's file adapter asks for its loader; nothing here loads audio
  context.sampleManager = { getOrCreate: () => ({ state: { type: "idle" }, data: Option.None, peaks: Option.None,
    subscribe: () => ({ terminate: () => {} }) }) } as unknown as BoxAdaptersContext["sampleManager"];
  return { skeleton, boxGraph, context, editing: new BoxEditing(boxGraph) };
}

describe("editing.modify(fn, false) and editing.mark()", () => {
  it("unmarked writes stay pending and join the next marked step: one undo reverts all of them", () => {
    const { skeleton, editing } = world();
    const bpm = skeleton.mandatoryBoxes.timelineBox.bpm;
    const start = bpm.getValue();
    editing.modify(() => bpm.setValue(100), false);
    editing.modify(() => bpm.setValue(110), false);
    editing.modify(() => bpm.setValue(130));
    expect(bpm.getValue()).toBe(130);
    expect(editing.undo()).toBe(true);
    expect(bpm.getValue()).toBe(start);
  });

  it("mark() seals pending unmarked writes as a step of their own", () => {
    const { skeleton, editing } = world();
    const bpm = skeleton.mandatoryBoxes.timelineBox.bpm;
    editing.modify(() => bpm.setValue(100));
    editing.modify(() => bpm.setValue(101), false);
    editing.modify(() => bpm.setValue(102), false);
    editing.mark();
    expect(editing.undo()).toBe(true);
    expect(bpm.getValue()).toBe(100);
  });
});

describe("undo() with unmarked writes pending", () => {
  it("seals them as a step first, so one undo reverts only them", () => {
    const { skeleton, editing } = world();
    const bpm = skeleton.mandatoryBoxes.timelineBox.bpm;
    editing.modify(() => bpm.setValue(100));
    editing.modify(() => bpm.setValue(101), false);
    expect(editing.undo()).toBe(true);
    expect(bpm.getValue()).toBe(100);
  });
});

describe("InputLatency.resolve", () => {
  it("inherits at or below -2, doubles the output latency at -1, clamps other negatives to 0", () => {
    expect(InputLatency.resolve(-2, 0.01, 0.03)).toBe(0.01);
    expect(InputLatency.resolve(-5, 0.01, 0.03)).toBe(0.01);
    expect(InputLatency.resolve(-1, 0.01, 0.03)).toBe(0.03);
    expect(InputLatency.resolve(-0.5, 0.01, 0.03)).toBe(0);
    expect(InputLatency.resolve(0, 0.01, 0.03)).toBe(0);
    expect(InputLatency.resolve(0.004, 0.01, 0.03)).toBe(0.004);
  });
});

describe("AudioRegionBoxAdapter setters", () => {
  function region() {
    const w = world();
    const box = w.editing.modify(() => {
      const unit = AudioUnitFactory.create(w.skeleton, AudioUnitType.Instrument, Option.None);
      InstrumentFactories.Tape.create(w.boxGraph, unit.input, "Tape", InstrumentFactories.Tape.defaultIcon);
      const track = TrackBox.create(w.boxGraph, UUID.generate(), b => { b.tracks.refer(unit.tracks); b.target.refer(unit); b.type.setValue(TrackType.Audio); });
      const file = AudioFileBox.create(w.boxGraph, UUID.generate(), b => { b.endInSeconds.setValue(8); });
      const events = ValueEventCollectionBox.create(w.boxGraph, UUID.generate());
      return AudioRegionBox.create(w.boxGraph, UUID.generate(), b => {
        b.regions.refer(track.regions); b.file.refer(file); b.events.refer(events.owners);
        b.position.setValue(0); b.duration.setValue(PPQN.Bar); b.loopDuration.setValue(PPQN.Bar);
      });
    }).unwrap();
    const adapter = w.context.boxAdapters.adapterFor(box, AudioRegionBoxAdapter);
    return { ...w, box, adapter };
  }

  it("duration= scales fades that no longer fit; loopOffset= wraps modulo loopDuration", () => {
    const { editing, adapter } = region();
    editing.modify(() => { adapter.fading.inField.setValue(PPQN.Quarter * 2); adapter.fading.outField.setValue(PPQN.Quarter * 2); });
    editing.modify(() => { adapter.duration = PPQN.Quarter * 2; });
    expect(adapter.fading.in + adapter.fading.out).toBeCloseTo(PPQN.Quarter * 2, 3);
    expect(adapter.fading.in).toBeCloseTo(PPQN.Quarter, 3);
    editing.modify(() => { adapter.loopOffset = PPQN.Bar + PPQN.Quarter; });
    expect(adapter.loopOffset).toBe(PPQN.Quarter);
  });

  it("consolidate() changes nothing on an audio region", () => {
    const { editing, adapter, boxGraph } = region();
    const before = boxGraph.boxes().length;
    const snapshot = [adapter.position, adapter.duration, adapter.loopOffset, adapter.loopDuration];
    editing.modify(() => adapter.consolidate());
    expect(boxGraph.boxes().length).toBe(before);
    expect([adapter.position, adapter.duration, adapter.loopOffset, adapter.loopDuration]).toEqual(snapshot);
  });
});

describe("value events hold unit values", () => {
  it("valueAt returns the unit value written by createEvent", () => {
    const w = world();
    const collection = w.editing.modify(() => {
      const unit = AudioUnitFactory.create(w.skeleton, AudioUnitType.Instrument, Option.None);
      const track = TrackBox.create(w.boxGraph, UUID.generate(), b => { b.tracks.refer(unit.tracks); b.target.refer(unit.volume); b.type.setValue(TrackType.Value); });
      const c = ValueEventCollectionBox.create(w.boxGraph, UUID.generate());
      ValueRegionBox.create(w.boxGraph, UUID.generate(), r => { r.regions.refer(track.regions); r.events.refer(c.owners); r.duration.setValue(PPQN.Bar); r.loopDuration.setValue(PPQN.Bar); });
      return c;
    }).unwrap();
    const adapter = w.context.boxAdapters.adapterFor(collection, ValueEventCollectionBoxAdapter);
    w.editing.modify(() => {
      adapter.createEvent({ position: 0, index: 0, value: 0.25, interpolation: Interpolation.Linear });
      adapter.createEvent({ position: PPQN.Quarter, index: 0, value: 0.75, interpolation: Interpolation.None });
    });
    expect(adapter.valueAt(0, -1)).toBeCloseTo(0.25, 6);
    expect(adapter.valueAt(PPQN.Quarter / 2, -1)).toBeCloseTo(0.5, 6);
  });
});

describe("PresetDecoder.decode with a bad header", () => {
  it("returns no units and creates nothing", () => {
    const { skeleton, boxGraph, editing } = world();
    const before = boxGraph.boxes().length;
    const units = editing.modify(() => PresetDecoder.decode(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]).buffer, skeleton)).unwrap();
    expect(units.length).toBe(0);
    expect(boxGraph.boxes().length).toBe(before);
  });
});

describe("a parameter write notifies the write registry", () => {
  it("setValue of a new value notifies once; writing the value already held notifies nothing", () => {
    const w = world();
    const device = w.editing.modify(() => {
      const unit = AudioUnitFactory.create(w.skeleton, AudioUnitType.Instrument, Option.None);
      return VelocityDeviceBox.create(w.boxGraph, UUID.generate(), b => { b.label.setValue("Velocity"); b.index.setValue(0); b.host.refer(unit.midiEffects); });
    }).unwrap();
    const adapter = new VelocityDeviceBoxAdapter(w.context as BoxAdaptersContext, device);
    const parameter = adapter.namedParameter.magnetStrength;
    let writes = 0;
    const sub = w.context.parameterFieldAdapters.subscribeWrites(() => { writes++; });
    const held = parameter.getValue();
    w.editing.modify(() => parameter.setValue(held));
    expect(writes).toBe(0);
    w.editing.modify(() => parameter.setValue(held === 0.5 ? 0.25 : 0.5));
    expect(writes).toBe(1);
    sub.terminate();
  });
});

describe("AnimationFrame skips a frame less than 16 ms after the last one it ran", () => {
  it("a fake frame driver must step at least 16 ms", async () => {
    const { AnimationFrame } = await import("@opendaw/lib-dom");
    let pending: ((t: number) => void) | null = null;
    const owner = { requestAnimationFrame: (cb: (t: number) => void) => { pending = cb; return 1; }, cancelAnimationFrame: () => { pending = null; } };
    let runs = 0;
    const sub = AnimationFrame.add(() => { runs++; });
    AnimationFrame.start(owner as unknown as Window);
    const tick = (t: number) => { const cb = pending; pending = null; cb?.(t); };
    tick(10_000);
    const afterFirst = runs;
    tick(10_010); // 10 ms later: skipped
    expect(runs).toBe(afterFirst);
    tick(10_016); // 16 ms after the last run: runs
    expect(runs).toBe(afterFirst + 1);
    sub.terminate();
    AnimationFrame.stop();
  });
});
