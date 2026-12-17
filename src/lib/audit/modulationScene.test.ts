import { describe, expect, it, vi } from "vitest";
import { asInstanceOf, Option, UUID, type Class } from "@opendaw/lib-std";
import { BoxEditing, EffectDeviceSchemaBox, type Box } from "@opendaw/lib-box";
import {
  AudioRegionBox, AudioUnitBox, LfoModulatorBox, MarkerBox, ModulationBox, StepsModulatorBox, TrackBox, ValueEventBox,
  ValueRegionBox, WerkstattDeviceBox, WerkstattParameterBox,
} from "@opendaw/studio-boxes";
import {
  BoxAdapters, ParameterFieldAdapters, PluginAudioEffectAdapter, SchemaParameters, ProjectSkeleton, RootBoxAdapter, TimelineBoxAdapter, VaryingTempoMap, type BoxAdaptersContext,
} from "@opendaw/studio-adapters";
import type { Project } from "@opendaw/studio-core";
// by path: the package index reaches for AudioWorkletNode, which Node does not have
import { ProjectApi } from "../../../node_modules/@opendaw/studio-core/dist/project/ProjectApi.js";
import { RegionOverlapResolver } from "../../../node_modules/@opendaw/studio-core/dist/ui/timeline/RegionOverlapResolver.js";
import { floatField } from "@/lib/deviceFields";
import { probeScript, PROBE_PARAM } from "./modulationProbeScripts";
import {
  applyModScene, buildRigUnits, probeParamOf, PROBE_KIND_OF, stemsConfig, WERKSTATT_PROBE_KEYS, type ModRig, type ModScene,
} from "./modulationScene";
import { PROBE_MAPPING } from "./modulationRows/model";

// The package index reaches for AudioWorkletNode: the module under test gets the factories from their own file
vi.mock("@opendaw/studio-core", async () => ({
  EffectFactories: (await import("../../../node_modules/@opendaw/studio-core/dist/EffectFactories.js")).EffectFactories,
}));

type Writable<T> = { -readonly [K in keyof T]: T[K] };

/**
 * A stand-in Project on a real skeleton (master Maximizer included) with the SDK's real adapters, `ProjectApi` and
 * overlap resolver: what `buildRigUnits` and `applyModScene` read. The Tapes get their capture from
 * `api.createInstrument`, so the real `RootBoxAdapter` can adapt them.
 */
function standInProject(): Project {
  const skeleton = ProjectSkeleton.empty({ createOutputMaximizer: true, createDefaultUser: false });
  const { boxGraph, mandatoryBoxes } = skeleton;
  // the source region's file adapter asks for a loader: one that never loads (nothing here plays)
  const sampleManager = {
    getOrCreate: () => ({ subscribe: () => ({ terminate: () => {} }), data: Option.None, peaks: Option.None, state: { type: "idle" } }),
  };
  const context = {
    boxGraph, sampleManager, parameterFieldAdapters: new ParameterFieldAdapters(), isMainThread: false, isAudioContext: false,
  } as unknown as Writable<BoxAdaptersContext>;
  context.boxAdapters = new BoxAdapters(context);
  context.timelineBoxAdapter = context.boxAdapters.adapterFor(mandatoryBoxes.timelineBox, TimelineBoxAdapter);
  // a Seconds region's adapter reads the tempo map, made as Project makes it
  context.tempoMap = new VaryingTempoMap(context.timelineBoxAdapter);
  context.rootBoxAdapter = context.boxAdapters.adapterFor(mandatoryBoxes.rootBox, RootBoxAdapter);
  const editing = new BoxEditing(boxGraph);
  const project = Object.assign(context, {
    editing, skeleton, rootBox: mandatoryBoxes.rootBox, timelineBox: mandatoryBoxes.timelineBox,
    userEditingManager: { audioUnit: { edit: () => {} } },
  }) as unknown as Writable<Pick<Project, "api" | "overlapResolver">>;
  project.api = new ProjectApi(project as unknown as Project);
  project.overlapResolver = new RegionOverlapResolver(editing, project.api, context.boxAdapters);
  return project as unknown as Project;
}

/**
 * The rig as `buildModulationRig` leaves it, with each compile replaced by what a compile writes: the headered code
 * and one `WerkstattParameterBox` labelled `p` holding the declaration's default (the parameter adapter reads its
 * mapping from the code).
 */
