import type { UUID } from "@opendaw/lib-std";
import type { Project } from "@opendaw/studio-core";
import type { RowJudgement, RowPolicy } from "../liveEditParity";

export const PARITY_FAMILIES = ["control", "mixer", "effects", "instruments", "notes", "automation", "regions", "stretch", "timeline", "sequences"] as const;
export type ParityFamily = (typeof PARITY_FAMILIES)[number];
export type BaseId = "notes" | "audio";

/** What a base project holds, by uuid: a copy's boxes are new instances under the same uuids */
export interface BaseRefs {
  /** The edited unit (panned hard left), its track and its two regions: 0..split and split..end */
  unit: UUID.Bytes;
  track: UUID.Bytes;
  regions: readonly [UUID.Bytes, UUID.Bytes];
  /** The first region's note events in song order; empty on the audio base */
  notes: readonly UUID.Bytes[];
  /** The bystander's unit, panned hard right */
  bystander: UUID.Bytes;
  group: { bus: UUID.Bytes; unit: UUID.Bytes };
  fx: { bus: UUID.Bytes; unit: UUID.Bytes };
  /** The second sample, on no region: its boxes come with the edit that uses it */
  spareSample: UUID.Bytes;
}

export type Build = (project: Project, refs: BaseRefs) => void;

/** What a control changes behind the judge's back */
export type Tamper = "fresh-without-edit" | "copy-without-edit" | "live-late" | "copy-louder";

export interface ParityRow {
  id: string;
  family: ParityFamily;
  base: BaseId;
  label: string;
  setup: Build;
  edits: readonly { quantum: number; apply: Build }[];
  policy: RowPolicy;
  /** The debug note of a finding already recorded: counted apart, never as a pass (`isKnownFinding`) */
  knownFinding?: string;
  /** Steps of a sequence that change nothing one can hear by themselves, and why. Every other step must */
  quietSteps?: Readonly<Record<number, string>>;
  /** The steps to check where checking every one says no more */
  checkedSteps?: readonly number[];
  control?: { tamper: Tamper | null; expect: Pick<RowJudgement, "verdict"> & { mention: string } };
}

export const NO_SETUP: Build = () => {};

export const exact = (reason: string, over: Partial<RowPolicy> = {}): RowPolicy =>
  ({ settleSeconds: 0.05, reason, runningOn: "exact", bystander: "untouched", ...over });

/** One edit at the first edit quantum */
export const single = (
  family: ParityFamily, base: BaseId, id: string, label: string, apply: Build, policy: RowPolicy, setup: Build = NO_SETUP,
): ParityRow => ({ id: `${family}-${id}`, family, base, label, setup, edits: [{ quantum: 375, apply }], policy });
