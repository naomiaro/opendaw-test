/**
 * The FX containers audit: what `fx-containers-audit-debug-demo.html` renders and how it reads each render. Each row
 * is one claim of the container manuals (FX Bundler, FX Composite, Frequency Split, Mid/Side Split, Stereo Split, in
 * the openDAW checkout's packages/app/manual/public/devices/audio/), built on one Tape unit that plays an in-memory
 * source, rendered offline and judged against a reference render of the same unit.
 *
 * The render contract (the page implements it):
 * - Every render, the reference included, goes through `renderOfflineSlice(project, 0, FX_RENDER_SECONDS, rate,
 *   { mutateCopy: copy => prepareRenderCopy(copy, unitUuid, build) })`: the master Maximizer is removed from the copy
 *   (exactly one, or it throws) and `build` runs on the COPY with the copy's own unit box, resolved by uuid.
 * - A row's reference render runs `row.reference`, or nothing when it is `null` (the bare unit). Each entry of
 *   `row.renders` is one render; `row.judge` receives them in that order.
 * - A build opens its own transactions on `project.editing` (an adapter collection lists a box only after the
 *   transaction that made it committed, so a container and its contents take two).
 *
 * The readers and judges are pure functions over Float32Arrays, tested in Node; the builds are smoke-tested on a
 * box graph. Whether the engine keeps a claim is only measured on the page.
 */
import { asInstanceOf, ValueMapping, type int, type UUID } from "@opendaw/lib-std";
import type { Box, Field } from "@opendaw/lib-box";
import {
  AudioEffectCompositeBox, AudioFxBundlerBox, AudioUnitBox, FrequencySplitBox, MidSideCompositeBox,
} from "@opendaw/studio-boxes";
import {
  AudioCompositeAdapter, AudioFxBundlerDeviceBoxAdapter, DeviceHost, FrequencySplitBoxAdapter, FxBundler,
  PluginAudioEffectAdapter, SchemaParameters, type AudioEffectCompositeCellBoxAdapter, type EffectPointerType,
} from "@opendaw/studio-adapters";
import { EffectFactories, type EffectBox, type EffectFactory, type Project } from "@opendaw/studio-core";
import { audioEffectsFieldOf } from "@/lib/adapterUtils";
import { boolField, floatField, intField } from "@/lib/deviceFields";
import { insertEffectAt } from "@/lib/fxContainers";
import { effectiveUnit } from "@/lib/fxBundlerMacros";
import { bestLag } from "./lagEstimate";
import { removeMasterMaximizer } from "./midiEffectChain";
import { probeSource, sweepSource } from "./exportRegressionSignals";

export type FxRowId =
  | "empty-frequency-split-2" | "empty-frequency-split-3" | "empty-frequency-split-4"
  | "empty-stereo-split" | "empty-mid-side" | "empty-fx-composite" | "empty-bundler"
  | "bundler-equals-chain" | "macro-offset" | "macro-clamp" | "macro-reversed" | "macro-switch"
  | "composite-dry-wet" | "solo-across-layers" | "mid-side-latency-aligned" | "crossover-out-of-order"
  | "control-differs";

export type FxStatus = "as-claimed" | "differs" | "reported";

export type FxVerdict = { status: FxStatus; figure: string; values: Record<string, number | null> };

/** Builds a row's graph on the render copy, on the copy's own unit (see the render contract above) */
export type FxBuild = (project: Project, unit: AudioUnitBox) => void;

/** The in-memory source the unit plays: `sweep` (20 Hz–20 kHz log sweep, both channels) for the spectrum rows,
 *  `probe` (left a 997 Hz sine, right impulses) for the level, stereo and alignment rows */
export type FxSource = "sweep" | "probe";

export const FX_SOURCES: Readonly<Record<FxSource, (sourceRate: number, seconds: number) => [Float32Array, Float32Array]>> = {
  sweep: sweepSource,
  probe: probeSource,
};

/** Long enough for every probe impulse (the last at 3.5 s of source) */
export const FX_RENDER_SECONDS = 4;

export interface FxRender {
  /** What differs between a row's renders, for the page's table */
  readonly label: string;
  readonly build: FxBuild;
}

export interface FxRow {
  readonly id: FxRowId;
  readonly label: string;
  /** The manual's claim, with its section */
  readonly claim: string;
  readonly source: FxSource;
  /** The status a healthy SDK gives: `as-claimed`, `differs` for the positive control, `reported` for no claim */
  readonly expected: FxStatus;
  /** The reference render's build; `null` renders the bare unit */
  readonly reference: FxBuild | null;
  readonly renders: readonly FxRender[];
  readonly judge: (reference: Float32Array[], renders: readonly Float32Array[][], rate: number) => FxVerdict;
}

// ---------------------------------------------------------------------------------------------------------------
// Readers

export interface SampleExactRead {
  equal: boolean;
  /** The earliest frame where any channel differs */
  firstDiffFrame: number | null;
  /** The largest absolute difference; a non-finite difference (a NaN on either side) counts as infinity */
  maxAbs: number;
}

