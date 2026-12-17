# Instrument contract audit — design

Date: 2026-12-17. Branch `feat/instrument-contract-audit`. Next gap in the coverage survey after the modulation audit
(`debug/2026-12-17-modulation/note.md`). In-flight work: the PR that completes the audit deletes this spec (durable
decisions go to the debug note, the CLAUDE.md files and the skill reference first).

## Intent

Every demo is also an SDK defect hunt. The installed SDK (0.1.8) ships 26 instrument factories
(`InstrumentFactories` in `@opendaw/studio-adapters`) with 25 manuals
(`packages/app/manual/public/devices/instruments/*.md` in the pinned openDAW checkout, about 20 000 words). Until now
this repo has audited one of them (Nano, `nano-play-modes-debug-demo.html`, six play-mode rows) and spot-checked
project tuning on two (`skill-claims-debug-demo.html?row=base-frequency`).

The user chose to cover instruments in two stages: **first a shared contract checked on every note-playing
instrument (this audit)**, then later audits per family that read each manual's own claims, built on this audit's
harness. This audit is therefore wide and shallow on purpose: the same six checks on every instrument, finding
engine-level defects (placement, pitch, tuning, velocity, voices left sounding, non-determinism) wherever they are.

Success: an unlisted page `instrument-contract-audit-debug-demo.html` that, on a real click on Run, renders every row
offline at 48 kHz and at 44.1 kHz (`?rate=44100`), every row OK except the ones the note lists as findings; a debug
note with the runs; a draft per upstream finding (`/sdk-issue`); a CLAUDE.md standing-sweep bullet; the skill
reference (`instruments.md`, `time-pitch.md` tuning list) corrected where measured.

## Goals

- Six checks, written once, run against a **profile** per instrument (below).
- Exact wherever the sound allows: bit-exact silence, byte-identical renders, frame positions; tolerances only where
  a reader needs them (a frequency read), each stated with its reason as a named constant.
- Positive controls on the page (`control-*` rows that must read `differs`) and a synthesised-defect unit test per
  judge, so no check can pass vacuously. Every comparison carries an absolute level floor (memory: the near-silent
  Freeze vs Bounce page passed every A/B check).
- Deterministic, offline, silent, no hardware; the time per rate is measured on the first run (render sharing below keeps it down).
- A profile/judge layout the later family audits extend with their own claim rows without touching the judges.

## Non-goals

- Each manual's device-specific claims (filter ranges, envelope shapes, Cubed's accent, Guitar's patterns, Korpus's
  materials, Tubular's algorithms…): the later family audits.
- Soundfont (the user: "leave Soundfont for the sample-player audit"; it needs an in-memory `.sf2` writer and a load
  path around the throwing `soundfontService`).
- Tape (plays audio regions; covered by the recording, stretch and export audits), MIDI Output (no audio; its own
  timing audit), Wclap (external plug-in).
- Cubed's and Surgeon's own sequencers, Guitar's Chords mode: only their response to track notes.
- Live input, `AudioContext` timing, UI.

## Anti-goals

