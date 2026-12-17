// Plain Node must load this file: no SDK value imports (boxes and adapters are read structurally, types only).
/**
 * The header menu (manual §11), as graph rows: each builds its scene on a throwaway copy (`ModGraphIO.withScene`), runs
 * `project.api.modulation.replace / duplicate / delete` in a transaction and reads the graph after the commit. The
 * scene's LFO settings differ from a fresh modulator's defaults (checked, or the row errors), so a menu entry that
 * made a default modulator, or carried a setting it should drop, cannot read as a pass. Replace also renders the copy
 * afterwards: the new modulator must move both probes it inherited.
 */
import type { Box } from "@opendaw/lib-box";
import type { Project } from "@opendaw/studio-core";
import type { ModulatorBox } from "@opendaw/studio-adapters";
import type { MrStatus, MrVerdict } from "../mixerRoutingJudges";
import { MOTION_FLOOR, requireFinite } from "../modulationJudges";
import type { AppliedModScene, ModScene } from "../modulationScene";
import { allOf, condition } from "./fit";
import { LFO_SHAPE, RATE } from "./model";
import { stemOf } from "./read";
import { graphRow, type ModAnyRow, type ModGraphIO } from "./types";

type Readable = { getValue(): unknown };
type Hub = { pointerHub: { incoming(): { box: Box }[] } };
type Pointer = { targetAddress: { match<R>(m: { none: () => R; some: (address: { toString(): string }) => R }): R } };

/** A field of a box by name, read without the box's class */
function fieldOf(box: Box, name: string): Readable {
  const field = (box as unknown as Record<string, unknown>)[name];
  if (field === null || typeof field !== "object" || typeof (field as Partial<Readable>).getValue !== "function") {
    throw new Error(`${box.name} has no field "${name}"`);
  }
  return field as Readable;
}
const valueOf = (box: Box, name: string): unknown => fieldOf(box, name).getValue();
const hubOf = (box: Box, name: string): Hub => (box as unknown as Record<string, Hub>)[name];
const incoming = (box: Box, name: string): Box[] => hubOf(box, name).pointerHub.incoming().map((pointer) => pointer.box);
const pointsAt = (box: Box, name: string): string =>
  ((box as unknown as Record<string, Pointer>)[name]).targetAddress.match({ none: () => "nowhere", some: (address) => address.toString() });
const idOf = (box: Box): string => box.address.toString();
const onGraph = (copy: Project, box: Box): boolean => copy.boxGraph.findBox(box.address.uuid).nonEmpty();

function modulatorOf(copy: Project, applied: AppliedModScene, key: string): ModulatorBox {
  const uuid = applied.modulators.get(key);
  if (uuid === undefined) throw new Error(`the scene created no modulator "${key}"`);
  return copy.boxGraph.findBox(uuid).unwrap(`modulator "${key}" is not on the copy`) as ModulatorBox;
}

const BASE = 0.5;
/** Every LFO setting off a fresh LFO's default (checked in each row) */
const LFO_SETTINGS = { shape: LFO_SHAPE.triangle, rateSync: RATE.eighth, rateAbsolute: 0.5, phase: 0.3, exponent: 0.2 };
const COMMON = { enabled: true, bipolar: false, amount: 0.7 };
const COMMON_NAMES = ["label", "index", "enabled", "bipolar", "amount"];
/** The settings an LFO and a Random share by name: Replace must not carry them over */
const SHARED_WITH_RANDOM = ["rateSync", "rateAbsolute", "phase"];

/** An LFO on A (with a depth lane, depth 0.6 against 0.3 stored) and on B, plus `extra` */
const sceneWith = (extra: Partial<ModScene> = {}): ModScene => ({
  bpm: 240, probeBase: { A: BASE, B: BASE },
  modulators: [{ key: "m", kind: "lfo", settings: { ...LFO_SETTINGS }, ...COMMON }, ...(extra.modulators ?? [])],
  assignments: [
    { from: "m", to: { probe: "A" }, depth: 0.3, key: "a" },
    { from: "m", to: { probe: "B" }, depth: -0.2, key: "b" },
    ...(extra.assignments ?? []),
  ],
  lanes: [{ target: { depthOf: "a" }, points: [{ pulse: 0, value: 0.8 }] }],
});

/** Throws when a fresh modulator's default equals a setting the row relies on being different */
function requireOffDefault(original: Box, fresh: Box, names: readonly string[], what: string): void {
  for (const name of names) {
    if (Object.is(valueOf(original, name), valueOf(fresh, name))) {
      throw new Error(`${what}: the scene's ${name} equals a fresh ${fresh.name}'s default (${String(valueOf(fresh, name))}): the check proves nothing`);
    }
  }
}

