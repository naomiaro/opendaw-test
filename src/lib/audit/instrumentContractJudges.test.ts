import { describe, expect, it } from "vitest";
import { LevelFloorError } from "./audioEffectSemanticsJudges";
import type { StereoRender } from "./instrumentContractTypes";
import {
  DIFFERS_WITHIN_DB,
  judgeDiffers,
  judgeIdentical,
  judgeIdle,
  judgeIdleUnder,
  judgeOnset,
  judgeOnsetOverFloor,
  ONSET_OVER_FLOOR_DB,
  judgePitchRule,
  judgeQuieter,
  judgeRelease,
  judgeRepeats,
  judgeShift,
  ReaderRefusedError,
  REPEAT_FLOOR_DB,
  reportExactZero,
  reportRatio,
  TUNING_SHIFT_SEMITONES,
  type IcVerdict,
} from "./instrumentContractJudges";

const RATE = 48000;
const HOLDS = "as-claimed" as const;

function stereo(mono: Float32Array, rate = RATE): StereoRender {
  return { left: mono, right: Float32Array.from(mono), rate };
}

function silence(frames: number): StereoRender {
  return stereo(new Float32Array(frames));
}

function sine(hz: number, seconds = 1, amplitude = 0.5, rate = RATE): Float32Array {
  const out = new Float32Array(Math.round(rate * seconds));
  for (let i = 0; i < out.length; i++) out[i] = amplitude * Math.sin((2 * Math.PI * hz * i) / rate);
  return out;
}

function partials(hzs: readonly number[], seconds = 1, rate = RATE): Float32Array {
  const out = new Float32Array(Math.round(rate * seconds));
  hzs.forEach((hz, k) => {
    const amplitude = 0.3 / (k + 1);
    for (let i = 0; i < out.length; i++) out[i] += amplitude * Math.sin((2 * Math.PI * hz * i) / rate + k);
  });
  return out;
}

function noise(length: number, seed: number): Float32Array {
  let state = seed >>> 0;
  const out = new Float32Array(length);
  for (let i = 0; i < length; i++) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    out[i] = state / 4294967296 - 0.5;
  }
  return out;
}

function bandPass(input: Float32Array, hz: number, q = 2, rate = RATE): Float32Array {
  const w = (2 * Math.PI * hz) / rate;
  const alpha = Math.sin(w) / (2 * q);
  const a0 = 1 + alpha;
  const b0 = alpha / a0, b2 = -alpha / a0, a1 = (-2 * Math.cos(w)) / a0, a2 = (1 - alpha) / a0;
  const y = new Float32Array(input.length);
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < input.length; i++) {
    const v = b0 * input[i] + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1; x1 = input[i]; y2 = y1; y1 = v;
    y[i] = v;
  }
  return y;
}

/** A note: silence until `at`, then a 440 Hz tone of `seconds` */
function noteAt(at: number, frames: number, seconds = 0.5): StereoRender {
  const out = new Float32Array(frames);
  out.set(sine(440, seconds), at);
  return stereo(out);
}

const midiHz = (key: number, a4 = 440): number => a4 * 2 ** ((key - 69) / 12);
const WINDOW: [number, number] = [0, RATE];
const BELL = [300, 471, 822, 1290, 1777];

describe("judgeIdle", () => {
  it("holds on exact silence", () => {
    expect(judgeIdle(HOLDS, silence(RATE)).status).toBe(HOLDS);
  });
  it("differs on one 1e-30 sample", () => {
    const r = silence(RATE);
    r.right[12345] = 1e-30;
    const verdict = judgeIdle(HOLDS, r);
    expect(verdict.status).toBe("differs");
    expect(verdict.values.firstNonZeroFrame).toBe(12345);
  });
});

/** A constant hum at `db` dBFS on every frame (an instrument that is not silent with no note) */
function hum(frames: number, db: number): StereoRender {
  const r = silence(frames);
  const amplitude = 10 ** (db / 20);
  for (let i = 0; i < frames; i++) r.left[i] = r.right[i] = amplitude * Math.sin((2 * Math.PI * 65.4 * i) / RATE);
  return r;
}