function assertSameShape(a: readonly Float32Array[], b: readonly Float32Array[]): void {
  if (a.length !== b.length) throw new Error(`renders differ in channels (${a.length} vs ${b.length})`);
  a.forEach((channel, index) => {
    if (channel.length !== b[index].length) {
      throw new Error(`channel ${index} differs in length (${channel.length} vs ${b[index].length})`);
    }
  });
}

/** Sample-for-sample comparison of two renders of the same shape (a different shape throws) */
export function sampleExact(a: readonly Float32Array[], b: readonly Float32Array[]): SampleExactRead {
  assertSameShape(a, b);
  let firstDiffFrame: number | null = null;
  let maxAbs = 0;
  a.forEach((channel, index) => {
    const other = b[index];
    for (let frame = 0; frame < channel.length; frame++) {
      if (channel[frame] === other[frame]) continue;
      if (firstDiffFrame === null || frame < firstDiffFrame) firstDiffFrame = frame;
      const difference = Math.abs(channel[frame] - other[frame]);
      maxAbs = Math.max(maxAbs, Number.isFinite(difference) ? difference : Number.POSITIVE_INFINITY);
    }
  });
  return { equal: firstDiffFrame === null, firstDiffFrame, maxAbs };
}

export function maxAbsDiff(a: readonly Float32Array[], b: readonly Float32Array[]): number {
  return sampleExact(a, b).maxAbs;
}

/** RMS of `channel[from, to)` in dB (full scale = 1); silence reads -Infinity. An empty or outside window throws. */
export function rmsDb(channel: Float32Array, from: int, to: int): number {
  if (!(from >= 0 && to <= channel.length && from < to)) {
    throw new Error(`rmsDb: window [${from}, ${to}) is empty or outside 0..${channel.length}`);
  }
  let sum = 0;
  for (let frame = from; frame < to; frame++) sum += channel[frame] * channel[frame];
  return 10 * Math.log10(sum / (to - from));
}

const dbOf = (gain: number): number => 20 * Math.log10(gain);
const gainOf = (db: number): number => 10 ** (db / 20);
const fixed = (value: number, digits = 2): string => (Number.isFinite(value) ? value.toFixed(digits) : String(value));
const finiteOrNull = (value: number): number | null => (Number.isFinite(value) ? value : null);

/** Level reads skip this much at both ends of a render: device ramps at the start, the source's end */
export const SETTLE_SECONDS = 0.25;

function steadyWindow(length: int, rate: number): [int, int] {
  const margin = Math.round(SETTLE_SECONDS * rate);
  if (length <= 2 * margin) throw new Error(`a render of ${length} frames is shorter than its settle margins`);
  return [margin, length - margin];
}

/** The probe's sine sits on the left channel: a level change is read there, against the reference */
function levelChangeDb(reference: Float32Array[], render: Float32Array[], rate: number): number {
  const [from, to] = steadyWindow(reference[0].length, rate);
  return rmsDb(render[0], from, to) - rmsDb(reference[0], from, to);
}

// ---------------------------------------------------------------------------------------------------------------
// Judges

/** A reference quieter than this (its loudest channel, steady window) cannot show a pass-through: a silent unit
 *  renders zeros with and without the device, which would read bit-identical */
export const SILENT_REFERENCE_DB = -40;

/** The `differs` verdict for a silent reference, or null when the reference sounds */
function silentReference(reference: Float32Array[], rate: number): FxVerdict | null {
  const [from, to] = steadyWindow(reference[0].length, rate);
  const loudest = Math.max(...reference.map(channel => rmsDb(channel, from, to)));
  return loudest < SILENT_REFERENCE_DB
    ? { status: "differs", figure: "reference silent", values: { referenceDb: finiteOrNull(loudest) } }
    : null;
}

/** A pass-through: as claimed only when sample-exact */
function judgeExact(reference: Float32Array[], renders: readonly Float32Array[][], rate: number): FxVerdict {
  const silent = silentReference(reference, rate);
  if (silent !== null) return silent;
  const read = sampleExact(reference, renders[0]);
  return {
    status: read.equal ? "as-claimed" : "differs",
    figure: read.equal ? "bit-identical"
      : `first difference at frame ${read.firstDiffFrame}, max |Δ| ${read.maxAbs.toExponential(2)} (${fixed(dbOf(read.maxAbs))} dBFS)`,
    values: { firstDiffFrame: read.firstDiffFrame, maxAbs: finiteOrNull(read.maxAbs) },
  };
}

/** Transparent without being bit-identical: every sample within this (the Mid/Side manual's "transparent"; also
 *  the out-of-order crossover report's "sum-equals-input" and "silence") */
export const TRANSPARENT_ABS = 1e-6;

