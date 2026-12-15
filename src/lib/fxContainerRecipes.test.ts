import { describe, expect, it } from "vitest";
import { asInstanceOf } from "@opendaw/lib-std";
import { EffectDeviceSchemaBox, type Field } from "@opendaw/lib-box";
import type { AudioFxBundlerBox, AudioUnitBox } from "@opendaw/studio-boxes";
import {
  AudioCompositeAdapter, AudioEffectCompositeBoxAdapter, AudioFxBundlerDeviceBoxAdapter, FrequencySplitBoxAdapter,
  FxBundler, MidSideCompositeBoxAdapter, PluginAudioEffectAdapter, PluginBoxes, SchemaParameters, StereoCompositeBoxAdapter,
} from "@opendaw/studio-adapters";
// by path: the package index reaches for AudioWorkletNode, which Node does not have
import { EffectFactories } from "../../node_modules/@opendaw/studio-core/dist/EffectFactories.js";
import { audioEffectHostFixture, transact } from "@/lib/testing/boxGraphFixtures";
import {
  ADD_EFFECT_MENU, buildRecipe, CRUSHER_BUNDLER, CRUSHER_MID_BAND, HEADROOM_DB, SECTIONS, SIDE_GAIN_DB, type SectionId,
} from "@/lib/fxContainerRecipes";
import { mappingRangeInUnits } from "@/lib/fxBundlerMacros";

function build(id: SectionId) {
  const fx = audioEffectHostFixture();
  const { container } = transact(fx.boxGraph, () => buildRecipe(fx.project, id, fx.unit as AudioUnitBox));
  const chain = fx.unit.audioEffects.pointerHub.incoming().map(({ box }) => box);
  return { ...fx, container, chain };
}

/** the box names of the devices on a cell (or chain) field, by index */
const namesOn = (field: Field): string[] =>
  field.pointerHub.incoming().map(({ box }) => box as EffectDeviceSchemaBox)
    .sort((a, b) => a.index.getValue() - b.index.getValue()).map(box => box.name);

function cellsOf(fx: ReturnType<typeof build>, adapterClass: new (...args: never[]) => AudioCompositeAdapter) {
  const adapter = fx.boxAdapters.adapterFor(fx.container as never, adapterClass as never) as AudioCompositeAdapter;
  return adapter.entries.adapters();
}

describe("SECTIONS", () => {
  it("names five sections with sources", () => {
    expect(SECTIONS.map(section => section.id)).toStrictEqual(
      ["bundler", "composite", "frequency-split", "mid-side", "stereo-split"]);
    for (const section of SECTIONS) {
      expect(section.title.length).toBeGreaterThan(0);
      expect(section.use.length).toBeGreaterThan(0);
      expect(section.source.length).toBeGreaterThan(0);
    }
    // Otherside is close to mono (Side about 35 dB under Mid, measured on the demo): Mid/Side needs a wide source
    expect(SECTIONS.find(s => s.id === "mid-side")!.source).toBe("PianoSynth30.mp3");
  });

  it("the add-effect menu lists only audio factories", () => {
    for (const key of ADD_EFFECT_MENU) expect(EffectFactories.AudioNamed[key], key).toBeDefined();
  });
});

describe("tuned values", () => {
  it("leave the defaults: a crusher that crushes, a Side above unity", () => {
    for (const crusher of [CRUSHER_BUNDLER, CRUSHER_MID_BAND]) {
      expect(crusher.crush).toBeGreaterThan(0);
      expect(crusher.bits).toBeLessThan(16);
    }
    expect(SIDE_GAIN_DB).toBeGreaterThan(0);
  });
});

describe("headroom", () => {
  it.each([
    ["bundler", 0], ["composite", 0], ["frequency-split", -10], ["mid-side", -5], ["stereo-split", -9],
  ] as const)("%s unit volume is %s dB", (id, db) => {
    const fx = audioEffectHostFixture();
    expect(fx.unit.volume.getValue()).toBe(0);
    expect(HEADROOM_DB[id]).toBe(db);
    transact(fx.boxGraph, () => buildRecipe(fx.project, id, fx.unit as AudioUnitBox));
    expect(fx.unit.volume.getValue()).toBe(db);
  });
});

