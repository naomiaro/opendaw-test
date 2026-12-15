import {describe, expect, it} from "vitest"
import {readPass} from "./readPasses"
import type {Slot} from "./moves"
import type {Instrument} from "./pattern"

const RATE = 48000
const BPM = 100
const SEC_PER_PPQN = 60 / (BPM * 960)
const seconds = (position: number) => position * SEC_PER_PPQN

const silent = () => new Float32Array(RATE * 4)
const stemsOf = (over: Partial<Record<Instrument, Float32Array>> = {}): Record<Instrument, Float32Array> =>
    ({kick: silent(), snare: silent(), hat: silent(), bass: silent(), ...over})

// a short decaying 1 kHz click
const click = (stem: Float32Array, at: number, amplitude = 0.8) => {
    const from = Math.round(at * RATE)
    for (let i = 0; i < 0.03 * RATE && from + i < stem.length; i++) {
        stem[from + i] += amplitude * Math.sin(2 * Math.PI * 1000 * i / RATE) * Math.exp(-i / (0.006 * RATE))
    }
}
// a sine note of `midi` from `at` for `length` seconds, 1 ms attack
const tone = (stem: Float32Array, at: number, midi: number, length: number) => {
    const from = Math.round(at * RATE)
    const hz = 440 * Math.pow(2, (midi - 69) / 12)
    for (let i = 0; i < length * RATE && from + i < stem.length; i++) {
        stem[from + i] += 0.5 * Math.min(1, i / (0.001 * RATE)) * Math.sin(2 * Math.PI * hz * i / RATE)
    }
}
const noise = (stem: Float32Array, amplitude: number) => {
    let state = 12345
    for (let i = 0; i < stem.length; i++) {
        state = (state * 1664525 + 1013904223) >>> 0
        stem[i] += amplitude * ((state / 0xffffffff) * 2 - 1)
    }
}

const slot = (id: string, instrument: Instrument, position: number, extra: Partial<Slot> = {}): Slot =>
    ({id, instrument, position, kind: "plain", ...extra})

