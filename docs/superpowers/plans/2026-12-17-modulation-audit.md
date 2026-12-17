# Modulation Audit Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An unlisted offline audit page, `modulation-audit-debug-demo.html`, that renders one row per exactly-measurable
claim of the openDAW modulation manual and engine source, and judges each, at 48 kHz and 44.1 kHz.

**Architecture:** A Werkstatt "probe" effect writes the value its parameter receives to every output frame; probe
units are compiled once on the live project, and each row builds its modulators on a `project.copy()` and renders it
through the offline engine, either as a plain slice or driven by the renderer's own transport calls
(`play`/`stop`/`setPosition`/`step`). The rendered stems are read at the engine's 10-pulse update ticks and judged
by pure functions tested in Node. Modelled on the mixer and routing audit (`src/lib/audit/mixerRouting*`,
`src/demos/playback/mixer-routing-audit-debug-demo.tsx`).

**Tech Stack:** TypeScript (strict), React + Radix Themes, `@opendaw/studio-sdk` 0.1.8 (WASM engine,
`OfflineEngineRenderer`), Vitest (Node; jsdom not needed).

**Spec:** `docs/superpowers/specs/2026-12-17-modulation-audit-design.md` — read it first; the row list and every
source citation are there and are not repeated here.

## Global Constraints

- No ported openDAW engine code as expected values (AGPL). Expectations come from the manual's words, from rules
  stated in words or as constants, or from PUBLIC SDK functions (`StepsModulatorBoxAdapter.emitted`,
  `RandomModulatorBoxAdapter.focus`) labelled as cross-checks. Never port Random's hash.
- Pure files (grid, judges, scripts, rows) carry `// Plain Node must load this file: no SDK value imports.` and keep
  SDK imports type-only, like `mixerRoutingRows/types.ts`.
- `project.api.modulation` opens no transaction: call it inside `editing.modify`; ONE modulator created per
  transaction (configure and assign it in the same one).
- Parameters: reach a stock device's through the adapter layer (`SchemaParameters.knob` / `parameterFieldAdapters`),
  assign to `adapter.modulationTarget`; effect chains through `audioEffectsFieldOf` resolved outside `modify`.
- Every row that compares two renders also asserts its probe MOVED (a span floor, `MOTION_FLOOR` below).
- Every judge is proven able to fail: each family has a positive control row expecting `differs`.
- Verdicts reuse `MrStatus` / `MrVerdict` from `src/lib/audit/mixerRoutingJudges.ts` (type import).
- Page conventions: `<meta name="robots" content="noindex">`, `vite.config.ts` input entry, no index card, no sitemap.
  `#audit-state[data-audit-state]` ends `done` with `data-counts="ok,notOk,errored"`; summary to `/__verify` as
  `modulation-summary-<runToken>.json` via `auditStateAfterRun` (`src/lib/audit/exportRegressionArtifacts.ts`).
- `npm run typecheck` exits 0 and `npx vitest run src/lib/audit/modulation` passes before every commit.
- Commits end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. **44.1 kHz fractional ticks** — a tick at a non-integer frame: the reader must sample between ticks, never on one;
   test in Task 1 with bpm 120 at 44 100 (tick spacing 229.6875 frames).
2. **A probe that never moved** — a broken rig (no input feeding the Werkstatt, script not registered on the copy)
   renders zeros; every comparison judge must read `error` (via `MotionFloorError`), not `as-claimed`. Test in Task 2.
3. **A render that starts off the grid** — the first tick is the first 10-pulse position at or after the start, and
   the probe holds a stale settle value before it: readers skip everything before the first tick. Test in Task 1.
4. **Wrong stem order** — stems come back in the order named; a row with two probes must read probe A's stem as A.
   Test in Task 4 (stem channel index map) with two probes holding different stored values.
5. **A graph row on the live project** — graph rows (Replace/Duplicate/Delete/refused pointer) must run on a throwaway
   copy and terminate it; test in Task 8 that the live project's modulator count is unchanged after the graph family.

