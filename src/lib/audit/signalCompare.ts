/** Pure sample comparison readers shared by the audits (no SDK imports). */
export interface SampleExactRead {
  equal: boolean;
  /** The earliest frame where any channel differs */
  firstDiffFrame: number | null;
  /** The largest absolute difference; a non-finite difference (a NaN on either side) counts as infinity */
  maxAbs: number;
}

export function assertSameShape(a: readonly Float32Array[], b: readonly Float32Array[]): void {
  if (a.length !== b.length) throw new Error(`renders differ in channels (${a.length} vs ${b.length})`);
  a.forEach((channel, index) => {
    if (channel.length !== b[index].length) {
      throw new Error(`channel ${index} differs in length (${channel.length} vs ${b[index].length})`);
    }
  });
}

/** Sample-for-sample comparison of two renders of the same shape (a different shape throws) */
export function sampleExact(a: readonly Float32Array[], b: readonly Float32Array[]): SampleExactRead {
  assertSameShape(a, b);
  let firstDiffFrame: number | null = null;
  let maxAbs = 0;
  a.forEach((channel, index) => {
    const other = b[index];
    for (let frame = 0; frame < channel.length; frame++) {
      if (channel[frame] === other[frame]) continue;
      if (firstDiffFrame === null || frame < firstDiffFrame) firstDiffFrame = frame;
      const difference = Math.abs(channel[frame] - other[frame]);
      maxAbs = Math.max(maxAbs, Number.isFinite(difference) ? difference : Number.POSITIVE_INFINITY);
    }
  });
  return { equal: firstDiffFrame === null, firstDiffFrame, maxAbs };
}

export function maxAbsDiff(a: readonly Float32Array[], b: readonly Float32Array[]): number {
  return sampleExact(a, b).maxAbs;
}

/** RMS of `channel[from, to)` in dB (full scale = 1); silence reads -Infinity. An empty or outside window throws. */
export function rmsDb(channel: Float32Array, from: number, to: number): number {
  if (!(from >= 0 && to <= channel.length && from < to)) {
    throw new Error(`rmsDb: window [${from}, ${to}) is empty or outside 0..${channel.length}`);
  }
  let sum = 0;
  for (let frame = from; frame < to; frame++) sum += channel[frame] * channel[frame];
  return 10 * Math.log10(sum / (to - from));
}
