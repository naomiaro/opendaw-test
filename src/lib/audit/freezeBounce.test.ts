import { describe, expect, it } from "vitest";
import {
  judgeBounceEdit, judgeLanes, judgeLevel, judgeRestored, LEVEL_MAX_DB, LEVEL_MIN_DB, judgeSameFrames, judgeWarmStart, TAPE_INSTRUMENT, WARM_FRAMES, type GraphSnapshot,
} from "./freezeBounce";

import { BOUNCE_LABEL, FREEZE_LABEL, bounceTapeLabel } from "../freezeBounce/labels";

const before: GraphSnapshot = {
  units: [
    { uuid: "a", label: FREEZE_LABEL, index: 0, instrument: "VaporisateurDeviceBox" },
    { uuid: "b", label: BOUNCE_LABEL, index: 1, instrument: "VaporisateurDeviceBox" },
    { uuid: "m", label: "Output", index: 2, instrument: "none" },
  ],
  regions: [
    { uuid: "ra", unit: "a", position: 0, mute: false },
    { uuid: "rb", unit: "b", position: 0, mute: false },
  ],
};

const bounced: GraphSnapshot = {
  units: [
    { uuid: "a", label: FREEZE_LABEL, index: 0, instrument: "VaporisateurDeviceBox" },
    { uuid: "b", label: BOUNCE_LABEL, index: 1, instrument: "VaporisateurDeviceBox" },
    { uuid: "t", label: bounceTapeLabel(BOUNCE_LABEL), index: 2, instrument: TAPE_INSTRUMENT },
    { uuid: "m", label: "Output", index: 3, instrument: "none" },
  ],
  regions: [
    { uuid: "ra", unit: "a", position: 0, mute: false },
    { uuid: "rb", unit: "b", position: 0, mute: true },
    { uuid: "rt", unit: "t", position: 0, mute: false },
  ],
};

const stereo = (length: number, seed: number): Float32Array[] =>
  [0, 1].map((ch) => Float32Array.from({ length }, (_, i) => Math.sin((i + seed + ch) * 0.01) * 0.5));

describe("judgeBounceEdit", () => {
  it("reads as-source for one new unit at the source's index + 1, one region at the job start, the source muted", () => {
    const judgement = judgeBounceEdit(before, bounced);
    expect(judgement.verdict).toBe("as-source");
    expect(judgement.detail).toContain(bounceTapeLabel(BOUNCE_LABEL));
  });

  it("reads differs when the new unit is not placed right after the source", () => {
    const misplaced: GraphSnapshot = {
      ...bounced,
      units: [
        { uuid: "t", label: bounceTapeLabel(BOUNCE_LABEL), index: 0, instrument: TAPE_INSTRUMENT },
        { uuid: "a", label: FREEZE_LABEL, index: 1, instrument: "VaporisateurDeviceBox" },
        { uuid: "b", label: BOUNCE_LABEL, index: 2, instrument: "VaporisateurDeviceBox" },
        { uuid: "m", label: "Output", index: 3, instrument: "none" },
      ],
    };
    expect(judgeBounceEdit(before, misplaced).verdict).toBe("differs");
  });

  it("reads differs when the source is left unmuted", () => {
    const unmuted: GraphSnapshot = {
      ...bounced,
      regions: bounced.regions.map((r) => (r.uuid === "rb" ? { ...r, mute: false } : r)),
    };
    expect(judgeBounceEdit(before, unmuted).verdict).toBe("differs");
  });

  it("reads differs when the bounced region is not at the job start", () => {
    const moved: GraphSnapshot = {
      ...bounced,
      regions: bounced.regions.map((r) => (r.uuid === "rt" ? { ...r, position: 960 } : r)),
    };
    const judgement = judgeBounceEdit(before, moved);
    expect(judgement.verdict).toBe("differs");
    expect(judgement.detail).toContain("960");
  });

  it("reads differs when the new unit is not a Tape", () => {
    const notTape: GraphSnapshot = {
      ...bounced,
      units: bounced.units.map((u) => (u.uuid === "t" ? { ...u, instrument: "VaporisateurDeviceBox" } : u)),
    };
    const judgement = judgeBounceEdit(before, notTape);
    expect(judgement.verdict).toBe("differs");
    expect(judgement.detail).toContain("VaporisateurDeviceBox");
  });

  it("reads differs when regions of two source units were muted", () => {
    const touched: GraphSnapshot = {
      ...bounced,
      regions: bounced.regions.map((r) => (r.uuid === "ra" ? { ...r, mute: true } : r)),
    };
    const judgement = judgeBounceEdit(before, touched);
    expect(judgement.verdict).toBe("differs");
    expect(judgement.detail).toContain("2 units were muted");
  });

  it("reads differs naming another region that moved", () => {
    const moved: GraphSnapshot = {
      ...bounced,
      regions: bounced.regions.map((r) => (r.uuid === "ra" ? { ...r, position: 960 } : r)),
    };
    const judgement = judgeBounceEdit(before, moved);
    expect(judgement.verdict).toBe("differs");
    expect(judgement.detail).toContain("region ra changed");
    expect(judgement.detail).toContain("960");
  });

  it("reads differs naming another region that was deleted", () => {
    const deleted: GraphSnapshot = { ...bounced, regions: bounced.regions.filter((r) => r.uuid !== "ra") };
    const judgement = judgeBounceEdit(before, deleted);
    expect(judgement.verdict).toBe("differs");
    expect(judgement.detail).toBe("region ra is gone");
  });
});

