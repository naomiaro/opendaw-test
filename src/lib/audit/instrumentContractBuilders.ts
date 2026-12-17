/**
 * The instrument contract audit's rig: every instrument it covers, built twice on the live project (`main`, `twin`),
 * plus a bare Vaporisateur (`composite:composite-bare`) for the Composite identity row. Each unit has one note
 * region over bars 1–16 with no notes; a scene writes its notes into the copy it renders (`instrumentContractScene.ts`).
 *
 * Set-up per instrument (debug/2026-12-17-instrument-contract/note.md, Design):
 * - synths and drums: factory defaults
 * - Apparat: `CONTRACT_APPARAT_SCRIPT` compiled onto the box once, on the live project (a render copy inherits the
 *   headered code)
 * - Guitar: Keys mode (`mode` 1; Chords is 0, `device-guitar/src/device.rs:83`)
 * - Cubed: pattern 0 selected, its 64 steps written inactive (a step packs `active` in bit 7; 36 is the schema's
 *   default step, note 36 and not active)
 * - Surgeon: the pattern selector Off (`slot` −1, `device-surgeon/src/device.rs:136-137`)
 * - Nano, Playfield (one pad at key 60) and Sampler (one zone over the whole keyboard): a 1 s 440 Hz sine, root key 60
 * - Composite: one layer holding a Vaporisateur
 *
 * Every sampler unit has a sample of its own (its own `AudioFileBox`), so deleting the other units on a render copy
 * never takes the kept unit's sample with it.
 *
 * A copy has new box instances under the same uuids, so the rig holds uuids only.
 */
import { asInstanceOf, isInstanceOf, UUID } from "@opendaw/lib-std";
import {
  ArrayField, BooleanField, Float32Field, Int32Field, ObjectField, PointerField, PrimitiveField, SchemaBox, type Box, type Field,
} from "@opendaw/lib-box";
import type { ppqn } from "@opendaw/lib-dsp";
import {
  ApparatDeviceBox, AudioFileBox, InstrumentCompositeBox, InstrumentCompositeCellBox, NoteEventCollectionBox, NoteRegionBox, PlayfieldDeviceBox,
  WerkstattParameterBox,
} from "@opendaw/studio-boxes";
import {
  InstrumentFactories, PlayfieldPads, PluginBoxes, ScriptCompiler, type InstrumentBox, type InstrumentFactory,
} from "@opendaw/studio-adapters";
import type { Project } from "@opendaw/studio-core";
import { awaitSampleLoader } from "@/lib/audit/midiEffectRunSupport";
import { sineSample } from "@/lib/audit/midiEffectSemanticsReader";
import { INSTRUMENT_IDS, type InstrumentId, type Override, type Scene } from "./instrumentContractTypes";

/** 4/4 bars 1–16 in pulses (960 a quarter): room for the clap's eight spaced hits (its profile's `pitchHits`) */
export const CONTRACT_REGION_PULSES = 16 * 4 * 960;
/** The samplers' sample: one second of a 440 Hz sine, unit amplitude, played at root key 60 */
export const CONTRACT_SAMPLE = { seconds: 1, hz: 440, rootKey: 60 } as const;
/** The key Playfield's one pad sits on */
export const PLAYFIELD_PAD_KEY = 60;

export type RigVariant = Scene["variant"];
export type RigKey = `${InstrumentId}:${RigVariant}`;

export const rigKey = (instrument: InstrumentId, variant: RigVariant): RigKey => `${instrument}:${variant}`;

export interface RigUnit {
  audioUnitUuid: string;
  instrumentUuid: string;
  regionUuid: string;
}

export interface ContractRig {
  units: ReadonlyMap<string /* `${InstrumentId}:${variant}` */, RigUnit>;
}

/**
 * The Apparat's test script: a sine at the note's equal-tempered frequency against A4 = 440 (the script reads no
 * project tuning: the host passes it the key and cents only), phase 0 at the note frame, gain = velocity, and a 5 ms
 * linear release that ends the voice at exactly zero. A transport reset releases the same way.
 */
