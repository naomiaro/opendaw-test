import { describe, expect, it } from "vitest";
import type { AudioEffectCompositeBox, AudioEffectCompositeCellBox } from "@opendaw/studio-boxes";
import { FrequencySplitBoxAdapter } from "@opendaw/studio-adapters";
// by path: the package index reaches for AudioWorkletNode, which Node does not have
import { EffectFactories } from "../../node_modules/@opendaw/studio-core/dist/EffectFactories.js";
import { audioEffectHostFixture, transact } from "@/lib/testing/boxGraphFixtures";
import {
  addCompositeLayer, clampCrossoverUnit, CROSSOVER_GAP, insertEffectAt, removeCompositeLayer, setBandCount,
} from "@/lib/fxContainers";

const { AudioEffectComposite, FrequencySplit, Compressor, Crusher } = EffectFactories.AudioNamed;

function compositeFixture() {
  const fx = audioEffectHostFixture();
  const composite = transact(fx.boxGraph, () => insertEffectAt(fx.project, fx.unit.audioEffects, AudioEffectComposite)) as AudioEffectCompositeBox;
  return { ...fx, composite };
}

function splitFixture() {
  const fx = audioEffectHostFixture();
  const box = transact(fx.boxGraph, () => insertEffectAt(fx.project, fx.unit.audioEffects, FrequencySplit));
  const adapter = fx.boxAdapters.adapterFor(box, FrequencySplitBoxAdapter);
  return { ...fx, adapter };
}

const indices = (composite: AudioEffectCompositeBox): number[] =>
  composite.entries.pointerHub.incoming().map(({ box }) => (box as AudioEffectCompositeCellBox).index.getValue())
    .sort((a, b) => a - b);

describe("addCompositeLayer", () => {
  it("appends after the highest index", () => {
    const { boxGraph, composite } = compositeFixture();
    expect(indices(composite)).toStrictEqual([]);
    const first = transact(boxGraph, () => { const cell = addCompositeLayer(composite); addCompositeLayer(composite); return cell; });
    expect(indices(composite)).toStrictEqual([0, 1]);
    transact(boxGraph, () => first.delete());
    expect(indices(composite)).toStrictEqual([1]);
    const next = transact(boxGraph, () => addCompositeLayer(composite));
    expect(indices(composite)).toStrictEqual([1, 2]);
    expect(next.index.getValue()).toBe(2);
  });

  it("at an index renumbers the later layers", () => {
    const { boxGraph, composite } = compositeFixture();
    const [a, b] = transact(boxGraph, () => [addCompositeLayer(composite), addCompositeLayer(composite)]);
    const inserted = transact(boxGraph, () => addCompositeLayer(composite, 0));
    expect(inserted.index.getValue()).toBe(0);
    expect(a.index.getValue()).toBe(1);
    expect(b.index.getValue()).toBe(2);
  });
});

describe("removeCompositeLayer", () => {
  it("deletes the cell's devices and renumbers the rest", () => {
    const fx = compositeFixture();
    const { boxGraph, composite } = fx;
    const [a, b, c] = transact(boxGraph, () => [addCompositeLayer(composite), addCompositeLayer(composite), addCompositeLayer(composite)]);
    const compressor = transact(boxGraph, () => insertEffectAt(fx.project, a.audioEffects, Compressor));
    expect(boxGraph.findBox(compressor.address.uuid).isEmpty()).toBe(false);
    transact(boxGraph, () => removeCompositeLayer(a));
    expect(boxGraph.findBox(compressor.address.uuid).isEmpty()).toBe(true);
    expect(boxGraph.findBox(a.address.uuid).isEmpty()).toBe(true);
    expect([b.index.getValue(), c.index.getValue()]).toStrictEqual([0, 1]);
  });
});

