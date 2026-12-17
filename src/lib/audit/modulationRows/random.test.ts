import { describe, expect, it, vi } from "vitest";
import type { RandomModulatorBoxAdapter } from "@opendaw/studio-adapters";
import type { Project } from "@opendaw/studio-core";
import { MotionFloorError } from "../modulationJudges";
import { modGraphIO } from "../modulationGraphIO";
import type { ModRig, ModScene, ProbeKey } from "../modulationScene";
import { rigFixture, standInCopy } from "../modulationSceneFixture";
import type { TransportRender } from "../modulationTransport";
import { laneValueAt } from "./model";
import { RANDOM_ROWS } from "./random";
import { stepTicksOf } from "./stepModel";
import { RATES, renderOfStems, renderRowOf, synthFromTicks } from "./testSynth";
import type { ModGraphRow, ModRender } from "./types";

vi.mock("@opendaw/studio-core", async () => ({
  EffectFactories: (await import("../../../../node_modules/@opendaw/studio-core/dist/EffectFactories.js")).EffectFactories,
}));

const IDS = [
  "random-seed-deterministic", "random-seed-changes", "random-loop-repeats", "random-loop-zero-never", "random-levels-quantise",
  "random-levels-zero-continuous", "random-levels-one", "random-smooth-glides", "random-phase", "random-bias-focus", "macro-no-time-base",
];

const gridOf = (spec: ModRender, rate: number) => ({ rate, bpm: spec.scene.bpm, startPulse: spec.startPulse ?? 0 });

/** A test's own noise, −1..1 per (seed, step): not the engine's hash */
const fakeDraw = (seed: number, k: number): number => {
  const x = Math.sin(seed * 12.9898 + k * 78.233) * 43758.5453;
  return (x - Math.floor(x)) * 2 - 1;
};

interface Noise {
  seed: number;
  loop?: number;
  levels?: number;
  /** Steps the draws are shifted by */
  phaseSteps?: number;
  /** The fraction of a step glided over, along a linear ramp */
  smooth?: number;
}

const drawOf = ({ seed, loop = 0, levels = 0 }: Noise) => (index: number): number => {
  const raw = fakeDraw(seed, loop > 0 ? ((index % loop) + loop) % loop : index);
  // "quantises the output to that many values": an even grid of `levels` values over −1..1, the nearest one taken;
  // fewer than two values leave the draw as it is (the row reading that is random-levels-one)
  if (levels < 2) return raw;
  const grid = Array.from({ length: levels }, (_, k) => -1 + (2 * k) / (levels - 1));
  return grid.reduce((best, level) => (Math.abs(level - raw) < Math.abs(best - raw) ? level : best));
};

/** Each probe from its noise (base 0.5, depth 0.4) */
const synthNoise = (spec: ModRender, rate: number, noise: Partial<Record<ProbeKey, Noise>>): TransportRender =>
  synthFromTicks(spec, rate, (probe, ticks) => {
    const n = noise[probe];
    if (n === undefined) throw new Error(`no noise for ${probe}`);
    const draw = drawOf(n);
    return stepTicksOf(ticks, gridOf(spec, rate), 240, n.phaseSteps ?? 0).map(({ index, fraction }) => {
      const smooth = n.smooth ?? 0;
      const r = smooth <= 0 ? 1 : Math.min(1, fraction / smooth);
      return 0.5 + Math.fround(0.4) * (draw(index - 1) + (draw(index) - draw(index - 1)) * r);
    });
  });

const settingsOf = (scene: ModScene, probe: ProbeKey) => {
  const assignment = scene.assignments.find(({ to }) => "probe" in to && to.probe === probe)!;
  return scene.modulators.find(({ key }) => key === assignment.from)!.settings as Record<string, number>;
};
/** The noise a render's own settings name, `change` applied per probe */
const noiseOf = (spec: ModRender, change: (probe: ProbeKey, noise: Noise) => Noise = (_p, n) => n): Partial<Record<ProbeKey, Noise>> =>
  Object.fromEntries(spec.probes.map((probe) => {
    const s = settingsOf(spec.scene, probe);
    return [probe, change(probe, { seed: s.seed, loop: s.loop, levels: s.levels, smooth: s.smooth, phaseSteps: s.phase * (s.loop > 0 ? s.loop : 1) })];
  }));

