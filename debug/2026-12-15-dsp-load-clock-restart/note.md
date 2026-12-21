# `cpuLoad` reads seconds-long blocks after the DSP-load clock restarts

**Status:** FIXED in 0.1.10 (`055ec2caa`), measured 2026-12-21; see "Fixed in 0.1.10". Was measured on SDK 0.1.9, 2026-12-18, BUG PRESENT. Filed as
[openDAW#644](https://github.com/andremichelle/openDAW/issues/644) ([as posted](./drafts/posted-openDAW-644-cpuload-clock-restart.md)).

**Page:** `dsp-load-clock-restart-debug-demo.html`. A real click on Run, silent, no hardware, about 80 seconds, one
run per load, the tab visible. Verdict on `#verdict[data-verdict]`, one table row per arm, the summary in
`.verify-output/dsp-load-clock-restart-<token>.json`. Readers and verdict: `src/lib/audit/dspLoadClock.ts`.
SDK source read at the checkout's `@opendaw/studio-sdk@0.1.9` tag (bbf00999a).

First seen on the Freeze vs Bounce demo, which builds a fresh engine for each change and reads `engine.cpuLoad`.

## What happens

`debug.dspLoadMeasurement` times each block on a clock that a worker writes into shared memory. When its last lease is
released the worker is terminated; the next lease starts another. If that happens within about two seconds,
`engine.cpuLoad` reports hundreds of thousands of percent, for one to three of its once-a-second updates, then returns
to normal. Two ordinary ways to get there: the preference off and on again, and one engine released before the next
one starts.

The terminated worker goes on writing its clock for 2.0 s. During that time two workers write the one slot, each from
its own zero, and a block that reads one at its start and the other at its end lasts as long as the two workers are
apart in age.

## Measured

Chrome 159 (Playwright), macOS, 12 hardware threads, 44.1 kHz context (budget 2.902 ms per block), four Vaporisateurs
into Reverbs, playing. The table is one run of the page as it stands.

"Sum" is all measured blocks of the window added up. Blocks run one after another, so a sum above the wall time was not
timed by one clock: that is what the verdict rests on, with normal blocks before and at the end.

| Arm | over budget / blocks | longest run | longest block, ms | sum / wall, ms | highest `cpuLoad` | old clock still written |
|---|---|---|---|---|---|---|
| preference left on (control) | 0 / 1104 | 0 | 0.17 | 84 / 3201 | 6 % | — |
| a real overload, 4 ms of work per block (positive control) | 35 / 46 | 35 | 4.01 | 140 / 3202 | 138 % | — |
| preference off 300 ms, then on (1) | 149 / 954 | 4 | 17349 | 2585126 / 3503 | 597743 % | 1996 ms |
| (2) | 165 / 972 | 7 | 6107 | 1007683 / 3502 | 210400 % | 1999 ms |
| (3) | 143 / 968 | 5 | 6108 | 873442 / 3502 | 210426 % | 1989 ms |
| preference off 1.5 s, then on | 42 / 1055 | 3 | 7311 | 307149 / 4702 | 251898 % | 1992 ms |
| preference off 3 s, then on | 0 / 1095 | 0 | 0.17 | 86 / 6201 | 6 % | 1999 ms |
| engine released, then the next started (1) | 169 / 924 | 5 | 5810 | 982010 / 3216 | 200190 % | 2000 ms |
| (2) | 155 / 930 | 5 | 5823 | 902613 / 3241 | 200620 % | 2000 ms |
| preference off 300 ms, then on, a second engine holding a lease (control) | 0 / 1103 | 0 | 0.18 | 83 / 3502 | 6 % | — |
| eight toggles, 100 ms off, 100 ms on | 357 / 1064 | 13 | 14491 | 912244 / 4825 | 499257 % | 1987 ms |

Before each arm and in its last second every block was under 0.2 ms.

Runs: two of the page as it stands, BUG PRESENT with 6 of 6 restarts in both. Five runs of earlier versions of it (no
1.5 s arm; three of them with more repeats and longer windows) misread at 31 of 31 restarts and at none of eight long-off
toggles (3 or 5 s), with readings up to 825735 %. The first of the five stopped after those arms: it tried to start a
second engine on the same project, which throws "Already connected"
(`packages/lib/fusion/src/live-stream/LiveStreamReceiver.ts:164`).

- **Why, separated:** off for 3 s the old worker is gone before the new one starts, and nothing is misread. Off for
  300 ms or 1.5 s it is still writing, and the blocks are misread every time. With the lease held by a second engine the same 300 ms toggle reads clean.
- **The size of the jump is the age difference of the two workers:** 6.1 s in toggles 2 and 3, the page's own
  time between two restarts.
- **Can it stop playback?** 30 over-budget blocks in a row call `Project.handleCpuOverload`, which sleeps the engine
  while `stop-playback-when-overloading` is on (its default, and on here). Not reached in any of the seven runs: the longest
  run was 10 after a single restart and 21 over ten quick-toggle arms. The positive control did reach it: one call,
  playback stopped.

### Seen on the way, not followed up

After the real overload put the engine to sleep, `engine.isPlaying` read `true` while the position stood still, in
all seven runs. Followed up in
`debug/2026-12-18-engine-sleep-is-playing/note.md`.

## Not measured

- Firefox, Safari, other machines. The two seconds are Chrome's; how long another browser lets a terminated worker
  run was not read.
- A 48 kHz context on the page (the first probe, below, ran at 48 kHz).
- Whether a heavier project makes longer runs of over-budget blocks.

## Mechanism

Read from code, at the 0.1.9 tag, except where the table measures it:

- `packages/studio/core/src/HRClockWorker.ts:16`: the worker is `while (true) {now[0] = performance.now()}`, and a
  worker's `performance.now()` starts at its own creation.
- `HRClockWorker.ts:20-36`: one shared slot for all engines. The last lease calls `terminate()` and writes 0 to the
  slot; the next lease makes a new worker on the same slot. Measured: the old worker's clock is in the slot for 2.0 s
  after `terminate()`, so the 0 does not stay either.
- `packages/studio/core-processors/src/HRClock.ts:9-11`: `end()` is the slot minus the value at `start()`.
- `packages/studio/core-wasm/src/processor.ts:485`, `:538-544`: each block's elapsed time is stored when it is above 0.
  A jump to the younger clock is negative and dropped (the restart arms are missing about an eighth of their blocks); a
  jump to the older one is stored.
- `packages/studio/core/src/EngineWorklet.ts:339-344`: one lease per engine while the preference is on, released when it
  goes off or the engine terminates. `:494-515`: the worst block of each second becomes `cpuLoad`; 30 in a row over
  budget call `handleCpuOverload`.

## First probe (console, SDK 0.1.4, 48 kHz, 2026-12-15)

| Probe | Readings |
|---|---|
| control, preference left on | 15, 14, 15 % |
| five off → on toggles (300 ms off, 2.5 s on), readings after each | [10, 416625, 416621], then 105077 % on each of the next four |
| the demo, a fresh engine started after the old one was released | 293816 % on the first reading |

`HRClockWorker.ts` and `HRClock.ts` are unchanged between the two releases.

## Working around it

Keep a lease across the change: start the NEW project's engine before releasing the old project's (the Freeze vs Bounce
demo does). One project cannot run two engines ("Already connected"), so on the same project leave more than two seconds
between the release and the next lease, or ignore `cpuLoad` for the first few seconds.

## After a fix

The page reads FIXED in Chrome: every restart arm fully read with no block over budget, the controls as above. In a
browser that has never read BUG PRESENT, FIXED can also mean that it stops a terminated worker at once.

## Tracker search

2026-12-18, `gh search issues` on andremichelle/openDAW for "cpuLoad", "HRClock", "dspLoadMeasurement", "DSP load",
"perfBuffer", "overload": nothing on this (the nearest, #449, closed, is a real overload). `plans/done/worklet-clock.md` describes an earlier request-and-response
clock whose counters reject a pair of timestamps that do not belong together; the shipped clock has no such check.

## Fix ideas (internal, never in the issue)

Give each worker its own buffer, let a worker stop itself on a flag before it is terminated, or keep the worker alive
across a short gap.

## Fixed in 0.1.10

`055ec2caa`: the clock worker writes `performance.timeOrigin + performance.now()`, one time base in every worker.

**Measured (2026-12-21, Chrome 159 through Playwright, 44.1 kHz context):** FIXED in three runs; every restart within two
seconds reads clean (longest block 0.16–0.26 ms, `cpuLoad` 3–20 %). The "old clock still written" column now reads 4.6–7.6 s:
with both workers on one time base the page can no longer tell them apart, so the figure means nothing.

In one run of three the "preference off 3 s" arm, clean on 0.1.9, read one block of 1006 ms and `cpuLoad` 34 652 %: a new
candidate, [its own note](../2026-12-21-cpuload-stale-clock-after-long-off/note.md).
