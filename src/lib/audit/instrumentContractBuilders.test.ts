import { describe, expect, it } from "vitest";
import { Option, UUID } from "@opendaw/lib-std";
import { Int32Field, SchemaBox, type Box } from "@opendaw/lib-box";
import { AudioFileBox, NoteEventBox, NoteRegionBox, PlayfieldDeviceBox } from "@opendaw/studio-boxes";
import { AudioUnitFactory, InstrumentFactories, PlayfieldPads, PluginBoxes, ProjectSkeleton, type InstrumentFactory } from "@opendaw/studio-adapters";
import { AudioUnitType, IconSymbol } from "@opendaw/studio-enums";
import { noteTracksFixture, transact } from "@/lib/testing/boxGraphFixtures";
import { addSamplerZone, applyOverride, configurePlugin, overridePaths, regionNoteCount, resolveOverrideField } from "./instrumentContractBuilders";

const skeleton = () => ProjectSkeleton.empty({ createOutputMaximizer: false, createDefaultUser: false });

function make<A>(factory: InstrumentFactory<A>, attachment?: A): Box {
  const sk = skeleton();
  return transact(sk.boxGraph, () => {
    const unit = AudioUnitFactory.create(sk, AudioUnitType.Instrument, Option.None);
    return factory.create(sk.boxGraph, unit.input, "test", IconSymbol.NanoWave, attachment);
  });
}

const intAt = (box: Box, path: string): number => (PluginBoxes.fieldAt(box as SchemaBox, path) as Int32Field).getValue();

describe("configurePlugin", () => {
  it("puts the Guitar in Keys mode, Surgeon's selector Off and empties Cubed's pattern 0", () => {
    const guitar = make(InstrumentFactories.Guitar);
    const surgeon = make(InstrumentFactories.Surgeon);
    const cubed = make(InstrumentFactories.Cubed);
    transact(guitar.graph, () => configurePlugin("guitar", guitar as SchemaBox));
    transact(surgeon.graph, () => configurePlugin("surgeon", surgeon as SchemaBox));
    transact(cubed.graph, () => {
      (PluginBoxes.fieldAt(cubed as SchemaBox, "patterns.0.steps.5") as Int32Field).setValue(36 | 128);
      configurePlugin("cubed", cubed as SchemaBox);
    });
    expect(intAt(guitar, "mode")).toBe(1);
    expect(intAt(surgeon, "slot")).toBe(-1);
    expect(intAt(cubed, "patternIndex")).toBe(0);
    for (let step = 0; step < 64; step++) expect(intAt(cubed, `patterns.0.steps.${step}`) & 128).toBe(0);
  });
});

describe("addSamplerZone", () => {
  it("adds one zone in one group playing the file at root key 60", () => {
    const sampler = make(InstrumentFactories.Sampler) as SchemaBox;
    const file = transact(sampler.graph, () => {
      const f = AudioFileBox.create(sampler.graph, UUID.generate(), (b) => b.endInSeconds.setValue(1));
      addSamplerZone(sampler, f);
      return f;
    });
    const zones = PluginBoxes.collect(PluginBoxes.fieldAt(sampler, "zones"));
    const groups = PluginBoxes.collect(PluginBoxes.fieldAt(sampler, "groups"));
    expect(zones.length).toBe(1);
    expect(groups.length).toBe(1);
    expect((zones[0].field("rootKey").unwrap() as Int32Field).getValue()).toBe(60);
    expect(file.pointerHub.incoming().map((p) => p.box)).toContain(zones[0]);
  });
});

