import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { StereoRender } from "./instrumentContractTypes";
import { DeadlineError } from "../deadline";
import {
  CLAP_SCENE_IDS, CLAP_SCENES, CUBED_F0_HZ, CUBED_HOP_SEC, CUBED_READ_FROM_SEC, CUBED_READ_TO_SEC, CUBED_SCENES,
  CUBED_UPPER_HARMONIC, CUBED_WINDOW_PERIODS, claimErrorVerdict, claimUploadState, clapPairReads, harmonicTrack,
  judgeClapRoom, judgeCubedEnvMod, ratioSpan, readHitDb, readRoom, resolveClaimRows, runVerdict, stopsRun, windowRmsDb,
  type ClapReads, type ClapSceneId, type RatioSpan, type RoomRead,
} from "./instrumentClaims";

const RATES = [48000, 44100] as const;
const stereo = (mono: Float32Array, rate: number): StereoRender => ({ left: mono, right: Float32Array.from(mono), rate });

/** Harmonics 1..12 of CUBED_F0_HZ at 1/k, harmonic `upper` scaled by `upperGain(t)`, all by `envelope(t)` */
function tone(rate: number, seconds: number, upperGain: (t: number) => number, envelope: (t: number) => number): Float32Array {
  const out = new Float32Array(Math.round(rate * seconds));
  for (let n = 0; n < out.length; n++) {
    const t = n / rate;
    let x = 0;
    for (let k = 1; k <= 12; k++) {
      const gain = k === CUBED_UPPER_HARMONIC ? upperGain(t) : 1;
      x += (gain / k) * Math.sin(2 * Math.PI * k * CUBED_F0_HZ * t);
    }
    out[n] = 0.2 * x * envelope(t);
  }
  return out;
}

const track = (r: StereoRender) =>
  harmonicTrack(r, 0, CUBED_F0_HZ, CUBED_READ_FROM_SEC, CUBED_READ_TO_SEC, CUBED_HOP_SEC, CUBED_WINDOW_PERIODS);

describe("harmonicTrack and ratioSpan", () => {
  for (const rate of RATES) {
    it(`reads a static spectrum as static at ${rate} Hz, also under a falling level`, () => {
      const flat = ratioSpan(track(stereo(tone(rate, 2, () => 1, () => 1), rate)));
      expect(flat.spanDb).toBeLessThan(0.05);
      expect(flat.firstDb).toBeCloseTo(20 * Math.log10(1 / CUBED_UPPER_HARMONIC), 1);
      const falling = ratioSpan(track(stereo(tone(rate, 2, () => 1, (t) => Math.exp(-t / 0.6)), rate)));
      expect(falling.spanDb).toBeLessThan(0.2);
      expect(falling.minH1Db).toBeLessThan(flat.minH1Db - 10);
    });

    it(`reads the upper harmonic falling 6 dB over the read as a 6 dB span, first above last, at ${rate} Hz`, () => {
      const from = CUBED_READ_FROM_SEC, to = CUBED_READ_TO_SEC;
      const gain = (t: number) => 10 ** ((-6 * Math.min(1, Math.max(0, (t - from) / (to - from)))) / 20);
      const span = ratioSpan(track(stereo(tone(rate, 2.2, gain, () => 1), rate)));
      expect(span.spanDb).toBeGreaterThan(5);
      expect(span.spanDb).toBeLessThan(6.5);
      expect(span.firstDb - span.lastDb).toBeGreaterThan(5);
    });
  }

  it("refuses a read that runs past the render", () => {
    expect(() => track(stereo(new Float32Array(48000), 48000))).toThrow(/past the render/);
  });
});

const span = (spanDb: number, firstDb: number, lastDb: number, minH1Db = -20): RatioSpan =>
  ({ frames: 90, firstDb, lastDb, minDb: Math.min(firstDb, lastDb), maxDb: Math.max(firstDb, lastDb), spanDb, minH1Db });

