import type { CzEnvelope, CzTone } from "./czSysex";

export type NeonPresetDef = { name: string; description: string; tone: CzTone };

const env = (
  rates: number[], levels: number[], sustain: number, end: number,
): CzEnvelope => ({
  rates: [...rates, ...Array(8 - rates.length).fill(0)],
  levels: [...levels, ...Array(8 - levels.length).fill(0)],
  sustain, end,
});

// Flat pitch envelope shared by patches that don't bend.
const FLAT_PITCH = env([99], [0], 0, 1);

// Wave indices (the schema labels of `lines.N.wave1`): 0 Saw, 1 Square, 2 Pulse, 3 Double Sine, 4 Saw-Pulse,
// 5 Resonance Saw, 6 Resonance Triangle, 7 Resonance Trapezoid. wave2: 0 = Off, 1-8 = wave+1.
// modulation: 0 Off, 1 Ring, 2 Noise. vibratoWave: 0 Triangle, 1 Saw Up, 2 Saw Down, 3 Square.

export const NEON_PRESETS: ReadonlyArray<NeonPresetDef> = [
  {
    name: "PD Bass",
    description: "Punchy phase-distortion bass — fast DCW sweep, tight decay",
    tone: {
      lineSelect: 0, modulation: 0, octave: -1, detuneNote: 0, detuneFine: 0,
      vibratoWave: 0, vibratoDelay: 0, vibratoRate: 0, vibratoDepth: 0,
      lines: [
        {
          wave1: 0, wave2: 2, dcwKeyFollow: 2, dcaKeyFollow: 0,
          pitchEnv: FLAT_PITCH,
          // Pluck decays into a HELD body (sustain 72) with a tight ~0.15 s release —
          // the original sustain-less rate-60 decay died in ~0.25 s even under a held key.
          dcwEnv: env([99, 55], [99, 25], 2, 3),
          dcaEnv: env([99, 52, 68], [99, 72, 0], 2, 3),
        },
        {
          wave1: 0, wave2: 0, dcwKeyFollow: 0, dcaKeyFollow: 0,
          pitchEnv: FLAT_PITCH, dcwEnv: env([99], [50], 1, 2), dcaEnv: env([99], [99], 1, 2),
        },
      ],
    },
  },
  {
    name: "Glass Bell",
    description: "Ring-modulated bell — detuned second line, long DCA release",
    tone: {
      lineSelect: 3, modulation: 1, octave: 0, detuneNote: 7, detuneFine: 4,
      vibratoWave: 0, vibratoDelay: 0, vibratoRate: 0, vibratoDepth: 0,
      lines: [
        {
          wave1: 3, wave2: 0, dcwKeyFollow: 4, dcaKeyFollow: 3,
          pitchEnv: FLAT_PITCH,
          dcwEnv: env([99, 30], [90, 10], 0, 2),
          dcaEnv: env([99, 25], [99, 0], 0, 2),
        },
        {
          wave1: 1, wave2: 0, dcwKeyFollow: 5, dcaKeyFollow: 3,
          pitchEnv: FLAT_PITCH,
          dcwEnv: env([99, 22], [80, 0], 0, 2),
          dcaEnv: env([99, 20], [99, 0], 0, 2),
        },
      ],
    },
  },
  {
    name: "Hollow Pad",
    description: "Slow square pad — gentle DCW bloom, both lines, slow release",
    // Envelope rates are hardware-table exponential (measured on the WASM engine:
    // rate 35 ≈ 2 s, rate 50 ≈ 0.4 s, rate 75 ≲ 0.1 s). Attack sits near 60 so a
    // short key CLICK still sounds; the pad character lives in the release tail.
    tone: {
      lineSelect: 2, modulation: 0, octave: 0, detuneNote: 0, detuneFine: 12,
      vibratoWave: 0, vibratoDelay: 40, vibratoRate: 30, vibratoDepth: 12,
      lines: [
        {
          wave1: 1, wave2: 0, dcwKeyFollow: 1, dcaKeyFollow: 0,
          pitchEnv: FLAT_PITCH,
          dcwEnv: env([58, 42], [70, 45], 2, 3),
          dcaEnv: env([62, 45, 34], [99, 90, 0], 2, 3),
        },
        {
          wave1: 1, wave2: 0, dcwKeyFollow: 1, dcaKeyFollow: 0,
          pitchEnv: FLAT_PITCH,
          dcwEnv: env([55, 40], [60, 40], 2, 3),
          dcaEnv: env([58, 44, 32], [99, 88, 0], 2, 3),
        },
      ],
    },
  },
  {
    name: "Rez Brass",
    description: "Resonance-saw brass — DCW attack blip, key-followed brightness",
    tone: {
      lineSelect: 0, modulation: 0, octave: 0, detuneNote: 0, detuneFine: 0,
      vibratoWave: 0, vibratoDelay: 55, vibratoRate: 45, vibratoDepth: 10,
      lines: [
        {
          wave1: 5, wave2: 1, dcwKeyFollow: 6, dcaKeyFollow: 2,
          pitchEnv: FLAT_PITCH,
          dcwEnv: env([70, 40, 50], [99, 55, 70], 3, 4),
          dcaEnv: env([85, 50], [99, 85], 2, 3),
        },
        {
          wave1: 0, wave2: 0, dcwKeyFollow: 0, dcaKeyFollow: 0,
          pitchEnv: FLAT_PITCH, dcwEnv: env([99], [50], 1, 2), dcaEnv: env([99], [99], 1, 2),
        },
      ],
    },
  },
  {
    name: "Noise Perc",
    description: "Noise-modulated percussive hit — instant attack, no sustain",
    // Decay rates near 55 give a ~0.4 s hit; the originally-authored 75+ decayed
    // in under 100 ms (an inaudible tick — see the rate calibration note above).
    // Key follow kept moderate so upper keys don't shorten to nothing.
    tone: {
      lineSelect: 3, modulation: 2, octave: 1, detuneNote: 0, detuneFine: 0,
      vibratoWave: 0, vibratoDelay: 0, vibratoRate: 0, vibratoDepth: 0,
      lines: [
        {
          wave1: 2, wave2: 0, dcwKeyFollow: 3, dcaKeyFollow: 2,
          pitchEnv: FLAT_PITCH,
          dcwEnv: env([99, 58], [99, 0], 0, 2),
          dcaEnv: env([99, 54], [99, 0], 0, 2),
        },
        {
          wave1: 7, wave2: 0, dcwKeyFollow: 3, dcaKeyFollow: 2,
          pitchEnv: FLAT_PITCH,
          dcwEnv: env([99, 56], [90, 0], 0, 2),
          dcaEnv: env([99, 52], [99, 0], 0, 2),
        },
      ],
    },
  },
];
