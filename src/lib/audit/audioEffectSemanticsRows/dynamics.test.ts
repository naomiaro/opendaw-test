import { describe, expect, it, vi } from "vitest";
import { UUID } from "@opendaw/lib-std";
import { CaptureAudioBox } from "@opendaw/studio-boxes";
import type { Project } from "@opendaw/studio-core";
import { audioEffectHostFixture as bareHostFixture, transact } from "@/lib/testing/boxGraphFixtures";
import { boolField, floatField } from "@/lib/deviceFields";
import { dbToGain, type Stereo } from "../audioEffectSemanticsSignals";
import type { AesContext } from "../audioEffectSemanticsJudges";
import { AES_ROWS, RANGE_ROWS, type AesBuild, type AesRenderRow } from "../audioEffectSemanticsRows";
import { DYNAMICS_ROWS, compressor, gate, maximizer } from "./dynamics";

// The package index reaches for AudioWorkletNode, which Node does not have (as in audioEffectSemanticsRows.test.ts)
vi.mock("@opendaw/studio-core", async () => ({
  EffectFactories: (await import("../../../../node_modules/@opendaw/studio-core/dist/EffectFactories.js")).EffectFactories,
}));

const RATE = 48_000;

function fixture() {
  const fx = bareHostFixture();
  transact(fx.boxGraph, () => fx.unit.capture.refer(CaptureAudioBox.create(fx.boxGraph, UUID.generate())));
  return { ...fx, project: fx.project as unknown as Project };
}

/** The unit's chain after the build, in chain order */
const chainAfter = (build: AesBuild) => {
  const fx = fixture();
  build(fx.project, fx.unit);
  const indexOf = (box: unknown) => (box as { index: { getValue(): number } }).index.getValue();
  return fx.unit.audioEffects.pointerHub.incoming().map(pointer => pointer.box).sort((a, b) => indexOf(a) - indexOf(b));
};

const rowById = (id: string): AesRenderRow => {
  const found = DYNAMICS_ROWS.find(candidate => candidate.id === id);
  if (found === undefined) throw new Error(`no row ${id}`);
  return found;
};

const BOX_NAMES = { compressor: "CompressorDeviceBox", gate: "GateDeviceBox", maximizer: "MaximizerDeviceBox" } as const;