export const CONTRACT_APPARAT_SCRIPT = `// @label Contract Sine
class Processor {
  voices = []
  noteOn(pitch, velocity, cent, id) {
    this.voices.push({ id, gain: velocity, step: 0, releasing: false, phase: 0,
      freq: 440 * Math.pow(2, (pitch - 69 + cent / 100) / 12) })
  }
  release(voice) {
    if (voice.releasing) return
    voice.releasing = true
    voice.step = voice.gain / (0.005 * sampleRate)
  }
  noteOff(id) {
    for (const voice of this.voices) if (voice.id === id) this.release(voice)
  }
  reset() {
    for (const voice of this.voices) this.release(voice)
  }
  process(output, block) {
    const [outL, outR] = output
    for (let i = this.voices.length - 1; i >= 0; i--) {
      const voice = this.voices[i]
      for (let s = block.s0; s < block.s1 && voice.gain > 0; s++) {
        const x = Math.sin(2 * Math.PI * voice.phase) * voice.gain
        outL[s] += x
        outR[s] += x
        voice.phase += voice.freq / sampleRate
        if (voice.phase >= 1) voice.phase -= 1
        if (voice.releasing) voice.gain = Math.max(0, voice.gain - voice.step)
      }
      if (voice.releasing && voice.gain <= 0) this.voices.splice(i, 1)
    }
  }
}
`;

const apparatCompiler = ScriptCompiler.create({ headerTag: "apparat", registryName: "apparatProcessors", functionName: "apparat" });
/** The headered form ScriptCompiler writes; an offline render loads a script only with it (export.md) */
const APPARAT_HEADER = /^\/\/ @apparat \w+ \d+ \d+\n/;

type PlainFactory = InstrumentFactory<void, InstrumentBox>;

/** The factory of each instrument that takes no attachment */
const PLAIN_FACTORIES: Partial<Record<InstrumentId, PlainFactory>> = {
  vaporisateur: InstrumentFactories.Vaporisateur,
  neon: InstrumentFactories.Neon,
  tubular: InstrumentFactories.Tubular,
  korpus: InstrumentFactories.Korpus,
  apparat: InstrumentFactories.Apparat,
  guitar: InstrumentFactories.Guitar,
  cubed: InstrumentFactories.Cubed,
  surgeon: InstrumentFactories.Surgeon,
  sampler: InstrumentFactories.Sampler,
  "drum-bell": InstrumentFactories.OpenDrumBell,
  "drum-clap": InstrumentFactories.OpenDrumClap,
  "drum-cymbal": InstrumentFactories.OpenDrumCymbal,
  "drum-hat": InstrumentFactories.OpenDrumHat,
  "drum-kick": InstrumentFactories.OpenDrumKick,
  "drum-perc": InstrumentFactories.OpenDrumPerc,
  "drum-rim": InstrumentFactories.OpenDrumRim,
  "drum-shaker": InstrumentFactories.OpenDrumShaker,
  "drum-snare": InstrumentFactories.OpenDrumSnare,
  "drum-tom": InstrumentFactories.OpenDrumTom,
  composite: InstrumentFactories.InstrumentComposite,
};

/** The `InstrumentFactories` key of each instrument, for the data profiles and the probe */
export const FACTORY_KEYS: Readonly<Record<InstrumentId, string>> = {
  vaporisateur: "Vaporisateur", neon: "Neon", tubular: "Tubular", korpus: "Korpus", apparat: "Apparat",
  guitar: "Guitar", cubed: "Cubed", surgeon: "Surgeon", nano: "Nano", playfield: "Playfield", sampler: "Sampler",
  "drum-bell": "OpenDrumBell", "drum-clap": "OpenDrumClap", "drum-cymbal": "OpenDrumCymbal", "drum-hat": "OpenDrumHat",
  "drum-kick": "OpenDrumKick", "drum-perc": "OpenDrumPerc", "drum-rim": "OpenDrumRim", "drum-shaker": "OpenDrumShaker",
  "drum-snare": "OpenDrumSnare", "drum-tom": "OpenDrumTom", composite: "InstrumentComposite",
};

