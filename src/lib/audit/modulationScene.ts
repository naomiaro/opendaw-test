/**
 * The modulation audit's rig and scenes.
 *
 * The live project holds six Tapes, one per probe key, each playing a constant source (a Werkstatt with no upstream
 * input outputs zeros without calling its script, so every probe needs one). Five carry a probe Werkstatt
 * (`modulationProbeScripts.ts`): A and B linear, INT, BOOL and EXP one of each kind. S carries a stock StereoTool whose
 * `volume` (dB) is the parameter of the bit-identity row. `buildModulationRig` compiles each probe once on the live
 * project: a parameter box (`WerkstattParameterBox`) exists only after a live compile, and a render copy inherits it,
 * so rows never recreate one.
 *
 * A row's scene goes on its render copy (`applyModScene`): the master Maximizer removed, bpm, loop, markers and probe
 * base values written, then each modulator created, configured and assigned in its OWN transaction (creation reads
 * the committed modulator collection for the index and the label: modulation.md), then the automation lanes. Every
 * write is read back after its transaction, so a scene that did not apply throws (an errored row) instead of
 * rendering something a judge could read as a pass. The one throw left to the caller is the schema's refusal of a
 * modulator parameter as an assignment target: the row that claims it catches it.
 *
 * A copy has new box instances under the same uuids, so the rig holds uuids and every box is resolved on the graph
 * at hand. `applyModScene` and `buildRigUnits` are tested in Node on a stand-in Project; the compile in
 * `buildModulationRig` is verified on the page (the calibration row).
 */
import { asInstanceOf, UUID, type Class } from "@opendaw/lib-std";
import { BooleanField, EffectDeviceSchemaBox, Float32Field, Int32Field, type Box, type BoxGraph, type Field, type PointerTypes } from "@opendaw/lib-box";
import { Interpolation, PPQN, TimeBase } from "@opendaw/lib-dsp";
import {
  AudioFileBox, AudioRegionBox, AudioUnitBox, LfoModulatorBox, MacroModulatorBox, MarkerBox, ModulationBox,
  RandomModulatorBox, StepsModulatorBox, TrackBox, ValueEventCollectionBox, ValueRegionBox, WerkstattDeviceBox,
  WerkstattParameterBox, type BoxIO,
} from "@opendaw/studio-boxes";
import {
  InstrumentFactories, ModulationBoxAdapter, PluginAudioEffectAdapter, SchemaParameters, ScriptCompiler, TrackType, ValueRegionBoxAdapter,
  WerkstattDeviceBoxAdapter, type AutomatableParameterFieldAdapter, type ExportConfiguration,
  type ExportStemConfiguration, type ModulatorBox, isModulatorBox,
} from "@opendaw/studio-adapters";
import type { Pointers } from "@opendaw/studio-enums";
import { EffectFactories, type Project } from "@opendaw/studio-core";
import { audioEffectsFieldOf } from "@/lib/adapterUtils";
import { removeCopyMaximizer } from "./midiEffectChain";
import { latencyScript, PROBE_PARAM, probeScript, type ProbeKind } from "./modulationProbeScripts";

export type ProbeKey = "A" | "B" | "INT" | "BOOL" | "EXP" | "S";
export type WerkstattProbeKey = Exclude<ProbeKey, "S">;

export const PROBE_KEYS: readonly ProbeKey[] = ["A", "B", "INT", "BOOL", "EXP", "S"];
export const WERKSTATT_PROBE_KEYS: readonly WerkstattProbeKey[] = ["A", "B", "INT", "BOOL", "EXP"];
export const PROBE_KIND_OF: Readonly<Record<WerkstattProbeKey, ProbeKind>> = {
  A: "linear", B: "linear", INT: "int", BOOL: "bool", EXP: "exp",
};

/** The constant source every probe unit plays: its level on both channels and its length (the longest render) */
export const MOD_SOURCE = { level: 0.1, seconds: 60 } as const;

/** The source's samples at `rate`, for the page to register (`registerSource`) before the rig is built */
export function modSourceSamples(rate: number): [Float32Array, Float32Array] {
  const length = Math.round(MOD_SOURCE.seconds * rate);
  return [new Float32Array(length).fill(MOD_SOURCE.level), new Float32Array(length).fill(MOD_SOURCE.level)];
}

export interface ModRig {
  units: Record<ProbeKey, UUID.Bytes>;
  /** The `WerkstattParameterBox` labelled `p` of each probe, as its live compile left it */
  probeParams: Record<WerkstattProbeKey, UUID.Bytes>;
  /** The StereoTool on S */
  stockParam: UUID.Bytes;
  /**
   * The headered latent device (`latencyScript`, declaring `PDC_LATENCY_MS`), compiled once on a holder Tape that is
   * deleted afterwards, so no latency stays on the live project. A scene's `latency` devices carry it; a rig without
   * it (the Node fixture) refuses such a scene.
   */
  latencyCode?: string;
}

/** What `buildRigUnits` creates before any compile */
export interface RigUnits {
  units: Record<ProbeKey, UUID.Bytes>;
  werkstatts: Record<WerkstattProbeKey, UUID.Bytes>;
  stockParam: UUID.Bytes;
}

export type ModulatorKind = "lfo" | "steps" | "random" | "macro";