describe("applyOverride", () => {
  it("writes a nested plugin field and reads it back through the same path", () => {
    const vap = make(InstrumentFactories.Vaporisateur);
    transact(vap.graph, () => applyOverride(vap, { path: "oscillators.0.volume", value: -12, reason: "test" }));
    expect(resolveOverrideField(vap, "oscillators.0.volume").getValue()).toBe(-12);
  });
  it("throws on an unknown path", () => {
    const vap = make(InstrumentFactories.Vaporisateur);
    expect(() => transact(vap.graph, () => applyOverride(vap, { path: "nope.volume", value: 0, reason: "test" })))
      .toThrow("unknown field path 'nope.volume' on VaporisateurDeviceBox");
  });
  it("throws on a value of the wrong type", () => {
    const vap = make(InstrumentFactories.Vaporisateur);
    expect(() => applyOverride(vap, { path: "oscillators.0.volume", value: true, reason: "test" })).toThrow("takes a finite number");
  });
  it("reaches a Playfield pad's strip and its Nano by prefix", () => {
    const playfield = make(InstrumentFactories.Playfield, [
      { note: 60, uuid: UUID.generate(), name: "s.wav", durationInSeconds: 1, exclude: false },
    ]) as PlayfieldDeviceBox;
    expect(PlayfieldPads.padsOf(playfield).length).toBe(1);
    transact(playfield.graph, () => {
      applyOverride(playfield, { path: "pad.gain", value: -6, reason: "test" });
      applyOverride(playfield, { path: "padDevice.rootKey", value: 62, reason: "test" });
    });
    expect(PlayfieldPads.padsOf(playfield)[0].gain.getValue()).toBe(-6);
    expect(resolveOverrideField(playfield, "padDevice.rootKey").getValue()).toBe(62);
    expect(() => resolveOverrideField(playfield, "pad.nope")).toThrow("unknown field path 'pad.nope' on PlayfieldDeviceBox");
  });
  it("keeps the plugin lookup's own error as the cause on a plugin box", () => {
    const cubed = make(InstrumentFactories.Cubed);
    let caught: unknown;
    try { resolveOverrideField(cubed, "nope.cutoff"); } catch (error) { caught = error; }
    expect(caught).toBeInstanceOf(Error);
    const error = caught as Error;
    expect(error.message).toMatch(/^unknown field path 'nope\.cutoff' on \w+: \S/);
    expect(error.cause).toBeInstanceOf(Error);
    expect(error.message.endsWith((error.cause as Error).message)).toBe(true);
  });
  it("refuses an Apparat parameter the script does not declare", () => {
    const apparat = make(InstrumentFactories.Apparat);
    expect(() => resolveOverrideField(apparat, "param.release")).toThrow("unknown field path 'param.release' on ApparatDeviceBox");
  });
});

describe("overridePaths", () => {
  it("lists nested numeric fields and the pad prefixes", () => {
    const vap = make(InstrumentFactories.Vaporisateur);
    const paths = overridePaths(vap).map((p) => p.path);
    expect(paths).toContain("oscillators.0.volume");
    expect(paths).toContain("cutoff");
    const playfield = make(InstrumentFactories.Playfield, [
      { note: 60, uuid: UUID.generate(), name: "s.wav", durationInSeconds: 1, exclude: false },
    ]);
    const padPaths = overridePaths(playfield).map((p) => p.path);
    expect(padPaths).toContain("pad.gain");
    expect(padPaths).toContain("padDevice.rootKey");
  });
});

describe("regionNoteCount", () => {
  it("counts the notes in the region's collection, not the regions that own it", () => {
    const { boxGraph, collections: { a } } = noteTracksFixture(["a"], 15360);
    const region = a.owners.pointerHub.incoming().map((p) => p.box).find((b): b is NoteRegionBox => b instanceof NoteRegionBox);
    if (region === undefined) throw new Error("fixture has no region");
    expect(regionNoteCount(region)).toBe(0);
    transact(boxGraph, () => {
      for (const position of [0, 960]) {
        NoteEventBox.create(boxGraph, UUID.generate(), (box) => {
          box.events.refer(a.events);
          box.position.setValue(position);
          box.duration.setValue(960);
          box.pitch.setValue(60);
        });
      }
    });
    expect(regionNoteCount(region)).toBe(2);
  });
});
