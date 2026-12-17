import { describe, expect, it } from "vitest";
import { MOD_FAMILIES, MOD_ROWS, resolveRows } from "./modulationRows";

/** The families whose row modules are registered so far; the all-families assertion arrives with the last of them */
const REGISTERED = ["calibration", "sum", "rate", "transport", "lfo", "steps", "random", "depth", "pdc", "menu"] as const;

describe("the row table", () => {
  it("has unique ids", () => {
    const ids = MOD_ROWS.map((row) => row.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
  it("has at least one row in every registered family", () => {
    for (const family of REGISTERED) expect(MOD_ROWS.some((row) => row.family === family), family).toBe(true);
  });
  it("names only known families, in family order", () => {
    const order = MOD_ROWS.map((row) => MOD_FAMILIES.indexOf(row.family));
    expect(order.every((index) => index >= 0)).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });
  it("expects differs from every control, reported or its authority's status from every other row", () => {
    for (const row of MOD_ROWS) {
      const holds = row.authority === "manual" ? "as-claimed" : "as-source";
      if (row.family === "control") expect(`${row.id}: ${row.expected}`).toBe(`${row.id}: differs`);
      else expect([holds, "reported"], row.id).toContain(row.expected);
    }
  });
  it("starts with the gate rows probe-reference then edge-saw", () => {
    expect(MOD_ROWS.slice(0, 2).map((row) => [row.id, row.gate])).toEqual([["probe-reference", true], ["edge-saw", true]]);
  });
  it("renders at least once per render row, each render naming its probes once", () => {
    for (const row of MOD_ROWS) {
      if (row.kind !== "render") continue;
      expect(row.renders.length, row.id).toBeGreaterThan(0);
      for (const render of row.renders) {
        expect(render.probes.length, row.id).toBeGreaterThan(0);
        expect(new Set(render.probes).size, row.id).toBe(render.probes.length);
      }
    }
  });
});

describe("resolveRows", () => {
  it("resolves all rows, one row, one family, and both together", () => {
    expect(resolveRows(null, null)).toBe(MOD_ROWS);
    expect(resolveRows("all", "all")).toBe(MOD_ROWS);
    expect(resolveRows("edge-saw", null).map((row) => row.id)).toEqual(["edge-saw"]);
    expect(resolveRows(null, "calibration").every((row) => row.family === "calibration")).toBe(true);
    expect(resolveRows("edge-saw", "calibration").map((row) => row.id)).toEqual(["edge-saw"]);
  });
  it("refuses an unknown row, an unknown family, and a family with no rows yet", () => {
    expect(() => resolveRows("nope", null)).toThrow(/unknown row/);
    expect(() => resolveRows(null, "nope")).toThrow(/unknown family/);
    expect(() => resolveRows("edge-saw", "lfo")).toThrow(/select nothing/);
  });
});
