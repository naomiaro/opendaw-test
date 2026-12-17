// Plain Node must load this file: no SDK value imports.
/**
 * Test fixtures for the sum, rate and LFO rows: a render synthesised from the textbook model (`model.ts`) at a render's
 * own settings, each probe stem holding, from every update tick on, the model's value for that tick. Tests only.
 */
import { describe, expect, it } from "vitest";
import { pulseToFrame, tickPulses } from "../modulationGrid";
import type { ModScene, ProbeKey } from "../modulationScene";
import type { TransportRender } from "../modulationTransport";
import { modelTicks } from "./model";
import type { ModelProbe } from "./fit";
import type { ModAnyRow, ModRender, ModRow } from "./types";

export const RATES = [48000, 44100] as const;

export const framesOf = (spec: ModRender, rate: number): number => Math.ceil((spec.seconds ?? 1) * rate);

/** `frames` defaults to the render's own length */
export function synthStem(spec: ModRender, probe: ModelProbe, rate: number, frames: number = framesOf(spec, rate)): Float32Array {
  const grid = { rate, bpm: spec.scene.bpm, startPulse: spec.startPulse ?? 0, frames };
  const ticks = tickPulses(grid).map((pulse) => ({ pulse, frame: pulseToFrame(grid, pulse), value: 0 }));
  const model = modelTicks(spec.scene, probe, ticks, grid);
  const out = new Float32Array(grid.frames);
  ticks.forEach((tick, i) => out.fill(model[i].value, Math.max(0, Math.ceil(tick.frame))));
  return out;
}

/** Every probe of `spec` from the model, except those given in `stems` */
export function synthRender(spec: ModRender, rate: number, stems: Partial<Record<ProbeKey, Float32Array>> = {}): TransportRender {
  return {
    channels: spec.probes.flatMap((probe) => {
      const given = stems[probe];
      if (given === undefined && probe === "S") throw new Error("probe S has no model: give its stem");
      const stem = given ?? synthStem(spec, probe as ModelProbe, rate);
      return [stem, stem.slice()];
    }),
    marks: [],
  };
}

export const withScene = (spec: ModRender, change: (scene: ModScene) => void): ModRender => {
  const scene = structuredClone(spec.scene);
  change(scene);
  return { ...spec, scene };
};

export const lfoOf = (scene: ModScene, key: string) => {
  const spec = scene.modulators.find((candidate) => candidate.key === key);
  if (spec === undefined) throw new Error(`no modulator ${key}`);
  return spec;
};

export function renderRowOf(rows: readonly ModAnyRow[], id: string): ModRow {
  const row = rows.find((candidate) => candidate.id === id);
  if (row === undefined || row.kind !== "render") throw new Error(`no render row ${id}`);
  return row;
}

/**
 * For each row named in `perturbations`: at both rates it reads its `expected` on renders synthesised from its own
 * renders' model, and `differs` once the perturbation (one setting changed, applied to render `i`'s scene) is
 * synthesised in their place.
 */
export function describeModelRows(rows: readonly ModAnyRow[], perturbations: Record<string, (scene: ModScene, i: number) => void>): void {
  for (const [id, perturb] of Object.entries(perturbations)) {
    describe(id, () => {
      const row = renderRowOf(rows, id);
      for (const rate of RATES) {
        it(`reads ${row.expected} on its model at ${rate} Hz`, () => {
          const verdict = row.judge(row.renders.map((spec) => synthRender(spec, rate)), { rate });
          expect(verdict.status, verdict.figure).toBe(row.expected);
        });
        it(`differs with one setting perturbed at ${rate} Hz`, () => {
          const renders = row.renders.map((spec, i) => synthRender(withScene(spec, (scene) => perturb(scene, i)), rate));
          const verdict = row.judge(renders, { rate });
          expect(verdict.status, verdict.figure).toBe("differs");
        });
      }
    });
  }
}

/** A stem `frames` long at a constant tempo from pulse 0 holding, from every update tick on, `valueAt(tick pulse, tick frame)` */
export function synthFromPulse(rate: number, bpm: number, frames: number, valueAt: (pulse: number, frame: number) => number): Float32Array {
  const grid = { rate, bpm, startPulse: 0, frames };
  const out = new Float32Array(frames);
  for (const pulse of tickPulses(grid)) {
    const frame = pulseToFrame(grid, pulse);
    out.fill(valueAt(pulse, frame), Math.max(0, Math.ceil(frame)));
  }
  return out;
}

/** A render whose stems are given in its probes' order (each written to both channels) */
export const renderOfStems = (stems: readonly Float32Array[], marks: TransportRender["marks"] = []): TransportRender =>
  ({ channels: stems.flatMap((stem) => [stem, stem.slice()]), marks });

/**
 * A render of `spec`'s probes, each stem holding from every update tick on the value `valueOf` gives that tick (the
 * ticks of the render's own grid, frames from its start)
 */
export function synthFromTicks(spec: Pick<ModRender, "probes" | "seconds" | "startPulse"> & { scene: Pick<ModScene, "bpm"> }, rate: number,
  valueOf: (probe: ProbeKey, ticks: readonly { pulse: number; frame: number; value: number }[]) => readonly number[]): TransportRender {
  const frames = Math.ceil((spec.seconds ?? 1) * rate);
  const grid = { rate, bpm: spec.scene.bpm, startPulse: spec.startPulse ?? 0, frames };
  const ticks = tickPulses(grid).map((pulse) => ({ pulse, frame: pulseToFrame(grid, pulse), value: 0 }));
  return renderOfStems(spec.probes.map((probe) => {
    const values = valueOf(probe, ticks);
    if (values.length !== ticks.length) throw new Error(`${values.length} values for ${ticks.length} ticks`);
    const out = new Float32Array(frames);
    ticks.forEach((tick, i) => out.fill(values[i], Math.max(0, Math.ceil(tick.frame))));
    return out;
  }));
}

/** A script's marks: the frame each op lands on */
export function marksOf(spec: ModRender): TransportRender["marks"] {
  let frame = 0;
  return spec.script!.map((step) => {
    const mark = { op: step.op, frame };
    if (step.op === "step") frame += step.frames;
    return mark;
  });
}
