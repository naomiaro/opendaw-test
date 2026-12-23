/** Several edits in one playback, a few quanta to a quarter second apart, as a session makes them */
import { UUID } from "@opendaw/lib-std";
import { Interpolation, type ppqn } from "@opendaw/lib-dsp";
import { AudioBusBox, AudioPitchStretchBox, AudioRegionBox, AudioUnitBox, AuxSendBox, TrackBox, ValueRegionBox, WarpMarkerBox } from "@opendaw/studio-boxes";
import {
  AudioBusFactory, PluginAudioEffectAdapter, SchemaParameters, ValueRegionBoxAdapter,
} from "@opendaw/studio-adapters";
import { AudioUnitType, Colors, IconSymbol } from "@opendaw/studio-enums";
import { EffectFactories, type Project } from "@opendaw/studio-core";
import { floatField, intField } from "@/lib/deviceFields";
import { insertEffectAt } from "@/lib/fxContainers";
import { audioEffectsFieldOf } from "@/lib/adapterUtils";
import type { RowPolicy } from "../liveEditParity";
import { find, REGION_SPLIT, SAMPLE_PULSES, SAMPLE_SECONDS, SONG_END, unitOf } from "./base";
import { change, effectAt, enable, insert, move, remove } from "./effects";
import { INSTRUMENT_ROWS } from "./instruments";
import { addSend, setVolume } from "./mixer";
import { CUT, place, region, split } from "./regions";
import { moveMarker, stretch } from "./stretch";
import { RELEASES, setTempo } from "./timeline";
import { exact, NO_SETUP, type BaseId, type BaseRefs, type Build, type ParityRow } from "./types";

const STEP = 75;
const sequence = (
  id: string, base: BaseId, label: string, builds: readonly Build[], policy: RowPolicy,
  over: Partial<Pick<ParityRow, "quietSteps" | "checkedSteps">> = {}, step = STEP,
): ParityRow => ({
  id: `sequences-${id}`, family: "sequences", base, label, setup: NO_SETUP, policy, ...over,
  edits: builds.map((apply, index) => ({ quantum: 375 + index * step, apply })),
});

const secondHalf = (project: Project, refs: BaseRefs): AudioRegionBox => {
  const half = find(project, refs.track, TrackBox).regions.pointerHub.incoming()
    .map(({ box }) => box as AudioRegionBox).find((box) => box.position.getValue() >= CUT && box.position.getValue() < REGION_SPLIT);
  if (half === undefined) throw new Error("the split left no second half");
  return half;
};
const stretchSecondHalf: Build = (project, refs) => void project.editing.modify(() => {
  const mode = AudioPitchStretchBox.create(project.boxGraph, UUID.generate());
  [[0, 0], [SAMPLE_PULSES, SAMPLE_SECONDS / 2]].forEach(([position, seconds]) => {
    WarpMarkerBox.create(project.boxGraph, UUID.generate(), (marker) => {
      marker.owner.refer(mode.warpMarkers);
      marker.position.setValue(position);
      marker.seconds.setValue(seconds);
    });
  });
  secondHalf(project, refs).playMode.refer(mode);
});

/** A lane on the gain of the Revamp's low bell, from +12 to −12 dB and back */
const automateBell: Build = (project, refs) => {
  const { api, editing, boxAdapters } = project;
  const revamp = effectAt(project, refs, 0);
  const gain = SchemaParameters.knobOf(boxAdapters.adapterFor(revamp, PluginAudioEffectAdapter).parameters, floatField(revamp, "lowBell.gain"));
  const lane = editing.modify(() => api.createTrackRegion(
    api.createAutomationTrack(unitOf(project, refs), gain.field), 0 as ppqn, SONG_END as ppqn).unwrap("no automation region") as ValueRegionBox).unwrap("no lane");
  editing.append(() => {
    const events = boxAdapters.adapterFor(lane, ValueRegionBoxAdapter).optCollection.unwrap("the region has no events");
    [[0, 0.75], [7680, 0.25], [SONG_END, 0.75]].forEach(([position, value]) =>
      events.createEvent({ position: position as ppqn, index: 0, value, interpolation: Interpolation.Linear }));
  });
};

const createBus = (name: string, type: AudioUnitType): Build => (project) => {
  const bus = project.editing.modify(() => AudioBusFactory.create(project.skeleton, name, IconSymbol.AudioBus, type, Colors.green)).unwrap("no bus");
  project.editing.modify(() => {
    const unit = bus.output.targetVertex.unwrap("the bus has no unit").box as AudioUnitBox;
    unit.panning.setValue(-1);
    unit.volume.setValue(-9);
  });
};
const busNamed = (project: Project, name: string): AudioBusBox => {
  const bus = project.rootBoxAdapter.audioBusses.adapters().find(({ box }) => box.label.getValue() === name);
  if (bus === undefined) throw new Error(`no bus named ${name}`);
  return bus.box;
};
const busUnit = (project: Project, name: string): AudioUnitBox => busNamed(project, name).output.targetVertex.unwrap("the bus has no unit").box as AudioUnitBox;
const bothUnits = (project: Project, refs: BaseRefs): AudioUnitBox[] => [refs.unit, refs.bystander].map((uuid) => find(project, uuid, AudioUnitBox));
const routeBoth = (to: (project: Project) => AudioBusBox): Build => (project, refs) =>
  void project.editing.modify(() => bothUnits(project, refs).forEach((unit) => unit.output.refer(to(project).input)));
