/**
 * FLIPS WHEN FIXED: an edit the SDK's WarpMarkerGuard rejects stays in the project
 * (openDAW#642, debug/2026-12-18-rejected-marker-edit-stays/note.md). Asserts the defect as measured; when a release makes these
 * fail, invert them. The controls (an edit function that throws, a missing mandatory pointer) already roll back.
 */
import { describe, expect, it, vi } from "vitest";
import { asInstanceOf, isDefined, Option, Terminable, UUID } from "@opendaw/lib-std";
import { PPQN, TimeBase } from "@opendaw/lib-dsp";
import { SyncSource } from "@opendaw/lib-box";
import { AudioRegionBoxAdapter, ProjectSkeleton, RegionEditing, RegionOverlap, TrackBoxAdapter, TrackType } from "@opendaw/studio-adapters";
import { AudioFileBox, AudioRegionBox, AudioSignalsmithBox, TrackBox, ValueEventCollectionBox, WarpMarkerBox } from "@opendaw/studio-boxes";
import type { Project } from "@opendaw/studio-core";

// the Project module extends AudioWorkletNode at load, which Node does not have
if (!isDefined(Reflect.get(globalThis, "AudioWorkletNode"))) Reflect.set(globalThis, "AudioWorkletNode", class {});

const BAR = PPQN.Bar;
const START = [0, 101, 102, BAR];

const env = {
  sampleManager: {
    getOrCreate: (uuid: UUID.Bytes) => ({
      data: Option.None, peaks: Option.None, meta: Option.None, uuid, state: { type: "idle" }, invalidate() {}, subscribe: () => Terminable.Empty,
    }),
    record() {}, invalidate() {}, remove() {}, register: () => Terminable.Empty,
  },
};

/** One Signalsmith region per position, each a bar long with its own markers at START */
async function build(positions: readonly number[] = [0]) {
  vi.spyOn(console, "debug").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  // by path: the package index needs a browser
  const module = await import("../../node_modules/@opendaw/studio-core/dist/project/Project.js");
  const skeleton = ProjectSkeleton.empty({ createDefaultUser: true, createOutputMaximizer: false });
  const { boxGraph: graph, mandatoryBoxes: { primaryAudioUnitBox: unit } } = skeleton;
  graph.beginTransaction();
  const track = TrackBox.create(graph, UUID.generate(), (box) => {
    box.type.setValue(TrackType.Audio);
    box.tracks.refer(unit.tracks);
    box.target.refer(unit);
  });
  const file = AudioFileBox.create(graph, UUID.generate(), (box) => { box.fileName.setValue("x.wav"); box.endInSeconds.setValue(2); });
  for (const position of positions) {
    const mode = AudioSignalsmithBox.create(graph, UUID.generate());
    for (const at of START) {
      WarpMarkerBox.create(graph, UUID.generate(), (box) => { box.owner.refer(mode.warpMarkers); box.position.setValue(at); box.seconds.setValue(at / BAR * 2); });
    }
    const events = ValueEventCollectionBox.create(graph, UUID.generate());
    AudioRegionBox.create(graph, UUID.generate(), (box) => {
      box.regions.refer(track.regions);
      box.file.refer(file);
      box.events.refer(events.owners);
      box.playMode.refer(mode);
      box.timeBase.setValue(TimeBase.Musical);
      box.position.setValue(position);
      box.duration.setValue(BAR);
      box.loopDuration.setValue(BAR);
    });
  }
  graph.endTransaction();
  const project = module.Project.fromSkeleton(env as never, skeleton) as Project;
  const regions = project.boxAdapters.adapterFor(track, TrackBoxAdapter).regions.collection.asArray();
  return { project, track, region: asInstanceOf(regions[0], AudioRegionBoxAdapter) };
}

const markersOf = (region: AudioRegionBoxAdapter): WarpMarkerBox[] =>
  asInstanceOf(region.box.playMode.targetVertex.unwrap().box, AudioSignalsmithBox).warpMarkers.pointerHub.incoming()
    .map(({ box }) => asInstanceOf(box, WarpMarkerBox)).sort((a, b) => a.position.getValue() - b.position.getValue());
const positionsOf = (region: AudioRegionBoxAdapter) => markersOf(region).map((box) => box.position.getValue());

