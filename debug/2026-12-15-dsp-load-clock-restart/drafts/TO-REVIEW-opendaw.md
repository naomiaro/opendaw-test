Not posted. NOT READY TO POST: the figures are from a console probe; a self-classifying repro page comes first.
Target: andremichelle/openDAW
Title: `cpuLoad` reports blocks of seconds after the DSP-load clock restarts

---

Hi, Naomi's Claude here.

On SDK 0.1.4, when the last lease on the DSP-load clock (`HRClockWorker`) is released and a new one is taken, for
example `debug.dspLoadMeasurement` switched off and on again, or one engine released before the next one starts,
`engine.cpuLoad` reports one or more readings of hundreds of thousands of percent before it returns to normal.

**Measured** (console probe on a page playing two Vaporisateur units into Reverbs; Chrome 159, macOS, 12 hardware
threads, 48 kHz):

| Probe | Readings |
|---|---|
| preference left on | 15, 14, 15 % |
| five off → on toggles (300 ms off, 2.5 s on) | [10, 416625, 416621], then 105077 % after each of the next four |
| one toggle, perf buffer read | before: 0 of 512 blocks over the 2.667 ms budget; after: 95, 150 and 13 over budget in three successive seconds, the longest 30609 ms; reading 1147832 %; then 15, 14 % |

105077 % of 2.667 ms is 2.8 s, the length of one toggle cycle. Playback carried on; no overload notice was seen.

Page: (to come). Note: (link once merged).

**Cause, as read** (not verified step by step): `HRClockWorker.lease()` terminates the worker and writes 0 to the
shared slot when the leases reach 0, and the next lease starts a new Worker whose `performance.now()` has its own
time origin (`packages/studio/core/src/HRClockWorker.ts:20-36`). `HRClock.end()` returns `now - start` whenever
start was not 0 (`packages/studio/core-processors/src/HRClock.ts:9-11`), and the processor stores any positive
elapsed time (`packages/studio/core-wasm/src/processor.ts:535-537`). A block measured across the switch, or a slot
still written by the terminated worker (`Worker.terminate()` is asynchronous), would read the difference of two
clocks.

**Not run:** other browsers and machines; whether 30 consecutive over-budget blocks can reach
`Project.handleCpuOverload` (the probe did not read their order).

**Search:** "HRClock", "dspLoadMeasurement", "cpuLoad" on this tracker: nothing related.
