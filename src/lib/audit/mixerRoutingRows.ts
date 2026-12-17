// Plain Node must load this file: no SDK value imports (the scene types are type-only).
/**
 * The mixer routing audit's rows. A render row names one or more scenes (each rendered offline on its own copy of the
 * live rig, `mixerRoutingScene.ts`) and judges the renders; a range row renders nothing. Every signal a scene names is
 * in `MR_SIGNALS`, generated exactly as long as its row's render (a region spans the render), and every latency script
 * a scene names is in `MR_SCRIPTS`, compiled once at boot. A row is OK when its verdict's status is its `expected`.
 */
import type { AesSignal } from "./audioEffectSemanticsSignals";
import { judgePeakRange } from "./mixerRoutingJudges";
import { delayScript, scriptKey } from "./mixerRoutingScripts";
import { BUS_ROWS } from "./mixerRoutingRows/bus";
import { LEVEL_SIGNALS, TRAIN, TRAIN_SECONDS } from "./mixerRoutingRows/common";
import { FLOW_ROWS } from "./mixerRoutingRows/flow";
import { PDC_ROWS, PDC_SCRIPT_SPECS, PDC_SIGNALS } from "./mixerRoutingRows/pdc";
import { SOLO_ROWS, SOLO_SIGNALS } from "./mixerRoutingRows/solo";
import { STRIP_ROWS } from "./mixerRoutingRows/strip";
import { MR_FAMILIES, renderRow, type MrAnyRow, type MrFamily } from "./mixerRoutingRows/types";

export {
  MR_FAMILIES, type MrAnyRow, type MrContext, type MrFamily, type MrJudge, type MrRangeContext, type MrRangeRow,
  type MrRender, type MrRow,
} from "./mixerRoutingRows/types";

// ---- signals ----------------------------------------------------------------------------------------------------

export const MR_SIGNALS: ReadonlyMap<string, AesSignal> = new Map(
  [TRAIN, ...LEVEL_SIGNALS, ...SOLO_SIGNALS, ...PDC_SIGNALS].map((signal) => [signal.key, signal]),
);

// ---- scripts ----------------------------------------------------------------------------------------------------

export const MR_SCRIPTS: ReadonlyMap<string, string> = new Map(
  PDC_SCRIPT_SPECS.map(([delayMs, declareMs]) => [scriptKey(delayMs, declareMs), delayScript(delayMs, declareMs)]),
);

// ---- rows -------------------------------------------------------------------------------------------------------

const LEVEL_ROWS: readonly MrAnyRow[] = [
  renderRow({
    id: "level-check",
    family: "level",
    label: "The rig's own level",
    claim: "source: the harness — unit A alone renders its signal between −20 and −1 dBFS on both channels, so no comparison passes on near-silence",
    authority: "source",
    seconds: TRAIN_SECONDS,
    renders: [{ label: "A alone", scene: { regions: { A: TRAIN.key } } }],
    judge: (holds) => (renders) => judgePeakRange(holds, renders[0], -20, -1),
  }),
];

export const MR_ROWS: readonly MrAnyRow[] = [...LEVEL_ROWS, ...STRIP_ROWS, ...FLOW_ROWS, ...BUS_ROWS, ...SOLO_ROWS, ...PDC_ROWS];

const isFamily = (value: string): value is MrFamily => (MR_FAMILIES as readonly string[]).includes(value);

export function resolveRows(row: string | null, family: string | null): readonly MrAnyRow[] {
  const allRows = row === null || row === "all";
  const allFamilies = family === null || family === "all";
  if (!allRows && !MR_ROWS.some((candidate) => candidate.id === row)) {
    throw new Error(`unknown row '${row}'; valid: all, ${MR_ROWS.map((candidate) => candidate.id).join(", ")}`);
  }
  if (!allFamilies && !isFamily(family)) {
    throw new Error(`unknown family '${family}'; valid: all, ${MR_FAMILIES.join(", ")}`);
  }
  if (allRows && allFamilies) return MR_ROWS;
  const rows = MR_ROWS.filter((candidate) => (allRows || candidate.id === row) && (allFamilies || candidate.family === family));
  if (rows.length === 0) throw new Error(`row '${row}' is not a ${family} row: the two select nothing together`);
  return rows;
}
