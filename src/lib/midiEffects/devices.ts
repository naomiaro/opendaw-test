/**
 * The MIDI effects demo's device registry: the five stock MIDI effects it shows (the SDK has more), their copy, and the
 * parameters each card renders, read through the SDK's plugin parameters so the controls print the
 * SDK's own strings ("Up", "1/16", "+7 st", "On") instead of raw field values.
 *
 * Every stock device is a plugin: its box is a schema box named after the old class ("ArpeggioDeviceBox"), its adapter
 * the kind's `PluginMidiEffectAdapter`, and a parameter is looked up by its field name in the device's schema
 * (`SchemaParameters.knob(adapter.parameters, "numOctaves")`).
 */
import { GrooveShuffleBoxAdapter, SchemaParameters, type AutomatableParameterFieldAdapter, type BoxAdapters, type MidiEffectDeviceAdapter } from "@opendaw/studio-adapters";
import type { Box } from "@opendaw/lib-box";
import type { EffectFactories } from "@opendaw/studio-core";
import type { Editing } from "@opendaw/lib-std";
import type { UnitParameter } from "@/lib/parameterBinding";
import { intField } from "@/lib/deviceFields";
import { zeitgeistShuffleOf } from "./zeitgeistGuide";

export type DeviceId = "arpeggio" | "note-filter" | "pitch" | "velocity" | "zeitgeist";

/** The two pages whose lanes a device card describes: the MIDI Effects page and the Rendered page. */
export type LanePage = "effects" | "rendered";

/** Tab order on the page: the SDK's own order in `EffectFactories.MidiNamed`. */
export const DEVICE_IDS: readonly DeviceId[] = ["arpeggio", "note-filter", "pitch", "velocity", "zeitgeist"];

/** The plugin box's name per device: `box.name`, and `PluginCatalogue.byBoxType`'s key. */
export const DEVICE_BOX_TYPES: Readonly<Record<DeviceId, string>> = {
  arpeggio: "ArpeggioDeviceBox",
  "note-filter": "NoteFilterDeviceBox",
  pitch: "PitchDeviceBox",
  velocity: "VelocityDeviceBox",
  zeitgeist: "ZeitgeistDeviceBox",
};

/** The entry's name in `EffectFactories`. Kept as a key, not the factory: a value import of
 *  `@opendaw/studio-core` pulls the engine worklet in, which Node (the tests) cannot load. The page
 *  resolves `EffectFactories[factoryKey]`. */
export type FactoryKey = Extract<EffectFactories.MidiEffectKeys, "Arpeggio" | "NoteFilter" | "Pitch" | "Velocity" | "Zeitgeist">;

export interface DeviceSpec {
  readonly id: DeviceId;
  readonly label: string;
  readonly factoryKey: FactoryKey;
  /** What the device does, one or two sentences. */
  readonly what: string;
  /** What to listen for on the patterns, one or two sentences. */
  readonly listenFor: string;
  /** What the page's lower lanes show of the device, per page; null where there is nothing to add. */
  readonly laneNote: Readonly<Record<LanePage, string | null>>;
  /** The insert and one parameter write, as a visitor would code it. */
  readonly snippet: string;
}

const insert = (name: string) =>
  `const field = midiEffectsFieldOf(project, audioUnitBox); // resolve outside the transaction
const box = project.editing
  .modify(() => project.api.insertEffect(field, EffectFactories.${name}))
  .unwrap("insertEffect");`;

