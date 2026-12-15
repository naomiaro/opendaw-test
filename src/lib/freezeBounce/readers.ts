import type {Project} from "@opendaw/studio-core"
import {UUID} from "@opendaw/lib-std"
import type {TwinUnits} from "./project"
import {BOUNCE_LABEL, bounceTapeLabel} from "./labels"

export interface SideSnapshot {
    readonly freeze: {readonly unitExists: boolean, readonly frozen: boolean}
    readonly bounce: {
        readonly sourceExists: boolean
        readonly sourceMuted: boolean
        readonly tapeUnit: {readonly label: string, readonly index: number} | null
        readonly sourceIndex: number
    }
}

export type ChangeId = "tempo" | "move-note" | "undo" | "delete-source" | "reload"

const BOUNCE_TAPE_LABEL = bounceTapeLabel(BOUNCE_LABEL)

/** Reads both sides through the adapter layer and `audioUnitFreeze`. A deleted unit reads as absent, never frozen. */
export const snapshotSides = (project: Project, units: TwinUnits): SideSnapshot => {
    const adapters = project.rootBoxAdapter.audioUnits.adapters()
    const freezeUuid = units.freeze.address.uuid
    const bounceUuid = units.bounce.address.uuid
    const freezeUnit = adapters.find(unit => UUID.equals(unit.uuid, freezeUuid))
    const source = adapters.find(unit => UUID.equals(unit.uuid, bounceUuid))
    const tape = adapters.find(unit => unit.label === BOUNCE_TAPE_LABEL)
    const regions = source === undefined ? [] : source.tracks.values()
        .flatMap(track => track.regions.collection.asArray())
    return {
        freeze: {
            unitExists: freezeUnit !== undefined,
            frozen: freezeUnit !== undefined && project.audioUnitFreeze.isFrozenUuid(freezeUuid)
        },
        bounce: {
            sourceExists: source !== undefined,
            sourceMuted: regions.length > 0 && regions.every(region => region.box.mute.getValue()),
            tapeUnit: tape === undefined ? null : {label: tape.label, index: tape.indexField.getValue()},
            sourceIndex: source === undefined ? -1 : source.indexField.getValue()
        }
    }
}

const NO_CHANGE = "no change"

const describeFreeze = (before: SideSnapshot["freeze"], after: SideSnapshot["freeze"]): string => {
    if (before.unitExists === after.unitExists && before.frozen === after.frozen) return NO_CHANGE
    if (before.unitExists && !after.unitExists) return "unit deleted, frozen entry gone with it"
    if (!before.unitExists && after.unitExists) return after.frozen ? "unit back, frozen" : "unit back, live"
    return after.frozen ? "frozen" : "unfroze, live again"
}

const describeBounce = (before: SideSnapshot["bounce"], after: SideSnapshot["bounce"]): string => {
    const tapeBefore = before.tapeUnit, tapeAfter = after.tapeUnit
    if (before.sourceExists && !after.sourceExists) {
        return tapeAfter === null ? "source deleted, no bounced audio" : "source deleted, bounced audio stays"
    }
    if (!before.sourceExists && after.sourceExists) return "source back"
    if (tapeBefore === null && tapeAfter !== null) {
        return `new tape at lane ${tapeAfter.index}${after.sourceMuted ? ", muted by bounce" : ""}`
    }
    if (tapeBefore !== null && tapeAfter === null) {
        return after.sourceMuted ? "bounce undone" : "bounce undone, source unmuted"
    }
    if (before.sourceMuted !== after.sourceMuted) return after.sourceMuted ? "muted by bounce" : "source unmuted"
    if (tapeBefore !== null && tapeAfter !== null && tapeBefore.index !== tapeAfter.index) {
        return `tape moved to lane ${tapeAfter.index}`
    }
    return NO_CHANGE
}

export const describeSides = (before: SideSnapshot, after: SideSnapshot): {freeze: string, bounce: string} =>
    ({freeze: describeFreeze(before.freeze, after.freeze), bounce: describeBounce(before.bounce, after.bounce)})

/** `engine.cpuLoad` as shown: null (never reported) is "no reading", not 0 %; a figure above 100 is shown as it is. */
export const cpuLine = (liveBaseline: number | null, now: number | null): string => {
    if (now === null) return "no reading"
    return liveBaseline === null ? `${now} %` : `${now} % (was ${liveBaseline} % live)`
}

export const pageBusy = (state: {rebuilding: boolean, checking: boolean}): boolean =>
    state.rebuilding || state.checking
