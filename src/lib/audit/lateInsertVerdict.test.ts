import { describe, expect, it } from "vitest";
import { classifyLateInsert } from "./lateInsertVerdict";

describe("classifyLateInsert", () => {
  it("a sounding base reads heard or not-heard", () => {
    expect(classifyLateInsert(-15, true, true, true)).toBe("heard");
    expect(classifyLateInsert(-15, true, false, true)).toBe("not-heard");
    expect(classifyLateInsert(-15, false, true, true)).toBe("not-heard");
  });
  it("a dead tap is inconclusive, not the defect", () => {
    expect(classifyLateInsert(Number.NaN, false, false, false)).toBe("inconclusive");
    expect(classifyLateInsert(-Infinity, false, false, false)).toBe("inconclusive");
    expect(classifyLateInsert(-80, false, false, false)).toBe("inconclusive");
    expect(classifyLateInsert(-80, true, true, true)).toBe("inconclusive");
  });
});
