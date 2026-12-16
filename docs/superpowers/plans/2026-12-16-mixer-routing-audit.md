# Mixer and Routing Audit Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An unlisted, deterministic, offline audit page whose rows each render and judge one mixer or routing claim
(channel strip, sends, buses, solo, delay compensation) at both page rates, plus its debug note and standing-sweep
entry.

**Architecture:** The effect semantics audit's pattern. Pure modules in `src/lib/audit/mixerRouting*.ts` (signals,
readers, judges, row tables; Node-tested) plus one rig module that builds a row's scene on the render copy inside
`renderOfflineSlice`'s `mutateCopy`. The live project holds three Tape units with tracks (A, B, C), created once at
boot; a row's scene adds buses, sends, strip settings, devices and regions on the COPY only. Latency devices are
Werkstatt scripts compiled ONCE on the live project (on a muted holder unit) to obtain their headered code; the scene
writes that code into a Werkstatt it inserts on the copy (the offline renderer registers scripts from their stored
header — skill `references/effects.md`).

**Tech Stack:** TypeScript (strict), React + Radix Themes page, `@opendaw/studio-sdk@0.1.7` (WASM offline worker),
vitest.

**Spec:** `docs/superpowers/specs/2026-12-16-mixer-routing-audit-design.md` — read it first; every row's claim,
authority, prediction and expected status come from its "Rows" section.

## Global Constraints

- Offline renders only, `renderOfflineSlice(project, 0, seconds, rate, { mutateCopy, exportConfig?, allChannels? })`.
- Every render copy loses its master Maximizer: exactly one removed, or the row errors (`prepareRenderCopy` in
  `src/lib/audit/fxContainers.ts` does this; reuse its Maximizer half).
- Page rates `?rate=48000` (default) and `?rate=44100`; `?row=<id>` and `?family=<family>` select rows.
- Statuses `as-claimed` | `as-source` | `differs` | `reported`, plus `error`. A row is OK when status === expected.
  Manual rows expect `as-claimed`, source rows `as-source`, even when a finding is known; only positive controls
  expect `differs`.
- Level floor: every judged channel, reference and output, peaks at ≥ −60 dBFS (`LEVEL_FLOOR_DB`), else `error`. A
  silence claim is floored on its other side or on a companion render.
- Levels: tolerance 0.1 dB. Silence: peak < −120 dBFS. Lags: `round(ms × rate / 1000)` frames ± 1.
- Effect chains through `audioEffectsFieldOf` + `project.api.insertEffect`; fields through `src/lib/deviceFields.ts`;
  buses `AudioBusFactory.create(skeleton, name, IconSymbol.AudioBus, AudioUnitType.Bus|Aux, color)` +
  `unit.output.refer(bus.input)`; sends `AuxSendBox.create` as in `src/lib/audit/exportRegressionProject.ts:229-235`.
- No crate figure as a manual row's prediction. `npm run typecheck` exits 0 before every commit. Tests run with
  `npx vitest run <file>`.
- Branch `feat/mixer-routing-audit` (exists, holds the spec).

## Review Focus

- A scene that silently fails to apply (a send whose target never resolves, a solo on a unit the copy does not hold):
  the row must error, not read silence as a pass — every silence judge is paired with a floored companion.
- A Werkstatt whose copied code does not register in the offline render renders silence or passes through: the
  `latency-script-delays` control (Task 3) must read the script's own delay before any compensation row is trusted.
- Summing order (UUID order) moves the last bits: sum rows use `SUM_TOLERANCE_ABS`, never bit-exact.
- `bestLag` ties on periodic trains: lag reads come from impulse onsets, not correlation.
- A partial run (`?row=`) must still write a summary whose counts cover only the rows run.

---

### Task 1: Signals, readers and judges

**Files:**
- Create: `src/lib/audit/mixerRoutingSignals.ts`, `src/lib/audit/mixerRoutingJudges.ts`
- Test: `src/lib/audit/mixerRoutingSignals.test.ts`, `src/lib/audit/mixerRoutingJudges.test.ts`

