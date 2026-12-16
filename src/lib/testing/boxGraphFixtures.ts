/**
 * Test fixtures: a real box graph with sampler instruments on it, built in
 * Node without an AudioContext. For unit tests only — nothing in the app
 * imports this file.
 */
import { Option, UUID } from "@opendaw/lib-std";
import { BoxEditing, type BoxGraph, type EffectDeviceSchemaBox, type InstrumentDeviceSchemaBox } from "@opendaw/lib-box";
import { GrooveShuffleBox, NoteEventCollectionBox, NoteRegionBox, TrackBox, type AudioUnitBox, type BoxIO } from "@opendaw/studio-boxes";
import {
  AudioUnitFactory, BoxAdapters, InstrumentFactories, ParameterFieldAdapters, PluginDevices, PluginInstrumentAdapter,
  PluginMidiEffectAdapter, ProjectSkeleton, TrackType, type BoxAdaptersContext,
} from "@opendaw/studio-adapters";
import { DEVICE_BOX_TYPES, type DeviceId } from "@/lib/midiEffects/devices";
import { AudioUnitType, IconSymbol } from "@opendaw/studio-enums";
import type { Project } from "@opendaw/studio-core";
// by path: the package index reaches for AudioWorkletNode, which Node does not have
import { ProjectApi } from "../../../node_modules/@opendaw/studio-core/dist/project/ProjectApi.js";

export type Graph = BoxGraph<BoxIO.TypeMap>;

/** Run `work` as one committed transaction */
export function transact<T>(boxGraph: Graph, work: () => T): T {
  boxGraph.beginTransaction();
  const result = work();
  boxGraph.endTransaction();
  return result;
}

export interface SamplerGraph {
  readonly boxGraph: Graph;
  readonly samplers: InstrumentDeviceSchemaBox[];
}

/** An empty project skeleton with `count` Nano samplers, each on its own audio unit, no sample attached */
export function graphWithSamplers(count: number): SamplerGraph {
  const skeleton = ProjectSkeleton.empty({ createOutputMaximizer: false, createDefaultUser: false });
  const { boxGraph } = skeleton;
  const samplers = transact(boxGraph, () =>
    Array.from({ length: count }, (_, index) => {
      const unit = AudioUnitFactory.create(skeleton, AudioUnitType.Instrument, Option.None);
      return InstrumentFactories.Nano.create(boxGraph, unit.input, `Sampler ${index}`, IconSymbol.NanoWave) as InstrumentDeviceSchemaBox;
    })
  );
  return { boxGraph, samplers };
}

export interface SamplerFixture {
  readonly boxGraph: Graph;
  readonly box: InstrumentDeviceSchemaBox;
  /** The SDK's own adapter, so parameters carry their real value and string mappings */
  readonly adapter: PluginInstrumentAdapter;
  /** What the binding helpers take in place of a whole Project */
  readonly project: { readonly editing: BoxEditing };
}

/**
 * One sampler with the SDK's real parameter adapters. The adapter context is
 * the minimum those adapters touch off the main thread: the parameter registry.
 */
export function samplerFixture(): SamplerFixture {
  const { boxGraph, samplers: [box] } = graphWithSamplers(1);
  const context = {
    parameterFieldAdapters: new ParameterFieldAdapters(),
    isMainThread: false,
  } as unknown as BoxAdaptersContext;
  const adapter = new PluginInstrumentAdapter(context, box);
  return { boxGraph, box, adapter, project: { editing: new BoxEditing(boxGraph) } };
}

/** The skeleton's Global Shuffle, the groove `EffectFactories.Zeitgeist` points a new device at. */
function globalShuffleOf(skeleton: ProjectSkeleton): GrooveShuffleBox {
  const groove = skeleton.mandatoryBoxes.rootBox.groove.targetVertex.unwrap("the project has no global groove").box;
  if (!(groove instanceof GrooveShuffleBox)) throw new Error(`the global groove is a ${groove.constructor.name}, not a GrooveShuffleBox`);
  return groove;
}

