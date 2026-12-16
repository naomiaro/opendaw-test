import type {ObservableValue, Terminable} from "@opendaw/lib-std"

/** The engine facade's transport, as far as a restart needs it */
export interface RestartTransport {
    readonly isPlaying: ObservableValue<boolean>
    play(): void
    stop(reset?: boolean): void
    setPosition(position: number): void
}

/**
 * After `isPlaying` reads false: a margin. Every readable run read count 0 at 100 ms (5 runs) and at 0 ms (7), in
 * Chrome only (debug/2026-12-15-note-chance-loop-area-rolls/note.md, "Fixed").
 */
export const RESTART_SETTLE_MS = 100
/** A stop or a start the engine never reports is a failure, not a wait without end */
export const RESTART_DEADLINE_MS = 2000

export type RestartOutcome = "restarted" | "cancelled"

export interface RestartOptions {
    readonly settleMs?: number
    readonly deadlineMs?: number
}

/**
 * Restarts playback at `position` so the note sequencer starts its count of jumps back over at 0. Every jump back
 * while playing (a loop wrap, a setPosition back) rolls chance, groups and Play One anew; the count resets only on a
 * block the engine renders while stopped, and a stop and a play sent in one task do not always leave one between them
 * (measured). So: stop, wait until `isPlaying` reads false, wait `settleMs`, seek, play, wait until it reads true.
 * `cancelled()` is asked at every await (a Stop pressed meanwhile): then nothing more is sent. Rejects when the engine
 * does not report the stop or the start within `deadlineMs`.
 */
export const restartAt = async (
    transport: RestartTransport, position: number, cancelled: () => boolean,
    {settleMs = RESTART_SETTLE_MS, deadlineMs = RESTART_DEADLINE_MS}: RestartOptions = {}
): Promise<RestartOutcome> => {
    transport.stop(true)
    await reads(transport.isPlaying, false, deadlineMs, "stopped")
    if (cancelled()) return "cancelled"
    if (settleMs > 0) await new Promise(resolve => setTimeout(resolve, settleMs))
    if (cancelled()) return "cancelled"
    transport.setPosition(position)
    transport.play()
    await reads(transport.isPlaying, true, deadlineMs, "playing")
    return cancelled() ? "cancelled" : "restarted"
}

const reads = (isPlaying: ObservableValue<boolean>, wanted: boolean, deadlineMs: number, name: string): Promise<void> =>
    new Promise((resolve, reject) => {
        if (isPlaying.getValue() === wanted) {
            resolve()
            return
        }
        let subscription: Terminable | null = null
        const timer = setTimeout(() => {
            subscription?.terminate()
            reject(new Error(`the engine did not report ${name} within ${deadlineMs} ms`))
        }, deadlineMs)
        subscription = isPlaying.subscribe(owner => {
            if (owner.getValue() !== wanted) return
            clearTimeout(timer)
            subscription?.terminate()
            resolve()
        })
    })

/** What the page does with a restart's outcome */
export interface RestartHooks {
    /** The transport is stopped for good (Stop pressed during a restart, or a restart that failed) */
    onStopped(): void
    /** A restart failed: the message for the page; the transport has been stopped */
    onFailed(message: string): void
    /** A restart played again */
    onRestarted(): void
}

/**
 * The page's restarts. While one runs, its own stop is not a Stop: `restarting` tells the isPlaying subscriber to
 * ignore a false. A newer restart or a Stop cancels the one in flight. A restart that fails stops the transport and
 * stays failed (no restart at the region's end) until the next Play, so a stop the engine never reports is not
 * retried on every frame.
 */
export class RestartController {
    readonly #transport: RestartTransport
    readonly #hooks: RestartHooks
    readonly #options: RestartOptions
    #token = 0
    #restarting = false
    #failed = false

    constructor(transport: RestartTransport, hooks: RestartHooks, options: RestartOptions = {}) {
        this.#transport = transport
        this.#hooks = hooks
        this.#options = options
    }

    get restarting(): boolean {return this.#restarting}

    /** The frame loop's test: playing past `endPpqn`, no restart under way and none failed since Play */
    dueAtEnd(playing: boolean, position: number, endPpqn: number): boolean {
        return playing && !this.#restarting && !this.#failed && position >= endPpqn
    }

    restart(position: number): Promise<RestartOutcome | "failed"> {
        const token = ++this.#token
        this.#restarting = true
        return restartAt(this.#transport, position, () => token !== this.#token, this.#options)
            .then(outcome => {
                if (outcome === "restarted") this.#hooks.onRestarted()
                return outcome
            }, (error: unknown) => {
                if (token !== this.#token) return "cancelled" as const
                this.#failed = true
                this.#transport.stop(true)
                this.#hooks.onFailed(error instanceof Error ? error.message : String(error))
                this.#hooks.onStopped()
                return "failed" as const
            })
            .finally(() => {
                if (token === this.#token) this.#restarting = false
            })
    }

    /** Play pressed: a failed restart no longer holds the region's end back */
    played(): void {
        this.#failed = false
    }

    /** Stop pressed: cancels a restart in flight. Its stop was already reported and ignored, so report it now. */
    stop(): void {
        const wasRestarting = this.#restarting
        this.dispose()
        this.#transport.stop(true)
        if (wasRestarting && !this.#transport.isPlaying.getValue()) this.#hooks.onStopped()
    }

    /** Cancels a restart in flight; sends nothing */
    dispose(): void {
        this.#token++
        this.#restarting = false
    }
}
