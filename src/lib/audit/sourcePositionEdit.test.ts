import { describe, expect, it } from "vitest";
import { judgeRow, judgeRun, readSourceSeconds, sweepSample, type RowReading } from "./sourcePositionEdit";

const RATE = 48_000;

describe("readSourceSeconds", () => {
  it("reads where in the sweep the sound is, at any level and rate", () => {
    const [sweep] = sweepSample(RATE);
    for (const seconds of [0.3, 1, 2.5, 3.7]) expect(readSourceSeconds(sweep, seconds, RATE)).toBeCloseTo(seconds, 2);
    expect(readSourceSeconds(sweep.map((x) => x * 0.01), 1.5, RATE)).toBeCloseTo(1.5, 2);
    const faster = Float32Array.from({ length: 2 * RATE }, (_, i) => {
      const at = i * 1.25;
      const base = Math.floor(at);
      return sweep[base] + (sweep[base + 1] - sweep[base]) * (at - base);
    });
    expect(readSourceSeconds(faster, 1, RATE, 1.25)).toBeCloseTo(1.25, 2);
  });
  it("reads nothing off silence", () => {
    expect(readSourceSeconds(new Float32Array(RATE), 0.5, RATE)).toBeNull();
  });
});

const shifted = { before: (t: number) => t, after: (t: number) => t + 0.6 };
const row = (over: Partial<RowReading> = {}): RowReading => ({
  ...shifted, takeUpSeconds: 0, editAt: 1, untilJump: 5, jumpedBy: 3,
  live: [{ at: 0.8, source: 0.8 }, { at: 1.4, source: 2 }, { at: 2.8, source: 3.4 }, { at: 5.4, source: 3 }],
  fresh: [{ at: 0.8, source: 1.4 }, { at: 1.4, source: 2 }, { at: 2.8, source: 3.4 }, { at: 5.4, source: 3 }],
  ...over,
});
const late = [{ at: 0.8, source: 0.8 }, { at: 1.4, source: 1.4 }, { at: 2.8, source: 2.8 }, { at: 5.4, source: 3 }];

describe("judgeRow", () => {
  it("tells following the edit from reading on from the old place", () => {
    expect(judgeRow(row())).toBe("follows");
    expect(judgeRow(row({ live: late }))).toBe("reads-on");
  });
  it("continues at the new speed when only the speed is taken up", () => {
    const warped = { before: (t: number) => t, after: (t: number) => 1.25 * t };
    const fresh = [{ at: 0.8, source: 1 }, { at: 1.4, source: 1.75 }, { at: 2.8, source: 3.5 }, { at: 5.4, source: 3 }];
    const live = [{ at: 0.8, source: 0.8 }, { at: 1.4, source: 1.5 }, { at: 2.8, source: 3.25 }, { at: 5.4, source: 3 }];
    expect(judgeRow(row({ ...warped, fresh, live }))).toBe("reads-on");
  });
  it("lets a stretcher finish the block it is in at the old speed, and no more", () => {
    const warped = { before: (t: number) => t, after: (t: number) => 1.25 * t, takeUpSeconds: 0.1 };
    const fresh = [{ at: 0.8, source: 1 }, { at: 1.4, source: 1.75 }, { at: 1.8, source: 2.25 }, { at: 5.4, source: 3 }];
    const lateBy = (by: number) => [{ at: 0.8, source: 0.8 }, { at: 1.4, source: 1.5 - by }, { at: 1.8, source: 2 - by }, { at: 5.4, source: 3 }];
    expect(judgeRow(row({ ...warped, fresh, live: lateBy(0.05) }))).toBe("reads-on");
    expect(judgeRow(row({ ...warped, fresh, live: lateBy(0.06) }))).toBe("unreadable");
    expect(judgeRow(row({ ...warped, takeUpSeconds: 0, fresh, live: lateBy(0.05) }))).toBe("unreadable");
  });
  it("calls anything else unreadable: silence, no recovery at the jump, a fresh render off its place", () => {
    expect(judgeRow(row({ live: late.map(({ at }) => ({ at, source: null })) }))).toBe("unreadable");
    expect(judgeRow(row({ live: late.map((r) => (r.at > 5 ? { ...r, source: 2.4 } : r)) }))).toBe("unreadable");
    expect(judgeRow(row({ fresh: late }))).toBe("unreadable");
    expect(judgeRow(row({ live: late.map((r) => (r.at < 1 ? { ...r, source: 1.4 } : r)) }))).toBe("unreadable");
  });
});

describe("judgeRun", () => {
  const run = (suspects: string[], controls: string[]) => judgeRun([
    ...suspects.map((outcome) => ({ outcome, control: false })), ...controls.map((outcome) => ({ outcome, control: true })),
  ] as Parameters<typeof judgeRun>[0]);
  it("needs every control to follow", () => {
    expect(run(["reads-on", "reads-on"], ["follows"])).toBe("BUG PRESENT");
    expect(run(["follows", "reads-on"], ["follows"])).toBe("BUG PRESENT");
    expect(run(["follows", "follows"], ["follows"])).toBe("FIXED");
    expect(run(["reads-on"], ["reads-on"])).toBe("INCONCLUSIVE");
    expect(run(["reads-on", "unreadable"], ["follows"])).toBe("INCONCLUSIVE");
    expect(run(["follows"], [])).toBe("INCONCLUSIVE");
  });
});
