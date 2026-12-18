/**
 * The mixer routing audit's rig and scenes.
 *
 * The live project holds three Tapes (A, B, C) and nothing else the audit adds: `buildLiveRig` creates them once at
 * boot and compiles each latency script once on a holder Tape, keeps the headered code, and deletes the holder
 * again (even a muted unit's declared latency counts toward compensation, so it must not reach a render copy: the
 * export regression audit's latency cases declare on a muted holder, `exportRegressionProject.ts` LATENCY_DEVICES,
 * and its `script-150ms-parallel` case reports that holder's latency, debug/2026-11-06-export-regression/note.md,
 * "The controls").
 * A row's scene goes on its render copy only, inside `renderOfflineSlice`'s `mutateCopy`: `buildScene` removes the
 * master Maximizer (exactly one, or it throws), `applyScene` builds the buses and writes regions, routes, strips and
 * sends, and `buildScene` inserts the devices.
 *
 * A copy has new box instances under the same uuids, so the rig holds uuids and every box is resolved on the graph at
 * hand. Every key a spec names must resolve, and every pointer and strip value written is read back after its transaction: a scene
 * that did not apply throws (an errored row), never renders as silence that a judge could read as a pass.
 *
 * `applyScene` is box-level and tested in Node on a skeleton; `buildScene`'s device inserts and `buildLiveRig` need a
 * Project and are verified on the page.
 */
import { asInstanceOf, UUID, type Class, type Editing } from "@opendaw/lib-std";
import { EffectDeviceSchemaBox, type BoxGraph, type PointerField } from "@opendaw/lib-box";
import {
  AudioBusBox, AudioSinkDeviceBox, AudioUnitBox, AuxSendBox, TrackBox, WerkstattDeviceBox, type BoxIO,
} from "@opendaw/studio-boxes";
import { AudioBusFactory, InstrumentFactories, ScriptCompiler, type ProjectSkeleton } from "@opendaw/studio-adapters";
import { AudioSendRouting, AudioUnitType, Colors, IconSymbol } from "@opendaw/studio-enums";
import { EffectFactories, type Project } from "@opendaw/studio-core";
import { audioEffectsFieldOf } from "@/lib/adapterUtils";
import { floatField } from "@/lib/deviceFields";
import { removeCopyMaximizer } from "./midiEffectChain";
import { placeSourceRegion } from "./placeSource";

export type UnitKey = "A" | "B" | "C";
/** Scene-local bus names; never "A", "B", "C" or "master" */
export type BusKey = string;

export const UNIT_KEYS: readonly UnitKey[] = ["A", "B", "C"];

export interface LiveRig {
  units: Record<UnitKey, UUID.Bytes>;
  tracks: Record<UnitKey, UUID.Bytes>;
  /** Headered Werkstatt code by script key (e.g. "delay-150-declare-150"), compiled once on the live project */
  latencyCode: ReadonlyMap<string, string>;
}

export interface StripSettings {
  volumeDb?: number;
  panning?: number;
  mute?: boolean;
  solo?: boolean;
}

export interface SendSpec {
  from: UnitKey | BusKey;
  to: BusKey;
  gainDb?: number;
  panning?: number;
  /** Absent: the field is never written, so the schema default (Post) is what renders */
  routing?: "pre" | "post";
}

export interface BusSpec {
  key: BusKey;
  kind: "bus" | "aux";
  /** The bus this bus's unit outputs into; absent: the master */
  into?: BusKey;
}

export type DeviceSpec =
  | { on: UnitKey | BusKey; kind: "latency"; script: string }
  | { on: UnitKey | BusKey; kind: "waveshaper"; settings: Record<string, number> }
  /** A Sink into bus `into`, Pass Through at its default (−inf dB), so the unit is heard through that bus alone */
  | { on: UnitKey | BusKey; kind: "sink"; into: BusKey };

export interface SceneSpec {
  /** Signal key per unit; a unit without one has no region and stays silent */
  regions: Partial<Record<UnitKey, string>>;
  buses?: readonly BusSpec[];
  routes?: Partial<Record<UnitKey | BusKey, BusKey | "master">>;
  strips?: Partial<Record<UnitKey | BusKey | "master", StripSettings>>;
  sends?: readonly SendSpec[];
  devices?: readonly DeviceSpec[];
}