**Interfaces:**
- Consumes: `Stereo`, `AesSignal`, `sineSignal`, `dbToGain` (`audioEffectSemanticsSignals.ts`); `peakDb`, `toneDb`,
  `toDb` (`audioEffectSemanticsReaders.ts`); `LEVEL_FLOOR_DB`, `LevelFloorError`, `requireLevel`
  (`audioEffectSemanticsJudges.ts`).
- Produces:
  - `type MrStatus = "as-claimed" | "as-source" | "differs" | "reported"`;
    `interface MrVerdict { status: MrStatus; figure: string; values: Record<string, number | null> }`
  - `impulseTrainSignal(firstSeconds: number, spacingSeconds: number, count: number, dbfs: number, seconds: number): AesSignal`
  - `msToFrames(ms: number, rate: number): number` (= `Math.round(ms * rate / 1000)`)
  - `impulseOnsets(channel: Float32Array, threshold: number, minGapFrames: number): number[]`
  - `judgeGainDb(holds: MrStatus, out: Float32Array, input: Float32Array, expectedDb: number, window: [number, number]): MrVerdict`
  - `judgeSilent(holds: MrStatus, out: Float32Array, companion: Float32Array, window: [number, number]): MrVerdict`
  - `judgeSum(holds: MrStatus, whole: Stereo, parts: readonly Stereo[], window: [number, number]): MrVerdict`
  - `judgeLagFrames(holds: MrStatus, reference: Float32Array, candidate: Float32Array, expectedFrames: number, threshold: number): MrVerdict`
  - `judgeSinglePeak(holds: MrStatus, out: Float32Array, expectedAmplitude: number, threshold: number): MrVerdict`
  - constants `SILENCE_DB = -120`, `LEVEL_TOLERANCE_DB = 0.1`, `LAG_TOLERANCE_FRAMES = 1`, `SUM_TOLERANCE_ABS = 1e-6`
  - `holds` is the status a judge returns when the claim holds (`as-claimed` for manual rows, `as-source` for source
    rows); otherwise it returns `differs`.

- [ ] **Step 1: Write the failing tests.** `mixerRoutingSignals.test.ts`: `msToFrames(150, 44100) === 6615`,
  `msToFrames(100, 48000) === 4800`, `msToFrames(80, 44100) === 3528`; `impulseOnsets` on
  `impulseTrainSignal(0.5, 0.25, 4, -20, 2)` at 48 kHz returns `[24000, 36000, 48000, 60000]`; a train
  with spacing under `minGapFrames` returns the first of each pair only. `mixerRoutingJudges.test.ts`: a sine
  scaled by `dbToGain(-12)` judged at −12 → `holds`, at 0 → `differs`; an all-zero output with a −20 dBFS companion
  → `holds` from `judgeSilent`; an all-zero companion throws `LevelFloorError`; `judgeSum` with parts that sum to the
  whole within 1e-7 → `holds`, off by 1e-3 → `differs`; `judgeLagFrames` with the candidate shifted by 2400
  frames, expected 2400 → `holds`, expected 0 → `differs`, expected 2401 → `holds` (±1); `judgeSinglePeak` on one
  impulse of 1.5 expected 1.5 → `holds`, on two impulses 1.0 and 0.5 frames apart → `differs` with
  `values.peaks === 2`.
- [ ] **Step 2: Run, verify they fail.** `npx vitest run src/lib/audit/mixerRoutingSignals.test.ts src/lib/audit/mixerRoutingJudges.test.ts` — FAIL, modules missing.
- [ ] **Step 3: Implement** both files. No SDK imports (plain Node loads them). Each judge floors its judged channels
  through `requireLevel`; `judgeLagFrames` reads the first onset of each channel with `impulseOnsets`.
- [ ] **Step 4: Run, verify they pass.** Same command — PASS.
- [ ] **Step 5: Commit** `feat(audit): mixer routing signals and judges`.

### Task 2: Scene builder (the rig)

**Files:**
- Create: `src/lib/audit/mixerRoutingScene.ts`
- Test: `src/lib/audit/mixerRoutingScene.test.ts` (Node, real box graph through `src/lib/testing/boxGraphFixtures.ts`
  or a project built the way the existing fixtures build one)