describe("RANDOM_ROWS", () => {
  it("lists the spec's rows in order, in the random family, each quoting the manual or citing source", () => {
    expect(RANDOM_ROWS.map((row) => row.id)).toEqual(IDS);
    for (const row of RANDOM_ROWS) {
      expect(row.family).toBe("random");
      expect(row.expected).toBe(row.authority === "manual" ? "as-claimed" : "as-source");
      expect(row.claim).toMatch(row.authority === "manual" ? /^manual §\d+: ".+"/ : /^source: /);
    }
  });
  it("pins Loop 8, Levels 5 and Levels 1 where the plan names them", () => {
    expect(settingsOf(renderRowOf(RANDOM_ROWS, "random-loop-repeats").renders[0].scene, "A").loop).toBe(8);
    expect(settingsOf(renderRowOf(RANDOM_ROWS, "random-levels-quantise").renders[0].scene, "A").levels).toBe(5);
    expect(settingsOf(renderRowOf(RANDOM_ROWS, "random-levels-one").renders[0].scene, "A").levels).toBe(1);
  });
});

/** Each row: the noise its claim describes holds; the defect it names differs */
const CASES: Record<string, { holds: (spec: ModRender) => Partial<Record<ProbeKey, Noise>>; defects: Record<string, (spec: ModRender) => Partial<Record<ProbeKey, Noise>>> }> = {
  "random-seed-deterministic": {
    holds: (spec) => noiseOf(spec),
    defects: {
      "B drawing another sequence from the same seed": (spec) => noiseOf(spec, (p, n) => (p === "B" ? { ...n, seed: n.seed + 1 } : n)),
      // a generator started with the render draws its first steps again from wherever the render starts
      "a running generator": (spec) => noiseOf(spec, (_p, n) => ({ ...n, phaseSteps: -(spec.startPulse ?? 0) / 240 })),
    },
  },
  "random-seed-changes": {
    holds: (spec) => noiseOf(spec),
    defects: { "the seed changing nothing": (spec) => noiseOf(spec, (_p, n) => ({ ...n, seed: 4242 })) },
  },
  "random-loop-repeats": {
    holds: (spec) => noiseOf(spec),
    defects: {
      "a loop of 4": (spec) => noiseOf(spec, (_p, n) => ({ ...n, loop: 4 })),
      "no loop": (spec) => noiseOf(spec, (_p, n) => ({ ...n, loop: 0 })),
    },
  },
  "random-loop-zero-never": {
    holds: (spec) => noiseOf(spec),
    defects: { "a loop of 8": (spec) => noiseOf(spec, (_p, n) => ({ ...n, loop: 8 })) },
  },
  "random-levels-quantise": {
    holds: (spec) => noiseOf(spec),
    defects: {
      "six levels": (spec) => noiseOf(spec, (_p, n) => ({ ...n, levels: 6 })),
      "continuous": (spec) => noiseOf(spec, (_p, n) => ({ ...n, levels: 0 })),
    },
  },
  "random-levels-zero-continuous": {
    holds: (spec) => noiseOf(spec),
    defects: { "32 levels": (spec) => noiseOf(spec, (_p, n) => ({ ...n, levels: 32 })) },
  },
  "random-levels-one": {
    // the manual's reading: one value; the engine's (expected to be measured): continuous
    holds: (spec) => noiseOf(spec, (p, n) => (p === "A" ? { ...n, levels: 2, loop: 1 } : n)),
    defects: { "continuous below two levels": (spec) => noiseOf(spec, (p, n) => (p === "A" ? { ...n, levels: 0 } : n)) },
  },
  "random-smooth-glides": {
    holds: (spec) => noiseOf(spec),
    defects: {
      "hard steps": (spec) => noiseOf(spec, (p, n) => (p === "A" ? { ...n, smooth: 0 } : n)),
      "a glide over half the step": (spec) => noiseOf(spec, (p, n) => (p === "A" ? { ...n, smooth: 0.5 } : n)),
    },
  },
  "random-phase": {
    holds: (spec) => noiseOf(spec),
    defects: { "Phase scaled within one step": (spec) => noiseOf(spec, (p, n) => (p === "A" ? { ...n, phaseSteps: 0.25 } : n)) },
  },
};