/** What `applyScene` writes to: a whole Project, or a skeleton with an editing in Node */
export interface SceneTarget {
  boxGraph: BoxGraph<BoxIO.TypeMap>;
  editing: Editing;
  skeleton: ProjectSkeleton;
}

export interface SceneBus {
  bus: UUID.Bytes;
  /** The bus's own audio unit: its strip, its sends and its devices */
  unit: UUID.Bytes;
}

export interface AppliedScene {
  buses: ReadonlyMap<BusKey, SceneBus>;
}

const RESERVED_KEYS: ReadonlySet<string> = new Set([...UNIT_KEYS, "master"]);

const isUnitKey = (key: string): key is UnitKey => (UNIT_KEYS as readonly string[]).includes(key);

const findAs = <T>(boxGraph: BoxGraph<BoxIO.TypeMap>, uuid: UUID.Bytes, clazz: Class<T>, what: string): T =>
  asInstanceOf(boxGraph.findBox(uuid).unwrap(`${what} (${UUID.toString(uuid)}) is not on this graph`), clazz);

/** Throws unless `pointer` points at `target` once the transaction that wrote it has committed */
function assertPointsAt(pointer: PointerField, target: { address: { toString(): string } }, what: string): void {
  const actual = pointer.targetAddress.match({ none: () => "nothing", some: (address) => address.toString() });
  const expected = target.address.toString();
  if (actual !== expected) throw new Error(`${what} points at ${actual}, not ${expected}`);
}

/**
 * Builds the spec's buses (each in its own transaction: a unit's mixer index is read from pointers that resolve when
 * the transaction ends), then writes regions, routes, strips and sends in one transaction, then reads every pointer
 * and strip value back. The timeline's tempo is the copy's own; nothing here writes it.
 */
