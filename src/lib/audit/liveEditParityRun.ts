/**
 * The live edit parity audit's renders. `renderLive` runs the engine worklet on an `OfflineAudioContext` and makes each
 * edit while the context is suspended on that edit's frame; `renderWorker` renders a project through the offline worker.
 * Both jump to one song position late in the render, at the same engine frame. Rules and measurements:
 * debug/2026-12-22-live-edit-parity/note.md.
 *
 * `@opendaw/studio-core` and `@opendaw/studio-sdk` are imported inside the renders only: their index extends
 * `AudioWorkletNode`, which plain Node lacks, so the helpers stay loadable by the tests.
 */
import type { Project } from "@opendaw/studio-core";
import type { ppqn } from "@opendaw/lib-dsp";
import { Option, UUID } from "@opendaw/lib-std";
import { withDeadline } from "@/lib/deadline";

export const QUANTUM = 128;
/**
 * Quanta the live engine renders before Play, cut from the result: an app's engine idles before Play, and the offline worker
 * renders a silent stretch too. Without them a device that seeds itself from its first block starts elsewhere (the Compressor's
 * auto makeup, up to −15 dBFS apart for the first second).
 */
export const IDLE_QUANTA = 8;
export const EDIT_QUANTUM = 375;
export const LAST_EDIT_QUANTUM = 750;
export const JUMP_QUANTUM = 1875;
export const END_QUANTUM = 2625;
/** The second bar at 4/4 */
export const JUMP_PULSE = 3840;
/** Worklet renders are not freed during the page's life; the next engine hung between 120 and 150 */
export const WORKLET_RENDER_LIMIT = 100;
/** Past every uuid a base project's own counter gives */
export const ROW_UUID_START = 1_000_000;

const BOOT_DEADLINE_MS = 10_000;
const LOADING_DEADLINE_MS = 10_000;
const RENDER_DEADLINE_MS = 30_000;
const LOADING_POLL_MS = 5;

export interface TimedEdit {
  /** The 128-frame block the edit lands before */
  quantum: number;
  apply: (project: Project) => void;
}

export interface LiveRender {
  channels: Float32Array[];
  /** Compensation latency just before the first edit, and at the end of the render */
  latencyBefore: number;
  latencyFrames: number;
  /** The project with its edits made; valid until `dispose` */
  edited: Project;
  dispose(): void;
}

const messageOf = (cause: unknown): string => (cause instanceof Error ? cause.message : String(cause));

export function assertSchedule(edits: readonly TimedEdit[]): void {
  if (edits.length === 0) throw new Error("a row needs at least one edit");
  edits.forEach(({ quantum }, index) => {
    if (!Number.isInteger(quantum) || quantum < EDIT_QUANTUM || quantum > LAST_EDIT_QUANTUM) {
      throw new Error(`edit ${index} is at quantum ${quantum}, outside ${EDIT_QUANTUM}..${LAST_EDIT_QUANTUM}`);
    }
    if (index > 0 && quantum <= edits[index - 1].quantum) {
      throw new Error(`edit ${index} at quantum ${quantum} does not come after edit ${index - 1}`);
    }
  });
}

/** Rising uuids from `start`, given out only inside `during`: uuid order sets the summing order, so two renders must agree */
export function uuidCounter(start: number): { during<T>(fn: () => T): T } {
  let next = start;
  return {
    during<T>(fn: () => T): T {
      const original = UUID.generate;
      const target = UUID as { generate: () => UUID.Bytes };
      target.generate = () => {
        const bytes = new Uint8Array(16);
        bytes[6] = 0x40;
        bytes[8] = 0x80;
        new DataView(bytes.buffer).setUint32(12, next++, false);
        return bytes as UUID.Bytes;
      };
      try {
        return fn();
      } finally {
        target.generate = original;
      }
    },
  };
}

