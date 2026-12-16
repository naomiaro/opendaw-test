// Plain Node must load this file: no SDK value imports (the scene types are type-only).
/**
 * The mixer routing audit's rows. A render row names one or more scenes (each rendered offline on its own copy of the
 * live rig, `mixerRoutingScene.ts`) and judges the renders; a range row renders nothing. Every signal a scene names is
 * in `MR_SIGNALS`, generated exactly as long as its row's render (a region spans the render), and every latency script
 * a scene names is in `MR_SCRIPTS`, compiled once at boot. A row is OK when its verdict's status is its `expected`.
 */
import { dbToGain, type AesSignal, type Stereo } from "./audioEffectSemanticsSignals";
import { judgeLagFrames, judgePeakRange, type MrStatus, type MrVerdict } from "./mixerRoutingJudges";
import { delayScript, scriptKey } from "./mixerRoutingScripts";
import { impulseTrainSignal, msToFrames } from "./mixerRoutingSignals";
import type { SceneSpec, UnitKey } from "./mixerRoutingScene";

export type MrFamily = "level" | "strip" | "flow" | "bus" | "solo" | "pdc" | "control";
export const MR_FAMILIES: readonly MrFamily[] = ["level", "strip", "flow", "bus", "solo", "pdc", "control"];

export interface MrContext {
  rate: number;
  /** Each signal a row's scenes name, made at the page rate, by signal key */
  inputs: ReadonlyMap<string, Stereo>;
}

interface MrRowBase {
  id: string;
  family: MrFamily;
  label: string;
  /** A quoted manual sentence with its section, or `source: <file:line>` */
  claim: string;
  authority: "manual" | "source";
  expected: MrStatus;
}

export interface MrRender {
  label: string;
  scene: SceneSpec;
  /** Stems of these units instead of the mixdown (the page does not render stems yet) */
  stems?: readonly UnitKey[];
  /** The metronome in the mixdown (the page does not render it yet) */
  metronome?: boolean;
}

export interface MrRow extends MrRowBase {
  kind: "render";
  /** The render length, and the length of every signal its scenes name */
  seconds: number;
  renders: readonly MrRender[];
  /** `renders[i]` is render i's channels */
  judge: (renders: readonly Float32Array[][], ctx: MrContext) => MrVerdict;
}

export interface MrRangeRow extends MrRowBase {
  kind: "range";
  check(): MrVerdict;
}

export type MrAnyRow = MrRow | MrRangeRow;

// ---- signals ----------------------------------------------------------------------------------------------------

/** Impulses 0.5 s apart from 0.25 s: further apart than twice the largest lag a row reads (150 ms) */
const TRAIN_SECONDS = 2;
const TRAIN_DBFS = -6;
const TRAIN = impulseTrainSignal(0.25, 0.5, 3, TRAIN_DBFS, TRAIN_SECONDS);
/** An onset is a sample above half the impulse's amplitude */
const TRAIN_ONSET = dbToGain(TRAIN_DBFS) / 2;

export const MR_SIGNALS: ReadonlyMap<string, AesSignal> = new Map([TRAIN].map((signal) => [signal.key, signal]));

// ---- scripts ----------------------------------------------------------------------------------------------------

const SCRIPT_SPECS: readonly [delayMs: number, declareMs: number | null][] = [
  [50, null],
  [80, 80],
];

export const MR_SCRIPTS: ReadonlyMap<string, string> = new Map(
  SCRIPT_SPECS.map(([delayMs, declareMs]) => [scriptKey(delayMs, declareMs), delayScript(delayMs, declareMs)]),
);

// ---- rows -------------------------------------------------------------------------------------------------------

/** Unit A hard right (the latent path), unit B hard left (the dry path): the two paths split in one render */
const SPLIT_STRIPS = { A: { panning: 1 }, B: { panning: -1 } } as const;

/** Lag of the right channel's first onset behind the left's, judged against `expectedMs` */
const splitLag = (holds: MrStatus, expectedMs: number) =>
  (renders: readonly Float32Array[][], { rate }: MrContext): MrVerdict =>
    judgeLagFrames(holds, renders[0][0], renders[0][1], msToFrames(expectedMs, rate), TRAIN_ONSET);

const LEVEL_ROWS: readonly MrAnyRow[] = [
  {
    kind: "render",
    id: "level-check",
    family: "level",
    label: "The rig's own level",
    claim: "source: the harness — unit A alone renders its signal between −20 and −1 dBFS on both channels, so no comparison passes on near-silence",
    authority: "source",
    expected: "as-source",
    seconds: TRAIN_SECONDS,
    renders: [{ label: "A alone", scene: { regions: { A: TRAIN.key } } }],
    judge: (renders) => judgePeakRange("as-source", renders[0], -20, -1),
  },
];

const PDC_ROWS: readonly MrAnyRow[] = [
  {
    kind: "render",
    id: "latency-script-delays",
    family: "pdc",
    label: "The latency script really delays",
    claim: "source: the rig's delay script (mixerRoutingScripts.ts) declaring nothing delays its unit by round(50 ms × rate / 1000) frames against a dry unit — the copied Werkstatt code runs in the offline render",
    authority: "source",
    expected: "as-source",
    seconds: TRAIN_SECONDS,
    renders: [{
      label: "A delayed 50 ms (declares nothing), right; B dry, left",
      scene: {
        regions: { A: TRAIN.key, B: TRAIN.key },
        strips: SPLIT_STRIPS,
        devices: [{ on: "A", kind: "latency", script: scriptKey(50, null) }],
      },
    }],
    judge: splitLag("as-source", 50),
  },
  {
    kind: "render",
    id: "pdc-unit-to-bus-80",
    family: "pdc",
    label: "A latent unit routed to a bus meets a dry unit at the master",
    claim: "\"openDAW measures how late every path through the mixer is and delays all the other paths by the same amount, so everything meets in time at the master.\" (delay-compensation.md, What is delay compensation?)",
    authority: "manual",
    expected: "as-claimed",
    seconds: TRAIN_SECONDS,
    renders: [{
      label: "A delayed and declaring 80 ms into bus g, right; B dry to the master, left",
      scene: {
        regions: { A: TRAIN.key, B: TRAIN.key },
        buses: [{ key: "g", kind: "bus" }],
        routes: { A: "g" },
        strips: SPLIT_STRIPS,
        devices: [{ on: "A", kind: "latency", script: scriptKey(80, 80) }],
      },
    }],
    judge: splitLag("as-claimed", 0),
  },
];

export const MR_ROWS: readonly MrAnyRow[] = [...LEVEL_ROWS, ...PDC_ROWS];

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