describe("judgeIdleUnder (an idle floor)", () => {
  it("holds on a hum under the floor and on exact silence", () => {
    expect(judgeIdleUnder(HOLDS, hum(RATE, -88), -85).status).toBe(HOLDS);
    expect(judgeIdleUnder(HOLDS, silence(RATE), -85).status).toBe(HOLDS);
  });
  it("differs on one sample over the floor, and reports the peak", () => {
    const r = hum(RATE, -88);
    r.right[777] = 10 ** (-80 / 20);
    const verdict = judgeIdleUnder(HOLDS, r, -85);
    expect(verdict.status).toBe("differs");
    expect(verdict.values.peakDb).toBeCloseTo(-80, 6);
    expect(verdict.values.floorDb).toBe(-85);
  });
});

describe("judgeOnsetOverFloor", () => {
  const frames = 2 * RATE, at = 24000, limit = 16, floor = -85;
  /** The hum, then a tone at `from` loud enough to clear the onset threshold on its second frame */
  const humThenNote = (from: number): StereoRender => {
    const r = hum(frames, -88);
    const tone = sine(440, 0.5);
    for (let i = 0; i < tone.length; i++) r.left[from + i] = r.right[from + i] = r.left[from + i] + tone[i];
    return r;
  };
  it("holds when the note clears the floor + 20 dB inside the limit and the hum before it stays under the floor", () => {
    const verdict = judgeOnsetOverFloor(HOLDS, humThenNote(at), at, limit, floor);
    expect(verdict.status).toBe(HOLDS);
    expect(verdict.values.thresholdDb).toBe(floor + ONSET_OVER_FLOOR_DB);
    expect(verdict.values.firstOverThresholdFrame).toBe(at + 1);
  });
  it("differs past the limit", () => {
    expect(judgeOnsetOverFloor(HOLDS, humThenNote(at + limit), at, limit, floor).status).toBe("differs");
  });
  it("differs when the background before the note frame rises over the floor", () => {
    const r = humThenNote(at);
    r.left[at - 500] = 10 ** (-80 / 20);
    expect(judgeOnsetOverFloor(HOLDS, r, at, limit, floor).status).toBe("differs");
  });
  it("differs when the note starts early, over the threshold before the note frame", () => {
    expect(judgeOnsetOverFloor(HOLDS, humThenNote(at - 10), at, limit, floor).status).toBe("differs");
  });
  it("throws LevelFloorError on a hum alone", () => {
    expect(() => judgeOnsetOverFloor(HOLDS, hum(frames, -88), at, limit, floor)).toThrow(LevelFloorError);
  });
});

