# Instrument contract audit

**On 0.1.9 (2026-12-18):** the four findings are answered; 259 of 259 rows OK at both page rates, tuning now judged on Cubed,
Surgeon and Apparat. See [SDK 0.1.9](#sdk-019-2026-12-18).

Started 2026-12-17, SDK 0.1.8. One shared contract (idle silence, onset, pitch and tune, project tuning, velocity,
release, determinism, per-note variation) checked on every note-playing instrument the SDK ships, offline, on the
unlisted page [`instrument-contract-audit-debug-demo.html`](../../instrument-contract-audit-debug-demo.html). Design:
see Design below.

Builders `src/lib/audit/instrumentContractBuilders.ts`, scenes `src/lib/audit/instrumentContractScene.ts`, shapes
`src/lib/audit/instrumentContractTypes.ts`, the field lists for the profiles
`src/lib/audit/instrumentContractProfiles/fieldPaths.json` (from the 48 kHz probe).

## Design

Next gap in the coverage survey after the modulation audit. The user chose two stages: first a shared contract on every
note-playing instrument (this audit, wide and shallow), later audits per family reading each manual's own claims on
this harness. Soundfont (needs a `.sf2` writer and a path around the throwing `soundfontService`), Tape, MIDI Output and
Wclap are out; Cubed's and Surgeon's own sequencers and Guitar's Chords mode are out (only their response to track
notes). An offline page (`renderOfflineSlice`, `?rate=44100`, `#audit-state`, summary upload) was chosen over Vitest
rendering in Node, which is unproven for stock instruments linked through `device-linker`.

- Expected values come from the manual's words, equal temperament against the project's A4, or a constant cited as
  `source: <file:line>`; never a port of a crate's DSP (AGPL). A profile's limits are set from the manual or the
  instrument's nature with their reason BEFORE the first full run; a failing row is read, not re-banded.