**Interfaces:**
- Consumes: `removeMasterMaximizer` (`midiEffectChain.ts`), `audioEffectsFieldOf` (`adapterUtils.ts`), `floatField`
  (`deviceFields.ts`).
- Produces:
  - `type UnitKey = "A" | "B" | "C"`; `interface LiveRig { units: Record<UnitKey, UUID.Bytes>; tracks: Record<UnitKey, UUID.Bytes>; latencyCode: ReadonlyMap<string, string> }` (code by script key, e.g. `"delay-150-declare-150"`)
  - `interface StripSettings { volumeDb?: number; panning?: number; mute?: boolean; solo?: boolean }`
  - `interface SendSpec { from: UnitKey | BusKey; to: BusKey; gainDb?: number; panning?: number; routing?: "pre" | "post" }` — `routing` absent means the field is never written (the default row relies on it)
  - `type BusKey = string` (scene-local names)
  - `interface SceneSpec { regions: Partial<Record<UnitKey, string>>; buses?: readonly { key: BusKey; kind: "bus" | "aux"; into?: BusKey }[]; routes?: Partial<Record<UnitKey | BusKey, BusKey | "master">>; strips?: Partial<Record<UnitKey | BusKey | "master", StripSettings>>; sends?: readonly SendSpec[]; devices?: readonly { on: UnitKey | BusKey; kind: "latency"; script: string }[] | readonly { on: UnitKey | BusKey; kind: "waveshaper"; settings: Record<string, number> }[] }` (regions: signal key per unit; a unit without one stays silent)
  - `buildScene(copy: Project, rig: LiveRig, spec: SceneSpec, sources: ReadonlyMap<string, UUID.Bytes>, seconds: number): void` — removes the master Maximizer (exactly one, else throws), then applies the spec; throws on any pointer that does not resolve after its transaction
  - `buildLiveRig(project: Project, scripts: ReadonlyMap<string, string>): Promise<LiveRig>` — three Tapes, a muted holder Tape with one Werkstatt per script compiled through `ScriptCompiler.create({ headerTag: "werkstatt", registryName: "werkstattProcessors", functionName: "werkstatt" })`, then reads each box's headered `code`
- Region placement copies the effect semantics page's `placeSource` (`audio-effect-semantics-audit-debug-demo.tsx:94-116`); extract it to `src/lib/audit/placeSource.ts` and make that page import it (repo rule: extract shared utilities, do not copy).

- [ ] **Step 1: Write the failing tests** (structure only, no audio): a spec routing A to bus `g` and B with a default
  send into aux `fx` yields `A.output` → `g`'s input, one `AuxSendBox` whose `routing` reads `AudioSendRouting.Post`
  (default, never written) and `sendGain` 0; a spec with `routing: "pre"` writes `Pre`; `strips.master.volumeDb: -6`
  writes the output unit's volume; nested `into` routes inner bus unit output to the outer bus; a spec naming an
  unknown bus key throws; `buildScene` on a copy without exactly one master Maximizer throws.
- [ ] **Step 2: Run, verify they fail.**
- [ ] **Step 3: Implement** `buildScene` (each bus in its own transaction, then routes, sends, strips and devices; a
  latency device is `insertEffect(field, EffectFactories.AudioNamed.Werkstatt)` then `code.setValue(rig.latencyCode.get(script))`
  inside the same transaction) and `buildLiveRig`. Extract `placeSource` and switch the effect semantics page to it.
- [ ] **Step 4: Run, verify they pass;** also `npx vitest run src/lib/audit/audioEffectSemantics` (unchanged behaviour).
- [ ] **Step 5: Commit** `feat(audit): mixer routing scene builder`.

### Task 3: Page skeleton and the feasibility gate

**Files:**
- Create: `mixer-routing-audit-debug-demo.html` (copy `audio-effect-semantics-audit-debug-demo.html`; `noindex`; script
  src `src/demos/playback/mixer-routing-audit-debug-demo.tsx`), `src/demos/playback/mixer-routing-audit-debug-demo.tsx`,
  `src/lib/audit/mixerRoutingRows.ts` (row type + first rows), `src/lib/audit/mixerRoutingScripts.ts`
