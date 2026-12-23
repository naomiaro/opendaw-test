/**
 * The live edit parity audit's judges: no SDK, no audio context. All spans are in frames AS HEARD: frame 0 is the song's
 * first. A worker render (`copy`, `fresh`, `unedited`) starts there; a worklet render (`live`, `freshWorklet`,
 * `copyWorklet`) carries the compensation latency in front, so it is read `latencyFrames` later.
 */
import { END_QUANTUM, JUMP_QUANTUM, QUANTUM } from "./liveEditParityRun";
import { detectOnsets } from "./onsetDetection";

/** The edited track is panned hard left, the bystander hard right */
export const EDITED_CHANNEL = 0;
export const BYSTANDER_CHANNEL = 1;
export const AUDIBLE_CHANGE_DB = -60;
export const SOUNDING_DB = -40;
export const JUMP_SETTLE_SECONDS = 0.05;
export const ONSET_LIMIT_FRAMES = 256;
/** Any single onset: a stretcher places a burst within its block, and a burst in the old place is a tenth of a second off */
export const ONSET_EACH_SECONDS = 0.03;
export const ONSET_LEVEL_DB = 1;
/** The bursts are a semitone apart, so this also tells a burst from its neighbour */
export const ONSET_PITCH_SEMITONES = 0.5;
const PITCH_WINDOW_SECONDS = [0.02, 0.1] as const;
/**
 * A read position is reckoned in 64 bits from the region's start or from where the voice began; its last bit shows in a sample
 * next to a zero crossing (−250 dBFS and under measured). A 32-bit float sample of −50 dBFS is itself only good to −200.
 */
export const ROUNDING_FLOOR_DB = -200;
const ONSET_SILENCE_DB = -60;
/** The detector takes a burst already sounding when the span begins for an onset; what is left of it has no attack and too few cycles */
const ALREADY_SOUNDING_SECONDS = 0.01;
/** How far the sound before the first onset may differ: cut by the span, so looser than a whole burst */
const LEAD_IN_LEVEL_DB = 3;
const PAST_REGION = "past the stretched region";

export type Fault = "incremental" | "save-load" | "offline-worker" | "harness" | "unlocated";

export interface SpanRead {
  equal: boolean;
  firstDiff: number | null;
  lastDiff: number | null;
  peakDb: number;
}

export interface RowPolicy {
  /** How long live and fresh may differ after the last edit, and why */
  settleSeconds: number;
  reason: string;
  /** After the jump, where what sounded before it rings on longer than `JUMP_SETTLE_SECONDS` */
  jumpSettleSeconds?: number;
  /** Before the jump: sample for sample, by onsets, pitch and level (a running stretcher), or not at all (another tempo) */
  runningOn: "exact" | "onsets" | "skip";
  /** With "onsets": where in the song the stretched region ends. From there to the jump the comparison is sample for sample */
  onsetsUntilSeconds?: number;
  bystander: "untouched" | "affected";
  /** The edit must change nothing; the row named here makes the same kind of edit audibly */
  inaudibleTwin?: string;
  tolerance?: { db: number; reason: string };
  /** The edit leaves the edited track silent, and why. Otherwise it must sound in every compared part */
  silences?: string;
}

export interface RowRenders {
  rate: number;
  firstEdit: number;
  lastEdit: number;
  latencyBefore: number;
  latencyFrames: number;
  live: Float32Array[];
  copy: Float32Array[];
  fresh: Float32Array[];
  unedited: Float32Array[];
  liveChecksum: Int8Array;
  freshChecksum: Int8Array;
  freshWorklet?: Float32Array[];
  copyWorklet?: Float32Array[];
}

export interface RowJudgement {
  verdict: "same" | "differs" | "error";
  fault: Fault | null;
  detail: string;
  /** Of a difference: live on the edited channel from the settle frame to the jump, against `unedited` and in level against `fresh` */
  untilJump?: { isUnedited: boolean; levelDb: number };
}

const toDb = (amplitude: number): number => 20 * Math.log10(amplitude);
const showDb = (db: number): string => (db === -Infinity ? "−inf" : db.toFixed(1));

/** `a` over [from, to) against `b` read `lag` frames later */
export function readSpan(a: readonly Float32Array[], b: readonly Float32Array[], from: number, to: number, lag = 0): SpanRead {
  if (a.length !== b.length) throw new Error(`renders differ in channels (${a.length} vs ${b.length})`);
  if (to <= from) throw new Error(`the span ${from}..${to} is empty`);
  let firstDiff: number | null = null;
  let lastDiff: number | null = null;
  let peak = 0;
  a.forEach((channel, index) => {
    const other = b[index];
    if (from < 0 || from + lag < 0 || to > channel.length || to + lag > other.length) {
      throw new Error(`the span ${from}..${to} (lag ${lag}) is outside renders of ${channel.length} and ${other.length} frames`);
    }
    for (let frame = from; frame < to; frame++) {
      const difference = Math.abs(channel[frame] - other[frame + lag]);
      if (difference === 0) continue;
      if (firstDiff === null || frame < firstDiff) firstDiff = frame;
      if (lastDiff === null || frame > lastDiff) lastDiff = frame;
      peak = Math.max(peak, Number.isFinite(difference) ? difference : Infinity);
    }
  });
  return { equal: firstDiff === null, firstDiff, lastDiff, peakDb: toDb(peak) };
}