- Profiles split in two: a data profile (`instrumentContractProfiles/`, no SDK value imports, loaded by Node tests) and
  a builder (`instrumentContractBuilders.ts`, imports the SDK, applies field paths and values to the render copy).
  Per-check overrides isolate the claim (a kick's Drift 0), each with a reason; applied paths are in the row's envelope.
- Seeding: a note's `event.id` (Guitar, Neon) and a hit counter (hat, cymbal, rim, clap) seed per-note variation, so
  every A/B render plays its note FIRST and alone; only the `varies` rows put two notes in one render. The clap's
  eight-hit scenes are the one exception, justified by reseeding from the counter (First runs).
- Common scene: 120 bpm, master Maximizer removed on the copy, a region at bar 2, the unit under test soloed, velocity 1.
  Idle is the gate: a profile whose idle row fails has its other rows read `error` (`idle not silent`).
- Release: voices are cut at a threshold, not decayed to zero, and no manual states when output becomes exactly zero, so
  `release` is judged (below −120 dBFS from the limit) and `release-zero` is reported unless a source constant is cited.
- Determinism is byte-identical SHA-256 of two renders of one copy; a rebuild with new UUIDs is reported, not judged
  (UUID order sets the summing order). Identical scenes render once per run (scene cache); the second determinism render
  is forced past it.
- Controls: 14 `control-*` rows must read `differs`, every judge is unit-tested on a synthesised defect, and every
  comparison carries an absolute level floor.
- `?probe=1` (the spike's five-scene render below) stays in the page for re-measuring the figures in the tables.

## Probe (spike)

`instrument-contract-audit-debug-demo.html?probe=1` (then `&rate=44100`), a real click on Run in the user's Chrome. Each
instrument (`main` unit) is rendered offline five times for 4 s at 120 bpm, the master Maximizer removed, every other
unit deleted on the copy: no note; key 60 for one beat at bar 2 (pulse 3840); key 72; key 60 with A4 at 466.16 Hz;
key 60 at velocity 0.5. Figures over both channels (max |L|, |R| per frame). Onset columns are frames minus the note
frame; the tail columns are frames minus the note-off frame ("never": the last frame of the render is above the
level). f0 is a crude zero-crossing read (rising crossings of the mid signal from note frame + 50 ms to the note-off,
crossing count in brackets when fewer than three); it is the probe's reader, not the audit's. Raw files:
`.verify-output/instrument-contract-probe-48000.json`, `-44100.json` (not committed). Tables generated from the JSON.

### 48000 Hz

SDK 0.1.8, run token 1797539398360, 12.5 s for 110 renders. Note frame 96000, note-off 120000.

| instrument | idle | first ≠ 0 | first > 1e-6 | peak dBFS | < −120 dB from (re note-off) | exact 0 from (re note-off) | f0 key 60 | f0 key 72 | f0 key 60, A4 466.16 | velocity 1 → 0.5 step dB |
|---|---|---|---|---|---|---|---|---|---|---|
| vaporisateur | exact 0 | +1 | +4 | -7.49 | +24490 | +24490 | 261.63 | 523.25 | 277.18 | 6.02 |
| neon | exact 0 | +1 | +1 | -11.19 | +3040 | never | 261.63 | 523.25 | 277.18 | 6.02 |
| tubular | exact 0 | +1 | +1 | -17.92 | +3369 | never | 261.62 | 523.25 | 277.18 | 0.00 |
| korpus | exact 0 | +1 | +1 | -13.74 | never | never | 261.57 | 523.22 | 277.12 | 5.50 |
| apparat | exact 0 | +1 | +1 | 0.00 | +240 | +241 | 261.63 | 523.25 | 261.63 | 6.02 |
| guitar | exact 0 | +172 | +172 | -8.37 | +5925 | never | 306.65 | 883.50 | 494.24 | 6.44 |
| cubed | frame 0: -1.652e-6 | -96000 | -96000 | -2.19 | +71985 | never | 274.72 | 521.82 | 274.72 | 4.82 |
| surgeon | exact 0 | +0 | +0 | 1.05 | -6642 | -6638 | 298.36 | 441.96 | 298.36 | 6.00 |
| nano | exact 0 | +1 | +1 | -3.00 | +4792 | +4800 | 440.00 | 880.00 | 440.00 | 6.02 |
| playfield | exact 0 | +1 | +1 | 0.00 | +24000 | +24000 | 440.00 | — (0) | 440.00 | 6.02 |
| sampler | exact 0 | +1 | +1 | -3.00 | +15999 | +15999 | 440.00 | 880.00 | 440.00 | 12.04 |
| drum-bell | exact 0 | +1 | +1 | -0.49 | +31998 | +31998 | 824.24 | 1116.02 | 873.24 | 6.02 |
| drum-clap | exact 0 | +0 | +0 | -0.18 | never | never | 1453.76 | 2203.21 | 1493.80 | 7.17 |
| drum-cymbal | exact 0 | +15 | +15 | -3.62 | +33226 | +33226 | 5096.10 | 5634.50 | 5098.79 | 6.02 |
| drum-hat | exact 0 | +0 | +0 | -3.48 | -13600 | -13599 | 7652.92 | 8418.51 | 7548.97 | 6.02 |
| drum-kick | exact 0 | +7 | +7 | 1.76 | +40526 | never | 51.48 | 102.99 | 54.55 | 6.13 |
| drum-perc | exact 0 | +1 | +1 | -0.14 | -8000 | -8000 | 122.81 | 243.54 | 128.91 | 5.94 |
| drum-rim | exact 0 | +7 | +7 | 1.38 | -21926 | +25664 | — (0) | — (0) | — (0) | 3.99 |
| drum-shaker | exact 0 | +0 | +0 | 0.18 | -22109 | -22109 | — (0) | — (0) | — (0) | 6.02 |
| drum-snare | exact 0 | +0 | +0 | -0.17 | +24583 | +38203 | 5160.50 | 5172.82 | 5187.93 | 6.10 |
| drum-tom | exact 0 | +0 | +0 | -0.12 | +25900 | +31999 | 88.08 | 176.17 | 93.33 | 6.02 |
| composite | exact 0 | +1 | +4 | -7.49 | +24490 | +24490 | 261.63 | 523.25 | 277.18 | 6.02 |

### 44100 Hz

SDK 0.1.8, run token 1797539458259, 12.4 s for 110 renders. Note frame 88200, note-off 110250.

| instrument | idle | first ≠ 0 | first > 1e-6 | peak dBFS | < −120 dB from (re note-off) | exact 0 from (re note-off) | f0 key 60 | f0 key 72 | f0 key 60, A4 466.16 | velocity 1 → 0.5 step dB |
|---|---|---|---|---|---|---|---|---|---|---|
| vaporisateur | exact 0 | +1 | +4 | -7.51 | +22500 | +22500 | 261.63 | 523.25 | 277.18 | 6.02 |
| neon | exact 0 | +0 | +0 | -11.26 | +2915 | never | 261.63 | 523.25 | 277.18 | 6.02 |
| tubular | exact 0 | +57 | +57 | -17.96 | +2833 | never | 261.62 | 523.25 | 277.18 | 0.00 |
| korpus | exact 0 | +1 | +1 | -13.85 | never | never | 261.56 | 523.23 | 277.12 | 5.37 |
| apparat | exact 0 | +1 | +1 | 0.00 | +221 | +221 | 261.63 | 523.25 | 261.63 | 6.02 |
| guitar | exact 0 | +158 | +158 | -8.62 | +5443 | never | 356.51 | 999.52 | 382.41 | 6.28 |
| cubed | frame 0: -4.735e-6 | -88200 | -88200 | -1.74 | +66131 | never | 272.58 | 521.84 | 272.58 | 4.75 |
| surgeon | exact 0 | +0 | +0 | 1.22 | -6101 | -6097 | 340.05 | 461.65 | 340.05 | 5.90 |
| nano | exact 0 | +1 | +1 | -3.00 | +4403 | +4410 | 440.00 | 880.00 | 440.00 | 6.02 |
| playfield | exact 0 | +1 | +1 | -0.00 | +22050 | +22050 | 440.00 | — (0) | 440.00 | 6.02 |
| sampler | exact 0 | +1 | +1 | -3.00 | +14699 | +14699 | 440.00 | 880.00 | 440.00 | 12.04 |
| drum-bell | exact 0 | +1 | +1 | -0.50 | +29398 | +29398 | 824.24 | 1116.02 | 873.24 | 6.02 |
| drum-clap | exact 0 | +0 | +0 | -1.62 | never | never | 1465.83 | 2209.92 | 1508.22 | 5.99 |
| drum-cymbal | exact 0 | +14 | +14 | -2.06 | +30516 | +30518 | 4978.33 | 5541.08 | 4996.53 | 6.02 |
| drum-hat | exact 0 | +0 | +0 | -2.49 | -12495 | -12495 | 7622.52 | 8317.53 | 7591.28 | 6.02 |
| drum-kick | exact 0 | +7 | +7 | 1.76 | +37303 | never | 51.48 | 102.99 | 54.55 | 6.15 |
| drum-perc | exact 0 | +1 | +1 | -0.17 | -7350 | -7350 | 122.81 | 243.54 | 128.90 | 5.98 |
| drum-rim | exact 0 | +7 | +7 | 1.50 | -20143 | +23510 | — (0) | — (0) | — (0) | 4.35 |
| drum-shaker | exact 0 | +0 | +0 | 1.83 | -20314 | -20313 | — (0) | — (0) | — (0) | 6.02 |
| drum-snare | exact 0 | +0 | +0 | -0.14 | +23033 | +35109 | 5067.69 | 5040.75 | 5041.54 | 6.09 |
| drum-tom | exact 0 | +0 | +0 | -0.19 | +23953 | +29399 | 88.08 | 176.18 | 93.31 | 6.02 |
| composite | exact 0 | +1 | +4 | -7.51 | +22500 | +22500 | 261.63 | 523.25 | 277.18 | 6.02 |

### Probe observations

What the figures show, nothing judged:

- Every instrument sounds from a track note at both rates (peak −18 to +1.8 dBFS).
- Cubed's idle render is not exactly zero: −1.652e-6 from frame 0 at 48 kHz (−4.735e-6 at 44.1 kHz), the empty
  pattern selected. Its key 60 / key 72 f0 reads 274.72 / 521.82 Hz (272.58 / 521.84 at 44.1 kHz), not an octave
  apart, and its first non-zero frame is frame 0 (the idle signal).
- Tubular's velocity step is 0.00 dB (peak −17.92 dBFS at velocity 1 and at 0.5) at both rates. Its first non-zero
  frame is note frame + 1 at 48 kHz and + 57 at 44.1 kHz.
- Clap and Korpus never fall below −120 dBFS within the 4 s render (1.5 s after the note-off) at either rate.
- Neon, Tubular, Guitar, Cubed and the kick fall below −120 dBFS but never reach exact zero within the render.
- Vaporisateur and Composite (one Vaporisateur layer) give the same figures in every column.
- f0 does not move with A4 466.16 Hz for Apparat, Cubed, Surgeon, Playfield, Nano and Sampler; it moves for
  Vaporisateur, Neon, Tubular, Korpus, Composite and the pitched drums (kick, tom, perc, bell) by about the ratio
  466.16 / 440.
- Playfield's key 72 render has no crossings (only the pad's own key sounds).
- Sampler's velocity step is 12.04 dB; most others are 6.0 dB (Korpus 5.5 / 5.37, Cubed 4.8, rim 4.0 / 4.35,
  clap 7.17 / 5.99, Guitar 6.44 / 6.28).
