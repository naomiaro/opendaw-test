// Its own module so the device row files can use it without importing the row table that imports them
import type { AudioUnitBox } from "@opendaw/studio-boxes";
import type { EffectBox, EffectFactory, Project } from "@opendaw/studio-core";
import { audioEffectsFieldOf } from "@/lib/adapterUtils";
import { insertEffectAt } from "@/lib/fxContainers";

/** One transaction: the device at the end of the unit's chain (through the adapter layer), then its settings */
export function insertDevice(
  project: Project, unit: AudioUnitBox, factory: EffectFactory, settings: (box: EffectBox) => void,
): EffectBox {
  const field = audioEffectsFieldOf(project, unit);
  return project.editing.modify(() => {
    const box = insertEffectAt(project, field, factory);
    settings(box);
    return box;
  }).unwrap(`no ${factory.defaultName} was made`);
}
