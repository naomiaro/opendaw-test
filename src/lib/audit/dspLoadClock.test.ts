import { describe, expect, it } from "vitest";
import {
  blockMatchesStaleSlot, blockStats, fileSlotRead, isNormal, judge, judgeProbe, lingerMs, windowKind,
  type ArmKind, type ArmResult, type ClockSeen, type ProbeReading,
} from "./dspLoadClock";

const BUDGET = 2.5;
const WALL = 1000; // 400 blocks
const normal = blockStats(Array(400).fill(0.3), WALL, BUDGET);
const jumped = blockStats([...Array(300).fill(0.3), ...Array(20).fill(2800)], WALL, BUDGET);
const overloaded = blockStats(Array(250).fill(3.9), WALL, BUDGET);
const arm = (kind: ArmKind, after = normal, rest: Partial<ArmResult> = {}): ArmResult =>
  ({ arm: kind, before: normal, after, recovery: normal, overloadCalls: 0, ...rest });
const controls = [arm("left-on"), arm("overload", overloaded, { overloadCalls: 1 }), arm("toggle-leased")];

describe("blockStats", () => {
  it("counts the longest run in order, not the total", () => {
    const stats = blockStats([3, 3, 1, 3, 3, 3, 1], WALL, BUDGET);
    expect([stats.overBudget, stats.longestRun]).toEqual([5, 3]);
  });
  it("separates a real overload from a clock jump", () => {
    expect(overloaded.longestRun).toBe(250);
    expect(windowKind(overloaded)).toBe("clean");
    expect(windowKind(jumped)).toBe("impossible");
    expect(isNormal(overloaded)).toBe(false);
  });
  it("an empty window is unclear, never clean", () => expect(windowKind(blockStats([], WALL, BUDGET))).toBe("unclear"));
});

describe("slot clocks", () => {
  it("names two writers and measures how long the old one lingers", () => {
    const clocks: ClockSeen[] = [];
    fileSlotRead(clocks, 500, 1000);
    fileSlotRead(clocks, 0, 1100);
    fileSlotRead(clocks, 5, 1200);
    fileSlotRead(clocks, 2000.4, 2500);
    fileSlotRead(clocks, 1405, 2600);
    expect(clocks).toHaveLength(2);
    expect(lingerMs(clocks, 1100)).toBe(1400);
    expect(lingerMs(clocks, 900)).toBeNull();
  });
});

describe("judge", () => {
  it("BUG PRESENT on the whole signature", () =>
    expect(judge([...controls, arm("toggle", jumped), arm("engine-gap")]).verdict).toBe("BUG PRESENT"));
  it("not without the recovery", () =>
    expect(judge([...controls, arm("toggle", jumped, { recovery: jumped }), arm("engine-gap")]).verdict).toBe("INCONCLUSIVE"));
  it("FIXED only when every restart is clean", () => {
    expect(judge([...controls, arm("toggle"), arm("engine-gap")]).verdict).toBe("FIXED");
    expect(judge([...controls, arm("toggle"), arm("engine-gap", blockStats([], WALL, BUDGET))]).verdict).toBe("INCONCLUSIVE");
  });
  it("not FIXED on a handful of blocks, nor with blocks still over budget", () => {
    const few = blockStats([0.3], WALL, BUDGET);
    const stillWrong = blockStats([...Array(380).fill(0.3), ...Array(9).fill(90)], WALL, BUDGET);
    expect([windowKind(few), windowKind(stillWrong)]).toEqual(["clean", "clean"]);
    for (const after of [few, stillWrong]) {
      expect(judge([...controls, arm("toggle", after), arm("engine-gap")]).verdict).toBe("INCONCLUSIVE");
    }
  });
  it("expects no blocks for the time the preference was off", () =>
    expect(blockStats(Array(400).fill(0.3), WALL * 2, BUDGET, WALL).coverage).toBe(1));
  it("INCONCLUSIVE when a control fails or an arm is missing", () => {
    expect(judge([...controls.slice(1), arm("toggle", jumped), arm("engine-gap")]).verdict).toBe("INCONCLUSIVE");
    expect(judge([arm("left-on"), arm("overload"), arm("toggle-leased"), arm("toggle", jumped), arm("engine-gap")]).verdict).toBe("INCONCLUSIVE");
    expect(judge([...controls, arm("toggle", jumped)]).verdict).toBe("INCONCLUSIVE");
  });
});

