// Plain Node must load this file: no SDK value imports.
/**
 * The Composite profile: one layer holding a factory Vaporisateur, its strip at 0 dB and centre. Every claim is the
 * layer's instrument's (`synths.ts`, Vaporisateur), reached through the layer; the composite-identity row (bare
 * Vaporisateur against the layer) is the rows' own, not the profile's.
 */
import { VAPORISATEUR_RELEASE, vaporisateur } from "./synths";
import { manual, type InstrumentProfile } from "./types";

export const composite: InstrumentProfile = {
  id: "composite",
  label: "Composite (one Vaporisateur layer)",
  factory: "InstrumentComposite",
  overrides: {},
  pitch: vaporisateur.pitch,
  pitchWindowMs: vaporisateur.pitchWindowMs,
  tuneControl: {
    path: "layerDevice.oscillators.0.tune",
    value: 100,
    expectedSemitones: 1,
    authority: manual("vaporisateur.md:94", "Fine pitch adjustment in cents (-100 to +100)."),
  },
  projectTuning: vaporisateur.projectTuning,
  velocity: vaporisateur.velocity,
  sustains: true,
  onsetLimitFrames: vaporisateur.onsetLimitFrames,
  onsetReason: vaporisateur.onsetReason,
  releaseLimitSeconds: VAPORISATEUR_RELEASE.seconds,
  releaseAuthority: VAPORISATEUR_RELEASE.authority,
  // the layer's strip (crates/engine/src/composite.rs:136-151, a ChannelStripProcessor) sits between the voice and
  // the sum, and no constant is cited for it passing an ended voice's zeros as exact zeros: the frame is reported, not
  // judged (what the runs read: debug/2026-12-17-instrument-contract/note.md)
  exactZero: { judged: false },
  variesPerNote: null,
};

