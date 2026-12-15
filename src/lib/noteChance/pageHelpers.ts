import type {SchedulerStatus} from "../midiEffects/renderScheduler"
import type {PassQueue, WorldState} from "./passQueue"
import type {PassRead} from "./readPasses"

/**
 * A change queued while playing waits for a pass boundary; after Stop none may come (a Stop inside pass 0 rewinds to
 * pass 0). Applies the pending world as a stopped request is applied. Returns the world to write, or null.
 */
export const settlePending = (queue: PassQueue): WorldState | null => {
    const pending = queue.pending
    return pending === null ? null : queue.request(pending, false)
}

/** The render failure to show: kept until a later render finishes without one */
export class RenderErrorState {
    #message: string | null = null
    #failedThisRun = false

    get message(): string | null {return this.#message}

    onStatus(status: SchedulerStatus): void {
        if (status === "rendering") this.#failedThisRun = false
        else if (status === "idle" && !this.#failedThisRun) this.#message = null
    }

    onError(message: string): void {
        this.#failedThisRun = true
        this.#message = message
    }
}

/** The live read for the pass, else the read a jumped-to history record carried for that same pass */
export const shownRead = (live: PassRead | null,
                          jumped: { readonly pass: number; readonly slots: PassRead | null } | null,
                          pass: number): PassRead | null =>
    live ?? (jumped !== null && jumped.pass === pass ? jumped.slots : null)

const RETRY_MS = 1000

/**
 * The passes the last render request covers. A render that fails clears it, and the frame loop asks again once the
 * retry delay has passed: the failed passes have no reads (a request drops them), so nothing else would.
 */
export class RenderWindow {
    #window: { readonly from: number; readonly to: number } | null = null
    #retryAt = 0

    get window(): { readonly from: number; readonly to: number } | null {return this.#window}

    set(from: number, to: number): void {
        this.#window = {from, to}
    }

    clear(): void {
        this.#window = null
        this.#retryAt = 0
    }

    fail(nowMs: number): void {
        this.#window = null
        this.#retryAt = nowMs + RETRY_MS
    }

    /** Whether Varied play at `pass` needs a request: no window yet (after the retry delay) or the pass is outside it */
    needsRequest(pass: number, nowMs: number): boolean {
        const window = this.#window
        return window === null ? nowMs >= this.#retryAt : pass < window.from || pass >= window.to
    }
}
