import { AudioRegionBox, TrackBox } from "@opendaw/studio-boxes";
import { addAudioRegion, find, REGION_SPLIT, SAMPLE_PULSES } from "./base";
import { exact, single, type Build, type ParityRow } from "./types";

const VOICE = "a region's voice fades over a few milliseconds where its content jumps";
export const region = (index: 0 | 1, edit: (box: AudioRegionBox) => void): Build => (project, refs) =>
  void project.editing.modify(() => edit(find(project, refs.regions[index], AudioRegionBox)));
export const place = (position: number, duration?: number) => (box: AudioRegionBox): void => {
  box.position.setValue(position);
  if (duration !== undefined) box.duration.setValue(duration);
};
/** The start moved later, the content staying where it was on the timeline */
const trimStart = (by: number) => (box: AudioRegionBox): void => {
  box.position.setValue(box.position.getValue() + by);
  box.duration.setValue(box.duration.getValue() - by);
  box.loopOffset.setValue(box.loopOffset.getValue() + by);
};
/** The first region cut at `CUT`, its second half a region of its own with the content running on */
export const CUT = 4320;
export const split = (gainDb: number): Build => (project, refs) => void project.editing.modify(() => {
  const first = find(project, refs.regions[0], AudioRegionBox);
  first.duration.setValue(CUT);
  const sample = first.file.targetVertex.unwrap("the region has no file").address.uuid;
  const half = addAudioRegion(project, find(project, refs.track, TrackBox), sample, CUT, REGION_SPLIT - CUT);
  half.loopOffset.setValue(CUT);
  half.gain.setValue(gainDb);
});
/** Where a sounding region reads its sample is edited, and the engine reads on from the old place */
export const LATE_SOURCE_POSITION = { note: "debug/2026-12-22-live-source-position-edit/note.md", live: "ignores the edit" } as const;
/** No whole number of bursts, so an onset in the old place cannot pass for the new one */
const WAVEFORM_OFFSET = 0.6;
export const setWaveformOffset = region(0, (box) => box.waveformOffset.setValue(WAVEFORM_OFFSET));
const row = (id: string, label: string, apply: Build, setup?: Build): ParityRow =>
  single("regions", "audio", id, label, apply, exact(VOICE), setup);

export const REGION_ROWS: readonly ParityRow[] = [
  row("add", "a region with a sample new to the project added in a gap", (project, refs) =>
    void project.editing.modify(() => addAudioRegion(project, find(project, refs.track, TrackBox), refs.spareSample, CUT, REGION_SPLIT - CUT)),
    region(0, (box) => box.duration.setValue(CUT))),
  row("delete", "the sounding region deleted", region(0, (box) => box.delete())),
  row("move-sounding", "the sounding region moved 480 later", region(0, place(480)), region(0, (box) => box.duration.setValue(REGION_SPLIT - 480))),
  row("move-ahead", "a region ahead moved 480 later", region(1, place(REGION_SPLIT + 480))),
  row("move-onto-playhead", "a region moved from ahead onto the playhead", region(1, place(1440)), region(0, (box) => box.duration.setValue(480))),
  row("trim-start", "the sounding region's start trimmed past the playhead", region(0, trimStart(CUT))),
  row("trim-end", "the sounding region's end trimmed", region(0, (box) => box.duration.setValue(CUT))),
  single("regions", "audio", "split", "the sounding region split, nothing else changed", split(0), exact(VOICE, {
    inaudibleTwin: "regions-split-gain",
    tolerance: { db: -140, reason: "the second half reckons its read position from its own start, the last bit of a 32-bit sample" },
  })),
  row("split-gain", "the sounding region split, the second half 9 dB down", split(-9)),
  row("mute", "the sounding region muted", region(0, (box) => box.mute.setValue(true))),
  row("unmute", "the region under the playhead un-muted", region(0, (box) => box.mute.setValue(false)), region(0, (box) => box.mute.setValue(true))),
  row("loop-length", "the sounding region's loop a quarter as long", region(0, (box) => box.loopDuration.setValue(SAMPLE_PULSES / 4))),
  { ...row("waveform-offset", "the sounding region's waveform offset 0 → 0.6 s", setWaveformOffset), knownFinding: LATE_SOURCE_POSITION },
  row("gain", "the sounding region 12 dB down", region(0, (box) => box.gain.setValue(-12))),
  row("fade-out", "a fade-out over the sounding region's second half", region(0, (box) => box.fading.out.setValue(REGION_SPLIT / 2))),
];