export const DEVICES: { readonly [K in DeviceId]: DeviceSpec & { readonly id: K } } = {
  arpeggio: {
    id: "arpeggio",
    label: "Arpeggio",
    factoryKey: "Arpeggio",
    what: "Holds the notes that are down and plays them one at a time on a grid: eighteen walks, from up, down and up-and-down to inward, pinky, thumb and seeded random ones, over one to five octaves, at a rate from whole notes to 1/128.",
    listenFor: "On Chords, the held triads become running sixteenths. Raise the octaves and the run climbs; drop the gate and the steps get short.",
    laneNote: {
      effects: null,
      rendered: "A gate under 100 % lets the reader measure the steps' edges (a step shorter than the reader's floor, 1/64 at 120 bpm, still reads too short); at 100 % the steps touch and their boundaries come from the device rule, drawn dashed.",
    },
    snippet: `${insert("Arpeggio")}
const { parameters } = project.boxAdapters.adapterFor(box, PluginMidiEffectAdapter);
project.editing.modify(() => SchemaParameters.knob(parameters, "numOctaves").setValue(2));`,
  },
  "note-filter": {
    id: "note-filter",
    label: "Note Filter",
    factoryKey: "NoteFilter",
    what: "Lets only the notes between Min and Max through, both ends included, then either moves them by Semitones or plays every one of them as Key. A result outside the keyboard (C-2 to G8) is dropped, not clamped; velocity and cents pass through. Key names here are the SDK's, middle C printed as C3.",
    listenFor: "On Chords, raise Min to D3 and the stack thins to one, none, two and one notes: the F chord goes silent, a keyboard split. On Bass, switch Set on and every root plays as the Key, the one-shot trigger the manual describes. On Melody, Semitones moves the tune; push it past G8 and the top notes drop out instead of clamping.",
    laneNote: {
      effects: "A dropped note simply vanishes from the emitted lane; a moved or set one appears on its new key.",
      rendered: "A dropped note is a written ghost with no rendered block; a moved or set one sits on its new key, its velocity and cents as written.",
    },
    snippet: `${insert("NoteFilter")}
const { parameters } = project.boxAdapters.adapterFor(box, PluginMidiEffectAdapter);
project.editing.modify(() => SchemaParameters.knob(parameters, "min").setValue(62)); // D3: nothing below passes`,
  },
  pitch: {
    id: "pitch",
    label: "Pitch",
    factoryKey: "Pitch",
    what: "Transposes every note before the instrument: whole octaves, semitones and cents. It changes which note the synth plays, not the recording of the audio.",
    listenFor: "On Melody, the tune moves as a block. Cents detune it against the dry version; octaves jump it.",
    laneNote: { effects: null, rendered: null },
    snippet: `${insert("Pitch")}
const { parameters } = project.boxAdapters.adapterFor(box, PluginMidiEffectAdapter);
project.editing.modify(() => SchemaParameters.knob(parameters, "semiTones").setValue(7));`,
  },
  velocity: {
    id: "velocity",
    label: "Velocity",
    factoryKey: "Velocity",
    what: "Reshapes each note's velocity: a magnet pulls velocities toward a target, random scatters them, offset shifts them, and mix blends the result with the original.",
    listenFor: "On Sixteenths, a strong magnet flattens the loud-soft alternation. On Melody, random breaks the ramp.",
    laneNote: {
      effects: "The emitted lane here cannot show any of it: it reads which pitches are sounding, not how loud, so its blocks break the velocity convention and stay one colour. The Rendered page shows every note's emitted velocity.",
      rendered: "Every note's emitted velocity is the rendered block's colour and the strip's solid stem against the written ghost; Reseed random reshuffles the scatter.",
    },
    snippet: `${insert("Velocity")}
const { parameters } = project.boxAdapters.adapterFor(box, PluginMidiEffectAdapter);
project.editing.modify(() => SchemaParameters.knob(parameters, "magnetStrength").setValue(1));`,
  },
  zeitgeist: {
    id: "zeitgeist",
    label: "Zeitgeist",
    factoryKey: "Zeitgeist",
    what: "Swing. It bends time inside a repeating cell as long as the Duration: each cell's start and end stay where they are, and everything between lands later (Amount above 50 %) or earlier (below); at 50 % time runs straight. A note that starts on a cell boundary does not move, so set the Duration to twice the note spacing: 1/8 swings sixteenths, 1/4 eighths, 1/2 quarters. A new Zeitgeist uses the project's Global Shuffle, which every new Zeitgeist shares and which keeps its settings when a device is removed.",
    listenFor: "The off-beats drag behind the beat. On Sixteenths at 60 % that is about 24 ms, more a feel than something to point at; at 75 % about 61 ms, a plain swing, and Eighths on 1/4 and Quarters on 1/2 move two and four times as far. Below 50 % the off-beats rush instead.",
    laneNote: {
      effects: "The 24 ms drag is one and a half frames on a 60 Hz display, so the emitted lane shows it only roughly; the placement audit (debug/2026-10-21-midi-effect-placement/note.md) measures it to the frame. While the pattern loops, every pass plays as if it started at the loop start and a note the groove pushes past the loop end is not played: a Duration of 2 bars or more can lose notes on this two-bar loop (on Sixteenths at 75 %, about 7 of 32 at 2 bars, 29 at 16 bars); up to 1 bar it loses none. Above about 85 % on Sixteenths an off-beat ends less than a frame before the next downbeat, and this lane can draw the two as one long note; the engine plays two hits, as the Rendered page shows.",
      rendered: "The rendered lane places every note to the sample where the notes do not touch: at 60 % on Sixteenths the off-beats sit 47 pulses late. This page renders one pass with the loop off, so a note a long Duration pushes past the pattern's end reads in the render's quarter-second tail, where the looping Effects page does not play it.",
    },
    snippet: `${insert("Zeitgeist")}
// the device's groove pointer names the project's Global Shuffle, shared by every new Zeitgeist
const grooveBox = DeviceFields.typed(box, "groove", PointerField).targetVertex.unwrap("no groove").box;
if (!(grooveBox instanceof GrooveShuffleBox)) throw new Error("not a shuffle groove");
const groove = project.boxAdapters.adapterFor(grooveBox, GrooveShuffleBoxAdapter);
project.editing.modify(() => groove.namedParameter.amount.setValue(0.6));`,
  },
};

