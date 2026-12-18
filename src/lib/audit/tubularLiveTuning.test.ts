import { describe, expect, it } from "vitest";
import { A4_BASE_HZ, A4_RAISED_HZ, judgeTubularTuning, type TuningReads } from "./tubularLiveTuning";

const C4 = 261.6256;
const UP = C4 * (A4_RAISED_HZ / A4_BASE_HZ);
const follows = { base: C4, raised: UP, restored: C4 };
const stays = { base: C4, raised: C4, restored: C4 };
const bug: TuningReads = { vaporisateur: follows, tubular: stays, tubularLate: { raised: UP, restored: UP } };
const fixed: TuningReads = { vaporisateur: follows, tubular: follows, tubularLate: { raised: UP, restored: C4 } };

describe("judgeTubularTuning", () => {
  it("reads each Tubular keeping the A4 of its creation as BUG PRESENT", () => {
    expect(judgeTubularTuning(bug).verdict).toBe("BUG PRESENT");
  });
  it("reads both Tubulars following as FIXED", () => {
    expect(judgeTubularTuning(fixed).verdict).toBe("FIXED");
  });
  it("is INCONCLUSIVE when the control does not follow, whatever the Tubulars do", () => {
    for (const reads of [bug, fixed]) {
      for (const vaporisateur of [stays, { ...follows, restored: UP }]) {
        expect(judgeTubularTuning({ ...reads, vaporisateur }).verdict).toBe("INCONCLUSIVE");
      }
    }
  });
  it("is INCONCLUSIVE on half a signature and on a read without a pitch", () => {
    expect(judgeTubularTuning({ ...bug, tubularLate: { raised: UP, restored: C4 } }).verdict).toBe("INCONCLUSIVE");
    expect(judgeTubularTuning({ ...bug, tubularLate: { raised: C4, restored: C4 } }).verdict).toBe("INCONCLUSIVE");
    expect(judgeTubularTuning({ ...fixed, tubular: { ...follows, restored: UP } }).verdict).toBe("INCONCLUSIVE");
    expect(judgeTubularTuning({ ...bug, tubular: { ...stays, raised: NaN } }).verdict).toBe("INCONCLUSIVE");
  });
});
