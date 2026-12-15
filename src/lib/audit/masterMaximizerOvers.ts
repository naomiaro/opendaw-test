// Readers and the verdict for master-maximizer-overs-debug-demo.html (debug/2026-12-15-master-maximizer-overs/note.md).
//
// The source: six bursts of a 997 Hz sine (100 ms each, half a second apart from 0.25 s), then a sustained stretch of the
// same sine from 3.0 to 3.8 s, all at amplitude 1.0 in the buffer. A row sets the level with the region's gain (dB) and
// the master's Maximizer as it wants it (as created, look-ahead on, or removed), and reads the engine's main output:
// the peak over everything, the peak in the first 10 ms of each burst (where a limiter's attack shows) and the peak in
// the sustained stretch once it has run 50 ms (where any limiter has settled).

export const TONE_HZ = 997;
export const SOURCE_SECONDS = 4;
export const BURST_ONSETS_S: readonly number[] = [0.25, 0.75, 1.25, 1.75, 2.25, 2.75];
export const BURST_SECONDS = 0.1;
export const SUSTAIN_FROM_S = 3.0;
export const SUSTAIN_TO_S = 3.8;
export const ONSET_WINDOW_S = 0.01;
export const STEADY_SKIP_S = 0.05;
export const HOT_DB = 6;
export const COLD_DB = -6;
/** A control reads its source's level within this (a sampled 997 Hz sine peaks within 0.01 dB of its amplitude). */
export const CONTROL_TOLERANCE_DB = 0.25;
/** An over counts when the peak is at least this far above 0 dBFS. */
export const OVER_MARGIN_DB = 0.1;
/** The first frame louder than this (−40 dBFS) is the first burst's onset. */
const ONSET_THRESHOLD = 0.01;

export function sourceSignal(rate: number): Float32Array {
  const out = new Float32Array(Math.round(SOURCE_SECONDS * rate));
  const write = (fromS: number, toS: number) => {
    const from = Math.round(fromS * rate);
    const to = Math.round(toS * rate);
    for (let i = from; i < to; i++) out[i] = Math.sin((2 * Math.PI * TONE_HZ * (i - from)) / rate);
  };
  for (const onset of BURST_ONSETS_S) write(onset, onset + BURST_SECONDS);
  write(SUSTAIN_FROM_S, SUSTAIN_TO_S);
  return out;
}

export const toDb = (value: number): number => (value > 0 ? 20 * Math.log10(value) : -Infinity);

export interface PeakRead {
  /** Frames between the source's first onset and where it came out (the path's latency, the recorder's start). */
  offsetFrames: number;
  overallDb: number;
  onsetDb: number;
  steadyDb: number;
  /** From the first burst's onset to its last sample over 0 dBFS, in ms (0 when none is over). */
  firstBurstOverMs: number;
}

function peak(channels: readonly Float32Array[], from: number, to: number): number {
  let max = 0;
  for (const channel of channels) {
    const end = Math.min(to, channel.length);
    for (let i = Math.max(0, from); i < end; i++) {
      const v = Math.abs(channel[i]);
      if (v > max) max = v;
    }
  }
  return max;
}

function firstOver(channels: readonly Float32Array[], length: number): number {
  for (let i = 0; i < length; i++) {
    for (const channel of channels) {
      if (Math.abs(channel[i]) > ONSET_THRESHOLD) return i;
    }
  }
  return -1;
}

/** Null when nothing in the capture rises over −40 dBFS (a dead path), or the capture ends before the sustain does. */
export function readPeaks(channels: readonly Float32Array[], rate: number): PeakRead | null {
  const length = Math.min(...channels.map((c) => c.length));
  const first = firstOver(channels, length);
  if (first < 0) return null;
  // measured against the source's own first frame over the threshold (a sine burst starts at 0)
  const offsetFrames = first - firstOver([sourceSignal(rate)], Math.round(SOURCE_SECONDS * rate));
  const at = (seconds: number) => offsetFrames + Math.round(seconds * rate);
  if (at(SUSTAIN_TO_S) > length) return null;
  let onset = 0;
  for (const s of BURST_ONSETS_S) onset = Math.max(onset, peak(channels, at(s), at(s + ONSET_WINDOW_S)));
  let lastOver = -1;
  for (let i = at(BURST_ONSETS_S[0]); i < Math.min(length, at(BURST_ONSETS_S[0] + BURST_SECONDS)); i++) {
    if (channels.some((channel) => Math.abs(channel[i]) > 1)) lastOver = i;
  }
  return {
    offsetFrames,
    firstBurstOverMs: lastOver < 0 ? 0 : ((lastOver - at(BURST_ONSETS_S[0]) + 1) / rate) * 1000,
    overallDb: toDb(peak(channels, 0, length)),
    onsetDb: toDb(onset),
    steadyDb: toDb(peak(channels, at(SUSTAIN_FROM_S + STEADY_SKIP_S), at(SUSTAIN_TO_S))),
  };
}

