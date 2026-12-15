import type {BoxGraph} from "@opendaw/lib-box"
import {NoteEventBox, NoteEventCollectionBox, NoteEventGroupBox} from "@opendaw/studio-boxes"
import {NoteEventFeatures} from "@opendaw/studio-adapters"
import {BAR_PPQN, type Instrument, type PatternNote, SIXTEENTH, WRITTEN, groupUuid, noteUuid} from "./pattern"

// The four moves, each one SDK note feature in a musical role. Every note and group box made here has a fixed uuid
// (the engine keys a note's roll on its uuid and a group's on the group's), so a seed rolls the same after a reload
// and after a move is switched off and on. The chance and repeat feature boxes keep the SDK's random uuids: no roll
// is keyed on them.

export type MoveId = "ghost" | "hatRolls" | "fill" | "alternates"

export const MOVES: ReadonlyArray<{ readonly id: MoveId; readonly label: string; readonly writes: string }> = [
    {id: "ghost", label: "Ghost notes", writes: "NoteEventFeatures.writeChance(note, 40)"},
    {id: "hatRolls", label: "Hat rolls", writes: "NoteEventFeatures.writePlayCount(note, 3…6), with curve, length and fade"},
    {id: "fill", label: "Fill", writes: "NoteEventGroupBox { mode: PlayAll, chance: 35 } over the fill's notes"},
    {id: "alternates", label: "Alternates", writes: "NoteEventGroupBox { mode: PlayOne } over root, fifth and octave"}
]

export type Collections = Readonly<Record<Instrument, NoteEventCollectionBox>>

export type Slot = {
    readonly id: string
    readonly instrument: Instrument
    readonly position: number
    readonly kind: "plain" | "chance" | "roll" | "fill" | "pick"
    readonly rollCount?: number
    readonly pitches?: readonly number[]
    /** A note added to a stem that never falls silent (the bass) is read by its pitch */
    readonly pitch?: number
}

const BEAT = 960
const GHOST_CHANCE = 40
const FILL_CHANCE = 35

const written = (id: string): PatternNote => {
    const note = WRITTEN.find(candidate => candidate.id === id)
    if (note === undefined) throw new Error(`no written note ${id}`)
    return note
}

// Ghost snares on the "e" of beats 2 and 4, except beat 4 of bar 4, where fill-1 sits. Two bass pickups on the last
// sixteenth of bars 1 and 3, between written eighths.
const GHOST_NOTES: ReadonlyArray<PatternNote> = [
    ...[1, 2, 3, 4].flatMap(bar => [2, 4]
        .filter(beat => !(bar === 4 && beat === 4))
        .map((beat): PatternNote => ({
            id: `ghost-b${bar}-${beat}e`, instrument: "snare",
            position: (bar - 1) * BAR_PPQN + (beat - 1) * BEAT + SIXTEENTH, duration: SIXTEENTH, pitch: 60, velocity: 0.3
        }))),
    {id: "ghost-bass-b1", instrument: "bass", position: BAR_PPQN - SIXTEENTH, duration: SIXTEENTH, pitch: 35, velocity: 0.6},
    {id: "ghost-bass-b3", instrument: "bass", position: 3 * BAR_PPQN - SIXTEENTH, duration: SIXTEENTH, pitch: 40, velocity: 0.6}
]

const HAT_ROLLS: ReadonlyArray<{ readonly id: string; readonly count: number }> = [
    {id: "hat-b2-7", count: 3}, {id: "hat-b4-7", count: 4}, {id: "hat-b4-8", count: 6}
]
export const ROLL_CURVE = 0.5
export const ROLL_LENGTH = 0.5
export const ROLL_FADE = 0.5

// The three sixteenths after the written snare on beat 4 of bar 4 (which stays written, never doubled)
const FILL_BEAT = 3 * BAR_PPQN + 3 * BEAT
const FILL_NOTES: ReadonlyArray<PatternNote> = [1, 2, 3].map(k => ({
    id: `fill-${k}`, instrument: "snare", position: FILL_BEAT + k * SIXTEENTH, duration: SIXTEENTH, pitch: 60,
    velocity: 0.5 + (k - 1) * 0.2
}))