- Modify: `vite.config.ts` (`rollupOptions.input`)
- Test: `src/lib/audit/mixerRoutingRows.test.ts`, `src/lib/audit/mixerRoutingScripts.test.ts`

**Interfaces:**
- Produces:
  - `delayScript(delayMs: number, declareMs: number | null): string` — a Werkstatt processor with a stereo ring
    delay of `Math.round(delayMs * sampleRate / 1000)` frames (the worklet's `sampleRate` global) and, when
    `declareMs` is not null, the first line `// @latency ${declareMs}`; key `scriptKey(delayMs, declareMs)` =
    `delay-${delayMs}-declare-${declareMs ?? "none"}`
  - `interface MrRow { id: string; family: MrFamily; label: string; claim: string; authority: "manual" | "source"; expected: MrStatus; seconds: number; renders: readonly { label: string; scene: SceneSpec; stems?: readonly UnitKey[]; metronome?: boolean }[]; judge: (renders: readonly Float32Array[][], ctx: { rate: number; inputs: ReadonlyMap<string, Stereo> }) => MrVerdict }` and `interface MrRangeRow` (no render; `check(): MrVerdict`)
  - `type MrFamily = "level" | "strip" | "flow" | "bus" | "solo" | "pdc" | "control"`
  - `MR_ROWS`, `resolveRows(row: string | null, family: string | null)`, `MR_SCRIPTS: ReadonlyMap<string, string>` (every script any row names)
- DOM contract (the effect semantics page's): `#audit-state` `data-audit-state` idle → running:<row> → done |
  error:<message>, `data-counts="ok,notOk,errored"`, `data-elapsed-ms`; summary
  `mixer-routing-summary-<runToken>.json` to `/__verify` (404/405 = no sink).

- [ ] **Step 1: Write the failing tests.** Scripts: `delayScript(150, 150)` starts `// @latency 150`;
  `delayScript(50, null)` has no `@latency` line. Rows: ids unique; every `control` row expects `differs`; every
  manual row expects `as-claimed`, every source row `as-source`; every script a row names is in `MR_SCRIPTS`.
- [ ] **Step 2: Run, verify they fail.**
- [ ] **Step 3: Implement** the scripts module, the row type, and the first rows only: `level-check` (family
  `level`: reference peak between −20 and −1 dBFS), `latency-script-delays` (`control`-like but expected
  `as-source`: a script delaying 50 ms and declaring nothing on A, dry B on the other channel — reads lag 50 ms; this
  proves the copied code runs), `pdc-unit-to-bus-80` (A with `delay 80 / declare 80` routed to a bus, B dry to master,
  A pan +1, B pan −1, expected lag 0). Build the page: boot through `initializeOpenDAW`, `buildLiveRig(project,
  MR_SCRIPTS)`, sample registration as the effect semantics page does, "Ready", Run audit, table, summary upload.
- [ ] **Step 4: Run tests — PASS; `npm run typecheck` — exit 0.**
- [ ] **Step 5: Feasibility gate (browser).** Dev server (reuse the running one), Playwright Chrome,
  `https://localhost:5173/mixer-routing-audit-debug-demo.html`, real click on Run audit after "Ready". Expect all
  three rows OK. If `latency-script-delays` reads lag 0 or silence, the copied-code route does not work: STOP and
  report (fallback to evaluate with the user: build latency scenes on the live project and render without
  `mutateCopy` for those rows, as `exportRegressionProject.ts` does).
- [ ] **Step 6: Commit** `feat(audit): mixer routing page skeleton and latency gate`.

### Task 4: Strip, signal-flow and bus rows (families 2–6 and their controls)

**Files:** Modify `src/lib/audit/mixerRoutingRows.ts` (or split by family into `src/lib/audit/mixerRoutingRows/*.ts`
when it passes ~400 lines, as the effect semantics rows did); test `src/lib/audit/mixerRoutingRows.test.ts`.

**Interfaces:** Consumes Task 1 judges, Task 2 `SceneSpec`. Produces more entries in `MR_ROWS`.

- [ ] **Step 1: Write failing table tests:** the ids below exist with these `authority` / `expected`:
  `strip-volume-minus-12`, `strip-volume-plus-6`, `strip-pan-centre-equal`, `strip-mute-silences` (manual,
  as-claimed); `strip-fader-range` (manual range row, as-claimed — reads `differs` today, the finding);
  `strip-pan-law-plus-1`, `strip-pan-law-minus-half`, `strip-pan-law-plus-half` (source, as-source);
  `flow-post-send-follows-fader`, `flow-pan-before-send`, `flow-send-gain-minus-6`, `flow-send-keeps-original`,
  `flow-direct-to-bus` (manual); `flow-pre-send-ignores-fader`, `flow-pre-send-ignores-pan`,
  `flow-mute-pre-send-audible`, `flow-mute-post-send-silent`, `flow-send-pan-law`, `flow-routing-default-post`
  (source); `bus-sum`, `bus-effect-on-sum`, `bus-volume`, `bus-mute-silences-members`, `bus-pan`,
  `bus-send-from-bus`, `bus-nested-volumes` (manual); controls `control-pan-vs-centre`,
  `control-send-vs-unity`, `control-bus-effect-not-sum-of-parts` (expected `differs`). The "read alone" rows route
  the source's own output into a muted `dry` bus (spec family 4).
- [ ] **Step 2: Run, verify they fail.**
- [ ] **Step 3: Implement the rows** with the spec's predictions. `strip-fader-range` reads the volume field's range
  through `SchemaParameters.describe` / the run-time schema on a `project.copy()` (terminate the copy) and compares
  with the manual's −54..+6. `bus-effect-on-sum`: a Waveshaper on the bus at a setting the implementer measures to
  give > 1 dB RMS difference between "process the sum" and "sum the processed parts" on the chosen signals; judged
  equal (within `SUM_TOLERANCE_ABS` ×10, stated in the row) to one unit carrying the pre-summed signal through the
  same device. Sum rows floor each addend.
- [ ] **Step 4: Run tests — PASS; typecheck — 0. Browser run `?family=strip`, `flow`, `bus` at 48 kHz:** every row OK
  except `strip-fader-range` (not OK, expected). Any other not-OK row: check the row's build against the spec first
  (a scene error), then treat it as a candidate finding and record its figure; do not change its prediction.
- [ ] **Step 5: Commit** `feat(audit): mixer routing strip, flow and bus rows`.

### Task 5: Solo rows (families 7–8)

**Files:** rows module + test as in Task 4.

- [ ] **Step 1: Failing table tests:** `solo-mutes-others` (manual); `solo-member-keeps-bus`,
  `solo-bus-keeps-feeders`, `solo-sender-silences-fx-return`, `solo-pre-send-from-silenced-unit-heard`,
  `solo-on-master-silences-nothing`, `solo-nested-keeps-both-buses`, `solo-master-strip-applied` (source; master at
  −6 dB in the last); control `control-solo-as-if-off` (`differs`).
- [ ] **Step 2: Run, verify they fail.**
- [ ] **Step 3: Implement.** Each unit carries a different tone (A 440 Hz, B 660 Hz, C 990 Hz at −20 dBFS, whole
  cycles in the window at both rates) and the judge reads each unit's presence with `toneDb` per tone, so one render
  tells which units are heard; silence of a tone is judged against the other tones' floored presence.
- [ ] **Step 4: Tests PASS, typecheck 0, browser `?family=solo` at 48 kHz.** Record each figure.
- [ ] **Step 5: Commit** `feat(audit): mixer routing solo rows`.

### Task 6: Delay compensation rows (family 9)

**Files:** rows module + test; `src/lib/audit/mixerRoutingScripts.ts` if new script keys are needed.

- [ ] **Step 1: Failing table tests:** `pdc-unit-to-bus-80` (from Task 3), `pdc-on-bus`, `pdc-fx-return-pre-split`,
  `pdc-fx-return-post-single-peak`, `pdc-nested-bus`, `pdc-at-cap-100`, `pdc-past-cap-150` (latent 50 ms after dry),
  `pdc-past-cap-dry-on-timeline`, `pdc-timeline-baseline` (no latency: the dry impulse on its timeline frame),
  `pdc-chain-40-40`, `pdc-chain-60-60` (latent 20 ms late), `pdc-stems-start-in-time`,
  `pdc-metronome-under-cap`, `pdc-metronome-past-cap` (manual); controls `control-undeclared-delay` (a 50 ms delay
  declaring nothing judged as aligned → `differs`), `control-past-cap-as-aligned` (`differs`).
- [ ] **Step 2: Run, verify they fail.**
- [ ] **Step 3: Implement.** Impulse trains with spacing > 2 × the largest expected lag (≥ 0.4 s); onsets through
  `impulseOnsets`. Unit splits pan ∓1; the Pre-send split row pans the source −1 and the send +1 with the source's
  dry route into the master; the Post single-peak row keeps both at centre, return gain −6 dB, expected peak
  `1 + dbToGain(-6)` times the impulse amplitude at one frame. Stems: `allChannels: true` and
  `exportConfig = Option.wrap({ [uuidA]: { includeAudioEffects: true, includeSends: false, ... }, ... })` — read the
  installed `ExportConfiguration` type for the stems shape before writing it. Metronome: `exportConfig =
  Option.wrap({ metronome: { includeInMixdown: true } })` with a dry impulse on a beat; judge the click onset against
  the impulse onset.
- [ ] **Step 4: Tests PASS, typecheck 0, browser `?family=pdc` at 48 kHz.**
- [ ] **Step 5: Commit** `feat(audit): mixer routing delay compensation rows`.

### Task 7: Full runs, note and docs

**Files:**
- Create: `debug/2026-12-16-mixer-routing/note.md` (the effect semantics note's layout: Status, SDK, Page, Code,
  Question, Method, Rows by family with figures at both rates, Findings, Runs, deferred items)
- Modify: `CLAUDE.md` (a standing-sweep bullet after the audio effect semantics one, with the measured
  `data-counts`; rewrite the plug-in delay compensation sentence wherever it stands as "guards that a device's
  reported latency equals its real delay; junction alignment is the mixer routing audit's `pdc-*` rows"),
  `.claude/skills/sdk-upgrade/SKILL.md` sweep table (add this audit, and the FX containers and Freeze vs Bounce
  audits it lacks), `src/demos/playback/CLAUDE.md` (one line + reference file), `debug/README.md` (index row)
- Delete: `docs/superpowers/specs/2026-12-16-mixer-routing-audit-design.md` and this plan, after their durable
  content (method, deferred items, the offline trim reasoning) is in the note

- [ ] **Step 1: Full run at 48 kHz and at 44.1 kHz** (`?rate=44100`), real click, wait for `data-audit-state="done"`
  (poll in calls under 100 s). Record counts, elapsed time, every not-OK row's figure.
- [ ] **Step 2: Write the note.** Each not-OK row: the source lines that explain it, read only now. Name as deferred:
  the "other paths delayed by the full 100 ms" half and automation after a delaying device (live arm), and say what
  the plug-in delay compensation page guards.
- [ ] **Step 3: Update the docs listed above; `npm run typecheck` 0; `npx vitest run src/lib/audit/mixerRouting`
  PASS.**
- [ ] **Step 4: Commit** `docs(audit): mixer routing audit note and standing sweep`; push; open the PR (body: what the
  audit checks, counts at both rates, findings; ends with the Claude Code line). Run `/pr-review-toolkit:review-pr`,
  fix Critical and Important, push. Hand the user the merge command.

### Task 8: Findings drafts

- [ ] **Step 1:** For each finding (expected at least the fader range; others as measured), follow `/sdk-issue`:
  a draft `debug/2026-12-16-mixer-routing/drafts/TO-REVIEW-<target>.md` (opens "Hi, Naomi's Claude here.", SDK point
  of view, no suggested fix). Source-row questions ("is a soloed sender meant to silence its FX return?") go in as
  questions. Nothing posted; the drafts wait for the user's read.
- [ ] **Step 2:** Commit the drafts to the PR branch.
