import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"
import {DefaultObservableValue} from "@opendaw/lib-std"
import {RESTART_SETTLE_MS, RestartController, restartAt, type RestartHooks, type RestartTransport} from "./restart"

/** A transport whose stop and play are reported a few ms later, as the engine's are (through the sync stream);
 *  `null` never reports that one */
const fakeTransport = ({stopAfterMs = 10, playAfterMs = 10}: { stopAfterMs?: number | null; playAfterMs?: number | null } = {}) => {
    const calls: string[] = []
    const isPlaying = new DefaultObservableValue(true)
    const transport: RestartTransport = {
        isPlaying,
        play: () => {
            calls.push("play")
            if (playAfterMs !== null) setTimeout(() => isPlaying.setValue(true), playAfterMs)
        },
        stop: (reset) => {
            calls.push(`stop(${reset})`)
            if (stopAfterMs !== null) setTimeout(() => isPlaying.setValue(false), stopAfterMs)
        },
        setPosition: (position) => {calls.push(`setPosition(${position})`)}
    }
    return {transport, calls, isPlaying}
}

const recordingHooks = () => {
    const events: string[] = []
    const hooks: RestartHooks = {
        onStopped: () => {events.push("stopped")},
        onFailed: (message) => {events.push("failed: " + message)},
        onRestarted: () => {events.push("restarted")}
    }
    return {hooks, events}
}

describe("restartAt", () => {
    beforeEach(() => {vi.useFakeTimers()})
    afterEach(() => {vi.useRealTimers()})

    it("sends nothing after the stop until the engine reads stopped and the settle time has passed", async () => {
        const {transport, calls} = fakeTransport()
        const done = restartAt(transport, 7680, () => false)
        expect(calls).toEqual(["stop(true)"])
        await vi.advanceTimersByTimeAsync(10 + RESTART_SETTLE_MS - 1)
        expect(calls).toEqual(["stop(true)"])
        await vi.advanceTimersByTimeAsync(1)
        expect(calls).toEqual(["stop(true)", "setPosition(7680)", "play"])
        await vi.advanceTimersByTimeAsync(10)
        expect(await done).toBe("restarted")
        expect(vi.getTimerCount()).toBe(0)
    })

    it("a stop already reported needs only the settle time", async () => {
        const {transport, calls, isPlaying} = fakeTransport({stopAfterMs: null})
        isPlaying.setValue(false)
        const done = restartAt(transport, 0, () => false, {settleMs: 20})
        await vi.advanceTimersByTimeAsync(30)
        expect(await done).toBe("restarted")
        expect(calls).toEqual(["stop(true)", "setPosition(0)", "play"])
    })

    it("a cancel during the stop wait sends no seek and no play, and skips the settle", async () => {
        const {transport, calls} = fakeTransport()
        let cancel = false
        const done = restartAt(transport, 0, () => cancel)
        cancel = true
        await vi.advanceTimersByTimeAsync(10)
        expect(await done).toBe("cancelled")
        expect(calls).toEqual(["stop(true)"])
        expect(vi.getTimerCount()).toBe(0)
    })

    it("a cancel during the settle sends no seek and no play", async () => {
        const {transport, calls} = fakeTransport()
        let cancel = false
        const done = restartAt(transport, 0, () => cancel)
        await vi.advanceTimersByTimeAsync(50)
        cancel = true
        await vi.advanceTimersByTimeAsync(RESTART_SETTLE_MS)
        expect(await done).toBe("cancelled")
        expect(calls).toEqual(["stop(true)"])
    })

    it("a stop the engine never reports rejects at the deadline", async () => {
        const {transport, calls} = fakeTransport({stopAfterMs: null})
        const done = restartAt(transport, 0, () => false, {deadlineMs: 500})
        const assertion = expect(done).rejects.toThrow(/did not report stopped within 500 ms/)
        await vi.advanceTimersByTimeAsync(500)
        await assertion
        expect(calls).toEqual(["stop(true)"])
        expect(vi.getTimerCount()).toBe(0)
    })

    it("a play the engine never reports rejects at the deadline (a resume that failed sends nothing)", async () => {
        const {transport} = fakeTransport({playAfterMs: null})
        const done = restartAt(transport, 0, () => false, {deadlineMs: 500})
        const assertion = expect(done).rejects.toThrow(/did not report playing within 500 ms/)
        await vi.advanceTimersByTimeAsync(10 + RESTART_SETTLE_MS + 500)
        await assertion
    })
})

