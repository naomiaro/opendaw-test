// Plain Node must load this file: no SDK value imports.
/**
 * The textbook model the sum, rate and LFO rows judge against. No engine code: each rule is the manual's words, a
 * constant the SDK publishes (pinned against it in `model.test.ts`) or the textbook shape.
 * - A tick reads the modulator value of the quantum holding it, computed at the quantum's start (`modelTimeOfTick`,
 *   measured by the calibration row `edge-saw`); the parameter's own automation is read at the tick itself.
 * - The modulator's turn at frame t from the render start: sync turns (song pulses / the rate's cycle) plus free turns
 *   (song seconds × Hz) plus Phase, both read at the song position (§5 "re-align to the song position"). Shapes start where the textbook does: the sine and the triangle at 0 rising, Saw ↑ at
 *   −1, Saw ↓ at +1, the Square at +1 for the first half turn (the edge-saw calibration fits Saw ↑ so).
 * - Pow bends |raw| to |raw|^(EXPONENT_RANGE^Pow) keeping the sign ("sign preserving", manual §6; the constant is
 *   `LfoModulatorBoxAdapter.ExponentRange`). No row judges a bent shape against it: the fixtures use it, and
 *   `pow-sign-preserving` only to bound how far a raw value's float error moves through the bend.
 * - Each assignment adds depth × folded × amount, folded = raw (bipolar) or raw × 0.5 + 0.5 (unipolar); the sum moves
 *   the parameter's unit value, clamped to 0..1, then through the parameter's own mapping.
 */
import { modelTimeOfTick, PPQN_QUARTER, type TickReading } from "../modulationGrid";
import type { LaneSpec, ModScene, ModulatorSpec, ProbeKey } from "../modulationScene";

export type ProbeMapping = "linear" | "int" | "bool" | "exp";

/** Each Werkstatt probe's mapping (`PROBE_KIND_OF`, pinned by the test); S, a stock dB parameter, has no model */
export const PROBE_MAPPING: Readonly<Record<Exclude<ProbeKey, "S">, ProbeMapping>> = {
  A: "linear", B: "linear", INT: "int", BOOL: "bool", EXP: "exp",
};
/** The probe declarations' ranges (`modulationProbeScripts.ts`, pinned by the test) */
export const INT_MAX = 7;
export const EXP_RANGE = { min: 10, max: 1000 } as const;

/** `LfoShape` (pinned by the test) */
export const LFO_SHAPE = { sine: 0, triangle: 1, sawUp: 2, sawDown: 3, square: 4 } as const;
/** `LfoModulatorBoxAdapter.RatePPQNs`: one cycle in pulses per Sync index, 0 = Off (pinned by the test) */
export const LFO_RATE_PULSES: readonly number[] = [0, 30720, 15360, 7680, 3840, 1920, 960, 640, 480, 320, 240, 160, 120];
/** Sync indices the rows name */
export const RATE = { off: 0, fourBars: 2, twoBars: 3, oneBar: 4, quarter: 6, eighth: 8, sixteenth: 10 } as const;
/** `LfoModulatorBoxAdapter.ExponentRange` (pinned by the test) */
export const EXPONENT_RANGE = 8;

/**
 * Float budget of a model fit: the expectation is f64, the engine's path is f32 (shape, fold, amount, depth, sum: five
 * roundings of at most half an ulp of a value ≤ 1) plus the engine's 11th-degree sine (≤ 6e-8): 8 ulp at 1.0.
 */
export const MODEL_TOL = 2 ** -20;
/** A tick whose turn sits this close to a jump of its shape (a saw's wrap, a square's edges) is not judged */
export const EDGE_GUARD_TURNS = 1e-6;

const frac = (x: number): number => x - Math.floor(x);

/** The textbook shape, −1..+1, at `turn` */
export function lfoRaw(shape: number, turn: number): number {
  const f = frac(turn);
  switch (shape) {
    case LFO_SHAPE.sine: return Math.sin(2 * Math.PI * f);
    case LFO_SHAPE.triangle: return (2 / Math.PI) * Math.asin(Math.sin(2 * Math.PI * f));
    case LFO_SHAPE.sawUp: return 2 * f - 1;
    case LFO_SHAPE.sawDown: return 1 - 2 * f;
    case LFO_SHAPE.square: return f < 0.5 ? 1 : -1;
    default: throw new Error(`no textbook shape ${shape}`);
  }
}

