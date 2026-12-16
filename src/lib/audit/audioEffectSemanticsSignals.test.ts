import { describe, expect, it } from "vitest";
import {
  burstThenPilotSignal,
  dbToGain,
  impulseSignal,
  sineSignal,
  stepsSignal,
  stereoProbeSignal,
  tonesSignal,
  transientSignal,
  type Stereo
} from "./audioEffectSemanticsSignals";

const RATES = [48000, 44100];
const peak = (a: Float32Array, from = 0, to = a.length): number => {
  let p = 0;
  for (let i = from; i < to; i++) p = Math.max(p, Math.abs(a[i]));
  return p;
};
const within1 = (s: Stereo): boolean => peak(s[0]) <= 1 && peak(s[1]) <= 1;

describe("audio effect semantics signals", () => {
  for (const r of RATES) {
    describe(`at ${r} Hz`, () => {
      it("sine: length, level, both channels equal; left leaves the right silent", () => {
        const [l, rt] = sineSignal(1000, -6, 2).make(r);
        expect(l.length).toBe(2 * r);
        // 1 kHz at 44.1 kHz never samples the crest exactly: the nearest sample is 0.025 frame off (6e-6 of full scale)
        expect(Math.abs(peak(l) - dbToGain(-6))).toBeLessThan(1e-5);
        expect(Array.from(l)).toEqual(Array.from(rt));
        const [ll, lr] = sineSignal(1000, -6, 2, "left").make(r);
        expect(peak(ll)).toBeGreaterThan(0.4);
        expect(peak(lr)).toBe(0);
      });

      it("steps: phase-continuous and each segment at its level", () => {
        const segs = [
          { seconds: 1, dbfs: -20 },
          { seconds: 1, dbfs: -6 },
          { seconds: 1, dbfs: -30 }
        ];
        const [l] = stepsSignal(1000, segs).make(r);
        expect(l.length).toBe(3 * r);
        let from = 0;
        for (const s of segs) {
          const to = from + Math.round(s.seconds * r);
          expect(Math.abs(peak(l, from, to) - dbToGain(s.dbfs))).toBeLessThan(1e-3);
          from = to;
        }
        // a continuous phase moves the unit-amplitude sine by at most one step; the level change scales it
        const step = (2 * Math.PI * 1000) / r;
        for (const b of [r, 2 * r]) {
          const phase = (b * 2 * Math.PI * 1000) / r;
          const expected = dbToGain(b === r ? -6 : -30) * Math.sin(phase);
          expect(Math.abs(l[b] - expected)).toBeLessThan(1e-6);
          // the previous sample at the old level lies within one step of the new level's sine
          const prev = dbToGain(b === r ? -20 : -6) * Math.sin(((b - 1) * 2 * Math.PI * 1000) / r);
          const prevAtNew = dbToGain(b === r ? -6 : -30) * Math.sin(((b - 1) * 2 * Math.PI * 1000) / r);
          expect(Math.abs(l[b] - prevAtNew)).toBeLessThanOrEqual(step * dbToGain(b === r ? -6 : -30) + 1e-6);
          expect(Number.isFinite(prev)).toBe(true);
        }
      });

      it("impulse: one non-zero sample per channel at round(at * rate)", () => {
        const [l, rt] = impulseSignal(1, -20, 2).make(r);
        for (const ch of [l, rt]) {
          expect(ch.length).toBe(2 * r);
          const nz = Array.from(ch).flatMap((v, i) => (v !== 0 ? [i] : []));
          expect(nz).toEqual([Math.round(r)]);
          expect(Math.abs(ch[nz[0]] - dbToGain(-20))).toBeLessThan(1e-7);
        }
        const [, right] = impulseSignal(1, -20, 2, "left").make(r);
        expect(peak(right)).toBe(0);
      });

      it("burst then pilot: burst level inside, pilot level after", () => {
        const [l] = burstThenPilotSignal(1000, { atSeconds: 0.5, seconds: 0.5, dbfs: -6 }, -30, 2).make(r);
        expect(l.length).toBe(2 * r);
        const a = Math.round(0.5 * r);
        const b = Math.round(1 * r);
        expect(Math.abs(peak(l, a, b) - dbToGain(-6))).toBeLessThan(1e-3);
        expect(Math.abs(peak(l, b, l.length) - dbToGain(-30))).toBeLessThan(1e-3);
      });

      it("transients: bursts every 250 ms from 1 s reach the peak, silence before", () => {
        const [l] = transientSignal(-6, 3).make(r);
        expect(l.length).toBe(3 * r);
        expect(peak(l, 0, r)).toBe(0);
        expect(Math.abs(peak(l) - dbToGain(-6))).toBeLessThan(1e-3);
        const at = (t: number) => peak(l, Math.round(t * r), Math.round((t + 0.05) * r));
        expect(at(1.25)).toBeGreaterThan(0.4);
        expect(at(1.1)).toBe(0);
      });

      it("stereo probe: L 440 Hz at -12, R 1 kHz at -6", () => {
        const [l, rt] = stereoProbeSignal(1).make(r);
        expect(Math.abs(peak(l) - dbToGain(-12))).toBeLessThan(1e-3);
        expect(Math.abs(peak(rt) - dbToGain(-6))).toBeLessThan(1e-3);
      });

      it("tones: the sum of its sines, each at its level, both channels equal", () => {
        const [l, rt] = tonesSignal([{ hz: 100, dbfs: -12 }, { hz: 1000, dbfs: -20 }], 2).make(r);
        expect(l.length).toBe(2 * r);
        const at = Math.round(0.3 * r);
        const expected = dbToGain(-12) * Math.sin((2 * Math.PI * 100 * at) / r) + dbToGain(-20) * Math.sin((2 * Math.PI * 1000 * at) / r);
        expect(l[at]).toBeCloseTo(expected, 6);
        expect(Array.from(l)).toEqual(Array.from(rt));
        expect(peak(l)).toBeLessThanOrEqual(dbToGain(-12) + dbToGain(-20) + 1e-6);
        expect(peak(l)).toBeGreaterThan(dbToGain(-12));
      });

      it("every generator stays within full scale", () => {
        for (const s of [
          sineSignal(997, 0, 1),
          stepsSignal(1000, [{ seconds: 0.5, dbfs: 0 }]),
          impulseSignal(0.5, 0, 1),
          burstThenPilotSignal(1000, { atSeconds: 0.1, seconds: 0.2, dbfs: 0 }, 0, 1),
          transientSignal(0, 2),
          stereoProbeSignal(1)
        ])
          expect(within1(s.make(r))).toBe(true);
      });
    });
  }

  it("keys: equal for equal parameters, different otherwise", () => {
    expect(sineSignal(1000, -10, 4).key).toBe("sine:1000:-10:4:both");
    expect(sineSignal(1000, -10, 4).key).toBe(sineSignal(1000, -10, 4).key);
    const keys = [
      sineSignal(1000, -10, 4).key,
      sineSignal(1000, -10, 4, "left").key,
      sineSignal(1000, -11, 4).key,
      sineSignal(1001, -10, 4).key,
      sineSignal(1000, -10, 5).key,
      stepsSignal(1000, [{ seconds: 1, dbfs: -6 }]).key,
      stepsSignal(1000, [{ seconds: 1, dbfs: -7 }]).key,
      impulseSignal(1, -20, 2).key,
      impulseSignal(1, -20, 2, "left").key,
      impulseSignal(1.5, -20, 2).key,
      burstThenPilotSignal(1000, { atSeconds: 0.1, seconds: 0.2, dbfs: -6 }, -30, 1).key,
      burstThenPilotSignal(1000, { atSeconds: 0.1, seconds: 0.2, dbfs: -6 }, -31, 1).key,
      transientSignal(-6, 3).key,
      transientSignal(-7, 3).key,
      stereoProbeSignal(1).key,
      tonesSignal([{ hz: 100, dbfs: -12 }], 2).key,
      tonesSignal([{ hz: 100, dbfs: -13 }], 2).key,
      tonesSignal([{ hz: 100, dbfs: -12 }, { hz: 200, dbfs: -12 }], 2).key
    ];
    expect(new Set(keys).size).toBe(keys.length);
  });
});
