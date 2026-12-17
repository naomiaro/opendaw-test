# Instrument Contract Audit Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An unlisted offline audit page that checks one shared contract (idle, onset, pitch, tune, project tuning, velocity, release, determinism, per-note variation) on 22 note-playing instruments, with positive controls, at both page rates.

**Architecture:** One live project holds every instrument on its own track with its own note region (and a twin instance of each). A row names one or more *scenes*; a scene is applied to a fresh copy of the live project through `renderOfflineSlice`'s `mutateCopy` (other units deleted, notes written, overrides, bpm, A4), rendered once per run through a scene cache, and judged by pure functions over Float32Arrays. Data profiles (no SDK value imports) carry each instrument's rules, limits and citations; an SDK-side builder module creates the instruments and applies scenes.

**Tech Stack:** TypeScript (strict), React + Radix Themes page, vitest (Node), `@opendaw/studio-sdk` 0.1.8, WASM offline renderer.

**Spec:** `docs/superpowers/specs/2026-12-17-instrument-contract-audit-design.md` — read it before any task; every citation there must be re-read in `/Users/naomiaro/Code/openDAWOriginal` before it goes into code.

## Global Constraints

- Branch `feat/instrument-contract-audit`; `npm run typecheck` exits 0 and `npx vitest run src/lib/audit/instrumentContract` passes before every commit.
- Files under `src/lib/audit/instrumentContract{Profiles/,Readers,Judges,Rows,Types}*` are loadable by plain Node: no SDK VALUE imports (type-only is fine). First line comment: `// Plain Node must load this file: no SDK value imports.`
- Statuses: `MrStatus` / `MrVerdict` from `src/lib/audit/mixerRoutingJudges.ts`; `error` is a row-level state, not a status.
- `SILENCE_DB = -120` (import it from `mixerRoutingJudges.ts`), level floor `LEVEL_FLOOR_DB` from `audioEffectSemanticsJudges.ts`; no judge may return OK on a render whose relevant window is below the floor (throw `LevelFloorError` via `requireLevel`).
- Expected values come from manual sentences or cited source constants (`source: <crate path>:<line>`), never from ported crate code (AGPL).
- Limits, tolerances and overrides are set and cited BEFORE the first full run (Task 8); a failing row is read, not re-banded.
- Common scene: 120 bpm, 4/4, master Maximizer removed on the copy (`removeCopyMaximizer`), note at bar 2 (pulse 3840), velocity 1.0 unless the row is a velocity row, A4 440.
- Off-grid scene: 130 bpm, note at pulse 3847 (frames 88 776.92 at 48 kHz, 81 563.80 at 44.1 kHz; the engine floors, `crates/dsp/src/ppqn.rs:50-52`). The spec left the position to the builder; 120 bpm cannot give a fractional frame at 48 kHz (25 frames per pulse).
- Every A/B comparison places its note first and alone in its own render (spec, Seeding).
- Page conventions as the modulation page (`src/demos/modulation/modulation-audit-debug-demo.tsx`): "Ready", real click on Run, `#audit-state[data-audit-state]`, `data-counts="ok,notOk,errored"`, summary upload through `uploadSummary` (`midiEffectBootstrap.ts`), `done` / `done:no-summary` / `done:upload-failed`.

## Review Focus

- A render that comes back all zeros (an instrument that never received its note): every judge must refuse OK — pinned by the all-zero test in Task 3 and the per-instrument "sounds" check in the idle/onset rows.
- A scene applied to a copy that still contains other instruments (deletion missed): the render would carry their sound — pinned by Task 1's probe test that a scene with no notes on the target is exactly zero, and by the `idle` gate.
- A cache that returns the first render for determinism's second render: determinism would pass vacuously — pinned by Task 5's test that the determinism row's second scene is `fresh: true` and the cache never serves it.
- An override path that does not exist on the box (typo, renamed field): silently ignored would mean the row reads the default sound — pinned by Task 1's builder throwing on an unknown path and Task 4's test that every override path resolves on the probe's recorded field list.
- A `partials` / `band-shift` reader that locks at shift 0 on identical-seed renders: pinned by Task 2's synthetic tests (identical noise, filter moved one octave → 12; key 71 vs 60 → not 12).

---

### Task 1: Instrument builders, scene application and the probe page (spike)

The spike: make every instrument sound from a track note offline, and record the facts later tasks set limits from.