for (const [id, { holds, defects }] of Object.entries(CASES)) {
  describe(id, () => {
    const row = renderRowOf(RANDOM_ROWS, id);
    for (const rate of RATES) {
      it(`reads ${row.expected} on the noise its claim describes at ${rate} Hz`, () => {
        const verdict = row.judge(row.renders.map((spec) => synthNoise(spec, rate, holds(spec))), { rate });
        expect(verdict.status, verdict.figure).toBe("as-claimed");
      });
      for (const [what, defect] of Object.entries(defects)) {
        it(`differs on ${what} at ${rate} Hz`, () => {
          const verdict = row.judge(row.renders.map((spec) => synthNoise(spec, rate, defect(spec))), { rate });
          expect(verdict.status, verdict.figure).toBe("differs");
        });
      }
    }
    it("throws on still probes", () => {
      const still = row.renders.map((spec) => renderOfStems(spec.probes.map(() => new Float32Array(Math.ceil((spec.seconds ?? 1) * 48000)).fill(0.5))));
      expect(() => row.judge(still, { rate: 48000 })).toThrow();
    });
  });
}

describe("random-levels-one", () => {
  it("throws MotionFloorError when the Levels-0 companion B does not move either", () => {
    const row = renderRowOf(RANDOM_ROWS, "random-levels-one");
    const spec = row.renders[0];
    const frames = Math.ceil((spec.seconds ?? 1) * 48000);
    expect(() => row.judge([renderOfStems([new Float32Array(frames).fill(0.6), new Float32Array(frames).fill(0.5)])], { rate: 48000 })).toThrow(MotionFloorError);
  });
});

describe("macro-no-time-base", () => {
  const row = renderRowOf(RANDOM_ROWS, "macro-no-time-base");
  const spec = row.renders[0];
  const lane = spec.scene.lanes![0].points;
  const model = (rate: number, laneAt: (frame: number) => number, a: (frame: number) => number = () => 0.5 + Math.fround(0.4) * (2 * Math.fround(0.8) - 1)) =>
    synthFromTicks(spec, rate, (probe, ticks) => ticks.map((tick) => (probe === "A" ? a(tick.frame) : 0.5 + Math.fround(0.4) * (2 * laneAt(tick.frame) - 1))));
  const pulseAt = (rate: number, frame: number) => frame * 240 * 960 / (60 * rate);
  for (const rate of RATES) {
    it(`holds on its model (A still at its value, B on its lane at each quantum's start) at ${rate} Hz`, () => {
      const verdict = row.judge([model(rate, (frame) => laneValueAt(lane, pulseAt(rate, Math.floor(frame / 128) * 128)))], { rate });
      expect(verdict.status, verdict.figure).toBe("as-claimed");
    });
    it(`differs when A moves with a time base of its own at ${rate} Hz`, () => {
      const verdict = row.judge([model(rate, (frame) => laneValueAt(lane, pulseAt(rate, Math.floor(frame / 128) * 128)),
        (frame) => 0.74 + 0.1 * Math.sin(frame / 2000))], { rate });
      expect(verdict.status, verdict.figure).toBe("differs");
    });
    it(`differs when B ignores its lane's value at ${rate} Hz`, () => {
      const verdict = row.judge([model(rate, (frame) => 0.25 + 0.5 * pulseAt(rate, frame) / 3840)], { rate });
      expect(verdict.status, verdict.figure).toBe("differs");
    });
  }
});

describe("random-bias-focus", () => {
  const row = RANDOM_ROWS.find((candidate) => candidate.id === "random-bias-focus") as ModGraphRow;
  const io = (rate: number, ignoreFocus: boolean) => {
    const live = rigFixture();
    return modGraphIO(() => ({ copy: standInCopy(live.project), rig: live.rig }), async (project: Project, _rig: ModRig, probes: readonly ProbeKey[], seconds: number) => {
      const adapters = project.api.modulation.adapters() as unknown as RandomModulatorBoxAdapter[];
      const spec = { probes, seconds, scene: { bpm: project.timelineBox.bpm.getValue() } };
      return synthFromTicks(spec, rate, (probe, ticks) => {
        // the stand-in's engine: A draws through its own adapter, or through B's (Focus 0) when it ignores Focus
        const adapter = adapters[ignoreFocus ? 1 : probes.indexOf(probe)];
        return stepTicksOf(ticks, { rate, bpm: 240, startPulse: 0 }, 240, 0).map(({ index }) => 0.5 + Math.fround(0.4) * adapter.draw(index));
      });
    }, rate);
  };
  for (const rate of RATES) {
    it(`reads as-source on the adapters' draws at ${rate} Hz`, async () => {
      const verdict = await row.check(io(rate, false));
      expect(verdict.status, verdict.figure).toBe("as-source");
    });
    it(`differs when the engine ignores Focus at ${rate} Hz`, async () => {
      const verdict = await row.check(io(rate, true));
      expect(verdict.status, verdict.figure).toBe("differs");
    });
  }
});

