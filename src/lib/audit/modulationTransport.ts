/**
 * Transport-script renders for the modulation audit: the offline engine's own transport (play, stop, setPosition,
 * step) driven op by op on a render copy, so a row can read what a modulator does while stopped, on a stop and a play
 * (the offline renderer has no pause: its stop rewinds) and on a locate. `renderOfflineSlice` plays one span from a start position; a script is the general form.
 *
 * `@opendaw/studio-core` is imported inside `renderTransportScript` only: its index extends `AudioWorkletNode`, which plain
 * Node lacks, so the pure helpers stay loadable by the tests.
 *
 * Sample loading follows `renderOfflineSlice`: the first `play` is followed by `waitForLoading`. A script that steps
 * before it ever plays is legitimate (modulators free-run while the transport is stopped), so the first `step` of such
 * a script waits for loading too. Either way loading is awaited once, before the first frames are read. A script with
 * no `step` returns empty channels.
 */
import type { Project } from "@opendaw/studio-core";
import { Option } from "@opendaw/lib-std";
import type { ExportConfiguration } from "@opendaw/studio-adapters";
import { withDeadline } from "@/lib/deadline";

const LOADING_TIMEOUT_MS = 30_000;

export const RENDER_QUANTUM = 128;

export type TransportStep =
  | { op: "play" }
  | { op: "stop" }
  | { op: "setPosition"; pulse: number }
  | { op: "step"; frames: number };

export interface TransportRender {
  channels: Float32Array[];
  marks: { op: TransportStep["op"]; frame: number }[];
}

export function assertWholeQuanta(frames: number): void {
  if (!Number.isInteger(frames) || frames <= 0 || frames % RENDER_QUANTUM !== 0) {
    throw new Error(`step frames must be a positive whole number of ${RENDER_QUANTUM}-frame quanta, got ${frames}`);
  }
}

export function joinSteps(chunks: readonly Float32Array[][]): Float32Array[] {
  if (chunks.length === 0) return [];
  const channelCount = chunks[0].length;
  const lengths: number[] = [];
  for (const chunk of chunks) {
    if (chunk.length !== channelCount) {
      throw new Error(`joinSteps: a chunk has ${chunk.length} channel(s), the first has ${channelCount}`);
    }
    const length = chunk[0]?.length ?? 0;
    if (chunk.some(channel => channel.length !== length)) throw new Error("joinSteps: channels of one chunk differ in length");
    lengths.push(length);
  }
  const total = lengths.reduce((sum, length) => sum + length, 0);
  const out: Float32Array[] = [];
  for (let channel = 0; channel < channelCount; channel++) {
    const joined = new Float32Array(total);
    let at = 0;
    for (const chunk of chunks) {
      joined.set(chunk[channel], at);
      at += chunk[channel].length;
    }
    out.push(joined);
  }
  return out;
}

export async function renderTransportScript(
  project: Project,
  rate: number,
  config: ExportConfiguration,
  mutate: (copy: Project) => void,
  script: readonly TransportStep[]
): Promise<TransportRender> {
  for (const step of script) if (step.op === "step") assertWholeQuanta(step.frames);
  const { OfflineEngineRenderer } = await import("@opendaw/studio-core");
  const copy = project.copy();
  try {
    mutate(copy);
    const renderer = await OfflineEngineRenderer.create(copy, Option.wrap(config), rate);
    try {
      const chunks: Float32Array[][] = [];
      const marks: TransportRender["marks"] = [];
      let frame = 0;
      let loaded = false;
      const load = async (first: () => Promise<void>) => {
        await withDeadline(
          (async () => { await first(); await renderer.waitForLoading(); })(),
          LOADING_TIMEOUT_MS,
          "WASM offline render: sample loading"
        );
        loaded = true;
      };
      for (const step of script) {
        marks.push({ op: step.op, frame });
        switch (step.op) {
          case "play":
            if (loaded) await withDeadline(renderer.play(), LOADING_TIMEOUT_MS, "WASM offline render: play");
            else await load(() => renderer.play());
            break;
          case "stop":
            renderer.stop();
            break;
          case "setPosition":
            renderer.setPosition(step.pulse);
            break;
          case "step": {
            if (!loaded) await load(async () => {});
            const channels = await withDeadline(renderer.step(step.frames), LOADING_TIMEOUT_MS, "WASM offline render: step");
            if (channels.length < 2 || channels[0].length !== step.frames) {
              throw new Error(
                `WASM offline render returned ${channels.length} channel(s) of ${channels[0]?.length ?? 0} frames, ` +
                  `expected at least 2 of ${step.frames}`
              );
            }
            chunks.push(channels);
            frame += step.frames;
            break;
          }
        }
      }
      return { channels: joinSteps(chunks), marks };
    } finally {
      try { renderer.stop(); } catch (e) { console.error("renderer.stop() failed: " + String(e)); }
      try { renderer.terminate(); } catch (e) { console.error("renderer.terminate() failed: " + String(e)); }
    }
  } finally {
    copy.terminate();
  }
}
