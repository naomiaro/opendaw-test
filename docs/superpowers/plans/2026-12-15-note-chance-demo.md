# Note Chance Demo ("Same loop, two worlds") Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A public demo page where a drums-plus-bass loop plays Written or Varied (note chance, ratchets, Play All and
Play One groups, a seed), showing per pass what the engine really played, with a clickable pass history.

**Architecture:** Pure modules under `src/lib/noteChance/` hold the pattern, the moves (box writes through
`NoteEventFeatures`, fixed UUIDs), the pass-boundary queue and the stem reader, all tested in Node against a real box
graph or synthetic audio. A render module renders the next 8 passes offline as one stem per instrument and feeds the
reader. The page (`src/demos/midi/note-chance-demo.tsx`) wires them to the transport and draws grid and history.

**Tech Stack:** TypeScript (strict), React + Radix Themes, `@opendaw/studio-sdk` 0.1.4 (WASM engine), Vitest (Node and
jsdom).

**Spec:** `docs/superpowers/specs/2026-12-15-note-chance-two-worlds-design.md` (read it first; its Constraints section
is binding).

## Global Constraints

- Read `plugins/opendaw/skills/opendaw/SKILL.md` and `references/midi.md` before touching SDK code; repo rules in
  root `CLAUDE.md` and `src/demos/midi/CLAUDE.md`.
- Note feature writes only through `NoteEventFeatures` (`writeChance`, `writePlayCount`, `writePlayCurve`,
  `writeRepeatLength`, `writeVelocityFade`, `clearRandom`); never write `NoteEventBox.chance / playCount / playCurve`
  (they throw). Delete notes with `box.delete()`.
- Every note box and group box the page creates has a UUID from `fixedUuid(name)` (Task 2). Sample `AudioFileBox`es
  keep random UUIDs (OPFS sweep rule, `exportRegressionProject.ts:110`).
- Constants: `BPM = 100`, 4/4, `PASS_BARS = 4`, `PASS_PPQN = 15360` (4 bars × 3840), `PASSES = 32`,
  `REGION_START_PPQN = 0`, `RENDER_WINDOW_PASSES = 8`, sixteenth = 240 PPQN.
- No random note and no move touches the first sixteenth of a pass (`position < 240`).
- Each user action is one `editing.modify` (one undo step). Resolve adapter fields outside `modify`.
- Master Maximizer removed on the render COPY only (`removeMasterMaximizer` in `mutateCopy`).
- Moving playheads and the pass counter are written from `AnimationFrame`, not per-frame React state.
- `npm run typecheck` exits 0 and `npx vitest run` passes before every commit.
- Branch `feat/note-chance-demo` (exists, holds the spec). PRs are squash-merged by the user.

## Review Focus

- A visitor clicks several changes inside one pass (a move on, then off again; two seeds): only the last state
  applies at the boundary, and a toggle that ends where it started writes nothing. Test in Task 4.
- Playback crosses pass 32 → pass 1 (the loop area wraps) or the visitor seeks backwards: the boundary queue and the
  history treat it as a new pass, never as "no change". Test in Task 4.
- A change is made while stopped: it is written at once (there is no boundary to wait for). Test in Task 4.
- A render is superseded by a newer change while running: its result is dropped, never drawn over newer state
  (scheduler + render token). Test in Task 6.
- The page reloads: the same seed and moves give byte-identical render reads (fixed UUIDs). Test in Task 3 (UUIDs) and
  checked in the browser in Task 8.

---

### Task 1: Measure the loop-area rolls (M1, M2) and `subscribeNotes`; debug note

Follows the repo skill `/sdk-issue` (invoke it first). Offline only, no hardware.

**Files:**
- Create: `note-chance-loop-rolls-debug-demo.html` (unlisted: `<meta name="robots" content="noindex">`)
- Create: `src/demos/midi/note-chance-loop-rolls-debug-demo.tsx`
- Modify: `vite.config.ts` (`rollupOptions.input`), `src/lib/offlineScan.ts` (option below)
- Create: `debug/2026-12-15-note-chance-loop-area-rolls/note.md`; add a row to `debug/README.md`