describe("judgeOnset", () => {
  const frames = 2 * RATE, at = 24000, limit = 128;
  it("holds when the first non-zero frame is the note frame", () => {
    const verdict = judgeOnset(HOLDS, noteAt(at, frames), at, limit);
    expect(verdict.status).toBe(HOLDS);
    expect(verdict.values.firstNonZeroFrame).toBe(at + 1);
  });
  it("holds at the limit", () => {
    expect(judgeOnset(HOLDS, noteAt(at + limit - 1, frames), at, limit).status).toBe(HOLDS);
  });
  it("differs one frame early", () => {
    const r = noteAt(at, frames);
    r.left[at - 1] = 1e-9;
    expect(judgeOnset(HOLDS, r, at, limit).status).toBe("differs");
  });
  it("differs limitFrames + 1 late", () => {
    // sine(…)[0] is 0, so a tone set at `at + limit` first sounds at `at + limit + 1`
    expect(judgeOnset(HOLDS, noteAt(at + limit, frames), at, limit).status).toBe("differs");
  });
  it("holds with a non-zero sample exactly at the note frame", () => {
    const r = noteAt(at, frames);
    r.left[at] = 1e-9;
    const verdict = judgeOnset(HOLDS, r, at, limit);
    expect(verdict.status).toBe(HOLDS);
    expect(verdict.values.firstNonZeroFrame).toBe(at);
  });
  it("differs on a 1e-30 sample at the note frame with the note itself 5000 frames late", () => {
    const r = noteAt(at + 5000, frames);
    r.left[at] = 1e-30;
    const verdict = judgeOnset(HOLDS, r, at, limit);
    expect(verdict.values.firstNonZeroFrame).toBe(at);
    expect(verdict.status).toBe("differs");
  });
  it("holds a soft attack that reaches 1e-6 a few frames after its first non-zero frame (limit 1)", () => {
    // Vaporisateur's shape in the real runs: non-zero at +1, over 1e-6 at +4
    const r = stereo(new Float32Array(frames));
    for (let n = 1; n < RATE; n++) r.left[at + n] = r.right[at + n] = Math.min(0.5, 2e-8 * n ** 3);
    const verdict = judgeOnset(HOLDS, r, at, 1);
    expect(verdict.values.firstAbove1e6Frame).toBe(at + 4);
    expect(verdict.status).toBe(HOLDS);
  });
  it("differs when 1e-6 is first reached past the rise limit, a quantum late", () => {
    const r = noteAt(at + 200, frames);
    r.left[at + 1] = 1e-9;
    expect(judgeOnset(HOLDS, r, at, 1).status).toBe("differs");
  });
  it("differs on an early sample on the right channel only", () => {
    const r = noteAt(at, frames);
    r.right[at - 1] = 1e-9;
    expect(r.left[at - 1]).toBe(0);
    expect(judgeOnset(HOLDS, r, at, limit).status).toBe("differs");
  });
  it("refuses a note frame at or past the render's end", () => {
    expect(() => judgeOnset(HOLDS, noteAt(at, frames), frames, limit)).toThrow(/outside the render/);
  });
  it("reports the first frame above 1e-6 beside the first non-zero one", () => {
    const r = noteAt(at, frames);
    const verdict = judgeOnset(HOLDS, r, at, limit);
    expect(verdict.values.firstAbove1e6Frame).toBe(at + 1);
  });
});