- Onsets other than + 1: Guitar + 172 (48 kHz) / + 158 (44.1 kHz), cymbal + 15 / + 14, kick and rim + 7, Surgeon,
  clap, hat, shaker, snare and tom + 0, Neon + 0 at 44.1 kHz; Vaporisateur and Composite pass 1e-6 at + 4.
- Surgeon, hat, perc, rim and shaker are below −120 dBFS before the note-off (rim's exact zero comes later,
  + 25 664 frames at 48 kHz).
- Zero-crossing f0 is meaningless on Guitar, hat, cymbal, snare, rim, clap and bell (noise, inharmonic partials or
  decay before the window); the rows read pitch with the NSDF, partials and band-shift readers instead
  (`instrumentContractReaders.ts`).

## Rows

`src/lib/audit/instrumentContractRows.ts`, counted from `CONTRACT_ROWS` (22 profiles): 259 rows.

| check | rows | note |
|---|---|---|
| idle (gate) | 22 | |
| onset | 22 | |
| onset-offgrid | 22 | 130 bpm, pulse 3847 |
| pitch | 21 | every profile but the shaker |
| tune | 18 | not Apparat, Guitar, Surgeon, shaker |
| tuning | 22 | |
| velocity | 23 | Cubed has two (below the accent threshold, across it) |
| release | 22 | |
| release-zero | 22 | |
| determinism | 22 | |
| determinism-twin | 22 | reported |
| varies | 6 | Guitar, clap, cymbal, hat, rim (repeats), shaker |
| composite-identity | 1 | |
| control | 14 | |
| **total** | **259** | |