export interface ModulatorSpec {
  key: string;
  kind: ModulatorKind;
  /** Box field names of the kind (and `bipolar`, `amount`, `enabled`); an unknown name throws */
  settings: Record<string, number | boolean>;
  /** Steps only: stored step values 0..1 from step 0 */
  steps?: number[];
  enabled?: boolean;
  bipolar?: boolean;
  amount?: number;
}

export interface AssignmentSpec {
  from: string;
  to: { probe: ProbeKey } | { depthOf: string /* assignment key */ } | { modulatorParam: { key: string; field: string } };
  depth: number;
  enabled?: boolean;
  key?: string;
}

export interface LaneSpec {
  target: { probe: ProbeKey } | { depthOf: string } | { modulator: { key: string; field: string } } | { tempo: true };
  /** Unit values (0..1) for a parameter lane, bpm for the tempo lane */
  points: { pulse: number; value: number; interpolation?: "linear" | "step" }[];
}

export interface ModScene {
  /** Unit values, written through each probe parameter's own mapping */
  probeBase: Partial<Record<ProbeKey, number>>;
  modulators: ModulatorSpec[];
  assignments: AssignmentSpec[];
  lanes?: LaneSpec[];
  bpm: number;
  loop?: { from: number; to: number };
  markers?: { pulse: number; repeat: number }[];
  /** Latent devices (`rig.latencyCode`) inserted on a probe unit, ahead of its probe or after it */
  latency?: { probe: WerkstattProbeKey; at: "before" | "after" }[];
}

export interface AppliedModScene {
  modulators: Map<string, UUID.Bytes>;
  /** By the spec's key, else `<from>#<n>` (the modulator's n-th assignment) */
  assignments: Map<string, UUID.Bytes>;
}

type AnyField = Float32Field<PointerTypes> | Int32Field<PointerTypes> | BooleanField<PointerTypes>;

const COMMON_FIELDS = {
  bipolar: (box: ModulatorBox): AnyField => box.bipolar,
  amount: (box: ModulatorBox): AnyField => box.amount,
  enabled: (box: ModulatorBox): AnyField => box.enabled,
};

/** Each kind's own fields by name (verified against `@opendaw/studio-boxes/dist/<Kind>ModulatorBox.d.ts`) */
const KIND_FIELDS: Record<ModulatorKind, Record<string, (box: ModulatorBox) => AnyField>> = {
  lfo: {
    shape: (box) => asInstanceOf(box, LfoModulatorBox).shape,
    rateSync: (box) => asInstanceOf(box, LfoModulatorBox).rateSync,
    rateAbsolute: (box) => asInstanceOf(box, LfoModulatorBox).rateAbsolute,
    phase: (box) => asInstanceOf(box, LfoModulatorBox).phase,
    exponent: (box) => asInstanceOf(box, LfoModulatorBox).exponent,
  },
  steps: {
    count: (box) => asInstanceOf(box, StepsModulatorBox).count,
    rateSync: (box) => asInstanceOf(box, StepsModulatorBox).rateSync,
    rateAbsolute: (box) => asInstanceOf(box, StepsModulatorBox).rateAbsolute,
    phase: (box) => asInstanceOf(box, StepsModulatorBox).phase,
    smooth: (box) => asInstanceOf(box, StepsModulatorBox).smooth,
    direction: (box) => asInstanceOf(box, StepsModulatorBox).direction,
  },
  random: {
    loop: (box) => asInstanceOf(box, RandomModulatorBox).loop,
    rateSync: (box) => asInstanceOf(box, RandomModulatorBox).rateSync,
    rateAbsolute: (box) => asInstanceOf(box, RandomModulatorBox).rateAbsolute,
    phase: (box) => asInstanceOf(box, RandomModulatorBox).phase,
    smooth: (box) => asInstanceOf(box, RandomModulatorBox).smooth,
    seed: (box) => asInstanceOf(box, RandomModulatorBox).seed,
    levels: (box) => asInstanceOf(box, RandomModulatorBox).levels,
    bias: (box) => asInstanceOf(box, RandomModulatorBox).bias,
    focus: (box) => asInstanceOf(box, RandomModulatorBox).focus,
  },
  macro: {
    value: (box) => asInstanceOf(box, MacroModulatorBox).value,
  },
};

const fieldOf = (spec: Pick<ModulatorSpec, "key" | "kind">, name: string): ((box: ModulatorBox) => AnyField) => {
  const own = KIND_FIELDS[spec.kind];
  const accessor = Object.hasOwn(own, name) ? own[name]
    : Object.hasOwn(COMMON_FIELDS, name) ? COMMON_FIELDS[name as keyof typeof COMMON_FIELDS] : undefined;
  if (accessor === undefined) throw new Error(`modulator "${spec.key}" (${spec.kind}) has no field "${name}"`);
  return accessor;
};

/** Writes `value` into `field`, refusing a value of the wrong type; returns what the field must read back */
function writeField(field: AnyField, value: number | boolean, what: string): number | boolean {
  if (field instanceof BooleanField) {
    if (typeof value !== "boolean") throw new Error(`${what} is a boolean field, given ${value}`);
    field.setValue(value);
    return value;
  }
  if (typeof value !== "number" || !Number.isFinite(value)) throw new Error(`${what} takes a finite number, given ${value}`);
  if (field instanceof Int32Field) {
    if (!Number.isInteger(value)) throw new Error(`${what} is an integer field, given ${value}`);
    field.setValue(value);
    return value;
  }
  field.setValue(value);
  return Math.fround(value);
}