**Interfaces:**
- Produces: `RenderOfflineSliceOptions.allChannels?: boolean` in `src/lib/offlineScan.ts` — when true, return every
  channel the renderer gives (stems: `[s1L, s1R, s2L, s2R, …]`) instead of `channels.slice(0, 2)`; the length check
  becomes `channels.length >= 2`. Default false, existing callers unchanged.

- [ ] **Step 1:** Add `allChannels` to `renderOfflineSlice`; run `npx vitest run src/lib` — PASS (no behaviour change).
- [ ] **Step 2:** Build the page: one Nano (a generated short click sample, as `nanoSamples.ts` renders) with a
  4-bar region of 16 sixteenth notes, every one `writeChance(note, 50)`. Three rows, each offline:
  - `loop-area`: loop area on bars 1–4, render 2 passes (`keepLoopEnabled: true`, 2 × 9.6 s); read which of the 16
    slots sounded in pass 1 and pass 2. Classify `identical` / `differs`.
  - `long-region`: region `duration = 2 × PASS_PPQN`, `loopDuration = PASS_PPQN`, no loop area; same read.
    Expected `differs`.
  - `window`: long region of 12 passes; render passes 5–12 alone and 1–12 whole; slots of passes 5–12 must match.
    Classify `matches` / `differs`.
  - `subscribe-notes`: subscribe `project.engine.subscribeNotes` and play the long region live for 4 s after a real
    click on Run; count callbacks. Classify `silent` (0) / `fires`.
  Expose `#audit-state[data-audit-state]` ending `done` and one `data-*` attribute per row.
- [ ] **Step 3:** Run in the Playwright Chrome (real click on Run), at the page's default rate and `?rate=44100`.
  Record the four verdicts.
- [ ] **Step 4:** Write `note.md` (measured rows, the code reading: `host_random.rs:36`, `note_sequencer.rs:304`,
  `:349-358`, `note_events.rs:70`). If `loop-area` reads `identical`, draft
  `drafts/TO-REVIEW-openDAW-loop-area-rolls.md` asking whether it is intended (open "Hi, Naomi's Claude here.", no
  suggested fix, SDK view only). If `subscribe-notes` reads `silent`, a second draft
  `drafts/TO-REVIEW-openDAW-subscribe-notes.md`. Do not post; the user reads them.
- [ ] **Step 5:** If `loop-area` reads `differs`, stop and report: the spec's long-region construction simplifies
  (spec, "Measured before building").
- [ ] **Step 6:** `npm run typecheck`; commit `debug: note chance rolls under a loop area (measured)`.

### Task 2: Fixed UUIDs and the written pattern

**Files:**
- Create: `src/lib/noteChance/fixedUuid.ts`, `src/lib/noteChance/fixedUuid.test.ts`
- Create: `src/lib/noteChance/pattern.ts`, `src/lib/noteChance/pattern.test.ts`

**Interfaces:**
- Produces:
  - `fixedUuid(name: string): UUID.Bytes` — 16 bytes deterministically from `name` (two FNV-1a 64-bit hashes with
    different offset bases, concatenated), version nibble 4 and variant bits set.
  - `type Instrument = "kick" | "snare" | "hat" | "bass"`
  - `interface PatternNote { readonly id: string; readonly instrument: Instrument; readonly position: number;
    readonly duration: number; readonly pitch: number; readonly velocity: number }` (position region-local, PPQN)
  - `const WRITTEN: ReadonlyArray<PatternNote>` and constants from Global Constraints (`BPM`, `PASS_PPQN`, `PASSES`,
    `REGION_START_PPQN`, `SIXTEENTH`).
  - `noteUuid(id: string): UUID.Bytes` = `fixedUuid("note-chance:note:" + id)`;
    `groupUuid(id: string): UUID.Bytes` = `fixedUuid("note-chance:group:" + id)`.

