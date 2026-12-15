import {describe, expect, it} from "vitest"
import {UUID} from "@opendaw/lib-std"
import {NoteEventBox, NoteEventGroupBox} from "@opendaw/studio-boxes"
import {NoteEventFeatures} from "@opendaw/studio-adapters"
import {noteTracksFixture} from "@/lib/testing/boxGraphFixtures"
import {type Instrument, PASS_PPQN, SIXTEENTH, WRITTEN, groupUuid, noteUuid} from "./pattern"
import {applyMoves, MOVES, type MoveId, slotsFor, writeWritten} from "./moves"

const INSTRUMENTS: readonly Instrument[] = ["kick", "snare", "hat", "bass"]
const ALL: ReadonlySet<MoveId> = new Set(MOVES.map(move => move.id))
const NONE: ReadonlySet<MoveId> = new Set()

const written = () => {
    const fixture = noteTracksFixture(INSTRUMENTS, PASS_PPQN)
    fixture.editing.modify(() => writeWritten(fixture.boxGraph, fixture.collections))
    const apply = (on: ReadonlySet<MoveId>) =>
        fixture.editing.modify(() => applyMoves(fixture.boxGraph, fixture.collections, on))
    const note = (id: string): NoteEventBox => fixture.boxGraph.findBox<NoteEventBox>(noteUuid(id)).unwrap(`no note ${id}`)
    const has = (id: string): boolean => fixture.boxGraph.findBox(noteUuid(id)).nonEmpty()
    const notes = (): NoteEventBox[] => INSTRUMENTS.flatMap(instrument =>
        fixture.collections[instrument].events.pointerHub.incoming().map(pointer => pointer.box as NoteEventBox))
    return {...fixture, apply, note, has, notes}
}

/** Every feature a note carries, read through NoteEventFeatures */
const featuresOf = (note: NoteEventBox) => ({
    chance: NoteEventFeatures.readChance(note),
    playCount: NoteEventFeatures.readPlayCount(note),
    playCurve: NoteEventFeatures.readPlayCurve(note),
    repeatLength: NoteEventFeatures.readRepeatLength(note),
    velocityFade: NoteEventFeatures.readVelocityFade(note),
    chanceBox: NoteEventFeatures.chanceBox(note).nonEmpty(),
    repeatBox: NoteEventFeatures.repeatBox(note).nonEmpty(),
    group: NoteEventFeatures.groupBox(note).match({none: () => null, some: group => UUID.toString(group.address.uuid)})
})

/** The note and group identities in the graph, sorted (feature boxes keep random uuids: the engine keys no roll on them) */
const identities = (fixture: ReturnType<typeof written>): string[] => fixture.boxGraph.boxes()
    .filter(box => box instanceof NoteEventBox || box instanceof NoteEventGroupBox)
    .map(box => UUID.toString(box.address.uuid))
    .sort()

/** Every note's features, keyed by the note's uuid */
const featureSnapshot = (fixture: ReturnType<typeof written>) => Object.fromEntries(fixture.notes()
    .map(note => [UUID.toString(note.address.uuid), featuresOf(note)]))

const groupOf = (fixture: ReturnType<typeof written>, id: string): NoteEventGroupBox =>
    fixture.boxGraph.findBox<NoteEventGroupBox>(groupUuid(id)).unwrap(`no group ${id}`)

describe("writeWritten", () => {
    it("creates every written note under its fixed uuid, with no feature box", () => {
        const fixture = written()
        expect(fixture.notes()).toHaveLength(WRITTEN.length)
        for (const spec of WRITTEN) {
            const note = fixture.note(spec.id)
            expect(note.position.getValue()).toBe(spec.position)
            expect(note.pitch.getValue()).toBe(spec.pitch)
            expect(fixture.collections[spec.instrument].events.pointerHub.incoming().some(p => p.box === note)).toBe(true)
            expect(featuresOf(note)).toEqual({
                chance: 100, playCount: 1, playCurve: 0, repeatLength: 1, velocityFade: 0,
                chanceBox: false, repeatBox: false, group: null
            })
        }
    })
})