const findAs = <T>(boxGraph: BoxGraph<BoxIO.TypeMap>, uuid: UUID.Bytes, clazz: Class<T>, what: string): T =>
  asInstanceOf(boxGraph.findBox(uuid).unwrap(`${what} (${UUID.toString(uuid)}) is not on this graph`), clazz);

/** Throws unless `pointer` points at `target` once the transaction that wrote it has committed */
function assertPointsAt(
  pointer: { targetAddress: { match<R>(m: { none: () => R; some: (a: { toString(): string }) => R }): R } },
  target: { address: { toString(): string } }, what: string,
): void {
  const actual = pointer.targetAddress.match({ none: () => "nothing", some: (address) => address.toString() });
  const expected = target.address.toString();
  if (actual !== expected) throw new Error(`${what} points at ${actual}, not ${expected}`);
}

/** The probe's `p` parameter box: exactly one parameter, labelled `p`, or it throws */
export function probeParamOf(boxGraph: BoxGraph<BoxIO.TypeMap>, werkstattUuid: UUID.Bytes): UUID.Bytes {
  const werkstatt = findAs(boxGraph, werkstattUuid, WerkstattDeviceBox, "the probe Werkstatt");
  const params = werkstatt.parameters.pointerHub.incoming().map((pointer) => asInstanceOf(pointer.box, WerkstattParameterBox));
  if (params.length !== 1) throw new Error(`the probe Werkstatt holds ${params.length} parameter boxes, expected 1`);
  const label = params[0].label.getValue();
  if (label !== PROBE_PARAM) throw new Error(`the probe parameter is labelled "${label}", not "${PROBE_PARAM}"`);
  return params[0].address.uuid;
}

/**
 * Six Tapes on the live project, each with one region of the constant source (`source`, registered by the page) in
 * the Seconds time base (it stays `MOD_SOURCE.seconds` long at any bpm or tempo), a Werkstatt on each probe unit and a
 * StereoTool on S. No compile: `buildModulationRig` does that.
 */
export function buildRigUnits(project: Project, source: UUID.Bytes): RigUnits {
  const { editing, api, boxGraph } = project;
  const tapes = {} as Record<ProbeKey, { audioUnitBox: AudioUnitBox; trackBox: TrackBox }>;
  for (const key of PROBE_KEYS) {
    tapes[key] = editing.modify(() => api.createInstrument(InstrumentFactories.Tape)).unwrap(`no Tape was created for ${key}`);
  }
  editing.modify(() => {
    const file = boxGraph.findBox(source).match({
      none: () => AudioFileBox.create(boxGraph, source, (box) => {
        box.fileName.setValue("modulation-source");
        box.endInSeconds.setValue(MOD_SOURCE.seconds);
      }),
      some: (box) => asInstanceOf(box, AudioFileBox),
    });
    for (const key of PROBE_KEYS) {
      const events = ValueEventCollectionBox.create(boxGraph, UUID.generate());
      AudioRegionBox.create(boxGraph, UUID.generate(), (box) => {
        box.regions.refer(tapes[key].trackBox.regions);
        box.file.refer(file);
        box.events.refer(events.owners);
        box.timeBase.setValue(TimeBase.Seconds);
        box.position.setValue(0);
        box.duration.setValue(MOD_SOURCE.seconds);
        box.loopOffset.setValue(0);
        box.loopDuration.setValue(MOD_SOURCE.seconds);
        box.label.setValue(`source ${key}`);
      });
    }
  });
  for (const key of PROBE_KEYS) {
    const placed = tapes[key].trackBox.regions.pointerHub.incoming().length;
    if (placed !== 1) throw new Error(`Tape ${key}'s track holds ${placed} regions after placing, expected 1`);
  }

  const werkstatts = {} as Record<WerkstattProbeKey, UUID.Bytes>;
  for (const key of WERKSTATT_PROBE_KEYS) {
    const field = audioEffectsFieldOf(project, tapes[key].audioUnitBox);
    const box = editing
      .modify(() => asInstanceOf(api.insertEffect(field, EffectFactories.AudioNamed.Werkstatt), WerkstattDeviceBox))
      .unwrap(`no Werkstatt was created on ${key}`);
    assertPointsAt(box.host, field, `the probe Werkstatt on ${key}`);
    werkstatts[key] = box.address.uuid;
  }
  const stockField = audioEffectsFieldOf(project, tapes.S.audioUnitBox);
  const stereoTool = editing
    .modify(() => asInstanceOf(api.insertEffect(stockField, EffectFactories.AudioNamed.StereoTool), EffectDeviceSchemaBox))
    .unwrap("no StereoTool was created on S");
  assertPointsAt(stereoTool.host, stockField, "the StereoTool on S");

  const units = {} as Record<ProbeKey, UUID.Bytes>;
  for (const key of PROBE_KEYS) units[key] = tapes[key].audioUnitBox.address.uuid;
  return { units, werkstatts, stockParam: stereoTool.address.uuid };
}

const werkstattCompiler = ScriptCompiler.create({
  headerTag: "werkstatt",
  registryName: "werkstattProcessors",
  functionName: "werkstatt",
});

/** The headered form ScriptCompiler writes (`// @werkstatt js <version> <update>`), as `mixerRoutingScene.ts` checks */
const WERKSTATT_HEADER = /^\/\/ @werkstatt \w+ \d+ \d+\n/;

