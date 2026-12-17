/**
 * A scene on a render copy of the contract rig (`instrumentContractBuilders.ts`): every unit but the scene's
 * `instrument:variant` deleted, the scene's notes written into its region, its overrides applied, bpm and the project's
 * A4 set, the master Maximizer removed. Every write is read back after its transaction, so a scene that did not apply
 * throws (an errored row) instead of rendering something a judge could read as a pass.
 */
import { asInstanceOf, UUID } from "@opendaw/lib-std";
import type { ppqn } from "@opendaw/lib-dsp";
import type { Box } from "@opendaw/lib-box";
import { AudioUnitBox, NoteRegionBox } from "@opendaw/studio-boxes";
import { BaseFrequencyRange } from "@opendaw/studio-adapters";
import type { Project } from "@opendaw/studio-core";
import { renderOfflineSlice } from "@/lib/offlineScan";
import { removeCopyMaximizer } from "./midiEffectChain";
import {
  applyOverride, CONTRACT_REGION_PULSES, overrideReadBack, resolveOverrideField, rigKey, type ContractRig,
} from "./instrumentContractBuilders";
import type { Scene, StereoRender } from "./instrumentContractTypes";

const findBox = (copy: Project, uuid: string, what: string): Box =>
  copy.boxGraph.findBox(UUID.parse(uuid)).unwrap(`${what} (${uuid}) is not on this graph`);

function checkScene(scene: Scene): void {
  if (!Number.isFinite(scene.bpm) || scene.bpm <= 0) throw new Error(`bpm must be a positive number, given ${scene.bpm}`);
  const { min, max } = BaseFrequencyRange;
  if (!Number.isFinite(scene.baseFrequency) || scene.baseFrequency < min || scene.baseFrequency > max) {
    throw new Error(`baseFrequency ${scene.baseFrequency} is outside ${min}..${max}`);
  }
  for (const note of scene.notes) {
    const { positionPpqn: p, durationPpqn: d, key, velocity } = note;
    if (!Number.isInteger(p) || !Number.isInteger(d) || p < 0 || d <= 0 || p + d > CONTRACT_REGION_PULSES) {
      throw new Error(`note at ${p} for ${d} pulses is not inside the region (0..${CONTRACT_REGION_PULSES})`);
    }
    if (!Number.isInteger(key) || key < 0 || key > 127) throw new Error(`note key ${key} is not a MIDI key`);
    if (!Number.isFinite(velocity) || velocity < 0 || velocity > 1) throw new Error(`note velocity ${velocity} is outside 0..1`);
  }
}

/** The scene on the copy (see the file's comment); throws when any part did not apply */
export function applyScene(copy: Project, rig: ContractRig, scene: Scene): void {
  checkScene(scene);
  const key = rigKey(scene.instrument, scene.variant);
  const unit = rig.units.get(key);
  if (unit === undefined) throw new Error(`the rig has no unit ${key}`);
  const { editing, api, timelineBox, rootBox } = copy;
  const others = [...rig.units].filter(([k]) => k !== key)
    .map(([k, u]) => asInstanceOf(findBox(copy, u.audioUnitUuid, `unit ${k}`), AudioUnitBox));
  editing.modify(() => { for (const other of others) api.deleteAudioUnit(other); });
  for (const [k, u] of rig.units) {
    if (k !== key && copy.boxGraph.findBox(UUID.parse(u.audioUnitUuid)).nonEmpty()) throw new Error(`unit ${k} is still on the copy after its delete`);
  }
  const region = asInstanceOf(findBox(copy, unit.regionUuid, `the region of ${key}`), NoteRegionBox);
  const instrument = findBox(copy, unit.instrumentUuid, `the instrument of ${key}`);
  editing.modify(() => {
    timelineBox.bpm.setValue(scene.bpm);
    rootBox.baseFrequency.setValue(scene.baseFrequency);
    for (const note of scene.notes) {
      api.createNoteEvent({
        owner: region,
        position: note.positionPpqn as ppqn,
        duration: note.durationPpqn as ppqn,
        pitch: note.key,
        velocity: note.velocity,
      });
    }
    for (const override of scene.overrides) applyOverride(instrument, override);
  });
  if (timelineBox.bpm.getValue() !== Math.fround(scene.bpm)) throw new Error(`bpm reads ${timelineBox.bpm.getValue()}, written ${scene.bpm}`);
  if (rootBox.baseFrequency.getValue() !== Math.fround(scene.baseFrequency)) {
    throw new Error(`baseFrequency reads ${rootBox.baseFrequency.getValue()}, written ${scene.baseFrequency}`);
  }
  const written = region.events.targetVertex.unwrap(`the region of ${key} has no event collection`).pointerHub.incoming().length;
  if (written !== scene.notes.length) throw new Error(`the region of ${key} holds ${written} notes, the scene ${scene.notes.length}`);
  for (const override of scene.overrides) {
    const read = resolveOverrideField(instrument, override.path).getValue();
    if (read !== overrideReadBack(override)) throw new Error(`'${override.path}' reads ${String(read)}, written ${String(override.value)}`);
  }
  removeCopyMaximizer(copy);
}

/** The scene rendered offline from pulse 0 for `scene.seconds` */
export async function renderScene(project: Project, rig: ContractRig, scene: Scene, rate: number): Promise<StereoRender> {
  const { channels } = await renderOfflineSlice(project, 0, scene.seconds, rate, {
    mutateCopy: (copy) => applyScene(copy, rig, scene),
  });
  return { left: channels[0], right: channels[1], rate };
}
