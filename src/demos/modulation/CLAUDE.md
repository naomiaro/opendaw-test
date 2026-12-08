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

## Reference Files
- Content builder: `src/demos/modulation/modulationContent.ts`
- Demo: `src/demos/modulation/modulation-demo.tsx`
