import { describe, expect, it } from "vitest";
import { BoxEditing } from "@opendaw/lib-box";
import { Option } from "@opendaw/lib-std";
import type { Box, EffectDeviceSchemaBox } from "@opendaw/lib-box";
import { AudioUnitFactory, PluginDevices, ProjectSkeleton } from "@opendaw/studio-adapters";
import { AudioUnitType } from "@opendaw/studio-enums";
// by path: the package index reaches for AudioWorkletNode, which Node does not have
import { EffectFactories } from "../../../node_modules/@opendaw/studio-core/dist/EffectFactories.js";
import { graphWithZeitgeist, transact } from "@/lib/testing/boxGraphFixtures";
import type { Project } from "@opendaw/studio-core";
import { removeCopyMaximizer, removeMasterMaximizer, removeMidiEffect, removeMidiEffects, zeitgeistGrooveBox } from "./midiEffectChain";

describe("removeMidiEffect", () => {
  it("deletes a Zeitgeist and leaves the project's groove", () => {
    const { boxGraph, unit, device, groove } = graphWithZeitgeist();
    expect(zeitgeistGrooveBox(device)).toBe(groove);
    removeMidiEffect(new BoxEditing(boxGraph), device);
    expect(boxGraph.findBox(device.address.uuid).isEmpty()).toBe(true);
    expect(unit.midiEffects.pointerHub.incoming().length).toBe(0);
    expect(boxGraph.findBox(groove.address.uuid).unwrap()).toBe(groove);
  });
  it("the factory points every new Zeitgeist at the Global Shuffle: a write through one is the other's, and a later one finds it", () => {
    const skeleton = ProjectSkeleton.empty({ createOutputMaximizer: false, createDefaultUser: false });
    const { boxGraph } = skeleton;
    const global = skeleton.mandatoryBoxes.rootBox.groove.targetVertex.unwrap().box;
    const context = { boxGraph, rootBoxAdapter: { groove: { box: global } } } as never;
    const unit = transact(boxGraph, () => AudioUnitFactory.create(skeleton, AudioUnitType.Instrument, Option.None));
    const insert = (index: number) => transact(boxGraph, () => EffectFactories.Zeitgeist.create(context, unit.midiEffects as never, index)) as EffectDeviceSchemaBox;
    const first = insert(0);
    const second = insert(1);
    expect(zeitgeistGrooveBox(first)).toBe(global);
    expect(zeitgeistGrooveBox(second)).toBe(global);
    const editing = new BoxEditing(boxGraph);
    expect(zeitgeistGrooveBox(second).amount.getValue()).not.toBeCloseTo(0.8, 6);
    editing.modify(() => zeitgeistGrooveBox(first).amount.setValue(0.8));
    expect(zeitgeistGrooveBox(second).amount.getValue()).toBeCloseTo(0.8, 6);
    removeMidiEffects(editing, [first, second]);
    expect(zeitgeistGrooveBox(insert(0)).amount.getValue()).toBeCloseTo(0.8, 6);
  });
});

describe("removeMidiEffects", () => {
  const pitchAndVelocity = () => {
    const skeleton = ProjectSkeleton.empty({ createOutputMaximizer: false, createDefaultUser: false });
    const { boxGraph } = skeleton;
    return transact(boxGraph, () => {
      const unit = AudioUnitFactory.create(skeleton, AudioUnitType.Instrument, Option.None);
      const pitch = PluginDevices.createStockEffect(boxGraph, "PitchDeviceBox", unit.midiEffects, 0, "Pitch", {});
      const velocity = PluginDevices.createStockEffect(boxGraph, "VelocityDeviceBox", unit.midiEffects, 1, "Velocity", {});
      return { boxGraph, unit, pitch, velocity, editing: new BoxEditing(boxGraph) };
    });
  };
  it("removes every box and names a box that cannot go", () => {
    const { unit, pitch, velocity, editing } = pitchAndVelocity();
    expect(unit.midiEffects.pointerHub.incoming().length).toBe(2);
    removeMidiEffects(editing, [pitch, velocity]);
    expect(unit.midiEffects.pointerHub.incoming().length).toBe(0);
    expect(pitch.isAttached()).toBe(false);
    expect(() => removeMidiEffects(editing, [pitch])).toThrow(/Pitch/);
  });
  it("keeps the failure as the cause of the error that names the box", () => {
    const { pitch, editing } = pitchAndVelocity();
    const failure = new Error("graph refused");
    const refusing = { modify: () => { throw failure; } };
    let caught: unknown = null;
    try { removeMidiEffects(refusing, [pitch]); } catch (error) { caught = error; }
    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).message).toBe("Pitch could not be removed: graph refused");
    expect((caught as Error).cause).toBe(failure);
    expect(pitch.isAttached()).toBe(true);
    removeMidiEffects(editing, [pitch]);
  });
  it("refuses a box still attached after its transaction: a delete that did nothing is not a removal", () => {
    const { pitch } = pitchAndVelocity();
    const inert = { modify: () => undefined };
    expect(() => removeMidiEffects(inert, [pitch])).toThrow("Pitch could not be removed: the box is still attached after the delete");
  });
  it("goes in reverse array order and leaves the earlier boxes removed when one throws", () => {
    const { unit, pitch, velocity, editing } = pitchAndVelocity();
    removeMidiEffect(editing, pitch);
    // reverse order: Velocity goes first, then the detached Pitch throws
    expect(() => removeMidiEffects(editing, [pitch, velocity])).toThrow(/Pitch/);
    expect(velocity.isAttached()).toBe(false);
    expect(unit.midiEffects.pointerHub.incoming().length).toBe(0);
  });
});