/** Turn fractions where the shape jumps */
export function shapeEdges(shape: number): readonly number[] {
  if (shape === LFO_SHAPE.sawUp || shape === LFO_SHAPE.sawDown) return [0];
  if (shape === LFO_SHAPE.square) return [0, 0.5];
  return [];
}

export function nearEdge(shape: number, turn: number): boolean {
  const f = frac(turn);
  return shapeEdges(shape).some((edge) => {
    const d = Math.abs(f - edge);
    return Math.min(d, 1 - d) < EDGE_GUARD_TURNS;
  });
}

/** Sign-preserving bend: |v|^(EXPONENT_RANGE^control) */
export function bend(value: number, control: number): number {
  if (control === 0) return value;
  const magnitude = Math.abs(value) ** (EXPONENT_RANGE ** control);
  return value < 0 ? -magnitude : magnitude;
}

/** A lane's value at `pulse`: linear between points (a step point holds until the next), the ends held */
export function laneValueAt(points: LaneSpec["points"], pulse: number): number {
  if (points.length === 0) throw new Error("a lane has no points");
  const sorted = [...points].sort((a, b) => a.pulse - b.pulse);
  if (pulse <= sorted[0].pulse) return Math.fround(sorted[0].value);
  for (let i = 0; i + 1 < sorted.length; i++) {
    const a = sorted[i], b = sorted[i + 1];
    if (pulse < b.pulse) {
      if (a.interpolation === "step" || b.pulse === a.pulse) return Math.fround(a.value);
      return Math.fround(a.value) + (Math.fround(b.value) - Math.fround(a.value)) * (pulse - a.pulse) / (b.pulse - a.pulse);
    }
  }
  return Math.fround(sorted[sorted.length - 1].value);
}

export interface ModelGrid {
  rate: number;
  bpm: number;
  startPulse: number;
}

export const pulseOfFrame = (grid: ModelGrid, frame: number): number =>
  grid.startPulse + frame * grid.bpm * PPQN_QUARTER / (60 * grid.rate);

const required = (spec: ModulatorSpec, name: string): number => {
  const value = spec.settings[name];
  if (typeof value !== "number") throw new Error(`the model needs "${spec.key}".${name} stated, given ${String(value)}`);
  return value;
};

const modulatorLane = (scene: ModScene, key: string, field: string): LaneSpec | undefined =>
  (scene.lanes ?? []).find(({ target }) => "modulator" in target && target.modulator.key === key && target.modulator.field === field);

/** Seconds from the song's start to `pulse` at the grid's constant tempo */
export const secondsOfPulse = (grid: ModelGrid, pulse: number): number => pulse * 60 / (grid.bpm * PPQN_QUARTER);

/**
 * The LFO's turn at `frame` from the render start, Phase included. Both rates read the song position ("re-align to
 * the song position", manual §5): sync turns are its pulses / the rate's cycle, free turns its seconds × Hz, so a
 * render from a later start lands where a render from the song's start passes.
 */
export function lfoTurn(spec: ModulatorSpec, grid: ModelGrid, frame: number): number {
  const sync = LFO_RATE_PULSES[required(spec, "rateSync")];
  if (sync === undefined) throw new Error(`"${spec.key}" names Sync index ${spec.settings.rateSync}, which does not exist`);
  const hz = Math.fround(required(spec, "rateAbsolute"));
  const pulses = pulseOfFrame(grid, frame);
  return (sync === 0 ? 0 : pulses / sync) + secondsOfPulse(grid, pulses) * hz + Math.fround(required(spec, "phase"));
}

export interface ModulatorReading {
  /** depth-less contribution: folded × amount */
  output: number;
  /** the shape sits on a jump at this frame: the reading is not judged */
  ambiguous: boolean;
}

/** An LFO's folded, ranged output at model frame `frame` (the start of the tick's quantum) */
export function lfoOutput(scene: ModScene, spec: ModulatorSpec, grid: ModelGrid, frame: number): ModulatorReading {
  if (spec.kind !== "lfo") throw new Error(`the model covers LFOs only, "${spec.key}" is a ${spec.kind}`);
  if (spec.bipolar === undefined || spec.amount === undefined) throw new Error(`the model needs "${spec.key}"'s bipolar and amount stated`);
  for (const lane of scene.lanes ?? []) {
    if ("modulator" in lane.target && lane.target.modulator.key === spec.key && !["amount", "exponent"].includes(lane.target.modulator.field)) {
      throw new Error(`the model covers lanes on amount and exponent only, not "${spec.key}".${lane.target.modulator.field}`);
    }
  }
  const shape = required(spec, "shape");
  const turn = lfoTurn(spec, grid, frame);
  const pulse = pulseOfFrame(grid, frame);
  const exponentLane = modulatorLane(scene, spec.key, "exponent");
  const control = exponentLane === undefined ? Math.fround(required(spec, "exponent")) : 2 * laneValueAt(exponentLane.points, pulse) - 1;
  const raw = bend(lfoRaw(shape, turn), control);
  const folded = spec.bipolar ? raw : raw * 0.5 + 0.5;
  const amountLane = modulatorLane(scene, spec.key, "amount");
  const amount = amountLane === undefined ? Math.fround(spec.amount) : laneValueAt(amountLane.points, pulse);
  return { output: folded * amount, ambiguous: nearEdge(shape, turn) };
}

