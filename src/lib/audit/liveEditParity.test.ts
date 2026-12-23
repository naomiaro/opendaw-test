import { describe, expect, it } from "vitest";
import {
  compareOnsets, isKnownFinding, JUMP_SETTLE_SECONDS, judgeRow, locateFault, readSpan, type KnownFinding, type RowPolicy, type RowRenders,
} from "./liveEditParity";
import { EDIT_QUANTUM, END_QUANTUM, JUMP_QUANTUM, QUANTUM } from "./liveEditParityRun";

const RATE = 48_000;
const END = END_QUANTUM * QUANTUM;
const EDIT = EDIT_QUANTUM * QUANTUM;
const JUMP = JUMP_QUANTUM * QUANTUM;
const SETTLE = 2400; // 0.05 s

/** Two channels as heard: bursts on the left (scaled by `gain` from the edit on), a steady bystander on the right */
const heard = (gain: number, length = END): Float32Array[] => {
  const left = new Float32Array(length);
  const right = new Float32Array(length);
  for (let i = 0; i < length; i++) {
    left[i] = (i % 12_000 < 6000 ? 0.4 : 0) * Math.sin(i * 0.06) * (i < EDIT ? 1 : gain);
    right[i] = 0.2 * Math.sin(i * 0.031);
  }
  return [left, right];
};
/** The engine worklet's view of the same audio: `lag` frames later */
const late = (channels: Float32Array[], lag: number): Float32Array[] => channels.map((channel) => {
  const out = new Float32Array(END);
  out.set(channel.subarray(0, END - lag), lag);
  return out;
});
const policy = (over: Partial<RowPolicy> = {}): RowPolicy =>
  ({ settleSeconds: 0.05, reason: "a gain ramp", runningOn: "exact", bystander: "untouched", ...over });
const sum = new Int8Array([1, 2, 3]);
const row = (over: Partial<RowRenders> = {}): RowRenders => ({
  rate: RATE, firstEdit: EDIT_QUANTUM, lastEdit: EDIT_QUANTUM, latencyBefore: 0, latencyFrames: 0,
  live: heard(0.5), copy: heard(0.5), fresh: heard(0.5), unedited: heard(1), liveChecksum: sum, freshChecksum: sum, ...over,
});
const changed = (channels: Float32Array[], channel: number, frame: number, by = 0.01): Float32Array[] => {
  const out = channels.map((c) => c.slice());
  out[channel][frame] += by;
  return out;
};

describe("readSpan", () => {
  it("gives the first and last differing frame and the peak, with b read `lag` frames later", () => {
    const a = [new Float32Array([0, 0, 1, 0, 0.5, 0])];
    const b = [new Float32Array([9, 0, 0, 0, 0, 0, 0])];
    expect(readSpan(a, b, 0, 6, 1)).toEqual({ equal: false, firstDiff: 2, lastDiff: 4, peakDb: 0 });
    expect(readSpan(a, a, 0, 6)).toEqual({ equal: true, firstDiff: null, lastDiff: null, peakDb: -Infinity });
  });
  it("refuses a span outside either render", () => {
    const a = [new Float32Array(4)];
    expect(() => readSpan(a, a, 0, 4, 1)).toThrow("outside");
    expect(() => readSpan(a, a, 2, 2)).toThrow("empty");
  });
});

describe("locateFault", () => {
  const all = { liveIsFresh: true, copyIsFresh: true, workerCopyIsWorklet: true };
  it.each([
    ["incremental", { ...all, liveIsFresh: false }],
    ["save-load", { ...all, copyIsFresh: false }],
    ["offline-worker", { ...all, workerCopyIsWorklet: false }],
    ["unlocated", { ...all, liveIsFresh: false, copyIsFresh: false }],
    [null, all],
  ] as const)("reads %s", (fault, reads) => {
    expect(locateFault(reads)).toBe(fault);
  });
});

