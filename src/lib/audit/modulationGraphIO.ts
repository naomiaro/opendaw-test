/**
 * The page's side of a graph row (`ModGraphIO`): every scene goes on a fresh copy of the live project, terminated once
 * the row's use of it settles, so nothing a graph row builds reaches the live project.
 */
import type { Project } from "@opendaw/studio-core";
import { applyModScene, type ModRig } from "./modulationScene";
import type { ModGraphIO } from "./modulationRows/types";

/** `copyLive` hands out a copy of the live project and the rig that resolves on it (on the page: `project.copy()`) */
export function modGraphIO(copyLive: () => { copy: Project; rig: ModRig }, render: ModGraphIO["render"], rate: number): ModGraphIO {
  return {
    rate,
    async withScene(scene, use) {
      const { copy, rig } = copyLive();
      try {
        const applied = applyModScene(copy, rig, scene);
        return await use(copy, rig, applied);
      } finally {
        copy.terminate();
      }
    },
    render,
  };
}
