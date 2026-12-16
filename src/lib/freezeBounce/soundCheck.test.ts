import { describe, expect, it } from "vitest";
import type { LaidOutRecording } from "@/lib/audit/nodeTap";
import { anchorFrame, comparePasses, guardLevel, passPeakDb, QUIET_REFERENCE_DB, TOO_QUIET, readChannels, readComparison, differencePeakDbAfter, soundChangeLine, trimAfterAnchor, type PassComparison } from "./soundCheck";

const RATE = 48000;

/** A deterministic pad: a few sines under a slow envelope that starts at full level, plus seeded noise. */
function pad(length: number): Float32Array {
  const out = new Float32Array(length);
  let seed = 12345;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 0xffffffff - 0.5;
  };
  for (let i = 0; i < length; i++) {
    const t = i / RATE;
    const env = 0.5 * Math.exp(-t * 1.5) + 0.1;
    out[i] =
      env * (Math.sin(2 * Math.PI * 220 * t) + 0.6 * Math.sin(2 * Math.PI * 330 * t) + 0.3 * Math.sin(2 * Math.PI * 551 * t)) * 0.4 +
      0.02 * rand();
  }
  return out;
}

const pass = (samples: Float32Array, missingQuanta = 0): LaidOutRecording => ({ firstFrame: 0, samples, missingQuanta });

const shifted = (source: Float32Array, frames: number): Float32Array => {
  const out = new Float32Array(source.length);
  out.set(source.subarray(0, source.length - frames), frames);
  return out;
};

/** The pad after 500 frames of silence under a 50 ms linear fade-in: its first sound sits well inside the array. */
function softPad(length: number): Float32Array {
  const out = new Float32Array(length);
  const body = pad(length - 500);
  const ramp = 0.05 * RATE;
  for (let i = 0; i < body.length; i++) out[500 + i] = body[i] * Math.min(1, i / ramp);
  return out;
}

/**
 * A candidate that anchors on the same frame as `reference` while the material after the anchor is `lag` frames
 * later (positive) or earlier (negative): the anchor alone does not absorb the shift, so only the lag can.
 */
function lateAfterAnchor(reference: Float32Array, lag: number): Float32Array {
  const anchor = anchorFrame(reference);
  if (anchor === null) throw new Error("silent reference");
  const out = new Float32Array(reference.length);
  for (let i = anchor; i < out.length; i++) {
    const source = i - lag;
    out[i] = source >= 0 && source < reference.length ? reference[source] : 0;
  }
  // a positive lag leaves the anchor frame on the reference's silence: mark it so both anchor there
  if (Math.abs(out[anchor]) <= 0.001) out[anchor] = 0.002;
  return out;
}

