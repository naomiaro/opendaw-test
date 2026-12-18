import { describe, expect, it, vi } from "vitest";
import { UUID } from "@opendaw/lib-std";
import { Mixing } from "@opendaw/lib-dsp";
import { SchemaFields, type SchemaBox } from "@opendaw/lib-box";
import { CaptureAudioBox } from "@opendaw/studio-boxes";
import type { Project } from "@opendaw/studio-core";
import { audioEffectHostFixture as bareHostFixture, transact } from "@/lib/testing/boxGraphFixtures";
import { boolField, floatField, intField, stringField } from "@/lib/deviceFields";
import { dbToGain, type Stereo } from "../audioEffectSemanticsSignals";
import { LevelFloorError, type AesContext } from "../audioEffectSemanticsJudges";
import { AES_ROWS, RANGE_ROWS, type AesBuild, type AesRenderRow } from "../audioEffectSemanticsRows";
import { DYNAMICS_ROWS } from "./dynamics";
import { FILTERS_DELAY_ROWS } from "./filtersDelay";
import {
  COLOUR_ROWS, CRUSHER_BASELINE, FOLD_BASELINE, STEREO_TOOL_BASELINE, TIDAL_BASELINE, TIDAL_FRACTIONS,
  WAVESHAPER_BASELINE, WAVESHAPER_EQUATIONS, crusher, fold, judgeOnGrid, judgeTidalPeriod, stereoTool, tidal,
  tidalFractionSeconds, waveshaper,
} from "./colour";

// The package index reaches for AudioWorkletNode, which Node does not have (as in audioEffectSemanticsRows.test.ts)
vi.mock("@opendaw/studio-core", async () => ({
  EffectFactories: (await import("../../../../node_modules/@opendaw/studio-core/dist/EffectFactories.js")).EffectFactories,
}));

const RATES = [48_000, 44_100] as const;

function fixture() {
  const fx = bareHostFixture();
  transact(fx.boxGraph, () => fx.unit.capture.refer(CaptureAudioBox.create(fx.boxGraph, UUID.generate())));
  return { ...fx, project: fx.project as unknown as Project };
}

const chainAfter = (build: AesBuild) => {
  const fx = fixture();
  build(fx.project, fx.unit);
  const indexOf = (box: unknown) => (box as { index: { getValue(): number } }).index.getValue();
  return fx.unit.audioEffects.pointerHub.incoming().map(pointer => pointer.box).sort((a, b) => indexOf(a) - indexOf(b));
};

const rowById = (id: string): AesRenderRow => {
  const found = COLOUR_ROWS.find(candidate => candidate.id === id);
  if (found === undefined) throw new Error(`no row ${id}`);
  if (found.kind !== "render") throw new Error(`${id} is not a render row`);
  return found;
};

const BOX_NAMES: Record<string, string> = {
  crusher: "CrusherDeviceBox", "stereo-tool": "StereoToolDeviceBox", tidal: "TidalDeviceBox", fold: "FoldDeviceBox",
  waveshaper: "WaveshaperDeviceBox",
};

const readBack = (box: Parameters<typeof floatField>[0], settings: Readonly<Record<string, number | boolean | string>>) => {
  for (const [name, value] of Object.entries(settings)) {
    if (typeof value === "boolean") expect(boolField(box, name).getValue(), name).toBe(value);
    else if (typeof value === "string") expect(stringField(box, name).getValue(), name).toBe(value);
    else if (name === "bits" || name === "overSampling" || name === "panningMixing") {
      expect(intField(box, name).getValue(), name).toBe(value);
    } else expect(floatField(box, name).getValue(), name).toBe(value);
  }
};

