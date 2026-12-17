import { describe, expect, it } from "vitest";
import { Option, UUID } from "@opendaw/lib-std";
import { BoxEditing } from "@opendaw/lib-box";
import { PPQN } from "@opendaw/lib-dsp";
import { AudioFileBox, AudioRegionBox, TrackBox } from "@opendaw/studio-boxes";
import { AudioUnitFactory, ProjectSkeleton, TrackType } from "@opendaw/studio-adapters";
import { AudioUnitType } from "@opendaw/studio-enums";
import type { Project } from "@opendaw/studio-core";
import { transact, type Graph } from "@/lib/testing/boxGraphFixtures";
import { placeSource, placeSourceRegion } from "./placeSource";

/** An empty skeleton with two instrument units, each with one audio track, and the copy surface placeSource reads */
function fixture() {
  const skeleton = ProjectSkeleton.empty({ createOutputMaximizer: false, createDefaultUser: false });
  const boxGraph = skeleton.boxGraph as Graph;
  const tracks = [0, 1].map(() => transact(boxGraph, () => {
    const unit = AudioUnitFactory.create(skeleton, AudioUnitType.Instrument, Option.None);
    return TrackBox.create(boxGraph, UUID.generate(), (box) => {
      box.type.setValue(TrackType.Audio);
      box.index.setValue(0);
      box.tracks.refer(unit.tracks);
      box.target.refer(unit);
    });
  }));
  const editing = new BoxEditing(boxGraph);
  const copy = { boxGraph, editing, timelineBox: skeleton.mandatoryBoxes.timelineBox } as unknown as Project;
  const regions = () => boxGraph.boxes().filter((box): box is AudioRegionBox => box instanceof AudioRegionBox);
  const files = () => boxGraph.boxes().filter((box): box is AudioFileBox => box instanceof AudioFileBox);
  return { skeleton, boxGraph, tracks, copy, regions, files };
}

const SIGNAL = { key: "tone", seconds: 1.5 };

describe("placeSource", () => {
  it("sets the bpm and places one region from 0 for the signal's length, looping over all of it", () => {
    const { skeleton, tracks, copy, regions, files } = fixture();
    const sample = UUID.generate();
    placeSource(copy, tracks[0].address.uuid, sample, SIGNAL, 97);
    expect(skeleton.mandatoryBoxes.timelineBox.bpm.getValue()).toBe(97);
    const [region] = regions();
    expect(regions().length).toBe(1);
    const duration = Math.round(PPQN.secondsToPulses(SIGNAL.seconds, 97));
    expect(duration).toBe(2328);
    expect(region.position.getValue()).toBe(0);
    expect(region.duration.getValue()).toBe(duration);
    expect(region.loopOffset.getValue()).toBe(0);
    expect(region.loopDuration.getValue()).toBe(duration);
    expect(region.label.getValue()).toBe("tone");
    expect(region.regions.targetVertex.unwrap().box).toBe(tracks[0]);
    const [file] = files();
    expect(UUID.toString(file.address.uuid)).toBe(UUID.toString(sample));
    expect(region.file.targetVertex.unwrap().box).toBe(file);
    expect(file.endInSeconds.getValue()).toBe(1.5);
  });

  it("throws when the track is not on the copy", () => {
    const { copy } = fixture();
    expect(() => placeSource(copy, UUID.generate(), UUID.generate(), SIGNAL, 120)).toThrow("the Tape's track is not on the copy");
  });
});

describe("placeSourceRegion", () => {
  it("reuses one AudioFileBox for the same sample uuid on two tracks", () => {
    const { boxGraph, tracks, regions, files } = fixture();
    const sample = UUID.generate();
    transact(boxGraph, () => tracks.forEach((track) => placeSourceRegion(boxGraph, track, sample, SIGNAL, 120)));
    expect(regions().length).toBe(2);
    expect(files().length).toBe(1);
    for (const region of regions()) expect(region.file.targetVertex.unwrap().box).toBe(files()[0]);
  });

  it("creates a file per distinct sample uuid", () => {
    const { boxGraph, tracks, files } = fixture();
    transact(boxGraph, () => tracks.forEach((track) => placeSourceRegion(boxGraph, track, UUID.generate(), SIGNAL, 120)));
    expect(files().length).toBe(2);
  });
});
