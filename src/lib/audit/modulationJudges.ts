// Plain Node must load this file: no SDK value imports.
import type { MrStatus, MrVerdict } from "./mixerRoutingJudges";
import { fmt, num } from "./audioEffectSemanticsJudges";

/** 2 ulp at 1.0 for a float32 */
export const F32_ULP_TOL = 2 ** -22;
/** A series whose span is below this did not move: a comparison on it proves nothing */
export const MOTION_FLOOR = 0.01;

export class MotionFloorError extends Error {
    constructor(what: string, span: number) {
        super(`${what} did not move: span ${span} < ${MOTION_FLOOR}`);
        this.name = "MotionFloorError";
    }
}

export class NonFiniteSeriesError extends Error {
    constructor(what: string, index: number, value: number) {
        super(`${what} holds a non-finite value ${value} at index ${index}: a broken probe`);
        this.name = "NonFiniteSeriesError";
    }
}

export function requireFinite(values: ArrayLike<number>, what: string): void {
    for (let i = 0; i < values.length; i++) {
        if (!Number.isFinite(values[i])) {throw new NonFiniteSeriesError(what, i, values[i]);}
    }
}

const spanOf = (values: ArrayLike<number>): number => {
    if (values.length === 0) {return 0;}
    let lo = Infinity, hi = -Infinity;
    for (let i = 0; i < values.length; i++) {
        lo = Math.min(lo, values[i]);
        hi = Math.max(hi, values[i]);
    }
    return hi - lo;
};

export function requireMotion(values: readonly number[], what: string): void {
    requireFinite(values, what);
    const span = spanOf(values);
    if (!(span >= MOTION_FLOOR)) {throw new MotionFloorError(what, span);}
}

const pick = (holds: MrStatus, ok: boolean): MrStatus => (ok ? holds : "differs");

function worst(errors: readonly number[]): { error: number; index: number } {
    let error = 0, index = -1;
    errors.forEach((raw, i) => {
        const e = Number.isNaN(raw) ? Infinity : raw;
        if (index === -1 || e > error) {error = e; index = i;}
    });
    return {error, index};
}

const worstValues = (w: { error: number; index: number }): Record<string, number | null> =>
    ({worstError: w.index < 0 ? null : num(w.error), worstIndex: w.index < 0 ? null : w.index});

export function judgeSeries(
    holds: MrStatus, got: readonly number[], expected: readonly number[], tol: number
): MrVerdict {
    requireFinite(got, "got");
    requireFinite(expected, "expected");
    const n = Math.min(got.length, expected.length);
    const w = worst(Array.from({length: n}, (_, i) => Math.abs(got[i] - expected[i])));
    const ok = got.length === expected.length && n > 0 && w.error <= tol;
    return {
        status: pick(holds, ok),
        figure: `worst error ${w.error.toExponential(2)} at tick ${w.index} of ${n}, tolerance ${tol.toExponential(2)}`,
        values: {...worstValues(w), tol, ticks: n}
    };
}

export function judgeBracketed(
    holds: MrStatus, got: readonly number[], lo: readonly number[], hi: readonly number[], tol: number
): MrVerdict {
    requireFinite(got, "got");
    requireFinite(lo, "lo");
    requireFinite(hi, "hi");
    const n = Math.min(got.length, lo.length, hi.length);
    const outside = Array.from({length: n}, (_, i) => {
        const a = Math.min(lo[i], hi[i]) - tol, b = Math.max(lo[i], hi[i]) + tol;
        return Number.isNaN(got[i]) || Number.isNaN(a) || Number.isNaN(b) ? Infinity
            : got[i] < a ? a - got[i] : got[i] > b ? got[i] - b : 0;
    });
    const w = worst(outside);
    const ok = got.length === lo.length && got.length === hi.length && n > 0 && w.error === 0;
    return {
        status: pick(holds, ok),
        figure: w.error === 0
            ? `all ${n} ticks inside their bracket`
            : `tick ${w.index} is ${w.error.toExponential(2)} outside its bracket`,
        values: {...worstValues(w), tol, ticks: n}
    };
}