function judgeTransparent(reference: Float32Array[], renders: readonly Float32Array[][], rate: number): FxVerdict {
  const silent = silentReference(reference, rate);
  if (silent !== null) return silent;
  const maxAbs = maxAbsDiff(reference, renders[0]);
  return {
    status: maxAbs <= TRANSPARENT_ABS ? "as-claimed" : "differs",
    figure: maxAbs === 0 ? "bit-identical" : `max |Δ| ${fixed(dbOf(maxAbs))} dBFS (${maxAbs.toExponential(2)})`,
    values: { maxAbs: finiteOrNull(maxAbs), maxAbsDb: finiteOrNull(dbOf(maxAbs)) },
  };
}

/** The Stereo Tool's `volume` mapping, from its schema's constraints (min −72, mid 0, max +12 dB, decibel scaling:
 *  crates/stock-devices/device-stereo-tool/schema.json); the tests pin it to the mapping the SDK builds */
export const STEREO_TOOL_VOLUME = ValueMapping.decibel(-72, 0, 12);
/** Where every macro row's Stereo Tool knob sits in the reference render: unit 0.5, 0 dB */
const REFERENCE_KNOB = 0.5;
export const LEVEL_TOLERANCE_DB = 0.1;

interface MacroSetting { readonly knob: number; readonly min: number; readonly max: number; readonly macros: readonly number[] }

const MACRO_OFFSET: MacroSetting = { knob: 0.5, min: -0.2, max: 0.2, macros: [0, 0.5, 1] };
const MACRO_CLAMP: MacroSetting = { knob: 0.9, min: 0, max: 0.5, macros: [1] };
const MACRO_REVERSED: MacroSetting = { knob: 0.5, min: 0.2, max: -0.2, macros: [0, 1] };

/** The level change against the reference the manual predicts for the setting at `macro` */
function predictedDb({ knob, min, max }: MacroSetting, macro: number): number {
  return STEREO_TOOL_VOLUME.y(effectiveUnit(knob, min, max, macro)) - STEREO_TOOL_VOLUME.y(REFERENCE_KNOB);
}

function judgeMacroOffset(reference: Float32Array[], renders: readonly Float32Array[][], rate: number): FxVerdict {
  const values: Record<string, number | null> = {};
  const parts: string[] = [];
  let within = true;
  MACRO_OFFSET.macros.forEach((macro, index) => {
    const measured = levelChangeDb(reference, renders[index], rate);
    const predicted = predictedDb(MACRO_OFFSET, macro);
    within &&= Math.abs(measured - predicted) <= LEVEL_TOLERANCE_DB;
    const percent = Math.round(macro * 100);
    values[`measured${percent}`] = finiteOrNull(measured);
    values[`predicted${percent}`] = predicted;
    parts.push(`${percent} %: ${fixed(measured)} dB (predicted ${fixed(predicted)})`);
  });
  return { status: within ? "as-claimed" : "differs", figure: parts.join(", "), values };
}

function judgeMacroClamp(reference: Float32Array[], renders: readonly Float32Array[][], rate: number): FxVerdict {
  const measured = levelChangeDb(reference, renders[0], rate);
  // the claim: the parameter's maximum, whatever the overshoot (knob 0.9 + 0.5 would be unit 1.4)
  const predicted = STEREO_TOOL_VOLUME.y(1) - STEREO_TOOL_VOLUME.y(REFERENCE_KNOB);
  return {
    status: Math.abs(measured - predicted) <= LEVEL_TOLERANCE_DB ? "as-claimed" : "differs",
    figure: `${fixed(measured)} dB at 100 % (the maximum: ${fixed(predicted)})`,
    values: { measured: finiteOrNull(measured), predicted },
  };
}

function judgeMacroReversed(reference: Float32Array[], renders: readonly Float32Array[][], rate: number): FxVerdict {
  const atZero = levelChangeDb(reference, renders[0], rate);
  const atFull = levelChangeDb(reference, renders[1], rate);
  const measuredDrop = atZero - atFull;
  const predictedDrop = predictedDb(MACRO_REVERSED, 0) - predictedDb(MACRO_REVERSED, 1);
  return {
    status: measuredDrop > 0 && Math.abs(measuredDrop - predictedDrop) <= LEVEL_TOLERANCE_DB ? "as-claimed" : "differs",
    figure: `falls ${fixed(measuredDrop)} dB from 0 % to 100 % (predicted ${fixed(predictedDrop)})`,
    values: { atZero: finiteOrNull(atZero), atFull: finiteOrNull(atFull), measuredDrop: finiteOrNull(measuredDrop), predictedDrop },
  };
}

/** A channel carries the probe's sine when it reads this far above the other (the impulses alone read ~40 dB lower) */
export const SWITCH_MARGIN_DB = 20;
const SWITCH_MACROS = [0.49, 0.51] as const;

type Orientation = "unswapped" | "swapped" | "unclear";

