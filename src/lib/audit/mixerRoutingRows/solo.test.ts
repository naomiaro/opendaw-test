import { describe, expect, it } from "vitest";
import { dbToGain, type Stereo } from "../audioEffectSemanticsSignals";
import { MR_ROWS, MR_SIGNALS, type MrRow } from "../mixerRoutingRows";
import type { UnitKey } from "../mixerRoutingScene";
import { FX_PATH_DB, GROUP_AND_FX_DB, SINK_BUS_DB, SOLO_TONES, TWO_PATHS_DB } from "./solo";

const SOLO_TABLE: readonly [id: string, family: string, authority: "manual" | "source", expected: string][] = [
  ["solo-mutes-others", "solo", "manual", "as-claimed"],
  ["solo-member-keeps-bus", "solo", "source", "as-source"],
  ["solo-bus-keeps-feeders", "solo", "source", "as-source"],
  ["solo-sender-keeps-fx-return", "solo", "manual", "as-claimed"],
  ["solo-silences-pre-send", "solo", "manual", "as-claimed"],
  ["solo-bus-keeps-member-fx-return", "solo", "manual", "as-claimed"],
  ["solo-bus-sender-drops-other-fx-return", "solo", "source", "as-source"],
  ["solo-sink-track-keeps-bus", "solo", "manual", "as-claimed"],
  ["solo-sink-bus-keeps-track", "solo", "manual", "as-claimed"],
  ["solo-silences-sink", "solo", "source", "as-source"],
  ["solo-on-master-does-not-count", "solo", "manual", "as-claimed"],
  ["solo-on-master-silences-nothing", "solo", "source", "as-source"],
  ["solo-nested-keeps-both-buses", "solo", "source", "as-source"],
  ["solo-master-strip-applied", "solo", "source", "as-source"],
  ["control-solo-as-if-off", "control", "manual", "differs"],
  ["control-master-strip-at-unity", "control", "source", "differs"],
];

const row = (id: string): MrRow => {
  const found = MR_ROWS.find((candidate): candidate is MrRow => candidate.id === id && candidate.kind === "render");
  if (found === undefined) throw new Error(`no render row ${id}`);
  return found;
};

describe("the solo rows", () => {
  it("exist with their family, authority and expected status, all render rows", () => {
    for (const [id, family, authority, expected] of SOLO_TABLE) {
      const found = MR_ROWS.find((candidate) => candidate.id === id);
      expect(found ? [found.family, found.authority, found.expected, found.kind] : "missing", id)
        .toEqual([family, authority, expected, "render"]);
    }
  });
  it("give each unit its own tone, with whole cycles in the settled window at both page rates", () => {
    expect(Object.values(SOLO_TONES).map((tone) => tone.hz)).toEqual([440, 660, 990]);
    for (const rate of [48000, 44100]) {
      const frames = Math.round(0.75 * rate) - Math.round(0.25 * rate);
      for (const { hz } of Object.values(SOLO_TONES)) expect(Number.isInteger((frames * hz) / rate), `${hz} Hz at ${rate}`).toBe(true);
    }
  });
  it("play each unit's own tone in every scene", () => {
    for (const [id] of SOLO_TABLE) {
      for (const { scene } of row(id).renders) {
        for (const [unit, key] of Object.entries(scene.regions)) expect(key, `${id}: ${unit}`).toBe(SOLO_TONES[unit as UnitKey].signal.key);
      }
    }
  });
  it("solo something in every scene but the companions and the control", () => {
    for (const [id] of SOLO_TABLE) {
      const [first] = row(id).renders;
      const soloed = Object.values(first.scene.strips ?? {}).some((strip) => strip?.solo === true);
      expect(soloed, id).toBe(id !== "control-solo-as-if-off");
    }
  });
  it("set the master strip to −6 dB in solo-master-strip-applied", () => {
    expect(row("solo-master-strip-applied").renders[0].scene.strips?.master?.volumeDb).toBe(-6);
  });
});

