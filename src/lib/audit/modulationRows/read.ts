// Plain Node must load this file: no SDK value imports.
import { readTicks, type GridSpec, type TickReading } from "../modulationGrid";
import type { ModScene, ProbeKey } from "../modulationScene";
import type { TransportRender } from "../modulationTransport";
import type { ModContext, ModRender } from "./types";

/** Probe `key`'s stem: its left channel, after checking the right channel holds the same samples (the probe writes both) */
export function stemOf(render: TransportRender, probes: readonly ProbeKey[], key: ProbeKey): Float32Array {
  const index = probes.indexOf(key);
  if (index < 0) throw new Error(`probe ${key} is not named in the render's probes (${probes.join(", ")})`);
  const left = render.channels[2 * index];
  const right = render.channels[2 * index + 1];
  if (left === undefined || right === undefined) {
    throw new Error(`probe ${key} is stem ${index}, but the render returned ${render.channels.length} channels`);
  }
  if (left.length !== right.length) throw new Error(`probe ${key}'s channels differ in length: ${left.length} against ${right.length}`);
  for (let i = 0; i < left.length; i++) {
    if (!Object.is(left[i], right[i])) throw new Error(`probe ${key}'s right channel differs from its left at frame ${i}: ${right[i]} against ${left[i]}`);
  }
  return left;
}

/** The update grid of a slice render whose stem is `frames` long */
export const gridOf = (render: Pick<ModRender, "startPulse"> & { scene: Pick<ModScene, "bpm"> }, ctx: ModContext, frames: number): GridSpec =>
  ({ rate: ctx.rate, bpm: render.scene.bpm, startPulse: render.startPulse ?? 0, frames });

/** Probe `key`'s value at every update tick of a slice render */
export function ticksOf(render: TransportRender, spec: ModRender, key: ProbeKey, ctx: ModContext): TickReading[] {
  const stem = stemOf(render, spec.probes, key);
  return readTicks(stem, gridOf(spec, ctx, stem.length));
}

/** Frames `from`..`to` of every channel of `render` (to its end when `to` is left out), as a render of its own */
export function sliceRender(render: TransportRender, from: number, to?: number): TransportRender {
  const length = render.channels[0]?.length ?? 0;
  const end = to ?? length;
  if (!Number.isInteger(from) || !Number.isInteger(end) || from < 0 || end > length || end <= from) {
    throw new Error(`cannot slice frames ${from}..${end} of a render ${length} frames long`);
  }
  return { channels: render.channels.map((channel) => channel.subarray(from, end)), marks: [] };
}

/** The frame of the `nth` (0-based) mark of `op` in a script render */
export function markFrame(render: TransportRender, op: TransportRender["marks"][number]["op"], nth = 0): number {
  const marks = render.marks.filter((mark) => mark.op === op);
  const mark = marks[nth];
  if (mark === undefined) throw new Error(`the render holds ${marks.length} "${op}" mark(s), not a ${nth + 1}. one`);
  return mark.frame;
}
