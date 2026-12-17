import {describe, expect, it} from "vitest";
import {
    F32_ULP_TOL, judgeBracketed, judgeConstant, judgeDiffers, judgeIdentical, judgeLevels, judgePeriod,
    judgePermutationPerCycle, judgeRepeat, judgeSeries, MOTION_FLOOR, MotionFloorError, requireMotion
} from "./modulationJudges";

const ramp = (n: number): number[] => Array.from({length: n}, (_, i) => i / (n - 1));

describe("modulationJudges", () => {
    it("constants", () => {
        expect(F32_ULP_TOL).toBe(2 ** -22);
        expect(MOTION_FLOOR).toBe(0.01);
    });
    it("requireMotion throws below the floor", () => {
        expect(() => requireMotion([0.5, 0.5], "x")).toThrow(MotionFloorError);
        expect(() => requireMotion(ramp(5), "x")).not.toThrow();
    });
    it("judgeSeries", () => {
        const a = ramp(10);
        expect(judgeSeries("as-claimed", a, a, 1e-6).status).toBe("as-claimed");
        const b = a.slice();
        b[4] += 0.1;
        const v = judgeSeries("as-claimed", b, a, 1e-6);
        expect(v.status).toBe("differs");
        expect(v.values.worstIndex).toBe(4);
        expect(v.values.worstError).toBeCloseTo(0.1, 6);
    });
    it("judgeBracketed", () => {
        const lo = [0, 0.5], hi = [1, 0.4];
        expect(judgeBracketed("as-source", [0.5, 0.45], lo, hi, 0).status).toBe("as-source");
        const v = judgeBracketed("as-source", [0.5, 0.6], lo, hi, 0.01);
        expect(v.status).toBe("differs");
        expect(v.values.worstIndex).toBe(1);
    });
    it("judgeIdentical", () => {
        const a = Float32Array.from(ramp(8));
        expect(judgeIdentical("as-claimed", a, a.slice()).status).toBe("as-claimed");
        const b = a.slice();
        b[3] += 1e-7;
        expect(judgeIdentical("as-claimed", a, b).status).toBe("differs");
        const z = new Float32Array(8);
        expect(() => judgeIdentical("as-claimed", z, z.slice())).toThrow(MotionFloorError);
        expect(judgeIdentical("as-claimed", z, z.slice(), {allowStill: true}).status).toBe("as-claimed");
    });
    it("judgeDiffers", () => {
        const a = Float32Array.from(ramp(8));
        const b = a.map(x => 1 - x);
        expect(judgeDiffers("differs", a, b).status).toBe("differs");
        expect(judgeDiffers("as-claimed", a, b).status).toBe("as-claimed");
        expect(judgeDiffers("as-claimed", a, a.slice()).status).toBe("differs");
        expect(() => judgeDiffers("as-claimed", new Float32Array(8), b)).toThrow(MotionFloorError);
    });
    it("judgeConstant", () => {
        expect(judgeConstant("as-claimed", [0.3, 0.3, 0.3000001], 1e-5).status).toBe("as-claimed");
        expect(judgeConstant("as-claimed", [0.3, 0.4], 1e-5).status).toBe("differs");
    });
    it("judgePeriod reads 480 pulses off a sine", () => {
        const pulses = Array.from({length: 200}, (_, i) => i * 10);
        const values = pulses.map(p => Math.sin(2 * Math.PI * p / 480 + 0.3));
        const v = judgePeriod("as-claimed", values, pulses, 480, 1);
        expect(v.status).toBe("as-claimed");
        expect(Math.abs((v.values.periodPulses as number) - 480)).toBeLessThan(1);
        expect(judgePeriod("as-claimed", values, pulses, 960, 1).status).toBe("differs");
        expect(judgePeriod("as-claimed", pulses.map(() => 0.5), pulses, 480, 1).status).toBe("differs");
    });
    it("judgeLevels", () => {
        const four = [-1, -1 / 3, 1 / 3, 1, 1 / 3, -1];
        expect(judgeLevels("as-claimed", four, 4, 1e-6).status).toBe("as-claimed");
        expect(judgeLevels("as-claimed", four, 3, 1e-6).status).toBe("differs");
        expect(judgeLevels("as-claimed", [-1, -0.2, 1], 3, 1e-6).status).toBe("differs");
        expect(judgeLevels("as-claimed", [0.5, 0.5], 1, 1e-6).status).toBe("as-claimed");
        expect(judgeLevels("as-claimed", [0.5, 0.6], 1, 1e-6).status).toBe("differs");
    });
    it("judgeRepeat", () => {
        expect(judgeRepeat("as-claimed", [1, 2, 3, 1, 2, 3, 1], 3).status).toBe("as-claimed");
        const v = judgeRepeat("as-claimed", [1, 2, 3, 1, 9, 3], 3);
        expect(v.status).toBe("differs");
        expect(v.values.worstIndex).toBe(1);
    });
    it("judgePermutationPerCycle", () => {
        expect(judgePermutationPerCycle("as-claimed", [1, 2, 3, 4, 4, 3, 2, 1], 4).status).toBe("as-claimed");
        expect(judgePermutationPerCycle("as-claimed", [1, 1, 3, 4, 4, 3, 2, 1], 4).status).toBe("differs");
        expect(judgePermutationPerCycle("as-claimed", [1, 2, 3, 4, 4, 3, 2], 4).status).toBe("as-claimed");
    });
    it("a NaN tick never holds", () => {
        const a = ramp(6);
        for (const index of [0, 3, 5]) {
            const b = a.slice();
            b[index] = NaN;
            expect(judgeSeries("as-claimed", b, a, 1e-6).status).toBe("differs");
            expect(judgeSeries("as-claimed", a, b, 1e-6).status).toBe("differs");
            expect(judgeBracketed("as-source", b, a, a, 1e-6).status).toBe("differs");
            expect(judgeRepeat("as-claimed", [...b, ...b], 6).status).toBe("differs");
        }
        const first = judgeSeries("as-claimed", [NaN, 1, 2], [0, 1, 2], 1e-6);
        expect(first.values.worstIndex).toBe(0);
    });
    it("judgeRepeat refuses a still series unless allowed", () => {
        expect(() => judgeRepeat("as-claimed", [0, 0, 0, 0], 2)).toThrow(MotionFloorError);
        expect(judgeRepeat("as-claimed", [0, 0, 0, 0], 2, {allowStill: true}).status).toBe("as-claimed");
    });
});
