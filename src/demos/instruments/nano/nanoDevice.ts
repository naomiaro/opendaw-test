import type { InstrumentDeviceSchemaBox } from "@opendaw/lib-box";
import {
  NanoFields, PluginInstrumentAdapter, SchemaParameters,
  type AutomatableParameterFieldAdapter, type BoxAdapters,
} from "@opendaw/studio-adapters";

// Nano is a plugin: its box is a schema box and its parameters come from the schema, looked up by field name. These
// are the names of the seventeen parameters the demo binds, one per schema field that carries a parameter.
export const NANO_NUMERIC_PARAMETERS = [
  "rootKey", "octave", "tune", "volume", "attack", "release",
  "sampleStart", "sampleEnd", "loopFade", "loopStart", "loopEnd", "panning",
] as const;
export const NANO_BOOLEAN_PARAMETERS = ["loop", "polyphone", "oneShot", "fixedPitch", "tail"] as const;

export type NanoNumericParameter = (typeof NANO_NUMERIC_PARAMETERS)[number];
export type NanoBooleanParameter = (typeof NANO_BOOLEAN_PARAMETERS)[number];

export type NanoParameters =
  & { readonly [K in NanoNumericParameter]: AutomatableParameterFieldAdapter<number> }
  & { readonly [K in NanoBooleanParameter]: AutomatableParameterFieldAdapter<boolean> };

/** The Nano's parameters by field name, from its plugin adapter. Throws if the schema lacks one of them. */
export function nanoParameters(adapter: PluginInstrumentAdapter): NanoParameters {
  const { parameters } = adapter;
  const knobs = Object.fromEntries(NANO_NUMERIC_PARAMETERS.map(name => [name, SchemaParameters.knob(parameters, name)]));
  const toggles = Object.fromEntries(NANO_BOOLEAN_PARAMETERS.map(name => [name, SchemaParameters.toggle(parameters, name)]));
  return { ...knobs, ...toggles } as NanoParameters;
}

/** What the demo reads off its Nano: the SDK's view (sample file, read-head address) plus every parameter. */
export type NanoDevice = Omit<NanoFields.View, "namedParameter"> & { readonly namedParameter: NanoParameters };

export function nanoDeviceOf(boxAdapters: BoxAdapters, box: InstrumentDeviceSchemaBox): NanoDevice {
  const view = NanoFields.viewOf(boxAdapters, box);
  return { ...view, namedParameter: nanoParameters(boxAdapters.adapterFor(box, PluginInstrumentAdapter)) };
}
