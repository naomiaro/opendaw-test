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
  gateAdded,
  judgeExactZeroFrom,
  resolveContractRows,
  SceneCache,
  variesSecondPulse,
  type Check,
  type ContractRow,
} from "./instrumentContractRows";
import { noteFrame, sceneKey, type Scene, type StereoRender } from "./instrumentContractTypes";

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
  it("names the scene and render counts the note gives (Rows): 397 references, 215 renders, 22 forced, about 870 s", () => {
    let refs = 0, forced = 0, seconds = 0;
    const distinct = new Map<string, number>();
    for (const row of CONTRACT_ROWS) {
      for (const scene of row.scenes) {
        refs++;
        if (scene.fresh === true) {
          forced++;
          seconds += scene.seconds;
        } else distinct.set(sceneKey(scene), scene.seconds);
      }
    }
    for (const s of distinct.values()) seconds += s;
    expect({ refs, renders: distinct.size + forced, forced }).toEqual({ refs: 397, renders: 215, forced: 22 });
    expect(Math.round(seconds)).toBe(870);
  });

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

  it("puts one note alone in every A/B scene; two identical notes only in varies; none in idle; a profile's hits in its pitch scenes", () => {
    const hitsOf = (row: ContractRow): number | undefined => {
      const profile = PROFILES.find((p) => p.id === row.instrument);
      const pitchScene = ["pitch", "tune", "tuning"].includes(row.check) || row.id === "control-pitch-band-shift-key-71";
      return pitchScene ? profile?.pitchHits?.count : undefined;
    };
    for (const row of CONTRACT_ROWS) {
      for (const scene of row.scenes) {
        const expected =
          row.check === "idle" || row.id === "control-level-floor" ? 0
          : row.check === "varies" || row.id === "control-varies-rim" ? 2
          : hitsOf(row) ?? 1;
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

  it("plays the clap's pitch, tune and tuning scenes as eight identical hits, each starting after the last one's release", () => {
    const clap = PROFILES.find((p) => p.id === "drum-clap")!;
    expect(clap.pitchHits?.count).toBe(8);
    const rows = [...(["pitch", "tune", "tuning"] as const).flatMap((check) => rowsOf("drum-clap", check)),
      CONTRACT_ROWS.find((r) => r.id === "control-pitch-band-shift-key-71")!];
    expect(rows).toHaveLength(4);
    for (const row of rows) {
      for (const scene of row.scenes) {
        expect(scene.notes, row.id).toHaveLength(8);
        const beat = 60 / scene.bpm;
        for (let k = 1; k < scene.notes.length; k++) {
          const { positionPpqn, ...rest } = scene.notes[k];
          const { positionPpqn: previous, ...first } = scene.notes[k - 1];
          expect(rest, row.id).toEqual(first);
          expect(((positionPpqn - previous) / 960) * beat, row.id).toBeGreaterThanOrEqual(clap.pitchHits!.releaseSeconds);
        }
        const last = scene.notes.at(-1)!;
        expect(scene.seconds, row.id).toBeGreaterThan((last.positionPpqn / 960) * beat + clap.pitchWindowMs[1] / 1000);
      }
    }
  });

  it("reads the clap's octave on all eight hits' windows summed", async () => {
    const rate = 48000;
    const row = rowsOf("drum-clap", "pitch")[0];
    const [s60, s72] = row.scenes;
    // the same noise through a band at 500 Hz and an octave up, in each hit's window; silence between the hits
    const render = (scene: Scene, hz: number): StereoRender => {
      const r = zeros(scene.seconds, rate);
      scene.notes.forEach((note, k) => {
        const from = noteFrame(note.positionPpqn, scene.bpm, rate);
        let state = 99 + k, y1 = 0, y2 = 0, x1 = 0, x2 = 0;
        const w = (2 * Math.PI * hz) / rate, alpha = Math.sin(w) / 4, a0 = 1 + alpha;
        for (let i = 0; i < 1.2 * rate; i++) {
          state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
          const x = state / 4294967296 - 0.5;
          const y = (alpha / a0) * x - (alpha / a0) * x2 + ((2 * Math.cos(w)) / a0) * y1 - ((1 - alpha) / a0) * y2;
          x2 = x1; x1 = x; y2 = y1; y1 = y;
          r.left[from + i] = r.right[from + i] = 0.8 * y;
        }
      });
      return r;
    };
    const verdict = await row.judge([render(s60, 500), render(s72, 1000)], rate);
    expect(verdict.values.windows).toBe(8);
    expect(verdict.status).toBe("as-claimed");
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

  it("spaces the varies notes an even number of beats apart (the same quantum phase at 48 kHz)", () => {
    for (const row of CONTRACT_ROWS.filter((r) => r.check === "varies" || r.id === "control-varies-rim")) {
      const [a, b] = row.scenes[0].notes;
      const beats = (b.positionPpqn - a.positionPpqn) / 960;
      expect(Number.isInteger(beats) && beats % 2 === 0, `${row.id}: ${beats} beats`).toBe(true);
      // 24 000 frames a beat at 120 bpm and 48 kHz: an even count of beats is a whole count of quanta
      expect(((beats * 24000) / 128) % 1, row.id).toBe(0);
      expect(b.positionPpqn).toBe(variesSecondPulse(PROFILES.find((p) => p.id === row.instrument)!));
    }
  });

  /** One render holding `note` at the default note frame and again at the varies row's second note */
  const twoNotes = (row: ContractRow, rate: number, note: (i: number) => number, second: (i: number) => number = note) => {
    const r = zeros(row.scenes[0].seconds, rate);
    const [n1, n2] = row.scenes[0].notes;
    const f1 = noteFrame(n1.positionPpqn, 120, rate), f2 = noteFrame(n2.positionPpqn, 120, rate);
    for (let i = 0; i < f2 - f1; i++) {
      r.left[f1 + i] = r.right[f1 + i] = note(i);
      r.left[f2 + i] = r.right[f2 + i] = second(i);
    }
    return r;
  };
  const hit = (i: number) => 0.5 * Math.sin((2 * Math.PI * 476 * i) / 48000) * Math.exp(-i / 2000);

  it("judges the rim's repeats on the repeat floor: a residue from filter state carried between hits still repeats", async () => {
    const row = CONTRACT_ROWS.find((r) => r.id === "varies-drum-rim")!;
    const residue = (i: number) => Math.fround(hit(i) + 1e-9 * Math.exp(-i / 500));
    const carried = twoNotes(row, 48000, hit, residue);
    const verdict = await row.judge([carried], 48000);
    expect(verdict.status).toBe(row.expected);
    expect(verdict.values.bitIdentical).toBe("no");
    const louder = twoNotes(row, 48000, hit, (i) => hit(i) * 1.001);
    expect((await row.judge([louder], 48000)).status).toBe("differs");
    // the control judges the same carried residue as varying: it must read differs
    const control = CONTRACT_ROWS.find((r) => r.id === "control-varies-rim")!;
    expect((await control.judge([carried], 48000)).status).toBe("differs");
  });

  it("judges a varying instrument's notes as varying only when they differ audibly", async () => {
    const row = CONTRACT_ROWS.find((r) => r.id === "varies-drum-hat")!;
    const oneBit = twoNotes(row, 48000, hit, (i) => (i === 100 ? Math.fround(hit(i)) + 2 ** -30 : hit(i)));
    expect((await row.judge([oneBit], 48000)).status).toBe("differs");
    const other = twoNotes(row, 48000, hit, (i) => 0.5 * Math.sin((2 * Math.PI * 476 * i) / 48000 + 1) * Math.exp(-i / 2000));
    expect((await row.judge([other], 48000)).status).toBe(row.expected);
  });

  it("judges Guitar's pitch within its own tolerance, Vaporisateur's within the reader's", async () => {
    const rate = 48000;
    const nf = noteFrame(NOTE_PULSE, 120, rate);
    const c4 = 440 * 2 ** (-9 / 12), sharp = 2 ** (3 / 1200);
    for (const [id, expected] of [["guitar", "as-source"], ["vaporisateur", "differs"]] as const) {
      const row = rowsOf(id, "pitch")[0];
      const [s60, s72] = row.scenes;
      const verdict = await row.judge([toneFrom(s60.seconds, rate, nf, c4 * sharp), toneFrom(s72.seconds, rate, nf, 2 * c4 * sharp)], rate);
      expect(verdict.status, id).toBe(expected);
    }
  });

  it("judges the perc's pitch on f0 at 120 Hz", async () => {
    const rate = 48000;
    const row = rowsOf("drum-perc", "pitch")[0];
    const nf = noteFrame(NOTE_PULSE, 120, rate);
    const [s60, s72] = row.scenes;
    const verdict = await row.judge([toneFrom(s60.seconds, rate, nf, 120), toneFrom(s72.seconds, rate, nf, 240)], rate);
    expect(verdict.status).toBe("as-claimed");
    expect(verdict.values.reader).toBe("f0");
  });

  it("cites the channel strip's unity law for the Composite identity row", () => {
    const row = CONTRACT_ROWS.find((r) => r.id === "composite-identity")!;
    expect(row.authority.kind).toBe("source");
    expect(row.authority.where).toMatch(/channel_strip\.rs:118-124/);
    expect(row.authority.where).toMatch(/math\/src\/lib\.rs:130-132/);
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

  it("judges Cubed's idle, onset and release against its idle floor, and reports release-zero as never exact", async () => {
    // Cubed's VCA leaks the free-running oscillator with no note (device-cubed/src/voice.rs:447, generated.rs:116)
    const floor = PROFILES.find((profile) => profile.id === "cubed")?.idleFloor?.peakDb;
    expect(floor).toBe(-85);
    const humDb = -88.69; // the first run's idle peak, both rates
    for (const rate of RATES) {
      const withHum = (r: StereoRender): StereoRender => {
        for (let i = 0; i < r.left.length; i++) {
          const hum = 10 ** (humDb / 20) * Math.sin((2 * Math.PI * 65.4 * i) / rate);
          r.left[i] += hum;
          r.right[i] += hum;
        }
        return r;
      };
      const idle = rowsOf("cubed", "idle")[0];
      expect((await idle.judge([withHum(zeros(idle.scenes[0].seconds, rate))], rate)).status, `idle at ${rate}`).toBe("as-source");
      const nf = noteFrame(NOTE_PULSE, 120, rate);
      const onset = rowsOf("cubed", "onset")[0];
      expect((await onset.judge([withHum(toneFrom(onset.scenes[0].seconds, rate, nf))], rate)).status, `onset at ${rate}`).toBe("as-source");
      const offgrid = rowsOf("cubed", "onset-offgrid")[0];
      const nfOff = noteFrame(OFFGRID_PULSE, OFFGRID_BPM, rate);
      expect((await offgrid.judge([withHum(toneFrom(offgrid.scenes[0].seconds, rate, nfOff))], rate)).status).toBe("as-source");
      // a held note to its note-off, then the hum alone
      const release = rowsOf("cubed", "release")[0];
      const held = toneFrom(release.scenes[0].seconds, rate, nf);
      const off = noteFrame(NOTE_PULSE + 960, 120, rate);
      held.left.fill(0, off);
      held.right.fill(0, off);
      expect((await release.judge([withHum(held)], rate)).status, `release at ${rate}`).toBe("as-source");
      const zero = rowsOf("cubed", "release-zero")[0];
      expect(zero.expected).toBe("reported");
      expect(zero.claim).toMatch(/never exactly 0/);
    }
  });

  it("keeps every other instrument's idle row on exact silence", async () => {
    for (const row of CONTRACT_ROWS.filter((r) => r.check === "idle" && r.instrument !== "cubed")) {
      const r = zeros(row.scenes[0].seconds, 48000);
      r.left[100] = 1e-30;
      expect((await row.judge([r], 48000)).status, row.id).toBe("differs");
    }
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
        const kept = base.filter((override) => override.path !== profile.tuneControl?.path);
        expect(tune.scenes[0].overrides).toEqual(base);
        expect(tune.scenes[1].overrides.slice(0, kept.length)).toEqual(kept);
        expect(tune.scenes[1].overrides).toHaveLength(kept.length + 1);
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

  it("plays the pitch, tune and tuning scenes at the profile's pitch velocity (1 unless given); Cubed's under its accent", () => {
    for (const profile of PROFILES) {
      for (const check of ["pitch", "tune", "tuning"] as const) {
        for (const row of rowsOf(profile.id, check)) {
          for (const scene of row.scenes) {
            for (const note of scene.notes) expect(note.velocity, row.id).toBe(profile.pitchVelocity?.velocity ?? 1);
          }
        }
      }
    }
    // a note accents at velocity 100 / 127 (device-cubed/src/merger.rs:25-27) and fires the cutoff sweep
    const cubed = PROFILES.find((profile) => profile.id === "cubed")!;
    expect(cubed.pitchVelocity?.velocity).toBeLessThan(100 / 127);
    for (const check of ["pitch", "tune", "tuning"] as const) {
      expect(cubed.overrides[check]?.find((o) => o.path === "cutoff")?.value, check).toBe(1);
    }
  });

  it("writes the tune path once in the tune row's second scene, even where an override also writes it", () => {
    // the clap's tune control writes 'tone', which its tune overrides also set: a path written twice fails the
    // engine's read-back of the first write ("'tone' reads 750, written 500")
    const clap = PROFILES.find((profile) => profile.id === "drum-clap");
    const tunePath = clap?.tuneControl?.path;
    expect(tunePath).toBe("tone");
    expect((clap?.overrides.tune ?? []).some((override) => override.path === tunePath)).toBe(true);
    for (const row of CONTRACT_ROWS.filter((candidate) => candidate.check === "tune")) {
      for (const scene of row.scenes) {
        const paths = scene.overrides.map((override) => override.path);
        expect(new Set(paths).size, row.id).toBe(paths.length);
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

describe("judgeExactZeroFrom", () => {
  const rate = 48000, nf = 24000, from = 36000;
  /** A tone from the note frame, exactly 0 from `from` on */
  const noteThenZero = (): StereoRender => {
    const r = toneFrom(1, rate, nf);
    r.left.fill(0, from);
    r.right.fill(0, from);
    return r;
  };
  it("holds when every frame from `fromFrame` on is exactly 0", () => {
    const verdict = judgeExactZeroFrom("as-source", noteThenZero(), nf, from);
    expect(verdict.status).toBe("as-source");
    expect(verdict.values.judgedFromFrame).toBe(from);
  });
  it("differs on one stray sample after `fromFrame`, on either channel", () => {
    for (const channel of ["left", "right"] as const) {
      const r = noteThenZero();
      r[channel][from + 5000] = 1e-30;
      expect(judgeExactZeroFrom("as-source", r, nf, from).status, channel).toBe("differs");
    }
  });
  it("throws when `fromFrame` is not inside the render", () => {
    const r = noteThenZero();
    expect(() => judgeExactZeroFrom("as-source", r, nf, r.left.length)).toThrow(/outside the render/);
    expect(() => judgeExactZeroFrom("as-source", r, nf, r.left.length + 10)).toThrow(/outside the render/);
  });
});

describe("level gate on the row's own note", () => {
  const CHECKS: readonly Check[] = ["pitch", "release", "onset", "tuning"];
  /** A 0.5 sine over each note's own frames, moved by `shift` frames */
  const burstsOf = (scene: Scene, rate: number, shift: number): StereoRender => {
    const r = zeros(scene.seconds, rate);
    for (const n of scene.notes) {
      const start = noteFrame(n.positionPpqn, scene.bpm, rate);
      const end = noteFrame(n.positionPpqn + n.durationPpqn, scene.bpm, rate);
      for (let i = Math.max(0, start + shift); i < Math.min(r.left.length, end + shift); i++) {
        r.left[i] = r.right[i] = 0.5 * Math.sin((2 * Math.PI * 261.63 * i) / rate);
      }
    }
    return r;
  };
  /** The scene's notes as one span, the shift that moves them to end just before the first note */
  const shiftBefore = (scene: Scene, rate: number): number => {
    const first = Math.min(...scene.notes.map((n) => noteFrame(n.positionPpqn, scene.bpm, rate)));
    const last = Math.max(...scene.notes.map((n) => noteFrame(n.positionPpqn + n.durationPpqn, scene.bpm, rate)));
    return first - last;
  };
  const judge = async (row: ContractRow, renders: StereoRender[], rate: number): Promise<unknown> => {
    try {
      await row.judge(renders, rate);
      return null;
    } catch (error) {
      return error;
    }
  };

  for (const rate of RATES) {
    it(`clears the gate on the note and throws LevelFloorError just outside it, at ${rate} Hz`, async () => {
      const rows = CONTRACT_ROWS.filter((row) => CHECKS.includes(row.check));
      expect(rows.length).toBeGreaterThan(80);
      for (const row of rows) {
        const on = await judge(row, row.scenes.map((scene) => burstsOf(scene, rate, 0)), rate);
        expect(on instanceof LevelFloorError, `${row.id}: ${String(on)}`).toBe(false);
        const off = await judge(row, row.scenes.map((scene) => burstsOf(scene, rate, shiftBefore(scene, rate))), rate);
        expect(off instanceof LevelFloorError, `${row.id} moved before its note: ${String(off)}`).toBe(true);
      }
    });
  }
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

  it("leaves out controls under another check filter, and adds each selected instrument's idle gate", () => {
    const rows = resolveContractRows(null, "onset");
    expect(rows.length).toBe(2 * PROFILES.length);
    expect(rows.every((row) => row.check === "onset" || row.check === "idle")).toBe(true);
    expect(rows.filter((row) => row.gate === true).map((row) => row.instrument)).toEqual(PROFILES.map((p) => p.id));
    expect(gateAdded("onset")).toBe(true);
  });

  it("adds the gate under an instrument and check filter; not under idle, control or no check", () => {
    expect(resolveContractRows("cubed", "pitch").map((row) => row.id)).toEqual(["idle-cubed", "pitch-cubed"]);
    expect(resolveContractRows("cubed", "idle").map((row) => row.id)).toEqual(["idle-cubed"]);
    for (const check of [null, "all", "idle", "control"]) expect(gateAdded(check), String(check)).toBe(false);
    // the composite-identity row's instrument gets Composite's gate
    expect(resolveContractRows(null, "composite-identity").map((row) => row.id)).toEqual(["idle-composite", "composite-identity"]);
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

  it("drops an instrument's scenes once its last row is done, controls left out of the count", async () => {
    const mk = (id: string, instrument: "neon" | "nano", check: Check, scenes: Scene[]): ContractRow => ({
      id, instrument, check, claim: id, authority: { kind: "source", where: "x" }, expected: "as-source", scenes,
      judge: () => ({ status: "as-source", figure: "", values: {} }),
    });
    const nano: Scene = { ...scene, instrument: "nano" };
    const rows = [mk("a", "neon", "onset", [scene]), mk("b", "neon", "release", [scene]), mk("c", "nano", "onset", [nano]),
      mk("control-x", "neon", "control", [scene])];
    const cache = new SceneCache(rows);
    const count = { n: 0 };
    await cache.get(scene, render(count));
    await cache.get(nano, render(count));
    cache.done(rows[0]);
    expect(cache.size).toBe(2);
    await cache.get(scene, render(count));
    expect(count.n).toBe(2);
    cache.done(rows[1]);
    expect(cache.size).toBe(1);
    // a control after its instrument's rows renders again, and its scenes go after it
    await cache.get(scene, render(count));
    expect(count.n).toBe(3);
    cache.done(rows[3]);
    expect(cache.size).toBe(1);
    cache.done(rows[2]);
    expect(cache.size).toBe(0);
  });

  it("keeps every scene when built without rows: done drops nothing", async () => {
    const cache = new SceneCache();
    const count = { n: 0 };
    await cache.get(scene, render(count));
    cache.done({
      id: "a", instrument: "neon", check: "onset", claim: "a", authority: { kind: "source", where: "x" },
      expected: "as-source", scenes: [scene], judge: () => ({ status: "as-source", figure: "", values: {} }),
    });
    expect(cache.size).toBe(1);
    await cache.get(scene, render(count));
    expect(count.n).toBe(1);
  });

  it("renders different scenes apart", async () => {
    const cache = new SceneCache();
    const count = { n: 0 };
    await cache.get(scene, render(count));
    await cache.get({ ...scene, baseFrequency: 466.16 }, render(count));
    expect(count.n).toBe(2);
  });
});
