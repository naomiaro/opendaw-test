// Plain Node must load this file: no SDK value imports.
/** Shared readers of the sum, rate and LFO rows: a probe fitted to the textbook model, and verdicts combined. */
import type { MrStatus, MrVerdict } from "../mixerRoutingJudges";
import { judgeSeries, requireFinite, requireMotion } from "../modulationJudges";
import type { TickReading } from "../modulationGrid";
import type { ModulatorSpec, ProbeKey } from "../modulationScene";
import type { TransportRender } from "../modulationTransport";
import { expUnitOf, LFO_SHAPE, MODEL_TOL, modelTicks, PROBE_MAPPING, RATE, type ModelTick } from "./model";
import { ticksOf } from "./read";
import type { ModContext, ModRender } from "./types";

export type ModelProbe = Exclude<ProbeKey, "S">;

export interface FitOptions {
  /** The probe may hold still (a row whose claim is that nothing moves); otherwise it must move */
  still?: boolean;
  /** Judge an exponential probe in its unit space (the value inverted through the mapping) */
  unitSpace?: boolean;
}

export interface Fit {
  verdict: MrVerdict;
  ticks: TickReading[];
  model: ModelTick[];
  /** The judged readings (ambiguous ticks left out) and their expectations, in the judged space */
  got: number[];
  expected: number[];
}

/** Fits `probe`'s ticks to the model, ambiguous ticks (on a shape's jump, at a rounding boundary) left out */
export function fitProbe(holds: MrStatus, render: TransportRender, spec: ModRender, probe: ModelProbe, ctx: ModContext,
  opts: FitOptions = {}): Fit {
  const ticks = ticksOf(render, spec, probe, ctx);
  const model = modelTicks(spec.scene, probe, ticks, { rate: ctx.rate, bpm: spec.scene.bpm, startPulse: spec.startPulse ?? 0 });
  const unitSpace = opts.unitSpace === true;
  if (unitSpace && PROBE_MAPPING[probe] !== "exp") throw new Error(`probe ${probe} is not exponential: no unit space to judge in`);
  const got: number[] = [];
  const expected: number[] = [];
  ticks.forEach((tick, i) => {
    if (model[i].ambiguous) return;
    got.push(unitSpace ? expUnitOf(tick.value) : tick.value);
    expected.push(unitSpace ? model[i].unit : model[i].value);
  });
  requireFinite(got, `probe ${probe}`);
  const judged = got.length;
  if (judged < ticks.length / 2) throw new Error(`probe ${probe}: only ${judged} of ${ticks.length} ticks are off the model's jumps`);
  if (opts.still !== true) requireMotion(got, `probe ${probe}`);
  const exact = PROBE_MAPPING[probe] === "int" || PROBE_MAPPING[probe] === "bool";
  const verdict = judgeSeries(holds, got, expected, exact ? 0 : MODEL_TOL);
  return {
    verdict: {
      ...verdict,
      figure: `${probe}: ${verdict.figure}${judged < ticks.length ? ` (${ticks.length - judged} ticks on a jump left out)` : ""}`,
    },
    ticks, model, got, expected,
  };
}

/** Holds when every part holds; the figures joined, the values prefixed by each part's label */
export function allOf(holds: MrStatus, parts: readonly { label: string; verdict: MrVerdict }[]): MrVerdict {
  const values: Record<string, number | null> = {};
  for (const { label, verdict } of parts) {
    for (const [key, value] of Object.entries(verdict.values)) values[`${label}.${key}`] = value;
  }
  return {
    status: parts.length > 0 && parts.every(({ verdict }) => verdict.status === holds) ? holds : "differs",
    figure: parts.map(({ label, verdict }) => `${label} ${verdict.status === holds ? "holds" : "differs"}: ${verdict.figure}`).join("; "),
    values,
  };
}

/** A plain condition as a part of `allOf` */
export const condition = (holds: MrStatus, ok: boolean, figure: string, values: Record<string, number | null> = {}): MrVerdict =>
  ({ status: ok ? holds : "differs", figure, values });

export function requireRenders(id: string, renders: readonly TransportRender[], count: number): void {
  if (renders.length !== count) throw new Error(`${id} got ${renders.length} renders, expected ${count}`);
}

/** An LFO spec with every setting the model needs stated: a sine at 1/4, Phase 0, Pow at its centre, bipolar, Range 1 */
export function lfoSpec(key: string, settings: Partial<Record<"shape" | "rateSync" | "rateAbsolute" | "phase" | "exponent", number>> = {},
  common: Partial<Pick<ModulatorSpec, "bipolar" | "amount" | "enabled">> = {}): ModulatorSpec {
  return {
    key, kind: "lfo", bipolar: true, amount: 1, ...common,
    settings: { shape: LFO_SHAPE.sine, rateSync: RATE.quarter, rateAbsolute: 0, phase: 0, exponent: 0, ...settings },
  };
}