function orientation(render: Float32Array[], rate: number): { balance: number; reads: Orientation } {
  const [from, to] = steadyWindow(render[0].length, rate);
  const balance = rmsDb(render[0], from, to) - rmsDb(render[1], from, to);
  return { balance, reads: balance > SWITCH_MARGIN_DB ? "unswapped" : balance < -SWITCH_MARGIN_DB ? "swapped" : "unclear" };
}

function judgeMacroSwitch(_reference: Float32Array[], renders: readonly Float32Array[][], rate: number): FxVerdict {
  const [below, above] = renders.map(render => orientation(render, rate));
  return {
    status: below.reads === "unswapped" && above.reads === "swapped" ? "as-claimed" : "differs",
    figure: `49 %: ${below.reads}, 51 %: ${above.reads}`,
    values: { balance49: finiteOrNull(below.balance), balance51: finiteOrNull(above.balance) },
  };
}

const DRY_WET = { dry: -6, wet: 0, layers: [-6, -12] } as const;
export const DRY_WET_TOLERANCE_ABS = 1e-5;

function judgeDryWet(reference: Float32Array[], renders: readonly Float32Array[][], rate: number): FxVerdict {
  const silent = silentReference(reference, rate);
  if (silent !== null) return silent;
  // FC §8: dry · input + wet · Σ layers, every layer an empty chain at its own gain
  const gain = gainOf(DRY_WET.dry) + gainOf(DRY_WET.wet) * DRY_WET.layers.reduce((sum, db) => sum + gainOf(db), 0);
  const render = renders[0];
  assertSameShape(reference, render);
  let maxAbs = 0;
  let firstBeyond: number | null = null;
  reference.forEach((channel, index) => {
    for (let frame = 0; frame < channel.length; frame++) {
      const error = Math.abs(render[index][frame] - gain * channel[frame]);
      const counted = Number.isFinite(error) ? error : Number.POSITIVE_INFINITY;
      maxAbs = Math.max(maxAbs, counted);
      if (counted > DRY_WET_TOLERANCE_ABS && (firstBeyond === null || frame < firstBeyond)) firstBeyond = frame;
    }
  });
  return {
    status: maxAbs <= DRY_WET_TOLERANCE_ABS ? "as-claimed" : "differs",
    figure: `max |out − ${fixed(gain, 4)}·in| ${maxAbs.toExponential(2)}${firstBeyond === null ? "" : `, beyond 1e-5 from frame ${firstBeyond}`}`,
    values: { gain, maxAbs: finiteOrNull(maxAbs), firstBeyond },
  };
}

/** Aligned: the output minus the input delayed by the found lag sits this far below the input */
export const ALIGNED_RESIDUAL_DB = -60;
/** The lag search: around one impulse, up to this far either way (the Maximizer looks 5 ms ahead) */
const LAG_SEARCH_SECONDS = 0.01;
const LAG_WINDOW_SECONDS = 0.03;
/** The Maximizer's look-ahead: `ceil(0.005 · rate)` frames (crates/stock-devices/device-maximizer/src/lib.rs,
 *  `LOOK_AHEAD_SECONDS` and `look_ahead_frames` in `init`) */
export const maximizerLookAheadFrames = (rate: number): int => Math.ceil(0.005 * rate);

interface Alignment { lag: number; score: number; residualDb: number }

/** Where `render` best matches `input` (by `bestLag` on the impulse nearest the middle of the input's right
 *  channel), and how far below the input the rest is once delayed by that lag (both channels, steady window) */
function alignment(input: Float32Array[], render: Float32Array[], rate: number): Alignment {
  assertSameShape(input, render);
  const right = input[1];
  const quarter = Math.floor(right.length / 4);
  let impulse = -1;
  for (let frame = quarter; frame < right.length - quarter; frame++) {
    if (impulse < 0 ? right[frame] !== 0 : Math.abs(right[frame]) > Math.abs(right[impulse])) impulse = frame;
  }
  if (impulse < 0) throw new Error("the reference holds no impulse on the right channel in its middle half");
  const half = Math.round(LAG_WINDOW_SECONDS * rate);
  const from = Math.max(0, impulse - half);
  const to = Math.min(right.length, impulse + half + 1);
  const { lag, score } = bestLag(right.subarray(from, to), render[1].subarray(from, to), Math.round(LAG_SEARCH_SECONDS * rate));
  const [start, end] = steadyWindow(right.length, rate);
  let residual = 0;
  let signal = 0;
  for (let frame = Math.max(start, start + lag); frame < Math.min(end, end + lag); frame++) {
    input.forEach((channel, index) => {
      const value = channel[frame - lag];
      residual += (render[index][frame] - value) ** 2;
      signal += value * value;
    });
  }
  return { lag, score, residualDb: 10 * Math.log10(residual / signal) };
}

/**
 * renders[0] holds the Maximizer in Mid, renders[1] the same Maximizer directly on the unit: the direct render
 * measures the lag the Maximizer gives on this render path (its look-ahead, or 0 if the offline path takes the
 * output latency off). As claimed when the direct lag is one of those two, the Mid/Side render lands on the same lag,
 * both renders were processed (a finite residual: the Maximizer's −0.001 dB headroom always leaves one, so an
 * unprocessed copy of the input reads −∞) and the Mid/Side residual is at most `ALIGNED_RESIDUAL_DB` (no comb).
 */
