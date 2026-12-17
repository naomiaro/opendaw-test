// Plain Node must load this file: no SDK value imports (the scene types are type-only).
/**
 * The modulation audit's rows. A render row names one or more renders (each a scene applied to its own copy of the
 * live rig, `modulationScene.ts`, rendered as a slice or by a transport script) and judges them; a graph row checks a
 * box-graph claim on a throwaway copy. A row is OK when its verdict's status is its `expected`.
 */
import { CALIBRATION_ROWS } from "./modulationRows/calibration";
import { CONTROL_ROWS } from "./modulationRows/control";
import { DEPTH_ROWS } from "./modulationRows/depth";
import { LFO_ROWS } from "./modulationRows/lfo";
import { MENU_ROWS } from "./modulationRows/menu";
import { PDC_ROWS } from "./modulationRows/pdc";
import { RANDOM_ROWS } from "./modulationRows/random";
import { RATE_ROWS } from "./modulationRows/rate";
import { STEPS_ROWS } from "./modulationRows/steps";
import { SUM_ROWS } from "./modulationRows/sum";
import { TRANSPORT_ROWS } from "./modulationRows/transport";
import { MOD_FAMILIES, type ModAnyRow, type ModFamily } from "./modulationRows/types";

export {
  DEFAULT_RENDER_SECONDS, MOD_FAMILIES, type ModAnyRow, type ModContext, type ModFamily, type ModGraphIO, type ModGraphRow, type ModJudge, type ModRender,
  type ModRow,
} from "./modulationRows/types";

export const MOD_ROWS: readonly ModAnyRow[] = [
  ...CALIBRATION_ROWS, ...SUM_ROWS, ...RATE_ROWS, ...TRANSPORT_ROWS, ...LFO_ROWS, ...STEPS_ROWS, ...RANDOM_ROWS, ...DEPTH_ROWS,
  ...PDC_ROWS, ...MENU_ROWS, ...CONTROL_ROWS,
];

const isFamily = (value: string): value is ModFamily => (MOD_FAMILIES as readonly string[]).includes(value);

export function resolveRows(row: string | null, family: string | null): readonly ModAnyRow[] {
  const allRows = row === null || row === "all";
  const allFamilies = family === null || family === "all";
  if (!allRows && !MOD_ROWS.some((candidate) => candidate.id === row)) {
    throw new Error(`unknown row '${row}'; valid: all, ${MOD_ROWS.map((candidate) => candidate.id).join(", ")}`);
  }
  if (!allFamilies && !isFamily(family)) {
    throw new Error(`unknown family '${family}'; valid: all, ${MOD_FAMILIES.join(", ")}`);
  }
  if (allRows && allFamilies) return MOD_ROWS;
  const rows = MOD_ROWS.filter((candidate) => (allRows || candidate.id === row) && (allFamilies || candidate.family === family));
  if (rows.length === 0) throw new Error(`row '${row ?? "all"}' and family '${family ?? "all"}' select nothing together`);
  return rows;
}
