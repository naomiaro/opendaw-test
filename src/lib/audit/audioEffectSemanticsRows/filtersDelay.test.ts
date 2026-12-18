import { describe, expect, it, vi } from "vitest";
import { UUID } from "@opendaw/lib-std";
import { CaptureAudioBox } from "@opendaw/studio-boxes";
import type { Project } from "@opendaw/studio-core";
import { audioEffectHostFixture as bareHostFixture, transact } from "@/lib/testing/boxGraphFixtures";
import { boolField, floatField, intField } from "@/lib/deviceFields";
import { dbToGain, type Stereo } from "../audioEffectSemanticsSignals";
import type { AesContext } from "../audioEffectSemanticsJudges";
import { AES_ROWS, RANGE_ROWS, type AesBuild, type AesRenderRow } from "../audioEffectSemanticsRows";
import { DYNAMICS_ROWS } from "./dynamics";
import {
  DELAY_BASELINE, DELAY_FRACTIONS, FILTERS_DELAY_ROWS, REVAMP_BANDS, butterworthStopDb, delay, delayFractionSeconds,
  echoClusters, revamp,
} from "./filtersDelay";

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
  const found = FILTERS_DELAY_ROWS.find(candidate => candidate.id === id);
  if (found === undefined) throw new Error(`no row ${id}`);
  return found;
};

const fractionId = (label: string) => `delay-fraction-${label.replace("/", "-")}`;

describe("the formulas", () => {
  it("butterworthStopDb: N cascaded Butterworth biquads x into the stop band", () => {
    expect(butterworthStopDb(1, 2)).toBeCloseTo(-12.30, 2);
    expect(butterworthStopDb(1, 4)).toBeCloseTo(-24.10, 2);
    expect(butterworthStopDb(4, 4)).toBeCloseTo(-96.40, 1);
    expect(butterworthStopDb(4, 4)).toBeCloseTo(4 * butterworthStopDb(1, 4), 9);
  });

  it("delayFractionSeconds: a fraction of a whole note at the tempo", () => {
    expect(delayFractionSeconds("1/8", 120)).toBe(0.25);
    expect(delayFractionSeconds("1/8", 90)).toBeCloseTo(1 / 3, 12);
    expect(delayFractionSeconds("3/64", 120)).toBeCloseTo(0.09375, 12);
    expect(delayFractionSeconds("1/1", 120)).toBe(2);
    expect(() => delayFractionSeconds("Off", 120)).toThrow(/fraction/);
  });

  it("the manual's fractions ascend", () => {
    const seconds = DELAY_FRACTIONS.map(label => delayFractionSeconds(label, 120));
    seconds.slice(1).forEach((value, index) => expect(value, DELAY_FRACTIONS[index + 1]).toBeGreaterThan(seconds[index]));
  });
});

describe("echoClusters", () => {
  it("one echo spread over two frames, or ringing across a dip, is one cluster at its largest sample", () => {
    const channel = new Float32Array(100);
    channel[10] = 0.04;
    channel[11] = 0.06;
    channel[40] = 0.05;
    channel[42] = -0.03; // ringing: a dip under the threshold between, still the same echo
    channel[80] = 0.02;
    expect(echoClusters(channel, 0, 0.01)).toEqual([
      { frame: 11, value: expect.closeTo(0.06, 6) },
      { frame: 40, value: expect.closeTo(0.05, 6) },
      { frame: 80, value: expect.closeTo(0.02, 6) },
    ]);
  });
});

