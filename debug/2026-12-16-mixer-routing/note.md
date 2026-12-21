# Mixer and routing: the manuals' claims and the engine's routing rules, measured offline

**On 0.1.9 (2026-12-18):** both issues shipped and the rows follow; 62 of 62 rows OK at both page rates. See
[SDK 0.1.9](#sdk-019-2026-12-18). The sections before it are the record of 0.1.7.

**Status:** measured. 60 of 61 rows OK at both page rates, 0 errored. The one row not OK is a finding: the mixer
manual gives the fader as −54..+6 dB, the volume field runs −96..+6 dB. Beside it, one stale source comment (the aux
send's header says "PRE-fader"; the engine honours Pre and Post, default Post, measured) and three source-row
behaviours the manuals do not describe, kept as questions for the maintainer (a soloed sender silences its FX return;
a Pre send from a unit silenced by solo is still heard through a kept bus; a solo on the master silences nothing).
Filed as [openDAW#624](https://github.com/andremichelle/openDAW/issues/624) (fader range, [draft](drafts/posted-openDAW-624-fader-range.md)) and
[openDAW#625](https://github.com/andremichelle/openDAW/issues/625) (solo questions, [draft](drafts/posted-openDAW-625-solo-questions.md)), both answered and closed 2026-12-17 (see Answers: the manual is corrected, solo changes in the next release); the stale comment is not drafted (finding 2). A standing check after SDK upgrades (deterministic, offline, no hardware, about five
seconds per rate).
**SDK:** `@opendaw/studio-sdk@0.1.7` (openDAW checkout at `a829cd07f`, the release commit).
**Page:** [`mixer-routing-audit-debug-demo.html`](../../mixer-routing-audit-debug-demo.html)
`[?rate=48000|44100][&row=<id>][&family=level|strip|flow|bus|solo|pdc|control]`, a real click on Run audit once
"Ready" shows.
**Code:** rows `src/lib/audit/mixerRoutingRows.ts` (the table, `resolveRows`) and `src/lib/audit/mixerRoutingRows/`
(`types.ts`, `common.ts`, `strip.ts`, `flow.ts`, `bus.ts`, `solo.ts`, `pdc.ts`), judges `mixerRoutingJudges.ts`, scene
builder and rig `mixerRoutingScene.ts`, signals `mixerRoutingSignals.ts`, latency scripts `mixerRoutingScripts.ts`
(Node tests beside each), page `src/demos/playback/mixer-routing-audit-debug-demo.tsx`.

## Question

Nothing here measured what the mixer does to sound. The mixer groups demo checks structure (buses built, units
routed), the monitor pan audits check the capture's monitor path, and the plug-in delay compensation page checks one
track with an insert across separate renders. Do the mixer manuals' claims (`mixer.md`, `audio-bus.md`,
`group-bus.md`, `delay-compensation.md` under `packages/app/manual/public/` in the checkout) hold for the channel
strip, sends, buses, solo and delay compensation across routing? And for what the manuals do not describe but the
engine defines (send routing Pre / Post, send pan, solo across buses and sends, the master and solo), does the engine
do what its source says?

## Method

- **Two authorities.** A `manual` row quotes its manual sentence with the section; its prediction and tolerance come
  from the manual, fixed before the first run. A `source` row names its `file:line` in the engine crates (read before
  the runs, for behaviour no manual describes) and is marked as such. Beyond those, the crates were read only after the runs to
  explain a row that is not OK; none of the predictions was fitted to a run.
- **Statuses:** `as-claimed` (manual row holds), `as-source` (source row holds), `differs`, `error` (a throw or a failed
  level floor). A row is OK when its status equals its `expected`. A manual or source row keeps `expected: as-claimed`
  / `as-source` even when the finding is known, so it reads not OK and a fix shows as the row turning OK. Only the
  positive controls expect `differs`.
- **Rig.** Every render is `renderOfflineSlice(project, 0, seconds, rate, { mutateCopy })`. The copy loses its master
  Maximizer (exactly one, or the row errors); the scene builder (`applyScene` on the box graph, Node-tested on
  `ProjectSkeleton.empty`, and `buildScene` on the copy for the device inserts through `project.api`) adds the row's
  units (Tapes A, B, C, each playing its own signal as one region from 0), buses through `AudioBusFactory.create` and
  `output.refer(bus.input)`, FX buses, sends as `AuxSendBox.create`, strip and send settings, and devices through the
  adapter layer. Tempo 120 bpm.
- **Latent devices are Werkstatt scripts that really delay.** `delayScript(ms, declare)` holds a stereo ring of
  exactly `round(ms × rate / 1000)` frames and declares `// @latency <ms>` (the SDK converts with the same rounding,
  `core-wasm/src/script-bridge.ts:343`). The scripts (50 ms declaring nothing, 40, 60, 80, 100, 150 ms each declaring
  what it delays) are compiled once at boot on a holder unit that is deleted after the compile; the copied code runs
  offline. A pass-through script that declares without delaying would land EARLY on an audible path, so it is not
  used. `latency-script-delays` proves the rig: the 50 ms script reads 2400 / 2205 frames late.
- **Signals**, generated in memory at the page rate: an impulse train (3 impulses at −6 dBFS from 0.25 s every 0.5 s,
  2 s); a single pulse; the metronome train (impulses on the beats, 0.5 s apart); tones at −12 dBFS (1 kHz, 440 Hz and
  their float32 sum) for strip, flow and bus rows; three solo tones at −20 dBFS (A 440, B 660, C 990 Hz, 1 s), so each
  unit is read on its own DFT bin. Level windows 0.25–0.75 s, whole cycles at both rates.
- **Readers and judges:** level ratio in dB against the input (0.1 dB); silence below −120 dBFS (on the peak, or on a
  tone's bin in the solo rows); sample-wise sum (largest |Δ| against 1e-6; 1e-5 for the Waveshaper row); onset frame
  and lag between the two sides of one render (±1 frame); one peak of amplitude (1 + g)·a at one frame (relative
  1e-3).
- **Level floors on both sides.** Every judged channel, input and output, must peak at −60 dBFS or more, or the row
  errors; a silence is floored on the other side, or in the solo rows on another unit's tone or on a nothing-soloed
  companion render. No row can pass on a silent render.
- **Delay compensation is read inside ONE render, never across renders.** The offline worker settles the compensation
  and drops the settled latency from the start of every render (`core-wasm/src/offline-worker.ts`,
  `latencyToTrim`, the engine's `compensation_latency()`). That trim is the REPORTED latency. So two separate renders
  (dry, then with a latent device) line up whenever the device's reported latency equals its real delay, whether or
  not the junctions are aligned. The pdc rows put both paths in one render: unit paths split dry hard left (strip pan
  −1) and latent hard right (+1), the lag being the right side's first onset minus the left's; an FX return split with
  a Pre send (its tap is before the pan); a default Post send read as ONE peak of (1 + g)·a at one frame with both paths
  at centre and the return at g = −6 dB (a second peak is misalignment; upstream's own test reads it this way,
  `core-wasm/test/delay-compensation.test.ts:49-64`). Frames from the manual's milliseconds are `round(ms × rate /
  1000)`; 80, 100 and 150 ms are whole frames at both rates.
- **Stems and metronome.** `pdc-stems-start-in-time` renders with `allChannels` and an export config naming A (80 ms)
  and B (dry) as stems, `includeAudioEffects: true`, `includeSends: false`. The metronome rows put the metronome in the
  mixdown through the export config with a click sound of one sample (an `AudioData` of two equal frames of 0.5 at the
  page rate, per the crate's own `impulse_sound` test helper) for both downbeat and beat; the click lands on both
  channels, A and B are hard right, so the left channel holds the click alone and right minus left the paths. The
  click nearest B's first impulse must land with it. These rows depend on 120 bpm (the beats at 0.5 s line up with the
  train); a change of the row's tempo moves the clicks off the impulses.
- **Positive controls** (`expected: differs`), at least one per reader: a level read (pan +0.5 judged as centre, a
  −12 dB send judged as 0 dB), the sum read (a bus effect judged as the sum of separately processed parts), the
  peak-silence read (`control-mute-as-if-off`: A unmuted in both renders judged as muted), the tone-silence read (solo
  judged as if it did nothing), the tone-gain read (`control-master-strip-at-unity`: the master-strip solo scene with A
  judged at 0 dB instead of −6), the single-peak read (`control-post-return-undeclared`: the Post return through the
  undeclared 50 ms script, two peaks, judged as one), the lag read (a 50 ms script that declares nothing; past the cap
  judged as aligned), the onset read (the baseline judged 10 ms later), the nearest-lag read (the click judged where an
  uncompensated click would land). `level-check` (the impulse train's reference peak between −20 and −1 dBFS) and
  `pdc-timeline-baseline` (A alone, no latency, lands on frame round(0.25 · rate)) are harness rows.

### Design calls

- **No register.** The expectations are the manuals' claims and the source's rules, not a previous run: nothing to
  accept.
- **Fader range is a range row**, read at run time from unit A's `AudioUnitBox` `volume.constraints` on a
  `project.copy()`; nothing is rendered.
- **`bus-effect-on-sum`:** a Waveshaper at input gain +12 dB, equation left at its schema default (`hardclip`), output
  0 dB, mix 100 %. Each tone alone peaks under the clip after the gain; their sum clips. Computed before the first run:
  2.70 dB RMS between the parts' sum and the processed sum; both renders must also peak at the clip's 0 dBFS ±0.1 dB,
  so an inert Waveshaper reads `differs`.
- **The return is read alone with a muted "dry bus".** A row that reads an FX return by itself routes the source's
  own output into a second, muted bus, so the dry path leaves the master without touching the source strip the send
  taps.
- **`control-pan-vs-centre` pans +0.5, not +1**: at +1 the left is silent and the centre reader would fail its level
  floor and error instead of reading `differs`.

### Reading the rows: what each can and cannot tell

- **An `error` on `flow-pre-send-ignores-pan` or `flow-mute-pre-send-audible` can be a finding, not only a harness
  failure.** Both read the return at 0 dB on both channels; an engine that tapped Pre sends after the strip would make
  the return silent on one side (pan) or both (mute), which fails the level floor and reads `error`, not `differs`.
  Read the row's figure before calling it the harness.
- **Family runs leave out their controls.** `?family=strip` (or flow, bus, solo, pdc) runs only that family; the
  controls are their own family. Follow a family run with `?family=control`.
- **`pdc-nested-bus` cannot tell an outer-bus failure from a master one.** B (to the master) and C (into the outer bus)
  sit together on the left; a junction failing at either reads the same lag. It also reads only the left side's FIRST
  onset: a C landing late (delayed where it should not be) sits behind B's on-time onset and is not seen; only a C
  landing early moves the left's first onset.
- **The lag-0 pdc rows would also pass on a wholly inert device.** `pdc-unit-to-bus-80`, `pdc-on-bus`,
  `pdc-at-cap-100` and `pdc-chain-40-40` read both sides aligned, which is also what a latency script that never ran
  (no delay, no declaration) gives. Only the 50, 150 and 60 + 60 ms scripts are proven to run in the render
  (`latency-script-delays`, `pdc-past-cap-150`, `pdc-chain-60-60`, `control-past-cap-as-aligned`); the 40, 80 and
  100 ms scripts come from the same `delayScript` and compile the same way, but no row shows them delaying.
- **The metronome rows use a one-sample click supplied through the export config** and depend on 120 bpm. A defect
  only in the synthesized default click's timing is not covered (no claim names it).
- **Silence in the solo rows is read on each unit's tone bin**, not as a residual peak: the floors (every judged channel
  ≥ −60 dBFS, a silence floored on another tone or on a nothing-soloed companion) and `control-solo-as-if-off` keep it
  honest.
- **`pdc-past-cap-dry-on-timeline` reads only that the trim equals the delay applied**: the dry path lands on its
  timeline frame, so whatever the engine delayed it by, the render trimmed the same. The size of that delay is trimmed
  away. `pdc-stems-start-in-time`'s timeline half reads the same way.
- **Harness costs, not defects.** The past-cap scene is rendered twice, once for `pdc-past-cap-150` and once for
  `pdc-past-cap-dry-on-timeline` (about a second per rate). `buildLiveRig` compiles every script in `MR_SCRIPTS` at
  boot even on a `?row=` run (`mixer-routing-audit-debug-demo.tsx:197`).

## Runs

2026-12-16, Playwright's Chrome (159) on the dev server, a real click on Run audit once "Ready" showed. The Mac's
default output (MacBook Pro Speakers) at 44.1 kHz, read after the runs (offline-only: the device rate is not part of
the footing, so the two page rates are the standing sweep). Summaries in `.verify-output/`:
`mixer-routing-summary-1797468206421.json` (48 kHz, 5.67 s) and `mixer-routing-summary-1797468221954.json` (44.1 kHz,
5.59 s), 61 rows. Counts (ok / not ok / errored): **60 / 1 / 0** at both rates, `data-counts="60,1,0"`. Console: 0
errors, 0 warnings. Every row reads the same status at both rates. Against the first full runs (58 rows, 57 / 1 / 0,
tokens 1797467000049 and 1797467029297, before the three last controls were added) every shared row reads the same
figure, except that `solo-on-master-silences-nothing` at 48 kHz now prints its 0.00 dB gains as −0.00 (inferred: the last
bits of a sum whose order follows the per-boot uuids). `?family=control`: 11 / 0 / 0 (token 1797468315072; the summary
records the selection, `"selection": {"row": "all", "family": "control"}`).

After the PR review's fixes (a missing onset now throws, an errored row, where it read `differs`; strip values read
back after the scene's transaction; the page's `done:no-summary` / `done:upload-failed` states), re-run the same day on
the same server and footing: `mixer-routing-summary-1797468908145.json` (48 kHz, 5.71 s) and
`mixer-routing-summary-1797468924919.json` (44.1 kHz, 5.68 s), **60 / 1 / 0** at both rates, `data-audit-state="done"`,
console 0 errors, 0 warnings. Against the runs above every row reads the same status and figure, except that
`solo-on-master-silences-nothing` at 44.1 kHz prints some of its 0.00 dB gains as 0.00 where they read −0.00 (the same
last-bits sign as above). No row's onset was missing, so no control stood on the old `differs`.

The two audits whose pages or helpers this branch refactored (source registration, the copy's Maximizer removal and
the summary upload moved into shared helpers), re-run on the same server the same day, each as root `CLAUDE.md`
expects:

- `audio-effect-semantics-audit-debug-demo.html`: `data-counts="193,4,0"` at 48 kHz (token 1797468239038) and at
  44.1 kHz (1797468287246); not OK only `range-gate-attack`, `range-gate-threshold`, `range-fold-oversampling`,
  `delay-wet-minus-6`.
- `fx-containers-audit-debug-demo.html`: 14 / 3 / 0 at 48 kHz (1797468266080) and at 44.1 kHz (1797468278213); not OK
  only `empty-frequency-split-2`, `-3`, `-4` (`differs` by 1–2 float ulps, −150 / −144 dBFS).

The full table by family; "the same" when the 44.1 kHz figure reads like the 48 kHz one. Not-OK statuses in bold.

### Level (1 row)

| row | authority | expected | 48 kHz | 44.1 kHz |
| --- | --- | --- | --- | --- |
| level-check | source | as-source | peaks −6.00 / −6.00 dBFS (range −20..−1) | the same |

### Strip (8 rows)

| row | authority | expected | 48 kHz | 44.1 kHz |
| --- | --- | --- | --- | --- |
| strip-volume-minus-12 | manual (mixer.md §1.7) | as-claimed | L / R −12.00 dB (expected −12.00) | the same |
| strip-volume-plus-6 | manual | as-claimed | L / R +6.00 dB (expected +6.00) | the same |
| strip-fader-range | manual (mixer.md §1.7) | as-claimed | **differs**: schema −96.00..6.00 dB, manual −54.00..6.00 dB | the same |
| strip-pan-centre-equal | manual | as-claimed | L − R 0.00 dB | the same |
| strip-mute-silences | manual (§1.9) | as-claimed | L / R −inf dBFS | the same |
| strip-pan-law-plus-1 | source (`channel_strip.rs`) | as-source | L −inf dBFS, R 0.00 dB | the same |
| strip-pan-law-minus-half | source | as-source | L 0.00, R −6.02 dB | the same |
| strip-pan-law-plus-half | source | as-source | L −6.02, R 0.00 dB | the same |

### Signal flow (11 rows)

| row | authority | expected | 48 kHz | 44.1 kHz |
| --- | --- | --- | --- | --- |
| flow-post-send-follows-fader | manual (mixer.md §2) | as-claimed | return L / R −12.00 dB (source fader −12) | the same |
| flow-pan-before-send | manual (§2) | as-claimed | return L −inf dBFS (source pan +1) | the same |
| flow-send-gain-minus-6 | manual | as-claimed | return L / R −6.00 dB | the same |
| flow-send-keeps-original | manual | as-claimed | master = dry + return, largest difference 1.49e-8 (tolerance 1e-6) | the same |
| flow-direct-to-bus | manual | as-claimed | L / R −6.00 dB (bus volume −6) | the same |
| flow-pre-send-ignores-fader | source (`routing.rs:401-402`) | as-source | return L / R 0.00 dB (source fader −12) | the same |
| flow-pre-send-ignores-pan | source | as-source | return L / R 0.00 dB (source pan +1) | the same |
| flow-mute-pre-send-audible | source | as-source | return L / R 0.00 dB (source muted) | the same |
| flow-mute-post-send-silent | source | as-source | return L / R −inf dBFS (source muted) | the same |
| flow-send-pan-law | source (`aux_send.rs`) | as-source | send pan −0.5: L 0.00, R −6.02 dB | the same |
| flow-routing-default-post | source (`mod.rs:129`, schema default) | as-source | no routing written, source muted: return L / R −inf dBFS | the same |

### Buses (7 rows)

| row | authority | expected | 48 kHz | 44.1 kHz |
| --- | --- | --- | --- | --- |
| bus-sum | manual (audio-bus.md) | as-claimed | bus = A alone + B alone, largest difference 2.98e-8 | the same |
| bus-effect-on-sum | manual | as-claimed | equal to the summed signal through the same Waveshaper: largest difference 0.00e+0 (tolerance 1e-5); both peak 0.00 dBFS | the same |
| bus-volume | manual (group-bus.md §4) | as-claimed | L / R −12.00 dB | the same |
| bus-mute-silences-members | manual | as-claimed | L / R −inf dBFS | the same |
| bus-pan | manual | as-claimed | bus pan +1: L −inf dBFS | the same |
| bus-send-from-bus | manual | as-claimed | the bus's FX return L / R 0.00 dB | the same |
| bus-nested-volumes | manual | as-claimed | inner −6, outer −6: L / R −12.00 dB | the same |

### Solo (8 rows)

Heard tones read against their input; silenced tones on their own bin. Every companion render (nothing soloed) reads
0.00 dB on every tone (−6.00 on the master-strip row).

| row | authority | expected | 48 kHz | 44.1 kHz |
| --- | --- | --- | --- | --- |
| solo-mutes-others | manual (mixer.md §1.9) | as-claimed | A soloed: A 0.00 dB, B −331.1 dBFS | A 0.00, B −216.0 dBFS |
| solo-member-keeps-bus | source (`mod.rs` `update_solo`) | as-source | A (in g) soloed: A 0.00, B (in g) −331.1, C −337.1 dBFS | A 0.00, B −216.0, C −341.3 |
| solo-bus-keeps-feeders | source | as-source | g soloed: A (routed) 0.00, B (Post send) 0.00, C −329.3 dBFS | A, B 0.00, C −337.6 |
| solo-sender-silences-fx-return | source | as-source | A (sender) soloed: A's return −337.8 dBFS, B 0.00 | return −342.7, B 0.00 |
| solo-pre-send-from-silenced-unit-heard | source | as-source | A (into G) soloed, B Pre-sends into G: A 0.00, B 0.00, C −329.3 dBFS | A, B 0.00, C −337.6 |
| solo-on-master-silences-nothing | source (`mod.rs:929-938`) | as-source | master soloed: A, B, C 0.00 dB | the same |
| solo-nested-keeps-both-buses | source | as-source | A two buses deep soloed: A 0.00, B −331.1, C −337.1 dBFS | A 0.00, B −216.0, C −341.3 |
| solo-master-strip-applied | source | as-source | master −6, A soloed: A −6.00 dB, B −337.7 dBFS | A −6.00, B −206.1 |

At 44.1 kHz the 660 Hz bin reads −206 to −216 dBFS where 48 kHz reads about −331, far under −120 either way; the
cause (inferred, not measured) is float leakage from the 440 Hz tone.

### Delay compensation (15 rows)

| row | authority | expected | 48 kHz | 44.1 kHz |
| --- | --- | --- | --- | --- |
| latency-script-delays | source (the rig) | as-source | 2400 frames (expected 2400) | 2205 (2205) |
| pdc-timeline-baseline | source (the rig) | as-source | onset at frame 12000 (expected 12000) | 11025 (11025) |
| pdc-unit-to-bus-80 | manual ("What is delay compensation?") | as-claimed | lag 0 frames | the same |
| pdc-on-bus | manual | as-claimed | lag 0 | the same |
| pdc-fx-return-pre-split | manual | as-claimed | lag 0 | the same |
| pdc-fx-return-post-single-peak | manual | as-claimed | L / R: 1 peak, amplitude 0.75 (expected 0.75) | the same |
| pdc-nested-bus | manual | as-claimed | lag 0 | the same |
| pdc-at-cap-100 | manual | as-claimed | lag 0 | the same |
| pdc-past-cap-150 | manual | as-claimed | lag 2400 frames (+50 ms, expected 2400) | 2205 (2205) |
| pdc-past-cap-dry-on-timeline | manual | as-claimed | dry onset at frame 12000 | 11025 |
| pdc-chain-40-40 | manual ("their delays add up") | as-claimed | lag 0 | the same |
| pdc-chain-60-60 | manual | as-claimed | lag 960 frames (+20 ms) | 882 (882) |
| pdc-stems-start-in-time | manual | as-claimed | latent stem against dry stem 0 frames; dry stem onset 12000 | 0; 11025 |
| pdc-metronome-under-cap | manual | as-claimed | click lag 0 (reference onset 24000) | 0 (22050) |
| pdc-metronome-past-cap | manual | as-claimed | click lag 0 (reference onset 24000) | 0 (22050) |

### Positive controls (11 rows)

| row | reader | expected | 48 kHz | 44.1 kHz |
| --- | --- | --- | --- | --- |
| control-pan-vs-centre | level | differs | −6.02 dB, expected 0.00 | the same |
| control-send-vs-unity | level | differs | L / R −12.00 dB, expected 0.00 | the same |
| control-bus-effect-not-sum-of-parts | sum | differs | largest difference 0.992; parts' sum 2.70 dB RMS against the whole | 0.993; 2.70 dB |
| control-mute-as-if-off | peak silence | differs | L / R −12.00 dBFS against the −120 line | the same |
| control-solo-as-if-off | tone silence | differs | B 660 Hz −20.00 dBFS against the −120 line | the same |
| control-master-strip-at-unity | tone gain | differs | A 440 Hz −6.00 dB, expected 0.00 (B −337.7 dBFS, companion −6.00) | A −6.00; B −206.1 |
| control-undeclared-delay | lag | differs | 2400 frames, expected 0 | 2205 |
| control-past-cap-as-aligned | lag | differs | 2400 frames, expected 0 | 2205 |
| control-onset-off-timeline | onset | differs | onset 12000, expected 12480 | 11025, expected 11466 |
| control-click-uncompensated | nearest lag | differs | 0 frames, expected −3840 | 0, expected −3528 |
| control-post-return-undeclared | single peak | differs | L / R: 2 peaks, amplitude 0.50, expected 0.75 | the same |

## Findings and questions

The manual rows' predictions come from the manuals; the source rows' predictions (behind findings 2 and 3) were fixed
from the crates before the first run, as the Method says. The lines that explain finding 1 were read after the runs.

### 1. The fader range: the manual says −54..+6 dB, the volume field runs −96..+6 dB (manual)

- Manual, `mixer.md:59-61` (§1.7 Fader): "Adjusts the channel volume in dB. The scale ranges from -54dB to +6dB."
- Schema, `packages/studio/forge-boxes/src/schema/std/AudioUnitBox.ts:15-16`: `volume`, `constraints: {min: -96.0,
  mid: -9.0, max: 6.0, scaling: "decibel"}`.
- Measured: `strip-fader-range` reads `differs` at both rates (schema −96..+6 read at run time).

Read: the manual's bottom is not the field's. Which one is meant is the maintainer's choice; −96 is the bottom of the
installed `volume` field.

Posted as [openDAW#624](https://github.com/andremichelle/openDAW/issues/624): [`drafts/posted-openDAW-624-fader-range.md`](drafts/posted-openDAW-624-fader-range.md).

### 2. The aux send's header comment says "PRE-fader"; the engine honours Pre and Post, default Post (source comment)

- `crates/engine-env/src/aux_send.rs:1`: "taps a unit's POST-effects / PRE-fader buffer".
- `crates/engine/src/audio_unit/routing.rs:401-402`: a send whose `routing` is Post taps `wired.strip()`, any other
  `wired.pre_strip()`; `crates/engine/src/audio_unit/mod.rs:129`: `SEND_ROUTING_POST = 1`.
- Measured: a Pre send ignores the source's fader, pan and mute (0.00 dB with the source at −12 dB, panned +1, or
  muted); a Post send follows them (−12.00 dB, left −inf, muted −inf); a send with no routing written behaves as Post
  (`flow-routing-default-post`, `flow-post-send-follows-fader`). The mixer manual's "Sends tap signal to buses
  (post-fader)" (`mixer.md:88`) holds for the default.

Read: the comment is stale; the behaviour is as the binding describes. Cosmetic.

Not drafted: the comment is in no published package (neither it nor the `mod.rs:897` one is in `node_modules/@opendaw`),
and nothing an SDK app meets disagrees with the manual (sends default to Post, as `mixer.md:88` says). openDAW#402 is
where Post sends were added, which is likely when the comment went stale (inferred). The `mod.rs:897` comment goes into
the solo draft only as context for question 3.

### 3. Questions: solo behaviours the manual does not describe (source rows, all as the source says)

The manual says only "Solos this channel, muting all non-soloed channels" (`mixer.md:73`) and, for a group bus, that
it has its own solo (`group-bus.md:45`). The engine resolves solo in `update_solo`
(`crates/engine/src/audio_unit/mod.rs:898-981`): with any unit soloed, a strip is silent unless it is soloed, kept by
a walk, or the output unit (`:981`). A soloed unit keeps its OUTPUT chain (routed bus, audio sinks) audible; a soloed
bus keeps its feeders (routed units, aux senders) audible. Three consequences, each measured, each a question of
intent rather than a defect:

- **A soloed sender silences its FX return** (`solo-sender-silences-fx-return`: the return −337.8 dBFS with A soloed,
  0.00 dB with nothing soloed). Sends are not on the output walk, so soloing a track mutes its FX return. Is this
  meant?
- **A Pre send from a unit silenced by solo is still heard through a kept bus**
  (`solo-pre-send-from-silenced-unit-heard`: B, not soloed, Pre-sends into G, which A's solo keeps; B reads 0.00 dB).
  The Pre tap is before the strip's solo silencing. Is a solo meant to let an unsoloed unit through this way?
- **A solo on the master silences nothing** (`solo-on-master-silences-nothing`: A, B, C at 0.00 dB). The output unit's
  `solo` counts toward `has_solo` (`mod.rs:938`), and every unit routed to the master is kept by the soloed bus's
  feeder walk (the master registers its bus, so master-routed units carry it as `routed`). The comment at `mod.rs:897`
  says the output unit "never joins `audio_units`", which the `is_output` field and its use at `:981` contradict. The
  row cannot tell the comment's reading (the master's solo not counted) from the code's (counted, every feeder kept):
  both silence nothing; it guards the third outcome (counted and not walked, which would silence everything).

Posted as [openDAW#625](https://github.com/andremichelle/openDAW/issues/625), the three as questions in one issue:
[`drafts/posted-openDAW-625-solo-questions.md`](drafts/posted-openDAW-625-solo-questions.md).

## Answers (2026-12-17)

Both issues were answered and closed as completed on 2026-12-17.

- **openDAW#624 (fader range):** the field is right; the mixer manual now gives the fader as −96..+6 dB (live on the
  studio site). The row's figure is the manual text quoted in `strip.ts`, not read at run time, so `strip-fader-range`
  keeps reading `differs` until the claim is updated. Do that at the next SDK upgrade, once the checkout (pinned to the
  installed release) carries the corrected `mixer.md`; the expected count becomes `61,0,0`.
- **openDAW#625 (solo questions):** the behaviour changes, to "as in other DAWs": (1) a soloed track keeps the FX buses
  it sends to audible; (2) a track silenced by solo is silent in full, its Pre sends and audio sinks included, so it
  no longer reaches the mix through a kept bus; (3) the master has no solo of its own, its solo field no longer counts.
  The mixer manual describes it. On DEV now, in the next release. On the release that ships it, expect
  `solo-sender-silences-fx-return`, `solo-pre-send-from-silenced-unit-heard` and possibly
  `solo-on-master-silences-nothing` to read `differs`: that is the change landing, not a defect. Re-read `update_solo`
  and the new manual text, then rewrite those rows (as manual rows where the manual now states the rule) and their
  Node tests; check the other solo rows and the Pre-send rows against the new rule too.

## What the plug-in delay compensation page guards, and what this audit adds

`plugin-delay-compensation-debug-demo.html` renders one track dry and the same track with a look-ahead Compressor or
Maximizer in SEPARATE offline renders and reads the lag between them. Because the offline worker trims the reported
latency from the start of every render, that lag is 0 whenever the device's reported latency equals its real delay,
whatever the junctions do. So the page guards that a device reports what it delays (a look-ahead that reported 0, or
reported more than it buffers, would read a lag: reasoned from the trim, not measured on a misreporting device), not
junction alignment. Junction alignment across routing (unit to
bus, bus inserts, FX returns Pre and Post, nesting, the cap, chains, stems, the metronome) is this audit's `pdc-*`
rows, each read inside one render.

## Not covered

- **Approaches not taken.** This offline page was chosen: deterministic, both rates, beside the other offline audits,
  and the offline worker runs the same engine (strip, sends, solo and compensation are engine-side). A live page
  tapping the output adds only real-time behaviour (de-clicks, toggles during play) and needs a real click, an
  uncovered window and tolerances: deferred. Node tests rendering through `engine.wasm` are ruled out for now: upstream
  does render through the wasm engine in Node (`core-wasm/test/delay-compensation.test.ts`, covering master, bus, send,
  stems and Werkstatt under the cap), but the repo's skill documents only sync and checksum in Node.
- **The other half of the cap claim**: "the other paths are delayed by the full 100 ms and no more" is the trimmed
  latency itself, invisible in an offline render's audio. Deferred to a live arm.
- **"Automation on devices after a delaying device follows its delayed audio"**: deferred with automation (a later
  live arm, or the modulation and automation audit).
- Live behaviour (toggling solo or mute mid-playback, de-click ramps, adding a send while playing), automation and
  modulation of mixer parameters, sidechains, audio sinks, effect composites (the FX containers audit), the mastering
  panel, metering and the UI-only manual items.

## Reading a later run

Expect `data-counts="60,1,0"` at both page rates: every row OK except `strip-fader-range` (`differs`, schema −96..+6
against the manual's −54..+6). Any other row not OK, or an errored row, is the finding (an `error` on the Pre-send pan
or mute rows can be the engine, see "Reading the rows"). `strip-fader-range` turning OK is the manual or the schema
changed: change the finding here. A solo question answered by a change of behaviour shows as its source row reading
`differs`: re-read the source, then the row. The expectations are the manuals' claims and the source's rules, not a
register of a previous run, so there is nothing to accept.

## SDK 0.1.9 (2026-12-18)

openDAW#624 and #625 as answered above. With the rows untouched the audit read 58, 3, 0
(`mixer-routing-summary-1797615169261.json`, 48 kHz): `strip-fader-range`, `solo-sender-silences-fx-return` and
`solo-pre-send-from-silenced-unit-heard`, the change landing. The rows follow the corrected manual (`mixer.md` §1.7, §1.9):

- `strip-fader-range` quotes −96..+6 dB;
- `solo-sender-keeps-fx-return` (was `…-silences-…`): the soloed sender's return at 0 dB;
- `solo-silences-pre-send` (was `solo-pre-send-from-silenced-unit-heard`): B, not soloed, silent through the kept bus; its
  companion with nothing soloed reads B at +6.02 dB (its own output plus the Pre send), which proves the send reaches G;
- `solo-on-master-does-not-count` (new): with A and the master soloed, B is silent, which tells "not counted" from "counted
  and every feeder kept"; `solo-on-master-silences-nothing` could not.
- `solo-bus-drops-member-fx-return` (new): a soloed bus keeps its member but not the FX bus the member sends to
  ([its own note](../2026-12-18-solo-bus-member-fx-return/note.md)).
- `solo-sink-track-keeps-bus`, `solo-sink-bus-keeps-track`, `solo-silences-sink` (new): solo treats a Sink like a routing
  (sink.md §4), and a unit silenced by solo feeds no bus through its Sink.

**Expected from 0.1.9 on:** 66 rows, `data-counts="66,0,0"` at both page rates (measured so:
`mixer-routing-summary-1797621502423.json` at 48 kHz, `mixer-routing-summary-1797621503432.json` at 44.1 kHz, the Mac's
output device at 44.1 kHz).

## SDK 0.1.10 (2026-12-21)

openDAW#643 answered (`2ff444681`, [its note](../2026-12-18-solo-bus-member-fx-return/note.md)): a soloed bus keeps its
members' FX returns, `mixer.md` §1.9 says so, and the engine and the main-thread `Mixer` follow. The rows follow the manual:

- `solo-bus-keeps-member-fx-return` (was `solo-bus-drops-member-fx-return`, now `manual`): A into g with a send to fx, g
  soloed, A at +3.53 dB (both paths), B silent;
- `solo-bus-sender-drops-other-fx-return` (new, `source`): a unit whose output goes to the muted dry bus and that sends
  into g and into fx, g soloed, reads 0 dB (through g alone): the commit's "A unit that only sends into the bus stays
  audible, its other FX returns do not".

**Expected from 0.1.10 on:** 67 rows, `data-counts="67,0,0"` at both page rates (measured so on 2026-12-21, Chrome 159
through Playwright, the Mac's output device at 44.1 kHz: `mixer-routing-summary-1797876367810.json` at 48 kHz, `mixer-routing-summary-1797876367841.json` at 44.1 kHz).
