import { describe, expect, it } from "vitest";
import { FADE_SECONDS, judgeFadeIn, resolveFadeRows, sine, SPLIT_SECONDS } from "./fadeInCutRegion";

const RATE = 48000;

/** The sine with a linear fade-in from SPLIT_SECONDS over `fadeSeconds` (0 = no fade). */
function faded(fadeSeconds: number): Float32Array {
  const out = sine(RATE);
  const start = Math.round(SPLIT_SECONDS * RATE);
  const length = Math.round(fadeSeconds * RATE);
  for (let i = 0; i < length; i++) out[start + i] *= i / length;
  return out;
}

describe("judgeFadeIn", () => {
  it("reads a linear one-beat fade as applied", () => {
    const verdict = judgeFadeIn(faded(FADE_SECONDS), RATE);
    expect(verdict.status).toBe("applied");
    expect(verdict.mid).toBeCloseTo(0.5, 1);
  });

  it("reads a steady signal as not applied", () => {
    expect(judgeFadeIn(faded(0), RATE).status).toBe("not-applied");
  });

  it("reads a fade of the wrong length as investigate", () => {
    expect(judgeFadeIn(faded(FADE_SECONDS / 4), RATE).status).toBe("investigate");
  });

  it("reads silence as unreadable", () => {
    expect(judgeFadeIn(new Float32Array(RATE * 4), RATE).status).toBe("unreadable");
  });
});

describe("resolveFadeRows", () => {
  it("rejects an unknown row", () => {
    expect(() => resolveFadeRows("nope")).toThrow(/unknown row/);
  });
});
