import {describe, expect, it} from "vitest"
import {BAR_PPQN, BPM, CHANGED_BPM, PAD_BARS, PAD_NOTES, REGION_PPQN} from "./pattern"

describe("pad pattern", () => {
    it("has the global constants", () => {
        expect([BPM, CHANGED_BPM, PAD_BARS, BAR_PPQN, REGION_PPQN]).toEqual([112, 128, 4, 3840, 15360])
    })
    it("keeps every note inside the region", () => {
        for (const note of PAD_NOTES) {
            expect(note.position).toBeGreaterThanOrEqual(0)
            expect(note.duration).toBeGreaterThan(0)
            expect(note.position + note.duration).toBeLessThanOrEqual(PAD_BARS * 3840)
        }
    })
    it("plays chords of four notes", () => {
        const byPosition = new Map<number, number>()
        for (const note of PAD_NOTES) byPosition.set(note.position, (byPosition.get(note.position) ?? 0) + 1)
        expect(byPosition.size).toBeGreaterThan(1)
        for (const count of byPosition.values()) expect(count).toBe(4)
    })
    it("starts at position 0, the sound check's anchor", () => {
        expect(Math.min(...PAD_NOTES.map(note => note.position))).toBe(0)
    })
    it("stays in pitches 36..96 with velocities in (0, 1]", () => {
        for (const note of PAD_NOTES) {
            expect(note.pitch).toBeGreaterThanOrEqual(36)
            expect(note.pitch).toBeLessThanOrEqual(96)
            expect(note.velocity).toBeGreaterThan(0)
            expect(note.velocity).toBeLessThanOrEqual(1)
        }
    })
})
