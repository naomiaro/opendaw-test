// Plain Node must load this file: no SDK value imports (the scene and box types are type-only).
import type { Constraints } from "@opendaw/lib-box";
import type { Stereo } from "../audioEffectSemanticsSignals";
import type { MrStatus, MrVerdict } from "../mixerRoutingJudges";
import type { SceneSpec, UnitKey } from "../mixerRoutingScene";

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
  /** Stems of these units instead of the mixdown: stem i is channels 2i / 2i+1 */
  stems?: readonly UnitKey[];
  /** The metronome in the mixdown, its clicks one sample each (never with stems) */
  metronome?: boolean;
}

export type MrJudge = (renders: readonly Float32Array[][], ctx: MrContext) => MrVerdict;

export interface MrRow extends MrRowBase {
  kind: "render";
  /** The render length, and the length of every signal its scenes name */
  seconds: number;
  renders: readonly MrRender[];
  /** `renders[i]` is render i's channels */
  judge: MrJudge;
}

/** What a range row reads: an audio unit box of the installed SDK (the page takes one from a throwaway copy) */
export interface MrRangeContext {
  audioUnit: { readonly volume: { readonly constraints: Constraints.Float32 } };
}

export interface MrRangeRow extends MrRowBase {
  kind: "range";
  check(ctx: MrRangeContext): MrVerdict;
}

export type MrAnyRow = MrRow | MrRangeRow;

/** The status a row's claim reads when it holds: its authority's, whatever the row expects */
export const holdsOf = (authority: "manual" | "source"): MrStatus => (authority === "manual" ? "as-claimed" : "as-source");

/** A positive control expects its claim's reader to fail; every other row expects its claim to hold */
const expectedOf = (family: MrFamily, authority: "manual" | "source"): MrStatus =>
  family === "control" ? "differs" : holdsOf(authority);

type RenderRowSpec = Omit<MrRow, "kind" | "expected" | "judge"> & { judge: (holds: MrStatus) => MrJudge };
type RangeRowSpec = Omit<MrRangeRow, "kind" | "expected" | "check"> & {
  check: (holds: MrStatus) => (ctx: MrRangeContext) => MrVerdict;
};

/** A render row whose judge takes `holds` from the row's own authority and whose `expected` follows its family */
export const renderRow = ({ judge, ...spec }: RenderRowSpec): MrRow => ({
  ...spec, kind: "render", expected: expectedOf(spec.family, spec.authority), judge: judge(holdsOf(spec.authority)),
});

export const rangeRow = ({ check, ...spec }: RangeRowSpec): MrRangeRow => ({
  ...spec, kind: "range", expected: expectedOf(spec.family, spec.authority), check: check(holdsOf(spec.authority)),
});