describe("readPass", () => {
    it("reads a present slot as played and an absent one as not", () => {
        const snare = silent()
        noise(snare, 0.0005)
        click(snare, seconds(960))
        const read = readPass(stemsOf({snare}), RATE, 0, [slot("a", "snare", 960), slot("b", "snare", 2880)], BPM)
        expect(read).toEqual([{id: "a", played: true}, {id: "b", played: false}])
    })

    it("offsets every slot by the pass start", () => {
        const snare = silent()
        click(snare, 1 + seconds(960))
        const read = readPass(stemsOf({snare}), RATE, 1, [slot("a", "snare", 960), slot("b", "snare", 1920)], BPM)
        expect(read.map(r => r.played)).toEqual([true, false])
    })

    it("counts the hits of a roll", () => {
        const hat = silent()
        noise(hat, 0.0005)
        for (let k = 0; k < 4; k++) click(hat, seconds(480) + k * 0.07, 0.8 - k * 0.1)
        const read = readPass(stemsOf({hat}), RATE, 0, [slot("r", "hat", 480, {kind: "roll", rollCount: 4})], BPM)
        expect(read).toEqual([{id: "r", played: true, hits: 4}])
    })

    it("reads a roll that did not roll as one hit, and a missing one as none", () => {
        const hat = silent()
        click(hat, seconds(480))
        const read = readPass(stemsOf({hat}), RATE, 0, [
            slot("one", "hat", 480, {kind: "roll", rollCount: 4}), slot("none", "hat", 1440, {kind: "roll", rollCount: 4})
        ], BPM)
        expect(read).toEqual([{id: "one", played: true, hits: 1}, {id: "none", played: false, hits: 0}])
    })

    it("reads the pitch placed among the alternates", () => {
        const pitches = [28, 35, 40]
        for (const placed of pitches) {
            const bass = silent()
            tone(bass, seconds(1920), placed, 0.25)
            const read = readPass(stemsOf({bass}), RATE, 0, [slot("p", "bass", 1920, {kind: "pick", pitches})], BPM)
            expect(read).toEqual([{id: "p", played: true, pitch: placed}])
        }
    })

    it("reads a pick that did not sound as not played, without a pitch", () => {
        const read = readPass(stemsOf(), RATE, 0, [slot("p", "bass", 1920, {kind: "pick", pitches: [28, 35, 40]})], BPM)
        expect(read).toEqual([{id: "p", played: false}])
    })

    it("reads a stem of faint noise only as nothing played", () => {
        const stems = stemsOf()
        for (const instrument of ["kick", "snare", "hat", "bass"] as const) noise(stems[instrument], 0.0005)
        const slots = [
            slot("k", "kick", 0), slot("s", "snare", 960), slot("g", "snare", 1200, {kind: "chance"}),
            slot("r", "hat", 480, {kind: "roll", rollCount: 4}), slot("p", "bass", 1920, {kind: "pick", pitches: [28, 35, 40]})
        ]
        const read = readPass(stems, RATE, 0, slots, BPM)
        expect(read.map(r => r.played)).toEqual([false, false, false, false, false])
        expect(read[3].hits).toBe(0)
    })

    it("reads noise between hits as not played when the stem has gaps", () => {
        const snare = silent()
        noise(snare, 0.01)
        click(snare, seconds(960))
        const read = readPass(stemsOf({snare}), RATE, 0, [slot("a", "snare", 960), slot("b", "snare", 2880)], BPM)
        expect(read.map(r => r.played)).toEqual([true, false])
    })

    it("reads every sounded eighth of a bass line that sounds almost all the time", () => {
        const bass = new Float32Array(Math.round(RATE * 16 * seconds(480)))
        const eighth = seconds(480)
        const skipped = 5
        for (let n = 0; n < 16; n++) {
            if (n === skipped) continue
            const at = n * eighth
            const hz = 164.8
            const from = Math.round(at * RATE)
            const length = Math.round((eighth - 0.001) * RATE)
            for (let i = 0; i < length; i++) {
                const attack = Math.min(1, i / (0.001 * RATE))
                const release = Math.min(1, (length - i) / (0.003 * RATE))
                bass[from + i] += 0.5 * attack * release * Math.sin(2 * Math.PI * hz * i / RATE)
            }
        }
        const slots = Array.from({length: 16}, (_, n) => slot(`b${n}`, "bass", n * 480, {kind: "pick", pitches: [28, 35, 40]}))
        const read = readPass(stemsOf({bass}), RATE, 0, slots, BPM)
        expect(read.map(r => r.played)).toEqual([...Array(5).fill(true), false, ...Array(10).fill(true)])
    })

    it("reads a hit 3 ms late in its own slot, and a hit 3 ms into the next slot's window in the next", () => {
        const snare = silent()
        click(snare, seconds(960) + 0.003)
        const read = readPass(stemsOf({snare}), RATE, 0, [slot("a", "snare", 960), slot("b", "snare", 960 + 240)], BPM)
        expect(read.map(r => r.played)).toEqual([true, false])
    })

    it("does not read the long tail of an earlier hit as a hit in the next slot", () => {
        const snare = silent()
        const from = Math.round((seconds(960) - 0.002) * RATE)
        for (let i = 0; i < 0.3 * RATE; i++) {
            snare[from + i] = 0.9 * Math.exp(-i / (0.12 * RATE)) * Math.sin(2 * Math.PI * 200 * i / RATE)
        }
        const read = readPass(stemsOf({snare}), RATE, 0, [slot("a", "snare", 960), slot("b", "snare", 960 + 240)], BPM)
        expect(read.map(r => r.played)).toEqual([true, false])
    })

    it("gates on an absolute floor when the stem is digitally silent", () => {
        const snare = silent()
        const at = Math.round(seconds(960) * RATE)
        for (let i = 0; i < 200; i++) snare[at + i] = 1e-5 * Math.sin(Math.PI * i / 200)
        click(snare, seconds(2880))
        const read = readPass(stemsOf({snare}), RATE, 0, [slot("residue", "snare", 960), slot("hit", "snare", 2880)], BPM)
        expect(read.map(r => r.played)).toEqual([false, true])
    })
})
