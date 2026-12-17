import { describe, expect, it } from "vitest";
import { LevelFloorError } from "./audioEffectSemanticsJudges";
import { CONTRACT_REGION_PULSES } from "./instrumentContractBuilders";
import { ReaderRefusedError } from "./instrumentContractJudges";
import { PROFILES } from "./instrumentContractProfiles";
import {
  CONTRACT_ROWS,
  NOTE_PULSE,
  OFFGRID_BPM,
  OFFGRID_PULSE,
  REGION_PULSES,
  resolveContractRows,
  SceneCache,
  type Check,
  type ContractRow,
} from "./instrumentContractRows";
import { noteFrame, type Scene, type StereoRender } from "./instrumentContractTypes";

const RATES = [48000, 44100] as const;

const rowsOf = (instrument: string, check: Check): ContractRow[] =>
  CONTRACT_ROWS.filter((row) => row.instrument === instrument && row.check === check);

const zeros = (seconds: number, rate: number): StereoRender => {
  const frames = Math.floor(seconds * rate);
  return { left: new Float32Array(frames), right: new Float32Array(frames), rate };
};

/** A sine from `fromFrame` on: loud enough for every level floor, starting at phase 0 */
const toneFrom = (seconds: number, rate: number, fromFrame: number, hz = 261.63): StereoRender => {
  const r = zeros(seconds, rate);
  for (let i = fromFrame; i < r.left.length; i++) r.left[i] = r.right[i] = 0.5 * Math.sin((2 * Math.PI * hz * (i - fromFrame)) / rate);
  return r;
};

const CONTROL_IDS = [
  "control-pitch-rule-semitone",
  "control-pitch-partials-key-71",
  "control-pitch-band-shift-key-71",
  "control-onset-quantum-late",
  "control-onset-offgrid-quantum-late",
  "control-release-inside-note",
  "control-determinism-velocities",
  "control-tuning-ignores-keys",
  "control-tuning-follows-same-a4",
  "control-tune-default",
  "control-velocity-same",
  "control-varies-rim",
  "control-composite-layer-minus-6",
  "control-level-floor",
];

