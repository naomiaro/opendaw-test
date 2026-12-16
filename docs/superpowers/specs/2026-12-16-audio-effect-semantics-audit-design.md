# Audio Effect Semantics Audit — design (first batch)

## Intent

The openDAW manuals make numeric claims about each stock audio effect ("2:1 turns 10 dB over the threshold into 5
dB over", "+12 dB boost gives −6 dB post-gain", "0 %: no modulation"). Nothing in this repo checks them: the MIDI
effects have a 380-row semantics audit, the audio containers an audit of their own, but the devices inside them
have none. Twice the MIDI manuals turned out wrong (openDAW#524, #525), and reading the audio manuals against
their schemas already shows gaps (below). This audit renders each device offline and checks every claim the
manual states with a number, so that (1) a mismatch between manual and engine becomes a row that fails, to be
filed upstream through `/sdk-issue`, and (2) a later SDK release that breaks a claim fails the same row in the
after-upgrade sweep.

## Goals

- One row per numeric (or exactly-checkable) manual claim for the ten devices of the first batch: Compressor,
  Gate, Maximizer, Revamp, Delay, Crusher, Stereo Tool, Tidal, Fold, Waveshaper.
- A static range check per manual-stated parameter range against the device schema (no render).
- Offline, deterministic, no hardware, a few seconds per page rate; run at 48 kHz and 44.1 kHz.
- Joins the after-upgrade list in root `CLAUDE.md` like the FX containers audit.

## Non-goals

- The other audio effects (Reverb, Dattorro Reverb, Convolver, Vocoder, Autotune, Tuner, NeuralAmp, Corrode,
  Sink, WebCLAP, Werkstatt). A second batch, likely with a saved baseline (approach B below), is a later project.
- A saved per-rate register of figures. Approach A has none.
- Sidechain claims (Compressor, Gate): they need a second unit routed in; left for later unless trivial.
- Live (real-time) playback, automation while playing, parameter smoothing times ("20 ms smoothing", "0.5 s
  interpolation"): these are offline renders of static settings.
- A public demo page. This is an unlisted debug page.

## Anti-goals

- A row whose prediction is taken from the crate rather than the manual. The manual is the claim; the crate is
  read only to explain a row that fails. Where the manual says nothing exact, the row is `reported`, never a
  pass/fail on a number we invented.
- A pass on near-silence. Every row checks an absolute level floor on its reference before judging (the Freeze vs
  Bounce lesson: a near-silent page passed every A/B check).
- Tolerances fitted to the engine's output. Each tolerance is fixed from the claim and the reader's precision
  before the first run, and written in the row.

## Constraints

- Repo conventions: unlisted debug page at the root (`audio-effect-semantics-audit-debug-demo.html`,
  `noindex`, not in `src/index.tsx` or the sitemap), page code in `src/demos/effects/`, logic in
  `src/lib/audit/`, Node tests for readers, judges and rows, a box-graph smoke test of every build.
- Effects are inserted through the adapter layer (`audioEffectsFieldOf` → `project.api.insertEffect`, or the
  existing `insertEffectAt`), parameters written with `src/lib/deviceFields.ts`; the master Maximizer removed on
  every render copy (`prepareRenderCopy` from `fxContainers.ts`).
- `npm run typecheck` and the test suite clean; the page runs from a real click on Run.

## Approaches

- **A. One row per manual claim, each with its own judge (chosen).** Each claim becomes a row with a test
  signal and a tolerance from the manual's numbers; every row is expected `as-claimed` (or `reported`). Seconds
  to run, nothing to accept. Misses changes the manual does not describe.
- **B. Predicted values plus a saved register per rate** (the MIDI effect semantics pattern). Also catches
  unpredicted drift, at the cost of the accept workflow, register files and noise from harmless DSP tweaks.
- **C. A plus a peak/RMS fingerprint per row against the last run.** A middle ground; thresholds to tune.

The user chose A: nearly every claim in this batch is numeric, so a broken manual or engine shows up as a failing
row. B fits the second batch (reverbs, vocoder, NeuralAmp), where nothing can be predicted.

## How it works

### Harness (reuse the FX containers audit)

- One Tape unit plays an in-memory source generated per run at the page rate (no assets), as in
  `fxContainers.ts`. Every render is `renderOfflineSlice(project, 0, seconds, rate, { mutateCopy })` with
  `prepareRenderCopy(copy, unitUuid, build)`; the build inserts the row's device(s) and writes its settings on the
  copy. Each row has a reference render (the bare unit unless the row says otherwise) and one or more renders.
- Shared pieces of `fxContainers.ts` (`prepareRenderCopy`, `sampleExact`, `maxAbsDiff`, `rmsDb`,
  `SETTLE_SECONDS`, `SILENT_REFERENCE_DB`, `bestLag` use) are imported or moved to a shared module, not copied.
- Bpm 120 unless a row says otherwise (the Delay and Tidal tempo rows also run at 90 bpm).

### Signals (generated in memory)

- `sine(f, dBFS)` on both channels; `steps` (a sine whose level steps through a list, each step long enough to
  settle); `impulse` (single-sample clicks, for delays and latency); `stereo-probe` (different sines on L and R,
  for pan, width, invert, swap); `sweep` (existing, for EQ rows if a sine per band is not enough).

### Readers

- Steady-state level in dB over a window after `SETTLE_SECONDS` (existing `rmsDb`, converted to peak-equivalent
  for sines), per channel.
- Lag of the output against the input (`bestLag` around an impulse) and echo times / ratios (peaks of successive
  impulse echoes).
- Distinct-value count of a window (Crusher bit depth); sample-and-hold run length (Crusher rate).
- Harmonic level relative to the fundamental by a single-bin DFT at the known frequency (Waveshaper symmetry).
- Envelope period / minimum / phase of an amplitude-modulated sine (Tidal), from a short-window RMS.

### Statuses

`as-claimed`, `differs`, `reported` (no numeric claim; the figure is shown and never fails), `error` (the build
or render threw, or the reference is under the level floor). Range rows read `as-claimed` / `differs` too. A row
is OK when its status is its `expected`. A positive control (`control-differs`: Crusher at 4 bits judged as if it
were bit-identical) must read `differs`, proving the judges fire.

### Rows (the first batch)

Each claim names its manual section. Tolerances: levels 0.1 dB unless stated, times one frame unless stated,
"bit-identical" exact. The builder may split or merge rows; the claims are the contract.

**Ranges (static, every device).** For each parameter whose manual states a range, compare with the schema's
`constraints` (min, max; for `decibel` mappings the manual's −∞ against the mapping's minimum). Known before the
first run: Gate threshold (manual −60..0, schema −80..0) and attack (manual 0..50 ms, schema 0..1000). Revamp's
output gain (schema ±18 dB) is in no manual: a `reported` "undocumented parameter" row, one per such field across
the batch.

**Compressor** (lookahead off, auto modes off, makeup 0, attack 0, release 5, a steady 1 kHz sine unless stated)
- Ratio 1:1 leaves the level unchanged ("No compression").
- Hard knee, threshold −20, ratios 2, 4, 24: above the threshold the output rises `1/R` dB per input dB, judged
  as the slope between inputs −10 and −5 dBFS (0.1 dB); below it (−30 dBFS) the level is unchanged ("10 dB over
  becomes 5 dB over" at 2:1). The absolute offset `out − (T + (in − T)/R)` is `reported`: the manual does not say
  whether the detector compares peak or RMS with the threshold, and a 3 dB difference in that choice would move
  the prediction far past the tolerance (design call).
- Makeup +6 dB raises the output by 6 dB.
- With Auto Makeup on, makeup +6 adds 6 dB to the automatic level ("adds to").
- Input gain +10 dB equals feeding the input 10 dB hotter (same output level).
- Mix 0 is the dry input bit-identical ("Fully dry").
- Auto Attack on: Attack 0 and Attack 100 renders are bit-identical ("the Attack Time control is bypassed").
  Auto Release likewise for Release.
- Lookahead on: the output's lag against the input is 0 frames ("automatically compensated"); the latency the
  device reports, if the adapter exposes it, is `reported` beside the manual's 5 ms.
- Knee > 0 and mix 50 % blend law: `reported` (the manual gives no figure).

**Gate** (threshold −20, attack 0, hold 0, release 1, floor at its minimum, a sine in `steps`)
- Above the threshold the signal passes at unity.
- Below the threshold with the floor at its minimum the output is silent ("−∞: Complete silence"); the row reports
  whether the minimum (−72 in the schema) is −∞ or −72 dB, and judges against the manual's −∞.
- Floor 0 dB is bit-identical to the input ("no effect (bypass)").
- Hysteresis: a tone that opens the gate and falls to 4 dB below the threshold stays open with Return 6, closes
  with Return 0.
- Hold 200 ms, judged on the manual's explicit wording ("stays open for at least the specified duration after
  opening"): a 50 ms burst opens the gate, and the gate stays open at least 200 ms from the opening. How long it
  stays open after a drop that follows a longer tone (the "brief dips" reading) is `reported` (design call).
- Inverse: above the threshold the signal is attenuated to the floor, below it passes.
- Floor −20 dB: a closed gate attenuates by 20 dB.
- Detector "instant attack / 10 ms decay": `reported`.

**Maximizer**
- Lookahead on, a +6 dBFS-peak transient-rich input, threshold 0: no output sample exceeds 0 dBFS ("prevents audio
  from exceeding 0 dB").
- Threshold −12 on a steady sine peaking at −6 dBFS: the output peak sits at the ceiling (0 dBFS, 0.2 dB) ("boosts
  the output to reach the ceiling").
- Lookahead on: output lag 0 frames (compensated); lookahead off: lag 0 ("zero latency").
- 200 ms release / 5 ms attack: `reported`.

**Revamp** (one band enabled at a time, sines at chosen frequencies; frequency 1 kHz unless stated)
- All bands disabled: bit-identical to the input.
- Bell gain at its centre frequency equals its gain (+6, −12, +24 dB; three bells).
- Low shelf +6 dB: +6 dB well below the corner (corner/10, 0.5 dB), 0 dB well above (corner·10, 0.5 dB). High
  shelf mirrored.
- High-pass and low-pass, Q 0.707, order 1: −3.01 dB at the cutoff (0.2 dB) ("Butterworth").
- Pass-filter slopes: the level drop per octave, measured two and three octaves into the stop band, is 12, 24, 36,
  48 dB/oct for orders 1–4 (1 dB).
- Left and right responses identical ("matched left/right").

**Delay** (dry −72, wet 0 dB, feedback 0, cross 0, filter 0, lfo depth 0, impulse input)
- Every musical fraction of the table at 120 bpm whose time is at most 1 s: the echo lands at
  `fraction × 4 × 60/bpm` s (one frame), the table in the manual's ascending order. 1/1 (2 s at 120 bpm) is
  `reported`, under the manual's ambiguous "1000 ms or 1/1 note" maximum (design call). One fraction again at
  90 bpm ("recalculated when tempo changes").
- LFO depth 0 ms: two renders with LFO speeds 0.1 and 5 Hz are bit-identical ("No modulation").
- Sync Off, 100 ms: the echo at 100 ms; pre-delay L 50 ms / R 0: the left echo 50 ms after the right.
- Feedback 0: a single echo. Feedback 50 %: each repeat is `0.5 × 0.96` of the previous (0.1 dB) ("0.96x in the
  feedback loop").
- Cross 0: a left-only impulse echoes on the left only. Cross 100 %: echoes alternate L, R, L ("ping-pong").
- Wet −6 dB: the first echo is 6 dB under the input.
- Dry at its minimum: `reported` (the manual says −72 gives "100 % wet"; whether it is −∞ is the figure).
- Delays past 1 s (1/1 at 60 bpm): `reported` ("1000 ms or 1/1 note", ambiguous).

**Crusher** (crush 0, bits 16, boost 0, mix 1 unless stated)
- Mix 0 is bit-identical to the input.
- Bits 1 / 4 / 8 on a full-scale sine: every output sample lies on the grid `k/(2^bits − 1)` (with crush 0,
  boost 0; a 1e-6 tolerance per sample), judged against the manual's formula. The distinct-value count is
  `reported` beside the manual's "2 / 15 / 255 levels": on a bipolar signal the formula gives `2·(2^bits − 1) + 1`
  values (3, 31, 511), so the manual contradicts itself; that is a manual finding for the note, not an engine one
  (design call).
- Boost +12 dB at bits 16, crush 0, on a −30 dBFS sine: the output is +6 dB ("−6 dB post-gain").
- Crush 100 %: sample-and-hold runs of `rate / 20` frames (5 %) ("down to 20 Hz").
- Crush 50 %: the hold rate is the exponential midpoint `sqrt(nyquist × 20)` (10 %) ("scales exponentially").
- Mix 50 %: output = 0.5 dry + 0.5 wet (1e-5) ("linear").

**Stereo Tool** (`stereo-probe` input)
- Volume −6 dB: both channels −6 dB.
- All neutral (volume 0, pan 0, width 0, no invert/swap): bit-identical ("unchanged").
- Invert L / Invert R: that channel exactly negated; Swap: channels exchanged exactly.
- Width −100 %: L = R = (L + R)/2 (1e-6) ("Full mono"). Width +100 %: `reported` (side level against neutral).
- Pan +100 % (both laws): the left channel is silent. Pan law at 0 % and ±50 % for Linear and Equal Power:
  `reported` (the manual gives no centre gain).

**Tidal** (a steady sine; depth 100 %, slope 0, symmetry 0 %, offsets 0 unless stated)
- Depth 0 is bit-identical to the input ("passes unchanged").
- Depth 100 %: the envelope reaches silence at its troughs (−60 dB under the peak).
- Rate: the envelope period equals the fraction at 120 bpm for a spread of table entries (1 %), and once at
  90 bpm; the table in the manual's order.
- Ch. Offset 180°: L and R envelopes in antiphase; 0°: L = R bit-identical.
- Offset 90°: the envelope shifted by a quarter period against offset 0 (2 %).
- Symmetry and slope shapes: `reported`.

**Fold** (oversampling 2x unless stated)
- Drive 0 dB, a −12 dBFS sine: level unchanged (0.1 dB) (no fold below the ±1 boundary).
- Drive +12 dB on a −6 dBFS sine: no output sample past ±1 (a 0.05 margin for the oversampling filter) ("folds
  back at ±1").
- Volume −6 dB: −6 dB against volume 0.
- Oversampling 2x / 4x / 8x: `reported` (alias energy figure).

**Waveshaper** (mix 1, gains 0 unless stated)
- Mix 0 is bit-identical to the input.
- Hardclip, input gain +12 on a −6 dBFS sine: peaks at ±1.0 (1e-6).
- The five symmetric equations: second harmonic under −80 dB relative to the fundamental; Asymmetric: second
  harmonic above −60 dB ("produces even harmonics").
- Output gain −6 dB: −6 dB against 0.

### Page and outputs

- `audio-effect-semantics-audit-debug-demo.html[?rate=48000|44100][&row=all|<id>][&device=<name>]`: Run audit
  (a real click), a table of rows with status and figure, `#audit-state[data-audit-state]` ending in `done`, a
  summary JSON to `.verify-output/` through `/__verify` (`audio-effect-semantics-summary-<token>.json`).
- Debug note `debug/2026-12-16-audio-effect-semantics/note.md`: method, both runs, the table, and each finding.
  A failing row is investigated (crate read), then drafted for the user's read via `/sdk-issue`; the note lists
  the rows that are findings, and the root `CLAUDE.md` entry says which rows are expected not to read OK, as for
  the FX containers audit.

## Left to the builder

- Exact signal lengths, step durations, analysis windows and the per-row render length (keep a whole run under
  about 30 s per rate).
- Whether shared helpers move out of `fxContainers.ts` into a common module, and the file split of the new lib.
- How the table groups rows on the page.
- Splitting a claim into several rows or merging trivial ones, as long as every claim above is covered.

## Scope of the row list (design call)

The rows above are the contract. Manual claims deliberately left out: Delay's feedback filter at 0 % ("no
filtering"; it cannot be isolated from the feedback ratio, which the 0.96 row already covers) and its limiter's
50 / 250 ms; Crusher's 1000 Hz anti-alias floor; Maximizer's meter range and Stereo Tool's Auto Gain (UI); every
sidechain claim; every smoothing or interpolation time (live behaviour, not an offline render of fixed settings).
