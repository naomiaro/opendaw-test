import { describe, expect, it } from "vitest";
import { CONTRACT_REGION_PULSES } from "./instrumentContractBuilders";
import { classifyShift, judgeSlot, SLOT_PULSES, SLOT_SECONDS, SURVEY, surveyVerdict, type SurveyRow } from "./liveTuningSurvey";
import type { StereoRender } from "./instrumentContractTypes";

const RATE = 48000;
const capture = (hz: number, gain = 0.3): StereoRender => {
  const left = Float32Array.from({ length: 2 * SLOT_SECONDS * RATE }, (_, i) => gain * Math.sin((2 * Math.PI * hz * i) / RATE));
  return { left, right: left, rate: RATE };
};
const rows = (change: Partial<Record<string, SurveyRow["result"]>> = {}): SurveyRow[] =>
  SURVEY.map(({ id }) => ({ id, result: change[id] ?? "follows", shift: 1, detail: "" }));

describe("the live tuning survey", () => {
  it("has the control and Tubular, and every slot fits the rig's note region", () => {
    const ids = SURVEY.map(({ id }) => id);
    expect(ids).toContain("vaporisateur");
    expect(ids).toContain("tubular");
    expect(SURVEY.length * SLOT_PULSES).toBeLessThanOrEqual(CONTRACT_REGION_PULSES);
  });
  it("classifies a shift", () => {
    expect([classifyShift(1), classifyShift(0), classifyShift(0.5), classifyShift(-1), classifyShift(NaN)])
      .toEqual(["follows", "stays", "unclear", "unclear", "unclear"]);
  });
  it("reads a slot that follows, one that stays and a silent one", () => {
    const [control] = SURVEY;
    expect(judgeSlot(control, 1, capture(261.626), capture(277.18)).result).toBe("follows");
    expect(judgeSlot(control, 1, capture(261.626), capture(261.626)).result).toBe("stays");
    expect(judgeSlot(control, 1, capture(261.626), capture(277.18, 0)).result).toBe("unclear");
  });
  it("gives a verdict only with every row read and the control following", () => {
    expect(surveyVerdict(rows())).toBe("ALL FOLLOW");
    expect(surveyVerdict(rows({ tubular: "stays" }))).toBe("SOME STAY");
    expect(surveyVerdict(rows({ vaporisateur: "stays" }))).toBe("INCONCLUSIVE");
    expect(surveyVerdict(rows({ neon: "unclear" }))).toBe("INCONCLUSIVE");
    expect(surveyVerdict(rows().slice(1))).toBe("INCONCLUSIVE");
  });
});
