/** A base level under this (dB, mean square) is a dead tap or a silent source: no insert could be heard on it */
export const LATE_INSERT_BASE_FLOOR_DB = -60;

export type LateInsertVerdict = "heard" | "not-heard" | "inconclusive";

/** `not-heard` is the defect and needs a sounding base; a base that is not finite or under the floor reads
 *  `inconclusive` whatever the deltas (NaN deltas compare false, which would read as the defect) */
export function classifyLateInsert(baseDb: number, controlOk: boolean, heard1: boolean, heard2: boolean): LateInsertVerdict {
  if (!Number.isFinite(baseDb) || baseDb < LATE_INSERT_BASE_FLOOR_DB) return "inconclusive";
  return controlOk && heard1 && heard2 ? "heard" : "not-heard";
}