- [ ] **Step 1: Failing tests.** `fixedUuid`: same name → `UUID.equals` true; different names → false; version nibble
  `(bytes[6] >> 4) === 4`. `WRITTEN`: ids unique; every position in `[0, PASS_PPQN)`; drums at pitch 60; kick on
  positions 0 and 7680 at least; bass pitches within 28..52; no note other than kick/bass written-on-beat-1 has
  position < 240 (Global rule).
- [ ] **Step 2:** Run `npx vitest run src/lib/noteChance` — FAIL (modules missing).
- [ ] **Step 3:** Implement. Pattern (starting values, tune by ear later): kick on 1 and 3 of each bar plus a pickup on
  the last sixteenth of bar 2 and 4; snare on 2 and 4 (velocity 0.9); closed hats on every eighth (0.6, accents 0.8 on
  beats); bass a root–fifth eighth figure on E1 (pitch 28) / B1 (35), last bass note of bars 2 and 4 at position
  `bar*3840 + 3360` (the Alternates slots, ids `bass-end-2`, `bass-end-4`).
- [ ] **Step 4:** Tests PASS. Commit `feat(note-chance): fixed uuids and the written pattern`.

### Task 3: Project builder and the moves

**Files:**
- Create: `src/lib/noteChance/project.ts`, `src/lib/noteChance/moves.ts`, `src/lib/noteChance/moves.test.ts`
- Modify: `src/lib/testing/boxGraphFixtures.ts` only if a fixture with one note track is missing (add
  `noteTrackFixture()` returning `{ boxGraph, editing, collection: NoteEventCollectionBox }`)