describe("undo", () => {
  it("removing a layer is one step: the layer, its index and its devices come back", () => {
    const fx = compositeFixture();
    const { boxGraph, composite, editing } = fx;
    const [a, b, c] = transact(boxGraph, () => [addCompositeLayer(composite), addCompositeLayer(composite), addCompositeLayer(composite)]);
    const compressor = transact(boxGraph, () => insertEffectAt(fx.project, a.audioEffects, Compressor));
    const [aId, bId, cId, compressorId] = [a, b, c, compressor].map(box => box.address.uuid);
    editing.modify(() => removeCompositeLayer(a));
    expect(boxGraph.findBox(aId).isEmpty()).toBe(true);
    expect(boxGraph.findBox(compressorId).isEmpty()).toBe(true);
    expect(indices(composite), "renumbered").toStrictEqual([0, 1]);
    editing.undo();
    const back = boxGraph.findBox<AudioEffectCompositeCellBox>(aId).unwrap("the layer returned");
    expect(back.index.getValue()).toBe(0);
    expect(boxGraph.findBox<AudioEffectCompositeCellBox>(bId).unwrap().index.getValue()).toBe(1);
    expect(boxGraph.findBox<AudioEffectCompositeCellBox>(cId).unwrap().index.getValue()).toBe(2);
    expect(indices(composite)).toStrictEqual([0, 1, 2]);
    const device = boxGraph.findBox(compressorId).unwrap("the device returned");
    expect(back.audioEffects.pointerHub.incoming().map(({ box }) => box.address.uuid)).toStrictEqual([device.address.uuid]);
  });

  it("shrinking the band count is one step: the cells, their devices and the crossovers come back", () => {
    const fx = splitFixture();
    const { boxGraph, adapter, editing } = fx;
    const cells = adapter.entries.adapters();
    expect(cells).toHaveLength(4);
    const lastCell = cells.find(entry => entry.indexField.getValue() === 3)!.box;
    const crusher = transact(boxGraph, () => insertEffectAt(fx.project, lastCell.audioEffects, Crusher));
    const cellIds = cells.map(entry => entry.box.address.uuid);
    const crusherId = crusher.address.uuid;
    const crossovers = adapter.crossover.map(parameter => parameter.getUnitValue());
    editing.modify(() => setBandCount(adapter, 2));
    expect(adapter.entries.adapters()).toHaveLength(2);
    expect(boxGraph.findBox(crusherId).isEmpty()).toBe(true);
    editing.undo();
    expect(adapter.entries.adapters()).toHaveLength(4);
    cellIds.forEach(id => expect(boxGraph.findBox(id).isEmpty()).toBe(false));
    const restored = boxGraph.findBox<AudioEffectCompositeCellBox>(cellIds[3]).unwrap();
    expect(restored.index.getValue()).toBe(3);
    expect(boxGraph.findBox(crusherId).unwrap("the device returned").address.uuid).toStrictEqual(crusherId);
    expect(restored.audioEffects.pointerHub.incoming()).toHaveLength(1);
    expect(adapter.crossover.map(parameter => parameter.getUnitValue())).toStrictEqual(crossovers);
  });
});

describe("setBandCount", () => {
  it("grows with crossovers in order", () => {
    const { boxGraph, adapter } = splitFixture();
    expect(adapter.entries.adapters(), "the factory makes four bands").toHaveLength(4);
    transact(boxGraph, () => setBandCount(adapter, 2));
    expect(adapter.entries.adapters()).toHaveLength(2);
    transact(boxGraph, () => setBandCount(adapter, 3));
    transact(boxGraph, () => setBandCount(adapter, 4));
    expect(adapter.entries.adapters()).toHaveLength(4);
    const units = adapter.crossover.map(parameter => parameter.getUnitValue());
    expect(units[0]).toBeLessThan(units[1]);
    expect(units[1]).toBeLessThan(units[2]);
    expect(units[1] - units[0]).toBeGreaterThanOrEqual(CROSSOVER_GAP - 1e-6);
    expect(units[2] - units[1]).toBeGreaterThanOrEqual(CROSSOVER_GAP - 1e-6);
  });

  it("shrinks and takes the devices of the removed bands", () => {
    const fx = splitFixture();
    const { boxGraph, adapter } = fx;
    transact(boxGraph, () => setBandCount(adapter, 4));
    const lastCell = adapter.entries.adapters().find(entry => entry.indexField.getValue() === 3)!.box;
    const crusher = transact(boxGraph, () => insertEffectAt(fx.project, lastCell.audioEffects, Crusher));
    expect(boxGraph.findBox(crusher.address.uuid).isEmpty()).toBe(false);
    transact(boxGraph, () => setBandCount(adapter, 2));
    expect(adapter.entries.adapters()).toHaveLength(2);
    expect(boxGraph.findBox(crusher.address.uuid).isEmpty()).toBe(true);
  });

  it("clamps to 2..4", () => {
    const { boxGraph, adapter } = splitFixture();
    transact(boxGraph, () => setBandCount(adapter, 1));
    expect(adapter.entries.adapters()).toHaveLength(2);
    transact(boxGraph, () => setBandCount(adapter, 9));
    expect(adapter.entries.adapters()).toHaveLength(4);
  });
});

describe("clampCrossoverUnit", () => {
  it("keeps the order with the gap to the neighbours", () => {
    const { boxGraph, adapter } = splitFixture();
    transact(boxGraph, () => { adapter.crossover[0].setUnitValue(0.3); adapter.crossover[1].setUnitValue(0.6); });
    expect(clampCrossoverUnit(adapter, 0, 0.7)).toBeCloseTo(0.54, 5);
    expect(clampCrossoverUnit(adapter, 1, 0.1)).toBeCloseTo(0.36, 5);
    expect(clampCrossoverUnit(adapter, 0, 0.4)).toBeCloseTo(0.4, 5);
  });

  it("ignores a crossover that no band uses", () => {
    const { boxGraph, adapter } = splitFixture();
    transact(boxGraph, () => { adapter.crossover[1].setUnitValue(0.2); setBandCount(adapter, 2); });
    expect(adapter.entries.adapters()).toHaveLength(2);
    expect(adapter.crossover[1].getUnitValue()).toBeCloseTo(0.2, 5);
    expect(clampCrossoverUnit(adapter, 0, 0.99)).toBeCloseTo(0.94, 5);
  });
});
