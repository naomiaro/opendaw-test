import {describe, expect, it} from "vitest";
import {PPQN} from "@opendaw/lib-dsp";
import {
    GridSpec, modelTimeOfTick, MODULATOR_EDGE, PPQN_QUARTER, pulseToFrame, QUANTUM_FRAMES, quantumStartFrame, readTicks,
    tickPulses, UPDATE_PULSES
} from "./modulationGrid";

describe("modulationGrid", () => {
    it("PPQN_QUARTER matches the SDK", () => {
        expect(PPQN_QUARTER).toBe(PPQN.Quarter);
    });
    it("ticks at 48 kHz / 120 bpm are 250 frames apart", () => {
        const spec: GridSpec = {rate: 48000, bpm: 120, startPulse: 0, frames: 1000};
        expect(tickPulses(spec)).toEqual([0, 10, 20, 30]);
        expect(pulseToFrame(spec, 10)).toBe(250);
    });
    it("spacing at 44.1 kHz / 120 bpm is 229.6875", () => {
        const spec: GridSpec = {rate: 44100, bpm: 120, startPulse: 0, frames: 1000};
        expect(pulseToFrame(spec, 10)).toBe(229.6875);
    });
    it("startPulse 3 gives first tick 10, frame relative to start", () => {
        const spec: GridSpec = {rate: 48000, bpm: 120, startPulse: 3, frames: 1000};
        const ticks = tickPulses(spec);
        expect(ticks[0]).toBe(10);
        expect(pulseToFrame(spec, 10)).toBe(7 * 25);
        expect(ticks.every(p => p % UPDATE_PULSES === 0)).toBe(true);
    });
    it("readTicks returns each step of a staircase changing at the tick frames", () => {
        for (const rate of [48000, 44100]) {
            const spec: GridSpec = {rate, bpm: 120, startPulse: 0, frames: 4000};
            const pulses = tickPulses(spec);
            const channel = new Float32Array(spec.frames);
            for (let i = 0; i < channel.length; i++) {
                let step = -1;
                for (let k = 0; k < pulses.length; k++) {
                    if (Math.ceil(pulseToFrame(spec, pulses[k])) <= i) {step = k;}
                }
                channel[i] = step;
            }
            const readings = readTicks(channel, spec);
            expect(readings.length).toBeGreaterThanOrEqual(pulses.length - 1);
            readings.forEach((r, k) => expect(r.value).toBe(k));
        }
    });
    it("readTicks skips ticks whose midpoint is out of range", () => {
        const spec: GridSpec = {rate: 48000, bpm: 120, startPulse: 0, frames: 1000};
        expect(readTicks(new Float32Array(300), spec).map(r => r.pulse)).toEqual([0]);
    });
    it("quantumStartFrame floors to 128", () => {
        expect(quantumStartFrame(0)).toBe(0);
        expect(quantumStartFrame(255.9)).toBe(128);
        expect(quantumStartFrame(256)).toBe(256);
    });
});

describe("modelTimeOfTick", () => {
    it("is the start or the end of the quantum holding the tick, per MODULATOR_EDGE", () => {
        const offset = MODULATOR_EDGE === "end" ? QUANTUM_FRAMES : 0;
        expect(modelTimeOfTick(0)).toBe(offset);
        expect(modelTimeOfTick(229.6875)).toBe(128 + offset);
        expect(modelTimeOfTick(250)).toBe(128 + offset);
        expect(modelTimeOfTick(256)).toBe(256 + offset);
    });
});