describe("judgePitchRule", () => {
  const hz60 = midiHz(60);
  const r60 = stereo(sine(hz60));
  const r72 = stereo(sine(2 * hz60));
  const sharp72 = stereo(sine(2 * hz60 * 2 ** (10 / 1200)));

  it("f0: holds on an octave at the expected Hz", () => {
    const verdict = judgePitchRule(HOLDS, r60, r72, WINDOW, hz60, "f0");
    expect(verdict.status).toBe(HOLDS);
    expect(verdict.values.hzA).toBeCloseTo(hz60, 1);
  });
  it("f0: differs with key 72 ten cents sharp", () => {
    expect(judgePitchRule(HOLDS, r60, sharp72, WINDOW, hz60, "f0").status).toBe("differs");
  });
  it("f0: differs on an octave at the wrong absolute Hz", () => {
    const flat60 = stereo(sine(hz60 * 2 ** (-10 / 1200)));
    const flat72 = stereo(sine(2 * hz60 * 2 ** (-10 / 1200)));
    expect(judgePitchRule(HOLDS, flat60, flat72, WINDOW, hz60, "f0").status).toBe("differs");
  });
  it("partials: holds on doubled inharmonic partials, differs ten cents sharp", () => {
    const a = stereo(partials(BELL));
    expect(judgePitchRule(HOLDS, a, stereo(partials(BELL.map(hz => hz * 2))), WINDOW, null, "partials").status).toBe(HOLDS);
    const sharp = stereo(partials(BELL.map(hz => hz * 2 * 2 ** (10 / 1200))));
    expect(judgePitchRule(HOLDS, a, sharp, WINDOW, null, "partials").status).toBe("differs");
  });
  it("band-shift: holds on noise through a filter an octave up, differs a semitone and a half off", () => {
    const source = noise(RATE, 7);
    const a = stereo(bandPass(source, 1000));
    expect(judgePitchRule(HOLDS, a, stereo(bandPass(source, 2000)), WINDOW, null, "band-shift").status).toBe(HOLDS);
    const off = stereo(bandPass(source, 2000 * 2 ** (1.5 / 12)));
    expect(judgePitchRule(HOLDS, a, off, WINDOW, null, "band-shift").status).toBe("differs");
  });
  it("band-shift: an 11-semitone pair (100 cents off) differs", () => {
    const source = noise(RATE, 7);
    const a = stereo(bandPass(source, 1000));
    const b = stereo(bandPass(source, 1000 * 2 ** (11 / 12)));
    expect(judgePitchRule(HOLDS, a, b, WINDOW, null, "band-shift").status).toBe("differs");
  });
  it("band-shift over several windows sums each window's bands: hits in separate windows read as one", () => {
    // four 0.25 s bursts of different noise, each in its own window, and the same through a filter an octave up
    const hits = 4, hitFrames = RATE / 4;
    const a = new Float32Array(hits * hitFrames), b = new Float32Array(hits * hitFrames);
    for (let k = 0; k < hits; k++) {
      const source = noise(hitFrames, 11 + k);
      a.set(bandPass(source, 1000), k * hitFrames);
      b.set(bandPass(source, 2000), k * hitFrames);
    }
    const windows = Array.from({ length: hits }, (_, k) => [k * hitFrames, (k + 1) * hitFrames] as const);
    const verdict = judgePitchRule(HOLDS, stereo(a), stereo(b), windows, null, "band-shift");
    expect(verdict.status).toBe(HOLDS);
    expect(verdict.values.windows).toBe(hits);
    expect(judgeShift(HOLDS, stereo(a), stereo(b), windows, 11, "band-shift").status).toBe("differs");
  });
  it("refuses several windows for a reader that reads one (f0, partials), and windows of unequal length", () => {
    const two = [[0, RATE / 2], [RATE / 2, RATE]] as const;
    expect(() => judgePitchRule(HOLDS, r60, r72, two, null, "f0")).toThrow(/one window/);
    expect(() => judgePitchRule(HOLDS, r60, r72, two, null, "partials")).toThrow(/one window/);
    const source = noise(RATE, 7);
    const a = stereo(bandPass(source, 1000)), b = stereo(bandPass(source, 2000));
    expect(() => judgePitchRule(HOLDS, a, b, [[0, 1000], [2000, 2500]], null, "band-shift")).toThrow(/differ in length/);
  });
  it("band-shift reports both centroids", () => {
    const source = noise(RATE, 7);
    const verdict = judgePitchRule(HOLDS, stereo(bandPass(source, 1000)), stereo(bandPass(source, 2000)), WINDOW, null, "band-shift");
    const a = verdict.values.centroidHzA as number, b = verdict.values.centroidHzB as number;
    expect(a).toBeGreaterThan(500);
    expect(a).toBeLessThan(2000);
    expect(12 * Math.log2(b / a)).toBeCloseTo(verdict.values.semitones as number, 9);
  });
  it("refuses a window past the render's end", () => {
    expect(() => judgePitchRule(HOLDS, r60, r72, [0, 2 * RATE], null, "f0")).toThrow(/outside the render/);
  });
  it("a profile's own tolerance replaces the reader's, for the shift and the absolute pitch", () => {
    const sharp60 = stereo(sine(hz60 * 2 ** (3 / 1200)));
    const sharp72by3 = stereo(sine(2 * hz60 * 2 ** (3 / 1200)));
    expect(judgePitchRule(HOLDS, sharp60, sharp72by3, WINDOW, hz60, "f0").status).toBe("differs");
    const verdict = judgePitchRule(HOLDS, sharp60, sharp72by3, WINDOW, hz60, "f0", 4);
    expect(verdict.status).toBe(HOLDS);
    expect(verdict.values.toleranceCents).toBe(4);
    expect(judgePitchRule(HOLDS, r60, stereo(sine(2 * hz60 * 2 ** (3 / 1200))), WINDOW, null, "f0").status).toBe("differs");
    expect(judgePitchRule(HOLDS, r60, stereo(sine(2 * hz60 * 2 ** (3 / 1200))), WINDOW, null, "f0", 4).status).toBe(HOLDS);
  });
  it("refuses absolute Hz with a reader that reads no Hz", () => {
    expect(() => judgePitchRule(HOLDS, r60, r72, WINDOW, hz60, "partials")).toThrow(/f0/);
  });
});

