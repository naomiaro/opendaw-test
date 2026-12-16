
export const BPM = 112
export const CHANGED_BPM = 128
export const PAD_BARS = 4
export const BAR_PPQN = 3840
export const REGION_PPQN = PAD_BARS * BAR_PPQN

export interface PadNote {
    readonly position: number // region-local, PPQN
    readonly duration: number
    readonly pitch: number
    readonly velocity: number
}

const HALF_BAR = BAR_PPQN / 2
// Am9 - Fmaj9 - Cmaj9 - G6 voicings, four notes each, two chords a bar
const CHORDS: ReadonlyArray<readonly number[]> = [
    [45, 60, 64, 71], [45, 60, 67, 71],
    [41, 57, 64, 72], [41, 57, 67, 72],
    [48, 59, 64, 71], [48, 62, 67, 71],
    [43, 59, 64, 69], [43, 62, 67, 74]
]

export const PAD_NOTES: readonly PadNote[] = CHORDS.flatMap((pitches, index) =>
    pitches.map((pitch, voice) => ({
        position: index * HALF_BAR, duration: HALF_BAR, pitch, velocity: 0.7 + voice * 0.05
    })))