/** A render whose probe A holds `draw(step)` per step at base 0.5, depth 0.4 */
const synthDraws = (spec: ModRender, rate: number, draw: (index: number) => number): TransportRender =>
  synthFromTicks(spec, rate, (_probe, ticks) => stepTicksOf(ticks, gridOf(spec, rate), 240, 0).map(({ index }) => 0.5 + Math.fround(0.4) * draw(index)));

describe("random-levels-zero-continuous compares bit for bit", () => {
  const row = renderRowOf(RANDOM_ROWS, "random-levels-zero-continuous");
  const spec = row.renders[0];
  const base = (index: number) => fakeDraw(4242, index);
  for (const rate of RATES) {
    it(`holds when two steps draw 1.6e-6 apart (seed 4242's steps 18 and 45 in the engine's mirror) at ${rate} Hz`, () => {
      const verdict = row.judge([synthDraws(spec, rate, (i) => (i === 45 ? base(18) + 1.6e-6 : base(i)))], { rate });
      expect(verdict.status, verdict.figure).toBe("as-claimed");
      expect(verdict.figure).toContain("no value shared");
      expect(verdict.figure).toMatch(/nearest distinct values: steps (18 and 45|45 and 18)/);
    });
    it(`differs on one value drawn twice, naming the steps and the value at ${rate} Hz`, () => {
      const verdict = row.judge([synthDraws(spec, rate, (i) => (i === 45 ? base(18) : base(i)))], { rate });
      expect(verdict.status, verdict.figure).toBe("differs");
      expect(verdict.figure).toContain("47 distinct values");
      expect(verdict.figure).toContain("shared: steps 18, 45 at");
    });
  }
});

describe("random-levels-one connectivity", () => {
  for (const rate of RATES) {
    it(`differs when A is disconnected (its base throughout), though that is one value at ${rate} Hz`, () => {
      const row = renderRowOf(RANDOM_ROWS, "random-levels-one");
      const spec = row.renders[0];
      const b = synthNoise(spec, rate, noiseOf(spec));
      const frames = b.channels[2].length;
      const render = renderOfStems([new Float32Array(frames).fill(0.5), b.channels[2]]);
      const verdict = row.judge([render], { rate });
      expect(verdict.status, verdict.figure).toBe("differs");
      expect(verdict.figure).toContain("one value holds");
      expect(verdict.figure).toContain("sit at its unmodulated base");
    });
  }
});

describe("random-levels-one figure", () => {
  for (const rate of RATES) {
    it(`counts the distinct values bit for bit at ${rate} Hz`, () => {
      const row = renderRowOf(RANDOM_ROWS, "random-levels-one");
      const spec = row.renders[0];
      const render = synthNoise(spec, rate, noiseOf(spec, (p, n) => (p === "A" ? { ...n, levels: 0 } : n)));
      const verdict = row.judge([render], { rate });
      expect(verdict.status).toBe("differs");
      expect(verdict.figure).toMatch(/Levels 1 on A: 48 distinct values \(bit for bit\) in 48 steps, one expected/);
    });
  }
});

describe("random-phase figure", () => {
  const row = renderRowOf(RANDOM_ROWS, "random-phase");
  for (const rate of RATES) {
    it(`names the grid and shift the render uses when Phase moves A a quarter step at ${rate} Hz`, () => {
      const spec = row.renders[0];
      const verdict = row.judge([synthNoise(spec, rate, noiseOf(spec, (p, n) => (p === "A" ? { ...n, phaseSteps: 0.25 } : n)))], { rate });
      expect(verdict.status).toBe("differs");
      expect(verdict.figure).toContain("A is held on the grid offset 0.25 step and plays at its step k what B plays at step k + 0");
    });
  }
});
