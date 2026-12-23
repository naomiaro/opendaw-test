import type { Box } from "@opendaw/lib-box";
import type { ppqn } from "@opendaw/lib-dsp";
import type { InstrumentBox } from "@opendaw/studio-adapters";
import { InstrumentFactories } from "@opendaw/studio-adapters";
import type { Project } from "@opendaw/studio-core";
import { floatField, intField } from "@/lib/deviceFields";
import { SONG_END, unitOf } from "./base";
import { exact, single, type BaseRefs, type Build, type ParityRow } from "./types";

const VOICE = "a note already sounding keeps its voice until its release ends";
const instrumentOf = (project: Project, refs: BaseRefs): Box => {
  const [pointer] = unitOf(project, refs).input.pointerHub.incoming();
  if (pointer === undefined) throw new Error("the edited unit has no instrument");
  return pointer.box;
};
const change = (settings: (box: Box) => void): Build => (project, refs) =>
  void project.editing.modify(() => settings(instrumentOf(project, refs)));

/** The unit deleted, another instrument created in its place with notes of its own */
export const swapUnit: Build = (project, refs) => {
  const { api, editing } = project;
  editing.modify(() => api.deleteAudioUnit(unitOf(project, refs)));
  editing.modify(() => {
    const { audioUnitBox, trackBox } = api.createInstrument(InstrumentFactories.Neon);
    audioUnitBox.panning.setValue(-1);
    audioUnitBox.volume.setValue(-6);
    const region = api.createNoteRegion({ trackBox, position: 0 as ppqn, duration: SONG_END as ppqn, loopDuration: 960 as ppqn, name: "swapped" });
    api.createNoteEvent({ owner: region, position: 480 as ppqn, duration: 240 as ppqn, pitch: 67, velocity: 0.8 });
  });
};

const row = (id: string, label: string, apply: Build): ParityRow =>
  single("instruments", "notes", id, label, apply, exact(VOICE, { settleSeconds: 1.5 }));

export const INSTRUMENT_ROWS: readonly ParityRow[] = [
  row("cutoff", "synth cutoff 8000 → 700 Hz", change((box) => floatField(box, "cutoff").setValue(700))),
  row("octave", "synth oscillator an octave up", change((box) => intField(box, "oscillators.0.octave").setValue(1))),
  row("replace", "the instrument replaced in its unit", (project, refs) => void project.editing.modify(() => {
    const attempt = project.api.replaceMIDIInstrument(instrumentOf(project, refs) as InstrumentBox, InstrumentFactories.Neon);
    if (attempt.isFailure()) throw new Error(attempt.failureReason());
  })),
  row("swap", "the unit deleted and another created", swapUnit),
];
