import { Interpolation, type ppqn } from "@opendaw/lib-dsp";
import { TrackBox, ValueRegionBox } from "@opendaw/studio-boxes";
import { AudioUnitBoxAdapter, ValueRegionBoxAdapter } from "@opendaw/studio-adapters";
import type { Project } from "@opendaw/studio-core";
import { SONG_END, unitOf } from "./base";
import { exact, single, type BaseRefs, type Build, type ParityRow } from "./types";

const RAMP = "the strip ramps to a new gain within a few quanta";
/**
 * An automated strip aims its 240-frame ramp anew every quantum, so the ramp never snaps to its target and its 32-bit running
 * sum keeps a rounding rest of its own past (−112 dBFS at most measured, at five tempos)
 */
export const RAMP_ROUNDING = { db: -100, reason: "an automated gain ramp never lands, its 32-bit sum keeps the rounding of its past" };
const volumeOf = (project: Project, refs: BaseRefs) => project.boxAdapters.adapterFor(unitOf(project, refs), AudioUnitBoxAdapter).namedParameter.volume;

/** A volume lane over the whole song: down over the first 7680 pulses, then up */
export const addLane: Build = (project, refs) => {
  const { api, editing } = project;
  const volume = volumeOf(project, refs);
  const region = editing.modify(() => {
    const track = api.createAutomationTrack(unitOf(project, refs), volume.field);
    return api.createTrackRegion(track, 0 as ppqn, SONG_END as ppqn).unwrap("no automation region") as ValueRegionBox;
  }).unwrap("no automation lane");
  editing.append(() => {
    const events = project.boxAdapters.adapterFor(region, ValueRegionBoxAdapter).optCollection.unwrap("the region has no events");
    [[0, 0.7], [7680, 0.3], [SONG_END, 0.7]].forEach(([position, value]) =>
      events.createEvent({ position: position as ppqn, index: 0, value, interpolation: Interpolation.Linear }));
  });
};
const laneOf = (project: Project, refs: BaseRefs): TrackBox => {
  const [pointer] = unitOf(project, refs).volume.pointerHub.incoming();
  if (!(pointer?.box instanceof TrackBox)) throw new Error("the volume has no lane");
  return pointer.box;
};
const regionOf = (project: Project, refs: BaseRefs): ValueRegionBox => laneOf(project, refs).regions.pointerHub.incoming()[0].box as ValueRegionBox;

const row = (id: string, label: string, apply: Build, setup?: Build): ParityRow =>
  single("automation", "notes", id, label, apply, exact(RAMP, { tolerance: RAMP_ROUNDING }), setup);

export const AUTOMATION_ROWS: readonly ParityRow[] = [
  row("add-lane", "a volume lane added", addLane),
  row("move-event", "an event ahead of the playhead moved", (project, refs) => void project.editing.modify(() => {
    const events = project.boxAdapters.adapterFor(regionOf(project, refs), ValueRegionBoxAdapter).optCollection.unwrap("no events");
    events.events.asArray()[1].box.position.setValue(4320);
  }), addLane),
  row("delete-region", "the lane's region deleted", (project, refs) => void project.editing.modify(() => regionOf(project, refs).delete()), addLane),
  row("delete-lane", "the lane deleted", (project, refs) => void project.editing.modify(() => laneOf(project, refs).delete()), addLane),
];