/** As `buildNanoProject`'s sample deadline */
const SAMPLE_LOAD_DEADLINE_MS = 30_000;
const SAMPLER_OWN_TYPES = ["SamplerZoneBox", "SamplerGroupBox", "SamplerModulationBox"];
const CUBED_INACTIVE_STEP = 36;
const CUBED_STEPS = 64;
const GUITAR_KEYS_MODE = 1;
const SURGEON_SLOT_OFF = -1;

interface Created {
  audioUnitBox: Box;
  instrumentBox: Box;
  trackBox: Parameters<Project["api"]["createNoteRegion"]>[0]["trackBox"];
}

/** A sample of the rig's own: registered with the page's sample provider under a fresh uuid */
function registerSample(project: Project, localAudioBuffers: Map<string, AudioBuffer>, rate: number): UUID.Bytes {
  const samples = sineSample(rate, CONTRACT_SAMPLE.seconds, CONTRACT_SAMPLE.hz);
  const buffer = project.env.audioContext.createBuffer(2, samples.length, rate);
  buffer.getChannelData(0).set(samples);
  buffer.getChannelData(1).set(samples);
  const uuid = UUID.generate();
  localAudioBuffers.set(UUID.toString(uuid), buffer);
  return uuid;
}

/** One unit of `instrument`; samples it needs are registered and returned for the caller to await */
function createUnit(project: Project, instrument: InstrumentId, name: string, localAudioBuffers: Map<string, AudioBuffer>,
  rate: number, samples: UUID.Bytes[]): Created {
  const { editing, api, boxGraph } = project;
  if (instrument === "nano") {
    const uuid = registerSample(project, localAudioBuffers, rate);
    samples.push(uuid);
    return editing.modify(() => {
      const file = AudioFileBox.create(boxGraph, uuid, (box) => {
        box.fileName.setValue(`${name}.wav`);
        box.endInSeconds.setValue(CONTRACT_SAMPLE.seconds);
      });
      return api.createInstrument(InstrumentFactories.Nano, { name, attachment: file });
    }).unwrap(`${name}: createInstrument`);
  }
  if (instrument === "playfield") {
    const uuid = registerSample(project, localAudioBuffers, rate);
    samples.push(uuid);
    return editing.modify(() => api.createInstrument(InstrumentFactories.Playfield, {
      name,
      attachment: [{ note: PLAYFIELD_PAD_KEY, uuid, name: `${name}.wav`, durationInSeconds: CONTRACT_SAMPLE.seconds, exclude: false }],
    })).unwrap(`${name}: createInstrument`);
  }
  const factory = PLAIN_FACTORIES[instrument];
  if (factory === undefined) throw new Error(`no factory for ${instrument}`);
  return editing.modify(() => api.createInstrument(factory, { name })).unwrap(`${name}: createInstrument`);
}

/** Guitar to Keys, Surgeon's selector Off, Cubed's pattern 0 selected and emptied (inside a transaction) */
export function configurePlugin(instrument: "guitar" | "surgeon" | "cubed", box: SchemaBox): void {
  const int = (path: string): Int32Field => asInstanceOf(PluginBoxes.fieldAt(box, path), Int32Field);
  if (instrument === "guitar") int("mode").setValue(GUITAR_KEYS_MODE);
  else if (instrument === "surgeon") int("slot").setValue(SURGEON_SLOT_OFF);
  else {
    int("patternIndex").setValue(0);
    for (let step = 0; step < CUBED_STEPS; step++) int(`patterns.0.steps.${step}`).setValue(CUBED_INACTIVE_STEP);
  }
}

/** One zone over the whole keyboard playing `file` at root key 60, in the Sampler's first group (the factory makes
 *  one; created only if missing, as the device's editor does, `SamplerZones.ts` `addSamples`). Call inside the
 *  transaction that creates `file`: the zone's file pointer is mandatory and the file box a mandatory-edge target. */