function judgeAligned(reference: Float32Array[], renders: readonly Float32Array[][], rate: number): FxVerdict {
  const nonFinite = renders.some(render => render.some(channel => channel.some(value => !Number.isFinite(value))));
  if (nonFinite) {
    return { status: "differs", figure: "non-finite output", values: { lag: null, directLag: null, residualDb: null, directResidualDb: null } };
  }
  const split = alignment(reference, renders[0], rate);
  const direct = alignment(reference, renders[1], rate);
  const lookAhead = maximizerLookAheadFrames(rate);
  const values = {
    lag: split.lag, score: split.score, residualDb: finiteOrNull(split.residualDb),
    directLag: direct.lag, directResidualDb: finiteOrNull(direct.residualDb), lookAhead,
  };
  const ms = (frames: number): string => fixed((frames / rate) * 1000);
  const problems: string[] = [];
  if (direct.lag !== lookAhead && direct.lag !== 0) problems.push(`the direct Maximizer lags ${direct.lag}, not ${lookAhead} or 0`);
  if (!Number.isFinite(direct.residualDb)) problems.push("the direct Maximizer left the input untouched");
  if (!Number.isFinite(split.residualDb)) problems.push("the Mid/Side render is the untouched input");
  if (split.lag !== direct.lag) problems.push(`Mid/Side lag ${split.lag} ≠ direct ${direct.lag}`);
  if (!(split.residualDb <= ALIGNED_RESIDUAL_DB)) problems.push(`residual ${fixed(split.residualDb, 1)} dB`);
  const figure = `lag ${split.lag} frames (${ms(split.lag)} ms, score ${fixed(split.score, 3)}), direct ${direct.lag}, `
    + `look-ahead ${lookAhead}; residual ${fixed(split.residualDb, 1)} dB`;
  return {
    status: problems.length === 0 ? "as-claimed" : "differs",
    figure: problems.length === 0 ? figure : `${problems.join("; ")} — ${figure}`,
    values,
  };
}

/** The positive control: the pass-through rule, but a silent reference is an instrument failure (it would read
 *  `differs`, the control's expected status, without anything having been seen), so it throws */
function judgeControl(reference: Float32Array[], renders: readonly Float32Array[][], rate: number): FxVerdict {
  if (silentReference(reference, rate) !== null) throw new Error("the control's reference is silent: the instrument sees nothing");
  return judgeExact(reference, renders, rate);
}

/** No claim: what came out of a split whose second crossover sits below its first */
function reportCrossover(reference: Float32Array[], renders: readonly Float32Array[][], rate: number): FxVerdict {
  if (silentReference(reference, rate) !== null) throw new Error("the report's reference is silent: the instrument sees nothing");
  const render = renders[0];
  const maxAbs = maxAbsDiff(reference, render);
  const peak = render.reduce((most, channel) => channel.reduce((max, value) => Math.max(max, Math.abs(value)), most), 0);
  if (!Number.isFinite(maxAbs) || !Number.isFinite(peak)) throw new Error("the report's figure is not finite: the render holds NaN or infinity");
  const values = { maxAbs, peak };
  if (peak < TRANSPARENT_ABS) return { status: "reported", figure: "silence", values };
  if (maxAbs <= TRANSPARENT_ABS) return { status: "reported", figure: "sum-equals-input", values };
  return { status: "reported", figure: `max |Δ| ${maxAbs.toExponential(2)} (${fixed(dbOf(maxAbs))} dBFS)`, values };
}

// ---------------------------------------------------------------------------------------------------------------
// Builds

const {
  AudioEffectComposite, AudioFxBundler, Crusher, Delay, FrequencySplit, Maximizer, MidSideComposite, StereoComposite,
  StereoTool,
} = EffectFactories.AudioNamed;

function insert(project: Project, field: Field<EffectPointerType>, factory: EffectFactory, index?: int): EffectBox {
  return project.editing.modify(() => insertEffectAt(project, field, factory, index)).unwrap(`no ${factory.defaultName} was made`);
}

const unitChain = (project: Project, unit: AudioUnitBox): Field<EffectPointerType> => audioEffectsFieldOf(project, unit);

const chainOf = (host: DeviceHost): Field<EffectPointerType> => DeviceHost.chainFieldOf(host, "audio").unwrap("the host takes no audio effects");

/** A container's cells by index; the transaction that made them must have committed */
const cellsOf = (project: Project, composite: Box): ReadonlyArray<AudioEffectCompositeCellBoxAdapter> =>
  project.boxAdapters.adapterFor(composite, AudioCompositeAdapter).entries.adapters();

const parametersOf = (project: Project, device: Box) => project.boxAdapters.adapterFor(device, PluginAudioEffectAdapter).parameters;

