# FX Containers Demo Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A public demo page showing the main use of each of the SDK's five effect containers (FX Bundler, FX Composite, Frequency Split, Mid/Side Split, Stereo Split), plus a standing offline audit of the device manuals' claims and a one-off live check of inserting into a cell after load.

**Architecture:** Testable logic lives in `src/lib` (container cell/band helpers, macro arithmetic, recipe builders, audit rows and readers), each with Node tests on a real box graph. Two unlisted pages are built FIRST (audit, late-insert), then the demo page: one project, one Tape unit per section, the selected tab's unit soloed, each section a device-panel component bound through the SDK's adapters.

**Tech Stack:** TypeScript (strict), React + Radix Themes, `@opendaw/studio-sdk` 0.1.4 (WASM engine), Vitest (Node + jsdom), Vite.

**Spec:** `docs/superpowers/specs/2026-12-15-fx-containers-demo-design.md` — read it first; this plan argues from it.

## Global Constraints

- Read `plugins/opendaw/skills/opendaw/SKILL.md` and `references/effects.md`, `core.md`, `testing.md`, `export.md` before SDK code; the five manuals under `/Users/naomiaro/Code/openDAWOriginal/packages/app/manual/public/devices/audio/` are the source of intent.
- Effect chains are reached through the adapter layer (`DeviceHost.chainFieldOf`, `audioEffectsFieldOf`), resolved OUTSIDE `editing.modify`; inserts via `project.api.insertEffect`; removals via `Devices.deleteEffectDevices`.
- Macro mapping arithmetic (engine, `crates/engine/src/modulation.rs:448`): the target's normalized value is `clamp(knobUnit + min + (max − min) · macroValue, 0, 1)`; `min`/`max` on `FxBundlerMappingBox` are normalized OFFSETS. `FxBundler.map` on a `BooleanField` sets `max` to `+1` (off) or `−1` (on).
- Frequency Split band count = number of entry cells (2..`FrequencySplitBoxAdapter.MAX_BANDS` = 4); crossover ordering gap `0.06` in unit space (the studio's `GAP`).
- Levels: the master Maximizer is removed in every audit render (`mutateCopy` + `removeMasterMaximizer`, assert count 1) and on the demo is left in place.
- Audio is verified by the OUTPUT signal, never by UI state (CLAUDE.md, `/live-audio-probe`). Transport starts with a REAL click.
- `npm run typecheck` and `npx vitest run` exit 0 before every commit. Commit messages end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Findings: a `differs` row that is not the positive control is a candidate defect → `/sdk-issue` (new dated `debug/` folder, draft as `drafts/TO-REVIEW-*.md`, nothing posted without the user's read). The demo does not wait (spec, "Order of work").
- No version qualifiers in chapter docs / CLAUDE.md prose (only `changelogs/`, `debug/`).

## Review Focus

1. **Deleting the selected effect or layer** while its side panel is open — the panel must close/clear, not hold a dead adapter (stale box after delete: core.md). Test in Task 7.
2. **Undo after a structural edit** (add effect, + layer, band count change, map/unmap) — UI must follow the box graph back (subscribe to collections, not cache arrays). Test in Task 7 and Task 8.
3. **Band count shrink with effects in the dropped bands** — the dropped cells' devices go with them, no orphaned devices left hosting nothing. Test in Task 1.
4. **Macro rows when a mapped device is removed** — its mapping disappears (manual: a mapping lives only while its device stays in the bundler's chain); the row list must not show a dangling target. Test in Task 2.
5. **Switching tabs while playing** — exactly one unit audible; verified by output level in Task 10.

---

### Task 1: Container cell and band helpers

**Files:**
- Create: `src/lib/fxContainers.ts`
- Create: `src/lib/fxContainers.test.ts`
- Modify: `src/lib/testing/boxGraphFixtures.ts` (add `audioEffectHostFixture`)

**Interfaces:**
- Produces:
  - `audioEffectHostFixture(): { boxGraph; unit: AudioUnitBox; boxAdapters: BoxAdapters; editing: BoxEditing; project: Pick<Project,"boxGraph"|"boxAdapters"|"editing"> }` — one Tape-type audio unit, no Maximizer, adapter context as `midiEffectFixture` builds it. The `project` stand-in is what `EffectFactories.X.create` needs (`{ boxGraph }`).
  - `addCompositeLayer(composite: AudioEffectCompositeBox, atIndex?: int): AudioEffectCompositeCellBox` — call inside a transaction; appends after the highest index when `atIndex` is omitted, else renumbers like `insertEffect`.
  - `removeCompositeLayer(cell: AudioEffectCompositeCellBox): void` — deletes the cell's devices (`Devices.deleteEffectDevices` semantics) then the cell, renumbers the rest.
  - `setBandCount(adapter: FrequencySplitBoxAdapter, count: int): void` — inside a transaction; clamps to 2..4; growing places each new crossover at `clamp((prev + 1) / 2, prev + 0.06, 1 − 0.06)` as the studio does and creates the cell; shrinking deletes cells with index ≥ count (their devices included).
  - `clampCrossoverUnit(adapter: FrequencySplitBoxAdapter, index: int, unit: number): number` — keeps crossover `index` between its neighbours ± 0.06.
  - `const CROSSOVER_GAP = 0.06`

- [ ] **Step 1: Write the failing tests** in `src/lib/fxContainers.test.ts`:
  - `addCompositeLayer appends after the highest index`: composite with 0 cells → add twice → indices `[0, 1]`; delete index 0 then add → new index is `2`, not `1`.
  - `addCompositeLayer at an index renumbers`: cells `[0,1]`, add at 0 → three cells, the new one at 0, the old ones at 1 and 2.
  - `removeCompositeLayer deletes the cell's devices`: a cell with a Compressor inserted → remove → `boxGraph.findBox(compressor.address.uuid).isEmpty()` is `true`; remaining cells renumbered `0..n-1`.
  - `setBandCount grows with crossovers in order`: factory Frequency Split (3 bands) → set 4 → 4 cells, `crossover[0] < crossover[1] < crossover[2]` in unit space, each gap ≥ 0.06.
  - `setBandCount shrinks and takes the devices` (Review Focus 3): 4 bands, a Crusher in band 3 → set 2 → 2 cells, the Crusher box gone.
  - `setBandCount clamps`: set 1 → 2 cells; set 9 → 4 cells.
  - `clampCrossoverUnit keeps order`: crossovers at units `[0.3, 0.6]`, ask index 0 for `0.7` → `0.54`; index 1 for `0.1` → `0.36`.
- [ ] **Step 2: Run** `npx vitest run src/lib/fxContainers.test.ts` — expect FAIL (module missing).
- [ ] **Step 3: Implement** the fixture and the five exports. No SDK call adds an audio-effect composite cell or sets a band count; build `AudioEffectCompositeCellBox.create(graph, UUID.generate(), box => { box.composite.refer(composite.entries); box.index.setValue(i) })` as `EffectFactories` and the studio do. Cite the source lines in a short comment (this repo welcomes a "why" comment).
- [ ] **Step 4: Run** the tests — expect PASS. Run `npm run typecheck` — exit 0.
- [ ] **Step 5: Commit** `feat(lib): composite layer and frequency-split band helpers`.

### Task 2: Bundler macro helpers

**Files:**
- Create: `src/lib/fxBundlerMacros.ts`
- Create: `src/lib/fxBundlerMacros.test.ts`

**Interfaces:**
- Consumes: `audioEffectHostFixture` (Task 1).
- Produces:
  - `effectiveUnit(knobUnit: number, min: number, max: number, macro: number): number` — `clamp(knobUnit + min + (max − min) * macro, 0, 1)`.
  - `mappingRangeInUnits(parameter: AutomatableParameterFieldAdapter<number>, mapping: FxBundlerMappingBox): { min: number; max: number }` — the parameter's VALUE (its own unit, via `parameter.valueMapping.y`) at macro 0 and 1.
  - `writeMappingEnd(parameter: AutomatableParameterFieldAdapter<number>, mapping: FxBundlerMappingBox, end: "min" | "max", value: number): void` — inside a transaction; stores `parameter.valueMapping.x(value) − knobUnit` into `mapping.min`/`max`.
  - `interface MacroRow { macro: FxBundlerMacroBox; mappings: ReadonlyArray<{ mapping: FxBundlerMappingBox; parameter: AutomatableParameterFieldAdapter; deviceLabel: string }> }`
  - `macroRows(project: Pick<Project,"boxAdapters"|"parameterFieldAdapters">, bundler: AudioFxBundlerBox): MacroRow[]` — macros sorted by index, mappings sorted by index; a mapping whose target no longer resolves to a parameter is left out.
  - `mappableParameters(project, bundler: AudioFxBundlerBox, macro: FxBundlerMacroBox): ReadonlyArray<{ deviceLabel: string; parameter: AutomatableParameterFieldAdapter }>` — parameters of devices in the bundler's OWN chain, `FxBundler.isMappable`, not `FxBundler.isMapped`, the bundler's dry/wet excluded.

- [ ] **Step 1: Write the failing tests**:
  - `effectiveUnit offsets and clamps`: `(0.5, -0.2, 0.3, 0)` → `0.3`; `(0.5, -0.2, 0.3, 1)` → `0.8`; `(0.9, 0, 0.5, 1)` → `1`; reversed `(0.5, 0.3, -0.2, 1)` → `0.3`.
  - `writeMappingEnd round-trips through mappingRangeInUnits`: a Reverb `wet` parameter in a bundler, map it, write min `-30` and max `-6` (dB) → `mappingRangeInUnits` reads back within `1e-3` of each.
  - `macroRows drops a mapping whose device left the bundler` (Review Focus 4): map Delay feedback, then `Devices.deleteEffectDevices([delay])` → `macroRows(...)[0].mappings` is empty.
  - `mappableParameters excludes mapped, dry/wet, and devices outside`: bundler with Crusher+Delay, a Reverb outside on the unit; map Crusher `mix` → list contains Delay params, not Crusher `mix`, not the bundler's `dry`/`wet`, nothing from the Reverb.
- [ ] **Step 2: Run** `npx vitest run src/lib/fxBundlerMacros.test.ts` — expect FAIL.
- [ ] **Step 3: Implement** the exports. Resolve a mapping's target with `project.parameterFieldAdapters` by the target address; the chain's devices via the bundler adapter's `audioEffects`.
- [ ] **Step 4: Run** tests — PASS; `npm run typecheck` — 0.
- [ ] **Step 5: Commit** `feat(lib): FX Bundler macro arithmetic and row model`.

### Task 3: Audit rows and readers

**Files:**
- Create: `src/lib/audit/fxContainers.ts`
- Create: `src/lib/audit/fxContainers.test.ts`

**Interfaces:**
- Consumes: Tasks 1–2.
- Produces:
  - `type FxRowId` — one per spec audit row, ids: `empty-frequency-split-2`, `-3`, `-4`, `empty-stereo-split`, `empty-mid-side`, `empty-fx-composite`, `empty-bundler`, `bundler-equals-chain`, `macro-offset`, `macro-clamp`, `macro-reversed`, `macro-switch`, `composite-dry-wet`, `solo-across-layers`, `mid-side-latency-aligned`, `crossover-out-of-order`, plus `control-differs` (the positive control: a Frequency Split with a Crusher in band 2, which must read `differs` against the bare render).
  - `interface FxRow { id: FxRowId; label: string; claim: string; build: (project: Project, unit: AudioUnitBox) => void; judge: (reference: Float32Array[], render: Float32Array[], rate: number) => FxVerdict }` — `build` runs inside `mutateCopy` on the render copy.
  - `type FxVerdict = { status: "as-claimed" | "differs" | "reported"; figure: string; values: Record<string, number | null> }` — `reported` only for `crossover-out-of-order` (no claim; the figure says what the engine did: `sum-equals-input`, `silence`, `nan`, or the max abs difference).
  - `sampleExact(a: Float32Array[], b: Float32Array[]): { equal: boolean; firstDiffFrame: number | null; maxAbs: number }`
  - `maxAbsDiff(a, b): number`; `rmsDb(channel: Float32Array, from: int, to: int): number`
  - `FX_ROWS: readonly FxRow[]`, `resolveRows(param: string | null): readonly FxRow[]` (`all` or one id; unknown id throws).
  - Source: `sweepSource` + `probeSource` from `exportRegressionSignals.ts` (sweep for spectrum rows, probe tone + impulses for alignment/level rows) — each row names its source.

  Judging rules (exact values):
  - pass-through rows and `bundler-equals-chain`, `empty-fx-composite`, `empty-bundler`: `as-claimed` iff `sampleExact.equal`.
  - `empty-mid-side`: `as-claimed` iff `maxAbs ≤ 1e-6` (manual says transparent, not bit-identical); figure reports maxAbs in dB.
  - `macro-offset`: target a Stereo Tool's `volume` (float32, dB mapping from its schema `crates/stock-devices/device-stereo-tool/schema.json`) inside the bundler; macro at 0, 0.5, 1 with min −0.2, max +0.2 from knob 0.5; predicted level from `effectiveUnit` through the parameter's mapping; `as-claimed` iff each measured level is within 0.1 dB of predicted.
  - `macro-clamp`: knob 0.9, max +0.5 → level equals the parameter's maximum within 0.1 dB.
  - `macro-reversed`: min +0.2, max −0.2 → level at macro 1 is lower than at macro 0 by the predicted dB within 0.1 dB.
  - `macro-switch`: a Stereo Tool's `swap` (boolean) mapped via `FxBundler.map` on the probe source (L sine, R impulses); macro 0.49 → channels unswapped, 0.51 → swapped, judged by which channel carries the sine.
  - `composite-dry-wet`: two layers with cell gain −6 dB and −12 dB, no devices, dry −6 dB, wet 0 dB → output equals `in · (g_dry + g1 + g2)` within 1e-5 abs.
  - `solo-across-layers`: layer 1 a 6 dB-up Stereo Tool, layer 2 empty, solo layer 1 → output equals layer-1-only render sample-exact.
  - `mid-side-latency-aligned`: a Maximizer (look-ahead) in Mid, Side empty, stereo-asymmetric probe → output L/R must equal the input delayed by the Maximizer's latency (find the lag by `bestLag` on the impulses, then residual ≤ −60 dB below the signal; comb = `differs`).
  - Every render's master Maximizer removed in `mutateCopy` (assert 1 removed).

- [ ] **Step 1: Write failing tests** for the pure readers and the table: `sampleExact` on equal arrays → `{equal:true, firstDiffFrame:null, maxAbs:0}`; one frame off by 1e-7 → `equal:false`, that frame; `resolveRows("all").length === FX_ROWS.length`; `resolveRows("nope")` throws; every row id is unique; `control-differs` exists.
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement.** **Step 4: Run** — PASS; typecheck 0.
- [ ] **Step 5: Commit** `feat(audit): FX container claim rows and readers`.

### Task 4: Audit page — run at both rates, note, sweep entry

**Files:**
- Create: `fx-containers-audit-debug-demo.html` (copy `nano-play-modes-debug-demo.html`; `noindex`)
- Create: `src/demos/effects/fx-containers-audit-debug-demo.tsx`
- Modify: `vite.config.ts` (`fxContainersAuditDebug` entry beside `nanoPlayModesDebug`)
- Create: `debug/2026-12-15-fx-containers/note.md`; Modify: `debug/README.md` (index row)
- Modify: `CLAUDE.md` (a new "After SDK upgrades, also run …" bullet after the stretch placement one)

**Interfaces:**
- Consumes: `FX_ROWS`, `resolveRows` (Task 3); `renderOfflineSlice`, `resolveRate`, `uploadSummary`, `buildHarnessProject`-style Tape + `sourceUuid` + `localAudioBuffers` from the export audit.
- Produces: URL contract `?rate=48000|44100&row=all|<id>`; `#audit-state[data-audit-state]` walks `idle → running:<id> → done | error:<msg>`; summary `fx-containers-summary-<runToken>.json` to `/__verify` (404/405 = no sink); a Run button (real click).

- [ ] **Step 1:** Build the page on the Nano audit page's pattern: one Tape unit with the source region; per row, render the reference (no `build`) and the row (with `build`) through `renderOfflineSlice(project, 0, seconds, RATE, { mutateCopy })`; table with status badges.
- [ ] **Step 2:** `npm run typecheck` — 0. Start/reuse the dev server; open `https://localhost:5173/fx-containers-audit-debug-demo.html`, real click on Run, wait for `done`.
- [ ] **Step 3:** Expected: `control-differs` reads `differs` (else the instrument is broken — stop and fix). Record every row at 48000, then `?rate=44100`.
- [ ] **Step 4:** Write the note: the register (row → status at each rate), the API gaps (no composite-cell call, no band-count call, crossover order UI-only, macro effective value engine-only), and any `differs` row as a candidate finding. For each candidate: STOP and report to the user before `/sdk-issue` drafting continues in its own dated folder.
- [ ] **Step 5:** CLAUDE.md bullet: page, "real click on Run, deterministic, no hardware", expect every row `as-claimed` except `reported` rows and any row the note lists as a filed finding; note path.
- [ ] **Step 6: Commit** `debug(fx): container claims audit page, register at both rates`.

### Task 5: Late-insert live page — run once

**Files:**
- Create: `fx-late-insert-debug-demo.html`, `src/demos/effects/fx-late-insert-debug-demo.tsx`; Modify: `vite.config.ts`; append its result to `debug/2026-12-15-fx-containers/note.md`.

**Interfaces:** Consumes `addCompositeLayer` (Task 1). Produces `#audit-state` ending `done` with `data-late-insert="heard" | "not-heard"`.

- [ ] **Step 1:** Page: one Tape playing a looping 997 Hz probe (in-memory source), an FX Composite with one empty layer already on the unit at load; a real click on Run starts playback, an engine-output tap (`initializeOpenDAW`'s `engineTap`) measures RMS for 1 s, then inserts a Stereo Tool at −12 dB volume into the layer (and, second phase, a new layer via `addCompositeLayer` holding a Stereo Tool with `invert-l` and `invert-r` on), measuring 1 s after each.
- [ ] **Step 2:** Expected: phase 1 level drops 12 ± 0.5 dB → `heard`; phase 2 (inverted copy summed with the attenuated layer) changes the level by the predicted amount ± 0.5 dB. Positive control: before any insert, bypassing the composite leaves the level unchanged (empty composite = pass-through).
- [ ] **Step 3:** Run once (real click, tab visible: `/live-audio-probe` rules). Record in the note. `not-heard` → stop, report to the user (spec: that recipe's editing then falls back to load-time only).
- [ ] **Step 4: Commit** `debug(fx): late insert into a composite cell, live check`.

### Task 6: Recipe builders

**Files:**
- Create: `src/lib/fxContainerRecipes.ts`, `src/lib/fxContainerRecipes.test.ts`

**Interfaces:**
- Consumes: Tasks 1–2.
- Produces:
  - `type SectionId = "bundler" | "composite" | "frequency-split" | "mid-side" | "stereo-split"`
  - `const SECTIONS: readonly { id: SectionId; title: string; use: string; source: string }[]` — titles/uses/sources from the spec's recipe table (Freq Split and Mid/Side share one full-band source the builder picks from `public/audio`).
  - `buildRecipe(project: Pick<Project,"boxGraph"|"api"|"editing"|"boxAdapters">, id: SectionId, unit: AudioUnitBox): { container: EffectBox }` — inside one transaction builds the spec's recipe: bundler = Crusher → Delay → Reverb + macro "Space" mapped to Delay feedback, Reverb wet, Crusher mix reversed; composite = layer 1 empty, layer 2 Compressor; frequency split = 3 bands, Crusher (or Fold) in band 2 (Mid); mid/side = Revamp in Side with its low cut engaged; stereo split = Delay in L and in R with different times.
  - `const ADD_EFFECT_MENU = ["Compressor","Delay","Reverb","Crusher","Fold","Revamp","StereoTool"] as const` (keys of `EffectFactories.AudioNamed`).

- [ ] **Step 1: Failing tests:** for each `SectionId`, on `audioEffectHostFixture`, `buildRecipe` leaves exactly one container on the unit's chain of the right box name, the cell/band count the spec names (bundler n/a, composite 2, split 3, M/S 2, stereo 2), and the named devices in the named cells; the bundler has one macro labelled `Space` with 3 mappings, the Crusher one reversed (`min > max`).
- [ ] **Step 2–4:** run FAIL → implement → run PASS; typecheck 0. Parameter values are tuned by ear in Task 10; start from the devices' schema defaults except where the recipe names a setting.
- [ ] **Step 5: Commit** `feat(lib): five FX container recipes`.

### Task 7: ContainerDevice component (rows, chips, strip, add/remove)

**Files:**
- Create: `src/demos/effects/fxContainers/ContainerDevice.tsx`, `ContainerDevice.dom.test.tsx`

**Interfaces:**
- Consumes: Tasks 1, 6; `ParamSlider`, `ParamSwitch`.
- Produces: `<ContainerDevice project adapter={AudioCompositeAdapter | AudioFxBundlerDeviceBoxAdapter} selected={Option<EffectBox>} onSelect={(box: EffectBox | null) => void} />` — rows from `adapter.entries` (`catchupAndSubscribe`), label `entryLabelAt(i)`, chips per device in index order with a ×, gain/pan/mute/solo bound to the cell's `namedParameter`, Dry/Wet bound to `namedParameter.dry/wet`, an "Add effect" menu per row (`ADD_EFFECT_MENU`, `insertEffect` into the cell's `audioEffectsField`), and, when `!adapter.entriesFixed`, "+ layer" and a row × (Task 1 helpers). For a bundler: one row (its chain). Meters per row: `project.liveStreamReceiver.subscribeFloats(entry.address, …)` writing the element's style from the callback (no per-frame setState) — confirm the stream layout from the studio's `EntryPeakMeter`.

- [ ] **Step 1: Failing DOM tests** (jsdom, `domSetup`, a real box graph project stand-in): adding a Delay via the row menu adds a chip; clicking × on the selected chip calls `onSelect(null)` and removes the chip (Review Focus 1); "+ layer" adds a row and is absent on Mid/Side; undo (`editing.undo()`) after "+ layer" removes the row (Review Focus 2). Break the subscription on purpose once and watch the undo test fail.
- [ ] **Step 2–4:** FAIL → implement → PASS; typecheck 0.
- [ ] **Step 5: Commit** `feat(fx-demo): container device rows`.

### Task 8: Side panel and Bundler macro list

**Files:**
- Create: `src/demos/effects/fxContainers/EffectSidePanel.tsx`, `BundlerMacroList.tsx`, `BundlerMacroList.dom.test.tsx`

**Interfaces:**
- Consumes: Task 2; `SchemaParameters.describe`.
- Produces: `<EffectSidePanel project box={EffectBox | null} bundler={AudioFxBundlerBox | null} />` — every parameter of the selected device as `ParamSlider`/`ParamSwitch`; when `bundler` is set, a "Map to macro" menu per parameter listing the bundler's macros + "New macro" (`FxBundler.createMacro`, `FxBundler.map`). `<BundlerMacroList project bundler />` — per `macroRows`: name (double-click rename via `label`), a large knob for `macro.value`, rows Target / Min / Max (typed or dragged, through `writeMappingEnd`, shown via `mappingRangeInUnits`; reversed range marked) / ×; "Add Parameter" (`mappableParameters`), "Add Macro".

- [ ] **Step 1: Failing DOM tests:** typing `-30` into a Reverb wet Min stores a mapping whose `mappingRangeInUnits().min` is −30 ± 0.05; × on a mapping removes the row; deleting the mapped device removes its row (Review Focus 4); undo of "Add Macro" removes the macro (Review Focus 2).
- [ ] **Step 2–4:** FAIL → implement → PASS; typecheck 0.
- [ ] **Step 5: Commit** `feat(fx-demo): side panel and bundler macro list`.

### Task 9: Frequency Split spectrum and band count

**Files:**
- Create: `src/demos/effects/fxContainers/SplitSpectrum.tsx`, `SplitSpectrum.dom.test.tsx`

**Interfaces:**
- Consumes: Task 1 (`clampCrossoverUnit`, `setBandCount`); `CanvasPainter`; `CANVAS_COLORS`.
- Produces: `<SplitSpectrum project adapter={FrequencySplitBoxAdapter} />` — log 20 Hz–20 kHz canvas of `adapter.spectrum` (`liveStreamReceiver.subscribeFloats`, `painter.requestUpdate()` per message; bin layout as the studio's `SpectrumPlot`), a draggable line per `adapter.crossover[i]` (writes the unit value through `clampCrossoverUnit`), keyboard-accessible (arrow keys move by 0.01), and a 2/3/4 segmented control calling `setBandCount`.

- [ ] **Step 1: Failing DOM tests:** dragging crossover 0 past crossover 1 stops at crossover 1 − 0.06 (start it in the middle so the action must change it); choosing 4 adds a line; undo returns to 3 lines.
- [ ] **Step 2–4:** FAIL → implement → PASS; typecheck 0.
- [ ] **Step 5: Commit** `feat(fx-demo): frequency split spectrum and band count`.

### Task 10: The demo page — wiring, tuning, verification, checklist

**Files:**
- Create: `fx-containers-demo.html`, `src/demos/effects/fx-containers-demo.tsx`, `public/og-image-fx-containers.png`
- Modify: `vite.config.ts`, `src/index.tsx` (card), `public/sitemap.xml`, `README.md` (table row + source tree), `src/demos/effects/CLAUDE.md`, `plugins/opendaw/skills/opendaw/references/effects.md` (+ the plugin's version field if it has one)

**Interfaces:** Consumes Tasks 1–9.

- [ ] **Step 1:** Page: boots via `initializeOpenDAW` with `localAudioBuffers`; loads the sources with `loadTracksFromFiles` (one Tape per section, loop over the longest); `buildRecipe` per unit; tabs set `solo` on the selected unit only (one transaction); Bypass A/B toggles the selected container's `enabledField`; transport via `TransportControls`; layout per the spec (device box + side panel, Bundler section also shows `BundlerMacroList`, Freq Split shows `SplitSpectrum`); console theme, GitHubCorner, BackLink, MoisesLogo; a note on any recipe touched by a filed finding from Task 4/5.
- [ ] **Step 2:** `npm run typecheck` — 0; `npx vitest run` — all pass.
- [ ] **Step 3: Tune by ear and by render.** Set each recipe's device values so its point is audible (spec table, "knobs that make the point"); move the final values into `buildRecipe` and re-run Task 6's tests.
- [ ] **Step 4: Verify by output signal** (`/live-audio-probe`, real click on Play): per tab, the tapped output level is non-silent and the four other units contribute nothing (mute the selected unit → output silent; Review Focus 5); Bypass A/B changes the output (spectrum or level) on every tab; the macro knob at 0 vs 100 % changes the Bundler output; on Frequency Split, soloing band 2 vs band 1 changes the spectral centroid upward.
- [ ] **Step 5:** OG screenshot 1200×630, meta tags, index card, sitemap, README row and source-tree entry.
- [ ] **Step 6:** `src/demos/effects/CLAUDE.md`: the files, helpers, the two pages and the gap list (pointing to the note). `references/effects.md`: containers section (cells via `entries`, no SDK call for a composite cell or band count, crossover order is a UI rule, macro mapping arithmetic with the crate citation, solo/mute/gain per cell via `namedParameter`) — present tense, evidence cited.
- [ ] **Step 7:** `npm run build` — exit 0. **Commit** `feat: FX containers demo — five containers, their main use`.

### Task 11: PR, review, skill tag

- [ ] **Step 1:** Delete this plan and the spec in the final commit only if their decisions graduated (spec "Order of work" → the note and `src/demos/effects/CLAUDE.md`); push the branch, open the PR (body: what the demo shows, the audit register summary, the gaps; ends with the Claude Code line).
- [ ] **Step 2:** Run `/pr-review-toolkit:review-pr` (applicable aspects); fix Critical + Important; push; update the PR body.
- [ ] **Step 3:** Hand the user `gh pr merge <n> --squash`. After the merge: tag the skill `opendaw-skill/v0.4.1` on the merge commit and push the tag.
