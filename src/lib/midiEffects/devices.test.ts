import { describe, expect, it } from "vitest";
import { midiEffectFixture } from "@/lib/testing/boxGraphFixtures";
import { intField } from "@/lib/deviceFields";
import { arpeggioModes } from "./arpeggio";
import { noteFilterRule } from "@/lib/audit/midiEffectSemanticsRules";
import { settingsOf, NOTE_FILTER_BASE } from "@/lib/audit/midiEffectSemanticsRows";
import { stepIndexToUnit, unitToStepIndex } from "@/lib/parameterSteps";
import { BAR_PPQN, patternById } from "./patterns";
import { DEVICES, DEVICE_IDS, deviceIdOf, deviceParameters, reseedVelocity } from "./devices";

describe("devices", () => {
  it("registers the five devices in the SDK's order, each naming its factory", () => {
    expect(DEVICE_IDS).toEqual(["arpeggio", "note-filter", "pitch", "velocity", "zeitgeist"]);
    expect(DEVICE_IDS.map((id) => DEVICES[id].factoryKey)).toEqual(["Arpeggio", "NoteFilter", "Pitch", "Velocity", "Zeitgeist"]);
  });

  it("note filter parameters: card order, key names, the Set switch and what it dims", () => {
    const { adapter, boxAdapters } = midiEffectFixture("note-filter");
    const params = deviceParameters(adapter, boxAdapters);
    expect(params.map((p) => p.key)).toEqual(["min", "max", "set", "transpose", "key"]);
    expect(params.map((p) => p.positions)).toEqual([128, 128, undefined, 255, 128]);
    expect(params[0].parameter.getPrintValue().value).toBe("C-2");
    expect(params[4].parameter.getPrintValue().value).toBe("C3"); // MidiKeys.toFullString: C-2 is key 0
    expect(params[2].control).toBe("switch");
    expect(params[3].dimWhen).toEqual({ key: "set", on: true });
    expect(params[4].dimWhen).toEqual({ key: "set", on: false });
    expect(params.filter((p) => p.key !== "set").every((p) => p.control === undefined)).toBe(true);
  });

  it("the note filter listen-for copy holds: Min at D3 (62) leaves one, none, two and one notes of the Chords triads", () => {
    expect(DEVICES["note-filter"].listenFor).toContain("one, none, two and one");
    const notes = patternById("chords").notes.map((n) => ({ position: n.position, duration: n.duration, pitch: n.pitch, cent: 0, velocity: n.velocity }));
    const kept = noteFilterRule(notes, { ...NOTE_FILTER_BASE, min: 62 });
    const perHalfBar = [0, 1, 2, 3].map((i) => kept.filter((n) => n.position === (i * BAR_PPQN) / 2).length);
    expect(perHalfBar).toEqual([1, 0, 2, 1]);
  });

  it("deviceIdOf names a note filter box", () => {
    expect(deviceIdOf(midiEffectFixture("note-filter").box)).toBe("note-filter");
  });

  it("every integer control's positions are the device's own value count", () => {
    const counts = Object.fromEntries(DEVICE_IDS.filter((id) => id !== "zeitgeist").map((id) => {
      const { adapter, boxAdapters } = midiEffectFixture(id);
      return [id, deviceParameters(adapter, boxAdapters).map((p) => p.positions)];
    }));
    expect(counts).toEqual({
      arpeggio: [18, 17, 5, undefined, 16, undefined],
      "note-filter": [128, 128, undefined, 255, 128],
      pitch: [73, undefined, 15],
      velocity: [undefined, undefined, undefined, undefined, undefined],
    });
  });

  it("arpeggio parameters carry the SDK's string mappings", () => {
    const { adapter, boxAdapters } = midiEffectFixture("arpeggio");
    const params = deviceParameters(adapter, boxAdapters);
    expect(params.map((p) => p.key)).toEqual(["modeIndex", "rate", "numOctaves", "gate", "repeat", "velocity"]);
    const mode = params[0];
    expect(mode.parameter.getPrintValue().value).toBe("Up");
  });

  it("the Mode control reaches every walk: a position per mode, each landing on its own name and in the box", () => {
    const { adapter, boxAdapters, editing, box } = midiEffectFixture("arpeggio");
    const mode = deviceParameters(adapter, boxAdapters).find((p) => p.key === "modeIndex");
    if (mode?.positions === undefined) throw new Error("the Mode control has no positions");
    const { positions } = mode;
    const names: string[] = [];
    for (let position = 0; position < positions; position++) {
      editing.modify(() => mode.parameter.setUnitValue(stepIndexToUnit(position, positions)));
      names.push(mode.parameter.getPrintValue().value);
      expect(settingsOf(box)).toMatchObject({ settings: { modeIndex: position } });
      expect(unitToStepIndex(mode.parameter.getUnitValue(), positions)).toBe(position);
    }
    expect(names).toEqual(arpeggioModes());
    expect(names).toEqual([
      "Up", "Down", "UpDown", "DownUp", "Up & Down", "Down & Up", "Converge", "Diverge", "Con & Diverge",
      "Pinky Up", "Pinky UpDown", "Thumb Up", "Thumb UpDown", "Random", "Random Other", "Shuffle", "Random Once", "Walk",
    ]);
  });

  it("zeitgeist parameters come from the project's groove", () => {
    const { adapter, boxAdapters } = midiEffectFixture("zeitgeist");
    const params = deviceParameters(adapter, boxAdapters);
    expect(params.map((p) => p.key)).toEqual(["amount", "duration"]);
  });

  it("reseedVelocity writes a different seed in range", () => {
    const { box, editing } = midiEffectFixture("velocity");
    const seed = intField(box, "randomSeed");
    const before = seed.getValue();
    reseedVelocity(editing, box);
    const after = seed.getValue();
    expect(after).not.toBe(before);
    expect(Number.isInteger(after)).toBe(true);
    expect(after).toBeGreaterThanOrEqual(0);
    expect(after).toBeLessThanOrEqual(0xffff);
  });

  it("every device carries a lane note per page, and the shared listen-for names no page's lane", () => {
    for (const id of DEVICE_IDS) {
      const { laneNote, listenFor } = DEVICES[id];
      expect(Object.keys(laneNote).sort()).toEqual(["effects", "rendered"]);
      expect(listenFor).not.toMatch(/lane|Rendered page/);
    }
  });

  it("the zeitgeist snippet narrows the groove before reading its parameters", () => {
    expect(DEVICES.zeitgeist.snippet).toContain("instanceof GrooveShuffleBox)");
  });

  it("deviceIdOf names a box by its schema box name", () => {
    expect(deviceIdOf(midiEffectFixture("pitch").box)).toBe("pitch");
  });
});
