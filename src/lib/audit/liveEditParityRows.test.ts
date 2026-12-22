import { describe, expect, it, vi } from "vitest";
import { JUMP_SETTLE_SECONDS } from "./liveEditParity";
import { END_QUANTUM, JUMP_QUANTUM, QUANTUM, WORKLET_RENDER_LIMIT } from "./liveEditParityRun";
import { bindEdits, GATE_ROWS, PARITY_ROWS, resolveRows, stepsToCheck } from "./liveEditParityRows";
import { AHEAD_PULSE, pulseAt, REGION_SPLIT, SOUNDING_PULSE } from "./liveEditParityRows/base";

// studio-core's index extends AudioWorkletNode, which Node lacks: the factories come from their own file (hoisted above the imports)
vi.mock("@opendaw/studio-core", async () => ({
  EffectFactories: (await import("../../../node_modules/@opendaw/studio-core/dist/EffectFactories.js")).EffectFactories,
}));

const RATES = [48_000, 44_100];
const JUDGED = PARITY_ROWS.filter(({ family }) => family !== "control");

describe("the rows", () => {
  it("have unique ids and a reason for every settle time and tolerance", () => {
    expect(new Set(PARITY_ROWS.map(({ id }) => id)).size).toBe(PARITY_ROWS.length);
    for (const { id, policy } of PARITY_ROWS) {
      expect(policy.reason, id).not.toBe("");
      if (policy.tolerance !== undefined) expect(policy.tolerance.reason, id).not.toBe("");
    }
  });
  it("name an audible twin that exists for every inaudible edit", () => {
    for (const { id, policy } of PARITY_ROWS) {
      if (policy.inaudibleTwin === undefined) continue;
      const twin = PARITY_ROWS.find((row) => row.id === policy.inaudibleTwin);
      expect(twin, id).toBeDefined();
      expect(twin?.policy.inaudibleTwin, id).toBeUndefined();
    }
  });
  it.each(RATES)("leave at least one second to compare on both sides of the jump at %i Hz", (rate) => {
    for (const { id, edits, policy } of PARITY_ROWS) {
      const lastEdit = Math.max(...edits.map(({ quantum }) => quantum));
      const running = (JUMP_QUANTUM - lastEdit) * QUANTUM / rate - policy.settleSeconds;
      if (policy.runningOn !== "skip") expect(running, id).toBeGreaterThanOrEqual(1);
      expect((END_QUANTUM - JUMP_QUANTUM) * QUANTUM / rate - (policy.jumpSettleSeconds ?? JUMP_SETTLE_SECONDS), id).toBeGreaterThanOrEqual(1);
    }
  });
  it("have schedules the runner accepts", () => {
    for (const row of PARITY_ROWS) expect(() => bindEdits(row, {} as never), row.id).not.toThrow();
  });
  it("fit one page load with the two extra renders each known finding takes, and those of three new ones", () => {
    const known = PARITY_ROWS.filter(({ knownFinding }) => knownFinding !== undefined).length;
    expect(PARITY_ROWS.length + GATE_ROWS + 2 * (known + 3)).toBeLessThanOrEqual(WORKLET_RENDER_LIMIT);
  });
});

describe("the sequences", () => {
  const sequences = PARITY_ROWS.filter(({ family }) => family === "sequences");
  it("are ten, of several edits each", () => {
    expect(sequences.length).toBe(10);
    for (const { id, edits } of sequences) expect(edits.length, id).toBeGreaterThan(1);
  });
  it("check every step for a change in the sound but the quiet ones, which say why", () => {
    for (const row of sequences) {
      const quiet = Object.entries(row.quietSteps ?? {});
      for (const [step, reason] of quiet) {
        expect(Number(step), row.id).toBeLessThan(row.edits.length);
        expect(reason, row.id).not.toBe("");
      }
      if (row.checkedSteps === undefined) expect(stepsToCheck(row).length, row.id).toBe(row.edits.length - quiet.length);
      else expect(row.checkedSteps, row.id).toContain(row.edits.length - 1);
    }
  });
});

describe("the song positions", () => {
  it.each(RATES)("hold at the first edit at %i Hz", (rate) => {
    const playhead = pulseAt(375, rate);
    expect(SOUNDING_PULSE).toBeLessThan(playhead);
    expect(AHEAD_PULSE).toBeGreaterThan(pulseAt(750, rate));
    expect(AHEAD_PULSE).toBeLessThan(pulseAt(JUMP_QUANTUM, rate));
    expect(REGION_SPLIT).toBeGreaterThan(3840);
    expect(REGION_SPLIT).toBeLessThan(3840 + pulseAt(END_QUANTUM - JUMP_QUANTUM, rate));
  });
});

describe("resolveRows", () => {
  it("gives every row without a filter", () => {
    expect(resolveRows(null, null)).toEqual(PARITY_ROWS);
  });
  it("keeps the controls under a filter", () => {
    const controls = PARITY_ROWS.filter(({ family }) => family === "control").map(({ id }) => id);
    expect(controls.length).toBeGreaterThanOrEqual(5);
    expect(resolveRows("mixer-volume", null).map(({ id }) => id)).toEqual([...controls, "mixer-volume"]);
    expect(resolveRows(null, "mixer").length).toBe(controls.length + JUDGED.filter(({ family }) => family === "mixer").length);
  });
  it("refuses an unknown filter", () => {
    expect(() => resolveRows("nope", null)).toThrow("unknown row 'nope'");
    expect(() => resolveRows(null, "nope")).toThrow("unknown family 'nope'");
    expect(() => resolveRows("mixer-volume", "effects")).toThrow("nothing");
  });
});