describe("RestartController", () => {
    beforeEach(() => {vi.useFakeTimers()})
    afterEach(() => {vi.useRealTimers()})

    it("is due at the region's end only while playing, not restarting and not failed", () => {
        const {transport} = fakeTransport()
        const controller = new RestartController(transport, recordingHooks().hooks)
        expect(controller.dueAtEnd(true, 999, 1000)).toBe(false)
        expect(controller.dueAtEnd(true, 1000, 1000)).toBe(true)
        expect(controller.dueAtEnd(false, 1200, 1000)).toBe(false)
        void controller.restart(0)
        expect(controller.restarting).toBe(true)
        expect(controller.dueAtEnd(true, 1200, 1000)).toBe(false)
    })

    it("reports a restart that played again and clears restarting", async () => {
        const {transport} = fakeTransport()
        const {hooks, events} = recordingHooks()
        const controller = new RestartController(transport, hooks)
        const done = controller.restart(0)
        await vi.advanceTimersByTimeAsync(10 + RESTART_SETTLE_MS + 10)
        expect(await done).toBe("restarted")
        expect(events).toEqual(["restarted"])
        expect(controller.restarting).toBe(false)
    })

    it("Stop during the settle reports stopped once and sends no seek or play", async () => {
        const {transport, calls} = fakeTransport()
        const {hooks, events} = recordingHooks()
        const controller = new RestartController(transport, hooks)
        const done = controller.restart(0)
        await vi.advanceTimersByTimeAsync(50)
        controller.stop()
        await vi.advanceTimersByTimeAsync(RESTART_SETTLE_MS + 50)
        expect(await done).toBe("cancelled")
        expect(events).toEqual(["stopped"])
        expect(calls).toEqual(["stop(true)", "stop(true)"])
        expect(controller.restarting).toBe(false)
    })

    it("Stop before the engine reported the restart's stop leaves the report to the isPlaying subscriber", async () => {
        const {transport} = fakeTransport()
        const {hooks, events} = recordingHooks()
        const controller = new RestartController(transport, hooks)
        void controller.restart(0)
        controller.stop()
        expect(events).toEqual([])
        expect(controller.restarting).toBe(false)
    })

    it("a second restart cancels the first and stays restarting until it finishes", async () => {
        const {transport, calls} = fakeTransport()
        const {hooks, events} = recordingHooks()
        const controller = new RestartController(transport, hooks)
        const first = controller.restart(0)
        await vi.advanceTimersByTimeAsync(50)
        const second = controller.restart(15360)
        await vi.advanceTimersByTimeAsync(RESTART_SETTLE_MS - 40)
        expect(await first).toBe("cancelled")
        expect(controller.restarting).toBe(true)
        await vi.advanceTimersByTimeAsync(60)
        expect(await second).toBe("restarted")
        expect(controller.restarting).toBe(false)
        expect(calls.filter(call => call.startsWith("setPosition"))).toEqual(["setPosition(15360)"])
        expect(events).toEqual(["restarted"])
    })

    it("a failed restart stops the transport, reports it and is not due again until Play", async () => {
        const {transport, calls} = fakeTransport({stopAfterMs: null})
        const {hooks, events} = recordingHooks()
        const controller = new RestartController(transport, hooks, {deadlineMs: 500})
        const done = controller.restart(0)
        await vi.advanceTimersByTimeAsync(500)
        expect(await done).toBe("failed")
        expect(events).toEqual(["failed: the engine did not report stopped within 500 ms", "stopped"])
        expect(calls).toEqual(["stop(true)", "stop(true)"])
        expect(controller.restarting).toBe(false)
        expect(controller.dueAtEnd(true, 2000, 1000)).toBe(false)
        controller.played()
        expect(controller.dueAtEnd(true, 2000, 1000)).toBe(true)
    })
})
