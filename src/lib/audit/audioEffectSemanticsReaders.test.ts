import { describe, expect, it } from "vitest";
import {
  crestGains,
  envelopeMinima,
  envelopePeriod,
  harmonicDb,
  impulsePeaks,
  lagFrames,
  maxAbsDiff,
  meanHoldRun,
  onGrid,
  peakDb,
  rmsDb,
  sampleExact,
  toneDb,
  triangleFit
} from "./audioEffectSemanticsReaders";
import { dbToGain } from "./audioEffectSemanticsSignals";

const RATES = [48000, 44100];
const sine = (hz: number, amp: number, seconds: number, rate: number): Float32Array => {
  const out = new Float32Array(Math.round(rate * seconds));
  for (let i = 0; i < out.length; i++) out[i] = amp * Math.sin((2 * Math.PI * hz * i) / rate);
  return out;
};

describe.each(RATES)("readers at %i Hz", rate => {
  it("re-exports the signalCompare readers", () => {
    const a = new Float32Array([0.5, 0.5]);
    expect(rmsDb(a, 0, 2)).toBeCloseTo(-6.02, 2);
    expect(sampleExact([a], [a]).equal).toBe(true);
    expect(maxAbsDiff([a], [new Float32Array([0.5, 0.25])])).toBe(0.25);
  });

  it("peakDb reads the largest magnitude and silence as -Infinity", () => {
    expect(peakDb(new Float32Array([0, -0.5, 0.25]), 0, 3)).toBeCloseTo(-6.02, 2);
    expect(peakDb(new Float32Array(4), 0, 4)).toBe(-Infinity);
    expect(() => peakDb(new Float32Array(4), 2, 2)).toThrow();
    expect(() => peakDb(new Float32Array(4), 0, 5)).toThrow();
  });

  it("toneDb reads a 1 kHz sine at -12 dBFS", () => {
    const x = sine(1000, dbToGain(-12), 0.1, rate);
    expect(Math.abs(toneDb(x, 0, x.length, 1000, rate) + 12)).toBeLessThan(0.01);
    expect(toneDb(x, 0, x.length, 3000, rate)).toBeLessThan(-100);
  });

  it("harmonicDb reads a second harmonic 60 dB down and a pure sine below -120", () => {
    const base = sine(1000, 0.5, 0.1, rate);
    const h2 = sine(2000, 0.001 * 0.5, 0.1, rate);
    const mixed = base.map((v, i) => v + h2[i]);
    expect(Math.abs(harmonicDb(mixed, 0, mixed.length, 1000, 2, rate) + 60)).toBeLessThan(0.1);
    expect(harmonicDb(base, 0, base.length, 1000, 2, rate)).toBeLessThan(-120);
  });

  it("crestGains reads 0.5 at every crest of a halved sine", () => {
    const input = sine(1000, 0.8, 0.1, rate);
    const output = input.map(v => 0.5 * v);
    const gains = crestGains(output, input, 0, input.length);
    expect(gains.length).toBeGreaterThan(90);
    for (const g of gains) expect(g.gain).toBeCloseTo(0.5, 5);
  });

  it("impulsePeaks finds echoes at known frames and values", () => {
    const x = new Float32Array(rate);
    const at = [1000, 5000, 9000];
    const values = [0.9, 0.45, 0.2];
    at.forEach((f, i) => {
      x[f - 1] = values[i] * 0.3;
      x[f] = values[i];
      x[f + 1] = -values[i] * 0.3;
    });
    const peaks = impulsePeaks(x, 0, 0.1);
    expect(peaks.map(p => p.frame)).toEqual(at);
    peaks.forEach((p, i) => expect(p.value).toBeCloseTo(values[i], 6));
    expect(impulsePeaks(x, 2000, 0.1).map(p => p.frame)).toEqual([5000, 9000]);
  });

  it("onGrid is true on a 15-step grid with at most 31 levels and false on the raw sine", () => {
    const raw = sine(997, 1, 0.2, rate);
    const crushed = raw.map(v => Math.round(v * 15) / 15);
    const on = onGrid(crushed, 0, crushed.length, 15, 1e-6);
    expect(on.onGrid).toBe(true);
    expect(on.distinct).toBeLessThanOrEqual(31);
    expect(on.distinct).toBeGreaterThan(20);
    expect(onGrid(raw, 0, raw.length, 15, 1e-6).onGrid).toBe(false);
  });

  it("meanHoldRun reads the hold length of a 20 Hz sample-and-hold", () => {
    const raw = sine(997, 1, 0.5, rate);
    const hold = rate / 20;
    const held = raw.map((_, i) => raw[Math.floor(i / hold) * Math.round(hold)]);
    expect(Math.abs(meanHoldRun(held, 0, held.length) / hold - 1)).toBeLessThan(0.01);
  });

  describe("a triangle-AM sine with a 0.5 s period", () => {
    const period = rate * 0.5;
    const input = sine(1000, 1, 2, rate);
    const output = input.map((v, i) => {
      const phase = (i % period) / period;
      return v * (0.2 + 0.8 * (phase < 0.5 ? phase * 2 : 2 - phase * 2));
    });
    const gains = crestGains(output, input, 0, input.length);

    it("envelopePeriod reads the period within 0.5 %", () => {
      expect(Math.abs(envelopePeriod(gains) / period - 1)).toBeLessThan(0.005);
    });

    it("triangleFit reads the rise, the fall and a residual under 0.5 %", () => {
      const fit = triangleFit(gains);
      expect(Math.abs(fit.riseFrames / (period / 2) - 1)).toBeLessThan(0.02);
      expect(Math.abs(fit.fallFrames / (period / 2) - 1)).toBeLessThan(0.02);
      expect(fit.residual).toBeLessThan(0.005);
    });

    it("still reads the period and fit through 1 % ripple on the gains", () => {
      let seed = 3;
      const noisy = gains.map(g => {
        seed = (seed * 1664525 + 1013904223) >>> 0;
        return { frame: g.frame, gain: g.gain + (seed / 2 ** 32 - 0.5) * 0.02 * 0.8 };
      });
      expect(Math.abs(envelopePeriod(noisy) / period - 1)).toBeLessThan(0.005);
      const fit = triangleFit(noisy);
      expect(fit.residual).toBeLessThan(0.02);
      expect(Math.abs(fit.riseFrames / (period / 2) - 1)).toBeLessThan(0.05);
    });

    it("envelopeMinima: the troughs inside the sequence, one period apart, cut-off ends left out", () => {
      const minima = envelopeMinima(gains);
      expect(minima.length).toBe(3);
      minima.forEach((frame, k) => expect(Math.abs(frame - (k + 1) * period)).toBeLessThanOrEqual(rate / 1000));
    });

    it("throws without two minima", () => {
      expect(() => envelopePeriod(gains.slice(0, 3))).toThrow();
    });
  });

  it("lagFrames finds a 240-frame shift", () => {
    let seed = 7;
    const input = new Float32Array(rate);
    for (let i = 0; i < input.length; i++) {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      input[i] = seed / 2 ** 31 - 1;
    }
    const output = new Float32Array(input.length);
    for (let i = 240; i < input.length; i++) output[i] = input[i - 240];
    const read = lagFrames(input, output, rate / 2, 480, rate);
    expect(read.lag).toBe(240);
    expect(read.score).toBeGreaterThan(0.99);
  });
});