describe("an edit the warp marker guard rejects", () => {
  it("throws, and the rejected value stays in the project", async () => {
    const { project, region } = await build();
    const [, second] = markersOf(region);
    expect(() => project.editing.modify(() => second.position.setValue(102))).toThrow(/Warp markers at the same position 102/);
    expect(positionsOf(region)).toEqual([0, 102, 102, BAR]);
    project.terminate();
  });

  it("has no undo step: undo takes back the edit before it and leaves the rejected one", async () => {
    const { project, region } = await build();
    project.editing.modify(() => region.box.label.setValue("earlier edit"));
    const [, second] = markersOf(region);
    expect(() => project.editing.modify(() => second.position.setValue(102))).toThrow();
    project.editing.undo();
    expect(region.label).toBe("");
    expect(positionsOf(region)).toEqual([0, 102, 102, BAR]);
    expect(project.editing.canUndo()).toBe(false);
    project.terminate();
  });

  it("makes the next edit of any marker in that region throw too, a harmless one", async () => {
    const { project, region } = await build();
    const [, second, , last] = markersOf(region);
    expect(() => project.editing.modify(() => second.position.setValue(102))).toThrow();
    expect(() => project.editing.modify(() => last.position.setValue(BAR + 10))).toThrow(/same position 102/);
    project.terminate();
  });

  it("is cleared by moving or deleting one of the stacked pair", async () => {
    for (const repair of [(box: WarpMarkerBox) => box.position.setValue(101), (box: WarpMarkerBox) => box.delete()]) {
      const { project, region } = await build();
      const [, second, , last] = markersOf(region);
      expect(() => project.editing.modify(() => second.position.setValue(102))).toThrow();
      project.editing.modify(() => repair(second));
      project.editing.modify(() => last.position.setValue(BAR + 10));
      expect(new Set(positionsOf(region)).size).toBe(positionsOf(region).length);
      expect(positionsOf(region).at(-1)).toBe(BAR + 10);
      project.terminate();
    }
  });

  it("is not sent to a sync source until a later transaction ends", async () => {
    const { project, region } = await build();
    const sent: string[] = []; // serialised at once: the source empties its update list after sending
    const messenger = { send: (message: unknown) => { sent.push(JSON.stringify(message)); }, subscribe: () => Terminable.Empty, channel: () => messenger, terminate() {} };
    const sync = new SyncSource(project.boxGraph, messenger as never, false);
    const [, second] = markersOf(region);
    project.editing.modify(() => second.position.setValue(50));
    expect(sent).toHaveLength(1); // the control: an accepted edit is sent when it commits
    expect(() => project.editing.modify(() => second.position.setValue(102))).toThrow();
    expect(sent).toHaveLength(1);
    project.editing.modify(() => region.box.label.setValue("later edit"));
    expect(sent).toHaveLength(2);
    const values = (sent[1].match(/"value":("[^"]*"|-?\d+)/g) ?? []);
    expect(values).toEqual(['"value":102', '"value":"later edit"']);
    sync.terminate();
    project.terminate();
  });

  it("is reached by RegionEditing.changeSpeed when two markers round onto one pulse", async () => {
    const { project, region } = await build();
    expect(() => project.editing.modify(() => RegionEditing.changeSpeed(region, 2))).toThrow(/same position 51/);
    expect(positionsOf(region)).toEqual([0, 51, 51, BAR / 2]);
    expect(region.duration).toBe(BAR / 2);
    expect(project.editing.canUndo()).toBe(false);
    project.terminate();
  });
});

describe("controls: the other ways an edit fails roll back", () => {
  it("an edit function that throws", async () => {
    const { project, region } = await build();
    const [, second] = markersOf(region);
    expect(() => project.editing.modify(() => { second.position.setValue(50); throw new Error("mine"); })).toThrow("mine");
    expect(positionsOf(region)).toEqual(START);
    project.terminate();
  });

  it("a mandatory pointer left empty, found when the transaction ends", async () => {
    const { project, region } = await build();
    const [, second] = markersOf(region);
    let reachedEnd = false;
    expect(() => project.editing.modify(() => {
      second.position.setValue(50);
      WarpMarkerBox.create(project.boxGraph, UUID.generate(), (box) => box.position.setValue(7)); // no owner
      reachedEnd = true;
    })).toThrow(/mandatory|requires/i);
    expect(reachedEnd).toBe(true); // the edit function itself did not throw
    expect(positionsOf(region)).toEqual(START);
    project.terminate();
  });
});

describe("RegionEditing.changeSpeed into the next region (documented, docs/known-sdk-limitations.md)", () => {
  it("leaves an overlap, and a copy trims the slowed region to its old length", async () => {
    const { project, track, region } = await build([0, BAR]);
    project.editing.modify(() => RegionEditing.changeSpeed(region, 0.5));
    expect(region.duration).toBe(2 * BAR);
    expect(project.invalid()).toBe(true);
    const copied = asInstanceOf(project.copy().boxGraph.findBox(track.address.uuid).unwrap(), TrackBox);
    expect(RegionOverlap.sortedRegions(copied).map((box) => [box.position.getValue(), box.duration.getValue()])).toEqual([[0, BAR], [BAR, BAR]]);
    project.terminate();
  });
});
