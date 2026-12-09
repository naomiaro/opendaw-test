import type { Address, InstrumentDeviceSchemaBox, Int32Field } from "@opendaw/lib-box";
import {
  PluginInstrumentAdapter, SchemaParameters, type AutomatableParameterFieldAdapter, type BoxAdapters,
} from "@opendaw/studio-adapters";
import { intField } from "@/lib/deviceFields";
import { CubedPatternData, CubedRandomize, CubedStep, type CubedRandomizeOptions } from "./cubedPatternData";

// Cubed is a plugin: its box is a schema box, its fields are reached by name and its parameters come from the schema.
// The pattern operations below are the ones the SDK's Cubed adapter offered before the plugin system (they live in the
// plugin's editor now, crates/stock-devices/device-cubed/editor/CubedPatterns.ts in openDAW). Each one writes fields,
// so call it inside a transaction.

/** The pattern the pattern index selects: its length and its 64 step fields (packed `CubedStep`s). */
export interface CubedPatternFields {
  readonly length: Int32Field;
  step(index: number): Int32Field;
}

const KNOBS = ["tuning", "cutoff", "resonance", "envMod", "decay", "accent", "volume", "waveform", "patternIndex"] as const;
export type CubedParameters = { readonly [K in (typeof KNOBS)[number]]: AutomatableParameterFieldAdapter<number> };

export interface CubedDevice {
  readonly box: InstrumentDeviceSchemaBox;
  /** The device's own address; its playhead stream is at `address.append(0)` */
  readonly address: Address;
  readonly namedParameter: CubedParameters;
  readonly patternIndex: Int32Field;
  readonly waveform: Int32Field;
  currentPattern(): CubedPatternFields;
  readCurrentPattern(): CubedPatternData;
  /** Writes the steps given (at most 64), clears the rest and sets the length, kept inside 1..64 */
  writeCurrentPattern(pattern: CubedPatternData): void;
  /** Every step cleared, the length kept */
  clearCurrentPattern(): void;
  /** New steps up to the length, the rest cleared */
  randomizeCurrentPattern(options?: CubedRandomizeOptions): void;
  /** The steps inside the length moved by `offset` (negative: to the left) */
  rotateCurrentPattern(offset: number): void;
}

export const cubedDeviceOf = (boxAdapters: BoxAdapters, box: InstrumentDeviceSchemaBox): CubedDevice =>
  cubedDevice(box, boxAdapters.adapterFor(box, PluginInstrumentAdapter).parameters);

/** The device over a Cubed box and its plugin adapter's parameters */
export function cubedDevice(box: InstrumentDeviceSchemaBox, parameters: SchemaParameters.Parameters): CubedDevice {
  const namedParameter = Object.fromEntries(KNOBS.map(name => [name, SchemaParameters.knob(parameters, name)])) as CubedParameters;
  const patternIndex = intField(box, "patternIndex");

  const currentPattern = (): CubedPatternFields => {
    const index = patternIndex.getValue();
    return {
      length: intField(box, `patterns.${index}.length`),
      step: step => intField(box, `patterns.${index}.steps.${step}`),
    };
  };
  const allSteps = (pattern: CubedPatternFields): Int32Field[] =>
    Array.from({ length: CubedPatternData.MaxSteps }, (_, i) => pattern.step(i));

  return {
    box,
    address: box.address,
    namedParameter,
    patternIndex,
    waveform: intField(box, "waveform"),
    currentPattern,
    readCurrentPattern() {
      const pattern = currentPattern();
      const length = pattern.length.getValue();
      return { length, steps: allSteps(pattern).slice(0, length).map(field => CubedStep.unpack(field.getValue())) };
    },
    writeCurrentPattern({ length, steps }) {
      const pattern = currentPattern();
      const fields = allSteps(pattern);
      fields.forEach((field, i) => field.setValue(i < steps.length ? CubedStep.pack(steps[i]) : CubedStep.Empty));
      pattern.length.setValue(Math.min(Math.max(length, 1), fields.length));
    },
    clearCurrentPattern() {
      allSteps(currentPattern()).forEach(field => field.setValue(CubedStep.Empty));
    },
    randomizeCurrentPattern(options = CubedRandomize.Default) {
      const pattern = currentPattern();
      const length = pattern.length.getValue();
      const values = CubedRandomize.steps(options, length);
      allSteps(pattern).forEach((field, i) => field.setValue(i < length ? values[i] : CubedStep.Empty));
    },
    rotateCurrentPattern(offset) {
      const pattern = currentPattern();
      const length = pattern.length.getValue();
      const fields = allSteps(pattern).slice(0, length);
      const values = fields.map(field => field.getValue());
      fields.forEach((field, i) => field.setValue(values[(((i + offset) % length) + length) % length]));
    },
  };
}
