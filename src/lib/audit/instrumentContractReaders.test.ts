import { describe, expect, it } from "vitest";
import type { StereoRender } from "./instrumentContractTypes";
import {
  firstAboveFrame,
  firstNonZeroFrame,
  lastAboveDbFrame,
  lastNonZeroFrame,
  MATCH_CENTS,
  peaksText,
  PITCH_TOLERANCE_CENTS,
  readBandShiftSemitones,
  readF0,
  readF0WithClarity,
  readPartialShiftSemitones,
  renderSha256,
  windowPeakDb,
} from "./instrumentContractReaders";

const RATES = [48000, 44100] as const;

function stereo(mono: Float32Array, rate: number): StereoRender {
  return { left: mono, right: Float32Array.from(mono), rate };
}

function cents(measured: number, expected: number): number {
  return 1200 * Math.log2(measured / expected);
}

function sine(rate: number, seconds: number, hz: number, amplitude = 0.5): Float32Array {
  const out = new Float32Array(Math.round(rate * seconds));
  for (let i = 0; i < out.length; i++) out[i] = amplitude * Math.sin((2 * Math.PI * hz * i) / rate);
  return out;
}

function partials(rate: number, seconds: number, hzs: readonly number[]): Float32Array {
  const out = new Float32Array(Math.round(rate * seconds));
  hzs.forEach((hz, k) => {
    const amplitude = 0.3 / (k + 1);
    for (let i = 0; i < out.length; i++) out[i] += amplitude * Math.sin((2 * Math.PI * hz * i) / rate + k);
  });
  return out;
}

/** Band-limited sawtooth (harmonics below Nyquist, 1/k), optionally decaying faster in the high harmonics */
function saw(rate: number, seconds: number, hz: number, pluck = false): Float32Array {
  const out = new Float32Array(Math.round(rate * seconds));
  for (let k = 1; k * hz < rate / 2; k++) {
    const decay = pluck ? 2 + 0.5 * k : 0;
    for (let i = 0; i < out.length; i++) {
      const t = i / rate;
      out[i] += (0.3 / k) * Math.exp(-decay * t) * Math.sin(2 * Math.PI * k * hz * t);
    }
  }
  return out;
}

/** Deterministic white noise in [-0.5, 0.5) */
function noise(length: number, seed: number): Float32Array {
  let state = seed >>> 0;
  const out = new Float32Array(length);
  for (let i = 0; i < length; i++) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    out[i] = state / 4294967296 - 0.5;
  }
  return out;
}

/** RBJ band-pass (constant 0 dB peak), applied `stages` times */
function bandPass(input: Float32Array, rate: number, hz: number, q: number, stages: number): Float32Array {
  let x = input;
  const w = (2 * Math.PI * hz) / rate;
  const alpha = Math.sin(w) / (2 * q);
  const a0 = 1 + alpha;
  const b0 = alpha / a0, b2 = -alpha / a0, a1 = (-2 * Math.cos(w)) / a0, a2 = (1 - alpha) / a0;
  for (let s = 0; s < stages; s++) {
    const y = new Float32Array(x.length);
    let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
    for (let i = 0; i < x.length; i++) {
      const v = b0 * x[i] + b2 * x2 - a1 * y1 - a2 * y2;
      x2 = x1; x1 = x[i]; y2 = y1; y1 = v;
      y[i] = v;
    }
    x = y;
  }
  return x;
}

