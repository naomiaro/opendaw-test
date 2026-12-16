import { describe, expect, it } from "vitest";
import { MR_ROWS, MR_SCRIPTS, MR_SIGNALS, resolveRows, type MrRow } from "./mixerRoutingRows";
import { msToFrames } from "./mixerRoutingSignals";

const renderRows = MR_ROWS.filter((row): row is MrRow => row.kind === "render");

describe("the row table", () => {
  it("has unique ids", () => {
    const ids = MR_ROWS.map((row) => row.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
  it("holds the gate rows", () => {
    expect(MR_ROWS.map((row) => row.id)).toEqual(expect.arrayContaining(["level-check", "latency-script-delays", "pdc-unit-to-bus-80"]));
  });
  it("expects differs from every control, as-claimed from every manual row, as-source from every source row", () => {
    for (const row of MR_ROWS) {
      const expected = row.family === "control" ? "differs" : row.authority === "manual" ? "as-claimed" : "as-source";
      expect(`${row.id}: ${row.expected}`).toBe(`${row.id}: ${expected}`);
    }
  });
  it("latency-script-delays proves the rig: family pdc, a source row", () => {
    const row = MR_ROWS.find((candidate) => candidate.id === "latency-script-delays");
    expect([row?.family, row?.authority, row?.expected]).toEqual(["pdc", "source", "as-source"]);
  });
  it("names only scripts the rig compiles", () => {
    for (const row of renderRows) {
      for (const render of row.renders) {
        for (const device of render.scene.devices ?? []) {
          if (device.kind === "latency") expect(MR_SCRIPTS.has(device.script), `${row.id}: ${device.script}`).toBe(true);
        }
      }
    }
  });
  it("names only known signals, each exactly as long as its row's render", () => {
    for (const row of renderRows) {
      for (const render of row.renders) {
        for (const key of Object.values(render.scene.regions)) {
          if (key === undefined) continue;
          const signal = MR_SIGNALS.get(key);
          expect(signal, `${row.id}: ${key}`).toBeDefined();
          expect(signal?.seconds, `${row.id}: ${key}`).toBe(row.seconds);
        }
      }
    }
  });
  it("renders at least once per render row", () => {
    for (const row of renderRows) expect(row.renders.length, row.id).toBeGreaterThan(0);
  });
});

describe("resolveRows", () => {
  it("resolves all rows, one row, one family, and both together", () => {
    expect(resolveRows(null, null)).toBe(MR_ROWS);
    expect(resolveRows("all", "all")).toBe(MR_ROWS);
    expect(resolveRows("pdc-unit-to-bus-80", null).map((row) => row.id)).toEqual(["pdc-unit-to-bus-80"]);
    expect(resolveRows(null, "pdc").every((row) => row.family === "pdc")).toBe(true);
    expect(resolveRows("latency-script-delays", "pdc").map((row) => row.id)).toEqual(["latency-script-delays"]);
  });
  it("throws on an unknown row or family, and on a pair that selects nothing", () => {
    expect(() => resolveRows("nope", null)).toThrow(/unknown row 'nope'; valid: all, /);
    expect(() => resolveRows(null, "nope")).toThrow(/unknown family 'nope'; valid: all, /);
    expect(() => resolveRows("level-check", "pdc")).toThrow(/select nothing/);
  });
});

/** Stereo render frames with an impulse per channel at the given frames */
const impulses = (length: number, leftAt: number, rightAt: number, amp = 0.5): Float32Array[] => {
  const left = new Float32Array(length);
  const right = new Float32Array(length);
  left[leftAt] = amp;
  right[rightAt] = amp;
  return [left, right];
};

describe("the gate rows' judges", () => {
  const rate = 48000;
  const row = (id: string): MrRow => {
    const found = renderRows.find((candidate) => candidate.id === id);
    if (found === undefined) throw new Error(`no render row ${id}`);
    return found;
  };
  const ctx = { rate, inputs: new Map() };
  it("latency-script-delays holds at 50 ms on the latent side and differs at alignment", () => {
    const judge = row("latency-script-delays").judge;
    const length = rate * row("latency-script-delays").seconds;
    expect(judge([impulses(length, 12000, 12000 + msToFrames(50, rate))], ctx).status).toBe("as-source");
    expect(judge([impulses(length, 12000, 12000)], ctx).status).toBe("differs");
  });
  it("pdc-unit-to-bus-80 holds at alignment and differs at 80 ms late", () => {
    const judge = row("pdc-unit-to-bus-80").judge;
    const length = rate * row("pdc-unit-to-bus-80").seconds;
    expect(judge([impulses(length, 12000, 12000)], ctx).status).toBe("as-claimed");
    expect(judge([impulses(length, 12000, 12000 + msToFrames(80, rate))], ctx).status).toBe("differs");
  });
  it("latency rows refuse a silent side instead of reading a lag", () => {
    const length = rate * row("pdc-unit-to-bus-80").seconds;
    expect(() => row("pdc-unit-to-bus-80").judge([[new Float32Array(length), impulses(length, 0, 12000)[1]]], ctx)).toThrow(/floor/);
  });
  it("level-check holds between −20 and −1 dBFS on both channels", () => {
    const judge = row("level-check").judge;
    const length = rate * row("level-check").seconds;
    expect(judge([impulses(length, 100, 100, 0.5)], ctx).status).toBe("as-source");
    expect(judge([impulses(length, 100, 100, 0.99)], ctx).status).toBe("differs");
    expect(judge([impulses(length, 100, 100, 0.05)], ctx).status).toBe("differs");
  });
});