describe("judgeRow", () => {
  it("reads same when every render agrees", () => {
    expect(judgeRow(row(), policy())).toMatchObject({ verdict: "same", fault: null });
  });

  it("errors on a harness fault before any audio is compared", () => {
    const result = judgeRow(row({ freshChecksum: new Int8Array([1, 2, 4]), copy: heard(0.1) }), policy());
    expect(result).toMatchObject({ verdict: "error", fault: "harness" });
  });
  it("errors when live differs before the edit", () => {
    expect(judgeRow(row({ live: changed(heard(0.5), 0, EDIT - 1) }), policy())).toMatchObject({ verdict: "error" });
  });
  it("errors on an edit nobody can hear", () => {
    const quiet = heard(1);
    const result = judgeRow(row({ live: quiet, copy: quiet, fresh: quiet }), policy());
    expect(result.verdict).toBe("error");
    expect(result.detail).toContain("inaudible");
  });
  it("reads an edit the live engine ignores, or falls silent on, as a difference", () => {
    expect(judgeRow(row({ live: heard(1) }), policy())).toMatchObject({ verdict: "differs" });
    expect(judgeRow(row({ live: changed(heard(1), 0, 0, 0).map((c) => c.map((x, i) => (i < EDIT ? x : 0))) }), policy({ bystander: "affected" })).verdict).toBe("differs");
  });
  it("errors on an edit that is only heard before the compared span", () => {
    const click = changed(heard(1), 0, EDIT + 10, 0.5);
    expect(judgeRow(row({ live: click, copy: click, fresh: click }), policy()).verdict).toBe("error");
  });
  it("errors on a silent span", () => {
    const silent = [new Float32Array(END), new Float32Array(END)];
    const base = heard(1);
    silent[0].set(base[0].subarray(0, EDIT)); silent[1].set(base[1].subarray(0, EDIT));
    const result = judgeRow(row({ live: silent, copy: silent, fresh: silent }), policy({ bystander: "affected" }));
    expect(result.verdict).toBe("error");
    expect(result.detail).toContain("silent");
  });
  it("errors on a silent edited track beside a sounding bystander, unless the row says the edit silences it", () => {
    const muted = heard(0);
    const all = row({ live: muted, copy: muted, fresh: muted });
    expect(judgeRow(all, policy())).toMatchObject({ verdict: "error", detail: expect.stringContaining("silent") });
    expect(judgeRow(all, policy({ silences: "the edit mutes it" })).verdict).toBe("same");
    expect(judgeRow(row(), policy({ silences: "the edit mutes it" }))).toMatchObject({ verdict: "error", detail: expect.stringContaining("still sounds") });
  });
  it("errors on a NaN in any render, the same one in all included", () => {
    const bad = changed(heard(0.5), 0, JUMP - 100, NaN);
    expect(judgeRow(row({ live: bad, copy: bad, fresh: bad }), policy()).verdict).toBe("error");
  });

  it("lets the last frame before the settle frame differ, and not the settle frame", () => {
    expect(judgeRow(row({ live: changed(heard(0.5), 0, EDIT + SETTLE - 1) }), policy()).verdict).toBe("same");
    expect(judgeRow(row({ live: changed(heard(0.5), 0, EDIT + SETTLE) }), policy()).verdict).toBe("differs");
  });
  it("settles again after the jump", () => {
    expect(judgeRow(row({ live: changed(heard(0.5), 0, JUMP + SETTLE - 1) }), policy()).verdict).toBe("same");
    expect(judgeRow(row({ live: changed(heard(0.5), 0, JUMP + SETTLE) }), policy()).verdict).toBe("differs");
  });
  it("takes a row's own settle time after the jump", () => {
    const late = row({ live: changed(heard(0.5), 0, JUMP + 24_000) });
    expect(judgeRow(late, policy()).verdict).toBe("differs");
    expect(judgeRow(late, policy({ jumpSettleSeconds: 0.6 })).verdict).toBe("same");
  });
  it("reads a copy that differs from fresh, with live equal to fresh", () => {
    expect(judgeRow(row({ copy: changed(heard(0.5), 0, JUMP - 50) }), policy()).verdict).toBe("differs");
  });

  it("reads the bystander over the whole render only when the edit does not reach it", () => {
    const touched = changed(heard(0.5), 1, EDIT + 5);
    expect(judgeRow(row({ live: touched }), policy())).toMatchObject({ verdict: "differs", detail: expect.stringContaining("bystander") });
    expect(judgeRow(row({ live: touched }), policy({ bystander: "affected" })).verdict).toBe("same");
  });

  it("compares a latent row shifted by exactly its latency, before and after the jump", () => {
    const cut = (gain: number, lag: number) => heard(gain).map((channel) => channel.slice(0, END - lag));
    const latent = (lag: number, shift: number) => row({
      latencyBefore: lag, latencyFrames: lag, live: late(heard(0.5), shift), copy: cut(0.5, lag), fresh: cut(0.5, lag), unedited: cut(1, lag),
    });
    expect(judgeRow(latent(240, 240), policy()).verdict).toBe("same");
    expect(judgeRow(latent(240, 241), policy({ bystander: "affected" })).verdict).not.toBe("same");
    expect(judgeRow(latent(240, 0), policy({ bystander: "affected" })).verdict).not.toBe("same");
  });

  it("holds a tolerance to its figure", () => {
    const off = row({ live: changed(heard(0.5), 0, JUMP - 50, 1e-5) });
    expect(judgeRow(off, policy({ tolerance: { db: -99, reason: "a test" } })).verdict).toBe("same");
    expect(judgeRow(off, policy({ tolerance: { db: -101, reason: "a test" } })).verdict).toBe("differs");
  });

  it("passes a rounding rest under −200 dBFS and nothing above it", () => {
    const off = (by: number) => {
      const [live, fresh] = [heard(0.5), heard(0.5)];
      live[0][JUMP - 50] = by;
      fresh[0][JUMP - 50] = 0;
      return row({ live, fresh, copy: fresh });
    };
    expect(judgeRow(off(9e-11), policy()).verdict).toBe("same");
    expect(judgeRow(off(1.1e-10), policy()).verdict).toBe("differs");
  });

  it("skips the part before the jump for a row that says so, and still judges the part after", () => {
    expect(judgeRow(row({ live: changed(heard(0.5), 0, JUMP - 50) }), policy({ runningOn: "skip" })).verdict).toBe("same");
    expect(judgeRow(row({ live: changed(heard(0.5), 0, END - 50) }), policy({ runningOn: "skip" })).verdict).toBe("differs");
  });

  it("compares a stretched region by onsets up to its end, and what follows it sample for sample", () => {
    const until = JUMP / RATE - 1.5;
    const stretched = policy({ runningOn: "onsets", settleSeconds: 0.25, onsetsUntilSeconds: until });
    const at = (seconds: number) => judgeRow(row({ live: changed(heard(0.5), 0, Math.round(seconds * RATE)) }), stretched).verdict;
    expect(at(until - 0.5)).toBe("same");
    expect(at(until + JUMP_SETTLE_SECONDS - 0.01)).toBe("same");
    expect(at(until + JUMP_SETTLE_SECONDS)).toBe("differs");
    // the edit ends with the region: what follows is as it was
    const regionOnly = (gain: number) => heard(1).map((c, i) => {
      const [edited, end] = [heard(gain)[i], Math.round(until * RATE)];
      return c.map((x, frame) => (frame < end || frame >= JUMP ? edited[frame] : x));
    });
    const over = (live: number) => judgeRow(row({ live: regionOnly(live), copy: regionOnly(0.5), fresh: regionOnly(0.5) }), stretched).verdict;
    expect(over(0.5)).toBe("same");
    expect(over(0.4)).toBe("differs");
    // wrong in the stretched region alone: only the onset part can see it
    const settled = (EDIT_QUANTUM + 1) * 128;
    const region = regionOnly(0.5).map((c, i) => { c.set(heard(0.4)[i].subarray(settled, Math.round(until * RATE)), settled); return c; });
    const inRegion = judgeRow(row({ live: region, copy: regionOnly(0.5), fresh: regionOnly(0.5) }), stretched);
    expect(inRegion.verdict).toBe("differs");
    expect(inRegion.detail).toContain("running on");
    expect(inRegion.detail).not.toContain("after the jump");
    expect(judgeRow(row(), policy({ runningOn: "onsets" })).verdict).toBe("error");
    expect(judgeRow(row(), policy({ onsetsUntilSeconds: until })).verdict).toBe("error");
  });

  it("expects an inaudible edit to leave the unedited render as it was", () => {
    const same = heard(1);
    const twin = policy({ inaudibleTwin: "other" });
    expect(judgeRow(row({ live: same, copy: same, fresh: same }), twin).verdict).toBe("same");
    expect(judgeRow(row(), twin).verdict).toBe("differs");
  });

  it("locates the fault once the worklet's own fresh and copy renders are there", () => {
    const off = heard(0.3);
    expect(judgeRow(row({ live: off, freshWorklet: heard(0.5), copyWorklet: heard(0.5) }), policy())).toMatchObject({ verdict: "differs", fault: "incremental" });
    expect(judgeRow(row({ copy: off, freshWorklet: heard(0.5), copyWorklet: off }), policy())).toMatchObject({ verdict: "differs", fault: "save-load" });
    expect(judgeRow(row({ copy: off, freshWorklet: heard(0.5), copyWorklet: heard(0.5) }), policy())).toMatchObject({ verdict: "differs", fault: "offline-worker" });
    expect(judgeRow(row({ live: off }), policy())).toMatchObject({ verdict: "differs", fault: null });
  });
});