describe("judgeCubedEnvMod", () => {
  const swept = span(22, -17, -39), steady = span(0.2, -13.4, -13.6);
  it("reads FIXED on a small falling span with both controls", () => {
    expect(judgeCubedEnvMod({ "env-mod-0": span(5.5, -25.7, -31.2), "control-swept": swept, "control-static": steady }).verdict).toBe("FIXED");
  });
  it("reads BUG PRESENT on a static Env Mod 0, and on one that sweeps half as far as Env Mod 1 or more", () => {
    expect(judgeCubedEnvMod({ "env-mod-0": span(0.1, -31.2, -31.2), "control-swept": swept, "control-static": steady }).verdict).toBe("BUG PRESENT");
    expect(judgeCubedEnvMod({ "env-mod-0": span(12, -20, -32), "control-swept": swept, "control-static": steady }).verdict).toBe("BUG PRESENT");
  });
  it("reads a rising span, or one between static and swept, as INCONCLUSIVE", () => {
    expect(judgeCubedEnvMod({ "env-mod-0": span(5.5, -31.2, -25.7), "control-swept": swept, "control-static": steady }).verdict).toBe("INCONCLUSIVE");
    expect(judgeCubedEnvMod({ "env-mod-0": span(2, -30, -32), "control-swept": swept, "control-static": steady }).verdict).toBe("INCONCLUSIVE");
  });
  it("reads INCONCLUSIVE when a control fails or harmonic 1 is quiet", () => {
    const target = span(5.5, -25.7, -31.2);
    expect(judgeCubedEnvMod({ "env-mod-0": target, "control-swept": span(1, -17, -18), "control-static": steady }).failedControls).toHaveLength(1);
    expect(judgeCubedEnvMod({ "env-mod-0": target, "control-swept": swept, "control-static": span(2, -13, -15) }).verdict).toBe("INCONCLUSIVE");
    expect(judgeCubedEnvMod({ "env-mod-0": span(5.5, -25.7, -31.2, -90), "control-swept": swept, "control-static": steady }).verdict).toBe("INCONCLUSIVE");
  });
});

describe("the scenes", () => {
  it("plays Cubed's key 36 at velocity 0.5 with Resonance 0, Env Mod and Cutoff per scene", () => {
    const pick = (id: keyof typeof CUBED_SCENES, path: string) => CUBED_SCENES[id].overrides.find((o) => o.path === path)?.value;
    for (const id of Object.keys(CUBED_SCENES) as (keyof typeof CUBED_SCENES)[]) {
      expect(CUBED_SCENES[id].notes).toEqual([expect.objectContaining({ key: 36, velocity: 0.5 })]);
      expect(pick(id, "resonance")).toBe(0);
    }
    expect([pick("env-mod-0", "envMod"), pick("env-mod-0", "cutoff")]).toEqual([0, 0]);
    expect([pick("control-swept", "envMod"), pick("control-swept", "cutoff")]).toEqual([1, 0]);
    expect([pick("control-static", "envMod"), pick("control-static", "cutoff")]).toEqual([0, 1]);
  });

  it("names each clap scene's key, Tone and room as its id says", () => {
    for (const id of CLAP_SCENE_IDS) {
      const s = CLAP_SCENES[id];
      const value = (path: string) => s.overrides.find((o) => o.path === path)?.value;
      const [room, key, tone] = id.split("-");
      expect(s.notes[0].key).toBe(Number(key.slice(3)));
      expect(value("tone")).toBe(Number(tone.slice(4)));
      expect(value("room")).toBe(room === "off" ? -48 : -4);
      expect([value("hands"), value("snap"), value("decay"), value("resonance")]).toEqual([1, 0, 0.002, 0]);
    }
  });
});

/** White noise through two one-pole high-passes at `lowHz`, then two one-pole low-passes at `highHz` */
function bandNoise(rate: number, seconds: number, lowHz: number, highHz: number, seed = 7): Float32Array {
  let s = seed >>> 0;
  const rnd = () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return (s / 4294967296) * 2 - 1; };
  const aLow = Math.exp((-2 * Math.PI * lowHz) / rate), aHigh = Math.exp((-2 * Math.PI * highHz) / rate);
  const out = new Float32Array(Math.round(rate * seconds));
  const hp = [0, 0], hpx = [0, 0], lp = [0, 0];
  for (let n = 0; n < out.length; n++) {
    let x = rnd();
    for (let i = 0; i < 2; i++) { const y = aLow * (hp[i] + x - hpx[i]); hpx[i] = x; hp[i] = y; x = y; }
    for (let i = 0; i < 2; i++) { lp[i] = (1 - aHigh) * x + aHigh * lp[i]; x = lp[i]; }
    out[n] = 0.3 * x;
  }
  return out;
}

describe("readHitDb", () => {
  it("reads the dry hit's RMS over the CLAP_ROOM_FROM_SEC after the note, and −∞ on silence", () => {
    const rate = 48000, x = new Float32Array(rate);
    for (let n = 100; n < 100 + 480; n++) x[n] = 0.5;
    expect(readHitDb(stereo(x, rate), 100)).toBeCloseTo(20 * Math.log10(0.5), 3);
    expect(readHitDb(stereo(new Float32Array(rate), rate), 100)).toBe(-Infinity);
  });
});