function rigFixture(): { project: Project; rig: ModRig } {
  const project = standInProject();
  const units = buildRigUnits(project, UUID.generate());
  const probeParams = {} as ModRig["probeParams"];
  for (const key of WERKSTATT_PROBE_KEYS) {
    const werkstatt = asInstanceOf(project.boxGraph.findBox(units.werkstatts[key]).unwrap(), WerkstattDeviceBox);
    const initial = { linear: 0.5, int: 0, bool: 0, exp: 100 }[PROBE_KIND_OF[key]];
    project.editing.modify(() => {
      werkstatt.code.setValue(`// @werkstatt js 1 0\n${probeScript(PROBE_KIND_OF[key])}`);
      WerkstattParameterBox.create(project.boxGraph, UUID.generate(), (box) => {
        box.owner.refer(werkstatt.parameters);
        box.label.setValue(PROBE_PARAM);
        box.index.setValue(0);
        box.value.setValue(initial);
        box.defaultValue.setValue(initial);
      });
    });
    probeParams[key] = probeParamOf(project.boxGraph, units.werkstatts[key]);
  }
  return { project, rig: { units: units.units, probeParams, stockParam: units.stockParam } };
}

const find = <T>(project: Project, uuid: UUID.Bytes, clazz: Class<T>): T =>
  asInstanceOf(project.boxGraph.findBox(uuid).unwrap(`no box ${UUID.toString(uuid)}`), clazz);

const pointsAt = (field: { targetAddress: Option<{ toString(): string }> }): string =>
  field.targetAddress.unwrap("the pointer points nowhere").toString();

const paramOf = (project: Project, rig: ModRig, key: keyof ModRig["probeParams"]): WerkstattParameterBox =>
  find(project, rig.probeParams[key], WerkstattParameterBox);

const BASE: ModScene = { probeBase: {}, modulators: [], assignments: [], bpm: 120 };

const eventsOfRegion = (region: ValueRegionBox): ValueEventBox[] => {
  const collection = region.events.targetVertex.unwrap("the region has no events").box;
  return (collection as unknown as { events: { pointerHub: { incoming(): { box: Box }[] } } }).events.pointerHub.incoming()
    .map((pointer) => asInstanceOf(pointer.box, ValueEventBox))
    .sort((a, b) => a.position.getValue() - b.position.getValue() || a.index.getValue() - b.index.getValue());
};

const regionsOf = (track: TrackBox): ValueRegionBox[] =>
  track.regions.pointerHub.incoming().map((pointer) => asInstanceOf(pointer.box, ValueRegionBox));

describe("PROBE_KIND_OF", () => {
  it("is the mapping the row model assumes for each probe", () => {
    expect(PROBE_MAPPING).toEqual(PROBE_KIND_OF);
  });
});

describe("buildRigUnits", () => {
  it("gives each of the six Tapes one constant source region and a probe, S a StereoTool", () => {
    const { project, rig } = rigFixture();
    expect(Object.keys(rig.units)).toEqual(["A", "B", "INT", "BOOL", "EXP", "S"]);
    for (const uuid of Object.values(rig.units)) {
      const unit = find(project, uuid, AudioUnitBox);
      const regions = unit.tracks.pointerHub.incoming()
        .flatMap((pointer) => asInstanceOf(pointer.box, TrackBox).regions.pointerHub.incoming())
        .map((pointer) => asInstanceOf(pointer.box, AudioRegionBox));
      expect(regions).toHaveLength(1);
      expect(regions[0].duration.getValue()).toBe(60);
    }
    expect(project.boxGraph.findBox(rig.stockParam).unwrap().name).toBe("StereoToolDeviceBox");
    expect(paramOf(project, rig, "EXP").label.getValue()).toBe(PROBE_PARAM);
  });

  it("refuses a probe whose compile left no parameter", () => {
    const project = standInProject();
    const units = buildRigUnits(project, UUID.generate());
    expect(() => probeParamOf(project.boxGraph, units.werkstatts.A)).toThrow(/0 parameter/);
  });
});

