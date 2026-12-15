/**
 * Helpers for the audio-effect containers (FX Composite, Frequency Split): adding and removing a layer, growing and
 * shrinking a split's bands. All of them write the box graph and belong inside a transaction.
 */
import { clamp, type int, UUID } from "@opendaw/lib-std";
import { IndexedBox, type Field } from "@opendaw/lib-box";
import { AudioEffectCompositeBox, AudioEffectCompositeCellBox } from "@opendaw/studio-boxes";
import { FrequencySplitBoxAdapter, type EffectPointerType } from "@opendaw/studio-adapters";
import type { EffectBox, EffectFactory, Project } from "@opendaw/studio-core";
import { Pointers } from "@opendaw/studio-enums";

/** The studio's GAP between neighbouring crossovers in unit space (FrequencySplitGraph) */
export const CROSSOVER_GAP = 0.06;

type CompositeBoxLike = { readonly entries: Field<Pointers.AudioEffectCompositeCell> };

/**
 * `ProjectApi.insertEffect` (ProjectApi.ts:474) without a whole Project: a factory only reads `boxGraph` from it
 * (checked in Node for the stock audio effects used here).
 */
export function insertEffectAt(
  project: Pick<Project, "boxGraph">, field: Field<EffectPointerType>, factory: EffectFactory, insertIndex?: int,
): EffectBox {
  return factory.create(project as Project, field, IndexedBox.insertOrder(field, insertIndex ?? Number.MAX_SAFE_INTEGER));
}

function createCell(composite: CompositeBoxLike, index: int): AudioEffectCompositeCellBox {
  // No SDK call makes a cell; EffectFactories.FrequencySplit and FrequencySplitDeviceEditor growTo build it like this
  return AudioEffectCompositeCellBox.create(composite.entries.graph, UUID.generate(), box => {
    box.composite.refer(composite.entries);
    box.index.setValue(index);
  });
}

/** A new empty layer: after the highest index, or at `atIndex` with the later layers pushed up like `insertEffect` */
export function addCompositeLayer(composite: AudioEffectCompositeBox, atIndex?: int): AudioEffectCompositeCellBox {
  if (atIndex !== undefined) {
    return createCell(composite, IndexedBox.insertOrder(composite.entries, atIndex));
  }
  const highest = IndexedBox.collectIndexedBoxes(composite.entries)
    .reduce((max, box) => Math.max(max, box.index.getValue()), -1);
  return createCell(composite, highest + 1);
}

/** Deletes the layer and the devices on it, then renumbers the others `0..n-1` */
export function removeCompositeLayer(cell: AudioEffectCompositeCellBox): void {
  const entries = cell.composite.targetVertex.unwrap("the cell has no composite");
  const survivors = IndexedBox.collectIndexedBoxes(entries as Field).filter(box => box !== cell);
  cell.delete(); // the devices' mandatory host pointer takes them down with it (pinned by the tests)
  survivors.forEach((box, index) => box.index.setValue(index));
}

/** Crossover `index` kept between its neighbours (or the ends of the range) by `CROSSOVER_GAP` */
export function clampCrossoverUnit(adapter: FrequencySplitBoxAdapter, index: int, unit: number): number {
  const lower = index > 0 ? adapter.crossover[index - 1].getUnitValue() + CROSSOVER_GAP : CROSSOVER_GAP;
  const upper = index < adapter.crossoverCount - 1
    ? adapter.crossover[index + 1].getUnitValue() - CROSSOVER_GAP : 1 - CROSSOVER_GAP;
  return clamp(unit, lower, upper);
}

/** Band count 2..4, as the studio's FrequencySplitDeviceEditor does it; shrinking takes the removed bands' devices */
export function setBandCount(adapter: FrequencySplitBoxAdapter, count: int): void {
  const target = clamp(Math.round(count), 2, FrequencySplitBoxAdapter.MAX_BANDS);
  const current = adapter.entries.adapters().length;
  if (target > current) {
    for (let index = current; index < target; index++) {
      const previous = index > 1 ? adapter.crossover[index - 2].getUnitValue() : 0.0;
      adapter.crossover[index - 1].setUnitValue(
        clamp((previous + 1.0) / 2.0, previous + CROSSOVER_GAP, 1.0 - CROSSOVER_GAP));
      createCell(adapter.box, index);
    }
  } else if (target < current) {
    adapter.entries.adapters().filter(entry => entry.indexField.getValue() >= target)
      .forEach(entry => entry.box.delete());
  }
}