describe("frame finders", () => {
  it("firstNonZeroFrame finds a 1e-9 sample at 1000, and null on silence", () => {
    const mono = new Float32Array(4000);
    expect(firstNonZeroFrame(stereo(mono, 48000))).toBeNull();
    const right = new Float32Array(4000);
    right[1000] = 1e-9;
    const r: StereoRender = { left: new Float32Array(4000), right, rate: 48000 };
    expect(firstNonZeroFrame(r)).toBe(1000);
    expect(firstNonZeroFrame(r, 1001)).toBeNull();
    expect(lastNonZeroFrame(r)).toBe(1000);
    expect(lastNonZeroFrame(stereo(mono, 48000))).toBeNull();
  });

  it("firstAboveFrame skips samples under the amplitude", () => {
    const mono = new Float32Array(100);
    mono[10] = 0.01;
    mono[20] = -0.2;
    mono[30] = 0.3;
    const r = stereo(mono, 48000);
    expect(firstAboveFrame(r, 0.1)).toBe(20);
    expect(firstAboveFrame(r, 0.1, 21)).toBe(30);
    expect(firstAboveFrame(r, 0.5)).toBeNull();
  });

  it("lastAboveDbFrame(-120) finds a -110 dBFS sample at 5000 at the end of a decay", () => {
    for (const rate of RATES) {
      const mono = new Float32Array(10000);
      for (let i = 0; i < 4000; i++) mono[i] = 0.5 * Math.exp(-i / 300);
      mono[5000] = 10 ** (-110 / 20);
      const r = stereo(mono, rate);
      expect(lastAboveDbFrame(r, -120)).toBe(5000);
      // The decay's last Float32 sample at or over −100 dBFS
      let expected = -1;
      for (let i = 0; i < 4000; i++) if (Math.fround(0.5 * Math.exp(-i / 300)) >= 10 ** (-100 / 20)) expected = i;
      expect(expected).toBe(3245);
      expect(lastAboveDbFrame(r, -100)).toBe(expected);
      expect(lastAboveDbFrame(stereo(new Float32Array(10), rate), -120)).toBeNull();
    }
  });

  it("windowPeakDb reads the window's peak, -Infinity on silence", () => {
    const mono = new Float32Array(1000);
    mono[100] = 0.5;
    mono[500] = -0.25;
    const r = stereo(mono, 48000);
    expect(windowPeakDb(r, 0, 1000)).toBeCloseTo(20 * Math.log10(0.5), 9);
    expect(windowPeakDb(r, 200, 1000)).toBeCloseTo(20 * Math.log10(0.25), 9);
    expect(windowPeakDb(r, 600, 1000)).toBe(-Infinity);
  });
});

describe("channel lengths", () => {
  it("refuses a render whose channels differ in length", async () => {
    const r: StereoRender = { left: new Float32Array(10), right: new Float32Array(9), rate: 48000 };
    expect(() => firstNonZeroFrame(r)).toThrow(/differ in length/);
    expect(() => windowPeakDb(r, 0, 5)).toThrow(/differ in length/);
    expect(() => readF0(r, 0, 10)).toThrow(/differ in length/);
    await expect(renderSha256(r)).rejects.toThrow(/differ in length/);
  });
});

