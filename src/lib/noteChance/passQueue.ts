import type {MoveId} from "./moves"
import type {PassRead} from "./readPasses"

export interface WorldState {
    readonly varied: boolean
    readonly moves: ReadonlySet<MoveId>
    readonly seed: number
}

export const effectiveMoves = (state: WorldState): ReadonlySet<MoveId> =>
    state.varied ? state.moves : new Set<MoveId>()

export const sameWorld = (a: WorldState, b: WorldState): boolean =>
    a.varied === b.varied && a.seed === b.seed && a.moves.size === b.moves.size
    && [...a.moves].every(move => b.moves.has(move))

export class PassQueue {
    #applied: WorldState
    #pending: WorldState | null = null
    #lastPass: number | null = null

    constructor(initial: WorldState) {this.#applied = initial}

    get applied(): WorldState {return this.#applied}
    get pending(): WorldState | null {return this.#pending}

    request(next: WorldState, playing: boolean): WorldState | null {
        if (!playing) {
            this.#applied = next
            this.#pending = null
            return next
        }
        this.#pending = sameWorld(next, this.#applied) ? null : next
        return null
    }

    onPass(pass: number): WorldState | null {
        const changed = this.#lastPass !== null && this.#lastPass !== pass
        this.#lastPass = pass
        if (!changed || this.#pending === null) {return null}
        const state = this.#pending
        this.#applied = state
        this.#pending = null
        return state
    }

    jump(pass: number, state: WorldState): WorldState {
        this.#lastPass = pass
        this.#applied = state
        this.#pending = null
        return state
    }
}

export interface PassRecord {
    readonly pass: number
    readonly state: WorldState
    readonly slots: PassRead | null
}

const HISTORY_SIZE = 8

export class PassHistory {
    #records: PassRecord[] = []

    get records(): ReadonlyArray<PassRecord> {return this.#records}

    push(record: PassRecord): void {
        if (!record.state.varied) {return}
        this.#records = [record, ...this.#records].slice(0, HISTORY_SIZE)
    }
}