**Files:**
- Create: `src/lib/audit/instrumentContractTypes.ts` (pure)
- Create: `src/lib/audit/instrumentContractBuilders.ts` (SDK)
- Create: `src/lib/audit/instrumentContractScene.ts` (SDK)
- Create: `instrument-contract-audit-debug-demo.html`, `src/demos/instruments/instrument-contract-audit-debug-demo.tsx` (probe mode only for now)
- Modify: `vite.config.ts` (`rollupOptions.input`: `instrumentContractAuditDebug`)
- Create: `debug/2026-12-17-instrument-contract/note.md` (Probe section)
- Test: `src/lib/audit/instrumentContractTypes.test.ts`

**Interfaces:**
- Produces (`instrumentContractTypes.ts`):
  - `INSTRUMENT_IDS` = `["vaporisateur","neon","tubular","korpus","apparat","guitar","cubed","surgeon","nano","playfield","sampler","drum-bell","drum-clap","drum-cymbal","drum-hat","drum-kick","drum-perc","drum-rim","drum-shaker","drum-snare","drum-tom","composite"] as const`; `type InstrumentId`
  - `interface Override { path: string; value: number | boolean; reason: string }` (path: a dotted field path on the instrument box, e.g. `"drift"`, `"oscillators.0.volume"`; Composite layer strip: `"layer.volume"`)
  - `interface SceneNote { positionPpqn: number; durationPpqn: number; key: number; velocity: number }`
  - `interface Scene { instrument: InstrumentId; notes: readonly SceneNote[]; bpm: number; baseFrequency: number; overrides: readonly Override[]; seconds: number; variant: "main" | "twin" | "composite-bare"; fresh?: boolean }`
  - `sceneKey(scene: Scene): string` — stable key (sorted keys, `fresh` excluded)
  - `interface StereoRender { left: Float32Array; right: Float32Array; rate: number }`
  - `noteFrame(pulse: number, bpm: number, rate: number): number` = `Math.floor(pulse * rate * 60 / (bpm * 960))`
- Produces (`instrumentContractBuilders.ts`):
  - `interface ContractRig { units: ReadonlyMap<string /* `${InstrumentId}:${variant}` */, { audioUnitUuid: string; instrumentUuid: string; regionUuid: string }> }`
  - `buildContractRig(project: Project, localAudioBuffers: Map<string, AudioBuffer>, rate: number): Promise<ContractRig>` — every instrument twice (`main`, `twin`), plus a bare Vaporisateur as `composite:composite-bare`; one note region per unit covering bars 1–4; samplers get a 1 s `sineSample(rate, 1, 440)` with root key 60; Apparat compiles a test script (sine at the note's frequency from the host's pitch, gain = velocity, 5 ms linear release); Surgeon pattern selector Off; Cubed pattern empty; Guitar Keys mode; Playfield one pad at key 60; Composite one Vaporisateur layer.
  - `applyOverride(box: Box, override: Override): void` — resolves through `PluginBoxes.fieldAt` (Apparat / Playfield / Composite through their own adapters); **throws** `Error("unknown field path '<path>' on <instrument>")` when the path does not resolve
- Produces (`instrumentContractScene.ts`):
  - `applyScene(copy: Project, rig: ContractRig, scene: Scene): void` — inside the copy: delete every instrument unit except the scene's `instrument:variant`; write `scene.notes` into its region; apply `scene.overrides`; set bpm and `rootBox.baseFrequency`; `removeCopyMaximizer(copy)`
  - `renderScene(project: Project, rig: ContractRig, scene: Scene, rate: number): Promise<StereoRender>` — `renderOfflineSlice(project, 0, scene.seconds, rate, { mutateCopy: copy => applyScene(copy, rig, scene) })`