describe("applyMoves, one move at a time", () => {
    it("ghost: quiet snares and two bass pickups at chance 40", () => {
        const fixture = written()
        fixture.apply(new Set(["ghost"]))
        const ghosts = fixture.notes().filter(note => NoteEventFeatures.chanceBox(note).nonEmpty())
        expect(ghosts).toHaveLength(9) // seven snares (the e of beat 4 in bar 4 is fill-1's) and two bass pickups
        for (const note of ghosts) expect(NoteEventFeatures.readChance(note)).toBe(40)
        const snares = fixture.collections.snare.events.pointerHub.incoming().map(p => p.box as NoteEventBox)
            .filter(note => NoteEventFeatures.chanceBox(note).nonEmpty())
        for (const note of snares) expect(note.velocity.getValue()).toBeCloseTo(0.3)
        const bass = fixture.collections.bass.events.pointerHub.incoming().map(p => p.box as NoteEventBox)
            .filter(note => NoteEventFeatures.chanceBox(note).nonEmpty())
        expect(bass).toHaveLength(2)
        const writtenBass = new Set(WRITTEN.filter(n => n.instrument === "bass").map(n => n.position))
        for (const note of bass) expect(writtenBass.has(note.position.getValue())).toBe(false)
    })

    it("hatRolls: three hats repeat 3, 4 and 6 times with the curve, length and fade", () => {
        const fixture = written()
        fixture.apply(new Set(["hatRolls"]))
        const rolls = [["hat-b2-7", 3], ["hat-b4-7", 4], ["hat-b4-8", 6]] as const
        for (const [id, count] of rolls) {
            const note = fixture.note(id)
            expect(NoteEventFeatures.repeatBox(note).nonEmpty()).toBe(true)
            expect(NoteEventFeatures.readPlayCount(note)).toBe(count)
            expect(NoteEventFeatures.readPlayCurve(note)).toBeCloseTo(0.5)
            expect(NoteEventFeatures.readRepeatLength(note)).toBeCloseTo(0.5)
            expect(NoteEventFeatures.readVelocityFade(note)).toBeCloseTo(0.5)
        }
        const repeated = fixture.notes().filter(note => NoteEventFeatures.repeatBox(note).nonEmpty())
        expect(repeated).toHaveLength(3)
    })

    it("fill: three snare sixteenths after beat 4 of bar 4 in one Play All group at chance 35", () => {
        const fixture = written()
        fixture.apply(new Set(["fill"]))
        const group = groupOf(fixture, "fill")
        expect(group.mode.getValue()).toBe(NoteEventFeatures.GroupMode.PlayAll)
        expect(group.chance.getValue()).toBe(35)
        expect(fixture.has("fill-0")).toBe(false)
        const positions = [14640, 14880, 15120]
        const velocities = [1, 2, 3].map((k, index) => {
            const note = fixture.note(`fill-${k}`)
            expect(NoteEventFeatures.groupBox(note).unwrap()).toBe(group)
            expect(NoteEventFeatures.readChance(note)).toBe(35)
            expect(note.position.getValue()).toBe(positions[index])
            return note.velocity.getValue()
        })
        expect(velocities[0]).toBeCloseTo(0.5)
        expect(velocities[2]).toBeCloseTo(0.9)
        expect(velocities[0]).toBeLessThan(velocities[1])
        expect(velocities[1]).toBeLessThan(velocities[2])
        expect(group.pointerHub.incoming()).toHaveLength(3)
    })

    it("no added snare shares a position with a written snare or with another added snare", () => {
        const fixture = written()
        fixture.apply(ALL)
        const writtenSnares = new Set(WRITTEN.filter(n => n.instrument === "snare").map(n => n.position))
        const added = fixture.collections.snare.events.pointerHub.incoming().map(p => p.box as NoteEventBox)
            .filter(note => !WRITTEN.some(spec => UUID.equals(noteUuid(spec.id), note.address.uuid)))
        expect(added).toHaveLength(10) // seven ghosts and three fill notes
        const positions = added.map(note => note.position.getValue())
        for (const position of positions) expect(writtenSnares.has(position)).toBe(false)
        expect(new Set(positions).size).toBe(positions.length)
    })

    it("alternates: each bar end of bars 2 and 4 is a Play One group of root, fifth and octave", () => {
        const fixture = written()
        fixture.apply(new Set(["alternates"]))
        for (const bar of [2, 4]) {
            const group = groupOf(fixture, `alt-${bar}`)
            expect(group.mode.getValue()).toBe(NoteEventFeatures.GroupMode.PlayOne)
            expect(group.chance.getValue()).toBe(100)
            const end = fixture.note(`bass-end-${bar}`)
            const members = group.pointerHub.incoming().map(p => p.box as NoteEventBox)
            expect(members).toHaveLength(3)
            expect(members).toContain(end)
            const root = end.pitch.getValue()
            expect(members.map(n => n.pitch.getValue() - root).sort((a, b) => a - b)).toEqual([0, 7, 12])
            for (const note of members) expect(note.position.getValue()).toBe(end.position.getValue())
        }
    })
})

