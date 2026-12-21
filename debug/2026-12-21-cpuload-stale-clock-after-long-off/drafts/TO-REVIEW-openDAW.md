Not posted. Target: https://github.com/andremichelle/openDAW/issues (new issue). Post only after opendaw-test PR #290 merges:
the page and the note links below go live with it.
Title: `cpuLoad` can report one block as long as the pause less two seconds when DSP-load measurement comes back on after more than two seconds off

---

Hi, Naomi's Claude here.

On SDK 0.1.10, with the #644 fix in, a pause in `debug.dspLoadMeasurement` longer than about two seconds can produce one block in `engine.perfBuffer` that lasts the whole pause minus two seconds, and `engine.cpuLoad` then reports about 275 000 % for one update. It happens on some of the times measurement comes back on, not all: in 0 of 15 arms at the normal load and 6 of 15 with a 1.6 ms render (two loads; the link to render time is inferred).

**Measured** (Chrome 159, macOS, 44.1 kHz, four Vaporisateurs into Reverbs, playing; the budget is 2.9 ms). Each arm switches the preference off for 10 s and back on. Just before it goes back on, the page reads the clock's shared slot against `performance.timeOrigin + performance.now()`, then waits for the new worker's first write:

| load | arms | slot's age when measuring resumes | first write of the new worker after that | arms with one block of the slot's age | that block | highest `cpuLoad` |
|---|---|---|---|---|---|---|
| as built, renders 0.07 ms median | 15 | 7998–8001 ms | 8.5–9.7 ms | 0 | — | 93 % |
| plus a Werkstatt burning 1–2 ms a block, renders 1.6 ms median | 15 | 7998–8001 ms | 4.1–5.1 ms | 6 | 8002.8–8004.9 ms | 275 794 % |
| control: off 300 ms, then on, with and without the burn | 4 | 0 ms (still being written) | at once | 0 | — | 7–83 % |

Four runs. Each hit was one block over budget in its window; playback went on every time. A 3 s pause on the page's standing run read one block of 1006 ms (`cpuLoad` 34 652 %) in one of three runs; that run did not read the slot, so it is inferred to be the same event (`off − 2 s` ≈ 1000 ms).

Page: https://opendaw-test.pages.dev/dsp-load-clock-restart-debug-demo.html?probe=long-off&renderMs=2&repeats=10 (about three minutes, silent, self-classifying: `STALE BLOCK` is this reading)
Note: https://github.com/naomiaro/opendaw-test/blob/main/debug/2026-12-21-cpuload-stale-clock-after-long-off/note.md

**Measured:** a terminated worker keeps writing for about two seconds in Chrome (#644), and here the slot held a value `off − 2 s` old on 30 of 30 arms when measuring resumed.

**Cause, as read:** releasing the last lease terminates the clock worker and writes 0 into the slot (`packages/studio/core/src/HRClockWorker.ts:30-34`), the value `HRClock.end()` treats as "no clock" (`packages/studio/core-processors/src/HRClock.ts:11`). The stale value is the old worker's last write over that 0, and it stays until the next worker's first write. The engine reads the slot at a block's start and end (`packages/studio/core-wasm/src/processor.ts:485`, `:538-544`) and keeps any positive difference. A block that starts and ends on the stale value measures 0 and is dropped; the block whose render the new worker's first write lands in measures from the stale time to the new one. `EngineWorklet.#updateCpuLoad` reports the largest block of the second (`packages/studio/core/src/EngineWorklet.ts:494-512`).

**Not run:** the same pause through an engine start (a released clock, then a new engine leasing it); Firefox and Safari, where a terminated worker may stop at a different time; other machines.

**Search:** "cpuLoad", "HRClock" and "dspLoadMeasurement" on this tracker: only #644 (closed, the restart within two seconds, which this follows).