describe("readRoom", () => {
  for (const rate of RATES) {
    it(`reads a band moved an octave as 12 semitones within 1.5, at ${rate} Hz`, () => {
      const a = readRoom(stereo(bandNoise(rate, 0.5, 500, 1000), rate), 0);
      const b = readRoom(stereo(bandNoise(rate, 0.5, 1000, 2000), rate), 0);
      expect(Math.abs(12 * Math.log2(b.centroidHz / a.centroidHz) - 12)).toBeLessThan(1.5);
    });
  }

  it("reads the RMS of a known sine", () => {
    const rate = 48000, x = new Float32Array(rate);
    for (let n = 0; n < x.length; n++) x[n] = 0.5 * Math.sin((2 * Math.PI * 1000 * n) / rate);
    expect(windowRmsDb(stereo(x, rate), 0, 48000)).toBeCloseTo(20 * Math.log10(0.5 / Math.SQRT2), 3);
  });
});

describe("judgeClapRoom", () => {
  const room = (levelDb: number, centroidHz: number): RoomRead => ({ levelDb, centroidHz });
  /** The model's figures (debug note): the room on, each key against its Tone */
  const bug = (): ClapReads => {
    const hashes = Object.fromEntries(CLAP_SCENE_IDS.map((id) => [id, id])) as Record<ClapSceneId, string>;
    hashes["off-key60-tone500"] = hashes["off-key48-tone1000"];
    hashes["off-key60-tone2000"] = hashes["off-key72-tone1000"];
    return {
      hashes,
      hits: Object.fromEntries(CLAP_SCENE_IDS.map((id) => [id, -12])) as Record<ClapSceneId, number>,
      rooms: {
        "on-key48-tone1000": room(-39.3, 877), "on-key60-tone500": room(-34.9, 547), "on-key72-tone1000": room(-28.4, 1549),
        "on-key60-tone2000": room(-29.1, 2224), "on-key60-tone1000": room(-32.6, 1167),
      },
    };
  };

  it("reads BUG PRESENT on the source's signature", () => {
    expect(judgeClapRoom(bug()).verdict).toBe("BUG PRESENT");
  });
  it("reads FIXED when each key's render is its Tone's, room on too", () => {
    const reads = bug();
    const hashes = { ...reads.hashes, "on-key60-tone500": reads.hashes["on-key48-tone1000"], "on-key60-tone2000": reads.hashes["on-key72-tone1000"] };
    const rooms = { ...reads.rooms, "on-key48-tone1000": room(-34.9, 547), "on-key72-tone1000": room(-29.1, 2224) };
    expect(judgeClapRoom({ hashes, hits: reads.hits, rooms }).verdict).toBe("FIXED");
  });
  it("reads INCONCLUSIVE when the room-off renders differ, the reader control fails or a room is silent", () => {
    const differ = bug();
    expect(judgeClapRoom({ ...differ, hashes: { ...differ.hashes, "off-key60-tone500": "x" } }).verdict).toBe("INCONCLUSIVE");
    const flat = bug();
    expect(judgeClapRoom({ ...flat, rooms: { ...flat.rooms, "on-key60-tone2000": room(-29.1, 1200) } }).verdict).toBe("INCONCLUSIVE");
    const silent = bug();
    expect(judgeClapRoom({ ...silent, rooms: { ...silent.rooms, "on-key48-tone1000": room(-90, 877) } }).verdict).toBe("INCONCLUSIVE");
  });
  it("reads INCONCLUSIVE when a room-off pair is silent, identical or not", () => {
    const reads = bug();
    const hits = { ...reads.hits, "off-key48-tone1000": -Infinity, "off-key60-tone500": -Infinity };
    const judgement = judgeClapRoom({ ...reads, hits });
    expect(judgement.verdict).toBe("INCONCLUSIVE");
    expect(judgement.failedControls.join("; ")).toMatch(/off-key48-tone1000: hit -Infinity dBFS/);
    const missing = { ...reads.hits } as Partial<Record<ClapSceneId, number>>;
    delete missing["off-key72-tone1000"];
    expect(judgeClapRoom({ ...reads, hits: missing }).verdict).toBe("INCONCLUSIVE");
  });
  it("reads each pair by its key, not its position", () => {
    const reads = bug();
    const pairs = clapPairReads(reads);
    expect(pairs.map((p) => p.key)).toEqual(["48", "72"]);
    expect(pairs.find((p) => p.key === "48")!.centroidSt).toBeGreaterThan(0);
  });
  it("reads a shift against the source's direction as INCONCLUSIVE", () => {
    const reads = bug();
    expect(judgeClapRoom({ ...reads, rooms: { ...reads.rooms, "on-key48-tone1000": room(-34.9, 400) } }).verdict).toBe("INCONCLUSIVE");
  });
});

