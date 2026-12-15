import {detectOnsets} from "../audit/onsetDetection"
import {frequencyToPitch, readWindow} from "../audit/midiEffectSemanticsReader"
import {type Instrument, SIXTEENTH} from "./pattern"
import type {Slot} from "./moves"

// What the engine played in one pass, read from the four per-instrument stems of the offline render. The stems are
// the only source: nothing here asks the box graph what should have sounded.

export type SlotRead = {
    readonly id: string
    readonly played: boolean
    readonly hits?: number
    readonly pitch?: number
}

export type PassRead = ReadonlyArray<SlotRead>

const PPQN_PER_BEAT = 960
const EIGHTH = 480
const EARLY_SEC = 0.005
const PEAK_SEC = 0.01
const LEAD_IN_SEC = 0.01
const HOP_SEC = 0.002
const ONSET_RATIO = 0.1
const REFRACTORY_SEC = 0.02
const CLEARS_FLOOR = 10 // 20 dB
const ABSOLUTE_FLOOR = 0.001 // -60 dBFS: offline stems are digitally silent between notes, so the noise floor is often 0

// 10th percentile of the stem's 10 ms RMS windows: the level between hits (zero for digital silence)
const noiseFloor = (stem: Float32Array, sampleRate: number): number => {
    const size = Math.max(1, Math.round(PEAK_SEC * sampleRate))
    const levels: number[] = []
    for (let from = 0; from + size <= stem.length; from += size) {
        let sum = 0
        for (let i = from; i < from + size; i++) sum += stem[i] * stem[i]
        levels.push(Math.sqrt(sum / size))
    }
    if (levels.length === 0) return 0
    levels.sort((a, b) => a - b)
    const floor = levels[Math.floor(0.1 * (levels.length - 1))]
    // A stem with no gaps (a sine sounding nearly always) has its sustain as its 10th percentile: no hit could clear
    // 20 dB over it, so only the absolute floor gates it
    let peak = 0
    for (let i = 0; i < stem.length; i++) peak = Math.max(peak, Math.abs(stem[i]))
    return floor * CLEARS_FLOOR >= peak ? 0 : floor
}

const peakAfter = (stem: Float32Array, from: number, frames: number): number => {
    let peak = 0
    for (let i = Math.max(0, from); i < Math.min(stem.length, from + frames); i++) peak = Math.max(peak, Math.abs(stem[i]))
    return peak
}

// Frames of the onsets in [from, to) that clear the floor. The detector runs on a slice that starts a little before
// the window, so the tail of an earlier hit does not read as a rise at the slice's first hop.
const onsetsIn = (stem: Float32Array, sampleRate: number, floor: number, from: number, to: number): number[] => {
    const lead = Math.round(LEAD_IN_SEC * sampleRate)
    const start = Math.max(0, from - lead)
    const end = Math.min(stem.length, to)
    if (end <= from) return []
    const slice = stem.subarray(start, end)
    const peakFrames = Math.round(PEAK_SEC * sampleRate)
    return detectOnsets(slice, sampleRate, {hopSeconds: HOP_SEC, thresholdRatio: ONSET_RATIO, refractorySec: REFRACTORY_SEC})
        .map(seconds => start + Math.round(seconds * sampleRate))
        .filter(frame => frame >= from && frame < to)
        .filter(frame => {
            const peak = peakAfter(stem, frame, peakFrames)
            return peak >= Math.max(floor * CLEARS_FLOOR, ABSOLUTE_FLOOR)
        })
}

const nearest = (hz: number, pitches: readonly number[]): number => {
    const read = frequencyToPitch(hz).pitch
    return pitches.reduce((best, pitch) => Math.abs(pitch - read) < Math.abs(best - read) ? pitch : best)
}

// A slot's window is [time - 5 ms, time + one sixteenth - 5 ms); a roll's runs to the note's own length, an eighth.
export const readPass = (
    stems: Readonly<Record<Instrument, Float32Array>>, sampleRate: number, passStartSeconds: number,
    slots: ReadonlyArray<Slot>, bpm: number
): PassRead => {
    const secondsPerPpqn = 60 / (bpm * PPQN_PER_BEAT)
    const floors = new Map<Instrument, number>()
    const floorOf = (instrument: Instrument): number => {
        let floor = floors.get(instrument)
        if (floor === undefined) {
            floor = noiseFloor(stems[instrument], sampleRate)
            floors.set(instrument, floor)
        }
        return floor
    }
    return slots.map((slot): SlotRead => {
        const stem = stems[slot.instrument]
        const time = passStartSeconds + slot.position * secondsPerPpqn
        const from = Math.round((time - EARLY_SEC) * sampleRate)
        const span = slot.kind === "roll" ? EIGHTH : SIXTEENTH
        const to = Math.round((time + span * secondsPerPpqn - EARLY_SEC) * sampleRate)
        const onsets = onsetsIn(stem, sampleRate, floorOf(slot.instrument), from, to)
        const played = onsets.length > 0
        if (slot.kind === "roll") return {id: slot.id, played, hits: onsets.length}
        if (slot.kind === "pick" && slot.pitches !== undefined && played) {
            const note = readWindow(stem, sampleRate, onsets[0], to)
            return note.frequencyHz === null
                ? {id: slot.id, played}
                : {id: slot.id, played, pitch: nearest(note.frequencyHz, slot.pitches)}
        }
        return {id: slot.id, played}
    })
}