describe("the Crusher, Stereo Tool, Tidal, Fold and Waveshaper rows", () => {
  it("are in AES_ROWS right after the Revamp and Delay rows, with unique ids named after their device", () => {
    const start = 1 + RANGE_ROWS.length + DYNAMICS_ROWS.length + FILTERS_DELAY_ROWS.length;
    COLOUR_ROWS.forEach((row, index) => expect(AES_ROWS[start + index]).toBe(row));
    const ids = AES_ROWS.map(row => row.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const row of COLOUR_ROWS) {
      expect(row.id.startsWith(`${row.device}-`), row.id).toBe(true);
      expect(row.claim, row.id).toMatch(/§\d/);
    }
    expect(new Set(COLOUR_ROWS.map(row => row.device))).toEqual(
      new Set(["crusher", "stereo-tool", "tidal", "fold", "waveshaper"]));
  });

  it("every build is one device of the row's kind", () => {
    for (const row of COLOUR_ROWS) {
      const builds = [...(row.reference === null ? [] : [row.reference]), ...row.renders.map(render => render.build)];
      expect(builds.length, row.id).toBeGreaterThan(0);
      for (const build of builds) expect(chainAfter(build).map(box => box.name), row.id).toEqual([BOX_NAMES[row.device]]);
    }
  });

  it("the baselines read back at their documented values", () => {
    readBack(chainAfter(crusher())[0], { crush: 0, bits: 16, boost: 0, mix: 1 });
    readBack(chainAfter(stereoTool())[0], {
      volume: 0, panning: 0, stereo: 0, invertL: false, invertR: false, swap: false, panningMixing: Mixing.Linear,
    });
    // Symmetry 0 % is the field's 0.5 (Tidal §5 "internally 0 to 1"); rate index 3 is 1/4
    readBack(chainAfter(tidal())[0], { depth: 1, slope: 0, symmetry: 0.5, offset: 0, channelOffset: 0, rate: 3 });
    readBack(chainAfter(fold())[0], { drive: 0, overSampling: 0, volume: 0 });
    readBack(chainAfter(waveshaper())[0], { equation: "hardclip", inputGain: 0, outputGain: 0, mix: 1 });
    for (const [build, baseline] of [[crusher(), CRUSHER_BASELINE], [stereoTool(), STEREO_TOOL_BASELINE],
      [tidal(), TIDAL_BASELINE], [fold(), FOLD_BASELINE], [waveshaper(), WAVESHAPER_BASELINE]] as const) {
      readBack(chainAfter(build)[0], baseline);
    }
  });

  it("a row's own settings land on top of the baseline", () => {
    readBack(chainAfter(rowById("crusher-bits-4-grid").renders[0].build)[0], { bits: 4, crush: 0, mix: 1 });
    readBack(chainAfter(rowById("crusher-boost-12").renders[0].build)[0], { boost: 12, bits: 16 });
    readBack(chainAfter(rowById("crusher-crush-100-hold").renders[0].build)[0], { crush: 1, bits: 16 });
    readBack(chainAfter(rowById("crusher-crush-50-hold").renders[0].build)[0], { crush: 0.5, bits: 16 });
    const [wet, blend] = rowById("crusher-mix-50-linear").renders.map(render => chainAfter(render.build)[0]);
    readBack(wet, { mix: 1, bits: 4 });
    readBack(blend, { mix: 0.5, bits: 4 });
    readBack(chainAfter(rowById("stereo-tool-invert-left").renders[0].build)[0], { invertL: true, invertR: false });
    readBack(chainAfter(rowById("stereo-tool-swap").renders[0].build)[0], { swap: true });
    readBack(chainAfter(rowById("stereo-tool-width-minus-100").renders[0].build)[0], { stereo: -1 });
    const pans = rowById("stereo-tool-pan-right-silent-left").renders.map(render => chainAfter(render.build)[0]);
    readBack(pans[0], { panning: 1, panningMixing: Mixing.Linear });
    readBack(pans[1], { panning: 1, panningMixing: Mixing.EqualPower });
    readBack(chainAfter(rowById("tidal-trough-1-1").renders[0].build)[0], { rate: 0, depth: 1 });
    readBack(chainAfter(rowById("tidal-depth-0").renders[0].build)[0], { depth: 0 });
    readBack(chainAfter(rowById("tidal-channel-offset-180").renders[0].build)[0], { channelOffset: 180, rate: 6 });
    readBack(chainAfter(rowById("tidal-offset-90").renders[1].build)[0], { offset: 90, rate: 6 });
    readBack(chainAfter(rowById("tidal-triangle").renders[0].build)[0], { rate: 6, slope: 0, symmetry: 0.5 });
    readBack(chainAfter(rowById("fold-folds-back").renders[1].build)[0], { drive: 12, overSampling: 0 });
    rowById("fold-oversampling-alias-reported").renders
      .forEach((render, index) => readBack(chainAfter(render.build)[0], { overSampling: index }));
    readBack(chainAfter(rowById("fold-volume-minus-6").renders[0].build)[0], { volume: -6 });
    readBack(chainAfter(rowById("waveshaper-hardclip-peaks").renders[0].build)[0], { inputGain: 12, equation: "hardclip" });
    readBack(chainAfter(rowById("waveshaper-output-gain-minus-6").renders[0].build)[0], { outputGain: -6 });
    readBack(chainAfter(rowById("waveshaper-mix-0").renders[0].build)[0], { mix: 0 });
  });

  it("the Waveshaper equations are the schema's allowed values, and each row writes its own", () => {
    const [box] = chainAfter(waveshaper());
    const schema = Object.values((box as SchemaBox).schema.class.fields)
      .find(field => SchemaFields.identifierOf(field.name) === "equation");
    if (schema === undefined || schema.type !== "string") throw new Error("no string field equation");
    expect(schema.values).toEqual(WAVESHAPER_EQUATIONS);
    for (const equation of WAVESHAPER_EQUATIONS) {
      const row = COLOUR_ROWS.find(candidate => candidate.device === "waveshaper"
        && candidate.kind === "render" && candidate.id.endsWith("-second-harmonic")
        && candidate.renders.some(render => stringField(chainAfter(render.build)[0], "equation").getValue() === equation));
      expect(row, equation).toBeDefined();
      const [shaper] = chainAfter((row as AesRenderRow).renders[0].build);
      expect(stringField(shaper, "equation").getValue()).toBe(equation);
      expect(floatField(shaper, "inputGain").getValue()).toBe(12);
    }
    expect(rowById("waveshaper-asymmetric-second-harmonic").judge.kind).toBe("harmonic");
    expect(readBackEquation("waveshaper-asymmetric-negative-linear")).toBe("asymmetric");
  });

  it("the Tidal fractions: one list for the range row and the rate rows, a fraction of a whole note", () => {
    const rangeRow = RANGE_ROWS.find(row => row.id === "range-tidal-rate");
    expect(rangeRow).toBeDefined();
    expect(TIDAL_FRACTIONS).toHaveLength(17);
    expect(tidalFractionSeconds("1/4", 120)).toBe(0.5);
    expect(tidalFractionSeconds("1/4", 90)).toBeCloseTo(2 / 3, 12);
    expect(tidalFractionSeconds("3/64", 120)).toBeCloseTo(0.09375, 12);
    expect(() => tidalFractionSeconds("5/16", 120)).toThrow(/Tidal/);
    const rateRows = COLOUR_ROWS.filter(row => /^tidal-rate-\d+-\d+$/.test(row.id)) as AesRenderRow[];
    expect(rateRows.length).toBeGreaterThanOrEqual(6);
    const order = rateRows.map(row => TIDAL_FRACTIONS.indexOf(row.id.replace("tidal-rate-", "").replace("-", "/") as never));
    order.slice(1).forEach((index, k) => expect(index).toBeGreaterThan(order[k]));
    for (const row of rateRows) {
      const [box] = chainAfter(row.renders[0].build);
      const label = row.id.replace("tidal-rate-", "").replace("-", "/");
      expect(floatField(box, "rate").getValue(), row.id).toBe(TIDAL_FRACTIONS.indexOf(label as never));
      expect(row.judge.kind, row.id).toBe("period");
      // Three periods after the first second at least, so two whole troughs lie inside
      expect(row.signal.seconds - 1, row.id).toBeGreaterThanOrEqual(Math.max(1.5, 3 * tidalFractionSeconds(label, 120)));
    }
    const slow = rowById("tidal-rate-1-4-90bpm");
    expect(slow.bpm).toBe(90);
    expect(floatField(chainAfter(slow.renders[0].build)[0], "rate").getValue()).toBe(3);
  });
});

