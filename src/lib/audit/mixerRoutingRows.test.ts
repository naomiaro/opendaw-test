import { describe, expect, it } from "vitest";
import type { Constraints } from "@opendaw/lib-box";
import { dbToGain, type Stereo } from "./audioEffectSemanticsSignals";
import { MR_ROWS, MR_SCRIPTS, MR_SIGNALS, resolveRows, type MrRangeRow, type MrRow } from "./mixerRoutingRows";
import { SHAPER_INPUT_GAIN_DB } from "./mixerRoutingRows/bus";
import { TONE, TONE_B } from "./mixerRoutingRows/common";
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

// ---- strip, flow and bus rows (families 2–6 and their controls) -------------------------------------------------

const ROW_TABLE: readonly [id: string, family: string, authority: "manual" | "source", expected: string][] = [
  ["strip-volume-minus-12", "strip", "manual", "as-claimed"],
  ["strip-volume-plus-6", "strip", "manual", "as-claimed"],
  ["strip-pan-centre-equal", "strip", "manual", "as-claimed"],
  ["strip-mute-silences", "strip", "manual", "as-claimed"],
  ["strip-fader-range", "strip", "manual", "as-claimed"],
  ["strip-pan-law-plus-1", "strip", "source", "as-source"],
  ["strip-pan-law-minus-half", "strip", "source", "as-source"],
  ["strip-pan-law-plus-half", "strip", "source", "as-source"],
  ["flow-post-send-follows-fader", "flow", "manual", "as-claimed"],
  ["flow-pan-before-send", "flow", "manual", "as-claimed"],
  ["flow-send-gain-minus-6", "flow", "manual", "as-claimed"],
  ["flow-send-keeps-original", "flow", "manual", "as-claimed"],
  ["flow-direct-to-bus", "flow", "manual", "as-claimed"],
  ["flow-pre-send-ignores-fader", "flow", "source", "as-source"],
  ["flow-pre-send-ignores-pan", "flow", "source", "as-source"],
  ["flow-mute-pre-send-audible", "flow", "source", "as-source"],
  ["flow-mute-post-send-silent", "flow", "source", "as-source"],
  ["flow-send-pan-law", "flow", "source", "as-source"],
  ["flow-routing-default-post", "flow", "source", "as-source"],
  ["bus-sum", "bus", "manual", "as-claimed"],
  ["bus-effect-on-sum", "bus", "manual", "as-claimed"],
  ["bus-volume", "bus", "manual", "as-claimed"],
  ["bus-mute-silences-members", "bus", "manual", "as-claimed"],
  ["bus-pan", "bus", "manual", "as-claimed"],
  ["bus-send-from-bus", "bus", "manual", "as-claimed"],
  ["bus-nested-volumes", "bus", "manual", "as-claimed"],
  ["control-pan-vs-centre", "control", "manual", "differs"],
  ["control-send-vs-unity", "control", "manual", "differs"],
  ["control-bus-effect-not-sum-of-parts", "control", "manual", "differs"],
  ["control-mute-as-if-off", "control", "manual", "differs"],
];

describe("the strip, flow and bus rows", () => {
  it("exist with their family, authority and expected status", () => {
    for (const [id, family, authority, expected] of ROW_TABLE) {
      const row = MR_ROWS.find((candidate) => candidate.id === id);
      expect(row ? [row.family, row.authority, row.expected] : "missing", id).toEqual([family, authority, expected]);
    }
  });
  it("strip-fader-range is the one range row; every other is a render row", () => {
    for (const [id] of ROW_TABLE) {
      expect(MR_ROWS.find((candidate) => candidate.id === id)?.kind, id).toBe(id === "strip-fader-range" ? "range" : "render");
    }
  });
  it("reads every return alone through a muted dry bus: a scene with a send routes its sender into a muted bus", () => {
    const aloneRows = ["flow-post-send-follows-fader", "flow-pan-before-send", "flow-send-gain-minus-6", "flow-pre-send-ignores-fader",
      "flow-pre-send-ignores-pan", "flow-mute-pre-send-audible", "flow-mute-post-send-silent", "flow-send-pan-law",
      "flow-routing-default-post", "bus-send-from-bus", "control-send-vs-unity"];
    for (const id of aloneRows) {
      const row = renderRows.find((candidate) => candidate.id === id);
      if (row === undefined) throw new Error(`no render row ${id}`);
      for (const { scene } of row.renders) {
        const senders = (scene.sends ?? []).map((send) => send.from);
        expect(senders.length, id).toBeGreaterThan(0);
        for (const sender of senders) {
          const into = scene.routes?.[sender] ?? scene.buses?.find((bus) => bus.key === sender)?.into;
          expect(into, `${id}: ${sender}'s output`).toBeDefined();
          expect(scene.strips?.[into as string]?.mute, `${id}: ${sender} goes into ${into}`).toBe(true);
        }
      }
    }
  });
});

