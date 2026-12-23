/**
 * The two base projects of the live edit parity audit. Both hold the edited unit panned hard left, a bystander synth
 * panned hard right, a group bus and an FX bus (both panned hard left, so the right channel is the bystander alone).
 * 120 bpm, loop off, no master Maximizer, every uuid from a counter.
 */
import { asInstanceOf, UUID, type Class, type Maybe, type SyncProvider } from "@opendaw/lib-std";
import { TimeBase, type ppqn } from "@opendaw/lib-dsp";
import {
  AudioFileBox, AudioRegionBox, AudioUnitBox, TrackBox, ValueEventCollectionBox, type AudioBusBox,
} from "@opendaw/studio-boxes";
import { AudioBusFactory, InstrumentFactories } from "@opendaw/studio-adapters";
import { AudioUnitType, Colors, IconSymbol } from "@opendaw/studio-enums";
import type { Project } from "@opendaw/studio-core";
import { removeCopyMaximizer } from "../midiEffectChain";
import { QUANTUM, uuidCounter } from "../liveEditParityRun";
import type { BaseId, BaseRefs } from "./types";

export const BASE_BPM = 120;
export const PULSES_PER_SECOND = 1920;
/** Where the edited track's first region ends and its second begins: both sound before and after the jump */
export const REGION_SPLIT = 5760;
export const SONG_END = 30_720;
/** Inside the first region, before the playhead at the first edit */
export const SOUNDING_PULSE = 960;
/** Past the playhead at the last edit, before the jump */
export const AHEAD_PULSE = 4800;
export const SAMPLE_SECONDS = 4;
export const SAMPLE_PULSES = SAMPLE_SECONDS * PULSES_PER_SECOND;
export const BURST_SECONDS = 0.25;
const NOTE_LOOP = 1920;
const NOTE_PULSES = 240;

export const pulseAt = (quantum: number, rate: number): number => quantum * QUANTUM / rate * PULSES_PER_SECOND;

export const find = <T>(project: Project, uuid: UUID.Bytes, clazz: Class<T>): T =>
  asInstanceOf(project.boxGraph.findBox(uuid).unwrap(`no box ${UUID.toString(uuid)} on this project`), clazz);
export const unitOf = (project: Project, refs: BaseRefs): AudioUnitBox => find(project, refs.unit, AudioUnitBox);

/** Sixteen decaying bursts of a quarter second, each at a pitch of its own from `hz` up */
export function burstSample(rate: number, hz: number): [Float32Array, Float32Array] {
  const left = Float32Array.from({ length: SAMPLE_SECONDS * rate }, (_, frame) => {
    const seconds = frame / rate;
    const burst = Math.floor(seconds / BURST_SECONDS);
    const into = seconds - burst * BURST_SECONDS;
    if (into > 0.15) return 0;
    const fade = Math.min(1, (0.15 - into) / 0.01);
    return 0.5 * fade * Math.exp(-6 * into) * Math.sin(2 * Math.PI * hz * Math.pow(2, burst / 12) * into);
  });
  return [left, left.slice()];
}

export function addAudioFile(project: Project, sample: UUID.Bytes): AudioFileBox {
  return project.boxGraph.findBox<AudioFileBox>(sample).unwrapOrElse(() => AudioFileBox.create(project.boxGraph, sample, (box) => {
    box.fileName.setValue(`bursts-${UUID.toString(sample).slice(0, 4)}`);
    box.endInSeconds.setValue(SAMPLE_SECONDS);
  }));
}

/** An audio region at its natural speed, looping the whole sample. Inside a transaction */
export function addAudioRegion(project: Project, track: TrackBox, sample: UUID.Bytes, position: number, duration: number): AudioRegionBox {
  const { boxGraph } = project;
  const file = addAudioFile(project, sample);
  const events = ValueEventCollectionBox.create(boxGraph, UUID.generate());
  return AudioRegionBox.create(boxGraph, UUID.generate(), (box) => {
    box.regions.refer(track.regions);
    box.file.refer(file);
    box.events.refer(events.owners);
    box.timeBase.setValue(TimeBase.Musical);
    box.position.setValue(position);
    box.duration.setValue(duration);
    box.loopOffset.setValue(0);
    box.loopDuration.setValue(SAMPLE_PULSES);
  });
}

