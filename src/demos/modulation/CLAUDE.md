# Modulation Demos — Repo Notes

SDK rules: read the opendaw skill first — `plugins/opendaw/skills/opendaw/references/modulation.md`
(`project.api.modulation` and its transaction rules — none opens one, one transaction per created
modulator —, the engine's depth/amount/bipolar math, the free-running clock, reading the controlled
value, adapter constants), `automation.md` (parameter adapters, unit values) and `instruments.md`
(Vaporisateur patching). This file keeps what this repo measured and where the demo lives.

## Measured in this demo
- LFO sine, bipolar, depth 0.3 on a cutoff base of 0.45 → the controlled value sweeps 0.15–0.75.
- Steps unipolar + negative depth on channel volume = rhythmic ducking (a positive depth mostly clamps).
- Macro bipolar at rest adds nothing; stacked on the LFO's target, macro 1.0 + depth 0.45 moved the
  wobble centre 0.45 → ~0.84.
- Modulators move with the transport paused (span 0.6) and before the first Play (span 0.80):
  `skill-claims-debug-demo.html?row=modulation-before-play`, `debug/2026-12-08-skill-claims/note.md`.
  Scopes once seen FLAT on a fresh page before the first Play were most likely a still-suspended
  AudioContext — not re-measured.
- `StepsModulatorBoxAdapter.emitted(stored)` matching the engine in both polarities:
  `skill-claims-debug-demo.html?row=steps-emitted` (same note).
- Sustained bass notes make cutoff/volume modulation audible; a decaying arpeggio hides it — the demo's
  content uses sustained notes and sets the Vaporisateur oscillators explicitly.

## The modulation audit
`modulation-audit-debug-demo.html` (unlisted; `?rate=44100`, `?row=<id>`, `?family=<name>`), a real click on Run audit
once "Ready" shows: 82 rows, offline, silent, about nine seconds. One row per measurable claim of the modulation manual
(`packages/app/manual/public/modulation.md` upstream) and per engine rule it leaves out, read off Werkstatt probe
stems on the 10-pulse update grid, plus seven `control-*` rows that must read `differs`. Note and finding table:
`debug/2026-12-17-modulation/note.md` (each finding in its own `debug/2026-12-17-<topic>/` folder).
- Two gate rows run first: `probe-reference` (the read path) and `edge-saw` (a device gets the value of the quantum
  holding the update, computed at the quantum's start: `MODULATOR_EDGE = "start"` in `modulationGrid.ts`). If either
  is not OK the run stops.
- Files: rows `src/lib/audit/modulationRows.ts` and `src/lib/audit/modulationRows/` (one module per family, the
  textbook model `model.ts`, the Steps model `stepModel.ts`, fits `fit.ts`, readers `read.ts`, test fixtures
  `testSynth.ts`, controls `control.ts`), judges `src/lib/audit/modulationJudges.ts`, grid
  `src/lib/audit/modulationGrid.ts`, probe scripts `src/lib/audit/modulationProbeScripts.ts`, rig and scenes
  `src/lib/audit/modulationScene.ts`, transport scripts `src/lib/audit/modulationTransport.ts`, graph-row IO
  `src/lib/audit/modulationGraphIO.ts`, page `src/demos/modulation/modulation-audit-debug-demo.tsx`.
- Expectations come from the manual's words, constants the SDK publishes, or public adapter functions
  (`StepsModulatorBoxAdapter.emitted`, `RandomModulatorBoxAdapter.draw`) labelled as cross-checks; no engine code is
  ported (Random's hash included: Random is judged by properties).
- Every comparison row also asserts its probe, or a twin when the claim is stillness, moved (`MOTION_FLOOR`); a test synthesises each row's renders from its
  model and checks it reads its `expected`, and `differs` with one setting perturbed.
- The offline renderer has no pause (stop rewinds), so pause/resume is measured as stop, run stopped, play.

## Reference Files
- Content builder: `src/demos/modulation/modulationContent.ts`
- Demo: `src/demos/modulation/modulation-demo.tsx`
