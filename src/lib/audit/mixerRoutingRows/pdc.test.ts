import { describe, expect, it } from "vitest";
import { dbToGain } from "../audioEffectSemanticsSignals";
import { MR_ROWS, MR_SCRIPTS, type MrRow } from "../mixerRoutingRows";
import { scriptKey } from "../mixerRoutingScripts";
import { msToFrames } from "../mixerRoutingSignals";
import { CLICK_AMPLITUDE, METRO_TRAIN, PULSE, PULSE_RETURN_DB } from "./pdc";
import { TRAIN, TRAIN_DBFS } from "./common";

const PDC_TABLE: readonly [id: string, family: string, authority: "manual" | "source", expected: string][] = [
  ["latency-script-delays", "pdc", "source", "as-source"],
  ["pdc-timeline-baseline", "pdc", "source", "as-source"],
  ["pdc-unit-to-bus-80", "pdc", "manual", "as-claimed"],
  ["pdc-on-bus", "pdc", "manual", "as-claimed"],
  ["pdc-fx-return-pre-split", "pdc", "manual", "as-claimed"],
  ["pdc-fx-return-post-single-peak", "pdc", "manual", "as-claimed"],
  ["pdc-nested-bus", "pdc", "manual", "as-claimed"],
  ["pdc-at-cap-100", "pdc", "manual", "as-claimed"],
  ["pdc-past-cap-150", "pdc", "manual", "as-claimed"],
  ["pdc-past-cap-dry-on-timeline", "pdc", "manual", "as-claimed"],
  ["pdc-chain-40-40", "pdc", "manual", "as-claimed"],
  ["pdc-chain-60-60", "pdc", "manual", "as-claimed"],
  ["pdc-stems-start-in-time", "pdc", "manual", "as-claimed"],
  ["pdc-metronome-under-cap", "pdc", "manual", "as-claimed"],
  ["pdc-metronome-past-cap", "pdc", "manual", "as-claimed"],
  ["control-undeclared-delay", "control", "manual", "differs"],
  ["control-past-cap-as-aligned", "control", "manual", "differs"],
  ["control-onset-off-timeline", "control", "source", "differs"],
  ["control-click-uncompensated", "control", "manual", "differs"],
  ["control-post-return-undeclared", "control", "manual", "differs"],
];

const row = (id: string): MrRow => {
  const found = MR_ROWS.find((candidate): candidate is MrRow => candidate.id === id && candidate.kind === "render");
  if (found === undefined) throw new Error(`no render row ${id}`);
  return found;
};

const latencyScripts = (id: string): string[] =>
  row(id).renders.flatMap(({ scene }) => (scene.devices ?? []).flatMap((device) => (device.kind === "latency" ? [device.script] : [])));

describe("the delay compensation rows", () => {
  it("exist with their family, authority and expected status, all render rows", () => {
    for (const [id, family, authority, expected] of PDC_TABLE) {
      const found = MR_ROWS.find((candidate) => candidate.id === id);
      expect(found ? [found.family, found.authority, found.expected, found.kind] : "missing", id)
        .toEqual([family, authority, expected, "render"]);
    }
  });
  it("render each row in one render: alignment is never read across renders", () => {
    for (const [id] of PDC_TABLE) expect(row(id).renders.length, id).toBe(1);
  });
  it("name the latency each claim needs, every script compiled by the rig and really delaying what it declares", () => {
    const expected: Record<string, string[]> = {
      "latency-script-delays": [scriptKey(50, null)],
      "pdc-timeline-baseline": [],
      "pdc-unit-to-bus-80": [scriptKey(80, 80)],
      "pdc-on-bus": [scriptKey(80, 80)],
      "pdc-fx-return-pre-split": [scriptKey(80, 80)],
      "pdc-fx-return-post-single-peak": [scriptKey(80, 80)],
      "pdc-nested-bus": [scriptKey(80, 80)],
      "pdc-at-cap-100": [scriptKey(100, 100)],
      "pdc-past-cap-150": [scriptKey(150, 150)],
      "pdc-past-cap-dry-on-timeline": [scriptKey(150, 150)],
      "pdc-chain-40-40": [scriptKey(40, 40), scriptKey(40, 40)],
      "pdc-chain-60-60": [scriptKey(60, 60), scriptKey(60, 60)],
      "pdc-stems-start-in-time": [scriptKey(80, 80)],
      "pdc-metronome-under-cap": [scriptKey(80, 80)],
      "pdc-metronome-past-cap": [scriptKey(150, 150)],
      "control-undeclared-delay": [scriptKey(50, null)],
      "control-past-cap-as-aligned": [scriptKey(150, 150)],
      "control-onset-off-timeline": [],
      "control-click-uncompensated": [scriptKey(80, 80)],
      "control-post-return-undeclared": [scriptKey(50, null)],
    };
    for (const [id] of PDC_TABLE) {
      expect(latencyScripts(id), id).toEqual(expected[id]);
      for (const key of latencyScripts(id)) expect(MR_SCRIPTS.has(key), key).toBe(true);
    }
  });
  it("whole frames at both page rates for every latency the rows read (80, 100, 150 ms and the chains)", () => {
    for (const rate of [48000, 44100]) {
      for (const ms of [20, 40, 50, 60, 80, 100, 150]) expect(Number.isInteger((ms * rate) / 1000), `${ms} ms at ${rate}`).toBe(true);
    }
  });
  it("space the impulses more than twice the largest lag read (150 ms) apart, the latest landing inside the render", () => {
    for (const [id] of PDC_TABLE) {
      const subject = row(id);
      expect(subject.seconds, id).toBeGreaterThanOrEqual(1);
    }
    expect(TRAIN.key).toMatch(/^impulse-train:0.25:0.5:3:/);
    expect(METRO_TRAIN.key).toMatch(/^impulse-train:0.5:0.5:3:/);
    expect(PULSE.key).toMatch(/^impulse-train:0.25:0.5:1:/);
  });
  it("ask for stems in the stem row only and for the metronome in the metronome rows only", () => {
    for (const [id] of PDC_TABLE) {
      const [render] = row(id).renders;
      expect(render.stems, id).toEqual(id === "pdc-stems-start-in-time" ? ["A", "B"] : undefined);
      expect(render.metronome === true, id).toBe(id.startsWith("pdc-metronome-") || id === "control-click-uncompensated");
    }
  });
});