describe("the strip, flow and bus judges", () => {
  const rate = 44100;
  const row = (id: string): MrRow => {
    const found = renderRows.find((candidate) => candidate.id === id);
    if (found === undefined) throw new Error(`no render row ${id}`);
    return found;
  };
  const ctxFor = (id: string) => {
    const inputs = new Map<string, Stereo>();
    for (const render of row(id).renders) {
      for (const key of Object.values(render.scene.regions)) if (key !== undefined) inputs.set(key, MR_SIGNALS.get(key)!.make(rate));
    }
    return { rate, inputs };
  };
  const tone = (): Stereo => MR_SIGNALS.get(TONE.key)!.make(rate);
  const toneB = (): Stereo => MR_SIGNALS.get(TONE_B.key)!.make(rate);
  const scale = (source: Stereo, dbL: number, dbR = dbL): Float32Array[] =>
    [source[0].map((v) => v * dbToGain(dbL)), source[1].map((v) => v * dbToGain(dbR))];
  const add = (...parts: Float32Array[][]): Float32Array[] =>
    [0, 1].map((c) => parts[0][c].map((_, i) => parts.reduce((sum, part) => sum + part[c][i], 0)));
  const map = (source: Float32Array[], f: (v: number) => number): Float32Array[] => source.map((channel) => channel.map(f));
  const silent = (): Float32Array[] => scale(tone(), -Infinity);
  const HALF = 20 * Math.log10(0.5);
  const clip = (v: number): number => Math.max(-1, Math.min(1, v));
  const drive = dbToGain(SHAPER_INPUT_GAIN_DB);

  /** [id, renders as the prediction has them, renders a broken engine would give] */
  const cases: readonly [string, () => Float32Array[][], () => Float32Array[][]][] = [
    ["strip-volume-minus-12", () => [scale(tone(), -12)], () => [scale(tone(), 0)]],
    ["strip-volume-plus-6", () => [scale(tone(), 6)], () => [scale(tone(), 0)]],
    ["strip-pan-centre-equal", () => [scale(tone(), 0)], () => [scale(tone(), 0, -6)]],
    ["strip-mute-silences", () => [silent(), scale(tone(), 0)], () => [scale(tone(), 0), scale(tone(), 0)]],
    ["strip-pan-law-plus-1", () => [scale(tone(), -Infinity, 0)], () => [scale(tone(), -40, 0)]],
    ["strip-pan-law-minus-half", () => [scale(tone(), 0, HALF)], () => [scale(tone(), -3, -3)]],
    ["strip-pan-law-plus-half", () => [scale(tone(), HALF, 0)], () => [scale(tone(), 0, HALF)]],
    ["flow-post-send-follows-fader", () => [scale(tone(), -12)], () => [scale(tone(), 0)]],
    ["flow-pan-before-send", () => [scale(tone(), -Infinity, 0)], () => [scale(tone(), 0)]],
    ["flow-send-gain-minus-6", () => [scale(tone(), -6)], () => [scale(tone(), 0)]],
    ["flow-send-keeps-original", () => [add(scale(tone(), 0), scale(tone(), -6)), scale(tone(), 0), scale(tone(), -6)],
      () => [scale(tone(), 0), scale(tone(), 0), scale(tone(), -6)]],
    ["flow-direct-to-bus", () => [scale(tone(), -6)], () => [scale(tone(), 0)]],
    ["flow-pre-send-ignores-fader", () => [scale(tone(), 0)], () => [scale(tone(), -12)]],
    ["flow-pre-send-ignores-pan", () => [scale(tone(), 0)], () => [scale(tone(), -20, 0)]],
    ["flow-mute-pre-send-audible", () => [scale(tone(), 0)], () => [scale(tone(), -12)]],
    ["flow-mute-post-send-silent", () => [silent(), scale(tone(), 0)], () => [scale(tone(), 0), scale(tone(), 0)]],
    ["flow-send-pan-law", () => [scale(tone(), 0, HALF)], () => [scale(tone(), 0, 0)]],
    ["flow-routing-default-post", () => [silent(), scale(tone(), 0)], () => [scale(tone(), 0), scale(tone(), 0)]],
    ["bus-sum", () => [add(scale(tone(), 0), scale(toneB(), 0)), scale(tone(), 0), scale(toneB(), 0)],
      () => [scale(tone(), 0), scale(tone(), 0), scale(toneB(), 0)]],
    ["bus-effect-on-sum", () => [map(add(scale(tone(), 0), scale(toneB(), 0)), (v) => clip(drive * v)),
      map(add(scale(tone(), 0), scale(toneB(), 0)), (v) => clip(drive * v))],
      () => [add(map(scale(tone(), 0), (v) => clip(drive * v)), map(scale(toneB(), 0), (v) => clip(drive * v))),
        map(add(scale(tone(), 0), scale(toneB(), 0)), (v) => clip(drive * v))]],
    ["bus-volume", () => [scale(tone(), -12)], () => [scale(tone(), 0)]],
    ["bus-mute-silences-members", () => [silent(), add(scale(tone(), 0), scale(toneB(), 0))],
      () => [scale(tone(), 0), add(scale(tone(), 0), scale(toneB(), 0))]],
    ["bus-pan", () => [scale(tone(), -Infinity, 0)], () => [scale(tone(), 0)]],
    ["bus-send-from-bus", () => [scale(tone(), 0)], () => [scale(tone(), -6)]],
    ["bus-nested-volumes", () => [scale(tone(), -12)], () => [scale(tone(), -6)]],
    // a control's "broken" side is a reader that cannot fail: it reads its own claim's status on the claim's prediction
    ["control-pan-vs-centre", () => [scale(tone(), HALF, 0)], () => [scale(tone(), 0)]],
    ["control-send-vs-unity", () => [scale(tone(), -12)], () => [scale(tone(), 0)]],
    ["control-bus-effect-not-sum-of-parts",
      () => [map(add(scale(tone(), 0), scale(toneB(), 0)), (v) => clip(drive * v)),
        map(scale(tone(), 0), (v) => clip(drive * v)), map(scale(toneB(), 0), (v) => clip(drive * v))],
      () => [add(map(scale(tone(), 0), (v) => clip(drive * v)), map(scale(toneB(), 0), (v) => clip(drive * v))),
        map(scale(tone(), 0), (v) => clip(drive * v)), map(scale(toneB(), 0), (v) => clip(drive * v))]],
    ["control-mute-as-if-off", () => [scale(tone(), 0), scale(tone(), 0)], () => [silent(), scale(tone(), 0)]],
  ];

  it("covers every render row of the table", () => {
    const covered = new Set(cases.map(([id]) => id));
    for (const [id] of ROW_TABLE) if (id !== "strip-fader-range") expect(covered.has(id), id).toBe(true);
  });
  for (const [id, predicted, broken] of cases) {
    it(`${id}: the prediction reads its expected status, a broken engine does not`, () => {
      const subject = row(id);
      expect(subject.judge(predicted(), ctxFor(id)).status).toBe(subject.expected);
      expect(subject.judge(broken(), ctxFor(id)).status).not.toBe(subject.expected);
    });
  }
  it("a silence row with a silent companion throws instead of passing", () => {
    expect(() => row("strip-mute-silences").judge([silent(), silent()], ctxFor("strip-mute-silences"))).toThrow(/floor/);
    expect(() => row("strip-pan-law-plus-1").judge([silent()], ctxFor("strip-pan-law-plus-1"))).toThrow(/floor/);
  });
  it("bus-effect-on-sum does not pass on an inert device: the whole and the pre-summed unit both unprocessed", () => {
    const unprocessed = add(scale(tone(), 0), scale(toneB(), 0));
    const verdict = row("bus-effect-on-sum").judge([unprocessed, unprocessed], ctxFor("bus-effect-on-sum"));
    expect(verdict.status).toBe("differs");
    expect(verdict.figure).toMatch(/clipped/);
  });
  it("a sum row with a silent addend throws", () => {
    expect(() => row("bus-sum").judge([scale(tone(), 0), scale(tone(), 0), silent()], ctxFor("bus-sum"))).toThrow(/floor/);
  });
  it("the bus-effect setting separates processing the sum from summing the processed parts by more than 1 dB RMS", () => {
    const whole = map(add(scale(tone(), 0), scale(toneB(), 0)), (v) => clip(drive * v));
    const verdict = row("control-bus-effect-not-sum-of-parts").judge(
      [whole, map(scale(tone(), 0), (v) => clip(drive * v)), map(scale(toneB(), 0), (v) => clip(drive * v))],
      ctxFor("control-bus-effect-not-sum-of-parts"));
    expect(verdict.values.rmsDiffDb).toBeGreaterThan(1);
  });
});

describe("strip-fader-range", () => {
  const rangeRow = MR_ROWS.find((candidate): candidate is MrRangeRow => candidate.id === "strip-fader-range" && candidate.kind === "range");
  const unitWith = (constraints: Constraints.Float32) => ({ audioUnit: { volume: { constraints } } });
  it("holds at the manual's −54..+6 dB and differs at the schema's −96..+6", () => {
    if (rangeRow === undefined) throw new Error("no range row strip-fader-range");
    expect(rangeRow.check(unitWith({ min: -54, mid: -9, max: 6, scaling: "decibel" })).status).toBe("as-claimed");
    const schema = rangeRow.check(unitWith({ min: -96, mid: -9, max: 6, scaling: "decibel" }));
    expect(schema.status).toBe("differs");
    expect(schema.values).toMatchObject({ schemaMin: -96, schemaMax: 6, manualMin: -54, manualMax: 6 });
  });
  it("throws on a volume field without a numeric range", () => {
    if (rangeRow === undefined) throw new Error("no range row strip-fader-range");
    expect(() => rangeRow.check(unitWith("decibel"))).toThrow(/range/);
  });
});