export function applyScene(
  target: SceneTarget, rig: Pick<LiveRig, "units" | "tracks">, spec: SceneSpec,
  sources: ReadonlyMap<string, UUID.Bytes>, seconds: number,
): AppliedScene {
  const { boxGraph, editing, skeleton } = target;
  const { primaryAudioBusBox, primaryAudioUnitBox, timelineBox } = skeleton.mandatoryBoxes;
  const busSpecs = spec.buses ?? [];

  // every key first, so a bad spec throws before the graph is touched
  const busKeys = new Set<string>();
  for (const { key } of busSpecs) {
    if (RESERVED_KEYS.has(key)) throw new Error(`bus key "${key}" is reserved for a unit or the master`);
    if (busKeys.has(key)) throw new Error(`bus key "${key}" is declared twice`);
    busKeys.add(key);
  }
  const checkBus = (key: string, where: string): void => {
    if (!busKeys.has(key)) throw new Error(`${where} names bus "${key}", which the scene does not declare`);
  };
  const checkChannel = (key: string, where: string): void => {
    if (!isUnitKey(key)) checkBus(key, where);
  };
  for (const { key, into } of busSpecs) if (into !== undefined) checkBus(into, `bus ${key}'s into`);
  for (const [from, to] of Object.entries(spec.routes ?? {})) {
    checkChannel(from, "a route");
    if (to === undefined) continue;
    if (to !== "master") checkBus(to, `the route from ${from}`);
    if (busSpecs.some(({ key, into }) => key === from && into !== undefined)) {
      throw new Error(`bus ${from} has both an into and a route`);
    }
  }
  for (const key of Object.keys(spec.strips ?? {})) if (key !== "master") checkChannel(key, "a strip");
  for (const { from, to } of spec.sends ?? []) {
    checkChannel(from, "a send");
    checkBus(to, `the send from ${from}`);
  }
  for (const device of spec.devices ?? []) {
    checkChannel(device.on, "a device");
    if (device.kind === "sink") checkBus(device.into, `the Sink on ${device.on}`);
  }
  const regionSamples: [UnitKey, string, UUID.Bytes][] = [];
  for (const [unitKey, signal] of Object.entries(spec.regions) as [string, string | undefined][]) {
    if (signal === undefined) continue;
    if (!isUnitKey(unitKey)) throw new Error(`a region names "${unitKey}", which is not a unit`);
    const sample = sources.get(signal);
    if (sample === undefined) throw new Error(`unit ${unitKey}'s region names signal "${signal}", which has no source`);
    regionSamples.push([unitKey, signal, sample]);
  }

  const buses = new Map<BusKey, SceneBus>();
  for (const { key, kind } of busSpecs) {
    const bus = editing
      .modify(() => AudioBusFactory.create(skeleton, key, IconSymbol.AudioBus,
        kind === "bus" ? AudioUnitType.Bus : AudioUnitType.Aux, kind === "bus" ? Colors.blue : Colors.green))
      .unwrap(`no ${kind} "${key}" was created`);
    const unit = asInstanceOf(bus.output.targetVertex.unwrap(`bus "${key}" has no audio unit`).box, AudioUnitBox);
    buses.set(key, { bus: bus.address.uuid, unit: unit.address.uuid });
  }

  const unitOf = (key: UnitKey | BusKey | "master"): AudioUnitBox => {
    if (key === "master") return primaryAudioUnitBox;
    if (isUnitKey(key)) return findAs(boxGraph, rig.units[key], AudioUnitBox, `unit ${key}`);
    const bus = buses.get(key);
    if (bus === undefined) throw new Error(`no bus "${key}"`);
    return findAs(boxGraph, bus.unit, AudioUnitBox, `bus ${key}'s unit`);
  };
  const busOf = (key: BusKey | "master"): AudioBusBox => {
    if (key === "master") return primaryAudioBusBox;
    const bus = buses.get(key);
    if (bus === undefined) throw new Error(`no bus "${key}"`);
    return findAs(boxGraph, bus.bus, AudioBusBox, `bus ${key}`);
  };

  // resolved outside the transaction, so a missing box throws before anything is written
  const routes: [string, AudioUnitBox, AudioBusBox][] = [];
  for (const { key, into } of busSpecs) if (into !== undefined) routes.push([`bus ${key}`, unitOf(key), busOf(into)]);
  for (const [from, to] of Object.entries(spec.routes ?? {}) as [string, string | undefined][]) {
    if (to !== undefined) routes.push([from, unitOf(from), busOf(to)]);
  }
  const strips = (Object.entries(spec.strips ?? {}) as [string, StripSettings | undefined][])
    .flatMap(([key, settings]) => (settings === undefined ? [] : [[unitOf(key), settings, key] as const]));
  const sends = (spec.sends ?? []).map((send) => ({ send, unit: unitOf(send.from), bus: busOf(send.to) }));
  const tracks = regionSamples.map(([unitKey, signal, sample]) =>
    ({ track: findAs(boxGraph, rig.tracks[unitKey], TrackBox, `unit ${unitKey}'s track`), signal, sample }));
  const nextSendIndex = new Map<AudioUnitBox, number>();
  const bpm = timelineBox.bpm.getValue();

  const created = editing.modify(() => {
    for (const { track, signal, sample } of tracks) placeSourceRegion(boxGraph, track, sample, { key: signal, seconds }, bpm);
    for (const [, unit, bus] of routes) unit.output.refer(bus.input);
    for (const [unit, { volumeDb, panning, mute, solo }] of strips) {
      if (volumeDb !== undefined) unit.volume.setValue(volumeDb);
      if (panning !== undefined) unit.panning.setValue(panning);
      if (mute !== undefined) unit.mute.setValue(mute);
      if (solo !== undefined) unit.solo.setValue(solo);
    }
    return sends.map(({ send, unit, bus }) => {
      const index = nextSendIndex.get(unit) ?? unit.auxSends.pointerHub.incoming().length;
      nextSendIndex.set(unit, index + 1);
      return AuxSendBox.create(boxGraph, UUID.generate(), (box) => {
        box.audioUnit.refer(unit.auxSends);
        box.targetBus.refer(bus.input);
        box.index.setValue(index);
        if (send.gainDb !== undefined) box.sendGain.setValue(send.gainDb);
        if (send.panning !== undefined) box.sendPan.setValue(send.panning);
        if (send.routing !== undefined) box.routing.setValue(send.routing === "pre" ? AudioSendRouting.Pre : AudioSendRouting.Post);
      });
    });
  }).unwrap("the scene's transaction returned nothing");

  for (const [from, unit, bus] of routes) assertPointsAt(unit.output, bus.input, `${from}'s output`);
  for (const [unit, { volumeDb, panning, mute, solo }, key] of strips) {
    const what = `the strip of ${key}`;
    // the volume field holds a 32-bit float, so the written dB reads back rounded
    if (volumeDb !== undefined && unit.volume.getValue() !== Math.fround(volumeDb)) {
      throw new Error(`${what}: volume reads ${unit.volume.getValue()} dB, written ${volumeDb}`);
    }
    if (panning !== undefined && unit.panning.getValue() !== Math.fround(panning)) {
      throw new Error(`${what}: panning reads ${unit.panning.getValue()}, written ${panning}`);
    }
    if (mute !== undefined && unit.mute.getValue() !== mute) throw new Error(`${what}: mute reads ${unit.mute.getValue()}, written ${mute}`);
    if (solo !== undefined && unit.solo.getValue() !== solo) throw new Error(`${what}: solo reads ${unit.solo.getValue()}, written ${solo}`);
  }
  created.forEach((box, i) => {
    const { send, unit, bus } = sends[i];
    const what = `the send from ${send.from} to ${send.to}`;
    if (boxGraph.findBox(box.address.uuid).isEmpty()) throw new Error(`${what} is not on the graph after its transaction`);
    assertPointsAt(box.audioUnit, unit.auxSends, `${what}'s source`);
    assertPointsAt(box.targetBus, bus.input, `${what}'s target`);
  });
  for (const { track, signal } of tracks) {
    const placed = track.regions.pointerHub.incoming().length;
    if (placed !== 1) throw new Error(`the track for "${signal}" holds ${placed} regions after placing, expected 1`);
  }
  return { buses };
}