describe("applyModScene", () => {
  it("removes the master Maximizer", () => {
    const { project, rig } = rigFixture();
    applyModScene(project, rig, BASE);
    expect(() => applyModScene(project, rig, BASE)).toThrow(/Maximizer/);
  });

  it("creates two LFOs in their own transactions: indices 0 and 1, distinct labels", () => {
    const { project, rig } = rigFixture();
    const applied = applyModScene(project, rig, {
      ...BASE,
      modulators: [{ key: "one", kind: "lfo", settings: {} }, { key: "two", kind: "lfo", settings: {} }],
    });
    const one = find(project, applied.modulators.get("one")!, LfoModulatorBox);
    const two = find(project, applied.modulators.get("two")!, LfoModulatorBox);
    expect([one.index.getValue(), two.index.getValue()]).toEqual([0, 1]);
    expect(one.label.getValue()).not.toBe(two.label.getValue());
  });

  it("points an assignment to probe A at A's parameter value, with its depth", () => {
    const { project, rig } = rigFixture();
    const applied = applyModScene(project, rig, {
      ...BASE,
      modulators: [{ key: "lfo", kind: "lfo", settings: { rateSync: 6, shape: 1 }, bipolar: true, amount: 0.5 }],
      assignments: [{ from: "lfo", to: { probe: "A" }, depth: 0.3, key: "a" }],
    });
    const modulation = find(project, applied.assignments.get("a")!, ModulationBox);
    expect(pointsAt(modulation.target)).toBe(paramOf(project, rig, "A").value.address.toString());
    expect(modulation.depth.getValue()).toBe(Math.fround(0.3));
    const lfo = find(project, applied.modulators.get("lfo")!, LfoModulatorBox);
    expect(pointsAt(modulation.source)).toBe(lfo.assignments.address.toString());
    expect([lfo.rateSync.getValue(), lfo.shape.getValue(), lfo.bipolar.getValue(), lfo.amount.getValue()]).toEqual([6, 1, true, 0.5]);
  });

  it("points a depthOf assignment at the earlier assignment's depth", () => {
    const { project, rig } = rigFixture();
    const applied = applyModScene(project, rig, {
      ...BASE,
      modulators: [{ key: "lfo", kind: "lfo", settings: {} }, { key: "slow", kind: "lfo", settings: {} }],
      assignments: [
        { from: "lfo", to: { probe: "B" }, depth: 0.2, key: "b" },
        { from: "slow", to: { depthOf: "b" }, depth: 0.1, key: "d", enabled: false },
      ],
    });
    const depthMod = find(project, applied.assignments.get("d")!, ModulationBox);
    const target = find(project, applied.assignments.get("b")!, ModulationBox);
    expect(pointsAt(depthMod.target)).toBe(target.depth.address.toString());
    expect(depthMod.enabled.getValue()).toBe(false);
  });

  it("parents a depth lane's TrackBox under the modulator's tracks, its target the depth", () => {
    const { project, rig } = rigFixture();
    const applied = applyModScene(project, rig, {
      ...BASE,
      modulators: [{ key: "lfo", kind: "lfo", settings: {} }],
      assignments: [{ from: "lfo", to: { probe: "A" }, depth: 0.2, key: "a" }],
      lanes: [{ target: { depthOf: "a" }, points: [{ pulse: 0, value: 0.5 }, { pulse: 3840, value: 1, interpolation: "step" }] }],
    });
    const lfo = find(project, applied.modulators.get("lfo")!, LfoModulatorBox);
    const tracks = lfo.tracks.pointerHub.incoming().map((pointer) => asInstanceOf(pointer.box, TrackBox));
    expect(tracks).toHaveLength(1);
    const modulation = find(project, applied.assignments.get("a")!, ModulationBox);
    expect(pointsAt(tracks[0].target)).toBe(modulation.depth.address.toString());
    const [region] = regionsOf(tracks[0]);
    expect(eventsOfRegion(region).map((event) => [event.position.getValue(), event.value.getValue()])).toEqual([[0, 0.5], [3840, 1]]);
  });

  it("puts a probe lane under the probe's unit and a modulator lane under the modulator", () => {
    const { project, rig } = rigFixture();
    const applied = applyModScene(project, rig, {
      ...BASE,
      modulators: [{ key: "lfo", kind: "lfo", settings: {} }],
      lanes: [
        { target: { probe: "A" }, points: [{ pulse: 960, value: 0.25 }, { pulse: 1920, value: 0.75 }] },
        { target: { modulator: { key: "lfo", field: "rateAbsolute" } }, points: [{ pulse: 0, value: 0.1 }] },
      ],
    });
    const unitA = find(project, rig.units.A, AudioUnitBox);
    const lane = unitA.tracks.pointerHub.incoming().map((pointer) => asInstanceOf(pointer.box, TrackBox))
      .find((track) => track.target.targetAddress.mapOr((address) => address.toString(), "") === paramOf(project, rig, "A").value.address.toString());
    expect(lane).toBeDefined();
    // the seed the region was created with is gone: only the points remain
    expect(eventsOfRegion(regionsOf(lane!)[0]).map((event) => [event.position.getValue(), event.value.getValue()])).toEqual([[960, 0.25], [1920, 0.75]]);
    const lfo = find(project, applied.modulators.get("lfo")!, LfoModulatorBox);
    const [rateLane] = lfo.tracks.pointerHub.incoming().map((pointer) => asInstanceOf(pointer.box, TrackBox));
    expect(pointsAt(rateLane.target)).toBe(lfo.rateAbsolute.address.toString());
  });

  it("lets the schema's refusal of a modulator-parameter target throw, leaving no assignment", () => {
    const { project, rig } = rigFixture();
    expect(() => applyModScene(project, rig, {
      ...BASE,
      modulators: [{ key: "target", kind: "lfo", settings: {} }, { key: "driver", kind: "lfo", settings: {} }],
      assignments: [{ from: "driver", to: { modulatorParam: { key: "target", field: "rateAbsolute" } }, depth: 0.5 }],
    })).toThrow(/does not satisfy any of the allowed types/);
    const modulations = project.boxGraph.boxes().filter((box) => box instanceof ModulationBox);
    expect(modulations).toHaveLength(0);
  });

  it("rejects an unknown settings key, naming it", () => {
    const { project, rig } = rigFixture();
    expect(() => applyModScene(project, rig, {
      ...BASE, modulators: [{ key: "m", kind: "macro", settings: { rate: 3 } }],
    })).toThrow(/"rate"/);
  });

  it("writes steps and settings on a Steps modulator", () => {
    const { project, rig } = rigFixture();
    const applied = applyModScene(project, rig, {
      ...BASE, modulators: [{ key: "s", kind: "steps", settings: { count: 4, direction: 2 }, steps: [0, 0.25, 0.5, 1] }],
    });
    const steps = find(project, applied.modulators.get("s")!, StepsModulatorBox);
    expect(steps.count.getValue()).toBe(4);
    expect(steps.direction.getValue()).toBe(2);
    expect([0, 1, 2, 3].map((i) => steps.steps.getField(i).getValue())).toEqual([0, 0.25, 0.5, 1]);
  });

  it("writes unit base values through each probe's mapping, and the StereoTool volume", () => {
    const { project, rig } = rigFixture();
    applyModScene(project, rig, { ...BASE, probeBase: { A: 0.25, EXP: 0.5, INT: 1, S: 0.25 } });
    expect(paramOf(project, rig, "A").value.getValue()).toBe(0.25);
    expect(paramOf(project, rig, "EXP").value.getValue()).toBeCloseTo(100, 3);
    expect(paramOf(project, rig, "INT").value.getValue()).toBe(7);
    const stereoTool = project.boxGraph.findBox(rig.stockParam).unwrap();
    const knob = SchemaParameters.knob(project.boxAdapters.adapterFor(asInstanceOf(stereoTool, EffectDeviceSchemaBox), PluginAudioEffectAdapter).parameters, "volume");
    expect(floatField(stereoTool, "volume").getValue()).toBe(Math.fround(knob.valueMapping.y(0.25)));
    expect(floatField(stereoTool, "volume").getValue()).toBeLessThan(0);
  });

  it("sets bpm, the loop, markers and a tempo lane", () => {
    const { project, rig } = rigFixture();
    applyModScene(project, rig, {
      ...BASE, bpm: 240, loop: { from: 0, to: 7680 }, markers: [{ pulse: 0, repeat: 2 }, { pulse: 3840, repeat: 1 }],
      lanes: [{ target: { tempo: true }, points: [{ pulse: 0, value: 120 }, { pulse: 7680, value: 180 }] }],
    });
    const { timelineBox } = project;
    expect(timelineBox.bpm.getValue()).toBe(240);
    expect([timelineBox.loopArea.from.getValue(), timelineBox.loopArea.to.getValue(), timelineBox.loopArea.enabled.getValue()]).toEqual([0, 7680, true]);
    const markers = timelineBox.markerTrack.markers.pointerHub.incoming().map((pointer) => asInstanceOf(pointer.box, MarkerBox));
    expect(markers.map((marker) => [marker.position.getValue(), marker.plays.getValue()]).sort((a, b) => a[0] - b[0])).toEqual([[0, 2], [3840, 1]]);
    const tempo = project.timelineBoxAdapter.tempoTrackEvents.unwrap().events.asArray().map((event) => [event.position, event.value]);
    expect(tempo).toEqual([[0, 120], [7680, 180]]);
  });
});

describe("stemsConfig", () => {
  it("lists the stems in the order named", () => {
    const { rig } = rigFixture();
    const config = stemsConfig(rig, ["B", "A"]);
    expect(Object.keys(config.stems ?? {})).toEqual([UUID.toString(rig.units.B), UUID.toString(rig.units.A)]);
    expect(Object.values(config.stems ?? {})[0]).toMatchObject({ includeAudioEffects: true, includeSends: false, useInstrumentOutput: false });
  });

  it("refuses a probe named twice", () => {
    const { rig } = rigFixture();
    expect(() => stemsConfig(rig, ["A", "A"])).toThrow(/twice/);
  });
});
