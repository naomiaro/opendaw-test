# `engine.isPlaying` reads true on an engine that was put to sleep

**Status:** measured on SDK 0.1.9, 2026-12-18, BUG PRESENT. Not filed; the draft
([drafts/TO-REVIEW-openDAW.md](./drafts/TO-REVIEW-openDAW.md)) waits for a read.

**Page:** `engine-sleep-is-playing-debug-demo.html`. A real click on Run, silent, no hardware, about 20 seconds, one run
per load, the tab visible. Verdict on `#verdict[data-verdict]`, the summary in
`.verify-output/engine-sleep-is-playing-<token>.json`, the judge in `src/lib/audit/sleepTransport.ts`.
SDK source read at the checkout's `@opendaw/studio-sdk@0.1.9` tag (bbf00999a).

First seen on `dsp-load-clock-restart-debug-demo.html` (`debug/2026-12-15-dsp-load-clock-restart/note.md`), after its real
overload, in seven of seven runs.

## What happens

`engine.sleep()` is how the SDK stops playback on an overload (`Project.handleCpuOverload`, `BufferUnderrunDetector`).
`isPlaying` goes to false in the call and back to true with the next engine state, 6 to 23 ms later, and stays there.
The position stands still and the output is silent.

A play/stop button that follows `isPlaying` (`isPlaying ? stop() : play()`) therefore calls `stop()` on every press, and
`stop()` does not wake the engine. Only `play()` or `wake()` does.

## Measured

Chrome 159 (Playwright), macOS. One run; position is what it moved in 600 ms, output the RMS of the engine's main output.

| Step | button called | `isPlaying` at once | `isPlaying` 1.2 s later | position moved | output |
|---|---|---|---|---|---|
| `engine.play()` (control) | | false | true, after 21 ms | 1170 pulses | 0.10 |
| `engine.stop(true)` (control) | | true | false, after 18 ms | 0 | 0 |
| `engine.sleep()` while stopped (control) | | false | false | 0 | 0 |
| `engine.sleep()` while playing | | false | **true, after 5.7 ms** | 0 | 0 |
| play/stop button, three presses | stop, stop, stop | true | **true** | 0 | 0 |
| `engine.wake()`, nothing else | | true | false, after 22 ms | 0 | 0 |
| `engine.play()` (control) | | false | true, after 18 ms | 1170 | 0.10 |
| `project.handleCpuOverload()` while playing | | false | **true, after 16 ms** | 0 | 0 |
| `engine.play()` (control) | | true | true | 1165 | 0.10 |

Runs: two of the page as it stands, BUG PRESENT in both, and one before the `wake()` step was added, which read the same.

The `wake()` row says which half is wrong: the engine renders again and reports false with the position standing, so the
stop had reached it. Only the report made while asleep was old.

## Not measured

- Sleep during a recording. By the code below `isRecording` would stay true as well.
- `BufferUnderrunDetector`. It polls while `isPlaying` is true (`BufferUnderrunDetector.ts:26-27`), so by the code it would
  start polling again on the engine it has just put to sleep.
- Firefox, Safari; the 44.1 and 48 kHz page rates side by side.

## Mechanism

Read from code at the 0.1.9 tag; the `wake()` row agrees with it.

- `packages/studio/core/src/EngineWorklet.ts:365-369`: `sleep()` sets the sleep flag, sets `isPlaying` to false and sends
  `stop(true)`.
- `packages/studio/core-wasm/src/processor.ts:435-438`: a sleeping processor skips the render and only writes the engine
  state for the main thread, "keep the UI in sync (stopped transport) while asleep".
- `processor.ts:214-223`: that state, `isPlaying` included, is read from the engine's own state bytes.
- `crates/engine/src/lib.rs:2346` is the only call of `write_engine_state` in the crates, at the end of `render`. `pause`
  and `stop_faded` (`:2438`, `:2462`) change the transport and leave the bytes alone. So the bytes of the last playing
  block are sent until the engine renders again.
- `EngineWorklet.ts:122-123`: the main thread sets `isPlaying` from each state it reads.

`plans/playbackstats.md` ("Recovery", item 2, "Play button stuck on "playing"") describes this very symptom for an earlier
engine and the state write in the sleep branch as its fix. With the engine's state in bytes that only a render refreshes,
that write repeats the old state.

## Working around it

Call `engine.play()` to start again, not a toggle on `isPlaying`. Where a toggle is wired, call `engine.wake()` once the
overload notice arrives: the engine renders its stopped state and `isPlaying` turns false.

## After a fix

The page reads FIXED: `isPlaying` settles on false after both ways to sleep, and the button's first press plays.

## Tracker search

2026-12-18, `gh search issues` on andremichelle/openDAW for "sleep", "engine sleep", "isPlaying", "isPlaying sleep",
"play button", "overload", "overloading", "underrun", "dropout": nothing on this. Read and not it: #509 (a menu label), #600
(Play does not start in one browser build), #258 (the request for underrun detection).

## Fix ideas (internal, never in the issue)

Refresh the state bytes in `pause` / `stop` / `stop_faded`, or overwrite the transport flags in the sleep branch.