/**
 * The headered form ScriptCompiler writes (`// @werkstatt js <version> <update>`): headerless code never loads.
 * Mirrors upstream `createHeaderPattern` (packages/studio/adapters/src/ScriptCompiler.ts).
 */
const WERKSTATT_HEADER = /^\/\/ @werkstatt \w+ \d+ \d+\n/;

/**
 * Runs on a render copy before its renderer exists: removes the master Maximizer (exactly one, or it throws), applies
 * the scene, then inserts its devices, each in its own transaction (a chain's next index is read from pointers that
 * resolve when the transaction ends). A latency device is a Werkstatt given the rig's headered code in its inserting
 * transaction; the offline renderer registers the script from that header.
 */
export function buildScene(
  copy: Project, rig: LiveRig, spec: SceneSpec, sources: ReadonlyMap<string, UUID.Bytes>, seconds: number,
): void {
  removeCopyMaximizer(copy);

  const { buses } = applyScene({ boxGraph: copy.boxGraph, editing: copy.editing, skeleton: copy.skeleton }, rig, spec, sources, seconds);
  const hostOf = (key: UnitKey | BusKey): AudioUnitBox => {
    const uuid = isUnitKey(key) ? rig.units[key] : buses.get(key)?.unit;
    if (uuid === undefined) throw new Error(`a device names "${key}", which the scene does not hold`);
    return findAs(copy.boxGraph, uuid, AudioUnitBox, `the device host ${key}`);
  };

  for (const device of spec.devices ?? []) {
    const field = audioEffectsFieldOf(copy, hostOf(device.on));
    if (device.kind === "latency") {
      const code = rig.latencyCode.get(device.script);
      if (code === undefined) throw new Error(`the rig compiled no script "${device.script}"`);
      if (!WERKSTATT_HEADER.test(code)) throw new Error(`script "${device.script}" carries no Werkstatt header`);
      const box = copy.editing
        .modify(() => {
          const werkstatt = asInstanceOf(copy.api.insertEffect(field, EffectFactories.AudioNamed.Werkstatt), WerkstattDeviceBox);
          werkstatt.code.setValue(code);
          return werkstatt;
        })
        .unwrap(`no Werkstatt was created on ${device.on}`);
      if (box.code.getValue() !== code) throw new Error(`the Werkstatt on ${device.on} does not hold script "${device.script}"`);
      assertPointsAt(box.host, field, `the Werkstatt on ${device.on}`);
    } else if (device.kind === "sink") {
      const target = buses.get(device.into);
      if (target === undefined) throw new Error(`no bus "${device.into}"`);
      const bus = findAs(copy.boxGraph, target.bus, AudioBusBox, `bus ${device.into}`);
      const box = copy.editing
        .modify(() => {
          const sink = asInstanceOf(copy.api.insertEffect(field, EffectFactories.AudioNamed.Sink), AudioSinkDeviceBox);
          sink.targetBus.refer(bus.input);
          return sink;
        })
        .unwrap(`no Sink was created on ${device.on}`);
      assertPointsAt(box.host, field, `the Sink on ${device.on}`);
      assertPointsAt(box.targetBus, bus.input, `the Sink on ${device.on}'s target`);
      if (box.pass.getValue() !== Number.NEGATIVE_INFINITY) throw new Error(`the Sink on ${device.on} passes ${box.pass.getValue()} dB, expected −inf`);
    } else {
      const box = copy.editing
        .modify(() => {
          const shaper = asInstanceOf(copy.api.insertEffect(field, EffectFactories.AudioNamed.Waveshaper), EffectDeviceSchemaBox);
          for (const [path, value] of Object.entries(device.settings)) floatField(shaper, path).setValue(value);
          return shaper;
        })
        .unwrap(`no Waveshaper was created on ${device.on}`);
      assertPointsAt(box.host, field, `the Waveshaper on ${device.on}`);
    }
  }
}