describe("CONTRACT_ROWS", () => {
  it("has unique ids", () => {
    const ids = CONTRACT_ROWS.map((row) => row.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("mirrors the rig's region length", () => {
    expect(REGION_PULSES).toBe(CONTRACT_REGION_PULSES);
  });

  it("gives every profile the checks every profile has", () => {
    for (const profile of PROFILES) {
      for (const check of ["idle", "onset", "onset-offgrid", "tuning", "release", "release-zero", "determinism", "determinism-twin", "velocity"] as const) {
        expect(rowsOf(profile.id, check).length, `${check}-${profile.id}`).toBeGreaterThanOrEqual(1);
      }
    }
  });

  it("gives pitch to every tracked profile (all but the shaker), tune where a control exists, varies where claimed", () => {
    for (const profile of PROFILES) {
      expect(rowsOf(profile.id, "pitch").length, profile.id).toBe(profile.pitch.kind === "tracked" ? 1 : 0);
      expect(rowsOf(profile.id, "tune").length, profile.id).toBe(profile.tuneControl === null ? 0 : 1);
      expect(rowsOf(profile.id, "varies").length, profile.id).toBe(profile.variesPerNote === null ? 0 : 1);
    }
    expect(rowsOf("drum-shaker", "pitch")).toHaveLength(0);
  });

  it("makes the idle row the gate, and only it", () => {
    for (const row of CONTRACT_ROWS) expect(row.gate === true, row.id).toBe(row.check === "idle");
  });

  it("orders profile rows, then composite-identity, then controls", () => {
    const checks = CONTRACT_ROWS.map((row) => row.check);
    const identity = checks.indexOf("composite-identity");
    const firstControl = checks.indexOf("control");
    expect(identity).toBeGreaterThan(0);
    expect(checks.lastIndexOf("composite-identity")).toBe(identity);
    expect(firstControl).toBe(identity + 1);
    expect(checks.slice(firstControl).every((check) => check === "control")).toBe(true);
  });

  it("puts one note alone in every A/B scene; two identical notes only in varies; none in idle", () => {
    for (const row of CONTRACT_ROWS) {
      for (const scene of row.scenes) {
        const expected = row.check === "idle" || row.id === "control-level-floor" ? 0 : row.check === "varies" || row.id === "control-varies-rim" ? 2 : 1;
        expect(scene.notes.length, row.id).toBe(expected);
        for (const note of scene.notes) {
          expect(note.positionPpqn + note.durationPpqn, row.id).toBeLessThanOrEqual(REGION_PULSES);
        }
      }
    }
    for (const row of CONTRACT_ROWS.filter((r) => r.check === "varies" || r.id === "control-varies-rim")) {
      const [a, b] = row.scenes[0].notes;
      expect({ ...a, positionPpqn: 0 }).toEqual({ ...b, positionPpqn: 0 });
      expect(b.positionPpqn).toBeGreaterThan(a.positionPpqn);
    }
  });

  it("spaces the varies notes so the first is over before the second starts", () => {
    for (const row of CONTRACT_ROWS.filter((r) => r.check === "varies")) {
      const profile = PROFILES.find((p) => p.id === row.instrument)!;
      const scene = row.scenes[0];
      const [a, b] = scene.notes;
      const beatSeconds = 60 / scene.bpm;
      const startA = (a.positionPpqn / 960) * beatSeconds;
      const endA = startA + (profile.sustains ? (a.durationPpqn / 960) * beatSeconds : 0);
      const startB = (b.positionPpqn / 960) * beatSeconds;
      expect(startB - endA, row.id).toBeGreaterThanOrEqual(profile.releaseLimitSeconds);
    }
  });

  it("renders determinism's second scene past the cache, the first through it", () => {
    for (const row of CONTRACT_ROWS.filter((r) => r.check === "determinism")) {
      expect(row.scenes).toHaveLength(2);
      expect(row.scenes[0].fresh).toBeUndefined();
      expect(row.scenes[1].fresh).toBe(true);
      expect({ ...row.scenes[1], fresh: undefined }).toEqual({ ...row.scenes[0], fresh: undefined });
    }
  });

  it("reports determinism-twin on the twin unit", () => {
    for (const row of CONTRACT_ROWS.filter((r) => r.check === "determinism-twin")) {
      expect(row.expected).toBe("reported");
      expect(row.scenes.map((s) => s.variant)).toEqual(["main", "twin"]);
    }
  });

  it("sets expected from the authority, reported rows and controls", () => {
    for (const row of CONTRACT_ROWS) {
      if (row.check === "control") expect(row.expected, row.id).toBe("differs");
      else if (row.expected !== "reported") {
        expect(row.expected, row.id).toBe(row.authority.kind === "manual" ? "as-claimed" : "as-source");
      }
    }
    for (const profile of PROFILES) {
      const zero = rowsOf(profile.id, "release-zero")[0];
      expect(zero.expected, zero.id).toBe(profile.exactZero.judged ? "as-source" : "reported");
    }
  });

  it("holds every listed positive control, expecting differs", () => {
    const controls = CONTRACT_ROWS.filter((row) => row.check === "control");
    expect(controls.map((row) => row.id).sort()).toEqual([...CONTROL_IDS].sort());
    for (const row of controls) expect(row.expected).toBe("differs");
  });

  it("places the off-grid note on a fractional frame at both rates", () => {
    expect(OFFGRID_PULSE % 10).not.toBe(0);
    for (const rate of RATES) {
      const exact = (OFFGRID_PULSE * rate * 60) / (OFFGRID_BPM * 960);
      expect(Number.isInteger(exact), String(rate)).toBe(false);
    }
    for (const row of CONTRACT_ROWS.filter((r) => r.check === "onset-offgrid")) {
      expect(row.scenes[0].bpm).toBe(OFFGRID_BPM);
      expect(row.scenes[0].notes[0].positionPpqn).toBe(OFFGRID_PULSE);
    }
  });

  it("reads every window inside its scenes at both rates (all-zero renders reach the level floor, not a window error)", async () => {
    for (const rate of RATES) {
      for (const row of CONTRACT_ROWS) {
        const renders = row.scenes.map((scene) => zeros(scene.seconds, rate));
        try {
          const verdict = await row.judge(renders, rate);
          // an all-zero render passes only the idle gate, and reports where a row reports
          if (row.check === "idle") expect(verdict.status, row.id).toBe("as-source");
          else if (row.check === "control") expect(verdict.status, row.id).toBe("differs");
          else expect(verdict.status, `${row.id} at ${rate}`).toBe("reported");
        } catch (error) {
          expect(
            error instanceof LevelFloorError || error instanceof ReaderRefusedError,
            `${row.id} at ${rate}: ${String(error)}`,
          ).toBe(true);
        }
      }
    }
  });

  it("never lets an all-zero render read OK on a judged row", async () => {
    for (const row of CONTRACT_ROWS.filter((r) => r.check !== "idle" && r.expected !== "reported" && r.check !== "control")) {
      const renders = row.scenes.map((scene) => zeros(scene.seconds, 48000));
      await expect(Promise.resolve().then(() => row.judge(renders, 48000)), row.id).rejects.toThrow();
    }
  });

  it("reads a phase-0 tone from the note frame as on time and one frame later as late, and the level-floor control as differs", async () => {
    const rate = 48000;
    const onset = rowsOf("vaporisateur", "onset")[0];
    const nf = noteFrame(NOTE_PULSE, 120, rate);
    const verdict = await onset.judge([toneFrom(onset.scenes[0].seconds, rate, nf)], rate);
    expect(verdict.status).toBe("as-source");
    const late = await onset.judge([toneFrom(onset.scenes[0].seconds, rate, nf + 1)], rate);
    expect(late.status).toBe("differs");
    const floor = CONTRACT_ROWS.find((row) => row.id === "control-level-floor")!;
    const zero = await floor.judge(floor.scenes.map((s) => zeros(s.seconds, rate)), rate);
    expect(zero.status).toBe("differs");
  });

  it("judges the playfield pitch on key 60's absolute f0 and a silent key 72", async () => {
    const rate = 48000;
    const row = rowsOf("playfield", "pitch")[0];
    expect(row.scenes.map((s) => s.notes[0].key)).toEqual([60, 72]);
    const nf = noteFrame(NOTE_PULSE, 120, rate);
    const [s60, s72] = row.scenes;
    const ok = await row.judge([toneFrom(s60.seconds, rate, nf, 440), zeros(s72.seconds, rate)], rate);
    expect(ok.status).toBe("as-claimed");
    const off = await row.judge([toneFrom(s60.seconds, rate, nf, 445), zeros(s72.seconds, rate)], rate);
    expect(off.status).toBe("differs");
    const sounding = await row.judge([toneFrom(s60.seconds, rate, nf, 440), toneFrom(s72.seconds, rate, nf, 880)], rate);
    expect(sounding.status).toBe("differs");
  });

  it("applies each check's overrides to both renders, and the tune control after them", () => {
    for (const profile of PROFILES) {
      const tune = rowsOf(profile.id, "tune")[0];
      if (tune !== undefined && profile.tuneControl !== null) {
        const base = profile.overrides.tune ?? [];
        expect(tune.scenes[0].overrides).toEqual(base);
        expect(tune.scenes[1].overrides.slice(0, base.length)).toEqual(base);
        expect(tune.scenes[1].overrides.at(-1)).toMatchObject({ path: profile.tuneControl.path, value: profile.tuneControl.value });
      }
      for (const check of ["pitch", "tuning", "velocity"] as const) {
        for (const row of rowsOf(profile.id, check)) {
          for (const scene of row.scenes) expect(scene.overrides, row.id).toEqual(profile.overrides[check] ?? []);
        }
      }
      for (const check of ["onset", "release", "determinism", "varies", "idle"] as const) {
        for (const row of rowsOf(profile.id, check)) for (const scene of row.scenes) expect(scene.overrides, row.id).toEqual([]);
      }
    }
  });

  it("shares the default scene between onset, release, determinism and the unmodified A/B renders", () => {
    const onset = rowsOf("vaporisateur", "onset")[0].scenes[0];
    const share = (check: Check) => rowsOf("vaporisateur", check)[0].scenes[0];
    for (const check of ["release", "release-zero", "determinism", "pitch", "tuning", "velocity", "tune"] as const) {
      expect(share(check), check).toEqual(onset);
    }
  });
});

describe("resolveContractRows", () => {
  it("returns every row unfiltered", () => {
    expect(resolveContractRows(null, null)).toBe(CONTRACT_ROWS);
    expect(resolveContractRows("all", "all")).toBe(CONTRACT_ROWS);
  });

  it("leaves out the controls under an instrument filter", () => {
    const rows = resolveContractRows("drum-kick", null);
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((row) => row.instrument === "drum-kick" && row.check !== "control")).toBe(true);
  });

  it("selects only controls under the control check", () => {
    const rows = resolveContractRows(null, "control");
    expect(rows.map((row) => row.id).sort()).toEqual([...CONTROL_IDS].sort());
  });

  it("leaves out controls under another check filter", () => {
    const rows = resolveContractRows(null, "onset");
    expect(rows.length).toBe(PROFILES.length);
    expect(rows.every((row) => row.check === "onset")).toBe(true);
  });

  it("refuses an unknown instrument or check", () => {
    expect(() => resolveContractRows("theremin", null)).toThrow(/unknown instrument/);
    expect(() => resolveContractRows(null, "loudness")).toThrow(/unknown check/);
  });
});

describe("SceneCache", () => {
  const scene: Scene = {
    instrument: "neon", notes: [{ positionPpqn: 3840, durationPpqn: 960, key: 60, velocity: 1 }], bpm: 120,
    baseFrequency: 440, overrides: [], seconds: 3, variant: "main",
  };
  const render = (count: { n: number }) => async (): Promise<StereoRender> => {
    count.n++;
    return zeros(0.01, 48000);
  };

  it("renders two equal scenes once", async () => {
    const cache = new SceneCache();
    const count = { n: 0 };
    const a = await cache.get(scene, render(count));
    const b = await cache.get({ ...scene, notes: [{ ...scene.notes[0] }] }, render(count));
    expect(count.n).toBe(1);
    expect(b).toBe(a);
  });

  it("renders a fresh scene every time and never stores it", async () => {
    const cache = new SceneCache();
    const count = { n: 0 };
    await cache.get({ ...scene, fresh: true }, render(count));
    await cache.get({ ...scene, fresh: true }, render(count));
    expect(count.n).toBe(2);
    await cache.get(scene, render(count));
    expect(count.n).toBe(3);
  });

  it("renders different scenes apart", async () => {
    const cache = new SceneCache();
    const count = { n: 0 };
    await cache.get(scene, render(count));
    await cache.get({ ...scene, baseFrequency: 466.16 }, render(count));
    expect(count.n).toBe(2);
  });
});