/** Runs edits by index and keeps the first failure: every later pause still fires, and its edit is skipped */
export function editGuard(edits: readonly TimedEdit[]): { run(index: number, project: Project): void; failure(): Error | null } {
  let failure: Error | null = null;
  return {
    run(index, project) {
      if (failure !== null) return;
      try {
        edits[index].apply(project);
      } catch (cause) {
        failure = new Error(`edit ${index} at quantum ${edits[index].quantum}: ${messageOf(cause)}`, { cause });
      }
    },
    failure: () => failure,
  };
}

/** The worker's frames before and after its jump. It drops `latencyFrames` first, so the jump falls on the live engine's frame */
export function workerSteps(latencyFrames: number): [number, number] {
  if (!Number.isInteger(latencyFrames) || latencyFrames < 0) throw new Error(`latency of ${latencyFrames} frames`);
  return [JUMP_QUANTUM * QUANTUM - latencyFrames, (END_QUANTUM - JUMP_QUANTUM) * QUANTUM];
}

export function masterArrival(nodes: readonly { label: string; arrival: number }[]): number {
  const master = nodes.find(({ label }) => label === "master-sum");
  if (master === undefined) throw new Error("the signal graph has no master-sum node");
  return master.arrival;
}

export function createWorkletBudget(limit: number): {
  spend(): void;
  spent(): number;
  /** Whether `extra` renders fit beside the `needed` ones still to come */
  allows(extra: number, needed: number): boolean;
} {
  let spent = 0;
  return {
    spend() {
      if (spent >= limit) throw new Error(`${limit} worklet renders are spent on this page load; run the rest with ?family=`);
      spent++;
    },
    spent: () => spent,
    allows: (extra, needed) => spent + extra + needed <= limit,
  };
}

export const workletBudget = createWorkletBudget(WORKLET_RENDER_LIMIT);

/** A copy of `source` with the setup and, for a fresh project, every edit already made. The caller terminates it */
export function buildProject(
  source: Project, setup: (project: Project) => void, edits: readonly TimedEdit[], env?: Parameters<Project["copy"]>[0],
): { project: Project; uuids: ReturnType<typeof uuidCounter> } {
  const project = source.copy(env);
  try {
    const uuids = uuidCounter(ROW_UUID_START);
    uuids.during(() => setup(project));
    edits.forEach(({ apply }) => uuids.during(() => apply(project)));
    return { project, uuids };
  } catch (cause) {
    project.terminate();
    throw cause;
  }
}

/**
 * `edits` are made while the engine runs. `builtIn` are made before it boots (the fresh project on the worklet, for a
 * row that failed); so is the setup.
 */