- [ ] **Step 1: Write `instrumentContractTypes.test.ts`**: `noteFrame(3840, 120, 48000) === 96000`; `noteFrame(3847, 130, 48000) === 88776`; `noteFrame(3847, 130, 44100) === 81563`; `sceneKey` equal for two scenes differing only in `fresh` and in object key order; different for a different `key`.
- [ ] **Step 2: Run** `npx vitest run src/lib/audit/instrumentContractTypes.test.ts` — expect FAIL (module missing).
- [ ] **Step 3: Implement `instrumentContractTypes.ts`**; run the test — expect PASS.
- [ ] **Step 4: Implement the builders and the scene module.** Read the spec's citations and `plugins/opendaw/skills/opendaw/references/instruments.md` (Create an instrument, Instrument adapters and parameters, Apparat, Playfield, Composite layers, Cubed) first; reuse `buildNanoProject`'s sample-upload pattern (`midiEffectBootstrap.ts:56-104`) and `awaitSampleLoaded`.
- [ ] **Step 5: Probe page** (`?probe=1`, the only mode for now): boots with `initializeOpenDAW`, builds the rig, and for each instrument renders four scenes — no notes; key 60 one beat; key 72 one beat; key 60 with A4 466.16 — over 4 s, and prints per instrument: sounds (peak dBFS), idle exact-zero (yes / first non-zero frame and value), first frame != 0 and first frame > 1e-6 against `noteFrame`, frame where the level stays below −120 dBFS after note-off, frame after which it stays exactly 0 (or "never"), a zero-crossing f0 at keys 60 / 72 and at 466.16, peak at velocity 1.0 vs 0.5. Also lists each instrument box's field paths (for Task 4's override check). Writes the table to `.verify-output/instrument-contract-probe-<rate>.json` via `uploadSummary`.
- [ ] **Step 6: Run the probe** at 48 kHz and `?rate=44100` in the user's Chrome (claude-in-chrome, real click on Run, tab in front: memory `feedback_chrome_tab_front_before_run`). Expected: every instrument sounds; any that does not is fixed in the builder or recorded with its reason.
- [ ] **Step 7: Record** the two probe tables and the field lists in `debug/2026-12-17-instrument-contract/note.md` under "Probe (spike)", plus every spec citation re-read (confirmed / corrected, with line).
- [ ] **Step 8: Commit** — `feat(audit): instrument contract builders, scenes and probe`.

### Task 2: Readers

**Files:**
- Create: `src/lib/audit/instrumentContractReaders.ts`
- Test: `src/lib/audit/instrumentContractReaders.test.ts`

