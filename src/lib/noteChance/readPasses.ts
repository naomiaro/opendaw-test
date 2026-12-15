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
// A roll's next hit lifts the 4 ms RMS at least 1.7 times over the 4 ms before it. On a render of the page's hat pass
// with its three rolls, every note start the engine played lifted it 2.41 times or more, the sample's own ripple 1.22
// at most.
const NEW_HIT_RISE = 1.7
const RISE_SEC = 0.004
const HIT_RISE_SEC = 0.015
const ROLL_HOP_SEC = 0.001
const PITCH_RISE = 1.15
const PITCH_SHARE = 0.2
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

const peakIn = (stem: Float32Array, from: number, frames: number): number => {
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
            const peak = peakIn(stem, frame, peakFrames)
            return peak >= Math.max(floor * CLEARS_FLOOR, ABSOLUTE_FLOOR)
        })
}

const peakFrame = (stem: Float32Array, from: number, frames: number): number => {
    let at = Math.max(0, from)
    for (let i = at; i < Math.min(stem.length, from + frames); i++) if (Math.abs(stem[i]) > Math.abs(stem[at])) at = i
    return at
}

const rms = (stem: Float32Array, from: number, frames: number): number => {
    let sum = 0
    for (let i = Math.max(0, from); i < Math.min(stem.length, from + frames); i++) sum += stem[i] * stem[i]
    return Math.sqrt(sum / frames)
}

// A roll's hits in [from, to): each a jump of the level, the RMS of the next 4 ms at least NEW_HIT_RISE times the RMS of
// the 4 ms before, its peak clear of the floor. Not the onset detector: the page's hat sample rises again about 30 ms
// into itself, which the detector reads as an onset, and its refractory then hides the next real hit of a fast roll.
// After a hit the scan moves to the hit's peak (within HIT_RISE_SEC), so a slow attack counts once; hits closer than
// that would read as one (the page's fastest roll, six in an eighth, has its two closest 40 ms apart).
const rollHits = (stem: Float32Array, sampleRate: number, floor: number, from: number, to: number): number => {
    const span = Math.round(RISE_SEC * sampleRate)
    const hop = Math.max(1, Math.round(ROLL_HOP_SEC * sampleRate))
    const peakFrames = Math.round(PEAK_SEC * sampleRate)
    const gate = Math.max(floor * CLEARS_FLOOR, ABSOLUTE_FLOOR)
    let hits = 0
    for (let frame = from; frame < to;) {
        const after = rms(stem, frame, span)
        if (after > 0 && after >= NEW_HIT_RISE * rms(stem, frame - span, span) && peakIn(stem, frame, peakFrames) >= gate) {
            hits++
            frame = peakFrame(stem, frame, Math.round(HIT_RISE_SEC * sampleRate)) + hop
        } else {
            frame += hop
        }
    }
    return hits
}

// The amplitude of one frequency in [from, from + frames), Hann-windowed so a neighbouring note a few semitones away
// leaks in at a few percent
const amplitudeAt = (stem: Float32Array, sampleRate: number, hz: number, from: number, frames: number): number => {
    let re = 0
    let im = 0
    let weights = 0
    for (let i = 0; i < frames; i++) {
        const weight = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / frames)
        const value = (stem[from + i] ?? 0) * weight
        const phase = 2 * Math.PI * hz * i / sampleRate
        re += value * Math.cos(phase)
        im += value * Math.sin(phase)
        weights += weight
    }
    return 2 * Math.hypot(re, im) / weights
}

// A note added over a line that never falls silent: the onset detector finds a rise in every sustained low sine, so
// the note is read by its own pitch, sounding in [from, to) stronger than over the same span before (PITCH_RISE) and a
// main part of the signal there (PITCH_SHARE). The rise is small when an earlier note of the same pitch is still in
// its release (the Vaporisateur's is 0.5 s): measured on the page's render, the B1 pickup lifts B1 1.36 times where
// it plays and B1 falls to 0.66 where it does not; the E2 pickup's absence reads a share of 0.
const pitchSounds = (stem: Float32Array, sampleRate: number, pitch: number, from: number, to: number): boolean => {
    const hz = 440 * Math.pow(2, (pitch - 69) / 12)
    const frames = to - from
    const after = amplitudeAt(stem, sampleRate, hz, from, frames)
    const before = amplitudeAt(stem, sampleRate, hz, from - frames, frames)
    return after >= ABSOLUTE_FLOOR && after >= PITCH_RISE * before && after >= PITCH_SHARE * peakIn(stem, from, frames)
}

const nearest = (hz: number, pitches: readonly number[]): number => {
    const read = frequencyToPitch(hz).pitch
    return pitches.reduce((best, pitch) => Math.abs(pitch - read) < Math.abs(best - read) ? pitch : best)
}

// The frame a slot's window ends at; a roll's runs to the note's own length, an eighth, any other to a sixteenth
export const slotEndFrame = (slot: Slot, passStartSeconds: number, sampleRate: number, bpm: number): number => {
    const secondsPerPpqn = 60 / (bpm * PPQN_PER_BEAT)
    const span = slot.kind === "roll" ? EIGHTH : SIXTEENTH
    return Math.round((passStartSeconds + (slot.position + span) * secondsPerPpqn - EARLY_SEC) * sampleRate)
}

/** The level under which a stem counts as silent: what readPass reads as nothing */
export const SILENT_LEVEL = ABSOLUTE_FLOOR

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
        const to = slotEndFrame(slot, passStartSeconds, sampleRate, bpm)
        if (slot.pitch !== undefined) {
            return {id: slot.id, played: pitchSounds(stem, sampleRate, slot.pitch, from + Math.round(EARLY_SEC * sampleRate), to)}
        }
        if (slot.kind === "roll") {
            const hits = rollHits(stem, sampleRate, floorOf(slot.instrument), from, to)
            return {id: slot.id, played: hits > 0, hits}
        }
        const onsets = onsetsIn(stem, sampleRate, floorOf(slot.instrument), from, to)
        const played = onsets.length > 0
        if (slot.kind === "pick" && slot.pitches !== undefined && played) {
            const note = readWindow(stem, sampleRate, onsets[0], to)
            return note.frequencyHz === null
                ? {id: slot.id, played}
                : {id: slot.id, played, pitch: nearest(note.frequencyHz, slot.pitches)}
        }
        return {id: slot.id, played}
    })
}