export interface DeviceParameter {
  readonly key: string;
  readonly label: string;
  readonly parameter: UnitParameter;
  /** Number of whole values of an integer parameter, so a slider steps over them. */
  readonly positions?: number;
  /** The control the card renders; a slider when absent. */
  readonly control?: "switch";
  /** Dimmed (still operable) while the switch parameter whose `key` this names reads `on`: the device ignores this one then. */
  readonly dimWhen?: { readonly key: string; readonly on: boolean };
}

/** Which registry entry a box on the chain is, or null for a device the demo does not handle. */
export function deviceIdOf(box: Box): DeviceId | null {
  return DEVICE_IDS.find((id) => DEVICE_BOX_TYPES[id] === box.name) ?? null;
}

/** The whole values an integer parameter takes, read off its own mapping: a slider then steps over exactly the
 *  values the device has (the Arpeggio's 18 modes, its 17 rates), never a count written here by hand. */
export function integerPositions(parameter: AutomatableParameterFieldAdapter<number>): number {
  const mapping = parameter.valueMapping;
  if (mapping.floating()) throw new Error(`${parameter.name} is not an integer parameter`);
  return mapping.y(1) - mapping.y(0) + 1;
}

/** The parameters a device's card renders, in card order. The Zeitgeist's live on its groove, whose adapter comes
 *  from `boxAdapters`. */
export function deviceParameters(adapter: MidiEffectDeviceAdapter, boxAdapters: BoxAdapters): DeviceParameter[] {
  const id = deviceIdOf(adapter.box);
  if (!("parameters" in adapter)) throw new Error(`${adapter.box.name} has no schema parameters (is its plugin installed?)`);
  const params = adapter.parameters as SchemaParameters.Parameters;
  const knob = (name: string) => SchemaParameters.knob(params, name);
  const counted = (name: string) => ({ parameter: knob(name), positions: integerPositions(knob(name)) });
  switch (id) {
    case "arpeggio":
      return [
        { key: "modeIndex", label: "Mode", ...counted("modeIndex") },
        { key: "rate", label: "Rate", ...counted("rateIndex") },
        { key: "numOctaves", label: "Octaves", ...counted("numOctaves") },
        { key: "gate", label: "Gate", parameter: knob("gate") },
        { key: "repeat", label: "Repeat", ...counted("repeat") },
        { key: "velocity", label: "Velocity", parameter: knob("velocity") },
      ];
    case "note-filter":
      return [
        { key: "min", label: "Min", ...counted("min") },
        { key: "max", label: "Max", ...counted("max") },
        { key: "set", label: "Set", parameter: SchemaParameters.toggle(params, "set"), control: "switch" },
        { key: "transpose", label: "Semitones", ...counted("transpose"), dimWhen: { key: "set", on: true } },
        { key: "key", label: "Key", ...counted("key"), dimWhen: { key: "set", on: false } },
      ];
    case "pitch":
      return [
        { key: "semiTones", label: "Semitones", ...counted("semiTones") },
        { key: "cent", label: "Cents", parameter: knob("cents") },
        { key: "octaves", label: "Octaves", ...counted("octaves") },
      ];
    case "velocity":
      return [
        { key: "magnetPosition", label: "Magnet position", parameter: knob("magnetPosition") },
        { key: "magnetStrength", label: "Magnet strength", parameter: knob("magnetStrength") },
        { key: "randomAmount", label: "Random", parameter: knob("randomAmount") },
        { key: "offset", label: "Offset", parameter: knob("offset") },
        { key: "mix", label: "Mix", parameter: knob("mix") },
      ];
    case "zeitgeist": {
      const groove = zeitgeistShuffleOf(adapter.box, boxAdapters);
      if (groove === null) throw new Error("Zeitgeist's groove is not a GrooveShuffleBox");
      const p = groove.namedParameter;
      return [
        { key: "amount", label: "Amount", parameter: p.amount },
        { key: "duration", label: "Duration", parameter: p.duration, positions: GrooveShuffleBoxAdapter.DurationStrings.length },
      ];
    }
    case null:
      throw new Error(`no parameters for ${adapter.box.name}`);
  }
}

/** A new random seed for the Velocity device's scatter, never the one it has (the device maps 0..0xFFFF). */
export function reseedVelocity(editing: Editing, box: Box): void {
  const seed = intField(box, "randomSeed");
  const current = seed.getValue();
  let next = Math.floor(Math.random() * 0x10000);
  if (next === current) next = (next + 1) & 0xffff;
  editing.modify(() => seed.setValue(next));
}
