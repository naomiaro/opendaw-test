import {describe, expect, it} from "vitest"
import {bounceTapeLabel} from "./labels"
import {conversionLabel, cpuLine, cpuWindowFigure, describeSides, laneStateWord, pageBusy, type SideSnapshot} from "./readers"

const base: SideSnapshot = {
    freeze: {unitExists: true, frozen: true},
    bounce: {sourceExists: true, sourceMuted: true, tapeUnit: {label: "Synth B Bounce", index: 2}, sourceIndex: 1}
}
const withFreeze = (freeze: SideSnapshot["freeze"]): SideSnapshot => ({...base, freeze})
const withBounce = (bounce: Partial<SideSnapshot["bounce"]>): SideSnapshot =>
    ({...base, bounce: {...base.bounce, ...bounce}})

describe("describeSides", () => {
    it("reads no change on both sides", () => {
        expect(describeSides(base, base)).toEqual({freeze: "no change", bounce: "no change"})
    })
    it("reads a tempo change that unfroze the freeze side", () => {
        expect(describeSides(base, withFreeze({unitExists: true, frozen: false})).freeze).toBe("unfroze, live again")
    })
    it("reads a frozen unit that was deleted", () => {
        expect(describeSides(base, withFreeze({unitExists: false, frozen: false})).freeze)
            .toBe("unit deleted, frozen entry gone with it")
    })
    it("reads a freeze that came back", () => {
        expect(describeSides(withFreeze({unitExists: true, frozen: false}), base).freeze).toBe("frozen")
    })
    it("reads an undone bounce", () => {
        const undone = withBounce({sourceMuted: false, tapeUnit: null})
        expect(describeSides(base, undone).bounce).toBe("bounce undone, source unmuted")
    })
    it("reads a new tape", () => {
        const before = withBounce({sourceMuted: false, tapeUnit: null})
        expect(describeSides(before, base).bounce).toBe("new tape at lane 2, muted by bounce")
    })
    it("reads a source muted or unmuted by hand", () => {
        expect(describeSides(base, withBounce({sourceMuted: false})).bounce).toBe("source unmuted")
        expect(describeSides(withBounce({sourceMuted: false}), base).bounce).toBe("muted by bounce")
    })
    it("reads a deleted source whose tape stays", () => {
        const deleted = withBounce({sourceExists: false, sourceMuted: false, sourceIndex: -1})
        expect(describeSides(base, deleted).bounce).toBe("source deleted, bounced audio stays")
    })
    it("reads a deleted source with no tape", () => {
        const gone = withBounce({sourceExists: false, sourceMuted: false, sourceIndex: -1, tapeUnit: null})
        expect(describeSides(base, gone).bounce).toBe("source deleted, no bounced audio")
    })
    it("reads a deleted freeze unit that came back (undo of the deletion)", () => {
        const deleted = withFreeze({unitExists: false, frozen: false})
        expect(describeSides(deleted, withFreeze({unitExists: true, frozen: false})).freeze).toBe("unit back, live")
        expect(describeSides(deleted, base).freeze).toBe("unit back, frozen")
    })
    it("reads a deleted source that came back with its tape present", () => {
        const deleted = withBounce({sourceExists: false, sourceMuted: false, sourceIndex: -1})
        expect(describeSides(deleted, base).bounce).toBe("source back")
    })
})

describe("bounceTapeLabel", () => {
    it("is the SDK's name for a bounce's Tape unit", () => {
        expect(bounceTapeLabel("Synth B")).toBe("Synth B Bounce")
    })
})

describe("cpuLine", () => {
    it("shows the reading and the live baseline", () => {
        const line = cpuLine(58, 31)
        expect(line).toContain("31 %")
        expect(line).toContain("was 58 % live")
    })
    it("shows no reading when the meter is silent", () => {
        expect(cpuLine(58, null)).toBe("no reading")
        expect(cpuLine(null, null)).toBe("no reading")
    })
    it("shows a reading without a baseline, and one above 100 as it is", () => {
        expect(cpuLine(null, 140)).toBe("140 %")
        expect(cpuLine(null, 0)).toBe("0 %")
    })
})

describe("pageBusy", () => {
    it("is busy when either flag is set", () => {
        expect(pageBusy({rebuilding: false, checking: false})).toBe(false)
        expect(pageBusy({rebuilding: true, checking: false})).toBe(true)
        expect(pageBusy({rebuilding: false, checking: true})).toBe(true)
    })
})

describe("cpuWindowFigure", () => {
    it("leaves the first report out and takes the median of the rest", () => {
        expect(cpuWindowFigure([90, 30, 34, 31])).toBe(31)
        expect(cpuWindowFigure([5, 30, 33])).toBe(32)
    })
    it("is null when only the first report arrived", () => {
        expect(cpuWindowFigure([])).toBeNull()
        expect(cpuWindowFigure([40])).toBeNull()
    })
    it("keeps a figure above 100 and a zero as they are", () => {
        expect(cpuWindowFigure([0, 140])).toBe(140)
        expect(cpuWindowFigure([7, 0, 0])).toBe(0)
    })
})

describe("laneStateWord", () => {
    it("reads the freeze unit from isFrozen", () => {
        expect(laneStateWord("freeze", {frozen: true, allRegionsMuted: false})).toBe("frozen")
        expect(laneStateWord("freeze", {frozen: false, allRegionsMuted: false})).toBe("live")
    })
    it("reads the bounce source from its regions' mute flags", () => {
        expect(laneStateWord("bounce-source", {frozen: false, allRegionsMuted: true})).toBe("muted by bounce")
        expect(laneStateWord("bounce-source", {frozen: false, allRegionsMuted: false})).toBe("live")
    })
    it("names the tape, and a frozen unit of any other role", () => {
        expect(laneStateWord("bounce-tape", {frozen: false, allRegionsMuted: false})).toBe("new tape")
        expect(laneStateWord("other", {frozen: true, allRegionsMuted: false})).toBe("frozen")
        expect(laneStateWord("other", {frozen: false, allRegionsMuted: false})).toBe("")
    })
})

describe("conversionLabel", () => {
    it("names what is converted", () => {
        expect(conversionLabel(base)).toBe("A frozen + B bounced")
        expect(conversionLabel(withFreeze({unitExists: true, frozen: false}))).toBe("B bounced")
        expect(conversionLabel(withBounce({tapeUnit: null}))).toBe("A frozen")
        expect(conversionLabel({...withBounce({tapeUnit: null}), freeze: {unitExists: true, frozen: false}})).toBe("both live")
    })
})
