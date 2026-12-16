import { describe, expect, it } from "vitest";
import {
  fmt,
  judge,
  judgeBitIdentical,
  judgeLevelChange,
  judgeRenderEqual,
  judgeRendersDiffer,
  LevelFloorError,
  reported,
  requireLevel,
  within,
  type AesContext
} from "./audioEffectSemanticsJudges";

const RATE = 48000;

describe("fmt", () => {
  it("spells out NaN and the infinities, two decimals otherwise", () => {
    expect(fmt(Number.NaN)).toBe("NaN");
    expect(fmt(Number.NEGATIVE_INFINITY)).toBe("−inf");
    expect(fmt(Number.POSITIVE_INFINITY)).toBe("+inf");
    expect(fmt(-6.354)).toBe("-6.35");
  });
});
const sine = (amp: number, seconds = 3, hz = 1000): Float32Array => {
  const out = new Float32Array(RATE * seconds);
  for (let i = 0; i < out.length; i++) out[i] = amp * Math.sin((2 * Math.PI * hz * i) / RATE);
  return out;
};
const scale = (a: Float32Array, k: number): Float32Array => a.map(v => v * k);
const ctx = { rate: RATE, bpm: 120, input: [sine(0.5), sine(0.5)] } as AesContext;
const ref = (): Float32Array[] => [sine(0.5), sine(0.5)];
const silent = (): Float32Array[] => [new Float32Array(RATE * 3), new Float32Array(RATE * 3)];

describe("tagging and helpers", () => {
  it("tags a judge with its kind", () => {
    expect(judgeBitIdentical.kind).toBe("sample-exact");
    expect(judge("custom", () => ({ status: "reported", figure: "", values: {} })).kind).toBe("custom");
    expect(judgeLevelChange(-6, 0.1).kind).toBe("level");
  });
  it("within and requireLevel", () => {
    expect(within(1.05, 1, 0.1)).toBe("as-claimed");
    expect(within(1.2, 1, 0.1)).toBe("differs");
    expect(() => requireLevel(new Float32Array(10), 0, 10, "x")).toThrow(LevelFloorError);
    expect(() => requireLevel(sine(0.5, 1), 0, 100, "x")).not.toThrow();
  });
});

describe("judgeBitIdentical", () => {
  it("passes equal arrays", () => {
    expect(judgeBitIdentical(ref(), [ref()], ctx).status).toBe("as-claimed");
  });
  it("reports the first differing frame on a one-ulp change", () => {
    const r = ref();
    r[1][1234] = Math.fround(r[1][1234] * (1 + 2 ** -23));
    const verdict = judgeBitIdentical(ref(), [r], ctx);
    expect(verdict.status).toBe("differs");
    expect(verdict.values.firstDiffFrame).toBe(1234);
  });
  it("throws on a silent reference", () => {
    expect(() => judgeBitIdentical(silent(), [silent()], ctx)).toThrow(LevelFloorError);
  });
});

describe("judgeLevelChange", () => {
  const judgeIt = judgeLevelChange(-6, 0.1);
  it("accepts 0.5x and rejects 0.6x", () => {
    expect(judgeIt(ref(), [ref().map(c => scale(c, 0.5))], ctx).status).toBe("as-claimed");
    expect(judgeIt(ref(), [ref().map(c => scale(c, 0.6))], ctx).status).toBe("differs");
  });
  it("judges the worse channel", () => {
    const r = ref();
    const out = [scale(r[0], 0.5), scale(r[1], 0.6)];
    const verdict = judgeIt(ref(), [out], ctx);
    expect(verdict.status).toBe("differs");
    expect(verdict.values.changeDb).toBeCloseTo(-4.44, 1);
  });
  it("throws when the render is silent, naming render and channel", () => {
    expect(() => judgeIt(ref(), [silent()], ctx)).toThrow(/render 0, channel 0 peaks at −inf dBFS/);
    expect(() => judgeIt(silent(), [ref()], ctx)).toThrow(/reference, channel 0/);
  });
  it("reads a tone and needs hz for it", () => {
    const tone = judgeLevelChange(-6, 0.1, "tone", 1000);
    expect(tone(ref(), [ref().map(c => scale(c, 0.5))], ctx).status).toBe("as-claimed");
    expect(() => judgeLevelChange(-6, 0.1, "tone")).toThrow(/hz/);
  });
  it("takes another window", () => {
    const loud = ref();
    const r = ref().map(c => scale(c, 0.5));
    for (const c of r) c.fill(0, 0, RATE); // silent first second only
    const verdict = judgeLevelChange(-6, 0.1, "peak", undefined, { fromSeconds: 1.5, toSeconds: 2.5 })(loud, [r], ctx);
    expect(verdict.status).toBe("as-claimed");
  });
  it("throws on a render with fewer channels than the reference, which would otherwise pass on what it has", () => {
    const half = [scale(ref()[0], 0.5)];
    expect(() => judgeIt(ref(), [half], ctx)).toThrow(/render 0 has 1 channel\(s\), the reference 2/);
  });
});

describe("judgeRenderEqual / judgeRendersDiffer", () => {
  it("mirror each other", () => {
    const a = ref();
    const b = ref();
    const c = ref().map(ch => scale(ch, 0.9));
    expect(judgeRenderEqual([0, 1])(a, [a, b], ctx).status).toBe("as-claimed");
    expect(judgeRendersDiffer([0, 1])(a, [a, b], ctx).status).toBe("differs");
    expect(judgeRenderEqual([0, 1])(a, [a, c], ctx).status).toBe("differs");
    expect(judgeRendersDiffer([0, 1])(a, [a, c], ctx).status).toBe("as-claimed");
  });
  it("throws on a silent render", () => {
    expect(() => judgeRenderEqual([0, 1])(ref(), [silent(), silent()], ctx)).toThrow(LevelFloorError);
    expect(() => judgeRendersDiffer([0, 1])(ref(), [ref(), silent()], ctx)).toThrow(LevelFloorError);
  });
});

describe("reported", () => {
  it("only ever returns reported, and keeps the floor", () => {
    const j = reported(() => ({ figure: "12.00 ms", values: { ms: 12 } }));
    expect(j.kind).toBe("reported");
    expect(j(ref(), [ref()], ctx)).toEqual({ status: "reported", figure: "12.00 ms", values: { ms: 12 } });
    expect(() => j(silent(), [ref()], ctx)).toThrow(LevelFloorError);
  });
  it("throws on a render whose channel count differs from the reference", () => {
    const j = reported(() => ({ figure: "", values: {} }));
    expect(() => j(ref(), [ref(), [ref()[0]]], ctx)).toThrow(/render 1 has 1 channel\(s\), the reference 2/);
  });
});
