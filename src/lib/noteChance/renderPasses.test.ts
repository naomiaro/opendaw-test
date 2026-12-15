import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"
import {assertStemsUsable, RenderAhead, type PassReads, splitStems} from "./renderPasses"
import {slotsFor} from "./moves"
import {PASS_PPQN} from "./pattern"
import type {MoveId} from "./moves"
import type {Instrument} from "./pattern"

const ORDER: Instrument[] = ["kick", "snare", "hat", "bass"]

describe("splitStems", () => {
    it("takes the left channel of each pair, in order", () => {
        const channels = Array.from({length: 8}, (_, i) => new Float32Array([i]))
        const stems = splitStems(channels, ORDER)
        expect(stems.kick[0]).toBe(0)
        expect(stems.snare[0]).toBe(2)
        expect(stems.hat[0]).toBe(4)
        expect(stems.bass[0]).toBe(6)
    })

    it("throws on a count mismatch", () => {
        expect(() => splitStems([new Float32Array(1), new Float32Array(1)], ORDER)).toThrow(/expected 8 channels/)
    })
})

describe("RenderAhead", () => {
    beforeEach(() => {vi.useFakeTimers()})
    afterEach(() => {vi.useRealTimers()})

    const reads = (from: number, tag: string): PassReads =>
        [{pass: from, read: [{id: tag, played: true}]}, {pass: from + 1, read: [{id: tag, played: true}]}]
    const none = new Set<MoveId>()

    it("has no read before a render lands", async () => {
        const ahead = new RenderAhead(async () => reads(0, "a"))
        expect(ahead.readFor(0)).toBeNull()
        ahead.request(0, none)
        expect(ahead.readFor(0)).toBeNull()
        await vi.advanceTimersByTimeAsync(150)
        expect(ahead.readFor(0)?.[0].id).toBe("a")
        expect(ahead.readFor(2)).toBeNull()
    })

    it("drops the result of a render a later request superseded", async () => {
        const releases: Array<() => void> = []
        const calls: number[] = []
        const render = (from: number) => new Promise<PassReads>(resolve => {
            calls.push(from)
            releases.push(() => resolve(reads(from, `from${from}`)))
        })
        const ahead = new RenderAhead(render)
        ahead.request(0, none)
        await vi.advanceTimersByTimeAsync(150)
        expect(calls).toEqual([0])
        ahead.request(4, none)
        releases[0]()
        await vi.advanceTimersByTimeAsync(0)
        expect(ahead.readFor(0)).toBeNull()
        await vi.advanceTimersByTimeAsync(150)
        expect(calls).toEqual([0, 4])
        releases[1]()
        await vi.advanceTimersByTimeAsync(0)
        expect(ahead.readFor(4)?.[0].id).toBe("from4")
        expect(ahead.readFor(0)).toBeNull()
    })

    it("keeps passes before the requested one and drops the rest", async () => {
        const ahead = new RenderAhead(async (from) => reads(from, `from${from}`))
        ahead.request(0, none)
        await vi.advanceTimersByTimeAsync(150)
        ahead.request(1, none)
        expect(ahead.readFor(0)?.[0].id).toBe("from0")
        expect(ahead.readFor(1)).toBeNull()
    })
})

describe("assertStemsUsable", () => {
    const sampleRate = 8000
    const bpm = 100
    const passSeconds = PASS_PPQN * 60 / (bpm * 960)
    const slots = slotsFor(new Set())
    const stems = (frames: number, level: number) => {
        const make = () => new Float32Array(frames).fill(level)
        return {kick: make(), snare: make(), hat: make(), bass: make()}
    }
    const frames = Math.round(passSeconds * sampleRate)

    it("accepts stems that cover the pass and sound", () => {
        expect(() => assertStemsUsable(stems(frames, 0.5), sampleRate, [0], slots, bpm)).not.toThrow()
    })
    it("throws when a window runs past the stem", () => {
        expect(() => assertStemsUsable(stems(frames - 400, 0.5), sampleRate, [0], slots, bpm)).toThrow(/stem is \d+ frames long/)
    })
    it("throws when the second pass is the one cut short", () => {
        expect(() => assertStemsUsable(stems(frames + 100, 0.5), sampleRate, [0, passSeconds], slots, bpm)).toThrow(/frames long/)
    })
    it("throws on a stem that is silent while the instrument has written notes", () => {
        const silent = {...stems(frames, 0.5), hat: new Float32Array(frames)}
        expect(() => assertStemsUsable(silent, sampleRate, [0], slots, bpm)).toThrow(/hat stem is silent/)
    })
})
