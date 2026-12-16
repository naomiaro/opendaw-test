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
or render threw, or a level floor failed). Range rows read `as-claimed` / `differs` too. A row is OK when its
status is its `expected`.

**Level floors on both sides.** Every row checks an absolute floor on its reference AND on the channel(s) it
judges in the output (or, where the claim is silence on one channel, on the other channel), so that no row of the
kind "no sample over X", "L = R", "on the grid", "harmonic under −80 dB" passes on a silent output.

**Positive controls, one per judge.** Each judge kind gets a control row built to fail it, expected `differs`:
sample-exact (Crusher at 4 bits judged as bit-identical), level (Stereo Tool −6 dB judged as 0 dB), lag (a 100 ms
Delay judged as lag 0), grid (Crusher at 16 bits judged on the 4-bit grid), harmonic (Waveshaper Asymmetric judged
as symmetric), period (Tidal 1/4 judged as 1/8).

### Rows (the first batch)

Each claim names its manual section. Tolerances: levels 0.1 dB unless stated, times one frame unless stated,
"bit-identical" exact. The builder may split or merge rows; the claims are the contract. Indexed parameters are
named by their schema index (Revamp `order`: 0 = 12, 1 = 24, 2 = 36, 3 = 48 dB/oct; Fold `over-sampling`:
0, 1, 2 as the schema labels them).

Signal rules for every row: impulses and transients at least 1 s into the render (past the Delay's 0.5 s
interpolation and any settling) and at about −20 dBFS unless the row needs more; sine frequencies chosen so the
analysis windows hold whole cycles at both rates (1 kHz over 0.1 s) and so they are not a multiple of a device's
internal rate (997 Hz for the Crusher).

**Ranges (static, every device).** For each parameter whose manual states a range, compare with the schema's
`constraints` (min, max; for `decibel` mappings the manual's −∞ against the mapping's minimum). Known before the
first run, each a likely finding: Gate threshold (manual −60..0, schema −80..0) and attack (manual 0..50 ms, schema
0..1000); Fold oversampling (manual 2x / 4x / 8x with 2x the default, schema "0 = off, 1 = 2x, 2 = 4x, default 0").
Revamp's output gain (schema ±18 dB) is marked `deprecated` in the schema and is in no manual: `reported` as
deprecated-and-undocumented.

**Compressor** (lookahead off, auto modes off, makeup 0, attack 0, release 250 ms, a steady 1 kHz sine after a
settle of at least 1 s, unless stated)
- Ratio 1:1 leaves the level unchanged ("No compression").
- Hard knee, threshold −20, ratios 2, 4, 24, without assuming the detector (peak or RMS; the manual does not say):
  a sine at −24 dBFS peak is unchanged; a sine at −16 dBFS peak (−19 RMS) is reduced by between `1·(1 − 1/R)` and
  `4·(1 − 1/R)` dB; well above the threshold (−10 to −5 dBFS) the output rises `1/R` dB per input dB (0.1 dB).
  The absolute offset against `T + (in − T)/R` is `reported` (design call).
- Makeup +6 dB raises the output by 6 dB.
- With Auto Makeup on, makeup +6 adds 6 dB to the automatic level ("adds to").
- Input gain +10 dB equals feeding the input 10 dB hotter (same output level).
- Mix 0 is the dry input bit-identical ("Fully dry").
- Auto Attack on: on a `steps` signal (a jump of 20 dB over the threshold), Attack 0 and Attack 100 renders are
  bit-identical ("the Attack Time control is bypassed"); the control: the same two renders with Auto Attack off
  differ. Auto Release likewise, Release 5 against 1500 on a step down.
- Lookahead on: the output's lag against the input is 0 frames ("automatically compensated"); and the on and off
  renders differ just before a transient (the gain reduction starts early). The device's reported latency, if the
  adapter exposes it, is `reported` beside the manual's 5 ms.
- Knee > 0 and the mix 50 % blend law: `reported`.

**Gate** (threshold −20, return 0, attack 0, hold 0, release 1, floor at its minimum, sines at 1 kHz; "silent"
means under −100 dBFS)
- Above the threshold the signal passes at unity.
- Below the threshold with the floor at its minimum the output is silent ("−∞: Complete silence"); the row reports
  whether the minimum (−72 in the schema) is −∞ or −72 dB, and judges against the manual's −∞.
- Floor 0 dB is bit-identical to the input ("no effect (bypass)").
- Floor −20 dB: a closed gate attenuates by 20 dB.
- Hysteresis: a tone at −10 dBFS opens the gate, then falls to −24 dBFS (4 dB under the threshold): it stays at
  unity with Return 6 and is attenuated to the floor with Return 0.