---

## File Structure

- `src/lib/audit/modulationGrid.ts` (+ test) — update-tick positions and the tick reader. Pure.
- `src/lib/audit/modulationJudges.ts` (+ test) — series judges. Pure.
- `src/lib/audit/modulationProbeScripts.ts` (+ test) — the probe Werkstatt sources. Pure.
- `src/lib/audit/modulationScene.ts` (+ test) — `ModScene` spec, `buildModulationRig` (live), `applyModScene` (copy).
- `src/lib/audit/modulationTransport.ts` (+ test) — transport-script renders through `OfflineEngineRenderer`.
- `src/lib/audit/modulationRows/types.ts` — row types and builders.
- `src/lib/audit/modulationRows/{calibration,sum,rate,transport,lfo,steps,random,depth,pdc,menu,control}.ts` (+ tests)
- `src/lib/audit/modulationRows.ts` (+ test) — the row list, unique ids, family order.
- `src/demos/modulation/modulation-audit-debug-demo.tsx`, `modulation-audit-debug-demo.html`, `vite.config.ts`.
- `debug/2026-12-17-modulation/note.md`; per-finding folders as needed.
- Docs: `plugins/opendaw/skills/opendaw/references/modulation.md`, `src/demos/modulation/CLAUDE.md`, root `CLAUDE.md`,
  `README.md` (if it lists audits), `debug/README.md` index.

---

### Task 1: Update-tick grid and tick reader

**Files:**
- Create: `src/lib/audit/modulationGrid.ts`, `src/lib/audit/modulationGrid.test.ts`

**Interfaces:**
- Produces:
  - `export const PPQN_QUARTER = 960;` `export const UPDATE_PULSES = 10;` `export const QUANTUM_FRAMES = 128;`
  - `export interface GridSpec { rate: number; bpm: number; startPulse: number; frames: number }`
  - `export function tickPulses(spec: GridSpec): number[]` — every multiple of `UPDATE_PULSES` at or after
    `startPulse` whose frame is `< frames`.
  - `export function pulseToFrame(spec: GridSpec, pulse: number): number` — fractional; `(pulse − startPulse) / 960 ×
    60 / bpm × rate`.
  - `export function readTicks(channel: Float32Array, spec: GridSpec): { pulse: number; frame: number; value: number }[]`
    — for tick k, the sample at `Math.floor((frame_k + frame_{k+1}) / 2)` (midpoint to the next tick; the last tick
    uses `frame_k + spacing/2`), skipping ticks whose midpoint is out of range.
  - `export function quantumStartFrame(frame: number): number` — `Math.floor(frame / 128) * 128`.

- [ ] **Step 1: Write the failing tests** — `tickPulses({rate:48000,bpm:120,startPulse:0,frames:1000})` is
  `[0,10,20,30]` (spacing 250 frames); at 44 100 / 120 the spacing is `229.6875`; `startPulse: 3` gives first tick 10;
  `readTicks` on a staircase built so the value changes exactly at each tick frame returns each step's value, at 44 100
  too (Review Focus 1, 3); a test that `PPQN_QUARTER` equals `PPQN.Quarter` from `@opendaw/lib-dsp`.
- [ ] **Step 2: Run** `npx vitest run src/lib/audit/modulationGrid.test.ts` — FAIL (module missing).
- [ ] **Step 3: Implement** the signatures above.
- [ ] **Step 4: Run** the test — PASS.
- [ ] **Step 5: Commit** `feat(audit): modulation update-tick grid`.

### Task 2: Series judges

**Files:**
- Create: `src/lib/audit/modulationJudges.ts`, `src/lib/audit/modulationJudges.test.ts`

