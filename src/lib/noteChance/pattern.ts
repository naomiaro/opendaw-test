import {UUID} from "@opendaw/lib-std"
import {fixedUuid} from "@/lib/fixedUuid"

export const BPM = 100
export const PASS_BARS = 4
export const BAR_PPQN = 3840
export const PASS_PPQN = PASS_BARS * BAR_PPQN
export const PASSES = 32
export const REGION_START_PPQN = 0
export const RENDER_WINDOW_PASSES = 8
export const SIXTEENTH = 240
const EIGHTH = 480
const BEAT = 960

export type Instrument = "kick" | "snare" | "hat" | "bass"

export interface PatternNote {
    readonly id: string
    readonly instrument: Instrument
    readonly position: number // region-local, PPQN
    readonly duration: number
    readonly pitch: number
    readonly velocity: number
}

export const noteUuid = (id: string): UUID.Bytes => fixedUuid("note-chance:note:" + id)
export const groupUuid = (id: string): UUID.Bytes => fixedUuid("note-chance:group:" + id)

const ROOT = 28 // E1
const FIFTH = 35 // B1
const BASS_FIGURE = [ROOT, ROOT, FIFTH, ROOT, ROOT, ROOT, FIFTH, ROOT]

const build = (): ReadonlyArray<PatternNote> => {
    const notes: PatternNote[] = []
    for (let bar = 0; bar < PASS_BARS; bar++) {
        const n = bar + 1
        const start = bar * BAR_PPQN
        const drum = (id: string, instrument: Instrument, offset: number, duration: number, velocity: number) =>
            notes.push({id, instrument, position: start + offset, duration, pitch: 60, velocity})
        drum(`kick-b${n}-1`, "kick", 0, EIGHTH, 1)
        drum(`kick-b${n}-3`, "kick", 2 * BEAT, EIGHTH, 1)
        if (n % 2 === 0) drum(`kick-b${n}-pickup`, "kick", BAR_PPQN - SIXTEENTH, SIXTEENTH, 0.9)
        drum(`snare-b${n}-2`, "snare", BEAT, EIGHTH, 0.9)
        drum(`snare-b${n}-4`, "snare", 3 * BEAT, EIGHTH, 0.9)
        for (let e = 0; e < 8; e++) {
            drum(`hat-b${n}-${e + 1}`, "hat", e * EIGHTH, EIGHTH, e % 2 === 0 ? 0.8 : 0.6)
        }
        for (let e = 0; e < 8; e++) {
            const id = e === 7 && n % 2 === 0 ? `bass-end-${n}` : `bass-b${n}-${e + 1}`
            notes.push({
                id, instrument: "bass", position: start + e * EIGHTH, duration: EIGHTH,
                pitch: BASS_FIGURE[e], velocity: e % 2 === 0 ? 0.9 : 0.75
            })
        }
    }
    return notes
}

export const WRITTEN: ReadonlyArray<PatternNote> = build()
