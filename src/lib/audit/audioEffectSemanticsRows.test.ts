import { describe, expect, it, vi } from "vitest";
import { UUID } from "@opendaw/lib-std";
import { CaptureAudioBox } from "@opendaw/studio-boxes";
import { SchemaParameters } from "@opendaw/studio-adapters";
import { EffectFactories, type Project } from "@opendaw/studio-core";
import { audioEffectHostFixture as bareHostFixture, transact } from "@/lib/testing/boxGraphFixtures";
import { floatField, schemaBoxOf } from "@/lib/deviceFields";
import { stereoProbeSignal } from "./audioEffectSemanticsSignals";
import type { AesContext } from "./audioEffectSemanticsJudges";
import {
  AES_ROWS, BARE_UNIT_IDENTITY, RANGE_ROWS, insertDevice, resolveRows, type AesRangeRow,
} from "./audioEffectSemanticsRows";

// The package index reaches for AudioWorkletNode, which Node does not have: the module under test gets the factories
// from their own file instead (vi.mock is hoisted above the imports)
vi.mock("@opendaw/studio-core", async () => ({
  EffectFactories: (await import("../../../node_modules/@opendaw/studio-core/dist/EffectFactories.js")).EffectFactories,
}));

/** The shared fixture's unit has no capture, which the unit's adapter refuses; the page's Tape unit has one */
function fixture() {
  const fx = bareHostFixture();
  transact(fx.boxGraph, () => fx.unit.capture.refer(CaptureAudioBox.create(fx.boxGraph, UUID.generate())));
  return { ...fx, project: fx.project as unknown as Project };
}

const chainBoxes = (fx: ReturnType<typeof fixture>) => fx.unit.audioEffects.pointerHub.incoming().map(pointer => pointer.box);

const rangeRow = (id: string): AesRangeRow => {
  const row = RANGE_ROWS.find(candidate => candidate.id === id);
  if (row === undefined) throw new Error(`no range row ${id}`);
  return row;
};

/** The row's check on the descriptions of a freshly inserted device of its factory */
const runRange = (row: AesRangeRow) => {
  const fx = fixture();
  const box = insertDevice(fx.project, fx.unit, row.factory, () => {});
  return row.check(SchemaParameters.describe(schemaBoxOf(box)));
};

describe("insertDevice", () => {
  it("puts one Gate on the unit's chain with its settings, in one undo step", () => {
    const fx = fixture();
    expect(chainBoxes(fx)).toHaveLength(0);
    const box = insertDevice(fx.project, fx.unit, EffectFactories.AudioNamed.Gate, gate => {
      floatField(gate, "threshold").setValue(-20);
    });
    const chain = chainBoxes(fx);
    expect(chain).toHaveLength(1);
    expect(chain[0]).toBe(box);
    expect(box.name).toBe("GateDeviceBox");
    expect(floatField(box, "threshold").getValue()).toBe(-20);
    fx.editing.undo();
    expect(chainBoxes(fx), "the insert and the settings were one transaction").toHaveLength(0);
  });

  it("appends at the end of the chain", () => {
    const fx = fixture();
    const first = insertDevice(fx.project, fx.unit, EffectFactories.AudioNamed.Gate, () => {});
    const second = insertDevice(fx.project, fx.unit, EffectFactories.AudioNamed.Crusher, () => {});
    const indexOf = (box: typeof first) => (box as unknown as { index: { getValue(): number } }).index.getValue();
    expect(indexOf(second)).toBeGreaterThan(indexOf(first));
  });
});

