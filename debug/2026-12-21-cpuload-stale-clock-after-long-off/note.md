# `cpuLoad` can read one block of about a second after the DSP-load clock is off for longer than two seconds

**Status:** a candidate, measured once in three runs on SDK 0.1.10 (2026-12-21). Not filed. Found by the standing page of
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

## Mechanism (read from the source, not proven)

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

## Not measured

A longer pause (the prediction: a block of about `off − 2 s`), or a page that tells the stale start from a real block. The
"engine released, then the next one started" arm read up to 1.83 ms / 63 % in run 1 against 0.21–0.26 ms in the others;
not looked into.

## Next

The user's call: a probe arm with a 10 s pause (a positive control for the prediction) before any draft.