**Interfaces:**
- Consumes: Task 2.
- Produces:
  - `type MoveId = "ghost" | "hatRolls" | "fill" | "alternates"`; `const MOVES: ReadonlyArray<{ id: MoveId; label:
    string; writes: string }>` (labels "Ghost notes", "Hat rolls", "Fill", "Alternates"; `writes` the one-line
    SDK call shown under the toggle).
  - `type Collections = Readonly<Record<Instrument, NoteEventCollectionBox>>`
  - `writeWritten(graph: BoxGraph, collections: Collections): void` — creates every `WRITTEN` note with
    `noteUuid(id)` (`NoteEventBox.create(graph, uuid, …)` + `events.refer(collection.events)`; defaults only, so no
    feature box is due).
  - `applyMoves(graph: BoxGraph, collections: Collections, on: ReadonlySet<MoveId>): void` — idempotent: brings the
    graph to exactly the state for `on` (adds/deletes move notes, writes or clears features, creates/deletes groups).
    Caller wraps it in one `editing.modify`.
  - `buildNoteChanceProject(project: Project, samples: Readonly<Record<"kick" | "snare" | "hat", AudioBuffer>>,
    localAudioBuffers: Map<string, AudioBuffer>): { collections: Collections; units: Readonly<Record<Instrument,
    AudioUnitBox>> }` in `project.ts` — three Nanos (sample attachment as `nanoContent.ts:112`), one Vaporisateur
    (waveform sine on oscillator 0, so the stem reader's zero-crossing pitch works; `intField(vapo,
    "oscillators.0.waveform")`), one note region per instrument: `position REGION_START_PPQN`,
    `duration PASSES × PASS_PPQN`, `loopDuration PASS_PPQN`; bpm 100; loop area over the whole length, enabled.
  - Move contents (spec table): ghost = snares id `ghost-*` velocity 0.3 on off-sixteenths of beats 2 and 4 in each bar
    plus two bass pickups, each `writeChance 40`; hatRolls = hats at beat 4 of bars 2 and 4 and the "and" of 4 in bar 4:
    `writePlayCount` 3/4/6, `writePlayCurve 0.5`, `writeRepeatLength 0.5`, `writeVelocityFade 0.5`, cleared with
    `clearRandom`; fill = snare sixteenths `fill-0..3` over beat 4 of bar 4, velocities 0.5→0.9, in one
    `NoteEventGroupBox` with UUID `groupUuid("fill")`, `mode PlayAll`, `chance 35`; alternates = for each of
    `bass-end-2/4` two extra notes `+7`, `+12` at the same position, the three in a group `groupUuid("alt-2"/"alt-4")`,
    `mode PlayOne`, `chance 100`.
  - `type Slot = { readonly id: string; readonly instrument: Instrument; readonly position: number; readonly kind:
    "plain" | "chance" | "roll" | "fill" | "pick"; readonly rollCount?: number; readonly pitches?: readonly number[] }`
    and `slotsFor(on: ReadonlySet<MoveId>): ReadonlyArray<Slot>` — every slot the page draws for that move set (a
    Play One group is one slot with three `pitches`). Tested: `slotsFor(none)` has one plain slot per `WRITTEN` note;
    `slotsFor({alternates})` has two `pick` slots.
  - Groups are created directly (`NoteEventGroupBox.create(graph, groupUuid(..), …)`, then per note `clearRandom`
    and `note.group.refer(group)`), mirroring `NoteEventFeatures.group` (`NoteEventFeatures.ts:94-112` at the 0.1.4 tag),
    because `group()` uses `UUID.generate()`. Switching off: `NoteEventFeatures.ungroup(notes)` then delete added notes.

- [ ] **Step 1: Failing tests** (real box graph, `BoxEditing`):
  - `writeWritten` creates `WRITTEN.length` notes, each found by `noteUuid(id)`.
  - each move on: the expected boxes exist (`NoteEventFeatures.chanceBox / repeatBox / groupBox(note).nonEmpty()`,
    values read back with `readChance` etc.); fill group `mode === PlayAll`, `chance === 35`.
  - `applyMoves(all)` then `applyMoves(none)`: the graph's box count and every written note's features equal the
    state after `writeWritten` alone.
  - same move toggled off and on → identical note and group UUIDs (`UUID.equals`).
  - two fresh graphs, `writeWritten` + `applyMoves(all)` on each → the sorted UUID lists are equal (reload promise).
  - no note with a chance, repeat or group has `position < 240`.
  - `applyMoves` twice with the same set writes nothing (transaction count unchanged, or box count and values equal).
- [ ] **Step 2:** Run `npx vitest run src/lib/noteChance/moves.test.ts` — FAIL.
- [ ] **Step 3:** Implement `moves.ts` (`project.ts` has no Node test; it is exercised in Task 8).
- [ ] **Step 4:** Tests PASS; break `applyMoves` on purpose (skip `ungroup`) and watch the round-trip test fail; undo.
- [ ] **Step 5:** Commit `feat(note-chance): moves through NoteEventFeatures with fixed identities`.

### Task 4: The pass-boundary queue

**Files:**
- Create: `src/lib/noteChance/passQueue.ts`, `src/lib/noteChance/passQueue.test.ts`

**Interfaces:**
- Produces:
  - `interface WorldState { readonly varied: boolean; readonly moves: ReadonlySet<MoveId>; readonly seed: number }`
  - `effectiveMoves(state: WorldState): ReadonlySet<MoveId>` — empty when `!varied`.
  - `class PassQueue` with `constructor(initial: WorldState)`, `get applied(): WorldState`, `get pending():
    WorldState | null`, `request(next: WorldState, playing: boolean): WorldState | null` (returns the state to write
    NOW when stopped, else queues and returns null; a request equal to `applied` clears `pending`),
    `onPass(pass: number): WorldState | null` (called each frame with the current pass index; on a CHANGE of index —
    forward, wrap 31→0, or backwards — returns the pending state to write and makes it applied, else null),
    `jump(pass: number, state: WorldState): WorldState` (history click: applies at once, clears pending).
  - `interface PassRecord { readonly pass: number; readonly state: WorldState; readonly slots: PassRead | null }`
    (`PassRead` from Task 5) and `class PassHistory` with `push(record)`, `records` (newest first, at most 8),
    and the rule that Written passes are not pushed.

- [ ] **Step 1: Failing tests:** stopped request returns the state at once; playing request queues and `onPass(same)`
  returns null, `onPass(next)` returns it; two requests in one pass → only the last applies; request back to applied
  → nothing at the boundary; wrap 31→0 and seek 5→2 both apply pending; `jump` applies and clears pending; history
  keeps 8 newest, skips Written.
- [ ] **Step 2:** FAIL. **Step 3:** Implement. **Step 4:** PASS.
- [ ] **Step 5:** Commit `feat(note-chance): pass-boundary queue and history`.

### Task 5: The stem reader

**Files:**
- Create: `src/lib/noteChance/readPasses.ts`, `src/lib/noteChance/readPasses.test.ts`

**Interfaces:**
- Consumes: `Slot`, `slotsFor` (Task 3), `Instrument` (Task 2).
- Produces:
  - `type SlotRead = { readonly id: string; readonly played: boolean; readonly hits?: number; readonly pitch?: number }`
  - `type PassRead = ReadonlyArray<SlotRead>`
  - `readPass(stems: Readonly<Record<Instrument, Float32Array>>, sampleRate: number, passStartSeconds: number,
    slots: ReadonlyArray<Slot>, bpm: number): PassRead`
  - Rules: a slot window is `[slot time − 5 ms, slot time + one sixteenth − 5 ms)`. `played` = an onset in the window
    whose peak in the next 10 ms clears the stem's noise floor (10th percentile of 10 ms RMS windows) by 20 dB (root
    CLAUDE.md, `detectOnsets` note); `hits` = such onsets in a roll's span (`detectOnsets` with `refractorySec` 0.02);
    `pitch` = `readWindow` (`midiEffectSemanticsReader.ts:113`) on the bass stem, snapped to the nearest of `pitches`.

- [ ] **Step 1: Failing tests** on synthetic stems (48 kHz, sine bursts and clicks placed at slot times): present /
  absent slot; roll of 4 reads `hits 4`; pick among 28/35/40 reads the placed pitch; a stem of noise only reads every
  slot `played: false`; a hit 3 ms late still reads in its slot.
- [ ] **Step 2:** FAIL. **Step 3:** Implement. **Step 4:** PASS.
- [ ] **Step 5:** Commit `feat(note-chance): read what played from per-instrument stems`.

### Task 6: Render ahead

**Files:**
- Create: `src/lib/noteChance/renderPasses.ts`, `src/lib/noteChance/renderPasses.test.ts`

**Interfaces:**
- Consumes: `renderOfflineSlice(…, { allChannels: true, exportConfig, startPositionPpqn, mutateCopy })` (Task 1),
  `removeMasterMaximizer`, `readPass`, `slotsFor`, `RenderScheduler`.
- Produces:
  - `splitStems(channels: Float32Array[], order: ReadonlyArray<Instrument>): Record<Instrument, Float32Array>`
    (left channel of each pair; throws on a count mismatch) — pure, tested.
  - `renderPasses(project: Project, units: Record<Instrument, AudioUnitBox>, fromPass: number, count: number,
    on: ReadonlySet<MoveId>, sampleRate: number): Promise<ReadonlyArray<{ pass: number; read: PassRead }>>` — stems
    keyed by each unit's UUID string (`includeAudioEffects: true`, `includeSends: false`, `useInstrumentOutput:
    false`), passes `fromPass … min(fromPass + count, PASSES) − 1`.
  - `class RenderAhead` — owns a `RenderScheduler` (`settleMs: 150`), a monotonically increasing token, and a map
    pass → read; `request(fromPass, on)`; results from a superseded token are dropped; `readFor(pass)`.

- [ ] **Step 1: Failing tests:** `splitStems` order and mismatch; `RenderAhead` with an injected fake render: a second
  request during the first drops the first's result; `readFor` returns null before a render lands.
- [ ] **Step 2:** FAIL. **Step 3:** Implement (inject the render function for the test). **Step 4:** PASS.
- [ ] **Step 5:** Commit `feat(note-chance): render the next passes as stems`.

### Task 7: The page

**Files:**
- Create: `note-chance-demo.html` (copy `midi-effects-demo.html`, update meta/script), `src/demos/midi/note-chance-demo.tsx`,
  `src/demos/midi/NoteChanceGrid.tsx`, `src/demos/midi/PassHistory.tsx`, `src/demos/midi/NoteChanceGrid.dom.test.tsx`
- Modify: `vite.config.ts` (`noteChance` input)

**Interfaces:**
- Consumes: everything above; `initializeOpenDAW({ localAudioBuffers, bpm: BPM })`; `loadAudioFile` for
  `Kick/Kick 2.wav`, `Snare/Snare 5.wav`, `Hats/Hi Hat 27.wav` (the drum-scheduling demo's short picks).
- Produces: `NoteChanceGrid` props `{ slots: ReadonlyArray<Slot>; read: PassRead | null; written: boolean }`
  (`data-slot-id` and `data-state="played|skipped|burst|pick|pending"` on each cell); `PassHistory` props
  `{ records: ReadonlyArray<PassRecord>; onJump(record: PassRecord): void }` (each strip a button labelled
  "pass N · seed S · moves").

- [ ] **Step 1: Failing DOM tests** (`// @vitest-environment jsdom`, `@/lib/testing/domSetup` first): grid with a read
  marks a skipped chance slot `skipped` and a roll `burst` with its hit count; with `read: null` cells are `pending`;
  `written` hides move-only slots; clicking a history strip calls `onJump` with that record.
