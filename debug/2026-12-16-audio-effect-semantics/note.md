# Audio effect semantics: the manuals' claims, measured offline

**On 0.1.9 (2026-12-18):** every finding is answered and the rows follow; 197 of 197 rows OK at both page rates. See
[SDK 0.1.9](#sdk-019-2026-12-18). The sections before it are the record of 0.1.7.

**Status:** measured. 193 of 197 rows OK at both page rates, 0 errored. The four rows not OK are findings: the Gate
manual's Threshold and Attack ranges (the manual is older than the schema), Fold's oversampling choices (the
schema's description is wrong, the manual right) and the Delay's Wet level (every echo, the first included, passes the
0.96 gain the manual places in the feedback loop). One manual-only finding beside them (the Crusher's level counts).
Posted 2026-12-16: [openDAW#623](https://github.com/andremichelle/openDAW/issues/623) (Gate, Fold, Crusher;
[`drafts/posted-openDAW-623-manual-ranges.md`](./drafts/posted-openDAW-623-manual-ranges.md)) and [openDAW#622](https://github.com/andremichelle/openDAW/issues/622) (Delay;
[`drafts/posted-openDAW-622-delay-wet.md`](./drafts/posted-openDAW-622-delay-wet.md)). A standing
check after SDK upgrades (deterministic, no hardware, about 19 seconds per rate).
**SDK:** `@opendaw/studio-sdk@0.1.7` (openDAW checkout at `a829cd07f`, the release commit).
**Page:** [`audio-effect-semantics-audit-debug-demo.html`](../../audio-effect-semantics-audit-debug-demo.html)
`[?rate=48000|44100][&row=all|<id>][&device=all|<device>]`, a real click on Run audit once "Ready" shows.
**Code:** rows `src/lib/audit/audioEffectSemanticsRows.ts` (range rows) and `src/lib/audit/audioEffectSemanticsRows/`
(`dynamics.ts`, `filtersDelay.ts`, `colour.ts`, `controls.ts`, `insertDevice.ts`), judges
`audioEffectSemanticsJudges.ts`, readers `audioEffectSemanticsReaders.ts`, signals `audioEffectSemanticsSignals.ts`
(Node tests beside each), page `src/demos/effects/audio-effect-semantics-audit-debug-demo.tsx`.

## Question

The openDAW manuals of the stock audio effects (`packages/app/manual/public/devices/audio/<device>.md` in the
checkout) state numbers: ranges, "2:1 turns 10 dB over the threshold into 5 dB over", "+12 dB boost gives −6 dB
post-gain", "0 %: no modulation", "0.96x in the feedback loop". Nothing here checked them (the MIDI effects have their
semantics audit, the audio containers theirs, the devices inside none), and twice before a MIDI manual was the wrong
side (openDAW#524, #525). Does the engine keep each numeric claim of the first ten devices: Compressor, Gate,
Maximizer, Revamp, Delay, Crusher, Stereo Tool, Tidal, Fold, Waveshaper?

## Method

- **The manual is the claim.** Each row is one claim with its manual section in the row's `claim`; its prediction and
  tolerance come from the manual's own numbers, fixed before the first run, never from a crate. Where the manual gives
  no figure the row is `reported`: the figure is shown and never fails. The crates were read only afterwards, to
  explain the rows that are not OK.
- **Rig** (shared with the FX containers audit, `prepareRenderCopy` in `src/lib/audit/fxContainers.ts`): one Tape unit
  plays a signal generated in memory at the page rate (no assets). Every render is `renderOfflineSlice(project, 0,
  seconds, rate, { mutateCopy })`; the copy gets the row's tempo (120 bpm unless the row says otherwise; the Delay and
  Tidal tempo rows also run at 90), the signal as one region from 0, loses its master Maximizer (exactly one, or the
  row errors), and the row's build runs on the copy's own unit. Effects go in through the adapter layer
  (`insertDevice`), parameters through `src/lib/deviceFields.ts`. Each render row has a reference render (the bare
  unit unless the row builds its own; bare renders are shared per signal and tempo within a run) and one or more
  renders, then a judge.
- **Range rows** render nothing: the page inserts the device on a `project.copy()` and compares the manual's range
  with what the installed SDK describes (`SchemaParameters.describe`, read at run time; for a `decibel` mapping the
  manual's −∞ against the mapping's bottom). A field `describe` leaves out (Revamp's deprecated output gain, the Stereo
  Tool's panning law, Fold's oversampling) is read through the box's run-time schema or reported.
- **Signals:** sines on both channels (997 Hz for the Crusher, so no window lines up with its hold); `steps` (a sine
  whose level steps, the phase running on); single-sample impulses at −20 dBFS for delays and lags; a stereo probe
  (different content on L and R) for the Stereo Tool; transients at about −20 dBFS at least 1 s into the render
  (past any start-up and delay-time interpolation), analysis windows holding whole cycles at both rates.
- **Readers:** peak and RMS level over a window after a settle; a single-bin DFT for a tone or a harmonic; lag by
  `bestLag` around an impulse and echo peaks for times and ratios; distinct-value count and grid distance (Crusher
  bits); mean sample-and-hold run (Crusher rate); out/in gain at the carrier's crests, envelope period, phase and a
  straight-line fit (Tidal); sample-exact comparison (first differing frame, largest |Δ|).
- **Judges and statuses:** `as-claimed`, `differs`, `reported`; a throw (build, render or judge) or a failed level
  floor is an `error` row. A row is OK when its status is its `expected`. Tolerances: levels 0.1 dB unless the row
  states one (shelves 0.5 dB, pass-filter slopes 0.5 dB × order, the Maximizer ceiling 0.2 dB; a band of levels, as
  in the Compressor's above-threshold rows, widened by 0.1 dB at each edge), times one frame,
  "bit-identical" exact.
- **Level floors on both sides:** every judged channel, of the reference AND of the output, must peak at −60 dBFS or
  more (`LEVEL_FLOOR_DB`), or the row errors; a claim of silence on one channel is floored on the other. No row of the
  kind "L = R", "on the grid" or "harmonic under −80 dB" can pass on a silent output (the Freeze vs Bounce lesson).
- **Positive controls**, one per judge kind except `custom` (many different functions), `renders-differ` (its rows
  are themselves the controls of bit-identical claims, e.g. `compressor-auto-attack-off-control`) and `reported`
  (never fails), each built to fail its judge and expected `differs`: sample-exact (Crusher
  at 4 bits judged bit-identical), level (Stereo Tool −6 dB judged as 0 dB), lag (a 100 ms Delay judged as lag 0), grid
  (Crusher at 16 bits judged on the 4-bit grid), harmonic (Waveshaper Asymmetric judged symmetric), period (Tidal 1/4
  judged as 1/8), render-equal (two different renders judged equal). Beside them `bare-unit-identity`: the bare unit
  plays its source exactly, so the rig adds nothing.

### Design calls (from the spec, kept here)

- **No register.** The expectations are the manuals' claims, not a previous run, so there is nothing to accept;
  unpredicted drift in a `reported` figure is not caught (a saved per-rate register, the MIDI semantics pattern, is the
  plan for a second batch where nothing can be predicted: reverbs, Vocoder, NeuralAmp).
- **Compressor detector not assumed** (the manual does not say peak or RMS): a sine 4 dB over the threshold must be
  reduced by between `1·(1 − 1/R)` and `4·(1 − 1/R)` dB, and well above the threshold the output must rise `1/R` dB per
  input dB; the absolute offset against `T + (in − T)/R` is `reported`.
- **Gate hold** judged on the manual's explicit wording ("stays open for at least the specified duration after
  opening"): a 50 ms burst, then at once a pilot tone under threshold − return; how long the gate holds after a drop
  that follows a long tone is `reported`.
- **Delay 1/1** (2 s at 120 bpm) is `reported`, under the manual's ambiguous "1000 ms or 1/1 note" maximum.
- **Crusher level counts** `reported` beside the manual's "2 / 15 / 255 levels": the grid rows judge the manual's
  formula, the count is the manual-only finding below.
- **Fold's oversampling choices** read as `reported` while the SDK gives no run-time labels for them; the alias-energy
  row and the crate settle which index is which (finding below).
- **Deliberately left out:** the other audio effects (Reverb, Dattorro Reverb, Convolver, Vocoder, Autotune, Tuner,
  NeuralAmp, Corrode, Sink, WebCLAP, Werkstatt); every sidechain claim (Compressor, Gate); live playback and
  automation; every smoothing or interpolation time ("20 ms smoothing", "0.5 s interpolation": live behaviour, not an
  offline render of fixed settings); the Delay's feedback filter at 0 % (cannot be isolated from the feedback ratio,
  which the 0.96 row covers) and its limiter's 50 / 250 ms; the Crusher's 1000 Hz anti-alias floor; the Maximizer's
  meter range and the Stereo Tool's Auto Gain (UI).

## Runs

2026-12-16, Playwright's Chrome (159) on the dev server, a real click on Run audit. The Mac's default output (MacBook
Pro Speakers) at 44.1 kHz, read after the runs (offline-only: the device rate is not part of the footing, so the two
page rates are the standing sweep). Summaries in `.verify-output/`: `audio-effect-semantics-summary-1797461285529.json`
(48 kHz, 18.9 s) and `audio-effect-semantics-summary-1797461312612.json` (44.1 kHz, 18.8 s). Counts (ok / not ok /
errored): **193 / 4 / 0** at both rates. Every not-OK row reads the same at both rates.

The full table, grouped by device; "the same" when the 44.1 kHz figure reads like the 48 kHz one. Not-OK statuses in
bold; `reported` rows and the controls name their status.

### Harness (1 row)

| row | expected | 48 kHz | 44.1 kHz |
| --- | --- | --- | --- |
| bare-unit-identity | as-claimed | max \|out − source\| 0.00e+0 (tolerance 1e-6) | the same |

### Compressor (31 rows)

| row | expected | 48 kHz | 44.1 kHz |
| --- | --- | --- | --- |
| range-compressor-threshold | as-claimed | -60..0 dB (1 field; schema -60..0) | the same |
| range-compressor-ratio | as-claimed | 1..24 :1 (1 field; schema 1..24) | the same |
| range-compressor-knee | as-claimed | 0..24 dB (1 field; schema 0..24) | the same |
| range-compressor-makeup | as-claimed | -40..40 dB (1 field; schema -40..40) | the same |
| range-compressor-attack | as-claimed | 0..100 ms (1 field; schema 0..100) | the same |
| range-compressor-release | as-claimed | 5..1500 ms (1 field; schema 5..1500) | the same |
| range-compressor-input-gain | as-claimed | -30..30 dB (1 field; schema -30..30) | the same |
| range-compressor-mix | as-claimed | 0..100 % (1 field; schema 0..100) | the same |
| compressor-ratio-1 | as-claimed | 0.00 dB (expected 0.00 ± 0.10) | the same |
| compressor-below-threshold-r2 | as-claimed | 0.00 dB (expected 0.00 ± 0.10) | the same |
| compressor-below-threshold-r4 | as-claimed | 0.00 dB (expected 0.00 ± 0.10) | the same |
| compressor-below-threshold-r24 | as-claimed | 0.00 dB (expected 0.00 ± 0.10) | the same |
| compressor-above-threshold-r2 | as-claimed | reduced by 2.00 dB (expected 0.50..2.00, ±0.1 dB at each edge) | the same |
| compressor-above-threshold-r4 | as-claimed | reduced by 3.00 dB (expected 0.75..3.00, ±0.1 dB at each edge) | reduced by 2.99 dB (expected 0.75..3.00, ±0.1 dB at each edge) |
| compressor-above-threshold-r24 | as-claimed | reduced by 3.83 dB (expected 0.96..3.83, ±0.1 dB at each edge) | reduced by 3.82 dB (expected 0.96..3.83, ±0.1 dB at each edge) |
| compressor-slope-r2 | as-claimed | output rose 2.50 dB for 5.00 dB in (0.5001 dB/dB; expected 0.5000, ±0.1 dB on the rise) | the same |
| compressor-slope-r4 | as-claimed | output rose 1.25 dB for 5.00 dB in (0.2501 dB/dB; expected 0.2500, ±0.1 dB on the rise) | the same |
| compressor-slope-r24 | as-claimed | output rose 0.21 dB for 5.00 dB in (0.0418 dB/dB; expected 0.0417, ±0.1 dB on the rise) | the same |
| compressor-offset-reported | reported | reported: in -10.00 dBFS, out -17.50 dBFS, 0.00 dB from T + (in − T)/R (peak) | reported: in -10.00 dBFS, out -17.49 dBFS, 0.01 dB from T + (in − T)/R (peak) |
| compressor-makeup | as-claimed | 6.00 dB (expected 6.00 ± 0.10) | the same |
| compressor-auto-makeup-adds | as-claimed | 6.00 dB (expected 6.00 ± 0.10) | the same |
| compressor-input-gain | as-claimed | 0.00 dB apart (expected 0 ± 0.1) | the same |
| compressor-mix-0 | as-claimed | bit-identical | the same |
| compressor-auto-attack | as-claimed | bit-identical | the same |
| compressor-auto-attack-off-control | as-claimed | differ from frame 48001, max \|diff\| 8.19e-1 | differ from frame 44101, max \|diff\| 8.19e-1 |
| compressor-auto-release | as-claimed | bit-identical | the same |
| compressor-auto-release-off-control | as-claimed | differ from frame 13, max \|diff\| 2.57e-2 | differ from frame 12, max \|diff\| 2.57e-2 |
| compressor-lookahead-lag | as-claimed | lag 0 frames (expected 0 ± 1) | the same |
| compressor-lookahead-early | as-claimed | 2.10 dB quieter with lookahead in the 4 ms before the step | 2.09 dB quieter with lookahead in the 4 ms before the step |
| compressor-knee-reported | reported | reported: reduction at the threshold: knee 0 0.00 dB, knee 12 1.12 dB | the same |
| compressor-mix-50-reported | reported | reported: dry -10.00, wet -17.50, 50 % -12.96 dBFS (-0.00 dB from a linear amplitude blend) | reported: dry -10.00, wet -17.49, 50 % -12.96 dBFS (-0.00 dB from a linear amplitude blend) |

### Gate (17 rows)

| row | expected | 48 kHz | 44.1 kHz |
| --- | --- | --- | --- |
| range-gate-attack | as-claimed | **differs**: manual 0..50 ms; Attack 0..1000 | the same |
| range-gate-hold | as-claimed | 0..500 ms (1 field; schema 0..500) | the same |
| range-gate-release | as-claimed | 1..2000 ms (1 field; schema 1..2000) | the same |
| range-gate-threshold | as-claimed | **differs**: manual -60..0 dB; Threshold -80..0 | the same |
| range-gate-return | as-claimed | 0..24 dB (1 field; schema 0..24) | the same |
| range-gate-floor | as-claimed | −∞..0 dB (1 field; schema −∞ (lowest finite -72)..0) | the same |
| gate-above-threshold | as-claimed | 0.00 dB (expected 0.00 ± 0.10) | the same |
| gate-floor-minimum-silent | as-claimed | peak -891.05 dBFS while closed, -869.05 dB against the input (silent: under -100 dBFS) | the same |
| gate-floor-default-reported | reported | reported: closed: peak -94.00 dBFS, -72.00 dB against the input | the same |
| gate-floor-0-bypass | as-claimed | bit-identical | the same |
| gate-floor-minus-20 | as-claimed | -20.00 dB (expected -20.00 ± 0.10) | the same |
| gate-hysteresis-return-6 | as-claimed | 0.00 dB (expected 0.00 ± 0.10) | the same |
| gate-hysteresis-return-0 | as-claimed | -30.00 dB (expected -30.00 ± 0.10) | the same |
| gate-hold | as-claimed | at unity for 262.0 ms after opening (at least 200 expected, one-cycle resolution); tail −inf dB, peak −inf dBFS (floor −inf: silent under -100 dBFS) | the same |
| gate-hold-after-long-tone-reported | reported | reported: opens 0.3 ms after the rise; at unity for 212.3 ms after the drop | reported: opens 0.2 ms after the rise; at unity for 212.2 ms after the drop |
| gate-inverse | as-claimed | 1–1.95 s -30.00 dB (expected -30.00); 3–3.95 s 0.00 dB (expected 0.00) | the same |
| gate-detector-reported | reported | reported: opens 0.3 ms after the rise; at unity for 12.2 ms after the drop | reported: opens 0.2 ms after the rise; at unity for 12.2 ms after the drop |

### Maximizer (8 rows)

| row | expected | 48 kHz | 44.1 kHz |
| --- | --- | --- | --- |
| range-maximizer-threshold | as-claimed | -24..0 dB (1 field; schema -24..0) | the same |
| maximizer-lookahead-ceiling | as-claimed | input peak 6.00 dBFS, output peak -0.00 dBFS (ceiling 0.00) | the same |
| maximizer-no-lookahead-overshoot-reported | reported | reported: output peak 5.05 dBFS (input peak +6 dBFS) | reported: output peak 5.01 dBFS (input peak +6 dBFS) |
| maximizer-threshold-boost | as-claimed | peak -0.00 dBFS (expected 0.00 ± 0.2) | the same |
| maximizer-under-threshold-reported | reported | reported: output peak -6.00 dBFS (input −18) | the same |
| maximizer-lag-lookahead-on | as-claimed | lag 0 frames (expected 0 ± 1) | the same |
| maximizer-lag-lookahead-off | as-claimed | lag 0 frames (expected 0 ± 1) | the same |
| maximizer-timing-reported | reported | reported: settled 0.3 ms after the rise; recovered to 1/e 119.3 ms after the fall | reported: settled 0.2 ms after the rise; recovered to 1/e 119.8 ms after the fall |

### Revamp (23 rows)

| row | expected | 48 kHz | 44.1 kHz |
| --- | --- | --- | --- |
| range-revamp-frequency | as-claimed | 20..20000 Hz (7 fields; schema 20..20000) | the same |
| range-revamp-gain | as-claimed | -24..24 dB (5 fields; schema -24..24) | the same |
| range-revamp-q | as-claimed | 0.01..10 (5 fields; schema 0.01..10) | the same |
| range-revamp-order | as-claimed | 4 choices as the manual lists them (2 fields) | the same |
| range-revamp-output-gain | reported | reported: not exposed by SchemaParameters.describe: the schema's top-level output gain is deprecated (describe leaves deprecated fields out) and no manual documents it | the same |
| revamp-all-disabled | as-claimed | bit-identical | the same |
| revamp-low-bell-gain | as-claimed | render 0 1000 Hz 6.00 dB (expected 6.00 ± 0.1); render 1 1000 Hz -12.00 dB (expected -12.00 ± 0.1); render 2 1000 Hz 24.00 dB (expected 24.00 ± 0.1) | the same |
| revamp-mid-bell-gain | as-claimed | render 0 1000 Hz 6.00 dB (expected 6.00 ± 0.1); render 1 1000 Hz -12.00 dB (expected -12.00 ± 0.1); render 2 1000 Hz 24.00 dB (expected 24.00 ± 0.1) | the same |
| revamp-high-bell-gain | as-claimed | render 0 1000 Hz 6.00 dB (expected 6.00 ± 0.1); render 1 1000 Hz -12.00 dB (expected -12.00 ± 0.1); render 2 1000 Hz 24.00 dB (expected 24.00 ± 0.1) | the same |
| revamp-bells-in-series | as-claimed | 1000 Hz 12.00 dB (expected 12.00 ± 0.1) | the same |
| revamp-low-shelf | as-claimed | 100 Hz 6.00 dB (expected 6.00 ± 0.5); 10000 Hz 0.00 dB (expected 0.00 ± 0.5) | the same |
| revamp-high-shelf | as-claimed | 10000 Hz 6.00 dB (expected 6.00 ± 0.5); 100 Hz 0.00 dB (expected 0.00 ± 0.5) | the same |
| revamp-high-pass-cutoff | as-claimed | 2000 Hz -3.01 dB (expected -3.01 ± 0.2) | the same |
| revamp-low-pass-cutoff | as-claimed | 200 Hz -3.01 dB (expected -3.01 ± 0.2) | the same |
| revamp-high-pass-slope-12 | as-claimed | 1000 Hz -12.37 dB (expected -12.30 ± 0.5); 500 Hz -24.19 dB (expected -24.10 ± 0.5) | 1000 Hz -12.39 dB (expected -12.30 ± 0.5); 500 Hz -24.21 dB (expected -24.10 ± 0.5) |
| revamp-high-pass-slope-24 | as-claimed | 1000 Hz -24.75 dB (expected -24.61 ± 1); 500 Hz -48.38 dB (expected -48.20 ± 1) | 1000 Hz -24.78 dB (expected -24.61 ± 1); 500 Hz -48.42 dB (expected -48.20 ± 1) |
| revamp-high-pass-slope-36 | as-claimed | 1000 Hz -37.12 dB (expected -36.91 ± 1.5); 500 Hz -72.58 dB (expected -72.30 ± 1.5) | 1000 Hz -37.16 dB (expected -36.91 ± 1.5); 500 Hz -72.63 dB (expected -72.30 ± 1.5) |
| revamp-high-pass-slope-48 | as-claimed | 1000 Hz -49.50 dB (expected -49.22 ± 2); 500 Hz -96.77 dB (expected -96.40 ± 2) | 1000 Hz -49.55 dB (expected -49.22 ± 2); 500 Hz -96.84 dB (expected -96.40 ± 2) |
| revamp-low-pass-slope-12 | as-claimed | 400 Hz -12.31 dB (expected -12.30 ± 0.5); 800 Hz -24.11 dB (expected -24.10 ± 0.5) | 400 Hz -12.31 dB (expected -12.30 ± 0.5); 800 Hz -24.12 dB (expected -24.10 ± 0.5) |
| revamp-low-pass-slope-24 | as-claimed | 400 Hz -24.61 dB (expected -24.61 ± 1); 800 Hz -48.23 dB (expected -48.20 ± 1) | 400 Hz -24.62 dB (expected -24.61 ± 1); 800 Hz -48.23 dB (expected -48.20 ± 1) |
| revamp-low-pass-slope-36 | as-claimed | 400 Hz -36.92 dB (expected -36.91 ± 1.5); 800 Hz -72.34 dB (expected -72.30 ± 1.5) | 400 Hz -36.92 dB (expected -36.91 ± 1.5); 800 Hz -72.35 dB (expected -72.30 ± 1.5) |
| revamp-low-pass-slope-48 | as-claimed | 400 Hz -49.23 dB (expected -49.22 ± 2); 800 Hz -96.46 dB (expected -96.40 ± 2) | 400 Hz -49.23 dB (expected -49.22 ± 2); 800 Hz -96.47 dB (expected -96.40 ± 2) |
| revamp-matched-channels | as-claimed | L and R bit-identical | the same |

### Delay (42 rows)

| row | expected | 48 kHz | 44.1 kHz |
| --- | --- | --- | --- |
| range-delay-pre-ms | as-claimed | 0..1000 ms (2 fields; schema 0..1000) | the same |
| range-delay-pre-sync | as-claimed | 20 choices as the manual lists them plus Off (2 fields) | the same |
| range-delay-ms | as-claimed | 0..1000 ms (1 field; schema 0..1000) | the same |
| range-delay-fractions | as-claimed | 20 choices as the manual lists them plus Off (1 field) | the same |
| range-delay-feedback | as-claimed | 0..100 % (1 field; schema 0..100) | the same |
| range-delay-cross | as-claimed | 0..100 % (1 field; schema 0..100) | the same |
| range-delay-lfo-speed | as-claimed | 0.1..5 Hz (1 field; schema 0.1..5) | the same |
| range-delay-lfo-depth | as-claimed | 0..50 ms (1 field; schema 0..50) | the same |
| range-delay-filter | as-claimed | -100..100 % (1 field; schema -100..100) | the same |
| range-delay-dry | as-claimed | -72..0 dB (1 field; schema −∞ (lowest finite -72)..0) | the same |
| range-delay-wet | as-claimed | -72..0 dB (1 field; schema −∞ (lowest finite -72)..0) | the same |
| delay-fraction-1-128 | as-claimed | echo 750 frames (15.625 ms) after the input; expected 750 ± 1 (1/128 at 120 bpm, 15.625 ms) | echo 689 frames (15.624 ms) after the input; expected 689 ± 1 (1/128 at 120 bpm, 15.625 ms) |
| delay-fraction-1-96 | as-claimed | echo 1000 frames (20.833 ms) after the input; expected 1000 ± 1 (1/96 at 120 bpm, 20.833 ms) | echo 919 frames (20.839 ms) after the input; expected 919 ± 1 (1/96 at 120 bpm, 20.833 ms) |
| delay-fraction-1-64 | as-claimed | echo 1500 frames (31.250 ms) after the input; expected 1500 ± 1 (1/64 at 120 bpm, 31.250 ms) | echo 1378 frames (31.247 ms) after the input; expected 1378 ± 1 (1/64 at 120 bpm, 31.250 ms) |
| delay-fraction-1-48 | as-claimed | echo 2000 frames (41.667 ms) after the input; expected 2000 ± 1 (1/48 at 120 bpm, 41.667 ms) | echo 1837 frames (41.655 ms) after the input; expected 1838 ± 1 (1/48 at 120 bpm, 41.667 ms) |
| delay-fraction-1-32 | as-claimed | echo 3000 frames (62.500 ms) after the input; expected 3000 ± 1 (1/32 at 120 bpm, 62.500 ms) | echo 2756 frames (62.494 ms) after the input; expected 2756 ± 1 (1/32 at 120 bpm, 62.500 ms) |
| delay-fraction-1-24 | as-claimed | echo 4000 frames (83.333 ms) after the input; expected 4000 ± 1 (1/24 at 120 bpm, 83.333 ms) | echo 3675 frames (83.333 ms) after the input; expected 3675 ± 1 (1/24 at 120 bpm, 83.333 ms) |
| delay-fraction-3-64 | as-claimed | echo 4500 frames (93.750 ms) after the input; expected 4500 ± 1 (3/64 at 120 bpm, 93.750 ms) | echo 4134 frames (93.741 ms) after the input; expected 4134 ± 1 (3/64 at 120 bpm, 93.750 ms) |
| delay-fraction-1-16 | as-claimed | echo 6000 frames (125.000 ms) after the input; expected 6000 ± 1 (1/16 at 120 bpm, 125.000 ms) | echo 5512 frames (124.989 ms) after the input; expected 5513 ± 1 (1/16 at 120 bpm, 125.000 ms) |
| delay-fraction-1-12 | as-claimed | echo 8000 frames (166.667 ms) after the input; expected 8000 ± 1 (1/12 at 120 bpm, 166.667 ms) | echo 7350 frames (166.667 ms) after the input; expected 7350 ± 1 (1/12 at 120 bpm, 166.667 ms) |
| delay-fraction-3-32 | as-claimed | echo 9000 frames (187.500 ms) after the input; expected 9000 ± 1 (3/32 at 120 bpm, 187.500 ms) | echo 8269 frames (187.506 ms) after the input; expected 8269 ± 1 (3/32 at 120 bpm, 187.500 ms) |
| delay-fraction-1-8 | as-claimed | echo 12000 frames (250.000 ms) after the input; expected 12000 ± 1 (1/8 at 120 bpm, 250.000 ms) | echo 11025 frames (250.000 ms) after the input; expected 11025 ± 1 (1/8 at 120 bpm, 250.000 ms) |
| delay-fraction-1-6 | as-claimed | echo 16000 frames (333.333 ms) after the input; expected 16000 ± 1 (1/6 at 120 bpm, 333.333 ms) | echo 14700 frames (333.333 ms) after the input; expected 14700 ± 1 (1/6 at 120 bpm, 333.333 ms) |
| delay-fraction-3-16 | as-claimed | echo 18000 frames (375.000 ms) after the input; expected 18000 ± 1 (3/16 at 120 bpm, 375.000 ms) | echo 16537 frames (374.989 ms) after the input; expected 16538 ± 1 (3/16 at 120 bpm, 375.000 ms) |
| delay-fraction-1-4 | as-claimed | echo 24000 frames (500.000 ms) after the input; expected 24000 ± 1 (1/4 at 120 bpm, 500.000 ms) | echo 22050 frames (500.000 ms) after the input; expected 22050 ± 1 (1/4 at 120 bpm, 500.000 ms) |
| delay-fraction-5-16 | as-claimed | echo 30000 frames (625.000 ms) after the input; expected 30000 ± 1 (5/16 at 120 bpm, 625.000 ms) | echo 27562 frames (624.989 ms) after the input; expected 27563 ± 1 (5/16 at 120 bpm, 625.000 ms) |
| delay-fraction-1-3 | as-claimed | echo 32000 frames (666.667 ms) after the input; expected 32000 ± 1 (1/3 at 120 bpm, 666.667 ms) | echo 29400 frames (666.667 ms) after the input; expected 29400 ± 1 (1/3 at 120 bpm, 666.667 ms) |
| delay-fraction-3-8 | as-claimed | echo 36000 frames (750.000 ms) after the input; expected 36000 ± 1 (3/8 at 120 bpm, 750.000 ms) | echo 33075 frames (750.000 ms) after the input; expected 33075 ± 1 (3/8 at 120 bpm, 750.000 ms) |
| delay-fraction-7-16 | as-claimed | echo 42000 frames (875.000 ms) after the input; expected 42000 ± 1 (7/16 at 120 bpm, 875.000 ms) | echo 38587 frames (874.989 ms) after the input; expected 38588 ± 1 (7/16 at 120 bpm, 875.000 ms) |
| delay-fraction-1-2 | as-claimed | echo 48000 frames (1000.000 ms) after the input; expected 48000 ± 1 (1/2 at 120 bpm, 1000.000 ms) | echo 44100 frames (1000.000 ms) after the input; expected 44100 ± 1 (1/2 at 120 bpm, 1000.000 ms) |
| delay-fraction-1-1-reported | reported | reported: echo 2000.000 ms after the input (1/1: 2000 ms) | the same |
| delay-fraction-1-8-90bpm | as-claimed | echo 16000 frames (333.333 ms) after the input; expected 16000 ± 1 (1/8 at 90 bpm, 333.333 ms) | echo 14700 frames (333.333 ms) after the input; expected 14700 ± 1 (1/8 at 90 bpm, 333.333 ms) |
| delay-ms-100 | as-claimed | echo 4800 frames (100.000 ms) after the input; expected 4800 ± 1 (100 ms, 100.000 ms) | echo 4410 frames (100.000 ms) after the input; expected 4410 ± 1 (100 ms, 100.000 ms) |
| delay-pre-delay-left-50 | as-claimed | left echo 7200, right echo 4800 frames after the input: left − right 2400 (expected 2400 ± 1) | left echo 6615, right echo 4410 frames after the input: left − right 2205 (expected 2205 ± 1) |
| delay-feedback-0-single | as-claimed | 1 echo over 60 dB under the first | the same |
| delay-feedback-50-ratio | as-claimed | each repeat -6.38 dB from the last at worst (expected -6.38 = ×0.48 ± 0.1) | the same |
| delay-wet-minus-6 | as-claimed | **differs**: first echo -6.35 dB against the input (expected -6.00 ± 0.1) | the same |
| delay-cross-0 | as-claimed | right channel peak −inf dBFS (silent: under -100) | the same |
| delay-cross-100-ping-pong | as-claimed | sides R L R L; the quieter side at least +inf dB down (expected alternation, 20 dB); first echo on the right | the same |
| delay-lfo-depth-0 | as-claimed | bit-identical | the same |
| delay-lfo-depth-on-control | as-claimed | differ from frame 52852, max \|diff\| 8.19e-2 | differ from frame 48558, max \|diff\| 9.60e-2 |
| delay-dry-minimum-reported | reported | reported: dry at the input's frame: −72 setting -72.00 dB, the bottom −inf dB against the input | the same |

### Crusher (14 rows)

| row | expected | 48 kHz | 44.1 kHz |
| --- | --- | --- | --- |
| range-crusher-crush | as-claimed | 0..100 % (1 field; schema 0..100) | the same |
| range-crusher-bits | as-claimed | 1..16 bits integer (1 field; schema 1..16) | the same |
| range-crusher-boost | as-claimed | 0..24 dB (1 field; schema 0..24) | the same |
| range-crusher-mix | as-claimed | 0..100 % (1 field; schema 0..100) | the same |
| crusher-mix-0 | as-claimed | bit-identical from 1 s | the same |
| crusher-bits-1-grid | as-claimed | largest distance from the 1-bit grid (1/1) 0.00e+0 (tolerance 1e-6); 3 distinct values | the same |
| crusher-bits-4-grid | as-claimed | largest distance from the 4-bit grid (1/15) 7.15e-8 (tolerance 1e-6); 27 distinct values | the same |
| crusher-bits-8-grid | as-claimed | largest distance from the 8-bit grid (1/255) 7.43e-8 (tolerance 1e-6); 455 distinct values | the same |
| crusher-bits-16-grid | as-claimed | largest distance from the 16-bit grid (1/65535) 3.00e-8 (tolerance 1e-6); 11750 distinct values | largest distance from the 16-bit grid (1/65535) 3.00e-8 (tolerance 1e-6); 10814 distinct values |
| crusher-bits-levels-reported | reported | reported: 1 bit: 3 (manual 2); 4 bits: 27 (manual 15); 8 bits: 455 (manual 255); 16 bits: 11750 (manual 65535) | reported: 1 bit: 3 (manual 2); 4 bits: 27 (manual 15); 8 bits: 455 (manual 255); 16 bits: 10814 (manual 65535) |
| crusher-boost-12 | as-claimed | 5.98 dB (expected 6.00 ± 0.10) | the same |
| crusher-crush-100-hold | as-claimed | mean hold 2400.0 frames (rate / 20: 2400.0 ± 5 %) | mean hold 2205.0 frames (rate / 20: 2205.0 ± 5 %) |
| crusher-crush-50-hold | as-claimed | mean hold 69.3 frames (rate / sqrt(nyquist × 20): 69.3 ± 10 %) | mean hold 66.4 frames (rate / sqrt(nyquist × 20): 66.4 ± 10 %) |
| crusher-mix-50-linear | as-claimed | max \|blend − (0.5 dry + 0.5 wet)\| 2.98e-8 (tolerance 1e-5); wet and dry up to 9.87e-2 apart | max \|blend − (0.5 dry + 0.5 wet)\| 2.98e-8 (tolerance 1e-5); wet and dry up to 1.04e-1 apart |

### Stereo Tool (13 rows)

| row | expected | 48 kHz | 44.1 kHz |
| --- | --- | --- | --- |
| range-stereo-tool-volume | as-claimed | -72..12 dB (1 field; schema −∞ (lowest finite -72)..12) | the same |
| range-stereo-tool-panning | as-claimed | -100..100 % (1 field; schema -100..100) | the same |
| range-stereo-tool-stereo | as-claimed | -100..100 % (1 field; schema -100..100) | the same |
| range-stereo-tool-panning-modes | reported | reported: not exposed by SchemaParameters.describe: the panning law (panningMixing) is not an automatable parameter, so its two modes cannot be read | the same |
| stereo-tool-volume-minus-6 | as-claimed | -6.00 dB (expected -6.00 ± 0.10) | the same |
| stereo-tool-neutral | as-claimed | bit-identical from 1 s | the same |
| stereo-tool-invert-left | as-claimed | L negated, R unchanged (max \|diff\| 0.00e+0) | the same |
| stereo-tool-invert-right | as-claimed | R negated, L unchanged (max \|diff\| 0.00e+0) | the same |
| stereo-tool-swap | as-claimed | channels exchanged (max \|diff\| 0.00e+0) | the same |
| stereo-tool-width-minus-100 | as-claimed | L = R; L = 0.500000 × (L + R) of the input (-6.02 dB), residual 2.83e-8 (tolerance 1e-5) | L = R; L = 0.500000 × (L + R) of the input (-6.02 dB), residual 2.79e-8 (tolerance 1e-5) |
| stereo-tool-width-plus-100-reported | reported | reported: side 6.02 dB, mid −inf dB against the input | the same |
| stereo-tool-pan-right-silent-left | as-claimed | left channel peak −inf / -159.19 dBFS (silent: under -100); the other carries signal | the same |
| stereo-tool-pan-law-reported | reported | reported: linearLeft50 L 0.00 / R -6.02 dB; linearCentre L 0.00 / R 0.00 dB; linearRight50 L -6.02 / R 0.00 dB; equalPowerLeft50 L -0.69 / R -8.34 dB; equalPowerCentre L -3.01 / R -3.01 dB; equalPowerRight50 L -8.34 / R -0.69 dB | the same |

### Tidal (20 rows)

| row | expected | 48 kHz | 44.1 kHz |
| --- | --- | --- | --- |
| range-tidal-rate | as-claimed | 17 choices as the manual lists them (1 field) | the same |
| range-tidal-slope | as-claimed | -100..100 % (1 field; schema -100..100) | the same |
| range-tidal-offset | as-claimed | -180..180 ° (1 field; schema -180..180) | the same |
| range-tidal-depth | as-claimed | 0..100 % (1 field; schema 0..100) | the same |
| range-tidal-symmetry | as-claimed | 0..1 (1 field; schema 0..1) | the same |
| range-tidal-channel-offset | as-claimed | -180..180 ° (1 field; schema -180..180) | the same |
| tidal-depth-0 | as-claimed | bit-identical from 1 s; differs before 1 s from frame 1 (start-up, not judged) | the same |
| tidal-trough-1-1 | as-claimed | trough gain -53.62 dB (expected under -40 dB) | the same |
| tidal-rate-1-2 | as-claimed | envelope period 1000.00 ms (1/2 at 120 bpm: 1000.00 ms ± 1 %) | the same |
| tidal-rate-3-16 | as-claimed | envelope period 375.00 ms (3/16 at 120 bpm: 375.00 ms ± 1 %) | envelope period 375.16 ms (3/16 at 120 bpm: 375.00 ms ± 1 %) |
| tidal-rate-1-12 | as-claimed | envelope period 166.71 ms (1/12 at 120 bpm: 166.67 ms ± 1 %) | envelope period 166.72 ms (1/12 at 120 bpm: 166.67 ms ± 1 %) |
| tidal-rate-3-64 | as-claimed | envelope period 93.73 ms (3/64 at 120 bpm: 93.75 ms ± 1 %) | envelope period 93.77 ms (3/64 at 120 bpm: 93.75 ms ± 1 %) |
| tidal-rate-1-32 | as-claimed | envelope period 62.50 ms (1/32 at 120 bpm: 62.50 ms ± 1 %) | envelope period 62.52 ms (1/32 at 120 bpm: 62.50 ms ± 1 %) |
| tidal-rate-1-128 | as-claimed | envelope period 15.63 ms (1/128 at 120 bpm: 15.63 ms ± 1 %) | envelope period 15.62 ms (1/128 at 120 bpm: 15.63 ms ± 1 %) |
| tidal-rate-1-4-90bpm | as-claimed | envelope period 666.50 ms (1/4 at 90 bpm: 666.67 ms ± 1 %) | the same |
| tidal-triangle | as-claimed | left: rise 125.0 ms, fall 125.0 ms: \|rise − fall\| 0.00 % of the period (≤ 2 %); residual 1.08 % of the swing (≤ 2 %) | left: rise 124.5 ms, fall 125.5 ms: \|rise − fall\| 0.39 % of the period (≤ 2 %); residual 1.20 % of the swing (≤ 2 %) |
| tidal-channel-offset-180 | as-claimed | shifted 50.00 % of a period (expected 50 ± 2 %), half a period | shifted 49.80 % of a period (expected 50 ± 2 %), half a period |
| tidal-channel-offset-0 | as-claimed | L and R bit-identical | the same |
| tidal-offset-90 | as-claimed | shifted 25.20 % of a period (expected 25 ± 2 %), earlier | shifted 25.00 % of a period (expected 25 ± 2 %), earlier |
| tidal-shapes-reported | reported | reported: slopeMinus50: rise 44.8 %, residual 25.7 %; slopePlus50: rise 26.0 %, residual 34.2 %; symmetryMinus50: rise 26.0 %, residual 1.3 %; symmetryPlus50: rise 73.6 %, residual 1.4 % | reported: slopeMinus50: rise 45.0 %, residual 25.7 %; slopePlus50: rise 25.8 %, residual 34.4 %; symmetryMinus50: rise 26.2 %, residual 1.3 %; symmetryPlus50: rise 73.8 %, residual 1.3 % |

### Fold (7 rows)

| row | expected | 48 kHz | 44.1 kHz |
| --- | --- | --- | --- |
| range-fold-oversampling | as-claimed | **reported**: schema 3 choices, default index 0 as the manual; its labels are not readable at run time, so whether index 0 is 2x is open (the schema describes the field as "Oversampling (0 = off, 1 = 2x, 2 = 4x, default 0)") | the same |
| range-fold-drive | as-claimed | 0..30 dB (1 field; schema 0..30) | the same |
| range-fold-volume | as-claimed | -18..0 dB (1 field; schema -18..0) | the same |
| fold-drive-0-unchanged | as-claimed | -0.02 dB (expected 0.00 ± 0.10) | the same |
| fold-folds-back | as-claimed | output at the input's crests up to 0.0124 (expected under 0.5); peak 0.9956 (ceiling 1.05); latency 0 / 0 frames | output at the input's crests up to 0.0124 (expected under 0.5); peak 0.9932 (ceiling 1.05); latency 0 / 0 frames |
| fold-volume-minus-6 | as-claimed | -6.00 dB (expected -6.00 ± 0.10) | the same |
| fold-oversampling-alias-reported | reported | reported: index 0: -29.44 dB; index 1: -35.48 dB; index 2: -34.17 dB | reported: index 0: -28.71 dB; index 1: -34.74 dB; index 2: -33.84 dB |

### Waveshaper (14 rows)

| row | expected | 48 kHz | 44.1 kHz |
| --- | --- | --- | --- |
| range-waveshaper-input-gain | as-claimed | 0..40 dB (1 field; schema 0..40) | the same |
| range-waveshaper-mix | as-claimed | 0..100 % (1 field; schema 0..100) | the same |
| range-waveshaper-output-gain | as-claimed | -24..24 dB (1 field; schema -24..24) | the same |
| waveshaper-mix-0 | as-claimed | bit-identical from 1 s | the same |
| waveshaper-hardclip-identity | as-claimed | unchanged (max \|diff\| 0.00e+0) | the same |
| waveshaper-hardclip-peaks | as-claimed | peaks 1.0000000 / 1.0000000 / 1.0000000 / 1.0000000 (expected ±1, tolerance 1e-6) | the same |
| waveshaper-hardclip-second-harmonic | as-claimed | harmonic 2 at -312.61 dB against the fundamental (expected under -80 dB) | harmonic 2 at -102.27 dB against the fundamental (expected under -80 dB) |
| waveshaper-cubic-soft-second-harmonic | as-claimed | harmonic 2 at -311.99 dB against the fundamental (expected under -80 dB) | harmonic 2 at -136.23 dB against the fundamental (expected under -80 dB) |
| waveshaper-tanh-second-harmonic | as-claimed | harmonic 2 at -312.06 dB against the fundamental (expected under -80 dB) | harmonic 2 at -170.08 dB against the fundamental (expected under -80 dB) |
| waveshaper-sigmoid-second-harmonic | as-claimed | harmonic 2 at -312.55 dB against the fundamental (expected under -80 dB) | harmonic 2 at -165.78 dB against the fundamental (expected under -80 dB) |
| waveshaper-arctan-second-harmonic | as-claimed | harmonic 2 at -311.99 dB against the fundamental (expected under -80 dB) | harmonic 2 at -173.52 dB against the fundamental (expected under -80 dB) |
| waveshaper-asymmetric-second-harmonic | as-claimed | harmonic 2 at -27.51 dB against the fundamental (expected over -60 dB) | the same |
| waveshaper-asymmetric-negative-linear | as-claimed | negative half-cycles: max \|out − in\| 0.00e+0 (tolerance 1e-6) | the same |
| waveshaper-output-gain-minus-6 | as-claimed | -6.00 dB (expected -6.00 ± 0.10) | the same |

### Positive controls (7 rows)

| row | expected | 48 kHz | 44.1 kHz |
| --- | --- | --- | --- |
| control-sample-exact | differs | differs: first differing frame 1, max \|diff\| 1.49e-1 | differs: first differing frame 1, max \|diff\| 1.60e-1 |
| control-level | differs | differs: -6.00 dB (expected 0.00 ± 0.10) | the same |
| control-lag | differs | differs: echo 4800 frames (100.000 ms) after the input; expected 0 ± 1 (0 ms, 0.000 ms) | differs: echo 4410 frames (100.000 ms) after the input; expected 0 ± 1 (0 ms, 0.000 ms) |
| control-grid | differs | differs: largest distance from the 4-bit grid (1/15) 3.33e-2 (tolerance 1e-6); 27 distinct values | the same |
| control-harmonic | differs | differs: harmonic 2 at -27.51 dB against the fundamental (expected under -80 dB) | the same |
| control-period | differs | differs: envelope period 500.00 ms (1/8 at 120 bpm: 250.00 ms ± 1 %) | the same |
| control-render-equal | differs | differs: first differing frame 1, max \|diff\| 2.50e-1 | the same |

## Readings of the `reported` rows

None of these is judged; each is the figure where the manual gives none, kept so a later run can be compared by eye.

- **Compressor:** 0.00 dB (48 kHz) / 0.01 dB (44.1 kHz) from `T + (in − T)/R` with the input read as PEAK level, so on a
  steady sine the detector behaves as a peak detector. That is also why `compressor-above-threshold-r2/r4/r24` read at
  the top of their bands (1.999 / 2.998 / 3.831 dB against 2 / 3 / 3.833 at 48 kHz): the band's top is the peak
  prediction, and the 0.1 dB edge tolerance keeps a sub-0.1 dB change there from failing a claim the engine meets. Knee 12 dB: 1.12 dB of reduction at the threshold (ratio 4; hard knee 0.00). Mix 50 %: a linear amplitude
  blend of dry and wet (−0.00 dB from it).
- **Gate:** the schema's default Floor, −72 dB, attenuates a closed gate by 72.00 dB (a peak of −94 dBFS from a −22
  dBFS input), not to silence; the bottom of the Floor mapping is −∞ and silent (`gate-floor-minimum-silent`, −891
  dBFS). Hold 200 ms after a 50 ms burst: at unity for 262 ms after opening (≥ 200, as claimed). Hold 200 ms after a long
  tone: at unity 212 ms after the drop. Detector with hold 0 and release 1 ms: opens 0.2–0.3 ms after the rise, at unity
  12.2 ms after the drop (the manual's "10ms decay" plus release; not judged).
- **Maximizer:** look-ahead off, +6 dBFS transients: the output peaks at +5.05 / +5.01 dBFS (the manual's "may briefly
  exceed the ceiling"). Threshold −12 on a sine at −18 dBFS (under the threshold): output −6.00 dBFS, so the makeup is a
  fixed `−threshold` (+12 dB), not a normalisation to the ceiling; the manual's "automatically boosts the output to
  reach the ceiling" holds for a signal that reaches the threshold (`maximizer-threshold-boost`, −0.00 dBFS).
  Attack/release on a −20 → −6 → −20 dBFS step: settled 0.2–0.3 ms after the rise, recovered to 1/e 119–120 ms after the
  fall (the manual's "5ms linear ramp" and "200ms exponential decay"; whether the reader measures the quantities the
  manual names is not established, so nothing is concluded).
- **Delay:** 1/1 at 120 bpm echoes at 2000 ms (past the "1 second (1000 ms)" of `delay.md:133`, inside its "or 1/1
  note"). Dry at −72 (the manual's "Set to -72 dB for a 100% wet signal", `delay.md:118`): the dry path sits at
  −72.00 dB, not off; the bottom of the decibel mapping is −∞ (silent).
- **Crusher:** distinct values at 1 / 4 / 8 / 16 bits: 3 / 27 / 455 / 11 750 (48 kHz; 10 814 at 44.1 kHz, fewer samples
  in the window), against the manual's 2 / 15 / 255 / 65 535; the manual-only finding below.
- **Stereo Tool:** Width +100 %: side +6.02 dB, mid −∞ against the input (pure side). Pan laws, left / right channel:
  Linear at centre 0.00 / 0.00 dB, at +50 % −6.02 / 0.00; Equal Power at centre −3.01 / −3.01, at +50 % −8.34 / −0.69
  (mirrored at −50 %). The panning-law field is not an automatable parameter, so its two modes have no range row.
- **Tidal shapes** (rise as % of the period, line-fit residual as % of the swing): slope −50 % 44.8 / 25.7; slope +50 %
  26.0 / 34.2; symmetry −50 % 26.0 / 1.3; symmetry +50 % 73.6 / 1.4 (48 kHz; 44.1 kHz within 0.2).
- **Fold alias energy** (a −6 dBFS 1250 Hz sine at drive +18 dB, power off the harmonics against the whole): index 0
  −29.44, index 1 −35.48, index 2 −34.17 dB (48 kHz); −28.71 / −34.74 / −33.84 (44.1 kHz). Index 0 is not "off" by
  this figure alone; the crate settles it (finding 2). Index 2 reads 1.3 dB above index 1; not investigated.
- **Revamp's output gain** is deprecated in the schema, left out by `SchemaParameters.describe`, and in no manual.

## Findings

### 1. Gate: the manual's Threshold and Attack ranges are older than the device (manual)

| | manual | schema (installed, read at run time) |
|---|---|---|
| Threshold | −60 dB to 0 dB (`gate.md:82`) | −80..0 dB (`device-gate/schema.json:46-49`, description "Threshold in dB (-80 to 0, default -6)" `:56`) |
| Attack | 0 ms to 50 ms (`gate.md:53`) | 0..1000 ms (`device-gate/schema.json:98-101`, "Attack in ms (0 to 1000, default 1)" `:106`) |

Measured: `range-gate-threshold` and `range-gate-attack` read `differs` at both rates. Read from the crate: the
engine maps the parameters over the schema's ranges (`crates/stock-devices/device-gate/src/lib.rs:44`,
`THRESHOLD_MAPPING` −80..0; `:46`, `ATTACK_MAPPING` 0..1000), so a −70 dB threshold or a 500 ms attack is a value the
device accepts and uses. History, read from the checkout: these ranges were chosen on purpose. openDAW#303 (filed from
this repo, 2026-07) reported the box schema at −60..0 / 0..50 against the adapter's −80..0 / 0..1000; the fix
`a2c7c1c75` ("align box schema constraints with the adapter value mappings", 2026-07-10) took the adapter's ranges. The
manual kept the old box values. Read: **the manual is stale; the device is as intended.** Posted as openDAW#623.

### 2. Fold: the schema describes the oversampling choices wrongly; the manual is right (schema description)

- Manual, `fold.md:27`, `:31`: "**2x**, **4x**, or **8x**", "2x: Light oversampling, lowest CPU usage (default)".
- Schema, `crates/stock-devices/device-fold/schema.json:19-20`: an int32 of length 3, default 0, described
  "Oversampling (0 = off, 1 = 2x, 2 = 4x, default 0)". The same text ships in the installed SDK
  (`node_modules/@opendaw/stock-plugins/dist/plugins/opendaw.fold/types.d.ts:8`) and in the scripting API
  (`packages/studio/scripting/src/PluginApi.ts:412`, `overSampling: 0 | 1 | 2`).
- Crate: `crates/stock-devices/device-fold/src/lib.rs:37`, `OVERSAMPLING_VALUES: [usize; 3] = [2, 4, 8]`; `:87` the
  default is factor 2; `:7` and the `field_changed` doc "0/1/2 -> factor 2/4/8". The device's editor labels the three
  choices 2, 4, 8 (`device-fold/editor/FoldEditor.tsx:44-46`). Upstream's own plans say the same
  (`plans/delay-compensation.md:103`: Fold's resampler latency "15 / 23 / 26 frames for 2x / 4x / 8x").
- Measured: `range-fold-oversampling` reads `reported` (expected `as-claimed`): the schema's count (3) and default
  (index 0) match the manual, but the SDK exposes no labels for the choices, and the only text it carries is the wrong
  description, which the row quotes. The alias-energy row shows index 0 oversampling well (−29.4 dB), consistent with
  2x rather than "off", but a figure alone does not prove the factor.

Read: **index 0 is 2x, 1 is 4x, 2 is 8x; the description is wrong, so a script or host that reads it picks 4x when it
means 2x, and believes it can turn oversampling off.** Posted as openDAW#623.

### 3. Delay: every echo passes the 0.96 gain, so the first echo sits 0.35 dB under Wet (engine or manual)

- Manual: Wet is the "Level of the delayed signal" (`delay.md:124`); "A small gain reduction (0.96x) is applied in the
  feedback loop for stability" (`delay.md:136`).
- Measured: `delay-wet-minus-6` (an impulse at −20 dBFS, 100 ms, sync Off, feedback 0, dry at the bottom, wet −6 dB):
  the first echo is **−6.35 dB** against the input (−6.3546 at both rates), where Wet says −6.00. The difference is
  20·log10(0.96) = −0.355 dB. `delay-feedback-50-ratio` reads each repeat −6.38 dB under the previous, ×0.48 = 0.5 ×
  0.96, as the manual says (as-claimed).
- Read from the crate, `crates/stock-devices/device-delay/src/delay_dsp.rs:203-208`: the line's read is scaled by 0.96
  (and filtered) into `processed_l/r` (`:203-204`); `processed × feedback` is written back into the line (`:205-206`)
  AND `processed × wet` goes to the output (`:207-208`). So the 0.96 sits between the delay line and both the feedback
  path and the wet output: every echo, the first included, is ×0.96 (−0.355 dB), and each pass round the loop adds
  0.96 × feedback. Wet is `db_to_gain` of the field (`device-delay/src/lib.rs:206`), so at Wet 0 dB the first echo is
  −0.355 dB. The module comment calls the DSP "a faithful port of TS `DelayDeviceDsp`" (`delay_dsp.rs:1`); the TS
  version was not read.

Read: either the manual's "in the feedback loop" undersells it (the 0.96 is also on the wet output), or the wet output
is not meant to carry it. Which one is the maintainer's choice. Posted as openDAW#622.

### 4. Crusher: the manual's level counts contradict its own formula (manual only)

- Manual, `crusher.md:42-45`: "16 bits: Full quality (65,535 quantization levels)", "8 bits … (255 levels)", "4 bits …
  (15 levels)", "1 bit … (2 levels)"; `crusher.md:78`: "Quantization formula: `round(sample × (2^bits - 1)) / (2^bits -
  1)`".
- On a bipolar signal that formula has `2·(2^bits − 1) + 1` values (−1 … 0 … +1): 3 at 1 bit, 31 at 4, 511 at 8. The
  manual's counts follow neither `2^bits − 1` nor `2^bits` throughout (2 at 1 bit is `2^bits`, 15 / 255 / 65 535 are
  `2^bits − 1`).
- Measured: every output sample lies on the formula's grid at 1, 4, 8 and 16 bits (distance ≤ 7.4e-8, `crusher-bits-*-
  grid`, as-claimed); distinct values 3 / 27 / 455 (a sine at about −1 dBFS does not reach every step).
- Crate: `crates/dsp/src/crusher.rs:72-73` (`steps = 2^bits − 1`), `:88-89` (`clamp(round(x · steps) / steps, −1, 1)`);
  the crate's own test expects {−1, 0, 1} at one bit (`:187-201`).

Read: **the engine follows the manual's formula; the level counts in the text are wrong for a bipolar signal.**
Cosmetic, posted as the third item of openDAW#623.

## Not covered

- The second batch of devices, sidechains, live behaviour and smoothing times (Design calls above).
- No row judges a `reported` figure: a later change there (the Maximizer's makeup rule, a pan law) shows only to a
  reader who compares by eye.
- Whether Fold's index 2 (8x) should alias less than index 1 (4x): reported, not investigated.

## Reading a later run

Expect every row OK except the four findings: `range-gate-threshold` and `range-gate-attack` (`differs`, manual −60..0
dB / 0..50 ms against −80..0 / 0..1000), `range-fold-oversampling` (`reported`, the description quoted), and
`delay-wet-minus-6` (`differs`, −6.35 dB). Any other row not OK, or an errored row, is the finding. A finding row that
turns OK is a fix landing (a manual corrected, a schema description relabelled, a Delay output without the 0.96):
change the row's note here and its draft or issue. The Compressor's above-threshold rows sit within 0.01 dB under the
top of their bands (the peak-detector prediction), inside the 0.1 dB edge tolerance: a figure that reads `differs`
past the top is a detector reducing more than any peak or RMS reading of the claim allows, not rounding.
The expectations are the manuals' claims, not a register of a previous run, so there is nothing to accept.

## SDK 0.1.9 (2026-12-18)

openDAW#622 and #623 are closed. No device changed what it plays; the texts did:

- Gate: the manual gives Threshold −80..0 dB and Attack 0..1000 ms, the schema's ranges;
- Fold: the schema describes the choices as "0 = 2x, 1 = 4x, 2 = 8x, default 0". `range-fold-oversampling` reads the
  choices from that description (`choicesInDescription`) and is judged now; the old text would read `differs`;
- Delay: §9 puts the 0.96 on the delayed signal, "every echo sits about 0.35 dB below the Wet level".
  `delay-wet-minus-6` expects −6.35 dB; −6.00 reads `differs`;
- Crusher: the level counts are 3 / 31 / 511 / 131,071, what the formula gives.

**Expected from 0.1.9 on:** 197 rows, `data-counts="197,0,0"` at both page rates (measured so:
`audio-effect-semantics-summary-1797615562260.json` at 48 kHz, `audio-effect-semantics-summary-1797615562310.json` at 44.1 kHz,
the Mac's output device at 44.1 kHz).
