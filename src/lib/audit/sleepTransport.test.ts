import { describe, expect, it } from "vitest";
import { judge, type StepId, type StepRead } from "./sleepTransport";

const on = { atOnce: true, settled: true, moved: 900, rms: 0.1, called: null } as const;
const off = { atOnce: false, settled: false, moved: 0, rms: 0, called: null } as const;
const stuck = { ...off, settled: true } as const;
type Values = Omit<StepRead, "step">;
const base: Record<StepId, Values> = {
  playing: on, stop: off, "sleep-while-stopped": off, sleep: stuck,
  "toggle-1": { ...stuck, called: "stop" }, "toggle-2": { ...stuck, called: "stop" }, "toggle-3": { ...stuck, called: "stop" }, "sleep-2": stuck, wake: off, "overload-wake": off,
  play: on, overload: stuck, "play-again": on,
};
const verdictOf = (change: Partial<Record<StepId, Values>> = {}) =>
  judge(new Map(Object.entries({ ...base, ...change }).map(([step, values]) => [step as StepId, { step: step as StepId, ...values }]))).verdict;
const fixed = {
  sleep: off, overload: off, "toggle-1": { ...on, called: "play" }, "toggle-2": { ...off, called: "stop" }, "toggle-3": { ...on, called: "play" },
} as const;

describe("judge", () => {
  it("BUG PRESENT on the whole signature", () => expect(verdictOf()).toBe("BUG PRESENT"));
  it("FIXED when the button plays at once", () => expect(verdictOf(fixed)).toBe("FIXED"));
  it("INCONCLUSIVE when only one of the two ways to sleep is stuck", () => expect(verdictOf({ overload: off })).toBe("INCONCLUSIVE"));
  it("INCONCLUSIVE when a control fails", () => {
    expect(verdictOf({ playing: { ...on, rms: 0 } })).toBe("INCONCLUSIVE");
    expect(verdictOf({ stop: stuck })).toBe("INCONCLUSIVE");
    expect(verdictOf({ play: stuck })).toBe("INCONCLUSIVE");
    expect(verdictOf({ sleep: on })).toBe("INCONCLUSIVE");
  });
  it("throws on a missing step", () => expect(() => judge(new Map())).toThrow(/was not read/));
});