describe("judgeShift (tuning)", () => {
  const a = stereo(sine(440));
  it("names the target 12 * log2(466.16 / 440)", () => {
    expect(TUNING_SHIFT_SEMITONES).toBe(12 * Math.log2(466.16 / 440));
  });
  it("holds on 466.16 / 440", () => {
    expect(judgeShift(HOLDS, a, stereo(sine(466.16)), WINDOW, TUNING_SHIFT_SEMITONES, "f0").status).toBe(HOLDS);
  });
  it("holds on 2^(1/12), 0.02 cents away (not a defect at this tolerance)", () => {
    const verdict = judgeShift(HOLDS, a, stereo(sine(440 * 2 ** (1 / 12))), WINDOW, TUNING_SHIFT_SEMITONES, "f0");
    expect(verdict.status).toBe(HOLDS);
  });
  it("differs on a 5-cent error", () => {
    const b = stereo(sine(466.16 * 2 ** (5 / 1200)));
    expect(judgeShift(HOLDS, a, b, WINDOW, TUNING_SHIFT_SEMITONES, "f0").status).toBe("differs");
  });
  it("holds a 5-cent error under a profile's 6-cent tolerance", () => {
    const b = stereo(sine(466.16 * 2 ** (5 / 1200)));
    expect(judgeShift(HOLDS, a, b, WINDOW, TUNING_SHIFT_SEMITONES, "f0", 6).status).toBe(HOLDS);
  });
});

describe("reader refusals throw ReaderRefusedError", () => {
  it("f0 on noise names the reader, the window, the clarity and the window's level", () => {
    const n = stereo(noise(RATE, 3));
    expect(() => judgePitchRule(HOLDS, n, n, WINDOW, null, "f0")).toThrow(ReaderRefusedError);
    expect(() => judgeShift(HOLDS, n, n, WINDOW, 0, "f0")).toThrow(/f0.*0\.\.48000.*clarity 0\.\d+ \(a, peak -6\.\d\d dBFS\)/);
  });
  it("partials on noise names the matched count", () => {
    const n = stereo(noise(RATE, 3));
    expect(() => judgePitchRule(HOLDS, n, n, WINDOW, null, "partials")).toThrow(ReaderRefusedError);
    expect(() => judgeShift(HOLDS, n, n, WINDOW, 12, "partials")).toThrow(/partials.*0\.\.48000.*matched 0/);
  });
  it("partials with fewer than 3 matched peaks refuses, naming both sides' peaks", () => {
    const a = stereo(sine(500)), b = stereo(sine(1000));
    expect(() => judgeShift(HOLDS, a, b, WINDOW, 12, "partials")).toThrow(/matched 1/);
    expect(() => judgeShift(HOLDS, a, b, WINDOW, 12, "partials")).toThrow(/peaks Hz@dB a: 500\.0@[-\d.]+; b: 1000\.0@/);
  });
  it("a partials verdict carries both peak lists", () => {
    const verdict = judgePitchRule(HOLDS, stereo(partials(BELL)), stereo(partials(BELL.map(hz => hz * 2))), WINDOW, null, "partials");
    expect(verdict.values.peaksA).toMatch(/^300\.0@[-\d.]+, 471\.0@/);
    expect(verdict.values.peaksB).toMatch(/^600\.0@[-\d.]+, 942\.0@/);
  });
  it("band-shift on an antiphase pair (mono mix empty, each channel loud) refuses", () => {
    const s = sine(440);
    const antiphase: StereoRender = { left: s, right: s.map(v => -v), rate: RATE };
    expect(() => judgeShift(HOLDS, antiphase, antiphase, WINDOW, 12, "band-shift")).toThrow(ReaderRefusedError);
    expect(() => judgeShift(HOLDS, antiphase, antiphase, WINDOW, 12, "band-shift")).toThrow(/band-shift.*0\.\.48000/);
  });
});

describe("judgeIdentical", () => {
  it("holds on equal renders, differs on one changed sample", async () => {
    const a = stereo(sine(440));
    expect((await judgeIdentical(HOLDS, a, stereo(sine(440)))).status).toBe(HOLDS);
    const b = stereo(sine(440));
    b.left[777] = Math.fround(b.left[777] + 1e-6);
    const verdict = await judgeIdentical(HOLDS, a, b);
    expect(verdict.status).toBe("differs");
    expect(verdict.values.firstDifferingFrame).toBe(777);
    expect(verdict.values.differingFrames).toBe(1);
    expect(verdict.values.diffPeakDb as number).toBeCloseTo(-120, 0);
    expect(verdict.figure).toMatch(/peak \|a − b\| -1\d\d\.\d\d dBFS on 1 differing frames/);
  });
});