- A port of a crate's DSP as the expected value. The openDAW code is AGPL: adapt the approach, never copy. Expected
  values come from rules the manual states in words ("key 60 plays at Tune, every key above or below moves it by a
  semitone"), from equal temperament against the project's A4, or from a constant named in the source and cited as
  `source: <file:line>`.
- A row that passes on silence, on an empty series, or on two renders that are identical because nothing ran.
- Bands fitted to the first run. A per-profile limit (onset, release, pitch window) is set from the manual or the
  instrument's documented nature (a bowed start, a pitch sweep), written down with its reason BEFORE the first full
  run; a row that then fails is read, not re-banded.

## Approaches

Considered (the user picked A):
- **A. An offline audit page, as the modulation and effects audits (chosen).** A real click on Run, each row through
  `renderOfflineSlice` (`src/lib/offlineScan.ts`), `?rate=44100` for the second page rate, `#audit-state` counts and
  a summary upload to `.verify-output/`, and a place in the standing sweep. Proven on four audits; measures the render
  path the SDK ships. Trade-off: a browser run, not CI.
- B. Vitest rendering in Node against `engine.wasm`. Fast and CI-run, but the skill's testing reference documents only
  syncing a graph into the engine and reading its checksum, not rendering; stock instruments are plugins linked at
  boot through `device-linker`, and running that without the offline worker is unproven here. It would open with a
  research spike that may fail, and the judges would rest on a path no demo uses. Left for a separate spike.

## The instruments (22)

| Group | Instruments | Set-up (the profile's builder) |
|---|---|---|
| Synths | Vaporisateur, Neon, Tubular, Korpus | factory defaults |
| Scripted | Apparat | one small test script: a sine at the note's frequency, gain = velocity, a short linear release |
| Physical / strummed | Guitar | Keys mode (track notes played on the strings); confirm the stroke humanize delay (`device-guitar/src/device.rs:26,473`) applies on that path |
| Self-sequencing | Cubed | own pattern empty; its sequencer runs with the transport (`instruments.md:212-214`, `cubed.md:179`), so the `idle` gate (below) proves an empty pattern is silent |
| Self-sequencing | Surgeon | pattern selector **Off**: "While **Off**, Surgeon plays the notes of its track … one note at a time" (`surgeon.md:36-37`; crate test `device-surgeon/tests/notes.rs`). Its line 14, "Surgeon takes no notes from its track", contradicts line 36: a candidate manual finding, drafted if the rows confirm line 36 |
| Samplers | Nano, Playfield (one pad), Sampler | an in-memory sine sample (as the Nano audit, `sineSample`), root key 60 |
| Drums | OpenDrum Bell, Clap, Cymbal, Hat, Kick, Perc, Rim, Shaker, Snare, Tom | factory defaults |
| Container | Composite | one layer holding Vaporisateur |

The builder confirms for each that a track note reaches it in an offline render with the set-up above; an instrument
that cannot be made to sound from a track note is not silently dropped: its rows read `error` with the reason, and
the note says why.

## The profile (one per instrument), in two parts

The later family audits inherit this shape, so it is split (Fable's review):

- **Data profile** (`instrumentContractProfiles/`, no SDK value imports, loaded by Node tests): ids, labels, limits,
  rules, authorities, readers, and per-check overrides as field paths and values.
- **Builder** (`instrumentContractBuilders.ts`, keyed by id, imports the SDK): creates the instrument on a project
  and applies a field path / value list to a render copy.

Data profile fields:

- `id`, `label`, `factory` (the `InstrumentFactories` key, a string)
- `overrides` per check (my call, from the user's "anything you can measure exactly"): field writes applied on the
  render copy for that check only, to isolate the claim it reads (e.g. the kick's Drift 0 and Pitch 0 for its pitch
  rows, a synth's vibrato / unison / detune off), each written from the manual's own description of the control with
  a one-line reason. Onset, release and determinism read the factory default sound; pitch, tune and tuning may
  override. The applied paths and values are recorded in the row's envelope, so a row can prove which sound it read.
- `pitch`: `{ kind: "tracked", rule, reader }` (key → expected Hz or semitones, from the manual's rule against the
  project A4) or `{ kind: "none", reason }`. Only the shaker is `none` (`opendrum-shaker.md:16`: "The key does not
  change the sound, every note plays the same shaker"); clap, hat and cymbal state the key rule (`opendrum-clap.md:17`,
  `opendrum-hat.md:17`, `opendrum-cymbal.md`) and are tracked. Every tracked profile names its reader (below).
- `tuneControl`: the field the manual names (Tune / Tone / Transpose / Octave / root key / pad Key), a test value, and
  the predicted shift — or none
- `projectTuning`: `follows` (with `source:` the read site), `ignores` (byte-identical expected, with its authority),
  or `reported` (no claim either way; the figure is shown). From source (Fable's review, to be confirmed by the
  builder): follows — Vaporisateur (`device-vaporisateur/src/lib.rs:166`), Neon (`device-neon/src/lib.rs:255`), Korpus
  (`device-korpus/src/device.rs:77`), Guitar (`device-guitar/src/device.rs:583`), the OpenDrum voices through
  `opendrum-device/src/lib.rs:190` except the shaker; Tubular reads it only at `init` (`device-tubular/src/lib.rs:106`):
  `follows` on a copy whose tuning is set before the renderer is created, and the live-change case is not this audit's;
  shaker `ignores` (it reads it but has no pitch, `shaker.rs:91-92`); samplers `ignores` (`time-pitch.md:235-239`);
  Cubed (hard-coded 440, `device-cubed/src/voice.rs:331`), Surgeon (centre in Hz, `surgeon.md:23`) and Apparat (no
  host tuning call found) `reported`, so a synth that ignores the project tuning is surfaced, not enshrined
- `velocity`: the claim in the manual's terms. Most: "level rises with velocity". Cubed: velocity is an accent
  threshold at 100/127 (`cubed.md:184`), so its row pairs a value below with one above the threshold (accent differs)
  and two values on the same side (0.5 vs 0.6, byte-identical). Drum `Velocity` amount knobs are set to a stated value
  (the kick's default is 0.5, `kick.rs:72`). Tubular quantises velocity to 1..127 (`device-tubular/src/lib.rs:119`):
  test velocities are chosen on that grid
- `sustains`: a held note keeps sounding until note-off (synths, samplers) or a hit that ends by itself (drums, Guitar)
- `onsetLimitFrames` with its reason: default 1 (a ramp or sine starting at 0 makes the first non-zero sample
  noteFrame + 1); Tubular `N - 1` = 63, from its fixed 64-frame blocks (`device-tubular/src/lib.rs:36-37,127-137`);
  Guitar its humanize bound if it applies in Keys mode; a bowed or blown Korpus start from its manual
- `releaseLimitSeconds` and `silenceSource` (below)
- `pitchWindow`: where a settled pitch is read (after a sweep, after Korpus's bow locks in)
- `variesPerNote`: whose manual says no two notes are the same: Guitar, hat (`opendrum-hat.md:4`: "no two hits sound
  exactly the same"); the builder reads cymbal, rim, clap, Neon and Korpus the same way. Rim's click repeats exactly
  (`rim.rs:22-23`)

## Seeding, and why every A/B render plays one note first

Per-note variation is seeded by a counter, not by time: a note's `event.id` from the sequencer's `next_id`, starting
at 0 (`crates/engine-env/src/note_sequencer.rs:88,105,161`) feeds Guitar (`device-guitar/src/device.rs:463`) and Neon
(`device-neon/src/voice.rs:388`); a hit counter (`age`) feeds hat, cymbal, rim and clap (`hat.rs:87-89`,
`cymbal.rs:92-94`, `rim.rs:91-93`, `clap.rs:139-141`). So two notes in ONE render differ by seed for no defect. Rule:
every A/B comparison (pitch 60 vs 72, tune, tuning, velocity, determinism) puts its note FIRST and alone in its own
render. Only the `varies` row puts two notes in one render, on purpose.

## The checks (rows per profile)

Common scene (my call): 120 bpm, 4/4, the master Maximizer removed on the render copy (`mutateCopy`,
`removeMasterMaximizer`), one note region starting at bar 2, the instrument's unit soloed (memory: solo the unit
under test). Velocity 1.0 in every row but the velocity rows (velocity also moves a kick's pitch fall and a clap's
hands, `opendrum-kick.md:72`, `opendrum-clap.md:66`). The note frame follows the engine's rule
`frame_at = anchor_frame + floor(pulses_to_frames(...))` (`crates/dsp/src/ppqn.rs:50-52`).

0. **`idle-<id>`** (gate) — the same scene with no note region renders exactly zero, end to end, on every channel.
   Bar 1 is not silent by assumption: a running sequencer (Cubed) or a constant added in a filter path (Tubular's
   ladder adds 1e-8 per sample when cutoff is not 1, `device-tubular/src/fx.rs:94,113`) would make it non-zero. A
   profile whose gate is not OK has its other rows read `error` ("idle not silent"), as `probe-reference` stops the
   modulation audit; the gate row itself is the finding to read.
1. **`onset-<id>`** and **`onset-offgrid-<id>`** — the output is exactly zero before the note frame, the first frame
   with any sample != 0 lies in `[noteFrame, noteFrame + onsetLimitFrames]`, and the first frame above 1e-6 is reported
   beside it. Bar 2 at 120 bpm is frame 96 000 = 750 × 128 at 48 kHz and on the 10-pulse update grid, so it never
   exercises the in-quantum split (`crates/abi/src/lib.rs:2012-2035`). The off-grid row places the note at a pulse off
   the 10-pulse grid whose frame is fractional at both rates (expected `floor`, cited to `ppqn.rs:51`); a position
   landing on an integer frame is avoided (a one-frame float miss is not a defect).
2. **`pitch-<id>`** (tracked profiles) — two keys (60 and 72) in two renders, each read in its `pitchWindow`; an
   octave between them, and, where the rule gives absolute Hz, each within `PITCH_TOLERANCE_CENTS` of it. Readers,
   named per profile:
   - `f0` for harmonic sounds (synths, samplers, Apparat, kick and tom bodies once their sweep has settled)
   - `partials` for inharmonic tones with fixed ratios (bell, snare's two bodies at ratio 1.6 `snare.rs:96`, perc,
     rim, hat, cymbal): the spectral peaks of key 72 against key 60, every matched peak at ×2. Hat and cymbal partials
     scale with the key (`hat.rs:101`, `cymbal.rs:112`) but Color is a fixed-Hz filter (`hat.rs:35`), so peaks are
     aligned, not the spectral envelope
   - `band-shift` for the clap, whose key moves only Tone, a filter (`clap.rs:187,255`): with the same seed the noise
     fine structure is identical in both renders, so spectra are smoothed to bands first and the band centre's shift
     must be 12 semitones (alignment on raw spectra would peak at shift 0)
   Playfield: a pad hears only its own note at the root key (manual), so its pitch row reads one key, and a second
   key is expected silent. Plus **`tune-<id>`** where a tune control exists: the control's test value moves the read
   by the predicted shift.
3. **`tuning-<id>`** — the project's A4 moved 440 → 466.16 Hz (inside `BaseFrequencyRange`); followers move by
   `466.16 / 440` within tolerance (not 2^(1/12): 466.16 is not exactly a semitone); `ignores` renders byte-identical,
   level floor checked on the first; `reported` shows the ratio read.
4. **`velocity-<id>`** — the same note at velocity 1.0 and 0.5 (Tubular: grid values), the level of the same window
   read on each. "Rises": the lower render is quieter by at least a stated margin and both clear the level floor.
   Cubed: as its profile. A ratio is judged only where the manual or source states one (later family audits).
5. **`release-<id>`** and **`release-zero-<id>`**. Voices are cut at a threshold, not decayed to zero:
   `SILENCE_THRESHOLD 1e-4` (≈ −80 dB, `device-vaporisateur/src/voice.rs:25,165`), `SILENT 0.0001` (OpenDrum
   `kick.rs:35`, `clap.rs:52`, `snare.rs:59`), `SILENCE 1e-4` (`device-sampler/src/voice.rs:9`), `FADE_SILENCE 1e-4`
   (`device-korpus/src/voice.rs:21`), Guitar's energy gate (`device-guitar/src/string.rs:501`). Stages after the
   voices ring on: Tubular's DC blocker always runs (`device-tubular/src/fx.rs:70,100-108`), and a drum's Drive DC
   blocker (`opendrum/opendrum/src/common.rs:101-106`) runs until the device rests one second after `is_silent`
   (`opendrum-device/src/lib.rs:168-172`). No manual states when output becomes exactly zero. So:
   - `release-<id>` (judged): sustaining profiles still sound (above the floor) in the last 10 ms before the note-off,
     and the output is below −120 dBFS (`SILENCE_DB`, `mixerRoutingJudges.ts:14`) from `noteOff + releaseLimitSeconds`
     to the end; hit profiles from `noteOn + releaseLimitSeconds`. The limit comes from the manual's release figure
     where it gives one, else from the cited voice threshold and the device's documented decay, set before the run.
   - `release-zero-<id>` (`reported`): the first frame after which the output is exactly zero to the end of the
     render (or "never within the render"). Judged only where the profile cites the source constant that sets it.
6. **`determinism-<id>`** — the same render copy rendered twice gives byte-identical output (SHA-256 of the interleaved
   Float32 data). A project rebuilt from scratch (new UUIDs) is reported separately, not judged: UUID order sets the
   summing order (`src/demos/export/CLAUDE.md`), which matters for Composite and Playfield. Authority (my call):
   `source` — the SDK's own determinism design (note chance decided by a hash of `TimelineBox.seed`, "the same project
   always keeps the same notes, independent of block size, playback start", openDAW 81e26f3c9) and the export
   regression audit's standing expectation of byte-identical renders across runs. A differing render reads `differs`
   and is drafted like any finding; whether it is filed is decided at the user's read of the draft, as always.
7. **`varies-<id>`** (`variesPerNote` profiles only) — two identical notes in ONE render differ from each other (the
   manual's claim), while the determinism row shows the render itself repeats.

**`composite-identity`**: one Composite layer holding Vaporisateur renders against a bare Vaporisateur on the same
note. The layer has its own dB and pan strip (`crates/engine/src/composite.rs:121-136`); whether 0 dB / centre is
exactly ×1 with no ramp is decided from that source BEFORE the run: byte-identical if so, else judged by the strip's
law, cited.

## Render sharing

One note per render makes roughly 250 renders, each several seconds with the tails above. A scene-keyed render cache
(my call, from Fable's review): a row names its scene (instrument, overrides, key, velocity, A4, position); identical
scenes render once per run. The default-note scene serves onset, release, determinism's first render, velocity 1.0,
pitch 60 and tuning 440. Determinism's second render is forced past the cache. Family audits add claims to existing
scenes. The time budget is measured on the first full run and written into the note and the CLAUDE.md bullet.

## Positive controls (`control-*`, must read `differs`)

- pitch judged against a rule shifted one semitone; `partials` and `band-shift` fed key 71 against 60 (must not read
  12)
- onset judged against the note frame plus one quantum, at both the bar position and the off-grid position
- release whose silence window starts inside the note
- determinism comparing two renders of different velocities
- tuning: an `ignores` judge fed renders at different keys; a `follows` judge fed two renders both at 440
- tune: the control left at its default
- velocity: two renders at the same velocity judged as "rises"
- varies: an instrument that repeats exactly (the shaker, or the rim click) judged as varying
- composite identity: the layer at −6 dB
- the level floor: an all-zero render fed to every judge never reads OK (a Node test over every judge, plus one page
  row)

Each judge also gets a Node unit test fed a synthesised defect (a late onset, a 10-cent offset, a −110 dBFS tail, one
changed sample, a non-zero idle sample).

Expected count: about 22 × 9 plus the controls — roughly 220 rows (measured on the first run).

## The page

- `instrument-contract-audit-debug-demo.html` (unlisted: `noindex`, not in `src/index.tsx` or the sitemap), entry in
  `vite.config.ts`, source `src/demos/instruments/instrument-contract-audit-debug-demo.tsx`.
- "Ready" then a real click on Run; `?rate=44100`; `?instrument=<id>` and `?check=<name>` filters (a filtered run
  leaves out the controls: follow with `?check=control`).
- A table of rows (id, claim with authority, status, the figures read, the overrides applied). `#audit-state` ends at
  `data-audit-state="done"` with `data-counts="ok,notOk,errored"`; summary upload to
  `.verify-output/instrument-contract-summary-<token>.json` with the same `done:no-summary` / `done:upload-failed`
  states as the mixer and modulation pages.
- Statuses from `MrStatus` (`mixerRoutingJudges.ts:7`): `as-claimed`, `as-source`, `differs`, `reported`; `error` is
  the row-level state, as on the other pages.

## Files (my call, following the modulation audit's layout)

- `src/lib/audit/instrumentContractProfiles/` — data profiles, one file per group, plus `types.ts`
- `src/lib/audit/instrumentContractBuilders.ts` — SDK side: create each instrument, apply overrides
- `src/lib/audit/instrumentContractRows.ts` — expands profiles into rows and scenes; controls
- `src/lib/audit/instrumentContractJudges.ts` and `instrumentContractReaders.ts` — the judges; the `f0`, `partials`,
  `band-shift`, level-window, exact-zero-span and SHA readers (reuse `peakInWindow` and friends from `offlineScan.ts`
  and the frequency reader from `midiEffectSemanticsReader.ts` where they fit)
- `src/lib/audit/instrumentContractScene.ts` — builds the project, the scene cache, applies a scene to the render copy
- tests beside each (`*.test.ts`), Node where possible
- `debug/2026-12-17-instrument-contract/note.md` — design summary, runs at both rates, findings table; each finding in
  its own dated folder with a `drafts/TO-REVIEW-openDAW-<topic>.md` (`/sdk-issue`)
- CLAUDE.md standing-sweep bullet; `src/demos/instruments/CLAUDE.md` row; skill references where measured

## Workflow (as the modulation audit)

Plan with `superpowers:writing-plans`, build subagent-driven, review the design-level code with a Fable reviewer
before the first full run, run both rates in the user's Chrome (real click), read every not-OK row before calling
it a finding, PR with `/pr-review-toolkit:review-pr`.

## Left to the builder

- How each instrument is created and fed track notes offline (the builder module), including Playfield's pad,
  Sampler's sample zone, Apparat's script compile, Cubed's empty pattern, Surgeon's Off, Guitar's Keys mode.
- Confirming the source citations above against the pinned checkout before writing each profile (they come from a
  review, read but not rendered).
- The reader implementations and their tolerance constants, with their reasons; the off-grid pulse.
- Each profile's limits and overrides, set from the manuals and cited constants before the first full run.
- Whether a check is meaningless for an instrument: it reads `reported` with the manual's sentence, never silently
  skipped.