describe("the delay compensation judges", () => {
  const amp = dbToGain(TRAIN_DBFS);
  /** A render whose channels hold the train's impulses shifted by `shift` frames (null: the channel is silent) */
  const train = (length: number, firsts: readonly number[], spacing: number, count: number, shifts: readonly number[], gains: readonly number[] = shifts.map(() => 1)): Float32Array => {
    const out = new Float32Array(length);
    shifts.forEach((shift, s) => {
      for (const first of firsts) for (let n = 0; n < count; n++) {
        const at = first + n * spacing + shift;
        if (at >= 0 && at < length) out[at] += amp * gains[s];
      }
    });
    return out;
  };

  for (const rate of [48000, 44100]) {
    const f = (ms: number) => msToFrames(ms, rate);
    const length = (id: string) => Math.round(row(id).seconds * rate);
    const T0 = f(250);
    /** Left and right channels of the 2 s train render, each a list of shifts against the timeline */
    const split = (id: string, left: readonly number[], right: readonly number[]): Float32Array[][] =>
      [[train(length(id), [T0], f(500), 3, left), train(length(id), [T0], f(500), 3, right)]];
    const g = dbToGain(PULSE_RETURN_DB);
    const pulse = (id: string, shifts: readonly number[], gains: readonly number[]): Float32Array[][] => {
      const channel = () => train(length(id), [T0], f(500), 1, shifts, gains);
      return [[channel(), channel()]];
    };
    const stems = (id: string, a: number, b: number): Float32Array[][] => {
      const n = length(id);
      return [[train(n, [T0], f(500), 3, [a]), train(n, [T0], f(500), 3, [a]), train(n, [T0], f(500), 3, [b]), train(n, [T0], f(500), 3, [b])]];
    };
    /** Clicks on every beat shifted by `clickShift`; the right channel adds the dry and latent trains (first at beat 1) */
    const metronome = (id: string, clickShift: number, latentShift: number): Float32Array[][] => {
      const n = length(id);
      const clicks = new Float32Array(n);
      for (let beat = 0; beat * f(500) < n; beat++) {
        const at = beat * f(500) + clickShift;
        if (at >= 0 && at < n) clicks[at] += CLICK_AMPLITUDE;
      }
      const paths = train(n, [f(500)], f(500), 3, [0, latentShift]);
      return [[clicks, clicks.map((v, i) => v + paths[i])]];
    };

    const cases: readonly [string, Float32Array[][], Float32Array[][]][] = [
      ["latency-script-delays", split("latency-script-delays", [0], [f(50)]), split("latency-script-delays", [0], [0])],
      ["pdc-timeline-baseline", split("pdc-timeline-baseline", [0], [0]), split("pdc-timeline-baseline", [128], [128])],
      ["pdc-unit-to-bus-80", split("pdc-unit-to-bus-80", [0], [0]), split("pdc-unit-to-bus-80", [0], [f(80)])],
      ["pdc-on-bus", split("pdc-on-bus", [0], [0]), split("pdc-on-bus", [0], [f(80)])],
      ["pdc-fx-return-pre-split", split("pdc-fx-return-pre-split", [0], [0]), split("pdc-fx-return-pre-split", [0], [f(80)])],
      ["pdc-fx-return-post-single-peak", pulse("pdc-fx-return-post-single-peak", [0, 0], [1, g]),
        pulse("pdc-fx-return-post-single-peak", [0, f(80)], [1, g])],
      // left: B to the master and C into the outer bus; a junction at outer that did not delay C puts C 80 ms early
      ["pdc-nested-bus", split("pdc-nested-bus", [0, 0], [0]), split("pdc-nested-bus", [0, -f(80)], [0])],
      // a cap 1 ms short of 100 ms lands the latent path one millisecond late
      ["pdc-at-cap-100", split("pdc-at-cap-100", [0], [0]), split("pdc-at-cap-100", [0], [f(1)])],
      ["pdc-past-cap-150", split("pdc-past-cap-150", [0], [f(50)]), split("pdc-past-cap-150", [0], [0])],
      // a trim of the whole 150 ms instead of the capped 100 ms puts the dry path 50 ms early
      ["pdc-past-cap-dry-on-timeline", split("pdc-past-cap-dry-on-timeline", [0], [f(50)]),
        split("pdc-past-cap-dry-on-timeline", [-f(50)], [0])],
      // a chain counted as one device: 40 ms compensated, the second 40 ms late
      ["pdc-chain-40-40", split("pdc-chain-40-40", [0], [0]), split("pdc-chain-40-40", [0], [f(40)])],
      ["pdc-chain-60-60", split("pdc-chain-60-60", [0], [f(20)]), split("pdc-chain-60-60", [0], [f(60)])],
      // the dry stem without its own delay stage: 80 ms early after the trim
      ["pdc-stems-start-in-time", stems("pdc-stems-start-in-time", 0, 0), stems("pdc-stems-start-in-time", 0, -f(80))],
      // the click not delayed with the mix: trimmed 80 ms early
      ["pdc-metronome-under-cap", metronome("pdc-metronome-under-cap", 0, 0), metronome("pdc-metronome-under-cap", -f(80), 0)],
      // the click delayed by the full 150 ms instead of the capped 100 ms: 50 ms late
      ["pdc-metronome-past-cap", metronome("pdc-metronome-past-cap", 0, f(50)), metronome("pdc-metronome-past-cap", f(50), f(50))],
      // controls: the measured reality must read differs; a reader that cannot fail would read the claim's status
      ["control-undeclared-delay", split("control-undeclared-delay", [0], [f(50)]), split("control-undeclared-delay", [0], [0])],
      ["control-past-cap-as-aligned", split("control-past-cap-as-aligned", [0], [f(50)]), split("control-past-cap-as-aligned", [0], [0])],
      // the onset reader judged 10 ms off the frame the impulse lands on; a reader that cannot fail passes it there
      ["control-onset-off-timeline", split("control-onset-off-timeline", [0], [0]), split("control-onset-off-timeline", [f(10)], [f(10)])],
      // the nearest-click reader judged at the uncompensated offset (−80 ms) on a compensated render
      ["control-click-uncompensated", metronome("control-click-uncompensated", 0, 0), metronome("control-click-uncompensated", -f(80), 0)],
      // the undeclared return 50 ms behind the dry impulse: two peaks; a reader that cannot fail passes one peak of 1 + g
      ["control-post-return-undeclared", pulse("control-post-return-undeclared", [0, f(50)], [1, g]),
        pulse("control-post-return-undeclared", [0, 0], [1, g])],
    ];

    it(`covers every delay compensation row (${rate})`, () => {
      expect(cases.map(([id]) => id)).toEqual(PDC_TABLE.map(([id]) => id));
    });
    for (const [id, predicted, broken] of cases) {
      it(`${id} at ${rate}: the prediction reads its expected status, a broken engine does not`, () => {
        const subject = row(id);
        const ctx = { rate, inputs: new Map() };
        expect(subject.judge(predicted, ctx).status).toBe(subject.expected);
        expect(subject.judge(broken, ctx).status).not.toBe(subject.expected);
      });
    }
    it(`pdc-fx-return-post-single-peak at ${rate} differs when the return is missing (one peak of the dry path alone)`, () => {
      const id = "pdc-fx-return-post-single-peak";
      expect(row(id).judge(pulse(id, [0], [1]), { rate, inputs: new Map() }).status).toBe("differs");
    });
    it(`pdc-metronome-under-cap at ${rate} errors when the metronome is not in the render (a silent left channel)`, () => {
      const id = "pdc-metronome-under-cap";
      const [[, right]] = metronome(id, 0, 0);
      expect(() => row(id).judge([[new Float32Array(right.length), right]], { rate, inputs: new Map() })).toThrow(/floor/);
    });
    it(`pdc-stems-start-in-time at ${rate} refuses a render without the two stems`, () => {
      const id = "pdc-stems-start-in-time";
      expect(() => row(id).judge([stems(id, 0, 0)[0].slice(0, 2)], { rate, inputs: new Map() })).toThrow(/stems/);
    });
  }
});