describe("judgeRepeats", () => {
  it("holds on equal renders and says they are bit-identical", async () => {
    const verdict = await judgeRepeats(HOLDS, stereo(sine(440)), stereo(sine(440)));
    expect(verdict.status).toBe(HOLDS);
    expect(verdict.values.bitIdentical).toBe("yes");
    expect(verdict.values.diffPeakDb).toBeNull();
  });
  it("holds on a residue under the floor (filter state carried between hits), not bit-identical", async () => {
    const a = stereo(sine(440)), b = stereo(sine(440));
    for (let i = 0; i < 2000; i++) b.right[i] = Math.fround(b.right[i] + 1e-8 * Math.exp(-i / 300));
    const verdict = await judgeRepeats(HOLDS, a, b);
    expect(verdict.status).toBe(HOLDS);
    expect(verdict.values.bitIdentical).toBe("no");
    expect(verdict.values.diffPeakDb as number).toBeLessThan(REPEAT_FLOOR_DB);
    expect(verdict.values.differingFrames as number).toBeGreaterThan(0);
  });
  it("differs on a difference over the floor", async () => {
    const a = stereo(sine(440)), b = stereo(sine(440));
    b.left[5000] = Math.fround(b.left[5000] + 1e-6);
    const verdict = await judgeRepeats(HOLDS, a, b);
    expect(verdict.status).toBe("differs");
    expect(verdict.values.diffPeakDb as number).toBeGreaterThan(REPEAT_FLOOR_DB);
  });
});

describe("renders of unequal length", () => {
  /** `a` followed by `extra` frames of exact silence */
  const padded = (a: StereoRender, extra: number): StereoRender => {
    const left = new Float32Array(a.left.length + extra), right = new Float32Array(a.right.length + extra);
    left.set(a.left);
    right.set(a.right);
    return { left, right, rate: a.rate };
  };
  it("judgeRepeats and judgeIdentical read differs, the tail silent or not", async () => {
    const a = stereo(sine(440));
    for (const b of [padded(a, 100), stereo(sine(440).subarray(0, a.left.length - 100))]) {
      const repeats = await judgeRepeats(HOLDS, a, b);
      expect(repeats.status).toBe("differs");
      expect(repeats.figure).toMatch(/lengths differ/);
      expect((await judgeIdentical(HOLDS, a, b)).status).toBe("differs");
    }
  });
});

describe("judgeDiffers", () => {
  it("one differing bit is not a different note: differs (it held on a hash)", async () => {
    const a = stereo(sine(440)), b = stereo(sine(440));
    const bits = new Uint32Array(b.left.buffer);
    bits[1234] += 1;
    const verdict = await judgeDiffers(HOLDS, a, b, WINDOW);
    expect(verdict.status).toBe("differs");
    expect(verdict.values.differingFrames).toBe(1);
    expect(verdict.values.shaA).not.toBe(verdict.values.shaB);
  });
  it("holds on a difference just inside DIFFERS_WITHIN_DB of the peak, differs just outside", async () => {
    const a = stereo(sine(440, 1, 0.5));
    const peakDb = 20 * Math.log10(0.5);
    const at = (db: number) => {
      const b = stereo(sine(440, 1, 0.5));
      b.left[RATE / 2] += 10 ** ((peakDb - DIFFERS_WITHIN_DB + db) / 20);
      return b;
    };
    expect((await judgeDiffers(HOLDS, a, at(1), WINDOW)).status).toBe(HOLDS);
    const outside = await judgeDiffers(HOLDS, a, at(-1), WINDOW);
    expect(outside.status).toBe("differs");
    expect(outside.values.thresholdDb as number).toBeCloseTo(peakDb - DIFFERS_WITHIN_DB, 3);
  });
  it("holds on two different renders, differs on two equal ones", async () => {
    const a = stereo(sine(440));
    expect((await judgeDiffers(HOLDS, a, stereo(sine(441)), WINDOW)).status).toBe(HOLDS);
    expect((await judgeDiffers(HOLDS, a, stereo(sine(440)), WINDOW)).status).toBe("differs");
  });
  it("compares the window only: a difference outside it reads differs", async () => {
    const a = stereo(sine(440)), b = stereo(sine(440));
    b.left[RATE - 1] += 0.1;
    expect((await judgeDiffers(HOLDS, a, b, [0, RATE / 2])).status).toBe("differs");
    const inside = await judgeDiffers(HOLDS, a, b, [RATE / 2, RATE]);
    expect(inside.status).toBe(HOLDS);
    expect(inside.values.firstDifferingFrame).toBe(RATE - 1);
  });
});