export function addSamplerZone(sampler: SchemaBox, file: AudioFileBox): void {
  const graph = sampler.graph;
  const groups = PluginBoxes.fieldAt(sampler, "groups");
  const group = PluginBoxes.collect(groups).at(0) ?? PluginBoxes.append(graph, SAMPLER_OWN_TYPES, "SamplerGroupBox", groups);
  const zone = PluginBoxes.append(graph, SAMPLER_OWN_TYPES, "SamplerZoneBox", PluginBoxes.fieldAt(sampler, "zones"));
  asInstanceOf(zone.field("group").unwrap("the zone has no group pointer"), PointerField).refer(
    group.field("zones").unwrap("the group has no zones field"));
  asInstanceOf(zone.field("file").unwrap("the zone has no file pointer"), PointerField).refer(file);
  asInstanceOf(zone.field("rootKey").unwrap("the zone has no rootKey"), Int32Field).setValue(CONTRACT_SAMPLE.rootKey);
}

/** The instrument's own set-up after its creation committed (a second transaction, or a compile) */
async function setUp(project: Project, instrument: InstrumentId, created: Created, localAudioBuffers: Map<string, AudioBuffer>,
  rate: number, samples: UUID.Bytes[]): Promise<void> {
  const { editing, api, boxGraph } = project;
  const box = created.instrumentBox;
  const schema = (): SchemaBox => asInstanceOf(box, SchemaBox);
  switch (instrument) {
    case "apparat": {
      const apparat = asInstanceOf(box, ApparatDeviceBox);
      await apparatCompiler.compile(project.env.audioContext, editing, apparat, CONTRACT_APPARAT_SCRIPT);
      if (!APPARAT_HEADER.test(apparat.code.getValue())) throw new Error("the Apparat script compiled without its header");
      return;
    }
    case "guitar":
    case "surgeon":
    case "cubed":
      editing.modify(() => configurePlugin(instrument, schema()));
      return;
    case "sampler": {
      const uuid = registerSample(project, localAudioBuffers, rate);
      samples.push(uuid);
      editing.modify(() => {
        const file = AudioFileBox.create(boxGraph, uuid, (f) => {
          f.fileName.setValue(`${box.name}-${UUID.toString(uuid)}.wav`);
          f.endInSeconds.setValue(CONTRACT_SAMPLE.seconds);
        });
        addSamplerZone(schema(), file);
      });
      return;
    }
    case "composite": {
      const composite = asInstanceOf(box, InstrumentCompositeBox);
      editing.modify(() => api.createCompositeLayer(composite, InstrumentFactories.Vaporisateur).result());
      const cells = compositeCells(composite);
      if (cells.length !== 1) throw new Error(`the Composite has ${cells.length} layers after creating one`);
      return;
    }
    default:
      return;
  }
}

const compositeCells = (composite: InstrumentCompositeBox): InstrumentCompositeCellBox[] =>
  composite.cells.pointerHub.incoming().map(({ box }) => box)
    .filter((box): box is InstrumentCompositeCellBox => isInstanceOf(box, InstrumentCompositeCellBox));

/** The instrument a cell (a layer or a pad) holds */
const cellInstrument = (cell: InstrumentCompositeCellBox): Box => {
  const hosted = cell.instrument.pointerHub.incoming().map(({ box }) => box);
  if (hosted.length !== 1) throw new Error(`a cell holds ${hosted.length} instruments, expected one`);
  return hosted[0];
};

