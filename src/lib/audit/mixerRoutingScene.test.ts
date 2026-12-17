import { describe, expect, it, vi } from "vitest";
import { asInstanceOf, Option, UUID } from "@opendaw/lib-std";
import { BoxEditing } from "@opendaw/lib-box";
import { AudioBusBox, AudioRegionBox, AudioUnitBox, AuxSendBox, TrackBox } from "@opendaw/studio-boxes";
import { AudioUnitFactory, ProjectSkeleton, TrackType } from "@opendaw/studio-adapters";
import { AudioSendRouting, AudioUnitType } from "@opendaw/studio-enums";
import type { Project } from "@opendaw/studio-core";
import { transact } from "@/lib/testing/boxGraphFixtures";
import { applyScene, buildScene, type LiveRig, type SceneSpec, type UnitKey } from "./mixerRoutingScene";

// The package index reaches for AudioWorkletNode, which Node does not have: the module under test gets the factories
// from their own file instead (vi.mock is hoisted above the imports)
vi.mock("@opendaw/studio-core", async () => ({
  EffectFactories: (await import("../../../node_modules/@opendaw/studio-core/dist/EffectFactories.js")).EffectFactories,
}));

const KEYS: readonly UnitKey[] = ["A", "B", "C"];

/** An empty skeleton with three instrument units, each with one audio track: what `buildLiveRig`'s Tapes give */
function sceneFixture() {
  const skeleton = ProjectSkeleton.empty({ createOutputMaximizer: false, createDefaultUser: false });
  const { boxGraph } = skeleton;
  const units = {} as Record<UnitKey, UUID.Bytes>;
  const tracks = {} as Record<UnitKey, UUID.Bytes>;
  for (const key of KEYS) {
    transact(boxGraph, () => {
      const unit = AudioUnitFactory.create(skeleton, AudioUnitType.Instrument, Option.None);
      const track = TrackBox.create(boxGraph, UUID.generate(), (box) => {
        box.type.setValue(TrackType.Audio);
        box.index.setValue(0);
        box.tracks.refer(unit.tracks);
        box.target.refer(unit);
      });
      units[key] = unit.address.uuid;
      tracks[key] = track.address.uuid;
    });
  }
  const rig: LiveRig = { units, tracks, latencyCode: new Map() };
  const target = { boxGraph, skeleton, editing: new BoxEditing(boxGraph) };
  const unit = (key: UnitKey): AudioUnitBox =>
    asInstanceOf(boxGraph.findBox(units[key]).unwrap(`no unit ${key}`), AudioUnitBox);
  return { skeleton, boxGraph, rig, target, unit };
}

const SOURCES: ReadonlyMap<string, UUID.Bytes> = new Map([["tone", UUID.generate()], ["noise", UUID.generate()]]);

/** The address a pointer field points at, as a string */
const pointsAt = (field: { targetAddress: Option<{ toString(): string }> }): string =>
  field.targetAddress.unwrap("the pointer points nowhere").toString();