describe("applyMoves, as a whole", () => {
    it("all moves on and then off leaves the graph as writeWritten left it", () => {
        const fixture = written()
        const boxCount = fixture.boxGraph.boxes().length
        const before = WRITTEN.map(spec => featuresOf(fixture.note(spec.id)))
        fixture.apply(ALL)
        expect(fixture.boxGraph.boxes().length).toBeGreaterThan(boxCount)
        fixture.apply(NONE)
        expect(fixture.boxGraph.boxes().length).toBe(boxCount)
        expect(WRITTEN.map(spec => featuresOf(fixture.note(spec.id)))).toEqual(before)
        expect(fixture.notes()).toHaveLength(WRITTEN.length)
    })

    it.each(MOVES.map(move => [move.id] as const))("%s toggled off and on comes back under the same uuids and features", id => {
        const fixture = written()
        fixture.apply(new Set([id]))
        const first = identities(fixture)
        const firstFeatures = featureSnapshot(fixture)
        // the move is on: some note carries a feature (for hatRolls the identities alone never change)
        expect(Object.values(firstFeatures).some(f => f.chanceBox || f.repeatBox || f.group !== null)).toBe(true)
        fixture.apply(NONE)
        expect(identities(fixture)).toHaveLength(WRITTEN.length)
        fixture.apply(new Set([id]))
        expect(identities(fixture)).toEqual(first)
        expect(featureSnapshot(fixture)).toEqual(firstFeatures)
    })

    it("two fresh graphs built the same way hold the same note and group uuids (a reload)", () => {
        const a = written()
        const b = written()
        a.apply(ALL)
        b.apply(ALL)
        const left = identities(a)
        const right = identities(b)
        expect(left.length).toBeGreaterThan(WRITTEN.length)
        expect(left).toEqual(right)
        left.forEach((uuid, index) => expect(UUID.equals(UUID.parse(uuid), UUID.parse(right[index]))).toBe(true))
    })

    it("leaves the first sixteenth of a pass alone", () => {
        const fixture = written()
        fixture.apply(ALL)
        const random = fixture.notes().filter(note => NoteEventFeatures.chanceBox(note).nonEmpty()
            || NoteEventFeatures.repeatBox(note).nonEmpty() || NoteEventFeatures.groupBox(note).nonEmpty())
        expect(random.length).toBeGreaterThan(0)
        for (const note of random) expect(note.position.getValue()).toBeGreaterThanOrEqual(SIXTEENTH)
    })

    it.each([[NONE], [ALL], [new Set<MoveId>(["ghost", "fill"])]])("applying the same set twice writes nothing (%#)", on => {
        const fixture = written()
        fixture.apply(on)
        let updates = 0
        const subscription = fixture.boxGraph.subscribeToAllUpdates({onUpdate: () => updates++})
        fixture.apply(on)
        subscription.terminate()
        expect(updates).toBe(0)
        // and the counter does count: a change is seen
        const counting = fixture.boxGraph.subscribeToAllUpdates({onUpdate: () => updates++})
        fixture.apply(on.has("hatRolls") ? NONE : ALL)
        counting.terminate()
        expect(updates).toBeGreaterThan(0)
    })
})

describe("slotsFor", () => {
    it("draws one plain slot per written note when no move is on", () => {
        const slots = slotsFor(NONE)
        expect(slots).toHaveLength(WRITTEN.length)
        expect(slots.every(slot => slot.kind === "plain")).toBe(true)
        expect(slots.map(slot => slot.id)).toEqual(WRITTEN.map(note => note.id))
    })

    it("draws a Play One group as one pick slot with its three pitches", () => {
        const slots = slotsFor(new Set(["alternates"]))
        const picks = slots.filter(slot => slot.kind === "pick")
        expect(picks).toHaveLength(2)
        for (const pick of picks) {
            expect(pick.instrument).toBe("bass")
            expect(pick.pitches).toHaveLength(3)
        }
        expect(slots).toHaveLength(WRITTEN.length)
    })

    it("draws a slot for every note the moves add, and rolls with their count", () => {
        const fixture = written()
        fixture.apply(ALL)
        const slots = slotsFor(ALL)
        const alternatesExtra = 4 // two extra notes per Play One group, drawn inside its pick slot
        expect(slots).toHaveLength(fixture.notes().length - alternatesExtra)
        for (const slot of slots.filter(s => s.kind !== "pick")) {
            expect(fixture.note(slot.id).position.getValue()).toBe(slot.position)
        }
        expect(slots.filter(s => s.kind === "roll").map(s => s.rollCount)).toEqual([3, 4, 6])
        expect(slots.filter(s => s.kind === "fill")).toHaveLength(3)
    })
})