function frequencySplit(project: Project, unit: AudioUnitBox, bands: int): FrequencySplitBoxAdapter {
  const box = asInstanceOf(insert(project, unitChain(project, unit), FrequencySplit), FrequencySplitBox);
  const adapter = project.boxAdapters.adapterFor(box, FrequencySplitBoxAdapter);
  project.editing.modify(() => project.api.setFrequencySplitBandCount(box, bands));
  return adapter;
}

const emptyComposite = (factory: EffectFactory): FxBuild => (project, unit) => { insert(project, unitChain(project, unit), factory); };

/** Crusher → Stereo Tool → Delay, each set away from its defaults (the Delay as made), on `field` */
function addChain(project: Project, field: Field<EffectPointerType>): void {
  project.editing.modify(() => {
    const crusher = insertEffectAt(project, field, Crusher);
    floatField(crusher, "crush").setValue(0.3);
    intField(crusher, "bits").setValue(6);
    const tool = insertEffectAt(project, field, StereoTool);
    floatField(tool, "volume").setValue(-3);
    floatField(tool, "stereo").setValue(0.5);
    insertEffectAt(project, field, Delay);
  });
}

function bundlerWithStereoTool(project: Project, unit: AudioUnitBox): { bundler: AudioFxBundlerBox; tool: EffectBox } {
  const bundler = asInstanceOf(insert(project, unitChain(project, unit), AudioFxBundler), AudioFxBundlerBox);
  const tool = insert(project, chainOf(project.boxAdapters.adapterFor(bundler, AudioFxBundlerDeviceBoxAdapter)), StereoTool);
  return { bundler, tool };
}

const macroReference: FxBuild = (project, unit) => {
  const { tool } = bundlerWithStereoTool(project, unit);
  const volume = SchemaParameters.knob(parametersOf(project, tool), "volume");
  project.editing.modify(() => volume.setUnitValue(REFERENCE_KNOB));
};

/** The Stereo Tool's volume knob at `knob`, one macro at `macro` mapped to it with the setting's offsets */
const macroRender = (setting: MacroSetting, macro: number): FxRender => ({
  label: `macro ${Math.round(macro * 100)} %`,
  build: (project, unit) => {
    const { bundler, tool } = bundlerWithStereoTool(project, unit);
    const volume = SchemaParameters.knob(parametersOf(project, tool), "volume");
    project.editing.modify(() => {
      volume.setUnitValue(setting.knob);
      const macroBox = FxBundler.createMacro(bundler);
      const mapping = FxBundler.map(macroBox, volume.field);
      mapping.min.setValue(setting.min);
      mapping.max.setValue(setting.max);
      macroBox.value.setValue(macro);
    });
  },
});

const switchRender = (macro: number): FxRender => ({
  label: `macro ${Math.round(macro * 100)} %`,
  build: (project, unit) => {
    const { bundler, tool } = bundlerWithStereoTool(project, unit);
    const swap = SchemaParameters.toggle(parametersOf(project, tool), "swap");
    project.editing.modify(() => {
      const macroBox = FxBundler.createMacro(bundler);
      FxBundler.map(macroBox, swap.field); // an off switch gets max +1: it flips at 50 % (FB §2)
      macroBox.value.setValue(macro);
    });
  },
});

/** An FX Composite with `layers` empty layers */
function fxComposite(project: Project, unit: AudioUnitBox, layers: int): { box: AudioEffectCompositeBox; cells: ReadonlyArray<AudioEffectCompositeCellBoxAdapter> } {
  const box = asInstanceOf(insert(project, unitChain(project, unit), AudioEffectComposite), AudioEffectCompositeBox);
  project.editing.modify(() => { for (let layer = 0; layer < layers; layer++) project.api.createAudioCompositeLayer(box); });
  return { box, cells: cellsOf(project, box) };
}

/** Layer 1 a Stereo Tool at +6 dB; with `soloedOverEmpty` a second, empty layer and layer 1 soloed */
const soloBuild = (soloedOverEmpty: boolean): FxBuild => (project, unit) => {
  const { cells } = fxComposite(project, unit, soloedOverEmpty ? 2 : 1);
  project.editing.modify(() => {
    const tool = insertEffectAt(project, chainOf(cells[0]), StereoTool);
    floatField(tool, "volume").setValue(6);
    if (soloedOverEmpty) cells[0].namedParameter.solo.setValue(true);
  });
};

function addLookAheadMaximizer(project: Project, field: Field<EffectPointerType>): void {
  project.editing.modify(() => {
    const maximizer = insertEffectAt(project, field, Maximizer);
    // both the schema's defaults (crates/stock-devices/device-maximizer/schema.json), written so the row says so
    boolField(maximizer, "lookahead").setValue(true);
    floatField(maximizer, "threshold").setValue(0);
  });
}

const single = (build: FxBuild): readonly FxRender[] => [{ label: "with the build", build }];