describe("applyScene", () => {
  it("routes A into a bus and gives B a default send into an aux, routing never written", () => {
    const { target, rig, unit, boxGraph } = sceneFixture();
    const spec: SceneSpec = {
      regions: { A: "tone", B: "tone" },
      buses: [{ key: "g", kind: "bus" }, { key: "fx", kind: "aux" }],
      routes: { A: "g" },
      sends: [{ from: "B", to: "fx" }],
    };
    const { buses } = applyScene(target, rig, spec, SOURCES, 1);
    const g = asInstanceOf(boxGraph.findBox(buses.get("g")!.bus).unwrap(), AudioBusBox);
    const fx = asInstanceOf(boxGraph.findBox(buses.get("fx")!.bus).unwrap(), AudioBusBox);
    expect(pointsAt(unit("A").output)).toBe(g.input.address.toString());
    const sends = unit("B").auxSends.pointerHub.incoming().map((pointer) => asInstanceOf(pointer.box, AuxSendBox));
    expect(sends).toHaveLength(1);
    expect(sends[0].routing.getValue()).toBe(AudioSendRouting.Post);
    expect(sends[0].sendGain.getValue()).toBe(0);
    expect(pointsAt(sends[0].targetBus)).toBe(fx.input.address.toString());
    // B keeps its own output to the master: a send adds a path, it does not reroute
    expect(pointsAt(unit("B").output)).not.toBe(fx.input.address.toString());
  });

  it("writes Pre when the spec asks for it", () => {
    const { target, rig, unit } = sceneFixture();
    applyScene(target, rig, {
      regions: { B: "tone" }, buses: [{ key: "fx", kind: "aux" }], sends: [{ from: "B", to: "fx", routing: "pre", gainDb: -6 }],
    }, SOURCES, 1);
    const [send] = unit("B").auxSends.pointerHub.incoming().map((pointer) => asInstanceOf(pointer.box, AuxSendBox));
    expect(send.routing.getValue()).toBe(AudioSendRouting.Pre);
    expect(send.sendGain.getValue()).toBe(-6);
  });

  it("writes the master strip on the output unit, and a unit's strip on its unit", () => {
    const { target, rig, unit, skeleton } = sceneFixture();
    applyScene(target, rig, {
      regions: { A: "tone" }, strips: { master: { volumeDb: -6 }, A: { panning: 1, mute: true, solo: true } },
    }, SOURCES, 1);
    expect(skeleton.mandatoryBoxes.primaryAudioUnitBox.volume.getValue()).toBe(-6);
    expect(unit("A").panning.getValue()).toBe(1);
    expect(unit("A").mute.getValue()).toBe(true);
    expect(unit("A").solo.getValue()).toBe(true);
  });

  it("reads a fractional volume back through its 32-bit field, and throws on a strip value that does not read back", () => {
    const { target, rig, unit } = sceneFixture();
    applyScene(target, rig, { regions: { A: "tone" }, strips: { A: { volumeDb: -6.1 } } }, SOURCES, 1);
    expect(unit("A").volume.getValue()).toBe(Math.fround(-6.1));
    const second = sceneFixture();
    expect(() => applyScene(second.target, second.rig, { regions: { A: "tone" }, strips: { A: { volumeDb: NaN } } }, SOURCES, 1))
      .toThrow(/the strip of A: volume reads/);
  });

  it("routes a nested bus's unit into the outer bus", () => {
    const { target, rig, unit, boxGraph } = sceneFixture();
    const { buses } = applyScene(target, rig, {
      regions: { A: "tone" },
      buses: [{ key: "inner", kind: "bus", into: "outer" }, { key: "outer", kind: "bus" }],
      routes: { A: "inner" },
    }, SOURCES, 1);
    const inner = buses.get("inner")!;
    const outer = asInstanceOf(boxGraph.findBox(buses.get("outer")!.bus).unwrap(), AudioBusBox);
    const innerUnit = asInstanceOf(boxGraph.findBox(inner.unit).unwrap(), AudioUnitBox);
    expect(pointsAt(innerUnit.output)).toBe(outer.input.address.toString());
    const innerBus = asInstanceOf(boxGraph.findBox(inner.bus).unwrap(), AudioBusBox);
    expect(pointsAt(unit("A").output)).toBe(innerBus.input.address.toString());
  });

  it("places one region per unit that names a signal, sharing one file per sample", () => {
    const { target, rig, boxGraph } = sceneFixture();
    applyScene(target, rig, { regions: { A: "tone", B: "tone", C: "noise" } }, SOURCES, 2);
    const regionsOf = (key: UnitKey) => asInstanceOf(boxGraph.findBox(rig.tracks[key]).unwrap(), TrackBox)
      .regions.pointerHub.incoming().map((pointer) => asInstanceOf(pointer.box, AudioRegionBox));
    for (const key of KEYS) expect(regionsOf(key)).toHaveLength(1);
    expect(pointsAt(regionsOf("A")[0].file)).toBe(pointsAt(regionsOf("B")[0].file));
    expect(regionsOf("A")[0].duration.getValue()).toBeGreaterThan(0);
  });

  it("leaves a unit without a region silent (no region)", () => {
    const { target, rig, boxGraph } = sceneFixture();
    applyScene(target, rig, { regions: { A: "tone" } }, SOURCES, 1);
    const track = asInstanceOf(boxGraph.findBox(rig.tracks.B).unwrap(), TrackBox);
    expect(track.regions.pointerHub.incoming()).toHaveLength(0);
  });

  it.each<[string, SceneSpec, RegExp]>([
    ["an unknown route target", { regions: { A: "tone" }, routes: { A: "nowhere" } }, /names bus "nowhere".*does not declare/],
    ["an unknown send target", { regions: { A: "tone" }, sends: [{ from: "A", to: "nowhere" }] }, /send from A names bus "nowhere"/],
    ["an unknown strip key", { regions: { A: "tone" }, strips: { nowhere: { mute: true } } }, /strip names bus "nowhere"/],
    ["an unknown into", { regions: { A: "tone" }, buses: [{ key: "g", kind: "bus", into: "nowhere" }] }, /bus g's into names bus "nowhere"/],
    ["an unknown signal", { regions: { A: "silence" } }, /signal "silence", which has no source/],
    ["a duplicate bus key", { regions: { A: "tone" }, buses: [{ key: "g", kind: "bus" }, { key: "g", kind: "aux" }] }, /"g" is declared twice/],
    ["a bus key shadowing a unit", { regions: { A: "tone" }, buses: [{ key: "A", kind: "bus" }] }, /"A" is reserved/],
    ["a bus with an into and a route", {
      regions: { A: "tone" }, buses: [{ key: "g", kind: "bus", into: "h" }, { key: "h", kind: "bus" }], routes: { g: "master" },
    }, /bus g has both an into and a route/],
  ])("throws on %s, before any bus is created", (_, spec, message) => {
    const { target, rig, boxGraph } = sceneFixture();
    const busCount = (): number => boxGraph.boxes().filter((box) => box instanceof AudioBusBox).length;
    const before = busCount();
    expect(() => applyScene(target, rig, spec, SOURCES, 1)).toThrow(message);
    expect(busCount()).toBe(before);
  });
});

describe("buildScene", () => {
  it("throws on a copy whose master carries no Maximizer, before applying anything", () => {
    const master = { isOutput: true, audioEffects: Option.wrap({ adapters: () => [] }) };
    const copy = {
      rootBoxAdapter: { audioUnits: { adapters: () => [master] } },
      editing: { modify: (fn: () => unknown) => Option.wrap(fn()) },
    } as unknown as Project;
    const rig: LiveRig = { units: { A: UUID.generate(), B: UUID.generate(), C: UUID.generate() },
      tracks: { A: UUID.generate(), B: UUID.generate(), C: UUID.generate() }, latencyCode: new Map() };
    expect(() => buildScene(copy, rig, { regions: {} }, SOURCES, 1)).toThrow(/Maximizer/);
  });
});
