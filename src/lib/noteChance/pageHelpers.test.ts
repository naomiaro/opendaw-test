import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"
import {RenderAhead, type PassReads} from "./renderPasses"
import {PassQueue, type WorldState} from "./passQueue"
import type {PassRead} from "./readPasses"
import {RenderErrorState, RenderWindow, settlePending, shownRead} from "./pageHelpers"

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

describe("RenderWindow", () => {
    it("asks again for a window a failed render left uncovered, after the retry delay", () => {
        const window = new RenderWindow()
        window.set(8, 16)
        expect(window.needsRequest(10, 0)).toBe(false)
        expect(window.needsRequest(16, 0)).toBe(true)
        window.fail(5000)
        expect(window.window).toBeNull()
        expect(window.needsRequest(10, 5500)).toBe(false)
        expect(window.needsRequest(10, 6000)).toBe(true)
    })
    it("a cleared window (Written) asks at once", () => {
        const window = new RenderWindow()
        window.fail(5000)
        window.clear()
        expect(window.needsRequest(0, 5001)).toBe(true)
    })
})

describe("a failing render under RenderAhead", () => {
    beforeEach(() => {vi.useFakeTimers()})
    afterEach(() => {vi.useRealTimers()})

    it("leaves the passes without reads, keeps the message, and the re-request fills them", async () => {
        const reads: PassReads = [{pass: 4, read: [{id: "kick-b1-1", played: true}]}]
        let fail = true
        const errors = new RenderErrorState()
        const window = new RenderWindow()
        const ahead = new RenderAhead(
            async () => {
                if (fail) throw new Error("boom")
                return reads
            },
            status => errors.onStatus(status),
            message => {
                errors.onError(message)
                window.fail(0)
            },
            150)
        window.set(4, 12)
        ahead.request(4, new Set())
        await vi.advanceTimersByTimeAsync(150)
        expect(ahead.readFor(4)).toBeNull()
        expect(errors.message).toBe("boom")
        expect(window.needsRequest(5, 1000)).toBe(true)
        fail = false
        window.set(4, 12)
        ahead.request(4, new Set())
        expect(errors.message).toBe("boom")
        await vi.advanceTimersByTimeAsync(150)
        expect(ahead.readFor(4)).toBe(reads[0].read)
        expect(errors.message).toBeNull()
    })
})