/** The rig on the live project: each instrument `main` and `twin`, then the bare Vaporisateur; samples loaded */
export async function buildContractRig(project: Project, localAudioBuffers: Map<string, AudioBuffer>, rate: number): Promise<ContractRig> {
  const units = new Map<string, RigUnit>();
  const samples: UUID.Bytes[] = [];
  const plan: { instrument: InstrumentId; variant: RigVariant; as: InstrumentId }[] = [];
  for (const id of INSTRUMENT_IDS) for (const variant of ["main", "twin"] as const) plan.push({ instrument: id, variant, as: id });
  plan.push({ instrument: "composite", variant: "composite-bare", as: "vaporisateur" });
  project.editing.modify(() => project.timelineBox.loopArea.enabled.setValue(false));
  for (const { instrument, variant, as } of plan) {
    const name = rigKey(instrument, variant);
    const created = createUnit(project, as, name, localAudioBuffers, rate, samples);
    await setUp(project, as, created, localAudioBuffers, rate, samples);
    const region = project.editing.modify(() => project.api.createNoteRegion({
      trackBox: created.trackBox,
      position: 0 as ppqn,
      duration: CONTRACT_REGION_PULSES as ppqn,
      loopDuration: CONTRACT_REGION_PULSES as ppqn,
      name,
    })).unwrap(`${name}: createNoteRegion`);
    units.set(name, {
      audioUnitUuid: UUID.toString(created.audioUnitBox.address.uuid),
      instrumentUuid: UUID.toString(created.instrumentBox.address.uuid),
      regionUuid: UUID.toString(region.address.uuid),
    });
  }
  for (const uuid of samples) await awaitSampleLoader(project.sampleManager.getOrCreate(uuid), SAMPLE_LOAD_DEADLINE_MS);
  return { units };
}

/** The notes in a region's event collection. `region.events` points at the collection's `owners` field (whose
 *  incoming pointers are the regions), so the notes are the incoming pointers of the collection's `events` field. */
export function regionNoteCount(region: NoteRegionBox): number {
  const collection = asInstanceOf(region.events.targetVertex.unwrap("the region has no event collection").box, NoteEventCollectionBox);
  return collection.events.pointerHub.incoming().length;
}

/** Throws the audit's error for a path that does not resolve; a lookup's own error is kept as the cause */
const unknownPath = (box: Box, path: string, cause?: unknown): never => {
  const message = `unknown field path '${path}' on ${box.name}`;
  if (cause === undefined) throw new Error(message);
  throw new Error(`${message}: ${cause instanceof Error ? cause.message : String(cause)}`, { cause });
};

/** The child of a box or field named `step` (an array index on an array field) */
function childOf(owner: Box | Field, step: string): Field | undefined {
  if (owner instanceof ArrayField) {
    const index = Number(step);
    return Number.isInteger(index) && index >= 0 ? owner.fields()[index] : undefined;
  }
  return owner.fields().find((field) => field.fieldName === step);
}

/** The field at a dotted path on a box: `PluginBoxes.fieldAt` on a plugin box, field names on the others; `fail`
 *  when it does not resolve */
function fieldAtPath(box: Box, path: string, fail: (cause?: unknown) => never): Field {
  if (box instanceof SchemaBox) {
    try {
      return PluginBoxes.fieldAt(box, path);
    } catch (error) {
      return fail(error);
    }
  }
  let owner: Box | Field = box;
  for (const step of path.split(".")) {
    const next = childOf(owner, step);
    if (next === undefined) return fail();
    owner = next;
  }
  return owner as Field;
}

