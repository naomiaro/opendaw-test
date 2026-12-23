# Combined MIDI + Audio Audit — how far apart a player's two parts land

**Title:** Combined MIDI + Audio Audit — a key on the IAC bus and a click out of the speakers at the same heard instant, recorded by the SDK's MIDI capture and a microphone Tape

**SDK Pin:** `@opendaw/studio-sdk@0.0.176` (installed npm package; WASM engine only)

**SDK 0.0.180 (2026-10-30):** the MIDI side's +33 ms (openDAW#491) is closed by the capture rewrite;
the MIDI recorder now places a key at its stamp's heard context time. **Re-measured the same day:
calibrated, key and sound land together (0.00 ms apart, each on the beat)** — section "SDK 0.0.180
(2026-10-30)" at the end. The page needs no guard against a stored round trip: it sets the Tape's
own `inputLatency`, which wins over one.

**Harness:** unlisted debug demo
`midi-audio-combined-audit-debug-demo.html?scenario=<nominal-start|countin-start|janked-mid|all>&bpm=<n>[&repeats=<n>][&state=<default|calibrated|both>][&bus=<substring>][&input=<substring>][&output=<substring>][&audible=1]`
on the dev server, Chrome on macOS, a real click on "Run audit" (microphone permission, MIDI
access, the AudioContext resume). Devices: the laptop's built-in microphone and speakers by
default; `?input=` / `?output=` pick others by label, so an audio interface is a parameter.
The IAC Driver online (as for the MIDI sweep). Keep the room quiet and the Chrome window
uncovered. Summary JSON (`combined-summary-<runToken>.json`) lands in `.verify-output/`;
`node scripts/audit/midi-audio-combined/table.ts [runToken]` prints the table.

**Measurement library:** `src/lib/audit/combinedClicks.ts` (click times, the input-latency
state), `combinedCalibration.ts` (the speaker-to-microphone round trip), `combinedAudio.ts`
(click placement, eighth-anchored matching, the pairs), `combinedVerdict.ts`,
`combinedArtifacts.ts`, `combinedCellRunner.ts` (one repeat); on top of the MIDI sweep's
`midiInput*.ts`, `midiClockMap.ts`, `midiLoopback.ts` and the audio harness's `bandSplit`
and `detectOnsets`.

**The MIDI side's register:** [`../2026-10-20-midi-input-alignment/note.md`](../2026-10-20-midi-input-alignment/note.md).

**Design spec:** `docs/superpowers/specs/2026-10-20-midi-audio-combined-design.md` (deleted
in the PR that completes this work, per repo convention; git history keeps it).

## What a cell measures

For every note of the MIDI sweep's pattern (two bars of eighths, one of 1/32 notes), the page
sends the key on the IAC output at the performance time its heard position is reached, and
schedules a click (8 ms of 6 kHz at −6 dBFS, straight to the context destination) at the
render context time whose heard time is the same instant. A Vaporisateur's MIDI capture,
pinned to the IAC input, records the keys; a Tape's audio capture, pinned to the microphone,
records the room. The master is silenced; the metronome is off in every scenario (the
engine mixes it after the master, so a silenced master would not have silenced it; the
count-in forces it on, so `countin-start` sets its gain to a finite −120 dB floor for the
run — −∞ would serialise as `null` in the persisted preferences — and the runner restores
the flag and the gain it found).

**Calibration, once per run, before the first repeat:** one worklet, fed from the Tape
capture's own output node (the exact node the take is recorded from; a second microphone
stream would have its own node delay and could sit a quantum or a state away), emits three
6 kHz clicks into its output and records its input; both ends are stamped by the worklet's
own process-call frame counter and never by `currentTime` / `currentFrame` (Chromium
442866743: those stand still for a quantum while the main thread holds the graph lock). The
main thread finds each click with the audio harness's band split and onset detector. The
output latency is read after the clicks have played (Chrome's figure before output starts
is not the running one: 31 ms was read where 23 ms is live). Figures on every row:
`micRoundTripMs`, its spread over the three clicks, `micInputPartMs` = round trip − output
latency, `outputLatencyMs` at that moment.

**Two states, per cell:** the Tape capture box's own `inputLatency` field (seconds; the SDK
resolves it before the engine preference) set to 0 (`default`) or to the run's measured
input part (`calibrated`). **The engine preference `recording.inputLatency` is never written**
(it lives in localStorage, shared by every page on the origin); the page refuses to run if
another page left it non-zero.

