import {describe, expect, it} from "vitest"
import {UUID} from "@opendaw/lib-std"
import {BPM, PASS_PPQN, PASSES, REGION_START_PPQN, SIXTEENTH, WRITTEN, groupUuid, noteUuid} from "./pattern"

describe("written pattern", () => {
    it("has the global constants", () => {
        expect([BPM, PASS_PPQN, PASSES, REGION_START_PPQN, SIXTEENTH]).toEqual([100, 15360, 32, 0, 240])
    })
    it("has unique ids", () => {
        expect(new Set(WRITTEN.map(note => note.id)).size).toBe(WRITTEN.length)
    })
    it("keeps every note inside one pass", () => {
        for (const note of WRITTEN) {
            expect(note.position).toBeGreaterThanOrEqual(0)
            expect(note.position).toBeLessThan(PASS_PPQN)
            expect(note.position + note.duration).toBeLessThanOrEqual(PASS_PPQN)
        }
    })
    it("writes drums at pitch 60 and bass within 28..52", () => {
        for (const note of WRITTEN) {
            if (note.instrument === "bass") {
                expect(note.pitch).toBeGreaterThanOrEqual(28)
                expect(note.pitch).toBeLessThanOrEqual(52)
            } else {
                expect(note.pitch).toBe(60)
            }
        }
    })
    it("puts the kick on beat 1 of bars 1 and 3", () => {
        const kicks = WRITTEN.filter(note => note.instrument === "kick").map(note => note.position)
        expect(kicks).toContain(0)
        expect(kicks).toContain(7680)
    })
    it("has the alternates slots bass-end-2 and bass-end-4", () => {
        for (const [id, bar] of [["bass-end-2", 1], ["bass-end-4", 3]] as const) {
            const note = WRITTEN.find(n => n.id === id)
            expect(note?.instrument).toBe("bass")
            expect(note?.position).toBe(bar * 3840 + 3360)
        }
    })
    it("derives distinct note and group uuids from an id", () => {
        expect(UUID.equals(noteUuid("x"), noteUuid("x"))).toBe(true)
        expect(UUID.equals(noteUuid("x"), groupUuid("x"))).toBe(false)
    })
})
