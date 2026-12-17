import {describe, expect, it} from "vitest";
import {assertWholeQuanta, joinSteps, RENDER_QUANTUM} from "./modulationTransport";

describe("modulationTransport", () => {
    it("joinSteps concatenates per channel in order", () => {
        const a = [new Float32Array([1, 2]), new Float32Array([5, 6])];
        const b = [new Float32Array([3]), new Float32Array([7])];
        const out = joinSteps([a, b]);
        expect(out.length).toBe(2);
        expect(Array.from(out[0])).toEqual([1, 2, 3]);
        expect(Array.from(out[1])).toEqual([5, 6, 7]);
    });
    it("joinSteps of nothing is empty", () => {
        expect(joinSteps([])).toEqual([]);
    });
    it("joinSteps refuses a chunk with a different channel count", () => {
        expect(() => joinSteps([[new Float32Array(1)], [new Float32Array(1), new Float32Array(1)]])).toThrow();
    });
    it("joinSteps refuses channels of unequal length inside a chunk", () => {
        expect(() => joinSteps([[new Float32Array(2), new Float32Array(1)]])).toThrow();
    });
    it("a quantum is 128 frames", () => {
        expect(RENDER_QUANTUM).toBe(128);
    });
    it("assertWholeQuanta accepts multiples of 128", () => {
        expect(() => assertWholeQuanta(128)).not.toThrow();
        expect(() => assertWholeQuanta(1280)).not.toThrow();
    });
    it("assertWholeQuanta refuses a partial quantum, zero, negatives and non-integers", () => {
        expect(() => assertWholeQuanta(100)).toThrow(/128/);
        expect(() => assertWholeQuanta(0)).toThrow();
        expect(() => assertWholeQuanta(-128)).toThrow();
        expect(() => assertWholeQuanta(128.5)).toThrow();
        expect(() => assertWholeQuanta(NaN)).toThrow();
    });
});