**Per repeat:** the MIDI sweep's figures for the keys; for the clicks, the Tape's take read
through its loader, band-split, onsets placed on the timeline through the region position and
waveform offset, matched to the pattern with the eighth bars as the anchor (a 1/32 step is
62 ms at 120 bpm and an uncalibrated audio side reads 64 ms late, a whole step, which would
pair every 1/32 click with the next note; the eighth clicks are matched first, their median
offset becomes the anchor, the eighths are matched again around it so a stray onset nearer
the raw grid cannot take a pair, and the 1/32 bar is matched around it; every error is
reported raw; a lost click stays lost, nothing is matched by order; onsets outside the
pattern's span, with slack of 0.1 s before and 0.25 s after, are reported as
`onsetsOutsideSpan`). Per pair, `partsApartMs` = where the key landed −
where the sound landed.

**Verdict per cell:** `together` when every repeat has no lost or extra click, no MIDI
integrity failure, `|partsApartMedianMs|` within a render quantum and its largest deviation
within a frame plus a quantum. `matches-known-defect` when every repeat sits within ±5 ms of
`expectedPartsApartMs = 2 × (outputLatency + compensation) − (frame − quantum) − (micRoundTrip −
this repeat's outputLatency − applied)`, the two recorders' known shapes computed from the
row's own figures (the audio term equals `micInputPart − applied` only while the output
latency has not moved since the calibration). Before the
band, in either state, a row whose audio median is more than 5 ms (the band's own margin)
off `micRoundTrip − the repeat's own outputLatency − applied` names the microphone path
(the built-in path has sat at 64 ms on some runs and 88 ms on others; an output-latency
drift since the calibration cancels in that term), not the SDK. Else `investigate` naming
the figure. The calibration is measured on EVERY run, a re-run included.

## Prediction (written before the first full run, 2026-10-20)

From the MIDI sweep's model (the key lands `2 × outputLatency − (frame − quantum)` past the
heard beat, +32 ms here) and the audio recorder's arithmetic (a sound lands late by exactly
the input latency the SDK was not told about, and on the heard beat when it was):

| state | expected `partsApartMs` at 60 Hz, 23 ms output latency | meaning |
|---|---|---|
| default | about `32 − micInputPart`: −9 ms at a 41 ms input part, −33 ms at 65 ms | the key lands BEFORE the sound |
| calibrated | about +32 ms | the sound is on the beat, the key 32 ms late |

Calibrating the microphone makes the two parts further apart, not closer, if the model holds.
The built-in path's input part has read 39–41 ms on most of the audio campaign's runs and
65 ms on others; this register records every run's value. The two smoke cells before the full
run read −30.6 (expected −33.9, input part 66.1) and +35.7 (expected +32.2) with the audio side
at −2.7 ms calibrated.

## Bring-up (2026-10-20)

Run `1792535824348`: `?scenario=all&bpm=120` (three scenarios, both states, three repeats,
18 rows), Chrome, 44.1 kHz context, display 60 Hz (frame 16.7 ms), `outputLatency` 23.0 ms,
input "MacBook Pro Microphone (Built-in)", output "MacBook Pro Speakers (Built-in)", bus
"IAC Driver Bus 1". Calibration: round trip **87.35 ms**, spread 0.00 over the three clicks,
input part **64.35 ms**, floor −87 dBFS, peak −8 dBFS. About three minutes from the run token
to the summary.

| scenario | state | status | parts apart median ms (r1 / r2 / r3) | max dev ms | clicks found / missing / extra | MIDI median ms | audio median ms | mic round trip / input part / applied ms |
|---|---|---|---|---|---|---|---|---|
| nominal-start | default | matches-known-defect | -31.08 / -31.05 / -31.02 | 9.90 | 144/0/0 | 33.33 / 33.33 / 33.33 | 64.35 / 64.35 / 64.35 | 87.35 / 64.35 / 0.00 |
| nominal-start | calibrated | matches-known-defect | 32.81 / 32.81 / 32.75 | 8.92 | 144/0/0 | 32.82 / 32.82 / 32.81 | 0.06 / 0.00 / 0.00 | 87.35 / 64.35 / 64.35 |
| countin-start | default | matches-known-defect | -31.05 / -31.02 / -31.53 | 9.37 | 144/0/0 | 33.33 / 33.34 / 32.81 | 64.35 / 64.35 / 64.35 | 87.35 / 64.35 / 0.00 |
| countin-start | calibrated | matches-known-defect | 32.81 / 32.81 / 33.27 | 8.91 | 144/0/0 | 32.82 / 32.81 / 33.33 | 0.00 / 0.00 / 0.00 | 87.35 / 64.35 / 64.35 |
| janked-mid | default | matches-known-defect | -31.01 / -28.88 / -28.36 | 9.89 | 144/0/0 | 33.33 / 33.33 / 33.33 | 64.35 / 61.69 / 61.69 | 87.35 / 64.35 / 0.00 |
| janked-mid | calibrated | matches-known-defect | 35.71 / 35.71 / 35.99 | 9.09 | 144/0/0 | 33.07 / 33.07 / 33.34 | -2.65 / -2.65 / -2.65 | 87.35 / 64.35 / 64.35 |