/** A pass whose samples throw when read outside [0, length). */
function guarded(samples: Float32Array): Float32Array {
  return new Proxy(samples, {
    get(target, prop) {
      if (typeof prop === "string" && /^-?\d+$/.test(prop)) {
        const index = Number(prop);
        if (index < 0 || index >= target.length) throw new Error(`read outside the pass at ${index}`);
      }
      const value = Reflect.get(target, prop);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

describe("anchorFrame", () => {
  it("finds the first sample that clears the floor", () => {
    const samples = new Float32Array(100);
    samples[40] = 0.0005;
    samples[60] = 0.01;
    expect(anchorFrame(samples)).toBe(60);
  });
  it("is null for silence", () => {
    expect(anchorFrame(new Float32Array(100))).toBeNull();
  });
});

describe("comparePasses", () => {
  const reference = pad(RATE);

  it("reads a pad delayed by 37 frames as offset 0 (the anchor absorbs the delay) with a null residual", () => {
    const result = comparePasses(pass(reference), pass(shifted(reference, 37)), RATE);
    if (result.kind !== "measured") throw new Error(result.reason);
    expect(result.offsetFrames).toBe(0);
    expect(result.residualDb).toBeLessThan(-120);
    expect(result.firstDifferenceMs).toBeNull();
  });

  for (const lag of [5, -5]) {
    it(`reads material ${lag > 0 ? "later" : "earlier"} after a shared anchor as offset ${lag} with a null residual`, () => {
      const soft = softPad(RATE);
      const candidate = lateAfterAnchor(soft, lag);
      expect(anchorFrame(candidate)).toBe(anchorFrame(soft));
      const result = comparePasses(pass(soft), pass(candidate), RATE);
      if (result.kind !== "measured") throw new Error(result.reason);
      expect(result.offsetFrames).toBe(lag);   // bestLag: positive = the candidate arrives later
      expect(result.residualDb).toBeLessThan(-100);
      expect(result.firstDifferenceMs).toBeNull();
    });
  }

  it("finds the window where the candidate departs", () => {
    const changed = Float32Array.from(reference);
    for (let i = 0; i < 0.02 * RATE; i++) changed[i] *= 0.5;
    const result = comparePasses(pass(reference), pass(changed), RATE);
    if (result.kind !== "measured") throw new Error(result.reason);
    expect(result.firstDifferenceMs).toBe(0);
    expect(result.residualDb).toBeGreaterThan(-60);
    const control: PassComparison = { kind: "measured", offsetFrames: 0, residualDb: -150, firstDifferenceMs: null };
    expect(readComparison(result, control)).toBe("differs");
  });

  it("is not measured for a silent candidate", () => {
    const result = comparePasses(pass(reference), pass(new Float32Array(reference.length)), RATE);
    expect(result).toEqual({ kind: "not-measured", reason: expect.stringContaining("silent") });
  });

  it("is not measured when a pass lost quanta, naming the count", () => {
    const result = comparePasses(pass(reference), pass(Float32Array.from(reference), 3), RATE);
    expect(result).toEqual({ kind: "not-measured", reason: expect.stringContaining("3") });
    const withNaN = Float32Array.from(reference);
    withNaN[500] = NaN;
    expect(comparePasses(pass(reference), pass(withNaN), RATE)).toEqual({ kind: "not-measured", reason: expect.stringContaining("undelivered samples") });
  });

  it("is not measured when the shapes do not correlate", () => {
    const other = new Float32Array(reference.length);
    let seed = 7;
    for (let i = 0; i < other.length; i++) {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      other[i] = (seed / 0xffffffff - 0.5) * 0.5;
    }
    const result = comparePasses(pass(reference), pass(other), RATE);
    expect(result).toEqual({ kind: "not-measured", reason: expect.stringContaining("score") });
  });
});

describe("readComparison", () => {
  const measured = (residualDb: number): PassComparison => ({ kind: "measured", offsetFrames: 0, residualDb, firstDifferenceMs: null });
  it("is same as live within the control's floor plus the margin", () => {
    expect(readComparison(measured(-94), measured(-100))).toBe("same as live");
    expect(readComparison(measured(-93), measured(-100))).toBe("differs");
  });
  it("is not measured when either side is", () => {
    const missing: PassComparison = { kind: "not-measured", reason: "silent" };
    expect(readComparison(missing, measured(-100))).toBe("not measured");
    expect(readComparison(measured(-100), missing)).toBe("not measured");
  });
});

describe("readChannels", () => {
  const measured = (residualDb: number): PassComparison => ({ kind: "measured", offsetFrames: 0, residualDb, firstDifferenceMs: null });
  const missing: PassComparison = { kind: "not-measured", reason: "candidate pass is silent" };
  it("reads each channel against its own control", () => {
    expect(readChannels([measured(-140), measured(-100)], [measured(-140), measured(-104)])).toBe("same as live");
    expect(readChannels([measured(-140), measured(-60)], [measured(-140), measured(-140)])).toBe("differs");
  });
  it("is not measured when any channel is", () => {
    expect(readChannels([measured(-60), missing], [measured(-140), measured(-140)])).toBe("not measured");
    expect(readChannels([measured(-140), measured(-140)], [measured(-140), missing])).toBe("not measured");
  });
  it("refuses a channel count mismatch", () => {
    expect(() => readChannels([measured(-140)], [])).toThrow();
  });
});

describe("trimAfterAnchor", () => {
  it("keeps the given frames after the first sound", () => {
    const samples = new Float32Array(100);
    samples.fill(0.5, 10);
    expect(trimAfterAnchor(pass(samples), 50).samples.length).toBe(60);
  });
  it("leaves a silent or short pass as it is", () => {
    expect(trimAfterAnchor(pass(new Float32Array(100)), 50).samples.length).toBe(100);
    const short = new Float32Array(100);
    short.fill(0.5, 80);
    expect(trimAfterAnchor(pass(short), 50).samples.length).toBe(100);
  });
  it("makes two passes stopped at different points equal over the shared stretch", () => {
    const music = pad(8000);
    const a = new Float32Array(9000); a.set(music.subarray(0, 7000), 100);      // stopped early
    const b = new Float32Array(9000); b.set(music.subarray(0, 7600), 300);      // started later, stopped later
    const raw = comparePasses(pass(a), pass(b), RATE);
    const cut = comparePasses(trimAfterAnchor(pass(a), 6500), trimAfterAnchor(pass(b), 6500), RATE);
    expect(raw.kind === "measured" && raw.firstDifferenceMs !== null).toBe(true);
    expect(cut.kind === "measured" && cut.firstDifferenceMs === null).toBe(true);
  });
});

describe("differencePeakDbAfter", () => {
  it("reads how loud the difference is from a time after the first sound", () => {
    const reference = new Float32Array(RATE);
    reference.fill(0.5, 100, 1000);
    reference.fill(0.01, 1000);
    const candidate = new Float32Array(RATE);
    candidate.fill(0.5, 300, 1200);  // the same music 200 frames later, cut where the 0.01 tail starts
    expect(differencePeakDbAfter(pass(reference), pass(candidate), 0, 0, RATE)).toBeCloseTo(-40, 6);
    expect(differencePeakDbAfter(pass(reference), pass(reference), 0, 0, RATE)).toBe(-200);
  });
  for (const lag of [5, -5]) {
    it(`reads identical material ${lag} frames on as the floor at lag ${lag}, loud at the flipped lag, inside both passes`, () => {
      const soft = softPad(RATE);
      const candidate = lateAfterAnchor(soft, lag);
      expect(differencePeakDbAfter(pass(guarded(soft)), pass(guarded(candidate)), lag, 0, RATE)).toBe(-200);
      const flipped = differencePeakDbAfter(pass(guarded(soft)), pass(guarded(candidate)), -lag, 0, RATE);
      expect(flipped).not.toBeNull();
      expect(flipped as number).toBeGreaterThan(-40);
    });
  }
  it("is null for a silent pass or a start past the end", () => {
    const sound = new Float32Array(100).fill(0.5);
    expect(differencePeakDbAfter(pass(new Float32Array(100)), pass(sound), 0, 0, RATE)).toBeNull();
    expect(differencePeakDbAfter(pass(sound), pass(sound), 0, 10_000, RATE)).toBeNull();
  });
});

describe("soundChangeLine", () => {
  const measured = (residualDb: number, firstDifferenceMs: number | null): PassComparison =>
    ({ kind: "measured", offsetFrames: 0, residualDb, firstDifferenceMs });
  it("reads bit-identical only when every channel is at the floor", () => {
    expect(soundChangeLine([measured(-200, null), measured(-200, null)])).toBe("bit-identical");
    expect(soundChangeLine([measured(-200, null), measured(-150, null)])).toBe("differs: residual -200.0 / -150.0 dB");
  });
  it("names the earliest first difference", () => {
    expect(soundChangeLine([measured(-20, 2500), measured(-22, 1250)]))
      .toBe("differs: residual -20.0 / -22.0 dB, first differs 1.25 s after the first sound");
  });
  it("reads not measured with the reason", () => {
    expect(soundChangeLine([measured(-200, null), { kind: "not-measured", reason: "silent pass" }]))
      .toBe("not measured: silent pass");
  });
});

describe("passPeakDb", () => {
  it("reads the loudest sample over every channel, skipping undelivered samples", () => {
    const left = new Float32Array([0.1, -0.25, Number.NaN]);
    const right = new Float32Array([0.05, 0.5, 0]);
    expect(passPeakDb([pass(left), pass(right)])).toBeCloseTo(20 * Math.log10(0.5), 6);
  });

  it("reads silence as the floor", () => {
    expect(passPeakDb([pass(new Float32Array(16))])).toBe(-200);
  });
});

describe("guardLevel", () => {
  it("keeps the reading at and above the floor", () => {
    expect(guardLevel("same as live", QUIET_REFERENCE_DB)).toBe("same as live");
    expect(guardLevel("differs", -6)).toBe("differs");
  });

  it("reads too quiet to judge just under the floor", () => {
    expect(guardLevel("same as live", QUIET_REFERENCE_DB - 0.1)).toBe(TOO_QUIET);
    expect(guardLevel("control", -52)).toBe(TOO_QUIET);
  });

  it("refuses a quiet pair the comparison itself reads as same as live", () => {
    // the pad 50 dB down on both sides: identical, so the comparison agrees, but the level says nothing can be judged
    const quiet = pad(8192).map((v) => v * 0.003);
    const reading = readChannels([comparePasses(pass(quiet), pass(quiet), RATE)], [comparePasses(pass(quiet), pass(quiet), RATE)]);
    expect(reading).toBe("same as live");
    expect(guardLevel(reading, passPeakDb([pass(quiet)]))).toBe(TOO_QUIET);
  });
});