const crushGroup: Build = (project) => {
  const field = audioEffectsFieldOf(project, busUnit(project, "band"));
  project.editing.modify(() => intField(insertEffectAt(project, field, EffectFactories.Crusher), "bits").setValue(4));
};
const deleteGroup: Build = (project, refs) => {
  routeBoth((of) => of.skeleton.mandatoryBoxes.primaryAudioBusBox)(project, refs);
  project.editing.modify(() => project.api.deleteAudioUnit(busUnit(project, "band")));
};
const sendTo = (name: string): Build => (project, refs) => void project.editing.modify(() => {
  AuxSendBox.create(project.boxGraph, UUID.generate(), (box) => {
    box.audioUnit.refer(unitOf(project, refs).auxSends);
    box.targetBus.refer(busNamed(project, name).input);
    box.sendGain.setValue(0);
  });
});

const replaceInstrument = INSTRUMENT_ROWS.find(({ id }) => id === "instruments-replace")!.edits[0].apply;
const DETECTOR = "the compressor's envelope still holds the level it had before the edit";
const WRITES = 50;

export const SEQUENCE_ROWS: readonly ParityRow[] = [
  sequence("split-move-stretch", "audio", "split → second half moved → stretched",
    [split(0), (project, refs) => void project.editing.modify(() => place(CUT + 240, REGION_SPLIT - CUT - 240)(secondHalf(project, refs))), stretchSecondHalf],
    exact("a region's voice fades over a few milliseconds"), { quietSteps: { 0: "a split alone keeps the sound" } }),
  sequence("instrument-effects", "notes", "instrument replaced → Crusher → Revamp → Revamp changed",
    [replaceInstrument, insert("crusher"), insert("revamp"), change(1, (box) => floatField(box, "lowBell.gain").setValue(12))],
    exact("notes already sounding ring out", { settleSeconds: 1 })),
  sequence("insert-reorder-bypass", "audio", "Crusher → Compressor → swapped → bypassed → un-bypassed",
    [insert("crusher"), insert("compressor"), move(1, 0), enable(0, false), enable(0, true)], exact(DETECTOR, { settleSeconds: 2 }), {}, 40),
  sequence("signalsmith-marker-tempo", "audio", "Signalsmith on → a warp marker moved → tempo 120 → 100",
    [stretch("signalsmith"), moveMarker, setTempo(100)], exact("live is at another song position than fresh after the tempo change", RELEASES)),
  sequence("automate-delete-automate", "audio", "Revamp → automated → deleted → inserted again → automated again",
    [insert("revamp"), automateBell, remove(0), insert("revamp"), automateBell], exact("the filter's memory rings out", { settleSeconds: 0.5 })),
  sequence("group", "notes", "group created → two tracks into it → Crusher on it → group deleted",
    [createBus("band", AudioUnitType.Bus), routeBoth((project) => busNamed(project, "band")), crushGroup, deleteGroup],
    exact("the strips ramp within a few quanta", { bystander: "affected", inaudibleTwin: "mixer-route-to-group" }), { quietSteps: { 0: "an empty bus is silent" } }),
  sequence("send-bus-send", "notes", "send → its bus deleted → another bus → a send to it",
    [addSend(0), (project, refs) => void project.editing.modify(() => project.api.deleteAudioUnit(find(project, refs.fx.unit, AudioUnitBox))),
      createBus("echo", AudioUnitType.Aux), sendTo("echo")],
    exact("the strips ramp within a few quanta"), { quietSteps: { 2: "an empty bus is silent" } }),
  sequence("mute-move-unmute", "audio", "region muted → moved → un-muted",
    [region(0, (box) => box.mute.setValue(true)), region(0, (box) => { box.duration.setValue(REGION_SPLIT - 480); box.position.setValue(480); }),
      region(0, (box) => box.mute.setValue(false))],
    exact("a region's voice fades over a few milliseconds"), { quietSteps: { 1: "the region is muted" } }),
  sequence("fifty-writes", "notes", `the volume written ${WRITES} times in consecutive quanta`,
    Array.from({ length: WRITES }, (_, index) => setVolume(-7 - index * 0.25)), exact("the strip ramps to a new gain within a few quanta"),
    { checkedSteps: [0, WRITES - 1] }, 1),
  sequence("there-and-back", "notes", "volume −6 → −18 → −6 dB: as if nothing had happened", [setVolume(-18), setVolume(-6)],
    exact("the strip ramps to a new gain within a few quanta", { inaudibleTwin: "mixer-volume" })),
];