**Interfaces:**
- Consumes: `StereoRender` (Task 1).
- Produces:
  - `firstNonZeroFrame(r: StereoRender, from?: number): number | null` (either channel, `!== 0`)
  - `firstAboveFrame(r: StereoRender, amplitude: number, from?: number): number | null`
  - `lastNonZeroFrame(r: StereoRender): number | null`
  - `lastAboveDbFrame(r: StereoRender, db: number): number | null`
  - `windowPeakDb(r: StereoRender, from: number, to: number): number`
  - `renderSha256(r: StereoRender): Promise<string>` (interleaved Float32 bytes, `crypto.subtle`)
  - `readF0(r: StereoRender, from: number, to: number): number` (Hz; reuse `refinedPeak` / the zero-crossing method in `midiEffectSemanticsReader.ts` where it fits, else autocorrelation with parabolic interpolation; mono = (L+R)/2)
  - `readPartialShiftSemitones(a: StereoRender, b: StereoRender, from: number, to: number): { semitones: number; matched: number }` — the N strongest spectral peaks of `a`, each matched to the nearest peak of `b` in log frequency; median shift; `matched` = peaks found within 50 cents of that median
  - `readBandShiftSemitones(a: StereoRender, b: StereoRender, from: number, to: number): number` — magnitude spectra smoothed to 1/6-octave bands, shift of the band-energy centroid
  - `PITCH_TOLERANCE_CENTS` (value and reason chosen by the implementer from the f0 test's measured error on a 1 s sine; at most 5)
- [ ] **Step 1: Write tests** (synthesised signals at 48000 and 44100):
  - `firstNonZeroFrame` on zeros then one 1e-9 sample at 1000 → 1000; all zeros → null
  - `lastAboveDbFrame(r, -120)` on a decay with a −110 dBFS sample at 5000 then zeros → 5000
  - `renderSha256` differs when one sample changes by 1 ulp
  - `readF0` on 261.6256 Hz sine within 1 cent; on 523.2511 within 1 cent
  - `readPartialShiftSemitones` on inharmonic partials {300, 471, 822, 1290} vs ×2 → 12 ± 0.05, matched ≥ 3; vs ×2^(11/12) → 11 ± 0.05 (must not read 12)
  - `readBandShiftSemitones`: identical white noise (same seed) through a bandpass at 1 kHz vs 2 kHz → 12 ± 1; the same noise unfiltered vs itself → 0 ± 0.5 (and the raw-spectrum alignment would read 0 on the filtered pair — the reason the bands exist)
- [ ] **Step 2: Run** `npx vitest run src/lib/audit/instrumentContractReaders.test.ts` — FAIL.
- [ ] **Step 3: Implement**; run — PASS.
- [ ] **Step 4: Commit** — `feat(audit): instrument contract readers`.

### Task 3: Judges

**Files:**
- Create: `src/lib/audit/instrumentContractJudges.ts`
- Test: `src/lib/audit/instrumentContractJudges.test.ts`

**Interfaces:**
- Consumes: Task 2 readers; `MrStatus`, `MrVerdict`, `SILENCE_DB`; `requireLevel`, `LevelFloorError` (`audioEffectSemanticsJudges.ts`).
- Produces (each returns `MrVerdict`; `holds` is the status an OK result reads, `as-claimed` or `as-source`):
  - `judgeIdle(holds, r)` — every sample exactly 0
  - `judgeOnset(holds, r, noteFrame, limitFrames)` — zero before `noteFrame`; first `!== 0` in `[noteFrame, noteFrame + limitFrames]`; figure reports the 1e-6 frame too
  - `judgePitchRule(holds, r60, r72, window, expectedHz60 | null, reader: "f0" | "partials" | "band-shift")` — 12 semitones between (tolerance `PITCH_TOLERANCE_CENTS`; `partials` also needs `matched ≥ 3`); absolute Hz where given
  - `judgeShift(holds, a, b, window, expectedSemitones, reader)` (tune and tuning rows; tuning expects `12 * log2(466.16 / 440)`)
  - `judgeIdentical(holds, a, b)` — SHA equal, and `a` clears the level floor
  - `judgeDiffers(holds, a, b, window)` — SHA differs, both clear the floor (the `varies` row; Cubed's accent pair)
  - `judgeQuieter(holds, loud, quiet, window, marginDb)` — `quiet` at least `marginDb` below `loud`, both above the floor
  - `judgeRelease(holds, r, soundUntilFrame, silentFromFrame)` — level above floor in `[soundUntilFrame - 10 ms, soundUntilFrame)` (skipped for hits: `soundUntilFrame = null`), below `SILENCE_DB` from `silentFromFrame` to the end
  - `reportExactZero(r, afterFrame)` → status `reported`, figure = the frame after which all samples are 0, or "never within the render"
  - `reportRatio(a, b, window, reader)` → `reported`, the shift read
- [ ] **Step 1: Write the synthesised-defect tests**, one pair per judge (the clean input reads `holds`, the defect reads `differs`): onset one frame early / `limitFrames + 1` late; pitch 10 cents sharp at key 72; tuning ratio 2^(1/12) instead of 466.16/440 (a difference of 0.02 cents must NOT be caught — assert it reads OK; a 5-cent error must); identical vs one changed sample; release tail of one −110 dBFS sample after `silentFromFrame`; idle with one 1e-30 sample.
- [ ] **Step 2: Write the all-zero test**: every judge except `judgeIdle` and the two `report*` functions, fed all-zero renders, either throws `LevelFloorError` or returns `differs` — never `holds`.
- [ ] **Step 3: Run** `npx vitest run src/lib/audit/instrumentContractJudges.test.ts` — FAIL.
- [ ] **Step 4: Implement**; run — PASS. Break one judge on purpose (e.g. drop the floor check) and watch the all-zero test fail, then restore.
- [ ] **Step 5: Commit** — `feat(audit): instrument contract judges`.

### Task 4: Data profiles

**Files:**
- Create: `src/lib/audit/instrumentContractProfiles/types.ts`, `synths.ts` (vaporisateur, neon, tubular, korpus, apparat, guitar, cubed, surgeon), `samplers.ts` (nano, playfield, sampler), `drums.ts` (ten OpenDrum voices), `composite.ts`, `index.ts` (`PROFILES: readonly InstrumentProfile[]`)
- Test: `src/lib/audit/instrumentContractProfiles/profiles.test.ts`

**Interfaces:**
- Produces (`types.ts`):
  ```ts
  type Authority = { kind: "manual"; quote: string; where: string } | { kind: "source"; where: string };
  type PitchSpec =
    | { kind: "tracked"; reader: "f0" | "partials" | "band-shift"; hzAtKey60: number | null; singleKey?: true; authority: Authority }
    | { kind: "none"; authority: Authority };
  interface InstrumentProfile {
    id: InstrumentId; label: string; factory: string;
    overrides: Partial<Record<"pitch" | "tune" | "tuning" | "velocity", readonly Override[]>>;
    pitch: PitchSpec;
    pitchWindowMs: [number, number];            // from the note-on
    tuneControl: { path: string; value: number; expectedSemitones: number; authority: Authority } | null;
    projectTuning: { kind: "follows" | "ignores" | "reported"; authority: Authority };
    velocity: { kind: "rises"; marginDb: number; velocities: [number, number]; authority: Authority }
            | { kind: "accent"; below: [number, number]; across: [number, number]; authority: Authority }
            | { kind: "reported"; authority: Authority };
    sustains: boolean;
    onsetLimitFrames: number; onsetReason: string;
    releaseLimitSeconds: number; releaseAuthority: Authority;
    exactZero: { judged: false } | { judged: true; authority: Authority };
    variesPerNote: { kind: "varies" | "repeats"; authority: Authority } | null;
  }
  ```
- Consumes: the spec's profile section and citations; Task 1's probe facts and field lists (`debug/2026-12-17-instrument-contract/note.md`).
- [ ] **Step 1: Write `profiles.test.ts`**: 22 profiles, ids equal `INSTRUMENT_IDS`; every `Authority` has a non-empty `quote`/`where`; only `drum-shaker` has `pitch.kind === "none"`; `drum-clap` reader `band-shift`; `drum-bell`, `drum-snare`, `drum-perc`, `drum-rim`, `drum-hat`, `drum-cymbal` reader `partials`; `playfield` `singleKey`; `tubular.onsetLimitFrames === 63`; `cubed.velocity.kind === "accent"` and `cubed`, `surgeon`, `apparat` `projectTuning.kind === "reported"`; samplers and shaker `ignores`; `drum-hat.variesPerNote.kind === "varies"`, `drum-rim` `"repeats"`; every override path appears in the probe's field list for that instrument (a fixture `fieldPaths.json` copied from the probe output into `src/lib/audit/instrumentContractProfiles/`).
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Write the profiles**, every limit and override with its reason, from the manuals and the cited constants (not from the probe's figures alone: a limit read off the probe is a band fitted to the run, which the spec forbids — the probe tells where the sound is, the citation says where it must be).
- [ ] **Step 4: Run** — PASS.
- [ ] **Step 5: Commit** — `feat(audit): instrument contract profiles`.

### Task 5: Rows, controls and the scene cache

**Files:**
- Create: `src/lib/audit/instrumentContractRows.ts`
- Test: `src/lib/audit/instrumentContractRows.test.ts`

**Interfaces:**
- Consumes: Tasks 1–4.
- Produces:
  - `type Check = "idle" | "onset" | "onset-offgrid" | "pitch" | "tune" | "tuning" | "velocity" | "release" | "release-zero" | "determinism" | "determinism-twin" | "varies" | "composite-identity" | "control"`
  - `interface ContractRow { id: string; check: Check; instrument: InstrumentId; claim: string; authority: Authority; expected: MrStatus; scenes: readonly Scene[]; judge: (renders: readonly StereoRender[], rate: number) => MrVerdict | Promise<MrVerdict>; gate?: true }`
  - `CONTRACT_ROWS: readonly ContractRow[]` (profiles expanded, then `composite-identity`, then controls)
  - `resolveContractRows(instrument: string | null, check: string | null): readonly ContractRow[]` (as `resolveRows` in `modulationRows.ts`; a filter that is not `control` leaves out controls)
  - `class SceneCache { get(scene: Scene, render: () => Promise<StereoRender>): Promise<StereoRender> }` — keyed by `sceneKey`; a scene with `fresh: true` always renders and is never stored
- [ ] **Step 1: Write tests**: ids unique; every profile yields `idle`, `onset`, `onset-offgrid`, `tuning`, `release`, `release-zero`, `determinism`, `determinism-twin`; `velocity` for every profile; `pitch` for all but the shaker; `tune` only where `tuneControl`; `varies` only where `variesPerNote`; the `idle` row is `gate: true`; every A/B row's scenes each hold exactly one note at the region start (the Seeding rule), except `varies` (two identical notes); `determinism`'s second scene has `fresh: true`; `determinism-twin` uses `variant: "twin"` and expects `reported`; the controls listed in the spec's Positive controls section all exist with `expected: "differs"`; `SceneCache` renders once for two equal scenes and twice for a `fresh` one; `resolveContractRows("drum-kick", null)` holds no controls, `resolveContractRows(null, "control")` only controls.
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement**; run — PASS. Count the rows and write the number into the note.
- [ ] **Step 4: Commit** — `feat(audit): instrument contract rows and controls`.

### Task 6: The audit page

**Files:**
- Modify: `src/demos/instruments/instrument-contract-audit-debug-demo.tsx` (probe mode stays behind `?probe=1`)
- Modify: `instrument-contract-audit-debug-demo.html` (title, `noindex`)

**Interfaces:**
- Consumes: `resolveContractRows`, `SceneCache`, `renderScene`, `buildContractRig`, `uploadSummary`, `resolveRate`.
- [ ] **Step 1: Implement** after `src/demos/modulation/modulation-audit-debug-demo.tsx`: "Ready" once the rig is built; Run (real click) renders rows in order through the cache; a gate row not OK marks that instrument's later rows `error: idle not silent`; a thrown error marks only its row `error`; table columns id, instrument, check, claim (authority), status, figure, overrides applied; `#audit-state` and `data-counts`; summary `instrument-contract-summary-<token>.json` with `{ sdk: OPENDAW_SDK_VERSION, rate, rows: [{ id, status, figure, values, overrides, ok }] }`; `?rate`, `?instrument`, `?check`.
- [ ] **Step 2: Verify** `npm run typecheck` exits 0 and `npx vitest run src/lib/audit/instrumentContract` passes.
- [ ] **Step 3: Smoke run** `?instrument=nano` in the user's Chrome (real click): the page reaches `done`, the Nano rows have statuses and figures.
- [ ] **Step 4: Commit** — `feat(audit): instrument contract audit page`.

### Task 7: Fable review before the first full run

- [ ] **Step 1:** Dispatch a Fable reviewer (`model: "fable"`) on the branch diff (`git diff main...HEAD -- src/lib/audit/instrumentContract* src/demos/instruments/instrument-contract-audit-debug-demo.tsx`) with the spec: vacuous passes, wrong citations, judges that fail for non-defects, scene leaks between instruments. Report under 80 lines.
- [ ] **Step 2:** Verify each point against the source; fix Critical and Important; re-run tests and typecheck; commit `fix(audit): instrument contract review`.

### Task 8: Full runs and reading

- [ ] **Step 1:** Full run at 48 kHz (controls included), then `?rate=44100`, in the user's Chrome, tab in front, real click. Record `data-counts`, run time and summary token for each.
- [ ] **Step 2:** Every control reads `differs`; if not, the judge is broken: fix before reading anything else.
- [ ] **Step 3:** Read every not-OK row against the manual and the crate. A finding gets its own dated folder `debug/2026-12-17-<topic>/` with `note.md` and `drafts/TO-REVIEW-openDAW-<topic>.md` per `/sdk-issue` (candidates already: Surgeon manual lines 14 vs 36; Cubed's hard-coded 440). A harness fault is fixed and the run repeated.
- [ ] **Step 4:** Record both runs (counts, time, token, the expected not-OK list) in `debug/2026-12-17-instrument-contract/note.md`; commit `docs(debug): instrument contract runs`.

### Task 9: Wrap-up and PR

- [ ] **Step 1:** CLAUDE.md standing-sweep bullet (after the Freeze vs Bounce bullet): URL, real click, offline, time per rate, expected `data-counts`, the expected not-OK rows, files, note. `src/demos/instruments/CLAUDE.md`: a line pointing at the audit. Skill references (`instruments.md`, `time-pitch.md` tuning list) corrected where measured. `debug/README.md` index rows.
- [ ] **Step 2:** Remove the probe mode if nothing needs it (or keep `?probe=1` and say so in the note). Delete the spec and this plan.
- [ ] **Step 3:** `npm run typecheck`, `npx vitest run`, `npm run build` — all pass.
- [ ] **Step 4:** Commit, push, open the PR (body: what the audit checks, counts per rate, findings drafted; ends with the Claude Code line). Run `/pr-review-toolkit:review-pr`; fix Critical and Important; push; update the PR body. Hand the user the merge command.
