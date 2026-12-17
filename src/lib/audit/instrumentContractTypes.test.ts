import { describe, expect, it } from "vitest";
import { noteFrame, sceneKey, type Scene } from "./instrumentContractTypes";

const base: Scene = {
  instrument: "vaporisateur",
  notes: [{ positionPpqn: 3840, durationPpqn: 960, key: 60, velocity: 1 }],
  bpm: 120,
  baseFrequency: 440,
  overrides: [],
  seconds: 4,
  variant: "main",
};

describe("noteFrame", () => {
  it("is bar 2 at 120 bpm, 48 kHz: 750 quanta exactly", () => {
    expect(noteFrame(3840, 120, 48000)).toBe(96000);
  });
  it("floors the off-grid pulse at 130 bpm at both rates", () => {
    expect(noteFrame(3847, 130, 48000)).toBe(88776);
    expect(noteFrame(3847, 130, 44100)).toBe(81563);
  });
});

describe("sceneKey", () => {
  it("ignores `fresh` and object key order", () => {
    const reordered: Scene = {
      variant: "main",
      seconds: 4,
      overrides: [],
      baseFrequency: 440,
      bpm: 120,
      notes: [{ velocity: 1, key: 60, durationPpqn: 960, positionPpqn: 3840 }],
      instrument: "vaporisateur",
      fresh: true,
    };
    expect(sceneKey(reordered)).toBe(sceneKey(base));
  });
  it("differs for a different key", () => {
    const other: Scene = { ...base, notes: [{ ...base.notes[0], key: 72 }] };
    expect(sceneKey(other)).not.toBe(sceneKey(base));
  });
});