describe("rows", () => {
  it("resolves ?row=", () => {
    expect(resolveClaimRows(null)).toEqual(["cubed-env-mod", "clap-room"]);
    expect(resolveClaimRows("clap-room")).toEqual(["clap-room"]);
    expect(() => resolveClaimRows("nope")).toThrow(/unknown row/);
  });
  it("takes the run's verdict from the worst row", () => {
    expect(runVerdict(["BUG PRESENT", "BUG PRESENT"])).toBe("BUG PRESENT");
    expect(runVerdict(["BUG PRESENT", "FIXED"])).toBe("BUG PRESENT");
    expect(runVerdict(["FIXED", "INCONCLUSIVE"])).toBe("INCONCLUSIVE");
    expect(runVerdict(["THREW", "BUG PRESENT"])).toBe("THREW");
  });
  it("reads a deadline as HUNG and only a deadline; a hung row stops the run", () => {
    expect(claimErrorVerdict(new DeadlineError("render of cubed", 30_000))).toBe("HUNG");
    // a message that merely says "timed out" is not a deadline
    expect(claimErrorVerdict(new Error("the worker timed out"))).toBe("THREW");
    expect(claimErrorVerdict("x")).toBe("THREW");
    expect(stopsRun("HUNG")).toBe(true);
    for (const v of ["THREW", "BUG PRESENT", "FIXED", "INCONCLUSIVE"] as const) expect(stopsRun(v)).toBe(false);
  });
  it("names the upload's outcome", () => {
    expect(claimUploadState(null)).toBe("uploaded");
    expect(claimUploadState(new Error("PUT /__verify/x: HTTP 404"))).toBe("no-sink");
    expect(claimUploadState(new Error("PUT /__verify/x: HTTP 405"))).toBe("no-sink");
    expect(claimUploadState(new Error("PUT /__verify/x: HTTP 500"))).toBe("failed");
    expect(claimUploadState(new TypeError("Failed to fetch"))).toBe("failed");
  });
});

// The citations re-read against the openDAW checkout (OPENDAW_CHECKOUT overrides the path)
const checkout = process.env.OPENDAW_CHECKOUT ?? resolve(__dirname, "../../../../openDAWOriginal");
describe.skipIf(!existsSync(resolve(checkout, "crates")))(`citations (checkout at ${checkout})`, () => {
  const source = readFileSync(resolve(__dirname, "instrumentClaims.ts"), "utf8").replace(/\n\s*(?:\/\/|\*)\s*/g, " ");
  it("names existing crate files with enough lines", () => {
    let found = 0;
    for (const cited of source.match(/crates\/[\w./-]+\.rs:\d+(?:-\d+)?(?:,\d+(?:-\d+)?)*/g) ?? []) {
      found++;
      const [path, lines] = cited.split(".rs:");
      const target = resolve(checkout, `${path}.rs`);
      expect(existsSync(target), cited).toBe(true);
      const count = readFileSync(target, "utf8").split("\n").length;
      expect(Math.max(...lines.split(/[,-]/).map(Number)), cited).toBeLessThanOrEqual(count);
    }
    expect(found).toBeGreaterThan(3);
  });
  it("quotes the manuals verbatim at the cited lines", () => {
    const manuals = resolve(checkout, "packages/app/manual/public/devices/instruments");
    const normalise = (text: string) => text.replace(/\*\*/g, "").replace(/\s+/g, " ").trim();
    const quotes = [...source.matchAll(/\\?"([^"\\]+)\\?" \(([\w-]+\.md):(\d+)(?:-(\d+))?\)/g)];
    expect(quotes.length).toBeGreaterThan(5);
    for (const [, quote, file, first, last] of quotes) {
      const lines = readFileSync(resolve(manuals, file), "utf8").split("\n");
      expect(normalise(lines.slice(Number(first) - 1, Number(last ?? first)).join(" ")), `${file}:${first}`).toContain(normalise(quote));
    }
  });
});