**Interfaces:**
- Consumes: `MrStatus`, `MrVerdict` (type) from `mixerRoutingJudges.ts`; `fmt`, `num` from `audioEffectSemanticsJudges.ts`.
- Produces (each returns `MrVerdict`, `status` = `holds` when the property holds else `"differs"`):
  - `export const F32_ULP_TOL = 2 ** -22;` (2 ulp at 1.0) `export const MOTION_FLOOR = 0.01;`
  - `export class MotionFloorError extends Error` — thrown (row reads `error`) when a series' span `< MOTION_FLOOR`.
  - `requireMotion(values: readonly number[], what: string): void`
  - `judgeSeries(holds, got: readonly number[], expected: readonly number[], tol: number)` — max abs error.
  - `judgeBracketed(holds, got: readonly number[], lo: readonly number[], hi: readonly number[], tol: number)` — each
    value within `[min(lo,hi) − tol, max(lo,hi) + tol]` (the quantum-edge bracket, Task 6).
  - `judgeIdentical(holds, a: Float32Array, b: Float32Array)` — bit-identical; calls `requireMotion` on `a` unless
    the row passes `{ allowStill: true }` (the bit-identity rows on a still value).
  - `judgeDiffers(holds, a, b)` — at least one tick differs by more than `F32_ULP_TOL`; `requireMotion` on both.
  - `judgeConstant(holds, values, tol)` — span ≤ tol.
  - `judgePeriod(holds, values: readonly number[], pulses: readonly number[], expectedPulses: number, tolPulses: number)`
    — period from the rising crossings of the series' mean, linearly interpolated between ticks; median spacing.
  - `judgeLevels(holds, values, maxLevels: number)` — distinct values (within `F32_ULP_TOL`) count ≤ maxLevels AND on an
    even grid over −1..1 mapped to the probe's range (the row passes the mapping).
  - `judgeRepeat(holds, values, periodTicks: number)` — `values[i] === values[i + periodTicks]` for every i.
  - `judgePermutationPerCycle(holds, stepValues: readonly number[], count: number)` — split into cycles of `count`;
    each cycle holds every distinct drawn value exactly once.

- [ ] **Step 1: Write the failing tests** — for each judge one holding input → `holds`, one broken input → `differs`;
  `judgeIdentical` on two all-zero arrays throws `MotionFloorError` (Review Focus 2); `judgePeriod` on a sampled sine of
  480 pulses at 10-pulse ticks reads 480 ± 1; `judgePermutationPerCycle([1,2,3,4, 4,3,2,1], 4)` holds and
  `([1,1,3,4, …], 4)` differs.
- [ ] **Step 2: Run** `npx vitest run src/lib/audit/modulationJudges.test.ts` — FAIL.
- [ ] **Step 3: Implement.** `values` in `MrVerdict` carry the worst error and its tick index.
- [ ] **Step 4: Run** — PASS.
- [ ] **Step 5: Commit** `feat(audit): modulation series judges`.

### Task 3: Probe scripts

**Files:**
- Create: `src/lib/audit/modulationProbeScripts.ts`, `src/lib/audit/modulationProbeScripts.test.ts`

