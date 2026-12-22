# Live edit parity: does an edit made while playing sound like the same project booted fresh, and like its copy?

**Status:** measured on SDK 0.1.10, 2026-12-22. One finding, in its own folder:
[live-source-position-edit](../2026-12-22-live-source-position-edit/note.md). Everything else holds.

An app built on the SDK usually keeps one project whose box graph it edits while the engine runs, and exports from
`project.copy()`, which saves the project to bytes and loads it back. Playback goes through the engine's incremental
updates, export through a fresh boot. This audit makes each edit in a running engine and compares what is heard afterwards,
sample for sample, with both.

## The page

`live-edit-parity-audit-debug-demo.html[?rate=48000|44100][&family=…][&row=…]`: a real click on Run audit once "Ready" shows.
Offline, silent, no hardware, about 42 s per rate. Chrome only (`OfflineAudioContext.suspend`).

| Render | How | Stands for |
|---|---|---|
| `live` | the engine worklet on an `OfflineAudioContext`, suspended on the edit's frame while the box graph is edited | what is heard |
| `copy` | `project.copy()` of the edited project, through the offline worker | what is exported |
| `fresh` | a project that held the edit before the engine booted, through the offline worker | the edit itself |
| `unedited` | no edit | the reference |
| `fresh-worklet`, `copy-worklet` | the last two through the worklet, for a row that differs only | which side is at fault |

The transport runs on through the edit, then jumps to one song position (pulse 3840) and runs on. Timeline in 128-frame
quanta: edit 375 (sequences until 750), jump 1875, end 2625. Both parts are compared.

A row is an **error**, not a pass, unless live equals `unedited` before the edit, the edit changes the sound by more than
−60 dBFS in each compared part (asked of `fresh`, so an edit the live engine ignores reads as a difference), the edited track by
itself is louder than −40 dBFS there (the mute row must be silent instead), and live and fresh hold the same boxes. A second track the edit does not touch must stay bit-identical
throughout. A sequence also checks that each step changes the sound; the quiet steps say why they do not.

| `differs`, and the fault reads | Means |
|---|---|
| `incremental` | the running engine ended up elsewhere than a fresh boot |
| `save-load` | the copy lost or changed something |
| `offline-worker` | the worker renders the copy differently from the worklet |
| `harness` (an error) | the edit built different boxes in the two projects |
| `unlocated` | read by hand |

## Measured

SDK 0.1.10, Chrome 159, macOS 15.6.1. 85 rows. The first two runs are the page as merged. The three before them
differ from it only in the judge (no pitch in the onset compare, the silence check on both channels); the two of them at 48 kHz have the
same detail in every row.

| rate | run | ok | not ok | errored | known finding |
|---|---|---|---|---|---|
| 48000 | 1797981406989 | 82 | 0 | 0 | 3 |
| 44100 | 1797981466047 | 82 | 0 | 0 | 3 |
| 48000 | 1797980169624 | 82 | 0 | 0 | 3 |
| 48000 | 1797980594811 | 82 | 0 | 0 | 3 |
| 44100 | 1797980230727 | 82 | 0 | 0 | 3 |

**Expected: `data-counts="82,0,0,3"` at both rates.** The three known rows are `regions-waveform-offset`,
`stretch-signalsmith-waveform-offset` and `stretch-signalsmith-marker-move`. When one of them reads `same`, the status line
names it under "no longer reproducing": the fix has landed, or the row stopped exposing the finding.

- Every copy equals its fresh project: no edit in this list was lost or changed by a save and load.
- After the jump every row equals fresh, the known ones included.
- Rows: 11 mixer, 18 effects, 4 instruments, 5 notes, 4 automation, 15 regions, 10 stretch, 3 timeline, 10 sequences of two to
  fifty edits, 5 controls.
- The controls break the comparison on purpose (an edit left out of fresh, one undone on the copy, live one quantum late, the copy
  0.01 dB louder, an edit on the bystander). A control that does not fail in its own way makes the run void.

## What is allowed to differ, and why

Each row waits a settle time after the edit and must be bit-identical from there. The frame where the two last differed is in the
row's detail (not for the rows that expect no change: the split's figure is from run 1797979530441, before it had its tolerance).

| Allowance | Rows | Cause |
|---|---|---|
| 0.05 s to 2.7 s of settling | all | ramps, voices, detectors, tails. The longest is the Reverb: 105,701 frames at 48 kHz |
| 0.5 s | time stretch rate | a slice already sounding keeps the rate it started with until the next transient (15,423 frames, transients 0.25 s apart) |
| 0.9 s after the jump, −140 dBFS | tempo | live and fresh jump away from different notes, whose releases ring past the jump |
| −100 dBFS | automation | an automated gain ramp is given a new target every quantum and never lands, so its 32-bit sum keeps the rounding of its past (−113.8 dBFS at most) |
| −140 dBFS | region split | the second half counts its read position from its own start (−150.5 dBFS) |
| −200 dBFS | all | read positions reach the same place by two different 64-bit sums (−253 dBFS at most, at 44.1 kHz) |
| onsets instead of samples | Signalsmith edits while running on | the stretcher carries its past until it restarts. Median within 256 frames, no onset over 30 ms off, pitch within half a semitone (the bursts are a semitone apart), level within 1 dB. Bit-identical after the jump |
| only after the jump is judged | tempo | live is at another song position than a project that had the tempo from the start |

## About the instrument

- `WasmEngine.ensureReady` registers the processor on the page's first context only, so the runner calls
  `audioWorklet.addModule(SdkAssets.urls().processor)` for each offline context.
- The live engine idles for 8 quanta before Play, and those frames are cut. Without them the Compressor's auto makeup, which
  seeds itself from its first block, starts elsewhere than in the offline worker, which renders a silent stretch first.
- The worker drops the compensation latency L from the start of its output and the worklet does not: `worker[i]` is compared
  with `live[i + L]`, L being the signal graph's arrival at `master-sum`.
- Worklet renders are not freed during the page's life; an engine never got ready between 120 and 150 of them. The page stops at 100,
  of which a clean run spends 93: 2 gates, 85 rows and 2 more for each of the 3 known findings to locate the fault. Three more findings can
  be located; past that a row still reads `differs`, its fault `unlocated`. A second run needs a reload. Whether the SDK or Chrome keeps them was not looked into.
- Boxes get their UUIDs from a counter, because UUID order sets the summing order.

## Not covered

- Undo and redo, edits while the transport is stopped, recording, clip launching, live MIDI input, random edit sequences.
- What the change itself sounds like (a click, a ramp): only where it ends up.
- The Crusher's `crush`: its hold counts from the device's first frame, so an inserted one cannot line up with one that was there from
  the start. The rows use `bits`. Read from the source, and seen as a lasting difference in a trial row.
- A fade-in on a sounding region (the edit falls after it), and writes through a parameter adapter, which suspend that lane's
  automation (`docs/known-sdk-limitations.md`): the rows write the boxes.
- Seen in passing and not investigated: the Compressor appears to keep its envelope and auto makeup across a Stop (read from
  `Compressor.reset()`, not measured).

Rows `src/lib/audit/liveEditParityRows.ts` and `liveEditParityRows/`, judges `src/lib/audit/liveEditParity.ts`, renders
`src/lib/audit/liveEditParityRun.ts`. Summaries: `.verify-output/live-edit-parity-summary-<run>.json`.
