# MIDI Input Alignment Audit — campaign register & results

**Title:** MIDI Input Alignment Audit — where the SDK places a recorded MIDI note against the heard beat

**SDK Pin:** `@opendaw/studio-sdk@0.0.176` (installed npm package; WASM engine only)

**Filed (2026-10-21):** [openDAW#491](https://github.com/andremichelle/openDAW/issues/491) notes
land about 33 ms after the heard beat (the combined cell's figure);
[openDAW#492](https://github.com/andremichelle/openDAW/issues/492) a release in or just after a
main-thread block is written far too short;
[openDAW#493](https://github.com/andremichelle/openDAW/issues/493) count-in pickup notes dropped
or snapped to the downbeat. Bodies as filed under `drafts/posted-openDAW-49x-*.md`.

**Closed (2026-10-30):** #491 and #492 are CLOSED by the maintainer's capture rewrite, shipped in
SDK 0.0.180 (`RecordMidi` places a key at its stamp's heard context time on the engine's
transport anchors; the release is written from its own stamp). **Re-measured here the same day:
36 of 36 rows `aligned`** (section "SDK 0.0.180 (2026-10-30)" at the end). The `midi-late` /
`midi-late-release-lost` bands describe 0.0.179 and earlier and now only catch a regression back
to that recorder. #493 stays open (2 of 6 count-in pickups kept, as before).

**Harness:** unlisted debug demo
`midi-input-alignment-audit-debug-demo.html?scenario=<name|all>&bpm=<n|all>[&repeats=<n>][&bus=<substring>][&audible=1]`
on the dev server, Chrome on macOS, a real click on "Run audit". The loopback is a virtual
MIDI bus, the macOS IAC Driver (Audio MIDI Setup → Window → Show MIDI Studio → IAC Driver →
"Device is online"); the page refuses to run without an input/output pair whose names
contain `?bus=` (default `IAC`). The summary JSON (`midiaudit-summary-<runToken>.json`,
rows with per-note detail) lands in `.verify-output/` via the dev server's `/__verify` sink;
`node scripts/audit/midi-input-alignment/table.ts [runToken]` prints the table below.

**Measurement library:** `src/lib/audit/midiInputPattern.ts` (the pattern),
`midiClockMap.ts` (performance ↔ heard context clock, the recording anchor),
`midiInputAlignment.ts` (matching, figures, verdict), `midiInputRecorded.ts` (notes off the
box graph), `midiLoopback.ts` (IAC ports, pre-scheduled sender), `midiInputCellRunner.ts`
(one repeat), `midiInputCalibration.ts` (scenarios, tolerances with their derivations).

**Design spec:** `docs/superpowers/specs/2026-10-20-midi-input-alignment-audit-design.md`
(deleted in the PR that completes this work, per repo convention; git history keeps it).

## What a cell measures

Each repeat records a Vaporisateur unit whose MIDI capture is pinned to the IAC input
(a connected keyboard stays out). The page waits for the engine's recording anchor
(`engine.recordingStart`: the first recording quantum's END time on the context clock and
the position at that instant), maps it to the performance clock through
`AudioContext.getOutputTimestamp()` (the HEARD clock: the pair names the context time of
the audio leaving the device), and schedules the pattern on the Web MIDI output with
future timestamps, each note at the performance time its heard position is reached. Two
bars of eighths, one bar of 1/32 notes, every note held for half its step, pitches
cycling over 48 so no pitch is held twice. The main thread sends nothing in real time.

Per note: `expectedPpqn` = the heard position at the note's Web MIDI receipt stamp;
`placementErrorMs` = recorded − expected, in ms at the cell's bpm. Per repeat: the median
(a constant term), the largest deviation from the median and the p5–p95 width (jitter),
duration error, missing / extra / stuck / velocity mismatches (integrity). Per cell:
`aligned` when every repeat is clean and inside every tolerance; `matches-known-defect`
when the medians fall in a band this register pinned; else `investigate` naming the
failing figure.

**Nothing is netted out of the verdict figure.** The SDK's latency term
(`sdkLatencyTermMs` = output + compensation latency, what `RecordMidi` adds to a write
position), the context's output and base latency and the display frame interval ride on
every row for attribution. A constant offset outside tolerance is `investigate` until this
register characterizes it.

**Reported, not judged:** the note scheduled ON a loop end in `loop-wrap` (`wrapAdjacent`;
the SDK knowingly writes a key pressed between the loop end and the wrap update into the
old take) and the three unanchored notes sent during the count-in in `countin-start`, each
with its own bus receipt so that "not recorded" is told apart from "never sent".

**`loopbackDelayMs` on an IAC bus reads 0.000 on every note:** Chrome stamps a
`MIDIMessageEvent` from the IAC Driver with the CoreMIDI packet time, which for a
scheduled send is the scheduled time. The column is kept for a bus that delivers with a
delay of its own; here it says that the SDK sees exactly the stamp the page scheduled.

## Prediction (written before the first sweep, 2026-10-20)

Two mechanisms read off the SDK source before any row existed:

1. **Sign and domain of the latency term.** `RecordMidi` writes `enginePosition + latency`
   with `latency = outputLatency + compensationLatency`
   (`packages/studio/core/src/capture/RecordMidi.ts`, the `latency` constant and
   `writePositionAt`). `engine.position` is the RENDERED position (the processor publishes
   the raw state position; `core-wasm/src/processor.ts`). A player hears the rendered
   position `outputLatency` later, so the heard position at a key press is
   `rendered − outputLatency`; the recorder writes `rendered + outputLatency`, twice the
   output latency past the heard beat. `RecordAudio` goes the other way: it adds the same
   latencies, plus the input latency, to the buffer head it skips, which places a sound AT
   the heard position by its arithmetic; the recording start-alignment sweep validated that
   arithmetic with a synthetic loopback, netted by the output latency (its signal never
   passes through the speakers), not with a sound and a key recorded together. The two
   recorders should therefore disagree by `2 × outputLatency` for the same performance — an
   inference until the combined cell measures it.
2. **Frame-stale position base.** The engine→main-thread position is a single-slot
   handoff (`packages/lib/std/src/sync-stream.ts`): the engine refills it right after each
   read, the main thread reads once per animation frame, so the value `RecordMidi` stamps
   with `performance.now()` is about one frame old. Notes extrapolated from it land early by
   roughly `frameInterval − quantum`.

| display refresh | predicted median error (heard reference, outputLatency 23 ms) |
|---|---|
| 60 Hz | about +32 ms (46 − (16.7 − 2.9)) |
| 120 Hz | about +40 ms (46 − (8.3 − 2.9)) |

A measured offset that tracks this table across scenarios and tempi is the finding; one
that does not is a different finding. Either way the first sweep reads `investigate`,
which is the harness working.

## Bring-up (2026-10-20)

Run `1792528897972`: `?scenario=all&bpm=all` (two repeats, six scenarios, 90 / 120 / 140 bpm,
36 rows), Chrome, 44.1 kHz context (the device's rate), display 59.7 Hz, `outputLatency`
23.0 ms, `baseLatency` 2.9 ms, compensation 0, `sdkLatencyTermMs` 23.0. Seven minutes.
Smoke run `1792528705566` before it (one cell) read the same.

| scenario | bpm | status | median ms (r1 / r2) | max dev ms | missing / no receipt / extra / stuck | frame ms | detail |
|---|---|---|---|---|---|---|---|
| nominal-start | 90 | investigate | 32.99 / 32.64 | 9.38 | 0/0/0/0 | 16.70 | placementMaxAbsDevMs 9.38 > 3 on repeat 1 |
| nominal-start | 120 | investigate | 32.82 / 33.08 | 9.37 | 0/0/0/0 | 16.69 | placementMaxAbsDevMs 9.37 > 3 on repeat 1 |
| nominal-start | 140 | investigate | 33.26 / 33.04 | 9.38 | 0/0/0/0 | 16.71 | placementMaxAbsDevMs 8.26 > 3 on repeat 1 |
| janked-start | 90 | investigate | 33.34 / 33.33 | 9.72 | 0/0/0/0 | 16.69 | placementMaxAbsDevMs 9.72 > 3 on repeat 1 |
| janked-start | 120 | investigate | 33.08 / 33.34 | 9.90 | 0/0/0/0 | 16.70 | placementMaxAbsDevMs 9.12 > 3 on repeat 1 |
| janked-start | 140 | investigate | 33.04 / 33.04 | 9.82 | 0/0/0/0 | 16.66 | placementMaxAbsDevMs 9.82 > 3 on repeat 1 |
| janked-mid | 90 | investigate | 33.33 / 33.33 | 9.72 | 0/0/0/0 | 16.74 | placementMaxAbsDevMs 9.72 > 3 on repeat 1 |
| janked-mid | 120 | investigate | 32.55 / 32.30 | 9.63 | 0/0/0/0 | 16.75 | placementMaxAbsDevMs 9.63 > 3 on repeat 1 |
| janked-mid | 140 | investigate | 33.04 / 32.59 | 9.38 | 0/0/0/0 | 16.70 | placementMaxAbsDevMs 9.38 > 3 on repeat 1 |
| countin-start | 90 | investigate | 32.64 / 32.64 | 9.72 | 0/0/0/0 | 16.79 | placementMaxAbsDevMs 8.33 > 3 on repeat 1 |
| countin-start | 120 | investigate | 32.82 / 32.82 | 9.38 | 0/0/0/0 | 16.80 | placementMaxAbsDevMs 9.38 > 3 on repeat 1 |
| countin-start | 140 | investigate | 32.15 / 33.04 | 9.38 | 0/0/0/0 | 16.78 | placementMaxAbsDevMs 9.38 > 3 on repeat 1 |
| midtimeline-start | 90 | investigate | 32.64 / 33.33 | 9.72 | 0/0/0/0 | 18.57 | placementMaxAbsDevMs 9.72 > 3 on repeat 1 |
| midtimeline-start | 120 | investigate | 32.82 / 32.29 | 9.38 | 0/0/0/0 | 16.74 | placementMaxAbsDevMs 9.38 > 3 on repeat 1 |
| midtimeline-start | 140 | investigate | 32.15 / 32.59 | 8.93 | 0/0/0/0 | 17.59 | placementMaxAbsDevMs 8.92 > 3 on repeat 1 |
| loop-wrap | 90 | investigate | 32.64 / 32.64 | 9.03 | 0/0/0/0 | 16.83 | placementMaxAbsDevMs 9.03 > 3 on repeat 1 |
| loop-wrap | 120 | investigate | 32.82 / 32.29 | 9.38 | 0/0/0/2 | 17.88 | stuck 1 on repeat 1 |
| loop-wrap | 140 | investigate | 32.59 / 32.59 | 9.38 | 0/0/0/1 | 16.97 | placementMaxAbsDevMs 9.37 > 3 on repeat 1 |

(`stuck` in the three loop-wrap rows was a harness criterion defect, fixed in the same PR:
the pattern's last 1/32 overhung the take's region end by a few pulses because the whole
take sits 33 ms late; its duration was right. The criterion now also requires the recorded
length to exceed twice the sent length.)

### What the sweep says

- **Integrity:** 48 of 48 notes on all 36 rows; no missing, extra or stuck note; no
  velocity mismatch; every receipt arrived. The recording path loses nothing, in any
  scenario, at any of the three tempi, through a 150 ms main-thread block at the start or
  in the middle, across a count-in, from a mid-timeline start, and across two loop wraps
  (three takes each, take order read from the `Take N` labels).
- **Constant term, confirmed:** the median sits at +32.2 … +33.3 ms on every row, the same
  at 90, 120 and 140 bpm, so it is a time term and not a pulse term. The prediction for
  60 Hz was +32: `2 × 23.0 (sign and domain of the latency term) − (16.7 − 2.9) (frame-stale
  base)`. One display rate cannot separate the two mechanisms; the 120 Hz arm below does.
- **Jitter, characterized:** the largest deviation from the median is 7 … 10 ms on every
  row, the p5–p95 width 3 … 11 ms (it collapses to a quantum when fewer than three of the
  48 notes take the early mode). The distribution is bimodal, not Gaussian: a main cluster
  at +32 … +35 ms and a second mode at +23 … +28 ms (between 1 and 17 of the 48 notes per
  row, the share rising with the note rate and in the scenarios where the main thread is
  busier), most of which also carry a duration error of +6 … +11 ms because only the
  note-on moved; the rest had their release clamped as well. That is the recorder's clamp: a key whose Web MIDI stamp precedes the
  last per-frame position read is placed AT that read (`Math.max(0, min(stamp, now) −
  lastPositionTime)` in `RecordMidi.writePositionAt`; SDK test "starts a key stamped
  before the last playhead update at that update"), i.e. up to a frame early. Releases
  take the same clamp the other way (duration −7 … −11 ms on a few notes per row).
- **A release during a main-thread block is lost (new finding):** `janked-mid` at 140 bpm,
  both repeats, the eighth note at the jank instant (index 12, held 107 ms, the block
  150 ms) is written at the minimum length, 30 / 36 pulses, a duration error of −93 / −91 ms.
  Its note-on landed where the others did (+34 / +25 ms). Mechanism, inferred from the
  source and consistent with the row: the release's stamp fell inside the block; after
  the block a frame ran before the release handler and read the position slot, which
  still held the quantum written right after the pre-block read; the handler then clamped
  the release to that stale read, which is where the note-on had been placed, so the
  length collapsed to the minimum. At 90 and 120 bpm the same note read 240 ± 12 pulses:
  at 90 the note (167 ms) outlasts the block, at 120 (125 ms) the release's handler ran
  before a frame did on both repeats. In the re-run it was the 120 bpm cell that collapsed
  (both repeats, −109 ms) and the 140 bpm cell that did not: whether a frame runs before
  the release handler after the block decides it. Since the re-run it is the judged figure
  `collapsed` (a recorded length at the recorder's minimum while the sent length was longer
  than twice that), kept out of the duration figures, with a band of its own for
  `janked-mid` (`midi-late-release-lost`, then named `midi-late-60hz-release-lost`, one per repeat) so the cell no longer flaps
  between verdicts. A third run (`1792531208703`, `janked-mid` only) added the 90 bpm case:
  the note outlasts the block by 17 ms and was still written at 39 pulses (−140 ms), so the
  loss is not "the release fell inside the block" but "the first frame after the block reads
  a position as old as the block, and every release until the next frame extrapolates from
  it". `collapsed` therefore means written at less than half the sent length; 120 and 140
  bpm read the band on that run, 90 read `investigate` before the criterion was widened.
  Issue draft: `drafts/TO-REVIEW-openDAW-issue-release-lost-in-block.md`.
- **Count-in notes (reported, not judged; a finding against the audio recorder):** three
  per `countin-start` repeat since the re-run — two pressed at 15 % and 35 % of the
  count-in bar and held 100 ms, one pressed at 75 % and held half a bar so it is still down
  at the downbeat. On every row (10 of 10 repeats over two runs) the two short notes are
  dropped and the held note is written at position 0 with only its post-downbeat part
  (917 … 985 pulses for 960 expected). `RecordMidi` keeps a key pressed before the take
  exists in `pendingNotes`, deletes it on release, and flushes what is still down to
  position 0 when the take is created. The audio recorder captures from before the
  count-in and keeps that head in the file behind the region's waveform offset, so a
  pickup played into a microphone survives and can be revealed by trimming the region
  start. Issue draft: `drafts/TO-REVIEW-openDAW-issue-countin-pickup-notes.md`.
  **Wrap-adjacent note** (`loop-wrap`): written into the OLD take at +8 … +16 ms on
  four of six rows and into the new take at +32 … +34 ms on the other two, as the SDK's
  `crossesLoopEnd` branch says (the re-run had all six in the old take, the five-repeat
  run three old and two new).
- **`loopbackDelayMs` is 0.000 throughout** (see "What a cell measures").

### Re-run under the band (same day)

Run `1792530368624`, the same matrix after the review fixes (the band pinned, `stuck`
corrected, the count-in notes reported, `heardLagMs` on every row), display 60.0 Hz:

| scenario | bpm | status | median ms (r1 / r2) | max dev ms | missing / no receipt / extra / stuck / collapsed | frame ms | heard lag ms | count-in rec/sent |
|---|---|---|---|---|---|---|---|---|
| nominal-start | 90 | matches-known-defect | 33.33 / 32.99 | 9.72 | 0/0/0/0/— | 16.66 | 25.34 | 0/0 |
| nominal-start | 120 | matches-known-defect | 33.07 / 33.33 | 9.37 | 0/0/0/0/— | 16.70 | 25.39 | 0/0 |
| nominal-start | 140 | matches-known-defect | 33.04 / 33.04 | 9.38 | 0/0/0/0/— | 16.66 | 25.37 | 0/0 |
| janked-start | 90 | matches-known-defect | 32.64 / 33.33 | 9.72 | 0/0/0/0/— | 16.69 | 24.87 | 0/0 |
| janked-start | 120 | matches-known-defect | 32.82 / 32.81 | 8.86 | 0/0/0/0/— | 16.69 | 24.21 | 0/0 |
| janked-start | 140 | matches-known-defect | 33.04 / 33.04 | 8.93 | 0/0/0/0/— | 16.66 | 24.59 | 0/0 |
| janked-mid | 90 | matches-known-defect | 32.64 / 32.64 | 9.03 | 0/0/0/0/— | 16.69 | 25.39 | 0/0 |
| janked-mid | 120 | investigate | 32.82 / 33.33 | 8.33 | 0/0/0/0/— | 16.67 | 25.45 | 0/0 |
| janked-mid | 140 | matches-known-defect | 33.48 / 33.04 | 9.38 | 0/0/0/0/— | 16.70 | 25.40 | 0/0 |
| countin-start | 90 | investigate | 32.64 / — | 9.03 | 0/0/0/0/— | 18.03 | 25.09 | 1/3 |
| countin-start | 120 | investigate | — / 32.81 | 8.85 | 0/0/0/0/— | 16.74 | 25.09 | 1/3 |
| countin-start | 140 | matches-known-defect | 33.03 / 33.04 | 9.38 | 0/0/0/0/— | 16.76 | 25.10 | 2/6 |
| midtimeline-start | 90 | matches-known-defect | 33.33 / 33.33 | 9.72 | 0/0/0/0/— | 16.65 | 25.24 | 0/0 |
| midtimeline-start | 120 | matches-known-defect | 32.81 / 33.33 | 9.90 | 0/0/0/0/— | 16.68 | 25.19 | 0/0 |
| midtimeline-start | 140 | matches-known-defect | 33.48 / 33.04 | 8.93 | 0/0/0/0/— | 16.68 | 25.23 | 0/0 |
| loop-wrap | 90 | matches-known-defect | 32.64 / 33.33 | 9.72 | 0/0/0/0/— | 16.70 | 25.08 | 0/0 |
| loop-wrap | 120 | matches-known-defect | 32.82 / 32.82 | 9.38 | 0/0/0/0/— | 16.69 | 25.10 | 0/0 |
| loop-wrap | 140 | matches-known-defect | 33.48 / 33.48 | 9.82 | 0/0/0/0/— | 16.67 | 25.10 | 0/0 |

(`collapsed` reads `—` in this table: the figure did not exist when the run was written.)
Rows marked `band` carry the late band's detail (then named `midi-late-60hz`, now `midi-late`, computed per row). `janked-mid/120` read `investigate`
on the collapsed release (both repeats −109 ms; at 140 bpm, where run 1 had it, both
repeats read 240 this time) — the figure that is now `collapsed` with its own band. The
two `countin-start` repeats that errored (90 r2 hung in its stop stage for the outer
deadline, 120 r1 then could not settle the position for 30 s) have the shape of a stalled
animation-frame loop, the occluded-window hazard in the root CLAUDE.md; the window was
partly covered at the time (the user's account). A partly covered window keeps
`document.visibilityState` at `visible`, so since that run every row carries
`frameGapMaxMs`, the longest gap between animation frames during the repeat, and an error
row names a stall past one second as such. The cells were re-run with the window
uncovered, run `1792531058883`:

| countin-start | 90 | matches-known-defect | 33.33 / 32.99 | 9.37 | 0/0/0/0/0 | 16.78 | 25.19 | 2/6 |
| countin-start | 120 | matches-known-defect | 33.07 / 33.33 | 8.59 | 0/0/0/0/0 | 16.64 | 25.03 | 2/6 |
| countin-start | 140 | matches-known-defect | 33.04 / 33.04 | 8.93 | 0/0/0/0/0 | 16.80 | 25.26 | 2/6 |

`heardLagMs`, the output lag the clock pair implies, measured on every row: 22.9 … 25.5 ms
against `outputLatency` 23.0 ms, so the heard clock the expectation is built on lags the
render clock by what the SDK's own term says, plus about two milliseconds.

### Against the audio recorder (inferred, not yet measured together)

The recording start-alignment sweep validated the audio recorder's placement arithmetic
with a synthetic loopback, netted by the output latency, which by that arithmetic places a
real sound at the heard position. This sweep places MIDI at the heard position + 32 ms on
the same machine. If both hold, a key and a sound produced together land about 32 ms apart
in the project at 60 Hz. The combined MIDI + audio harness
([`../2026-10-20-midi-audio-combined/note.md`](../2026-10-20-midi-audio-combined/note.md))
records the two together through the laptop's speakers and microphone; its first full run
(6 of 6 cells) read the key 31 ms BEFORE the sound with the microphone uncalibrated and
33 ms AFTER it calibrated, the audio then on its calibrated position to 0.00 ms (a
consistency check through one chain; the absolute placement needs the cable-loopback
reference that register lists). The user's decision (2026-10-20) is that no
issue goes upstream before that harness and the MIDI-effects harness have run.

### Loop-wrap, five repeats

Run `1792529433622`: `?scenario=loop-wrap&bpm=120&repeats=5`, after the `stuck` criterion fix.

| repeat | rec/sent | missing / extra / stuck | median ms | max dev ms | early-mode notes | dur max ms | takes | wrap-adjacent note |
|---|---|---|---|---|---|---|---|---|
| 1 | 48/48 | 0 / 0 / 0 | 32.82 | 10.42 | 12 | 10.94 | 3 | old take, +22.4 |
| 2 | 48/48 | 0 / 0 / 0 | 33.34 | 9.90 | 4 | 10.94 | 3 | new take, +33.9 |
| 3 | 48/48 | 0 / 0 / 0 | 32.82 | 9.38 | 10 | 13.54 | 3 | old take, +16.2 |
| 4 | 48/48 | 0 / 0 / 0 | 32.29 | 8.33 | 10 | 10.94 | 3 | old take, +13.5 |
| 5 | 48/48 | 0 / 0 / 0 | 32.82 | 8.85 | 5 | 9.90 | 3 | new take, +31.8 |

Same shape as the matrix; take order from the labels on every repeat.

### The bands this register pins

`midi-late` (any scenario) and `midi-late-release-lost` (`janked-mid`, the same plus one lost
release per repeat), since 2026-11-04 as `LEGACY_LATE_BANDS` (`src/lib/audit/midiInputAlignment.ts`;
the live list `MIDI_KNOWN_DEFECTS` is empty, see the SDK 0.0.181 section). They
are computed from each row's OWN figures, so they hold on any device or display: the median
must sit within ±5 ms of `2 × (outputLatencyMs + compensationLatencyMs) − (frameIntervalMs −
quantumMs)` (23 ms and 16.7 ms give 32.2 here; a 120 Hz display gives about 40; a 10 ms
interface at 60 Hz about 6), and the largest deviation and duration error within one frame
plus one quantum (19.6 ms here). The margin is fitted and says so: over the 92 medians in
`.verify-output/` (runs 1792528705566, 1792528897972, 1792529433622, 1792529607519,
1792530368624, 1792531058883, 1792531208703 and the one-cell checks) the measured median
sat 0 … +2.3 ms ABOVE the formula, a one-sided residual, furthest on rows with a slow frame
(18.6 ms); 5 ms is a quantum and change past that. The compensation half of the term was 0
on every row and is read from the engine, not measured. The rest is the mechanism. The
plain band is listed first, so a `janked-mid` cell that lost no release is labelled with it. A median that tracks the
formula on another machine is the same defect; one that does not is a finding, and so is a
release that changes the recorder (it reads `aligned` or `investigate`). The page's
configuration card prints what the formula yields on the machine it runs on.

### 120 Hz arm

_Closed 2026-10-21 without a 120 Hz run: the SDK's frame loop (`@opendaw/lib-dom`,
`frames.ts`) accepts no callback within 16 ms of the last accepted one, so with the display
at 120 Hz every sweep page still measured 16.7 ms between the frames the SDK saw (today's
rows: `frameIntervalMs` 16.65 … 19.04 ms), and a faster display cannot move the frame-stale
term. The arm that can is a SLOWER sync: the demos' throttled frame driver
(`?frameDriver=throttled&frameEvery=N`) ran this cell at 60, 30 and 15 Hz on 2026-10-21 —
medians +32.81, +16.67 and −16.41 ms against the formula's +32.2, +15.6 and −17.7, every cell
on the band computed from its own frame interval, the jitter collapsing as the interval grows.
Rows and reading in `debug/2026-10-21-hidden-page-recording/note.md`, "Slow frames"._

### Open items

**The hold of 2026-10-20 is lifted (2026-10-21):** the combined MIDI + audio harness ran on
2026-10-20 (`debug/2026-10-20-midi-audio-combined/note.md`, the placement draft's audio half
measured: the key 31 ms before the sound uncalibrated, 33 ms after it calibrated) and the
MIDI-effect placement audit on 2026-10-21 (`debug/2026-10-21-midi-effect-placement/note.md`:
no MIDI effect moves a note it should pass through, each note-moving device lands on its own
rule's frame, and a Pitch or an Arpeggio on the recorded unit leaves every recorded row
unchanged — 48 of 48 notes, same medians, same band). The three drafts below are brought up
to date on those two results and wait for the user's read; nothing is posted.

1. **Constant placement offset** (+32 ms at 60 Hz): characterized above, two mechanisms
   read from the source, one display rate measured; the issue draft carries the 60 Hz
   figures and the source reading, labelled as such, and the 120 Hz arm can be added to
   it before posting. The audio recorder's placement is the reference the issue points at.
   Draft: `drafts/TO-REVIEW-openDAW-issue-midi-placement-late.md`.
2. **Release lost inside a main-thread block** (`janked-mid`: 140 bpm 2 of 2 in run 1,
   120 bpm 2 of 2 in run 2, 90 bpm 1 of 2 in run 3 with the release 17 ms after the
   block): judged as `collapsed`; issue draft written.
3. **Count-in pickups** dropped or snapped to the downbeat where the audio recorder keeps
   them: issue draft written.
4. **Early-clamp jitter** (up to a frame, 1 … 17 of 48 notes per row): part of band 1's
   shape; whether it gets its own issue depends on how upstream wants the stamp handled.

### Observation: the playhead is drawn in the render domain (2026-10-20)

Raised while reading the +32 ms result: the position a player sees should ideally be the
one they are hearing. In openDAW's studio the timeline cursor is drawn straight from
`engine.position` (`packages/app/studio/src/ui/timeline/TimeAxis.tsx`, `position.subscribe(updateCursor)`,
optionally through an editor mapper), which is the RENDERED position; what leaves the
speakers is `outputLatency` behind it, 23 ms here, and the only user-facing place the studio
shows that number is the footer's latency readout. For comparison, waveform-playlist draws its playhead
at `engine.getAudibleTime()`, the engine time minus the output latency and the scheduler
look-ahead ("without the subtraction the playhead leads audio by ~100 ms with the Tone
adapter", `packages/dawcore/src/elements/daw-editor.ts`, MIT), and compensates a recording
by the same audible-latency window. SoundCraft (Rust, pre-alpha, indexed on the XERJ node as
`soundcraft` on 2026-10-20) has plug-in delay compensation but no I/O latency compensation
or MIDI recording yet, so it offers no precedent either way.

What this is and is not: a visual lead of one output latency between the cursor and the
sound, a UX observation rather than a measured defect (nothing in this register judges the
cursor). It is tied to the recorder finding through the domain question: the MIDI recorder
adds the output latency to the rendered position; a playhead in the heard domain would be
the position a key should land on with nothing added. Not filed; noted for the discussion
once the combined harness has run.

### Follow-ups (not in this harness)

- Manual keyboard page: enumeration, hot-plug while armed, a played take against the
  metronome grid.
- MIDI output timing page on the same IAC loopback, the repro for
  [openDAW#356](https://github.com/andremichelle/openDAW/issues/356).
- `janked-mid-frame`: the block inside a frame ahead of the SDK's position read (a
  different mechanism from the between-frames block measured here).
- MIDI effects in the chain: measured 2026-10-21 (`debug/2026-10-21-midi-effect-placement/note.md`
  and this sweep's `&effect=` arm): placement survives the effect unchanged, and each device
  adds exactly what its rule says to the heard path, nothing to the recorded one.
- A combined cell: a MIDI capture and an audio tape recording the same pass, judged
  against each other as well as against the grid — the direct repro of the two recorders'
  disagreement.

## SDK 0.0.180 (2026-10-30)

`midiaudit-summary-1793395479700.json`: `?scenario=all&bpm=all`, the user's real click, Chrome 156,
the IAC Driver Bus 1, a 44 100 Hz context (the output device's rate is not in the envelope and was
not recorded for this run), display 59.9 Hz, 2 repeats, no effect.
The release is the maintainer's capture rewrite, which closed #491 and #492.

| scenario | 90 bpm | 120 bpm | 140 bpm |
|---|---|---|---|
| nominal-start | aligned 0.00 / 0.00 | aligned 0.00 / 0.01 | aligned 0.00 / 0.00 |
| janked-start | aligned 0.00 / 0.00 | aligned 0.00 / 0.00 | aligned 0.01 / 0.00 |
| janked-mid | aligned 0.00 / 0.00 | aligned 0.00 / 0.00 | aligned 0.00 / 0.00 |
| countin-start | aligned 0.00 / 0.00 | aligned 0.00 / 0.00 | aligned 0.00 / 0.00 |
| midtimeline-start | aligned 0.00 / 0.00 | aligned 0.01 / 0.01 | aligned 0.00 / 0.00 |
| loop-wrap | aligned 0.00 / 0.00 | aligned 0.01 / 0.00 | aligned 0.00 / 0.00 |

Per-repeat placement medians in ms against the HEARD beat, nothing netted.

- **Placement (#491): fixed.** Every cell's medians 0.00–0.01 ms and max deviation ≤ 0.01 ms, against
  about +32 ms (the `2 × (output + compensation) − (frame − quantum)` band) on 0.0.176–0.0.179. The SDK's
  latency term still reads 23.00 ms and the heard lag 22.75–25.29 ms; the recorder no longer adds the
  one to a frame-stale position, it maps the stamp to the heard time.
- **Release in a block (#492): fixed.** `janked-start` and `janked-mid` (150 ms blocks, frame gaps
  156–169 ms): 0 collapsed, duration error 0.00 ms on every row — a release inside or just after the
  block keeps its length.
- **Loop wrap:** the note on the loop end (`wrapAdjacent`, reported not judged) is now matched in the
  new take, 0.007 ms off; the old recorder wrote it into the previous take.
- **Count-in (#493): unchanged.** 2 of 6 pickups recorded per cell, as before; the issue stays open.
- Integrity: 0 missing / no-receipt / extra / stuck / velocity mismatches on all 36 rows.

### Loop-wrap, five repeats, on 0.0.180

Run `1793396800773`: `?scenario=loop-wrap&bpm=120&repeats=5`, the user's real click, display 60.0 Hz.

| repeat | rec/sent | missing / extra / stuck | median ms | max dev ms | dur max ms | takes | wrap-adjacent note |
|---|---|---|---|---|---|---|---|
| 1 | 48/48 | 0 / 0 / 0 | −0.01 | 0.01 | 0.00 | 3 | new take, −0.001 |
| 2 | 48/48 | 0 / 0 / 0 | −0.00 | 0.01 | 0.00 | 3 | new take, −0.002 |
| 3 | 48/48 | 0 / 0 / 0 | −0.00 | 0.01 | 0.00 | 3 | new take, −0.003 |
| 4 | 48/48 | 0 / 0 / 0 | −0.00 | 0.01 | 0.00 | 3 | new take, −0.004 |
| 5 | 48/48 | 0 / 0 / 0 | −0.00 | 0.01 | 0.00 | 3 | new take, −0.002 |

Cell `aligned`. Against the 0.0.176 run above (medians about +32.8, max dev 8–10 ms, the note on the loop
end in the old take on three repeats and the new one on two, 13–34 ms late): every note on the heard
beat, and the note on the loop end in the new take on every repeat, within 0.004 ms — the recorder
holds a key heard past the loop end until the engine's wrap anchor arrives.

### Effect arm on 0.0.180

`?scenario=nominal-start&bpm=120&effect=arpeggio` (run `1793396936612`) and `&effect=pitch` (run
`1793396992258`), the user's real click, 2 repeats each:

| effect | status | rec/sent | medians ms | max dev ms | dur max ms |
|---|---|---|---|---|---|
| arpeggio | aligned | 48/48, 48/48 | 0.001 / −0.001 | 0.005 | 0.00 |
| pitch | aligned | 48/48, 48/48 | 0.004 / 0.006 | 0.005 | 0.00 |

The same reading as without an effect: the recorder takes the capture's raw note signals before the
MIDI effect chain, so an Arpeggio or a Pitch on the unit changes neither which notes are recorded nor
where. (On 0.0.176 the arm read the same as its no-effect cell too, then inside the +32 ms band.)

## SDK 0.1.11 (2026-12-23)

`midiaudit-summary-1798048189485.json`: `?scenario=all&bpm=all`, a real click from the Playwright browser, the IAC Driver Bus 1, a
44 100 Hz context, the Mac's output device at 44.1 kHz, 2 repeats, no effect. The range does not touch how a note is placed (read
from the diff; `BrowserMidiInput` gains `borrow`).

All 18 cells `aligned`, all 36 rows; nothing missing, extra, stuck or collapsed. Loop-wrap, five repeats (`1798048575124`):
`aligned`, medians 0.00.

**Effect arms, and the early repeat 1 of 0.1.10 explained: the page's clock read, not the SDK.** Both arms read `investigate` at
first, repeat 1 early by 8.33 ms (`1798048632303`, arpeggio) and 7.82 ms (`1798048653436`, pitch), repeat 2 at 0.00, on a freshly
started dev server.

- The page maps the notes through one `getOutputTimestamp()` pair read at the recording anchor. On a fresh context Chrome holds
  `contextTime` at 0 until the output latency has passed while `performanceTime` moves on, so a pair read in that window puts the heard
  clock early. Measured without the SDK, three contexts: `contextTime` 0 up to `currentTime` 29 ms, 3.5 ms at 34.8 ms, 1:1 from there.
- Every stored run of the current envelope format fits: each one off by more than 1 ms at repeat 1 read the pair at `currentTime` 15–23 ms with a heard lag of
  13.8–22.1 ms, and every run that read it at 26 ms or later (lag about 24–25 ms) is at 0.00. The error is the missing lag.
- A page left to load before the click starts its context with that click, so the anchor comes this early; that is what went with the
  long-running server on 0.1.10, whose dependencies were already loaded (inferred).
- `readOutputStampPair` (`src/lib/audit/midiClockMap.ts`) now waits for a pair with `contextTime` above 0, here and in the MIDI output
  audit. Four runs after it, loaded the same way (two per effect, the last `1798050288679`): `aligned`, 0.00 on both repeats, 48 of 48 notes.

The recorder reads its own clock when a note arrives, seconds later, and is not affected (read from the code, `BrowserContextClock.ts`).

## SDK 0.1.10 (2026-12-21)

`midiaudit-summary-1797878394151.json`: `?scenario=all&bpm=all`, a real click from the Playwright browser, the IAC Driver
Bus 1, a 44 100 Hz context, the Mac's output device at 44.1 kHz, display 58.9 Hz, 2 repeats, no effect. The range does not
touch the MIDI capture or the recorder; the engine wasm is new (it writes its state bytes after `pause` / `stop` /
`stop_recording`; `changelogs/sdk-0.1.9-to-0.1.10-changes.md`).

All 18 cells `aligned`, every repeat's median 0.00; max deviation 0.01 ms; 0 missing / no-receipt / extra / stuck /
collapsed on all 36; frame gaps 151–175 ms under the janked rows; the SDK's latency term 23.00 ms, heard lag 22.92–25.28 ms;
count-in 2 of 6 pickups per cell (#493). As on 0.1.9.

Loop-wrap, five repeats (`1797878791359`): `aligned`, medians 0.00 on all five.

**Effect arms: clean, after an early repeat 1 that went with a long-running dev server.** On `https://localhost:5173`,
served all session by one dev server process, repeat 1 of an effect arm recorded every note a whole number of pulses
early, the same number for all 48 notes, and repeat 2 read 0.00: `&effect=pitch` −5.21 ms (10 pulses) twice, then −2.08,
0.00, −2.08, −2.09 and, with the origin's studio `preferences` entry removed, −2.08 and −5.20; `&effect=arpeggio` −10.94
and −8.33 ms. No missing or extra notes. Two cells read `investigate`, the rest `aligned` inside the ±3 ms tolerance with
the same shape.

Each page loaded five seconds after the last run ended:

| served by | origin | runs | repeat 1 |
|---|---|---|---|
| 0.1.9 (a worktree on the commit before the bump), new server | `localhost:5184` | 5 pitch, 1 arpeggio | 0.00 on all |
| 0.1.10 (this checkout), second server | `localhost:5185` | 2 pitch, 2 arpeggio (`1797879455064`–`1797879549051`) | 0.00 on all |
| 0.1.9, new server, the long-used origin | `localhost:5173` | 3 pitch, 1 arpeggio (`1797881136321`–`1797881211877`) | 0.00 on all |
| 0.1.10, new server, the long-used origin | `localhost:5173` | 3 pitch, 1 arpeggio | 0.00 on all, 48 of 48 |

The last row is the reading: the same release, the same origin and its stored data, the same browser session, clean
once the dev server process was replaced. So the origin's storage does not carry the offset, and 0.1.10 alone does not.
0.1.9 was never served by the old process, so 0.1.10 together with that process (a dependency pre-bundle from before the
upgrade, say) is not ruled out; what in the old process moved the first take's notes was not found. Open: a repeat on a
freshly started server would make it an SDK reading. **Answered on 0.1.11, above: the page read its clock pair too early.**

## SDK 0.1.9 (2026-12-18)

`midiaudit-summary-1797617484931.json`: `?scenario=all&bpm=all`, a real click from the Playwright browser, the IAC Driver
Bus 1, a 44 100 Hz context, the Mac's output device at 44.1 kHz, display 59.7 Hz, 2 repeats, no effect. The range does not
touch the MIDI capture or the recorder (read from the diff; `changelogs/sdk-0.1.8-to-0.1.9-changes.md`); the engine wasm is new.

| scenario | 90 bpm | 120 bpm | 140 bpm |
|---|---|---|---|
| nominal-start | aligned 0.00 / 0.00 | aligned 0.00 / 0.00 | aligned 0.00 / 0.00 |
| janked-start | aligned 0.00 / 0.00 | aligned 0.00 / 0.00 | aligned 0.00 / 0.00 |
| janked-mid | aligned 0.00 / 0.00 | aligned 0.00 / 0.00 | aligned 0.00 / 0.00 |
| countin-start | aligned 0.00 / 0.00 | aligned 0.00 / 0.00 | aligned 0.00 / 0.00 |
| midtimeline-start | aligned 0.00 / 0.00 | aligned 0.00 / 0.00 | aligned 0.00 / 0.00 |
| loop-wrap | aligned 0.00 / 0.00 | aligned 0.00 / 0.00 | aligned 0.00 / 0.00 |

Max deviation 0.00 ms; 0 missing / no-receipt / extra / stuck / collapsed on all 36; frame gaps 165–175 ms under the
janked rows; the SDK's latency term 23.00 ms, heard lag 23.18–25.40 ms; count-in 2 of 6 pickups per cell (#493). As on 0.1.8.

Loop-wrap, five repeats (`1797617870130`): `aligned`, medians 0.00 on all five. Effect arms: `&effect=arpeggio`
(`1797617927005`) `aligned`, 0.00 / 0.01; `&effect=pitch` (`1797617947924`) `aligned`, 0.00 / 0.00; 0 missing / extra on all three.

## SDK 0.1.8 (2026-12-17)

`midiaudit-summary-1797525170202.json`: `?scenario=all&bpm=all`, a real click from the Playwright browser, the IAC Driver
Bus 1, a 44 100 Hz context, the Mac's output device at 44.1 kHz, display 59.9 Hz, 2 repeats, no effect. The range changes
the recorder: `RecordMidi` now flushes a key pressed between the engine's start report and the heard downbeat into the
first take once the downbeat is heard, where it used to drop it (`d5fe6a31d`, PR #621; `changelogs/sdk-0.1.7-to-0.1.8-changes.md`).
No scenario presses a key in that window: `countin-start`'s held note goes down at 0.75 of the count-in bar and is still
flushed by `openFirstTake`. So this run shows only that nothing else moved.

| scenario | 90 bpm | 120 bpm | 140 bpm |
|---|---|---|---|
| nominal-start | aligned 0.00 / 0.00 | aligned 0.00 / 0.00 | aligned 0.00 / 0.00 |
| janked-start | aligned 0.00 / 0.00 | aligned 0.00 / 0.00 | aligned 0.00 / 0.00 |
| janked-mid | aligned 0.00 / 0.00 | aligned 0.00 / 0.00 | aligned 0.00 / 0.00 |
| countin-start | aligned 0.00 / 0.00 | aligned 0.00 / 0.00 | aligned 0.00 / 0.00 |
| midtimeline-start | aligned 0.00 / 0.00 | aligned 0.00 / 0.00 | aligned 0.00 / 0.00 |
| loop-wrap | aligned 0.00 / 0.00 | aligned 0.00 / 0.00 | aligned 0.00 / 0.00 |

Max deviation 0.00 ms; 0 missing / no-receipt / extra / stuck / collapsed on all 36; frame gaps 164–172 ms under the
janked rows; the SDK's latency term 23.00 ms, heard lag 23.64–25.22 ms; count-in 2 of 6 pickups per cell (#493 unchanged,
open). As on 0.1.7. The loop-wrap ×5 and effect-arm rows were not run on this release (the user chose a reduced sweep
for a two-commit release).

## SDK 0.1.7 (2026-12-16)

`midiaudit-summary-1797445000076.json`: `?scenario=all&bpm=all`, a real click from the Playwright browser,
the IAC Driver Bus 1, a 44 100 Hz context, the Mac's output device at 44.1 kHz, display 58.9 Hz, 2 repeats, no
effect. The range does not touch the MIDI capture or the recorder (read from the diff; its engine change is the note
sequencer's pass count, openDAW#615, which a recording does not read).

| scenario | 90 bpm | 120 bpm | 140 bpm |
|---|---|---|---|
| nominal-start | aligned 0.00 / 0.00 | aligned 0.00 / 0.00 | aligned 0.00 / 0.00 |
| janked-start | aligned 0.00 / 0.00 | aligned 0.00 / 0.00 | aligned 0.00 / 0.00 |
| janked-mid | aligned 0.00 / 0.00 | aligned 0.00 / 0.00 | aligned 0.00 / 0.00 |
| countin-start | aligned 0.00 / 0.00 | aligned −0.00 / 0.00 | aligned 0.00 / 0.00 |
| midtimeline-start | aligned 0.00 / 0.00 | aligned 0.00 / 0.00 | aligned 0.00 / 0.00 |
| loop-wrap | aligned 0.00 / 0.00 | aligned 0.00 / 0.00 | aligned 0.00 / 0.00 |

Max deviation 0.00 ms; 0 missing / no-receipt / extra / stuck / collapsed on all 36; frame gaps 161–175 ms under the
janked rows; the SDK's latency term 23.00 ms, heard lag 23.08–25.15 ms; count-in 2 of 6 pickups per cell (#493 unchanged,
open). As on 0.1.4.

### Loop-wrap, five repeats, on 0.1.7

Run `1797445384446`: cell `aligned`, medians 0.00 on all five repeats, max deviation 0.00 ms, 0 missing / extra / stuck.

### Effect arm on 0.1.7

`&effect=arpeggio` (run `1797445438551`): `aligned`, −0.00 / 0.00, 0 missing / extra. `&effect=pitch` (run
`1797445456634`): `aligned`, 0.00 / 0.00, 0 missing / extra.

## SDK 0.1.4 (2026-12-14)

`midiaudit-summary-1797272272056.json`: `?scenario=all&bpm=all`, a real click from the Playwright browser,
Chrome 158, the IAC Driver Bus 1, a 44 100 Hz context, the Mac's output device at 44.1 kHz, display
60.0 Hz, 2 repeats, no effect. The range does not touch the MIDI capture or the recorder (read from the diff).

| scenario | 90 bpm | 120 bpm | 140 bpm |
|---|---|---|---|
| nominal-start | aligned −0.00 / −0.00 | aligned −0.00 / −0.00 | aligned −0.00 / −0.00 |
| janked-start | aligned −0.00 / −0.00 | aligned −0.00 / −0.00 | aligned −0.00 / −0.00 |
| janked-mid | aligned −0.00 / −0.00 | aligned −0.00 / −0.00 | aligned −0.00 / −0.00 |
| countin-start | aligned −0.00 / −0.00 | aligned −0.00 / −0.00 | aligned −0.00 / −0.00 |
| midtimeline-start | aligned −0.00 / −0.00 | aligned −0.00 / −0.00 | aligned −0.00 / −0.00 |
| loop-wrap | aligned −0.00 / −0.00 | aligned −0.00 / −0.00 | aligned −0.00 / −0.00 |

Max deviation 0.00 ms; 0 missing / no-receipt / extra / stuck / collapsed on all 36; frame gaps 164–175 ms under the
janked rows; the SDK's latency term 23.00 ms, heard lag 23.88–25.19 ms; count-in 2 of 6 pickups per cell (#493 unchanged,
open). As on 0.1.1.

### Loop-wrap, five repeats, on 0.1.4

Run `1797272735994`: cell `aligned`, medians 0.00 on all five repeats, max deviation 0.00 ms, 0 missing / extra / stuck.

### Effect arm on 0.1.4

`&effect=pitch` (run `1797272714069`): `aligned`, −0.00 / −0.00, 0 missing / extra. `&effect=arpeggio`: run `1797272802718`
`aligned`, −0.00 / 0.00, 0 missing / extra. An earlier arpeggio run (`1797272696640`) read `investigate`, 48 extra notes on
repeat 1: it started right after the harness navigated away from a loop-wrap run in progress, whose notes were still
scheduled on the IAC bus. The run on a page loaded five seconds after read clean; not an SDK reading.

## SDK 0.1.1 (2026-12-09)

`midiaudit-summary-1796842089669.json`: `?scenario=all&bpm=all`, a real click from the Playwright browser,
Chrome 158, the IAC Driver Bus 1, a 44 100 Hz context, the Mac's output device at 44.1 kHz, display
59.9 Hz, 2 repeats, no effect. The release turns the stock devices into plugins (the Vaporisateur the
recorded unit plays is one now) and has the SDK serve its own runtime files; the capture path and the
recorder are untouched apart from debug logs in `RecordingSession`.

| scenario | 90 bpm | 120 bpm | 140 bpm |
|---|---|---|---|
| nominal-start | aligned −0.00 / −0.00 | aligned −0.00 / −0.00 | aligned −0.00 / −0.00 |
| janked-start | aligned −0.00 / −0.00 | aligned −0.00 / −0.00 | aligned −0.00 / −0.00 |
| janked-mid | aligned −0.00 / −0.00 | aligned −0.00 / 0.00 | aligned −0.00 / −0.00 |
| countin-start | aligned −0.00 / −0.00 | aligned −0.00 / 0.00 | aligned −0.00 / −0.00 |
| midtimeline-start | aligned −0.00 / −0.00 | aligned 0.00 / −0.00 | aligned −0.00 / −0.00 |
| loop-wrap | aligned −0.00 / −0.00 | aligned −0.00 / 0.00 | aligned −0.00 / −0.00 |

Per-repeat placement medians in ms against the HEARD beat, nothing netted. Max deviation 0.00 ms; 0 missing /
no-receipt / extra / stuck / collapsed on all 36; frame gaps 157–175 ms under the janked rows; the SDK's latency
term 23.00 ms (24.00 on 0.0.192: Chrome's reported output latency this session, which the heard lag, 23.17–25.17 ms,
tracks), count-in 2 of 6 pickups per cell (#493 unchanged, open). The 0.0.192 reading to the hundredth.

### Loop-wrap, five repeats, on 0.1.1

Run `1796842474949`: `?scenario=loop-wrap&bpm=120&repeats=5`, the same browser and click. Cell `aligned`, medians
0.00 on all five repeats, max deviation 0.00 ms, 0 missing / extra / stuck. As on 0.0.192.

### Effect arm on 0.1.1

`?scenario=nominal-start&bpm=120&effect=arpeggio` (run `1796842530082`) and `&effect=pitch` (run
`1796842550177`), 2 repeats each: both `aligned`, medians 0.00 / 0.01 (arpeggio) and −0.00 / 0.00 (pitch), max
deviation 0.00 ms, 0 missing. As on 0.0.192; the two effects are plugin devices now, written through their fields
by name.

### SDK 0.1.1 on the 48 kHz device

The Mac's output device at **48 kHz**, the user's Chrome 158 through claude-in-chrome, a real click, the tab visible, the IAC bus,
a 48 000 Hz context: `midiaudit-summary-1796846862563.json`, `?scenario=all&bpm=all`, **36 of 36 `aligned`**, every median 0.00 ms,
max deviation 0.00 ms, 0 missing / no-receipt / extra / stuck / collapsed, count-in 2 of 6 per cell (#493), heard lag 23.96–24.47
ms. The page measured the display at 30.0 Hz on this run (the browser's own frame rate for the window, 60 Hz on the Playwright
runs); no figure moved with it. As 0.0.192 on the 48 kHz device.

## SDK 0.0.192 (2026-11-30)

`midiaudit-summary-1796062955862.json`: `?scenario=all&bpm=all`, a real click from the Playwright browser,
Chrome 158, the IAC Driver Bus 1, a 44 100 Hz context, the Mac's output device at 44.1 kHz, display
58.9 Hz, 2 repeats, no effect. The range touches the MIDI path in two places this sweep does not read: a
note-on's velocity is clamped to 1…127 on MIDI output and in MIDI file export, and repeated notes (a note's
own repeat box) play every part once whatever the block size; the capture path and the recorder are
untouched. (0.0.189 was not run on this register.)

| scenario | 90 bpm | 120 bpm | 140 bpm |
|---|---|---|---|
| nominal-start | aligned 0.00 / −0.00 | aligned 0.00 / −0.00 | aligned −0.00 / −0.00 |
| janked-start | aligned −0.00 / −0.00 | aligned −0.00 / −0.00 | aligned −0.00 / −0.00 |
| janked-mid | aligned 0.00 / −0.00 | aligned −0.00 / −0.00 | aligned −0.00 / −0.00 |
| countin-start | aligned 0.00 / −0.00 | aligned −0.00 / 0.00 | aligned −0.00 / −0.00 |
| midtimeline-start | aligned −0.00 / 0.00 | aligned −0.00 / 0.00 | aligned −0.00 / −0.00 |
| loop-wrap | aligned −0.00 / −0.00 | aligned −0.00 / −0.00 | aligned −0.00 / 0.00 |

Per-repeat placement medians in ms against the HEARD beat, nothing netted. Max deviation 0.01 ms; 0 missing /
no-receipt / extra / stuck / collapsed on all 36; frame gaps 165–175 ms under the janked rows; the SDK's latency
term 24.00 ms, heard lag 24.06–25.21 ms; count-in 2 of 6 pickups per cell (#493 unchanged, open). The 0.0.184
reading to the hundredth.

### Loop-wrap, five repeats, on 0.0.192

Run `1796063347451`: `?scenario=loop-wrap&bpm=120&repeats=5`, the same browser and click. Cell `aligned`, medians
0.00 on all five repeats, max deviation 0.00 ms, 0 missing / extra / stuck. As on 0.0.184.

### Effect arm on 0.0.192

`?scenario=nominal-start&bpm=120&effect=arpeggio` (run `1796063405784`) and `&effect=pitch` (run
`1796063423252`), 2 repeats each: both `aligned`, medians 0.00 / 0.01 (arpeggio) and 0.00 / 0.00 (pitch), max
deviation 0.00 ms, 0 missing. As on 0.0.184.

### SDK 0.0.192 on the 48 kHz device

the Mac's output device switched to **48 kHz** (a bare `new AudioContext().sampleRate` read 48000), the user's Chrome 158 through
claude-in-chrome, real clicks, the tab visible, the IAC bus, so the context ran at 48 000 Hz: `midiaudit-summary-1796067620962.json`, `?scenario=all&bpm=all`, **36 of 36
`aligned`**, every median 0.00 ms, max deviation 0.01 ms, 0 missing / no-receipt / extra / stuck / collapsed, count-in 2 of 6 per
cell (#493), heard lag 22.48–24.56 ms. The first run of this register on a 48 kHz device: the same reading as on 44.1 kHz.

## SDK 0.0.184 (2026-11-10)

`midiaudit-summary-1794335107196.json`: `?scenario=all&bpm=all`, a real click from the Playwright browser,
Chrome 157, the IAC Driver Bus 1, a 44 100 Hz context, the Mac's output device at 44.1 kHz, display
59.9 Hz, 2 repeats, no effect. The release places a pulse inside a block from the transport's anchor frame
(openDAW#536: the metronome, audio regions and the note sequencer), which moves where a note PLAYS by at most
a frame; the capture path and the recorder are untouched.

| scenario | 90 bpm | 120 bpm | 140 bpm |
|---|---|---|---|
| nominal-start | aligned 0.00 / 0.00 | aligned 0.00 / 0.00 | aligned 0.00 / 0.00 |
| janked-start | aligned 0.00 / 0.00 | aligned −0.00 / 0.00 | aligned 0.00 / 0.00 |
| janked-mid | aligned 0.00 / 0.00 | aligned 0.00 / 0.00 | aligned 0.00 / 0.00 |
| countin-start | aligned 0.00 / 0.00 | aligned 0.00 / 0.00 | aligned 0.00 / 0.00 |
| midtimeline-start | aligned 0.00 / 0.00 | aligned 0.00 / 0.00 | aligned 0.00 / 0.00 |
| loop-wrap | aligned 0.00 / 0.00 | aligned 0.00 / 0.00 | aligned 0.00 / 0.00 |

Per-repeat placement medians in ms against the HEARD beat, nothing netted. Max deviation 0.005 ms on
every row; 0 missing / no-receipt / extra / stuck / collapsed on all 36; duration error 0.00 ms under the
150 ms blocks (frame gaps 158–168 ms); the SDK's latency term 23.00 ms, heard lag 22.49–25.27 ms; count-in
2 of 6 pickups per cell (#493 unchanged, open); one wrap-adjacent note on every `loop-wrap` row. The 0.0.183
reading to the hundredth.

### Loop-wrap, five repeats, on 0.0.184

Run `1794335497099`: `?scenario=loop-wrap&bpm=120&repeats=5`, the same browser and click.

| repeat | rec/sent | missing / extra / stuck | median ms | max dev ms | dur max ms | takes |
|---|---|---|---|---|---|---|
| 1 | 48/48 | 0 / 0 / 0 | 0.002 | 0.000 | 0.00 | 3 |
| 2 | 48/48 | 0 / 0 / 0 | 0.003 | 0.000 | 0.00 | 3 |
| 3 | 48/48 | 0 / 0 / 0 | 0.001 | 0.005 | 0.00 | 3 |
| 4 | 48/48 | 0 / 0 / 0 | 0.002 | 0.005 | 0.00 | 3 |
| 5 | 48/48 | 0 / 0 / 0 | 0.003 | 0.000 | 0.00 | 3 |

Cell `aligned`, as on 0.0.183.

### Effect arm on 0.0.184

`?scenario=nominal-start&bpm=120&effect=arpeggio` (run `1794335559027`) and `&effect=pitch` (run
`1794335579414`), 2 repeats each:

| effect | status | rec/sent | medians ms | max dev ms | dur max ms |
|---|---|---|---|---|---|
| arpeggio | aligned | 48/48, 48/48 | 0.003 / 0.005 | 0.005 | 0.00 |
| pitch | aligned | 48/48, 48/48 | 0.003 / 0.003 | 0.005 | 0.00 |

As on 0.0.183.

## SDK 0.0.183 (2026-11-09)

`midiaudit-summary-1794249280926.json`: `?scenario=all&bpm=all`, a real click from the Playwright browser,
Chrome 156, the IAC Driver Bus 1, a 44 100 Hz context, the Mac's output device at 44.1 kHz, display
59.7 Hz, 2 repeats, no effect. The release counts the transport's position in frames from an anchor
(openDAW#533: set on a seek, a loop wrap, a marker jump, a bpm change) instead of adding pulses per quantum,
so the pulse a heard time maps to moves at sub-frame level; the `loop-wrap` and `countin-start` rows ride
that path. The capture path itself is untouched.

| scenario | 90 bpm | 120 bpm | 140 bpm |
|---|---|---|---|
| nominal-start | aligned 0.00 / 0.00 | aligned 0.00 / 0.00 | aligned 0.00 / 0.00 |
| janked-start | aligned 0.00 / 0.00 | aligned 0.00 / 0.00 | aligned 0.00 / 0.00 |
| janked-mid | aligned 0.00 / 0.00 | aligned 0.00 / 0.00 | aligned 0.00 / 0.00 |
| countin-start | aligned 0.00 / 0.00 | aligned 0.00 / 0.00 | aligned 0.00 / 0.00 |
| midtimeline-start | aligned 0.00 / 0.00 | aligned 0.00 / 0.00 | aligned 0.00 / 0.00 |
| loop-wrap | aligned 0.00 / 0.00 | aligned −0.00 / 0.00 | aligned 0.00 / 0.00 |

Per-repeat placement medians in ms against the HEARD beat, nothing netted. Max deviation 0.005 ms on
every row; 0 missing / no-receipt / extra / stuck / collapsed on all 36; duration error 0.00 ms under the
150 ms blocks (frame gaps 153–170 ms); the SDK's latency term 23.00 ms, heard lag 22.52–25.22 ms; count-in
2 of 6 pickups per cell (#493 unchanged, open); one wrap-adjacent note on every `loop-wrap` row. The 0.0.181
reading to the hundredth.

### Loop-wrap, five repeats, on 0.0.183

Run `1794249670312`: `?scenario=loop-wrap&bpm=120&repeats=5`, the same browser and click.

| repeat | rec/sent | missing / extra / stuck | median ms | max dev ms | dur max ms | takes |
|---|---|---|---|---|---|---|
| 1 | 48/48 | 0 / 0 / 0 | 0.001 | 0.005 | 0.00 | 3 |
| 2 | 48/48 | 0 / 0 / 0 | −0.000 | 0.005 | 0.00 | 3 |
| 3 | 48/48 | 0 / 0 / 0 | −0.001 | 0.005 | 0.00 | 3 |
| 4 | 48/48 | 0 / 0 / 0 | 0.004 | 0.005 | 0.00 | 3 |
| 5 | 48/48 | 0 / 0 / 0 | −0.000 | 0.005 | 0.00 | 3 |

Cell `aligned`, as on 0.0.181: the anchored transport moves no wrap's take.

### Effect arm on 0.0.183

`?scenario=nominal-start&bpm=120&effect=arpeggio` (run `1794249729332`) and `&effect=pitch` (run
`1794249750215`), 2 repeats each:

| effect | status | rec/sent | medians ms | max dev ms | dur max ms |
|---|---|---|---|---|---|
| arpeggio | aligned | 48/48, 48/48 | 0.001 / −0.002 | 0.005 | 0.00 |
| pitch | aligned | 48/48, 48/48 | 0.002 / 0.004 | 0.005 | 0.00 |

As on 0.0.181: the recorder takes the capture's raw note signals before the chain, so the Arpeggio's new
transport-start/stop release does not reach it.

## SDK 0.0.181 (2026-11-04)

`midiaudit-summary-1793813468891.json`: `?scenario=all&bpm=all`, a real click from the Playwright browser,
Chrome 156, the IAC Driver Bus 1, a 44 100 Hz context, the Mac's output device at 44.1 kHz, display
59.9 Hz, 2 repeats, no effect. The release does not touch the MIDI capture path (it times hardware MIDI
OUTPUT on the audio clock, openDAW#356, the output-timing register's finding; and a MIDI effect leaving a
chain now ends its notes, which the recorder, reading the capture's raw signals before the chain, never
sees).

| scenario | 90 bpm | 120 bpm | 140 bpm |
|---|---|---|---|
| nominal-start | aligned −0.00 / 0.00 | aligned 0.00 / −0.00 | aligned −0.00 / −0.00 |
| janked-start | aligned −0.00 / −0.00 | aligned 0.00 / −0.00 | aligned −0.00 / −0.00 |
| janked-mid | aligned −0.00 / 0.00 | aligned −0.00 / −0.00 | aligned −0.00 / −0.00 |
| countin-start | aligned −0.00 / 0.00 | aligned −0.00 / 0.00 | aligned −0.00 / −0.00 |
| midtimeline-start | aligned −0.00 / −0.00 | aligned −0.00 / 0.00 | aligned −0.00 / −0.00 |
| loop-wrap | aligned −0.00 / −0.00 | aligned −0.00 / −0.00 | aligned −0.00 / −0.00 |

Per-repeat placement medians in ms against the HEARD beat, nothing netted. Max deviation ≤ 0.01 ms on
every row; 0 missing / no-receipt / extra / stuck / collapsed on all 36; duration error 0.00 ms under the
150 ms blocks (frame gaps 151–174 ms); the SDK's latency term 23.00 ms, heard lag 22.53–25.32 ms; count-in
2 of 6 pickups per cell (#493 unchanged, open); the note on the loop end in the new take on every
`loop-wrap` row, within 0.004 ms. The 0.0.180 reading to the hundredth.

### Loop-wrap, five repeats, on 0.0.181

Run `1793813862700`: `?scenario=loop-wrap&bpm=120&repeats=5`, the same browser and click.

| repeat | rec/sent | missing / extra / stuck | median ms | max dev ms | dur max ms | takes | wrap-adjacent note |
|---|---|---|---|---|---|---|---|
| 1 | 48/48 | 0 / 0 / 0 | −0.01 | 0.01 | 0.00 | 3 | new take, −0.006 |
| 2 | 48/48 | 0 / 0 / 0 | −0.00 | 0.01 | 0.00 | 3 | new take, −0.007 |
| 3 | 48/48 | 0 / 0 / 0 | −0.00 | 0.01 | 0.00 | 3 | new take, −0.000 |
| 4 | 48/48 | 0 / 0 / 0 | −0.00 | 0.00 | 0.00 | 3 | new take, −0.003 |
| 5 | 48/48 | 0 / 0 / 0 | −0.00 | 0.01 | 0.00 | 3 | new take, +0.001 |

Cell `aligned`, as on 0.0.180.

### Effect arm on 0.0.181

`?scenario=nominal-start&bpm=120&effect=arpeggio` (run `1793813935003`) and `&effect=pitch` (run
`1793813963371`), 2 repeats each:

| effect | status | rec/sent | medians ms | max dev ms | dur max ms |
|---|---|---|---|---|---|
| arpeggio | aligned | 48/48, 48/48 | −0.002 / −0.001 | 0.005 | 0.00 |
| pitch | aligned | 48/48, 48/48 | 0.007 / 0.006 | 0.005 | 0.00 |

As on 0.0.180: the recorder takes the capture's raw note signals before the chain; the release's
`release_all` on a leaving effect does not reach it.

**The bands retired from the live verdict (2026-11-04).** `MIDI_KNOWN_DEFECTS` is empty: a cell off the
tolerances reads `investigate`, a regression to the old recorder included (the user's rule, applied to
the MIDI output audit the same day). The two bands (`midi-late`, `midi-late-release-lost`) live on as
`LEGACY_LATE_BANDS` in `midiInputAlignment.ts`, exercised by the tests that pin their shape and formula.
