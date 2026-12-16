# Freeze vs Bounce Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A public demo page that puts Freeze (`project.audioUnitFreeze`) and Bounce (`AudioBounce.bounce`) side by
side on two identical synth tracks, with shared changes, a live sound check and a CPU meter, plus an unlisted audit
page for what can be checked offline.

**Architecture:** Pure modules under `src/lib/freezeBounce/` hold the twin-track project builder, the sound-check
arithmetic and the readers that turn SDK state into what the page shows; each has Node tests. The audit logic lives in
`src/lib/audit/freezeBounce.ts` and runs on an unlisted page. The demo page (`src/demos/export/freeze-bounce-demo.tsx`)
wires them to the transport, an engine-output tap and `engine.cpuLoad`.

**Tech Stack:** TypeScript (strict), React + Radix Themes, `@opendaw/studio-sdk` 0.1.4 (WASM engine), Vitest (Node and
jsdom).

**Spec:** `docs/superpowers/specs/2026-12-15-freeze-vs-bounce-design.md` (read it first; its Constraints and Decided
sections are binding).

## Global Constraints

- Read `plugins/opendaw/skills/opendaw/SKILL.md`, `references/export.md`, `references/engine.md` (DSP load) and
  `src/demos/export/CLAUDE.md` before touching SDK code. Read `AudioUnitFreeze.ts` and `AudioBounce.ts` in the
  openDAW checkout (path in `.claude/local.md`).
- Boot through `initializeOpenDAW`; tap the engine output with its `engineTap` option.
- Two identical units: same device settings, same notes, UUIDs from `fixedUuid(name)` (`src/lib/noteChance/fixedUuid.ts`;
  move it to `src/lib/fixedUuid.ts` in Task 1 and update its importers) so a rebuild sums in the same order.
- Constants: `BPM = 112`, `CHANGED_BPM = 128`, 4/4, region from bar 1 for `PAD_BARS = 4` bars (4 × 3840 PPQN),
  loop area OFF, faders 0 dB, pan centre, bounce options `{...AudioBounce.DefaultOptions, tail: true}`.
- Vaporisateur pad (chords of 4 notes, several voices) into a Reverb (`EffectFactories.AudioNamed.Reverb`), on both
  units; LFO depth 0; no other device. Effect fields through `audioEffectsFieldOf`, resolved outside `modify`.
- The master Maximizer is removed at build (`removeMasterMaximizer`, assert 1) so the sound check reads level-true.
- `project.engine.preferences.settings.debug.dspLoadMeasurement = true` at boot; a `cpuLoad` that never reports is
  shown as "no reading" (fewer than four hardware threads), never as 0 %.
- The sound check makes NO box edit (no solo, no mute, no unmute). Each change starts from the rebuilt baseline
  "A frozen, B bounced".
- The changes table and the lanes show what the SDK reports, never expected text.
- Transport starts and Run check are real clicks; overlays from `AnimationFrame`, not per-frame state.
- `npm run typecheck` exits 0 and `npx vitest run` passes before every commit. Branch `feat/freeze-vs-bounce-demo`
  (exists, holds the spec). PRs are squash-merged by the user.

## Review Focus

- A button pressed while a rebuild or a sound check is still running: the page ignores it (buttons disabled while
  busy) and never interleaves two rebuilds. Test in Task 4 (`pageBusy`).
- Freeze refuses (`RuntimeNotifier.info`, a bar with a button on this site): the baseline rebuild must not wait
  forever. Not reachable with this project's units (no sidechain, no Sink); the audit's refusal rows click the bar
  (Task 2).
- `cpuLoad` silent (hardware threads < 4) or above 100: "no reading" and the number as is. Test in Task 4.
- A sound-check pass that records silence or loses quanta (`missingQuanta > 0`, hidden page): the comparison reads
  "not measured" with the reason, never "same as live". Test in Task 3.
- A tempo change while frozen unfreezes A: the table reads that from `isFrozen`, and the CPU line follows. Test in
  Task 4 (`describeSides`).

---

### Task 1: Twin-track project builder

