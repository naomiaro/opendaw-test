// Plain Node must load this file: no SDK value imports (the project, scene and render types are type-only).
import type { Project } from "@opendaw/studio-core";
import type { MrStatus, MrVerdict } from "../mixerRoutingJudges";
import type { AppliedModScene, ModRig, ModScene, ProbeKey } from "../modulationScene";
import type { TransportRender, TransportStep } from "../modulationTransport";

export type ModFamily = "calibration" | "sum" | "rate" | "transport" | "lfo" | "steps" | "random" | "depth" | "pdc" | "menu" | "control";
export const MOD_FAMILIES: readonly ModFamily[] = [
  "calibration", "sum", "rate", "transport", "lfo", "steps", "random", "depth", "pdc", "menu", "control",
];

export interface ModContext {
  rate: number;
}

/** A slice render's length when the render names none */
export const DEFAULT_RENDER_SECONDS = 1;

export interface ModRender {
  label: string;
  /** Applied to the render copy by `applyModScene` */
  scene: ModScene;
  /** Stems of these probes: stem i is channels 2i / 2i+1 */
  probes: readonly ProbeKey[];
  /** Slice renders only: the length (default `DEFAULT_RENDER_SECONDS`) */
  seconds?: number;
  /** Slice renders only: the transport's start position (default 0) */
  startPulse?: number;
  /** Slice renders only: keep the timeline loop on (the scene's `loop`) instead of the slice's loop-off write */
  keepLoop?: boolean;
  /** Set: rendered by `renderTransportScript` (the scene owns the loop); unset: a slice by `renderOfflineSlice` */
  script?: readonly TransportStep[];
}

/** `renders[i]` is render i's channels (a slice render has no marks) */
export type ModJudge = (renders: readonly TransportRender[], ctx: ModContext) => MrVerdict;

interface ModRowBase {
  id: string;
  family: ModFamily;
  label: string;
  /** A quoted manual sentence with its section, or `source: <file:line>` */
  claim: string;
  authority: "manual" | "source";
  expected: MrStatus;
  /** A row the rest of the run stands on: when it does not read `expected`, the page runs no further row */
  gate?: boolean;
}

export interface ModRow extends ModRowBase {
  kind: "render";
  renders: readonly ModRender[];
  judge: ModJudge;
}

/**
 * What a graph row may do (`modulationGraphIO.ts` on the page): build scenes on throwaway copies of the live project
 * and render a copy as it stands. A graph row never holds the live project.
 */
export interface ModGraphIO {
  /**
   * A fresh copy of the live project with `scene` applied (`applyModScene`, whose throw propagates), handed to `use`
   * with the rig and what was applied, and terminated once `use` settles
   */
  withScene<T>(scene: ModScene, use: (copy: Project, rig: ModRig, applied: AppliedModScene) => T | Promise<T>): Promise<T>;
  /** A slice render of `project` as it stands (from pulse 0, the loop off, copied again inside): the probes' stems */
  render(project: Project, rig: ModRig, probes: readonly ProbeKey[], seconds: number): Promise<TransportRender>;
  /** The page's render rate, for a row that reads a render on the update grid */
  readonly rate: number;
}

/** A box-graph claim, checked on throwaway copies through `io` */
export interface ModGraphRow extends ModRowBase {
  kind: "graph";
  check(io: ModGraphIO): Promise<MrVerdict>;
}

export type ModAnyRow = ModRow | ModGraphRow;

/** The status a row's claim reads when it holds: its authority's, whatever the row expects */
export const holdsOf = (authority: "manual" | "source"): MrStatus => (authority === "manual" ? "as-claimed" : "as-source");

/** A positive control expects its claim's reader to fail; every other row expects its claim to hold */
const expectedOf = (family: ModFamily, authority: "manual" | "source"): MrStatus =>
  family === "control" ? "differs" : holdsOf(authority);

type RenderRowSpec = Omit<ModRow, "kind" | "expected" | "judge"> & { judge: (holds: MrStatus) => ModJudge };
type GraphRowSpec = Omit<ModGraphRow, "kind" | "expected" | "check"> & {
  check: (holds: MrStatus) => (io: ModGraphIO) => Promise<MrVerdict>;
};

/** A render row whose judge takes `holds` from the row's own authority and whose `expected` follows its family */
export const renderRow = ({ judge, ...spec }: RenderRowSpec): ModRow => ({
  ...spec, kind: "render", expected: expectedOf(spec.family, spec.authority), judge: judge(holdsOf(spec.authority)),
});

export const graphRow = ({ check, ...spec }: GraphRowSpec): ModGraphRow => ({
  ...spec, kind: "graph", expected: expectedOf(spec.family, spec.authority), check: check(holdsOf(spec.authority)),
});