export interface ZeitgeistGraph {
  readonly boxGraph: Graph;
  readonly unit: AudioUnitBox;
  readonly device: EffectDeviceSchemaBox;
  readonly groove: GrooveShuffleBox;
}

/**
 * One instrument unit with a Zeitgeist on its MIDI chain, pointing at the project's Global Shuffle as the factory
 * does (duration 480 and amount 0.6, the schema's defaults).
 */
export function graphWithZeitgeist(): ZeitgeistGraph {
  const skeleton = ProjectSkeleton.empty({ createOutputMaximizer: false, createDefaultUser: false });
  const { boxGraph } = skeleton;
  return transact(boxGraph, () => {
    const unit = AudioUnitFactory.create(skeleton, AudioUnitType.Instrument, Option.None);
    const groove = globalShuffleOf(skeleton);
    const device = PluginDevices.createStockEffect(boxGraph, "ZeitgeistDeviceBox", unit.midiEffects, 0, "Zeitgeist", { groove });
    return { boxGraph, unit, device, groove };
  });
}

export interface MidiEffectFixture {
  readonly boxGraph: Graph;
  readonly unit: AudioUnitBox;
  readonly box: EffectDeviceSchemaBox;
  /** The SDK's own adapter, so parameters carry their real value and string mappings */
  readonly adapter: PluginMidiEffectAdapter;
  /** A registry on the same context for code that resolves adapters itself (`project.boxAdapters.adapterFor`); it makes its own adapter for `box`, not `adapter`, so assert on the box, never on adapter identity */
  readonly boxAdapters: BoxAdapters;
  readonly editing: BoxEditing;
}

/**
 * One instrument unit with one stock MIDI effect on its chain, created the way the factories do
 * (`PluginDevices.createStockEffect`, the plugin's manifest pointing a Zeitgeist at the project's Global Shuffle). The
 * adapter context is the minimum the plugin adapters touch off the main thread: the parameter registry, plus a
 * `BoxAdapters` for code that resolves the Zeitgeist's groove adapter.
 */
export function midiEffectFixture(id: DeviceId): MidiEffectFixture {
  const skeleton = ProjectSkeleton.empty({ createOutputMaximizer: false, createDefaultUser: false });
  const { boxGraph } = skeleton;
  const { unit, box } = transact(boxGraph, () => {
    const unit = AudioUnitFactory.create(skeleton, AudioUnitType.Instrument, Option.None);
    const box = PluginDevices.createStockEffect(boxGraph, DEVICE_BOX_TYPES[id], unit.midiEffects, 0, DEVICE_LABELS[id],
      { groove: globalShuffleOf(skeleton) });
    return { unit, box };
  });
  const context = { boxGraph, parameterFieldAdapters: new ParameterFieldAdapters(), isMainThread: false } as unknown as {
    -readonly [K in keyof BoxAdaptersContext]: BoxAdaptersContext[K];
  };
  context.boxAdapters = new BoxAdapters(context as BoxAdaptersContext);
  const adapter = new PluginMidiEffectAdapter(context, box);
  return { boxGraph, unit, box, adapter, boxAdapters: context.boxAdapters, editing: new BoxEditing(boxGraph) };
}

/** The labels the factories give a new device (`EffectFactories`). */
const DEVICE_LABELS: Readonly<Record<DeviceId, string>> = {
  arpeggio: "Arpeggio", "note-filter": "Filter", pitch: "Pitch", velocity: "Velocity", zeitgeist: "Zeitgeist",
};

export interface NoteTracksFixture<K extends string> {
  readonly boxGraph: Graph;
  readonly editing: BoxEditing;
  /** Each key's region's event collection */
  readonly collections: Readonly<Record<K, NoteEventCollectionBox>>;
}

