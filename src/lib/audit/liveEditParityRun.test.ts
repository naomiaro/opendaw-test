import { describe, expect, it } from "vitest";
import { UUID } from "@opendaw/lib-std";
import type { Project } from "@opendaw/studio-core";
import {
  assertSchedule, createWorkletBudget, editGuard, masterArrival, uuidCounter, workerSteps, type TimedEdit,
} from "./liveEditParityRun";

const project = {} as Project;
const edit = (quantum: number, apply: () => void = () => {}): TimedEdit => ({ quantum, apply });

describe("assertSchedule", () => {
  it("accepts edits on consecutive quanta inside the edit span", () => {
    expect(() => assertSchedule([edit(375), edit(376), edit(750)])).not.toThrow();
  });
  it.each([
    ["two edits in one quantum", [375, 375]],
    ["edits out of order", [376, 375]],
    ["an edit before the first quantum", [374]],
    ["an edit past the last quantum", [751]],
    ["a fraction", [375.5]],
    ["no edit", []],
  ])("refuses %s", (_name, quanta) => {
    expect(() => assertSchedule(quanta.map((quantum) => edit(quantum)))).toThrow();
  });
});

describe("uuidCounter", () => {
  const take = (n: number) => Array.from({ length: n }, () => UUID.toString(UUID.generate()));
  it("never repeats a uuid across calls", () => {
    const counter = uuidCounter(1000);
    const all = [...counter.during(() => take(3)), ...counter.during(() => take(3))];
    expect(new Set(all).size).toBe(6);
  });
  it("gives the same uuids from the same start", () => {
    expect(uuidCounter(1000).during(() => take(3))).toEqual(uuidCounter(1000).during(() => take(3)));
  });
  it("gives uuids that sort in creation order", () => {
    const all = uuidCounter(254).during(() => take(4));
    expect([...all].sort()).toEqual(all);
  });
  it("puts the generator back, also after a throw", () => {
    const original = UUID.generate;
    const counter = uuidCounter(1);
    counter.during(() => { expect(UUID.generate).not.toBe(original); });
    expect(UUID.generate).toBe(original);
    expect(() => counter.during(() => { throw new Error("no"); })).toThrow("no");
    expect(UUID.generate).toBe(original);
  });
});

describe("editGuard", () => {
  it("names the edit that threw and skips the ones after it", () => {
    const ran: number[] = [];
    const guard = editGuard([edit(375, () => ran.push(0)), edit(376, () => { throw new Error("no such box"); }), edit(377, () => ran.push(2))]);
    [0, 1, 2].forEach((index) => guard.run(index, project));
    expect(ran).toEqual([0]);
    expect(guard.failure()?.message).toBe("edit 1 at quantum 376: no such box");
  });
  it("reports no failure when every edit ran", () => {
    const guard = editGuard([edit(375)]);
    guard.run(0, project);
    expect(guard.failure()).toBeNull();
  });
});

describe("workerSteps", () => {
  it("jumps at the live engine's frame once the latency is dropped", () => {
    expect(workerSteps(0)).toEqual([1875 * 128, 750 * 128]);
    expect(workerSteps(240)).toEqual([1875 * 128 - 240, 750 * 128]);
  });
  it("refuses a latency that is not a whole number of frames", () => {
    expect(() => workerSteps(0.5)).toThrow();
    expect(() => workerSteps(-1)).toThrow();
  });
});

describe("masterArrival", () => {
  it("reads the arrival at the master sum", () => {
    expect(masterArrival([{ label: "strip", arrival: 9 }, { label: "master-sum", arrival: 240 }])).toBe(240);
  });
  it("throws without a master sum", () => {
    expect(() => masterArrival([{ label: "strip", arrival: 9 }])).toThrow("master-sum");
  });
});

describe("createWorkletBudget", () => {
  it("throws by name once the limit is spent", () => {
    const budget = createWorkletBudget(2);
    budget.spend();
    budget.spend();
    expect(budget.spent()).toBe(2);
    expect(() => budget.spend()).toThrow("2 worklet renders");
  });
  it("keeps the renders the rows still need before it grants extra ones", () => {
    const budget = createWorkletBudget(10);
    expect(budget.allows(2, 8)).toBe(true);
    expect(budget.allows(2, 9)).toBe(false);
    budget.spend();
    expect(budget.allows(2, 8)).toBe(false);
  });
});