const ALTERNATE_INTERVALS = [7, 12] as const
type Alternate = { readonly group: string; readonly end: PatternNote; readonly extra: ReadonlyArray<PatternNote> }
const ALTERNATES: ReadonlyArray<Alternate> = [2, 4].map(bar => {
    const end = written(`bass-end-${bar}`)
    return {
        group: `alt-${bar}`, end,
        extra: ALTERNATE_INTERVALS.map(interval => ({...end, id: `alt-${bar}-${interval}`, pitch: end.pitch + interval}))
    }
})

const findNote = (graph: BoxGraph, id: string): NoteEventBox | null =>
    graph.findBox<NoteEventBox>(noteUuid(id)).match({none: () => null, some: box => box})

const noteOf = (graph: BoxGraph, id: string): NoteEventBox => {
    const note = findNote(graph, id)
    if (note === null) throw new Error(`note ${id} is not in the graph`)
    return note
}

/** What `NoteEventCollectionBoxAdapter.createEvent` writes, under a fixed uuid; defaults only, so no feature box */
const createNote = (graph: BoxGraph, collections: Collections, spec: PatternNote): NoteEventBox =>
    NoteEventBox.create(graph, noteUuid(spec.id), box => {
        box.position.setValue(spec.position)
        box.duration.setValue(spec.duration)
        box.velocity.setValue(spec.velocity)
        box.pitch.setValue(spec.pitch)
        box.cent.setValue(0)
        box.events.refer(collections[spec.instrument].events)
    })

/** The added notes present when `on`, absent otherwise. Returns the notes when on. */
const reconcileNotes = (graph: BoxGraph, collections: Collections, specs: ReadonlyArray<PatternNote>,
                        on: boolean): NoteEventBox[] => {
    if (!on) {
        specs.forEach(spec => findNote(graph, spec.id)?.delete())
        return []
    }
    return specs.map(spec => findNote(graph, spec.id) ?? createNote(graph, collections, spec))
}

/** Fields hold 32-bit values: compare against the target as stored */
const writeIfChanged = (current: number, target: number, write: () => void): void => {
    if (current !== Math.fround(target)) write()
}

/**
 * A group under a fixed uuid over `members`: creates it with chance and mode, then per member `clearRandom` and
 * `group.refer`, as `NoteEventFeatures.group` does (that one takes a random uuid). Unlike `group()` it does not delete a
 * member's previous group: no member here is ever in another group.
 */
const ensureGroup = (graph: BoxGraph, id: string, members: ReadonlyArray<NoteEventBox>,
                     mode: NoteEventFeatures.GroupMode, chance: number): void => {
    const group = graph.findBox<NoteEventGroupBox>(groupUuid(id)).match({
        none: () => NoteEventGroupBox.create(graph, groupUuid(id), box => {
            box.chance.setValue(chance)
            box.mode.setValue(mode)
        }),
        some: box => box
    })
    writeIfChanged(group.chance.getValue(), chance, () => group.chance.setValue(chance))
    writeIfChanged(group.mode.getValue(), mode, () => group.mode.setValue(mode))
    for (const note of members) {
        if (NoteEventFeatures.groupBox(note).match({none: () => false, some: current => current === group})) continue
        NoteEventFeatures.clearRandom(note)
        note.group.refer(group)
    }
}

const applyGhost = (graph: BoxGraph, collections: Collections, on: boolean): void => {
    for (const note of reconcileNotes(graph, collections, GHOST_NOTES, on)) {
        writeIfChanged(NoteEventFeatures.readChance(note), GHOST_CHANCE, () => NoteEventFeatures.writeChance(note, GHOST_CHANCE))
    }
}

