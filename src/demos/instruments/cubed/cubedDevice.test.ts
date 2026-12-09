import { describe, expect, it } from "vitest";
import { Option } from "@opendaw/lib-std";
import type { InstrumentDeviceSchemaBox } from "@opendaw/lib-box";
import {
  AudioUnitFactory, InstrumentFactories, ParameterFieldAdapters, PluginInstrumentAdapter, ProjectSkeleton,
  type BoxAdaptersContext,
} from "@opendaw/studio-adapters";
import { AudioUnitType, IconSymbol } from "@opendaw/studio-enums";
import { transact } from "@/lib/testing/boxGraphFixtures";
import { CUBED_PRESETS } from "./cubedPatterns";
import { AblPattern, CubedPatternData, CubedRandomize, CubedStep } from "./cubedPatternData";
import { cubedDevice, type CubedDevice } from "./cubedDevice";

function cubedFixture(): { device: CubedDevice; box: InstrumentDeviceSchemaBox; commit: (work: () => void) => void } {
  const skeleton = ProjectSkeleton.empty({ createOutputMaximizer: false, createDefaultUser: false });
  const { boxGraph } = skeleton;
  const box = transact(boxGraph, () => {
    const unit = AudioUnitFactory.create(skeleton, AudioUnitType.Instrument, Option.None);
    return InstrumentFactories.Cubed.create(boxGraph, unit.input, "Cubed", IconSymbol.Cube) as InstrumentDeviceSchemaBox;
  });
  const context = { parameterFieldAdapters: new ParameterFieldAdapters(), isMainThread: false } as unknown as BoxAdaptersContext;
  const adapter = new PluginInstrumentAdapter(context, box);
  return { device: cubedDevice(box, adapter.parameters), box, commit: work => transact(boxGraph, work) };
}

const step = (note: number, active = true, slide = false, accent = false) => ({ note, active, slide, accent });

describe("CubedStep", () => {
  it("packs note, gate, slide and accent into the device's bits and back", () => {
    expect(CubedStep.pack(step(60, true, false, true))).toBe(60 | (1 << 7) | (1 << 9));
    expect(CubedStep.unpack(60 | (1 << 8))).toEqual(step(60, false, true, false));
    expect(CubedStep.unpack(CubedStep.Empty)).toEqual(step(CubedStep.DefaultNote, false));
  });
});

describe("CubedPatternData", () => {
  it("reads notes by number and by name, 60 being C3", () => {
    expect(CubedPatternData.parseNote("60").unwrap()).toBe(60);
    expect(CubedPatternData.parseNote(" C3 ").unwrap()).toBe(60);
    expect(CubedPatternData.parseNote("C#3").unwrap()).toBe(61);
    expect(CubedPatternData.parseNote("Db3").unwrap()).toBe(61);
    expect(CubedPatternData.parseNote("128").isEmpty()).toBe(true);
    expect(CubedPatternData.parseNote("H2").isEmpty()).toBe(true);
  });

  it("round-trips a preset through JSON", () => {
    const pattern = CUBED_PRESETS[0].pattern;
    const back = CubedPatternData.fromJSON(CubedPatternData.toJSON(pattern)).unwrap();
    expect(back.length).toBe(pattern.length);
    expect(back.steps).toEqual(pattern.steps);
  });

  it("reads lenient JSON and refuses what is not a pattern", () => {
    const read = CubedPatternData.fromJSON(JSON.stringify({ length: 9, steps: [{ note: 40.4, active: true }, { note: "C2", slide: true }] })).unwrap();
    expect(read.length).toBe(2);
    expect(read.steps).toEqual([step(40), step(48, false, true)]);
    expect(CubedPatternData.fromJSON("not json").isEmpty()).toBe(true);
    expect(CubedPatternData.fromJSON(JSON.stringify({ type: "other", steps: [{ note: 1 }] })).isEmpty()).toBe(true);
    expect(CubedPatternData.fromJSON(JSON.stringify({ steps: [] })).isEmpty()).toBe(true);
    expect(CubedPatternData.fromJSON(JSON.stringify({ steps: [{ note: "?" }] })).isEmpty()).toBe(true);
  });
});

