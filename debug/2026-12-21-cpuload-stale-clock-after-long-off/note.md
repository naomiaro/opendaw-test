# `cpuLoad` can read one block of about a second after the DSP-load clock is off for longer than two seconds

**Status:** **FIXED in 0.1.11, measured 2026-12-23** ("On 0.1.11" below). Mechanism measured with a positive control on SDK 0.1.10 (2026-12-21, "Probe" below). Posted as
[openDAW#652](https://github.com/andremichelle/openDAW/issues/652) on 2026-12-21 (`drafts/posted-openDAW-652-cpuload-stale-clock.md`). Found by the standing page of
openDAW#644 (`dsp-load-clock-restart-debug-demo.html`, `debug/2026-12-15-dsp-load-clock-restart/note.md`), whose verdict
reads FIXED on 0.1.10: the arm that showed it is the page's long-off control, which the verdict does not judge.

## What happened

The arm "preference off 3 s, then on" (`debug.dspLoadMeasurement` off for 3 s, then on, the engine playing) read one block
of 1006 ms, and `engine.cpuLoad` reported 34 652 % for one of its once-a-second updates, then returned to normal.

| run | longest block after the restart | `cpuLoad` readings, % | summary |
|---|---|---|---|
| 1 | 1006 ms (1 over budget of 1101) | 5, 0, **34652**, 4, 5 | `.verify-output/dsp-load-clock-restart-1797876154700.json` |
| 2 | 0.19 ms | 0, 7, 4, 5, 4 | `…-1797876246788.json` |
| 3 | 0.13 ms | 0, 4, 5 | `…-1797876351174.json` |

On 0.1.9 the same arm read clean (max 0.17 ms, 6 %; the #644 note's table). Chrome 159 through Playwright, macOS, the
44.1 kHz page context. Every other arm of the three runs read clean.

## Mechanism (read from the source; measured since, see "Probe")

- `packages/studio/core/src/HRClockWorker.ts` at the 0.1.10 tag: the worker spins `performance.timeOrigin +
  performance.now()` into one shared float64 (`055ec2caa`, the #644 fix). On the last release the main thread terminates
  the worker and writes 0 into the slot; the #644 note measured that a terminated worker goes on writing for about 2 s.
- So after a pause longer than those 2 s the slot holds the old worker's last epoch time, `off − 2 s` old (about 1 s
  here). A block that reads it at its start (`HRClock.start()`, `packages/studio/core-wasm/src/processor.ts:485`) and reads
  the new worker's first write at its end lasts that long, and the processor keeps any positive figure
  (`processor.ts:539-541`, `if (elapsed > 0.0)`).
- Before the fix, a new worker's clock started near 0, so the same block came out negative and was dropped: why the arm
  was clean on 0.1.9.
- Whether a block straddles the new worker's first write depends on which reaches the engine first, the measurement flag
  or the worker's first write: consistent with one run in three.

## Probe: `?probe=long-off` (2026-12-21)

`dsp-load-clock-restart-debug-demo.html?probe=long-off` runs the control (preference left on), one 300 ms toggle (control:
the old worker is still writing, so the slot is fresh) and `&repeats=` toggles of `&offMs=` (default 10 s). Just before the
preference goes back on it reads the shared slot (`HRClockWorker.sab`, one buffer for every worker) against
`performance.timeOrigin + performance.now()`, then polls for the new worker's first write. Verdict `judgeProbe`
(`src/lib/audit/dspLoadClock.ts`): STALE BLOCK when a long arm reads a block within 20 % of the slot's age.
`&renderMs=` (up to 2) adds a Werkstatt that burns that long per block (`Date.now()` resolution, so between `ms − 1` and
`ms`). Chrome 159 through Playwright, macOS, the 44.1 kHz page context, the output device at 44.1 kHz.

| run | `renderMs` | render per block, median | slot age at on, ms | first write after on, ms | long arms with a block of the slot's age | summary |
|---|---|---|---|---|---|---|
| 1 | 0 | 0.07 ms | 7998–8000 (5 arms) | 8.9–9.5 | 0 of 5 (max 0.86 ms) | `dsp-load-clock-restart-probe-1797883106110.json` |
| 2 | 0 | 0.07 ms | 7998–8001 (10 arms) | 8.5–9.7 | 0 of 10 (max 0.31 ms) | `…-probe-1797883294399.json` |
| 3 | 2 | 1.59 ms | 7998–8000 (5 arms) | 4.1–5.0 | **2 of 5**: 8002.80 and 8003.70 ms | `…-probe-1797883425146.json` |
| 4 | 2 (`&repeats=10`, the page as merged) | 1.58 ms | 7999–8001 (10 arms) | 4.3–5.1 | **4 of 10**: 8002.81–8004.91 ms | `…-probe-1797885814939.json` |

In runs 3 and 4 each of the six hits put `cpuLoad` at 275 721–275 794 % for one update, with one over-budget block in the
window (far from the 30 over-budget blocks in a row that stop the engine: playback went on on every arm). The 300 ms control read a slot written that moment (age 0) and no long block in
all four runs.

What this measures:
- **The slot is stale by `off − 2 s` when the preference comes back on**, every time (30 of 30 arms at 10 s). That is the
  first half of the mechanism, measured; it also puts the old worker's extra writing at 2.0 s.
- **A block reads that age when the new worker's first write lands inside its render.** The engine reads the slot at a
  block's start and end (`processor.ts:485`, `:539`) and keeps any positive figure, so a block that starts and ends on the
  stale value reads 0 and is dropped; only the block whose render the first write falls into measures the whole age.
  Measured as a rate: 0 of 15 with renders of 0.07 ms in a 2.9 ms block period, 6 of 15 with renders of about 1.6 ms. The
  per-toggle odds following the render's share of the block period is inferred from those counts, not fitted.
- The 1006 ms block of the standing run (3 s off) is inferred to be the same event: that run did not read the slot, and
  `off − 2 s` gives about 1000 ms for it.

The page's "old clock still written" column reads nothing on 0.1.10: every worker now writes epoch time, so `slot − now`
no longer tells two workers apart (`fileSlotRead`), and the figures there (4.9 s, 14.6 s) are the run's lifetime. The slot
age above replaces it.

## Not measured

The same stale start through an engine start rather than a toggle (a clock released for more than 2 s, then a new engine
leasing it); a browser other than Chrome. The "engine released, then the next one started" arm of the standing run read up
to 1.83 ms / 63 % in its run 1 against 0.16–0.28 ms in the other five arms; not looked into.

## On 0.1.11 (2026-12-23)

The clock is one worker that is never terminated: a flag in the shared buffer (now 16 bytes) pauses it, and it writes 0 into the
slot itself before it sleeps (read from the source, `HRClockWorker.ts` at the 0.1.11 tag). The probe's first judge required a new
worker per toggle and an 8-byte buffer, so it read INCONCLUSIVE there, as the maintainer noted on the issue. It now requires that the clock
wrote again after every toggle, finds the buffer at either size, and counts a slot at 0 ("no clock") as fresh.

`?probe=long-off&renderMs=2&repeats=10`, Chrome 159 through Playwright, the 44.1 kHz page context, the same judge on both; the control run is
`dsp-load-clock-restart-probe-1798046224385.json`, served from a second checkout with the whole 0.1.10 install:

| SDK | verdict | slot at on | first write after on, ms | longest block | long arms with a block of the slot's age |
|---|---|---|---|---|---|
| 0.1.11 | **SLOT FRESH** | 0 in all 11 toggles | 4.6–5.2 (10 s off) | 2.11 ms (`cpuLoad` at most 73 %) | 0 of 10 |
| 0.1.10 (control) | STALE BLOCK | 7999–8002 ms old | – | about 8000 ms | 5 of 10 |

The standing page reads FIXED on 0.1.11, all six restarts clean, the 3 s arm at most 0.23 ms.