### What the run says

- **Integrity:** 48 pairs on every row, 864 clicks found, none lost, none extra, no onset
  outside the span; the MIDI side 48 of 48 on every row (one lost release per `janked-mid`
  repeat on 5 of 6, its own band).
- **Uncalibrated (the player who never set an input latency):** the key lands **31 ms before
  the sound** (parts apart −31.0 … −31.5 ms on nominal and count-in; −28.4 … −31.0 on
  janked-mid). The audio median is +64.35 ms on 7 of the 9 uncalibrated rows (61.69 on the
  other two, janked-mid, a quantum early as below): exactly the input part the calibration
  measured, to the hundredth, so the audio recorder lands a sound late by precisely the
  microphone latency it was not told, and nothing else.
- **Calibrated (the input part on the capture box's field):** the audio median is **0.00 ms**
  on nominal and count-in (0.06 on one row): the sound lands on the heard beat. The key
  stays +32.8 ms late, so the parts sit **+32.8 ms apart**; janked-mid +35.7 ms with its
  audio at −2.65. Calibrating the microphone makes the two parts further apart, as the
  model said: the audio recorder is right and the MIDI recorder is not. (The 0.00 is a
  consistency check as much as a measurement: the same detector, band split and
  output-latency reading set the field and measure the take, so it shows the SDK applies
  the field exactly; whether the speakers' own DSP adds a delay the clock pair does not
  report is the cable-loopback follow-up's question.)
- **The prediction held** on every cell: the run's own expected values (from its input part of
  64.35 ms) are −32.1 uncalibrated and +32.2 calibrated, against measured −31.0 … −31.5 and
  +32.8 (janked-mid +35.7 with its audio a quantum early, below): residuals of about 1 ms,
  the MIDI sweep's known 0 … +2.3 ms above its formula. 6 of 6 cells (18 rows)
  `matches-known-defect`; `together` is unreachable on this release.
- **Jitter is all on the MIDI side.** The audio side's largest deviation from its median is
  0.05 … 0.06 ms on 17 rows (2.65 on one): the clicks land within a sample or two of each
  other. The parts-apart deviation, 6.8 … 9.9 ms, is the MIDI recorder's clamp jitter
  unchanged from the MIDI sweep.
- **A one-quantum audio state (observed, not judged):** on `janked-mid` the audio median
  sits 2.65 ms earlier than on the other scenarios (−2.65 calibrated on 3 of 3, 61.69 instead
  of 64.35 uncalibrated on 2 of 3). 2.65 ms is 128 frames at 48 kHz, the microphone track's
  own rate on this machine (the audio campaign's real-device section), i.e. one quantum of
  the input chain's state; the jank sits where the chain is built. Inside the band; listed
  for the audio campaign, where the one-quantum lattice lives.
- **The round trip is stable within a run** (spread 0.00 over three clicks) and differs
  between runs: 87.2, 89.1, 87.4, 87.6 and 87.1 ms on today's runs, against 62–65 ms on five
  of the audio campaign's six runs. The calibration is therefore per run, as designed, and
  every row says which value it ran under.
- **One 4.8 s frame gap** on nominal-start / calibrated / r1 (`frameGapMaxMs` 4761) with the
  window uncovered and the figures unaffected; every other row 26 … 166 ms (the 150 ms jank
  rows read 152 … 166). Not attributed; the row is clean and the next one normal.

### The headline, measured — and what it does not say

On this machine, a player who records a keyboard part and a microphone part together on
this SDK gets them about 31 ms apart with the microphone uncalibrated and about 33 ms apart
calibrated, in opposite directions. That figure is the harness's own: key and click are
scheduled from the same clock pair, so a constant the chain hides shifts both equally and
cancels in `partsApartMs`. The MIDI part is placed `2 × outputLatency − (frame − quantum)`
late relative to the audio part. What the run shows about the audio recorder on its own is
narrower: it lands a sound late by exactly the microphone latency it was not told (64.35 ms
to the hundredth) and on the calibrated value when it was (0.00 ms) — it applies the
calibration exactly. Whether that calibrated position is acoustically the heard beat, rather
than the heard beat plus a constant the speakers' own processing hides from the clock pair,
is not something this chain can tell: the calibration and the measurement share the speaker,
the microphone, the click and the clock, so such a constant reads as 0.00 as well. A
host-side calibration routine built through the same chain inherits the same blind spot. The
cable loopback through an interface (follow-ups) is the independent reference that would
confirm the absolute figure; until then the audio recorder's absolute placement stays the
audio campaign's inferred claim, now consistent with a measured relative one.

### A consequence for the order of fixes

Today's shipped SDK has no routine in the product to measure a microphone's delay (the
loopback calibration is an open upstream PR), so every user is in the **uncalibrated** state,
where the two errors partly cancel: the key 33 ms late, the sound 64 ms late, the parts 31 ms
apart. A fix to the MIDI recorder ALONE would put the key on the beat and leave the sound
64 ms late: the same player's parts would move to 64 ms apart, worse than now, and the fix
would read as a regression. The MIDI issue should land together with input-latency
calibration (the upstream PR, or a host-side routine), or say so in its text. Noted
2026-10-20 before any filing.

### Open items

- The hold is lifted (2026-10-21): the MIDI-effect placement audit has run
  (`debug/2026-10-21-midi-effect-placement/note.md`). The MIDI register's placement draft now
  cites this section for its audio half and carries the order-of-fixes consequence above;
  it waits for the user's read.
- The one-quantum audio state under jank: a note for the audio campaign's register.
- The 4.8 s frame gap: watch for it on the next run.
- The interface arm when hardware arrives (`?input=` / `?output=`); a cable loopback would
  separate the air path from the device's delay.
- Manual mode: the user plays the keyboard and claps.

## SDK 0.0.180 (2026-10-30)

`combined-summary-1793396326002.json`: `?scenario=all&bpm=120`, the user's real click, Chrome 156, the
MacBook Pro built-in microphone and speakers, the IAC Driver Bus 1, a 44 100 Hz context, 3 repeats per
cell. Calibration: round trip 86.80 ms (spread 0.00), input part 63.80 ms at output latency 23.0 ms.

| scenario | state | parts apart (per repeat) | MIDI median | audio median | max dev | clicks found / missing / extra |
|---|---|---|---|---|---|---|
| nominal-start | default | −63.80 ×3 | 0.00 | 63.80 | 0.01 | 144 / 0 / 0 |
| nominal-start | calibrated | 0.00 ×3 | 0.00 | 0.00 | 0.01 | 144 / 0 / 0 |
| countin-start | default | −63.80 ×3 | 0.00 | 63.80 | 0.01 | 144 / 0 / 0 |
| countin-start | calibrated | 0.00 ×3 | 0.00 | 0.00 | 0.01 | 144 / 0 / 0 |
| janked-mid | default | −63.80 ×3 | 0.00 | 63.80 | 0.01 | 144 / 0 / 0 |
| janked-mid | calibrated | 0.00 ×3 | 0.00 | 0.00 | 0.01 | 144 / 0 / 0 |

- **Calibrated: `together` in every scenario.** The key and the sound land on the heard beat, 0.00 ms
  apart; on 0.0.176 the key landed 33 ms after the sound.
- **Default: the key on the beat, the sound 63.80 ms late** — exactly the input part the SDK was not
  told (the Tape's own `inputLatency` 0). The page as run read these cells `investigate` against the
  old band (expected −31.6 = the MIDI recorder's former +32.2 − 63.8); the band now follows the build
  (`CombinedContext.midiPlacesAtHeardTime`, true when the served engine reports transport anchors),
  and replaying the run through it reads every default cell `matches-known-defect` ("MIDI on the heard
  beat, audio late by the microphone latency the SDK was not told") and every calibrated cell
  `together`.
- **The input source rebuilt by 0.0.180 did not move the audio side:** every repeat's audio median is
  the run's own calibration to 0.00 ms. The page cannot see which source node it recorded through (it
  has no node taps), so this says the rebuild did not happen between the calibration and the takes on
  this run, or did not change the delay; the multi-mic recording sweep is the one that watches nodes.
- The jitter the 0.0.176 cells carried (7–10 ms, all the MIDI recorder's) is gone: max deviation 0.01 ms.

## SDK 0.1.11 (2026-12-23), on the 44.1 kHz device

`combined-summary-1798050711914.json`: `?scenario=all&bpm=120&frameDriver=hidden-safe`, a real click in the user's Chrome 159
(claude-in-chrome), the MacBook Pro built-in microphone and speakers (44.1 kHz, the default output), the IAC Driver Bus 1, a 44 100 Hz
context, 3 repeats per cell. Calibration: round trip **87.37 ms**, spread 0.00, input part 64.37 ms at output latency 23.0 ms.

| scenario | state | parts apart (per repeat) | MIDI median | audio median | max dev | clicks found / missing / extra |
|---|---|---|---|---|---|---|
| each of the three | default | −64.37 ×3 | 0.00 | 64.37 | 0.01 | 144 / 0 / 0 |
| each of the three | calibrated | 0.00 ×3 | 0.00 | 0.00 | 0.01 | 144 / 0 / 0 |

**Reading:** calibrated `together` and default `matches-known-defect` in every scenario; the microphone path did not step in this run.

## SDK 0.1.10 (2026-12-22), on the 44.1 kHz device

`combined-summary-1797975456885.json`: `?scenario=all&bpm=120&frameDriver=hidden-safe`, a real click in the user's Chrome 159
(claude-in-chrome), the MacBook Pro built-in microphone (48 kHz) and speakers (44.1 kHz, the default output), the IAC Driver
Bus 1, a 44 100 Hz context, 3 repeats per cell, the tab visible from load to the end. Calibration: round trip **87.78 ms**, spread
0.00, input part 64.78 ms at output latency 23.0 ms.

| scenario | state | parts apart (per repeat) | MIDI median | audio median | max dev | clicks found / missing / extra |
|---|---|---|---|---|---|---|
| nominal-start | default | −64.78 ×3 | 0.00 | 64.78 | 0.01 | 144 / 0 / 0 |
| nominal-start | calibrated | 0.00 ×3 | 0.00 | 0.00 | 0.01 | 144 / 0 / 0 |
| countin-start | default | −62.13 / −62.13 / −62.12 | 0.00 | 62.12–62.13 | 2.64 | 144 / 0 / 0 |
| countin-start | calibrated | 2.65 ×3 | 0.00 | −2.65 | 0.05 | 144 / 0 / 0 |
| janked-mid | default | −62.12 ×3 | 0.00 | 62.12 | 0.05 | 144 / 0 / 0 |
| janked-mid | calibrated | 2.65 ×3 | 0.00 | −2.65 | 0.04 | 144 / 0 / 0 |

**Reading:** calibrated `together` in every scenario, default `matches-known-defect`, the MIDI side 0.00 on every row. The
microphone path shortened by 2.65 ms at the start of `countin-start` (its default cell's max deviation of 2.64 ms places the step
inside a take) and held there to the end. The same step as on 2026-10-20 and, during calibration, on 0.0.184: always shorter, once
per run, about 128 frames at the microphone's 48 kHz (2.67 ms). On the audio side only, so not in the MIDI recorder; not attributed.

## SDK 0.1.9 (2026-12-18), on the 44.1 kHz device

`combined-summary-1797619802105.json`: `?scenario=all&bpm=120&frameDriver=hidden-safe`, a real click in the user's Chrome
(claude-in-chrome), the MacBook Pro built-in microphone (48 kHz) and speakers (44.1 kHz, the default output), the IAC Driver
Bus 1, a 44 100 Hz context, 3 repeats per cell. Calibration: round trip **73.65 ms**, spread 0.07, input part 50.65 ms at output
latency 23.0 ms. Neither recorder changed in the range (read from the diff).

| scenario | state | parts apart (per repeat) | MIDI median | audio median | max dev | clicks found / missing / extra |
|---|---|---|---|---|---|---|
| nominal-start | default | −50.58 / −50.65 / −50.65 | 0.00 | 50.58–50.65 | 0.07 | 144 / 0 / 0 |
| nominal-start | calibrated | 0.07 / 0.07 / 0.06 | 0.00 | −0.07 | 0.08 | 144 / 0 / 0 |
| countin-start | default | −50.59 / −50.59 / −50.58 | 0.00 | 50.58–50.59 | 0.08 | 144 / 0 / 0 |
| countin-start | calibrated | 0.07 / 0.06 / 0.07 | 0.00 | −0.07 | 0.07 | 144 / 0 / 0 |
| janked-mid | default | −50.58 / −50.59 / −50.65 | 0.00 | 50.58–50.65 | 0.08 | 144 / 0 / 0 |
| janked-mid | calibrated | 0.07 / 0.07 / 0.06 | 0.00 | −0.07 | 0.08 | 144 / 0 / 0 |

**Reading:** as 0.1.7: calibrated `together` in every scenario, default `matches-known-defect`. The round trip differs from 0.1.7's
77.69 ms; each cell's band follows its own run's figure.

## SDK 0.1.7 (2026-12-16), on the 44.1 kHz device

`combined-summary-1797446552711.json`: `?scenario=all&bpm=120&frameDriver=hidden-safe`, a real click in the user's Chrome
(claude-in-chrome), Chrome 158, the MacBook Pro built-in microphone (48 kHz) and speakers (**44.1 kHz**, the default output), the IAC
Driver Bus 1, a 44 100 Hz context, 3 repeats per cell. Calibration: round trip **77.69 ms**, spread 0.00, input part 54.69 ms at
output latency 23.0 ms. Neither recorder's timing changed in the range (read from the tag diff). A first run without the frame
driver (`1797446303817`) lost 17 of 18 repeats to the page going hidden midway (the harness's own "not an SDK finding"), so the
run above carries `&frameDriver=hidden-safe`; the tab read `visible` at every check.

| scenario | state | parts apart (per repeat) | MIDI median | audio median | max dev | clicks found / missing / extra |
|---|---|---|---|---|---|---|
| nominal-start | default | −54.69 ×3 | 0.00 | 54.69 | 0.02 | 144 / 0 / 0 |
| nominal-start | calibrated | 0.00 ×3 | 0.00 | 0.00 | 0.01 | 144 / 0 / 0 |
| countin-start | default | −54.69 ×3 | 0.00 | 54.69 | 0.01 | 144 / 0 / 0 |
| countin-start | calibrated | 0.00 ×3 | 0.00 | 0.00 | 0.02 | 144 / 0 / 0 |
| janked-mid | default | −54.69 ×3 | 0.00 | 54.69 | 0.01 | 144 / 0 / 0 |
| janked-mid | calibrated | 0.00 ×3 | 0.00 | 0.00 | 0.02 | 144 / 0 / 0 |

**Reading:** as 0.1.4: calibrated `together` in every scenario, default `matches-known-defect` (the sound late by the input part
the SDK was not told). The round trip (77.69 ms) is longer than 0.1.4's 64.77 ms on the 48 kHz device; the speakers ran at
44.1 kHz into a 44 100 Hz context and the microphone at 48 kHz (a resampled capture, a candidate). Not
attributed: each cell's band follows its own run's round trip, so the verdicts do not move with it.

## SDK 0.1.4 (2026-12-14), on the 48 kHz device

`combined-summary-1797278400425.json`: `?scenario=all&bpm=120`, a real click in the user's Chrome (claude-in-chrome), Chrome 158,
the MacBook Pro built-in microphone and speakers (both defaults, both at **48 kHz**), the IAC Driver Bus 1, a 48 000 Hz context,
3 repeats per cell, the tab visible. Calibration: round trip **64.77 ms**, spread 0.00, input part 42.77 ms at output latency 22.0 ms.
Neither recorder's timing changed in the range (read from the tag diff).

| scenario | state | parts apart (per repeat) | MIDI median | audio median | max dev | clicks found / missing / extra |
|---|---|---|---|---|---|---|
| nominal-start | default | −42.77 ×3 | 0.00 | 42.77 | 0.00 | 144 / 0 / 0 |
| nominal-start | calibrated | 0.00 ×3 | 0.00 | 0.00 | 0.00 | 144 / 0 / 0 |
| countin-start | default | −42.77 ×3 | 0.00 | 42.77 | 0.00 | 144 / 0 / 0 |
| countin-start | calibrated | 0.00 ×3 | 0.00 | 0.00 | 0.00 | 144 / 0 / 0 |
| janked-mid | default | −42.77 ×3 | 0.00 | 42.77 | 0.00 | 144 / 0 / 0 |
| janked-mid | calibrated | 0.00 ×3 | 0.00 | 0.00 | 0.00 | 144 / 0 / 0 |

**Reading:** as 0.1.1: calibrated `together` in every scenario, default `matches-known-defect` (the sound late by the input part
the SDK was not told). The measured round trip is 5.17 ms shorter than on 0.1.1 (69.94), all of it in the input part (the reported
output latency is 22.0 ms both times); each cell's band is computed from its own run's round trip, so the verdicts do not move with
it. Not attributed: the device path and the room are not pinned between sessions, and no sweep here isolates the microphone's
latency. The 44.1 kHz device pass was not run for 0.1.4.

## SDK 0.1.1 (2026-12-09), on the 48 kHz device

`combined-summary-1796843816524.json`: `?scenario=all&bpm=120`, a real click in the user's Chrome (claude-in-chrome), Chrome 158,
the MacBook Pro built-in microphone and speakers (both defaults, both at **48 kHz**), the IAC Driver Bus 1, a 48 000 Hz context,
3 repeats per cell, the tab visible. Calibration: round trip **69.94 ms**, spread 0.00, input part 47.94 ms at output latency 22.0 ms.
The release turns the stock devices into plugins (the Vaporisateur the keys play is one); neither recorder's timing changed.

| scenario | state | parts apart (per repeat) | MIDI median | audio median | max dev | clicks found / missing / extra |
|---|---|---|---|---|---|---|
| nominal-start | default | −47.94 ×3 | 0.00 | 47.94 | 0.00 | 144 / 0 / 0 |
| nominal-start | calibrated | 0.00 ×3 | 0.00 | 0.00 | 0.00 | 144 / 0 / 0 |
| countin-start | default | −47.94 ×3 | 0.00 | 47.94 | 0.00 | 144 / 0 / 0 |
| countin-start | calibrated | 0.00 ×3 | 0.00 | 0.00 | 0.00 | 144 / 0 / 0 |
| janked-mid | default | −47.94 ×3 | 0.00 | 47.94 | 0.00 | 144 / 0 / 0 |
| janked-mid | calibrated | 0.00 ×3 | 0.00 | 0.00 | 0.00 | 144 / 0 / 0 |

**Reading:** as 0.0.192 on the 48 kHz device: calibrated `together` in every scenario, default `matches-known-defect` (the sound
late by the input part the SDK was not told); the round trip 0.34 ms longer than then (69.60), the room and the device path. The
44.1 kHz device pass was not run for 0.1.1.

## SDK 0.0.192 (2026-11-30)

`combined-summary-1796064840985.json`: `?scenario=all&bpm=120`, a real click in the user's Chrome (through the claude-in-chrome
extension), Chrome 158, the MacBook Pro built-in microphone and speakers, the IAC Driver Bus 1, a 44 100 Hz context, the Mac's
output device at 44.1 kHz, 3 repeats per cell, the tab visible from load. Calibration: round trip 86.58 ms, **spread 0.00**
(the three clicks back at 3818 frames each, 80 dB over the floor), input part 63.58 ms at output latency 23.0 ms; no step in
the microphone path this time. The range touches neither recorder's timing (a refused input now disarms the capture, which
this page does not provoke). (0.0.189 was not run on this register.)

| scenario | state | parts apart (per repeat) | MIDI median | audio median | max dev | clicks found / missing / extra |
|---|---|---|---|---|---|---|
| nominal-start | default | −63.56 / −63.57 / −63.58 | 0.00 | 63.56…63.58 | 0.02 | 144 / 0 / 0 |
| nominal-start | calibrated | 0.01 / 0.01 / −0.00 | 0.00 | −0.01…0.00 | 0.05 | 144 / 0 / 0 |
| countin-start | default | −63.58 ×3 | 0.00 | 63.58 | 0.02 | 144 / 0 / 0 |
| countin-start | calibrated | −0.00 ×3 | 0.00 | 0.00 | 0.05 | 144 / 0 / 0 |
| janked-mid | default | −63.58 / −63.57 / −63.57 | 0.00 | 63.57…63.58 | 0.05 | 144 / 0 / 0 |
| janked-mid | calibrated | −0.00 / 0.00 / −0.00 | 0.00 | 0.00 | 0.02 | 144 / 0 / 0 |

**Reading:** the 0.0.184 reading (its visible run). Calibrated `together` in every scenario, default `matches-known-defect`
(the key on the beat, the sound late by the input part the SDK was not told); the round trip 0.23 ms longer than on 0.0.184
(86.35), the room and the device's path, not either recorder.

### SDK 0.0.192 on the 48 kHz device

the Mac's output device switched to **48 kHz** (a bare `new AudioContext().sampleRate` read 48000), the user's Chrome 158 through
claude-in-chrome, real clicks, the tab visible, the built-in microphone and speakers, a 48 000 Hz context: `combined-summary-1796068323892.json`. Calibration: round trip
**69.60 ms**, spread 0.00 (3341 frames on each click), input part 47.60 ms at output latency 22.0 ms. Calibrated `together` in all
three scenarios (0.00 ms), default `matches-known-defect` at −47.60 ms, 144 of 144 clicks per cell. The microphone path is 17 ms
shorter than on the 44.1 kHz device (86.58 ms, above): the device rate sets it, and the calibration follows it. The first run of
this register on a 48 kHz device.

## SDK 0.0.184 (2026-11-10)

`combined-summary-1794338205300.json`: `?scenario=all&bpm=120`, a real click in the user's Chrome (through
the claude-in-chrome extension), Chrome 156, the MacBook Pro built-in microphone and speakers, the IAC
Driver Bus 1, a 44 100 Hz context, the Mac's output device at 44.1 kHz, 3 repeats per cell, the room "as quiet
as it'll get". Calibration: round trip 88.80 ms, **spread 2.65 ms** (the first time it is not 0.00), input part
65.80 ms at output latency 23.0 ms. The release places a pulse inside a block from the transport's anchor frame
(openDAW#536), which moves the metronome's clicks by at most a frame; this page's clicks are its own, scheduled
on the context clock, and neither recorder's path changed.

| scenario | state | parts apart (per repeat) | MIDI median | audio median | max dev | clicks found / missing / extra |
|---|---|---|---|---|---|---|
| nominal-start | default | −63.15 ×3 | 0.00 | 63.15 | 0.01 | 144 / 0 / 0 |
| nominal-start | calibrated | 2.65 ×3 | 0.00 | −2.65 | 0.01 | 144 / 0 / 0 |
| countin-start | default | −63.15 ×3 | 0.00 | 63.15 | 0.01 | 144 / 0 / 0 |
| countin-start | calibrated | 2.65 ×3 | 0.00 | −2.65 | 0.01 | 144 / 0 / 0 |
| janked-mid | default | −63.15 ×3 | 0.00 | 63.15 | 0.01 | 144 / 0 / 0 |
| janked-mid | calibrated | 2.65 ×3 | 0.00 | −2.65 | 0.01 | 144 / 0 / 0 |

Calibrated `together` in every scenario (2.65 ms apart, inside the one-quantum tolerance); default
`matches-known-defect`, the key on the beat and the sound late by the input part the SDK was not told. **Why
calibrated reads 2.65 and not 0.00:** the calibration's three clicks came back at 3916, 3916 and 3799 frames (88.80,
88.80, 86.15 ms): the microphone path shortened by 117 frames between the second and the third click and held there,
so every take sat at 86.15 − 23.0 = 63.15 ms while the median applied 65.80. The step is in the browser's input path
as the harness reads it through the capture's node, not in either recorder, and it is not a render quantum
(117 frames, 128 at 44.1 kHz would be 2.90 ms). The MIDI side reads 0.00 on every row, as on 0.0.181.

**The tab started out hidden** (the user noticed: the extension opened it in a window behind others), and the page
watches visibility only during repeats, not during calibration. So it was run again, `combined-summary-1794338513932.json`,
with the tab brought to the front first and a `visibilitychange` log from load: `visible` and focused from load to the end,
no change logged. Round trip 86.35 ms, spread 2.68 ms: the clicks came back at **3926, 3808, 3808 frames**, the same step of
118 frames, now between the first and second click, so the median took the settled value:

| scenario | state | parts apart (per repeat) | MIDI median | audio median | max dev | clicks found / missing / extra |
|---|---|---|---|---|---|---|
| nominal-start | default | −63.35 ×3 | 0.00 | 63.35 | 0.01 | 144 / 0 / 0 |
| nominal-start | calibrated | 0.00 ×3 | 0.00 | 0.00 | 0.01 | 144 / 0 / 0 |
| countin-start | default | −63.35 ×3 | 0.00 | 63.35 | 0.01 | 144 / 0 / 0 |
| countin-start | calibrated | 0.00 ×3 | 0.00 | 0.00 | 0.01 | 144 / 0 / 0 |
| janked-mid | default | −63.35 ×3 | 0.00 | 63.35 | 0.01 | 144 / 0 / 0 |
| janked-mid | calibrated | 0.00 ×3 | 0.00 | 0.00 | 0.01 | 144 / 0 / 0 |

**Reading:** the 0.0.181 reading on the visible run. Hiding did not cause the step: on both runs today the microphone
path shortened by 117–118 frames within the first two seconds of calibration and held for the rest of the run; where it
lands among the three clicks decides whether the median is stale. Earlier runs held 0.00 spread; the 2026-09-03
real-device calibration saw the input path step by one render quantum mid-chain (the recording register). Not chased
here: whether a calibration that waits out the first seconds, or takes the last click, reads the settled path every time.

## SDK 0.0.181 (2026-11-04)

`combined-summary-1793816112720.json`: `?scenario=all&bpm=120`, a real click in the user's Chrome (through
the claude-in-chrome extension), Chrome 156, the MacBook Pro built-in microphone and speakers, the IAC
Driver Bus 1, a 44 100 Hz context, the Mac's output device at 44.1 kHz, 3 repeats per cell. Calibration:
round trip 87.62 ms (spread 0.00), input part 64.62 ms at output latency 23.0 ms. The release times
hardware MIDI OUTPUT on the audio clock and fades a user's stop; neither touches the two recorders this
page reads.

| scenario | state | parts apart (per repeat) | MIDI median | audio median | max dev | clicks found / missing / extra |
|---|---|---|---|---|---|---|
| nominal-start | default | −64.62 ×3 | 0.00 | 64.62 | 0.01 | 144 / 0 / 0 |
| nominal-start | calibrated | 0.00 ×3 | 0.00 | 0.00 | 0.01 | 144 / 0 / 0 |
| countin-start | default | −64.62 ×3 | 0.00 | 64.62 | 0.01 | 144 / 0 / 0 |
| countin-start | calibrated | 0.00 ×3 | 0.00 | 0.00 | 0.01 | 144 / 0 / 0 |
| janked-mid | default | −64.62 ×3 | 0.00 | 64.62 | 0.01 | 144 / 0 / 0 |
| janked-mid | calibrated | 0.00 ×3 | 0.00 | 0.00 | 0.01 | 144 / 0 / 0 |

Calibrated `together` in every scenario (0.00 ms apart); default `matches-known-defect`, the key on the
beat and the sound late by exactly the input part the SDK was not told (64.62 ms, this run's own
calibration; 63.80 on 0.0.180, the microphone's own figure that day). The 0.0.180 reading.