The rows name 397 scene references, 215 distinct renders (22 of them determinism's forced second renders), about
870 s of audio per page rate (the rows' test pins these figures) (the clap's five eight-hit pitch scenes, 28 s each, are 140 s of it).

## Running part of the audit

`?instrument=` and `?check=` select rows (`resolveContractRows`). A `?check=` filter other than `idle` or `control`
adds each selected instrument's idle gate row back, so an instrument whose idle row fails stops there as in a full
run; the summary records it (`filters.gateAdded: true`). Cubed is judged against its idle floor (First runs, below).

Each scene render has a deadline, 30 s plus twice the scene's length (`sceneDeadlineMs`: the renderer runs far faster
than real time, so a render past it has stopped), and is refused on a hidden page, where the deadline's timer may be
throttled. A render past it errors its rows, and every row sharing the scene, with "render timed out after N s"; the
run goes on.

The run drops an instrument's stored renders once its last row is done (`SceneCache.done`, controls not counted),
so a full run holds one instrument's scenes at a time instead of about 290 MB; a control re-renders what it reads.

## Design review fixes (before the first run)

Readers, judges and profiles changed on a design-level review, each with a test that failed before it; no figure
here was fitted to a run. Figures from additive models of the crates (sums of the partials the source names, not
renders) are marked so.

- Partials reader: a match lies within 5 cents of the shift, not 50. At 50 cents a dense comb in a fixed band
  accepted nearly any shift (model: six squares through the cymbal's bands read an octave as 5.20 semitones).
- Hat: the pitch reads set Color 2000 Hz; at the default 6300 Hz the model misread the octave even at 5 cents.
- Rim: Drive stays at its default 12 dB (a tanh curve per sample between linear oversampling filters, so its products scale with the key; with it at 0
  the voice is two sines, too few peaks); the second tone's Ring 0.17 s (model: 4 peaks matched at the default
  0.035 s, 12 at 0.17 s); click 0.
- Perc: read by f0 at 120 Hz (box default Tune; Ratio 1 is harmonic and the Index is gone after Bite 0.03 s).
- Snare: Decay 1 s and Skin 1 on the pitch reads, window 35..300 ms (model: all six partials matched; the default
  Decay and Skin matched 1 to 3 in 40..200 ms).
- Guitar: its pitch and tune rows allow 4.23 cents (the reader's 2, DETUNE +1.21, partial 4's stretch at key 72
  +1.02; partial 4 is an assumption, not read off the crate).
- `varies` rows need the difference within 40 dB of the note's peak (one differing bit read `varies` before); the
  two notes lie an even number of beats apart (the same quantum phase at 48 kHz; none aligns at 44.1 kHz).
- The rim's `repeats` row is judged on peak |a − b| under −140 dBFS, bit-identity reported beside it: the Drive's DC
  blocker, its oversampler and the Cut high-pass are the device's and carry state from one hit to the next.