/** `bitwise`: compare by `Object.is`, so −0 and +0 differ (a bit-identity claim); otherwise by `===` */
export function judgeIdentical(
    holds: MrStatus, a: Float32Array, b: Float32Array, opts?: { allowStill?: boolean; bitwise?: boolean }
): MrVerdict {
    requireFinite(a, "series a");
    requireFinite(b, "series b");
    if (a.length === 0 || b.length === 0) {throw new Error(`judgeIdentical got an empty series (${a.length} and ${b.length} values): nothing to compare`);}
    if (opts?.allowStill !== true) {requireMotion(Array.from(a), "series a");}
    const n = Math.min(a.length, b.length);
    const same = opts?.bitwise === true ? Object.is : (x: number, y: number) => x === y;
    let first = -1;
    for (let i = 0; i < n; i++) {
        if (!same(a[i], b[i])) {first = i; break;}
    }
    const ok = a.length === b.length && first === -1;
    return {
        status: pick(holds, ok),
        figure: ok ? `${n} values ${opts?.bitwise === true ? "bit-identical" : "identical"}`
            : a.length !== b.length ? `lengths differ: ${a.length} against ${b.length}`
                : `first difference at index ${first}: ${Object.is(a[first], -0) ? "-0" : a[first]} against ${Object.is(b[first], -0) ? "-0" : b[first]}`,
        values: {worstError: first < 0 ? null : num(Math.abs(a[first] - b[first])), worstIndex: first < 0 ? null : first, ticks: n}
    };
}

export function judgeDiffers(holds: MrStatus, a: Float32Array, b: Float32Array): MrVerdict {
    requireFinite(a, "series a");
    requireFinite(b, "series b");
    requireMotion(Array.from(a), "series a");
    requireMotion(Array.from(b), "series b");
    if (a.length !== b.length) {throw new Error(`judgeDiffers got series of ${a.length} and ${b.length} values: they must align`);}
    const n = a.length;
    const w = worst(Array.from({length: n}, (_, i) => Math.abs(a[i] - b[i])));
    const ok = w.error > F32_ULP_TOL;
    return {
        status: pick(holds, ok),
        figure: ok ? `differ by up to ${w.error.toExponential(2)} at tick ${w.index}`
            : `no tick differs by more than ${F32_ULP_TOL.toExponential(2)}`,
        values: {...worstValues(w), ticks: n}
    };
}

export function judgeConstant(holds: MrStatus, values: readonly number[], tol: number): MrVerdict {
    requireFinite(values, "values");
    const span = spanOf(values);
    return {
        status: pick(holds, values.length > 0 && span <= tol),
        figure: `span ${span.toExponential(2)} over ${values.length} ticks, tolerance ${tol.toExponential(2)}`,
        values: {worstError: num(span), worstIndex: null, tol, ticks: values.length}
    };
}

export function judgePeriod(
    holds: MrStatus, values: readonly number[], pulses: readonly number[], expectedPulses: number, tolPulses: number
): MrVerdict {
    requireFinite(values, "values");
    requireFinite(pulses, "pulses");
    const n = Math.min(values.length, pulses.length);
    const mean = n === 0 ? 0 : values.slice(0, n).reduce((s, v) => s + v, 0) / n;
    const crossings: number[] = [];
    for (let i = 1; i < n; i++) {
        if (values[i - 1] < mean && values[i] >= mean) {
            const t = (mean - values[i - 1]) / (values[i] - values[i - 1]);
            crossings.push(pulses[i - 1] + t * (pulses[i] - pulses[i - 1]));
        }
    }
    if (crossings.length < 2) {
        return {
            status: "differs",
            figure: `${crossings.length} rising crossings of the mean, a period needs two`,
            values: {periodPulses: null, expectedPulses, crossings: crossings.length}
        };
    }
    const gaps = crossings.slice(1).map((c, i) => c - crossings[i]).sort((x, y) => x - y);
    const mid = gaps.length >> 1;
    const period = gaps.length % 2 === 1 ? gaps[mid] : (gaps[mid - 1] + gaps[mid]) / 2;
    return {
        status: pick(holds, Math.abs(period - expectedPulses) <= tolPulses),
        figure: `period ${fmt(period)} pulses, expected ${fmt(expectedPulses)} ± ${fmt(tolPulses)}`,
        values: {periodPulses: num(period), expectedPulses, crossings: crossings.length}
    };
}