const splitRow = (bands: 2 | 3 | 4): FxRow => ({
  id: `empty-frequency-split-${bands}`,
  label: `Empty Frequency Split, ${bands} bands`,
  claim: "With empty bands the summed output is bit-identical to the input (Frequency Split §9)",
  source: "sweep",
  expected: "as-claimed",
  reference: null,
  renders: single((project, unit) => { frequencySplit(project, unit, bands); }),
  judge: judgeExact,
});

export const FX_ROWS: readonly FxRow[] = [
  splitRow(2),
  splitRow(3),
  splitRow(4),
  {
    id: "empty-stereo-split",
    label: "Empty Stereo Split",
    claim: "With empty layers the recombination is bit-identical to the input (Stereo Split §7)",
    source: "probe",
    expected: "as-claimed",
    reference: null,
    renders: single(emptyComposite(StereoComposite)),
    judge: judgeExact,
  },
  {
    id: "empty-mid-side",
    label: "Empty Mid/Side Split",
    claim: "An empty one is a transparent pass-through (Mid/Side Split §0); judged within 1e-6, not bit for bit",
    source: "probe",
    expected: "as-claimed",
    reference: null,
    renders: single(emptyComposite(MidSideComposite)),
    judge: judgeTransparent,
  },
  {
    id: "empty-fx-composite",
    label: "Empty FX Composite (no layers)",
    claim: "An empty FX Composite passes the signal through untouched (FX Composite §0)",
    source: "probe",
    expected: "as-claimed",
    reference: null,
    renders: single(emptyComposite(AudioEffectComposite)),
    judge: judgeExact,
  },
  {
    id: "empty-bundler",
    label: "Empty FX Bundler",
    claim: "An empty bundler passes its input through untouched (FX Bundler §5)",
    source: "probe",
    expected: "as-claimed",
    reference: null,
    renders: single(emptyComposite(AudioFxBundler)),
    judge: judgeExact,
  },
  {
    id: "bundler-equals-chain",
    label: "Bundled chain vs the same chain direct",
    claim: "At the default levels a bundled chain sounds exactly like the same devices placed directly in the chain "
      + "(FX Bundler §5); Crusher → Stereo Tool → Delay, the reference holds them direct",
    source: "probe",
    expected: "as-claimed",
    reference: (project, unit) => addChain(project, unitChain(project, unit)),
    renders: single((project, unit) => {
      const bundler = asInstanceOf(insert(project, unitChain(project, unit), AudioFxBundler), AudioFxBundlerBox);
      addChain(project, chainOf(project.boxAdapters.adapterFor(bundler, AudioFxBundlerDeviceBoxAdapter)));
    }),
    judge: judgeExact,
  },
  {
    id: "macro-offset",
    label: "Macro offset on a Stereo Tool's volume",
    claim: "A macro adds min + (max − min) · value to the knob in the normalized range (FX Bundler §2, §5); knob 0.5 "
      + "(0 dB), min −0.2, max +0.2, the level within 0.1 dB of the mapping's value at 0 / 50 / 100 %",
    source: "probe",
    expected: "as-claimed",
    reference: macroReference,
    renders: MACRO_OFFSET.macros.map(macro => macroRender(MACRO_OFFSET, macro)),
    judge: judgeMacroOffset,
  },
  {
    id: "macro-clamp",
    label: "Macro past the parameter's range",
    claim: "The result is clamped to the parameter's range (FX Bundler §5); knob 0.9, max +0.5, macro 100 %: the "
      + "level at the volume's maximum (+12 dB) within 0.1 dB",
    source: "probe",
    expected: "as-claimed",
    reference: macroReference,
    renders: MACRO_CLAMP.macros.map(macro => macroRender(MACRO_CLAMP, macro)),
    judge: judgeMacroClamp,
  },
  {
    id: "macro-reversed",
    label: "Macro with Min above Max",
    claim: "A Min above the Max reverses the direction (FX Bundler §2); min +0.2, max −0.2: the level falls from 0 % "
      + "to 100 % by the mapping's difference within 0.1 dB",
    source: "probe",
    expected: "as-claimed",
    reference: macroReference,
    renders: MACRO_REVERSED.macros.map(macro => macroRender(MACRO_REVERSED, macro)),
    judge: judgeMacroReversed,
  },
  {
    id: "macro-switch",
    label: "Macro on a switch (Stereo Tool swap)",
    claim: "A new mapping of a switch flips it at 50 % of the macro (FX Bundler §2); unswapped at 49 %, swapped at "
      + "51 %, read by the channel carrying the probe's sine",
    source: "probe",
    expected: "as-claimed",
    reference: null,
    renders: SWITCH_MACROS.map(switchRender),
    judge: judgeMacroSwitch,
  },
  {
    id: "composite-dry-wet",
    label: "FX Composite dry/wet sum",
    claim: "The output is dry · input + wet · Σ(layers) (FX Composite §8); two empty layers at −6 and −12 dB, dry "
      + "−6 dB, wet 0 dB: in · (g(−6) + g(−6) + g(−12)) within 1e-5",
    source: "probe",
    expected: "as-claimed",
    reference: null,
    renders: single((project, unit) => {
      const { box, cells } = fxComposite(project, unit, DRY_WET.layers.length);
      const composite = project.boxAdapters.adapterFor(box, AudioCompositeAdapter);
      project.editing.modify(() => {
        DRY_WET.layers.forEach((db, index) => cells[index].namedParameter.gain.setValue(db));
        composite.namedParameter.dry.setValue(DRY_WET.dry);
        composite.namedParameter.wet.setValue(DRY_WET.wet);
      });
    }),
    judge: judgeDryWet,
  },
  {
    id: "solo-across-layers",
    label: "Solo one FX Composite layer",
    claim: "Solo plays only the soloed layer and silences every other (FX Composite §2); a +6 dB Stereo Tool layer "
      + "soloed over an empty layer, sample-exact against that layer alone",
    source: "probe",
    expected: "as-claimed",
    reference: soloBuild(false),
    renders: single(soloBuild(true)),
    judge: judgeExact,
  },
  {
    id: "mid-side-latency-aligned",
    label: "Look-ahead in Mid only",
    claim: "When an effect in one layer delays its signal, the other layer is delayed to match (Mid/Side Split §7.4); "
      + "a look-ahead Maximizer (5 ms, threshold 0 dB) in Mid, Side empty: the output is the input delayed by the "
      + "lag the same Maximizer gives directly on the unit, residual ≤ −60 dB and not zero",
    source: "probe",
    expected: "as-claimed",
    reference: null,
    renders: [
      {
        label: "Maximizer in Mid",
        build: (project, unit) => {
          const box = asInstanceOf(insert(project, unitChain(project, unit), MidSideComposite), MidSideCompositeBox);
          addLookAheadMaximizer(project, chainOf(cellsOf(project, box)[0]));
        },
      },
      {
        label: "the same Maximizer directly on the unit",
        build: (project, unit) => addLookAheadMaximizer(project, unitChain(project, unit)),
      },
    ],
    judge: judgeAligned,
  },
  {
    id: "crossover-out-of-order",
    label: "Crossovers out of order",
    claim: "Not claimed: the UI keeps the crossovers in order; crossover 2 (300 Hz) written below crossover 1 "
      + "(2 kHz) on a 3-band split, what the engine outputs is reported",
    source: "sweep",
    expected: "reported",
    reference: null,
    renders: single((project, unit) => {
      const split = frequencySplit(project, unit, 3);
      project.editing.modify(() => {
        split.crossover[0].setValue(2000);
        split.crossover[1].setValue(300);
      });
    }),
    judge: reportCrossover,
  },
  {
    id: "control-differs",
    label: "Positive control: a Crusher in band 2",
    claim: "Built to differ: a Frequency Split with a Crusher (crush 0.5, 4 bits) in band 2, judged by the "
      + "pass-through rule; it must read differs, or the instrument cannot see a change",
    source: "sweep",
    expected: "differs",
    reference: null,
    renders: single((project, unit) => {
      const split = frequencySplit(project, unit, 4);
      const band2 = chainOf(split.entries.adapters()[1]);
      project.editing.modify(() => {
        const crusher = insertEffectAt(project, band2, Crusher);
        floatField(crusher, "crush").setValue(0.5);
        intField(crusher, "bits").setValue(4);
        floatField(crusher, "mix").setValue(1);
      });
    }),
    judge: judgeControl,
  },
];