/**
 * The rig on the live project: `buildRigUnits`, then each probe compiled once (outside any transaction, after its
 * insert committed, as `buildLiveRig` does) and its single parameter box `p` recorded. Nothing is deleted afterwards:
 * render copies inherit the compiled probes.
 */
export async function buildModulationRig(project: Project, source: UUID.Bytes): Promise<ModRig> {
  const rig = buildRigUnits(project, source);
  const probeParams = {} as Record<WerkstattProbeKey, UUID.Bytes>;
  for (const key of WERKSTATT_PROBE_KEYS) {
    const box = findAs(project.boxGraph, rig.werkstatts[key], WerkstattDeviceBox, `the probe Werkstatt on ${key}`);
    await werkstattCompiler.compile(project.env.audioContext, project.editing, box, probeScript(PROBE_KIND_OF[key]));
    if (!WERKSTATT_HEADER.test(box.code.getValue())) throw new Error(`probe ${key} compiled without a Werkstatt header`);
    probeParams[key] = probeParamOf(project.boxGraph, rig.werkstatts[key]);
  }
  return { units: rig.units, probeParams, stockParam: rig.stockParam, latencyCode: await compileLatency(project) };
}

/**
 * `latencyScript` compiled on a holder Tape (outside any transaction, after its insert committed, as `buildLiveRig`
 * does), its headered code kept and the holder deleted, so the live project carries no latency.
 */
async function compileLatency(project: Project): Promise<string> {
  const { editing, api, boxGraph } = project;
  const holder = editing.modify(() => api.createInstrument(InstrumentFactories.Tape)).unwrap("no holder Tape was created").audioUnitBox;
  const holderUuid = holder.address.uuid;
  let code: string;
  try {
    const field = audioEffectsFieldOf(project, holder);
    const box = editing
      .modify(() => asInstanceOf(api.insertEffect(field, EffectFactories.AudioNamed.Werkstatt), WerkstattDeviceBox))
      .unwrap("no Werkstatt was created for the latency script");
    await werkstattCompiler.compile(project.env.audioContext, editing, box, latencyScript());
    code = box.code.getValue();
  } finally {
    editing.modify(() => api.deleteAudioUnit(holder));
  }
  if (boxGraph.findBox(holderUuid).nonEmpty()) throw new Error("the latency holder Tape is still on the project after its delete");
  if (!WERKSTATT_HEADER.test(code)) throw new Error("the latency script compiled without a Werkstatt header");
  if (!code.includes("// @latency ")) throw new Error("the compiled latency script lost its // @latency declaration");
  return code;
}

/** The probe's parameter adapter on the graph at hand: the Werkstatt's `p`, or the StereoTool's `volume` on S */
function probeParameter(copy: Project, rig: ModRig, key: ProbeKey): AutomatableParameterFieldAdapter<number> {
  const { boxGraph, boxAdapters } = copy;
  if (key === "S") {
    const stereoTool = findAs(boxGraph, rig.stockParam, EffectDeviceSchemaBox, "the StereoTool on S");
    return SchemaParameters.knob(boxAdapters.adapterFor(stereoTool, PluginAudioEffectAdapter).parameters, "volume");
  }
  const param = findAs(boxGraph, rig.probeParams[key], WerkstattParameterBox, `probe ${key}'s parameter`);
  const werkstatt = asInstanceOf(param.owner.targetVertex.unwrap(`probe ${key}'s parameter has no owner`).box, WerkstattDeviceBox);
  return boxAdapters.adapterFor(werkstatt, WerkstattDeviceBoxAdapter).parameters.parameterAt(param.value.address) as
    AutomatableParameterFieldAdapter<number>;
}

const requireUnit = (value: number, what: string): void => {
  if (!Number.isFinite(value) || value < 0 || value > 1) throw new Error(`${what} must be a unit value 0..1, given ${value}`);
};

const requirePulse = (pulse: number, what: string): void => {
  if (!Number.isInteger(pulse) || pulse < 0) throw new Error(`${what} must be a whole pulse ≥ 0, given ${pulse}`);
};

/** Raw `TrackBox` (Value) under a modulator's `tracks`, as the SDK's own `FieldParameterTracks.create` builds one */
function modulatorLane(boxGraph: BoxGraph<BoxIO.TypeMap>, modulator: ModulatorBox, target: Field): TrackBox {
  const index = modulator.tracks.pointerHub.incoming().length;
  return TrackBox.create(boxGraph, UUID.generate(), (box) => {
    box.index.setValue(index);
    box.type.setValue(TrackType.Value);
    box.tracks.refer(modulator.tracks);
    box.target.refer(target as unknown as Field<Pointers.Automation>);
  });
}

/**
 * Runs on a render copy before its renderer exists. Removes the master Maximizer (exactly one, or it throws), writes
 * bpm, loop, markers and probe base values, creates each modulator with its settings and assignments in its own
 * transaction, then writes the lanes, each lane's region spanning the whole source.
 */
