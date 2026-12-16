import { describe, expect, it, vi } from "vitest";
import { UUID } from "@opendaw/lib-std";
import { CaptureAudioBox } from "@opendaw/studio-boxes";
import type { Project } from "@opendaw/studio-core";
import { Int32Field } from "@opendaw/lib-box";
import { PluginBoxes } from "@opendaw/studio-adapters";
import { audioEffectHostFixture, transact } from "@/lib/testing/boxGraphFixtures";
import { boolField, floatField, intField, schemaBoxOf, stringField } from "@/lib/deviceFields";
import { dbToGain, type Stereo } from "../audioEffectSemanticsSignals";
import {
  judgeBitIdentical, judgeLevelChange, judgeRenderEqual, LevelFloorError, type AesContext, type AesJudge,
} from "../audioEffectSemanticsJudges";
import { AES_ROWS, type AesBuild, type AesRenderRow, type AesRow } from "../audioEffectSemanticsRows";
import { CONTROL_ROWS } from "./controls";
import { SHAPER_HZ, judgeHarmonic, judgeOnGrid, judgeTidalPeriod } from "./colour";
import { judgeEchoAt } from "./filtersDelay";

// The package index reaches for AudioWorkletNode, which Node does not have (as in colour.test.ts)
vi.mock("@opendaw/studio-core", async () => ({
  EffectFactories: (await import("../../../../node_modules/@opendaw/studio-core/dist/EffectFactories.js")).EffectFactories,
}));

const RATES = [48_000, 44_100] as const;
const CONTROL_IDS = [
  "control-sample-exact", "control-level", "control-lag", "control-grid", "control-harmonic", "control-period",
  "control-render-equal",
];

const byId = (id: string): AesRenderRow => {
  const found = CONTROL_ROWS.find(row => row.id === id);
  if (found === undefined) throw new Error(`no control ${id}`);
  return found;
};

const copy = (input: Stereo | Float32Array[]): Float32Array[] => input.map(channel => channel.slice());
const scaled = (input: Stereo, db: number): Float32Array[] => input.map(channel => channel.map(v => v * dbToGain(db)));
const quantize = (input: Stereo, bits: number): Float32Array[] => {
  const steps = 2 ** bits - 1;
  return input.map(channel => channel.map(v => Math.round(v * steps) / steps));
};

function fixture() {
  const fx = audioEffectHostFixture();
  transact(fx.boxGraph, () => fx.unit.capture.refer(CaptureAudioBox.create(fx.boxGraph, UUID.generate())));
  return { ...fx, project: fx.project as unknown as Project };
}
const chainAfter = (build: AesBuild) => {
  const fx = fixture();
  build(fx.project, fx.unit);
  return fx.unit.audioEffects.pointerHub.incoming().map(pointer => pointer.box.name);
};