/** `?row=`: `all` (or absent) or one id; an unknown id throws */
export function resolveRows(param: string | null): readonly FxRow[] {
  if (param === null || param === "all") return FX_ROWS;
  const row = FX_ROWS.find(candidate => candidate.id === param);
  if (row === undefined) throw new Error(`invalid ?row= "${param}" — all or one of ${FX_ROWS.map(r => r.id).join(", ")}`);
  return [row];
}

/**
 * `mutateCopy` for every render of the audit: removes the copy's master Maximizer (exactly one, or it throws: the
 * levels must be the devices' own), then runs `build` (if any) on the copy's own unit, found by `unitUuid`.
 */
export function prepareRenderCopy(copy: Project, unitUuid: UUID.Bytes, build: FxBuild | null): void {
  const master = copy.rootBoxAdapter.audioUnits.adapters().find(unit => unit.isOutput);
  if (master === undefined) throw new Error("the copy has no master unit");
  const removed = removeMasterMaximizer(copy.editing, master.audioEffects.unwrap("the master hosts no audio effects").adapters());
  if (removed !== 1) throw new Error(`expected one master Maximizer, removed ${removed}`);
  if (build === null) return;
  const unit = asInstanceOf(copy.boxGraph.findBox(unitUuid).unwrap("the unit is not on the copy"), AudioUnitBox);
  build(copy, unit);
}