- Hold 200 ms, judged on the manual's explicit wording ("stays open for at least the specified duration after
  opening"): a 50 ms burst at −10 dBFS, followed at once by a pilot tone at −40 dBFS (under threshold − return).
  The pilot passes at unity until at least 200 ms after the opening, then falls to the floor. How long the gate
  holds after a drop that follows a longer tone (the "brief dips" reading) is `reported` (design call).
- Inverse: above the threshold the signal is attenuated to the floor, below it passes.
- Detector "instant attack / 10 ms decay": `reported`.

**Maximizer** (levels read as max |sample|)
- Lookahead on, a transient-rich input peaking at +6 dBFS, threshold 0: no output sample exceeds 0 dBFS ("prevents
  audio from exceeding 0 dB"); lookahead off on the same input: the overshoot is `reported`.
- Threshold −12 on a steady sine peaking at −6 dBFS: the output peak sits at 0 dBFS (0.2 dB) ("boosts the output
  to reach the ceiling").
- Threshold −12 on a sine peaking at −18 dBFS (under the threshold): the output peak is `reported` (does the makeup
  add a fixed 12 dB or normalise?).
- Lookahead on and off: output lag 0 frames (compensated; "zero latency").
- 200 ms release / 5 ms attack: `reported`.

**Revamp** (one band enabled at a time unless stated; levels by single-bin DFT at the probe frequency)
- All bands disabled: bit-identical to the input.
- Bell gain at its centre frequency (1 kHz) equals its gain (+6, −12, +24 dB; each of the three bells).
- Two bells at 1 kHz, +6 and +6 dB: +12 dB at 1 kHz ("processed in series").
- Low shelf at 1 kHz, +6 dB: +6 dB at 100 Hz, 0 dB at 10 kHz (0.5 dB). High shelf mirrored.
- High-pass and low-pass, Q 0.707, order index 0: −3.01 dB at the cutoff (0.2 dB) ("Butterworth").
- Pass-filter slopes, orders 0–3: high-pass cutoff 2 kHz, low-pass cutoff 200 Hz, so every probe stays under
  fs/20 (away from bilinear warping); probes one and two octaves into the stop band; judged against
  `(N) × 10·log10(1 + r⁻⁴)` dB for N cascaded Butterworth biquads at frequency ratio r (the manual's "Butterworth",
  "cascaded biquads"), tolerance 0.5 dB × N.
- Left and right responses identical ("matched left/right").

**Delay** (baseline: dry at minimum, wet 0 dB, feedback 0, cross 0, filter 0, lfo depth 0, pre-sync L and R index 0
(Off), pre-ms L and R 0, `delay-millis` 0 on sync rows, `delay-musical` index 0 (Off) on ms rows — `delay-millis`
is "additional" per the schema; an impulse at −20 dBFS, 1 s in)
- Every musical fraction of the table at 120 bpm whose time is at most 1 s: the echo's peak lands at
  `fraction × 4 × 60/bpm` s (one frame; a non-integer frame delay is judged at its rounded position), the table in
  the manual's ascending order. 1/1 (2 s at 120 bpm) is `reported`, under the manual's ambiguous "1000 ms or 1/1
  note" maximum (design call). One fraction again at 90 bpm ("recalculated when tempo changes").
- Sync Off, 100 ms: the echo at 100 ms (an integer number of frames at both rates); pre-delay L 50 ms / R 0: the
  left echo 50 ms after the right.
- Feedback 0: a single echo. Feedback 50 % at 100 ms: each repeat is `0.5 × 0.96` of the previous (0.1 dB) ("0.96x
  in the feedback loop").
- Wet −6 dB at 100 ms: the first echo is 6 dB under the input.
- Cross 0: a left-only impulse echoes on the left only. Cross 100 % with feedback 50 %: successive echoes alternate
  sides (judged as alternation; which side comes first is `reported`) ("ping-pong").
- LFO depth 0 ms: two renders with LFO speeds 0.1 and 5 Hz are bit-identical ("No modulation").
- Dry at its minimum: `reported` (the manual says −72 gives "100 % wet"; whether it is −∞ is the figure).

**Crusher** (crush 0, bits 16, boost 0, mix 1, a 997 Hz sine unless stated)
- Mix 0 is bit-identical to the input.
- Bits 1 / 4 / 8 / 16 on a near-full-scale sine: every output sample lies on the grid `k/(2^bits − 1)` (1e-6 per
  sample), judged against the manual's formula. The distinct-value count is `reported` beside the manual's
  "2 / 15 / 255 levels": on a bipolar signal the formula gives `2·(2^bits − 1) + 1` values, so the manual contradicts
  itself; a manual finding for the note, not an engine one (design call).
- Boost +12 dB at bits 16, crush 0, on a −30 dBFS sine: the output is +6 dB ("−6 dB post-gain").
- Crush 100 %: the mean sample-and-hold run is `rate / 20` frames (5 %) ("down to 20 Hz").
- Crush 50 %: the mean run is `rate / sqrt(nyquist × 20)` frames (10 %) ("scales exponentially").
- Mix 50 %: output = 0.5 dry + 0.5 wet (1e-5) ("linear").

**Stereo Tool** (`stereo-probe` input)
- Volume −6 dB: both channels −6 dB.
- All neutral (volume 0, pan 0, width 0, no invert or swap): bit-identical ("unchanged").
- Invert L / Invert R: that channel exactly negated; Swap: channels exchanged exactly.
- Width −100 %: L = R exactly, proportional to L + R ("summed to center"); the gain is `reported`.
  Width +100 %: `reported` (side level against neutral).
- Pan +100 % (both laws): the left channel is silent and the right is not. Pan law at 0 % and ±50 % for Linear and
  Equal Power: `reported`.

**Tidal** (a steady 1 kHz sine; depth 100 %, slope 0, symmetry 0 %, offsets 0 unless stated; gain read as out/in at
the carrier's crest samples)
- Depth 0 is bit-identical to the input ("passes unchanged").
- Depth 100 % at rate 1/1: the gain at the trough is under −40 dB (the bound set by the manual's own 3 ms gain
  smoothing on a 2 s cycle; "signal drops to silence at wave troughs").
- Rate: the gain envelope's period equals the fraction at 120 bpm for a spread of table entries (1 %), and once at
  90 bpm; the table in the manual's order.
- Slope 0, symmetry 0 %: the gain envelope is a symmetric triangle, rise time equal to fall time (2 %) and linear
  ramps (residual of a straight-line fit under 2 % of the swing) ("Linear ramps", "Equal rise and fall").
- Ch. Offset 180°: L and R envelopes in antiphase; 0°: L = R bit-identical.
- Offset 90°: the envelope shifted by a quarter period against offset 0 (2 %), judged by magnitude; the direction is
  `reported`.
- Other symmetry and slope shapes: `reported`.

**Fold** (oversampling index 0 unless stated)
- Drive 0 dB, a −12 dBFS sine: level unchanged (0.1 dB) (no fold below the ±1 boundary).
- Drive +12 dB on a −6 dBFS sine (driven peak about 2.0): no output sample past ±1 (0.05 margin), and at the input's
  crests (lag-aligned) the output is under 0.5 in magnitude ("folds back"; a hard clipper reads 1 there).
- Volume −6 dB: −6 dB against volume 0.
- Oversampling indices 0, 1, 2: alias energy `reported`.

**Waveshaper** (mix 1, output gain 0; harmonics by single-bin DFT over whole cycles of a 1 kHz sine)
- Mix 0 is bit-identical to the input.
- Hardclip: a −12 dBFS sine at input gain 0 is unchanged (identity below ±1); at input gain +12 on a −6 dBFS sine
  the peaks are ±1.0 (1e-6).
- Driven at input gain +12 on a −6 dBFS sine: the five symmetric equations have the second harmonic under −80 dB
  relative to the fundamental; Asymmetric has it above −60 dB ("produces even harmonics").
- Asymmetric, a −12 dBFS sine at input gain 0: the negative half-cycles equal the input (1e-6) ("negative side stays
  linear").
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

- Exact signal lengths, step durations, analysis windows and the per-row render length within the signal rules
  above (keep a whole run under about 30 s per rate).
- Whether shared helpers move out of `fxContainers.ts` into a common module, and the file split of the new lib.
- How the table groups rows on the page.
- Splitting a claim into several rows or merging trivial ones, as long as every claim above is covered.

## Scope of the row list (design call)

The rows above are the contract. Manual claims deliberately left out: Delay's feedback filter at 0 % ("no
filtering"; it cannot be isolated from the feedback ratio, which the 0.96 row already covers) and its limiter's
50 / 250 ms; Crusher's 1000 Hz anti-alias floor; Maximizer's meter range and Stereo Tool's Auto Gain (UI); every
sidechain claim; every smoothing or interpolation time (live behaviour, not an offline render of fixed settings).
