/** The live edit parity audit's rows by family. Note: debug/2026-12-22-live-edit-parity/note.md */
import { assertSchedule, type TimedEdit } from "./liveEditParityRun";
import { CONTROL_ROWS } from "./liveEditParityRows/controls";
import { MIXER_ROWS } from "./liveEditParityRows/mixer";
import { PARITY_FAMILIES, type BaseRefs, type ParityFamily, type ParityRow } from "./liveEditParityRows/types";

export type { BaseId, BaseRefs, Build, ParityFamily, ParityRow } from "./liveEditParityRows/types";

/** Worklet renders the page's start-up gates take: one per base project */
export const GATE_ROWS = 2;

export const PARITY_ROWS: readonly ParityRow[] = [...CONTROL_ROWS, ...MIXER_ROWS];

export function bindEdits(row: ParityRow, refs: BaseRefs): TimedEdit[] {
  const edits = row.edits.map(({ quantum, apply }): TimedEdit => ({ quantum, apply: (project) => apply(project, refs) }));
  assertSchedule(edits);
  return edits;
}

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