const differing = (a: Box, b: Box, names: readonly string[]): string[] => names.filter((name) => !Object.is(valueOf(a, name), valueOf(b, name)));

/** What a modulator's targets read: each assignment's id, depth and target; each lane's id and target */
function targetsOf(modulator: Box): { assignments: Map<string, string>; lanes: Map<string, string> } {
  return {
    assignments: new Map(incoming(modulator, "assignments").map((box) => [idOf(box), `${String(valueOf(box, "depth"))} → ${pointsAt(box, "target")}`])),
    lanes: new Map(incoming(modulator, "tracks").map((box) => [idOf(box), pointsAt(box, "target")])),
  };
}
const sameMap = (a: Map<string, string>, b: Map<string, string>): boolean => a.size === b.size && [...a].every(([key, value]) => b.get(key) === value);

const spanOf = (values: Float32Array): number => {
  requireFinite(values, "a probe after the replace");
  let lo = Infinity, hi = -Infinity;
  for (const value of values) { lo = Math.min(lo, value); hi = Math.max(hi, value); }
  return values.length === 0 ? 0 : hi - lo;
};

const replaceCheck = (holds: MrStatus) => (io: ModGraphIO): Promise<MrVerdict> =>
  io.withScene(sceneWith(), async (copy, rig, applied) => {
    const { editing, api } = copy;
    const old = modulatorOf(copy, applied, "m");
    const header = new Map(COMMON_NAMES.map((name) => [name, valueOf(old, name)]));
    const shared = new Map(SHARED_WITH_RANDOM.map((name) => [name, valueOf(old, name)]));
    const before = targetsOf(old);
    if (before.assignments.size !== 2 || before.lanes.size !== 1) {
      throw new Error(`before Replace the LFO holds ${before.assignments.size} assignments and ${before.lanes.size} lanes, expected 2 and 1`);
    }
    const kind = api.modulation.kinds.find((candidate) => candidate.boxName === "RandomModulatorBox");
    if (kind === undefined) throw new Error("no Random among the modulator kinds");
    const replacement = editing.modify(() => api.modulation.replace(old, kind)).unwrap("Replace returned nothing");
    const after = targetsOf(replacement);
    const rendered = await io.render(copy, rig, ["A", "B"], 1);
    const spans = (["A", "B"] as const).map((probe) => spanOf(stemOf(rendered, ["A", "B"], probe)));
    const fresh = editing.modify(() => api.modulation.createRandom("fresh")).unwrap("createRandom returned nothing");
    for (const name of SHARED_WITH_RANDOM) {
      if (Object.is(shared.get(name), valueOf(fresh, name))) throw new Error(`the LFO's ${name} equals a fresh Random's default: the check proves nothing`);
    }
    const changedHeader = COMMON_NAMES.filter((name) => !Object.is(valueOf(replacement, name), header.get(name)));
    const carried = differing(replacement, fresh, SHARED_WITH_RANDOM);
    return allOf(holds, [
      { label: "kind", verdict: condition(holds, replacement.name === kind.boxName && !onGraph(copy, old), `a ${replacement.name} in place, the LFO ${onGraph(copy, old) ? "still on the graph" : "gone"}`) },
      { label: "header", verdict: condition(holds, changedHeader.length === 0, changedHeader.length === 0 ? "label, index, enabled, bipolar and Range kept" : `changed: ${changedHeader.join(", ")}`) },
      { label: "targets", verdict: condition(holds, sameMap(before.assignments, after.assignments), `${after.assignments.size} of ${before.assignments.size} assignments kept with their depths and targets`) },
      { label: "depth lane", verdict: condition(holds, sameMap(before.lanes, after.lanes), `${after.lanes.size} of ${before.lanes.size} depth lanes under the new modulator, on the same depth`) },
      { label: "own settings", verdict: condition(holds, carried.length === 0, carried.length === 0 ? "Sync, Free and Phase at a fresh Random's defaults" : `carried over: ${carried.join(", ")}`) },
      { label: "render", verdict: condition(holds, spans.every((span) => span >= MOTION_FLOOR), `A spans ${spans[0].toFixed(4)}, B ${spans[1].toFixed(4)}`, { spanA: spans[0], spanB: spans[1] }) },
    ]);
  });