**Files:**
- Create: `src/lib/freezeBounce/pattern.ts`, `src/lib/freezeBounce/pattern.test.ts`, `src/lib/freezeBounce/project.ts`
- Move: `src/lib/noteChance/fixedUuid.ts` (+ test) → `src/lib/fixedUuid.ts`; update importers

**Interfaces:**
- Produces: `PAD_NOTES: readonly PadNote[]` (`{position: ppqn, duration: ppqn, pitch: number, velocity: number}`),
  constants from Global Constraints; `buildFreezeBounceProject(project: Project): TwinUnits` where
  `TwinUnits = {freeze: AudioUnitBox, bounce: AudioUnitBox, bounceRegions: ReadonlyArray<NoteRegionBox>}`, labels
  "Synth A" and "Synth B", region labels "Pad".

- [ ] **Step 1: Write the failing test** `pattern.test.ts`: every note lies inside `[0, PAD_BARS*3840)`, the
  chords have 4 notes each, the first note is at position 0 (the sound check anchors on it), pitches 36..96.
- [ ] **Step 2: Run** `npx vitest run src/lib/freezeBounce/pattern.test.ts` — expect FAIL (module missing).
- [ ] **Step 3: Implement `pattern.ts`, then `project.ts`**: instruments in one `modify`, device settings, effects
  and regions in a second (pointers resolve at the first commit; see `src/lib/noteChance/project.ts`). Read the
  Vaporisateur and Reverb field names from the box `.d.ts`; write them through `src/lib/deviceFields.ts`.
- [ ] **Step 4: Run** the test and `npm run typecheck` — expect PASS / exit 0.
- [ ] **Step 5: Commit** `feat(freeze-bounce): twin-track project and pad pattern`.

### Task 2: Audit page (B) and its debug note

Follow the repo skill `/sdk-issue` for the page and the note. Unlisted page, real click on Run, both page rates
(`?rate=44100`).

**Files:**
- Create: `freeze-bounce-audit-debug-demo.html` (`noindex`), `src/demos/export/freeze-bounce-audit-debug-demo.tsx`
- Create: `src/lib/audit/freezeBounce.ts`, `src/lib/audit/freezeBounce.test.ts`
- Modify: `vite.config.ts` (`rollupOptions.input`)
- Create: `debug/2026-12-15-freeze-vs-bounce/note.md`; row in `debug/README.md`

**Interfaces:**
- Consumes: `buildFreezeBounceProject` (Task 1).
- Produces: `type AuditRowId = "bounce-edit" | "bounce-undo-redo" | "bounce-lanes" | "bounced-plays-as-rendered" |
  "range-preroll" | "range-no-preroll-control" | "range-two-units" | "freeze-flag" | "freeze-bpm-unfreezes" |
  "freeze-tempo-automation-unfreezes" | "freeze-delete-drops" | "freeze-refuses-sink"`; `type AuditVerdict =
  "as-source" | "differs" | "error"`; pure judges `judgeBounceEdit(before: GraphSnapshot, after: GraphSnapshot):
  Judgement`, `judgeSameFrames(a: Float32Array[], b: Float32Array[], startFrame: number): Judgement`,
  `judgeWarmStart(range: Float32Array[], full: Float32Array[], atFrame: number): Judgement` where `Judgement =
  {verdict: AuditVerdict, detail: string}` and `GraphSnapshot = {units: {uuid: string, label: string, index: number}[],
  regions: {uuid: string, unit: string, position: number, mute: boolean}[]}`.

- [ ] **Step 1: Write failing tests** for the three judges: a bounce edit with one new unit at source index + 1, one
  region at the job start and the source muted reads `as-source`; a missing unmute after undo reads `differs`;
  identical frames read `as-source`, one frame off by 1e-3 reads `differs` with its frame index in `detail`;
  `judgeWarmStart` reads `as-source` when the range's first 4096 frames equal the full render at `atFrame`.
