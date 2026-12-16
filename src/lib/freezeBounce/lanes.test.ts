import {describe, expect, it} from "vitest"
import {barsBeats, timelineEnd, type LaneRow} from "./lanes"
import {BAR_PPQN, REGION_PPQN} from "./pattern"

const lane = (ends: number[]): LaneRow => ({
    key: "k", label: "l", index: 0, role: "other", stateWord: "", frozen: false,
    regions: ends.map((end, i) => ({key: String(i), label: "r", kind: "notes", start: 0, end, mute: false}))
})

describe("barsBeats", () => {
    it("counts bar, beat and sixteenth from 1", () => {
        expect(barsBeats(0)).toBe("1.1.1")
        expect(barsBeats(BAR_PPQN + BAR_PPQN / 4 + BAR_PPQN / 8)).toBe("2.2.3")
        expect(barsBeats(BAR_PPQN - 1)).toBe("1.4.4")
    })
})

describe("timelineEnd", () => {
    it("rounds the last region end up to a bar and adds one", () => {
        expect(timelineEnd([lane([REGION_PPQN]), lane([REGION_PPQN + 700])], 0)).toBe(REGION_PPQN + 2 * BAR_PPQN)
    })
    it("keeps the minimum when the lanes are empty", () => {
        expect(timelineEnd([], 5 * BAR_PPQN)).toBe(5 * BAR_PPQN)
    })
})