describe("judgeQuieter", () => {
  it("holds 6 dB down against a 3 dB margin, differs 1 dB down", () => {
    const loud = stereo(sine(440, 1, 0.5));
    expect(judgeQuieter(HOLDS, loud, stereo(sine(440, 1, 0.25)), WINDOW, 3).status).toBe(HOLDS);
    expect(judgeQuieter(HOLDS, loud, stereo(sine(440, 1, 0.5 * 10 ** (-1 / 20))), WINDOW, 3).status).toBe("differs");
  });
});

describe("judgeRelease", () => {
  const frames = 2 * RATE, noteOff = 24000, silentFrom = 48000;
  const held = (): StereoRender => noteAt(0, frames, noteOff / RATE);
  it("holds when the tone sounds up to the note-off and is gone after", () => {
    expect(judgeRelease(HOLDS, held(), 0, noteOff, silentFrom).status).toBe(HOLDS);
  });
  it("differs on one -110 dBFS sample after silentFromFrame", () => {
    const r = held();
    r.left[silentFrom + 1000] = 10 ** (-110 / 20);
    const verdict = judgeRelease(HOLDS, r, 0, noteOff, silentFrom);
    expect(verdict.status).toBe("differs");
    expect(verdict.values.belowSilenceFromFrame).toBe(silentFrom + 1001);
  });
  it("reports where the output falls below the line in seconds from the note-on and the note-off", () => {
    const r = held();
    r.left[silentFrom + 1000] = 10 ** (-110 / 20);
    const verdict = judgeRelease(HOLDS, r, 1200, noteOff, silentFrom);
    expect(verdict.values.belowSilenceSecondsAfterNoteOn).toBeCloseTo((silentFrom + 1001 - 1200) / RATE, 9);
    expect(verdict.values.belowSilenceSecondsAfterNoteOff).toBeCloseTo((silentFrom + 1001 - noteOff) / RATE, 9);
    expect(verdict.figure).toMatch(/\(0\.996 s after the note-on, 0\.521 s after the note-off\)/);
    expect(judgeRelease(HOLDS, noteAt(0, frames, 0.1), 0, null, silentFrom).values.belowSilenceSecondsAfterNoteOff).toBeNull();
  });
  it("a hit (soundUntilFrame null) skips the before-note-off window", () => {
    expect(judgeRelease(HOLDS, noteAt(0, frames, 0.1), 0, null, silentFrom).status).toBe(HOLDS);
  });
  it("differs when a sustaining tone is cut 50 ms before its note-off", () => {
    const verdict = judgeRelease(HOLDS, noteAt(0, frames, (noteOff - 0.05 * RATE) / RATE), 0, noteOff, silentFrom);
    expect(verdict.status).toBe("differs");
    expect(verdict.figure).toMatch(/last 10 ms before the note-off peaks at −inf dBFS against the -60 dBFS floor/);
  });
  it("refuses a render that ends at silentFromFrame (no tail frame to judge)", () => {
    const r = stereo(held().left.subarray(0, silentFrom));
    expect(() => judgeRelease(HOLDS, r, 0, noteOff, silentFrom)).toThrow(/the tail.*outside the render/);
  });
  it("refuses a before-note-off window that starts before the note frame", () => {
    expect(() => judgeRelease(HOLDS, held(), noteOff - 100, noteOff, silentFrom)).toThrow(/before the note frame/);
  });
  it("refuses a note-off past the render's end", () => {
    expect(() => judgeRelease(HOLDS, held(), 0, frames + 1, silentFrom)).toThrow(/outside the render/);
  });
  it("judges the tail against an idle floor when one is given", () => {
    const r = held();
    for (let i = noteOff; i < frames; i++) r.left[i] = r.right[i] = 10 ** (-90 / 20) * Math.sin((2 * Math.PI * 65.4 * i) / RATE);
    expect(judgeRelease(HOLDS, r, 0, noteOff, silentFrom).status).toBe("differs");
    const verdict = judgeRelease(HOLDS, r, 0, noteOff, silentFrom, -85);
    expect(verdict.status).toBe(HOLDS);
    expect(verdict.figure).toMatch(/against -85/);
    r.left[silentFrom + 10] = 10 ** (-80 / 20);
    expect(judgeRelease(HOLDS, r, 0, noteOff, silentFrom, -85).status).toBe("differs");
  });
  it("throws LevelFloorError when nothing sounds from the note frame on", () => {
    const r = noteAt(0, frames, 0.1);
    expect(() => judgeRelease(HOLDS, r, 24000, 30000, silentFrom)).toThrow(LevelFloorError);
  });
});

