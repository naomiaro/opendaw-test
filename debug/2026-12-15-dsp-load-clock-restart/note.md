# `cpuLoad` reads seconds-long blocks after the DSP-load clock restarts

**Status:** console probe only, SDK 0.1.4. No repro page yet, so nothing is filed; the draft
([drafts/TO-REVIEW-opendaw.md](./drafts/TO-REVIEW-opendaw.md)) is NOT READY TO POST until a self-classifying page
has measured it.

Found on the Freeze vs Bounce demo (`freeze-bounce-demo.html`), which builds a fresh project and engine for each
change and reads `engine.cpuLoad` with `debug.dspLoadMeasurement` on. SDK source read at the checkout's
`@opendaw/studio-sdk@0.1.4` tag (dacf5d3a1).

## What happens

When the last lease on the shared DSP-load clock is released and a new one is taken (the preference switched off
and on, or one engine released before the next one leases), `cpuLoad` reports one or more readings in the hundreds
of thousands of percent, then returns to normal. Playback carries on.

## Measured (console probe, not a page)

Chrome 159 (Playwright), macOS, MacBook with 12 hardware threads, 48 kHz page rate, the demo's project playing.

| Probe | Readings |
|---|---|
| control, preference left on | 15, 14, 15 % |
| five off → on toggles (300 ms off, 2.5 s on), readings after each | [10, 416625, 416621], then 105077 % on each of the next four |
| one toggle, the engine's perf buffer read through the facade | before: 0 of 512 blocks over the 2.667 ms budget; after, in successive seconds: 95, 150, 13 blocks over budget (about 258 blocks, 0.69 s); the longest "block" 30609 ms; reading 1147832 %; then 15, 14 % |
| the demo, a fresh engine started after the old one was released | 293816 % on the first reading |

105077 % of 2.667 ms is 2.8 s, the length of one toggle cycle. No `engine.sleep()` and no notifier message were
seen; `isPlaying` stayed true. The demo now starts the new engine before releasing the old one and has read
normal figures since (both page rates, every row in the freeze-vs-bounce note).

## Not measured

- No repro page; no positive control that a real overload still reads as one; other browsers; other machines.
- Whether the overload handler (`handleCpuOverload`, which sleeps the engine when the studio preference
  `stop-playback-when-overloading` is on, its default) can fire from these readings: it needs 30 consecutive
  over-budget blocks in read order, and the probe did not read their order. Not seen to fire.
- Which of the two causes below produces each reading.

## Mechanism (read from code, not verified one by one)

- `packages/studio/core/src/HRClockWorker.ts:20-36`: one shared `SharedArrayBuffer`; the first lease starts a Worker
  that spins `performance.now()` into it; when the leases reach 0 the worker is terminated and the slot written 0;
  the next lease starts a NEW worker, whose `performance.now()` has its own time origin.
- `packages/studio/core-processors/src/HRClock.ts:9-11`: `start()` keeps the slot's value, `end()` returns
  `now - start` unless start was 0.
- `packages/studio/core-wasm/src/processor.ts:481` starts the clock per block, `:535-537` stores `elapsed` in the
  perf buffer when it is above 0.
- `packages/studio/core/src/EngineWorklet.ts:333-338`: a lease per engine while the preference is on, released when
  it goes off or the engine terminates; `:481-500` the facade takes the worst block of each second as `cpuLoad`.
- Two readings fit: a block that starts on the old worker's clock and ends on the new one's (two time origins), and
  a terminated worker that still writes its clock for a while (`Worker.terminate()` is asynchronous), so the slot
  alternates between two clocks. Neither is confirmed.
- `plans/done/worklet-clock.md` in the checkout describes a different, counter-validated design; not compared.

## Tracker search

`gh search issues` on andremichelle/openDAW for "HRClock", "dspLoadMeasurement" and "cpuLoad": nothing on this.

## Next

A debug page: toggle the preference with a known load playing, read the perf buffer per block, verdict on the
whole signature (blocks longer than the toggle period right after a restart, normal before and after), a control
row with the preference left on, and one with a deliberate overload.

## Fix ideas (internal, never in the issue)

Keep the worker alive across a zero-lease gap, or have `HRClock` discard a block whose elapsed time exceeds the
wall time since the previous block.
