import {describe, expect, it} from "vitest"
import {PassQueue, type WorldState} from "./passQueue"
import type {PassRead} from "./readPasses"
import {RenderErrorState, settlePending, shownRead} from "./pageHelpers"

const world = (over: Partial<WorldState> = {}): WorldState => ({varied: false, moves: new Set(), seed: 1, ...over})

describe("settlePending", () => {
    it("applies a change queued while playing once the transport stops, with no pass boundary", () => {
        const queue = new PassQueue(world())
        expect(queue.request(world({varied: true}), true)).toBeNull()
        expect(queue.pending).not.toBeNull()
        const write = settlePending(queue)
        expect(write?.varied).toBe(true)
        expect(queue.applied.varied).toBe(true)
        expect(queue.pending).toBeNull()
    })
    it("writes nothing when nothing is pending", () => {
        expect(settlePending(new PassQueue(world()))).toBeNull()
    })
})

describe("RenderErrorState", () => {
    it("keeps an error through its own idle and clears it when a later render succeeds", () => {
        const errors = new RenderErrorState()
        errors.onStatus("rendering")
        errors.onError("boom")
        errors.onStatus("idle")
        expect(errors.message).toBe("boom")
        errors.onStatus("stale")
        errors.onStatus("rendering")
        expect(errors.message).toBe("boom")
        errors.onStatus("idle")
        expect(errors.message).toBeNull()
    })
    it("a render that fails again keeps the newest message", () => {
        const errors = new RenderErrorState()
        errors.onStatus("rendering")
        errors.onError("first")
        errors.onStatus("idle")
        errors.onStatus("rendering")
        errors.onError("second")
        errors.onStatus("idle")
        expect(errors.message).toBe("second")
    })
})

describe("shownRead", () => {
    const read: PassRead = [{id: "kick-b1-1", played: true}]
    const old: PassRead = [{id: "kick-b1-1", played: false}]
    it("prefers the live read, else a jumped-to record's read for that pass", () => {
        expect(shownRead(read, {pass: 3, slots: old}, 3)).toBe(read)
        expect(shownRead(null, {pass: 3, slots: old}, 3)).toBe(old)
        expect(shownRead(null, {pass: 3, slots: old}, 4)).toBeNull()
        expect(shownRead(null, null, 3)).toBeNull()
    })
})