/** Which step is at fault, all three read on the worklet but the last: the worker's copy against the worklet's */
export function locateFault(reads: { liveIsFresh: boolean; copyIsFresh: boolean; workerCopyIsWorklet: boolean }): Fault | null {
  const { liveIsFresh, copyIsFresh, workerCopyIsWorklet } = reads;
  if (liveIsFresh && copyIsFresh) return workerCopyIsWorklet ? null : "offline-worker";
  if (!workerCopyIsWorklet) return "unlocated";
  if (copyIsFresh) return "incremental";
  return liveIsFresh ? "save-load" : "unlocated";
}

const rms = (channel: Float32Array): number => Math.sqrt(channel.reduce((sum, x) => sum + x * x, 0) / channel.length);
const median = (values: readonly number[]): number => [...values].sort((x, y) => x - y)[Math.floor(values.length / 2)];

/** Cycles a second just after an onset */
const pitchAfter = (channel: Float32Array, onsetSeconds: number, rate: number): number => {
  const [from, to] = PITCH_WINDOW_SECONDS.map((into) => Math.min(channel.length, Math.round((onsetSeconds + into) * rate)));
  return pitchWithin(channel, from, to, rate);
};

/** Cycles a second off the rising zero crossings; NaN where there are too few */
function pitchWithin(channel: Float32Array, from: number, to: number, rate: number): number {
  const crossings: number[] = [];
  for (let i = Math.max(1, from); i < to; i++) {
    if (channel[i - 1] < 0 && channel[i] >= 0) crossings.push(i - 1 + channel[i - 1] / (channel[i - 1] - channel[i]));
  }
  return crossings.length < 4 ? NaN : (crossings.length - 1) * rate / (crossings[crossings.length - 1] - crossings[0]);
}

/** The frame after the last one within 20 dB of the peak: past it only a ring-out is left, whose crossings are not the burst's */
const soundingUntil = (channel: Float32Array): number => {
  const floor = channel.reduce((peak, x) => Math.max(peak, Math.abs(x)), 0) / 10;
  return channel.findLastIndex((x) => Math.abs(x) >= floor) + 1;
};

/** What sounds before the first onset both renders keep. A burst the span cuts has no onset, so it is held to its level and, where both can be read, its pitch */
function compareLeadIn(a: Float32Array, b: Float32Array, until: number, rate: number): { ok: boolean; detail: string } {
  const [leadA, leadB] = [a, b].map((channel) => channel.subarray(0, until));
  const [levelA, levelB] = [leadA, leadB].map((lead) => Math.max(ONSET_SILENCE_DB, toDb(rms(lead))));
  const pitch = Math.abs(12 * Math.log2(pitchWithin(leadB, 0, soundingUntil(leadB), rate) / pitchWithin(leadA, 0, soundingUntil(leadA), rate)));
  const detail = `lead-in of ${until} frames ${showDb(levelA)} / ${showDb(levelB)} dB${Number.isFinite(pitch) ? `, pitch ${pitch.toFixed(2)} semitones apart` : ""}`;
  return { ok: Math.abs(levelB - levelA) <= LEAD_IN_LEVEL_DB && !(pitch > ONSET_PITCH_SEMITONES), detail };
}