const SETTINGS_NAMES = [...Object.keys(LFO_SETTINGS), "enabled", "bipolar", "amount"];

const duplicateCheck = (holds: MrStatus) => (io: ModGraphIO): Promise<MrVerdict> =>
  io.withScene(sceneWith(), (copy, _rig, applied) => {
    const { editing, api } = copy;
    const original = modulatorOf(copy, applied, "m");
    const before = targetsOf(original);
    const twin = editing.modify(() => api.modulation.duplicate(original)).unwrap("Duplicate returned nothing");
    const fresh = editing.modify(() => api.modulation.createLfo("fresh")).unwrap("createLfo returned nothing");
    requireOffDefault(original, fresh, [...Object.keys(LFO_SETTINGS), "bipolar", "amount"], "duplicate-no-targets");
    const changed = twin.name === original.name ? differing(twin, original, SETTINGS_NAMES) : ["kind"];
    const twinTargets = targetsOf(twin);
    const kept = targetsOf(original);
    return allOf(holds, [
      { label: "copy", verdict: condition(holds, twin.name === original.name && idOf(twin) !== idOf(original), `a new ${twin.name}`) },
      { label: "settings", verdict: condition(holds, changed.length === 0, changed.length === 0 ? "every setting the original's" : `differs in ${changed.join(", ")}`) },
      { label: "no targets", verdict: condition(holds, twinTargets.assignments.size === 0 && twinTargets.lanes.size === 0, `${twinTargets.assignments.size} assignments, ${twinTargets.lanes.size} lanes`) },
      { label: "original", verdict: condition(holds, sameMap(before.assignments, kept.assignments) && sameMap(before.lanes, kept.lanes), `the original keeps ${kept.assignments.size} assignment(s) and ${kept.lanes.size} lane(s)`) },
    ]);
  });

const deleteCheck = (holds: MrStatus) => (io: ModGraphIO): Promise<MrVerdict> =>
  io.withScene(sceneWith({
    modulators: [{ key: "n", kind: "lfo", settings: {} }],
    assignments: [{ from: "n", to: { probe: "A" }, depth: 0.25, key: "c" }],
  }), (copy, _rig, applied) => {
    const { editing, api } = copy;
    const doomed = modulatorOf(copy, applied, "m");
    const survivor = modulatorOf(copy, applied, "n");
    const assignment = (key: string): Box => copy.boxGraph.findBox(applied.assignments.get(key)!).unwrap(`no assignment ${key}`);
    const [a, b, c] = ["a", "b", "c"].map(assignment);
    if (incoming(doomed, "assignments").length !== 2) throw new Error("before Delete the LFO does not hold its two assignments");
    const survivorBefore = targetsOf(survivor);
    editing.modify(() => api.modulation.delete(doomed));
    const left = [a, b].filter((box) => onGraph(copy, box)).length;
    const survivorAfter = targetsOf(survivor);
    return allOf(holds, [
      { label: "modulator", verdict: condition(holds, !onGraph(copy, doomed), onGraph(copy, doomed) ? "still on the graph" : "gone") },
      { label: "its assignments", verdict: condition(holds, left === 0, `${left} of 2 left on the graph`, { left }) },
      { label: "others", verdict: condition(holds, onGraph(copy, c) && sameMap(survivorBefore.assignments, survivorAfter.assignments), `the other LFO's assignment ${onGraph(copy, c) ? "kept" : "gone"}`) },
    ]);
  });

const MENU = (sentence: string) => `manual §11: "${sentence}"`;

export const MENU_ROWS: readonly ModAnyRow[] = [
  graphRow({
    id: "replace-keeps-targets-depths-automation", family: "menu", label: "Replace keeps targets, depths and depth lanes, drops the old kind's settings",
    claim: `${MENU("Replace with turns the modulator into another kind in place. The targets, their depths and their depth automation all survive. The old kind's own settings do not")} (an LFO on A and B, a depth lane on A, replaced with a Random; then rendered)`,
    authority: "manual", check: replaceCheck,
  }),
  graphRow({
    id: "duplicate-no-targets", family: "menu", label: "Duplicate copies the settings, not the targets",
    claim: MENU("Duplicate makes a copy with the same settings and no targets"),
    authority: "manual", check: duplicateCheck,
  }),
  graphRow({
    id: "delete-removes-assignments", family: "menu", label: "Delete removes the modulator and its assignments",
    claim: `${MENU("Delete removes the modulator and every assignment on it")} (another modulator's assignment to the same probe stays)`,
    authority: "manual", check: deleteCheck,
  }),
];