describe("the solo judges", () => {
  const ctxFor = (id: string, rate: number) => {
    const inputs = new Map<string, Stereo>();
    for (const render of row(id).renders) {
      for (const key of Object.values(render.scene.regions)) if (key !== undefined) inputs.set(key, MR_SIGNALS.get(key)!.make(rate));
    }
    return { rate, inputs };
  };
  const S = -Infinity;
  /** A render holding each unit's tone at its gain in dB (−inf: absent) */
  const mix = (rate: number, gains: Partial<Record<UnitKey, number>>): Float32Array[] => {
    const length = Math.round(rate);
    const out = [new Float32Array(length), new Float32Array(length)];
    for (const [unit, db] of Object.entries(gains) as [UnitKey, number][]) {
      const [l, r] = SOLO_TONES[unit].signal.make(rate);
      for (let i = 0; i < length; i++) {
        out[0][i] += l[i] * dbToGain(db);
        out[1][i] += r[i] * dbToGain(db);
      }
    }
    return out;
  };

  /** [id, prediction's renders, a broken engine's renders] as gains per unit */
  type Gains = Partial<Record<UnitKey, number>>;
  const cases: readonly [string, Gains[], Gains[]][] = [
    ["solo-mutes-others", [{ A: 0, B: S }], [{ A: 0, B: 0 }]],
    ["solo-member-keeps-bus", [{ A: 0, B: S, C: S }, { A: 0, B: 0, C: 0 }], [{ A: 0, B: 0, C: 0 }, { A: 0, B: 0, C: 0 }]],
    ["solo-bus-keeps-feeders", [{ A: 0, B: 0, C: S }], [{ A: 0, B: S, C: S }]],
    ["solo-sender-keeps-fx-return", [{ A: 0, B: 0, C: S }, { A: 0, B: 0, C: 0 }], [{ A: S, B: 0, C: S }, { A: 0, B: 0, C: 0 }]],
    ["solo-silences-pre-send", [{ A: 0, B: S, C: S }, { A: 0, B: TWO_PATHS_DB, C: 0 }], [{ A: 0, B: 0, C: S }, { A: 0, B: TWO_PATHS_DB, C: 0 }]],
    // broken: the return dropped, as before openDAW#643
    ["solo-bus-keeps-member-fx-return", [{ A: GROUP_AND_FX_DB, B: S }, { A: GROUP_AND_FX_DB, B: 0 }], [{ A: 0, B: S }, { A: GROUP_AND_FX_DB, B: 0 }]],
    // broken: the sender keeps its fx return as a member would
    ["solo-bus-sender-drops-other-fx-return", [{ A: 0, C: S }, { A: GROUP_AND_FX_DB, C: 0 }], [{ A: GROUP_AND_FX_DB, C: S }, { A: GROUP_AND_FX_DB, C: 0 }]],
    ["solo-sink-track-keeps-bus", [{ A: SINK_BUS_DB, B: S }, { A: SINK_BUS_DB, B: 0 }], [{ A: S, B: S }, { A: SINK_BUS_DB, B: 0 }]],
    ["solo-sink-bus-keeps-track", [{ A: SINK_BUS_DB, B: S }, { A: SINK_BUS_DB, B: 0 }], [{ A: S, B: S }, { A: SINK_BUS_DB, B: 0 }]],
    ["solo-silences-sink", [{ A: SINK_BUS_DB, B: S, C: S }, { A: SINK_BUS_DB, B: SINK_BUS_DB, C: 0 }], [{ A: SINK_BUS_DB, B: SINK_BUS_DB, C: S }, { A: SINK_BUS_DB, B: SINK_BUS_DB, C: 0 }]],
    ["solo-on-master-does-not-count", [{ A: 0, B: S }], [{ A: 0, B: 0 }]],
    // a master solo counted, with only the units routed straight to the master kept: A (in g) silenced, B and C kept
    ["solo-on-master-silences-nothing", [{ A: 0, B: 0, C: 0 }, { A: 0, B: 0, C: 0 }], [{ A: S, B: 0, C: 0 }, { A: 0, B: 0, C: 0 }]],
    ["solo-nested-keeps-both-buses", [{ A: 0, B: S, C: S }, { A: 0, B: 0, C: 0 }], [{ A: S, B: S, C: 0 }, { A: 0, B: 0, C: 0 }]],
    ["solo-master-strip-applied", [{ A: -6, B: S }, { A: -6, B: -6 }], [{ A: 0, B: S }, { A: -6, B: -6 }]],
    // the control's "broken" side is a reader that cannot fail: the claim's prediction reads the claim's status
    ["control-solo-as-if-off", [{ A: 0, B: 0 }], [{ A: 0, B: S }]],
    ["control-master-strip-at-unity", [{ A: -6, B: S }, { A: -6, B: -6 }], [{ A: 0, B: S }, { A: -6, B: -6 }]],
  ];

  it("solo-bus-keeps-member-fx-return differs when the FX return is the only path left", () => {
    const id = "solo-bus-keeps-member-fx-return";
    for (const rate of [48000, 44100]) {
      const renders = [mix(rate, { A: FX_PATH_DB, B: S }), mix(rate, { A: GROUP_AND_FX_DB, B: 0 })];
      expect(row(id).judge(renders, ctxFor(id, rate)).status).toBe("differs");
    }
  });
  it("covers every solo row", () => {
    expect(cases.map(([id]) => id)).toEqual(SOLO_TABLE.map(([id]) => id));
  });
  for (const rate of [48000, 44100]) {
    for (const [id, predicted, broken] of cases) {
      it(`${id} at ${rate}: the prediction reads its expected status, a broken engine does not`, () => {
        const subject = row(id);
        expect(subject.judge(predicted.map((gains) => mix(rate, gains)), ctxFor(id, rate)).status).toBe(subject.expected);
        expect(subject.judge(broken.map((gains) => mix(rate, gains)), ctxFor(id, rate)).status).not.toBe(subject.expected);
      });
    }
  }
  it("a solo row whose render carried nothing throws instead of reading every unit silent", () => {
    expect(() => row("solo-mutes-others").judge([mix(48000, {})], ctxFor("solo-mutes-others", 48000))).toThrow(/floor/);
    const id = "solo-on-master-silences-nothing";
    expect(() => row(id).judge([mix(48000, {}), mix(48000, {})], ctxFor(id, 48000))).toThrow(/floor/);
  });
  /** Rows whose likeliest break silences the whole master: a nothing-soloed companion carries the floor */
  const COMPANION_FLOORED = ["solo-member-keeps-bus", "solo-sink-track-keeps-bus", "solo-sink-bus-keeps-track", "solo-silences-sink", "solo-on-master-silences-nothing", "solo-nested-keeps-both-buses", "solo-master-strip-applied"];
  for (const id of COMPANION_FLOORED) {
    it(`${id}: a nothing-soloed companion, and an all-silent main render reads differs, not error`, () => {
      const subject = row(id);
      expect(subject.renders.length).toBe(2);
      expect(Object.values(subject.renders[1].scene.strips ?? {}).some((strip) => strip?.solo === true)).toBe(false);
      const [, companion] = cases.find(([caseId]) => caseId === id)![1];
      for (const rate of [48000, 44100]) {
        expect(subject.judge([mix(rate, {}), mix(rate, companion)], ctxFor(id, rate)).status).toBe("differs");
      }
    });
  }
  it("solo-silences-pre-send does not pass when its companion carries no Pre send (a send that never resolved)", () => {
    const id = "solo-silences-pre-send";
    expect(row(id).judge([mix(48000, { A: 0 }), mix(48000, { A: 0, B: 0, C: 0 })], ctxFor(id, 48000)).status).toBe("differs");
  });
  it("control-solo-as-if-off differs on the silence reader alone: A holds, B is the part that differs", () => {
    const id = "control-solo-as-if-off";
    const verdict = row(id).judge([mix(48000, { A: 0, B: 0 })], ctxFor(id, 48000));
    expect(verdict.status).toBe("differs");
    const parts = verdict.figure.split("; ");
    expect(parts.filter((part) => part.startsWith("B ")).every((part) => /silence line/.test(part))).toBe(true);
    expect(verdict.values["B left.outDb"]).toBeGreaterThan(-30);
    expect(verdict.values["A left.gainDb"]).toBeCloseTo(0, 3);
  });
  it("control-master-strip-at-unity differs on the tone-gain reader alone: only A's gains differ", () => {
    const id = "control-master-strip-at-unity";
    for (const rate of [48000, 44100]) {
      const verdict = row(id).judge([mix(rate, { A: -6, B: S }), mix(rate, { A: -6, B: -6 })], ctxFor(id, rate));
      expect(verdict.status).toBe("differs");
      expect(verdict.values["A left.gainDb"]).toBeCloseTo(-6, 3);
      expect(verdict.values["A right.gainDb"]).toBeCloseTo(-6, 3);
      expect(verdict.values["companion A left.gainDb"]).toBeCloseTo(-6, 3);
      expect(verdict.values["B left.outDb"]).toBeLessThan(-120);
    }
  });
});