describe("AblPattern", () => {
  it("reads both dialects and skips comments", () => {
    const parsed = AblPattern.parse("; ABL3\n10 0 1 0 1 1\n2 1 0 1 0 0\n\na#3 1 0 1\nc-2 0 1 0\n");
    expect(parsed.length).toBe(4);
    expect(parsed.steps).toEqual([
      step(36 + 10 + 12, true, true, false),
      step(36 + 2 - 12, false, false, true),
      step(10 + 36, true, true, false),
      step(24, false, false, true),
    ]);
  });
});

describe("CubedRandomize", () => {
  it("starts on the root, stays in the scale and the octaves, and repeats a motif", () => {
    const options = { ...CubedRandomize.Default, motif: 4 };
    const values = CubedRandomize.steps(options, 16).map(CubedStep.unpack);
    const lowest = (options.octave + 2) * 12 + options.root;
    expect(values[0]).toMatchObject({ note: lowest, active: true });
    for (const value of values) {
      expect(options.scale.has((value.note - options.root) % 12)).toBe(true);
      expect(value.note).toBeGreaterThanOrEqual(lowest);
      expect(value.note).toBeLessThan(lowest + 12 * options.octaves);
    }
    for (let i = 4; i < 16; i++) expect(values[i]).toEqual(values[i % 4]);
  });
});

describe("cubedDevice", () => {
  it("writes, reads, rotates and clears the current pattern", () => {
    const { device, commit } = cubedFixture();
    commit(() => device.patternIndex.setValue(3));
    const steps = [step(40), step(41, false, true), step(42, true, false, true)];

    commit(() => device.writeCurrentPattern({ length: 3, steps }));
    expect(device.readCurrentPattern()).toEqual({ length: 3, steps });
    expect(device.currentPattern().step(3).getValue()).toBe(CubedStep.Empty);

    commit(() => device.rotateCurrentPattern(1));
    expect(device.readCurrentPattern().steps).toEqual([steps[1], steps[2], steps[0]]);
    commit(() => device.rotateCurrentPattern(-1));
    expect(device.readCurrentPattern().steps).toEqual(steps);

    commit(() => device.clearCurrentPattern());
    expect(device.readCurrentPattern()).toEqual({ length: 3, steps: [0, 1, 2].map(() => CubedStep.unpack(CubedStep.Empty)) });

    commit(() => device.patternIndex.setValue(0));
    expect(device.currentPattern().length.getValue()).toBe(16);
  });

  it("keeps the length inside 1..64", () => {
    const { device, commit } = cubedFixture();
    commit(() => device.writeCurrentPattern({ length: 99, steps: [step(50)] }));
    expect(device.currentPattern().length.getValue()).toBe(64);
    commit(() => device.writeCurrentPattern({ length: 0, steps: [step(50)] }));
    expect(device.currentPattern().length.getValue()).toBe(1);
  });

  it("randomizes up to the length and clears the rest", () => {
    const { device, commit } = cubedFixture();
    commit(() => device.writeCurrentPattern({ length: 8, steps: Array.from({ length: 12 }, () => step(70)) }));
    commit(() => device.randomizeCurrentPattern());
    expect(device.readCurrentPattern().steps[0].active).toBe(true);
    expect(device.currentPattern().step(8).getValue()).toBe(CubedStep.Empty);
  });

  it("names the knobs the demo binds, with the unit mapping the presets were written for", () => {
    const { device } = cubedFixture();
    for (const name of ["cutoff", "resonance", "envMod", "decay", "accent"] as const) {
      expect(device.namedParameter[name].valueMapping.y(0.3), name).toBeCloseTo(0.3, 6);
    }
    expect(device.namedParameter.waveform.valueMapping.y(1)).toBe(1);
  });
});
