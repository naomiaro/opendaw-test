// Plain Node must load this file: no SDK value imports.
/** Every instrument's data profile, in `INSTRUMENT_IDS` order */
import { composite } from "./composite";
import { DRUMS } from "./drums";
import { nano, playfield, sampler } from "./samplers";
import { apparat, cubed, guitar, korpus, neon, surgeon, tubular, vaporisateur } from "./synths";
import type { InstrumentProfile } from "./types";

export const PROFILES: readonly InstrumentProfile[] = [
  vaporisateur, neon, tubular, korpus, apparat, guitar, cubed, surgeon, nano, playfield, sampler, ...DRUMS, composite,
];

export type { Authority, InstrumentProfile, PitchSpec, VelocitySpec } from "./types";