export function applyModScene(copy: Project, rig: ModRig, scene: ModScene): AppliedModScene {
  const { boxGraph, editing, api, timelineBox } = copy;

  // every key first, so a bad scene throws before the graph is touched
  if (!Number.isFinite(scene.bpm) || scene.bpm <= 0) throw new Error(`bpm must be a positive number, given ${scene.bpm}`);
  const specs = new Map<string, ModulatorSpec>();
  for (const spec of scene.modulators) {
    if (specs.has(spec.key)) throw new Error(`modulator key "${spec.key}" is declared twice`);
    specs.set(spec.key, spec);
    for (const name of Object.keys(spec.settings)) {
      fieldOf(spec, name);
      if (name in COMMON_FIELDS && spec[name as keyof typeof COMMON_FIELDS] !== undefined) {
        throw new Error(`modulator "${spec.key}" sets "${name}" in settings and as its own field`);
      }
    }
    if (spec.steps !== undefined) {
      if (spec.kind !== "steps") throw new Error(`modulator "${spec.key}" is a ${spec.kind}, which has no steps`);
      if (spec.steps.length > 64) throw new Error(`modulator "${spec.key}" gives ${spec.steps.length} steps, at most 64`);
      spec.steps.forEach((value, i) => requireUnit(value, `step ${i} of "${spec.key}"`));
    }
  }
  const assignmentKeys = new Set<string>();
  for (const assignment of scene.assignments) {
    if (!specs.has(assignment.from)) throw new Error(`an assignment names modulator "${assignment.from}", which the scene does not declare`);
    if (assignment.key !== undefined) {
      if (assignmentKeys.has(assignment.key)) throw new Error(`assignment key "${assignment.key}" is declared twice`);
      assignmentKeys.add(assignment.key);
    }
    if (!Number.isFinite(assignment.depth)) throw new Error(`assignment from "${assignment.from}" has depth ${assignment.depth}`);
    if ("modulatorParam" in assignment.to) {
      const { key, field } = assignment.to.modulatorParam;
      const spec = specs.get(key);
      if (spec === undefined) throw new Error(`an assignment targets modulator "${key}", which the scene does not declare`);
      fieldOf(spec, field);
    }
  }
  for (const lane of scene.lanes ?? []) {
    const { target, points } = lane;
    if (points.length === 0) throw new Error("a lane has no points");
    points.forEach((point) => requirePulse(point.pulse, "a lane point's pulse"));
    if ("tempo" in target) {
      for (const { value } of points) {
        const [min, max] = [timelineBox.tempoTrack.minBpm.getValue(), timelineBox.tempoTrack.maxBpm.getValue()];
        if (!Number.isFinite(value) || value < min || value > max) throw new Error(`a tempo point of ${value} bpm is outside ${min}..${max}`);
      }
    } else {
      points.forEach((point) => requireUnit(point.value, "a lane point's value"));
      if ("depthOf" in target && !assignmentKeys.has(target.depthOf)) {
        throw new Error(`a lane names assignment "${target.depthOf}", which the scene does not declare`);
      }
      if ("modulator" in target) {
        const spec = specs.get(target.modulator.key);
        if (spec === undefined) throw new Error(`a lane names modulator "${target.modulator.key}", which the scene does not declare`);
        fieldOf(spec, target.modulator.field);
      }
    }
  }
  for (const [key, value] of Object.entries(scene.probeBase) as [ProbeKey, number | undefined][]) {
    if (!PROBE_KEYS.includes(key)) throw new Error(`probeBase names "${key}", which is not a probe`);
    if (value !== undefined) requireUnit(value, `probe ${key}'s base`);
  }
  if (scene.loop !== undefined) {
    requirePulse(scene.loop.from, "the loop's start");
    requirePulse(scene.loop.to, "the loop's end");
    if (scene.loop.to <= scene.loop.from) throw new Error(`the loop ${scene.loop.from}..${scene.loop.to} is empty`);
  }
  for (const { pulse, repeat } of scene.markers ?? []) {
    requirePulse(pulse, "a marker's pulse");
    if (!Number.isInteger(repeat) || repeat < 1) throw new Error(`a marker's repeat must be a whole number ≥ 1, given ${repeat}`);
  }
  const latencyCode = rig.latencyCode;
  if ((scene.latency ?? []).length > 0) {
    if (latencyCode === undefined) throw new Error("the scene names latent devices, but the rig compiled no latency script");
    if (!WERKSTATT_HEADER.test(latencyCode)) throw new Error("the rig's latency script carries no Werkstatt header");
    const probes = (scene.latency ?? []).map(({ probe }) => probe);
    if (new Set(probes).size !== probes.length) throw new Error("the scene names a latent device twice on one probe");
    for (const probe of probes) if (!WERKSTATT_PROBE_KEYS.includes(probe)) throw new Error(`a latent device names "${probe}", not a Werkstatt probe`);
  }

  removeCopyMaximizer(copy);

  // resolved outside the transaction (adapters are created lazily)
  const bases = (Object.entries(scene.probeBase) as [ProbeKey, number | undefined][])
    .flatMap(([key, unit]) => (unit === undefined ? [] : [{ key, unit, parameter: probeParameter(copy, rig, key) }]));
  editing.modify(() => {
    timelineBox.bpm.setValue(scene.bpm);
    if (scene.loop !== undefined) {
      timelineBox.loopArea.from.setValue(scene.loop.from);
      timelineBox.loopArea.to.setValue(scene.loop.to);
      timelineBox.loopArea.enabled.setValue(true);
    }
    if (scene.markers !== undefined && scene.markers.length > 0) {
      timelineBox.markerTrack.enabled.setValue(true);
      scene.markers.forEach(({ pulse, repeat }, i) => MarkerBox.create(boxGraph, UUID.generate(), (box) => {
        box.track.refer(timelineBox.markerTrack.markers);
        box.position.setValue(pulse);
        box.plays.setValue(repeat);
        box.label.setValue(`marker ${i}`);
      }));
    }
    for (const { unit, parameter } of bases) parameter.setUnitValue(unit);
  });
  if (timelineBox.bpm.getValue() !== Math.fround(scene.bpm)) throw new Error(`bpm reads ${timelineBox.bpm.getValue()}, written ${scene.bpm}`);
  if (scene.loop !== undefined) {
    const { from, to, enabled } = timelineBox.loopArea;
    if (from.getValue() !== scene.loop.from || to.getValue() !== scene.loop.to || !enabled.getValue()) {
      throw new Error(`the loop reads ${from.getValue()}..${to.getValue()} (enabled ${enabled.getValue()}), written ${scene.loop.from}..${scene.loop.to}`);
    }
  }
  if (scene.markers !== undefined) {
    const markerCount = timelineBox.markerTrack.markers.pointerHub.incoming().length;
    if (markerCount !== scene.markers.length) {
      throw new Error(`the marker track holds ${markerCount} markers, the scene wrote ${scene.markers.length}`);
    }
  }
  for (const { key, unit, parameter } of bases) {
    const expected = Math.fround(parameter.valueMapping.y(unit));
    if (parameter.getValue() !== expected) throw new Error(`probe ${key}'s base reads ${parameter.getValue()}, expected ${expected} (unit ${unit})`);
  }

  for (const { probe, at } of scene.latency ?? []) insertLatency(copy, rig, latencyCode!, probe, at);

  const modulators = new Map<string, UUID.Bytes>();
  const assignments = new Map<string, UUID.Bytes>();
  const modulatorBox = (key: string): ModulatorBox => {
    const uuid = modulators.get(key);
    if (uuid === undefined) throw new Error(`modulator "${key}" is not created yet`);
    return asModulator(boxGraph.findBox(uuid).unwrap(`modulator "${key}" is not on this graph`), `modulator "${key}"`);
  };
  const probeTargets = new Map<ProbeKey, AutomatableParameterFieldAdapter<number>>();
  const probeTarget = (key: ProbeKey): AutomatableParameterFieldAdapter<number> => {
    let parameter = probeTargets.get(key);
    if (parameter === undefined) probeTargets.set(key, (parameter = probeParameter(copy, rig, key)));
    return parameter;
  };
  const startIndex = api.modulation.adapters().length;

  scene.modulators.forEach((spec, order) => {
    const own = scene.assignments.filter((assignment) => assignment.from === spec.key);
    // probe targets resolved outside the transaction; a depth or modulator target is resolved inside, since it may
    // be this modulator's own earlier assignment or the modulator itself
    const probeFields = own.map(({ to }) => ("probe" in to ? probeTarget(to.probe).modulationTarget : null));
    const madeKeys = new Map<string, UUID.Bytes>();
    const expected: { field: AnyField; value: number | boolean; what: string }[] = [];
    const created = editing.modify(() => {
      const box: ModulatorBox = spec.kind === "lfo" ? api.modulation.createLfo(spec.key)
        : spec.kind === "steps" ? api.modulation.createSteps(spec.key)
        : spec.kind === "random" ? api.modulation.createRandom(spec.key)
        : api.modulation.createMacro(spec.key);
      for (const [name, value] of Object.entries(spec.settings)) {
        const field = fieldOf(spec, name)(box);
        const what = `${spec.key}.${name}`;
        expected.push({ field, value: writeField(field, value, what), what });
      }
      for (const name of ["enabled", "bipolar", "amount"] as const) {
        const value = spec[name];
        if (value === undefined) continue;
        const field = COMMON_FIELDS[name](box);
        const what = `${spec.key}.${name}`;
        expected.push({ field, value: writeField(field, value, what), what });
      }
      if (spec.steps !== undefined) {
        const steps = asInstanceOf(box, StepsModulatorBox).steps;
        spec.steps.forEach((value, i) => {
          const field = steps.getField(i);
          expected.push({ field, value: writeField(field, value, `${spec.key}.steps[${i}]`), what: `${spec.key}.steps[${i}]` });
        });
      }
      const made = own.map((assignment, i) => {
        const { to } = assignment;
        let target: Field<Pointers.Modulation>;
        if ("depthOf" in to) {
          const uuid = assignments.get(to.depthOf) ?? madeKeys.get(to.depthOf);
          if (uuid === undefined) throw new Error(`assignment "${assignment.key ?? i}" names "${to.depthOf}", not created before it`);
          const depthOf = findAs(boxGraph, uuid, ModulationBox, `assignment "${to.depthOf}"`);
          target = copy.boxAdapters.adapterFor(depthOf, ModulationBoxAdapter).namedParameter.depth.modulationTarget;
        } else if ("modulatorParam" in to) {
          // the schema accepts MIDIControl and Automation only here: the throw on commit is the row's claim
          const owner = to.modulatorParam.key === spec.key ? box : modulatorBox(to.modulatorParam.key);
          // cast: the schema types a modulator parameter as no modulation target; the commit's refusal is the claim
          target = fieldOf(specs.get(to.modulatorParam.key)!, to.modulatorParam.field)(owner) as unknown as Field<Pointers.Modulation>;
        } else {
          target = probeFields[i]!;
        }
        const modulation = api.modulation.assign(box, target, assignment.depth);
        if (assignment.enabled !== undefined) modulation.enabled.setValue(assignment.enabled);
        const key = assignment.key ?? `${spec.key}#${i}`;
        madeKeys.set(key, modulation.address.uuid);
        return { key, modulation, target, assignment };
      });
      return { box, made };
    }).unwrap(`modulator "${spec.key}"'s transaction returned nothing`);

    const { box, made } = created;
    if (boxGraph.findBox(box.address.uuid).isEmpty()) throw new Error(`modulator "${spec.key}" is not on the graph after its transaction`);
    if (box.index.getValue() !== startIndex + order) {
      throw new Error(`modulator "${spec.key}" has index ${box.index.getValue()}, expected ${startIndex + order}`);
    }
    if (box.label.getValue() !== spec.key) throw new Error(`modulator "${spec.key}" is labelled "${box.label.getValue()}"`);
    for (const { field, value, what } of expected) {
      if (field.getValue() !== value) throw new Error(`${what} reads ${field.getValue()}, written ${value}`);
    }
    modulators.set(spec.key, box.address.uuid);
    for (const { key, modulation, target, assignment } of made) {
      assertPointsAt(modulation.source, box.assignments, `assignment "${key}"'s source`);
      assertPointsAt(modulation.target, target, `assignment "${key}"'s target`);
      if (modulation.depth.getValue() !== Math.fround(assignment.depth)) {
        throw new Error(`assignment "${key}"'s depth reads ${modulation.depth.getValue()}, written ${assignment.depth}`);
      }
      if (modulation.enabled.getValue() !== (assignment.enabled ?? true)) throw new Error(`assignment "${key}"'s enabled reads ${modulation.enabled.getValue()}`);
      assignments.set(key, modulation.address.uuid);
    }
  });

  const tempoMax = Math.max(scene.bpm, ...(scene.lanes ?? []).flatMap(({ target, points }) => ("tempo" in target ? points.map((p) => p.value) : [])));
  const sourcePulses = Math.ceil(PPQN.secondsToPulses(MOD_SOURCE.seconds, tempoMax));
  for (const lane of scene.lanes ?? []) applyLane(copy, rig, lane, sourcePulses, { modulatorBox, probeTarget, assignments });
  return { modulators, assignments };
}