- [ ] **Step 2: Run** `npx vitest run src/lib/audit/freezeBounce.test.ts` — expect FAIL.
- [ ] **Step 3: Implement the judges, then the page**: one row per `AuditRowId` as the spec's audit section lists
  them; offline renders through `OfflineEngineRenderer` on copies (`src/lib/offlineScan.ts` patterns); the bounce
  through `AudioBounce.bounce(project, sampleService, regions, options)` on the live project; Freeze rows read
  `audioUnitFreeze.isFrozen` / `subscribe`. The Sink refusal row clicks the notifier bar's button. Expose
  `#audit-state[data-audit-state]` ending in `done`, and one `data-row-<id>` attribute per row.
- [ ] **Step 4: Run** tests, typecheck, then the page at both rates in the browser; write the rows and figures into
  the note. A row reading `differs` is a finding: stop and follow `/sdk-issue` (draft for the user's read).
- [ ] **Step 5: Commit** `debug(freeze-bounce): audit page and note`.

### Task 3: Sound-check arithmetic

**Files:**
- Create: `src/lib/freezeBounce/soundCheck.ts`, `src/lib/freezeBounce/soundCheck.test.ts`

**Interfaces:**
- Consumes: `bestLag` (`src/lib/audit/lagEstimate.ts`), `LaidOutRecording` (`src/lib/audit/nodeTap.ts`).
- Produces: `anchorFrame(samples: Float32Array, floorDb = -60): number | null` (first sample whose magnitude clears
  the floor); `comparePasses(reference: LaidOutRecording, candidate: LaidOutRecording, sampleRate: number):
  PassComparison` where `PassComparison = {kind: "measured", offsetFrames: number, residualDb: number,
  firstDifferenceMs: number | null} | {kind: "not-measured", reason: string}`; `readComparison(c: PassComparison,
  control: PassComparison, marginDb = 6): "same as live" | "differs" | "not measured"`.
  Alignment: anchor each pass on `anchorFrame`, then `bestLag` within ±256 frames; residual = RMS of the aligned
  difference over RMS of the reference, in dB; `firstDifferenceMs` = first 10 ms window whose residual is above the
  control's floor + margin, else null.

- [ ] **Step 1: Write failing tests**: a synthetic pad and the same pad shifted 37 frames → `offsetFrames 37`,
  `residualDb < -120`; the same pad with the first 20 ms scaled by 0.5 → `firstDifferenceMs 0` and `readComparison`
  `"differs"`; a silent candidate → `not-measured` "silent"; `missingQuanta > 0` → `not-measured` naming the count;
  a candidate within the control's floor + 6 dB → `"same as live"`.
- [ ] **Step 2: Run** `npx vitest run src/lib/freezeBounce/soundCheck.test.ts` — expect FAIL.
- [ ] **Step 3: Implement** the three functions in `soundCheck.ts`.
- [ ] **Step 4: Run** — expect PASS; typecheck exit 0.
- [ ] **Step 5: Commit** `feat(freeze-bounce): sound-check comparison`.

### Task 4: Page readers (sides, changes, CPU, busy)

**Files:**
- Create: `src/lib/freezeBounce/readers.ts`, `src/lib/freezeBounce/readers.test.ts`

**Interfaces:**
- Produces: `SideSnapshot = {freeze: {unitExists: boolean, frozen: boolean}, bounce: {sourceExists: boolean,
  sourceMuted: boolean, tapeUnit: {label: string, index: number} | null, sourceIndex: number}}`;
  `snapshotSides(project: Project, units: TwinUnits): SideSnapshot` (reads `audioUnitFreeze.isFrozenUuid`, the
  adapter layer, no `boxGraph.boxes()` scan); `describeSides(before: SideSnapshot, after: SideSnapshot):
  {freeze: string, bounce: string}`; `type ChangeId = "tempo" | "move-note" | "undo" | "delete-source" | "reload"`;
  `cpuLine(liveBaseline: number | null, now: number | null): string` ("no reading" when `now` is null; otherwise
  "N %" and "was M % live" when a baseline exists); `pageBusy(state: {rebuilding: boolean, checking: boolean}):
  boolean`. Lane state words come from the snapshot: "frozen", "muted by bounce", "new tape".

- [ ] **Step 1: Write failing tests** on `describeSides` / `cpuLine` / `pageBusy` from hand-built snapshots:
  frozen → not frozen reads "unfroze, live again"; tape present → absent with source unmuted reads "bounce undone,
  source unmuted"; source deleted with tape present reads "bounced audio stays"; `cpuLine(58, 31)` contains "31 %"
  and "was 58 % live"; `cpuLine(58, null)` is "no reading"; `cpuLine(null, 140)` is "140 %"; `pageBusy` true when
  either flag is set.
- [ ] **Step 2: Run** `npx vitest run src/lib/freezeBounce/readers.test.ts` — expect FAIL.
- [ ] **Step 3: Implement** `readers.ts`; `snapshotSides` is checked in the browser in Task 5.
- [ ] **Step 4: Run** — expect PASS; typecheck exit 0.
- [ ] **Step 5: Commit** `feat(freeze-bounce): page readers`.

### Task 5: The demo page

**Files:**
- Create: `freeze-bounce-demo.html`, `src/demos/export/freeze-bounce-demo.tsx`, and the page's small components
  beside it (`FreezeBounceLanes.tsx`, `CommandStrip.tsx`, `ChangesTable.tsx`, `SoundCheckTable.tsx`)
- Modify: `vite.config.ts`

**Interfaces:**
- Consumes: Tasks 1, 3, 4; `NODE_TAP_PROCESSOR_SOURCE` / `layOutRange` (`src/lib/audit/nodeTap.ts`).

- [ ] **Step 1: Layout as the spec's diagram** (the approved mockup, layout A decluttered): transport + CPU line;
  the command strip (Freeze/Unfreeze for Synth A; Bounce with the tap and tail drop-down for Synth B, and the line
  "the source stays in the project until you remove it"); lanes drawn from the box graph with the state word under each name;
  the changes row and its table; the sound-check table. Console design language, Radix Theme, GitHubCorner,
  BackLink, MoisesLogo.
- [ ] **Step 2: Baseline**: `rebuildBaseline()` builds a fresh project (Task 1), records the live CPU baseline over
  3 s of playback, freezes A (`audioUnitFreeze.freeze`), bounces B (`AudioBounce.bounce`), all behind `pageBusy`.
  Each change button calls it, then applies its change, then shows `describeSides(baselineSnapshot,
  snapshotSides(...))`.
- [ ] **Step 3: Sound check**: Run check rebuilds without converting, records the full mix live twice, then after
  Freeze, then after Bounce (each pass `PAD_BARS` plus 2 s of tail, through the tap), and fills the table with
  `comparePasses` / `readComparison` (live 2 vs live 1 is the control; frozen vs live 2; frozen+bounced vs frozen).
- [ ] **Step 4: Browser check** at 48 kHz and `?rate=44100`, a real click on Play and Run check: the lanes match the
  SDK (bounce row at source index + 1, source dimmed), each change's table line matches the box graph, the CPU line
  moves, the control row reads a floor. Write the measured figures (residuals, offsets, CPU before/after each) into
  the debug note; a sound-check `differs` is a finding (`/sdk-issue`).
- [ ] **Step 5: Commit** `feat(freeze-bounce): the demo page`.

### Task 6: Registration and docs

**Files:**
- Modify: `src/index.tsx` (card beside the export demo), `public/sitemap.xml`, `README.md` (table row and source
  tree), `src/demos/export/CLAUDE.md` (the page, its helpers, what the audit covers),
  `plugins/opendaw/skills/opendaw/references/export.md` (Freeze vs Bounce: what each does to the project and the
  engine, with the measured CPU and sound-check figures as evidence), root `CLAUDE.md` (the audit as a post-upgrade
  standing check: URL, expected rows, note path)
- Create: `public/og-image-freeze-bounce.png` (1200×630) and its `og:image` / `twitter:image` tags

- [ ] **Step 1: Make the edits** above; no version qualifiers outside `changelogs/` and `debug/`.
- [ ] **Step 2: Verify** `npm run build` exits 0 and the built page loads from `dist/`.
- [ ] **Step 3: Delete** this plan and the spec (durable decisions now live in the export CLAUDE.md, the skill
  reference and the debug note).
- [ ] **Step 4: Commit** `docs(freeze-bounce): register the demo, skill reference, standing check`, then open the PR
  and run `/pr-review-toolkit:review-pr`.