/** `values` are in the modulator's −1..1 space; the even grid is −1 + k·2/(maxLevels−1) */
export function judgeLevels(
    holds: MrStatus, values: readonly number[], maxLevels: number, tol: number
): MrVerdict {
    requireFinite(values, "values");
    const sorted = values.slice().sort((x, y) => x - y);
    const distinct: number[] = [];
    for (const v of sorted) {
        if (distinct.length === 0 || v - distinct[distinct.length - 1] > tol) {distinct.push(v);}
    }
    let offGrid = 0, offIndex = -1;
    if (maxLevels >= 2) {
        const step = 2 / (maxLevels - 1);
        values.forEach((v, i) => {
            const k = Math.round((v + 1) / step);
            const e = Math.abs(v - (-1 + k * step));
            if (e > offGrid) {offGrid = e; offIndex = i;}
        });
    }
    const countOk = maxLevels < 2 ? distinct.length === 1 : distinct.length <= maxLevels;
    const gridOk = maxLevels < 2 || offGrid <= tol;
    return {
        status: pick(holds, values.length > 0 && countOk && gridOk),
        figure: `${distinct.length} distinct levels (at most ${maxLevels}), worst distance from the even grid ${offGrid.toExponential(2)}`,
        values: {levels: distinct.length, maxLevels, worstError: num(offGrid), worstIndex: offIndex < 0 ? null : offIndex}
    };
}

export function judgeRepeat(
    holds: MrStatus, values: readonly number[], periodTicks: number, opts?: { allowStill?: boolean }
): MrVerdict {
    requireFinite(values, "values");
    if (opts?.allowStill !== true) {requireMotion(values, "series");}
    const errors: number[] = [];
    for (let i = 0; i + periodTicks < values.length; i++) {errors.push(Math.abs(values[i] - values[i + periodTicks]));}
    const w = worst(errors);
    const ok = periodTicks > 0 && errors.length > 0 && errors.every(e => e === 0);
    return {
        status: pick(holds, ok),
        figure: ok ? `${errors.length} ticks repeat exactly after ${periodTicks}`
            : errors.length === 0 ? `fewer than ${periodTicks + 1} ticks, nothing to compare`
                : `tick ${w.index} differs from tick ${w.index + periodTicks} by ${w.error.toExponential(2)}`,
        values: {...worstValues(w), periodTicks}
    };
}

export function judgePermutationPerCycle(holds: MrStatus, stepValues: readonly number[], count: number): MrVerdict {
    requireFinite(stepValues, "stepValues");
    const drawn = new Set(stepValues);
    let badCycle = -1;
    for (let c = 0; c * count < stepValues.length && badCycle < 0; c++) {
        const cycle = stepValues.slice(c * count, (c + 1) * count);
        const full = cycle.length === count;
        const unique = new Set(cycle).size === cycle.length;
        if (!unique || (full && cycle.length !== drawn.size)) {badCycle = c;}
    }
    const ok = count > 0 && stepValues.length > 0 && badCycle < 0;
    return {
        status: pick(holds, ok),
        figure: ok ? `every cycle of ${count} holds each of ${drawn.size} values once`
            : `cycle ${badCycle} repeats or misses a value (${drawn.size} distinct drawn)`,
        values: {worstError: badCycle < 0 ? null : 1, worstIndex: badCycle < 0 ? null : badCycle * count, distinct: drawn.size}
    };
}
