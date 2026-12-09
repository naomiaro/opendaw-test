import { describe, expect, it } from "vitest";
import { Option } from "@opendaw/lib-std";
import type { InstrumentDeviceSchemaBox } from "@opendaw/lib-box";
import { AudioUnitFactory, InstrumentFactories, ProjectSkeleton } from "@opendaw/studio-adapters";
import { AudioUnitType, IconSymbol } from "@opendaw/studio-enums";
import { transact } from "@/lib/testing/boxGraphFixtures";
import { NEON_PRESETS } from "./neonPresets";
import { applyCzTone, neonEnvelopeIndex, neonEnvelopePath, neonLabels, neonNumberField } from "./neonDevice";

function neonFixture(): { box: InstrumentDeviceSchemaBox; commit: (work: () => void) => void } {
  const skeleton = ProjectSkeleton.empty({ createOutputMaximizer: false, createDefaultUser: false });
  const { boxGraph } = skeleton;
  const box = transact(boxGraph, () => {
    const unit = AudioUnitFactory.create(skeleton, AudioUnitType.Instrument, Option.None);
    return InstrumentFactories.Neon.create(boxGraph, unit.input, "Neon", IconSymbol.Neon) as InstrumentDeviceSchemaBox;
  });
  return { box, commit: work => transact(boxGraph, work) };
}

describe("neonLabels", () => {
  it("reads the choice labels the demo shows from the plugin's schema", () => {
    const { box } = neonFixture();
    const labels = neonLabels(box);
    expect(labels.lineSelect).toEqual(["1", "2", "1+1'", "1+2'"]);
    expect(labels.modulation).toEqual(["Off", "Ring", "Noise"]);
    expect(labels.vibratoWave).toEqual(["Triangle", "Saw Up", "Saw Down", "Square"]);
    expect(labels.waves).toEqual(["Saw", "Square", "Pulse", "Double Sine", "Saw-Pulse", "Res. Saw", "Res. Triangle", "Res. Trapezoid"]);
    expect(labels.wave2).toEqual(["Off", ...labels.waves]);
  });
});

describe("applyCzTone", () => {
  it("writes every value of a preset into the Neon's fields", () => {
    const { box, commit } = neonFixture();
    const tone = NEON_PRESETS[1].tone; // Glass Bell: ring modulation, detune, both lines set
    const read = (path: string) => neonNumberField(box, path).getValue();

    commit(() => applyCzTone(box, tone));

    expect(read("lineSelect")).toBe(tone.lineSelect);
    expect(read("modulation")).toBe(tone.modulation);
    expect(read("octave")).toBe(tone.octave);
    expect(read("detune")).toBeCloseTo(tone.detuneNote * 100 + tone.detuneFine * (100 / 60), 3);
    expect(read("vibrato.wave")).toBe(tone.vibratoWave);
    tone.lines.forEach((line, index) => {
      const lineIndex = index as 0 | 1;
      expect(read(`lines.${lineIndex}.wave1`)).toBe(line.wave1);
      expect(read(`lines.${lineIndex}.wave2`)).toBe(line.wave2);
      expect(read(`lines.${lineIndex}.dcwKeyFollow`)).toBe(line.dcwKeyFollow);
      expect(read(`lines.${lineIndex}.dcaKeyFollow`)).toBe(line.dcaKeyFollow);
      const dca = neonEnvelopeIndex(lineIndex, "dca");
      // Fixed layout (NeonPreset.ts in the plugin's editor: pitch, dcw, dca at line*3 + 0/1/2), so a write and a read
      // through a wrong index cannot agree with each other and pass.
      expect(dca).toBe(lineIndex * 3 + 2);
      line.dcaEnv.rates.forEach((rate, stage) => expect(read(neonEnvelopePath(dca, `rate${stage + 1}`))).toBe(rate));
      line.dcaEnv.levels.forEach((level, stage) => expect(read(neonEnvelopePath(dca, `level${stage + 1}`))).toBe(level));
      expect(read(neonEnvelopePath(dca, "sustain"))).toBe(line.dcaEnv.sustain);
      expect(read(neonEnvelopePath(dca, "end"))).toBe(line.dcaEnv.end);
      const dcw = neonEnvelopeIndex(lineIndex, "dcw");
      expect(dcw).toBe(lineIndex * 3 + 1);
      expect(read(neonEnvelopePath(dcw, "rate2"))).toBe(line.dcwEnv.rates[1]);
    });
  });
});
