import { describe, expect, it } from "vitest";
import type { Field } from "@opendaw/lib-box";
import { Option } from "@opendaw/lib-std";
import type { AudioFxBundlerBox } from "@opendaw/studio-boxes";
import { AudioFxBundlerDeviceBoxAdapter, Devices, FxBundler, type EffectDeviceBoxAdapter } from "@opendaw/studio-adapters";
// by path: the package index reaches for AudioWorkletNode, which Node does not have
import { EffectFactories } from "../../node_modules/@opendaw/studio-core/dist/EffectFactories.js";
import { audioEffectHostFixture, transact } from "@/lib/testing/boxGraphFixtures";
import { insertEffectAt } from "@/lib/fxContainers";
import { effectiveUnit, macroRows, mappableParameters, mappingRangeInUnits, writeMappingEnd } from "@/lib/fxBundlerMacros";

const { AudioFxBundler, Reverb, Delay, Crusher } = EffectFactories.AudioNamed;

function bundlerFixture() {
  const fx = audioEffectHostFixture();
  const bundler = transact(fx.boxGraph, () => insertEffectAt(fx.project, fx.unit.audioEffects, AudioFxBundler)) as AudioFxBundlerBox;
  const adapter = fx.boxAdapters.adapterFor(bundler, AudioFxBundlerDeviceBoxAdapter);
  const add = (factory: typeof Reverb) => {
    const box = transact(fx.boxGraph, () => insertEffectAt(fx.project, bundler.audioEffects, factory));
    return fx.boxAdapters.adapterFor(box, Devices.isEffect) as EffectDeviceBoxAdapter;
  };
  const parameterOf = (device: EffectDeviceBoxAdapter, name: string) =>
    fx.project.parameterFieldAdapters.adapters()
      .find(parameter => parameter.field.address.startsWith(device.address) && parameter.name === name)!;
  const macro = transact(fx.boxGraph, () => FxBundler.createMacro(bundler));
  return { ...fx, bundler, adapter, add, parameterOf, macro };
}

describe("effectiveUnit", () => {
  it("offsets and clamps", () => {
    expect(effectiveUnit(0.5, -0.2, 0.3, 0)).toBeCloseTo(0.3, 6);
    expect(effectiveUnit(0.5, -0.2, 0.3, 1)).toBeCloseTo(0.8, 6);
    expect(effectiveUnit(0.9, 0, 0.5, 1)).toBe(1);
    expect(effectiveUnit(0.5, 0.3, -0.2, 1)).toBeCloseTo(0.3, 6);
  });
});

describe("writeMappingEnd", () => {
  it("round-trips through mappingRangeInUnits", () => {
    const fx = bundlerFixture();
    const reverb = fx.add(Reverb);
    const wet = fx.parameterOf(reverb, "Wet");
    expect(wet, "the Reverb's wet parameter resolves").toBeDefined();
    const mapping = transact(fx.boxGraph, () => FxBundler.map(fx.macro, wet.field));
    transact(fx.boxGraph, () => { writeMappingEnd(wet, mapping, "min", -30); writeMappingEnd(wet, mapping, "max", -6); });
    const range = mappingRangeInUnits(wet, mapping);
    expect(range.min).toBeCloseTo(-30, 2);
    expect(range.max).toBeCloseTo(-6, 2);
    expect(mapping.min.getValue(), "an offset was stored, not the raw value").not.toBeCloseTo(-30, 1);
  });
});

describe("macroRows", () => {
  it("lists a mapping with its parameter and device label", () => {
    const fx = bundlerFixture();
    const delay = fx.add(Delay);
    const feedback = fx.parameterOf(delay, "Feedback");
    transact(fx.boxGraph, () => FxBundler.map(fx.macro, feedback.field));
    const rows = macroRows(fx.project, fx.bundler);
    expect(rows).toHaveLength(1);
    expect(rows[0].macro).toBe(fx.macro);
    expect(rows[0].mappings).toHaveLength(1);
    expect(rows[0].mappings[0].parameter).toBe(feedback);
  });

  it("drops a mapping whose device left the bundler", () => {
    const fx = bundlerFixture();
    const delay = fx.add(Delay);
    const feedback = fx.parameterOf(delay, "Feedback");
    const mapping = transact(fx.boxGraph, () => FxBundler.map(fx.macro, feedback.field));
    expect(macroRows(fx.project, fx.bundler)[0].mappings, "present before the delete").toHaveLength(1);
    transact(fx.boxGraph, () => Devices.deleteEffectDevices([delay]));
    expect(macroRows(fx.project, fx.bundler)[0].mappings).toHaveLength(0);
    expect(fx.boxGraph.findBox(mapping.address.uuid).isEmpty(), "the SDK drops the mapping with its device").toBe(true);
  });
});

describe("macroRows filter", () => {
  it("leaves out a mapping whose target is no parameter", () => {
    const fx = bundlerFixture();
    const delay = fx.add(Delay);
    // a device on the unit that nothing adapted: its parameter field accepts a mapping but resolves to no adapter
    const unadapted = transact(fx.boxGraph, () => insertEffectAt(fx.project, fx.unit.audioEffects, Reverb));
    const sibling = fx.parameterOf(fx.add(Reverb), "Wet").field.address.moveTo(unadapted.address.uuid);
    const target = fx.boxGraph.findVertex(sibling).unwrap() as Field;
    transact(fx.boxGraph, () => {
      FxBundler.map(fx.macro, fx.parameterOf(delay, "Feedback").field);
      FxBundler.map(fx.macro, target);
    });
    expect(fx.macro.mappings.pointerHub.incoming(), "both mappings exist").toHaveLength(2);
    const mappings = macroRows(fx.project, fx.bundler)[0].mappings;
    expect(mappings).toHaveLength(1);
    expect(mappings[0].deviceLabel).toBe("Delay");
  });
});

describe("mappableParameters", () => {
  it("excludes mapped, dry/wet, and devices outside", () => {
    const fx = bundlerFixture();
    const crusher = fx.add(Crusher);
    const delay = fx.add(Delay);
    const outside = transact(fx.boxGraph, () => insertEffectAt(fx.project, fx.unit.audioEffects, Reverb));
    const outsideAdapter = fx.boxAdapters.adapterFor(outside, Devices.isEffect) as EffectDeviceBoxAdapter;
    const mix = fx.parameterOf(crusher, "Mix");
    expect(mix).toBeDefined();
    transact(fx.boxGraph, () => FxBundler.map(fx.macro, mix.field));
    const list = mappableParameters(fx.project, fx.bundler, fx.macro).map(entry => entry.parameter);
    expect(list).toContain(fx.parameterOf(delay, "Feedback"));
    expect(list).not.toContain(mix);
    expect(list).not.toContain(fx.adapter.namedParameter.dry);
    expect(list).not.toContain(fx.adapter.namedParameter.wet);
    for (const parameter of list) expect(parameter.field.address.startsWith(outsideAdapter.address)).toBe(false);
    expect(list.length, "the Crusher's other parameters remain").toBeGreaterThan(1);
  });
});

void Option;