describe("buildRecipe", () => {
  it.each([
    ["bundler", "AudioFxBundlerBox"], ["composite", "AudioEffectCompositeBox"],
    ["frequency-split", "FrequencySplitBox"], ["mid-side", "MidSideCompositeBox"], ["stereo-split", "StereoCompositeBox"],
  ] as const)("%s leaves exactly one %s on the chain", (id, name) => {
    const fx = build(id);
    expect(fx.chain).toHaveLength(1);
    expect(fx.chain[0]).toBe(fx.container);
    expect(fx.container.name).toBe(name);
  });

  it("bundler: Crusher, Delay, Reverb and one Space macro with three mappings, the Crusher's reversed", () => {
    const fx = build("bundler");
    const bundler = fx.container as AudioFxBundlerBox;
    expect(namesOn(bundler.audioEffects)).toStrictEqual(["CrusherDeviceBox", "DelayDeviceBox", "ReverbDeviceBox"]);
    const adapter = fx.boxAdapters.adapterFor(bundler, AudioFxBundlerDeviceBoxAdapter);
    const macros = adapter.macros.adapters();
    expect(macros).toHaveLength(1);
    const macro = macros[0].box;
    expect(macro.label.getValue()).toBe("Space");
    const mappings = macro.mappings.pointerHub.incoming().map(({ box }) => box as never as {
      min: { getValue(): number }; max: { getValue(): number }; target: { targetAddress: { unwrap(): never } };
    });
    expect(mappings).toHaveLength(3);
    const byDevice = (name: string) => {
      const device = bundler.audioEffects.pointerHub.incoming().map(({ box }) => box as EffectDeviceSchemaBox)
        .find(box => box.name === name)!;
      const { parameters } = fx.boxAdapters.adapterFor(device, PluginAudioEffectAdapter);
      return { device, parameters };
    };
    const rangeOf = (name: string, leaf: string) => {
      const { parameters } = byDevice(name);
      const parameter = SchemaParameters.knob(parameters, leaf);
      const mapping = FxBundler.mappingOf(macro, parameter.field).unwrap(`${name}.${leaf} is not mapped`);
      return { parameter, mapping, ...mappingRangeInUnits(parameter, mapping) };
    };
    const feedback = rangeOf("DelayDeviceBox", "feedback");
    expect(feedback.max).toBeGreaterThan(feedback.min);
    const wet = rangeOf("ReverbDeviceBox", "wet");
    expect(wet.max).toBeGreaterThan(wet.min);
    const mix = rangeOf("CrusherDeviceBox", "mix");
    expect(mix.min).toBeGreaterThan(mix.max);
    expect(mix.mapping.min.getValue(), "stored reversed").toBeGreaterThan(mix.mapping.max.getValue());
    // the Crusher's defaults (crush 0, 16 bits) are clean: the recipe sets it to crush, or its mix moves nothing
    const crusher = byDevice("CrusherDeviceBox").parameters;
    expect(SchemaParameters.knob(crusher, "crush").getValue()).toBeCloseTo(CRUSHER_BUNDLER.crush, 3);
    expect(SchemaParameters.knob(crusher, "bits").getValue()).toBe(CRUSHER_BUNDLER.bits);
  });

  it("composite: layer 1 empty, layer 2 a hard Compressor", () => {
    const fx = build("composite");
    const cells = cellsOf(fx, AudioEffectCompositeBoxAdapter);
    expect(cells).toHaveLength(2);
    expect(namesOn(cells[0].box.audioEffects)).toStrictEqual([]);
    expect(namesOn(cells[1].box.audioEffects)).toStrictEqual(["CompressorDeviceBox"]);
    const compressor = cells[1].box.audioEffects.pointerHub.incoming()[0].box as EffectDeviceSchemaBox;
    const { parameters } = fx.boxAdapters.adapterFor(compressor, PluginAudioEffectAdapter);
    expect(SchemaParameters.knob(parameters, "threshold").getValue()).toBe(-30);
    expect(SchemaParameters.knob(parameters, "ratio").getValue()).toBeCloseTo(8, 3);
  });

  it("frequency split: three bands, a Crusher on the Mid band only", () => {
    const fx = build("frequency-split");
    const cells = cellsOf(fx, FrequencySplitBoxAdapter);
    expect(cells).toHaveLength(3);
    expect(cells.map(cell => namesOn(cell.box.audioEffects)))
      .toStrictEqual([[], ["CrusherDeviceBox"], []]);
    expect(cells[1].label).toMatch(/mid/i);
    const crusher = cells[1].box.audioEffects.pointerHub.incoming()[0].box as EffectDeviceSchemaBox;
    const { parameters } = fx.boxAdapters.adapterFor(crusher, PluginAudioEffectAdapter);
    expect(SchemaParameters.knob(parameters, "crush").getValue()).toBeCloseTo(CRUSHER_MID_BAND.crush, 3);
    expect(SchemaParameters.knob(parameters, "bits").getValue()).toBe(CRUSHER_MID_BAND.bits);
  });

  it("mid/side: a Revamp in Side with its high-pass engaged at 150 Hz, Mid empty", () => {
    const fx = build("mid-side");
    const cells = cellsOf(fx, MidSideCompositeBoxAdapter);
    expect(cells).toHaveLength(2);
    expect(cells[1].label).toMatch(/side/i);
    expect(namesOn(cells[0].box.audioEffects)).toStrictEqual([]);
    expect(namesOn(cells[1].box.audioEffects)).toStrictEqual(["RevampDeviceBox"]);
    const revamp = asInstanceOf(cells[1].box.audioEffects.pointerHub.incoming()[0].box, EffectDeviceSchemaBox);
    const { parameters } = fx.boxAdapters.adapterFor(revamp, PluginAudioEffectAdapter);
    expect(SchemaParameters.toggleOf(parameters, PluginBoxes.fieldAt(revamp, "highPass.enabled")).getValue()).toBe(true);
    expect(SchemaParameters.knobOf(parameters, PluginBoxes.fieldAt(revamp, "highPass.frequency")).getValue()).toBeCloseTo(150, 1);
    expect(cells[0].box.gain.getValue()).toBe(0);
    expect(cells[1].box.gain.getValue(), "Side raised: the image is wider than the source").toBe(SIDE_GAIN_DB);
  });

  it("stereo split: a Delay on each side with different times", () => {
    const fx = build("stereo-split");
    const cells = cellsOf(fx, StereoCompositeBoxAdapter);
    expect(cells).toHaveLength(2);
    const times = cells.map(cell => {
      expect(namesOn(cell.box.audioEffects)).toStrictEqual(["DelayDeviceBox"]);
      const delay = cell.box.audioEffects.pointerHub.incoming()[0].box as EffectDeviceSchemaBox;
      const { parameters } = fx.boxAdapters.adapterFor(delay, PluginAudioEffectAdapter);
      return SchemaParameters.knob(parameters, "delayMusical").getValue();
    });
    expect(times[0]).not.toBe(times[1]);
  });
});