describe("judgeRestored", () => {
  it("reads as-source when undo restores the project exactly", () => {
    expect(judgeRestored(before, structuredClone(before)).verdict).toBe("as-source");
  });

  it("reads differs on a missing unmute after undo", () => {
    const stillMuted: GraphSnapshot = {
      units: before.units,
      regions: before.regions.map((r) => (r.uuid === "rb" ? { ...r, mute: true } : r)),
    };
    const judgement = judgeRestored(before, stillMuted);
    expect(judgement.verdict).toBe("differs");
    expect(judgement.detail).toContain("rb");
  });

  it("reads differs when the bounce unit survives the undo", () => {
    const judgement = judgeRestored(before, { units: bounced.units, regions: before.regions });
    expect(judgement.verdict).toBe("differs");
    expect(judgement.detail).toContain(bounceTapeLabel(BOUNCE_LABEL));
  });
});

describe("judgeSameFrames", () => {
  it("reads as-source on identical frames", () => {
    const a = stereo(1000, 0);
    expect(judgeSameFrames(a, a.map((c) => c.slice()), 0).verdict).toBe("as-source");
  });

  it("reads as-source when b carries a at startFrame", () => {
    const a = stereo(500, 3);
    const b = [0, 1].map((ch) => { const c = new Float32Array(800); c.set(a[ch], 200); return c; });
    expect(judgeSameFrames(a, b, 200).verdict).toBe("as-source");
  });

  it("reads differs with the frame index when one frame is off by 1e-3", () => {
    const a = stereo(1000, 0);
    const b = a.map((c) => c.slice());
    b[1][417] += 1e-3;
    const judgement = judgeSameFrames(a, b, 0);
    expect(judgement.verdict).toBe("differs");
    expect(judgement.detail).toContain("417");
  });

  it("reads differs when b is too short to hold a", () => {
    const a = stereo(1000, 0);
    expect(judgeSameFrames(a, stereo(900, 0), 0).verdict).toBe("differs");
  });

  it("reads error when both sides are silent (nothing to compare)", () => {
    const silent = [new Float32Array(100), new Float32Array(100)];
    expect(judgeSameFrames(silent, silent, 0).verdict).toBe("error");
  });

  it("reads differs when a is silent where b sounds", () => {
    const silent = [new Float32Array(100), new Float32Array(100)];
    const judgement = judgeSameFrames(silent, stereo(100, 0), 0);
    expect(judgement.verdict).toBe("differs");
    expect(judgement.detail).toContain("frame 0");
  });
});

describe("judgeWarmStart", () => {
  it(`reads as-source when the range's first ${WARM_FRAMES} frames equal the full render at atFrame`, () => {
    const full = stereo(20000, 1);
    const range = full.map((c) => c.slice(9000, 9000 + 6000));
    expect(judgeWarmStart(range, full, 9000).verdict).toBe("as-source");
  });

  it("reads differs when the range starts cold (its head differs)", () => {
    const full = stereo(20000, 1);
    const range = full.map((c) => c.slice(9000, 9000 + 6000));
    for (const c of range) for (let i = 0; i < 300; i++) c[i] = 0;
    const judgement = judgeWarmStart(range, full, 9000);
    expect(judgement.verdict).toBe("differs");
    expect(judgement.detail).toContain("frame 0");
  });

  it("reads differs when the range is silent where the full render sounds (a cold start with nothing ringing)", () => {
    const full = stereo(20000, 1);
    expect(judgeWarmStart([new Float32Array(6000), new Float32Array(6000)], full, 9000).verdict).toBe("differs");
  });

  it("ignores what follows the first frames", () => {
    const full = stereo(20000, 1);
    const range = full.map((c) => c.slice(9000, 9000 + 6000));
    range[0][WARM_FRAMES + 10] += 0.5;
    expect(judgeWarmStart(range, full, 9000).verdict).toBe("as-source");
  });
});

describe("judgeLanes", () => {
  it("reads as-source when every region sits on the lane assignLanes gives", () => {
    expect(judgeLanes([0, 1, 0], [0, 1, 0]).verdict).toBe("as-source");
  });

  it("reads differs naming the region on the wrong lane", () => {
    const judgement = judgeLanes([0, 0], [0, 1]);
    expect(judgement.verdict).toBe("differs");
    expect(judgement.detail).toContain("region 2");
  });

  it("reads error when assignLanes puts every span on lane 0 (no overlap: nothing to test)", () => {
    const judgement = judgeLanes([0, 0], [0, 0]);
    expect(judgement.verdict).toBe("error");
    expect(judgement.detail).toContain("no overlap");
  });
});

describe("judgeLevel", () => {
  const at = (db: number): Float32Array[] => {
    const peak = Math.pow(10, db / 20);
    return [new Float32Array([0, peak / 2, -peak, 0]), new Float32Array([0, peak / 4, 0, 0])];
  };

  it("passes a peak inside the span, its ends included", () => {
    expect(judgeLevel(at(-6)).verdict).toBe("as-source");
    expect(judgeLevel(at(LEVEL_MIN_DB + 0.01)).verdict).toBe("as-source");
    expect(judgeLevel(at(LEVEL_MAX_DB - 0.01)).verdict).toBe("as-source");
  });

  it("reads a peak under the floor as too quiet", () => {
    const judgement = judgeLevel(at(LEVEL_MIN_DB - 0.1));
    expect(judgement.verdict).toBe("differs");
    expect(judgement.detail).toMatch(/^too quiet/);
    expect(judgeLevel(at(-45)).verdict).toBe("differs");
  });

  it("reads a peak over the ceiling as too loud", () => {
    const judgement = judgeLevel(at(LEVEL_MAX_DB + 0.1));
    expect(judgement.verdict).toBe("differs");
    expect(judgement.detail).toMatch(/^too loud/);
  });

  it("reads silence as too quiet and an empty render as an error", () => {
    expect(judgeLevel([new Float32Array(8)]).verdict).toBe("differs");
    expect(judgeLevel([]).verdict).toBe("error");
  });
});
