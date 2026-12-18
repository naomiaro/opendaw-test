// Plain Node must load this file: no SDK value imports.
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { PITCH_TOLERANCE_CENTS, readF0 } from "../instrumentContractReaders";
import { INSTRUMENT_IDS, type InstrumentId } from "../instrumentContractTypes";
import fieldPaths from "./fieldPaths.json";
import { PROFILES } from "./index";
import type { Authority, InstrumentProfile } from "./types";

const byId = (id: InstrumentId): InstrumentProfile => {
  const profile = PROFILES.find(p => p.id === id);
  if (profile === undefined) throw new Error(`no profile ${id}`);
  return profile;
};

/** Every Authority anywhere in a profile (an object whose kind is "manual" or "source") */
function authorities(value: unknown, out: Authority[] = []): Authority[] {
  if (Array.isArray(value)) value.forEach(v => authorities(v, out));
  else if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    if (record.kind === "manual" || record.kind === "source") {
      if ("where" in record) out.push(record as Authority);
    }
    Object.values(record).forEach(v => authorities(v, out));
  }
  return out;
}

const paths = fieldPaths as Record<string, string[]>;

describe("instrument contract profiles", () => {
  it("has one profile per instrument, in INSTRUMENT_IDS order", () => {
    expect(PROFILES).toHaveLength(22);
    expect(PROFILES.map(p => p.id)).toEqual([...INSTRUMENT_IDS]);
  });

  it("gives every Authority a non-empty quote and where", () => {
    for (const profile of PROFILES) {
      const found = authorities(profile);
      expect(found.length, profile.id).toBeGreaterThan(0);
      for (const authority of found) {
        expect(authority.where.trim(), `${profile.id} where`).not.toBe("");
        if (authority.kind === "manual") expect(authority.quote.trim(), `${profile.id} quote`).not.toBe("");
      }
    }
  });

  /**
   * NSDF reads a decaying sine sharp, more so the faster it decays against its frequency and the earlier the window
   * starts. Each f0 row on a hit that decays by itself is checked on a model (a sine decaying exponentially to −60 dB
   * at the Decay its pitch scenes play, phase 0 at the note-on) over its own window, at key 60, key 72 and the tune
   * control's pitch: every read within half the reader's tolerance of the sine's own frequency.
   */
  it("plays every decaying f0 hit slowly enough that NSDF's decay bias stays under half the tolerance", () => {
    const decayingSineCents = (rate: number, hz: number, t60: number, [fromMs, toMs]: [number, number]): number => {
      const frames = Math.round(rate * (toMs / 1000 + 0.05));
      const x = new Float32Array(frames);
      for (let i = 0; i < frames; i++) x[i] = Math.sin((2 * Math.PI * hz * i) / rate) * Math.exp((Math.log(1e-3) * i) / rate / t60);
      const read = readF0({ left: x, right: x, rate }, Math.round((rate * fromMs) / 1000), Math.round((rate * toMs) / 1000));
      return 1200 * Math.log2(read / hz);
    };
    // the time to −60 dB unless the pitch scenes override `decay`: the drums' box default Decay (the `decay` field of
    // @opendaw/stock-plugins dist/plugins/catalogue.json; the kick's Punch 0.078 is flatter than exponential, so the
    // exponential model is the faster case), Korpus's first mode at Damping 0.5 (1.72 s, its profile's release
    // authority). The other f0 rows sustain (an envelope holding a level) or ring for seconds (Guitar's string,
    // RING_T60 30 s, device-guitar/src/string.rs:26).
    const defaultDecay: Partial<Record<InstrumentId, number>> = {
      "drum-perc": 0.2, "drum-kick": 1.137, "drum-tom": 0.62, korpus: 1.72,
    };
    for (const [id, t60Default] of Object.entries(defaultDecay) as [InstrumentId, number][]) {
      const profile = byId(id);
      const pitch = profile.pitch;
      if (pitch.kind !== "tracked" || pitch.reader !== "f0" || pitch.hzAtKey60 === null) throw new Error(`${id}: no f0 row`);
      const override = (profile.overrides.pitch ?? []).find(o => o.path === "decay");
      const t60 = typeof override?.value === "number" ? override.value : t60Default;
      const tune = profile.tuneControl;
      const tuneHz = tune === null ? null : pitch.hzAtKey60 * 2 ** (tune.expectedSemitones / 12);
      for (const hz of [pitch.hzAtKey60, pitch.hzAtKey60 * 2, ...(tuneHz === null ? [] : [tuneHz])]) {
        for (const rate of [48000, 44100]) {
          const cents = decayingSineCents(rate, hz, t60, profile.pitchWindowMs);
          expect(Math.abs(cents), `${id} ${hz.toFixed(2)} Hz at ${rate}, Decay ${t60} s`).toBeLessThan(PITCH_TOLERANCE_CENTS / 2);
        }
      }
    }
  });

  it("holds Surgeon's gate through its pitch scenes, so the gate low-pass does not sweep under the partials", () => {
    // Length at or over 1 − Held holds the gate for the note (device-surgeon/src/pattern.rs:246-249, voice.rs:140);
    // Held's box default is 0.08 (@opendaw/stock-plugins catalogue.json). A kept setting, so the gate low-pass (fixed
    // Hz, voice.rs:195) stays open over the window; the first runs' refusal came from the lane amounts and Strike below.
    const HELD_DEFAULT = 0.08;
    const surgeon = byId("surgeon");
    for (const check of ["pitch", "tuning"] as const) {
      // a track note takes the pattern's lane amounts while the transport plays (device-surgeon/src/engine.rs:
      // 191-199, pattern.rs:238-243): every default non-zero amount on Strike, Feedback, Fold and Length is zeroed,
      // and Strike's own value
      for (const path of ["live.strikeB", "live.feedbackA", "live.foldC", "live.lengthD", "live.strike"]) {
        expect((surgeon.overrides[check] ?? []).find(o => o.path === path)?.value, `${check} ${path}`).toBe(0);
      }
      const length = (surgeon.overrides[check] ?? []).find(o => o.path === "live.length");
      expect(length?.value, check).toBeTypeOf("number");
      expect(length?.value as number, check).toBeGreaterThanOrEqual(1 - HELD_DEFAULT);
    }
  });

  it("gives only Cubed an idle floor, 3 dB over its modelled leak (−88.2 dBFS)", () => {
    expect(PROFILES.filter(p => p.idleFloor !== undefined).map(p => p.id)).toEqual(["cubed"]);
    expect(byId("cubed").idleFloor?.peakDb).toBe(-85);
  });

  it("tracks pitch on every instrument but the shaker", () => {
    expect(PROFILES.filter(p => p.pitch.kind === "none").map(p => p.id)).toEqual(["drum-shaker"]);
  });

  it("names the readers the inharmonic and noise drums need", () => {
    const reader = (id: InstrumentId) => {
      const pitch = byId(id).pitch;
      return pitch.kind === "tracked" ? pitch.reader : null;
    };
    expect(reader("drum-clap")).toBe("band-shift");
    for (const id of ["drum-bell", "drum-snare", "drum-rim", "drum-hat", "drum-cymbal"] as const) {
      expect(reader(id), id).toBe("partials");
    }
  });

  it("reads the perc's f0 at its box default Tune: Ratio 1 makes the FM harmonic, and the Index is gone after Bite", () => {
    const pitch = byId("drum-perc").pitch;
    expect(pitch.kind === "tracked" && pitch.reader).toBe("f0");
    expect(pitch.kind === "tracked" && pitch.hzAtKey60).toBe(120);
    expect(byId("drum-perc").tuneControl?.expectedSemitones).toBeCloseTo(12 * Math.log2(180 / 120), 12);
  });

  const overrideOf = (id: InstrumentId, check: "pitch" | "tune" | "tuning", path: string) =>
    byId(id).overrides[check]?.find(o => o.path === path);

  it("moves the hat's Color down to 2000 Hz or under on every pitch read", () => {
    for (const check of ["pitch", "tune", "tuning"] as const) {
      const color = overrideOf("drum-hat", check, "color")?.value;
      expect(typeof color, check).toBe("number");
      expect(color as number, check).toBeLessThanOrEqual(2000);
    }
  });

  it("keeps the rim's Drive (its products give the reader its peaks), lengthens the second tone, silences the click", () => {
    for (const check of ["pitch", "tune", "tuning"] as const) {
      expect(overrideOf("drum-rim", check, "drive"), check).toBeUndefined();
      expect(overrideOf("drum-rim", check, "ringHigh")?.value, check).toBe(0.17);
      expect(overrideOf("drum-rim", check, "click")?.value, check).toBe(0);
    }
  });

  it("lets the snare's skins and upper body ring through a window that starts after the click", () => {
    const snare = byId("drum-snare");
    for (const check of ["pitch", "tune", "tuning"] as const) {
      expect(overrideOf("drum-snare", check, "decay")?.value, check).toBe(1);
      expect(overrideOf("drum-snare", check, "skin")?.value, check).toBe(1);
      expect(overrideOf("drum-snare", check, "level")?.value, check).toBe(-48);
    }
    // CLICK_LENGTH 0.03 s (opendrum/src/common.rs:9)
    expect(snare.pitchWindowMs[0]).toBeGreaterThanOrEqual(30);
  });

  it("derives Guitar's pitch tolerance from DETUNE and the stiff string's stretch, the others keep the reader's", () => {
    const guitar = byId("guitar").pitchToleranceCents;
    // 2 + 1200 log2(1.0007) + 600 log2(1 + 2.3e-5 (523.25 / 82.4)^0.63 x 16)
    expect(guitar?.cents).toBeCloseTo(2 + 1.2114 + 1.0202, 3);
    expect(PROFILES.filter(p => p.pitchToleranceCents !== undefined).map(p => p.id)).toEqual(["guitar"]);
  });

  it("reads one key on Playfield", () => {
    const pitch = byId("playfield").pitch;
    expect(pitch.kind === "tracked" && pitch.singleKey).toBe(true);
  });

  it("allows Tubular its 64-frame block", () => {
    expect(byId("tubular").onsetLimitFrames).toBe(63);
  });

  it("judges Cubed's velocity as an accent", () => {
    expect(byId("cubed").velocity.kind).toBe("accent");
  });

  it("expects Cubed, Surgeon and an Apparat script to follow the project tuning", () => {
    for (const id of ["cubed", "surgeon", "apparat"] as const) expect(byId(id).projectTuning.kind, id).toBe("follows");
  });

  it("expects the samplers and the shaker to ignore the project tuning", () => {
    for (const id of ["nano", "playfield", "sampler", "drum-shaker"] as const) {
      expect(byId(id).projectTuning.kind, id).toBe("ignores");
    }
  });

  it("expects the hat to vary per hit and the rim to repeat", () => {
    expect(byId("drum-hat").variesPerNote?.kind).toBe("varies");
    expect(byId("drum-rim").variesPerNote?.kind).toBe("repeats");
  });

  it("writes only field paths the probe found on that instrument", () => {
    for (const profile of PROFILES) {
      const known = new Set(paths[profile.id]);
      expect(known.size, profile.id).toBeGreaterThan(0);
      for (const list of Object.values(profile.overrides)) {
        for (const override of list ?? []) {
          expect(known.has(override.path), `${profile.id}: ${override.path}`).toBe(true);
          expect(override.reason.trim(), `${profile.id}: ${override.path} reason`).not.toBe("");
        }
      }
      if (profile.tuneControl !== null) {
        expect(known.has(profile.tuneControl.path), `${profile.id}: ${profile.tuneControl.path}`).toBe(true);
      }
    }
  });

  it("keeps limits, windows and velocities in range", () => {
    for (const profile of PROFILES) {
      expect(profile.onsetLimitFrames, profile.id).toBeGreaterThanOrEqual(1);
      expect(profile.onsetReason.trim(), profile.id).not.toBe("");
      expect(profile.releaseLimitSeconds, profile.id).toBeGreaterThan(0);
      const [from, to] = profile.pitchWindowMs;
      expect(from, profile.id).toBeGreaterThanOrEqual(0);
      expect(to, profile.id).toBeGreaterThan(from);
      // the pitch rows' note lasts one beat at 120 bpm: a sustaining sound is read before its note-off
      if (profile.sustains) expect(to, profile.id).toBeLessThanOrEqual(500);
      const velocity = profile.velocity;
      if (velocity.kind === "rises") {
        expect(velocity.velocities[0], profile.id).toBeGreaterThan(velocity.velocities[1]);
        expect(velocity.marginDb, profile.id).toBeGreaterThan(0);
      }
      if (profile.pitch.kind === "tracked" && profile.pitch.reader !== "f0") {
        expect(profile.pitch.hzAtKey60, profile.id).toBeNull();
      }
    }
  });

  it("puts the clap's band where the band reader is accurate", () => {
    const tone = byId("drum-clap").overrides.pitch?.find(o => o.path === "tone")?.value;
    expect(typeof tone).toBe("number");
    expect(tone as number).toBeGreaterThanOrEqual(500);
    expect((tone as number) * 2).toBeLessThanOrEqual(2000);
    const control = byId("drum-clap").tuneControl;
    expect(control?.value).toBeLessThanOrEqual(1000);
  });

  it("uses the accent pairs on both sides of Cubed's threshold", () => {
    const velocity = byId("cubed").velocity;
    if (velocity.kind !== "accent") throw new Error("not an accent");
    const threshold = 100 / 127;
    expect(velocity.below.every(v => v < threshold)).toBe(true);
    expect(velocity.across[0]).toBeLessThan(threshold);
    expect(velocity.across[1]).toBeGreaterThanOrEqual(threshold);
  });

  // The manuals live in the openDAW checkout beside this repo (OPENDAW_CHECKOUT overrides the path); without it the
  // quotes are not re-read here.
  const checkout = process.env.OPENDAW_CHECKOUT ?? resolve(__dirname, "../../../../../openDAWOriginal");
  const manuals = resolve(checkout, "packages/app/manual/public/devices/instruments");
  // The profiles, the rows and the readers and judges they cite from. A citation with a directory names its file from
  // the checkout's root (`crates/…`); a bare file name after it (`voice.rs:180`) is read in that directory and not
  // checked here. Strings split over `" +` lines are joined first, so a path broken across two lines is caught too.
  const sourceFiles = [
    ...["types.ts", "drums.ts", "synths.ts", "samplers.ts", "composite.ts", "index.ts"].map(f => resolve(__dirname, f)),
    ...["Rows", "Judges", "Readers", "Scene", "Types"].map(f => resolve(__dirname, `../instrumentContract${f}.ts`)),
  ];
  it.skipIf(!existsSync(resolve(checkout, "crates")))(
    `names an existing crate file with enough lines in every …/….rs:N citation (needs the checkout at ${checkout})`,
    () => {
      const citation = /[\w./-]*\/[\w.-]+\.rs:\d+(?:-\d+)?(?:,\d+(?:-\d+)?)*/g;
      let found = 0;
      for (const file of sourceFiles) {
        const text = readFileSync(file, "utf8").replace(/["`]\s*\+\s*\n\s*(?:\/\/\s*)?["`]/g, "").replace(/\n\s*(?:\/\/|\*)\s*/g, "");
        for (const cited of text.match(citation) ?? []) {
          found++;
          const [path, lines] = cited.split(".rs:");
          expect(path.startsWith("crates/"), `${file}: ${cited} does not start at crates/`).toBe(true);
          const target = resolve(checkout, `${path}.rs`);
          expect(existsSync(target), `${file}: ${cited}`).toBe(true);
          if (!existsSync(target)) continue;
          const count = readFileSync(target, "utf8").split("\n").length;
          const highest = Math.max(...lines.split(/[,-]/).map(Number));
          expect(highest, `${file}: ${cited} (${count} lines)`).toBeLessThanOrEqual(count);
        }
      }
      expect(found).toBeGreaterThan(50);
    },
  );
  if (!existsSync(resolve(checkout, "crates"))) {
    console.warn(`crate citations not checked: no openDAW checkout at ${checkout} (set OPENDAW_CHECKOUT)`);
  }

  it.skipIf(!existsSync(manuals))("quotes every manual verbatim from the cited lines", () => {
    const normalise = (text: string) => text.replace(/\s+/g, " ").trim();
    for (const profile of PROFILES) {
      for (const authority of authorities(profile)) {
        if (authority.kind !== "manual") continue;
        const match = /^([\w-]+\.md):(\d+)(?:-(\d+))?$/.exec(authority.where);
        expect(match, `${profile.id}: ${authority.where}`).not.toBeNull();
        if (match === null) continue;
        const [, file, first, last] = match;
        const lines = readFileSync(resolve(manuals, file), "utf8").split("\n");
        const cited = normalise(lines.slice(Number(first) - 1, Number(last ?? first)).join(" "));
        expect(cited, `${profile.id}: ${authority.where}`).toContain(normalise(authority.quote));
      }
    }
  });
});