/** The writable field an override path names on the instrument box, through the container's own boxes */
export function resolveOverrideField(box: Box, path: string): PrimitiveField {
  const [head, ...rest] = path.split(".");
  const tail = rest.join(".");
  const fail = (cause?: unknown): never => unknownPath(box, path, cause);
  let field: Field;
  if (box instanceof InstrumentCompositeBox && (head === "layer" || head === "layerDevice") && tail !== "") {
    const cells = compositeCells(box);
    if (cells.length !== 1) throw new Error(`the Composite has ${cells.length} layers, expected one`);
    field = head === "layer" ? fieldAtPath(cells[0], tail, fail) : fieldAtPath(cellInstrument(cells[0]), tail, fail);
  } else if (box instanceof PlayfieldDeviceBox && (head === "pad" || head === "padDevice") && tail !== "") {
    const pads = PlayfieldPads.padsOf(box);
    if (pads.length !== 1) throw new Error(`the Playfield has ${pads.length} pads, expected one`);
    field = head === "pad" ? fieldAtPath(pads[0], tail, fail) : fieldAtPath(cellInstrument(pads[0]), tail, fail);
  } else if (box instanceof ApparatDeviceBox && head === "param" && tail !== "") {
    const params = box.parameters.pointerHub.incoming().map(({ box: p }) => p)
      .filter((p): p is WerkstattParameterBox => isInstanceOf(p, WerkstattParameterBox) && p.label.getValue() === tail);
    if (params.length !== 1) return fail();
    field = params[0].value;
  } else {
    field = fieldAtPath(box, path, fail);
  }
  if (!(field instanceof Float32Field || field instanceof Int32Field || field instanceof BooleanField)) return fail();
  return field;
}

/** Writes the override (call inside a transaction); throws on an unknown path or a value of the wrong type */
export function applyOverride(box: Box, override: Override): void {
  const field = resolveOverrideField(box, override.path);
  const { value, path } = override;
  if (field instanceof BooleanField) {
    if (typeof value !== "boolean") throw new Error(`'${path}' on ${box.name} is a boolean field, given ${value}`);
    field.setValue(value);
    return;
  }
  if (typeof value !== "number" || !Number.isFinite(value)) throw new Error(`'${path}' on ${box.name} takes a finite number, given ${value}`);
  if (field instanceof Int32Field) {
    if (!Number.isInteger(value)) throw new Error(`'${path}' on ${box.name} is an integer field, given ${value}`);
    field.setValue(value);
    return;
  }
  asInstanceOf(field, Float32Field).setValue(value);
}

/** What an override path must read back after its transaction */
export function overrideReadBack(override: Override): number | boolean {
  return typeof override.value === "number" ? Math.fround(override.value) : override.value;
}

export interface FieldPath {
  path: string;
  type: "float" | "int" | "bool";
  deprecated: boolean;
}

function collectLeaves(owner: Box | Field, prefix: string, out: FieldPath[]): void {
  for (const field of owner.fields()) {
    const step = owner instanceof ArrayField ? String(owner.fields().indexOf(field)) : field.fieldName;
    const path = prefix === "" ? step : `${prefix}.${step}`;
    if (field instanceof Float32Field) out.push({ path, type: "float", deprecated: field.deprecated });
    else if (field instanceof Int32Field) out.push({ path, type: "int", deprecated: field.deprecated });
    else if (field instanceof BooleanField) out.push({ path, type: "bool", deprecated: field.deprecated });
    else if (field instanceof ObjectField || field instanceof ArrayField) collectLeaves(field, path, out);
  }
}

/** Every number and boolean field an override can name on the instrument box, container prefixes included */
export function overridePaths(box: Box): FieldPath[] {
  const out: FieldPath[] = [];
  const prefixed = (prefix: string, owner: Box): void => collectLeaves(owner, prefix, out);
  if (box instanceof InstrumentCompositeBox) {
    collectLeaves(box, "", out);
    for (const cell of compositeCells(box)) {
      prefixed("layer", cell);
      prefixed("layerDevice", cellInstrument(cell));
    }
  } else if (box instanceof PlayfieldDeviceBox) {
    collectLeaves(box, "", out);
    for (const pad of PlayfieldPads.padsOf(box)) {
      prefixed("pad", pad);
      prefixed("padDevice", cellInstrument(pad));
    }
  } else if (box instanceof ApparatDeviceBox) {
    collectLeaves(box, "", out);
    for (const { box: p } of box.parameters.pointerHub.incoming()) {
      if (isInstanceOf(p, WerkstattParameterBox)) out.push({ path: `param.${p.label.getValue()}`, type: "float", deprecated: false });
    }
  } else {
    collectLeaves(box, "", out);
  }
  return out;
}