export async function renderLive(
  source: Project, rate: number, setup: (project: Project) => void, edits: readonly TimedEdit[], builtIn: readonly TimedEdit[] = [],
): Promise<LiveRender> {
  if (edits.length > 0) assertSchedule(edits);
  workletBudget.spend();
  const { AudioWorklets } = await import("@opendaw/studio-core");
  const { SdkAssets } = await import("@opendaw/studio-sdk");
  const context = new OfflineAudioContext(2, (IDLE_QUANTA + END_QUANTUM) * QUANTUM, rate);
  const audioWorklets = await AudioWorklets.createFor(context);
  // `WasmEngine.ensureReady` registers the processor on the page's first context only
  await context.audioWorklet.addModule(SdkAssets.urls().processor);
  const { project, uuids } = buildProject(source, setup, builtIn, {
    audioContext: context as unknown as AudioContext, audioWorklets,
  });
  let failure: Error | null = null;
  try {
    const engine = audioWorklets.createEngine({ project });
    engine.addEventListener("processorerror", () => { failure ??= new Error("the engine's processor failed"); });
    engine.connect(context.destination, 0);
    await withDeadline(engine.isReady(), BOOT_DEADLINE_MS, "live render: engine boot");
    const loaded = (): Promise<void> => withDeadline((async () => {
      while (!await engine.queryLoadingComplete()) await new Promise((resolve) => setTimeout(resolve, LOADING_POLL_MS));
    })(), LOADING_DEADLINE_MS, "live render: loading");
    const latency = async (): Promise<number> =>
      masterArrival((await withDeadline(engine.querySignalGraph(), LOADING_DEADLINE_MS, "live render: signal graph")).nodes);
    await loaded();

    const guard = editGuard(edits);
    let latencyBefore: number | null = null;
    let latencyFrames = 0;
    const pauseAt = (quantum: number, act: () => Promise<void>): void => {
      const expected = (IDLE_QUANTA + quantum) * QUANTUM;
      void context.suspend(expected / rate).then(async () => {
        try {
          const frame = Math.round(context.currentTime * rate);
          if (frame !== expected) throw new Error(`paused at frame ${frame}, expected ${expected}`);
          await act();
        } catch (cause) {
          failure ??= cause instanceof Error ? cause : new Error(String(cause));
        }
        await context.resume();
      }).catch((cause: unknown) => { failure ??= new Error(`pause at quantum ${quantum}: ${messageOf(cause)}`); });
    };
    pauseAt(0, async () => {
      engine.setPosition(0 as ppqn);
      engine.play();
      await loaded();
    });
    edits.forEach(({ quantum }, index) => pauseAt(quantum, async () => {
      latencyBefore ??= await latency();
      uuids.during(() => guard.run(index, project));
      await loaded();
    }));
    pauseAt(JUMP_QUANTUM, async () => {
      engine.setPosition(JUMP_PULSE as ppqn);
      await loaded();
    });
    pauseAt(END_QUANTUM - 1, async () => { latencyFrames = await latency(); });

    const buffer = await withDeadline(context.startRendering(), RENDER_DEADLINE_MS, "live render: startRendering");
    engine.terminate();
    engine.disconnect();
    const failed = guard.failure() ?? (failure as Error | null);
    if (failed !== null) throw failed;
    return {
      channels: [0, 1].map((channel) => buffer.getChannelData(channel).slice(IDLE_QUANTA * QUANTUM)),
      latencyBefore: latencyBefore ?? latencyFrames, latencyFrames, edited: project, dispose: () => project.terminate(),
    };
  } catch (cause) {
    project.terminate();
    throw cause;
  }
}

/** `project` through the offline worker, which serialises it once at `create`. The first frame is the song's first */
export async function renderWorker(project: Project, rate: number, latencyFrames: number): Promise<Float32Array[]> {
  const [before, after] = workerSteps(latencyFrames);
  const { OfflineEngineRenderer } = await import("@opendaw/studio-core");
  const renderer = await withDeadline(OfflineEngineRenderer.create(project, Option.None, rate), BOOT_DEADLINE_MS, "worker render: boot");
  try {
    renderer.setPosition(0 as ppqn);
    await withDeadline((async () => { await renderer.play(); await renderer.waitForLoading(); })(), LOADING_DEADLINE_MS, "worker render: loading");
    const head = await withDeadline(renderer.step(before), RENDER_DEADLINE_MS, "worker render: up to the jump");
    renderer.setPosition(JUMP_PULSE as ppqn);
    const tail = await withDeadline(renderer.step(after), RENDER_DEADLINE_MS, "worker render: after the jump");
    return [0, 1].map((channel) => {
      const joined = new Float32Array(before + after);
      joined.set(head[channel], 0);
      joined.set(tail[channel], before);
      return joined;
    });
  } finally {
    renderer.terminate();
  }
}

/** The export path: the edited project saved and loaded by `project.copy()`, then rendered. `mutate` is for a control */
export async function renderCopy(
  edited: Project, rate: number, latencyFrames: number, mutate: (copy: Project) => void = () => {},
): Promise<Float32Array[]> {
  const copy = edited.copy();
  try {
    mutate(copy);
    return await renderWorker(copy, rate, latencyFrames);
  } finally {
    copy.terminate();
  }
}