/** The unit value a probe holds unmodulated: its lane at the tick, else its stored base as the mapping stores it */
export function baseUnit(scene: ModScene, probe: Exclude<ProbeKey, "S">, pulse: number): number {
  const lane = (scene.lanes ?? []).find(({ target }) => "probe" in target && target.probe === probe);
  if (lane !== undefined) return laneValueAt(lane.points, pulse);
  const stored = scene.probeBase[probe];
  if (stored === undefined) throw new Error(`the model needs probe ${probe}'s base stated`);
  switch (PROBE_MAPPING[probe]) {
    case "linear": return Math.fround(stored);
    case "int": return Math.round(stored * INT_MAX) / INT_MAX;
    case "bool": return Math.round(stored);
    // stored in Hz as f32, read back through the mapping: the unit value within 1e-8
    case "exp": return stored;
  }
}

/** The probe's output for a unit value: the mapping the bridge applies (`ValueMapping` linearInteger / exponential) */
export function mapProbe(probe: Exclude<ProbeKey, "S">, unit: number): number {
  switch (PROBE_MAPPING[probe]) {
    case "linear": return unit;
    case "int": return Math.round(unit * INT_MAX);
    case "bool": return Math.round(unit);
    case "exp": return unit <= 0 ? EXP_RANGE.min : unit >= 1 ? EXP_RANGE.max : Math.exp(unit * Math.log(EXP_RANGE.max / EXP_RANGE.min)) * EXP_RANGE.min;
  }
}

/** A probe value's unit, inverting the exponential mapping */
export const expUnitOf = (value: number): number => Math.log(value / EXP_RANGE.min) / Math.log(EXP_RANGE.max / EXP_RANGE.min);

export interface ModelTick {
  /** the unit value before the clamp */
  sum: number;
  unit: number;
  value: number;
  ambiguous: boolean;
}

/** An integer or switch probe's unit this close to a rounding boundary is not judged */
const ROUND_GUARD = MODEL_TOL * 4;

/** The model's reading of `probe` at every tick of a slice render of `scene` */
export function modelTicks(scene: ModScene, probe: Exclude<ProbeKey, "S">, ticks: readonly TickReading[], grid: ModelGrid): ModelTick[] {
  if ((scene.lanes ?? []).some(({ target }) => "tempo" in target || "depthOf" in target)) {
    throw new Error("the model covers no tempo lane and no depth lane");
  }
  const specs = new Map(scene.modulators.map((spec) => [spec.key, spec]));
  const own = scene.assignments.filter(({ to }) => "probe" in to && to.probe === probe);
  if (scene.assignments.some(({ to }) => !("probe" in to))) throw new Error("the model covers assignments to probes only");
  return ticks.map((tick) => {
    const frame = modelTimeOfTick(tick.frame);
    let sum = baseUnit(scene, probe, tick.pulse);
    let ambiguous = false;
    for (const assignment of own) {
      const spec = specs.get(assignment.from);
      if (spec === undefined) throw new Error(`an assignment names "${assignment.from}", which the scene does not declare`);
      if (assignment.enabled === false || spec.enabled === false) continue;
      const reading = lfoOutput(scene, spec, grid, frame);
      sum += Math.fround(assignment.depth) * reading.output;
      ambiguous ||= reading.ambiguous;
    }
    const unit = Math.min(1, Math.max(0, sum));
    const mapping = PROBE_MAPPING[probe];
    if (mapping === "int" || mapping === "bool") {
      const scaled = unit * (mapping === "int" ? INT_MAX : 1);
      ambiguous ||= Math.abs(scaled - Math.floor(scaled) - 0.5) < ROUND_GUARD * INT_MAX;
    }
    return { sum, unit, value: mapProbe(probe, unit), ambiguous };
  });
}