/** Builds the base on `project` (a copy of the booted one) and returns where everything is */
export function buildBase(project: Project, base: BaseId, samples: readonly [UUID.Bytes, UUID.Bytes]): BaseRefs {
  const { api, editing, timelineBox } = project;
  const step = <R>(fn: SyncProvider<Maybe<R>>): R => editing.modify<R>(fn).unwrap("the base project's transaction returned nothing");
  return uuidCounter(1).during(() => {
    removeCopyMaximizer(project);
    editing.modify(() => {
      timelineBox.bpm.setValue(BASE_BPM);
      timelineBox.loopArea.enabled.setValue(false);
    });
    const edited = step(() => base === "notes" ? api.createInstrument(InstrumentFactories.Vaporisateur) : api.createInstrument(InstrumentFactories.Tape));
    const bystander = step(() => api.createInstrument(InstrumentFactories.Vaporisateur));
    const notes: UUID.Bytes[] = [];
    const regions = step((): [UUID.Bytes, UUID.Bytes] => {
      const spans = [[0, REGION_SPLIT], [REGION_SPLIT, SONG_END - REGION_SPLIT]] as const;
      const [first, second] = spans.map(([position, duration], index) => {
        if (base === "audio") return addAudioRegion(project, edited.trackBox, samples[0], position, duration).address.uuid;
        const region = api.createNoteRegion({
          trackBox: edited.trackBox, position: position as ppqn, duration: duration as ppqn, loopDuration: NOTE_LOOP as ppqn, name: `notes ${index}`,
        });
        [60, 64, 67, 72].forEach((pitch, at) => {
          const note = api.createNoteEvent({
            owner: region, position: at * NOTE_LOOP / 4 as ppqn, duration: NOTE_PULSES as ppqn, pitch: pitch + index, velocity: 0.8,
          });
          if (index === 0) notes.push(note.address.uuid);
        });
        return region.address.uuid;
      });
      const steady = api.createNoteRegion({
        trackBox: bystander.trackBox, position: 0 as ppqn, duration: SONG_END as ppqn, loopDuration: 960 as ppqn, name: "bystander",
      });
      api.createNoteEvent({ owner: steady, position: 0 as ppqn, duration: 600 as ppqn, pitch: 55, velocity: 0.7 });
      return [first, second];
    });
    const makeBus = (name: string, type: AudioUnitType): { bus: AudioBusBox; unit: AudioUnitBox } => {
      const bus = step(() => AudioBusFactory.create(project.skeleton, name, IconSymbol.AudioBus, type, Colors.blue));
      return { bus, unit: asInstanceOf(bus.output.targetVertex.unwrap(`bus ${name} has no unit`).box, AudioUnitBox) };
    };
    const group = makeBus("group", AudioUnitType.Bus);
    const fx = makeBus("fx", AudioUnitType.Aux);
    editing.modify(() => {
      [edited.audioUnitBox, group.unit, fx.unit].forEach((unit) => unit.panning.setValue(-1));
      bystander.audioUnitBox.panning.setValue(1);
      [edited.audioUnitBox, bystander.audioUnitBox].forEach((unit) => unit.volume.setValue(-6));
    });
    return {
      unit: edited.audioUnitBox.address.uuid, track: edited.trackBox.address.uuid, regions, notes,
      bystander: bystander.audioUnitBox.address.uuid,
      group: { bus: group.bus.address.uuid, unit: group.unit.address.uuid },
      fx: { bus: fx.bus.address.uuid, unit: fx.unit.address.uuid },
      spareSample: samples[1],
    };
  });
}