describe("isKnownFinding", () => {
  const ignored: KnownFinding = { note: "a note", live: "ignores the edit" };
  const late: KnownFinding = { note: "a note", live: "keeps its level" };
  const until = (live: Float32Array[]) => live.map((c, i) => { const out = heard(0.5)[i]; out.set(c.subarray(0, JUMP)); return out; });
  const judged = (live: Float32Array[], over: Partial<RowRenders> = {}) => judgeRow(row({
    live, freshWorklet: heard(0.5), copyWorklet: heard(0.5), ...over,
  }), policy());
  it("covers a live render that ignores its edit until the jump", () => {
    expect(judged(until(heard(1)))).toMatchObject({ verdict: "differs", fault: "incremental" });
    expect(isKnownFinding(ignored, judged(until(heard(1))))).toBe(true);
    expect(isKnownFinding(undefined, judged(until(heard(1))))).toBe(false);
  });
  it("does not cover silence, or another wrong sound", () => {
    expect(isKnownFinding(ignored, judged(until(heard(0))))).toBe(false);
    expect(isKnownFinding(late, judged(until(heard(0))))).toBe(false);
    expect(isKnownFinding(ignored, judged(until(heard(0.9))))).toBe(false);
    expect(isKnownFinding(late, judged(until(heard(0.9))))).toBe(false);
    expect(isKnownFinding(late, judged(until(heard(0.52))))).toBe(true);
  });
  it("does not cover a difference that outlasts the jump, or one of the copy", () => {
    expect(isKnownFinding(ignored, judged(heard(1)))).toBe(false);
    expect(isKnownFinding(ignored, judged(until(heard(1)), { copy: heard(0.4), copyWorklet: heard(0.4) }))).toBe(false);
  });
});

