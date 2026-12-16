# Audio Effect Semantics Audit Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An unlisted, offline, deterministic audit page that renders ten stock audio effects and judges every numeric claim of their manuals (plus each manual-stated range against the schema), at 48 and 44.1 kHz.

**Architecture:** Pure modules in `src/lib/audit/` (signals, readers, judges, rows per device), tested in Node against synthesized signals and a real box graph; one page that renders each row offline through `renderOfflineSlice` with `prepareRenderCopy` (from the FX containers audit) and judges it. Every row is one manual claim with a fixed tolerance; no saved register.

**Tech Stack:** TypeScript (strict), React + Radix Themes (page), Vitest (Node), openDAW SDK 0.1.7 (WASM engine, `@opendaw/studio-core` `EffectFactories`, `@opendaw/studio-adapters` `SchemaParameters`).

**Spec:** `docs/superpowers/specs/2026-12-16-audio-effect-semantics-audit-design.md` — the rows, tolerances, signals and design calls are there; this plan does not repeat them. Every row of the spec's "Rows" section must exist with the spec's numbers.

## Global Constraints

- The manual is the claim; never derive a prediction from a crate. Where the manual has no figure the row is `reported`.
- Tolerances: levels 0.1 dB unless the spec says otherwise, times one frame, "bit-identical" exact.
- Statuses: `as-claimed`, `differs`, `reported`; a thrown build/render/judge or a failed level floor is `error` on the page.
- Level floors on the reference AND on the judged output channel(s) of every row (spec, "Level floors on both sides").
- One positive control per judge kind, expected `differs` (spec, "Positive controls").
- Indexed parameters by schema index (Revamp `order` 0..3 = 12/24/36/48 dB/oct; Fold `overSampling` 0..2).
- Signals: transients ≥ 1 s into the render at about −20 dBFS; analysis windows hold whole cycles at both rates; 997 Hz for the Crusher.
- Effects reach the unit through the adapter layer (`audioEffectsFieldOf`) and `insertEffectAt`; parameters through `src/lib/deviceFields.ts` (camel-cased schema paths, e.g. `delayMusical`, `preSyncTimeLeft`, `highPass.order`, `overSampling`).
- Every render copy loses its master Maximizer (`prepareRenderCopy`, exactly one).
- Whole run ≤ about 30 s per rate. Unlisted page (`noindex`, not in `src/index.tsx` or the sitemap).
- `npm run typecheck` exits 0 and `npx vitest run` is clean (no stray output) before every commit.
- Commits end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. **The bare Tape unit is not unity.** Every level row assumes the reference render equals the generated input. A row `bare-unit-identity` (Task 4) judges the reference against the input within 1e-6 and runs first; if it fails, every level row is suspect.
2. **A device default silently moves the reading** (Delay's `preSyncTimeLeft` defaults to index 8, `delayMillis` is additive; Compressor's Auto Makeup defaults on; Gate's hold defaults to 50 ms). Each build test asserts every baseline field the spec names, read back from the box.
3. **Per-row tempo not applied to the copy.** The 90 bpm rows must render at 90: the page sets the copy's `timelineBox.bpm` in `mutateCopy`; a Node test asserts the judge context's bpm drives the prediction, and the page test row at 90 bpm must differ from the 120 bpm prediction.
4. **A rate-dependent prediction computed for 48 kHz only.** Every reader/judge test runs at both 48 000 and 44 100.
5. **Values above full scale clipped before the device.** Signals stay within ±1; rows that need a hotter input put a Stereo Tool at +12 dB in front of the device under test (Maximizer, Fold, Waveshaper drive rows).

---

## File Structure

- Create `src/lib/audit/audioEffectSemanticsSignals.ts` — signal generators (pure).
- Create `src/lib/audit/audioEffectSemanticsReaders.ts` — measurements over Float32Arrays (pure).
- Create `src/lib/audit/audioEffectSemanticsJudges.ts` — verdict type, level floors, judge factories (pure).
- Create `src/lib/audit/audioEffectSemanticsRows.ts` — row types, `insertDevice`, range rows, `AES_ROWS`, `resolveRows`.
- Create `src/lib/audit/audioEffectSemanticsRows/{dynamics,filtersDelay,colour,controls}.ts` — the device rows (dynamics: Compressor, Gate, Maximizer; filtersDelay: Revamp, Delay; colour: Crusher, Stereo Tool, Tidal, Fold, Waveshaper; controls: positive controls and `bare-unit-identity`).
- Tests beside each: `*.test.ts`.
- Create `src/demos/effects/audio-effect-semantics-audit-debug-demo.tsx`, `audio-effect-semantics-audit-debug-demo.html`; modify `vite.config.ts` (`rollupOptions.input`, next to `fxContainersAuditDebug`).
- Create `debug/2026-12-16-audio-effect-semantics/note.md`; modify root `CLAUDE.md` (after-upgrade list), `src/demos/effects/CLAUDE.md`, `debug/README.md` index.

---

### Task 1: Signals

**Files:** Create `src/lib/audit/audioEffectSemanticsSignals.ts`, Test `src/lib/audit/audioEffectSemanticsSignals.test.ts`

**Interfaces — Produces:**
```ts
export type Stereo = [Float32Array, Float32Array];
export interface AesSignal { readonly key: string; readonly seconds: number; readonly make: (rate: number) => Stereo }
export const dbToGain: (db: number) => number;
export function sineSignal(hz: number, dbfs: number, seconds: number, side?: "both" | "left"): AesSignal;
export function stepsSignal(hz: number, segments: readonly { seconds: number; dbfs: number }[]): AesSignal; // phase-continuous
export function impulseSignal(atSeconds: number, dbfs: number, seconds: number, side?: "both" | "left"): AesSignal;
export function burstThenPilotSignal(hz: number, burst: { atSeconds: number; seconds: number; dbfs: number }, pilotDbfs: number, seconds: number): AesSignal;
export function transientSignal(dbfsPeak: number, seconds: number): AesSignal; // 1 kHz bursts, 5 ms rise, every 250 ms from 1 s
export function stereoProbeSignal(seconds: number): AesSignal; // L 440 Hz −12 dBFS, R 1 kHz −6 dBFS
```
`key` is unique per parameter set (e.g. `sine:1000:-10:4:both`), used by the page to register one sample per distinct signal.

- [ ] **Step 1: Write failing tests** — at rates 48000 and 44100: `sineSignal(1000, -6, 2).make(r)` has length `2r`, peak `dbToGain(-6)` within 1e-6, both channels equal; `side: "left"` leaves the right channel all zero; `stepsSignal` has no sample jump larger than one sine step at a segment boundary (phase continuity) and each segment's peak matches its dBFS; `impulseSignal(1, -20, 2)` has exactly one non-zero sample per channel at frame `round(1·r)` of value `dbToGain(-20)`; `burstThenPilotSignal` peak is the burst level inside the burst, the pilot level after it; every generator's |sample| ≤ 1; two signals with the same parameters have the same `key`, different parameters different keys.
- [ ] **Step 2:** `npx vitest run src/lib/audit/audioEffectSemanticsSignals.test.ts` — FAIL (module missing).
- [ ] **Step 3:** Implement the generators above.
- [ ] **Step 4:** Same command — PASS.
- [ ] **Step 5:** Commit `feat(audit): audio effect semantics signals`.

### Task 2: Readers

**Files:** Create `src/lib/audit/audioEffectSemanticsReaders.ts`, Test `…Readers.test.ts`

**Interfaces — Produces** (all pure; windows in frames `[from, to)`; throw on an empty or outside window):
```ts
export function peakDb(channel: Float32Array, from: number, to: number): number;      // max |x|, dBFS; silence −Infinity
export { rmsDb, sampleExact, maxAbsDiff, type SampleExactRead } from "./signalCompare"; // moved out of fxContainers.ts (see Step 3)
export function toneDb(channel: Float32Array, from: number, to: number, hz: number, rate: number): number; // single-bin DFT amplitude, dBFS peak-equivalent
export function harmonicDb(channel: Float32Array, from: number, to: number, hz: number, harmonic: number, rate: number): number; // relative to the fundamental
export function crestGains(output: Float32Array, input: Float32Array, from: number, to: number): { frame: number; gain: number }[]; // out/in at input's local |max| per cycle
export function impulsePeaks(channel: Float32Array, from: number, threshold: number): { frame: number; value: number }[]; // successive isolated peaks
export function onGrid(channel: Float32Array, from: number, to: number, steps: number, tolerance: number): { onGrid: boolean; worst: number; distinct: number };
export function meanHoldRun(channel: Float32Array, from: number, to: number): number; // mean length of runs of equal consecutive samples
export function envelopePeriod(gains: readonly { frame: number; gain: number }[]): number; // frames between successive minima
export function triangleFit(gains: readonly { frame: number; gain: number }[]): { riseFrames: number; fallFrames: number; residual: number }; // residual as fraction of swing
export function lagFrames(input: Float32Array, output: Float32Array, around: number, maxLag: number, rate: number): { lag: number; score: number }; // wraps bestLag
```
- [ ] **Step 1: Write failing tests**, each at 48000 and 44100, on synthesized arrays: `toneDb` of a 1 kHz sine at −12 dBFS over 0.1 s reads −12 within 0.01; `harmonicDb` of `sin + 0.001·sin(2ω)` reads −60 within 0.1 and of a pure sine < −120; `crestGains` of output = 0.5·input reads 0.5 at every crest; `impulsePeaks` finds echoes at known frames and values; `onGrid` on `round(x·15)/15` is true with `distinct ≤ 31`, false on the raw sine; `meanHoldRun` of a sample-and-hold of a 997 Hz sine at `r/20` reads `r/20` within 1 %; `envelopePeriod`/`triangleFit` on a synthesized triangle-AM sine (period 0.5 s) read the period within 0.5 % and residual < 0.5 %; `lagFrames` finds a 240-frame shift.
- [ ] **Step 2:** run the file — FAIL.
- [ ] **Step 3:** First move `SampleExactRead`, `sampleExact`, `maxAbsDiff`, `rmsDb` (and the private `assertSameShape`) verbatim from `src/lib/audit/fxContainers.ts` into a new pure module `src/lib/audit/signalCompare.ts` (no SDK imports), and have `fxContainers.ts` import and re-export them so its callers and tests are unchanged (`npx vitest run src/lib/audit/fxContainers.test.ts` still passes). Then implement. `toneDb` over whole cycles only (`to − from` a multiple of `rate/hz` when integral; the test windows are chosen so); `lagFrames` calls `bestLag` from `./lagEstimate`.
- [ ] **Step 4:** PASS. **Step 5:** Commit `feat(audit): audio effect semantics readers`.

### Task 3: Judges and verdicts

**Files:** Create `src/lib/audit/audioEffectSemanticsJudges.ts`, Test `…Judges.test.ts`

**Interfaces — Consumes:** Task 2 readers, `sampleExact` from `./signalCompare`. **Produces:**
```ts
export type AesStatus = "as-claimed" | "differs" | "reported";
export interface AesVerdict { status: AesStatus; figure: string; values: Record<string, number | null> }
export interface AesContext { rate: number; bpm: number; input: Stereo }
export type AesJudgeKind = "sample-exact" | "level" | "lag" | "grid" | "harmonic" | "period" | "render-equal" | "renders-differ" | "reported" | "custom";
export type AesJudge = ((reference: Float32Array[], renders: readonly Float32Array[][], ctx: AesContext) => AesVerdict) & { readonly kind: AesJudgeKind };
export function judge(kind: AesJudgeKind, fn: (reference: Float32Array[], renders: readonly Float32Array[][], ctx: AesContext) => AesVerdict): AesJudge; // tags a judge; later tasks build their judges with it
export const LEVEL_FLOOR_DB = -60;                 // any judged channel's peak below this → throws LevelFloorError
export class LevelFloorError extends Error {}
export function requireLevel(channel: Float32Array, from: number, to: number, what: string): void;
export function within(value: number, expected: number, tolerance: number): AesStatus; // as-claimed | differs
export const judgeBitIdentical: AesJudge;         // reference vs renders[0] (floor on reference)
export function judgeLevelChange(expectedDb: number, toleranceDb: number, read?: "tone" | "peak", hz?: number): AesJudge; // renders[0] vs reference
export function judgeRenderEqual(index: [number, number]): AesJudge; // two renders bit-identical (Auto Attack rows)
export function judgeRendersDiffer(index: [number, number]): AesJudge;
export function reported(read: (reference: Float32Array[], renders: readonly Float32Array[][], ctx: AesContext) => { figure: string; values: Record<string, number | null> }): AesJudge;
```
A floor failure throws `LevelFloorError` so the page records `error` (never a pass); `reported` judges still apply the floor.

- [ ] **Step 1: Write failing tests:** `judgeBitIdentical` → `as-claimed` on equal arrays, `differs` with the first frame on a one-ulp change, throws `LevelFloorError` on a silent reference; `judgeLevelChange(-6, 0.1)` → `as-claimed` for a 0.5× render, `differs` for 0.6×, throws when the render is silent (the output floor — Review Focus: a silent output must never pass); `judgeRenderEqual` / `judgeRendersDiffer` mirror each other; `reported` never returns anything but `reported`.
- [ ] **Step 2–4:** FAIL, implement, PASS.
- [ ] **Step 5:** Commit `feat(audit): audio effect semantics judges`.

### Task 4: Row framework, range rows, bare-unit identity

**Files:** Create `src/lib/audit/audioEffectSemanticsRows.ts`, `src/lib/audit/audioEffectSemanticsRows/controls.ts` (identity row only for now), Test `…Rows.test.ts`

**Interfaces — Consumes:** Tasks 1, 3; `insertEffectAt` (`@/lib/fxContainers`), `audioEffectsFieldOf` (`@/lib/adapterUtils`), `EffectFactories`, `SchemaParameters`. **Produces:**
```ts
export type AesDevice = "compressor" | "gate" | "maximizer" | "revamp" | "delay" | "crusher" | "stereo-tool" | "tidal" | "fold" | "waveshaper" | "harness";
export type AesBuild = (project: Project, unit: AudioUnitBox) => void;
interface AesRowBase { id: string; device: AesDevice; label: string; claim: string /* with manual section */; expected: AesStatus }
export interface AesRenderRow extends AesRowBase { kind: "render"; signal: AesSignal; bpm?: number /* default 120 */; reference: AesBuild | null; renders: readonly { label: string; build: AesBuild }[]; judge: AesJudge }
export interface AesRangeRow extends AesRowBase { kind: "range"; factory: EffectFactory; check: (descriptions: ReadonlyArray<SchemaParameters.Description>) => AesVerdict }
export type AesRow = AesRenderRow | AesRangeRow;
export function insertDevice(project: Project, unit: AudioUnitBox, factory: EffectFactory, settings: (box: EffectBox) => void): EffectBox; // one transaction: insert at the end of the chain, then settings
export const RANGE_ROWS: readonly AesRangeRow[];
export const AES_ROWS: readonly AesRow[];       // identity first, then ranges, then device rows in spec order, then controls
export function resolveRows(row: string | null, device: string | null): readonly AesRow[]; // ?row= all|<id>, ?device= all|<AesDevice>; unknown throws
export const BARE_UNIT_IDENTITY: AesRenderRow;    // reference = bare unit, judged against ctx.input within 1e-6 (both channels)
```
Range rows: one per manual-stated range in the ten manuals (the spec lists the known mismatches: Gate threshold and attack, Fold oversampling; Revamp's deprecated output gain is a `reported` row). A range check reads min/max as `valueMapping.y(0)` / `valueMapping.y(1)` of the field's description, and judges the manual's numbers exactly (−∞ for a manual "−∞"). Each range row's `expected` is `as-claimed`; the known mismatches stay `as-claimed` too (they are findings and must read not-OK; the note lists them).

- [ ] **Step 1: Write failing tests** on the box-graph fixture used by `fxContainers.test.ts` (`audioEffectHostFixture` + a `CaptureAudioBox`, the `vi.mock` of `@opendaw/studio-core` to the `EffectFactories.js` file): `insertDevice(... Gate ...)` leaves one `GateDeviceBox` on the unit's chain with the settings applied; `resolveRows("all", null)` returns `AES_ROWS`, `resolveRows(null, "gate")` only gate rows, unknown values throw naming the valid ones; ids are unique; every `RANGE_ROWS` check run against `SchemaParameters.describe` of a freshly inserted box returns a verdict without throwing, and the Gate threshold row returns `differs` with values `{ manualMin: -60, schemaMin: -80 }`; the Fold oversampling row returns `differs`; `BARE_UNIT_IDENTITY.judge` → `as-claimed` when reference equals input, `differs` at a 1e-5 difference.
- [ ] **Step 2–4:** FAIL, implement, PASS.
- [ ] **Step 5:** Commit `feat(audit): audio effect semantics rows framework and range rows`.

### Task 5: Dynamics rows (Compressor, Gate, Maximizer)

**Files:** Create `src/lib/audit/audioEffectSemanticsRows/dynamics.ts`, Test `…/dynamics.test.ts`; modify `AES_ROWS` to include them.

**Interfaces — Consumes:** Tasks 1–4. **Produces:** `export const DYNAMICS_ROWS: readonly AesRow[]` — every Compressor, Gate and Maximizer row of the spec, ids `compressor-<claim>`, `gate-<claim>`, `maximizer-<claim>`.

Notes the spec fixes: Compressor baseline (lookahead off, autoMakeup/autoAttack/autoRelease off, makeup 0, attack 0, release 250, settle ≥ 1 s); Compressor knee rows bracket the threshold (−24 dBFS peak unchanged; −16 dBFS peak reduced by between `1·(1−1/R)` and `4·(1−1/R)` dB) and judge the slope between −10 and −5 dBFS; Gate baseline (threshold −20, return 0, attack 0, hold 0, release 1, floor at its minimum, 1 kHz, "silent" < −100 dBFS); the Gate hold row uses `burstThenPilotSignal(1000, {atSeconds: 1, seconds: 0.05, dbfs: -10}, -40, 3)`; Maximizer drive rows put a Stereo Tool at +12 dB before the Maximizer.

- [ ] **Step 1: Write failing tests:** (a) every build runs on the fixture and leaves exactly the row's devices in order, with each baseline field read back at its spec value (Review Focus 2: e.g. Compressor `autoMakeup` false after the baseline, Gate `hold` 0); (b) each judge, fed synthesized "engine-correct" output computed from the manual's rule, reads `as-claimed`, and fed a 1 dB-wrong output reads `differs` (for the compressor slope: output rising 1/R dB per dB passes, 1/(R+1) fails; for the gate hold: pilot at unity for 210 ms passes, 150 ms fails); (c) the Gate floor row judges against the manual's −∞ (synthetic −72 dB output → `differs`).
- [ ] **Step 2–4:** FAIL, implement, PASS.
- [ ] **Step 5:** Commit `feat(audit): compressor, gate and maximizer rows`.

### Task 6: Revamp and Delay rows

**Files:** Create `src/lib/audit/audioEffectSemanticsRows/filtersDelay.ts`, Test `…/filtersDelay.test.ts`; add to `AES_ROWS`.

**Interfaces — Produces:** `export const FILTERS_DELAY_ROWS: readonly AesRow[]`; `export function butterworthStopDb(biquads: number, x: number): number` = `−biquads × 10·log10(1 + x⁴)`, where `biquads` = schema `order` index + 1 and `x` > 1 is how far into the stop band (f/fc for the low-pass, fc/f for the high-pass); `export function delayFractionSeconds(label: string, bpm: number): number` (from the schema's labels, e.g. "3/64" → `3/64 × 4 × 60/bpm`).

Notes the spec fixes: one Revamp band enabled at a time (all others disabled in the build); high-pass cutoff 2 kHz, low-pass 200 Hz for the slope rows, probes one and two octaves in, tolerance 0.5 dB × N; Delay baseline (dry at minimum, wet 0 dB, feedback 0, cross 0, filter 0, lfoDepth 0, preSyncTimeLeft/Right 0, preMillisTimeLeft/Right 0, delayMillis 0 on sync rows, delayMusical 0 on ms rows); impulse at 1 s, −20 dBFS; fractions over 1 s at the row's bpm are `reported`; the 0.96 and wet rows at 100 ms sync Off; the Delay table order checked against the manual's ascending list (a range-style row reading the schema labels).

- [ ] **Step 1: Write failing tests:** `butterworthStopDb(1, 2)` ≈ −12.30 dB, `butterworthStopDb(4, 4)` ≈ −96.40 (4 × −24.10); `delayFractionSeconds("1/8", 120)` = 0.25, `("1/8", 90)` ≈ 0.3333; every build's baseline fields read back (Review Focus 2: `preSyncTimeLeft` 0, `delayMillis` 0); the per-fraction rows exist for exactly the labels whose time at 120 bpm is ≤ 1 s, 1/1 is `reported`; the 90 bpm row has `bpm: 90` and its judge, given a synthetic echo at the 90 bpm time, reads `as-claimed`, and at the 120 bpm time `differs` (Review Focus 3); each judge on synthetic correct/incorrect output at both rates.
- [ ] **Step 2–4:** FAIL, implement, PASS.
- [ ] **Step 5:** Commit `feat(audit): revamp and delay rows`.

### Task 7: Crusher, Stereo Tool, Tidal, Fold, Waveshaper rows

**Files:** Create `src/lib/audit/audioEffectSemanticsRows/colour.ts`, Test `…/colour.test.ts`; add to `AES_ROWS`.

**Interfaces — Produces:** `export const COLOUR_ROWS: readonly AesRow[]`; `export function tidalFractionSeconds(label: string, bpm: number): number`.

Notes the spec fixes: Crusher 997 Hz; grid rows judge the manual's formula, distinct count `reported`; crush-rate rows judge `meanHoldRun` against `rate/20` (5 %) and `rate/sqrt(nyquist·20)` (10 %); Stereo Tool on `stereoProbeSignal`; width −100 % judged as L = R exactly and proportional to L + R; Tidal gain read by `crestGains`, trough at rate 1/1 under −40 dB, period 1 %, triangle rise = fall 2 % and residual < 2 %, offset 90° by magnitude; Fold fold-back row: at the input's crests (lag-aligned) |out| < 0.5; Waveshaper second harmonic < −80 dB for the five symmetric equations, > −60 dB for Asymmetric, the equation names as the schema's string values.

- [ ] **Step 1: Write failing tests:** builds and baseline fields as in Tasks 5–6; judges on synthetic correct and wrong output (a hard clipper fails the Fold row; a pure sine fails the Asymmetric row; a 3 dB-deep Tidal trough fails the −40 dB row; a sample-and-hold at `r/10` fails crush 100 %); the Waveshaper equation strings match the schema's allowed values (read from the box's `equation` field after a build with each).
- [ ] **Step 2–4:** FAIL, implement, PASS.
- [ ] **Step 5:** Commit `feat(audit): crusher, stereo tool, tidal, fold and waveshaper rows`.

### Task 8: Positive controls

**Files:** Modify `src/lib/audit/audioEffectSemanticsRows/controls.ts`, Test `…/controls.test.ts`.

**Interfaces — Produces:** `export const CONTROL_ROWS: readonly AesRenderRow[]` — `control-sample-exact`, `control-level`, `control-lag`, `control-grid`, `control-harmonic`, `control-period`, each built as in the spec's "Positive controls" and using the SAME judge function as the rows it guards (import it, do not re-implement), `expected: "differs"`.

- [ ] **Step 1: Failing test:** every control's judge `kind` is the kind of at least one non-control row's judge, and each control is built by the same exported factory function as those rows (the device modules export their judge factories; the controls import them); on synthetic output shaped like the control's build (e.g. 16-bit output judged on the 4-bit grid), each reads `differs`.
- [ ] **Step 2–4:** FAIL, implement, PASS.
- [ ] **Step 5:** Commit `feat(audit): positive controls`.

### Task 9: The page

**Files:** Create `src/demos/effects/audio-effect-semantics-audit-debug-demo.tsx`, `audio-effect-semantics-audit-debug-demo.html` (copy of `fx-containers-audit-debug-demo.html`, title "Audio Effect Semantics Audit"); modify `vite.config.ts` (`audioEffectSemanticsAuditDebug`).

**Interfaces — Consumes:** `AES_ROWS`, `resolveRows`, `prepareRenderCopy`, `renderOfflineSlice`, `resolveRate`, `uploadSummary`, `sourceUuid`, `SchemaParameters`.

Follow `fx-containers-audit-debug-demo.tsx` (boot, `placeSource`, `renderWith`, DOM contract, summary upload, table), with these differences:
- URL: `?rate=48000|44100&row=all|<id>&device=all|<AesDevice>`.
- Sources are per row: for each distinct `signal.key` among the selected rows, generate `signal.make(RATE)`, register it (`sourceUuid`, `localAudioBuffers`) at boot; the render length is the row's `signal.seconds`.
- `mutateCopy` first sets `copy.timelineBox.bpm` to `row.bpm ?? 120` (inside `copy.editing.modify`), then places the source with the region duration `PPQN.secondsToPulses(signal.seconds, bpm)`, then `prepareRenderCopy`.
- Range rows render nothing: build the device on a `project.copy()` (or a scratch transaction on the live project that is undone/deleted afterwards — pick one and say which in the page header comment), call `SchemaParameters.describe(schemaBoxOf(box))`, run `check`.
- A `LevelFloorError` or any throw → `status: "error"`.
- Summary `audio-effect-semantics-summary-<runToken>.json`, schema version 1, same record shape as `FxRowRecord` plus `device`.
- Table grouped by device (a header row per device).

- [ ] **Step 1:** Implement the page, HTML entry and Vite input.
- [ ] **Step 2:** `npm run typecheck` — exit 0; `npx vitest run` — clean.
- [ ] **Step 3:** On the dev server (reuse the running one if any; HTTPS), open `https://localhost:5173/audio-effect-semantics-audit-debug-demo.html` in the browser tooling, wait for "Ready", real click on Run audit, poll `#audit-state` until `done` (calls under ~100 s). Expected: `bare-unit-identity` OK, every control `differs`, no `error` rows, run ≤ ~30 s. Repeat with `?rate=44100`.
- [ ] **Step 4:** If any row errors or a control does not read `differs`, fix the harness (not the expectation) and re-run both rates. Rows reading `differs` against a claim are findings: do NOT change their expectation or tolerance.
- [ ] **Step 5:** Commit `feat(audit): audio effect semantics audit page`.

### Task 10: Findings, note, sweep entry, PR

**Files:** Create `debug/2026-12-16-audio-effect-semantics/note.md`; modify root `CLAUDE.md`, `src/demos/effects/CLAUDE.md`, `debug/README.md`; delete the spec and this plan (repo convention, in the completing PR).

- [ ] **Step 1:** For each row that is not OK: read the device crate in `/Users/naomiaro/Code/openDAWOriginal/crates/stock-devices/device-<name>/src/lib.rs` to explain it (manual wrong, engine wrong, or harness wrong). Harness wrong → back to the owning task. Otherwise record it as a finding.
- [ ] **Step 2:** Write the note in the FX containers note's shape: Question, Method (signals, readers, judges, floors, controls), Runs (date, browser, device rate, both summary file names, counts per rate), the full table at both rates, Findings (each with the manual line, the schema/crate line, the measured figure), and the manual-only finding on the Crusher level count.
- [ ] **Step 3:** Root `CLAUDE.md` after-upgrade list: an entry in the FX containers entry's style — URL, "then `?rate=44100`", real click, deterministic, no hardware, duration, "expect every row OK except the rows the note lists as findings", where rows and judges live. `src/demos/effects/CLAUDE.md`: one line pointing at the audit. `debug/README.md`: index row.
- [ ] **Step 4:** Upstream drafts: per `/sdk-issue`, one `drafts/TO-REVIEW-<target>.md` per engine-or-manual finding in the note's folder, for the user's read. Do not post.
- [ ] **Step 5:** Delete the spec and plan; `npm run typecheck`; `npx vitest run`; commit; push the branch; open the PR (body: what the audit is, counts per rate, findings list, how to run); run `/pr-review-toolkit:review-pr` and fix Critical and Important findings; hand the user the merge command.
