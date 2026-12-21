/**
 * An edit the SDK's WarpMarkerGuard rejects rolls back whole: nothing stays, no undo step, nothing synced
 * (openDAW#642, fixed in 0.1.10; debug/2026-12-18-rejected-marker-edit-stays/note.md). These assertions measured the
 * defect on 0.1.9 and were inverted when the fix landed. The controls (an edit function that throws, a missing
 * mandatory pointer) roll back the same way.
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
  it("throws, and the rejected value is rolled back", async () => {
    const { project, region } = await build();
    const [, second] = markersOf(region);
    expect(() => project.editing.modify(() => second.position.setValue(102))).toThrow(/Warp markers at the same position 102/);
    expect(positionsOf(region)).toEqual(START);
    project.terminate();
  });

  it("has no undo step: undo takes back the edit before it", async () => {
    const { project, region } = await build();
    project.editing.modify(() => region.box.label.setValue("earlier edit"));
    const [, second] = markersOf(region);
    expect(() => project.editing.modify(() => second.position.setValue(102))).toThrow();
    expect(region.label).toBe("earlier edit");
    project.editing.undo();
    expect(region.label).toBe("");
    expect(positionsOf(region)).toEqual(START);
    expect(project.editing.canUndo()).toBe(false);
    project.terminate();
  });

  it("leaves the next edit of a marker in that region free", async () => {
    const { project, region } = await build();
    const [, second, , last] = markersOf(region);
    expect(() => project.editing.modify(() => second.position.setValue(102))).toThrow();
    project.editing.modify(() => last.position.setValue(BAR + 10));
    expect(positionsOf(region)).toEqual([0, 101, 102, BAR + 10]);
    project.terminate();
  });

  it("is never sent to a sync source", async () => {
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
    expect(values).toEqual(['"value":"later edit"']);
    sync.terminate();
    project.terminate();
  });

  it("is reached by RegionEditing.changeSpeed when two markers round onto one pulse, and rolls it back whole", async () => {
    const { project, region } = await build();
    expect(() => project.editing.modify(() => RegionEditing.changeSpeed(region, 2))).toThrow(/same position 51/);
    expect(positionsOf(region)).toEqual(START);
    expect(region.duration).toBe(BAR);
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