/** A running stretcher's phases carry its past, so its bursts are compared by place, pitch and level */
export function compareOnsets(a: Float32Array, b: Float32Array, rate: number): { ok: boolean; detail: string } {
  const [levelA, levelB] = [toDb(rms(a)), toDb(rms(b))];
  if (!(levelA > ONSET_SILENCE_DB && levelB > ONSET_SILENCE_DB)) return { ok: false, detail: `silent (${showDb(levelA)} / ${showDb(levelB)} dB)` };
  const [onsetsA, onsetsB] = [a, b].map((channel) => detectOnsets(channel, rate).filter((onset) => onset > ALREADY_SOUNDING_SECONDS));
  const level = levelB - levelA;
  if (onsetsA.length === 0 && onsetsB.length === 0) return { ok: false, detail: "no onsets to compare" };
  if (onsetsA.length !== onsetsB.length) return { ok: false, detail: `${onsetsA.length} onsets against ${onsetsB.length}` };
  const offsets = onsetsA.map((onset, index) => Math.round((onsetsB[index] - onset) * rate));
  const offset = median(offsets);
  const furthest = Math.max(...offsets.map(Math.abs));
  // each burst by itself: the edit may reach only a few of them
  const pitches = onsetsA.map((onset, index) => Math.abs(12 * Math.log2(pitchAfter(b, onsetsB[index], rate) / pitchAfter(a, onset, rate))));
  const unread = pitches.filter((x) => !Number.isFinite(x)).length;
  if (unread > 0) return { ok: false, detail: `${unread} of ${onsetsA.length} onsets have no readable pitch` };
  const pitch = Math.max(...pitches);
  const lead = compareLeadIn(a, b, Math.max(1, Math.round((Math.min(onsetsA[0], onsetsB[0]) - ALREADY_SOUNDING_SECONDS) * rate)), rate);
  const detail = `${onsetsA.length} onsets, median ${offset} frames apart, at most ${furthest}, pitch at most ${pitch.toFixed(2)} semitones apart, level ${level.toFixed(2)} dB apart, ${lead.detail}`;
  return { ok: lead.ok && Math.abs(offset) <= ONSET_LIMIT_FRAMES && furthest <= ONSET_EACH_SECONDS * rate
    && pitch <= ONSET_PITCH_SEMITONES && Math.abs(level) <= ONSET_LEVEL_DB, detail };
}

const describeRead = (read: SpanRead): string =>
  read.equal ? "same" : `${showDb(read.peakDb)} dBFS at ${read.firstDiff}..${read.lastDiff}`;

const peakDbOf = (channels: readonly Float32Array[], from: number, to: number): number => {
  let peak = 0;
  for (const channel of channels) for (let frame = from; frame < to; frame++) peak = Math.max(peak, Math.abs(channel[frame]));
  return toDb(peak);
};

/** A finding already recorded, and what live does until the jump while it stands */
export interface KnownFinding {
  /** Its debug note */
  note: string;
  live: "ignores the edit" | "keeps its level";
}
/** Only the finding's own shape, over at the jump. Anything past that is news */
export const isKnownFinding = (known: KnownFinding | undefined, { verdict, fault, detail, untilJump }: RowJudgement): boolean =>
  known !== undefined && verdict === "differs" && fault === "incremental" && untilJump !== undefined
  && (known.live === "ignores the edit" ? untilJump.isUnedited : Math.abs(untilJump.levelDb) <= ONSET_LEVEL_DB)
  && !["after the jump", "copy against fresh", "bystander", "unedited"].some((news) => detail.includes(news));

