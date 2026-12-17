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
