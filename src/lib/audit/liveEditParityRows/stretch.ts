import { UUID } from "@opendaw/lib-std";
import {
  AudioFileBox, AudioPitchStretchBox, AudioRegionBox, AudioSignalsmithBox, AudioTimeStretchBox, TransientMarkerBox, WarpMarkerBox,
} from "@opendaw/studio-boxes";
import type { Project } from "@opendaw/studio-core";
import { all } from "./effects";
import { LATE_SOURCE_POSITION, setWaveformOffset } from "./regions";
import { BURST_SECONDS, find, SAMPLE_PULSES, SAMPLE_SECONDS } from "./base";
import { exact, single, type BaseRefs, type Build, type ParityRow } from "./types";

const PLAY_MODES = { varispeed: AudioPitchStretchBox, signalsmith: AudioSignalsmithBox, timestretch: AudioTimeStretchBox } as const;
type PlayMode = keyof typeof PLAY_MODES;
type PlayModeBox = AudioPitchStretchBox | AudioSignalsmithBox | AudioTimeStretchBox;
type Marker = readonly [position: number, seconds: number];
/** The first half of the loop slower than the sample, the second faster */
const WARPED: readonly Marker[] = [[0, 0], [SAMPLE_PULSES / 2, SAMPLE_SECONDS * 0.375], [SAMPLE_PULSES, SAMPLE_SECONDS]];

const addMarker = (project: Project, box: PlayModeBox, [position, seconds]: Marker): void =>
  void WarpMarkerBox.create(project.boxGraph, UUID.generate(), (marker) => {
    marker.owner.refer(box.warpMarkers);
    marker.position.setValue(position);
    marker.seconds.setValue(seconds);
  });
/** The first region given a play mode */
export const stretch = (mode: PlayMode, markers: readonly Marker[] = WARPED): Build => (project, refs) => void project.editing.modify(() => {
  const box: PlayModeBox = PLAY_MODES[mode].create(project.boxGraph, UUID.generate());
  markers.forEach((marker) => addMarker(project, box, marker));
  find(project, refs.regions[0], AudioRegionBox).playMode.refer(box);
});
const playModeOf = (project: Project, refs: BaseRefs): PlayModeBox =>
  find(project, refs.regions[0], AudioRegionBox).playMode.targetVertex.unwrap("the region has no play mode").box as PlayModeBox;
const markerOf = (project: Project, refs: BaseRefs, index: number): WarpMarkerBox => {
  const markers = playModeOf(project, refs).warpMarkers.pointerHub.incoming().map(({ box }) => box as WarpMarkerBox);
  return markers.sort((a, b) => a.position.getValue() - b.position.getValue())[index];
};
export const moveMarker: Build = (project, refs) =>
  void project.editing.modify(() => markerOf(project, refs, 1).seconds.setValue(SAMPLE_SECONDS * 0.625));
/** Time stretch slices the sample at its transients */
export const markTransients: Build = (project, refs) => void project.editing.modify(() => {
  const file = find(project, refs.regions[0], AudioRegionBox).file.targetVertex.unwrap("the region has no file").box as AudioFileBox;
  for (let seconds = 0; seconds <= SAMPLE_SECONDS; seconds += BURST_SECONDS) {
    TransientMarkerBox.create(project.boxGraph, UUID.generate(), (marker) => {
      marker.owner.refer(file.transientMarkers);
      marker.position.setValue(seconds);
    });
  }
});

const VOICE = "a region's voice fades over a few milliseconds where its content jumps";
const row = (id: string, label: string, apply: Build, setup?: Build, runningOn: "exact" | "onsets" = "exact"): ParityRow =>
  single("stretch", "audio", id, label, apply, exact(runningOn === "exact" ? VOICE : "a running stretcher carries its past", {
    runningOn, settleSeconds: runningOn === "exact" ? 0.05 : 0.25,
  }), setup);

export const STRETCH_ROWS: readonly ParityRow[] = [
  row("varispeed-on", "no play mode → varispeed", stretch("varispeed")),
  row("signalsmith-on", "no play mode → Signalsmith", stretch("signalsmith"), undefined, "onsets"),
  row("signalsmith-off", "Signalsmith → no play mode", (project, refs) => void project.editing.modify(() => playModeOf(project, refs).delete()), stretch("signalsmith")),
  row("signalsmith-transpose", "Signalsmith transposed 5 semitones up", (project, refs) => void project.editing.modify(() =>
    (playModeOf(project, refs) as AudioSignalsmithBox).transpose.setValue(5)), stretch("signalsmith"), "onsets"),
  { ...row("signalsmith-marker-move", "a warp marker moved under Signalsmith", moveMarker, stretch("signalsmith"), "onsets"),
    // it takes up the speed, not the place: source-position-edit-debug-demo.html reads which
    knownFinding: { ...LATE_SOURCE_POSITION, live: "keeps its level" } },
  { ...row("signalsmith-waveform-offset", "the waveform offset 0 → 0.6 s under Signalsmith", setWaveformOffset, stretch("signalsmith"), "onsets"), knownFinding: LATE_SOURCE_POSITION },
  single("stretch", "audio", "timestretch-rate", "time stretch playback rate 1 → 1.5", (project, refs) => void project.editing.modify(() =>
    (playModeOf(project, refs) as AudioTimeStretchBox).playbackRate.setValue(1.5)),
    exact("a slice already sounding keeps the rate it started with", { settleSeconds: 0.5 }), all(markTransients, stretch("timestretch"))),
  row("marker-add", "a warp marker added under varispeed", (project, refs) => void project.editing.modify(() =>
    addMarker(project, playModeOf(project, refs), [SAMPLE_PULSES / 2 + 960, SAMPLE_SECONDS * 0.75])), stretch("varispeed")),
  row("marker-move", "a warp marker moved under varispeed", moveMarker, stretch("varispeed")),
  row("marker-delete", "a warp marker deleted under varispeed", (project, refs) => void project.editing.modify(() =>
    markerOf(project, refs, 1).delete()), stretch("varispeed")),
];
