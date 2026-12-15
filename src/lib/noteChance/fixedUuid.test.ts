import {describe, expect, it} from "vitest"
import {UUID} from "@opendaw/lib-std"
import {fixedUuid} from "./fixedUuid"

describe("fixedUuid", () => {
    it("gives the same bytes for the same name", () => {
        expect(UUID.equals(fixedUuid("a"), fixedUuid("a"))).toBe(true)
    })
    it("gives different bytes for different names", () => {
        expect(UUID.equals(fixedUuid("a"), fixedUuid("b"))).toBe(false)
    })
    it("is 16 bytes with version 4 and the RFC variant", () => {
        const bytes = fixedUuid("note-chance:note:kick-b1-1")
        expect(bytes.length).toBe(16)
        expect(bytes[6] >> 4).toBe(4)
        expect(bytes[8] >> 6).toBe(2)
    })
})
