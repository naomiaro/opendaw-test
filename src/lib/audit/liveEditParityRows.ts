/** The live edit parity audit's rows by family. Note: debug/2026-12-22-live-edit-parity/note.md */
import { assertSchedule, type TimedEdit } from "./liveEditParityRun";
import { AUTOMATION_ROWS } from "./liveEditParityRows/automation";
import { CONTROL_ROWS } from "./liveEditParityRows/controls";
import { EFFECT_ROWS } from "./liveEditParityRows/effects";
import { INSTRUMENT_ROWS } from "./liveEditParityRows/instruments";
import { MIXER_ROWS } from "./liveEditParityRows/mixer";
import { NOTE_ROWS } from "./liveEditParityRows/notes";
import { REGION_ROWS } from "./liveEditParityRows/regions";
import { SEQUENCE_ROWS } from "./liveEditParityRows/sequences";
import { STRETCH_ROWS } from "./liveEditParityRows/stretch";
import { TIMELINE_ROWS } from "./liveEditParityRows/timeline";
import { PARITY_FAMILIES, type BaseRefs, type ParityFamily, type ParityRow } from "./liveEditParityRows/types";

export type { BaseId, BaseRefs, Build, ParityFamily, ParityRow } from "./liveEditParityRows/types";

/** Worklet renders the page's start-up gates take: one per base project */
export const GATE_ROWS = 2;

export const PARITY_ROWS: readonly ParityRow[] = [
  ...CONTROL_ROWS, ...MIXER_ROWS, ...EFFECT_ROWS, ...INSTRUMENT_ROWS, ...NOTE_ROWS, ...AUTOMATION_ROWS,
  ...REGION_ROWS, ...STRETCH_ROWS, ...TIMELINE_ROWS, ...SEQUENCE_ROWS,
];

export function bindEdits(row: ParityRow, refs: BaseRefs): TimedEdit[] {
  const edits = row.edits.map(({ quantum, apply }): TimedEdit => ({ quantum, apply: (project) => apply(project, refs) }));
  assertSchedule(edits);
  return edits;
}

/** The steps of a sequence whose own effect on the sound is checked: none for a single edit, the judge does that */
export const stepsToCheck = ({ edits, quietSteps = {}, checkedSteps }: ParityRow): readonly number[] =>
  edits.length === 1 ? [] : (checkedSteps ?? edits.map((_, step) => step)).filter((step) => quietSteps[step] === undefined);

const isFamily = (value: string): value is ParityFamily => (PARITY_FAMILIES as readonly string[]).includes(value);

/** The controls always run: a filtered run is judged by the same instrument */
export function resolveRows(row: string | null, family: string | null): readonly ParityRow[] {
  const allRows = row === null || row === "all";
  const allFamilies = family === null || family === "all";
  if (!allRows && !PARITY_ROWS.some(({ id }) => id === row)) {
    throw new Error(`unknown row '${row}'; valid: all, ${PARITY_ROWS.map(({ id }) => id).join(", ")}`);
  }
  if (!allFamilies && !isFamily(family)) throw new Error(`unknown family '${family}'; valid: all, ${PARITY_FAMILIES.join(", ")}`);
  const isChosen = (candidate: ParityRow): boolean => (allRows || candidate.id === row) && (allFamilies || candidate.family === family);
  if (!PARITY_ROWS.some(isChosen)) throw new Error(`row '${row}' and family '${family}' select nothing together`);
  return PARITY_ROWS.filter((candidate) => candidate.family === "control" || isChosen(candidate));
}
