import { SchemaFields } from "@opendaw/lib-box";
import { describe, expect, it, vi } from "vitest";
import { UUID, ValueMapping } from "@opendaw/lib-std";
import { CaptureAudioBox } from "@opendaw/studio-boxes";
import { SchemaParameters } from "@opendaw/studio-adapters";
import { EffectFactories, type Project } from "@opendaw/studio-core";
import { audioEffectHostFixture as bareHostFixture, transact } from "@/lib/testing/boxGraphFixtures";
import { floatField, intField, schemaBoxOf } from "@/lib/deviceFields";
import { stereoProbeSignal } from "./audioEffectSemanticsSignals";
import type { AesContext } from "./audioEffectSemanticsJudges";
import {
  AES_ROWS, BARE_UNIT_IDENTITY, RANGE_ROWS, choicesInDescription, insertDevice, resolveRows, type AesRangeRow,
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

/** A freshly inserted device of the row's factory and its descriptions */
const installed = (row: AesRangeRow) => {
  const fx = fixture();
  const box = schemaBoxOf(insertDevice(fx.project, fx.unit, row.factory, () => {}));
  return { box, descriptions: SchemaParameters.describe(box) };
};

/** The row's check on a freshly inserted device of its factory */
const runRange = (row: AesRangeRow) => {
  const { box, descriptions } = installed(row);
  return row.check(descriptions, box);
};

/** The row's check with the named field's value mapping replaced */
const withMapping = (row: AesRangeRow, fieldName: string, valueMapping: ValueMapping<number>) => {
  const { box, descriptions } = installed(row);
  const changed = descriptions.map(description =>
    description.type === "number" && description.field.fieldName === fieldName ? { ...description, valueMapping } : description);
  return row.check(changed, box);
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
    expect(AES_ROWS.length).toBeGreaterThanOrEqual(1 + RANGE_ROWS.length);
    RANGE_ROWS.forEach((row, index) => expect(AES_ROWS[1 + index]).toBe(row));
  });

  it("resolves all rows, one row, one device, and both together", () => {
    expect(resolveRows("all", null)).toBe(AES_ROWS);
    expect(resolveRows(null, null)).toBe(AES_ROWS);
    expect(resolveRows(null, "all")).toBe(AES_ROWS);
    const gate = resolveRows(null, "gate");
    expect(gate.length).toBeGreaterThan(0);
    expect(gate.every(row => row.device === "gate")).toBe(true);
    const expected = AES_ROWS.filter(row => row.device === "gate");
    expect(gate).toHaveLength(expected.length);
    expected.forEach((row, index) => expect(gate[index]).toBe(row));
    expect(resolveRows("range-gate-threshold", null).map(row => row.id)).toEqual(["range-gate-threshold"]);
    expect(resolveRows("range-gate-threshold", "gate").map(row => row.id)).toEqual(["range-gate-threshold"]);
    expect(() => resolveRows("range-gate-threshold", "fold")).toThrow(/select nothing/);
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

  it("reads every row OK against the installed schema", () => {
    expect(RANGE_ROWS.filter(row => runRange(row).status !== row.expected).map(row => row.id)).toEqual([]);
  });

  it("Gate threshold and attack hold at the schema's −80 dB and 1000 ms, and differ on a moved mapping", () => {
    expect(runRange(rangeRow("range-gate-threshold")).values).toMatchObject({ manualMin: -80, schemaMin: -80, manualMax: 0, schemaMax: 0 });
    expect(runRange(rangeRow("range-gate-attack")).values).toMatchObject({ manualMax: 1000, schemaMax: 1000 });
    expect(withMapping(rangeRow("range-gate-threshold"), "threshold", ValueMapping.linear(-60, 0)).status).toBe("differs");
    expect(withMapping(rangeRow("range-gate-attack"), "attack", ValueMapping.linear(0, 50)).status).toBe("differs");
  });

  it("Gate floor: the manual's −∞ is judged on the silent bottom, the finite minimum reported", () => {
    const row = rangeRow("range-gate-floor");
    const verdict = runRange(row);
    expect(verdict.status).toBe("as-claimed");
    expect(verdict.values).toMatchObject({ manualMin: -Infinity, schemaMin: -Infinity, schemaFiniteMin: -72 });
    expect(withMapping(row, "floor", ValueMapping.linear(-72, 0)).status, "no silent bottom").toBe("differs");
  });

  it("a decibel mapping's finite minimum is judged against a finite manual minimum", () => {
    const row = rangeRow("range-delay-dry");
    const verdict = runRange(row);
    expect(verdict.status).toBe("as-claimed");
    expect(verdict.values).toMatchObject({ manualMin: -72, schemaMin: -Infinity, schemaFiniteMin: -72 });
    const moved = withMapping(row, "dry", ValueMapping.decibel(-60, -12, 0));
    expect(moved.status).toBe("differs");
    expect(moved.values).toMatchObject({ manualMin: -72, schemaFiniteMin: -60 });
    expect(runRange(rangeRow("range-stereo-tool-volume")).values).toMatchObject({ schemaFiniteMin: -72, schemaMax: 12 });
  });

  it("Fold oversampling reads count and default from the box and the choices from the schema's description", () => {
    const verdict = runRange(rangeRow("range-fold-oversampling"));
    expect(verdict.values).toMatchObject({ manualCount: 3, schemaCount: 3, manualDefaultIndex: 0, schemaDefaultIndex: 0 });
    expect(verdict.status).toBe("as-claimed");
    expect(verdict.figure).toContain("labels 2x, 4x, 8x");
  });

  it("reads the choices a description lists, and none from one that lists them out of order or not at all", () => {
    expect(choicesInDescription("Oversampling (0 = 2x, 1 = 4x, 2 = 8x, default 0)")).toEqual(["2x", "4x", "8x"]);
    expect(choicesInDescription("Oversampling (0 = off, 1 = 2x, 2 = 4x, default 0)")).toEqual(["off", "2x", "4x"]);
    expect(choicesInDescription("Oversampling (1 = 2x, 0 = off)")).toBeUndefined();
    expect(choicesInDescription("Drive in dB")).toBeUndefined();
    expect(choicesInDescription(undefined)).toBeUndefined();
  });

  it("Fold oversampling reads a changed default as differs", () => {
    const row = rangeRow("range-fold-oversampling");
    const { box, descriptions } = installed(row);
    transact(box.graph as Parameters<typeof transact>[0], () => intField(box, "overSampling").setValue(1));
    expect(row.check(descriptions, box).status).toBe("differs");
  });

  it("Fold oversampling reads a description whose index 0 is off as differs", () => {
    const row = rangeRow("range-fold-oversampling");
    const { box, descriptions } = installed(row);
    const wrong = "Oversampling (0 = off, 1 = 2x, 2 = 4x, default 0)";
    const fields = Object.fromEntries(Object.entries(box.schema.class.fields).map(([key, field]) => [key,
      SchemaFields.identifierOf((field as { name: string }).name) === "overSampling"
        ? { ...field, description: wrong, ...("parameter" in field && field.parameter !== undefined ? { parameter: { ...field.parameter, description: wrong } } : {}) }
        : field]));
    const schema = { ...box.schema, class: { ...box.schema.class, fields } };
    const relabelled = new Proxy(box, {
      get: (target, key) => {
        if (key === "schema") return schema;
        const value = Reflect.get(target, key, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const verdict = row.check(descriptions, relabelled);
    expect(verdict.status, verdict.figure).toBe("differs");
    expect(verdict.figure).toContain("labels off, 2x, 4x");
  });

  it("choice rows read their labels: Revamp order, Delay and Tidal fractions", () => {
    for (const id of ["range-revamp-order", "range-delay-fractions", "range-delay-pre-sync", "range-tidal-rate"]) {
      expect(runRange(rangeRow(id)).status, id).toBe("as-claimed");
    }
    expect(runRange(rangeRow("range-tidal-rate")).values).toMatchObject({ manualCount: 17, schemaCount: 17 });
  });

  it("a choice row reads a changed label as differs", () => {
    const row = rangeRow("range-revamp-order");
    const { box, descriptions: installedDescriptions } = installed(row);
    const descriptions = installedDescriptions.map(description =>
      description.type === "number" && description.field.fieldName === "order"
        ? { ...description, stringMapping: { ...description.stringMapping, x: () => ({ value: "6", unit: "db" }) } }
        : description);
    expect(row.check(descriptions, box).status).toBe("differs");
  });

  it("a range row whose field is gone throws, so the page records an error", () => {
    const row = rangeRow("range-gate-threshold");
    expect(() => row.check([], installed(row).box)).toThrow(/threshold/);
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