export function judgeRow(input: RowRenders, policy: RowPolicy): RowJudgement {
  const { live, copy, fresh, unedited, rate, latencyBefore, latencyFrames: lag } = input;
  const error = (detail: string, fault: Fault | null = null): RowJudgement => ({ verdict: "error", fault, detail });

  if (input.liveChecksum.length !== input.freshChecksum.length || input.liveChecksum.some((byte, i) => byte !== input.freshChecksum[i])) {
    return error("live and fresh hold different box graphs: the edit built different boxes", "harness");
  }
  for (const [name, channels] of Object.entries({ live, copy, fresh, unedited })) {
    if (channels.some((channel) => channel.some((x) => !Number.isFinite(x)))) return error(`${name} holds a value that is not a number`);
  }

  const firstEdit = input.firstEdit * QUANTUM - latencyBefore;
  const before = readSpan(unedited, live, 0, firstEdit, latencyBefore);
  if (!before.equal) return error(`live differs before the edit: ${describeRead(before)}`);

  const jump = JUMP_QUANTUM * QUANTUM - lag;
  const end = END_QUANTUM * QUANTUM - lag;
  const settled = input.lastEdit * QUANTUM + Math.round(policy.settleSeconds * rate);
  const running = { name: "running on", from: settled, to: jump, mode: policy.runningOn };
  const after = { name: "after the jump", from: jump + Math.round((policy.jumpSettleSeconds ?? JUMP_SETTLE_SECONDS) * rate), to: end, mode: "exact" as const };
  const regionEnd = policy.onsetsUntilSeconds === undefined ? null : Math.round(policy.onsetsUntilSeconds * rate);
  if ((regionEnd !== null) !== (running.mode === "onsets")) return error("onsets are compared up to where the stretched region ends, and nothing else is");
  const spans = running.mode === "skip" ? [after] : regionEnd === null ? [running, after] : [
    { ...running, to: regionEnd },
    { name: PAST_REGION, from: regionEnd + Math.round(JUMP_SETTLE_SECONDS * rate), to: jump, mode: "exact" as const },
    after,
  ];
  for (const { from, to, name } of spans) if (to - from < rate) return error(`${name}: only ${to - from} frames to compare, under 1 s`);

  // asked of fresh, so an edit the live engine ignores is a difference and not an inaudible edit
  const uneditedTo = (to: number): number => Math.min(to, unedited[0].length);
  if (policy.inaudibleTwin === undefined) {
    for (const { name, from, to } of spans) {
      const change = readSpan(unedited, fresh, from, uneditedTo(to)).peakDb;
      // what follows the stretched region is not edited: it must sound and agree, not change
      if (name !== PAST_REGION && !(change > AUDIBLE_CHANGE_DB)) return error(`${name}: the edit is inaudible (${showDb(change)} dBFS of change)`);
      // the edited track alone: the bystander sounds whatever the edit did
      const level = peakDbOf([fresh[EDITED_CHANNEL]], from, to);
      const sounds = level > SOUNDING_DB;
      if (sounds && policy.silences !== undefined) return error(`${name}: the edited track still sounds (${showDb(level)} dBFS)`);
      if (!sounds && policy.silences === undefined) return error(`${name}: the edited track is silent (${showDb(level)} dBFS)`);
    }
  }

  const isEqual = (read: SpanRead): boolean => read.peakDb <= Math.max(ROUNDING_FLOOR_DB, policy.tolerance?.db ?? -Infinity);
  const findings: string[] = [];
  const notes: string[] = [];
  /** `a` worker or worklet, `b` too: each carries its own lag */
  const same = (a: Float32Array[], lagA: number, b: Float32Array[], lagB: number, what: string, into: string[]): boolean =>
    spans.map(({ name, from, to, mode }) => {
      if (mode === "onsets") {
        const cut = (channels: Float32Array[], shift: number) => channels[EDITED_CHANNEL].subarray(from + shift, to + shift);
        const { ok, detail } = compareOnsets(cut(a, lagA), cut(b, lagB), rate);
        (ok ? notes : into).push(`${what}, ${name}: ${detail}`);
        return ok;
      }
      const read = readSpan(a, b, from + lagA, to + lagA, lagB - lagA);
      if (!read.equal) (isEqual(read) ? notes : into).push(`${what}, ${name}: ${describeRead(read)}`);
      return isEqual(read);
    }).every(Boolean);

  const liveIsCopy = same(copy, 0, live, lag, "live against copy", findings);
  const liveIsFresh = same(fresh, 0, live, lag, "live against fresh", findings);
  const copyIsFresh = same(copy, 0, fresh, 0, "copy against fresh", findings);
  if (policy.inaudibleTwin !== undefined) {
    for (const { name, from, to } of spans) {
      const read = readSpan(unedited, live, from, uneditedTo(to), lag);
      if (!isEqual(read)) findings.push(`live against unedited, ${name}: ${describeRead(read)}`);
    }
  }
  if (policy.bystander === "untouched") {
    if (latencyBefore !== lag) {
      findings.push(`the bystander moved: the latency went from ${latencyBefore} to ${lag} frames`);
    } else {
      const read = readSpan([unedited[BYSTANDER_CHANNEL]], [live[BYSTANDER_CHANNEL]], 0, end, lag);
      if (!read.equal) findings.push(`the bystander changed: ${describeRead(read)}`);
    }
  }

  // where live and fresh last differed before the jump: the settle time the row really needs
  if (running.mode === "exact") {
    const lastDiff = readSpan(fresh, live, input.lastEdit * QUANTUM, jump, lag).lastDiff;
    notes.push(lastDiff === null ? "settled at once" : `settled ${lastDiff - input.lastEdit * QUANTUM + 1} frames after the last edit`);
  }
  if (findings.length === 0) return { verdict: "same", fault: null, detail: notes.join("; ") };
  let fault: Fault | null = null;
  if (input.freshWorklet !== undefined && input.copyWorklet !== undefined && !(liveIsCopy && liveIsFresh && copyIsFresh)) {
    const unread: string[] = [];
    fault = locateFault({
      liveIsFresh: same(input.freshWorklet, lag, live, lag, "live against fresh on the worklet", unread),
      copyIsFresh: same(input.copyWorklet, lag, input.freshWorklet, lag, "copy against fresh on the worklet", unread),
      workerCopyIsWorklet: same(copy, 0, input.copyWorklet, lag, "the worker's copy against the worklet's", unread),
    }) ?? "unlocated";
  }
  const heard = (channels: Float32Array[], shift: number): Float32Array => channels[EDITED_CHANNEL].subarray(running.from + shift, running.to + shift);
  const untilJump = running.mode === "skip" ? undefined : {
    isUnedited: readSpan([heard(unedited, 0)], [heard(live, lag)], 0, Math.min(running.to, unedited[0].length) - running.from).peakDb <= ROUNDING_FLOOR_DB,
    levelDb: toDb(rms(heard(live, lag))) - toDb(rms(heard(fresh, 0))),
  };
  return { verdict: "differs", fault, detail: findings.join("; "), untilJump };
}