describe("the Revamp and Delay rows", () => {
  it("are in AES_ROWS right after the dynamics rows, with unique ids named after their device", () => {
    const start = 1 + RANGE_ROWS.length + DYNAMICS_ROWS.length;
    FILTERS_DELAY_ROWS.forEach((row, index) => expect(AES_ROWS[start + index]).toBe(row));
    const ids = AES_ROWS.map(row => row.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const row of FILTERS_DELAY_ROWS) {
      expect(row.id.startsWith(`${row.device}-`), row.id).toBe(true);
      expect(row.claim, row.id).toMatch(/§\d/);
    }
  });

  it("every build is one device of the row's kind", () => {
    for (const row of FILTERS_DELAY_ROWS) {
      const name = row.device === "revamp" ? "RevampDeviceBox" : "DelayDeviceBox";
      const builds = [...(row.reference === null ? [] : [row.reference]), ...row.renders.map(render => render.build)];
      expect(builds.length, row.id).toBeGreaterThan(0);
      for (const build of builds) expect(chainAfter(build).map(box => box.name), row.id).toEqual([name]);
    }
  });

  it("the Revamp baseline disables every band; each row's build enables only the bands it names", () => {
    const [base] = chainAfter(revamp());
    for (const band of REVAMP_BANDS) expect(boolField(base, `${band}.enabled`).getValue(), band).toBe(false);
    expect(floatField(base, "gain").getValue(), "the deprecated output gain").toBe(0);
    const enabledOf = (build: AesBuild) => {
      const [box] = chainAfter(build);
      return REVAMP_BANDS.filter(band => boolField(box, `${band}.enabled`).getValue());
    };
    for (const row of FILTERS_DELAY_ROWS.filter(candidate => candidate.device === "revamp")) {
      for (const render of row.renders) {
        const enabled = enabledOf(render.build);
        if (row.id === "revamp-all-disabled") expect(enabled, row.id).toEqual([]);
        else if (row.id === "revamp-bells-in-series") expect(enabled, row.id).toEqual(["lowBell", "midBell"]);
        else if (row.id === "revamp-matched-channels") expect(enabled.length, row.id).toBeGreaterThan(1);
        else expect(enabled.length, `${row.id}: ${render.label}`).toBe(1);
      }
    }
  });

  it("the Revamp slope and cutoff rows set the rows' cutoffs, Q 0.707 and their order index", () => {
    for (const [filter, path, hz] of [["high-pass", "highPass", 2000], ["low-pass", "lowPass", 200]] as const) {
      [12, 24, 36, 48].forEach((slope, order) => {
        const [box] = chainAfter(rowById(`revamp-${filter}-slope-${slope}`).renders[0].build);
        expect(boolField(box, `${path}.enabled`).getValue()).toBe(true);
        expect(floatField(box, `${path}.frequency`).getValue()).toBe(hz);
        expect(floatField(box, `${path}.q`).getValue()).toBeCloseTo(Math.SQRT1_2, 6);
        expect(intField(box, `${path}.order`).getValue()).toBe(order);
      });
      const [cutoff] = chainAfter(rowById(`revamp-${filter}-cutoff`).renders[0].build);
      expect(intField(cutoff, `${path}.order`).getValue()).toBe(0);
      expect(floatField(cutoff, `${path}.frequency`).getValue()).toBe(hz);
    }
    const [bell] = chainAfter(rowById("revamp-high-bell-gain").renders[2].build);
    expect(floatField(bell, "highBell.gain").getValue()).toBe(24);
    expect(floatField(bell, "highBell.frequency").getValue()).toBe(1000);
  });

  it("the Delay baseline reads back: dry at the knob's bottom (−∞), wet 0, nothing else acting", () => {
    const [box] = chainAfter(delay());
    expect(floatField(box, "dry").getValue()).toBe(-Infinity);
    for (const [name, value] of Object.entries(DELAY_BASELINE)) expect(floatField(box, name).getValue(), name).toBe(value);
    const zeros = ["wet", "feedback", "cross", "filter", "lfoDepth", "preSyncTimeLeft", "preSyncTimeRight",
      "preMillisTimeLeft", "preMillisTimeRight", "delayMusical", "delayMillis"];
    for (const name of zeros) expect(floatField(box, name).getValue(), name).toBe(0);
  });

  it("sync rows set their fraction's index with delay-millis 0; ms rows sync Off with their milliseconds", () => {
    DELAY_FRACTIONS.forEach((label, index) => {
      const row = rowById(label === "1/1" ? `${fractionId(label)}-reported` : fractionId(label));
      const [box] = chainAfter(row.renders[0].build);
      expect(floatField(box, "delayMusical").getValue(), label).toBe(index + 1);
      expect(floatField(box, "delayMillis").getValue(), label).toBe(0);
      expect(floatField(box, "preSyncTimeLeft").getValue(), label).toBe(0);
      expect(floatField(box, "preMillisTimeRight").getValue(), label).toBe(0);
      expect(floatField(box, "dry").getValue(), label).toBe(-Infinity);
    });
    for (const id of ["delay-ms-100", "delay-feedback-50-ratio", "delay-wet-minus-6", "delay-pre-delay-left-50"]) {
      const [box] = chainAfter(rowById(id).renders[0].build);
      expect(floatField(box, "delayMusical").getValue(), id).toBe(0);
      expect(floatField(box, "delayMillis").getValue(), id).toBe(100);
    }
    const [pre] = chainAfter(rowById("delay-pre-delay-left-50").renders[0].build);
    expect(floatField(pre, "preMillisTimeLeft").getValue()).toBe(50);
    expect(floatField(pre, "preSyncTimeLeft").getValue()).toBe(0);
    expect(floatField(pre, "preMillisTimeRight").getValue()).toBe(0);
    const [fb] = chainAfter(rowById("delay-feedback-50-ratio").renders[0].build);
    expect(floatField(fb, "feedback").getValue()).toBe(0.5);
    const [wet] = chainAfter(rowById("delay-wet-minus-6").renders[0].build);
    expect(floatField(wet, "wet").getValue()).toBe(-6);
    const [lfoSlow, lfoFast] = rowById("delay-lfo-depth-0").renders.map(render => chainAfter(render.build)[0]);
    expect(floatField(lfoSlow, "lfoSpeed").getValue()).toBeCloseTo(0.1, 6);
    expect(floatField(lfoFast, "lfoSpeed").getValue()).toBe(5);
    expect(floatField(lfoFast, "lfoDepth").getValue()).toBe(0);
    const [dry72] = chainAfter(rowById("delay-dry-minimum-reported").renders[0].build);
    expect(floatField(dry72, "dry").getValue()).toBe(-72);
  });

  it("a fraction row exists for exactly the labels at most 1 s long at 120 bpm; 1/1 is reported", () => {
    const short = DELAY_FRACTIONS.filter(label => delayFractionSeconds(label, 120) <= 1);
    expect(short).toHaveLength(19);
    const fractionRows = FILTERS_DELAY_ROWS.filter(row => /^delay-fraction-\d+-\d+$/.test(row.id));
    expect(fractionRows.map(row => row.id)).toEqual(short.map(fractionId));
    for (const row of fractionRows) {
      expect(row.expected, row.id).toBe("as-claimed");
      expect(row.bpm ?? 120, row.id).toBe(120);
      expect(row.judge.kind, row.id).toBe("lag");
    }
    const whole = rowById("delay-fraction-1-1-reported");
    expect(whole.expected).toBe("reported");
    expect(whole.judge.kind).toBe("reported");
    expect(whole.signal.seconds).toBeGreaterThan(1 + 2);
    expect(rowById("delay-fraction-1-8-90bpm").bpm).toBe(90);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Judges fed outputs computed from the manual's rule, at both page rates

const copy = (input: Stereo): Float32Array[] => input.map(channel => channel.slice());

for (const RATE of RATES) {
  const ctxOf = (row: AesRenderRow, input: Stereo): AesContext => ({ rate: RATE, bpm: row.bpm ?? 120, input });
  const verdict = (id: string, renders: (input: Stereo) => Float32Array[][], ctx?: Partial<AesContext>) => {
    const row = rowById(id);
    const input = row.signal.make(RATE);
    return row.judge(copy(input), renders(input), { ...ctxOf(row, input), ...ctx });
  };
  const status = (...args: Parameters<typeof verdict>) => verdict(...args).status;

  /** Each tone of a row's input at its own gain change (the input rebuilt from its key: `tones:hz@dbfs,...`) */
  const toned = (id: string, change: (hz: number) => number): Float32Array[] => {
    const tones = rowById(id).signal.key.split(":")[1].split(",").map(part => part.split("@").map(Number));
    const n = Math.round(rowById(id).signal.seconds * RATE);
    const out = new Float32Array(n);
    for (const [hz, dbfs] of tones) {
      const gain = dbToGain(dbfs + change(hz));
      for (let i = 0; i < n; i++) out[i] += gain * Math.sin((2 * Math.PI * hz * i) / RATE);
    }
    return [out, out.slice()];
  };

  /** Silence with the given echoes (`frame` from the input impulse at 1 s) on the given channels */
  const echoes = (seconds: number, list: { after: number; value: number; channel?: 0 | 1 }[]): Float32Array[] => {
    const out = [new Float32Array(Math.round(seconds * RATE)), new Float32Array(Math.round(seconds * RATE))];
    for (const { after, value, channel } of list) {
      const at = RATE + after;
      for (const c of channel === undefined ? [0, 1] : [channel]) {
        const whole = Math.floor(at);
        const part = at - whole;
        out[c][whole] += value * (1 - part); // a fractional delay read by linear interpolation
        if (part > 0) out[c][whole + 1] += value * part;
      }
    }
    return out;
  };
  const AMP = dbToGain(-20);

  describe(`Revamp judges at ${RATE} Hz`, () => {
    it("all bands disabled: the input passes, one changed sample differs", () => {
      expect(status("revamp-all-disabled", input => [copy(input)])).toBe("as-claimed");
      expect(status("revamp-all-disabled", input => {
        const out = copy(input);
        out[1][RATE] += 1e-4;
        return [out];
      })).toBe("differs");
    });

    it("bell gain at its centre: each gain passes, 0.2 dB off differs", () => {
      for (const band of ["low", "mid", "high"]) {
        const id = `revamp-${band}-bell-gain`;
        const scaled = (input: Stereo, db: number) => input.map(channel => channel.map(value => value * dbToGain(db)));
        expect(status(id, input => [6, -12, 24].map(db => scaled(input, db))), id).toBe("as-claimed");
        expect(status(id, input => [6, -12, 23.8].map(db => scaled(input, db))), id).toBe("differs");
        expect(status(id, input => [6.2, -12, 24].map(db => scaled(input, db))), id).toBe("differs");
      }
    });

    it("two bells in series: +12 dB passes, +6 differs", () => {
      expect(status("revamp-bells-in-series", () => [toned("revamp-bells-in-series", () => 12)])).toBe("as-claimed");
      expect(status("revamp-bells-in-series", () => [toned("revamp-bells-in-series", () => 6)])).toBe("differs");
    });

    it("shelves: the gain on the shelf side and 0 on the other passes; half the gain or a tilt differs", () => {
      expect(status("revamp-low-shelf", () => [toned("revamp-low-shelf", hz => (hz < 1000 ? 6 : 0))])).toBe("as-claimed");
      expect(status("revamp-low-shelf", () => [toned("revamp-low-shelf", hz => (hz < 1000 ? 5.4 : 0))])).toBe("differs");
      expect(status("revamp-low-shelf", () => [toned("revamp-low-shelf", hz => (hz < 1000 ? 6 : 0.6))])).toBe("differs");
      expect(status("revamp-high-shelf", () => [toned("revamp-high-shelf", hz => (hz > 1000 ? 6 : 0))])).toBe("as-claimed");
      expect(status("revamp-high-shelf", () => [toned("revamp-low-shelf", hz => (hz < 1000 ? 6 : 0))])).toBe("differs");
    });

    it("cutoff of order index 0: −3.01 dB passes, −3.3 differs", () => {
      for (const id of ["revamp-high-pass-cutoff", "revamp-low-pass-cutoff"]) {
        expect(status(id, () => [toned(id, () => -10 * Math.log10(2))]), id).toBe("as-claimed");
        expect(status(id, () => [toned(id, () => -3.3)]), id).toBe("differs");
      }
    });

    it("slopes: N Butterworth biquads at both probes pass (the stop band far under the floor), 0.5·N + 0.3 dB off differs", () => {
      for (const [filter, cutoff] of [["high-pass", 2000], ["low-pass", 200]] as const) {
        [12, 24, 36, 48].forEach((slope, order) => {
          const id = `revamp-${filter}-slope-${slope}`;
          const n = order + 1;
          const into = (hz: number) => (filter === "high-pass" ? cutoff / hz : hz / cutoff);
          const rule = (hz: number) => (into(hz) > 1 ? butterworthStopDb(n, into(hz)) : 0);
          const read = verdict(id, () => [toned(id, rule)]);
          expect(read.status, id).toBe("as-claimed");
          expect(Math.abs(read.values.errorDb ?? Infinity), id).toBeLessThan(0.01);
          expect(status(id, () => [toned(id, hz => rule(hz) + (into(hz) === 4 ? 0.5 * n + 0.3 : 0))]), id).toBe("differs");
          expect(status(id, () => [toned(id, hz => (into(hz) > 1 ? butterworthStopDb(n + 1, into(hz)) : 0))]), id)
            .toBe("differs");
        });
      }
    });

    it("a silent output throws on the level floor", () => {
      expect(() => verdict("revamp-low-pass-slope-48", input => [input.map(channel => new Float32Array(channel.length))]))
        .toThrow(/floor/);
    });

    it("matched channels: L = R passes, one sample apart differs", () => {
      const id = "revamp-matched-channels";
      expect(status(id, input => [copy(input)])).toBe("as-claimed");
      expect(status(id, input => {
        const out = copy(input);
        out[1][RATE + 7] *= 1.0001;
        return [out];
      })).toBe("differs");
    });
  });

  describe(`Delay judges at ${RATE} Hz`, () => {
    it("every fraction: the echo at fraction × 4 × 60/bpm passes (fractional frames by interpolation), 2 frames off its rounded frame differs", () => {
      for (const label of DELAY_FRACTIONS.filter(text => text !== "1/1")) {
        const id = fractionId(label);
        const after = delayFractionSeconds(label, 120) * RATE;
        const seconds = rowById(id).signal.seconds;
        expect(status(id, () => [echoes(seconds, [{ after, value: AMP }])]), id).toBe("as-claimed");
        expect(status(id, () => [echoes(seconds, [{ after: Math.round(after) + 2, value: AMP }])]), id).toBe("differs");
        expect(status(id, () => [echoes(seconds, [{ after: Math.round(after) - 2, value: AMP }])]), id).toBe("differs");
      }
    });

    it("at 90 bpm: the 90 bpm time passes, the 120 bpm time differs, a ctx at another tempo throws", () => {
      const id = "delay-fraction-1-8-90bpm";
      const seconds = rowById(id).signal.seconds;
      expect(status(id, () => [echoes(seconds, [{ after: RATE / 3, value: AMP }])])).toBe("as-claimed");
      expect(status(id, () => [echoes(seconds, [{ after: RATE / 4, value: AMP }])])).toBe("differs");
      expect(() => verdict(id, () => [echoes(seconds, [{ after: RATE / 3, value: AMP }])], { bpm: 120 })).toThrow(/bpm/);
    });

    it("1/1 is reported with where its echo landed, or none", () => {
      const id = "delay-fraction-1-1-reported";
      const seconds = rowById(id).signal.seconds;
      const read = verdict(id, () => [echoes(seconds, [{ after: 2 * RATE, value: AMP }])]);
      expect(read.status).toBe("reported");
      expect(read.values.echoSeconds).toBeCloseTo(2, 6);
      const none = verdict(id, () => [echoes(seconds, [])]);
      expect(none.status).toBe("reported");
      expect(none.values.echoSeconds).toBeNull();
    });

    it("100 ms sync Off: on time passes, 1 ms late differs, a silent output throws", () => {
      const seconds = rowById("delay-ms-100").signal.seconds;
      expect(status("delay-ms-100", () => [echoes(seconds, [{ after: 0.1 * RATE, value: AMP }])])).toBe("as-claimed");
      expect(status("delay-ms-100", () => [echoes(seconds, [{ after: 0.101 * RATE, value: AMP }])])).toBe("differs");
      expect(() => verdict("delay-ms-100", () => [echoes(seconds, [])])).toThrow(/floor/);
    });

    it("pre-delay L 50 ms: left 50 ms after right passes, together differs", () => {
      const id = "delay-pre-delay-left-50";
      const seconds = rowById(id).signal.seconds;
      expect(status(id, () => [echoes(seconds, [
        { after: 0.15 * RATE, value: AMP, channel: 0 }, { after: 0.1 * RATE, value: AMP, channel: 1 },
      ])])).toBe("as-claimed");
      expect(status(id, () => [echoes(seconds, [{ after: 0.1 * RATE, value: AMP }])])).toBe("differs");
      expect(status(id, () => [echoes(seconds, [
        { after: 0.1 * RATE, value: AMP, channel: 0 }, { after: 0.15 * RATE, value: AMP, channel: 1 },
      ])]), "right after left").toBe("differs");
    });

    it("feedback 0: one echo passes, a second at −50 dB differs", () => {
      const id = "delay-feedback-0-single";
      const seconds = rowById(id).signal.seconds;
      expect(status(id, () => [echoes(seconds, [{ after: 0.1 * RATE, value: AMP }])])).toBe("as-claimed");
      expect(status(id, () => [echoes(seconds, [
        { after: 0.1 * RATE, value: AMP }, { after: 0.2 * RATE, value: AMP * dbToGain(-50) },
      ])])).toBe("differs");
    });

    const train = (seconds: number, ratio: number, count = 8, channelOf?: (k: number) => 0 | 1) =>
      echoes(seconds, Array.from({ length: count }, (_, k) => ({
        after: (k + 1) * 0.1 * RATE, value: AMP * ratio ** k, channel: channelOf?.(k),
      })));

    it("feedback 50 %: each repeat 0.48 of the last passes, 0.5 differs", () => {
      const id = "delay-feedback-50-ratio";
      const seconds = rowById(id).signal.seconds;
      expect(status(id, () => [train(seconds, 0.5 * 0.96)])).toBe("as-claimed");
      expect(status(id, () => [train(seconds, 0.5)])).toBe("differs");
    });

    it("wet −6: the first echo 6 dB and the 0.96 under the input passes, without the 0.96 or at 0 dB it differs", () => {
      const id = "delay-wet-minus-6";
      const seconds = rowById(id).signal.seconds;
      expect(status(id, () => [echoes(seconds, [{ after: 0.1 * RATE, value: AMP * dbToGain(-6) * 0.96 }])])).toBe("as-claimed");
      expect(status(id, () => [echoes(seconds, [{ after: 0.1 * RATE, value: AMP * dbToGain(-6) }])])).toBe("differs");
      expect(status(id, () => [echoes(seconds, [{ after: 0.1 * RATE, value: AMP }])])).toBe("differs");
    });

    it("cross 0: echoes on the left only pass, a −90 dBFS leak to the right differs", () => {
      const id = "delay-cross-0";
      const seconds = rowById(id).signal.seconds;
      expect(status(id, () => [train(seconds, 0.48, 6, () => 0)])).toBe("as-claimed");
      expect(status(id, () => {
        const out = train(seconds, 0.48, 6, () => 0);
        out[1][RATE + Math.round(0.2 * RATE)] = dbToGain(-90);
        return [out];
      })).toBe("differs");
    });

    it("cross 100 %: alternating sides pass (either side first), every echo on the left differs", () => {
      const id = "delay-cross-100-ping-pong";
      const seconds = rowById(id).signal.seconds;
      const left = verdict(id, () => [train(seconds, 0.48, 6, k => (k % 2 === 0 ? 0 : 1))]);
      expect(left.status).toBe("as-claimed");
      expect(left.values.firstSide).toBe(0);
      const right = verdict(id, () => [train(seconds, 0.48, 6, k => (k % 2 === 0 ? 1 : 0))]);
      expect(right.status).toBe("as-claimed");
      expect(right.values.firstSide).toBe(1);
      expect(status(id, () => [train(seconds, 0.48, 6, () => 0)])).toBe("differs");
      expect(status(id, () => [train(seconds, 0.48, 6)]), "both sides at once").toBe("differs");
    });

    it("LFO depth 0: equal renders pass the row and fail its control, and the other way", () => {
      const seconds = rowById("delay-lfo-depth-0").signal.seconds;
      const one = () => train(seconds, 0.48);
      const other = () => echoes(seconds, [{ after: 0.1 * RATE + 3, value: AMP }]);
      expect(status("delay-lfo-depth-0", () => [one(), one()])).toBe("as-claimed");
      expect(status("delay-lfo-depth-0", () => [one(), other()])).toBe("differs");
      expect(status("delay-lfo-depth-on-control", () => [one(), other()])).toBe("as-claimed");
      expect(status("delay-lfo-depth-on-control", () => [one(), one()])).toBe("differs");
    });

    it("dry at its minimum is reported: the dry level at the input's frame for −72 and for the knob's bottom", () => {
      const id = "delay-dry-minimum-reported";
      const seconds = rowById(id).signal.seconds;
      const withDry = (db: number) => {
        const out = echoes(seconds, [{ after: 0.1 * RATE, value: AMP }]);
        out.forEach(channel => { channel[RATE] = AMP * dbToGain(db); });
        return out;
      };
      const read = verdict(id, () => [withDry(-72), echoes(seconds, [{ after: 0.1 * RATE, value: AMP }])]);
      expect(read.status).toBe("reported");
      expect(read.values.dryAtMinus72Db).toBeCloseTo(-72, 3);
      expect(read.values.dryAtBottomDb).toBeNull();
    });
  });
}