describe("renderSha256", () => {
  it("changes when one sample moves by one ulp, and is stable otherwise", async () => {
    const a = stereo(sine(48000, 0.1, 440), 48000);
    const b: StereoRender = { left: Float32Array.from(a.left), right: Float32Array.from(a.right), rate: 48000 };
    expect(await renderSha256(a)).toBe(await renderSha256(b));
    const bits = new Uint32Array(b.right.buffer);
    bits[1234] += 1;
    expect(await renderSha256(a)).not.toBe(await renderSha256(b));
    expect(await renderSha256(a)).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("readF0", () => {
  for (const rate of RATES) {
    for (const hz of [261.6256, 523.2511]) {
      it(`reads a 1 s ${hz} Hz sine within 1 cent at ${rate}`, () => {
        const r = stereo(sine(rate, 1, hz), rate);
        expect(Math.abs(cents(readF0(r, 0, rate), hz))).toBeLessThan(1);
      });
    }

    it(`reads a 110 Hz sawtooth as its fundamental, not a harmonic, at ${rate}`, () => {
      const r = stereo(saw(rate, 1, 110), rate);
      expect(Math.abs(cents(readF0(r, 0, rate), 110))).toBeLessThan(PITCH_TOLERANCE_CENTS);
    });

    it(`reads a decaying plucked-string-like 110 Hz tone at ${rate}`, () => {
      const r = stereo(saw(rate, 1, 110, true), rate);
      expect(Math.abs(cents(readF0(r, Math.round(rate * 0.05), Math.round(rate * 0.55)), 110))).toBeLessThan(PITCH_TOLERANCE_CENTS);
    });

    it(`reads a sine inside a window that does not start at 0 at ${rate}`, () => {
      const mono = new Float32Array(rate * 2);
      mono.set(sine(rate, 1, 440), rate / 2);
      expect(Math.abs(cents(readF0(stereo(mono, rate), rate / 2 + 1000, rate + 1000), 440))).toBeLessThan(1);
    });
  }

  for (const rate of RATES) {
    it(`refuses noise, white and band-passed, at ${rate}`, () => {
      for (const seed of [1, 7, 42]) {
        const white = noise(rate, seed);
        expect(readF0(stereo(white, rate), 0, rate)).toBeNaN();
        expect(readF0(stereo(white, rate), 0, rate / 20)).toBeNaN();
        expect(readF0(stereo(bandPass(white, rate, 1000, 2, 4), rate), 0, rate)).toBeNaN();
        expect(readF0(stereo(bandPass(white, rate, 1000, 8, 1), rate), 0, rate)).toBeNaN();
        expect(readF0WithClarity(stereo(white, rate), 0, rate).clarity).toBeLessThan(0.1);
      }
    });

    it(`reads a -140 dBFS sine at clarity 1 (level is the caller's gate) at ${rate}`, () => {
      const read = readF0WithClarity(stereo(sine(rate, 1, 261.6256, 1e-7), rate), 0, rate);
      expect(Math.abs(cents(read.hz, 261.6256))).toBeLessThan(1);
      expect(read.clarity).toBeGreaterThan(0.99);
    });
  }

  it("keeps PITCH_TOLERANCE_CENTS at or under 5", () => {
    expect(PITCH_TOLERANCE_CENTS).toBeGreaterThan(0);
    expect(PITCH_TOLERANCE_CENTS).toBeLessThanOrEqual(5);
  });
});

describe("readPartialShiftSemitones", () => {
  const base = [300, 471, 822, 1290];
  for (const rate of RATES) {
    it(`reads inharmonic partials doubled as +12 at ${rate}`, () => {
      const a = stereo(partials(rate, 1, base), rate);
      const b = stereo(partials(rate, 1, base.map(hz => hz * 2)), rate);
      const read = readPartialShiftSemitones(a, b, 0, rate);
      expect(Math.abs(read.semitones - 12)).toBeLessThan(0.05);
      expect(read.matched).toBeGreaterThanOrEqual(3);
    });

    it(`reads partials moved by 11 semitones as 11, not 12, at ${rate}`, () => {
      const a = stereo(partials(rate, 1, base), rate);
      const b = stereo(partials(rate, 1, base.map(hz => hz * 2 ** (11 / 12))), rate);
      const read = readPartialShiftSemitones(a, b, 0, rate);
      expect(Math.abs(read.semitones - 11)).toBeLessThan(0.05);
      expect(read.matched).toBeGreaterThanOrEqual(3);
    });

    it(`finds no tonal peaks in band-passed noise, so matches nothing, at ${rate}`, () => {
      for (const stages of [1, 4]) {
        const source = noise(rate, 7);
        const a = stereo(bandPass(source, rate, 1000, 2, stages), rate);
        const b = stereo(bandPass(source, rate, 2000, 2, stages), rate);
        const read = readPartialShiftSemitones(a, b, 0, rate);
        expect(read.matched).toBeLessThan(3);
        expect(read.semitones).toBeNaN();
      }
    });

    it(`reads partials moved down by 7 semitones as -7 at ${rate}`, () => {
      const a = stereo(partials(rate, 1, base), rate);
      const b = stereo(partials(rate, 1, base.map(hz => hz * 2 ** (-7 / 12))), rate);
      expect(Math.abs(readPartialShiftSemitones(a, b, 0, rate).semitones + 7)).toBeLessThan(0.05);
    });
  }
});

/**
 * Six band-limited squares at the openDrum hat's and cymbal's frequencies (opendrum/src/hat.rs:16, cymbal.rs:15) times
 * `scale`, each odd harmonic weighted by `band` (a magnitude response), decaying by 60 dB over `t60` seconds; fixed
 * start phases. An additive model of the metal, not the crate: the band stays put while the partials move.
 */
function sixSquares(rate: number, scale: number, band: (hz: number) => number, t60: number, seconds = 0.6): StereoRender {
  const squares = [205.3, 304.4, 369.6, 522.7, 540.0, 800.0];
  const phases = [0.13, 0.71, 0.42, 0.88, 0.27, 0.55];
  const out = new Float32Array(Math.round(seconds * rate));
  squares.forEach((base, k) => {
    const f0 = base * scale;
    for (let h = 1; h * f0 < rate / 2; h += 2) {
      const amplitude = (4 / Math.PI / h / 6) * band(h * f0);
      if (amplitude < 1e-7) continue;
      const w = (2 * Math.PI * h * f0) / rate, p = 2 * Math.PI * h * phases[k];
      for (let i = 0; i < out.length; i++) out[i] += amplitude * Math.sin(w * i + p);
    }
  });
  const k = Math.log(0.001) / (t60 * rate);
  for (let i = 0; i < out.length; i++) out[i] *= Math.exp(k * i);
  return stereo(out, rate);
}

/** Magnitude of an n-th order Butterworth high-pass and low-pass */
const highPass = (order: number, cut: number) => (hz: number) => {
  const x = (hz / cut) ** (2 * order);
  return Math.sqrt(x / (1 + x));
};
const lowPass = (order: number, cut: number) => (hz: number) => 1 / Math.sqrt(1 + (hz / cut) ** (2 * order));
/** The cymbal's bands (cymbal.rs:16-25): the body, fourth-order high-pass 2600 Hz and a low-pass 4500 Hz at 0.2, and
 *  the top, fourth-order high-pass 6000 Hz */
const cymbalBand = (hz: number) => highPass(4, 2600)(hz) * lowPass(2, 4500)(hz) * 0.2 + highPass(4, 6000)(hz);
/** The hat's band (hat.rs:17-20): a fourth-order high-pass at Color, the fixed low-pass at 14 kHz */
const hatBand = (color: number) => (hz: number) => highPass(4, color)(hz) * lowPass(2, 14000)(hz);

describe("readPartialShiftSemitones on six squares through a fixed band", () => {
  const window = (rate: number, fromMs: number, toMs: number): [number, number] =>
    [Math.round((fromMs * rate) / 1000), Math.round((toMs * rate) / 1000)];
  const shifts = { "an octave": 2, "Tune x1.5": 1.5, "11 semitones": 2 ** (11 / 12) } as const;

  for (const rate of RATES) {
    for (const [label, scale] of Object.entries(shifts)) {
      it(`reads the cymbal's band moved by ${label} at ${rate} (a 50-cent match misread it)`, () => {
        const [from, to] = window(rate, 50, 500);
        const read = readPartialShiftSemitones(sixSquares(rate, 1, cymbalBand, 0.715), sixSquares(rate, scale, cymbalBand, 0.715), from, to);
        expect(Math.abs(read.semitones - 12 * Math.log2(scale))).toBeLessThan(0.05);
        expect(read.matched).toBeGreaterThanOrEqual(3);
      });

      it(`reads the hat's band at Color 2000 moved by ${label} at ${rate}`, () => {
        const [from, to] = window(rate, 5, 300);
        const read = readPartialShiftSemitones(sixSquares(rate, 1, hatBand(2000), 0.5), sixSquares(rate, scale, hatBand(2000), 0.5), from, to);
        expect(Math.abs(read.semitones - 12 * Math.log2(scale))).toBeLessThan(0.05);
        expect(read.matched).toBeGreaterThanOrEqual(3);
      });
    }

    it(`reads the hat's default band (Color 6300) moved by Tune x1.5 at ${rate} (a 50-cent match read 0.22)`, () => {
      const [from, to] = window(rate, 5, 300);
      const read = readPartialShiftSemitones(sixSquares(rate, 1, hatBand(6300), 0.5), sixSquares(rate, 1.5, hatBand(6300), 0.5), from, to);
      expect(Math.abs(read.semitones - 12 * Math.log2(1.5))).toBeLessThan(0.05);
    });

    it(`misreads the hat's default band (Color 6300) moved by an octave even at 5 cents, why the hat's pitch rows set Color at ${rate}`, () => {
      const [from, to] = window(rate, 5, 300);
      const read = readPartialShiftSemitones(sixSquares(rate, 1, hatBand(6300), 0.5), sixSquares(rate, 2, hatBand(6300), 0.5), from, to);
      expect(Math.abs(read.semitones - 12)).toBeGreaterThan(1);
      expect(read.matched).toBeGreaterThanOrEqual(3);
    });
  }

  it("keeps MATCH_CENTS above the shift tolerance and narrow", () => {
    expect(MATCH_CENTS).toBeGreaterThan(PITCH_TOLERANCE_CENTS);
    expect(MATCH_CENTS).toBeLessThanOrEqual(5);
  });

  it("reports the peaks each side was read from, strongest first, as text", () => {
    const a = stereo(partials(48000, 1, [300, 471, 822, 1290]), 48000);
    const b = stereo(partials(48000, 1, [600, 942, 1644, 2580]), 48000);
    const read = readPartialShiftSemitones(a, b, 0, 48000);
    expect(read.peaksA.map(p => Math.round(p.hz))).toEqual([300, 471, 822, 1290]);
    expect(read.peaksB.map(p => Math.round(p.hz))).toEqual([600, 942, 1644, 2580]);
    expect(peaksText(read.peaksA)).toMatch(/^300\.0@-?\d+\.\d, 471\.0@/);
    expect(peaksText([])).toBe("none");
  });
});

/**
 * The raw-spectrum alignment the band reader replaces: Hann-windowed power in dB on a log-frequency grid (10 cents a
 * step, Goertzel), then the grid shift with the highest correlation. Test-only, to show why the bands exist.
 */
function rawSpectrumShiftSemitones(a: Float32Array, b: Float32Array, rate: number): number {
  const length = Math.round(rate / 4);
  const grid = (x: Float32Array): number[] => {
    const out: number[] = [];
    for (let k = 0; 50 * 2 ** (k / 120) < rate * 0.45; k++) {
      const coefficient = 2 * Math.cos((2 * Math.PI * 50 * 2 ** (k / 120)) / rate);
      let s1 = 0, s2 = 0;
      for (let i = 0; i < length; i++) {
        const s = x[i] * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (length - 1))) + coefficient * s1 - s2;
        s2 = s1;
        s1 = s;
      }
      out.push(10 * Math.log10(s1 * s1 + s2 * s2 - coefficient * s1 * s2 + 1e-30));
    }
    return out;
  };
  const ga = grid(a), gb = grid(b);
  let best = -Infinity, bestShift = NaN;
  for (let shift = -240; shift <= 240; shift++) {
    const pairs: [number, number][] = [];
    for (let i = 0; i < ga.length; i++) if (i + shift >= 0 && i + shift < gb.length) pairs.push([ga[i], gb[i + shift]]);
    const ma = pairs.reduce((t, p) => t + p[0], 0) / pairs.length;
    const mb = pairs.reduce((t, p) => t + p[1], 0) / pairs.length;
    let covariance = 0, va = 0, vb = 0;
    for (const [p, q] of pairs) {
      covariance += (p - ma) * (q - mb);
      va += (p - ma) ** 2;
      vb += (q - mb) ** 2;
    }
    const correlation = covariance / Math.sqrt(va * vb);
    if (correlation > best) {
      best = correlation;
      bestShift = shift;
    }
  }
  return bestShift / 10;
}

describe("readBandShiftSemitones", () => {
  for (const rate of RATES) {
    const source = noise(rate, 7);
    // One RBJ stage: a gentle filter over noise, like a drum's tone control
    const gentleA = bandPass(source, rate, 1000, 2, 1);
    const gentleB = bandPass(source, rate, 2000, 2, 1);

    it(`reads the same noise through a band-pass at 1 kHz and at 2 kHz as +12 at ${rate}`, () => {
      expect(Math.abs(readBandShiftSemitones(stereo(gentleA, rate), stereo(gentleB, rate), 0, rate) - 12)).toBeLessThan(1);
    });

    it(`reads the same pair through a steep (8-pole) band-pass as +12 at ${rate}`, () => {
      const a = stereo(bandPass(source, rate, 1000, 2, 4), rate);
      const b = stereo(bandPass(source, rate, 2000, 2, 4), rate);
      expect(Math.abs(readBandShiftSemitones(a, b, 0, rate) - 12)).toBeLessThan(1);
    });

    it(`reads the same noise through a band-pass at 1 kHz and at 1.06 kHz as about +1 at ${rate}`, () => {
      const b = stereo(bandPass(source, rate, 1060, 2, 1), rate);
      expect(Math.abs(readBandShiftSemitones(stereo(gentleA, rate), b, 0, rate) - 12 * Math.log2(1.06))).toBeLessThan(0.25);
    });

    it(`is why the bands exist: aligning the raw spectra reads the gently filtered pair as 0 at ${rate}`, () => {
      expect(rawSpectrumShiftSemitones(gentleA, gentleB, rate)).toBe(0);
    });
  }
});