const readBackEquation = (id: string) => stringField(chainAfter(rowById(id).renders[0].build)[0], "equation").getValue();

// ---------------------------------------------------------------------------------------------------------------
// Judges fed outputs computed from the manual's rule, at both page rates

const copy = (input: Stereo | Float32Array[]): Float32Array[] => input.map(channel => channel.slice());
const scaled = (input: Stereo, db: number): Float32Array[] => input.map(channel => channel.map(v => v * dbToGain(db)));
const quantize = (input: Stereo, bits: number): Float32Array[] => {
  const steps = 2 ** bits - 1;
  return input.map(channel => channel.map(v => Math.round(v * steps) / steps));
};
const sampleAndHold = (input: Stereo, holdFrames: number): Float32Array[] =>
  input.map(channel => channel.map((_, i) => channel[Math.floor(Math.floor(i / holdFrames) * holdFrames)]));
const fold1 = (x: number): number => {
  let y = x;
  while (Math.abs(y) > 1) y = y > 0 ? 2 - y : -2 - y;
  return y;
};
const delayed = (channel: Float32Array, frames: number): Float32Array => {
  const out = new Float32Array(channel.length);
  out.set(channel.subarray(0, channel.length - frames), frames);
  return out;
};

for (const RATE of RATES) {
  const ctxOf = (row: AesRenderRow, input: Stereo): AesContext => ({ rate: RATE, bpm: row.bpm ?? 120, input });
  const verdict = (id: string, renders: (input: Stereo) => Float32Array[][], reference?: (input: Stereo) => Float32Array[]) => {
    const row = rowById(id);
    const input = row.signal.make(RATE);
    return row.judge(reference === undefined ? copy(input) : reference(input), renders(input), ctxOf(row, input));
  };
  const status = (...args: Parameters<typeof verdict>) => verdict(...args).status;
  const silent = (input: Stereo) => input.map(channel => new Float32Array(channel.length));

  /** The input times a gain envelope: a triangle 0..1 of `period` seconds (rise share `rise`), its trough at `phase`
   *  seconds, `floor` its lowest gain; `shape` bends a value of the triangle */
  const tremolo = (input: Stereo, period: number, options: {
    phase?: number; floor?: number; rise?: number; shape?: (t: number) => number; channelPhase?: number;
  } = {}): Float32Array[] => {
    const { phase = 0, floor = 0, rise = 0.5, shape = (t: number) => t, channelPhase = 0 } = options;
    return input.map((channel, c) => channel.map((v, i) => {
      const t = (((i / RATE - phase - c * channelPhase) / period) % 1 + 1) % 1;
      const tri = t < rise ? t / rise : (1 - t) / (1 - rise);
      return v * (floor + (1 - floor) * shape(tri));
    }));
  };

  describe(`settled "unchanged" rows at ${RATE} Hz`, () => {
    /** The input with its first 50 ms ramped up from silence, as a gain smoother starting at 0 does */
    const rampedIn = (input: Stereo): Float32Array[] =>
      input.map(channel => channel.map((v, i) => v * Math.min(1, i / (0.05 * RATE))));
    it("a start-up ramp before 1 s passes and is shown; a change after 1 s differs", () => {
      for (const id of ["tidal-depth-0", "crusher-mix-0", "stereo-tool-neutral", "waveshaper-mix-0"]) {
        const read = verdict(id, input => [rampedIn(input)]);
        expect(read.status, id).toBe("as-claimed");
        // Every source sine starts at 0, which the ramp leaves as it is: frame 1 is the first to differ
        expect(read.values.startupDiffFrame, id).toBe(1);
        expect(read.figure, id).toMatch(/before 1 s/);
        expect(verdict(id, input => [copy(input)]).values.startupDiffFrame, id).toBeNull();
        expect(status(id, input => {
          const out = rampedIn(input);
          out[1][Math.round(1.5 * RATE)] += 1e-4;
          return [out];
        }), id).toBe("differs");
        expect(() => verdict(id, input => [silent(input)]), id).toThrow(LevelFloorError);
      }
    });
  });

  describe(`Crusher judges at ${RATE} Hz`, () => {
    it("mix 0: the input passes, one changed sample differs", () => {
      expect(status("crusher-mix-0", input => [copy(input)])).toBe("as-claimed");
      expect(status("crusher-mix-0", input => {
        const out = copy(input);
        out[0][RATE + 3] += 1e-3;
        return [out];
      })).toBe("differs");
    });

    it("bits: the manual's grid passes, the raw sine differs, 16 bits fail the 4-bit grid, silence throws", () => {
      for (const bits of [1, 4, 8, 16]) {
        const read = verdict(`crusher-bits-${bits}-grid`, input => [quantize(input, bits)]);
        expect(read.status, `${bits}`).toBe("as-claimed");
        expect(read.values.distinct, `${bits}`).toBeGreaterThan(1);
      }
      expect(status("crusher-bits-8-grid", input => [copy(input)])).toBe("differs");
      const row = rowById("crusher-bits-16-grid");
      const input = row.signal.make(RATE);
      expect(judgeOnGrid(4)(copy(input), [quantize(input, 16)], ctxOf(row, input)).status).toBe("differs");
      expect(judgeOnGrid(16)(copy(input), [quantize(input, 16)], ctxOf(row, input)).status).toBe("as-claimed");
      expect(() => verdict("crusher-bits-4-grid", input => [silent(input)])).toThrow(LevelFloorError);
    });

    it("bit levels are reported beside the manual's 3 / 31 / 511 / 131,071", () => {
      const read = verdict("crusher-bits-levels-reported", input => [1, 4, 8, 16].map(bits => quantize(input, bits)));
      expect(read.status).toBe("reported");
      expect(read.values.bits1Distinct).toBe(3);
      // A −1 dBFS sine reaches ±round(0.891 × 15) = ±13 of the 4-bit steps
      expect(read.values.bits4Distinct).toBe(2 * Math.round(dbToGain(-1) * 15) + 1);
      expect(read.values.bits1Manual).toBe(3);
    });

    it("boost +12: +6 dB passes, +12 differs", () => {
      expect(status("crusher-boost-12", input => [scaled(input, 6)])).toBe("as-claimed");
      expect(status("crusher-boost-12", input => [scaled(input, 12)])).toBe("differs");
    });

    it("crush 100 %: a hold of rate/20 passes, rate/10 differs; crush 50 %: rate/sqrt(nyquist·20) passes, 20 % off differs", () => {
      expect(status("crusher-crush-100-hold", input => [sampleAndHold(input, RATE / 20)])).toBe("as-claimed");
      expect(status("crusher-crush-100-hold", input => [sampleAndHold(input, RATE / 10)])).toBe("differs");
      const half = RATE / Math.sqrt((RATE / 2) * 20);
      expect(status("crusher-crush-50-hold", input => [sampleAndHold(input, half)])).toBe("as-claimed");
      expect(status("crusher-crush-50-hold", input => [sampleAndHold(input, half * 1.2)])).toBe("differs");
      expect(() => verdict("crusher-crush-100-hold", input => [silent(input)])).toThrow(LevelFloorError);
    });

    it("mix 50 %: half dry plus half wet passes, 0.6 / 0.4 differs, a wet equal to the dry throws", () => {
      const blend = (input: Stereo, dry: number) => {
        const wet = quantize(input, 4);
        return [wet, input.map((channel, c) => channel.map((v, i) => dry * v + (1 - dry) * wet[c][i]))];
      };
      expect(status("crusher-mix-50-linear", input => blend(input, 0.5))).toBe("as-claimed");
      expect(status("crusher-mix-50-linear", input => blend(input, 0.6))).toBe("differs");
      expect(() => verdict("crusher-mix-50-linear", input => [copy(input), copy(input)])).toThrow(/wet/);
    });
  });

  describe(`Stereo Tool judges at ${RATE} Hz`, () => {
    it("volume −6: −6 dB passes, −5 differs; neutral: the input passes", () => {
      expect(status("stereo-tool-volume-minus-6", input => [scaled(input, -6)])).toBe("as-claimed");
      expect(status("stereo-tool-volume-minus-6", input => [scaled(input, -5)])).toBe("differs");
      expect(status("stereo-tool-neutral", input => [copy(input)])).toBe("as-claimed");
    });

    it("invert and swap: the exact operation passes, the input itself differs", () => {
      expect(status("stereo-tool-invert-left", input => [[input[0].map(v => -v), input[1].slice()]])).toBe("as-claimed");
      expect(status("stereo-tool-invert-left", input => [copy(input)])).toBe("differs");
      expect(status("stereo-tool-invert-right", input => [[input[0].slice(), input[1].map(v => -v)]])).toBe("as-claimed");
      expect(status("stereo-tool-invert-right", input => [[input[0].map(v => -v), input[1].slice()]])).toBe("differs");
      expect(status("stereo-tool-swap", input => [[input[1].slice(), input[0].slice()]])).toBe("as-claimed");
      expect(status("stereo-tool-swap", input => [copy(input)])).toBe("differs");
    });

    it("width −100 %: L = R = g (L + R) passes with its gain; L ≠ R or a leak of L differs", () => {
      const mono = (input: Stereo, leak = 0) => {
        const sum = input[0].map((v, i) => 0.5 * (v + input[1][i]) + leak * v);
        return [[sum, sum.slice()]];
      };
      const read = verdict("stereo-tool-width-minus-100", input => mono(input));
      expect(read.status).toBe("as-claimed");
      expect(read.values.gain).toBeCloseTo(0.5, 6);
      expect(status("stereo-tool-width-minus-100", input => mono(input, 0.01))).toBe("differs");
      expect(status("stereo-tool-width-minus-100", input => {
        const [[left]] = mono(input);
        return [[left, left.map(v => v * 0.99)]];
      })).toBe("differs");
    });

    it("width +100 % is reported as the side level against the input", () => {
      const read = verdict("stereo-tool-width-plus-100-reported", input => {
        const mid = input[0].map((v, i) => 0.5 * (v + input[1][i]));
        const side = input[0].map((v, i) => 0.5 * (v - input[1][i]));
        return [[mid.map((m, i) => m + 2 * side[i]), mid.map((m, i) => m - 2 * side[i])]];
      });
      expect(read.status).toBe("reported");
      expect(read.values.sideDb).toBeCloseTo(6.02, 1);
      expect(read.values.midDb).toBeCloseTo(0, 3);
    });

    it("pan +100 %: a silent left passes on both laws, a −90 dBFS left differs, a silent right throws", () => {
      const right = (input: Stereo, leftDb: number | null) =>
        [0, 1].map(() => [leftDb === null ? new Float32Array(input[0].length) : input[0].map(v => v * dbToGain(leftDb + 12)),
          input[1].slice()]);
      expect(status("stereo-tool-pan-right-silent-left", input => right(input, null))).toBe("as-claimed");
      expect(status("stereo-tool-pan-right-silent-left", input => right(input, -90))).toBe("differs");
      expect(() => verdict("stereo-tool-pan-right-silent-left", input =>
        [0, 1].map(() => [new Float32Array(input[0].length), new Float32Array(input[0].length)]))).toThrow(LevelFloorError);
    });

    it("a reported row floors the reference too", () => {
      expect(() => verdict("stereo-tool-width-plus-100-reported", input => [copy(input)], silent)).toThrow(LevelFloorError);
    });

    it("the pan law is reported per law and position", () => {
      const read = verdict("stereo-tool-pan-law-reported", input => rowById("stereo-tool-pan-law-reported").renders
        .map(() => [input[0].map(v => v * 0.5), input[1].slice()]));
      expect(read.status).toBe("reported");
      expect(read.values.linearCentreLeftDb).toBeCloseTo(-6.02, 1);
      expect(read.values.equalPowerCentreRightDb).toBeCloseTo(0, 3);
    });
  });

  describe(`Tidal judges at ${RATE} Hz`, () => {
    it("depth 0: the input passes, a tremolo differs", () => {
      expect(status("tidal-depth-0", input => [copy(input)])).toBe("as-claimed");
      expect(status("tidal-depth-0", input => [tremolo(input, 0.5)])).toBe("differs");
    });

    it("trough at 1/1: a gain reaching 0 passes, a 3 dB-deep trough differs", () => {
      expect(status("tidal-trough-1-1", input => [tremolo(input, 2, { phase: 0.3 })])).toBe("as-claimed");
      expect(status("tidal-trough-1-1", input => [tremolo(input, 2, { phase: 0.3, floor: dbToGain(-3) })])).toBe("differs");
      expect(() => verdict("tidal-trough-1-1", input => [silent(input)])).toThrow(LevelFloorError);
    });

    it("rates: the fraction's period passes, 2 % off differs; 1/4 judged as 1/8 differs", () => {
      for (const row of COLOUR_ROWS.filter(candidate => /^tidal-rate-/.test(candidate.id)) as AesRenderRow[]) {
        const label = row.id.replace("tidal-rate-", "").replace("-90bpm", "").replace("-", "/");
        const period = tidalFractionSeconds(label, row.bpm ?? 120);
        expect(status(row.id, input => [tremolo(input, period, { phase: 0.013 })]), row.id).toBe("as-claimed");
        expect(status(row.id, input => [tremolo(input, period * 1.02, { phase: 0.013 })]), row.id).toBe("differs");
      }
      const row = rowById("tidal-rate-1-2");
      const input = row.signal.make(RATE);
      expect(judgeTidalPeriod("1/8", 120)(copy(input), [tremolo(input, 0.5)], ctxOf(row, input)).status).toBe("differs");
      expect(judgeTidalPeriod("1/4", 120)(copy(input), [tremolo(input, 0.5)], ctxOf(row, input)).status).toBe("as-claimed");
      expect(() => judgeTidalPeriod("1/4", 90)(copy(input), [tremolo(input, 0.5)], ctxOf(row, input))).toThrow(/bpm/);
    });

    it("triangle: equal linear ramps pass; a 40/60 rise and fall, or a raised-cosine curve, differ", () => {
      expect(status("tidal-triangle", input => [tremolo(input, 0.25, { phase: 0.1 })])).toBe("as-claimed");
      expect(status("tidal-triangle", input => [tremolo(input, 0.25, { phase: 0.1, rise: 0.4 })])).toBe("differs");
      const skewedRight = verdict("tidal-triangle", input => {
        const [left] = tremolo(input, 0.25, { phase: 0.1 });
        const [, right] = tremolo(input, 0.25, { phase: 0.1, rise: 0.4 });
        return [[left, right]];
      });
      expect(skewedRight.status).toBe("differs");
      expect(skewedRight.figure).toMatch(/^right: rise 100\.\d ms/);
      expect(status("tidal-triangle", input =>
        [tremolo(input, 0.25, { phase: 0.1, shape: t => 0.5 - 0.5 * Math.cos(Math.PI * t) })])).toBe("differs");
    });

    it("channel offset 180°: the right a half period from the left passes, together differs; 0°: L = R", () => {
      expect(status("tidal-channel-offset-180", input => [tremolo(input, 0.25, { channelPhase: 0.125 })])).toBe("as-claimed");
      expect(status("tidal-channel-offset-180", input => [tremolo(input, 0.25)])).toBe("differs");
      expect(status("tidal-channel-offset-0", input => [tremolo(input, 0.25)])).toBe("as-claimed");
      expect(status("tidal-channel-offset-0", input => [tremolo(input, 0.25, { channelPhase: 0.01 })])).toBe("differs");
    });

    it("offset 90°: a quarter period either way passes with its direction, an eighth differs", () => {
      const later = verdict("tidal-offset-90", input => [tremolo(input, 0.25), tremolo(input, 0.25, { phase: 0.0625 })]);
      expect(later.status).toBe("as-claimed");
      expect(later.values.direction).toBe(1);
      const earlier = verdict("tidal-offset-90", input => [tremolo(input, 0.25), tremolo(input, 0.25, { phase: -0.0625 })]);
      expect(earlier.status).toBe("as-claimed");
      expect(earlier.values.direction).toBe(-1);
      expect(status("tidal-offset-90", input => [tremolo(input, 0.25), tremolo(input, 0.25, { phase: 0.03125 })])).toBe("differs");
    });

    it("other shapes are reported with their rise share", () => {
      const read = verdict("tidal-shapes-reported", input =>
        [0.5, 0.5, 0.25, 0.75].map(rise => tremolo(input, 0.25, { rise })));
      expect(read.status).toBe("reported");
      expect(read.values.symmetryMinus50RiseShare).toBeCloseTo(0.25, 1);
      const flat = verdict("tidal-shapes-reported", input => [0, 1, 2, 3].map(() => copy(input)));
      expect(flat.status).toBe("reported");
      expect(flat.values.slopeMinus50RiseShare).toBeNull();
      expect(flat.figure).toMatch(/slopeMinus50: unreadable \(triangleFit: \d+ minima/);
    });
  });

  describe(`Fold judges at ${RATE} Hz`, () => {
    it("drive 0: unchanged passes, −1 dB differs; volume −6 against volume 0 passes", () => {
      expect(status("fold-drive-0-unchanged", input => [copy(input)])).toBe("as-claimed");
      expect(status("fold-drive-0-unchanged", input => [scaled(input, -1)])).toBe("differs");
      expect(status("fold-volume-minus-6", input => [scaled(input, -6)])).toBe("as-claimed");
      expect(status("fold-volume-minus-6", input => [scaled(input, -5)])).toBe("differs");
    });

    it("folds back: a true fold passes through a latency, a hard clipper differs, an overshoot differs", () => {
      const drive = dbToGain(12);
      const shaped = (input: Stereo, f: (x: number) => number, lag: number) => [
        input.map(channel => delayed(channel, lag)),
        input.map(channel => delayed(channel.map(v => f(v * drive)), lag)),
      ];
      expect(status("fold-folds-back", input => shaped(input, fold1, 0))).toBe("as-claimed");
      // 100 frames: un-netted, the crest read lands where the driven sine is under 1.5 and folds to over 0.5
      expect(status("fold-folds-back", input => shaped(input, fold1, 100))).toBe("as-claimed");
      expect(status("fold-folds-back", input => shaped(input, x => Math.max(-1, Math.min(1, x)), 37))).toBe("differs");
      expect(status("fold-folds-back", input => shaped(input, x => 1.1 * fold1(x), 0))).toBe("differs");
    });

    it("oversampling alias energy is reported per index", () => {
      const read = verdict("fold-oversampling-alias-reported", input => [0, 1, 2].map(() =>
        input.map(channel => channel.map(v => fold1(v * dbToGain(18))))));
      expect(read.status).toBe("reported");
      expect(read.values.index0AliasDb).not.toBeNull();
    });
  });

  describe(`Waveshaper judges at ${RATE} Hz`, () => {
    it("mix 0: the input passes; hardclip identity under ±1 passes, a soft curve differs", () => {
      expect(status("waveshaper-mix-0", input => [copy(input)])).toBe("as-claimed");
      expect(status("waveshaper-hardclip-identity", input => [copy(input)])).toBe("as-claimed");
      expect(status("waveshaper-hardclip-identity", input => [input.map(channel => channel.map(v => Math.tanh(v)))]))
        .toBe("differs");
    });

    it("hardclip peaks at ±1 pass, ±0.99 differs", () => {
      const clip = (input: Stereo, at: number) =>
        [input.map(channel => channel.map(v => Math.max(-at, Math.min(at, v * dbToGain(12)))))];
      expect(status("waveshaper-hardclip-peaks", input => clip(input, 1))).toBe("as-claimed");
      expect(status("waveshaper-hardclip-peaks", input => clip(input, 0.99))).toBe("differs");
    });

    it("second harmonic: a symmetric curve passes under −80, fails over −60; an asymmetric one the other way", () => {
      const symmetric = (input: Stereo) => [input.map(channel => channel.map(v => Math.tanh(4 * v)))];
      const asymmetric = (input: Stereo) => [input.map(channel => channel.map(v => (v > 0 ? Math.tanh(4 * v) : v)))];
      expect(status("waveshaper-tanh-second-harmonic", symmetric)).toBe("as-claimed");
      expect(status("waveshaper-tanh-second-harmonic", asymmetric)).toBe("differs");
      expect(status("waveshaper-asymmetric-second-harmonic", asymmetric)).toBe("as-claimed");
      expect(status("waveshaper-asymmetric-second-harmonic", symmetric)).toBe("differs");
      expect(status("waveshaper-asymmetric-second-harmonic", input => [copy(input)])).toBe("differs");
    });

    it("asymmetric: the negative half equal to the input passes, a negative half at 0.99 differs", () => {
      const shape = (input: Stereo, negative: number) =>
        [input.map(channel => channel.map(v => (v > 0 ? Math.tanh(v) : negative * v)))];
      expect(status("waveshaper-asymmetric-negative-linear", input => shape(input, 1))).toBe("as-claimed");
      expect(status("waveshaper-asymmetric-negative-linear", input => shape(input, 0.99))).toBe("differs");
    });

    it("output gain −6 against 0: −6 dB passes, −7 differs", () => {
      expect(status("waveshaper-output-gain-minus-6", input => [scaled(input, -6)])).toBe("as-claimed");
      expect(status("waveshaper-output-gain-minus-6", input => [scaled(input, -7)])).toBe("differs");
    });
  });
}

describe("tidal-shapes-reported", () => {
  const RATE = 48_000;
  const shapes = rowById("tidal-shapes-reported");
  const input = shapes.signal.make(RATE);
  const ctx = { rate: RATE, bpm: 120, input } as AesContext;
  const copies = (frames: number) => shapes.renders.map(() => input.map(channel => channel.slice(0, frames)));

  it("reports a render with no envelope to fit as unreadable (the fit's own refusal)", () => {
    const verdict = shapes.judge(input, copies(input[0].length), ctx);
    expect(verdict.status).toBe("reported");
    expect(verdict.figure).toMatch(/unreadable \(triangleFit: \d+ minima/);
  });

  it("rethrows any other failure, so the row errors", () => {
    // Renders shorter than the window: the crest reader refuses the window, which is a fault, not a figure
    expect(() => shapes.judge(input, copies(Math.round(RATE * 1.5)), ctx)).toThrow(/crestGains: window/);
  });
});
