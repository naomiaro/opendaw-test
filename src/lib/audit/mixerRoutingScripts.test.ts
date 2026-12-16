import { describe, expect, it } from "vitest";
import { delayScript, scriptKey } from "./mixerRoutingScripts";

/** Runs a script's Processor in plain Node with the worklet's `sampleRate` global, block by block */
function runScript(source: string, rate: number, input: Float32Array, blockSizes: readonly number[]): Float32Array[] {
  const Processor = new Function("sampleRate", `${source}\nreturn Processor`)(rate) as new () => {
    process(io: { src: Float32Array[]; out: Float32Array[] }, block: { s0: number; s1: number }): void;
  };
  const processor = new Processor();
  const out = [new Float32Array(input.length), new Float32Array(input.length)];
  const src = [input, input.map((v) => -v)];
  let at = 0;
  for (const size of blockSizes) {
    processor.process({ src, out }, { s0: at, s1: Math.min(at + size, input.length) });
    at += size;
    if (at >= input.length) break;
  }
  return out;
}

describe("delayScript", () => {
  it("declares its latency on the first line", () => {
    expect(delayScript(150, 150).split("\n")[0]).toBe("// @latency 150");
  });
  it("declares nothing when asked not to", () => {
    expect(delayScript(50, null)).not.toMatch(/@latency/);
  });
  it("keys a script by its delay and its declaration", () => {
    expect(scriptKey(50, null)).toBe("delay-50-declare-none");
    expect(scriptKey(80, 80)).toBe("delay-80-declare-80");
  });
  it("delays both channels by round(ms × rate / 1000) frames across uneven blocks", () => {
    const rate = 44100;
    const frames = Math.round((50 * rate) / 1000); // 2205
    const input = new Float32Array(6000);
    input[10] = 0.5;
    input[3000] = 0.25;
    const [left, right] = runScript(delayScript(50, null), rate, input, [128, 3, 0, 1000, 128, 4741]);
    expect(left[10 + frames]).toBe(0.5);
    expect(left[3000 + frames]).toBe(0.25);
    expect(right[10 + frames]).toBe(-0.5);
    expect(left.reduce((n, v) => n + (v !== 0 ? 1 : 0), 0)).toBe(2);
  });
  it("refuses a delay that is not a positive number of milliseconds", () => {
    expect(() => delayScript(0, null)).toThrow(/positive/);
  });
});