- [ ] **Step 2:** FAIL. **Step 3:** Implement the components (console design language,
  `docs/design/2026-06-11-mastering-console-editorial.md`; colours from the spec's legend), then the page:
  boot → build project → `writeWritten` + `applyMoves(none)` in one modify; Play / Stop; Written | Varied segmented
  control; four move toggles with their `writes` line and a "next pass" badge while pending; seed number field + ⟳;
  pass counter and playhead from `AnimationFrame`; on each frame `queue.onPass(pass)` → write via one modify
  (`applyMoves(effectiveMoves(s))` and `project.timelineBox.seed.setValue(s.seed)`) and `renderAhead.request(pass, …)`;
  when the playhead enters the last 2 passes of the window, request the next window; history pushes the finished
  pass with its read; a strip click → `queue.jump` → write → `engine.setPosition(pass × PASS_PPQN)`.
- [ ] **Step 4:** DOM tests PASS; break the grid's state mapping on purpose, watch a test fail, undo.
- [ ] **Step 5:** `npm run typecheck`; commit `feat(note-chance): the two-worlds page`.

### Task 8: Registration, browser verification, docs

**Files:**
- Modify: `src/index.tsx` (card), `public/sitemap.xml`, `README.md` (table row + source tree), `src/demos/midi/CLAUDE.md`
  (the page, the loop-area finding, fixed UUIDs), `plugins/opendaw/skills/opendaw/references/midi.md` (rolls keyed by
  seed, timeline position and box UUID — generic SDK fact, with the crate citations)
- Create: `public/og-image-note-chance.png` (1200×630), og/twitter tags in the HTML
- Delete: the spec and this plan in the PR's last commit (root CLAUDE.md: specs/plans are in-flight only)

- [ ] **Step 1:** Dev server (reuse a running one), Playwright Chrome, real click on Play. Verify by OUTPUT (repo skill
  `/live-audio-probe`): Varied and Written differ in level pattern over 2 passes; two consecutive Varied passes differ;
  a change made mid-pass is heard complete from the next pass and not before (tap the snare unit around the boundary).
- [ ] **Step 2:** For one pass of each move, the drawn cells match the probe's onsets.
- [ ] **Step 3:** Reload, same seed and moves → the first rendered pass's read equals the pre-reload read (compare
  `data-state` of every cell).
- [ ] **Step 4:** Screenshot for the OG image; registration edits; docs.
- [ ] **Step 5:** `npm run typecheck`, `npx vitest run`, `npm run build`; commit; open the PR (body ends with the
  attribution line); run `/pr-review-toolkit:review-pr`, fix Critical and Important; hand the user the merge command.
