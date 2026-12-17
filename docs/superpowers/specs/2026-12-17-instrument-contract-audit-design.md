# Instrument contract audit — design

Date: 2026-12-17. Branch `feat/instrument-contract-audit`. Next gap in the coverage survey after the modulation audit
(`debug/2026-12-17-modulation/note.md`). In-flight work: the PR that completes the audit deletes this spec (durable
decisions go to the debug note, the CLAUDE.md files and the skill reference first).

## Intent

Every demo is also an SDK defect hunt. The installed SDK (0.1.8) ships 26 instrument factories
(`InstrumentFactories` in `@opendaw/studio-adapters`) with 24 manuals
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
- Deterministic, offline, silent, no hardware; well under a minute per rate.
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

| Group | Instruments | Set-up (the profile's `create`) |
|---|---|---|
| Synths | Vaporisateur, Neon, Tubular, Korpus | factory defaults |
| Scripted | Apparat | one small test script: a sine at the note's frequency, gain = velocity, a short linear release |
| Physical / strummed | Guitar | Keys mode (track notes played on the strings) |
| Self-sequencing | Cubed, Surgeon | own pattern empty or stopped, so only track notes sound (both manuals say they take track notes) |
| Samplers | Nano, Playfield (one pad), Sampler | an in-memory sine sample (as the Nano audit, `sineSample`), root key 60 |
| Drums | OpenDrum Bell, Clap, Cymbal, Hat, Kick, Perc, Rim, Shaker, Snare, Tom | factory defaults |
| Container | Composite | one layer holding Vaporisateur |

The builder confirms for each that a track note reaches it in an offline render with the set-up above; an instrument
that cannot be made to sound from a track note is not silently dropped: its rows read `error` with the reason, and
the note says why.

## The profile (one per instrument)

A plain data object (no SDK value imports, so Node tests load it), e.g.:

- `id`, `label`, `factory` (the `InstrumentFactories` key), `create(project, …)` for its set-up
- `overrides` per check (my call, from the user's "anything you can measure exactly"): field writes applied on the
  render copy for that check only, to isolate the claim it reads (e.g. the kick's Drift 0 and Pitch 0 for its pitch
  rows, a synth's vibrato / unison / detune off), each written from the manual's own description of the control with
  a one-line reason. Onset, release and determinism read the factory default sound; pitch, tune and tuning may
  override. A check with no override reads defaults. So the profile has a per-check set-up hook, not one `create`,
  and the later family audits inherit that shape
- `pitch`: `{ kind: "tracked", rule }` (key → expected Hz, from the manual's rule against the project A4) or
  `{ kind: "none", reason }` — only the shaker (`opendrum-shaker.md`: "The key does not change the sound, every note plays the same shaker"). The
  clap, hat and cymbal manuals state the key rule ("key 60 plays at Tune/Tone, every key above or below moves it by a
  semitone"), so they are tracked; being inharmonic or noise, they are read by the `spectral-shift` reader (below),
  not by an f0 reader
- `tuneControl`: the field the manual names (Tune / Transpose / Octave / root key / pad Key), a test value, and the
  predicted factor — or none
- `followsProjectTuning`: true / false, with its authority (`time-pitch.md`'s list, `source:` the crate's
  `host_base_frequency` reads). Samplers false; Apparat whatever its host passes (the builder reads it; the test
  script must then either use the host's value or its own, said in the profile)
- `velocity`: `{ claim: "level rises with velocity" | "level independent", authority }`; a drum's `Velocity` amount
  knob is set to a stated value for the row
- `sustains`: whether a held note keeps sounding until note-off (synths, samplers) or is a hit that ends by itself
  (drums, Guitar pluck)
- `onsetLimitFrames`, `releaseLimitSeconds`, `pitchWindow` (where in the note to read a settled pitch: after a
  kick's sweep, after Korpus's bow locks in), each with a one-line reason
- `variesPerNote`: true for instruments whose manual says no two strokes are the same (Guitar; Korpus if its manual
  says so)

## The six checks (rows per profile)

Common scene (my call): 120 bpm, 4/4, the master Maximizer removed on the render copy (`mutateCopy`,
`removeMasterMaximizer`), one note region starting at bar 2 so bar 1 is guaranteed silence, the instrument's unit
soloed (memory: solo the unit under test). The note frame is computed from the PPQN position and the page rate.

1. **`onset-<id>`** — the output is exactly zero (all channels, every frame) before the note frame, and the first
   frame above a floor of 1e-6 lies in `[noteFrame, noteFrame + onsetLimitFrames]`. The default limit is small (a few
   frames); a slower start (a bow, breath) is a profile override with its reason.
2. **`pitch-<id>`** (tracked profiles) — two keys (60 and 72), each read in its `pitchWindow`, each within
   `PITCH_TOLERANCE_CENTS` of the rule; the two reads also checked against each other (an octave), so a constant
   offset and a wrong slope both fail. Two readers (my call): `f0` for harmonic sounds (absolute Hz against the rule)
   and `spectral-shift` for inharmonic or noise drums (hat, cymbal, clap): the log-frequency magnitude spectrum of key
   72 against key 60 in the same window, the shift that best aligns them must be 12 semitones (and a tune-control
   step its predicted semitones); no absolute Hz is claimed for those. Playfield: a pad hears only its own note at
   the root key (manual), so its pitch row reads one key, and a second key is expected silent. Plus **`tune-<id>`** where a tune control exists: the control's test value
   moves the read by the predicted factor.
3. **`tuning-<id>`** — the project's A4 moved 440 → 466.16 Hz (one semitone, inside `BaseFrequencyRange`). Followers:
   the read moves by 2^(1/12) within tolerance. Non-followers: the two renders are byte-identical (exact), with the
   level floor checked on the first.
4. **`velocity-<id>`** — the same note at velocity 1.0 and 0.5, the level of the same window read on each.
   "Rises": the 0.5 render is quieter by at least a stated margin and both clear the level floor. "Independent":
   byte-identical. A ratio is only judged where the manual or source states one (later family audits).
5. **`release-<id>`** — sustaining profiles: a note held for one beat still sounds (above the floor) in the last
   10 ms before its note-off, and the output is exactly zero from `noteOff + releaseLimitSeconds` to the end of the
   render (no voice left sounding, no denormal tail). Hit profiles: exactly zero from `noteOn + releaseLimitSeconds`.
   A decay that never reaches exact zero is a finding to read, not a reason to lengthen the limit after the fact.
6. **`determinism-<id>`** — the same scene rendered twice gives byte-identical output (SHA-256 of the interleaved
   Float32 data). Where `variesPerNote`: also two identical notes in ONE render differ from each other (the manual's
   claim), while the two renders stay identical (the variation is seeded, not random per render). Authority (my
   call): `source` — the SDK's own determinism design (note chance decided by a hash of `TimelineBox.seed`, "the same
   project always keeps the same notes, independent of block size, playback start", openDAW 81e26f3c9) and the export
   regression audit's standing expectation of byte-identical renders across runs. A differing render reads `differs`
   and is drafted like any finding; whether it is filed is decided at the user's read of the draft, as always.

Composite adds one row, **`composite-identity`**: one Composite layer holding Vaporisateur at unity renders
byte-identical to a bare Vaporisateur on the same notes (or, if the manual's layer strip changes level, within the
stated law; the builder reads the manual first).

Positive controls (`control-*`, must read `differs`): a pitch row judged against a rule shifted one semitone; an
onset row judged against the note frame plus one quantum; a release row whose silence window starts inside the
note; a determinism row comparing two renders of different velocities; a tuning non-follower row comparing renders
at different keys. Each judge also gets a Node unit test fed a synthesised defect (a late onset, a 10-cent offset, a
tail of 1e-7, one changed sample).

Expected count: about 22 × 6 plus tune rows, Composite identity and the controls — roughly 140 rows.

## The page

- `instrument-contract-audit-debug-demo.html` (unlisted: `noindex`, not in `src/index.tsx` or the sitemap), entry in
  `vite.config.ts`, source `src/demos/instruments/instrument-contract-audit-debug-demo.tsx`.
- "Ready" then a real click on Run; `?rate=44100`; `?instrument=<id>` and `?check=<name>` filters (a filtered run
  leaves out the controls: follow with `?check=control`).
- A table of rows (id, claim with authority, status, the figures read). `#audit-state` ends at
  `data-audit-state="done"` with `data-counts="ok,notOk,errored"`; summary upload to
  `.verify-output/instrument-contract-summary-<token>.json` with the same `done:no-summary` / `done:upload-failed`
  states as the mixer and modulation pages.
- Statuses as the other audits (`MrStatus` / `MrVerdict` from `mixerRoutingJudges.ts`): `as-claimed`, `as-source`,
  `differs`, `reported`, `error`.

## Files (my call, following the modulation audit's layout)

- `src/lib/audit/instrumentContractProfiles/` — one file per group (synths, drums, samplers, others) plus `types.ts`
- `src/lib/audit/instrumentContractRows.ts` — expands profiles into rows; controls
- `src/lib/audit/instrumentContractJudges.ts` — the six judges and their readers (frequency read, level windows,
  exact-zero spans, SHA); reuse `peakInWindow` and friends from `offlineScan.ts` and the frequency reader from
  `midiEffectSemanticsReader.ts` where they fit
- `src/lib/audit/instrumentContractScene.ts` — builds the project, applies a row's scene to the render copy
- tests beside each (`*.test.ts`), Node where possible
- `debug/2026-12-17-instrument-contract/note.md` — design summary, runs at both rates, findings table; each finding in
  its own dated folder with a `drafts/TO-REVIEW-openDAW-<topic>.md` (`/sdk-issue`)
- CLAUDE.md standing-sweep bullet; `src/demos/instruments/CLAUDE.md` row; skill references where measured

## Workflow (as the modulation audit)

Plan with `superpowers:writing-plans`, build subagent-driven, review the design-level code with a Fable reviewer
before the first full run, run both rates in the user's Chrome (real click), read every not-OK row before calling
it a finding, PR with `/pr-review-toolkit:review-pr`.

## Left to the builder

- How each instrument is created and fed track notes offline (the profile's `create`), including Playfield's pad,
  Sampler's sample zone, Apparat's script compile, Cubed's and Surgeon's sequencer state, Guitar's Keys mode.
- The frequency reader (zero-crossing vs autocorrelation) and its tolerance constant, with its reason.
- The default onset limit and each profile's overrides, set from the manuals before the first full run.
- Whether a check is meaningless for an instrument (e.g. velocity on an instrument with no velocity response): it
  reads `reported` with the manual's sentence, never silently skipped.
