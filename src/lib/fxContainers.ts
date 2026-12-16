/**
 * Helpers for the audio-effect containers that the SDK has no call for: inserting a device without a whole Project,
 * and keeping a dragged crossover between its neighbours. Layers and band counts go through `project.api`
 * (`createAudioCompositeLayer`, `deleteAudioCompositeLayer`, `setFrequencySplitBandCount`). `insertEffectAt` writes the
 * box graph and belongs inside a transaction; `clampCrossoverUnit` only reads.
 */
import { clamp, type int } from "@opendaw/lib-std";
import { IndexedBox, type Field } from "@opendaw/lib-box";
import { FrequencySplitBoxAdapter, type EffectPointerType } from "@opendaw/studio-adapters";
import type { EffectBox, EffectFactory, Project } from "@opendaw/studio-core";

const { CROSSOVER_GAP } = FrequencySplitBoxAdapter;

/**
 * `ProjectApi.insertEffect` (ProjectApi.ts:474) without a whole Project: a factory only reads `boxGraph` from it
 * (checked in Node for the stock audio effects used here).
 */
export function insertEffectAt(
  project: Pick<Project, "boxGraph">, field: Field<EffectPointerType>, factory: EffectFactory, insertIndex?: int,
): EffectBox {
  return factory.create(project as Project, field, IndexedBox.insertOrder(field, insertIndex ?? Number.MAX_SAFE_INTEGER));
}

/**
 * Crossover `index` kept between its neighbours (or the ends of the range) by `FrequencySplitBoxAdapter.CROSSOVER_GAP`.
 * `setFrequencySplitBandCount` places a new crossover in order; a write to a crossover is not clamped by the SDK.
 */
export function clampCrossoverUnit(adapter: FrequencySplitBoxAdapter, index: int, unit: number): number {
  const lower = index > 0 ? adapter.crossover[index - 1].getUnitValue() + CROSSOVER_GAP : CROSSOVER_GAP;
  const upper = index < adapter.crossoverCount - 1
    ? adapter.crossover[index + 1].getUnitValue() - CROSSOVER_GAP : 1 - CROSSOVER_GAP;
  return clamp(unit, lower, upper);
}