/**
 * A latent Werkstatt (the rig's headered code, given in its inserting transaction, as `mixerRoutingScene.ts` does: the
 * offline renderer registers the script from the header) on `probe`'s unit, ahead of the probe (index 0) or after it,
 * the chain's order read back after the commit.
 */
function insertLatency(copy: Project, rig: ModRig, code: string, probe: WerkstattProbeKey, at: "before" | "after"): void {
  const { boxGraph, editing, api } = copy;
  const unit = findAs(boxGraph, rig.units[probe], AudioUnitBox, `unit ${probe}`);
  const field = audioEffectsFieldOf(copy, unit);
  const box = editing.modify(() => {
    const werkstatt = asInstanceOf(at === "before"
      ? api.insertEffect(field, EffectFactories.AudioNamed.Werkstatt, 0)
      : api.insertEffect(field, EffectFactories.AudioNamed.Werkstatt), WerkstattDeviceBox);
    werkstatt.code.setValue(code);
    return werkstatt;
  }).unwrap(`no latent Werkstatt was created on ${probe}`);
  assertPointsAt(box.host, field, `the latent Werkstatt on ${probe}`);
  if (box.code.getValue() !== code) throw new Error(`the latent Werkstatt on ${probe} does not hold the latency script`);
  const param = findAs(boxGraph, rig.probeParams[probe], WerkstattParameterBox, `probe ${probe}'s parameter`);
  const probeBox = asInstanceOf(param.owner.targetVertex.unwrap(`probe ${probe}'s parameter has no owner`).box, WerkstattDeviceBox);
  const [latent, own] = [box.index.getValue(), probeBox.index.getValue()];
  if (at === "before" ? !(latent < own) : !(latent > own)) {
    throw new Error(`the latent Werkstatt on ${probe} sits at index ${latent}, the probe at ${own}: not ${at} it`);
  }
}