const applyHatRolls = (graph: BoxGraph, on: boolean): void => {
    for (const {id, count} of HAT_ROLLS) {
        const note = noteOf(graph, id)
        // Off writes each default: the repeat box goes with the last one (`writeRepeat` deletes a default box)
        const target = on
            ? {count, curve: ROLL_CURVE, length: ROLL_LENGTH, fade: ROLL_FADE}
            : {count: 1, curve: 0, length: 1, fade: 0}
        writeIfChanged(NoteEventFeatures.readPlayCount(note), target.count, () => NoteEventFeatures.writePlayCount(note, target.count))
        writeIfChanged(NoteEventFeatures.readPlayCurve(note), target.curve, () => NoteEventFeatures.writePlayCurve(note, target.curve))
        writeIfChanged(NoteEventFeatures.readRepeatLength(note), target.length, () => NoteEventFeatures.writeRepeatLength(note, target.length))
        writeIfChanged(NoteEventFeatures.readVelocityFade(note), target.fade, () => NoteEventFeatures.writeVelocityFade(note, target.fade))
    }
}

const applyFill = (graph: BoxGraph, collections: Collections, on: boolean): void => {
    if (on) {
        const notes = reconcileNotes(graph, collections, FILL_NOTES, true)
        ensureGroup(graph, "fill", notes, NoteEventFeatures.GroupMode.PlayAll, FILL_CHANCE)
        return
    }
    const present = FILL_NOTES.map(spec => findNote(graph, spec.id)).filter(note => note !== null)
    NoteEventFeatures.ungroup(present)
    reconcileNotes(graph, collections, FILL_NOTES, false)
}

const applyAlternates = (graph: BoxGraph, collections: Collections, on: boolean): void => {
    for (const {group, end, extra} of ALTERNATES) {
        const endNote = noteOf(graph, end.id)
        if (on) {
            const added = reconcileNotes(graph, collections, extra, true)
            ensureGroup(graph, group, [endNote, ...added], NoteEventFeatures.GroupMode.PlayOne, 100)
            continue
        }
        const present = extra.map(spec => findNote(graph, spec.id)).filter(note => note !== null)
        NoteEventFeatures.ungroup([endNote, ...present])
        reconcileNotes(graph, collections, extra, false)
    }
}

/** Every written note under its fixed uuid. Call inside one transaction. */
export const writeWritten = (graph: BoxGraph, collections: Collections): void => {
    WRITTEN.forEach(spec => createNote(graph, collections, spec))
}

/**
 * Brings the graph to exactly the state for `on`: adds or deletes the move notes, writes or clears the features,
 * creates or deletes the groups. Writes nothing for what is already so. The caller wraps it in one `editing.modify`.
 */
export const applyMoves = (graph: BoxGraph, collections: Collections, on: ReadonlySet<MoveId>): void => {
    applyGhost(graph, collections, on.has("ghost"))
    applyHatRolls(graph, on.has("hatRolls"))
    applyFill(graph, collections, on.has("fill"))
    applyAlternates(graph, collections, on.has("alternates"))
}

/** Every slot the page draws for the move set, written notes in pattern order, then the added ones */
export const slotsFor = (on: ReadonlySet<MoveId>): ReadonlyArray<Slot> => {
    const rolls = new Map(HAT_ROLLS.map(roll => [roll.id, roll.count]))
    const picks = new Map(ALTERNATES.map(alternate => [alternate.end.id, alternate]))
    const slots: Slot[] = WRITTEN.map((note): Slot => {
        const base = {id: note.id, instrument: note.instrument, position: note.position}
        const rollCount = rolls.get(note.id)
        if (on.has("hatRolls") && rollCount !== undefined) return {...base, kind: "roll", rollCount}
        const pick = picks.get(note.id)
        if (on.has("alternates") && pick !== undefined) {
            return {...base, kind: "pick", pitches: [pick.end.pitch, ...pick.extra.map(extra => extra.pitch)]}
        }
        return {...base, kind: "plain"}
    })
    const added = (specs: ReadonlyArray<PatternNote>, kind: Slot["kind"]) =>
        specs.forEach(spec => slots.push({
            id: spec.id, instrument: spec.instrument, position: spec.position, kind,
            ...(spec.instrument === "bass" ? {pitch: spec.pitch} : {})
        }))
    if (on.has("ghost")) added(GHOST_NOTES, "chance")
    if (on.has("fill")) added(FILL_NOTES, "fill")
    return slots
}