export type MaximizerSetting = "as-created" | "lookahead-on" | "removed";

export interface RowSpec {
  id: string;
  label: string;
  levelDb: number;
  maximizer: MaximizerSetting;
}

/** In the order the live arm runs them: the Maximizer is changed, then removed, and never put back. */
export const ROWS: readonly RowSpec[] = [
  { id: "as-created-cold", label: "−6 dBFS, master Maximizer as created", levelDb: COLD_DB, maximizer: "as-created" },
  { id: "as-created-hot", label: "+6 dBFS, master Maximizer as created", levelDb: HOT_DB, maximizer: "as-created" },
  { id: "lookahead-hot", label: "+6 dBFS, master Maximizer with look-ahead on", levelDb: HOT_DB, maximizer: "lookahead-on" },
  { id: "removed-hot", label: "+6 dBFS, master Maximizer removed (control)", levelDb: HOT_DB, maximizer: "removed" },
  { id: "removed-cold", label: "−6 dBFS, master Maximizer removed (control)", levelDb: COLD_DB, maximizer: "removed" },
];

export type Arm = "offline" | "live";
export type Reads = Readonly<Record<Arm, Readonly<Record<string, PeakRead | null>>>>;

export type Verdict = "OVERS-AS-CREATED" | "NO-OVERS" | "INCONCLUSIVE";

export interface Judgement {
  verdict: Verdict;
  /** Every control that failed, in words; empty when they all held. */
  failedControls: string[];
  reason: string;
}

const near = (value: number, target: number) => Math.abs(value - target) <= CONTROL_TOLERANCE_DB;

/**
 * The outcome words say what was read, not a defect (the overs are the look-ahead-off mode's design). OVERS-AS-CREATED:
 * the master Maximizer as the SDK creates it (look-ahead off) lets peaks over 0 dBFS through at onsets while it holds
 * the sustained stretch under 0 dBFS, and the same Maximizer with look-ahead on keeps every peak at or under 0 dBFS, in
 * both arms. NO-OVERS: the master as created keeps every peak at or under 0 dBFS in both arms (the SDK's default
 * changed). Either needs every control to hold: the removed rows and the cold row read their
 * source's level (the instrument sees the level, overs included), and every row was read at all.
 */
export function judge(reads: Reads): Judgement {
  const failed: string[] = [];
  const get = (arm: Arm, id: string): PeakRead | null => {
    const read = reads[arm][id] ?? null;
    if (read === null) failed.push(`${arm} ${id}: nothing read`);
    return read;
  };
  for (const arm of ["offline", "live"] as const) {
    for (const [id, target] of [["removed-hot", HOT_DB], ["removed-cold", COLD_DB], ["as-created-cold", COLD_DB]] as const) {
      const read = get(arm, id);
      if (read !== null && !near(read.overallDb, target)) failed.push(`${arm} ${id}: ${read.overallDb.toFixed(2)} dBFS, expected ${target} ± ${CONTROL_TOLERANCE_DB}`);
    }
  }
  const hot = { offline: get("offline", "as-created-hot"), live: get("live", "as-created-hot") };
  const ahead = { offline: get("offline", "lookahead-hot"), live: get("live", "lookahead-hot") };
  if (failed.length > 0) return { verdict: "INCONCLUSIVE", failedControls: failed, reason: "a control did not hold" };
  const h = { offline: hot.offline!, live: hot.live! };
  const a = { offline: ahead.offline!, live: ahead.live! };
  const overs = h.offline.onsetDb > OVER_MARGIN_DB && h.live.onsetDb > OVER_MARGIN_DB;
  const steadyHeld = h.offline.steadyDb <= 0 && h.live.steadyDb <= 0;
  const aheadHeld = a.offline.overallDb <= 0 && a.live.overallDb <= 0;
  if (overs && steadyHeld && aheadHeld) {
    return { verdict: "OVERS-AS-CREATED", failedControls: [], reason: "overs at the onsets past the master Maximizer as created, none with look-ahead on, the sustain held under 0 dBFS" };
  }
  if (h.offline.overallDb <= 0 && h.live.overallDb <= 0) {
    return { verdict: "NO-OVERS", failedControls: [], reason: "the master Maximizer as created keeps every peak at or under 0 dBFS" };
  }
  return { verdict: "INCONCLUSIVE", failedControls: [], reason: `partial signature: overs ${overs}, sustain held ${steadyHeld}, look-ahead held ${aheadHeld}` };
}
