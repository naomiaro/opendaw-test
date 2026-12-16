import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"
import {DefaultObservableValue} from "@opendaw/lib-std"
import {restartAt, RESTART_SETTLE_MS, type RestartTransport} from "./restart"

/** A transport whose stop is reported a few ms later, as the engine's is (through the sync stream) */
const fakeTransport = (reportStopAfterMs: number | null = 10) => {
    const calls: string[] = []
    const isPlaying = new DefaultObservableValue(true)
    const transport: RestartTransport = {
        isPlaying,
        play: () => {
            calls.push("play")
            isPlaying.setValue(true)
        },
        stop: (reset) => {
            calls.push(`stop(${reset})`)
            if (reportStopAfterMs !== null) setTimeout(() => isPlaying.setValue(false), reportStopAfterMs)
        },
        setPosition: (position) => {calls.push(`setPosition(${position})`)}
    }
    return {transport, calls, isPlaying}
}

describe("restartAt", () => {
    beforeEach(() => {vi.useFakeTimers()})
    afterEach(() => {vi.useRealTimers()})

    it("sends nothing after the stop until the engine reads stopped and the settle time has passed", async () => {
        const {transport, calls} = fakeTransport(10)
        const done = restartAt(transport, 7680, () => false)
        expect(calls).toEqual(["stop(true)"])
        await vi.advanceTimersByTimeAsync(10 + RESTART_SETTLE_MS - 1)
        expect(calls).toEqual(["stop(true)"])
        await vi.advanceTimersByTimeAsync(1)
        expect(await done).toBe("restarted")
        expect(calls).toEqual(["stop(true)", "setPosition(7680)", "play"])
    })

    it("a stop already reported needs only the settle time", async () => {
        const {transport, calls, isPlaying} = fakeTransport(null)
        isPlaying.setValue(false)
        const done = restartAt(transport, 0, () => false, {settleMs: 20})
        await vi.advanceTimersByTimeAsync(20)
        expect(await done).toBe("restarted")
        expect(calls).toEqual(["stop(true)", "setPosition(0)", "play"])
    })

    it("a cancel while waiting (a Stop pressed) sends no seek and no play", async () => {
        const {transport, calls} = fakeTransport(10)
        let cancel = false
        const done = restartAt(transport, 0, () => cancel)
        await vi.advanceTimersByTimeAsync(50)
        cancel = true
        await vi.advanceTimersByTimeAsync(RESTART_SETTLE_MS)
        expect(await done).toBe("cancelled")
        expect(calls).toEqual(["stop(true)"])
    })

    it("a stop the engine never reports rejects at the deadline instead of waiting forever", async () => {
        const {transport, calls} = fakeTransport(null)
        const done = restartAt(transport, 0, () => false, {deadlineMs: 500})
        const assertion = expect(done).rejects.toThrow(/did not report stopped within 500 ms/)
        await vi.advanceTimersByTimeAsync(500)
        await assertion
        expect(calls).toEqual(["stop(true)"])
    })
})
