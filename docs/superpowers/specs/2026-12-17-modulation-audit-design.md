# Modulation audit — design

Date: 2026-12-17. Branch `feat/modulation-audit`. Next gap in the coverage survey after the mixer and routing audit
(`debug/2026-12-16-mixer-routing/note.md`). This spec is in-flight work: the PR that completes the audit deletes it
(durable decisions go to the note, the CLAUDE.md files and the skill reference first).

## Intent

Every demo is also an SDK defect hunt. The modulation system (project modulators LFO, Steps, Random, Macro and their
assignments) has a manual page (`packages/app/manual/public/modulation.md` in the pinned openDAW checkout, SDK 0.1.8)
full of testable claims, and an engine (`crates/engine/src/modulation.rs`, `crates/transport/src/transport.rs`,
`crates/engine/src/lib.rs` `advance_modulation`) that implements them. Until now this repo has only spot-checked it
(`skill-claims-debug-demo.html?row=modulation-before-play`, `?row=steps-emitted`, the modulation demo's measurements).
This audit turns each claim into a row, renders it offline, and judges it, so a defect reads as a `differs` row and a
later release that changes behaviour shows up at the next standing sweep.

Success: an unlisted page `modulation-audit-debug-demo.html` that, on a real click on Run, renders every row offline
at 48 kHz and at 44.1 kHz (`?rate=44100`), every row OK except the ones the note lists as findings; a debug note with
the runs; a draft per upstream finding; a CLAUDE.md standing-sweep bullet; the skill reference corrected.

## Goals

- One row per claim of the modulation manual that can be measured EXACTLY offline (the user's scope: "anything you can
  measure exactly"), plus `source` rows for engine rules the manual leaves out.
- Deterministic, offline, silent, no hardware; a few seconds per rate.
- Positive controls that must read `differs`, so every judge is proven able to fail.
- An absolute floor: a row that compares two renders also shows its probe moved (memory: the near-silent Freeze vs
  Bounce page passed every A/B check).

## Non-goals

- The Modulation screen's UI (right-click menus, selection, drag to reorder, copy / paste).
- What a modulated device sounds like. The audit reads the value a device RECEIVES, not its response to it.
- MIDI learn, and anything needing a live `AudioContext`.

## Anti-goals

- A port of the engine's code as the expected value. The openDAW code is AGPL: adapt the approach, never copy. Judge
  manual rows by properties the manual states (identity, sign, sum, repeat, determinism, order); where a `source` row
  needs a number, derive it from the rule stated in words or as a constant (e.g. "steps stored 0..1 read as
  `stored × 2 − 1`", "the update grid is 10 pulses"), not from transcribed functions. Never port Random's hash.
- A row that passes on a probe that never moved, or on a state identical to its comparison (see the three vacuous
  rows fixed below).

## Approaches

Considered:
- **A. Offline only (chosen by the user), including transport rows.** Every row renders through the offline engine.
  Transport claims (running while stopped, re-alignment on pause / resume / locate) are driven by the offline
  renderer's own `play()`, `stop()`, `setPosition()` and `step(samples)`
  (`@opendaw/studio-core/dist/OfflineEngineRenderer.d.ts`): paused quanta free-run the modulators
  (`transport.rs` ~174-191, `lib.rs` ~2778), so these are exact too. The user: "bring back in anything you can measure
  exactly".
- B. Offline plus live rows with real clicks on a running context. Not needed now that A reaches the transport rows;
  slower and quantum-imprecise.

### The instrument (my call)

A **Werkstatt probe**: a Werkstatt effect declaring `// @param p 0.5` (linear 0..1) whose processor writes the last
`paramChanged` value to every output frame, so the render shows the value the device received. The bridge folds the
modulation as `mapping.y(clamp(unit + modulation, 0, 1))` (`packages/studio/core-wasm/src/script-bridge.ts:443-448`),
the stock rule (`crates/abi/src/lib.rs:648-655`). Variants: `// @param n 0 0 7 int` (integer), `// @param b false`
(switch), an `exp` parameter with a range inside ±1000 (the bridge mutes a device that outputs |x| > 1000 or NaN,
`script-bridge.ts:41`, `:174-185`) for the unit-space claim.

What the probe resolves, verified in source by both reviews:
- **Devices receive parameter changes on the update grid, 10 pulses** (`crates/dsp/src/ppqn.rs:15`,
  `lib.rs:1144` `host_first_update_position`; Werkstatt splits its block there). At 120 bpm that is 250 frames at
  48 kHz and ~229.7 at 44.1 kHz, NOT once per 128-frame quantum. The modulator itself advances once per quantum
  (`lib.rs:2754-2781`), so the value at a tick is the modulator's value for the quantum holding the tick.
- Consequences for the judges: sample the render at the grid ticks (positions known from bpm and rate), with
  tolerances stated in pulses; fast-rate rows (1/16, 1/32, landmarks, step edges, smooth) run at a bpm of 240 or
  more, so ticks are at least as dense as quanta. Keep landmarks off square and step edges.
- `paramChanged` fires only when the value or the sum changed (`lib.rs:1509-1514`); the probe holds the last value.
- Float: the sum is f32 in Rust, folded in f64 in JS, stored f32. An expectation computed in JS allows 1–2 f32 ulp, or
  the row compares render with render.
- The level passes the unit strip and the master: calibrate with a constant-probe reference row (no modulation, p at a
  known value) and judge every row through that calibration; remove the master Maximizer on the copy
  (`removeCopyMaximizer`, `src/lib/audit/mixerRoutingScene.ts:31`).
- A Werkstatt with no upstream input outputs zeros without calling the script (`device-werkstatt/src/lib.rs:148-153`):
  every probe unit carries a source (a constant signal) ahead of the probe.
- Parameter boxes (`WerkstattParameterBox`) exist only after `ScriptCompiler.compile` → `reconcileParameters` on the
  LIVE project (`packages/studio/adapters/src/ScriptCompiler.ts:41-76`, `:418`). So the probe units are compiled on the
  live project before `project.copy()` (my call: build a fixed rig of probe units once at page load, compiled, and
  give each row a fresh copy of the project with its own modulators set in `mutateCopy` or in transactions on the copy;
  the builder may instead rebuild per row on the live project if copies prove awkward). Unlike the mixer audit, which
  carries only the code string onto the copy.
- Keep every probe unit latency-free, except the delay-compensation row.

Rejected: reading a stock device's gain from the output level (an inverse mapping and a floor per row, for nothing the
probe lacks); used only where a row needs a Rust f32 mapping (`nothing-contributes-bit-identical`).

## The rows

Kinds: `manual` (a claim quoted from `modulation.md`), `source` (an engine rule the manual leaves out, cited by file
and function), `graph` (a box-graph claim, read after the edit), `control` (must read `differs`). Verdicts as the
other audits: `as-claimed`, `as-source`, `differs`, `reported`, `error`.

### Calibration
- `probe-reference`: an unmodulated probe at several stored values reads them back through strip and master
  (establishes the read path; an error here stops the run).

### Sum, depth and polarity (manual §0, §2, §4)
- `offset-around-stored-value`: modulation moves around the stored value.
- `offset-around-automation`: on an automated probe, the curve plays and the offset rides it.
- `depths-add`: two modulators on one probe sum.
- `negative-depth-inverts`: depth −d mirrors depth +d about the base.
- `assignment-enable-off`, `modulator-enable-off`: contribute nothing.
- `nothing-contributes-bit-identical` (`source`): with every assignment disabled, a STOCK dB or exp parameter (a Rust
  f32 mapping, where the engine's NaN-not-zero comment applies, `modulation.rs:482-483`) renders bit-identical to no
  assignment. Paired control `control-depth-zero-enabled`: an enabled assignment at depth 0 (sum 0.0, not NaN) — the
  row reports whether it differs; if it does not differ either, the row's claim is unprovable on that parameter and it
  reads `reported`, naming why.
- `bipolar-both-ways`, `unipolar-only-adds`.
- `range-zero-silence-bipolar` / `-unipolar`: amount 0 leaves the base in both polarities.
- `range-automated` (`source`): an automated Range scales the output.
- `clamp-to-unit` (`source`): base + sum outside 0..1 clamps.
- `integer-steps` / `switch-flips`.
- `offset-in-unit-space` (`source`): on an `exp` param the offset is linear in unit space.

### Rate and phase (manual §5)
- `sync-rate-period`: a sample of `RatePPQNs` entries (at least 1 bar, 1/4, 1/16) has the named period at the render's
  bpm.
- `sync-off-stops`: rate index 0 with Free 0 holds still.
- `free-rate-hz`: Free at f Hz with Sync Off has period 1/f s at two bpms.
- `sync-and-free-add`.
- `phase-offsets-start` (LFO), `steps-phase` and `random-phase`: the manual says Phase "offsets where the shape
  starts" for every timed kind; the engine scales Steps' phase by the count (`modulation.rs:95-97`) and Random's within
  one step (`:218-220`). Judge each against the manual's sentence.
- `sync-under-tempo-automation` (`source`): sync turns follow the quantum's pulses at the tempo read at quantum start
  (`lib.rs:2756-2768`): a tempo ramp bends a synced LFO's period in seconds and keeps it in pulses.
- `render-start-anchors` (`source`): a render from bar 3 equals the bar-3 segment of a render from bar 1, within one
  quantum of phase (bar 3 is not a whole number of quanta at 44.1 kHz).

### Transport (manual §0, §5; offline transport calls)
- `runs-while-stopped`: after `stop()`, stepping the renderer, a synced and a free LFO keep moving.
- `macro-holds-while-stopped`: a Macro does not.
- `realign-on-pause-resume`, `realign-on-locate` (`setPosition` while playing and while paused): the phase lands on
  the position arrived at.
- `realign-at-loop-jump` and `loop-does-not-rephase`: the manual says both. The source re-anchors both Sync and Free at
  every wrap (`transport.rs:368-369`, `lib.rs:2762-2770`), so expect the first `as-claimed` and the second `differs`
  for both rate kinds. Loop a whole number of quanta at 48 kHz for a sample-identical comparison; at 44.1 kHz allow the
  one-quantum anchor granularity (the quantum holding the wrap keeps its pre-wrap value).
- `loop-via-marker-repeat` (`source`): a marker repeat (`transport.rs:313-327`) anchors like a loop.
- Offline loops need `renderOfflineSlice`'s `keepLoopEnabled` (`src/lib/offlineScan.ts:18`, `:70`) or the
  renderer's own transport.

### LFO (manual §6)
- One row per shape (Sine, Triangle, Saw ↑, Saw ↓, Square): landmarks at the quarter turns (Square off its edges).
- `pow-centre-identity`: Pow AUTOMATED to its centre renders identical to Pow stored at 0 (the default is the centre,
  so the naive comparison is vacuous).
- `pow-down-swells` / `pow-up-flattens`: the manual's direction.
- `pow-sign-preserving`: on a Saw with non-zero Pow, the negative half's magnitudes mirror the positive half's at
  mirrored points.

### Steps (manual §7)
- `steps-values`: a drawn pattern reads back as drawn in both polarities, judged by the manual's wording (centre =
  zero bipolar, bottom = zero unipolar) and, as a `source` cross-check, against the SDK's public
  `StepsModulatorBoxAdapter.emitted` (my call: calling a public SDK function is not porting).
- `steps-rate-is-one-step`: changing the count keeps the step length.
- `steps-smooth-0-steps` / `-1-ramps` / `-half`.
- One row per Mode: Forward, Backward, Ping-Pong, Alternate.
- `steps-random-reorders`: the manual says Random "reorders per cycle": each cycle plays every step exactly once in a
  new order. The engine draws an index per step (`modulation.rs:191-196`); expect `differs`.
- `steps-random-replays`: two renders from the same position are identical.
- `steps-polarity-same-shape`.

### Random (manual §8)
- `random-seed-deterministic`: same seed → identical; different seed → differs.
- `random-loop-repeats` / `random-loop-zero-never`.
- `random-levels-quantise`: Levels N → at most N distinct values on an even grid; `random-levels-zero-continuous`;
  `random-levels-one`: the manual says "that many values", the engine treats < 2 as continuous
  (`modulation.rs:183-186`); expect `differs`.
- `random-smooth-glides`.
- `random-bias-focus` (`source`): judged against the SDK's public `RandomModulatorBoxAdapter.focus` mirror (declared a
  WASM contract), labelled as such: it checks the engine against its own TypeScript twin, not against a spec.

### Macro (manual §9)
- `macro-no-time-base`: holds still over a playing render; moves only when its value (automated) moves.

### Depth and modulator parameters (manual §3, §10)
- `depth-automated`: a lane on a depth drives the reach.
- `depth-modulated`: a slow LFO on an assignment's depth opens and closes the movement. The depth folds through a
  bipolar linear mapping in unit space, so judge by property (reach grows and shrinks with the driver, zero at the
  driver's neutral), not by a naive sum.
- `modulator-param-not-modulatable` (`graph`): assigning a modulator to another modulator's rate is refused (the schema
  accepts MIDIControl and Automation only, `forge-boxes/src/schema/std/Defaults.ts:13-18`); catch the throw inside the
  transaction; needs a cast to compile.
- `modulator-param-automated`: an automated LFO rate changes the period.
- `pattern-controls-carry-no-lane` (`graph`): Steps count and mode, Random loop, seed and levels accept no automation
  pointer.

### Delay compensation (`source`)
- `modulation-follows-delayed-audio`: a probe behind a latent Werkstatt (the mixer audit's `delayScript`, declared)
  reads the modulation as it was the compensated number of quanta back (`modulation.rs:310-317`, `lib.rs:1500-1507`;
  the manual's Werkstatt page says modulation after a latent device follows the delayed audio).

### Header menu (manual §11, `graph`)
- `replace-keeps-targets-depths-automation`: Replace keeps assignments, depths, depth lanes, label, index, enabled,
  bipolar and amount; drops the old kind's own fields (`adapters/src/modulation/Modulators.ts`). The depth lane is
  built under `modulator.tracks` as a raw `TrackBox` (my call: no `project.api` call creates one there, and a lane on
  an audio unit would survive Replace anyway and test nothing). A render after the replace proves the new modulator
  drives the same probes.
- `duplicate-no-targets`, `delete-removes-assignments`.

### Controls
At least: a wrong expected period, a wrong sign, a wrong shape landmark, a different seed judged identical, an
unmodulated probe judged moving, `control-depth-zero-enabled` above. Each must read `differs`.

### Dropped
`one-modulator-many-targets` (covered by `depths-add` and any two-probe row); a per-row plot.

## Expected findings and upstream

Likely `differs` before anything runs: `loop-does-not-rephase` (Sync and Free), `steps-random-reorders`,
`random-levels-one`, possibly `steps-phase` / `random-phase`. Each confirmed finding gets the sdk-issue treatment: its
own dated debug folder and a `drafts/TO-REVIEW-openDAW-<topic>.md` for the user's read. The audit's own note lives in
`debug/2026-12-17-modulation/`. Where the manual and the crate disagree, the draft asks which is meant (the manual has
been the wrong side before: openDAW#524, #525, #624).

## Constraints

- `project.api.modulation` opens no transaction; only one modulator may be CREATED per transaction.
- Both page rates; offline-only, so no device-rate pass.
- Typecheck clean; logic in `src/lib/audit/` with Node tests, as the mixer audit (rows under
  `src/lib/audit/modulationRows/`, judges, signals, scene).
- `#audit-state[data-audit-state]` ending `done` with `data-counts="ok,notOk,errored"` and a summary uploaded to
  `.verify-output/` (shared `auditStateAfterRun`).
- Unlisted page conventions: `<meta name="robots" content="noindex">`, a `vite.config.ts` input entry, no index card,
  no sitemap entry.

## Docs this PR updates

- `plugins/opendaw/skills/opendaw/references/modulation.md`: "every render quantum" gains the update-grid caveat (a
  device receives the value on the 10-pulse grid); "or modulate a modulator" (Adapter constants section) is wrong —
  modulator parameters take automation and MIDI only; the loop re-phase and any other measured facts.
- `src/demos/modulation/CLAUDE.md`: the audit and where it lives.
- Root CLAUDE.md: the standing-sweep bullet; README if the other audits are listed there.

## Decided

- Offline only, with transport rows via the offline renderer (the user).
- Every exactly-measurable claim is in (the user).
- Werkstatt probe on the update grid (my call); stock parameter only for the bit-identity row.
- Probe units compiled on the live project once, rows on copies (my call, builder may deviate).
- Public SDK mirrors (`emitted`, `focus`) as `source` cross-checks, labelled (my call).
- Raw `TrackBox` under `modulator.tracks` for the depth lane (my call).
- No ported engine code; Random judged by properties (AGPL).

## Left to the builder

- Exact base values, depths, bpms (≥ 240 for fast rows), render lengths and tolerances per row.
- Which `RatePPQNs` entries to sample.
- Row file layout and judge factoring.