const interpolationOf = (interpolation: "linear" | "step" | undefined) =>
  interpolation === "step" ? Interpolation.None : Interpolation.Linear;

/** One point per (pulse, index): points sharing a pulse get indices 0, 1, … in their order */
function indexedPoints(points: LaneSpec["points"]): { pulse: number; index: number; value: number; interpolation: "linear" | "step" | undefined }[] {
  const seen = new Map<number, number>();
  return points.map(({ pulse, value, interpolation }) => {
    const index = seen.get(pulse) ?? 0;
    seen.set(pulse, index + 1);
    return { pulse, index, value, interpolation };
  });
}

/** Each event's position and value read back against the points written (sorted by position, then index) */
function assertEventsRead(events: readonly { position: number; index: number; value: number }[],
  points: readonly { pulse: number; index: number; value: number }[], what: string): void {
  if (events.length !== points.length) throw new Error(`${what} holds ${events.length} events, the scene wrote ${points.length}`);
  const order = <T extends { index: number }>(list: readonly T[], at: (item: T) => number) =>
    [...list].sort((a, b) => at(a) - at(b) || a.index - b.index);
  const read = order(events, (event) => event.position);
  order(points, (point) => point.pulse).forEach((point, i) => {
    const event = read[i];
    if (event.position !== point.pulse || !Object.is(event.value, Math.fround(point.value))) {
      throw new Error(`${what}: point ${i} wrote (${point.pulse}, ${point.value}), the event reads (${event.position}, ${event.value})`);
    }
  });
}