describe("judgeProbe", () => {
  const reading = (rest: Partial<ProbeReading>): ProbeReading =>
    ({ offMs: 10_000, slotAgeMs: 8000, firstWriteMs: 20, afterMaxMs: 0.2, afterCoverage: 1, ...rest });
  const short = [reading({ offMs: 300, slotAgeMs: 0.01 })];
  it("a block of the slot's age is the stale start", () => {
    expect(blockMatchesStaleSlot(reading({ afterMaxMs: 7990 }))).toBe(true);
    expect(blockMatchesStaleSlot(reading({ afterMaxMs: 1006 }))).toBe(false);
    expect(blockMatchesStaleSlot(reading({ slotAgeMs: 500, afterMaxMs: 500 }))).toBe(false);
  });
  it("reads STALE BLOCK when one long arm matches", () =>
    expect(judgeProbe(short, [reading({}), reading({ afterMaxMs: 8005 })]).verdict).toBe("STALE BLOCK"));
  it("reads STALE SLOT ONLY when the slot is stale and no block matches", () =>
    expect(judgeProbe(short, [reading({}), reading({})]).verdict).toBe("STALE SLOT ONLY"));
  it("reads SLOT FRESH only when no long arm's slot is stale", () => {
    expect(judgeProbe(short, [reading({}), reading({ slotAgeMs: 3 })]).verdict).toBe("STALE SLOT ONLY");
    expect(judgeProbe(short, [reading({ slotAgeMs: null }), reading({ slotAgeMs: 3 })]).verdict).toBe("SLOT FRESH");
    expect(judgeProbe(short, [reading({ slotAgeMs: null })]).verdict).toBe("SLOT FRESH");
  });
  it("refuses a toggle after which the engine measured no blocks", () => {
    const fresh = reading({ slotAgeMs: null });
    expect(judgeProbe(short, [fresh, { ...fresh, afterMaxMs: 0, afterCoverage: 0 }]).verdict).toBe("INCONCLUSIVE");
    expect(judgeProbe([{ ...short[0], afterCoverage: 0 }], [fresh]).verdict).toBe("INCONCLUSIVE");
  });
  it("a paused clock leaves 0 on the short arm too", () =>
    expect(judgeProbe([reading({ offMs: 300, slotAgeMs: null })], [reading({ slotAgeMs: null })]).verdict).toBe("SLOT FRESH"));
  it("refuses a long block the slot's age does not explain, on either arm", () => {
    expect(judgeProbe(short, [reading({ slotAgeMs: null, afterMaxMs: 1006 })]).verdict).toBe("INCONCLUSIVE");
    expect(judgeProbe(short, [reading({ afterMaxMs: 1006 })]).verdict).toBe("INCONCLUSIVE");
    expect(judgeProbe([reading({ slotAgeMs: null, afterMaxMs: 500 })], [reading({ slotAgeMs: null })]).verdict).toBe("INCONCLUSIVE");
  });
  it("refuses when the short control reads stale, or the clock did not come back", () => {
    expect(judgeProbe([reading({ offMs: 300 })], [reading({})]).verdict).toBe("INCONCLUSIVE");
    expect(judgeProbe(short, [reading({ firstWriteMs: null })]).verdict).toBe("INCONCLUSIVE");
    expect(judgeProbe([], [reading({})]).verdict).toBe("INCONCLUSIVE");
  });
});
