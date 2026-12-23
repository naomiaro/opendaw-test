import type { ppqn } from "@opendaw/lib-dsp";
import { NoteEventBox, NoteRegionBox } from "@opendaw/studio-boxes";
import { find } from "./base";
import { exact, single, type Build, type ParityRow } from "./types";

const VOICE = "a note already sounding keeps its voice until its release ends";
const note = (index: number, edit: (box: NoteEventBox) => void): Build => (project, refs) =>
  void project.editing.modify(() => edit(find(project, refs.notes[index], NoteEventBox)));
const row = (id: string, label: string, apply: Build): ParityRow =>
  single("notes", "notes", id, label, apply, exact(VOICE, { settleSeconds: 1.5 }));

export const NOTE_ROWS: readonly ParityRow[] = [
  row("add", "a note added", (project, refs) => void project.editing.modify(() => project.api.createNoteEvent({
    owner: find(project, refs.regions[0], NoteRegionBox), position: 240 as ppqn, duration: 240 as ppqn, pitch: 79, velocity: 0.8,
  }))),
  row("delete", "a note deleted", note(1, (box) => box.delete())),
  row("move", "a note moved", note(1, (box) => box.position.setValue(720))),
  row("transpose", "a note transposed as it starts", note(0, (box) => box.pitch.setValue(65))),
  row("velocity", "a note's velocity changed", note(2, (box) => box.velocity.setValue(0.3))),
];