describe("the row table", () => {
  it("has unique ids, the identity row first and the range rows after it", () => {
    const ids = AES_ROWS.map(row => row.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(AES_ROWS[0]).toBe(BARE_UNIT_IDENTITY);
    expect(AES_ROWS.slice(1, 1 + RANGE_ROWS.length)).toEqual(RANGE_ROWS);
  });

  it("resolves all rows, one row, one device, and both together", () => {
    expect(resolveRows("all", null)).toBe(AES_ROWS);
    expect(resolveRows(null, null)).toBe(AES_ROWS);
    expect(resolveRows(null, "all")).toBe(AES_ROWS);
    const gate = resolveRows(null, "gate");
    expect(gate.length).toBeGreaterThan(0);
    expect(gate.every(row => row.device === "gate")).toBe(true);
    expect(gate).toEqual(AES_ROWS.filter(row => row.device === "gate"));
    expect(resolveRows("range-gate-threshold", null).map(row => row.id)).toEqual(["range-gate-threshold"]);
    expect(resolveRows("range-gate-threshold", "gate").map(row => row.id)).toEqual(["range-gate-threshold"]);
    expect(resolveRows("range-gate-threshold", "fold")).toEqual([]);
  });

  it("throws on an unknown row or device, naming the valid ones", () => {
    expect(() => resolveRows("no-such-row", null)).toThrow(/range-gate-threshold/);
    expect(() => resolveRows(null, "flanger")).toThrow(/compressor.*waveshaper/s);
  });
});

describe("range rows", () => {
  it("every check reads its installed device without throwing", () => {
    for (const row of RANGE_ROWS) {
      const verdict = runRange(row);
      expect(["as-claimed", "differs", "reported"], row.id).toContain(verdict.status);
      expect(verdict.figure.length, row.id).toBeGreaterThan(0);
    }
  });

  it("reads the known mismatches as not OK, and only those", () => {
    const notOk = RANGE_ROWS.filter(row => runRange(row).status !== row.expected).map(row => row.id);
    expect(notOk.sort()).toEqual([
      "range-delay-dry", "range-delay-wet", "range-fold-oversampling", "range-gate-attack", "range-gate-threshold",
      "range-stereo-tool-volume",
    ]);
  });

  it("Gate threshold: manual −60, schema −80", () => {
    const verdict = runRange(rangeRow("range-gate-threshold"));
    expect(verdict.status).toBe("differs");
    expect(verdict.values).toMatchObject({ manualMin: -60, schemaMin: -80, manualMax: 0, schemaMax: 0 });
  });

  it("Gate attack: manual 50 ms, schema 1000 ms", () => {
    const verdict = runRange(rangeRow("range-gate-attack"));
    expect(verdict.status).toBe("differs");
    expect(verdict.values).toMatchObject({ manualMax: 50, schemaMax: 1000 });
  });

  it("Gate floor: the manual's −∞ matches the mapping's −Infinity exactly", () => {
    const verdict = runRange(rangeRow("range-gate-floor"));
    expect(verdict.status).toBe("as-claimed");
    expect(verdict.values).toMatchObject({ manualMin: -Infinity, schemaMin: -Infinity });
  });

  it("Fold oversampling cannot be read through describe and says so", () => {
    const verdict = runRange(rangeRow("range-fold-oversampling"));
    expect(verdict.status).toBe("reported");
    expect(verdict.figure).toMatch(/not exposed/);
  });

  it("choice rows read their labels: Revamp order, Delay and Tidal fractions", () => {
    for (const id of ["range-revamp-order", "range-delay-fractions", "range-delay-pre-sync", "range-tidal-rate"]) {
      expect(runRange(rangeRow(id)).status, id).toBe("as-claimed");
    }
    expect(runRange(rangeRow("range-tidal-rate")).values).toMatchObject({ manualCount: 17, schemaCount: 17 });
  });

  it("a choice row reads a changed label as differs", () => {
    const row = rangeRow("range-revamp-order");
    const fx = fixture();
    const box = insertDevice(fx.project, fx.unit, row.factory, () => {});
    const descriptions = SchemaParameters.describe(schemaBoxOf(box)).map(description =>
      description.type === "number" && description.field.fieldName === "order"
        ? { ...description, stringMapping: { ...description.stringMapping, x: () => ({ value: "6", unit: "db" }) } }
        : description);
    expect(row.check(descriptions).status).toBe("differs");
  });

  it("a range row whose field is gone throws, so the page records an error", () => {
    expect(() => rangeRow("range-gate-threshold").check([])).toThrow(/threshold/);
  });
});

describe("BARE_UNIT_IDENTITY", () => {
  const RATE = 48_000;
  const input = stereoProbeSignal(BARE_UNIT_IDENTITY.signal.seconds).make(RATE);
  const ctx: AesContext = { rate: RATE, bpm: 120, input };

  it("renders the bare unit and judges against the input", () => {
    expect(BARE_UNIT_IDENTITY.reference).toBeNull();
    expect(BARE_UNIT_IDENTITY.device).toBe("harness");
    expect(BARE_UNIT_IDENTITY.expected).toBe("as-claimed");
    expect(input[0]).not.toEqual(input[1]);
  });

  it("reads a reference equal to the input as as-claimed", () => {
    const reference = input.map(channel => channel.slice());
    expect(BARE_UNIT_IDENTITY.judge(reference, [], ctx).status).toBe("as-claimed");
  });

  it("reads a 1e-5 difference on one channel as differs", () => {
    const reference = input.map(channel => channel.slice());
    reference[1][12_345] += 1e-5;
    const verdict = BARE_UNIT_IDENTITY.judge(reference, [], ctx);
    expect(verdict.status).toBe("differs");
    expect(verdict.values.maxAbs).toBeGreaterThan(9e-6);
  });

  it("reads swapped channels as differs", () => {
    expect(BARE_UNIT_IDENTITY.judge([input[1].slice(), input[0].slice()], [], ctx).status).toBe("differs");
  });

  it("refuses a silent output", () => {
    expect(() => BARE_UNIT_IDENTITY.judge(input.map(channel => new Float32Array(channel.length)), [], ctx)).toThrow(/floor/);
  });
});