**Interfaces:**
- Produces:
  - `export type ProbeKind = "linear" | "int" | "bool" | "exp";`
  - `export const PROBE_PARAM = "p";`
  - `export function probeScript(kind: ProbeKind): string` — the declarations:
    linear `// @param p 0.5`, int `// @param p 0 0 7 int`, bool `// @param p false`, exp `// @param p 100 10 1000 exp`
    (inside the bridge's ±1000 guard); a `Processor` whose `paramChanged(label, value)` stores `value` when
    `label === "p"` and whose `process({out}, {s0, s1})` writes that value to both channels over `s0..s1`.
  - `export const PROBE_KINDS: readonly ProbeKind[]`.

- [ ] **Step 1: Write the failing test** — evaluate each script in Node (`new Function("sampleRate", code + "; return
  Processor")(48000)`), call `paramChanged("p", 0.3)`, `process` over 0..128, assert both channels hold 0.3; the exp
  declaration's min/max are within ±1000.
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement.** **Step 4: Run** — PASS.
- [ ] **Step 5: Commit** `feat(audit): modulation probe scripts`.

### Task 4: Scene, rig and stems render

**Files:**
- Create: `src/lib/audit/modulationScene.ts`, `src/lib/audit/modulationScene.test.ts`

**Interfaces:**
- Consumes: `probeScript`, `ProbeKind` (Task 3); `sourceUuid` (`exportRegressionProject.ts`) for the input sample;
  `removeCopyMaximizer` (`mixerRoutingScene.ts`); `ScriptCompiler` as `buildLiveRig` uses it.
- Produces:
  - `export type ProbeKey = "A" | "B" | "S";` — A and B are Werkstatt probes; S is a Tape with a stock device whose dB
    parameter serves `nothing-contributes-bit-identical` (StereoTool `volume`, read from the output).
  - `export interface ProbeParamShape { label: string; kind: ProbeKind; fields: Record<string, number | boolean | string> }`
    — what a live compile wrote into the `WerkstattParameterBox` for that kind (read back after the compile).
  - `export interface ModRig { units: Record<ProbeKey, UUID.Bytes>; probes: Record<"A" | "B", UUID.Bytes /* Werkstatt box */>; probeCode: Record<ProbeKind, string /* headered */>; probeParam: Record<ProbeKind, ProbeParamShape> }`
    — ONE probe Werkstatt per probe unit. Parameter boxes come only from a live compile, so the rig compiles each kind
    once on a holder on the live project (as `buildLiveRig` does), keeps the headered code and the parameter box's
    field values, and deletes the holder. `applyModScene` sets the row's kind's code on the copy's probe and creates
    its `WerkstattParameterBox` from `probeParam` (the copy's offline worker registers the script from the header).
    Task 6's calibration row is the proof the copy's probe is bound.
  - `export async function buildModulationRig(project: Project): Promise<ModRig>` — three Tapes, each with a region of
    a constant 0.1 signal (`sourceUuid`) over the longest render (60 s), a probe Werkstatt on A and B.
  - `export interface ModulatorSpec { key: string; kind: "lfo" | "steps" | "random" | "macro"; settings: Record<string, number | boolean>; steps?: number[]; enabled?: boolean; bipolar?: boolean; amount?: number }`
  - `export interface AssignmentSpec { from: string; to: { probe: ProbeKey } | { depthOf: string /* assignment key */ } | { modulatorParam: { key: string; field: string } }; depth: number; enabled?: boolean; key?: string }`
  - `export interface LaneSpec { target: { probe: ProbeKey } | { depthOf: string } | { modulator: { key: string; field: string } } | { tempo: true }; points: { pulse: number; value: number; interpolation?: "linear" | "step" }[] }`
  - `export interface ModScene { probeKind: Record<"A" | "B", ProbeKind>; probeBase: Partial<Record<ProbeKey, number>>; modulators: ModulatorSpec[]; assignments: AssignmentSpec[]; lanes?: LaneSpec[]; bpm: number; loop?: { from: number; to: number }; markers?: { pulse: number; repeat: number }[] }`
  - `export interface AppliedModScene { modulators: Map<string, UUID.Bytes>; assignments: Map<string, UUID.Bytes> }`
  - `export function applyModScene(copy: Project, rig: ModRig, scene: ModScene): AppliedModScene` — removes the
    Maximizer, sets bpm, probe code + base values, creates each modulator in ITS OWN transaction (configure +
    assign inside it), then lanes. A depth lane goes under `modulator.tracks` as a raw `TrackBox` (spec "Decided").
  - `export function stemsConfig(rig: ModRig, probes: readonly ProbeKey[]): ExportConfiguration` — stems in the order
    named, `includeAudioEffects: true`, `includeSends: false`, `useInstrumentOutput: false`.

- [ ] **Step 1: Write the failing Node tests** on the real box graph (`src/lib/testing/boxGraphFixtures.ts`): applying a
  scene with two LFOs creates two modulators with indices 0 and 1 and distinct labels (the one-per-transaction rule);
  an assignment to `{probe:"A"}` points at the probe parameter's `value` field; a `depthOf` assignment points at the
  `ModulationBox.depth`; a depth lane's `TrackBox` is parented under the modulator's `tracks`; `stemsConfig(rig,
  ["B","A"])` lists B first (Review Focus 4, the order half).
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement.** **Step 4: Run** — PASS.
- [ ] **Step 5: Commit** `feat(audit): modulation scene and rig`.

### Task 5: Transport-script renders

**Files:**
- Create: `src/lib/audit/modulationTransport.ts`, `src/lib/audit/modulationTransport.test.ts`

**Interfaces:**
- Produces:
  - `export type TransportStep = { op: "play" } | { op: "stop" } | { op: "setPosition"; pulse: number } | { op: "step"; frames: number };`
  - `export interface TransportRender { channels: Float32Array[]; marks: { op: TransportStep["op"]; frame: number }[] }`
  - `export function joinSteps(chunks: readonly Float32Array[][]): Float32Array[]` — pure, concatenates per channel
    (Node-tested).
  - `export async function renderTransportScript(project: Project, rate: number, config: ExportConfiguration, mutate: (copy: Project) => void, script: readonly TransportStep[]): Promise<TransportRender>`
    — `project.copy()`, `mutate`, `OfflineEngineRenderer.create(copy, Option.wrap(config), rate)`,
    `waitForLoading()`, then the script in order (`step` in whole quanta: throw if `frames % 128 !== 0`), `terminate()`
    and `copy.terminate()` in `finally`. `marks` records the output frame at which each op ran.
- [ ] **Step 1: Write the failing test** for `joinSteps` and for the whole-quantum guard (a pure `assertWholeQuanta`).
- [ ] **Step 2–4:** run FAIL, implement, run PASS.
- [ ] **Step 5: Commit** `feat(audit): modulation transport-script renders`.

### Task 6: Row types, calibration family and the page skeleton

This task makes the first browser run: it fixes the one fact the judges need from the engine (which quantum edge a
tick reads) and proves the rig.

**Files:**
- Create: `src/lib/audit/modulationRows/types.ts`, `src/lib/audit/modulationRows/calibration.ts` (+ test),
  `src/lib/audit/modulationRows.ts` (+ test), `src/demos/modulation/modulation-audit-debug-demo.tsx`,
  `modulation-audit-debug-demo.html`
- Modify: `vite.config.ts` (input entry)

**Interfaces:**
- Produces (`types.ts`, mirroring `mixerRoutingRows/types.ts`):
  - `export type ModFamily = "calibration" | "sum" | "rate" | "transport" | "lfo" | "steps" | "random" | "depth" | "pdc" | "menu" | "control";`
  - `export interface ModContext { rate: number }`
  - `export interface ModRender { label: string; scene: ModScene; probes: readonly ProbeKey[]; seconds?: number; startPulse?: number; keepLoop?: boolean; script?: readonly TransportStep[] }`
    (`script` set → `renderTransportScript`, else `renderOfflineSlice` with `mutateCopy: applyModScene`).
  - `export type ModJudge = (renders: readonly TransportRender[], ctx: ModContext) => MrVerdict;`
  - `export interface ModRow { id; family: ModFamily; label; claim; authority: "manual" | "source"; expected: MrStatus; kind: "render"; renders: readonly ModRender[]; judge: ModJudge }`
  - `export interface ModGraphRow { …base; kind: "graph"; check(copy: Project, rig: ModRig): MrVerdict }`
  - `export type ModAnyRow = ModRow | ModGraphRow;`
  - `renderRow`, `graphRow`, `holdsOf` as in the mixer types (controls expect `differs`).
  - `export const MODULATOR_EDGE: "start" | "end"` in `modulationGrid.ts` — set from Step 4 below; and
    `export function modelTimeOfTick(tickFrame: number): number` returning the frame the modulator value is computed
    for (quantum start or end per the edge).
- Calibration rows: `probe-reference` (A and B unmodulated at stored 0.2, 0.5, 0.8 read back within `F32_ULP_TOL`
  after the strip; this fixes the read path; an error here stops the run), `edge-saw` (`reported`: a Saw ↑ LFO
  at 1 bar on A at 120 bpm, depth 0.5 bipolar from base 0.5, figure = which edge matches).
- Page: query `?rate=48000|44100`, `?row=`, `?family=`; boots through `initializeOpenDAW`, builds the rig, shows
  "Ready"; a real click on "Run audit" runs rows in order (graph rows on a throwaway copy, terminated); table of
  rows; `#audit-state`; summary upload. Model it on `mixer-routing-audit-debug-demo.tsx` (same states:
  `idle → running:<row> → done | done:no-summary | done:upload-failed`).

- [ ] **Step 1: Write the failing tests** — `modulationRows.test.ts`: ids unique, every family has ≥ 1 row, every
  `control` row expects `differs`; `calibration.test.ts`: `probe-reference`'s judge on a synthetic stem holding the
  stored values holds, and on zeros throws `MotionFloorError`.
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement** types, calibration rows, the row list, the page, the vite entry.
- [ ] **Step 4: Browser spike (the user's Chrome through claude-in-chrome, or Playwright; dev server per
  `feedback_dev_server_reuse`):** open `https://localhost:5173/modulation-audit-debug-demo.html?family=calibration`,
  real click on Run. Expect `probe-reference` OK at both rates; if it reads zeros, the copy's probe is unbound
  (recheck Task 4's param-box recreation) or the Werkstatt has no input. Read `edge-saw`'s figure; set
  `MODULATOR_EDGE` accordingly and write the reading into `debug/2026-12-17-modulation/note.md` (create it: header,
  scope, the instrument, this finding).
- [ ] **Step 5: Run** `npm run typecheck` and the vitest files — PASS. **Commit** `feat(audit): modulation audit page
  with calibration rows`.

### Task 7: Sum, depth and polarity; rate and phase; LFO families

**Files:**
- Create: `src/lib/audit/modulationRows/{sum,rate,lfo}.ts` (+ one test file each)
- Modify: `src/lib/audit/modulationRows.ts`

**Interfaces:**
- Consumes: Tasks 1, 2, 4, 6.
- Produces: `export const SUM_ROWS: ModAnyRow[]`, `RATE_ROWS`, `LFO_ROWS` — ids exactly as the spec's sections list
  them (`offset-around-stored-value` … `offset-in-unit-space`; `sync-rate-period` … `render-start-anchors`;
  `lfo-shape-sine` … `lfo-shape-square`, `pow-centre-identity`, `pow-down-swells`, `pow-up-flattens`,
  `pow-sign-preserving`).
- Values the spec pins: bpm ≥ 240 for rows at 1/16 or faster; `sync-rate-period` samples `RatePPQNs` indices 4 (1 bar),
  6 (1/4), 10 (1/16); `free-rate-hz` at 2 Hz under bpm 90 and 150; Phase 0.25; landmarks at quarter turns, Square read
  at 1/8 and 5/8 turns (off its edges); `render-start-anchors` tolerance one quantum of phase;
  `nothing-contributes-bit-identical` on probe S with paired row `control-depth-zero-enabled` in Task 10;
  `pow-centre-identity` compares Pow AUTOMATED to centre against Pow stored 0; `pow-sign-preserving` on Saw ↑ with
  Pow ±0.5. Expected values: base + depth × folded × amount, folded = raw (bipolar) or raw × 0.5 + 0.5 (unipolar),
  clamped to 0..1, raw from the textbook shape at the turn `modelTimeOfTick` gives — no engine code.

- [ ] **Step 1: Write failing tests** per file: every row's judge, fed a synthetic render built from the textbook
  model at the row's own settings, returns its `expected`; the same with one setting perturbed (e.g. sign flipped,
  period doubled) returns `differs`.
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement** the rows. **Step 4: Run** — PASS; typecheck.
- [ ] **Step 5: Browser** `?family=sum`, `?family=rate`, `?family=lfo` at both rates; record readings in the note.
- [ ] **Step 6: Commit** `feat(audit): modulation sum, rate and LFO rows`.

### Task 8: Transport, depth/modulator-parameter and header-menu families

**Files:**
- Create: `src/lib/audit/modulationRows/{transport,depth,menu}.ts` (+ tests)
- Modify: `src/lib/audit/modulationRows.ts`

**Interfaces:**
- Produces: `TRANSPORT_ROWS` (`runs-while-stopped`, `macro-holds-while-stopped`, `realign-on-pause-resume`,
  `realign-on-locate-playing`, `realign-on-locate-paused`, `realign-at-loop-jump`, `loop-does-not-rephase-sync`,
  `loop-does-not-rephase-free`, `loop-via-marker-repeat`, `sync-under-tempo-automation`), `DEPTH_ROWS`
  (`depth-automated`, `depth-modulated`, `modulator-param-not-modulatable`, `modulator-param-automated`,
  `pattern-controls-carry-no-lane`, `range-automated` if not placed in sum), `MENU_ROWS`
  (`replace-keeps-targets-depths-automation`, `duplicate-no-targets`, `delete-removes-assignments`).
- Pinned: loop rows at 48 kHz use a loop of a whole number of quanta (1 bar at 120 bpm = 96 000 frames = 750 quanta);
  at 44.1 kHz allow one quantum of anchor granularity. Expected per the manual sentence of each row:
  `realign-at-loop-jump` → each pass equals the first; `loop-does-not-rephase-*` → passes DIFFER (the spec expects
  this row to read `differs`: leave `expected` as the manual's `as-claimed`, the finding is the row not holding).
  `modulator-param-not-modulatable` catches the throw inside `modify`, reads `as-claimed` on a refusal; the cast
  needed to compile carries a one-line comment. `replace-…` checks label, index, enabled, bipolar, amount, assignments,
  depths, and the depth lane under the new modulator's `tracks`, then a render shows the probe moving.
  Graph rows run on a throwaway copy that is terminated (Review Focus 5).

- [ ] **Step 1: Write failing tests**: transport judges on synthetic renders (a series that keeps moving after a
  `stop` mark holds `runs-while-stopped`; a still one differs); graph rows on a Node box graph where possible
  (Replace/Duplicate/Delete through `project.api.modulation` on the fixture); a test that running the menu rows leaves
  the source graph's modulator count unchanged (Review Focus 5).
- [ ] **Step 2–4:** FAIL, implement, PASS; typecheck.
- [ ] **Step 5: Browser** `?family=transport|depth|menu` at both rates; note readings.
- [ ] **Step 6: Commit** `feat(audit): modulation transport, depth and menu rows`.

### Task 9: Steps, Random, Macro and delay-compensation families

**Files:**
- Create: `src/lib/audit/modulationRows/{steps,random,pdc}.ts` (+ tests)
- Modify: `src/lib/audit/modulationRows.ts`

**Interfaces:**
- Produces: `STEPS_ROWS` (`steps-values`, `steps-values-emitted` (source cross-check via
  `StepsModulatorBoxAdapter.emitted`), `steps-rate-is-one-step`, `steps-smooth-0-steps`, `steps-smooth-1-ramps`,
  `steps-smooth-half`, `steps-mode-forward|backward|ping-pong|alternate`, `steps-random-reorders`,
  `steps-random-replays`, `steps-polarity-same-shape`, `steps-phase`), `RANDOM_ROWS` (`random-seed-deterministic`,
  `random-seed-changes`, `random-loop-repeats`, `random-loop-zero-never`, `random-levels-quantise`,
  `random-levels-zero-continuous`, `random-levels-one`, `random-smooth-glides`, `random-phase`, `random-bias-focus`,
  `macro-no-time-base`), `PDC_ROWS` (`modulation-follows-delayed-audio`).
- Pinned: Steps patterns use DISTINCT values per step so order is readable; `steps-random-reorders` judged by
  `judgePermutationPerCycle` over ≥ 4 cycles; `random-levels-quantise` with Levels 5; `random-levels-one` expects the
  manual's "that many values" (one value); `random-loop-repeats` Loop 8; `random-bias-focus` judged against
  `RandomModulatorBoxAdapter.focus`, label "against the SDK's TypeScript mirror". PDC: probes A and B in one stems
  render, A behind the mixer audit's `delayScript` (declared latency), B without; identical series = modulation follows
  the delayed audio; one-quantum tolerance where the latency is not whole quanta.

- [ ] **Step 1–4:** failing tests on synthetic series (a forward pattern, a shuffled-per-cycle pattern, a with-
  replacement draw that must fail `steps-random-reorders`), implement, PASS; typecheck.
- [ ] **Step 5: Browser** `?family=steps|random|pdc` at both rates; note readings.
- [ ] **Step 6: Commit** `feat(audit): modulation steps, random, macro and PDC rows`.

### Task 10: Controls, full runs, findings, docs

**Files:**
- Create: `src/lib/audit/modulationRows/control.ts` (+ test); `debug/2026-12-17-modulation/note.md` (complete it);
  per-finding `debug/2026-12-17-<topic>/note.md` + `drafts/TO-REVIEW-openDAW-<topic>.md` (sdk-issue skill)
- Modify: `src/lib/audit/modulationRows.ts`; `plugins/opendaw/skills/opendaw/references/modulation.md`;
  `src/demos/modulation/CLAUDE.md`; root `CLAUDE.md` (standing-sweep bullet after the mixer audit's, with
  `data-counts` from the runs); `README.md` (if audits are listed); `debug/README.md` index
- Delete: the spec and this plan (`docs/superpowers/specs/2026-12-17-modulation-audit-design.md`,
  `docs/superpowers/plans/2026-12-17-modulation-audit.md`)

**Interfaces:**
- Produces: `CONTROL_ROWS`: `control-wrong-period`, `control-wrong-sign`, `control-wrong-landmark`,
  `control-different-seed-identical`, `control-still-probe-moving` (an LFO-moved probe judged by `judgeConstant` as
  if it were still: reads `differs`),
  `control-depth-zero-enabled`, `control-steps-order-wrong`.

- [ ] **Step 1–4:** tests that each control's judge returns `differs` on the render it is given; implement; PASS.
- [ ] **Step 5: Full runs** — `modulation-audit-debug-demo.html` then `?rate=44100`, real click on Run once "Ready"
  shows. Record counts and each not-OK row in the note's Runs section. A row not OK that the spec did not predict:
  check the judge first (break-it test), then treat it as a finding.
- [ ] **Step 6: Findings** — per confirmed finding, follow `/sdk-issue`: own dated folder, note, draft waiting as
  `TO-REVIEW`. Mark the finding rows in the note's finding table; the CLAUDE.md bullet names them as the expected not-OK
  rows.
- [ ] **Step 7: Docs** — skill reference: the update-grid caveat in "What depth, amount and polarity do" / "Read
  modulation", remove "or modulate a modulator" (modulator parameters take automation and MIDI only), the measured
  loop/anchor behaviour; `src/demos/modulation/CLAUDE.md`: the audit and its files; root CLAUDE.md bullet; README.
- [ ] **Step 8:** delete the spec and plan; `npm run typecheck`; `npx vitest run`; commit
  `feat(audit): modulation audit controls, runs and docs`; push; open the PR (body: what the audit covers, counts at
  both rates, the findings and their drafts); then `/pr-review-toolkit:review-pr` and fix Critical + Important.
