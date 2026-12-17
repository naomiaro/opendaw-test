import {describe, expect, it} from "vitest";
import {
    F32_ULP_TOL, judgeBracketed, judgeConstant, judgeDiffers, judgeIdentical, judgeLevels, judgePeriod,
    judgePermutationPerCycle, judgeRepeat, judgeSeries, MOTION_FLOOR, MotionFloorError, NonFiniteSeriesError, requireMotion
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
    it("judgeIdentical bitwise: −0 against +0 differs only under it", () => {
        const a = Float32Array.from(ramp(8));
        a[0] = 0;
        const b = a.slice();
        b[0] = -0;
        expect(judgeIdentical("as-source", a, b).status).toBe("as-source");
        const bitwise = judgeIdentical("as-source", a, b, {bitwise: true});
        expect(bitwise.status).toBe("differs");
        expect(bitwise.values.worstIndex).toBe(0);
        expect(judgeIdentical("as-source", a, a.slice(), {bitwise: true}).status).toBe("as-source");
    });
    it("judgeIdentical refuses an empty series, allowStill included", () => {
        const empty = new Float32Array(0);
        expect(() => judgeIdentical("as-source", empty, empty.slice(), {allowStill: true})).toThrow(/empty series/);
        expect(() => judgeIdentical("as-source", empty, Float32Array.from(ramp(8)), {allowStill: true, bitwise: true})).toThrow(/empty series/);
    });
    it("judgeDiffers refuses series of different lengths", () => {
        const a = Float32Array.from(ramp(8));
        expect(() => judgeDiffers("as-claimed", a, Float32Array.from(ramp(9)).map(x => 1 - x))).toThrow(/8 and 9 values/);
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
    it("a non-finite value anywhere throws NonFiniteSeriesError, in every judge", () => {
        const good = ramp(6);
        const bad = (v: number): number[] => {const b = good.slice(); b[3] = v; return b;};
        const f32 = (x: number[]): Float32Array => Float32Array.from(x);
        const pulses = good.map((_, i) => i * 10);
        for (const v of [NaN, Infinity, -Infinity]) {
            const cases: Array<[string, () => unknown]> = [
                ["series got", () => judgeSeries("as-claimed", bad(v), good, 1e-6)],
                ["series expected", () => judgeSeries("as-claimed", good, bad(v), 1e-6)],
                ["bracket got", () => judgeBracketed("as-source", bad(v), good, good, 1e-6)],
                ["bracket lo", () => judgeBracketed("as-source", good, bad(v), good, 1e-6)],
                ["bracket hi", () => judgeBracketed("as-source", good, good, bad(v), 1e-6)],
                ["identical a", () => judgeIdentical("as-claimed", f32(bad(v)), f32(good))],
                ["identical b", () => judgeIdentical("as-claimed", f32(good), f32(bad(v)), {allowStill: true})],
                ["differs a", () => judgeDiffers("differs", f32(bad(v)), f32(good))],
                ["differs b", () => judgeDiffers("differs", f32(good), f32(bad(v)))],
                ["constant", () => judgeConstant("as-claimed", [1, 1, v], 1e-6)],
                ["period values", () => judgePeriod("as-claimed", bad(v), pulses, 480, 1)],
                ["period pulses", () => judgePeriod("as-claimed", good, bad(v), 480, 1)],
                ["levels", () => judgeLevels("as-claimed", bad(v), 4, 1e-6)],
                ["repeat", () => judgeRepeat("as-claimed", [...bad(v), ...good], 6)],
                ["permutation", () => judgePermutationPerCycle("as-claimed", [1, 2, 3, v], 4)],
                ["requireMotion", () => requireMotion(bad(v), "x")]
            ];
            for (const [name, run] of cases) {
                expect(run, `${name} with ${v}`).toThrow(NonFiniteSeriesError);
            }
        }
    });
    it("judgeRepeat refuses a still series unless allowed", () => {
        expect(() => judgeRepeat("as-claimed", [0, 0, 0, 0], 2)).toThrow(MotionFloorError);
        expect(judgeRepeat("as-claimed", [0, 0, 0, 0], 2, {allowStill: true}).status).toBe("as-claimed");
    });
});
