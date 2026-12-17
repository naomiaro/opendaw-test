import { describe, expect, it } from "vitest";
import { PROBE_KINDS, PROBE_PARAM, probeScript, type ProbeKind } from "./modulationProbeScripts";

type Probe = {
  paramChanged(label: string, value: number): void;
  process(io: { src: Float32Array[]; out: Float32Array[] }, block: { s0: number; s1: number }): void;
};

function evaluate(kind: ProbeKind): Probe {
  const Processor = new Function("sampleRate", `${probeScript(kind)}\nreturn Processor`)(48000) as new () => Probe;
  return new Processor();
}

function render(probe: Probe, frames: number): Float32Array[] {
  const out = [new Float32Array(frames).fill(-9), new Float32Array(frames).fill(-9)];
  const src = [new Float32Array(frames), new Float32Array(frames)];
  probe.process({ src, out }, { s0: 0, s1: frames });
  return out;
}

const DECLARATIONS: Record<ProbeKind, string> = {
  linear: "// @param p 0.5",
  int: "// @param p 0 0 7 int",
  bool: "// @param p false",
  exp: "// @param p 100 10 1000 exp",
};
const DEFAULTS: Record<ProbeKind, number> = { linear: 0.5, int: 0, bool: 0, exp: 100 };

describe("probeScript", () => {
  it("names the parameter p and lists four kinds", () => {
    expect(PROBE_PARAM).toBe("p");
    expect([...PROBE_KINDS]).toEqual(["linear", "int", "bool", "exp"]);
  });
  for (const kind of ["linear", "int", "bool", "exp"] as const) {
    it(`${kind}: declares its parameter`, () => {
      expect(probeScript(kind).split("\n")).toContain(DECLARATIONS[kind]);
    });
    it(`${kind}: outputs the declared default before any change`, () => {
      const [l, r] = render(evaluate(kind), 128);
      expect(Array.from(l).every((v) => v === Math.fround(DEFAULTS[kind]))).toBe(true);
      expect(Array.from(r).every((v) => v === Math.fround(DEFAULTS[kind]))).toBe(true);
    });
  }
  it("writes a changed value to both channels over s0..s1 only", () => {
    const probe = evaluate("linear");
    probe.paramChanged("p", 0.3);
    const out = [new Float32Array(200).fill(-9), new Float32Array(200).fill(-9)];
    probe.process({ src: [new Float32Array(200), new Float32Array(200)], out }, { s0: 0, s1: 128 });
    for (const ch of out) {
      for (let i = 0; i < 128; i++) expect(ch[i]).toBe(Math.fround(0.3));
      expect(ch[128]).toBe(-9);
    }
  });
  it("holds the value across blocks and ignores other labels", () => {
    const probe = evaluate("int");
    probe.paramChanged("p", 5);
    probe.paramChanged("other", 99);
    expect(render(probe, 16)[0][15]).toBe(5);
    expect(render(probe, 16)[1][0]).toBe(5);
  });
  it("keeps the exp range inside the bridge's +-1000 guard", () => {
    const [, min, max] = probeScript("exp").match(/\/\/ @param p \S+ (\S+) (\S+) exp/)!;
    expect(Math.abs(Number(min))).toBeLessThanOrEqual(1000);
    expect(Math.abs(Number(max))).toBeLessThanOrEqual(1000);
  });
});
