import {readFileSync} from "node:fs"
import {describe, expect, it} from "vitest"
import {NoteEvent} from "@opendaw/lib-dsp"
import {NoteEventFeatures} from "@opendaw/studio-adapters"
import {readPass} from "./readPasses"
import {ROLL_CURVE, ROLL_FADE, ROLL_LENGTH, type Slot, slotsFor} from "./moves"
import {type Instrument, PASS_PPQN, WRITTEN} from "./pattern"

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
// a sine voice with the Vaporisateur's default envelope: 5 ms attack, 100 ms decay to a sustain of 0.5, and a
// 500 ms release after the note's length, so the page's bass line is a stack of overlapping voices
const sine = (stem: Float32Array, at: number, midi: number, length: number, velocity: number) => {
    const from = Math.round(at * RATE)
    const hz = 440 * Math.pow(2, (midi - 69) / 12)
    const held = Math.round(length * RATE)
    const envelope = (i: number): number => i < 0.005 * RATE ? i / (0.005 * RATE)
        : Math.max(0.5, 1 - 0.5 * (i - 0.005 * RATE) / (0.1 * RATE))
    const release = 0.5 * RATE
    for (let i = 0; i < held + release && from + i < stem.length; i++) {
        const level = i < held ? envelope(i) : envelope(held) * Math.max(0, 1 - (i - held) / release)
        stem[from + i] += 0.3 * velocity * level * Math.sin(2 * Math.PI * hz * i / RATE)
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

    it("reads a bass pickup added over a sustained line by its pitch: present as played, absent as skipped", () => {
        // the page's first bar: E1 (28) and B1 (35) eighths, and a pickup on its last sixteenth at B1, the pitch of
        // the eighth two before it, whose release is still sounding
        const line = (withPickup: boolean): Float32Array => {
            const bass = new Float32Array(Math.round(RATE * seconds(3840 + 960)))
            const figure = [28, 28, 35, 28, 28, 28, 35, 28, 28]
            figure.forEach((pitch, n) => sine(bass, seconds(n * 480), pitch, seconds(480), n % 2 === 0 ? 0.9 : 0.75))
            if (withPickup) sine(bass, seconds(3600), 35, seconds(240), 0.6)
            return bass
        }
        const pickup = slot("ghost-bass", "bass", 3600, {kind: "chance", pitch: 35})
        const eighth = slot("bass-8", "bass", 3360)
        expect(readPass(stemsOf({bass: line(true)}), RATE, 0, [pickup, eighth], BPM).map(r => r.played)).toEqual([true, true])
        expect(readPass(stemsOf({bass: line(false)}), RATE, 0, [pickup, eighth], BPM).map(r => r.played)).toEqual([false, true])
    })

    it("reads every roll's written count, and every other hat, on the page's own hat sample", () => {
        const hat = new Float32Array(Math.ceil(seconds(PASS_PPQN) * RATE) + RATE)
        const slots = slotsFor(new Set(["hatRolls"])).filter(s => s.instrument === "hat")
        expect(slots.filter(s => s.kind === "roll").map(s => s.rollCount)).toEqual([3, 4, 6])
        for (const note of WRITTEN.filter(n => n.instrument === "hat")) {
            const count = slots.find(s => s.id === note.id)?.rollCount ?? 1
            for (const part of partsOf(note.position, note.duration, count)) {
                nano(hat, HAT_SAMPLE, part.position, part.duration, note.velocity * part.velocity)
            }
        }
        const read = readPass(stemsOf({hat}), RATE, 0, slots, BPM)
        expect(read.filter(r => r.hits !== undefined).map(r => r.hits)).toEqual([3, 4, 6])
        expect(read.every(r => r.played)).toBe(true)
    })
})

// The page's hat as the Nano plays it at its root key: the sample at its own rate, 1 ms attack, 50 ms release from the
// note-off (squared, as the Nano's envelope is)
const wavLeft = (path: string): Float32Array => {
    const bytes = readFileSync(path)
    let offset = 12
    let channels = 2
    let bits = 24
    while (offset < bytes.length) {
        const id = bytes.toString("ascii", offset, offset + 4)
        const size = bytes.readUInt32LE(offset + 4)
        if (id === "fmt ") {
            channels = bytes.readUInt16LE(offset + 10)
            bits = bytes.readUInt16LE(offset + 22)
        }
        if (id === "data") {
            const width = bits / 8
            const frames = size / (width * channels)
            const left = new Float32Array(frames)
            for (let i = 0; i < frames; i++) left[i] = bytes.readIntLE(offset + 8 + i * channels * width, width) / 2 ** (bits - 1)
            return left
        }
        offset += 8 + size
    }
    throw new Error(`no data chunk in ${path}`)
}
const HAT_SAMPLE = wavLeft("public/audio/90sSamplePack/Hats/Hi Hat 27.wav")

// What NoteEventBoxAdapter.parts() gives for the page's roll settings
const partsOf = (position: number, duration: number, count: number) => count <= 1
    ? [{position, duration, velocity: 1}]
    : Array.from({length: count}, (_, index) => {
        const a = Math.floor(NoteEvent.curveFunc(index / count, ROLL_CURVE) * duration)
        const b = Math.floor(NoteEvent.curveFunc((index + 1) / count, ROLL_CURVE) * duration)
        return {
            position: position + a, duration: Math.max(1, Math.floor((b - a) * ROLL_LENGTH)),
            velocity: NoteEventFeatures.velocityGain(ROLL_FADE, index, count)
        }
    })

const nano = (stem: Float32Array, sample: Float32Array, position: number, duration: number, velocity: number) => {
    const from = Math.round(seconds(position) * RATE)
    const off = Math.round(seconds(duration) * RATE)
    const attack = 0.001 * RATE
    const release = 0.05 * RATE
    for (let i = 0; i < sample.length && i < off + release && from + i < stem.length; i++) {
        const level = i < off ? Math.min(1, i / attack) : Math.max(0, 1 - (i - off) / release)
        stem[from + i] += sample[i] * velocity * level * level
    }
}