- Hash judges report peak |a − b| and the count of differing frames; partials verdicts and refusals carry both peak
  lists; f0 refusals the window's level; release rows the silence frame in seconds from the note-on and note-off.

## First runs

Two full runs on SDK 0.1.8 in Chrome, before the fixes below: token `1797544588079` at 48 kHz (241 OK, 5 not OK,
13 errored) and `1797544659582` at 44.1 kHz (242, 4, 13); summaries in `.verify-output/`. Every not-OK and errored row
was classified as the harness's, not the SDK's; each fix has a test that failed before it, and its figures come from
cited constants or from models of the crates' arithmetic (not renders), never from the runs.

| row | 48 kHz | 44.1 kHz | cause | fix |
|---|---|---|---|---|
| `idle-cubed` | differs, −88.69 dBFS from frame 0 | same | not silent by design: the VCA sums the envelopes and `vca_leak` 0.000233 (`device-cubed/src/voice.rs:444`, `generated.rs:116`), so the free-running oscillator leaks with no note (model −88.2 dBFS). Its 11 other rows were gated (`idle not silent`) | a profile `idleFloor`, Cubed's −85 dBFS (the model + 3 dB): the idle gate on the peak; onset on the first frame over −65 dBFS within +16 (derived from the VCA's ramp, in the profile); release under the floor; release-zero reported as never exact. Every other instrument stays on exact silence |
| (Cubed's pitch, gated) | | | at velocity 1 the note accents (`merger.rs:25-27`, `cubed.md:184`) and fires the wow cutoff sweep (`voice.rs:213`); Env Mod 0 still leaves `env_mod_residual` 0.20359 on the cutoff (`voice.rs:205`, `generated.rs:90`) | `pitchVelocity` 0.5 for the pitch, tune and tuning scenes (`cubed.md:184-185`, a plain step) and Cutoff 1 (`cubed.md:51`); model −0.20 / −0.21 cents |
| `pitch-surgeon` | refused, 2 partials matched | same | 130.9 Hz is the sub-sine an octave under (`surgeon.md:125`, `pattern.rs:265`). First read as the gate low-pass sweeping at fixed Hz under Length 0 (`voice.rs:192`); the second runs refuted that (below) | Length 1 (`surgeon.md:123`), kept; then the lane amounts and Strike (below) |
| `tune-drum-clap` | error `'tone' reads 750, written 500` | same | the tune row wrote the tune path twice (the clap's overrides set Tone too) | generic: the tune row's second scene drops an override on the tune path before the write |
| `pitch-drum-clap`, `tuning-drum-clap` | +234.51, +268.03 cents | +211.28 (tuning OK) | one hit's band read varies with its noise (model: 35 cents standard deviation on the octave with long noise, more on the default 60 ms) | Hands 8, Gap 0.04 s, Decay 0.2 s (`opendrum-clap.md:31-32,41`), window 0..1200 ms, and eight hits per scene 3.5 s apart, the band reader summing the bands over each hit's window. An exception to one note per A/B render, which holds because each hit's noise is reseeded from the hit counter (`clap.rs:139-141`): both renders hear the same seeds. Model over 30 seed sets: octave 14 cents standard deviation at 48 kHz (3 x 14 = 43, under 50), +1 semitone 6, the tune 13 (10, 6, 11 at 44.1 kHz); the 11-semitone control 98 cents off on average, never under 68. The rig's region grows to 16 bars to hold the hits |
| `pitch-drum-perc`, `tune-drum-perc` | −4.97, −2.78 cents (key 60 +5.89) | −4.96, −2.78 | NSDF reads a decaying sine sharp, the bias growing as (decay rate / f0)^2: model +6.4 cents at 120 Hz, Decay 0.2 s, over 10..250 ms | Decay 4 s (the field's maximum; `opendrum-perc.md:42`), model under 0.05 cents. `PITCH_TOLERANCE_CENTS`' doc now says the bias is derived per instrument; checked on the same model: kick +0.22, tom +0.48, Korpus +0.03 cents (the other f0 rows sustain, or ring for seconds) |

Second runs, with those fixes: token `1797546672994` at 48 kHz and `1797546744568` at 44.1 kHz, 258 OK, 0 not OK,
1 errored at both rates. Every fix held but Surgeon's: `pitch-surgeon` still refused with Length 1 applied (2 partials
matched; a 130.9, 514.2, 2202.8, 3230.2 Hz, b 261.3, 1038.1 Hz at 48 kHz). The corrected cause: a track note with the
slot Off takes the pattern's lane amounts while the transport plays (`crates/stock-devices/device-surgeon/src/
engine.rs:191-199`, `pattern.rs:238-243`), and the box defaults set Feedback's lane A 0.8, Strike's lane B 0.75, Fold's
lane C 0.5 and Length's lane D 1. The raised Strike and Feedback, a decaying modulation index on the Rectified wave's
non-zero mean (`voice.rs:22,182,187`), add a phase ramp that does not scale with the key and move the carrier's ±2
sidebands by ∓9 Hz (model: 1 partial matched with Strike 7 and Feedback 0.8, 11 with both at 0). Fix: the pitch and
tuning scenes zero those four lane amounts (`surgeon.md:106-107`, "The rows **A** to **D** say how much each lane adds
to it") and Strike (`surgeon.md:117`), keeping Length 1, the partials reader and 5..100 ms.

Third runs, with the Surgeon fix (`e1e5d63`): a real click in the user's Chrome, SDK 0.1.8, token `1797547051191` at
48 kHz and `1797547107927` at 44.1 kHz, 259 OK, 0 not OK, 0 errored at both rates, every control OK. `pitch-surgeon`
as-source: 11.9996 st (−0.04 cents, 12 partials matched) at 48 kHz, 11.9990 st (−0.10 cents) at 44.1 kHz.

Onset, read again after the third runs: `judgeOnset` passed on the first non-zero frame alone, so a stray 1e-30 sample
at the note frame would have stood for a note sounding 5000 frames later. In both third runs every onset row's first
frame above 1e-6 lies within its limit but Vaporisateur's and Composite's (+4 against a limit of 1, both rates, both
grids: the oscillator and the envelope rise from 0 together). The judge now also asks the 1e-6 crossing within the
larger of the row's limit and 1 ms (`ONSET_RISE_SECONDS`: under one 128-frame quantum at both rates, so a note a
quantum late still reads differs); every row of both runs holds under it (the largest crossing against its limit:
Guitar +172 / +184, Tubular +57 / +63). Cubed's floor variant is unchanged.

Level floors, read again: the reported tuning rows (`reportRatio`) read with no floor, and the tuning rows that expect
byte-identical renders took the floor over the whole render, so a sound before the note stood for it. Both now take
it on the note's own windows; a test synthesises a burst over every pitch, release, onset and tuning row's notes (it
clears the floor) and moves it to end just before the first note (`LevelFloorError`), at both rates. Two renders of
unequal length now read differs in `judgeRepeats` and `judgeIdentical`, a silent tail or not.

The Surgeon citations had dropped the `stock-devices/` segment; a profiles test now resolves every `…/….rs:N`
citation in the profiles, rows, judges, readers, scene and types files against the checkout (the file exists, its
highest cited line is inside it, and a citation with a directory starts at `crates/`). It caught 49 paths written
from a device's folder rather than the checkout's root, all rewritten.

The probe's −1.652e-6 for Cubed's idle render (Probe observations) is the sample at its first non-zero frame, frame 0,
not the render's peak; the runs report the peak.

### Runs on the merged code

After the PR review's fixes (the gate kept on a `?check=` run, render deadlines, the onset crossing rule, the window
floors), both pages were run again with a real click in Chrome on SDK 0.1.8: the audit read 259 OK / 0 not OK / 0
errored at both rates (tokens 1797549360590 at 48 kHz, 1797549419138 at 44.1 kHz, about 34 s each), every control
OK; `instrument-claims-debug-demo.html?row=all` read BUG PRESENT on both rows at both rates with `data-upload`
`uploaded` and the same figures as before (Cubed span 5.53 dB; clap key 48 +7.57 / +7.13 st, key 72 −7.87 / −8.01
st at 48 / 44.1 kHz).

## Findings

Each in its own dated folder (with its note and draft); this audit's runs are the measurement for the first two, an
unlisted page of their own (`instrument-claims-debug-demo.html`) for the other two.

| finding | rows / page | state |
|---|---|---|
| [Surgeon's manual: the overview says it takes no notes from its track](../2026-12-17-surgeon-manual-track-notes/note.md) | `pitch-surgeon` (as-source at both rates: slot Off plays the track's notes) | posted as [openDAW#636](https://github.com/andremichelle/openDAW/issues/636) |
| [Cubed, Surgeon and Apparat do not follow the project's A4](../2026-12-17-instrument-project-tuning/note.md) | `tuning-cubed`, `tuning-surgeon`, `tuning-apparat` (reported, 0 st at both rates) | posted as [openDAW#637](https://github.com/andremichelle/openDAW/issues/637) (a question) |
| [Cubed at Env Mod 0: the cutoff still moves](../2026-12-17-cubed-env-mod-residual/note.md) | `instrument-claims-debug-demo.html?row=cubed-env-mod` | BUG PRESENT at both rates (span 5.53 dB); posted as [openDAW#638](https://github.com/andremichelle/openDAW/issues/638) (a question) |
| [openDrum Clap: the room's band does not follow the key](../2026-12-17-clap-room-ignores-key/note.md) | `instrument-claims-debug-demo.html?row=clap-room` | BUG PRESENT at both rates (+7.57 / −7.87 st at 48 kHz); posted as [openDAW#639](https://github.com/andremichelle/openDAW/issues/639) |

## Citations re-read

Each source citation the audit's design rests on (the instruments, the profile, seeding, the checks; Design above), re-read in the openDAW
checkout pinned to 0.1.8 (`crates/…` and `packages/app/manual/public/devices/instruments/…`).

| Design citation | Claim | Re-read |
|---|---|---|
| `device-guitar/src/device.rs:26,473` | stroke humanize delay | confirmed: `HUMANIZE = 0.012` (26); `delay = … speed_variation * HUMANIZE * sample_rate` at note-on (473) |
| `instruments.md:212-214` (skill), `cubed.md:179` | Cubed's sequencer runs with the transport | confirmed (skill 212-214); `cubed.md:179-180` says Cubed accepts piano-roll notes while its own pattern runs, both into one voice |
| `surgeon.md:36-37`, `surgeon.md:14` | Off plays the track's notes; line 14 says it takes none | confirmed: the Off sentence is `surgeon.md:36-37` (line 35 is blank; 38 ends the next sentence); line 14 confirmed ("takes no notes from its track") |
| `device-surgeon/tests/notes.rs` | crate test for notes while Off | confirmed: line 1 "Notes from the track: they sound while the slot is Off" |
| `opendrum-shaker.md:16` | the key does not change the shaker | confirmed |
| `opendrum-clap.md:17`, `opendrum-hat.md:17`, `opendrum-cymbal.md` | key rule (60 at Tone / Tune, a semitone per key) | confirmed; cymbal at `opendrum-cymbal.md:17` |
| `device-vaporisateur/src/lib.rs:166`, `device-neon/src/lib.rs:255`, `device-korpus/src/device.rs:77` | read the project A4 per note | confirmed: `midi_to_hz_base(…, abi::base_frequency())` |
| `device-guitar/src/device.rs:583` | Guitar reads the project A4 | confirmed |
| `opendrum-device/src/lib.rs:190` | OpenDrum reads the project A4 | corrected path: `crates/stock-devices/opendrum/opendrum-device/src/lib.rs:190` (`tuning = 12·log2(base_frequency / 440)` added to the transpose) |
| `device-tubular/src/lib.rs:106` | Tubular reads it at init | confirmed: `state.base_frequency = abi::base_frequency()` |
| `shaker.rs:91-92` | shaker has no pitch | confirmed: `note_on` ignores `_transpose` (the device passes the tuning in it, so the shaker ignores A4 too) |
| `time-pitch.md:235-239` (skill) | samplers do not follow A4 | confirmed (the skill's Project tuning section) |
| `device-cubed/src/voice.rs:331` | Cubed hard-codes 440 | confirmed |
| `surgeon.md:23` | centre in Hz | confirmed |
| Apparat, no host tuning call | — | confirmed: no `base_frequency` in `device-apparat/src`, `device-surgeon/src`, `device-sampler/src`, `device-nano/src` |
| `cubed.md:184` | accent at velocity 100/127 | confirmed (184-185) |
| `kick.rs:72` | kick `velocity` default 0.5 | confirmed |
| `device-tubular/src/lib.rs:119` | velocity quantised to 1..127 | confirmed: `(velocity·127 + 0.5).clamp(1, 127) as u8` |
| `device-tubular/src/lib.rs:36-37,127-137` | fixed 64-frame blocks | confirmed: `LG_N = 6`, `N = 1 << LG_N`; `render_frame` every `N` frames |
| `opendrum-hat.md:4` | no two hits the same | confirmed |
| `rim.rs:22-23` | rim click repeats exactly | confirmed (one `CLICK_SEED`); but `rim.rs:91-93` reseeds the tone phases per hit from the hit counter, so the rim's tones vary per hit (Design lists it under Seeding too) |
| `note_sequencer.rs:88,105,161` | `next_id` from 0 | confirmed (`crates/engine-env/src/note_sequencer.rs`) |
| `device-guitar/src/device.rs:463`, `device-neon/src/voice.rs:388` | seeded by `event.id` | confirmed |
| `hat.rs:87-89`, `cymbal.rs:92-94`, `rim.rs:91-93`, `clap.rs:139-141` | seeded by a hit counter | confirmed; each voice's `start` gets the device's `hits` counter (`clap.rs:264`, `rim.rs:156`, `cymbal.rs:155`, `hat.rs:146`), named `age` in hat / cymbal / rim and `seed` in clap |
| `ppqn.rs:50-52`, `ppqn.rs:51` | `frame_at` floors | confirmed (`crates/dsp/src/ppqn.rs`) |
| `device-tubular/src/fx.rs:94,113` | ladder adds 1e-8 when cutoff is not 1 | corrected: `+ 1e-8` at 94; the cutoff = 1 early return is at 115-117 (113 is a closing brace) |
| `crates/abi/src/lib.rs:2012-2035` | in-quantum split | confirmed: `render_generating` splits at update boundaries and handles note-offs at the split |
| `snare.rs:96` | two bodies at ratio 1.6 | confirmed (`ratio: 1.6` default) |
| `hat.rs:101`, `cymbal.rs:112`, `hat.rs:35` | partials scale with the key; Color in Hz | confirmed |
| `clap.rs:187,255` | key moves Tone only | confirmed |
| `opendrum-kick.md:72`, `opendrum-clap.md:66` | velocity moves the kick's pitch fall / the clap's hands | confirmed |
| `device-vaporisateur/src/voice.rs:25,165` | `SILENCE_THRESHOLD 1e-4` | confirmed |
| `kick.rs:35`, `clap.rs:52`, `snare.rs:59` | `SILENT 0.0001` | confirmed |
| `device-sampler/src/voice.rs:9`, `device-korpus/src/voice.rs:21` | `SILENCE` / `FADE_SILENCE 1e-4` | confirmed |
| `device-guitar/src/string.rs:501` | energy gate | confirmed: `energy < 1e-12 · len` past the string's length |
| `device-tubular/src/fx.rs:70,100-108` | DC blocker always runs | confirmed `dc_r` at 70; the blocker is 101-108 |
| `opendrum/opendrum/src/common.rs:101-106` | Drive DC blocker | confirmed (loop opens at 100) |
| `opendrum-device/src/lib.rs:168-172` | device rests one second after `is_silent` | confirmed (path as above) |
| `mixerRoutingJudges.ts:7,14` (repo) | `MrStatus`, `SILENCE_DB = −120` | confirmed |
| `crates/engine/src/composite.rs:121-136` | the layer's dB and pan strip | corrected: 121-127 are the automation mappings (`GAIN` = `DefaultDecibel`, `PAN` bipolar); the strip is `SlotStrip` (136-151), a `ChannelStripProcessor` between the child and the sum. Settled: `crates/engine-env/src/channel_strip.rs:118-124` gives gains `(1 − max(pan, 0)) · g` and `(1 + min(pan, 0)) · g` with `g = db_to_gain(0) = powf(10, 0) = 1` (`crates/math/src/lib.rs:130-132`); the targets jump on the first chunk (`processing` false until then, :90, :120-123, :172), so the settled path multiplies by 1 · 1 (:163-170). The identity row expects byte-identical renders |
| openDAW 81e26f3c9 | note chance from a hash of `TimelineBox.seed` | confirmed (commit message) |

## SDK 0.1.9 (2026-12-18)

openDAW#636–#639 are closed: Surgeon's and Cubed's manuals corrected (#636, #638), the project tuning reaching Cubed,
Surgeon and scripts (#637), the clap's room following the key (#639). Each folder has the answer.

- `tuning-cubed`, `tuning-surgeon` and `tuning-apparat` are judged (`follows`); the Apparat script computes against
  `baseFrequency`. `reported` tuning rows: none.
- The line citations in the profiles moved to the 0.1.9 tag (the tables above keep the 0.1.8 lines).
- `instrument-claims-debug-demo.html?row=all` reads FIXED on both rows at both page rates.

Measured: 259, 0, 0 at both page rates (`instrument-contract-summary-1797615671781.json` at 48 kHz,
`instrument-contract-summary-1797615672805.json` at 44.1 kHz), the Mac's output device at 44.1 kHz.