describe("the dynamics rows", () => {
  it("are in AES_ROWS after the range rows, with unique ids named after their device", () => {
    expect(AES_ROWS.slice(1 + RANGE_ROWS.length, 1 + RANGE_ROWS.length + DYNAMICS_ROWS.length)).toEqual(DYNAMICS_ROWS);
    DYNAMICS_ROWS.forEach((row, index) => expect(AES_ROWS[1 + RANGE_ROWS.length + index]).toBe(row));
    const ids = AES_ROWS.map(row => row.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const row of DYNAMICS_ROWS) expect(row.id.startsWith(`${row.device}-`), row.id).toBe(true);
    expect(DYNAMICS_ROWS.map(row => row.device)).toEqual(expect.arrayContaining(["compressor", "gate", "maximizer"]));
  });

  it("every build leaves exactly the row's devices, in order (a drive stage first where the label says so)", () => {
    for (const row of DYNAMICS_ROWS) {
      const device = BOX_NAMES[row.device as keyof typeof BOX_NAMES];
      const builds = [
        ...(row.reference === null ? [] : [{ label: "reference", build: row.reference }]),
        ...row.renders,
      ];
      expect(builds.length, row.id).toBeGreaterThan(0);
      for (const { label, build } of builds) {
        const names = chainAfter(build).map(box => box.name);
        const expected = label.startsWith("drive only") ? ["StereoToolDeviceBox"]
          : label.startsWith("driven") ? ["StereoToolDeviceBox", device] : [device];
        expect(names, `${row.id}: ${label}`).toEqual(expected);
      }
    }
  });

  it("the Compressor baseline reads back at its documented values", () => {
    const [box] = chainAfter(compressor());
    for (const name of ["lookahead", "automakeup", "autoattack", "autorelease"]) {
      expect(boolField(box, name).getValue(), name).toBe(false);
    }
    const floats = { makeup: 0, attack: 0, release: 250, knee: 0, inputgain: 0, mix: 1, threshold: -20, ratio: 4 };
    for (const [name, value] of Object.entries(floats)) expect(floatField(box, name).getValue(), name).toBe(value);
  });

  it("the Gate baseline reads back at its documented values, floor at the knob's bottom (−∞)", () => {
    const [box] = chainAfter(gate());
    const floats = { threshold: -20, return: 0, attack: 0, hold: 0, release: 1, floor: -Infinity };
    for (const [name, value] of Object.entries(floats)) expect(floatField(box, name).getValue(), name).toBe(value);
    expect(boolField(box, "inverse").getValue()).toBe(false);
  });

  it("the Maximizer baseline: lookahead on, threshold 0", () => {
    const [box] = chainAfter(maximizer());
    expect(boolField(box, "lookahead").getValue()).toBe(true);
    expect(floatField(box, "threshold").getValue()).toBe(0);
  });

  it("a row's own settings land on top of the baseline", () => {
    const [hold] = chainAfter(rowById("gate-hold").renders[0].build);
    expect(floatField(hold, "hold").getValue()).toBe(200);
    expect(floatField(hold, "floor").getValue()).toBe(-Infinity);
    const [defaultFloor] = chainAfter(rowById("gate-floor-default-reported").renders[0].build);
    expect(floatField(defaultFloor, "floor").getValue()).toBe(-72);
    const [mix] = chainAfter(rowById("compressor-mix-0").renders[0].build);
    expect(floatField(mix, "mix").getValue()).toBe(0);
    expect(boolField(mix, "automakeup").getValue()).toBe(false);
    const [drive, max] = chainAfter(rowById("maximizer-lookahead-ceiling").renders[1].build);
    expect(floatField(drive, "volume").getValue()).toBe(12);
    expect(boolField(max, "lookahead").getValue()).toBe(true);
    const [inputDrive] = chainAfter(rowById("compressor-input-gain").renders[0].build);
    expect(floatField(inputDrive, "volume").getValue()).toBe(10);
    const [inputGain] = chainAfter(rowById("compressor-input-gain").renders[2].build);
    expect(floatField(inputGain, "inputgain").getValue()).toBe(10);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Judges fed outputs computed from the manual's rule

const inputOf = (row: AesRenderRow): Stereo => row.signal.make(RATE);
const ctxOf = (input: Stereo): AesContext => ({ rate: RATE, bpm: 120, input });
const copy = (input: Stereo): Float32Array[] => input.map(channel => channel.slice());
/** The input times a gain in dB that depends on the time in seconds */
const shaped = (input: Stereo, gainDb: (seconds: number) => number): Float32Array[] =>
  input.map(channel => channel.map((value, frame) => value * dbToGain(gainDb(frame / RATE))));
const scaled = (input: Stereo, db: number) => shaped(input, () => db);

const verdict = (id: string, renders: (input: Stereo) => Float32Array[][], reference?: (input: Stereo) => Float32Array[]) => {
  const row = rowById(id);
  const input = inputOf(row);
  return row.judge(reference === undefined ? copy(input) : reference(input), renders(input), ctxOf(input));
};
const status = (...args: Parameters<typeof verdict>) => verdict(...args).status;

const T = -20;
/** The static hard-knee curve on a level `inDb`: the gain in dB a compressor at ratio R applies */
const compressorGain = (inDb: number, ratio: number) => (inDb > T ? -(inDb - T) * (1 - 1 / ratio) : 0);

describe("Compressor judges", () => {
  it("ratio 1 and under the threshold: unity passes, 1 dB off differs", () => {
    for (const id of ["compressor-ratio-1", "compressor-below-threshold-r2", "compressor-below-threshold-r4",
      "compressor-below-threshold-r24"]) {
      expect(status(id, input => [copy(input)]), id).toBe("as-claimed");
      expect(status(id, input => [scaled(input, -1)]), id).toBe("differs");
    }
  });

  it("just over the threshold: a reduction inside 1..4 x (1 − 1/R) passes, 1 dB past the bound differs", () => {
    for (const ratio of [2, 4, 24]) {
      const id = `compressor-above-threshold-r${ratio}`;
      const per = 1 - 1 / ratio;
      expect(status(id, input => [scaled(input, -2.5 * per)]), id).toBe("as-claimed");
      expect(status(id, input => [scaled(input, -4 * per - 1)]), id).toBe("differs");
      expect(status(id, input => [scaled(input, -per + 1)]), id).toBe("differs");
    }
  });

  it("just over the threshold: each band edge carries the 0.1 dB level tolerance", () => {
    for (const ratio of [2, 4, 24]) {
      const id = `compressor-above-threshold-r${ratio}`;
      const per = 1 - 1 / ratio;
      expect(status(id, input => [scaled(input, -4 * per - 0.05)]), id).toBe("as-claimed");
      expect(status(id, input => [scaled(input, -4 * per - 0.2)]), id).toBe("differs");
      expect(status(id, input => [scaled(input, -per + 0.05)]), id).toBe("as-claimed");
      expect(status(id, input => [scaled(input, -per + 0.2)]), id).toBe("differs");
    }
  });

  it("the slope: output rising 1/R dB per dB passes, 1/(R+1) differs; 1 dB off the rise differs", () => {
    const steps = (ratio: number) => (seconds: number) => compressorGain(seconds < 2 ? -10 : -5, ratio);
    for (const ratio of [2, 4, 24]) {
      const id = `compressor-slope-r${ratio}`;
      expect(status(id, input => [shaped(input, steps(ratio))]), id).toBe("as-claimed");
      expect(status(id, input => [shaped(input, seconds => steps(ratio)(seconds) + (seconds < 2 ? 0 : 1))]), id)
        .toBe("differs");
    }
    // At 24:1 the rise is 5/24 against 5/25 dB, 0.008 apart: under the 0.1 dB level tolerance, so only 2 and 4 can tell
    for (const ratio of [2, 4]) {
      expect(status(`compressor-slope-r${ratio}`, input => [shaped(input, steps(ratio + 1))])).toBe("differs");
    }
  });

  it("makeup and auto makeup: +6 dB passes, +7 differs", () => {
    for (const id of ["compressor-makeup", "compressor-auto-makeup-adds"]) {
      const compressed = (input: Stereo) => scaled(input, -7.5);
      expect(status(id, input => [shaped(input, () => -7.5 + 6)], compressed), id).toBe("as-claimed");
      expect(status(id, input => [shaped(input, () => -7.5 + 7)], compressed), id).toBe("differs");
    }
  });

  it("input gain: the same level as the driven render passes, 1 dB apart differs, a wrong drive throws", () => {
    const id = "compressor-input-gain";
    const out = (input: Stereo) => scaled(input, compressorGain(-10, 4) + 10);
    expect(status(id, input => [scaled(input, 10), out(input), out(input)])).toBe("as-claimed");
    expect(status(id, input => [scaled(input, 10), out(input), shaped(input, () => compressorGain(-10, 4) + 9)]))
      .toBe("differs");
    expect(() => verdict(id, input => [scaled(input, 9), out(input), out(input)])).toThrow(/drive stage/);
  });

  it("mix 0: the input passes, one changed sample differs", () => {
    expect(status("compressor-mix-0", input => [copy(input)])).toBe("as-claimed");
    expect(status("compressor-mix-0", input => {
      const out = copy(input);
      out[0][RATE] += 1e-3;
      return [out];
    })).toBe("differs");
  });

  it("auto attack and release: equal renders pass the bypass row and fail the control, and the other way", () => {
    for (const name of ["attack", "release"]) {
      const equal = (input: Stereo) => [scaled(input, -3), scaled(input, -3)];
      const apart = (input: Stereo) => [scaled(input, -3), scaled(input, -4)];
      expect(status(`compressor-auto-${name}`, equal)).toBe("as-claimed");
      expect(status(`compressor-auto-${name}`, apart)).toBe("differs");
      expect(status(`compressor-auto-${name}-off-control`, apart)).toBe("as-claimed");
      expect(status(`compressor-auto-${name}-off-control`, equal)).toBe("differs");
    }
  });

  it("lookahead lag: an aligned impulse passes, one 5 ms late differs", () => {
    const late = (input: Stereo) => input.map(channel => {
      const out = new Float32Array(channel.length);
      out.set(channel.subarray(0, channel.length - 240), 240);
      return out;
    });
    expect(status("compressor-lookahead-lag", input => [copy(input)])).toBe("as-claimed");
    expect(status("compressor-lookahead-lag", input => [late(input)])).toBe("differs");
  });

  it("lookahead early: reduction starting 5 ms before the step passes, reduction at the step differs", () => {
    const from = (start: number) => (input: Stereo) => [
      shaped(input, seconds => (seconds >= start ? compressorGain(-6, 4) : 0)),
      shaped(input, seconds => (seconds >= 1 ? compressorGain(-6, 4) : 0)),
    ];
    expect(status("compressor-lookahead-early", from(1 - 0.005))).toBe("as-claimed");
    expect(status("compressor-lookahead-early", from(1))).toBe("differs");
  });

  it("the reported rows report", () => {
    expect(verdict("compressor-offset-reported", input => [scaled(input, compressorGain(-10, 4))]).values.offsetDb)
      .toBeCloseTo(0, 2);
    expect(status("compressor-knee-reported", input => [scaled(input, 0), scaled(input, -1)])).toBe("reported");
    const mix = verdict("compressor-mix-50-reported", input => [scaled(input, -6), shaped(input, () =>
      20 * Math.log10(0.5 + 0.5 * dbToGain(-6)))]);
    expect(mix.status).toBe("reported");
    expect(mix.values.fromLinearDb).toBeCloseTo(0, 3);
  });
});

describe("Gate judges", () => {
  it("over the threshold: unity passes, 1 dB off differs", () => {
    expect(status("gate-above-threshold", input => [copy(input)])).toBe("as-claimed");
    expect(status("gate-above-threshold", input => [scaled(input, -1)])).toBe("differs");
  });

  it("floor at its minimum is judged against −∞: silence passes, a −72 dB floor differs, a dead output throws", () => {
    const id = "gate-floor-minimum-silent";
    expect(status(id, input => [shaped(input, seconds => (seconds < 1 ? 0 : -Infinity))])).toBe("as-claimed");
    const minus72 = verdict(id, input => [shaped(input, seconds => (seconds < 1 ? 0 : -72))]);
    expect(minus72.status).toBe("differs");
    expect(minus72.values.attenuationDb).toBeCloseTo(-72, 1);
    expect(() => verdict(id, input => [scaled(input, -Infinity)])).toThrow(/floor/);
  });

  it("the default floor's attenuation is reported", () => {
    const read = verdict("gate-floor-default-reported", input => [shaped(input, seconds => (seconds < 1 ? 0 : -72))]);
    expect(read.status).toBe("reported");
    expect(read.values.attenuationDb).toBeCloseTo(-72, 1);
  });

  it("floor 0 is the input bit for bit", () => {
    expect(status("gate-floor-0-bypass", input => [copy(input)])).toBe("as-claimed");
    expect(status("gate-floor-0-bypass", input => [scaled(input, -0.01)])).toBe("differs");
  });

  it("floor −20: 20 dB down while closed passes, 21 differs", () => {
    expect(status("gate-floor-minus-20", input => [shaped(input, seconds => (seconds < 1 ? 0 : -20))])).toBe("as-claimed");
    expect(status("gate-floor-minus-20", input => [shaped(input, seconds => (seconds < 1 ? 0 : -21))])).toBe("differs");
  });

  it("hysteresis: return 6 holds unity, return 0 drops to the floor; 1 dB off differs", () => {
    const closing = (db: number) => (input: Stereo) => [shaped(input, seconds => (seconds < 1.5 ? 0 : db))];
    expect(status("gate-hysteresis-return-6", closing(0))).toBe("as-claimed");
    expect(status("gate-hysteresis-return-6", closing(-30))).toBe("differs");
    expect(status("gate-hysteresis-return-0", closing(-30))).toBe("as-claimed");
    expect(status("gate-hysteresis-return-0", closing(-31))).toBe("differs");
    expect(status("gate-hysteresis-return-0", closing(0))).toBe("differs");
  });

  it("hold: the pilot at unity for 210 ms passes, 150 ms differs, never closing differs", () => {
    const open = (ms: number, after = -72) => (input: Stereo) =>
      [shaped(input, seconds => (seconds < 1 ? -72 : seconds < 1 + ms / 1000 ? 0 : after))];
    const held = verdict("gate-hold", open(210));
    expect(held.status).toBe("as-claimed");
    expect(held.values.openMs).toBeGreaterThanOrEqual(210);
    expect(held.values.openMs).toBeLessThan(212);
    expect(status("gate-hold", open(150))).toBe("differs");
    expect(status("gate-hold", open(210, 0))).toBe("differs");
    expect(status("gate-hold", open(210, -Infinity))).toBe("as-claimed");
    expect(status("gate-hold", open(210, -50)), "a tail at −90 dBFS is not the −∞ floor's silence").toBe("differs");
    expect(status("gate-hold", input => [scaled(input, -6)]), "never at unity").toBe("differs");
    expect(() => verdict("gate-hold", input => [scaled(input, -72)]), "never opened: no signal in the burst").toThrow(/floor/);
  });

  it("inverse: the loud part at the floor and the quiet part at unity passes, 1 dB off differs", () => {
    const inverse = (loud: number) => (input: Stereo) => [shaped(input, seconds => (seconds < 2 ? loud : 0))];
    expect(status("gate-inverse", inverse(-30))).toBe("as-claimed");
    expect(status("gate-inverse", inverse(-29))).toBe("differs");
    expect(status("gate-inverse", inverse(0))).toBe("differs");
  });

  it("the timing rows report when the gate opened and how long it passed after the drop", () => {
    const read = verdict("gate-detector-reported", input =>
      [shaped(input, seconds => (seconds >= 1 && seconds < 2.03 ? 0 : -72))]);
    expect(read.status).toBe("reported");
    expect(read.values.openDelayMs).toBeLessThan(1.1);
    expect(read.values.unityAfterDropMs).toBeGreaterThan(29);
    expect(read.values.unityAfterDropMs).toBeLessThan(31.1);
    expect(status("gate-hold-after-long-tone-reported", input => [copy(input)])).toBe("reported");
  });
});

describe("Maximizer judges", () => {
  const clip = (input: Stereo, ceiling: number) =>
    scaled(input, 12).map(channel => channel.map(value => Math.max(-ceiling, Math.min(ceiling, value))));

  it("ceiling: nothing over 0 dBFS passes, 1.02 differs, a wrong drive throws", () => {
    expect(status("maximizer-lookahead-ceiling", input => [scaled(input, 12), clip(input, 1)])).toBe("as-claimed");
    expect(status("maximizer-lookahead-ceiling", input => [scaled(input, 12), clip(input, 1.02)])).toBe("differs");
    expect(() => verdict("maximizer-lookahead-ceiling", input => [scaled(input, 11), clip(input, 1)])).toThrow(/drive/);
    expect(verdict("maximizer-no-lookahead-overshoot-reported", input => [scaled(input, 12), clip(input, 1.1)])
      .values.peakDbfs).toBeCloseTo(20 * Math.log10(1.1), 3);
  });

  it("threshold −12 on −6 dBFS: the output at 0 dBFS passes, −1 dBFS differs", () => {
    expect(status("maximizer-threshold-boost", input => [scaled(input, 6)])).toBe("as-claimed");
    expect(status("maximizer-threshold-boost", input => [scaled(input, 5)])).toBe("differs");
    expect(verdict("maximizer-under-threshold-reported", input => [scaled(input, 12)]).values.peakDbfs).toBeCloseTo(-6, 1);
  });

  it("lag with and without lookahead: aligned passes, 5 ms late differs", () => {
    for (const id of ["maximizer-lag-lookahead-on", "maximizer-lag-lookahead-off"]) {
      expect(status(id, input => [copy(input)]), id).toBe("as-claimed");
      expect(status(id, input => [input.map(channel => {
        const out = new Float32Array(channel.length);
        out.set(channel.subarray(0, channel.length - 240), 240);
        return out;
      })]), id).toBe("differs");
    }
  });

  it("timing: a 5 ms attack and a 200 ms exponential release read back", () => {
    const reduction = -6 - -12; // the −6 dBFS part, 6 dB over the threshold, held at the threshold (makeup aside)
    const read = verdict("maximizer-timing-reported", input => [shaped(input, seconds => {
      if (seconds < 1) return 0;
      if (seconds < 2) return -reduction * Math.min(1, (seconds - 1) / 0.005);
      return -reduction * Math.exp(-(seconds - 2) / 0.2);
    })]);
    expect(read.status).toBe("reported");
    expect(read.values.attackMs).toBeGreaterThan(4);
    expect(read.values.attackMs).toBeLessThan(6);
    expect(read.values.releaseOneOverEMs).toBeGreaterThan(195);
    expect(read.values.releaseOneOverEMs).toBeLessThan(206);
  });
});