describe("the positive controls", () => {
  it("are the last rows of AES_ROWS, expected to differ, with unique control- ids", () => {
    expect(CONTROL_ROWS.map(row => row.id)).toEqual(CONTROL_IDS);
    CONTROL_ROWS.forEach((row, index) => expect(AES_ROWS[AES_ROWS.length - CONTROL_ROWS.length + index]).toBe(row));
    for (const row of CONTROL_ROWS) {
      expect(row.expected, row.id).toBe("differs");
      expect(row.claim, row.id).toMatch(/control/i);
    }
    const ids = AES_ROWS.map(row => row.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("each control's judge kind is the kind of a guarded, non-control row", () => {
    const guarded = new Set(AES_ROWS.filter(row => row.kind === "render" && !row.id.startsWith("control-"))
      .map(row => (row as AesRenderRow).judge.kind));
    for (const row of CONTROL_ROWS) expect(guarded.has(row.judge.kind), `${row.id}: ${row.judge.kind}`).toBe(true);
    expect(CONTROL_ROWS.map(row => row.judge.kind)).toEqual(
      ["sample-exact", "level", "lag", "grid", "harmonic", "period", "render-equal"]);
  });

  it("every control's build runs on the box-graph fixture, one device of the named kind per render", () => {
    const names: Record<string, string> = {
      "control-sample-exact": "CrusherDeviceBox", "control-level": "StereoToolDeviceBox", "control-lag": "DelayDeviceBox",
      "control-grid": "CrusherDeviceBox", "control-harmonic": "WaveshaperDeviceBox", "control-period": "TidalDeviceBox",
      "control-render-equal": "StereoToolDeviceBox",
    };
    for (const row of CONTROL_ROWS) {
      expect(row.reference, row.id).toBeNull();
      expect(row.renders.length, row.id).toBeGreaterThan(0);
      for (const render of row.renders) expect(chainAfter(render.build), row.id).toEqual([names[row.id]]);
    }
  });

  for (const rate of RATES) {
    describe(`at ${rate} Hz`, () => {
      const ctxOf = (row: AesRenderRow, input: Stereo): AesContext => ({ rate, bpm: row.bpm ?? 120, input });
      const run = (id: string, renders: (input: Stereo) => Float32Array[][]) => {
        const row = byId(id);
        const input = row.signal.make(rate);
        return { row, input, ctx: ctxOf(row, input), verdict: row.judge(copy(input), renders(input), ctxOf(row, input)) };
      };
      /** The control's judge against the guarded factory's own judge on the same data: one figure, one status */
      const sameAsFactory = (id: string, factory: AesJudge, renders: (input: Stereo) => Float32Array[][]) => {
        const { row, input, ctx, verdict } = run(id, renders);
        const expected = factory(copy(input), renders(input), ctx);
        expect(verdict.status).toBe(expected.status);
        expect(verdict.figure).toBe(expected.figure);
        expect(row.judge.kind).toBe(factory.kind);
      };

      it("sample-exact: 4-bit output judged bit-identical differs", () => {
        const renders = (input: Stereo) => [quantize(input, 4)];
        expect(run("control-sample-exact", renders).verdict.status).toBe("differs");
        sameAsFactory("control-sample-exact", judgeBitIdentical, renders);
      });

      it("level: a 6 dB cut judged as 0 dB differs by 6 dB", () => {
        const renders = (input: Stereo) => [scaled(input, -6)];
        const { verdict } = run("control-level", renders);
        expect(verdict.status).toBe("differs");
        expect(verdict.values.changeDb).toBeCloseTo(-6, 1);
        sameAsFactory("control-level", judgeLevelChange(0, 0.1), renders);
      });

      it("lag: an echo 100 ms after the impulse judged as lag 0 differs", () => {
        const renders = (input: Stereo) => [input.map(channel => {
          const out = new Float32Array(channel.length);
          const at = channel.findIndex(v => v !== 0);
          out[at + Math.round(0.1 * rate)] = channel[at];
          return out;
        })];
        const { verdict } = run("control-lag", renders);
        expect(verdict.status).toBe("differs");
        expect(verdict.values.lagFrames).toBe(Math.round(0.1 * rate));
        sameAsFactory("control-lag", judgeEchoAt(0), renders);
      });

      it("grid: 16-bit output judged on the 4-bit grid differs", () => {
        const renders = (input: Stereo) => [quantize(input, 16)];
        expect(run("control-grid", renders).verdict.status).toBe("differs");
        sameAsFactory("control-grid", judgeOnGrid(4), renders);
      });

      it("harmonic: a one-sided clip judged as symmetric differs", () => {
        const renders = (input: Stereo) => [input.map(channel => channel.map(v => Math.min(v, 0.25)))];
        const { verdict } = run("control-harmonic", renders);
        expect(verdict.status).toBe("differs");
        sameAsFactory("control-harmonic", judgeHarmonic(2, -80, "below", SHAPER_HZ), renders);
      });

      it("period: a 1/4 tremolo judged as 1/8 differs", () => {
        // Triangle gain of 0.5 s (1/4 at 120 bpm), trough at 0
        const renders = (input: Stereo) => [input.map(channel => channel.map((v, i) => {
          const t = ((i / rate) / 0.5) % 1;
          return v * (t < 0.5 ? t / 0.5 : (1 - t) / 0.5);
        }))];
        expect(run("control-period", renders).verdict.status).toBe("differs");
        sameAsFactory("control-period", judgeTidalPeriod("1/8", 120), renders);
        // Positive control of the control: the same output judged as 1/4 holds
        const { row, input, ctx } = run("control-period", renders);
        expect(judgeTidalPeriod("1/4", 120)(copy(input), renders(input), ctx).status).toBe("as-claimed");
        expect(row.bpm ?? 120).toBe(120);
      });

      it("render-equal: renders 6 dB apart judged as identical differ", () => {
        const renders = (input: Stereo) => [scaled(input, -6), copy(input)];
        expect(run("control-render-equal", renders).verdict.status).toBe("differs");
        sameAsFactory("control-render-equal", judgeRenderEqual([0, 1]), renders);
      });

      it("a silent output throws the floor error instead of reading differs", () => {
        for (const row of CONTROL_ROWS) {
          const input = row.signal.make(rate);
          const silent = (): Float32Array[] => input.map(channel => new Float32Array(channel.length));
          expect(() => row.judge(silent(), row.renders.map(silent), ctxOf(row, input)), row.id).toThrow(LevelFloorError);
        }
      });
    });
  }
});

/** The one device a build inserts, as a box */
const deviceOf = (build: AesBuild) => {
  const fx = fixture();
  build(fx.project, fx.unit);
  const boxes = fx.unit.audioEffects.pointerHub.incoming().map(pointer => pointer.box);
  expect(boxes.length).toBe(1);
  return boxes[0];
};

/** Each setting read back from the box, by the field's own type */
const readBack = (box: Parameters<typeof floatField>[0], settings: Readonly<Record<string, number | boolean | string>>) => {
  for (const [path, value] of Object.entries(settings)) {
    if (typeof value === "boolean") expect(boolField(box, path).getValue(), path).toBe(value);
    else if (typeof value === "string") expect(stringField(box, path).getValue(), path).toBe(value);
    else if (PluginBoxes.fieldAt(schemaBoxOf(box), path) instanceof Int32Field) {
      expect(intField(box, path).getValue(), path).toBe(value);
    } else expect(floatField(box, path).getValue(), path).toBeCloseTo(value, 6);
  }
};

const rowOf = (id: string): AesRow => {
  const found = AES_ROWS.find(row => row.id === id);
  if (found === undefined) throw new Error(`no row ${id}`);
  return found;
};

describe("the positive controls' builds and signals", () => {
  it("each build writes the settings its claim names", () => {
    readBack(deviceOf(byId("control-sample-exact").renders[0].build), { bits: 4, crush: 0, mix: 1 });
    readBack(deviceOf(byId("control-grid").renders[0].build), { bits: 16, crush: 0, mix: 1 });
    readBack(deviceOf(byId("control-level").renders[0].build), { volume: -6 });
    const [cut6, cut0] = byId("control-render-equal").renders.map(render => deviceOf(render.build));
    readBack(cut6, { volume: -6 });
    readBack(cut0, { volume: 0 });
    readBack(deviceOf(byId("control-lag").renders[0].build), { delayMillis: 100, delayMusical: 0, feedback: 0 });
    readBack(deviceOf(byId("control-harmonic").renders[0].build), { equation: "asymmetric", inputGain: 12, mix: 1 });
    // rate index 3 is 1/4 in the Tidal manual's table
    readBack(deviceOf(byId("control-period").renders[0].build), { rate: 3, depth: 1 });
  });

  it("a control shares its signal object with the row it guards, where one feeds the same device the same input", () => {
    const sameSignal = (control: string, guarded: string) => {
      const row = rowOf(guarded);
      if (row.kind !== "render") throw new Error(`${guarded} is not a render row`);
      expect(byId(control).signal, `${control} / ${guarded}`).toBe(row.signal);
    };
    sameSignal("control-lag", "delay-ms-100");
    sameSignal("control-grid", "crusher-bits-4-grid");
    sameSignal("control-sample-exact", "crusher-bits-4-grid");
    sameSignal("control-harmonic", "waveshaper-asymmetric-second-harmonic");
  });
});