function applyLane(
  copy: Project, rig: ModRig, lane: LaneSpec, sourcePulses: number,
  resolve: {
    modulatorBox: (key: string) => ModulatorBox;
    probeTarget: (key: ProbeKey) => AutomatableParameterFieldAdapter<number>;
    assignments: ReadonlyMap<string, UUID.Bytes>;
  },
): void {
  const { boxGraph, editing, api, boxAdapters, timelineBox, timelineBoxAdapter } = copy;
  const { target } = lane;
  const points = indexedPoints(lane.points);

  if ("tempo" in target) {
    const collection = timelineBoxAdapter.tempoTrackEvents.unwrap("the project has no tempo collection");
    editing.modify(() => {
      timelineBox.tempoTrack.enabled.setValue(true);
      collection.events.asArray().forEach((event) => event.box.delete());
      for (const { pulse, index, value, interpolation } of points) {
        collection.createEvent({ position: pulse, index, value, interpolation: interpolationOf(interpolation) });
      }
    });
    if (!timelineBox.tempoTrack.enabled.getValue()) throw new Error("the tempo track reads disabled after the scene enabled it");
    assertEventsRead(timelineBoxAdapter.tempoTrackEvents.unwrap("the tempo collection is gone").events.asArray(), points, "the tempo lane");
    return;
  }

  // the lane's owner and target, resolved outside the transaction
  let make: () => TrackBox;
  let what: string;
  let targetField: { address: { toString(): string } };
  if ("probe" in target) {
    const parameter = resolve.probeTarget(target.probe);
    const unit = findAs(boxGraph, rig.units[target.probe], AudioUnitBox, `unit ${target.probe}`);
    make = () => api.createAutomationTrack(unit, parameter.field);
    what = `the lane on probe ${target.probe}`;
    targetField = parameter.field;
  } else if ("depthOf" in target) {
    const uuid = resolve.assignments.get(target.depthOf);
    if (uuid === undefined) throw new Error(`a lane names assignment "${target.depthOf}", which was not created`);
    const modulation = findAs(boxGraph, uuid, ModulationBox, `assignment "${target.depthOf}"`);
    const source = asModulator(modulation.source.targetVertex.unwrap(`assignment "${target.depthOf}" has no source`).box,
      `assignment "${target.depthOf}"'s source`);
    make = () => modulatorLane(boxGraph, source, modulation.depth);
    what = `the depth lane of "${target.depthOf}"`;
    targetField = modulation.depth;
  } else {
    const owner = resolve.modulatorBox(target.modulator.key);
    const spec = { key: target.modulator.key, kind: kindOf(owner) };
    const field = fieldOf(spec, target.modulator.field)(owner);
    make = () => modulatorLane(boxGraph, owner, field);
    what = `the lane on ${target.modulator.key}.${target.modulator.field}`;
    targetField = field;
  }

  const duration = Math.max(sourcePulses, ...points.map(({ pulse }) => pulse + 1));
  const { track, region } = editing.modify(() => {
    const track = make();
    const region = asInstanceOf(api.createTrackRegion(track, 0, duration).unwrap(`${what} got no region`), ValueRegionBox);
    return { track, region };
  }).unwrap(`${what}'s transaction returned nothing`);
  assertPointsAt(track.target, targetField, what);
  // the region's seed event is committed now: clear it and write the points (automation.md, adapter collections)
  editing.append(() => {
    const collection = boxAdapters.adapterFor(region, ValueRegionBoxAdapter).optCollection.unwrap(`${what}'s region has no events`);
    collection.events.asArray().forEach((event) => event.box.delete());
    for (const { pulse, index, value, interpolation } of points) {
      collection.createEvent({ position: pulse, index, value, interpolation: interpolationOf(interpolation) });
    }
  });
  assertEventsRead(boxAdapters.adapterFor(region, ValueRegionBoxAdapter).optCollection.unwrap(`${what}'s region has no events`).events.asArray(), points, what);
  if (track.regions.pointerHub.incoming().length !== 1) throw new Error(`${what} holds ${track.regions.pointerHub.incoming().length} regions`);
}

const asModulator = (box: Box, what: string): ModulatorBox => {
  if (!isModulatorBox(box)) throw new Error(`${what} is a ${box.name}, not a modulator`);
  return box;
};

const kindOf = (box: ModulatorBox): ModulatorKind =>
  box instanceof LfoModulatorBox ? "lfo" : box instanceof StepsModulatorBox ? "steps" : box instanceof RandomModulatorBox ? "random" : "macro";

/**
 * Stems in the order named (the renderer gives stem i as channels 2i / 2i+1): effects in, sends out, the strip
 * applied.
 */
export function stemsConfig(rig: ModRig, probes: readonly ProbeKey[]): ExportConfiguration {
  const stems: Record<string, ExportStemConfiguration> = {};
  for (const key of probes) {
    const id = UUID.toString(rig.units[key]);
    if (Object.hasOwn(stems, id)) throw new Error(`probe ${key} is named twice in the stems`);
    stems[id] = { includeAudioEffects: true, includeSends: false, useInstrumentOutput: false, fileName: `stem-${key}` };
  }
  return { stems };
}