const werkstattCompiler = ScriptCompiler.create({
  headerTag: "werkstatt",
  registryName: "werkstattProcessors",
  functionName: "werkstatt",
});

/**
 * Boot-time rig on the live project: three Tapes A, B, C, and each script compiled once on a holder Tape
 * (compiled outside any transaction, after the insert committed), its headered code kept by script key. The holder
 * and its Werkstatts are deleted afterwards, so no declared latency stays on the live project.
 */
export async function buildLiveRig(project: Project, scripts: ReadonlyMap<string, string>): Promise<LiveRig> {
  const { editing, api, boxGraph } = project;
  const createTape = () => editing.modify(() => api.createInstrument(InstrumentFactories.Tape)).unwrap("no Tape was created");
  const tapes = { A: createTape(), B: createTape(), C: createTape() };
  const latencyCode = new Map<string, string>();
  if (scripts.size > 0) {
    const holder = createTape().audioUnitBox;
    const holderUuid = holder.address.uuid;
    let compileFailed = false;
    try {
      for (const [key, script] of scripts) {
        const field = audioEffectsFieldOf(project, holder);
        const box = editing
          .modify(() => asInstanceOf(api.insertEffect(field, EffectFactories.AudioNamed.Werkstatt), WerkstattDeviceBox))
          .unwrap(`no Werkstatt was created for script "${key}"`);
        await werkstattCompiler.compile(project.env.audioContext, editing, box, script);
        const code = box.code.getValue();
        if (!WERKSTATT_HEADER.test(code)) throw new Error(`script "${key}" compiled without a Werkstatt header`);
        latencyCode.set(key, code);
      }
    } catch (cause) {
      compileFailed = true;
      throw cause;
    } finally {
      // a failed compile's error stays the one thrown: a failed delete, or a holder left behind, is then logged, not
      // thrown over it
      let leftBehind: unknown = undefined;
      try {
        editing.modify(() => api.deleteAudioUnit(holder));
        if (boxGraph.findBox(holderUuid).nonEmpty()) leftBehind = new Error("the holder Tape is still on the project after its delete");
      } catch (cause) {
        leftBehind = cause;
      }
      if (leftBehind !== undefined) {
        if (!compileFailed) throw leftBehind;
        const message = leftBehind instanceof Error ? leftBehind.message : String(leftBehind);
        console.error(`[mixer-routing] holder delete failed while a compile error is pending: ${message}`);
      }
    }
  }
  return {
    units: { A: tapes.A.audioUnitBox.address.uuid, B: tapes.B.audioUnitBox.address.uuid, C: tapes.C.audioUnitBox.address.uuid },
    tracks: { A: tapes.A.trackBox.address.uuid, B: tapes.B.trackBox.address.uuid, C: tapes.C.trackBox.address.uuid },
    latencyCode,
  };
}
