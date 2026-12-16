import type {Project} from "@opendaw/studio-core"
import {UUID} from "@opendaw/lib-std"
import {AudioRegionBoxAdapter} from "@opendaw/studio-adapters"
import type {TwinUnits} from "./project"
import {BOUNCE_LABEL, bounceTapeLabel} from "./labels"
import {laneStateWord, type LaneRole} from "./readers"
import {BAR_PPQN} from "./pattern"

export interface LaneRegion {
    readonly key: string
    readonly label: string
    readonly kind: "notes" | "audio"
    readonly start: number
    readonly end: number
    readonly mute: boolean
}

export interface LaneRow {
    readonly key: string
    readonly label: string
    readonly index: number
    readonly role: LaneRole
    readonly stateWord: string
    readonly frozen: boolean
    readonly regions: readonly LaneRegion[]
}

const BOUNCE_TAPE_LABEL = bounceTapeLabel(BOUNCE_LABEL)

/**
 * The lanes as the SDK has them: every unit but the output, in the order of its index field, with each track's regions
 * (position, end with any loop, mute) and the unit's frozen flag. Nothing here is drawn from what a page expects.
 */
export const readLanes = (project: Project, units: TwinUnits): LaneRow[] => {
    const freezeUuid = units.freeze.address.uuid
    const bounceUuid = units.bounce.address.uuid
    return project.rootBoxAdapter.audioUnits.adapters()
        .filter(unit => !unit.isOutput)
        .map(unit => {
            const role: LaneRole = UUID.equals(unit.uuid, freezeUuid) ? "freeze"
                : UUID.equals(unit.uuid, bounceUuid) ? "bounce-source"
                    : unit.label === BOUNCE_TAPE_LABEL ? "bounce-tape" : "other"
            const regions: LaneRegion[] = unit.tracks.values()
                .flatMap(track => track.regions.collection.asArray())
                .map(region => ({
                    key: UUID.toString(region.uuid),
                    label: region.label,
                    kind: region instanceof AudioRegionBoxAdapter ? "audio" as const : "notes" as const,
                    start: region.position,
                    end: region.complete,
                    mute: region.mute
                }))
            const frozen = project.audioUnitFreeze.isFrozenUuid(unit.uuid)
            const allRegionsMuted = regions.length > 0 && regions.every(region => region.mute)
            return {
                key: UUID.toString(unit.uuid),
                label: unit.label,
                index: unit.indexField.getValue(),
                role,
                stateWord: laneStateWord(role, {frozen, allRegionsMuted}),
                frozen,
                regions
            }
        })
        .sort((a, b) => a.index - b.index)
}

/** The end of the drawn timeline: the last region's end rounded up to a whole bar, plus one bar, and never less than `minimum`. */
export const timelineEnd = (lanes: readonly LaneRow[], minimum: number): number => {
    const last = lanes.reduce((end, lane) => lane.regions.reduce((e, r) => Math.max(e, r.end), end), 0)
    return Math.max(minimum, (Math.ceil(last / BAR_PPQN) + 1) * BAR_PPQN)
}

/** A position in PPQN as bar.beat.sixteenth in 4/4, counted from 1. */
export const barsBeats = (position: number): string => {
    const p = Math.max(0, Math.floor(position))
    const bar = Math.floor(p / BAR_PPQN) + 1
    const beat = Math.floor((p % BAR_PPQN) / (BAR_PPQN / 4)) + 1
    const sixteenth = Math.floor((p % (BAR_PPQN / 4)) / (BAR_PPQN / 16)) + 1
    return `${bar}.${beat}.${sixteenth}`
}