describe("reports", () => {
  it("reportExactZero gives the frame after which all samples are 0", () => {
    const r = noteAt(0, 2 * RATE, 0.5);
    const verdict = reportExactZero(r, 1000);
    expect(verdict.status).toBe("reported");
    expect(verdict.values.zeroFromFrame).toBe(lastNonZero(r) + 1);
  });
  it("reportExactZero says never when the last sample is not 0", () => {
    const r = silence(RATE);
    r.left[RATE - 1] = 1e-20;
    const verdict = reportExactZero(r, 0);
    expect(verdict.values.zeroFromFrame).toBeNull();
    expect(verdict.figure).toMatch(/never within the render/);
  });
  it("reportRatio reports the shift read", () => {
    const verdict = reportRatio(stereo(sine(440)), stereo(sine(466.16)), WINDOW, "f0");
    expect(verdict.status).toBe("reported");
    expect(verdict.values.semitones as number).toBeCloseTo(TUNING_SHIFT_SEMITONES, 3);
  });
});

function lastNonZero(r: StereoRender): number {
  for (let i = r.left.length - 1; i >= 0; i--) if (r.left[i] !== 0 || r.right[i] !== 0) return i;
  return -1;
}

describe("all-zero renders never hold", () => {
  const z = silence(2 * RATE);
  const cases: [string, () => IcVerdict | Promise<IcVerdict>][] = [
    ["judgeOnset", () => judgeOnset(HOLDS, z, 24000, 128)],
    ["judgePitchRule f0", () => judgePitchRule(HOLDS, z, z, WINDOW, 261.63, "f0")],
    ["judgePitchRule partials", () => judgePitchRule(HOLDS, z, z, WINDOW, null, "partials")],
    ["judgePitchRule band-shift", () => judgePitchRule(HOLDS, z, z, WINDOW, null, "band-shift")],
    ["judgeShift", () => judgeShift(HOLDS, z, z, WINDOW, 0, "f0")],
    ["judgeIdentical", () => judgeIdentical(HOLDS, z, z)],
    ["judgeRepeats", () => judgeRepeats(HOLDS, z, z)],
    ["judgeDiffers", () => judgeDiffers(HOLDS, z, silence(2 * RATE), WINDOW)],
    ["judgeQuieter", () => judgeQuieter(HOLDS, z, z, WINDOW, 0)],
    ["judgeRelease (sustain)", () => judgeRelease(HOLDS, z, 0, 24000, 48000)],
    ["judgeRelease (hit)", () => judgeRelease(HOLDS, z, 0, null, 48000)],
  ];
  for (const [name, run] of cases) {
    it(`${name} throws LevelFloorError or reads differs`, async () => {
      let verdict: IcVerdict | null = null;
      try {
        verdict = await run();
      } catch (error) {
        expect(error).toBeInstanceOf(LevelFloorError);
        return;
      }
      expect(verdict.status).toBe("differs");
    });
  }
});
