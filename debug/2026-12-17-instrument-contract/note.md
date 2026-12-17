# Instrument contract audit

Started 2026-12-17, SDK 0.1.8. One shared contract (idle silence, onset, pitch and tune, project tuning, velocity,
release, determinism, per-note variation) checked on every note-playing instrument the SDK ships, offline, on the
unlisted page [`instrument-contract-audit-debug-demo.html`](../../instrument-contract-audit-debug-demo.html). Design:
[`docs/superpowers/specs/2026-12-17-instrument-contract-audit-design.md`](../../docs/superpowers/specs/2026-12-17-instrument-contract-audit-design.md)
(in-flight; its durable decisions move here before it is deleted).

Builders `src/lib/audit/instrumentContractBuilders.ts`, scenes `src/lib/audit/instrumentContractScene.ts`, shapes
`src/lib/audit/instrumentContractTypes.ts`, the field lists for the profiles
`src/lib/audit/instrumentContractProfiles/fieldPaths.json` (from the 48 kHz probe).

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
  decay before the window); the readers come in Task 2.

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

The rows name 397 scene references, 214 distinct renders (22 of them determinism's forced second renders), about
750 s of audio per page rate.

## Running part of the audit

`?instrument=` and `?check=` select rows (`resolveContractRows`). A `?check=` run that leaves out `idle` runs
**ungated**: no gate row is selected, so an instrument whose idle output is not silent (Cubed, its empty pattern
selected) still has its rows rendered and judged. That is the way to read Cubed's figures; a full run stops its
rows at the gate as `idle not silent`.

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

## Citations re-read

Each source citation of the spec (sections The instruments, The profile, Seeding, The checks), re-read in the openDAW
checkout pinned to 0.1.8 (`crates/…` and `packages/app/manual/public/devices/instruments/…`).

| Spec citation | Claim | Re-read |
|---|---|---|
| `device-guitar/src/device.rs:26,473` | stroke humanize delay | confirmed: `HUMANIZE = 0.012` (26); `delay = … speed_variation * HUMANIZE * sample_rate` at note-on (473) |
| `instruments.md:212-214` (skill), `cubed.md:179` | Cubed's sequencer runs with the transport | confirmed (skill 212-214); `cubed.md:179-180` says Cubed accepts piano-roll notes while its own pattern runs, both into one voice |
| `surgeon.md:36-37`, `surgeon.md:14` | Off plays the track's notes; line 14 says it takes none | corrected: the Off sentence is `surgeon.md:35-37`; line 14 confirmed ("takes no notes from its track") |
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
| `rim.rs:22-23` | rim click repeats exactly | confirmed (one `CLICK_SEED`); but `rim.rs:91-93` reseeds the tone phases per hit from the hit counter, so the rim's tones vary per hit (the spec lists it under Seeding too) |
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
