import type {ObservableValue, Terminable} from "@opendaw/lib-std"

/** The engine facade's transport, as far as a restart needs it */
export interface RestartTransport {
    readonly isPlaying: ObservableValue<boolean>
    play(): void
    stop(reset?: boolean): void
    setPosition(position: number): void
}

/** After `isPlaying` reads false: measured enough for the engine to render a block stopped (see the page's note) */
export const RESTART_SETTLE_MS = 100
/** A stop the engine never reports is a failure, not a wait without end */
export const RESTART_STOP_DEADLINE_MS = 2000

export type RestartOutcome = "restarted" | "cancelled"

/**
 * Restarts playback at `position` so the note sequencer starts its count of jumps back over at 0. Every jump back
 * while playing (a loop wrap, a setPosition back) rolls chance, groups and Play One anew; the count resets only on a
 * block the engine renders while stopped, and a stop and a play sent in one task do not always leave one between them
 * (measured). So: stop, wait until `isPlaying` reads false, wait `settleMs`, seek, play.
 * `cancelled()` is asked at every await (a Stop pressed meanwhile): then nothing more is sent.
 */
export const restartAt = async (
    transport: RestartTransport, position: number, cancelled: () => boolean,
    {settleMs = RESTART_SETTLE_MS, deadlineMs = RESTART_STOP_DEADLINE_MS}: {settleMs?: number; deadlineMs?: number} = {}
): Promise<RestartOutcome> => {
    transport.stop(true)
    await stopped(transport.isPlaying, deadlineMs)
    if (cancelled()) return "cancelled"
    if (settleMs > 0) await new Promise(resolve => setTimeout(resolve, settleMs))
    if (cancelled()) return "cancelled"
    transport.setPosition(position)
    transport.play()
    return "restarted"
}

const stopped = (isPlaying: ObservableValue<boolean>, deadlineMs: number): Promise<void> =>
    new Promise((resolve, reject) => {
        if (!isPlaying.getValue()) {
            resolve()
            return
        }
        let subscription: Terminable | null = null
        const timer = setTimeout(() => {
            subscription?.terminate()
            reject(new Error(`the engine did not report stopped within ${deadlineMs} ms`))
        }, deadlineMs)
        subscription = isPlaying.subscribe(owner => {
            if (owner.getValue()) return
            clearTimeout(timer)
            subscription?.terminate()
            resolve()
        })
    })
