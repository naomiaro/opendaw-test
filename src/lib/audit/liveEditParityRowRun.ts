/** Renders one row of the live edit parity audit and judges it; and the gates that say the instrument itself works */
import type { UUID } from "@opendaw/lib-std";
import type { Project } from "@opendaw/studio-core";
import { AUDIBLE_CHANGE_DB, judgeRow, readSpan, SOUNDING_DB, type RowJudgement } from "./liveEditParity";
import {
  buildProject, EDIT_QUANTUM, END_QUANTUM, QUANTUM, renderCopy, renderLive, renderWorker, workletBudget,
} from "./liveEditParityRun";
import { bindEdits, stepsToCheck } from "./liveEditParityRows";
import { buildBase, unitOf } from "./liveEditParityRows/base";
import type { BaseId, BaseRefs, ParityRow, Tamper } from "./liveEditParityRows/types";

export interface Base { project: Project; refs: BaseRefs }

/** The base, built once on a copy of the booted project that stays alive for the run */
export function createBase(booted: Project, id: BaseId, samples: readonly [UUID.Bytes, UUID.Bytes]): Base {
  const project = booted.copy();
  try {
    return { project, refs: buildBase(project, id, samples) };
  } catch (cause) {
    project.terminate();
    throw cause;
  }
}

const peakDb = (channel: Float32Array): number => 20 * Math.log10(channel.reduce((peak, x) => Math.max(peak, Math.abs(x)), 0));

/** Throws unless the base survives a save and load, sounds on both sides, and renders the same through both engines' paths */
export async function checkBase({ project }: Base, rate: number): Promise<string> {
  const copy = project.copy();
  try {
    const [boxes, copied] = [project.boxGraph.boxes().length, copy.boxGraph.boxes().length];
    if (boxes !== copied) throw new Error(`the base holds ${boxes} boxes, its copy ${copied}`);
    if (project.boxGraph.checksum().join() !== copy.boxGraph.checksum().join()) throw new Error("the base's checksum differs from its copy's");
  } finally {
    copy.terminate();
  }
  const live = await renderLive(project, rate, () => {}, []);
  live.dispose();
  const worker = await renderWorker(project, rate, live.latencyFrames);
  const levels = worker.map(peakDb);
  if (levels.some((level) => !(level > SOUNDING_DB && level < 0))) {
    throw new Error(`the base peaks at ${levels.map((x) => x.toFixed(1)).join(" / ")} dBFS, expected ${SOUNDING_DB}..0 on both sides`);
  }
  const read = readSpan(worker, live.channels, 0, END_QUANTUM * QUANTUM - live.latencyFrames, live.latencyFrames);
  if (!read.equal) throw new Error(`worklet and worker differ without an edit: ${read.peakDb.toFixed(1)} dBFS at ${read.firstDiff}..${read.lastDiff}`);
  return `worklet = worker, peaks ${levels.map((x) => x.toFixed(1)).join(" / ")} dBFS`;
}

const tamperCopy = (tamper: Tamper | null, refs: BaseRefs) => (copy: Project): void => {
  const db = tamper === "copy-without-edit" ? -6 : tamper === "copy-louder" ? -17.99 : null;
  if (db !== null) copy.editing.modify(() => unitOf(copy, refs).volume.setValue(db));
};

const oneQuantumLate = (channels: Float32Array[]): Float32Array[] => channels.map((channel) => {
  const out = channel.slice();
  const from = EDIT_QUANTUM * QUANTUM;
  out.set(channel.subarray(from, channel.length - QUANTUM), from + QUANTUM);
  return out;
});

/** `rowsToCome` keep their worklet renders: a finding past the budget is still a finding, with its fault not located */
export async function runRow(row: ParityRow, { project: source, refs }: Base, rate: number, rowsToCome: number): Promise<RowJudgement> {
  const tamper = row.control?.tamper ?? null;
  const setup = (project: Project): void => row.setup(project, refs);
  const edits = bindEdits(row, refs);
  const live = await renderLive(source, rate, setup, edits);
  try {
    const plain = buildProject(source, setup, []);
    let unedited: Float32Array[];
    try {
      unedited = await renderWorker(plain.project, rate, live.latencyBefore);
    } finally {
      plain.project.terminate();
    }
    const soundAfter = async (steps: number): Promise<Float32Array[]> => {
      const { project } = buildProject(source, setup, edits.slice(0, steps));
      try {
        return await renderWorker(project, rate, live.latencyFrames);
      } finally {
        project.terminate();
      }
    };
    for (const step of stepsToCheck(row)) {
      const [before, after] = [await soundAfter(step), await soundAfter(step + 1)];
      const { peakDb: change } = readSpan(before, after, 0, before[0].length);
      if (!(change > AUDIBLE_CHANGE_DB)) throw new Error(`step ${step} changes nothing one can hear (${change.toFixed(1)} dBFS)`);
    }
    const built = buildProject(source, setup, tamper === "fresh-without-edit" ? [] : edits);
    let fresh: Float32Array[];
    let freshChecksum: Int8Array;
    try {
      freshChecksum = built.project.boxGraph.checksum();
      fresh = await renderWorker(built.project, rate, live.latencyFrames);
    } finally {
      built.project.terminate();
    }
    const input = {
      rate, firstEdit: edits[0].quantum, lastEdit: edits[edits.length - 1].quantum,
      latencyBefore: live.latencyBefore, latencyFrames: live.latencyFrames,
      live: tamper === "live-late" ? oneQuantumLate(live.channels) : live.channels,
      copy: await renderCopy(live.edited, rate, live.latencyFrames, tamperCopy(tamper, refs)),
      fresh, unedited, liveChecksum: live.edited.boxGraph.checksum(), freshChecksum,
    };
    const judged = judgeRow(input, row.policy);
    if (judged.verdict !== "differs" || row.control !== undefined) return judged;
    if (!workletBudget.allows(2, rowsToCome)) {
      return { ...judged, fault: "unlocated", detail: `${judged.detail}; no worklet renders left to locate the fault, run this row alone` };
    }
    // a finding: two more worklet renders say which step is at fault
    const freshWorklet = await renderLive(source, rate, setup, [], edits);
    freshWorklet.dispose();
    const copyWorklet = await renderLive(live.edited, rate, () => {}, []);
    copyWorklet.dispose();
    return judgeRow({ ...input, freshWorklet: freshWorklet.channels, copyWorklet: copyWorklet.channels }, row.policy);
  } finally {
    live.dispose();
  }
}

/** A control is OK when it fails in its own way; any other row when it reads same */
export const isOk = (row: ParityRow, { verdict, detail }: RowJudgement): boolean =>
  row.control === undefined ? verdict === "same" : verdict === row.control.expect.verdict && detail.includes(row.control.expect.mention);