describe("compareOnsets", () => {
  const bursts = (shift: number, gain = 1): Float32Array => {
    const out = new Float32Array(96_000);
    for (let start = 6000 + shift; start + 3000 < out.length; start += 12_000) for (let i = 0; i < 3000; i++) out[start + i] = 0.5 * gain * (i % 2 ? -1 : 1);
    return out;
  };
  const db = (x: number): number => Math.pow(10, x / 20);
  it("holds the median onset to 256 frames", () => {
    expect(compareOnsets(bursts(0), bursts(256), RATE).ok).toBe(true);
    expect(compareOnsets(bursts(0), bursts(257), RATE).ok).toBe(false);
  });
  it("fails on a misplaced minority the median does not see", () => {
    const partly = bursts(0);
    partly.set(bursts(4000).subarray(0, 40_000), 0);
    const read = compareOnsets(bursts(0), partly, RATE);
    expect(read.detail).toContain("median 0 frames");
    expect(read.ok).toBe(false);
  });
  it("leaves out a burst already sounding when the span begins, and nothing after it", () => {
    const cut = (frames: number): Float32Array => {
      const out = bursts(0);
      out.fill(0.5, 0, frames);
      return out;
    };
    expect(compareOnsets(cut(380), cut(400), RATE).ok).toBe(true);
    // on one side only it is a dropout or a wrong burst, not a cut one
    expect(compareOnsets(bursts(0), cut(400), RATE).ok).toBe(false);
    // a cut burst at another pitch, its ring-out left out of the reading
    const tail = (hz: number, ring: number): Float32Array => {
      const out = bursts(0);
      for (let i = 0; i < 5000; i++) out[i] = i < 1500 ? 0.4 * Math.sin(2 * Math.PI * hz * i / RATE) : 0.002 * Math.sin(2 * Math.PI * ring * i / RATE);
      return out;
    };
    expect(compareOnsets(tail(440, 100), tail(440, 900), RATE).ok).toBe(true);
    expect(compareOnsets(tail(440, 100), tail(554, 100), RATE).ok).toBe(false);
    const later = bursts(0);
    later.fill(0.5, 600, 1000);
    expect(compareOnsets(bursts(0), later, RATE).ok).toBe(false);
    const tone = new Float32Array(96_000).fill(0.5);
    expect(compareOnsets(tone, tone, RATE)).toMatchObject({ ok: false, detail: "no onsets to compare" });
  });
  it("holds the level to 1 dB", () => {
    expect(compareOnsets(bursts(0), bursts(0, db(0.99)), RATE).ok).toBe(true);
    expect(compareOnsets(bursts(0), bursts(0, db(1.1)), RATE).ok).toBe(false);
  });
  it("fails on bursts in the right places at another pitch", () => {
    const sines = (semitones: number): Float32Array => {
      const out = new Float32Array(96_000);
      const step = 2 * Math.PI * 440 * Math.pow(2, semitones / 12) / RATE;
      for (let start = 6000; start + 6000 < out.length; start += 12_000) for (let i = 0; i < 6000; i++) out[start + i] = 0.5 * Math.sin(i * step);
      return out;
    };
    expect(compareOnsets(sines(0), sines(0.1), RATE).ok).toBe(true);
    const read = compareOnsets(sines(0), sines(1), RATE);
    expect(read.ok).toBe(false);
    expect(read.detail).toContain("1.00 semitones");
  });
  it("fails when a minority of the bursts is at another pitch, or cannot be read", () => {
    const sines = (hz: (burst: number) => number): Float32Array => {
      const out = new Float32Array(96_000);
      for (let start = 6000, k = 0; start + 6000 < out.length; start += 12_000, k++) for (let i = 0; i < 6000; i++) out[start + i] = 0.5 * Math.sin(i * 2 * Math.PI * hz(k) / RATE);
      return out;
    };
    expect(compareOnsets(sines(() => 440), sines((k) => (k < 2 ? 587 : 440)), RATE).ok).toBe(false);
    expect(compareOnsets(sines(() => 440), sines((k) => (k < 2 ? 5 : 440)), RATE).ok).toBe(false);
  });
  it("fails when a burst is missing or nothing sounds", () => {
    const missing = bursts(0);
    missing.fill(0, 30_000, 33_000);
    expect(compareOnsets(bursts(0), missing, RATE).ok).toBe(false);
    expect(compareOnsets(new Float32Array(96_000), new Float32Array(96_000), RATE).ok).toBe(false);
  });
});
