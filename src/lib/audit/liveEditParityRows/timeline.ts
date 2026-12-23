import { Interpolation, type ppqn } from "@opendaw/lib-dsp";
import type { RowPolicy } from "../liveEditParity";
import type { Project } from "@opendaw/studio-core";
import { AHEAD_PULSE, BASE_BPM } from "./base";
import { exact, single, type Build, type ParityRow } from "./types";

const tempoEvents = (project: Project) => project.timelineBoxAdapter.tempoTrackEvents.unwrap("the project has no tempo track");
/** A tempo lane that holds the base's tempo, so the edit is one event and nothing else */
const flatTempoLane: Build = (project) => void project.editing.modify(() => {
  project.timelineBox.tempoTrack.enabled.setValue(true);
  tempoEvents(project).createEvent({ position: 0 as ppqn, index: 0, value: BASE_BPM, interpolation: Interpolation.None });
});
export const setTempo = (bpm: number): Build => (project) => void project.editing.modify(() => project.timelineBox.bpm.setValue(bpm));

const VOICE = "a note already sounding keeps its voice until its release ends";
/** Live and fresh jump away from other notes, whose releases ring on past the jump */
export const RELEASES: Partial<RowPolicy> = {
  runningOn: "skip", bystander: "affected", jumpSettleSeconds: 0.9,
  tolerance: { db: -140, reason: "the synth's sums keep the last bit of the releases" },
};
export const TIMELINE_ROWS: readonly ParityRow[] = [
  single("timeline", "notes", "tempo", "tempo 120 → 100 bpm", setTempo(100),
    exact("after a tempo change live is at another song position than a project that had the tempo from the start", RELEASES)),
  single("timeline", "notes", "tempo-event", "a tempo event added ahead of the playhead", (project) => void project.editing.modify(() =>
    void tempoEvents(project).createEvent({ position: AHEAD_PULSE as ppqn, index: 0, value: 90, interpolation: Interpolation.None })),
    exact(VOICE, { bystander: "affected" }), flatTempoLane),
  // nothing in the bases listens to the time signature, so the twin is another field of the same box
  single("timeline", "notes", "signature", "time signature 4/4 → 3/4", (project) => void project.editing.modify(() =>
    project.timelineBox.signature.nominator.setValue(3)), exact("nothing in the project follows the time signature", { inaudibleTwin: "timeline-tempo" })),
];
