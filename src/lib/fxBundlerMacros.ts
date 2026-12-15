/**
 * Macro arithmetic and the row model for the FX Bundler demo. A mapping's min/max are normalized OFFSETS from the
 * target knob, not values: the engine sets the target to clamp(knob + min + (max - min) * macro, 0, 1)
 * (crates/engine/src/modulation.rs). The write helpers belong inside a transaction.
 */
import { clamp } from "@opendaw/lib-std";
import type { AudioFxBundlerBox, FxBundlerMacroBox, FxBundlerMappingBox } from "@opendaw/studio-boxes";
import {
  AudioFxBundlerDeviceBoxAdapter, FxBundler, type AutomatableParameterFieldAdapter,
} from "@opendaw/studio-adapters";
import type { Project } from "@opendaw/studio-core";

type Resolver = Pick<Project, "boxAdapters" | "parameterFieldAdapters">;

export interface MacroRow {
  readonly macro: FxBundlerMacroBox;
  readonly mappings: ReadonlyArray<{
    mapping: FxBundlerMappingBox;
    parameter: AutomatableParameterFieldAdapter;
    deviceLabel: string;
  }>;
}

/** The unit value the target takes at `macro` (0..1), given the knob's own unit value */
export function effectiveUnit(knobUnit: number, min: number, max: number, macro: number): number {
  return clamp(knobUnit + min + (max - min) * macro, 0, 1);
}

/** The parameter's VALUE (its own unit, through the value mapping) at macro 0 and at macro 1 */
export function mappingRangeInUnits(
  parameter: AutomatableParameterFieldAdapter<number>, mapping: FxBundlerMappingBox,
): { min: number; max: number } {
  const knob = parameter.getUnitValue();
  const min = mapping.min.getValue();
  const max = mapping.max.getValue();
  return {
    min: parameter.valueMapping.y(effectiveUnit(knob, min, max, 0)),
    max: parameter.valueMapping.y(effectiveUnit(knob, min, max, 1)),
  };
}

/** Stores the offset that makes the parameter read `value` at that end of the macro */
export function writeMappingEnd(
  parameter: AutomatableParameterFieldAdapter<number>, mapping: FxBundlerMappingBox, end: "min" | "max", value: number,
): void {
  const offset = parameter.valueMapping.x(value) - parameter.getUnitValue();
  (end === "min" ? mapping.min : mapping.max).setValue(offset);
}

function bundlerAdapterOf(project: Resolver, bundler: AudioFxBundlerBox): AudioFxBundlerDeviceBoxAdapter {
  return project.boxAdapters.adapterFor(bundler, AudioFxBundlerDeviceBoxAdapter);
}

const byIndex = <T extends { index: { getValue(): number } }>(boxes: ReadonlyArray<T>): T[] =>
  [...boxes].sort((a, b) => a.index.getValue() - b.index.getValue());

/** Macros by index with their mappings by index; a mapping whose target no longer resolves is left out */
export function macroRows(project: Resolver, bundler: AudioFxBundlerBox): MacroRow[] {
  const adapter = bundlerAdapterOf(project, bundler);
  const devices = adapter.audioEffects.mapOr(collection => collection.adapters(), []);
  const labelOf = (parameter: AutomatableParameterFieldAdapter): string =>
    devices.find(device => parameter.field.address.startsWith(device.address))?.labelField.getValue() ?? "";
  const macros = byIndex(adapter.macros.adapters().map(macroAdapter => macroAdapter.box));
  return macros.map(macro => ({
    macro,
    mappings: byIndex(macro.mappings.pointerHub.incoming().map(({ box }) => box as FxBundlerMappingBox)).flatMap(mapping =>
      mapping.target.targetAddress.flatMap(address => project.parameterFieldAdapters.opt(address)).match({
        none: () => [],
        some: parameter => [{ mapping, parameter, deviceLabel: labelOf(parameter) }],
      })),
  }));
}

/** Parameters of the devices in the bundler's own chain that `macro` can still take: not mapped, not dry/wet */
export function mappableParameters(
  project: Resolver, bundler: AudioFxBundlerBox, macro: FxBundlerMacroBox,
): ReadonlyArray<{ deviceLabel: string; parameter: AutomatableParameterFieldAdapter }> {
  const devices = bundlerAdapterOf(project, bundler).audioEffects.mapOr(collection => collection.adapters(), []);
  return devices.flatMap(device =>
    project.parameterFieldAdapters.adapters()
      .filter(parameter => parameter.field.address.startsWith(device.address)
        && FxBundler.isMappable(parameter) && !FxBundler.isMapped(macro, parameter.field))
      .map(parameter => ({ deviceLabel: device.labelField.getValue(), parameter })));
}
