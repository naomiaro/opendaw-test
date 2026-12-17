/**
 * Test fixtures only: a stand-in Project on a real box graph and the rig `buildModulationRig` would leave on it, for
 * the Node tests of the scene and of the graph rows. A test file importing this must mock `@opendaw/studio-core` to
 * its `EffectFactories` (the package index reaches for AudioWorkletNode, which Node lacks), as
 * `modulationScene.test.ts` does.
 */
import { asInstanceOf, Option, UUID } from "@opendaw/lib-std";
import { BoxEditing } from "@opendaw/lib-box";
import { WerkstattDeviceBox, WerkstattParameterBox } from "@opendaw/studio-boxes";
import {
  BoxAdapters, ParameterFieldAdapters, ProjectSkeleton, RootBoxAdapter, TimelineBoxAdapter, VaryingTempoMap, type BoxAdaptersContext,
} from "@opendaw/studio-adapters";
import type { Project } from "@opendaw/studio-core";
// by path: the package index reaches for AudioWorkletNode, which Node does not have
import { ProjectApi } from "../../../node_modules/@opendaw/studio-core/dist/project/ProjectApi.js";
import { RegionOverlapResolver } from "../../../node_modules/@opendaw/studio-core/dist/ui/timeline/RegionOverlapResolver.js";
import { probeScript, PROBE_PARAM } from "./modulationProbeScripts";
import { buildRigUnits, probeParamOf, PROBE_KIND_OF, WERKSTATT_PROBE_KEYS, type ModRig } from "./modulationScene";

type Writable<T> = { -readonly [K in keyof T]: T[K] };

/**
 * A stand-in Project on a real skeleton (master Maximizer included) with the SDK's real adapters, `ProjectApi` and
 * overlap resolver: what `buildRigUnits` and `applyModScene` read. The Tapes get their capture from
 * `api.createInstrument`, so the real `RootBoxAdapter` can adapt them.
 */
export function standInProject(
  skeleton: ProjectSkeleton = ProjectSkeleton.empty({ createOutputMaximizer: true, createDefaultUser: false }),
): Project {
  const { boxGraph, mandatoryBoxes } = skeleton;
  // the source region's file adapter asks for a loader: one that never loads (nothing here plays)
  const sampleManager = {
    getOrCreate: () => ({ subscribe: () => ({ terminate: () => {} }), data: Option.None, peaks: Option.None, state: { type: "idle" } }),
  };
  const context = {
    boxGraph, sampleManager, parameterFieldAdapters: new ParameterFieldAdapters(), isMainThread: false, isAudioContext: false,
  } as unknown as Writable<BoxAdaptersContext>;
  context.boxAdapters = new BoxAdapters(context);
  context.timelineBoxAdapter = context.boxAdapters.adapterFor(mandatoryBoxes.timelineBox, TimelineBoxAdapter);
  // a Seconds region's adapter reads the tempo map, made as Project makes it
  context.tempoMap = new VaryingTempoMap(context.timelineBoxAdapter);
  context.rootBoxAdapter = context.boxAdapters.adapterFor(mandatoryBoxes.rootBox, RootBoxAdapter);
  const editing = new BoxEditing(boxGraph);
  const project = Object.assign(context, {
    editing, skeleton, rootBox: mandatoryBoxes.rootBox, timelineBox: mandatoryBoxes.timelineBox,
    userEditingManager: { audioUnit: { edit: () => {} } },
  }) as unknown as Writable<Pick<Project, "api" | "overlapResolver">>;
  project.api = new ProjectApi(project as unknown as Project);
  project.overlapResolver = new RegionOverlapResolver(editing, project.api, context.boxAdapters);
  return project as unknown as Project;
}

/**
 * The rig as `buildModulationRig` leaves it, with each compile replaced by what a compile writes: the headered code
 * and one `WerkstattParameterBox` labelled `p` holding the declaration's default (the parameter adapter reads its
 * mapping from the code).
 */
export function rigFixture(): { project: Project; rig: ModRig } {
  const project = standInProject();
  const units = buildRigUnits(project, UUID.generate());
  const probeParams = {} as ModRig["probeParams"];
  for (const key of WERKSTATT_PROBE_KEYS) {
    const werkstatt = asInstanceOf(project.boxGraph.findBox(units.werkstatts[key]).unwrap(), WerkstattDeviceBox);
    const initial = { linear: 0.5, int: 0, bool: 0, exp: 100 }[PROBE_KIND_OF[key]];
    project.editing.modify(() => {
      werkstatt.code.setValue(`// @werkstatt js 1 0\n${probeScript(PROBE_KIND_OF[key])}`);
      WerkstattParameterBox.create(project.boxGraph, UUID.generate(), (box) => {
        box.owner.refer(werkstatt.parameters);
        box.label.setValue(PROBE_PARAM);
        box.index.setValue(0);
        box.value.setValue(initial);
        box.defaultValue.setValue(initial);
      });
    });
    probeParams[key] = probeParamOf(project.boxGraph, units.werkstatts[key]);
  }
  return { project, rig: { units: units.units, probeParams, stockParam: units.stockParam } };
}


/**
 * A copy of a stand-in as `Project.copy` makes one: the graph encoded and decoded, so every box keeps its uuid and a
 * rig of the source resolves on the copy. `terminate` is a counter the tests read.
 */
export function standInCopy(source: Project): Project & { terminated: number } {
  const copy = standInProject(ProjectSkeleton.decode(ProjectSkeleton.encode(source.boxGraph))) as Project & { terminated: number };
  copy.terminated = 0;
  (copy as unknown as { terminate: () => void }).terminate = () => { copy.terminated++; };
  return copy;
}
