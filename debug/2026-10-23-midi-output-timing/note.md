# MIDI Output Timing Audit — register & results

**Title:** MIDI Output Timing Audit — when the SDK asks a hardware MIDI output to deliver each note, on the AudioContext clock

**SDK Pin:** `@opendaw/studio-sdk@0.0.177` (installed npm package; WASM engine only)

**Upstream context:** [openDAW#356](https://github.com/andremichelle/openDAW/issues/356) "hardware
midioutput gets desynced all the time" (erratic lateness on a fast 303 pattern, Chrome 144; Andre:
"a regression, probably when implementing the WASM audio engine"), and the capture rewrite plan
[plans/capture.md](https://github.com/andremichelle/openDAW/blob/fe6910fae9e432759e24ebddbbe774db17249535/plans/capture.md)
(finding 4 and principle 1: timing must never be inferred from when the main thread observed
something; its phase 5 "closes #356 for input", and no phase names the output path).

**Posted (2026-10-23):** [Chromium 40726491 comment #16](https://issues.chromium.org/issues/40726491#comment16), the SDK-free signature of the
`getOutputTimestamp` wander this audit first saw (body: `drafts/posted-chromium-40726491-clock-drift-comment.md`).
Also posted 2026-10-23: [the comment on openDAW#356](https://github.com/andremichelle/openDAW/issues/356#issuecomment-6376276217) (body: `drafts/posted-opendaw-356-comment.md`).

**Harness:** unlisted debug demo
`midi-output-timing-audit-debug-demo.html[?arm=both|engine|page][&bpm=<n|all>][&density=32nd|8th|both][&bars=<1-8>][&repeats=<1-10>][&delay=<0-500>][&jank=none|mid|both][&jankMs=<10-500>][&transport=1|0|both][&origin=<2-8>][&bus=<substring>]`
on the dev server, Chrome on macOS, a real click on "Run audit", the IAC Driver online. The
summary JSON (`midiout-summary-<runToken>.json`) lands in `.verify-output/` via `/__verify`;
`node scripts/audit/midi-output-timing/table.ts [runToken]` prints the tables below.

**Measurement library:** `src/lib/audit/midiOutputParams.ts` (parameters, status classification),
`midiOutputPattern.ts` (the pattern, the jank schedule and labels), `midiOutputTiming.ts` (per-note and
per-repeat figures), `midiOutputVerdict.ts` (verdicts, the band table), `midiOutputArtifacts.ts`
(envelope), `midiOutputProject.ts` (the MIDI Output instrument, the `MIDIOutputBox`, the region, the
arm switch), `midiOutputCellRunner.ts` (one repeat); reused: `midiLoopback.ts`, `midiClockMap.ts`,
`midiInputCellRunner.ts` (anchor wait, frame watch).

**Design spec:** `docs/superpowers/specs/2026-10-23-midi-output-timing-design.md` (deleted in the PR
that completes this work, per repo convention; git history keeps it).

## What the SDK does (read off the installed engine and core, 2026-10-23)

1. The engine (Rust, `crates/engine/src/midi_output.rs`) times each outgoing note as its offset inside
   the quantum being rendered, in ms, plus `MIDIOutputBox.delayInMs` (schema default 10, range 0–500),
   and queues it. The worklet drains the queue every quantum into a `SharedArrayBuffer` ring
   (`MIDISender`, `timeMs | 0`) and posts a wake-up on a `MessagePort`.
2. On the main thread `MIDIReceiver` reads the ring in the port's `onmessage`, adds `outputLatency`
   (plus `compensationLatency`, from `EngineWorklet`), and `Project.receivedMIDIFromEngine` sends
   `MIDIOutput.send(data, performance.now() + relativeTimeInMs)`.
3. So the base of every output timestamp is the instant the main thread read the ring, not the
   quantum's render time. The delay between the render and the handler lands on the note as lateness,
   in one direction, and every note drained by one handler call shares one base. `delayInMs` shifts all
   notes equally and absorbs none of it.

## What a cell measures

A cell is one (arm, bpm, density, jank, transport) tuple, `repeats` times; the PAGE arm runs first in
each repeat, then the ENGINE arm, so the control and the figure share conditions.

Per repeat: the transport is reset; the output box's `id` is set for the arm (empty for the page arm,
which the engine interns to device −1 and queues nothing; the IAC output port for the engine arm);
the pattern is written as a note region at `&origin` (default bar 2); a recording is started with
NOTHING armed, which makes the engine stamp `recordingStart` (context time of the first recording
quantum's end + position) and record nothing; ONE `getOutputTimestamp` pair is read; the origin must
still be 300 ms ahead (`anchor-too-late` otherwise). The page arm then schedules every note with
`MIDIOutput.send` at the performance time its heard context time maps to; the engine arm schedules
nothing and the MIDI Output instrument plays the region. A `jank` cell blocks the main thread for
`jankMs` from the pattern's midpoint and every 500 ms until its end. The IAC input listener stamps
every receipt (`MIDIMessageEvent.timeStamp`); transport messages (Clock / Start / Stop / SongPosition)
are counted apart.

Per note: `errorMs` = the receipt stamp mapped back through the pair to the heard context clock,
minus the heard context time of the note's position, in ms. **Nothing is netted out.** The output
and compensation latency, the box delay, the quantum, the frame interval and the measured jank spans
ride on the row for attribution. Per repeat: median, the largest deviation from the median, p5–p95
width, late tail (p95 − median), missing / extra / stuck / velocity mismatches (integrity), the
transport count, the notes inside blocks and their own median.

**What the figure is, and is not.** On the IAC bus Chrome stamps a receipt with the time the sender
ASKED for (the input sweep's `loopbackDelayMs` read 0.000 on every note). So `errorMs` is "the time
the SDK computed for this note" against the correct heard time: exactly the main-thread-base error
described above. It is NOT when the message physically left; a clean row says nothing about whether
Chrome's CoreMIDI backend delivers late or jittery. "Does the hardware actually sound on time" needs a
real interface and an audio capture: a separate hardware session.

**Verdicts.** Page: `bus-true` when every repeat is clean and the median and the spread are within
1 ms; else `investigate` naming the figure, and every engine row of the tuple reads `not-judged: bus`.
Engine: `on-time` when clean, the median within half a quantum of `delayInMs` and the spread within a
quantum; `matches-known-defect` when a band in `MIDI_OUT_KNOWN_DEFECTS` (empty before the first run)
explains every repeat; else `investigate`. `?arm=engine` alone reads `not-judged: no-control`.

## Prediction (written 2026-10-23, before the matrix ran; copied from the design spec)

- PAGE arm: median 0.0 ± 0.1 ms, jitter 0, under jank unchanged (CoreMIDI delivers scheduled sends
  whatever the main thread does).
- ENGINE arm, no jank: median ≈ `delayInMs` + the ring-read hop (a few ms), `lateTailMs` of a few ms,
  `maxAbsDevMs` possibly above a quantum on a run with a GC pause; never early. With transport
  messages on, the same shape; if the handler's load matters, a wider tail than with them off.
- ENGINE arm, jank 80 ms: notes rendered during a block are stamped when the handler finally runs:
  errors up to ≈ 80 ms, several notes sharing one late base, the pattern's 107 ms step at 140 bpm 1/32
  making one or two notes per block late. `medianErrorInsideBlocksMs` ≫ `medianErrorMs`.
  [Correction after the run, the prediction kept as written: a 1/32 step at 140 bpm is 53.6 ms, not
  107, so one to two notes per 80 ms block was right for the wrong reason.]
- If the ENGINE arm reads `on-time` under jank, the mechanism above is wrong and the note says so.

## Harness check (smoke run, 2026-10-23, before the matrix)

`?repeats=1` in the user's Chrome 155 (44 100 Hz), envelope `midiout-summary-1792789473864.json`:

| arm | status | median ms | max dev ms | late tail ms | miss/extra/stuck/vel | transport msgs | heard lag ms |
|---|---|---|---|---|---|---|---|
| page | `bus-true` | 0.00 | 0.00 | 0.00 | 0/0/0/0 | 0 | 24.93 |
| engine | `on-time` | 10.19 | 0.79 | 0.46 | 0/0/0/0 | 485 | 25.40 |

The harness holds: the control reads zero, the engine arm lands on the 10 ms delay plus a 0.19 ms
hop on an idle main thread, 96 of 96 notes paired, the 24-ppq Clock counted apart. One repeat, no
jank: a harness check, not a row of the matrix.

## Harness finding before the matrix could be read: the heard-clock relation drifts within a repeat

The first matrix run (envelope `midiout-summary-1792789580116.json`, before the witness) read the engine arm
with sustained STEPS: in one repeat the last 16 notes all about +4 ms, a stretch mid-pattern about −2.5 ms,
against the one `getOutputTimestamp` pair read after the anchor. A late ring read can only make a note
later, never earlier, so a sustained early stretch cannot be the SDK's hop. The page arm cancels any drift
of the clock relation by construction (its sends and its receipts go through the same pair), the engine
arm does not (it stamps with Chrome's live `performance.now()` and `outputLatency`).

So the page gained a **drift witness**: every animation frame from the record request to the measurement it
reads `getOutputTimestamp()` and `outputLatency`; each note is read a second time against the live pair
nearest before its receipt (`errorLiveMs`), and the row carries the drift range (`pairDrift`). Measured
(`1792789992978`, 44.1 kHz, Chrome 155): the relation moved by up to **−3.26 … +2.88 ms within a repeat**
(10 s), `outputLatency` constant at 23.00 ms throughout, so the movement is in the context ↔ performance
mapping Chrome reports, not in its latency figure. Against the live pair the four engine repeats read
10.13 / 10.68 → **10.16 / 10.18** and 9.91 / 12.90 → **10.17 / 10.22**: on the 10 ms delay within 0.2 ms.

**Decision (ledgered as a ruling against the spec's one-pair rule):** the ENGINE cell is judged against the
live pair when the repeat sampled one; the PAGE cell stays on the one pair, which is what its sends were
built from (it is the bus check: a receipt must carry the time the page asked for). Both figures stay on
every row. The input alignment and combined harnesses use one pair per repeat too; their 3 ms-scale
readings carry this error, noted in "What remains".

## Results

All in the user's Chrome 155.0.8059.85 (macOS 15.6.1), 44 100 Hz, SDK 0.0.177, 2026-10-23, the IAC Driver
bus, `delayInMs` 10, origin bar 2, three bars of 1/32 notes at 140 bpm unless said otherwise. Columns: the
median per repeat against the one pair, the largest deviation from it, the late tail (p95 − median), the
inside-block median, then the LIVE-pair median per repeat and spread, the drift range, the integrity counts
(missing / extra / stuck / velocity, summed over repeats), the transport count.

### Run A — no jank, transport on and off (`1792789992978`)

| arm | transport | status | median ms (r1 / r2) | max dev | late tail | live median (r1 / r2) | live max dev | pair drift ms | miss/extra/stuck/vel | transport msgs |
|---|---|---|---|---|---|---|---|---|---|---|
| page | on | `bus-true` | −0.00 / −0.00 | 0.00 | 0.00 | 0.02 / 0.02 | 0.02 | −0.01..0.05 | 0/0/0/0 | 1 |
| engine | on | `on-time` | 10.13 / 10.68 | 2.24 | 1.07 | 10.16 / 10.18 | 2.90 | −1.52..2.88 | 0/0/0/0 | 486 |
| page | off | `bus-true` | −0.00 / −0.00 | 0.00 | 0.00 | −0.50 / 0.42 | 0.81 | −1.51..1.17 | 0/0/0/0 | 3 |
| engine | off | `investigate`* | 9.91 / 12.90 | 1.29 | 0.86 | 10.17 / 10.22 | 1.64 | −3.26..1.15 | 0/0/0/0 | 0 |

\* judged on the one pair at the time of the run (the verdict rule changed after it, see above); on the live
pair every engine repeat of this run is `on-time`.

- **On an idle main thread the SDK's hop is about 0.2 ms.** Live medians 10.16–10.22 against the 10 ms
  delay, spreads 1.6–2.9 ms (under or at a quantum, 2.90 ms at 44.1 kHz). The 24-ppq Clock plus
  Start / SongPosition (about 485 messages per repeat through the same ring and handler) changes nothing
  measurable.
- The page arm's one-pair figure is 0.00 by construction; its LIVE figure (−0.50 … 0.67) is the drift
  witness itself. The few transport messages on page rows (1–3) are the tail of the previous engine
  repeat's Stop / Clock arriving during the reset.

### Run B — jank: an 80 ms main-thread block every 500 ms from the pattern's midpoint (`1792790180843`)

| arm | transport | status | median ms (r1 / r2) | max dev | late tail | inside-block median | live median (r1 / r2) | pair drift ms | miss/extra/stuck/vel | transport msgs |
|---|---|---|---|---|---|---|---|---|---|---|
| page | on | `bus-true` | −0.00 / −0.00 | 0.00 | 0.00 | −0.00 | 0.02 / 0.02 | −0.01..0.05 | 0/0/0/0 | 3 |
| engine | on | `investigate` | 10.18 / 9.57 | 71.22 | 21.06 | 60.46 | 10.19 / 10.15 | −0.01..2.83 | 0/4/4/0 | 487 |
| page | off | `bus-true` | −0.00 / −0.00 | 0.00 | 0.00 | −0.00 | −0.46 / 0.67 | −0.46..1.39 | 0/0/0/0 | 2 |
| engine | off | `investigate` | 11.92 / 10.70 | 69.57 | 19.48 | 60.96 | 10.32 / 10.23 | −3.29..1.01 | 0/4/4/0 | 0 |

Per engine repeat (all four the same shape; six blocks of 80.0 ms measured, seven notes inside):

| transport, repeat | inside notes: min / median / max error ms | first-after notes | off-before-on |
|---|---|---|---|
| on, r1 | 25.99 / 60.46 / 81.40 | 10.10, 10.32, 9.91, 9.62, 9.98 | #77, #86 |
| on, r2 | 24.84 / 59.82 / 79.94 | 7.32, 8.27, 8.49, 7.90, 8.12 | #77, #86 |
| off, r1 | 24.75 / 60.96 / 80.88 | 12.80, 13.38, 13.21, 12.08, 12.40 | #77, #86 |
| off, r2 | 25.26 / 60.57 / 80.27 | 10.32, 11.47, 10.24, 9.83, 11.13 | #77, #86 |

- **The prediction held.** A note rendered inside a block is requested when the block ends: its error
  is the rest of the block plus the delay, 25 to 81 ms here, the maximum one block length plus the
  delay. The first note after a block is on the delay again. The page arm, under the same blocks,
  stays at 0.00: CoreMIDI delivers pre-scheduled sends whatever the main thread does.
- **New: a note whose on and off both render inside one block comes out off-before-on.** Both messages
  are drained by the same handler and stamped from the same `performance.now()` base plus their own
  in-quantum offsets; when the off's offset is the smaller, its timestamp precedes the on's, and Chrome
  sends the release before the attack. The page reads these as `stuck` (an on without a later off) plus
  `extra` (an off the pairing could not place): notes #77 and #86 in every repeat, deterministic
  because the blocks sit at fixed places in the pattern. A note whose off renders after the block
  comes out shortened by the on's lateness instead (duration error −16 to −27 ms on a 53.6 ms note).
  On a hardware synth an off-before-on is a hanging note.
- One page row carried a 6.7 s animation-frame gap (`frameGapMaxMs` 6667.98) with the window visible
  and the run unaffected (pre-scheduled sends); the cause was not found. Not an SDK finding.

### Run C — three tempi, two bars of eighths then one bar of 1/32, transport on, no jank (`1792790547367`)

Run with `&frameDriver=hidden-safe` (see "Harness notes"). Columns as in run A.

| bpm | arm | status | median ms (r1 / r2) | max dev | late tail | live median (r1 / r2) | live max dev | pair drift ms | miss/extra/stuck/vel | transport msgs |
|---|---|---|---|---|---|---|---|---|---|---|
| 90 | page | `bus-true` | −0.00 / −0.00 | 0.00 | 0.00 | 0.04 / 2.26 | 2.25 | −0.01..2.84 | 0/0/0/0 | 2 |
| 90 | engine | `on-time` | 9.99 / 10.00 | 0.93 | 0.69 | 10.03 / 10.16 | 0.83 | −0.58..0.51 | 0/0/0/0 | 486 |
| 120 | page | `bus-true` | −0.00 / −0.00 | 0.00 | 0.00 | −0.17 / 0.13 | 0.54 | −0.99..0.71 | 0/0/0/0 | 2 |
| 120 | engine | `investigate` | 11.70 / 10.06 | 6.10 | 1.72 | 10.29 / 10.15 | 4.83 | −3.19..0.58 | 0/0/0/0 | 486 |
| 140 | page | `bus-true` | −0.00 / −0.00 | 0.00 | 0.00 | −2.86 / −0.01 | 3.30 | −5.91..0.58 | 0/0/0/0 | 3 |
| 140 | engine | `on-time` | 9.95 / 9.91 | 0.89 | 0.65 | 10.06 / 10.24 | 1.09 | −0.49..0.64 | 0/0/0/0 | 485 |

- Live medians 10.03–10.29 at every tempo and both densities: the idle-thread hop is tempo-independent.
- The 120 bpm `investigate` is a live spread of 4.83 ms on repeat 1 during a −3.19 ms drift excursion: the
  live pair is read once per frame (16.7 ms), so a step in the relation between two reads lands on the
  one or two notes in between. Its one-pair median (11.70) is the same excursion read the other way. Not
  the SDK: the page arm of the 140 bpm cell saw a −5.91 ms excursion in the same run with the engine arm
  `on-time` beside it.

### SDK 0.0.179 (2026-10-29): Run A again (`1793293547491`)

The release rewrote the engine's MIDI Output wiring (a MIDI Output can be an Instrument Composite
layer; a unit's node hands its held notes over on a rebuild, or ends them when its MIDI chain
changed). Same page and recipe as Run A (`?bpm=140&density=32nd&transport=both&repeats=2&frameDriver=hidden-safe`),
Chrome 156, 44.1 kHz, the IAC bus, a real click by the user.

| arm | transport | status | median ms (r1 / r2) | max dev | late tail | live median (r1 / r2) | live max dev | pair drift ms | miss/extra/stuck/vel | transport msgs |
|---|---|---|---|---|---|---|---|---|---|---|
| page | on | `bus-true` | −0.00 / −0.00 | 0.00 | 0.00 | 0.03 / 0.02 | 0.02 | −0.00..0.05 | 0/0/0/0 | 3 |
| engine | on | `investigate` | 10.10 / 13.83 | 6.20 | 0.60 | 10.14 / 10.41 | 3.03 | −4.11..2.71 | 0/0/0/0 | 485 |
| page | off | `bus-true` | −0.00 / −0.00 | 0.00 | 0.00 | −0.05 / 0.04 | 0.52 | −0.23..0.57 | 0/0/0/0 | 3 |
| engine | off | `on-time` | 10.25 / 10.22 | 0.90 | 0.47 | 10.34 / 10.29 | 0.96 | −2.95..0.59 | 0/0/0/0 | 0 |

- **The idle-thread hop is the 0.0.177 hop.** Live medians 10.14–10.41 ms against the 10 ms delay, every
  note delivered once at its velocity, 485 transport messages per repeat as before.
- The one `investigate` (`maxAbsDevLiveMs 3.03 > 2.9` on repeat 2 of the transport-on cell) is the
  one-off this register already reads as the clock relation: it sits in the widest drift range of the
  run (−4.11..2.71 ms), its one-pair median (13.83) is the same excursion read the other way, and its
  live median stays on the delay. Run A on 0.0.177 read that cell's live spread at 2.90 ms, the limit
  itself. Not a change in the SDK.

### SDK 0.0.179 (2026-10-29): Run B again (`1793294347876`)

`…&jank=mid`, 80 ms blocks every 500 ms from the pattern's midpoint, otherwise as Run A.

| arm | transport | status | median ms (r1 / r2) | max dev | late tail | inside-block median | live median (r1 / r2) | pair drift ms | miss/extra/stuck/vel | transport msgs |
|---|---|---|---|---|---|---|---|---|---|---|
| page | on | `bus-true` | −0.00 / −0.00 | 0.00 | 0.00 | −0.00 | 0.02 / 0.02 | −0.01..0.05 | 0/0/0/0 | 2 |
| engine | on | `matches-known-defect` | 10.12 / 10.49 | 69.64 | 20.56 | 61.10 | 10.15 / 10.21 | −0.86..2.82 | 0/4/4/0 | 486 |
| page | off | `bus-true` | −0.00 / −0.00 | 0.00 | 0.00 | −0.00 | 0.00 / −3.09 | −11.81..0.56 | 0/0/0/0 | 2 |
| engine | off | `matches-known-defect` | 10.13 / 10.14 | 71.07 | 20.84 | 60.85 | 10.28 / 10.24 | −2.86..0.64 | 0/4/4/0 | 0 |

- **`midi-out-main-thread-base` as on 0.0.177, to the note.** Inside-block medians 61.10 / 60.85 ms
  (0.0.177: 60.46 / 60.96), max deviation 69.64 / 71.07 (71.22 / 69.57), late tail 20.56 / 20.84
  (21.06 / 19.48), the same four off-before-on inversions per cell (extra = stuck = 4), live medians on
  the delay between blocks. The rewritten wiring did not move the timestamp base: it is still the ring
  read on the main thread.

### SDK 0.0.179 (2026-10-29): Run C again (`1793294955242`)

`?bpm=all&density=both&repeats=2&frameDriver=hidden-safe`, transport on, no jank.

| bpm | arm | status | median ms (r1 / r2) | max dev | late tail | live median (r1 / r2) | live max dev | pair drift ms | miss/extra/stuck/vel | transport msgs |
|---|---|---|---|---|---|---|---|---|---|---|
| 90 | page | `bus-true` | −0.00 / −0.00 | 0.01 | 0.00 | 0.05 / −8.92 | 8.94 | −15.47..2.23 | 0/0/0/0 | 2 |
| 90 | engine | `on-time` | 10.11 / 10.13 | 0.65 | 0.48 | 10.16 / 10.23 | 0.84 | −0.19..0.61 | 0/0/0/0 | 485 |
| 120 | page | `bus-true` | −0.00 / −0.00 | 0.01 | 0.01 | −0.03 / 0.01 | 0.52 | −0.24..0.54 | 0/0/0/0 | 1 |
| 120 | engine | `on-time` | 10.17 / 10.25 | 0.78 | 0.46 | 10.18 / 10.25 | 0.82 | −5.87..0.56 | 0/0/0/0 | 486 |
| 140 | page | `bus-true` | −0.00 / −0.00 | 0.00 | 0.00 | 0.04 / −0.00 | 0.52 | −0.26..0.57 | 0/0/0/0 | 3 |
| 140 | engine | `on-time` | 13.49 / 10.17 | 3.33 | 0.61 | 10.34 / 10.22 | 0.97 | −4.87..0.54 | 0/0/0/0 | 486 |

- Every engine cell `on-time`, live medians 10.16–10.34 ms at every tempo and both densities (0.0.177:
  10.03–10.29, with one drift-driven `investigate` at 120 bpm). The 140 bpm one-pair median 13.49 on
  repeat 1 is a −4.87 ms drift excursion read on the one pair; the live median is 10.34. The 90 bpm page
  arm's −8.92 live figure is the drift witness itself (a −15.47 ms excursion), the page's one-pair figure
  0.00.

**Reading on 0.0.179, all three runs:** the rewritten MIDI Output wiring sends every note on the
`delayInMs` within half a quantum on an idle main thread, and the main-thread timestamp base
(`midi-out-main-thread-base`) is unchanged under jank. Nothing in this register moved.

### SDK 0.0.180 (2026-10-30): Runs A, B and C again

The release does not touch the MIDI Output device or its wiring (it reworks the capture side and adds
transport-jump reports to the engine, which do not change rendering). Same recipes, Chrome 156, 44.1 kHz
context, the IAC bus, the user's real clicks.

**Run A** (`1793397071386`, `?bpm=140&density=32nd&transport=both&repeats=2&frameDriver=hidden-safe`):

| arm | transport | status | median ms (r1 / r2) | max dev | late tail | live median (r1 / r2) | live max dev | pair drift ms | miss/extra/stuck/vel | transport msgs |
|---|---|---|---|---|---|---|---|---|---|---|
| page | on | `bus-true` | −0.00 / −0.00 | 0.00 | 0.00 | 0.02 / 0.02 | 0.02 | −0.01..0.05 | 0/0/0/0 | 2 |
| engine | on | `investigate` | 10.08 / 10.50 | 2.29 | 0.79 | 10.10 / 10.16 | 3.53 | −1.58..2.26 | 0/0/0/0 | 486 |
| page | off | `bus-true` | −0.00 / −0.00 | 0.00 | 0.00 | −0.09 / −0.12 | 5.91 | −6.17..0.45 | 0/0/0/0 | 3 |
| engine | off | `on-time` | 10.34 / 10.20 | 1.00 | 0.49 | 10.21 / 10.22 | 1.01 | −8.87..0.54 | 0/0/0/0 | 0 |

The transport-on cell's `investigate` is the same one-off as on 0.0.179 (`maxAbsDevLiveMs 3.53 > 2.9` on
repeat 2): live medians on the delay (10.10 / 10.16), the live spread no wider than that repeat's drift
range (−1.58..2.26 ms, 3.84 ms) — the clock relation (Chromium 40726491), not the SDK.

**Run B** (`1793397163901`, `…&jank=mid`): both engine cells `matches-known-defect`
(`midi-out-main-thread-base`), inside-block medians 60.38 / 60.76 ms (0.0.179: 61.10 / 60.85), max
deviation 70.73 / 70.05, late tail 20.58 / 20.15, the same four off-before-on inversions per cell (extra
= stuck = 4), live medians on the delay between blocks (10.08–10.21); page cells `bus-true`.

**Run C** (`1793397256863`, `?bpm=all&density=both&repeats=2&frameDriver=hidden-safe`): every engine cell
`on-time`, live medians 10.10–10.28 ms (0.0.179: 10.16–10.34); every page cell `bus-true`. The 140 bpm
cell's one-pair median 13.02 on repeat 1 is a −3.00 ms drift excursion read on the one pair; its live
median is 10.28.

**Reading on 0.0.180, all three runs:** unchanged from 0.0.179 to within the run-to-run spread. Every note
on the `delayInMs` within half a quantum on an idle main thread; the main-thread timestamp base under jank
as before.

### SDK 0.0.181 (2026-11-04): Runs A, B and C again — openDAW#356 fixed, the janked cell reads `on-time`

The release times hardware MIDI output on the audio clock (`389224d34`, "Hardware MIDI output keeps its
timing while the page is busy (#356)"): the worklet's ring carries each message's due time as a `Float64`
context time in ms (`quantumStartMs + offset`), `MIDIReceiver.outputClock` maps it to `performance.now()`
through one `getOutputTimestamp()` pair per ring read plus the compensation latency, and
`Project.sendMIDIFromEngine` hands that to `MIDIOutput.send`; CC messages get the device delay added like
notes. Same recipes, Chrome 156, 44.1 kHz context, the Mac's output device at 44.1 kHz, the IAC bus, real
clicks from the Playwright browser, `frameDriver=hidden-safe`.

**Run A** (`1793814002979`, `?bpm=140&density=32nd&transport=both&repeats=2&frameDriver=hidden-safe`):

| arm | transport | status | median ms (r1 / r2) | max dev | late tail | live median (r1 / r2) | live max dev | pair drift ms | miss/extra/stuck/vel | transport msgs |
|---|---|---|---|---|---|---|---|---|---|---|
| page | on | `bus-true` | −0.00 / −0.00 | 0.01 | 0.00 | 0.02 / 0.02 | 0.02 | −2.90..0.05 | 0/0/0/0 | 2 |
| engine | on | `investigate` | 9.98 / 10.63 | 20.66 | 20.49 | 10.00 / 10.00 | 13.15 | −24.12..2.43 | 0/0/0/0 | 486 |
| page | off | `bus-true` | −0.00 / −0.00 | 0.00 | 0.00 | 0.12 / −3.01 | 3.35 | −6.08..0.66 | 0/0/0/0 | 2 |
| engine | off | `on-time` | 13.23 / 13.41 | 5.79 | 2.96 | 10.02 / 10.00 | 2.89 | −9.26..0.15 | 0/0/0/0 | 0 |

The transport-on cell's `investigate` is the clock relation again (`maxAbsDevLiveMs 13.15 > 2.9` on
repeat 2): both live medians exactly on the delay (10.00 / 10.00) and the live spread inside that repeat's
pair-drift range, which this time reached −24.12 ms (0.0.180: −1.58..2.26; the register's 6 ms peak to
peak), the widest excursion this harness has recorded. The off cell's one-pair medians (13.23 / 13.41) are
the same excursion read on the one pair; its live medians sit on the delay.

**Run B** (`1793814094848`, `…&jank=mid`): **both engine cells `on-time`**. Inside-block medians 10.32 /
9.97 (transport on) and 9.82 / 12.78 (off) against 60.38 / 60.76 on 0.0.180; max deviation 0.02 / 1.06
and 0.53 / 0.53 against about 70; late tail ≤ 0.49 ms against about 20; **no off-before-on inversion**
(extra = stuck = 0 on all four repeats against 4 per cell); live medians 10.00 / 10.00 and 9.99 / 10.01;
page cells `bus-true`. A note rendered inside an 80 ms main-thread block is sent at its due time on the
audio clock, with the block invisible in the figures: the `midi-out-main-thread-base` band no longer
applies to the installed SDK.

**Run C** (`1793814184845`, `?bpm=all&density=both&repeats=2&frameDriver=hidden-safe`): every engine cell
`on-time`, live medians 9.98–10.02 ms (0.0.180: 10.10–10.28; the sub-millisecond scheduling the commit
claims: the old path truncated to whole ms); every page cell `bus-true`. The one-pair medians wobble more
than before (12.87–17.21 on some repeats, page-arm live medians down to −5.70 on a repeat 2) with pair-drift
ranges of −6.21 to −13.47 ms: Chromium 40726491's relation, read on the live pair where it does not reach
the engine cell's verdict; the page arm, judged on its one pair, stays `bus-true`.

**Run A repeated twice** (`1793814334871`, the user reporting the Playwright tab had been hidden during the
runs above; `1793814506567`, the window brought to the front and uncovered): the engine live medians
10.00 / 10.00 and 9.99 / 9.99, then 10.00 / 10.00 and 9.96 / 10.04, every page cell `bus-true`; the
transport-on engine cell `on-time` both times, the transport-off one `investigate` both times on a live
spread (5.88, then 5.37 ms) inside a pair-drift excursion (−20.53, then −16.23 ms). The excursions are not
the hidden tab: the uncovered run reached −14.66 (a page cell) and −16.23. They are also not a frame
starvation: every repeat of every run sampled the pair about 500 times in 8 s (frame interval 16.67 ms).
On 0.0.180 the same recipe read ±3 ms within a repeat; this session reads 6–24 ms. The witness is the
page's own `getOutputTimestamp()` relation, which the SDK cannot move, and the engine's notes sit on that
relation's live value in every run — so the engine schedules on what Chrome reports; whether the reported
relation or the audio clock moved is what no bus run can say (the register's "What it does not say").

**Run A in the user's Chrome** (`1793814943307`, the same recipe, a real click in the user's own Chrome
window, where every earlier session's runs were made): pair drift −1.46..2.78, −0.64..1.13 and −6.55..0.50
ms, the 0.0.180 session's figures; page cells `bus-true`, the transport-on engine cell `on-time` (live
10.00 / 10.00), the transport-off one `investigate` on the −6.55 ms excursion of its last repeat (live
9.96 / 9.99), the one-off every session has read. **The wide excursions belong to the Playwright-launched
Chrome** (a second Chrome instance on its own profile and flags), not to the SDK and not to a hidden tab;
the MIDI output rows are read in the user's Chrome from here on (root CLAUDE.md).

**Reading on 0.0.181, all three runs:** the finding of this register is fixed. Every note on the
`delayInMs` within half a quantum on an idle main thread as before, and now under jank too. The band
`midi-out-main-thread-base` is dropped from `midiOutputVerdict.ts` (the user's call: a regression must read
as a failure, not as a known defect); `MIDI_OUT_KNOWN_DEFECTS` is empty, and the test file pins the
2026-10-23 figures as `investigate` and run B's fixed figures as `on-time`.

### SDK 0.1.11 (2026-12-23) on the 44.1 kHz device: Runs A, B and C

The user's Chrome 159 through claude-in-chrome, real clicks, the tab visible at every read, the IAC bus, the Mac's output device at
44.1 kHz, `frameDriver=hidden-safe`. The page now waits for a clock pair whose `contextTime` has left 0 (`readOutputStampPair`).

- **Run A** `1798050393259`: PAGE cells `bus-true`; both engine cells `on-time` (live medians 10.00 / 10.00 and 10.09 / 10.11 ms).
- **Run B** (`jank=mid`) `1798050477198`: PAGE cells `bus-true`; both engine cells `on-time`, inside-block medians 9.97 / 10.62 and
  10.42 / 10.95 ms, live medians 10.00–10.08 ms.
- **Run C** `1798050551612`: every PAGE cell `bus-true`, every engine cell `on-time` (live medians 9.96–10.02 ms, live max deviation at most
  2.51 ms, pair drift −6.15..7.22 ms).

0 missing / extra / stuck / velocity on every row of run C. As on 0.1.10.

### SDK 0.1.10 (2026-12-22) on the 44.1 kHz device: Runs A, B and C

The user's Chrome 159 through claude-in-chrome, real clicks, a freshly started dev server, the IAC bus, the Mac's output device at
44.1 kHz (a 44 100 Hz context), `frameDriver=hidden-safe`. The tab was visible and focused at every click; the visibility log of
runs A and B holds one hidden spell each (some time between the page's load and the read after the run), run C and the repeat none.

- **Run A** `1797974707412`: both PAGE cells `bus-true`; both engine cells `on-time` (live medians 10.00 / 10.00 and 9.99 / 9.99 ms;
  live max deviation 2.80 and 0.59 ms; engine pair drift −0.77..2.27 ms).
- **Run B** (`jank=mid`) `1797974797152`: both PAGE cells `bus-true`; both engine cells `on-time`, inside-block medians 9.97 and
  9.99 ms, live medians 10.00 / 10.00 and 9.99 / 10.00 ms (engine pair drift −3.42..2.80 ms).
- **Run C** `1797974884590`: every PAGE cell `bus-true`; the 120 and 140 bpm engine cells `on-time` (live medians 10.00–10.03 ms);
  the 90 bpm engine cell **`investigate`**: live medians 10.00 / 10.01 ms, on the delay, but a live spread of 5.80 ms on repeat 2
  against a 2.90 ms quantum, with the pair drifting −6.00..0.46 ms.
- **The 90 bpm cell alone, three repeats** `1797975359487` (`?bpm=90&density=both&repeats=3`): `on-time`, live medians 10.00 / 10.10 /
  10.03 ms, live max deviation 0.78 ms, pair drift −2.54..0.43 ms. A one-off clock-relation excursion by the recipe.

0 missing / extra / stuck / velocity on every row. As on 0.1.9.

### SDK 0.1.9 (2026-12-18) on the 44.1 kHz device: Runs A, B and C

`midi_output.rs`, its wiring and `MIDIReceiver` are unchanged since 0.1.7 (read from the diff; the engine's changes are solo,
the modulator clock and the tempo map). The user's Chrome 158 through claude-in-chrome, real clicks, the tab visible, the IAC
bus, the Mac's output device at 44.1 kHz, `frameDriver=hidden-safe`.

- **Run A** `1797619465427`: both PAGE cells `bus-true`; both engine cells `on-time` (live medians 10.00 / 10.00 and 9.98 /
  10.00 ms; pair drift −1.20..2.87 ms).
- **Run B** (`jank=mid`) `1797619553834`: both PAGE cells `bus-true`; both engine cells `on-time`, inside-block medians 9.96 and
  9.97 ms (the table prints one repeat per cell; the other repeats read 7.65 and 9.41), live medians 10.00 / 10.00 and 10.00 / 10.01 ms (pair drift −6.21..2.85 ms).
- **Run C** `1797619641527`: every PAGE cell `bus-true`, every engine cell `on-time` (live medians 9.88–10.06 ms); the 120 bpm
  PAGE cell's pair drifted to −3.97 ms.

0 missing / extra / stuck / velocity on every row, no `investigate`. As on 0.1.7.

### SDK 0.1.7 (2026-12-16) on the 44.1 kHz device: Runs A, B and C

`midi_output.rs`, the audio-unit wiring and `MIDIReceiver` are unchanged between 0.1.4 and 0.1.7 (read from the tag diff; the
range's engine change is the note sequencer's pass count, openDAW#615). The user's Chrome 158 through claude-in-chrome, real
clicks, the tab visible, the IAC bus, the Mac's output device at 44.1 kHz (the page's context at 44 100 Hz),
`frameDriver=hidden-safe`.

- **Run A** `1797445821927`: both PAGE cells `bus-true`; both engine cells `on-time` (live medians 10.00 / 10.00 ms on each;
  live spread 2.36 ms transport on, 0.69 ms off; pair drift −0.25..2.91 ms).
- **Run B** (`jank=mid`) `1797445943500`: both PAGE cells `bus-true`; both engine cells `on-time`, inside-block medians 9.96 and
  9.95 ms, live medians 10.00 / 10.00 and 10.05 / 10.02 ms.
- **Run C** `1797446050917`: every PAGE cell `bus-true`, every engine cell `on-time` (live medians 9.88–10.17 ms), pair drift
  within −1.83..2.89 ms.

Reading: 0 missing / extra / stuck / velocity on every row, no `investigate`. The pair stayed within 3 ms this session, and no
transport-off cell came near the quantum as on 0.1.4's −8 to −14 ms excursions.

### SDK 0.1.4 (2026-12-14) on the 48 kHz device: Runs A, B and C

`midi_output.rs`, the audio-unit wiring and `MIDIReceiver` are unchanged between 0.1.1 and 0.1.4 (read from the tag diff); the
engine is rebuilt at opt-level "s". The user's Chrome 158 through claude-in-chrome, real clicks, the tab visible, the IAC bus,
the Mac's output device at 48 kHz (the page's `new AudioContext().sampleRate` read 48000), `frameDriver=hidden-safe`.
(The 44.1 kHz device pass was not run for 0.1.4.)

- **Run A** `1797277464451`: both PAGE cells `bus-true`; the transport-on engine cell `on-time` (live medians 10.00 / 10.00 ms);
  the transport-off engine cell **`investigate`**: live medians 9.97 / 9.97 ms on the delay, but a live spread of 3.02 ms on
  repeat 1 against a 2.67 ms quantum, with the pair drifting −13.92..0.49 ms.
- **Run B** (`jank=mid`) `1797277545736`: both PAGE cells `bus-true`; the transport-on engine cell `on-time` (inside-block
  median 13.20 ms, live medians 10.00 / 10.00 ms); the transport-off engine cell **`investigate`**: live medians 9.99 / 9.96 ms,
  live spread 2.68 ms on repeat 2 against 2.67, pair drift −8.04..0.64 ms.
- **Run C** `1797277628961`: every PAGE cell `bus-true`, every engine cell `on-time` (live medians 9.93–10.00 ms), 0 missing /
  extra / stuck / velocity.
- The transport-off cells alone, three repeats each (`?transport=0&repeats=3`): without jank `1797277767447` `on-time` (live
  medians 10.00 / 10.00 / 9.97 ms, spread 2.47 ms, drift −10.77..2.62 ms); with `jank=mid` `1797277827209` **`investigate`**
  (live medians 10.00 / 10.00 / 9.98 ms, spread 2.91 ms on repeat 3, drift −13.85..2.42 ms), then again `1797277895801`
  `on-time` (live medians 10.00 / 10.00 / 9.97 ms, spread 2.46 ms, drift −6.04..2.54 ms).

Reading: 0 missing / extra / stuck / velocity on every row, every live median within 0.07 ms of the 10 ms delay. Each
`investigate` is a live spread just past the quantum (by 0.01 to 0.35 ms) in a cell whose pair drift ran to −8 to −14 ms, the
clock relation the recipe names, and the same cell read `on-time` when repeated. The excursions were larger this session than on
0.1.1 (−3.26 ms at most), and the transport-off engine cell crossed the limit in three of its five runs. A one-off by the recipe;
not filed. As on 0.1.1.

### SDK 0.1.1 (2026-12-09) on the 48 kHz device: Runs A, B and C

The release turns the stock devices into plugins; the MIDI Output instrument is not one of them, and `midi_output.rs`, its wiring
and `MIDIReceiver` are unchanged in the range. The user's Chrome 158 through claude-in-chrome, real clicks, the tab visible, the IAC
bus, **the Mac's output device at 48 kHz** (speakers the default output; a bare `new AudioContext().sampleRate` read 48000), so a
48 000 Hz context, `frameDriver=hidden-safe`. (The 44.1 kHz device pass was not run for 0.1.1.)

- **Run A** `1796843442568`: both PAGE cells `bus-true`, both engine cells `on-time` (live medians 9.99–10.00 ms on the 10 ms
  delay), 0 missing / extra / stuck / velocity.
- **Run B** (`jank=mid`) `1796843523042`: both PAGE cells `bus-true`; the transport-on engine cell `on-time` (inside-block median
  9.96 ms); the transport-off engine cell **`investigate`**: medians 9.99 / 9.94 ms and inside-block 10.02 ms, on the delay, but
  the live spread 3.22 ms on repeat 1 against a 2.67 ms quantum, with the pair drifting −2.82..0.58 ms in the same repeat. That
  cell alone repeated three times (`1796843606399`, `?transport=0&repeats=3&jank=mid`): `on-time`, live medians 10.00 / 10.00 /
  10.01 ms, live spread 2.13 ms, pair drift −3.25..2.61 ms. A one-off clock-relation excursion, as the recipe reads one, not the SDK.
- **Run C** `1796843670299`: every PAGE cell `bus-true`, every engine cell `on-time` (live medians 9.99–10.01 ms), 0 missing /
  extra / stuck / velocity; the 90 bpm page row's live median 2.11 ms on repeat 2 sits on a 2.63 ms pair-drift excursion (judged on
  its one pair, `bus-true`).

As on 0.0.192.

### SDK 0.0.192 (2026-11-30): Runs A, B and C again

The release touches the MIDI Output device in one line: a note-on's velocity is clamped to 1…127 (was 0…255; a velocity of 0 reads
as a note-off on external gear), `midi_output.rs`; its clock and timing are untouched. Same recipes, **the user's Chrome** (Chrome
158, through claude-in-chrome, real clicks), a 44.1 kHz context, the Mac's output device at 44.1 kHz, the IAC bus,
`frameDriver=hidden-safe`, the tab visible and focused. (0.0.189 was not run on this register. A first Run A in the
Playwright-launched Chrome the same day, `1796064211635`, read one engine cell `investigate` on a live spread that tracked a
−10.9 ms pair-drift excursion, as the recipe warns of that browser; it is not the register's reading.)

**Run A** (`1796064526423`, `?bpm=140&density=32nd&transport=both&repeats=2&frameDriver=hidden-safe`):

| arm | bpm | density | transport | status | median ms (r1 / r2) | max dev | late tail | inside blocks | live median (r1 / r2) | live max dev | pair drift ms | miss/extra/stuck/vel | transport msgs |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| page | 140 | 32nd | on | `bus-true` | 0.00 / 0.00 | 0.00 | 0.00 | — | 0.02 / 0.03 | 0.02 | -0.01..0.05 | 0/0/0/0 | 5 |
| engine | 140 | 32nd | on | `on-time` | 9.98 / 7.76 | 2.24 | 2.23 | — | 10.00 / 10.00 | 2.52 | -0.00..2.85 | 0/0/0/0 | 485 |
| page | 140 | 32nd | off | `bus-true` | 0.00 / 0.00 | 0.00 | 0.00 | — | -0.07 / 0.01 | 0.71 | -0.78..0.57 | 0/0/0/0 | 3 |
| engine | 140 | 32nd | off | `on-time` | 10.42 / 10.02 | 0.54 | 0.12 | — | 9.97 / 9.96 | 0.69 | -0.85..0.53 | 0/0/0/0 | 0 |

**Run B** (`1796064606951`, `…&jank=mid`):

| arm | bpm | density | transport | status | median ms (r1 / r2) | max dev | late tail | inside blocks | live median (r1 / r2) | live max dev | pair drift ms | miss/extra/stuck/vel | transport msgs |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| page | 140 | 32nd | on | `bus-true` | 0.00 / 0.00 | 0.00 | 0.00 | -0.00 | 0.02 / 0.02 | 0.02 | -0.00..0.05 | 0/0/0/0 | 4 |
| engine | 140 | 32nd | on | `on-time` | 9.98 / 7.79 | 2.21 | 2.20 | 9.97 | 10.00 / 10.00 | 2.87 | -0.00..2.90 | 0/0/0/0 | 486 |
| page | 140 | 32nd | off | `bus-true` | 0.00 / 0.00 | 0.00 | 0.00 | -0.00 | -0.45 / -0.01 | 0.57 | -2.92..0.55 | 0/0/0/0 | 3 |
| engine | 140 | 32nd | off | `on-time` | 10.05 / 9.86 | 0.49 | 0.16 | 10.04 | 9.98 / 10.00 | 0.76 | -0.54..0.67 | 0/0/0/0 | 0 |

**Run C** (`1796064691475`, `?bpm=all&density=both&repeats=2&frameDriver=hidden-safe`):

| arm | bpm | density | transport | status | median ms (r1 / r2) | max dev | late tail | inside blocks | live median (r1 / r2) | live max dev | pair drift ms | miss/extra/stuck/vel | transport msgs |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| page | 90 | both | on | `bus-true` | 0.00 / 0.00 | 0.00 | 0.00 | — | 0.05 / -0.67 | 0.70 | -1.24..2.19 | 0/0/0/0 | 2 |
| engine | 90 | both | on | `on-time` | 9.95 / 9.97 | 0.48 | 0.07 | — | 10.00 / 10.00 | 0.52 | -0.74..0.57 | 0/0/0/0 | 485 |
| page | 120 | both | on | `bus-true` | 0.00 / -0.00 | 0.00 | 0.00 | — | -11.58 / -0.01 | 11.41 | -14.66..0.55 | 0/0/0/0 | 4 |
| engine | 120 | both | on | `on-time` | 9.98 / 10.06 | 5.86 | 5.74 | — | 10.00 / 9.99 | 0.64 | -6.06..0.59 | 0/0/0/0 | 486 |
| page | 140 | both | on | `bus-true` | 0.00 / 0.00 | 0.00 | 0.00 | — | 0.03 / 0.10 | 0.46 | -0.66..0.58 | 0/0/0/0 | 4 |
| engine | 140 | both | on | `on-time` | 10.22 / 10.04 | 0.53 | 0.10 | — | 10.02 / 9.98 | 0.59 | -6.15..0.49 | 0/0/0/0 | 486 |

**Reading on 0.0.192:** every PAGE cell `bus-true`, every engine cell `on-time` on the live pair (live medians 9.96–10.02 ms on the
10 ms delay), the janked cells too, with inside-block medians 9.97 and 10.04 ms (0.0.184: 9.98 and 10.02); 0 missing / extra / stuck /
velocity on every row. The 120 bpm page row's live median −11.58 ms on one repeat sits on a −14.66 ms pair-drift excursion; the page
cell judges against its one pair and reads `bus-true`. As on 0.0.184.

### SDK 0.0.192 on the 48 kHz device: Runs A, B and C

the Mac's output device switched to **48 kHz** (a bare `new AudioContext().sampleRate` read 48000), the user's Chrome 158 through
claude-in-chrome, real clicks, the tab visible, the IAC bus, a 48 000 Hz context. Run A `1796068017239`, Run B (`jank=mid`) `1796068098276`, Run C `1796068179666`: every
PAGE cell `bus-true`, every engine cell `on-time` on the live pair (live medians 9.94–10.10 ms), the janked cells too (inside-block
medians 10.91 and 10.24 ms), 0 missing / extra / stuck / velocity. Pair drift reached −11.25 ms on one janked repeat and −10.72 on
Run C's 140 bpm row, the clock relation the live pair removes. The first run of this register on a 48 kHz device.

### SDK 0.0.184 (2026-11-10): Runs A, B and C again

The release does not touch the MIDI Output device or its clock (`midi_output.rs` changed in a test only); it places a pulse inside a
block from the transport's anchor frame (openDAW#536), which can move a note's frame by one. Same recipes, **the user's Chrome**
(Chrome 156, through claude-in-chrome, real clicks), a 44.1 kHz context, the Mac's output device at 44.1 kHz, the IAC bus,
`frameDriver=hidden-safe`, the window uncovered.

**Run A** (`1794336333568`, `?bpm=140&density=32nd&transport=both&repeats=2&frameDriver=hidden-safe`):

| arm | bpm | density | transport | status | median ms (r1 / r2) | max dev | late tail | inside blocks | live median (r1 / r2) | live max dev | pair drift ms | miss/extra/stuck/vel | transport msgs |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| page | 140 | 32nd | on | `bus-true` | -0.00 / -0.00 | 0.00 | 0.00 | — | 0.03 / 0.02 | 0.02 | -2.90..0.05 | 0/0/0/0 | 3 |
| engine | 140 | 32nd | on | `on-time` | 9.98 / 10.50 | 2.40 | 0.87 | — | 10.00 / 10.00 | 2.59 | -1.43..1.71 | 0/0/0/0 | 485 |
| page | 140 | 32nd | off | `bus-true` | -0.00 / -0.00 | 0.00 | 0.00 | — | 0.55 / 0.19 | 3.49 | -2.94..1.23 | 0/0/0/0 | 5 |
| engine | 140 | 32nd | off | `on-time` | 10.54 / 9.24 | 1.39 | 0.58 | — | 10.00 / 10.07 | 1.72 | -1.33..1.43 | 0/0/0/0 | 0 |

**Run B** (`1794336416115`, `…&jank=mid`):

| arm | bpm | density | transport | status | median ms (r1 / r2) | max dev | late tail | inside blocks | live median (r1 / r2) | live max dev | pair drift ms | miss/extra/stuck/vel | transport msgs |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| page | 140 | 32nd | on | `bus-true` | -0.00 / -0.00 | 0.00 | 0.00 | -0.00 | 0.02 / 0.02 | 0.02 | -0.01..0.04 | 0/0/0/0 | 5 |
| engine | 140 | 32nd | on | `on-time` | 9.98 / 8.29 | 1.70 | 1.70 | 9.98 | 10.00 / 10.00 | 1.88 | -0.01..2.84 | 0/0/0/0 | 486 |
| page | 140 | 32nd | off | `bus-true` | -0.00 / -0.00 | 0.00 | 0.00 | -0.00 | 0.32 / -5.63 | 2.98 | -6.94..1.12 | 0/0/0/0 | 2 |
| engine | 140 | 32nd | off | `on-time` | 10.16 / 9.44 | 0.84 | 0.38 | 10.02 | 10.05 / 10.07 | 1.26 | -0.91..1.42 | 0/0/0/0 | 0 |

**Run C** (`1794336505235`, `?bpm=all&density=both&repeats=2&frameDriver=hidden-safe`):

| arm | bpm | density | transport | status | median ms (r1 / r2) | max dev | late tail | inside blocks | live median (r1 / r2) | live max dev | pair drift ms | miss/extra/stuck/vel | transport msgs |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| page | 90 | both | on | `bus-true` | 0.00 / -0.00 | 0.00 | 0.00 | — | 0.04 / 2.04 | 2.02 | -0.01..2.86 | 0/0/0/0 | 1 |
| engine | 90 | both | on | `on-time` | 9.96 / 12.94 | 0.73 | 0.39 | — | 10.00 / 9.99 | 0.91 | -3.68..0.73 | 0/0/0/0 | 485 |
| page | 120 | both | on | `bus-true` | -0.00 / -0.00 | 0.00 | 0.00 | — | 0.10 / 0.47 | 0.79 | -3.55..1.28 | 0/0/0/0 | 2 |
| engine | 120 | both | on | `on-time` | 12.93 / 13.53 | 1.59 | 0.32 | — | 10.20 / 10.08 | 1.78 | -4.03..0.92 | 0/0/0/0 | 486 |
| page | 140 | both | on | `bus-true` | -0.00 / -0.00 | 0.00 | 0.00 | — | 0.34 / 0.54 | 0.90 | -0.16..1.35 | 0/0/0/0 | 3 |
| engine | 140 | both | on | `on-time` | 12.68 / 13.05 | 3.66 | 0.52 | — | 9.92 / 10.06 | 1.40 | -3.59..1.04 | 0/0/0/0 | 485 |

**Reading on 0.0.184:** every PAGE cell `bus-true`, every engine cell `on-time` on the live pair (live medians 9.92–10.20 ms on the
10 ms delay), the janked cells too, with inside-block medians 9.98 and 10.02 ms (0.0.183: 9.97 and 13.37); 0 missing / extra / stuck /
velocity on every row. The engine's own-clock medians that read 12.7–13.5 ms (Run C at 120 and 140, and one repeat at 90) sit on pair
drift down to −4.0 ms, the clock relation the live pair removes, as on 0.0.183.

### SDK 0.0.183 (2026-11-09): Runs A, B and C again

The release does not touch the MIDI Output device or its clock; it counts the transport's position in frames from an anchor
(openDAW#533), which moves the pulse a note sits on at sub-frame level. Same recipes, **the user's Chrome** (Chrome 156, through
claude-in-chrome, real clicks), a 44.1 kHz context, the Mac's output device at 44.1 kHz, the IAC bus, `frameDriver=hidden-safe`, the
window uncovered.

**Run A** (`1794249788138`, `?bpm=140&density=32nd&transport=both&repeats=2&frameDriver=hidden-safe`):

| arm | bpm | density | transport | status | median ms (r1 / r2) | max dev | late tail | inside blocks | live median (r1 / r2) | live max dev | pair drift ms | miss/extra/stuck/vel | transport msgs |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| page | 140 | 32nd | on | `bus-true` | 0.00 / -0.00 | 0.00 | 0.00 | — | 0.03 / 0.02 | 0.02 | -0.00..0.05 | 0/0/0/0 | 3 |
| engine | 140 | 32nd | on | `on-time` | 9.98 / 10.41 | 1.71 | 0.77 | — | 10.00 / 10.00 | 1.51 | -2.11..0.05 | 0/0/0/0 | 485 |
| page | 140 | 32nd | off | `bus-true` | 0.00 / 0.00 | 0.00 | 0.00 | — | -3.31 / -0.08 | 3.63 | -4.53..0.75 | 0/0/0/0 | 3 |
| engine | 140 | 32nd | off | `on-time` | 9.62 / 10.36 | 1.01 | 0.43 | — | 10.05 / 10.01 | 1.89 | -1.37..1.28 | 0/0/0/0 | 0 |

**Run B** (`1794249865711`, `…&jank=mid`):

| arm | bpm | density | transport | status | median ms (r1 / r2) | max dev | late tail | inside blocks | live median (r1 / r2) | live max dev | pair drift ms | miss/extra/stuck/vel | transport msgs |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| page | 140 | 32nd | on | `bus-true` | -0.00 / -0.00 | 0.00 | 0.00 | -0.00 | 0.02 / 0.02 | 0.02 | -0.00..0.05 | 0/0/0/0 | 2 |
| engine | 140 | 32nd | on | `on-time` | 9.98 / 8.28 | 1.71 | 1.70 | 9.97 | 10.00 / 10.00 | 2.04 | -1.04..2.86 | 0/0/0/0 | 485 |
| page | 140 | 32nd | off | `bus-true` | -0.00 / -0.00 | 0.00 | 0.00 | -0.00 | -5.55 / -2.86 | 5.96 | -6.36..3.34 | 0/0/0/0 | 3 |
| engine | 140 | 32nd | off | `on-time` | 13.26 / 12.84 | 3.69 | 0.46 | 13.37 | 10.00 / 10.00 | 1.14 | -6.64..0.90 | 0/0/0/0 | 0 |

**Run C** (`1794249944019`, `?bpm=all&density=both&repeats=2&frameDriver=hidden-safe`):

| arm | bpm | density | transport | status | median ms (r1 / r2) | max dev | late tail | inside blocks | live median (r1 / r2) | live max dev | pair drift ms | miss/extra/stuck/vel | transport msgs |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| page | 90 | both | on | `bus-true` | -0.00 / -0.00 | 0.00 | 0.00 | — | 0.05 / -0.87 | 2.81 | -4.17..2.79 | 0/0/0/0 | 1 |
| engine | 90 | both | on | `on-time` | 9.96 / 10.10 | 0.94 | 0.27 | — | 10.00 / 10.14 | 1.16 | -0.50..0.86 | 0/0/0/0 | 485 |
| page | 120 | both | on | `bus-true` | -0.00 / -0.00 | 0.00 | 0.00 | — | -0.03 / 0.23 | 0.89 | -0.90..1.13 | 0/0/0/0 | 5 |
| engine | 120 | both | on | `on-time` | 9.61 / 9.64 | 0.82 | 0.41 | — | 9.94 / 10.05 | 1.13 | -3.00..1.22 | 0/0/0/0 | 486 |
| page | 140 | both | on | `bus-true` | -0.00 / -0.00 | 0.00 | 0.00 | — | -2.42 / 0.12 | 0.80 | -3.48..1.20 | 0/0/0/0 | 3 |
| engine | 140 | both | on | `on-time` | 12.61 / 15.36 | 3.46 | 0.42 | — | 10.03 / 10.04 | 1.26 | -5.87..1.35 | 0/0/0/0 | 487 |

**Reading on 0.0.183:** every PAGE cell `bus-true`, every engine cell `on-time` on the live pair (live medians 9.94–10.14 ms on the
10 ms delay), the janked cells too, with inside-block medians 9.97 and 13.37 ms (0.0.181: 9.8–12.8); 0
missing / extra / stuck / velocity on every row. The engine's own-clock medians that read 12.6–15.4 ms (Run B transport off, Run C at
140) sit on pair drift down to −5.9 / −6.6 ms, the clock relation the live pair removes, as on 0.0.181.

## Findings

1. **Confirmed, SDK: a note rendered during a main-thread block is requested late by the rest of the
   block.** Run B: 25 to 81 ms on 80 ms blocks, median ~60 ms, four repeats, both transport states; the
   first note after a block back on the delay; the page arm at 0.00 under the same blocks. The timestamp
   base is the moment the main thread read the ring (`MIDIReceiver.onmessage` → `performance.now()` in
   `Project.receivedMIDIFromEngine`). This is openDAW#356's mechanism on the output side, measured.
2. **Confirmed, SDK, new: off-before-on.** A note whose on and off both render inside one block comes
   out with the release timestamped before the attack (both drained by one read, stamped from one base
   plus their own in-quantum offsets). Two notes per repeat, the same two (#77, #86), four of four
   repeats. On a hardware synth a hanging note. A note whose off renders after the block comes out
   shortened by the on's lateness (−16 to −27 ms on a 53.6 ms note).
3. **Confirmed, SDK, benign: on an idle main thread the hop is ~0.2 ms** (live medians 10.03–10.32 against
   the 10 ms delay over 14 engine repeats, three tempi, both densities, transport on and off, spread under
   a quantum but for the drift episodes). The 24-ppq Clock and the transport messages on the same device
   change nothing measurable.
4. **Harness / Chrome: the heard-clock relation (`getOutputTimestamp`) moves by up to 6 ms within a 10 s
   repeat** on this machine (44.1 kHz, Chrome 155), `outputLatency` constant at 23.00 ms. Read against one
   pair, that drift is indistinguishable from an SDK offset of the same size; against a per-frame live pair
   it drops to the one or two notes between two reads. The engine's stamps follow the live relation. The
   input alignment and combined harnesses judge on one pair per repeat; their 3 ms-scale constant terms
   carry this. Characterised SDK-free the same day (Chromium 40726491, vendor register): the mechanism is
   the browser's, but the per-repeat frequency seen here was not reproduced without the SDK's engine.

### The band (`midiOutputVerdict.ts`, `MIDI_OUT_KNOWN_DEFECTS`)

`midi-out-main-thread-base` (the main-thread base before openDAW#356 was fixed; DROPPED from the code on 2026-11-04 after the fix measured, see that section — the description below is what it pinned), applied to a janked cell, pinned on run B's four engine repeats (the test
holds their figures, and the verdict detail names the run): median (live where sampled) within a quantum
of `delayInMs`; at least one note inside a block; the inside-block median between `delayInMs + jankMs / 4`
and `delayInMs + jankMs + 1 quantum`; `maxAbsDevMs ≤ jankMs + 1 quantum`; the spread of the notes CLEAR
of every block within two quanta (run B's first-after notes read up to 3.4 ms off), so a second defect
beside the janked notes is not swallowed; no missing note, no velocity mismatch; `stuck == extra ==
stuckInsideBlocks ≤ notesInsideBlocks` (the inversion, and only the inversion). Every bound is computed
from the row's context. A janked cell that reads `on-time` means the base is the audio clock (measured so on 0.0.181); a clean cell, a
cell with a late clear note or a stuck note outside the blocks is never swallowed (tests).

### What it does not say

- Nothing about physical delivery: the receipt stamp is the time asked for. A cable loopback into an
  audio input is the hardware session.
- Nothing about the notes right after a transport start (the region starts at bar 2 so the control can
  schedule ahead); a start-burst arm is a follow-up if the reporter's "desync" turns out to live there.
- Nothing about Chrome's CoreMIDI backend (Chromium 327611574).

### Harness notes

- **Keep the window frontmost and uncovered, or run with `&frameDriver=hidden-safe`.** On the SDK's own
  frame driver two runs lost repeats to `[the page was hidden during this repeat]`: `stop: isRecording →
  false timed out` and `record: waitForPositionSettled(0) timed out` are frame-driven waits, and Chrome
  stops frames for a covered window. Run C went through with the hidden-safe driver and no error row.
  One page row of run B carried a 6.7 s frame gap with its figures intact (its sends were pre-scheduled).
- The two pre-witness envelopes (`1792789580116`, `1792789677646`) are read with the live fields null
  (schema 1); their one-pair figures are in the first section. The smoke run is `1792789473864`.
- The page arm's transport count (1–3) is the previous engine repeat's Stop / Clock tail: those messages
  are stamped about `outputLatency + delayInMs` ahead, and the next repeat's reset and `loopback.clear()`
  follow the measurement at once, so the last of them land after the clear. Harmless, noted so it is not
  read as a leak of the arm switch (the page arm's box id is empty, and the engine queues nothing for it).

### What remains

- ~~A draft comment for openDAW#356~~ POSTED 2026-10-23 (https://github.com/andremichelle/openDAW/issues/356#issuecomment-6376276217), with runs A–C, the scope note on
  `plans/capture.md`, and the Chromium 40726491 reference: `drafts/posted-opendaw-356-comment.md`.
- ~~The `getOutputTimestamp` drift on its own page (no SDK)~~ DONE 2026-10-23, with a caveat: the mechanism is
  Chrome's (open tracker 40726491; 40693959 merged in names it) and shows SDK-free on
  `chromium-watched-issues-debug-demo.html?issue=clock-drift` (a 278-frame sawtooth every 4.5 s on a 48 kHz
  context over the 44.1 kHz device; single early steps at the device's rate), entered in the vendor register.
  NOT reproduced SDK-free: this audit's ±3 ms movement within most 10 s repeats at 44.1 kHz, with or without a
  60 % render load on the probe. The attribution of that wander to Chrome rests on the mechanism, not on a
  reproduction; a probe arm with the SDK's engine in the graph would settle it. A decision for the input
  alignment and combined harnesses (a live pair there too) remains.
- **Re-read openDAW#491's jitter sentence before anything new is posted.** #491 states a 7–10 ms jitter and
  attributes it to the MIDI recorder; it was read against one pair per repeat, and the drift measured here
  (±3 ms within a repeat) could be part of that spread. The 33 ms constant term is far larger than the
  drift and stands. If a correction is due, it goes beside the #356 comment so the two public texts agree
  on what Chrome contributes.
- A start-burst arm (an engine-only mode starting at bar 1, which the parser refuses today because the
  control cannot reach it) if the reporter's case points at the first notes after play.
- A cable-loopback hardware session for delivery time.

