import {describe, expect, it} from "vitest"
import {effectiveMoves, PassHistory, PassQueue, sameWorld, type PassRecord, type WorldState} from "./passQueue"

const world = (over: Partial<WorldState> = {}): WorldState => ({varied: false, moves: new Set(), seed: 1, ...over})
const record = (pass: number, varied: boolean): PassRecord => ({pass, state: world({varied}), slots: null})

describe("sameWorld / effectiveMoves", () => {
    it("compares move sets by membership", () => {
        expect(sameWorld(world({moves: new Set(["ghost", "fill"])}), world({moves: new Set(["fill", "ghost"])}))).toBe(true)
        expect(sameWorld(world({moves: new Set(["ghost"])}), world({moves: new Set(["fill"])}))).toBe(false)
        expect(sameWorld(world({moves: new Set(["ghost"])}), world())).toBe(false)
        expect(sameWorld(world({varied: true}), world())).toBe(false)
        expect(sameWorld(world({seed: 2}), world())).toBe(false)
    })
    it("effective moves are empty when Written", () => {
        expect(effectiveMoves(world({moves: new Set(["ghost"])})).size).toBe(0)
        expect([...effectiveMoves(world({varied: true, moves: new Set(["ghost"])}))]).toEqual(["ghost"])
    })
})

describe("PassQueue", () => {
    const next = world({varied: true, seed: 7})
    it("a stopped request is returned at once and applied", () => {
        const q = new PassQueue(world())
        expect(q.request(next, false)).toBe(next)
        expect(q.applied).toBe(next)
        expect(q.pending).toBeNull()
    })
    it("a playing request queues until the pass changes", () => {
        const q = new PassQueue(world())
        expect(q.onPass(3)).toBeNull()
        expect(q.request(next, true)).toBeNull()
        expect(q.pending).toBe(next)
        expect(q.onPass(3)).toBeNull()
        expect(q.onPass(4)).toBe(next)
        expect(q.applied).toBe(next)
        expect(q.pending).toBeNull()
        expect(q.onPass(5)).toBeNull()
    })
    it("the first onPass establishes the pass and applies nothing", () => {
        const q = new PassQueue(world())
        q.request(next, true)
        expect(q.onPass(0)).toBeNull()
        expect(q.pending).toBe(next)
        expect(q.onPass(1)).toBe(next)
    })
    it("two requests in one pass apply only the last", () => {
        const q = new PassQueue(world())
        const a = world({seed: 2}), b = world({seed: 3})
        q.onPass(0)
        q.request(a, true)
        q.request(b, true)
        expect(q.onPass(1)).toBe(b)
    })
    it("a request back to applied clears the queue", () => {
        const q = new PassQueue(world())
        q.onPass(0)
        q.request(next, true)
        expect(q.request(world(), true)).toBeNull()
        expect(q.pending).toBeNull()
        expect(q.onPass(1)).toBeNull()
    })
    it("wrap 31 to 0 and seek 5 to 2 both apply pending", () => {
        const q = new PassQueue(world())
        q.onPass(31)
        q.request(next, true)
        expect(q.onPass(0)).toBe(next)
        const r = new PassQueue(world())
        r.onPass(5)
        r.request(next, true)
        expect(r.onPass(2)).toBe(next)
    })
    it("jump applies at once and clears pending", () => {
        const q = new PassQueue(world())
        q.onPass(4)
        q.request(world({seed: 9}), true)
        const target = world({varied: true, seed: 5})
        expect(q.jump(2, target)).toBe(target)
        expect(q.applied).toBe(target)
        expect(q.pending).toBeNull()
        expect(q.onPass(2)).toBeNull()
    })
})

describe("PassHistory", () => {
    it("keeps the 8 newest first and skips Written passes", () => {
        const h = new PassHistory()
        for (let pass = 0; pass < 12; pass++) h.push(record(pass, pass !== 3))
        h.push(record(99, false))
        expect(h.records.map(r => r.pass)).toEqual([11, 10, 9, 8, 7, 6, 5, 4])
        const g = new PassHistory()
        g.push(record(3, false))
        expect(g.records).toEqual([])
    })
})