describe("removeMasterMaximizer", () => {
  // The page passes the master adapter's audio effects (each carries its `box`); here the chain's pointers carry it the same way.
  const chainOf = (unit: { audioEffects: { pointerHub: { incoming(): ReadonlyArray<{ box: Box }> } } }) => unit.audioEffects.pointerHub.incoming();
  it("deletes the Master Maximizer the skeleton created and reports one", () => {
    const skeleton = ProjectSkeleton.empty({ createOutputMaximizer: true, createDefaultUser: false });
    const unit = skeleton.mandatoryBoxes.primaryAudioUnitBox;
    expect(chainOf(unit).length).toBe(1);
    expect(removeMasterMaximizer(new BoxEditing(skeleton.boxGraph), chainOf(unit))).toBe(1);
    expect(chainOf(unit).length).toBe(0);
  });
  it("reports zero on a master without one", () => {
    const skeleton = ProjectSkeleton.empty({ createOutputMaximizer: false, createDefaultUser: false });
    expect(removeMasterMaximizer(new BoxEditing(skeleton.boxGraph), chainOf(skeleton.mandatoryBoxes.primaryAudioUnitBox))).toBe(0);
  });
  it("counts and deletes only Maximizers, leaving another effect in the chain", () => {
    const skeleton = ProjectSkeleton.empty({ createOutputMaximizer: true, createDefaultUser: false });
    const unit = skeleton.mandatoryBoxes.primaryAudioUnitBox;
    const editing = new BoxEditing(skeleton.boxGraph);
    const second = editing.modify(() => PluginDevices.createStockEffect(skeleton.boxGraph, "MaximizerDeviceBox", unit.audioEffects, 1, "Second", {}))
      .unwrap("second Maximizer");
    const stereo = editing.modify(() => PluginDevices.createStockEffect(skeleton.boxGraph, "StereoToolDeviceBox", unit.audioEffects, 2, "Stereo", {}))
      .unwrap("stereo tool");
    expect(chainOf(unit).length).toBe(3);
    expect(removeMasterMaximizer(editing, chainOf(unit))).toBe(2);
    expect(second.isAttached()).toBe(false);
    expect(chainOf(unit).map((pointer) => pointer.box)).toEqual([stereo]);
  });
});

describe("removeCopyMaximizer", () => {
  // A copy as removeCopyMaximizer reads it: the master through the adapter layer, the chain's pointers standing in for
  // the adapters (each carries its `box`), the real box graph and editing underneath.
  const copyOf = (maximizers: number, withOutput = true) => {
    const skeleton = ProjectSkeleton.empty({ createOutputMaximizer: maximizers > 0, createDefaultUser: false });
    const unit = skeleton.mandatoryBoxes.primaryAudioUnitBox;
    const editing = new BoxEditing(skeleton.boxGraph);
    for (let i = 1; i < maximizers; i++) {
      editing.modify(() => PluginDevices.createStockEffect(skeleton.boxGraph, "MaximizerDeviceBox", unit.audioEffects, i, `Max ${i}`, {}));
    }
    const master = { isOutput: true, audioEffects: Option.wrap({ adapters: () => unit.audioEffects.pointerHub.incoming() }) };
    const other = { isOutput: false, audioEffects: Option.None };
    const copy = { editing, rootBoxAdapter: { audioUnits: { adapters: () => (withOutput ? [other, master] : [other]) } } };
    return { copy: copy as unknown as Project, chain: () => unit.audioEffects.pointerHub.incoming() };
  };
  it("removes the one master Maximizer", () => {
    const { copy, chain } = copyOf(1);
    expect(chain().length).toBe(1);
    removeCopyMaximizer(copy);
    expect(chain().length).toBe(0);
  });
  it("throws on a master without one", () => {
    expect(() => removeCopyMaximizer(copyOf(0).copy)).toThrow("expected one master Maximizer, removed 0");
  });
  it("throws on a master with two", () => {
    expect(() => removeCopyMaximizer(copyOf(2).copy)).toThrow("expected one master Maximizer, removed 2");
  });
  it("throws when the copy has no output unit", () => {
    const { copy, chain } = copyOf(1, false);
    expect(() => removeCopyMaximizer(copy)).toThrow("the copy has no master unit");
    expect(chain().length).toBe(1);
  });
});