/**
 * One instrument unit per key, each with a Notes track holding one region of `regionPpqn` that loops it once, and the
 * region's event collection. Built in one transaction, the way `project.api.createNoteRegion` wires a region (no
 * instrument device: nothing here plays).
 */
export function noteTracksFixture<K extends string>(keys: readonly K[], regionPpqn: number): NoteTracksFixture<K> {
  const skeleton = ProjectSkeleton.empty({ createOutputMaximizer: false, createDefaultUser: false });
  const { boxGraph } = skeleton;
  const collections = transact(boxGraph, () => {
    const out = {} as Record<K, NoteEventCollectionBox>;
    keys.forEach((key, index) => {
      const unit = AudioUnitFactory.create(skeleton, AudioUnitType.Instrument, Option.None);
      const trackBox = TrackBox.create(boxGraph, UUID.generate(), (box) => {
        box.type.setValue(TrackType.Notes);
        box.index.setValue(0);
        box.tracks.refer(unit.tracks);
        box.target.refer(unit);
      });
      const collection = NoteEventCollectionBox.create(boxGraph, UUID.generate());
      NoteRegionBox.create(boxGraph, UUID.generate(), (box) => {
        box.regions.refer(trackBox.regions);
        box.events.refer(collection.owners);
        box.position.setValue(0);
        box.duration.setValue(regionPpqn);
        box.loopDuration.setValue(regionPpqn);
        box.label.setValue(`${key} ${index}`);
      });
      out[key] = collection;
    });
    return out;
  });
  return { boxGraph, editing: new BoxEditing(boxGraph), collections };
}

export interface AudioEffectHostFixture {
  readonly boxGraph: Graph;
  readonly unit: AudioUnitBox;
  readonly boxAdapters: BoxAdapters;
  readonly editing: BoxEditing;
  /**
   * What `EffectFactories.X.create` and the container helpers take in place of a whole Project. `api` is the real
   * `ProjectApi` over this stand-in: its container calls read only `boxGraph` and `boxAdapters`.
   */
  readonly project: Pick<Project, "api" | "boxGraph" | "boxAdapters" | "editing" | "parameterFieldAdapters" | "rootBoxAdapter">;
}

/**
 * One audio unit with no instrument and no Maximizer, an audio effect chain to host devices on, and the adapter
 * context `midiEffectFixture` builds (the parameter registry plus a `BoxAdapters`). `project` is the stand-in for the
 * Project that effect factories, composite adapters and parameter lookups read.
 */
export function audioEffectHostFixture(): AudioEffectHostFixture {
  const skeleton = ProjectSkeleton.empty({ createOutputMaximizer: false, createDefaultUser: false });
  const { boxGraph } = skeleton;
  const unit = transact(boxGraph, () => AudioUnitFactory.create(skeleton, AudioUnitType.Instrument, Option.None));
  const parameterFieldAdapters = new ParameterFieldAdapters();
  const context = { boxGraph, parameterFieldAdapters, isMainThread: false } as unknown as {
    -readonly [K in keyof BoxAdaptersContext]: BoxAdaptersContext[K];
  };
  context.boxAdapters = new BoxAdapters(context as BoxAdaptersContext);
  const editing = new BoxEditing(boxGraph);
  // The stock effect factories read `rootBoxAdapter.groove` (a Crusher, Compressor, ... carries the project groove)
  // (a stand-in with just that: the real RootBoxAdapter adapts every audio unit, and those need a capture)
  const rootBoxAdapter = { groove: { box: globalShuffleOf(skeleton) } };
  const project = { boxGraph, boxAdapters: context.boxAdapters, editing, parameterFieldAdapters, rootBoxAdapter } as unknown as
    { -readonly [K in keyof AudioEffectHostFixture["project"]]: AudioEffectHostFixture["project"][K] };
  project.api = new ProjectApi(project as unknown as Project);
  return { boxGraph, unit, boxAdapters: context.boxAdapters, editing, project };
}
