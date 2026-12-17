// Plain Node must load this file: no SDK value imports.

export const PPQN_QUARTER = 960;
export const UPDATE_PULSES = 10;
export const QUANTUM_FRAMES = 128;

export interface GridSpec {
    rate: number;
    bpm: number;
    startPulse: number;
    frames: number;
}

export interface TickReading {
    pulse: number;
    frame: number;
    value: number;
}

const framesPerPulse = (spec: GridSpec): number => (60 / spec.bpm) * spec.rate / PPQN_QUARTER;

/** Frame of a pulse, fractional, relative to `startPulse`. */
export function pulseToFrame(spec: GridSpec, pulse: number): number {
    return (pulse - spec.startPulse) * framesPerPulse(spec);
}

/** Absolute pulse positions of every update tick (multiples of UPDATE_PULSES at or after `startPulse`) inside the render. */
export function tickPulses(spec: GridSpec): number[] {
    const result: number[] = [];
    let pulse = Math.ceil(spec.startPulse / UPDATE_PULSES) * UPDATE_PULSES;
    while (pulseToFrame(spec, pulse) < spec.frames) {
        result.push(pulse);
        pulse += UPDATE_PULSES;
    }
    return result;
}

/** One value per update tick, read at the midpoint to the next tick; ticks whose midpoint is out of range are skipped. */
export function readTicks(channel: Float32Array, spec: GridSpec): TickReading[] {
    const readings: TickReading[] = [];
    for (const pulse of tickPulses(spec)) {
        const frame = pulseToFrame(spec, pulse);
        const next = pulseToFrame(spec, pulse + UPDATE_PULSES);
        const index = Math.floor((frame + next) / 2);
        if (index < 0 || index >= channel.length) {continue;}
        readings.push({pulse, frame, value: channel[index]});
    }
    return readings;
}

export function quantumStartFrame(frame: number): number {
    return Math.floor(frame / QUANTUM_FRAMES) * QUANTUM_FRAMES;
}

/**
 * Which edge of its render quantum a modulator's value is computed for. The modulator advances once per quantum and a
 * tick reads the value of the quantum holding it; whether that value belongs to the quantum's first frame or to the
 * frame after its last is the engine's, read by the calibration row `edge-saw`.
 * Measured "start" at both page rates: the start-edge model fits a 1-bar Saw ↑ within 3.5e-8 (48 kHz) and 3.65e-8
 * (44.1 kHz) at every tick, the end-edge model is off by a whole quantum's step (1.33e-3 / 1.45e-3).
 * Register: debug/2026-12-17-modulation/note.md (Calibration).
 */
export const MODULATOR_EDGE: "start" | "end" = "start";

/** The frame (relative to the render start) whose modulator value a tick at `tickFrame` reads */
export function modelTimeOfTick(tickFrame: number): number {
    return quantumStartFrame(tickFrame) + (MODULATOR_EDGE === "end" ? QUANTUM_FRAMES : 0);
}
